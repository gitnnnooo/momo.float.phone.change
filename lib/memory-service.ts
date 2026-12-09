// lib/memory-service.ts
// High-level memory orchestration: retrieval, layered recall, decay scoring, opening surfacing.

import type { AnchorEntry, AttachmentStyle, MemoryCategory, MemoryConfig, MemoryEntry } from "./memory-types";
import { resolveMemoryCategory, resolveMemoryStatus } from "./memory-types";
import {
    loadAnchors,
    loadAttachmentStyle,
    loadMemoryEntriesByType,
    updateMemoryEmbedding,
    isMemoryInCooldown,
    markMemoriesSurfaced,
    getMemorySurfaceCount,
    MEMORY_DIGESTED_SURFACE_COUNT,
} from "./memory-storage";
import { loadChatMessages, loadChatSessions } from "./chat-storage";
import { computeEmotionIntensity, computeMemoryDecay, computeMemoryFreshness } from "./memory-decay";
import { resolveAuxiliaryApiConfig } from "./settings-storage";
import { generateEmbedding, resolveEmbeddingModel, cosineSimilarity, keywordOverlapRatio } from "./memory-embedding";
import { estimateTokens } from "./token-counter";

/** 综合分权重：语义 0.45 + 重要度 0.20 + 情绪强度 0.15 + 未解决 0.10 + 时间新鲜度 0.10 */
const SCORE_WEIGHTS = {
    semantic: 0.45,
    importance: 0.20,
    emotion: 0.15,
    unresolved: 0.10,
    freshness: 0.10,
};

/** 长期记忆保底类别：每类至少保留一条，避免情绪类霸占全部预算。 */
const LONG_TERM_QUOTA_CATEGORIES: MemoryCategory[] = ["relationship", "fact", "event", "thread"];

/** 开头浮现：同一记忆 24 小时内不重复浮现。 */
const OPENING_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const OPENING_MAX_ITEMS = 3;
const OPENING_TOKEN_BUDGET = 320;
/** 情绪 / 关系记忆的开头浮现门槛。 */
const OPENING_SCORE_THRESHOLD = 0.6;
const OPENING_RELATIONSHIP_IMPORTANCE = 0.7;
/** 每轮最多补几条向量，避免拖慢后台。 */
const EMBEDDING_BACKFILL_LIMIT = 8;
/** 当前情绪状态：取最近 N 条情绪记忆，按 2 天半衰期加权。 */
const EMOTION_STATE_SAMPLE_SIZE = 8;
const EMOTION_STATE_HALF_LIFE_DAYS = 2;
/** 开头浮现时，与当前情绪越接近的记忆加分越多。 */
const OPENING_EMOTION_RESONANCE_WEIGHT = 0.15;
/** 当前情绪状态缓存时长：情绪变化慢，短 TTL 即可，避免每条消息重复全量读取长期记忆。 */
const EMOTION_STATE_CACHE_TTL_MS = 30 * 1000;

/** 轻量驱力：只做「想念」「挂念」，醒来时段不计入沉默时长。 */
const IMPULSE_CONTEXT_TTL_MS = 60 * 1000;
const IMPULSE_MAX_ITEMS = 2;
/** 安静时段：这段时间视为睡觉，不计入「想念」的清醒间隔。 */
const QUIET_START_MINUTES = 23 * 60 + 30;
const QUIET_END_MINUTES = 7 * 60 + 30;
/** 想念阈值（清醒小时）：普通角色，按依恋倾向乘系数。 */
const MISS_THRESHOLD_HOURS = [12, 24, 72, 168];
const ATTACHMENT_MULTIPLIER: Record<Exclude<AttachmentStyle, "off">, number> = {
    clingy: 0.6,
    normal: 1,
    aloof: 1.8,
};
/** 挂念：未完成待办/线索至少放置这么久才主动提起。 */
const WORRY_MIN_AGE_MS = 2 * 24 * 60 * 60 * 1000;
const WORRY_MIN_IMPORTANCE = 0.6;

/** 每个角色的当前情绪状态缓存。 */
const emotionStateCache = new Map<string, { state: CurrentEmotionState | null; at: number }>();

/** 正在后台补向量的角色，避免重复任务。 */
const embeddingBackfillSet = new Set<string>();

