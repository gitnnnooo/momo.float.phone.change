// lib/memory-summarizer.ts
// Auto-summarization engine: summarizes short-term events into structured long-term memories.
// Trigger: every N memory days (configurable). Short-term events are NOT deleted after summarization.

import type { MemoryCategory, MemoryConfig, MemoryEntry, MemoryStatus } from "./memory-types";
import {
    DEFAULT_SUMMARIZATION_PROMPT,
    MEMORY_CATEGORY_LABELS,
    resolveMemoryCategory,
    resolveMemoryStatus,
} from "./memory-types";
import {
    loadMemoryConfig,
    loadMemoryEntriesByType,
    saveMemoryEntry,
    deleteMemoryEntries,
    getEventCounter,
    resetEventCounter,
    getLastSummarizedTimestamp,
    setLastSummarizedTimestamp,
    getLastSummaryRunAt,
    setLastSummaryRunAt,
    incrementCoreMemoryCounter,
    deleteCharacterMemoriesByType,
    loadAnchors,
    saveAnchor,
    deleteAutoAnchors,
    DeletedMemorySourceError,
} from "./memory-storage";
import { resolveAuxiliaryApiConfig, resolveUserIdentity } from "./settings-storage";
import { loadNativeTimeline, formatTimelineForSummarization, filterTimelineByAllowedSources } from "./short-term-assembler";
import type { NativeTimelineEntry } from "./short-term-assembler";
import { generateEmbedding, resolveEmbeddingModel, keywordOverlapRatio } from "./memory-embedding";
import { enforceMemoryCapacity } from "./memory-decay";
import { simpleLLMCall } from "./api-helpers";
import { jsonrepair } from "jsonrepair";
import { maybeRunCoreMemoryPipeline, runCoreMemoryPipeline } from "./core-memory-builder";
import { getNativeTimelineEntryKey } from "./native-timeline-key";
import { memorySourceEventKey } from "./memory-source-deletions";

/** 结构化总结产出的一条记忆卡。 */
type StructuredMemoryCard = {
    category: MemoryCategory;
    content: string;
    importance?: number;
    confidence?: number;
    descriptors?: string[];
    /** 支持这条记忆的事件序号（1 起），用于程序映射事件时间。 */
    eventIndexes?: number[];
    supersedesId?: string;
    resolved?: boolean;
    /** 关系里程碑或必须永远记住的稳定事实：自动提升为锚点。 */
    anchor?: boolean;
    valence?: number;
    arousal?: number;
};

const VALID_CATEGORIES = new Set<string>(["relationship", "emotion", "todo", "fact", "event", "thread"]);
/** 注入候选记忆的提示词上限。 */
const SUPERSEDE_CANDIDATE_LIMIT = 40;
/** 未完成待办/线索进入候选的上限（不占用上面的普通额度）。 */
const OPEN_TASK_CANDIDATE_LIMIT = 60;
/** 待办闭环的相似度兜底阈值：达到即认为是同一条承诺。 */
const TASK_RESOLVE_MATCH_THRESHOLD = 0.65;

/** Per-character lock to prevent concurrent summarization. */
const summarizingSet = new Set<string>();

/**
 * 以本地时间计算“记忆日”序号：每天 cutoffHour 点开启新的一天，
 * 因此 cutoffHour 之前的事件仍属于前一天。
 */
function memoryDayIndex(ts: number, cutoffHour: number): number {
    const shifted = new Date(ts - cutoffHour * 3600 * 1000);
    return Math.floor(Date.UTC(shifted.getFullYear(), shifted.getMonth(), shifted.getDate()) / 86400000);
}

/**
 * 事件是否落在「尚未结束的记忆日」里：当前记忆日要等跨过 cutoffHour 才算完整，
 * 这段时间的事件必须留给下一轮总结，否则会把一天劈成两半。
 */
function isMemoryDayOpen(ts: number, cutoffHour: number, now = Date.now()): boolean {
    return memoryDayIndex(ts, cutoffHour) >= memoryDayIndex(now, cutoffHour);
}

