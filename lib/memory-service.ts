// lib/memory-service.ts
// High-level memory orchestration: retrieval, layered recall, decay scoring, opening surfacing.

import type { AnchorEntry, MemoryCategory, MemoryConfig, MemoryEntry } from "./memory-types";
import { resolveMemoryCategory, resolveMemoryStatus } from "./memory-types";
import {
    loadAnchors,
    loadMemoryEntriesByType,
    updateMemoryEmbedding,
    isMemoryInCooldown,
    markMemoriesSurfaced,
    getMemorySurfaceCount,
    MEMORY_DIGESTED_SURFACE_COUNT,
} from "./memory-storage";
import { computeEmotionIntensity, computeMemoryDecay, computeMemoryFreshness, hasEmotionSignal } from "./memory-decay";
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

/** 情绪联动记忆的偏置：由情绪系统按角色生成；不传时行为与以前完全一致。 */
export type MemoryEmotionBias = {
    /** 当前情绪方向（-50 ~ 50，0 为平静）。 */
    valence: number;
    /** 当前情绪强度（0-100）。 */
    arousal: number;
    /** 想念 / 牵挂里较高的那一个（0-100）。 */
    longing: number;
    /** 共振权重上限：轻档 0.10，中档 0.20。 */
    weight: number;
};

/** 只有这几类记忆参与情绪共振，避免事实类记忆被挤掉。 */
const RESONANCE_CATEGORIES: MemoryCategory[] = ["relationship", "emotion", "thread"];

/**
 * 与当前情绪的共振程度（0-1）：
 * 主题匹配（现在哪股劲儿最强）× 方向是否一致 × 记忆唤醒度 × 时间衰减（两周半衰）。
 */
function computeEmotionResonance(entry: MemoryEntry, bias: MemoryEmotionBias | undefined): number {
    if (!bias || bias.weight <= 0) return 0;
    const category = resolveMemoryCategory(entry);
    // 带情绪的事件卡同样参与情绪共振。
    if (!RESONANCE_CATEGORIES.includes(category) && !(category === "event" && hasEmotionSignal(entry))) return 0;
    const changedAt = Date.parse(entry.eventStartAt ?? entry.recordedAt ?? entry.createdAt ?? "");
    const days = Number.isFinite(changedAt) ? Math.max(0, (Date.now() - changedAt) / 86_400_000) : 30;
    const decay = 1 / (1 + days / 14);
    const longing = clamp01(bias.longing / 100);
    const theme = category === "relationship"
        ? clamp01(0.6 + 0.4 * longing)
        : clamp01(0.3 + 0.3 * longing);
    const memoryValence = entry.valence ?? 0;
    const currentValence = bias.valence / 50;
    const neutral = Math.abs(memoryValence) < 0.15 || Math.abs(currentValence) < 0.15;
    const direction = neutral
        ? 0.6
        : (Math.sign(memoryValence) === Math.sign(currentValence) ? 1 : 0.35);
    const strength = 0.6 + 0.4 * clamp01(bias.arousal / 100);
    return clamp01(theme * direction * strength * decay * bias.weight);
}

/** 正在后台补向量的角色，避免重复任务。 */
const embeddingBackfillSet = new Set<string>();

/**
 * Retrieve relevant long-term memories for prompt injection.
 * 分层召回：
 *   1. 未闭环（未完成待办 + 未收尾线索）→ 始终全量注入，不参与普通预算
 *   2. 其余活跃记忆 → 综合分排序（语义 / 重要度 / 情绪 / 未解决 / 新鲜度）
 * 向量不可用时自动退化为关键词匹配；embedding 缺失时后台异步补齐。
 */
export async function retrieveMemoriesForPrompt(
    characterId: string,
    currentContext: string,
    config: MemoryConfig,
    bias?: MemoryEmotionBias,
): Promise<MemoryEntry[]> {
    const activeEntries = (await loadMemoryEntriesByType(characterId, "long_term"))
        .filter(entry => resolveMemoryStatus(entry) === "active");
    if (activeEntries.length === 0) return [];

    // 待办与线索同属「未闭环」，一起全量注入。
    const openItems = activeEntries.filter(entry => {
        const category = resolveMemoryCategory(entry);
        return category === "todo" || category === "thread";
    });
    const others = activeEntries.filter(entry => !openItems.includes(entry));
    const query = currentContext.trim();

    // 没有话题上下文时只注入未闭环项，避免无关记忆污染提示词。
    if (!query) return sortByImportance(openItems);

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
            score: scoreMemory(entry, query, queryEmbedding, bias),
        }))
        .sort((a, b) => b.score - a.score)
        .map(item => item.entry);

    const sortedOpenItems = sortByImportance(openItems);
    const openTokens = totalTokens(sortedOpenItems);
    if (openTokens >= config.longTermTokenBudget) return sortedOpenItems;

    // 先按相关性与分类保底选出记忆，再按事件时间正序展示，让模型读到连贯的时间线。
    const selected = selectLongTermEntries(scored, config.longTermTokenBudget - openTokens);
    return [...sortedOpenItems, ...selected.sort(compareEventTimeAsc)];
}