/**
 * Retrieve relevant long-term memories for prompt injection.
 * 分层召回：
 *   1. 未完成待办 → 始终全量注入，不参与普通预算
 *   2. 其余活跃记忆 → 综合分排序（语义 / 重要度 / 情绪 / 未解决 / 新鲜度）
 * 向量不可用时自动退化为关键词匹配；embedding 缺失时后台异步补齐。
 */
export async function retrieveMemoriesForPrompt(
    characterId: string,
    currentContext: string,
    config: MemoryConfig
): Promise<MemoryEntry[]> {
    const activeEntries = (await loadMemoryEntriesByType(characterId, "long_term"))
        .filter(entry => resolveMemoryStatus(entry) === "active");
    if (activeEntries.length === 0) return [];

    const todos = activeEntries.filter(entry => resolveMemoryCategory(entry) === "todo");
    const others = activeEntries.filter(entry => resolveMemoryCategory(entry) !== "todo");
    const query = currentContext.trim();

    // 没有话题上下文时只注入待办，避免无关记忆污染提示词。
    if (!query) return sortByImportance(todos);

    const embeddingApiConfig = config.vectorRecallEnabled ? resolveAuxiliaryApiConfig("embeddingApiConfigId") : null;
    const embeddingReady = Boolean(embeddingApiConfig && resolveEmbeddingModel(embeddingApiConfig));

    // 旧记忆缺少向量时后台异步补齐，不阻塞本轮提示词。
    if (embeddingReady && embeddingApiConfig) {
        scheduleEmbeddingBackfill(characterId, activeEntries, embeddingApiConfig);
    }

    // 只有已有向量时才生成查询向量；否则直接用关键词打分。
    const hasAnyEmbedding = others.some(entry => entry.embedding && entry.embedding.length > 0);
    const queryEmbedding = embeddingReady && embeddingApiConfig && hasAnyEmbedding
        ? await generateEmbedding(query, embeddingApiConfig)
        : null;

    const scored = others
        .map(entry => ({
            entry,
            score: scoreMemory(entry, query, queryEmbedding),
        }))
        .sort((a, b) => b.score - a.score)
        .map(item => item.entry);

    const sortedTodos = sortByImportance(todos);
    const todoTokens = totalTokens(sortedTodos);
    if (todoTokens >= config.longTermTokenBudget) return sortedTodos;

    // 先按相关性与分类保底选出记忆，再按事件时间正序展示，让模型读到连贯的时间线。
    const selected = selectLongTermEntries(scored, config.longTermTokenBudget - todoTokens);
    return [...sortedTodos, ...selected.sort(compareEventTimeAsc)];
}

export async function retrieveCoreMemoriesForPrompt(
    characterId: string,
    config: MemoryConfig,
    options?: { includeImpulses?: boolean },
): Promise<MemoryEntry[]> {
    // 手写锚点独立存储，但作为固定核心记忆始终注入（排在最前，不衰减）。
    const [allCoreEntries, anchors, emotionState, impulseEntries] = await Promise.all([
        loadMemoryEntriesByType(characterId, "core"),
        loadAnchors(characterId),
        getCurrentEmotionState(characterId),
        options?.includeImpulses ? buildImpulseEntries(characterId) : Promise.resolve([]),
    ]);
    // 核心档案只注入最新一份，历史档案仅用于回溯查看。
    const coreEntries = allCoreEntries
        .filter(entry => resolveMemoryStatus(entry) === "active")
        .sort((a, b) => String(b.updatedAt ?? b.createdAt).localeCompare(String(a.updatedAt ?? a.createdAt)))
        .slice(0, 1);
    const pinnedEntries = anchors.map(anchorToPinnedEntry);
    const stateEntries = emotionState ? [buildEmotionStateEntry(characterId, emotionState)] : [];
    const pinnedTokens = pinnedEntries.reduce((sum, entry) => sum + estimateTokens(entry.content) + 4, 0);
    const stateTokens = stateEntries.reduce((sum, entry) => sum + estimateTokens(entry.content) + 4, 0);
    // 预算不足时先丢驱力，保证锚点、此刻情绪与核心档案仍然可用。
    const impulseTokens = impulseEntries.reduce((sum, entry) => sum + estimateTokens(entry.content) + 4, 0);
    const keptImpulses = pinnedTokens + stateTokens + impulseTokens <= config.coreMemoryTokenBudget
        ? impulseEntries
        : [];
    const usedByImpulses = keptImpulses.reduce((sum, entry) => sum + estimateTokens(entry.content) + 4, 0);
    if (coreEntries.length === 0) return [...pinnedEntries, ...stateEntries, ...keptImpulses];

    return [
        ...pinnedEntries,
        ...stateEntries,
        ...keptImpulses,
        ...fillByBudget(coreEntries, Math.max(0, config.coreMemoryTokenBudget - pinnedTokens - stateTokens - usedByImpulses)),
    ];
}

