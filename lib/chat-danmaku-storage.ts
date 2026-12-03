// 聊天室弹幕持久化：按会话存储一份列表（线上线下共用），重启后可恢复。

import { kvGet, kvSet, registerDynamicPrefix } from "./kv-db";

const CHAT_DANMAKU_PREFIX = "ai_phone_chat_danmaku:";
const CHAT_DANMAKU_SCROLL_PREFIX = "ai_phone_chat_danmaku_scroll:";
registerDynamicPrefix(CHAT_DANMAKU_PREFIX);
registerDynamicPrefix(CHAT_DANMAKU_SCROLL_PREFIX);

/** 每个会话最多保留的弹幕条数，与面板上限一致 */
const MAX_ITEMS = 120;

function storageKey(sessionId: string): string {
    return `${CHAT_DANMAKU_PREFIX}${sessionId}`;
}

function normalizeItems(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        .map(item => item.trim())
        .slice(-MAX_ITEMS);
}

/** 读取某会话的弹幕；兼容旧的「线上/线下分开存储」数据，合并成一份。 */
export function loadChatDanmaku(sessionId: string): string[] {
    if (!sessionId) return [];
    try {
        const parsed = JSON.parse(kvGet(storageKey(sessionId)) || "null") as unknown;
        if (Array.isArray(parsed)) return normalizeItems(parsed);
        if (parsed && typeof parsed === "object") {
            const legacy = parsed as { online?: unknown; offline?: unknown };
            const merged: string[] = [];
            const seen = new Set<string>();
            for (const item of [...normalizeItems(legacy.online), ...normalizeItems(legacy.offline)]) {
                if (seen.has(item)) continue;
                seen.add(item);
                merged.push(item);
            }
            return merged.slice(-MAX_ITEMS);
        }
        return [];
    } catch {
        return [];
    }
}

/** 保存某会话的弹幕。 */
export function saveChatDanmaku(sessionId: string, items: string[]): void {
    if (!sessionId) return;
    try {
        kvSet(storageKey(sessionId), JSON.stringify(items.slice(-MAX_ITEMS)));
    } catch {
        // 存储失败不影响聊天
    }
}

function scrollStorageKey(sessionId: string): string {
    return `${CHAT_DANMAKU_SCROLL_PREFIX}${sessionId}`;
}

/** 读取某会话弹幕列表上次的滚动位置。 */
export function loadDanmakuScrollTop(sessionId: string): number {
    if (!sessionId) return 0;
    const value = Number(kvGet(scrollStorageKey(sessionId)));
    return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 记住某会话弹幕列表的滚动位置。 */
export function saveDanmakuScrollTop(sessionId: string, top: number): void {
    if (!sessionId) return;
    try {
        kvSet(scrollStorageKey(sessionId), String(Math.max(0, Math.round(top))));
    } catch {
        // 存储失败不影响聊天
    }
}