export async function retrieveCoreMemoriesForPrompt(
    characterId: string,
    config: MemoryConfig,
): Promise<MemoryEntry[]> {
    // 手写锚点独立存储；核心档案优先注入，锚点用剩余额度，避免锚点过长把核心档案整段挤掉。
    const [allCoreEntries, anchors] = await Promise.all([
        loadMemoryEntriesByType(characterId, "core"),
        loadAnchors(characterId),
    ]);
    // 核心档案只注入最新一份，历史档案仅用于回溯查看。
    const coreEntries = allCoreEntries
        .filter(entry => resolveMemoryStatus(entry) === "active")
        .sort((a, b) => String(b.updatedAt ?? b.createdAt).localeCompare(String(a.updatedAt ?? a.createdAt)))
        .slice(0, 1);
    const pinnedEntries = anchors.map(anchorToPinnedEntry);
    if (coreEntries.length === 0) {
        return fillByBudget(pinnedEntries, config.coreMemoryTokenBudget);
    }
    const coreTokens = coreEntries.reduce((sum, entry) => sum + estimateTokens(entry.content) + 4, 0);
    return [
        ...coreEntries,
        ...fillByBudget(pinnedEntries, Math.max(0, config.coreMemoryTokenBudget - coreTokens)),
    ];
}

/**
 * 对话开头自动浮现：高权重情绪记忆与近期关系记忆，带 24 小时冷却。
 * 由聊天引擎在会话还没有任何助手回复时调用。
 */
export async function retrieveOpeningMemoriesForPrompt(
    characterId: string,
    config: MemoryConfig,
    options?: { markSurfaced?: boolean; bias?: MemoryEmotionBias },
): Promise<MemoryEntry[]> {
    const bias = options?.bias;
    // 想得厉害时，昨天的记忆也容易再浮上来。
    const cooldown = bias && bias.longing >= 70 ? OPENING_COOLDOWN_MS / 2 : OPENING_COOLDOWN_MS;
    const allEntries = await loadMemoryEntriesByType(characterId, "long_term");
    const entries = allEntries
        .filter(entry => resolveMemoryStatus(entry) === "active")
        .filter(entry => isOpeningCandidate(entry))
        .filter(entry => !isMemoryInCooldown(characterId, entry.id, cooldown))
        // 已经反复浮现过的记忆视为「已消化」，不再被动出现，但仍可被正常召回。
        .filter(entry => getMemorySurfaceCount(characterId, entry.id) < MEMORY_DIGESTED_SURFACE_COUNT)
        .sort((a, b) => openingScore(b, bias) - openingScore(a, bias) || compareEventTimeDesc(a, b));

    const budget = Math.min(OPENING_TOKEN_BUDGET, config.longTermTokenBudget);
    const selected = fillByBudget(entries, budget).slice(0, OPENING_MAX_ITEMS);
    if (selected.length > 0 && options?.markSurfaced !== false) {
        markMemoriesSurfaced(characterId, selected.map(entry => entry.id));
    }
    return selected;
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
        emotion: category === "emotion" || (category === "event" && hasEmotionSignal(entry))
            ? computeEmotionIntensity(entry)
            : 0,
        unresolved: category === "todo" || category === "thread" ? 1 : 0,
        freshness: computeMemoryFreshness(entry),
        decay: computeMemoryDecay(entry),
    };
}

function scoreMemory(
    entry: MemoryEntry,
    query: string,
    queryEmbedding: number[] | null,
    bias?: MemoryEmotionBias,
): number {
    const category = resolveMemoryCategory(entry);
    const semantic = queryEmbedding && entry.embedding && entry.embedding.length > 0
        ? Math.max(0, cosineSimilarity(queryEmbedding, entry.embedding))
        : keywordOverlapRatio(query, entry.content);
    const importance = clamp01(entry.importance);
    const emotion = category === "emotion" || (category === "event" && hasEmotionSignal(entry))
        ? computeEmotionIntensity(entry)
        : 0;
    const unresolved = category === "todo" || category === "thread" ? 1 : 0;
    const freshness = computeMemoryFreshness(entry);

    return SCORE_WEIGHTS.semantic * semantic
        + SCORE_WEIGHTS.importance * importance
        + SCORE_WEIGHTS.emotion * emotion
        + SCORE_WEIGHTS.unresolved * unresolved
        + SCORE_WEIGHTS.freshness * freshness
        + computeEmotionResonance(entry, bias);
}

function openingScore(entry: MemoryEntry, bias?: MemoryEmotionBias): number {
    const base = clamp01(entry.importance) * 0.6 + clamp01(entry.arousal ?? 0.5) * 0.4;
    return base + (bias ? computeEmotionResonance(entry, bias) * 0.3 : 0);
}

function isOpeningCandidate(entry: MemoryEntry): boolean {
    const category = resolveMemoryCategory(entry);
    // 强情绪现在挂在事件卡上，开头浮现同样要让它们有机会出现。
    if (category === "emotion" || (category === "event" && hasEmotionSignal(entry))) {
        return openingScore(entry) >= OPENING_SCORE_THRESHOLD;
    }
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