/**
 * 对话开头自动浮现：高权重情绪记忆与近期关系记忆，带 24 小时冷却。
 * 由聊天引擎在会话还没有任何助手回复时调用。
 */
export async function retrieveOpeningMemoriesForPrompt(
    characterId: string,
    config: MemoryConfig,
    options?: { markSurfaced?: boolean; emotionState?: CurrentEmotionState | null },
): Promise<MemoryEntry[]> {
    // 当前情绪状态用于共振排序：越贴近此刻心情的记忆越容易先浮现。
    const [allEntries, emotionState] = await Promise.all([
        loadMemoryEntriesByType(characterId, "long_term"),
        options?.emotionState !== undefined
            ? Promise.resolve(options.emotionState)
            : getCurrentEmotionState(characterId),
    ]);
    const entries = allEntries
        .filter(entry => resolveMemoryStatus(entry) === "active")
        .filter(entry => isOpeningCandidate(entry, emotionState))
        .filter(entry => !isMemoryInCooldown(characterId, entry.id, OPENING_COOLDOWN_MS))
        // 已经反复浮现过的记忆视为「已消化」，不再被动出现，但仍可被正常召回。
        .filter(entry => getMemorySurfaceCount(characterId, entry.id) < MEMORY_DIGESTED_SURFACE_COUNT)
        .sort((a, b) => openingScore(b, emotionState) - openingScore(a, emotionState) || compareEventTimeDesc(a, b));

    const budget = Math.min(OPENING_TOKEN_BUDGET, config.longTermTokenBudget);
    const selected = fillByBudget(entries, budget).slice(0, OPENING_MAX_ITEMS);
    if (selected.length > 0 && options?.markSurfaced !== false) {
        markMemoriesSurfaced(characterId, selected.map(entry => entry.id));
    }
    return selected;
}

// ── 当前情绪状态 ──

export type CurrentEmotionState = {
    valence: number;
    arousal: number;
    sampleCount: number;
    latestAt?: string;
    /** 权重最高的情绪记忆内容，用于说明「因为什么」。 */
    topContents?: string[];
};

/**
 * 用最近的情绪记忆估算「此刻」的情绪状态：
 * 越近的权重越高（2 天半衰期），情绪越强的记录权重略高。
 * 结果按角色缓存 30 秒，避免同一条消息内多次全量读取长期记忆。
 */
export async function getCurrentEmotionState(characterId: string): Promise<CurrentEmotionState | null> {
    const cached = emotionStateCache.get(characterId);
    if (cached && Date.now() - cached.at < EMOTION_STATE_CACHE_TTL_MS) {
        return cached.state;
    }
    const state = await computeCurrentEmotionState(characterId);
    emotionStateCache.set(characterId, { state, at: Date.now() });
    return state;
}

/** 供总结完成后手动失效缓存（可选，短 TTL 已足够，通常无需调用）。 */
export function invalidateEmotionStateCache(characterId: string): void {
    emotionStateCache.delete(characterId);
}

