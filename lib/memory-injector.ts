// lib/memory-injector.ts
// Formats memory entries into injectable prompt text.

import type { AnchorEntry, MemoryEntry } from "./memory-types";
import { MEMORY_CATEGORY_LABELS, resolveMemoryCategory } from "./memory-types";
import { formatZonedPromptTimestamp, getSystemTimeZone } from "./character-time";

/** 事件时间：优先 eventStartAt，其次记录时间，最后创建时间（ISO UTC）。 */
function resolveEventTime(entry: MemoryEntry): string | null {
    return entry.eventStartAt || entry.recordedAt || entry.createdAt || null;
}

/** 本地时区展示 `YYYY-MM-DD HH:mm`；无效时间返回 null。 */
export function formatMemoryTimestamp(iso: string | null): string | null {
    if (!iso) return null;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    return formatZonedPromptTimestamp(date, getSystemTimeZone());
}

/**
 * Format long-term memories for prompt injection.
 * The service layer already handles token-budget filtering,
 * so this just formats the selected entries.
 * 注入形如：`- [2026-12-08 21:00 · 事件] 内容`
 */
export function formatLongTermMemories(memories: MemoryEntry[]): string {
    if (memories.length === 0) return "";

    const lines: string[] = [];
    for (const entry of memories) {
        const line = formatMemoryLine(entry);
        if (line) lines.push(line);
    }
    return lines.join("\n");
}

export function formatCoreMemories(memories: MemoryEntry[]): string {
    if (memories.length === 0) return "";

    const lines: string[] = [];
    for (const entry of memories) {
        const line = formatMemoryLine(entry);
        if (line) lines.push(line);
    }
    return lines.join("\n");
}

/** 手写锚点注入块：始终注入、不衰减。 */
export function formatAnchors(anchors: AnchorEntry[]): string {
    if (anchors.length === 0) return "";
    const lines: string[] = [];
    for (const anchor of anchors) {
        const content = anchor.content?.trim();
        if (!content) continue;
        lines.push(`- [锚点] ${content}`);
    }
    return lines.join("\n");
}

function formatMemoryLine(entry: MemoryEntry): string {
    const content = entry.content?.trim();
    if (!content) return "";

    // 锚点通过 metadata.pinned 走独立标记，不参与类别/衰减。
    if (entry.metadata?.pinned === true) {
        const timestamp = formatMemoryTimestamp(resolveEventTime(entry));
        return timestamp ? `- [${timestamp} · 锚点] ${content}` : `- [锚点] ${content}`;
    }
    // 当前情绪状态是按近期情绪记忆聚合出的只读视图。
    if (entry.metadata?.emotionState === true) return `- [此刻情绪] ${content}`;
    // 轻量驱力：只描述此刻的状态，不参与类别/衰减。
    if (entry.metadata?.impulse === true) return `- [此刻] ${content}`;

    const category = resolveMemoryCategory(entry);
    const timestamp = formatMemoryTimestamp(resolveEventTime(entry));
    const prefix = timestamp
        ? `[${timestamp} · ${MEMORY_CATEGORY_LABELS[category]}]`
        : `[${MEMORY_CATEGORY_LABELS[category]}]`;
    return `- ${prefix} ${content}`;
}
