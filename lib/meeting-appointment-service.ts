// lib/meeting-appointment-service.ts
// 见面预约全局服务：不依赖聊天室是否打开。
// 到点后自动进入线下并预生成一轮线下内容，用户之后打开聊天室即可看到。

import { loadChatMessages, loadChatSessions } from "./chat-storage";
import type { ChatSession } from "./chat-storage";
import { loadMeetingAppointments, removeMeetingAppointment } from "./meeting-appointment-storage";
import { appendChatOfflineTurn, loadChatOfflineTurns } from "./chat-offline-storage";
import { incrementChatOfflineUnread } from "./chat-offline-unread";
import { buildOfflinePromptHistory } from "./offline-prompt-builder";
import { generateOfflineChatCompletion } from "./chat-engine";
import { generateGroupOfflineChatCompletion } from "./group-chat-engine";
import { kvSet } from "./kv-db";
import { bgSetInterval } from "./bg-timer";

/** 预约到点、线下内容已在后台生成完毕（detail: { sessionId }） */
export const MEETING_OFFLINE_READY_EVENT = "meeting-offline-ready";

const CHAT_OFFLINE_MODE_PREFIX = "chat-offline-mode:";
const POLL_INTERVAL_MS = 20_000;

/** 正在后台生成的会话，避免重复触发 */
const generatingSessions = new Set<string>();
let started = false;

async function generateOfflineTurnForSession(sessionId: string) {
    if (generatingSessions.has(sessionId)) return;
    const session: ChatSession | undefined = loadChatSessions().find(item => item.id === sessionId);
    if (!session) return;
    generatingSessions.add(sessionId);
    try {
        const history = buildOfflinePromptHistory(session, loadChatOfflineTurns(sessionId), "");
        const result = session.isGroup
            ? await generateGroupOfflineChatCompletion(session, history)
            : await generateOfflineChatCompletion(session, history);
        const assistantContent = result.content.trim() || result.rawText.trim();
        if (!assistantContent) throw new Error("AI 没有返回线下正文");
        appendChatOfflineTurn({
            sessionId,
            userContent: "",
            assistantContent,
            summary: result.summary.trim(),
            summaryTag: result.summaryTag,
            rawText: result.rawText,
            reasoningText: result.reasoning,
            thinkingText: result.thinking,
            thinkingTag: result.thinkingTag,
        });
        incrementChatOfflineUnread(sessionId);
        window.dispatchEvent(new CustomEvent(MEETING_OFFLINE_READY_EVENT, { detail: { sessionId } }));
    } catch (error) {
        console.warn("[MeetingAppointment] 后台线下生成失败:", error);
    } finally {
        generatingSessions.delete(sessionId);
    }
}

/** 检查到点的见面预约（聊天室模式在这里统一触发；剧情模式仍由聊天室内跳转剧情） */
export function checkMeetingAppointments() {
    if (typeof window === "undefined") return;
    const due = loadMeetingAppointments().filter(item => item.fireAt <= Date.now());
    for (const appt of due) {
        if (appt.mode !== "chat") continue;
        // 又出现新的邀请卡时旧预约作废（与聊天室内的判断保持一致）
        const latestInvite = loadChatMessages(appt.sessionId)
            .filter(item => item.mediaType === "meeting_invite" && !item.isRetracted)
            .pop();
        if (latestInvite && appt.inviteMessageId !== latestInvite.id) {
            removeMeetingAppointment(appt.id);
            continue;
        }
        // 先移除预约再生成，重复检查不会重复触发
        removeMeetingAppointment(appt.id);
        kvSet(CHAT_OFFLINE_MODE_PREFIX + appt.sessionId, "1");
        void generateOfflineTurnForSession(appt.sessionId);
    }
}

export function startMeetingAppointmentService() {
    if (started || typeof window === "undefined") return;
    started = true;
    checkMeetingAppointments();
    bgSetInterval(checkMeetingAppointments, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") checkMeetingAppointments();
    });
}