async function computeCurrentEmotionState(characterId: string): Promise<CurrentEmotionState | null> {
    const entries = (await loadMemoryEntriesByType(characterId, "long_term"))
        .filter(entry => resolveMemoryStatus(entry) === "active")
        .filter(entry => resolveMemoryCategory(entry) === "emotion");
    if (entries.length === 0) return null;

    const now = Date.now();
    const samples = entries
        .map(entry => ({
            entry,
            time: new Date(entry.eventStartAt || entry.recordedAt || entry.createdAt).getTime(),
        }))
        .filter(sample => Number.isFinite(sample.time))
        .sort((a, b) => b.time - a.time)
        .slice(0, EMOTION_STATE_SAMPLE_SIZE);
    if (samples.length === 0) return null;

    let totalWeight = 0;
    let valence = 0;
    let arousal = 0;
    const weighted: Array<{ entry: MemoryEntry; weight: number }> = [];
    for (const { entry, time } of samples) {
        const ageDays = Math.max(0, (now - time) / 86400000);
        const recency = Math.pow(0.5, ageDays / EMOTION_STATE_HALF_LIFE_DAYS);
        const weight = recency * (0.5 + 0.5 * clamp01(entry.arousal ?? 0.5));
        totalWeight += weight;
        valence += weight * (entry.valence ?? 0);
        arousal += weight * (entry.arousal ?? 0.5);
        weighted.push({ entry, weight });
    }
    if (totalWeight <= 0) return null;

    const latest = samples[0].entry;
    return {
        valence: Math.min(1, Math.max(-1, valence / totalWeight)),
        arousal: clamp01(arousal / totalWeight),
        sampleCount: samples.length,
        latestAt: latest.eventStartAt || latest.recordedAt || latest.createdAt,
        topContents: weighted
            .sort((a, b) => b.weight - a.weight)
            .slice(0, 2)
            .map(item => item.entry.content?.trim())
            .filter((content): content is string => Boolean(content)),
    };
}

/** 当前情绪 → 一条只读核心记忆视图，注入格式为 `- [此刻情绪] ...`。 */
function buildEmotionStateEntry(characterId: string, state: CurrentEmotionState): MemoryEntry {
    const stamp = state.latestAt ?? new Date().toISOString();
    const cause = state.topContents?.[0]?.replace(/\s+/g, " ").trim();
    const content = `整体${describeEmotionValence(state.valence)}，强度${describeEmotionArousal(state.arousal)}；${describeEmotionTendency(state.valence, state.arousal)}。${cause ? `来由：${truncateText(cause, 60)}` : ""}`;
    return {
        id: `mem_emotion_state_${characterId}`,
        characterId,
        sourceApp: "chat",
        type: "core",
        content,
        importance: 0.8,
        createdAt: stamp,
        updatedAt: stamp,
        category: "emotion",
        valence: state.valence,
        arousal: state.arousal,
        status: "active",
        recordedAt: stamp,
        metadata: { emotionState: true },
    };
}

