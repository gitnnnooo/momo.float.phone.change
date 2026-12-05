// lib/meeting-appointment-service.ts
// 见面预约全局服务：不依赖聊天室是否打开。
// 到点后自动进入线下并预生成一轮线下内容；剧情模式则直接开启见面剧情。
// 只要小手机页面还开着（桌面/其他应用皆可），就由这里统一触发并弹出消息横幅。

import { loadCharacters } from "./character-storage";
import { loadChatMessages, loadChatSessions, updateMessageMediaData } from "./chat-storage";
import type { ChatMessage, ChatSession } from "./chat-storage";
import { resolveChatScopeUserIdentity } from "./chat-scope-storage";
import { dispatchChatMessageNotice } from "./chat-notification-events";
import { loadMeetingAppointments, removeMeetingAppointment, type MeetingAppointment } from "./meeting-appointment-storage";
import { appendChatOfflineTurn, loadChatOfflineTurns } from "./chat-offline-storage";
import { incrementChatOfflineUnread } from "./chat-offline-unread";
import { buildOfflinePromptHistory } from "./offline-prompt-builder";
import { generateOfflineChatCompletion } from "./chat-engine";
import { generateGroupOfflineChatCompletion } from "./group-chat-engine";
import {
    createOrGetStorySession,
    hydrateStoryStorage,
    loadStorySessionsForOwner,
    saveStoryLaunchTarget,
    updateStorySession,
} from "./story-storage";
import { kvSet } from "./kv-db";
import { bgSetInterval } from "./bg-timer";

/** 预约到点、线下内容已在后台生成完毕（detail: { sessionId }） */
export const MEETING_OFFLINE_READY_EVENT = "meeting-offline-ready";

const CHAT_OFFLINE_MODE_PREFIX = "chat-offline-mode:";
const POLL_INTERVAL_MS = 20_000;

/** 正在后台生成的会话，避免重复触发 */
const generatingSessions = new Set<string>();
/** 正在开启剧情的预约，避免轮询重复建房 */
const firingStoryAppointments = new Set<string>();
let started = false;

function findInviteMessage(appointment: MeetingAppointment): ChatMessage | undefined {
    const messages = loadChatMessages(appointment.sessionId);
    return messages.find(item => item.id === appointment.inviteMessageId)
        ?? messages.find(item => (item as ChatMessage & { displaySourceId?: string }).displaySourceId === appointment.inviteMessageId);
}

/** 最新一张邀请卡是否仍对应这条预约；对不上说明已经有新卡，旧预约作废 */
function isLatestInvite(appointment: MeetingAppointment): boolean {
    const invites = loadChatMessages(appointment.sessionId)
        .filter(item => item.mediaType === "meeting_invite" && !item.isRetracted);
    const latest = invites[invites.length - 1];
    if (!latest) return true;
    return appointment.inviteMessageId === latest.id
        || appointment.inviteMessageId === (latest as ChatMessage & { displaySourceId?: string }).displaySourceId;
}

function notifyMeetingTrigger(appointment: MeetingAppointment, session: ChatSession | undefined, body: string): void {
    const character = session?.isGroup ? null : loadCharacters().find(item => item.id === appointment.characterId);
    dispatchChatMessageNotice({
        sessionId: appointment.sessionId,
        senderName: appointment.characterName || character?.name || "见面提醒",
        avatar: character?.avatar ?? null,
        isGroup: session?.isGroup,
        body,
    });
}

/** 线下开场的第一轮需要携带预约信息：约定时间、等待/剩余分钟、见面说明 */
function buildMeetingOfflineContext(appointment: MeetingAppointment): string {
    const fireDate = new Date(appointment.fireAt);
    const pad = (value: number) => String(value).padStart(2, "0");
    const now = new Date();
    const sameDay = fireDate.getFullYear() === now.getFullYear()
        && fireDate.getMonth() === now.getMonth()
        && fireDate.getDate() === now.getDate();
    const meetTime = `${sameDay ? "" : `${pad(fireDate.getMonth() + 1)}-${pad(fireDate.getDate())} `}${pad(fireDate.getHours())}:${pad(fireDate.getMinutes())}`;
    const waitMinutes = Math.max(1, Math.round((appointment.fireAt - appointment.createdAt) / 60_000));
    const remainingMinutes = Math.max(0, Math.ceil((appointment.fireAt - Date.now()) / 60_000));
    return [
        "【见面预约】你们此前已经约好此刻线下见面。",
        `约定时间：${meetTime}；等待了约 ${waitMinutes} 分钟，当前剩余 ${remainingMinutes} 分钟（已到点）。`,
        appointment.description?.trim() ? `见面说明：${appointment.description.trim()}。` : "",
        appointment.acceptResponse?.trim() ? `你当时对用户同意邀请的回应是：${appointment.acceptResponse.trim()}。` : "",
        "这是见面开始后的第一轮线下内容：请从约定地点或正在做的事自然开场，延续邀请卡之后私聊里提到的细节与情绪；不要再发邀请卡，也不要再问要不要见面。",
    ].filter(Boolean).join("\n");
}