/**
 * Check if summarization should run based on elapsed days, then execute.
 * Trigger: 距上次总结已满 N 天，且期间有新事件。
 * API config is resolved from auxiliary binding (global, not per-character).
 */
export async function maybeRunSummarization(
    characterId: string,
    characterName: string
): Promise<void> {
    const config = loadMemoryConfig();
    if (!config.autoSummarizeEnabled) return;

    // 没有新增事件时不触发，避免每次消息都空跑总结流程。
    if (getEventCounter(characterId) < 1) return;

    const intervalDays = Math.max(1, config.summarizationIntervalDays ?? 1);
    const cutoffHour = Math.min(23, Math.max(0, config.summarizationDayCutoffHour ?? 5));
    const lastRunAt = getLastSummaryRunAt(characterId);
    // 当天还没跨过每日结束时间点，无论是否首次运行都不总结，
    // 否则会把尚未结束的那一天提前切进这一轮。
    if (new Date().getHours() < cutoffHour) return;
    if (lastRunAt) {
        // 按“记忆日”比较：跨过每日结束时间点才算进入新的一天。
        const days = memoryDayIndex(Date.now(), cutoffHour) - memoryDayIndex(new Date(lastRunAt).getTime(), cutoffHour);
        if (days < intervalDays) return;
    }

    if (summarizingSet.has(characterId)) return;
    summarizingSet.add(characterId);
    try {
        await runSummarizationPipeline(characterId, characterName);
    } finally {
        summarizingSet.delete(characterId);
    }
}

/**
 * Run the full summarization pipeline.
 * Reads events since last summarization, produces structured memory cards, saves them.
 * Does NOT delete short-term events — they are only trimmed by token budget elsewhere.
 * API config is resolved from auxiliary binding (global, not per-character).
 */
export async function runSummarizationPipeline(
    characterId: string,
    characterName: string,
    options?: {
        force?: boolean;
        /** 手动指定总结起点（覆盖进度水位线）；force 为真时忽略 */
        sinceTimestamp?: string;
    }
): Promise<{ success: boolean; error?: string }> {
    const config = loadMemoryConfig();

    // Resolve API from auxiliary binding
    const apiConfig = resolveAuxiliaryApiConfig("memorySummaryApiConfigId");
    if (!apiConfig) {
        return { success: false, error: "未配置记忆总结 API（请在绑定配置 → 辅助API绑定中设置）" };
    }

    // Read native app data (chat messages, moments) directly — no separate event log
    const afterTimestamp = options?.force
        ? undefined
        : options?.sinceTimestamp ?? (getLastSummarizedTimestamp(characterId) ?? undefined);
    // 记忆来源开关同样作用于长期总结：被关掉的来源不进总结素材。
    // 进度水位线取「过滤后」最后一条的时间，因此关掉的来源不会把水位线推过头，
    // 但已被水位线越过的内容重新打开后也不会回补——这一点在设置里已注明。
    const allEntries = filterTimelineByAllowedSources(
        loadNativeTimeline(characterId, afterTimestamp ? { afterTimestamp } : undefined),
        config.shortTermAllowedSources,
    );

    // 只总结已经结束的记忆日；当前记忆日的事件留在水位线之后，下一轮再处理。
    const cutoffHour = Math.min(23, Math.max(0, config.summarizationDayCutoffHour ?? 5));
    const entries = allEntries.filter(
        entry => !isMemoryDayOpen(Date.parse(entry.timestamp), cutoffHour),
    );

    if (entries.length < 4) {
        if (!options?.force) resetEventCounter(characterId);
        return { success: false, error: entries.length === 0 ? "没有可总结的事件" : "事件不足 4 条" };
    }

    return summarizeEntriesBatch(characterId, characterName, entries, config, apiConfig, { triggerCore: true });
}