function truncateText(value: string, maxLength: number): string {
    return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

/** 情绪 → 行为倾向：只给方向，不写具体台词。 */
function describeEmotionTendency(valence: number, arousal: number): string {
    if (valence >= 0.2) {
        return arousal >= 0.5 ? "想靠近，也想分享" : "比较放松，愿意回应";
    }
    if (valence <= -0.2) {
        return arousal >= 0.5 ? "想确认，也容易防御" : "想独处，回复会变短";
    }
    return "按平常的节奏";
}

function describeEmotionValence(value: number): string {
    if (value <= -0.6) return "很低落";
    if (value <= -0.2) return "偏负面";
    if (value < 0.2) return "平静";
    if (value < 0.6) return "偏正面";
    return "很愉快";
}

function describeEmotionArousal(value: number): string {
    if (value <= 0.25) return "轻微";
    if (value <= 0.5) return "中等";
    if (value <= 0.75) return "较强";
    return "强烈";
}

// ── 轻量驱力：想念 / 挂念 ──

type ImpulseContext = {
    relationshipImportance: number;
    pending: { category: "todo" | "thread"; importance: number } | null;
};

/** 驱力上下文缓存：待办/线索变化不频繁，60 秒内复用一次全量读取。 */
const impulseContextCache = new Map<string, { at: number; context: ImpulseContext }>();

async function loadImpulseContext(characterId: string): Promise<ImpulseContext> {
    const cached = impulseContextCache.get(characterId);
    if (cached && Date.now() - cached.at < IMPULSE_CONTEXT_TTL_MS) {
        return cached.context;
    }
    const active = (await loadMemoryEntriesByType(characterId, "long_term"))
        .filter(entry => resolveMemoryStatus(entry) === "active");
    const relationships = active.filter(entry => resolveMemoryCategory(entry) === "relationship");
    const pendingEntries = active
        .filter(entry => {
            const category = resolveMemoryCategory(entry);
            if (category !== "todo" && category !== "thread") return false;
            if (clamp01(entry.importance) < WORRY_MIN_IMPORTANCE) return false;
            const created = new Date(entry.eventStartAt || entry.createdAt).getTime();
            return Number.isFinite(created) && Date.now() - created >= WORRY_MIN_AGE_MS;
        })
        .sort((a, b) => clamp01(b.importance) - clamp01(a.importance));
    const topPending = pendingEntries[0];
    const context: ImpulseContext = {
        relationshipImportance: relationships.reduce((max, entry) => Math.max(max, clamp01(entry.importance)), 0),
        pending: topPending
            ? { category: resolveMemoryCategory(topPending) as "todo" | "thread", importance: clamp01(topPending.importance) }
            : null,
    };
    impulseContextCache.set(characterId, { at: Date.now(), context });
    return context;
}

/** 按实际经过时间描述，避免清醒时长扣掉睡眠后把「好几天」说成「一天」。 */
function describeMissLine(elapsedHours: number): string {
    if (elapsedHours < 24) return "今天还没怎么说话，有点想你。";
    if (elapsedHours < 60) return "一天多没联系了，有点挂念。";
    if (elapsedHours < 168) return "好几天没消息，想你了。";
    return "很久没联系了，很想你。";
}

/** 只统计清醒时间：扣掉每天 23:30–07:30 的睡觉时段。 */
function awakeMinutesBetween(startMs: number, endMs: number): number {    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 0;
    const totalMinutes = (endMs - startMs) / 60000;
    let quietMinutes = 0;
    let dayStart = startOfLocalDay(startMs);
    const endDayStart = startOfLocalDay(endMs);
    while (dayStart <= endDayStart) {
        const quietStart = dayStart + QUIET_START_MINUTES * 60000;
        const quietEnd = dayStart + 24 * 60 * 60000 + QUIET_END_MINUTES * 60000;
        quietMinutes += overlapMinutes(startMs, endMs, quietStart, quietEnd);
        const next = new Date(dayStart);
        next.setDate(next.getDate() + 1);
        dayStart = next.getTime();
    }
    return Math.max(0, totalMinutes - quietMinutes);
}

function startOfLocalDay(ms: number): number {
    const date = new Date(ms);
    date.setHours(0, 0, 0, 0);
    return date.getTime();
}

function overlapMinutes(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
    return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart)) / 60000;
}

/** 找这个角色最近一次「用户发言」，而不是最后一条消息：角色自己发的消息不算联系。 */
function getLastPrivateUserMessageAt(characterId: string): number | null {
    const sessions = loadChatSessions()
        .filter(session => !session.isGroup && session.contactId === characterId)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .slice(0, 5);
    let latest: number | null = null;
    for (const session of sessions) {
        const messages = loadChatMessages(session.id, 100);
        for (let index = messages.length - 1; index >= 0; index--) {
            if (messages[index].role !== "user") continue;
            const at = new Date(messages[index].createdAt).getTime();
            if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
            break;
        }
    }
    return latest;
}

async function buildImpulseEntries(characterId: string): Promise<MemoryEntry[]> {
    const style = loadAttachmentStyle(characterId);
    // 关闭后不再注入 [此刻]（想念 / 挂念），[此刻情绪] 不受影响。
    if (style === "off") return [];
    const context = await loadImpulseContext(characterId);
    const impulses: Array<{ key: string; content: string }> = [];

    // 挂念优先：未完成的约定/话题比单纯没聊天更值得主动提起。
    if (context.pending) {
        impulses.push({
            key: "worry",
            content: context.pending.category === "thread"
                ? "之前没聊完的话题还搁在心里。"
                : "上次答应对方的事还没兑现，一直记挂着。",
        });
    }

    // 想念：清醒时长决定是否触发，实际经过时间决定文案用「一天」还是「好几天」。
    const lastAt = getLastPrivateUserMessageAt(characterId);
    if (lastAt && context.relationshipImportance >= 0.6) {
        const now = Date.now();
        const awakeHours = awakeMinutesBetween(lastAt, now) / 60;
        const elapsedHours = (now - lastAt) / 3600000;
        const factor = ATTACHMENT_MULTIPLIER[style];
        let level = -1;
        for (let index = 0; index < MISS_THRESHOLD_HOURS.length; index++) {
            if (awakeHours >= MISS_THRESHOLD_HOURS[index] * factor) level = index;
        }
        if (level >= 0) {
            impulses.push({ key: "miss", content: describeMissLine(elapsedHours) });
        }
    }

    return impulses.slice(0, IMPULSE_MAX_ITEMS).map(impulse => makeImpulseEntry(characterId, impulse.key, impulse.content));
}

