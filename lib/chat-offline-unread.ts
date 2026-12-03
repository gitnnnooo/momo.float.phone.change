// lib/chat-offline-unread.ts
// 线下聊天的未读计数：线下消息不经过会话的 unreadCount，单独计数供聊天列表显示灰橙色角标。
import { kvGet, kvSet, registerKvMigration } from "./kv-db";

const STORAGE_KEY = "ai_phone_chat_offline_unread_v1";
registerKvMigration(STORAGE_KEY);

export const CHAT_OFFLINE_UNREAD_UPDATED_EVENT = "chat-offline-unread-updated";

function loadAll(): Record<string, number> {
    if (typeof window === "undefined") return {};
    try {
        const parsed = JSON.parse(kvGet(STORAGE_KEY) || "{}") as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed as Record<string, number>
            : {};
    } catch {
        return {};
    }
}

function saveAll(map: Record<string, number>): void {
    if (typeof window === "undefined") return;
    kvSet(STORAGE_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent(CHAT_OFFLINE_UNREAD_UPDATED_EVENT));
}

export function getChatOfflineUnread(sessionId: string): number {
    return Math.max(0, Number(loadAll()[sessionId]) || 0);
}

export function incrementChatOfflineUnread(sessionId: string): void {
    const all = loadAll();
    all[sessionId] = (Math.max(0, Number(all[sessionId]) || 0) + 1);
    saveAll(all);
}

export function clearChatOfflineUnread(sessionId: string): void {
    const all = loadAll();
    if (!(sessionId in all)) return;
    delete all[sessionId];
    saveAll(all);
}