/** 对一批事件执行一次结构化总结并入库（单批与分批总结共用）。 */
async function summarizeEntriesBatch(
    characterId: string,
    characterName: string,
    allEntries: NativeTimelineEntry[],
    config: MemoryConfig,
    apiConfig: NonNullable<ReturnType<typeof resolveAuxiliaryApiConfig>>,
    options?: { triggerCore?: boolean; updateWatermark?: boolean },
): Promise<{ success: boolean; error?: string; savedCount?: number; latest?: string }> {
    // 带序号输出事件，模型只回事件序号，时间由程序映射。
    const formatted = formatTimelineForSummarization(allEntries, { withIndex: true });
    if (!formatted) return { success: false, error: "格式化事件数据失败" };

    const { eventsText, earliest, latest } = formatted;

    // 已有活跃记忆作为「可被取代」候选，让模型用 id 表达合并。
    const activeMemories = await loadActiveMemories(characterId);
    const candidateBlock = activeMemories.length
        ? activeMemories
            .map(entry => `- id=${entry.id} [${MEMORY_CATEGORY_LABELS[resolveMemoryCategory(entry)]}] ${truncateText(entry.content, 120)}`)
            .join("\n")
        : "（无）";

    // Use user-editable prompt template from config, with placeholder substitution
    const promptTemplate = config.summarizationPrompt?.trim() || DEFAULT_SUMMARIZATION_PROMPT;
    const userName = resolveUserIdentity(characterId)?.name || "用户";
    const summaryPrompt = promptTemplate
        .replace(/\{\{char\}\}/gi, characterName)
        .replace(/\{\{userName\}\}/gi, () => userName)
        .replace(/\{\{earliest\}\}/gi, earliest)
        .replace(/\{\{latest\}\}/gi, latest)
        .replace(/\{\{events\}\}/gi, eventsText)
        .replace(/\{\{existing(?:memories)?\}\}/gi, () => candidateBlock);

    // Call LLM for summarization — compatible with all providers
    // label 用于在「底层调用大模型日志」中标识这是记忆总结调用
    const result = await simpleLLMCall(
        apiConfig,
        [{ role: "user", content: summaryPrompt }],
        { temperature: 0.3, label: `记忆总结·${characterName}` },
    );

    if (!result.content) {
        return { success: false, error: result.error || "LLM 返回了空内容" };
    }

    if (result.wasTruncated) {
        console.warn("[MemorySummarizer] Summary generation truncated:", result.finishReason);
        return { success: false, error: "记忆总结结果疑似被截断，已取消入库，请稍后重试或提高模型输出上限" };
    }

    const cards = parseStructuredCards(result.content);
    const now = new Date().toISOString();
    const embeddingApiConfig = config.vectorRecallEnabled ? resolveAuxiliaryApiConfig("embeddingApiConfigId") : null;
    const embeddingReady = Boolean(embeddingApiConfig && resolveEmbeddingModel(embeddingApiConfig));
    const candidateIds = new Set(activeMemories.map(entry => entry.id));
    // 手动重跑时避免重复写入完全相同的记忆。
    const knownSignatures = new Set(activeMemories.map(entry => memorySignature(entry)));

    let savedCount = 0;
    // 未完成待办/线索：模型在本批里标 resolved 时，优先把已有条目就地闭环。
    const openTasks = activeMemories.filter(entry => {
        const category = resolveMemoryCategory(entry);
        return category === "todo" || category === "thread";
    });

    if (cards === null) {
        // 自定义/旧版 prompt 返回自由文本 → 保留旧行为：存一条事件记忆。
        const legacyEntry = buildLegacyEntry({
            characterId,
            content: result.content,
            allEntries,
            earliest,
            latest,
            now,
            embedding: embeddingReady && embeddingApiConfig
                ? await safeEmbedding(result.content, embeddingApiConfig)
                : undefined,
        });
        try {
            await saveMemoryEntry(legacyEntry);
            savedCount = 1;
        } catch (error) {
            if (error instanceof DeletedMemorySourceError) return { success: false, error: error.message };
            throw error;
        }
    } else {
        for (const card of cards) {
            // 已有待办/线索在本批事件里完成：直接把原条目标为已解决，避免重复写一条。
            if (card.resolved && (card.category === "todo" || card.category === "thread")) {
                const matchedTask = findResolvedTask(card, openTasks);
                if (matchedTask) {
                    const resolvedTask: MemoryEntry = {
                        ...matchedTask,
                        status: "resolved",
                        updatedAt: now,
                        metadata: { ...matchedTask.metadata, resolvedAt: now },
                    };
                    try {
                        await saveMemoryEntry(resolvedTask);
                        matchedTask.status = "resolved";
                        savedCount += 1;
                    } catch (error) {
                        if (error instanceof DeletedMemorySourceError) return { success: false, error: error.message };
                        console.warn("[MemorySummarizer] 待办闭环保存失败:", error);
                    }
                    continue;
                }
            }

            const signature = `${card.category}|${normalizeContent(card.content)}`;
            const baseEntries = resolveReferencedEntries(card.eventIndexes, allEntries);
            const timestamps = baseEntries
                .map(entry => entry.timestamp)
                .filter(Boolean)
                .sort();
            const eventStartAt = timestamps[0] ?? earliest;
            const eventEndAt = timestamps.length > 1 ? timestamps[timestamps.length - 1] : undefined;
            const supersedesId = card.supersedesId && candidateIds.has(card.supersedesId) ? card.supersedesId : undefined;

            // 同一件事重复输出时跳过，除非它明确要取代旧记忆。
            if (knownSignatures.has(signature) && !supersedesId) continue;

            const embedding = embeddingReady && embeddingApiConfig
                ? await safeEmbedding(card.content, embeddingApiConfig)
                : undefined;
            const status: MemoryStatus = card.resolved && (card.category === "todo" || card.category === "thread")
                ? "resolved"
                : "active";
            const sourceSessionIds = Array.from(new Set(
                baseEntries
                    .map(entry => entry.sessionId)
                    .filter((sessionId): sessionId is string => Boolean(sessionId)),
            ));

            const entry: MemoryEntry = {
                id: `mem_lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                characterId,
                sourceApp: dominantSourceOf(baseEntries),
                type: "long_term",
                content: card.content,
                embedding,
                importance: clampRange(card.importance ?? 0.7, 0, 1),
                createdAt: now,
                updatedAt: now,
                category: card.category,
                status,
                confidence: clampRange(card.confidence ?? 0.8, 0, 1),
                recordedAt: now,
                eventStartAt,
                ...(eventEndAt ? { eventEndAt } : {}),
                // 情绪卡必带情绪值；事件卡只在模型给出情绪时才附带，避免普通事件被塞进默认值。
                ...(card.category === "emotion"
                    || (card.category === "event" && (card.valence !== undefined || card.arousal !== undefined))
                    ? {
                        valence: clampRange(card.valence ?? 0, -1, 1),
                        arousal: clampRange(card.arousal ?? 0.5, 0, 1),
                    }
                    : {}),
                ...(card.descriptors?.length ? { descriptors: card.descriptors } : {}),
                sourceMessageIds: baseEntries.map(entry => entry.id),
                sourceSessionIds,
                ...(supersedesId ? { supersedesId } : {}),
                metadata: {
                    summarizedEvents: baseEntries.length,
                    timeSpan: `${eventStartAt} ~ ${eventEndAt ?? eventStartAt}`,
                    sourceSessionIds,
                    sourceEntryKeys: baseEntries.map(getNativeTimelineEntryKey),
                    sourceEventKeys: baseEntries.map(memorySourceEventKey),
                },
            };

            try {
                await saveMemoryEntry(entry);
            } catch (error) {
                if (error instanceof DeletedMemorySourceError) return { success: false, error: error.message };
                throw error;
            }
            savedCount += 1;
            knownSignatures.add(signature);

            if (supersedesId) {
                const previous = activeMemories.find(item => item.id === supersedesId);
                if (previous) {
                    const superseded: MemoryEntry = {
                        ...previous,
                        status: "superseded",
                        updatedAt: now,
                        metadata: { ...previous.metadata, supersededBy: entry.id },
                    };
                    try {
                        await saveMemoryEntry(superseded);
                        previous.status = "superseded";
                        // 被取代的记忆不再成立，同步移除它生成的自动锚点。
                        await deleteAutoAnchors(characterId, [previous.id]);
                    } catch (error) {
                        console.warn("[MemorySummarizer] Mark superseded failed:", error);
                    }
                }
            }

            // 关系里程碑自动提升为锚点；稳定事实留给核心档案，避免重复。
            if (card.anchor && status === "active" && card.category === "relationship") {
                try {
                    await promoteToAnchor(entry);
                } catch (error) {
                    console.warn("[MemorySummarizer] 自动锚点保存失败:", error);
                }
            }
        }
        if (cards.length === 0) {
            console.log("[MemorySummarizer] 模型认为本轮没有值得记住的内容");
        }
    }

    // Update last summarized timestamp + reset counter
    if (options?.updateWatermark !== false) {
        setLastSummarizedTimestamp(characterId, latest);
        setLastSummaryRunAt(characterId, new Date().toISOString());
        resetEventCounter(characterId);
    }

    // 容量与衰减：超限或长期无人提及的记忆归档（隐藏但保留），不物理删除。
    await enforceMemoryCapacity(characterId, config);

    if (savedCount > 0 && options?.triggerCore) {
        incrementCoreMemoryCounter(characterId);
        await maybeRunCoreMemoryPipeline(characterId, characterName);
    }

    console.log(`[MemorySummarizer] 总结 ${allEntries.length} 条事件 → 写入 ${savedCount} 条记忆`);
    return { success: true, savedCount, latest };
}

/**
 * 按「记忆总结间隔 / 每日结束时间点」把一段历史切成多块，逐块总结。
 * 用于手动总结：全部未总结、指定时间范围、全部历史，避免整段历史被压成一条。
 */
export async function runChunkedSummarization(
    characterId: string,
    characterName: string,
    options?: {
        sinceTimestamp?: string;
        untilTimestamp?: string;
        resetExisting?: boolean;
        replaceRange?: boolean;
        /** 每批开始前回调，用于界面显示总结进度。 */
        onProgress?: (done: number, total: number) => void;
    },
): Promise<{ success: boolean; error?: string; batches?: number; savedCount?: number }> {
    const config = loadMemoryConfig();
    const apiConfig = resolveAuxiliaryApiConfig("memorySummaryApiConfigId");
    if (!apiConfig) {
        return { success: false, error: "未配置记忆总结 API（请在绑定配置 → 辅助API绑定中设置）" };
    }

    const cutoffHour = Math.min(23, Math.max(0, config.summarizationDayCutoffHour ?? 5));
    // 没有显式结束时间的范围（未总结 / 全部）同样跳过尚未结束的记忆日，
    // 让当天的内容留到下一轮，避免把一天劈成两半。
    const entries = filterTimelineByAllowedSources(
        loadNativeTimeline(characterId, options?.sinceTimestamp ? { afterTimestamp: options.sinceTimestamp } : undefined),
        config.shortTermAllowedSources,
    )
        .filter(entry => !options?.untilTimestamp || entry.timestamp <= options.untilTimestamp)
        .filter(entry => Boolean(options?.untilTimestamp) || !isMemoryDayOpen(Date.parse(entry.timestamp), cutoffHour))
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    if (entries.length < 4) {
        return { success: false, error: entries.length === 0 ? "所选范围内没有可总结的事件" : "所选范围内事件不足 4 条" };
    }

    // 「全部」重建：先清空现有总结，避免去重逻辑让大部分历史块写不进去。
    if (options?.resetExisting) {
        await deleteCharacterMemoriesByType(characterId, "long_term");
        await deleteCharacterMemoriesByType(characterId, "core");
        setLastSummarizedTimestamp(characterId, "");
        resetEventCounter(characterId);
    } else if (options?.replaceRange) {
        // 指定范围覆盖：只删除与该时间段重叠的总结记录，再重新总结。
        const sinceMs = options.sinceTimestamp ? Date.parse(options.sinceTimestamp) : -Infinity;
        const untilMs = options.untilTimestamp ? Date.parse(options.untilTimestamp) : Infinity;
        const existing = await loadMemoryEntriesByType(characterId, "long_term");
        const overlapping = existing.filter(entry => {
            const start = Date.parse(entry.eventStartAt ?? entry.recordedAt ?? entry.createdAt);
            const end = Date.parse(entry.eventEndAt ?? entry.eventStartAt ?? entry.recordedAt ?? entry.createdAt);
            if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
            return end >= sinceMs && start <= untilMs;
        });
        if (overlapping.length > 0) {
            await deleteMemoryEntries(overlapping.map(entry => entry.id));
            await deleteAutoAnchors(characterId, overlapping.map(entry => entry.id));
        }
    }

    const intervalDays = Math.max(1, config.summarizationIntervalDays ?? 1);
    // 以“记忆日”为界，每 intervalDays 天一块。
    const rawBuckets: NativeTimelineEntry[][] = [];
    let bucketStartDay: number | null = null;
    for (const entry of entries) {
        const day = memoryDayIndex(new Date(entry.timestamp).getTime(), cutoffHour);
        if (bucketStartDay === null || day - bucketStartDay >= intervalDays) {
            rawBuckets.push([]);
            bucketStartDay = day;
        }
        rawBuckets[rawBuckets.length - 1].push(entry);
    }
    // 事件太少的块并入相邻块，避免因“不足 4 条”被跳过而丢记忆。
    const batches: NativeTimelineEntry[][] = [];
    for (const bucket of rawBuckets) {
        const last = batches[batches.length - 1];
        if (last && last.length < 4) last.push(...bucket);
        else batches.push([...bucket]);
    }
    if (batches.length > 1 && batches[batches.length - 1].length < 4) {
        const tail = batches.pop()!;
        batches[batches.length - 1].push(...tail);
    }

    let savedCount = 0;
    let maxLatest: string | undefined;
    for (let index = 0; index < batches.length; index += 1) {
        options?.onProgress?.(index, batches.length);
        const result = await summarizeEntriesBatch(characterId, characterName, batches[index], config, apiConfig, {
            triggerCore: false,
            updateWatermark: false,
        });
        if (!result.success) {
            return {
                success: savedCount > 0,
                error: `第 ${index + 1}/${batches.length} 批失败：${result.error ?? "未知错误"}`,
                batches: index,
                savedCount,
            };
        }
        savedCount += result.savedCount ?? 0;
        if (result.latest && (!maxLatest || result.latest > maxLatest)) maxLatest = result.latest;
        // 每写完一批记忆就算一次「记忆总结」，达到间隔立即更新核心档案与锚点；
        // 未达到的剩余次数保留在计数器里，留到下一次总结继续累计。
        if ((result.savedCount ?? 0) > 0 && !options?.resetExisting) {
            incrementCoreMemoryCounter(characterId);
            await maybeRunCoreMemoryPipeline(characterId, characterName);
        }
        // 让出主线程，避免长历史总结时界面卡死。
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    }

    // 开放式总结（未总结 / 全部）才推进水位线；指定过去范围时不推进，避免跳过范围外未总结的记录。
    if (!options?.untilTimestamp && maxLatest) {
        const previous = getLastSummarizedTimestamp(characterId);
        if (!previous || maxLatest > previous) setLastSummarizedTimestamp(characterId, maxLatest);
    }

    if (savedCount > 0 && options?.resetExisting) {
        // 重建后核心档案已被清空，直接重建一次，保证有当前档案。
        await runCoreMemoryPipeline(characterId, characterName, { force: true });
    }

    return { success: true, batches: batches.length, savedCount };
}

// ── Structured output helpers ──

/** 解析模型返回的 JSON 数组；无法解析时返回 null（走旧版自由文本兜底）。 */
function parseStructuredCards(raw: string): StructuredMemoryCard[] | null {
    const start = raw.indexOf("[");
    const end = raw.lastIndexOf("]");
    if (start < 0 || end <= start) return null;

    let data: unknown;
    try {
        // 兼容模型输出里的多余逗号、未转义换行等常见问题。
        data = JSON.parse(jsonrepair(raw.slice(start, end + 1)));
    } catch {
        return null;
    }
    if (!Array.isArray(data)) return null;

    const cards: StructuredMemoryCard[] = [];
    for (const item of data) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const obj = item as Record<string, unknown>;
        const category = typeof obj.category === "string" ? obj.category.trim() : "";
        const content = typeof obj.content === "string" ? obj.content.trim() : "";
        if (!VALID_CATEGORIES.has(category) || !content) continue;

        const rawIndexes = obj.eventIndexes ?? obj.eventIndex;
        const eventIndexes = Array.isArray(rawIndexes)
            ? rawIndexes.map(value => Number(value)).filter(value => Number.isFinite(value))
            : [];
        const descriptors = Array.isArray(obj.descriptors)
            ? obj.descriptors
                .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
                .slice(0, 8)
            : [];
        const rawSupersedes = obj.supersedes ?? obj.supersedesId ?? obj.replaces;
        const supersedesId = typeof rawSupersedes === "string"
            && rawSupersedes.trim()
            && rawSupersedes.trim() !== "null"
            ? rawSupersedes.trim()
            : undefined;

        cards.push({
            category: category as MemoryCategory,
            content,
            importance: readNumber(obj.importance),
            confidence: readNumber(obj.confidence),
            descriptors,
            eventIndexes,
            supersedesId,
            resolved: obj.resolved === true,
            anchor: obj.anchor === true,
            valence: readNumber(obj.valence),
            arousal: readNumber(obj.arousal),
        });
    }
    return cards;
}

/** 旧版自由文本结果：按事件类记忆保存。 */
function buildLegacyEntry(params: {
    characterId: string;
    content: string;
    allEntries: NativeTimelineEntry[];
    earliest: string;
    latest: string;
    now: string;
    embedding?: number[];
}): MemoryEntry {
    const { characterId, content, allEntries, earliest, latest, now, embedding } = params;
    const sourceSessionIds = Array.from(new Set(
        allEntries
            .map(entry => entry.sessionId)
            .filter((sessionId): sessionId is string => Boolean(sessionId)),
    ));
    return {
        id: `mem_lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        characterId,
        sourceApp: dominantSourceOf(allEntries),
        type: "long_term",
        content,
        embedding,
        importance: 0.8,
        createdAt: now,
        updatedAt: now,
        category: "event",
        status: "active",
        confidence: 0.8,
        recordedAt: now,
        eventStartAt: earliest,
        eventEndAt: latest,
        sourceMessageIds: allEntries.map(entry => entry.id),
        sourceSessionIds,
        metadata: {
            summarizedEvents: allEntries.length,
            timeSpan: `${earliest} ~ ${latest}`,
            sourceSessionIds,
            sourceEntryKeys: allEntries.map(getNativeTimelineEntryKey),
            sourceEventKeys: allEntries.map(memorySourceEventKey),
        },
    };
}

/** 取出模型引用的事件；索引非法时回退到全部事件。 */
function resolveReferencedEntries(
    indexes: number[] | undefined,
    allEntries: NativeTimelineEntry[],
): NativeTimelineEntry[] {
    if (!indexes?.length) return allEntries;
    const picked: NativeTimelineEntry[] = [];
    const seen = new Set<number>();
    for (const index of indexes) {
        const position = Math.round(index) - 1;
        if (position < 0 || position >= allEntries.length || seen.has(position)) continue;
        seen.add(position);
        picked.push(allEntries[position]);
    }
    return picked.length ? picked : allEntries;
}

async function loadActiveMemories(characterId: string): Promise<MemoryEntry[]> {
    const [longTerm, core] = await Promise.all([
        loadMemoryEntriesByType(characterId, "long_term"),
        loadMemoryEntriesByType(characterId, "core"),
    ]);
    const active = [...core, ...longTerm]
        .filter(entry => resolveMemoryStatus(entry) === "active")
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    // 未完成的待办与线索始终全部进入候选，避免旧待办被 40 条上限挤掉后无法标记完成。
    const openTasks = active
        .filter(entry => {
            const category = resolveMemoryCategory(entry);
            return category === "todo" || category === "thread";
        })
        .slice(0, OPEN_TASK_CANDIDATE_LIMIT);
    const taskIds = new Set(openTasks.map(entry => entry.id));
    const others = active
        .filter(entry => !taskIds.has(entry.id))
        .slice(0, SUPERSEDE_CANDIDATE_LIMIT);
    return [...openTasks, ...others];
}

/** 找到一条「已完成」卡片对应的已有待办/线索：优先 supersedes，其次内容相似度。 */
function findResolvedTask(card: StructuredMemoryCard, openTasks: MemoryEntry[]): MemoryEntry | undefined {
    const candidates = openTasks.filter(task =>
        resolveMemoryStatus(task) === "active" && resolveMemoryCategory(task) === card.category);
    if (candidates.length === 0) return undefined;
    if (card.supersedesId) {
        const byId = candidates.find(task => task.id === card.supersedesId);
        if (byId) return byId;
    }
    let best: MemoryEntry | undefined;
    let bestScore = TASK_RESOLVE_MATCH_THRESHOLD;
    for (const task of candidates) {
        const score = keywordOverlapRatio(card.content, task.content);
        if (score > bestScore) {
            bestScore = score;
            best = task;
        }
    }
    return best;
}

function dominantSourceOf(entries: NativeTimelineEntry[]): MemoryEntry["sourceApp"] {
    const counts = new Map<string, number>();
    for (const entry of entries) {
        counts.set(entry.sourceApp, (counts.get(entry.sourceApp) || 0) + 1);
    }
    let dominant = "chat";
    let maxCount = 0;
    for (const [source, count] of counts) {
        if (count > maxCount) { dominant = source; maxCount = count; }
    }
    return dominant as MemoryEntry["sourceApp"];
}

async function safeEmbedding(
    content: string,
    apiConfig: NonNullable<ReturnType<typeof resolveAuxiliaryApiConfig>>,
): Promise<number[] | undefined> {
    try {
        return await generateEmbedding(content, apiConfig) ?? undefined;
    } catch {
        return undefined;
    }
}

function readNumber(value: unknown): number | undefined {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim()) {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return undefined;
}

function clampRange(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function normalizeContent(content: string): string {
    return content.replace(/\s+/g, "").trim();
}

/** 把关系里程碑等重要记忆提升为自动锚点；与手写锚点同内容时跳过。 */
async function promoteToAnchor(entry: MemoryEntry): Promise<void> {
    const anchors = await loadAnchors(entry.characterId);
    const now = new Date().toISOString();
    const eventAt = entry.eventStartAt ?? entry.recordedAt ?? entry.createdAt;
    const content = entry.content;
    const existing = anchors.find(anchor => anchor.sourceMemoryId === entry.id);
    if (existing) {
        if (existing.content === content) return;
        await saveAnchor({
            ...existing,
            content,
            category: entry.category,
            valence: entry.valence,
            arousal: entry.arousal,
            sourceMemoryId: entry.id,
            eventAt,
            updatedAt: now,
        });
        return;
    }

    const signature = normalizeContent(content);
    if (anchors.some(anchor => normalizeContent(anchor.content) === signature)) return;

    await saveAnchor({
        id: `mem_anchor_auto_${entry.id}`,
        characterId: entry.characterId,
        content,
        category: entry.category,
        valence: entry.valence,
        arousal: entry.arousal,
        source: "auto",
        sourceMemoryId: entry.id,
        eventAt,
        createdAt: now,
        updatedAt: now,
        order: 1000 + anchors.filter(anchor => anchor.source === "auto").length,
    });
}

function memorySignature(entry: MemoryEntry): string {
    return `${resolveMemoryCategory(entry)}|${normalizeContent(entry.content)}`;
}

function truncateText(text: string, max: number): string {
    const clean = text.replace(/\s+/g, " ").trim();
    return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}