function makeImpulseEntry(characterId: string, key: string, content: string): MemoryEntry {
    const stamp = new Date().toISOString();
    return {
        id: `mem_impulse_${key}_${characterId}`,
        characterId,
        sourceApp: "chat",
        type: "core",
        content,
        importance: 0.6,
        createdAt: stamp,
        updatedAt: stamp,
        status: "active",
        recordedAt: stamp,
        metadata: { impulse: true },
    };
}

// ── Scoring ──

/** 记忆的静态权重分解（用于界面展示召回依据，不含语义分）。 */
export function getMemoryScoreBreakdown(entry: MemoryEntry): {
    importance: number;
    emotion: number;
    unresolved: number;
    freshness: number;
    decay: number;
} {
    const category = resolveMemoryCategory(entry);
    return {
        importance: clamp01(entry.importance),
        emotion: category === "emotion" ? computeEmotionIntensity(entry) : 0,
        unresolved: category === "todo" || category === "thread" ? 1 : 0,
        freshness: computeMemoryFreshness(entry),
        decay: computeMemoryDecay(entry),
    };
}

function scoreMemory(entry: MemoryEntry, query: string, queryEmbedding: number[] | null): number {
    const category = resolveMemoryCategory(entry);
    const semantic = queryEmbedding && entry.embedding && entry.embedding.length > 0
        ? Math.max(0, cosineSimilarity(queryEmbedding, entry.embedding))
        : keywordOverlapRatio(query, entry.content);
    const importance = clamp01(entry.importance);
    const emotion = category === "emotion" ? computeEmotionIntensity(entry) : 0;
    const unresolved = category === "todo" || category === "thread" ? 1 : 0;
    const freshness = computeMemoryFreshness(entry);

    return SCORE_WEIGHTS.semantic * semantic
        + SCORE_WEIGHTS.importance * importance
        + SCORE_WEIGHTS.emotion * emotion
        + SCORE_WEIGHTS.unresolved * unresolved
        + SCORE_WEIGHTS.freshness * freshness;
}

function openingScore(entry: MemoryEntry, state?: CurrentEmotionState | null): number {
    const base = clamp01(entry.importance) * 0.6 + clamp01(entry.arousal ?? 0.5) * 0.4;
    if (!state) return base;
    // 与当前情绪越接近（valence / arousal 距离越小），浮现优先级越高。
    const distance = (
        Math.abs((entry.valence ?? 0) - state.valence) / 2
        + Math.abs((entry.arousal ?? 0.5) - state.arousal)
    ) / 2;
    return clamp01(base + OPENING_EMOTION_RESONANCE_WEIGHT * (1 - distance));
}

function isOpeningCandidate(entry: MemoryEntry, state?: CurrentEmotionState | null): boolean {
    const category = resolveMemoryCategory(entry);
    // 与当前情绪共振的记忆允许略低于门槛也浮现，让共振真正起到「唤醒」作用。
    if (category === "emotion") return openingScore(entry, state) >= OPENING_SCORE_THRESHOLD;
    if (category === "relationship") return clamp01(entry.importance) >= OPENING_RELATIONSHIP_IMPORTANCE;
    return false;
}

function compareEventTimeDesc(a: MemoryEntry, b: MemoryEntry): number {
    const aTime = a.eventStartAt || a.recordedAt || a.createdAt;
    const bTime = b.eventStartAt || b.recordedAt || b.createdAt;
    return String(bTime).localeCompare(String(aTime));
}