async function generateOfflineTurnForSession(sessionId: string, appointment: MeetingAppointment) {
    if (generatingSessions.has(sessionId)) return;
    const session: ChatSession | undefined = loadChatSessions().find(item => item.id === sessionId);
    if (!session) return;
    generatingSessions.add(sessionId);
    try {
        const history = buildOfflinePromptHistory(session, loadChatOfflineTurns(sessionId), "");
        const result = session.isGroup
            ? await generateGroupOfflineChatCompletion(session, history)
            : await generateOfflineChatCompletion(session, history, {
                extraSystemContext: buildMeetingOfflineContext(appointment),
            });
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
        const preview = assistantContent.replace(/\s+/g, " ").trim().slice(0, 60);
        notifyMeetingTrigger(appointment, session, preview || "到见面时间了，已进入线下");
        window.dispatchEvent(new CustomEvent(MEETING_OFFLINE_READY_EVENT, { detail: { sessionId } }));
    } catch (error) {
        console.warn("[MeetingAppointment] 后台线下生成失败:", error);
    } finally {
        generatingSessions.delete(sessionId);
    }
}

/** 剧情模式：不依赖聊天室，到点直接创建见面分线并打开剧情 */
async function fireStoryAppointment(appointment: MeetingAppointment): Promise<boolean> {
    if (firingStoryAppointments.has(appointment.id)) return false;
    firingStoryAppointments.add(appointment.id);
    try {
        await hydrateStoryStorage();
        const characterId = appointment.characterId;
        if (!characterId) return false;
        const characterName = appointment.characterName
            || loadCharacters().find(item => item.id === characterId)?.name
            || "角色";
        const userName = resolveChatScopeUserIdentity(characterId, "chat")?.name || "用户";
        const mainSession = loadStorySessionsForOwner("single", characterId)
            .find(item => (item.branchId || "main") === "main")
            || createOrGetStorySession(characterId, { ownerType: "single", ownerId: characterId, branchId: "main" });
        const now = new Date();
        const branchName = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
        const storySession = createOrGetStorySession(characterId, {
            ownerType: "single",
            ownerId: characterId,
            participantIds: [characterId],
            branchId: `invite_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            branchName,
            inheritRecentMemory: true,
            independentStory: false,
            baseSession: mainSession,
        });
        const acceptedReaction = appointment.acceptResponse?.trim();
        const meetingDescription = appointment.description?.trim();
        const launchPrompt = `${characterName}在线上邀请${userName}线下见面，用户已经同意。${meetingDescription ? `邀请说明：${meetingDescription}。` : ""}${acceptedReaction ? `${characterName}对此的反应是：${acceptedReaction}。` : ""}请由${characterName}根据刚才的私聊语境自然开启这次见面剧情。`;
        const autoStartRequestedAt = new Date().toISOString();
        updateStorySession(storySession.id, {
            autoStartPrompt: launchPrompt,
            autoStartRequestedAt,
        });
        saveStoryLaunchTarget({
            ...storySession,
            autoStartPrompt: launchPrompt,
            autoStartRequestedAt,
        });
        const inviteMsg = findInviteMessage(appointment);
        if (inviteMsg) {
            updateMessageMediaData(inviteMsg.id, {
                ...inviteMsg.mediaData,
                meetingInviteStorySessionId: storySession.id,
            });
        }
        const session = loadChatSessions().find(item => item.id === appointment.sessionId);
        notifyMeetingTrigger(appointment, session, "到见面时间了，已开启见面剧情");
        window.dispatchEvent(new CustomEvent("open-app", { detail: { appId: "story" } }));
        return true;
    } catch (error) {
        console.warn("[MeetingAppointment] 见面剧情触发失败:", error);
        return false;
    } finally {
        firingStoryAppointments.delete(appointment.id);
    }
}

/** 检查到点的见面预约：聊天模式在后台生成线下内容，剧情模式直接开启剧情 */
export function checkMeetingAppointments() {
    if (typeof window === "undefined") return;
    const due = loadMeetingAppointments().filter(item => item.fireAt <= Date.now());
    for (const appointment of due) {
        // 又出现新的邀请卡时旧预约作废
        if (!isLatestInvite(appointment)) {
            removeMeetingAppointment(appointment.id);
            continue;
        }
        if (appointment.mode === "story") {
            void fireStoryAppointment(appointment).then(fired => {
                if (fired) removeMeetingAppointment(appointment.id);
            });
            continue;
        }
        // 先移除预约再生成，重复检查不会重复触发
        removeMeetingAppointment(appointment.id);
        kvSet(CHAT_OFFLINE_MODE_PREFIX + appointment.sessionId, "1");
        void generateOfflineTurnForSession(appointment.sessionId, appointment);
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
