import type { MemoryCategory, MemoryEntry } from "./memory-types";
import { DEFAULT_CORE_MEMORY_PROMPT, MEMORY_CATEGORY_LABELS, resolveMemoryCategory, resolveMemoryStatus } from "./memory-types";
import {
    loadMemoryConfig,
    loadMemoryEntriesByType,
    loadAnchors,
    saveAnchor,
    deleteAutoAnchors,
    saveMemoryEntry,
    deleteMemoryEntries,
    getCoreMemoryCounter,
    resetCoreMemoryCounter,
    getLastCoreSummarizedTimestamp,
    setLastCoreSummarizedTimestamp,
    DeletedMemorySourceError,
} from "./memory-storage";
import { resolveAuxiliaryApiConfig, resolveUserIdentity } from "./settings-storage";
import { loadCharacters } from "./character-storage";
import { getRelationshipPromptSection } from "./relationship-service";
import { simpleLLMCall } from "./api-helpers";

const coreBuildingSet = new Set<string>();
/** 每个角色最多保留的核心档案份数，超出后删除最旧的记录。 */
const MAX_CORE_ARCHIVES = 5;

/** 锚点提取提示词：由程序内部使用，不暴露给用户编辑。 */
const ANCHOR_EXTRACTION_PROMPT = `你是一个记忆锚点整理助手。请从下面已经总结好的长期记忆里，提取必须始终记住的具体事实，作为角色记忆的「锚点」。

角色：{{char}}
用户称呼：{{userName}}

已总结的重要记忆：
{{memories}}

已有手写锚点（不要重复这些内容）：
{{manualAnchors}}

要求：
- 只输出锚点列表，每行一条，用「- 」开头，不要标题、解释或代码块
- 每条锚点前用「[M编号]」标注来源记忆，例如「- [M3] 两人第一次接吻」；无法确定来源时省略编号
- 只提取必须始终记住的具体事实：初吻、第一次亲密、表白、在一起、交往纪念日、见家长、同居、订婚、结婚、离婚、重要承诺等
- 一条只写一件事，写清是谁和谁
- 锚点卡片会单独显示来源事件时间，正文不要复述这个锚点自身的日期
- 只有日期本身就是需要记住的事实（生日、纪念日、约定日期），或正文提到另一天时，才写绝对日期（如 2026-11-21）；不要用「今天」「昨天」「上周」这类相对时间
- 与具体时间无关的长期事实可以不写日期
- 每条 10-50 字
- 没有可提取的内容输出「无」
- 不要重复已有手写锚点

锚点：`;

type CoreTimelineItem = {
    id: string;
    timestamp: string;
    content: string;
    category: MemoryCategory;
    sourceApp: MemoryEntry["sourceApp"];
    sourceSessionIds: string[];
    sourceEntryKeys: string[];
    sourceEventKeys: string[];
};

function formatCoreTimelineForSummarization(
    entries: CoreTimelineItem[],
): { eventsText: string; earliest: string; latest: string; count: number } | null {
    if (entries.length === 0) return null;
    return {
        eventsText: entries.map(entry => `- [${MEMORY_CATEGORY_LABELS[entry.category]}] ${entry.content}`).join("\n"),
        earliest: entries[0].timestamp,
        latest: entries[entries.length - 1].timestamp,
        count: entries.length,
    };
}