function compareEventTimeAsc(a: MemoryEntry, b: MemoryEntry): number {
    const aTime = a.eventStartAt || a.recordedAt || a.createdAt;
    const bTime = b.eventStartAt || b.recordedAt || b.createdAt;
    return String(aTime).localeCompare(String(bTime));
}

/**
 * 选出要注入的长期记忆：先给关系/事实/事件/线索各留一条保底，
 * 再按综合分补满预算；超出预算的单条跳过，继续尝试更短的记忆。
 */
function selectLongTermEntries(scored: MemoryEntry[], budget: number): MemoryEntry[] {
    const selected: MemoryEntry[] = [];
    const selectedIds = new Set<string>();
    let used = 0;

    const tryAdd = (entry: MemoryEntry): boolean => {
        if (selectedIds.has(entry.id)) return false;
        const tokens = estimateTokens(entry.content) + 4;
        if (used + tokens > budget) return false;
        selected.push(entry);
        selectedIds.add(entry.id);
        used += tokens;
        return true;
    };

    // 分类保底：避免情绪类因强度加分挤掉关系、事实、事件和线索。
    for (const category of LONG_TERM_QUOTA_CATEGORIES) {
        for (const entry of scored) {
            if (resolveMemoryCategory(entry) !== category) continue;
            if (tryAdd(entry)) break;
        }
    }

    for (const entry of scored) {
        if (selectedIds.has(entry.id)) continue;
        tryAdd(entry);
    }

    return selected;
}

// ── Async embedding backfill ──

/** 旧记忆缺少向量时后台分批补齐；失败静默，下一轮再试。 */
function scheduleEmbeddingBackfill(
    characterId: string,
    entries: MemoryEntry[],
    apiConfig: NonNullable<ReturnType<typeof resolveAuxiliaryApiConfig>>,
): void {
    if (embeddingBackfillSet.has(characterId)) return;
    const missing = entries
        .filter(entry => !entry.embedding || entry.embedding.length === 0)
        .slice(0, EMBEDDING_BACKFILL_LIMIT);
    if (missing.length === 0) return;

    embeddingBackfillSet.add(characterId);
    void (async () => {
        try {
            for (const entry of missing) {
                const embedding = await generateEmbedding(entry.content, apiConfig);
                if (!embedding) continue;
                try {
                    await updateMemoryEmbedding(entry.id, embedding);
                } catch {
                    // 写入失败：保留原记录，下一轮再试。
                }
            }
        } finally {
            embeddingBackfillSet.delete(characterId);
        }
    })();
}

// ── Helpers ──

/** 锚点转成注入用的只读记忆视图，metadata.pinned 作为标记。 */
function anchorToPinnedEntry(anchor: AnchorEntry): MemoryEntry {
    return {
        id: anchor.id,
        characterId: anchor.characterId,
        sourceApp: "chat",
        type: "core",
        content: anchor.content,
        importance: 1,
        createdAt: anchor.createdAt,
        updatedAt: anchor.updatedAt,
        category: anchor.category,
        valence: anchor.valence,
        arousal: anchor.arousal,
        status: "active",
        recordedAt: anchor.eventAt ?? anchor.createdAt,
        ...(anchor.eventAt ? { eventStartAt: anchor.eventAt } : {}),
        metadata: { pinned: true },
    };
}

function sortByImportance(entries: MemoryEntry[]): MemoryEntry[] {
    return [...entries].sort((a, b) => {
        const diff = (b.importance ?? 0) - (a.importance ?? 0);
        return diff !== 0 ? diff : compareEventTimeDesc(a, b);
    });
}

function totalTokens(entries: MemoryEntry[]): number {
    return entries.reduce((sum, entry) => sum + estimateTokens(entry.content) + 4, 0);
}

/** Pick entries in order until token budget is exhausted (skip oversized entries). */
function fillByBudget(entries: MemoryEntry[], budget: number): MemoryEntry[] {
    const result: MemoryEntry[] = [];
    let used = 0;
    for (const entry of entries) {
        const tokens = estimateTokens(entry.content) + 4;
        if (used + tokens > budget) continue;
        result.push(entry);
        used += tokens;
    }
    return result;
}

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
}
