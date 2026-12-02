// 聊天输入框草稿：按会话保存未发送的文字，退出聊天室再进入时恢复
import { kvGet, kvRemove, kvSet, registerDynamicPrefix } from "./kv-db";

const ONLINE_DRAFT_PREFIX = "ai_phone_chat_online_draft:";
const OFFLINE_DRAFT_PREFIX = "ai_phone_chat_offline_draft:";
registerDynamicPrefix(ONLINE_DRAFT_PREFIX);
registerDynamicPrefix(OFFLINE_DRAFT_PREFIX);

function readDraft(key: string): string {
    try {
        return kvGet(key) || "";
    } catch {
        return "";
    }
}

function writeDraft(key: string, text: string): void {
    if (text) kvSet(key, text);
    else kvRemove(key);
}

/* ── 线上输入框 ── */

export function loadChatOnlineDraft(sessionId: string): string {
    return readDraft(ONLINE_DRAFT_PREFIX + sessionId);
}

export function saveChatOnlineDraft(sessionId: string, text: string): void {
    writeDraft(ONLINE_DRAFT_PREFIX + sessionId, text);
}

export function clearChatOnlineDraft(sessionId: string): void {
    kvRemove(ONLINE_DRAFT_PREFIX + sessionId);
}

/* ── 线下输入框 ── */

export function loadChatOfflineDraft(sessionId: string): string {
    return readDraft(OFFLINE_DRAFT_PREFIX + sessionId);
}

export function saveChatOfflineDraft(sessionId: string, text: string): void {
    writeDraft(OFFLINE_DRAFT_PREFIX + sessionId, text);
}

export function clearChatOfflineDraft(sessionId: string): void {
    kvRemove(OFFLINE_DRAFT_PREFIX + sessionId);
}