export async function runCoreMemoryPipeline(
    characterId: string,
    characterName: string,
    options?: {
        force?: boolean;
        /** 显式指定本次参与总结的长期记忆；传入后不再按水位线过滤。 */
        entries?: MemoryEntry[];
        /** 结束后是否重建锚点；分批更新时中途传 false。 */
        rebuildAnchors?: boolean;
    },
): Promise<{ success: boolean; error?: string; rebuiltCount?: number; anchorCount?: number; anchorError?: string }> {
    const config = loadMemoryConfig();
    const allLongTermEntries = options?.entries ?? await loadMemoryEntriesByType(characterId, "long_term");

    if (allLongTermEntries.length === 0) {
        return { success: false, error: "没有可用于总结核心记忆的长期记忆" };
    }

    // 滚动档案：核心层只保留一份当前档案，重建时把所有 active 档案作为基础合并。
    const activeCores = (await loadMemoryEntriesByType(characterId, "core"))
        .filter(entry => resolveMemoryStatus(entry) === "active")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    const apiConfig = resolveAuxiliaryApiConfig("memorySummaryApiConfigId");
    if (!apiConfig) {
        return { success: false, error: "未配置记忆总结 API（请在绑定配置 → 辅助API绑定中设置）" };
    }

    const afterTimestamp = options?.entries
        ? undefined
        : (options?.force ? undefined : (getLastCoreSummarizedTimestamp(characterId) ?? undefined));
    const entries = allLongTermEntries
        .filter(entry => !afterTimestamp || entry.createdAt > afterTimestamp)
        .map(entry => ({
            id: entry.id,
            timestamp: entry.eventStartAt ?? entry.createdAt,
            content: entry.content,
            category: resolveMemoryCategory(entry),
            sourceApp: entry.sourceApp,
            sourceSessionIds: Array.isArray(entry.metadata?.sourceSessionIds)
                ? entry.metadata.sourceSessionIds.map(String)
                : [],
            sourceEntryKeys: Array.isArray(entry.metadata?.sourceEntryKeys) ? entry.metadata.sourceEntryKeys.filter((key): key is string => typeof key === "string") : [],
            sourceEventKeys: Array.isArray(entry.metadata?.sourceEventKeys) ? entry.metadata.sourceEventKeys.filter((key): key is string => typeof key === "string") : [],
        }))
        .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    if (entries.length === 0) {
        if (!options?.force) resetCoreMemoryCounter(characterId);
        return { success: false, error: "没有新的长期记忆需要总结" };
    }

    const formatted = formatCoreTimelineForSummarization(entries);
    if (!formatted) return { success: false, error: "格式化核心记忆数据失败" };

    const { eventsText, earliest, latest } = formatted;
    const promptTemplate = config.coreMemoryPrompt?.trim() || DEFAULT_CORE_MEMORY_PROMPT;
    const currentCoreText = activeCores.map(entry => entry.content.trim()).filter(Boolean).join("\n") || "（无）";
    // 人设用于判断角色如何看自己、如何看待用户；过长时截断，避免挤占提示词预算。
    const character = loadCharacters().find(item => item.id === characterId);
    // 关系更新补丁一并给模型看，核心档案的「当前关系」以它为准，不再复述阶段与里程碑。
    const relationshipSection = getRelationshipPromptSection(characterId);
    const charProfileText = [character?.persona, character?.personality, relationshipSection]
        .map(text => text?.trim())
        .filter((text): text is string => Boolean(text))
        .join("\n")
        .slice(0, 1600) || "（未提供）";
    const userName = resolveUserIdentity(characterId)?.name || "用户";
    let prompt = promptTemplate
        .replace(/\{\{char\}\}/gi, characterName)
        .replace(/\{\{earliest\}\}/gi, earliest)
        .replace(/\{\{latest\}\}/gi, latest)
        .replace(/\{\{events\}\}/gi, eventsText)
        .replace(/\{\{longTermMemories\}\}/gi, eventsText)
        .replace(/\{\{currentCore\}\}/gi, currentCoreText)
        .replace(/\{\{currentCoreArchive\}\}/gi, currentCoreText)
        .replace(/\{\{userName\}\}/gi, () => userName)
        .replace(/\{\{charProfile\}\}/gi, () => charProfileText);
    // 自定义 prompt 没有 {{currentCore}} 时补上旧档案，避免滚动合并丢信息。
    if (!/\{\{\s*currentCore(Archive)?\s*\}\}/i.test(promptTemplate) && activeCores.length > 0) {
        prompt += `\n\n当前核心档案（请在此基础上合并更新，输出完整档案）：\n${currentCoreText}`;
    }

    const result = await simpleLLMCall(
        apiConfig,
        [{ role: "user", content: prompt }],
        { temperature: 0.3 },
    );

    if (!result.content) {
        return { success: false, error: result.error || "核心记忆总结失败" };
    }
    if (result.wasTruncated) {
        return { success: false, error: "核心记忆总结结果疑似被截断，已取消入库，请稍后重试" };
    }

    const summary = result.content.trim();
    if (!summary) {
        return { success: false, error: "核心记忆总结结果为空" };
    }

    const now = new Date().toISOString();
    const sourceCounts = new Map<string, number>();
    for (const entry of entries) {
        sourceCounts.set(entry.sourceApp, (sourceCounts.get(entry.sourceApp) || 0) + 1);
    }
    let dominantSource: MemoryEntry["sourceApp"] = "chat";
    let maxCount = 0;
    for (const [src, count] of sourceCounts) {
        if (count > maxCount) {
            dominantSource = src as MemoryEntry["sourceApp"];
            maxCount = count;
        }
    }
    const sourceSessionIds = Array.from(new Set(entries.flatMap(entry => entry.sourceSessionIds)));

    const coreEntry: MemoryEntry = {
        id: `mem_core_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        characterId,
        sourceApp: dominantSource,
        type: "core",
        content: summary,
        importance: 0.95,
        createdAt: now,
        updatedAt: now,
        // 核心档案归入关系类，作为当前关系阶段的高权重记忆。
        category: "relationship",
        status: "active",
        confidence: 0.9,
        recordedAt: now,
        eventStartAt: earliest,
        ...(latest !== earliest ? { eventEndAt: latest } : {}),
        ...(activeCores.length ? { supersedesId: activeCores[activeCores.length - 1].id } : {}),
        metadata: {
            summarizedLongTermEntries: entries.length,
            timeSpan: `${earliest} ~ ${latest}`,
            sourceSessionIds,
            sourceMemoryIds: entries.map(entry => entry.id),
            ...(activeCores.length ? { previousCoreIds: activeCores.map(entry => entry.id) } : {}),
            // Only claim complete exact provenance when every input has it; otherwise retain the legacy session fallback.
            ...(entries.every(entry => entry.sourceEntryKeys.length > 0)
                ? { sourceEntryKeys: [...new Set(entries.flatMap(entry => entry.sourceEntryKeys))], sourceEventKeys: [...new Set(entries.flatMap(entry => entry.sourceEventKeys))] } : {}),
        },
    };
    try { await saveMemoryEntry(coreEntry); }
    catch (error) {
        if (error instanceof DeletedMemorySourceError) return { success: false, error: error.message };
        throw error;
    }

    // 旧档案全部标记为被取代，保证核心层始终只有一份当前档案。
    for (const previous of activeCores) {
        try {
            await saveMemoryEntry({
                ...previous,
                status: "superseded",
                updatedAt: now,
                metadata: {
                    ...(previous.metadata ?? {}),
                    supersededBy: coreEntry.id,
                },
            });
        } catch (error) {
            console.warn("[CoreMemory] Failed to supersede previous archive:", error);
        }
    }

    // 核心档案只保留最近 5 份，超出时删除最旧的记录；注入时只取最新一份。
    const coreHistory = (await loadMemoryEntriesByType(characterId, "core"))
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const overflow = coreHistory.slice(0, Math.max(0, coreHistory.length - MAX_CORE_ARCHIVES));
    if (overflow.length > 0) {
        try {
            await deleteMemoryEntries(overflow.map(entry => entry.id));
        } catch (error) {
            console.warn("[CoreMemory] Failed to prune old core archives:", error);
        }
    }

    setLastCoreSummarizedTimestamp(characterId, latest);
    if (!options?.force) {
        resetCoreMemoryCounter(characterId);
    }

    // 分批更新时，中途批次只生成核心档案版本，锚点留到最后一批统一重建。
    if (options?.rebuildAnchors === false) {
        return { success: true, rebuiltCount: 1 };
    }

    // 锚点与核心档案同批生成：从全部已总结的关系记忆里重新提取，替换旧的自动锚点。
    const anchorResult = await rebuildAutoAnchors(characterId, characterName, apiConfig);
    if (anchorResult.error) {
        console.warn("[CoreMemory] Anchor rebuild failed:", anchorResult.error);
    }

    return { success: true, rebuiltCount: 1, anchorCount: anchorResult.count, anchorError: anchorResult.error };
}

/**
 * 手动重建：把还没进入核心档案的新长期记忆，按「核心档案与锚点总结间隔」分批，
 * 从旧到新逐批滚动更新，每批生成一个核心档案版本，最后统一重建锚点。
 */
export async function runIncrementalCoreRebuild(
    characterId: string,
    characterName: string,
    onProgress?: (done: number, total: number) => void,
): Promise<{ success: boolean; error?: string; versions?: number; anchorCount?: number; anchorError?: string }> {
    const config = loadMemoryConfig();
    // 间隔的单位是「记忆总结次数」：同一批总结写入的条目 createdAt 相同，按批次分组。
    const batchCount = Math.max(1, Math.round(config.coreSummarizationInterval || 5));
    const afterTimestamp = getLastCoreSummarizedTimestamp(characterId) ?? undefined;
    const watermarkMs = afterTimestamp ? Date.parse(afterTimestamp) : NaN;
    const eventEnd = (entry: MemoryEntry) => entry.eventEndAt ?? entry.eventStartAt ?? entry.recordedAt ?? entry.createdAt;
    // 水位线是事件时间，不能拿来和总结的 createdAt 比较；以事件结束时间判断是否已被核心档案覆盖。
    const pending = (await loadMemoryEntriesByType(characterId, "long_term"))
        .filter(entry => {
            if (!Number.isFinite(watermarkMs)) return true;
            const endMs = Date.parse(eventEnd(entry));
            return !Number.isFinite(endMs) || endMs > watermarkMs;
        });

    if (pending.length === 0) {
        return { success: false, error: "没有新的长期记忆需要总结" };
    }

    // 按总结批次分组（同一批 createdAt 相同），再按总结先后排序。
    const groupMap = new Map<string, MemoryEntry[]>();
    for (const entry of pending) {
        const list = groupMap.get(entry.createdAt);
        if (list) list.push(entry);
        else groupMap.set(entry.createdAt, [entry]);
    }
    const summaryGroups: MemoryEntry[][] = [...groupMap.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, list]) => [...list].sort((a, b) => String(eventEnd(a)).localeCompare(String(eventEnd(b)))));

    // 只处理凑满 N 次的分组；余数留到下一次总结继续累计，与自动触发规则一致。
    const total = Math.floor(summaryGroups.length / batchCount);
    if (total === 0) {
        return {
            success: false,
            error: `当前只有 ${summaryGroups.length} 次记忆总结，不足 ${batchCount} 次，等累积到 ${batchCount} 次后再更新`,
        };
    }
    let versions = 0;
    let last: { anchorCount?: number; anchorError?: string } | null = null;
    for (let index = 0; index < total; index++) {
        onProgress?.(index, total);
        const chunk = summaryGroups.slice(index * batchCount, (index + 1) * batchCount).flat();
        const result = await runCoreMemoryPipeline(characterId, characterName, {
            entries: chunk,
            rebuildAnchors: index === total - 1,
        });
        if (!result.success) {
            return {
                success: versions > 0,
                error: versions > 0 ? `已更新 ${versions} 个版本，后续批次失败：${result.error ?? "未知错误"}` : result.error,
                versions,
                anchorCount: last?.anchorCount,
                anchorError: last?.anchorError,
            };
        }
        versions += 1;
        last = result;
        onProgress?.(index + 1, total);
    }
    return { success: true, versions, anchorCount: last?.anchorCount, anchorError: last?.anchorError };
}

type MemoryApiConfig = Parameters<typeof simpleLLMCall>[0];

/** 从全部已总结的关系记忆中提取自动锚点，保留手写锚点。 */
async function rebuildAutoAnchors(
    characterId: string,
    characterName: string,
    apiConfig: MemoryApiConfig,
): Promise<{ count: number; error?: string }> {
    const relationshipEntries = (await loadMemoryEntriesByType(characterId, "long_term"))
        .filter(entry => resolveMemoryStatus(entry) === "active")
        .filter(entry => resolveMemoryCategory(entry) === "relationship")
        // 记忆很多时优先保留高重要度的关系节点，再按时间正序交给模型。
        .sort((a, b) => b.importance - a.importance)
        .slice(0, 200)
        .sort((a, b) => String(a.eventStartAt ?? a.createdAt).localeCompare(String(b.eventStartAt ?? b.createdAt)));
    if (relationshipEntries.length === 0) {
        await deleteAutoAnchors(characterId);
        return { count: 0 };
    }

    const existingAnchors = await loadAnchors(characterId);
    const manualAnchors = existingAnchors.filter(anchor => anchor.source !== "auto");
    const manualSignatures = new Set(manualAnchors.map(anchor => normalizeAnchorContent(anchor.content)));
    const memoriesText = relationshipEntries
        .map((entry, index) => {
            const time = entry.eventStartAt ?? entry.recordedAt ?? entry.createdAt;
            const date = time ? String(time).slice(0, 10) : "";
            return `- [M${index + 1}${date ? ` · ${date}` : ""}] ${entry.content}`;
        })
        .join("\n");
    const manualText = manualAnchors.length > 0
        ? manualAnchors.map(anchor => `- ${anchor.content}`).join("\n")
        : "（无）";
    const userName = resolveUserIdentity(characterId)?.name || "用户";
    const prompt = ANCHOR_EXTRACTION_PROMPT
        .replace(/\{\{char\}\}/gi, characterName)
        .replace(/\{\{userName\}\}/gi, () => userName)
        .replace(/\{\{memories\}\}/gi, () => memoriesText)
        .replace(/\{\{manualAnchors\}\}/gi, () => manualText);

    const result = await simpleLLMCall(
        apiConfig,
        [{ role: "user", content: prompt }],
        { temperature: 0.2 },
    );
    if (!result.content) {
        return { count: 0, error: result.error || "锚点生成失败" };
    }
    if (result.wasTruncated) {
        return { count: 0, error: "锚点生成结果疑似被截断，已保留原有锚点" };
    }

    const anchors = parseAnchorResponse(result.content, manualSignatures);
    // 模型明确回答「无」时才清空自动锚点；解析失败时保留原有锚点，避免误删。
    if (anchors.length === 0 && !/^\s*(?:[-*•]\s*)?无\s*$/m.test(result.content)) {
        return { count: 0, error: "锚点生成结果无法解析，已保留原有锚点" };
    }
    await deleteAutoAnchors(characterId);
    const now = new Date().toISOString();
    let count = 0;
    for (let index = 0; index < anchors.length; index++) {
        const anchor = anchors[index];
        // 优先用模型标注的来源编号，其次按内容相似度匹配，保证自动锚点能带上事件时间。
        const source = (typeof anchor.memoryIndex === "number" ? relationshipEntries[anchor.memoryIndex] : undefined)
            ?? matchAnchorSourceMemory(anchor.content, relationshipEntries);
        const eventAt = source ? source.eventStartAt ?? source.recordedAt ?? source.createdAt : undefined;
        try {
            await saveAnchor({
                id: `mem_anchor_auto_core_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 6)}`,
                characterId,
                content: anchor.content,
                category: "relationship",
                source: "auto",
                createdAt: now,
                updatedAt: now,
                order: 1000 + index,
                ...(source
                    ? { sourceMemoryId: source.id, eventAt }
                    : {}),
            });
            count += 1;
        } catch (error) {
            console.warn("[CoreMemory] Save auto anchor failed:", error);
        }
    }
    return { count };
}

type ParsedAnchor = { content: string; memoryIndex?: number };

function parseAnchorResponse(text: string, skip: Set<string>): ParsedAnchor[] {
    const seen = new Set(skip);
    const anchors: ParsedAnchor[] = [];
    for (const raw of text.split(/\r?\n/)) {
        let line = raw.trim();
        if (!line) continue;
        line = line
            .replace(/^\*{0,2}锚点\*{0,2}\s*[:：]\s*/, "")
            .replace(/^[-*•]\s*/, "")
            .replace(/^\d+[.、)]\s*/, "")
            .replace(/^\[(关系|事实|事件)\]\s*/, "")
            .trim();
        if (!line || line === "无") continue;
        if (/^锚点\s*[:：]?$/.test(line)) continue;
        // 可选的来源编号：[M3] / [3]，用于把锚点映射回来源记忆的事件时间。
        let memoryIndex: number | undefined;
        const sourceMatch = line.match(/^\[M?(\d+)\]\s*/i);
        if (sourceMatch) {
            memoryIndex = Number(sourceMatch[1]) - 1;
            line = line.slice(sourceMatch[0].length).replace(/^[:：\s]+/, "").trim();
        }
        if (line.length < 4 || line.length > 120) continue;
        const signature = normalizeAnchorContent(line);
        if (!signature || seen.has(signature)) continue;
        seen.add(signature);
        anchors.push({ content: line, memoryIndex });
    }
    return anchors;
}

function normalizeAnchorContent(content: string): string {
    return content.replace(/[\s，。,.！!？?：:；;、"'“”‘’（）()\-—]/g, "");
}

function anchorBigrams(content: string): Set<string> {
    const cleaned = normalizeAnchorContent(content);
    const grams = new Set<string>();
    for (let index = 0; index < cleaned.length - 1; index++) {
        grams.add(cleaned.slice(index, index + 2));
    }
    return grams;
}

/** 锚点没有可用的来源编号时，按字符二元组重合度匹配最接近的关系记忆。 */
function matchAnchorSourceMemory(content: string, entries: MemoryEntry[]): MemoryEntry | undefined {
    const target = anchorBigrams(content);
    if (target.size === 0) return undefined;
    let best: MemoryEntry | undefined;
    let bestScore = 0;
    for (const entry of entries) {
        const candidate = anchorBigrams(entry.content);
        let overlap = 0;
        for (const gram of target) {
            if (candidate.has(gram)) overlap += 1;
        }
        const score = overlap / target.size;
        if (score > bestScore) {
            bestScore = score;
            best = entry;
        }
    }
    return bestScore >= 0.34 ? best : undefined;
}

export async function maybeRunCoreMemoryPipeline(
    characterId: string,
    characterName: string,
): Promise<void> {
    const config = loadMemoryConfig();
    if (!config.autoBuildCoreEnabled) return;

    const counter = getCoreMemoryCounter(characterId);
    if (counter < config.coreSummarizationInterval) return;

    if (coreBuildingSet.has(characterId)) return;
    coreBuildingSet.add(characterId);
    try {
        const result = await runCoreMemoryPipeline(characterId, characterName);
        if (!result.success) {
            console.warn("[CoreMemory] Auto summary failed:", result.error);
        }
    } finally {
        coreBuildingSet.delete(characterId);
    }
}
