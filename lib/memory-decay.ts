// lib/memory-decay.ts
// 记忆衰减与容量管理：记忆只会淡去（归档），不会被物理删除。

import type { MemoryCategory, MemoryConfig, MemoryEntry } from "./memory-types";
import { resolveMemoryCategory, resolveMemoryStatus } from "./memory-types";
import { loadMemoryEntriesByType, saveMemoryEntry } from "./memory-storage";

/** 各类别半衰期（天）。待办与线索不衰减。 */
export const MEMORY_HALF_LIFE_DAYS: Record<MemoryCategory, number> = {
    relationship: 365,
    emotion: 21,
    todo: Number.POSITIVE_INFINITY,
    fact: 180,
    event: 30,
    thread: Number.POSITIVE_INFINITY,
};

/** 衰减分低于该值时自动归档（隐藏但保留，可在历史里恢复）。 */
export const MEMORY_DECAY_ARCHIVE_THRESHOLD = 0.05;

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
}

/** 情绪强度：arousal 为主，valence 绝对值补充。 */
export function computeEmotionIntensity(entry: MemoryEntry): number {
    return clamp01(0.7 * (entry.arousal ?? 0.5) + 0.3 * Math.abs(entry.valence ?? 0));
}

/** 是否带情绪信号：情绪卡恒定带；事件卡只有在模型给出情绪值时才算。 */
export function hasEmotionSignal(entry: MemoryEntry): boolean {
    if (entry.valence === undefined && entry.arousal === undefined) return false;
    const category = resolveMemoryCategory(entry);
    return category === "emotion" || category === "event";
}

/** 时间新鲜度 0~1，按类别半衰期指数衰减；情绪越强衰减越慢。 */
export function computeMemoryFreshness(entry: MemoryEntry, now = Date.now()): number {
    const category = resolveMemoryCategory(entry);
    const halfLife = MEMORY_HALF_LIFE_DAYS[category];
    if (!Number.isFinite(halfLife)) return 1;
    const rawTime = entry.eventStartAt || entry.recordedAt || entry.createdAt;
    const time = new Date(rawTime).getTime();
    if (!Number.isFinite(time)) return 0.5;
    const ageDays = Math.max(0, (now - time) / 86400000);
    // 情绪卡与带情绪的事件卡都按情绪强度放慢衰减。
    const slowDecay = category === "emotion" || (category === "event" && hasEmotionSignal(entry));
    const adjustedHalfLife = slowDecay
        ? halfLife * (1 + clamp01(entry.arousal ?? 0.5))
        : halfLife;
    return Math.pow(0.5, ageDays / adjustedHalfLife);
}

/** 衰减分：新鲜度 × 重要度缓冲（越重要越慢淡去）。 */
export function computeMemoryDecay(entry: MemoryEntry, now = Date.now()): number {
    return computeMemoryFreshness(entry, now) * (0.75 + 0.25 * clamp01(entry.importance));
}

/** 可衰减的活跃记忆：完成态 / 归档 / 待办与线索不参与。 */
export function isDecayCandidate(entry: MemoryEntry): boolean {
    if (entry.type !== "long_term") return false;
    if (resolveMemoryStatus(entry) !== "active") return false;
    const category = resolveMemoryCategory(entry);
    return category !== "todo" && category !== "thread";
}

/**
 * 清理长期记忆：
 *   1. 把衰减过低的活跃记忆归档（不删除）；
 *   2. 活跃条数超过上限时，把最该淡去的归档，待办/线索排在最后。
 * 归档后的记忆仍可在「历史」中查看与恢复。
 */
export async function enforceMemoryCapacity(characterId: string, config: MemoryConfig): Promise<number> {
    const activeEntries = (await loadMemoryEntriesByType(characterId, "long_term"))
        .filter(entry => resolveMemoryStatus(entry) === "active");
    if (activeEntries.length === 0) return 0;

    const now = Date.now();
    const sorted = [...activeEntries].sort((a, b) => decayRank(a, now) - decayRank(b, now));

    const toArchive = new Set<string>();
    for (const entry of sorted) {
        if (!isDecayCandidate(entry)) continue;
        if (computeMemoryDecay(entry, now) < MEMORY_DECAY_ARCHIVE_THRESHOLD) {
            toArchive.add(entry.id);
        }
    }

    const keepLimit = Math.max(1, config.maxLongTermEntries ?? 500);
    const remaining = sorted.filter(entry => !toArchive.has(entry.id));
    if (remaining.length > keepLimit) {
        for (const entry of remaining.slice(0, remaining.length - keepLimit)) {
            toArchive.add(entry.id);
        }
    }

    let archived = 0;
    const stamp = new Date().toISOString();
    for (const entry of activeEntries) {
        if (!toArchive.has(entry.id)) continue;
        try {
            await saveMemoryEntry({ ...entry, status: "archived", updatedAt: stamp });
            archived += 1;
        } catch (error) {
            console.warn("[MemoryDecay] 归档失败:", error);
        }
    }
    return archived;
}

/** 排序权重：越低越先归档；待办/线索强制排在最后。 */
function decayRank(entry: MemoryEntry, now: number): number {
    const category = resolveMemoryCategory(entry);
    if (category === "todo" || category === "thread") {
        return 2 + computeMemoryDecay(entry, now);
    }
    return computeMemoryDecay(entry, now);
}
