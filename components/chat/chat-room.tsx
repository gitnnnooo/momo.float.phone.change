"use client";

import { forwardRef, Fragment, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ChatSession, ChatMessage, CHAT_APP_SETTINGS_UPDATED_EVENT, CHAT_INITIAL_VISIBLE_MESSAGE_COUNT, CHAT_LOAD_MORE_MESSAGE_COUNT, CHAT_REQUEST_REPLY_EVENT, loadChatAppSettings, loadChatMessages, loadChatContacts, loadChatSessions, saveChatSessions, pushChatMessage, updateChatMessage, deleteChatMessage, deleteChatMessagesFrom, deleteChatMessagesByIds, retractChatMessage, editChatMessage, updateMessageMediaData, replaceResponseBatchWithParts, replaceGroupResponseRound, isReadingDiscussMessage, isSystemInstructionMessage, getSystemInstructionDisplayContent, createResponseBatchId, createResponseRoundId, getLatestStateValues, getLatestCharacterStateValues, compareChatMessages, isSessionStreamingEnabled, resolveChatBackgroundImage, resolveChatCharacterAvatar, resolveChatUserAvatar, NATIVE_MEETING_INVITE_CSS } from "@/lib/chat-storage";
import { cleanStreamText, splitStreamPreviewSegments, stripXmlTagBlocks } from "@/lib/stream-preview";
import type { StateValue } from "@/lib/chat-storage";
import { parseStateValues, mergeStateValues } from "@/lib/state-value-parser";
import { parseAIResponse, resolveMeetingInviteTime, type ParsedMessagePart } from "@/lib/rich-message-parser";
import { noteEmotionReply, revertEmotionForMessage, SOLO_EMOTION_SCOPE } from "@/lib/emotion-service";
import { noteRelationshipReply } from "@/lib/relationship-service";
import { EmotionMiniBar } from "@/components/emotion/emotion-mini-bar";
import { isKnownStickerLabel } from "@/lib/sticker-data";
import { translateReasoningText } from "@/lib/reasoning-translate";
import { MessageBubble, MediaDetailModal, prewarmStickerCache, BilingualTextBlock, isStandaloneHtmlPreviewContent, normalizeTextBubbleContent } from "./message-bubble";
import { GeneratedImageErrorDialog } from "./generated-image-error-dialog";
import { PhotoInputModal, TextPhotoModal, VoiceRecordModal, RedPacketModal, LocationInputModal, SystemInstructionModal } from "./rich-input-modals";
import dynamic from "next/dynamic";
import { chatAutomationPrompt, extractChatAutomation, resolveStoryAutomation, confirmedArrival, claimStoryEpisode, releaseStoryEpisode, rearmStoryAfterDeparture, createDialogueReverse, inferReverseIntent } from "@/lib/chat-automation";
import { reversePhoneBusy } from "@/lib/reverse-phone-automation";
import { reverseScope } from "@/lib/reverse-phone-storage";
import { REVERSE_OPEN_EVENT, type ReverseChatControl } from "@/lib/reverse-phone-types";
import { loadReverseSession } from "@/lib/reverse-phone-storage";
import { ReversePhoneLayer } from "@/components/checkphone/reverse-phone-layer";
const ReversePhoneApp = dynamic(() => import("@/components/checkphone/reverse-phone-app").then(module => module.ReversePhoneApp), { ssr: false });
const ReversePhoneInvitation = dynamic(() => import("@/components/checkphone/reverse-phone-invitation").then(module => module.ReversePhoneInvitation), { ssr: false });
const ReversePhoneNotice = dynamic(() => import("@/components/checkphone/reverse-phone-notice").then(module => module.ReversePhoneNotice), { ssr: false });
import ChatMusicPanel from "@/components/music/chat-music-panel";
import { applyListeningRoomReply } from "@/lib/listen-together";
import { EmojiPanel, StickerPanel } from "./emoji-panel";
import { StickerSearchSuggest } from "./sticker-search-suggest";
import { StateValuesPanel } from "./state-values-panel";
import { generateChatCompletion, generateOfflineChatCompletion, flattenCompletionResult, ChatEngineError, buildChatPromptMessages } from "@/lib/chat-engine";
import { simpleLLMCall } from "@/lib/api-helpers";
import { CHAT_DANMAKU_GENERATED_EVENT, generateDanmakuItems } from "@/lib/danmaku-engine";
import { loadChatDanmaku, loadDanmakuScrollTop, saveChatDanmaku, saveDanmakuScrollTop } from "@/lib/chat-danmaku-storage";
import { formatOfflineTurnXml as formatOfflineTurnXmlShared, buildOfflinePromptHistory as buildOfflinePromptHistoryShared } from "@/lib/offline-prompt-builder";
import { getStatusRegionConfig, isCustomStatusRegionActive, STATUS_REGION_UPDATED_EVENT } from "@/lib/chat-status-region";
import { CustomStatusFrame } from "@/components/chat/custom-status-frame";
import { sendBrowserNotification } from "@/lib/browser-notification";
import { dispatchChatMessageNotice } from "@/lib/chat-notification-events";
import { shouldSendChatInputOnEnter } from "@/lib/chat-input-keyboard";
import { useChatBottomReserve } from "./use-chat-bottom-reserve";
import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import remarkGfm from "remark-gfm";
import { createPortal } from "react-dom";

import { CHARACTERS_UPDATED_EVENT, loadCharacters } from "@/lib/character-storage";
import { formatCharacterRelationsForPrompt, getCharacterWorldUserNodeId, loadCharacterWorldGroups } from "@/lib/character-world-storage";
import { loadMemoryConfig } from "@/lib/memory-storage";
import { retrieveCoreMemoriesForPrompt, retrieveMemoriesForPrompt } from "@/lib/memory-service";
import { Character } from "@/lib/character-types";
import { loadCustomAppChatPlusActions, type RegisteredCustomAppChatPlusAction } from "@/lib/custom-app-chat-directives";
import { CUSTOM_APPS_UPDATED_EVENT, getInstalledCustomApp } from "@/lib/custom-app-storage";
import { toCustomAppIconId, type InstalledCustomApp } from "@/lib/custom-app-types";
import { CustomAppRunner } from "@/components/app-market/custom-app-runner";
import { CustomAppForegroundBoundary } from "@/components/app-market/custom-app-failure";

import { ChatSettingsPanel } from "./chat-settings-panel";
import { VoiceCallScreen } from "./voice-call-screen";
import { VideoCallScreen } from "./video-call-screen";
import { GroupCallScreen } from "./group-call-screen";
import { TransferTargetModal } from "./transfer-target-modal";
import { GiftPickerModal } from "./gift-picker-modal";
import { ConfirmDialog } from "@/components/ui/modal";
import { deleteWeixinCloudMessagesFromCloud, emitWeixinSyncToast, syncAllWeixinBotRuntimesToCloud } from "@/lib/weixin-cloud-sync";
import { loadApiConfigs, loadBindingConfig, loadPresets, loadRegexes, resolveBinding, USER_IDENTITIES_UPDATED_EVENT } from "@/lib/settings-storage";
import { resolveChatAccountUserIdentity } from "@/lib/chat-scope-storage";
import { generateGroupChatCompletion, generateGroupOfflineChatCompletion, parseGroupChatResponse, buildEditableGroupRoundText } from "@/lib/group-chat-engine";
import { appendChatOfflineTurn, clearChatOfflineTurns, deleteChatOfflineTurn, deleteChatOfflineTurnsFrom, extractOfflineInnerMonologue, extractThinkingTag, loadChatOfflineTurns, parseOfflineResponse, preserveChatOfflineSummaries, saveChatOfflineTurns, updateChatOfflineTurn, type ChatOfflineTurn } from "@/lib/chat-offline-storage";
import { clearChatOfflineUnread, getChatOfflineUnread, incrementChatOfflineUnread } from "@/lib/chat-offline-unread";
import { loadMeetingAppointments, makeMeetingAppointmentId, removeMeetingAppointment, saveMeetingAppointment } from "@/lib/meeting-appointment-storage";
import { MEETING_OFFLINE_READY_EVENT } from "@/lib/meeting-appointment-service";
import { OPEN_LISTENING_MUSIC_EVENT } from "@/lib/listen-together";
import { clearChatOfflineDraft, clearChatOnlineDraft, loadChatOfflineDraft, loadChatOnlineDraft, saveChatOfflineDraft, saveChatOnlineDraft } from "@/lib/chat-draft-storage";
import { applyDisplayRegex, applyEditRegex } from "@/lib/llm-prompt-assembler";
import { scheduleFollowUp, cancelFollowUp, cancelBackgroundGeneration, isBackgroundReplyGenerating } from "@/lib/follow-up-service";
import { beginChatGeneration, clearChatGenerationPreview, finishChatGeneration, getChatGenerationSnapshot, subscribeChatGeneration, updateChatGenerationPreview } from "@/lib/chat-generation-service";
import { useKeyboardDismissAutoSend } from "@/components/chat/use-keyboard-dismiss-auto-send";
import { cancelBailoutKey } from "@/lib/push-bailout-client";
import { PENDING_REPLY_PREFIX } from "@/lib/friend-request-engine";
import type { UserIdentity } from "@/components/settings/user-identity";
import { AlertCircle, Blocks, Bookmark, BookmarkCheck, CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clapperboard, Clock, Copy, CornerUpLeft, Gift, Languages, ListChecks, Loader2, MessageCircle, MoreHorizontal, Newspaper, PhoneCall, RotateCcw, SquarePen, Trash, Trash2, Undo2, User, WandSparkles, X } from "lucide-react";
import { extractScheduleItemsFromConversation, type ConversationScheduleDraft } from "@/lib/calendar-engine";
import { upsertCalendarScheduleItem, loadCalendarWeekPlan, deleteCalendarScheduleItem } from "@/lib/calendar-storage";
import { getWeekStartIso, getWeekdayLabel, formatIsoDate, timeToMinutes } from "@/lib/calendar-utils";
import type { CalendarScheduleItem } from "@/lib/calendar-types";
import { setDebugChatState } from "@/lib/debug-store";
import { SessionCustomCSS } from "@/components/ui/session-custom-css";
import { setChatActive } from "@/lib/music-action-queue";
import { getMusicControlBridge } from "@/lib/music-control-bridge";
import { findPlayableMatch, getNeteaseLyrics, getNeteaseSongDetail } from "@/lib/music-service";
import { approveMemoryWriteRequest } from "@/lib/tool-executor";
import type { MemoryWriteRequest, ToolResult } from "@/lib/tool-executor";
import { formatChatUiTime } from "@/lib/chat-time";
import { resolveVoiceConfig, synthesizeSpeech, playAudioBlobViaMediaElement, unlockAudioPlayback } from "@/lib/tts-service";
import { parseActionTags } from "@/lib/action-parser";
import { kvGet, kvSet, kvRemove } from "@/lib/kv-db";
import { creditWalletBalance, payWithWalletBalance } from "@/lib/wallet-storage";
import { loadDeliveredShoppingGifts, type ShoppingGiftCandidate } from "@/lib/shopping-gift-utils";
import { settleShoppingPaymentRequest } from "@/lib/shopping-payment-request";
import type { RegexConfig } from "@/lib/settings-types";
import { MacroEngine } from "@/lib/macro-engine";
import {
    createPendingChatGeneratedImageData,
    generateAndApplyChatGeneratedImage,
    isPendingChatGeneratedImageMessage,
    retryChatGeneratedImage,
} from "@/lib/generated-image-retry";
import { buildOfflineImagePrompt } from "@/lib/offline-image-prompt";
import { scrollElementWithinContainer } from "@/lib/dom-scroll";
import { ChatFallbackAvatar } from "./chat-fallback-avatar";
import { MomentsFeed } from "./moments-feed";
import { applyChatMomentsCover } from "@/lib/chat-moments-cover";
import type { ChatCompletionResult } from "@/lib/chat-engine";
import { ChatScreenEffectOverlay, type ActiveScreenEffect } from "./chat-screen-effect";
import {
    formatChatDiceResultMessage,
    isDiceOnlyMessage,
    matchChatScreenEffectRule,
    rollChatDiceFace,
} from "@/lib/chat-screen-effects";
import { abortableDelay, throwIfAborted } from "@/lib/abort-utils";
import { GROUP_SELF_KEY, canGroupAdminAct, applyGroupAdminAction, buildGroupAdminNoticeText, getGroupMemberDisplayName, getGroupMuteRemainingMs, getGroupRole, isGroupMuted, formatMuteRemainingLabel, resolveGroupMemberKeyByName, type GroupAdminAction } from "@/lib/group-admin";
import { extractTextToolDirectiveText } from "@/lib/text-tool-protocol";
import { emitChatPluginEvent, getChatPluginHookBus, runChatPluginTransform } from "@/lib/chat-plugin-hooks";
import { CHAT_PLUGIN_TOAST_EVENT, getChatPluginRuntime } from "@/lib/chat-plugin-runtime";
import { ChatPluginSlot } from "@/components/chat/chat-plugin-slot";
import { CharacterScheduleCarousel } from "@/components/chat/character-schedule-carousel";
import { addChatFavorite } from "@/lib/favorites-storage";
import "@/styles/chat-composer.css";
import { useChatComposerViewport } from "./use-chat-composer-viewport";
import { resolveChatUiStyle, resolveChatBeautyPreset } from "@/lib/chat-beauty-preset";
import { useChatAppearance } from "./use-chat-appearance";
import { useGlassContrast } from "./use-glass-contrast";
import { getQuotePreview } from "@/lib/chat-quote-preview";
import {
    createOrGetStorySession,
    hydrateStoryStorage,
    loadStorySessionsForOwner,
    replaceStoryMessages,
    saveStoryLaunchTarget,
    updateStorySession,
    type StoryMessage,
} from "@/lib/story-storage";

// ── Call system message detection ──────────────────────────
// Call messages are stored with user/assistant role for correct prompt alternation,
// but should render as centered system notifications in the UI.
const CALL_SYS_RE = /\[我(?:向.+)?(?:发起了|挂断了|拒绝了|取消了)(?:群?(?:语音|视频)通话)/;
/** 日程条显示/隐藏的用户选择（默认隐藏，跨应用重启记住） */
const SCHEDULE_BAR_VISIBLE_KEY = "ai_phone_chat_schedule_bar_visible_v1";
function stripForcedStoryPreview(text: string): string {
    return extractChatAutomation(text).text;
}
function isCallSysMsg(msg: ChatMessage): boolean {
    return CALL_SYS_RE.test(msg.content);
}
/** Returns the effective UI role: call messages render as "system" regardless of stored role */
const ACTION_MEDIA_TYPES = new Set(["poke", "accept_red_packet", "decline_red_packet", "accept_transfer", "decline_transfer", "accept_payment_request", "decline_payment_request", "group_admin_notice"]);
// 拍一拍/群管理通知/通话留痕渲染成灰色系统小字，没有 💭 面板入口——
// 状态栏/内心独白/状态值挂上去会被显示层吞掉，挂载时必须跳过它们
function canCarryFoldedPanel(part: { content?: string; mediaType?: ChatMessage["mediaType"] }): boolean {
    if (part.mediaType === "poke" || part.mediaType === "group_admin_notice") return false;
    return !CALL_SYS_RE.test(part.content || "");
}
function uiRole(msg: ChatMessage): string {
    if (msg.role === "system" || ACTION_MEDIA_TYPES.has(msg.mediaType || "")) return "system";
    if (isCallSysMsg(msg)) return "system";
    return msg.role;
}

const CTX_MENU_ICON_SIZE = 17;

// 与内置匿名论坛的板块 id 保持一致；聊天里发帖只允许落在这 8 个板块
const FORUM_POST_BOARDS = [
    { id: "free", name: "自由畅谈" },
    { id: "confess", name: "心动信号" },
    { id: "chat", name: "吃瓜爆料" },
    { id: "tree", name: "树洞吐槽" },
    { id: "love", name: "情感天地" },
    { id: "sos", name: "江湖救急" },
    { id: "live", name: "直播现场" },
    { id: "shadow", name: "光影捕手" },
] as const;

type ForumPostDraft = {
    board: string;
    title: string;
    body: string;
};

type CtxMenuItemProps = {
    label: string;
    icon: ReactNode;
    danger?: boolean;
    onClick: () => void;
};

/** 竖排磨砂玻璃菜单项：左侧文字、右侧图标 */
function CtxMenuItem({ label, icon, danger, onClick }: CtxMenuItemProps) {
    return (
        <button
            type="button"
            onClick={(event) => {
                event.stopPropagation();
                onClick();
            }}
            className={danger ? "ctx-menu-item ctx-menu-item-danger" : "ctx-menu-item"}
        >
            <span className="ctx-menu-item-label">{label}</span>
            <span className="ctx-menu-item-icon" aria-hidden="true">{icon}</span>
        </button>
    );
}

function CtxMenuDivider() {
    return <div className="ctx-menu-divider" role="separator" />;
}

/** 聊天轮数：一问一答算一轮（群聊多个角色连续回复也只算一轮），按当前记录实时统计 */
function computeChatRoundStats(sessionId: string): { onlineRounds: number; offlineRounds: number } {
    let onlineRounds = 0;
    let awaitingReply = false;
    for (const message of loadChatMessages(sessionId)) {
        if (message.isRetracted || message.mediaData?.offlineImage) continue;
        if (message.role === "user") {
            awaitingReply = true;
            continue;
        }
        if (message.role !== "assistant") continue;
        if (
            message.mediaType === "tool_notice"
            || message.mediaType === "tool_call"
            || message.mediaType === "tool_result"
            || message.mediaType === "system_instruction"
            || message.mediaType === "group_admin_notice"
        ) continue;
        if (awaitingReply) {
            onlineRounds += 1;
            awaitingReply = false;
        }
    }
    const offlineRounds = loadChatOfflineTurns(sessionId).filter(turn => turn.userContent.trim()).length;
    return { onlineRounds, offlineRounds };
}

function chatStatsSessionName(session: ChatSession, characters: Character[]): string {
    if (session.isGroup) return session.groupName?.trim() || "群聊";
    if (session.alias?.trim()) return session.alias.trim();
    return characters.find(item => item.id === session.contactId)?.name || "未命名会话";
}

function chatStatsSessionAvatar(session: ChatSession, characters: Character[]): string {
    if (session.isGroup) return "";
    return resolveChatCharacterAvatar(characters.find(item => item.id === session.contactId));
}

function chatStatsGroupAvatarItems(session: ChatSession, characters: Character[]): { id: string; avatar: string }[] {
    return (session.participantIds || [])
        .map(id => characters.find(item => item.id === id))
        .filter((item): item is Character => !!item)
        .map(item => ({ id: item.id, avatar: resolveChatCharacterAvatar(item) }))
        .slice(0, 4);
}

/** 聊天统计悬浮框：展示当前会话轮数，并可切换查看其它会话 */
function ChatStatsOverlay({ currentSessionId, userAvatar, userName, onClose }: {
    currentSessionId: string;
    userAvatar: string;
    userName: string;
    onClose: () => void;
}) {
    const sessions = useMemo(() => {
        const list = loadChatSessions();
        return [...list].sort((a, b) => {
            if (a.id === currentSessionId) return -1;
            if (b.id === currentSessionId) return 1;
            return (b.updatedAt || "").localeCompare(a.updatedAt || "");
        });
    }, [currentSessionId]);
    const characters = useMemo(() => loadCharacters(), []);
    const [activeId, setActiveId] = useState(currentSessionId);
    const [pickerOpen, setPickerOpen] = useState(false);
    const stats = useMemo(() => computeChatRoundStats(activeId), [activeId]);
    const activeSession = sessions.find(item => item.id === activeId) || sessions[0];
    const activeSessionName = activeSession ? chatStatsSessionName(activeSession, characters) : "未命名会话";
    const chatAvatar = activeSession ? chatStatsSessionAvatar(activeSession, characters) : "";
    // 心电波形路径：静态底线 + 流动高亮各一条，桃心单独做心跳
    const ecgLeftPath = "M2 24 H26 l3 -0.4 l3 -12 l4 24 l4 -18 l3 6 H62";
    const ecgRightPath = "M78 24 H98 l3 0 l3 -12 l4 24 l4 -18 l3 6 H138";

    return (
        <div className="modal-overlay chat-stats-overlay" onClick={onClose}>
            <div
                className="modal-dialog chat-stats-dialog"
                style={{ width: "86%", maxWidth: 340, padding: 18, gap: 12 }}
                onClick={event => { event.stopPropagation(); setPickerOpen(false); }}
            >
                <div className="text-center">
                    <span className="menu-label">聊天统计</span>
                </div>

                <div className="relative flex items-center justify-between gap-2 px-1">
                    <button
                        type="button"
                        className="flex min-w-0 flex-col items-center gap-1"
                        onClick={event => {
                            event.stopPropagation();
                            setPickerOpen(open => !open);
                        }}
                        aria-label="切换查看的会话"
                    >
                        <span className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--c-input)] ring-2 ring-white/60">
                            {activeSession?.isGroup ? (
                                <GroupAvatarGrid items={chatStatsGroupAvatarItems(activeSession, characters)} />
                            ) : chatAvatar ? (
                                <img src={chatAvatar} alt="" className="h-full w-full object-cover" />
                            ) : (
                                <User size={22} color="var(--c-text)" />
                            )}
                        </span>
                        <span className="menu-desc max-w-[120px] truncate">{activeSessionName}</span>
                    </button>

                    <svg viewBox="0 0 140 44" className="h-10 min-w-0 flex-1" fill="none" aria-hidden="true">
                        <path
                            d={ecgLeftPath}
                            className="chat-stats-ecg"
                            stroke="rgba(192, 115, 85, 0.8)"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        <path
                            d={ecgRightPath}
                            className="chat-stats-ecg"
                            stroke="rgba(192, 115, 85, 0.8)"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        <path
                            d={ecgLeftPath}
                            className="chat-stats-ecg-flow"
                            stroke="rgba(236, 158, 126, 0.95)"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        <path
                            d={ecgRightPath}
                            className="chat-stats-ecg-flow"
                            stroke="rgba(236, 158, 126, 0.95)"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        <path
                            d="M70 29 C64 24.6 61.5 22 61.5 19.2 C61.5 16.9 63.3 15 65.7 15 C67.4 15 69 16 70 17.4 C71 16 72.6 15 74.3 15 C76.7 15 78.5 16.9 78.5 19.2 C78.5 22 76 24.6 70 29 Z"
                            className="chat-stats-heart"
                            fill="rgba(192, 115, 85, 0.8)"
                        />
                    </svg>

                    <div className="flex min-w-0 flex-col items-center gap-1">
                        <span className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-full bg-[var(--c-input)] ring-2 ring-white/60">
                            {userAvatar ? (
                                <img src={userAvatar} alt="" className="h-full w-full object-cover" />
                            ) : (
                                <User size={22} color="var(--c-text)" />
                            )}
                        </span>
                        <span className="menu-desc max-w-[120px] truncate">{userName || "我"}</span>
                    </div>

                    {pickerOpen && (
                        <div
                            className="absolute left-0 right-0 top-[74px] z-20 flex gap-2 overflow-x-auto rounded-2xl border border-white/50 bg-white/60 p-2.5 shadow-lg"
                            style={{
                                WebkitBackdropFilter: "blur(20px) saturate(1.2)",
                                backdropFilter: "blur(20px) saturate(1.2)",
                                transform: "scale(0.5)",
                                transformOrigin: "top left",
                            }}
                            onClick={event => event.stopPropagation()}
                        >
                            {sessions.map(item => {
                                const isActive = item.id === activeId;
                                const avatar = chatStatsSessionAvatar(item, characters);
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        className="flex w-14 shrink-0 flex-col items-center gap-1"
                                        onClick={() => { setActiveId(item.id); setPickerOpen(false); }}
                                    >
                                        <span className={`grid h-10 w-10 place-items-center overflow-hidden rounded-full bg-[var(--c-input)] ${isActive ? "ring-2 ring-[#c07355]" : "ring-1 ring-white/70"}`}>
                                            {item.isGroup ? (
                                                <GroupAvatarGrid items={chatStatsGroupAvatarItems(item, characters)} />
                                            ) : avatar ? (
                                                <img src={avatar} alt="" className="h-full w-full object-cover" />
                                            ) : (
                                                <User size={18} color="var(--c-text)" />
                                            )}
                                        </span>
                                        <span className="menu-desc max-w-[56px] truncate">
                                            {chatStatsSessionName(item, characters)}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>

                <div className="grid w-full grid-cols-2 gap-3">
                    <div className="rounded-xl bg-[rgba(255,255,255,0.55)] px-3 py-3 text-center">
                        <div className="menu-desc">线上</div>
                        <div className="mt-1 text-[22px] font-bold leading-none text-[var(--c-text-title)]">
                            {stats.onlineRounds}
                            <span className="ml-1 text-[12px] font-medium">轮</span>
                        </div>
                    </div>
                    <div className="rounded-xl bg-[rgba(255,255,255,0.55)] px-3 py-3 text-center">
                        <div className="menu-desc">线下</div>
                        <div className="mt-1 text-[22px] font-bold leading-none text-[var(--c-text-title)]">
                            {stats.offlineRounds}
                            <span className="ml-1 text-[12px] font-medium">轮</span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

function isChatRoomElementVisible(element: HTMLElement | null): boolean {
    if (!element || !element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden";
}

function splitOfflineParagraphs(text: string): string[] {
    const normalized = text.replace(/\r\n?/g, "\n").trim();
    if (!normalized) return [];
    const splitPlainText = (value: string) => value
        .split(/\n\s*\n+/)
        .map(part => part.trim())
        .filter(Boolean);

    const parts: string[] = [];
    const fenceRx = /(^|\n)([ \t]*)(```|~~~)[^\n]*\n[\s\S]*?\n[ \t]*\3(?=\n|$)/g;
    let cursor = 0;
    let match: RegExpExecArray | null;

    while ((match = fenceRx.exec(normalized)) !== null) {
        const fenceStart = match.index + match[1].length;
        const before = normalized.slice(cursor, fenceStart);
        parts.push(...splitPlainText(before));

        const fencedBlock = normalized.slice(fenceStart, fenceRx.lastIndex).trim();
        if (fencedBlock) parts.push(fencedBlock);
        cursor = fenceRx.lastIndex;
    }

    parts.push(...splitPlainText(normalized.slice(cursor)));
    return parts;
}

function hasOfflineHtmlPreview(text: string): boolean {
    return splitOfflineParagraphs(text).some(part => isStandaloneHtmlPreviewContent(part));
}

/** 线下正文转朗读文本：去掉 HTML/代码块/markdown 标记，只留能念出口的文字 */
function toOfflineSpeechText(text: string): string {
    return text
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/```[\s\S]*?```/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/!\[[^\]]*]\([^)]*\)/g, " ")
        .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
        .replace(/[*_~`#>|]+/g, " ")
        .replace(/^\s*[-+]\s+/gm, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
}

const OfflineAssistantTextBlock = memo(function OfflineAssistantTextBlock({
    text,
    defaultExpanded,
    voicePlaying,
    voiceBusy,
    onVoiceSpeak,
}: {
    text: string;
    defaultExpanded: boolean;
    voicePlaying?: string | null;
    voiceBusy?: string | null;
    onVoiceSpeak?: (text: string) => void;
}) {
    const paragraphs = useMemo(() => splitOfflineParagraphs(text), [text]);
    if (paragraphs.length <= 1) {
        return <BilingualTextBlock text={text} mode="markdown" defaultExpanded={defaultExpanded} htmlFrameVariant="offline" voicePlaying={voicePlaying} voiceBusy={voiceBusy} onVoiceSpeak={onVoiceSpeak} />;
    }
    return (
        <div className="chat-offline-paragraph-stack">
            {paragraphs.map((paragraph, index) => (
                <div className="chat-offline-paragraph" key={`${index}-${paragraph.slice(0, 16)}`}>
                    <BilingualTextBlock text={paragraph} mode="markdown" defaultExpanded={defaultExpanded} htmlFrameVariant="offline" voicePlaying={voicePlaying} voiceBusy={voiceBusy} onVoiceSpeak={onVoiceSpeak} />
                </div>
            ))}
        </div>
    );
});

// 群聊头像拼图（2×2），与聊天列表里的群头像保持一致
const GroupAvatarGrid = memo(function GroupAvatarGrid({ items }: { items: { id: string; avatar: string }[] }) {
    return (
        <div className="chat-group-avatar-grid" aria-hidden="true">
            {items.map(item => (
                <span key={item.id} className="chat-group-avatar-cell">
                    {item.avatar ? <img src={item.avatar} alt="" /> : null}
                </span>
            ))}
        </div>
    );
});

const CHAT_VISUAL_MEDIA_TYPES = new Set([
    "sticker",
    "dice",
    "red_packet",
    "transfer",
    "payment_request",
    "gift",
    "contact_card",
    "image",
    "location",
    "music_share",
    "listening_invite",
    "xiaohongshu_note_share",
    "moment_share",
    "app_card",
    "audio",
    "video",
    "quote",
    "media_file",
]);

const WEIXIN_CLOUD_DELETE_TIMEOUT_MS = 15000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error(message)), timeoutMs);
        promise.then(
            value => {
                window.clearTimeout(timer);
                resolve(value);
            },
            error => {
                window.clearTimeout(timer);
                reject(error);
            },
        );
    });
}

function getWeixinCloudDeleteTargetCount(messages: ChatMessage[]): number {
    const targets = new Set<string>();
    for (const message of messages) {
        const sync = message.cloudSync;
        if (sync?.source !== "weixin-cloud") continue;
        if (!sync.botId || !sync.externalId) continue;
        targets.add(`${sync.botId}\u0000${sync.externalId}`);
    }
    return targets.size;
}

const CHAT_MEDIA_BUBBLE_TYPES = new Set([
    "sticker",
    "dice",
    "red_packet",
    "transfer",
    "payment_request",
    "gift",
    "contact_card",
    "image",
    "location",
    "music_share",
    "listening_invite",
    "xiaohongshu_note_share",
    "moment_share",
    "app_card",
    "media_file",
]);

const STANDALONE_CARD_BUBBLE_STYLE = {
    background: "transparent",
    border: "none",
    boxShadow: "none",
    backdropFilter: "none",
    WebkitBackdropFilter: "none",
    padding: 0,
    overflow: "visible",
} as const;

function getChatFlowVisibleContent(msg: ChatMessage, displayContent?: string): string {
    return normalizeTextBubbleContent(displayContent ?? msg.content);
}

function isChatVisualMedia(msg: ChatMessage): boolean {
    return !!msg.mediaType && CHAT_VISUAL_MEDIA_TYPES.has(msg.mediaType);
}
/** 思维链触发条的单行摘要：取首个非空行并剥离 markdown 标记（**、`、# 等），避免星号原样显示 */

function isHiddenChatFlowMessage(msg: ChatMessage, displayContent?: string): boolean {
    if (msg.mediaType === "tool_result" || msg.mediaType === "tool_call") return true;
    // 只有隐藏提示词、没有可见文案的紧凑系统指令不渲染（如见面取消事件）
    if (isSystemInstructionMessage(msg) && msg.mediaData?.compactSystemInstruction) {
        if (!getSystemInstructionDisplayContent(msg.content)) return true;
    }
    return !isChatVisualMedia(msg)
        && !getChatFlowVisibleContent(msg, displayContent)
        && uiRole(msg) !== "system"
        && !msg.statusPanel
        && !msg.innerMonologue
        && !msg.reasoningText;
}

// ── Background generation tracking ──────────────────────────
const GENERATING_PREFIX = "chat-generating:";
const CHAT_BG_COMPLETE = "chat-bg-complete";
const CHAT_OFFLINE_MODE_PREFIX = "chat-offline-mode:";
const CHAT_THEATER_MODE_PREFIX = "chat-theater-mode:";
const GENERATING_LOCK_TTL_MS = 5 * 60 * 1000;
const OFFLINE_INITIAL_LOAD = 10;
const OFFLINE_LOAD_MORE_COUNT = 10;

type PendingNativeToolCall = {
    id: string;
    name: string;
};

type ActiveGenerationRun = {
    runId: string;
    controller: AbortController;
    pendingNativeToolCalls: PendingNativeToolCall[];
};

type GenerationRunGuard = {
    signal?: AbortSignal;
    isActive?: () => boolean;
};

type AssistantMessageDraft = Omit<ChatMessage, "id" | "createdAt" | "status"> & { status?: ChatMessage["status"] };

type ManagedGenerationOptions = {
    history: ChatMessage[];
    errorPrefix?: string;
    onDecline?: () => void | Promise<void>;
    /** 仅本次生成使用，不落为可见消息或聊天记录。 */
    retryInstruction?: string;
};

const activeGenerationRuns = new Map<string, ActiveGenerationRun>();
const activeOfflineGenerationRuns = new Map<string, Omit<ActiveGenerationRun, "pendingNativeToolCalls">>();

function generationLockKey(sessionId: string): string {
    return GENERATING_PREFIX + sessionId;
}

function setGenerationLock(sessionId: string): void {
    kvSet(generationLockKey(sessionId), JSON.stringify({ startedAt: Date.now() }));
}

function clearGenerationLock(sessionId: string): void {
    kvRemove(generationLockKey(sessionId));
}

function hasActiveGenerationLock(sessionId: string): boolean {
    const key = generationLockKey(sessionId);
    const raw = kvGet(key);
    if (!raw) return false;
    let startedAt = 0;
    try {
        const parsed = JSON.parse(raw);
        startedAt = Number(parsed?.startedAt) || 0;
    } catch {
        startedAt = 0;
    }
    if (!startedAt || Date.now() - startedAt > GENERATING_LOCK_TTL_MS) {
        kvRemove(key);
        return false;
    }
    return true;
}

function createGenerationRun(sessionId: string): ActiveGenerationRun {
    const existing = activeGenerationRuns.get(sessionId);
    existing?.controller.abort();
    const run: ActiveGenerationRun = {
        runId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        controller: new AbortController(),
        pendingNativeToolCalls: [],
    };
    activeGenerationRuns.set(sessionId, run);
    return run;
}

function isGenerationRunActive(sessionId: string, runId: string): boolean {
    const run = activeGenerationRuns.get(sessionId);
    return Boolean(run && run.runId === runId && !run.controller.signal.aborted);
}

function finishGenerationRun(sessionId: string, runId: string): boolean {
    const run = activeGenerationRuns.get(sessionId);
    if (!run || run.runId !== runId) return false;
    activeGenerationRuns.delete(sessionId);
    return true;
}

function trackNativeToolCalls(sessionId: string, runId: string, calls: PendingNativeToolCall[]): void {
    const run = activeGenerationRuns.get(sessionId);
    if (!run || run.runId !== runId) return;
    const existingIds = new Set(run.pendingNativeToolCalls.map(call => call.id));
    for (const call of calls) {
        if (call.id && !existingIds.has(call.id)) {
            run.pendingNativeToolCalls.push(call);
            existingIds.add(call.id);
        }
    }
}

function resolveNativeToolCall(sessionId: string, runId: string, toolCallId: string): void {
    const run = activeGenerationRuns.get(sessionId);
    if (!run || run.runId !== runId) return;
    run.pendingNativeToolCalls = run.pendingNativeToolCalls.filter(call => call.id !== toolCallId);
}

function cancelGenerationRun(sessionId: string): ActiveGenerationRun | null {
    const run = activeGenerationRuns.get(sessionId);
    if (!run) return null;
    run.controller.abort();
    activeGenerationRuns.delete(sessionId);
    return run;
}

function isAbortLikeError(error: unknown): boolean {
    if (!error) return false;
    if (error instanceof DOMException && error.name === "AbortError") return true;
    if (error instanceof Error) {
        return error.name === "AbortError" || /aborted|abort/i.test(error.message);
    }
    return false;
}

function throwIfGenerationStopped(guard?: GenerationRunGuard): void {
    throwIfAborted(guard?.signal);
    if (guard?.isActive && !guard.isActive()) {
        throw new DOMException("Aborted", "AbortError");
    }
}

function createOfflineGenerationRun(sessionId: string): Omit<ActiveGenerationRun, "pendingNativeToolCalls"> {
    const existing = activeOfflineGenerationRuns.get(sessionId);
    existing?.controller.abort();
    const run = {
        runId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        controller: new AbortController(),
    };
    activeOfflineGenerationRuns.set(sessionId, run);
    return run;
}

function isOfflineGenerationRunActive(sessionId: string, runId: string): boolean {
    const run = activeOfflineGenerationRuns.get(sessionId);
    return Boolean(run && run.runId === runId && !run.controller.signal.aborted);
}

function finishOfflineGenerationRun(sessionId: string, runId: string): boolean {
    const run = activeOfflineGenerationRuns.get(sessionId);
    if (!run || run.runId !== runId) return false;
    activeOfflineGenerationRuns.delete(sessionId);
    return true;
}

function cancelOfflineGenerationRun(sessionId: string): boolean {
    const run = activeOfflineGenerationRuns.get(sessionId);
    if (!run) return false;
    run.controller.abort();
    activeOfflineGenerationRuns.delete(sessionId);
    return true;
}

// ── Rich media reprocessing on mount ──────────────────────────

const TIME_GAP = 1 * 60 * 1000;

function shouldShowTimestamp(currentMsg: string, prevMsg: string | null): boolean {
    if (!prevMsg) return true; // First message always shows time
    return new Date(currentMsg).getTime() - new Date(prevMsg).getTime() > TIME_GAP;
}

type ChatRoomProps = {
    inspection?: ReverseChatControl;
    session: ChatSession;
    onBack: () => void;
    /** 会话在设置页被删除后回调：由外层卸载本聊天室并回到列表 */
    onDeleted?: () => void;
    /** Embedded callers can observe user-sent rich messages without duplicating chat logic. */
    onUserMessageSent?: (message: ChatMessage) => void;
    contactCallRequest?: { id: string; type: "voice" | "video" };
    onContactCallHandled?: () => void;
};

type OfflineActionTarget = {
    turnId: string;
    role: "user" | "assistant";
};

type ContextMenuAnchor = {
    x: number;
    y: number;
};

type RenderChatMessage = ChatMessage & {
    displayProjected?: boolean;
    displaySourceId?: string;
};

type ScrollAnchorSnapshot = {
    messageId: string;
    offsetDelta: number;
};

type PendingMessageJump = {
    messageId: string;
    fallbackMessageId?: string;
};

const TRANSIENT_MESSAGE_PREFIX = "ui-transient-";
type RichModalKind = "photo" | "text_photo" | "red_packet" | "transfer" | "location" | "transfer_target" | "voice_msg" | "gift" | "system_instruction";
type ChatTextInputHandle = {
    appendText: (text: string, options?: { focus?: boolean }) => void;
    clear: () => void;
};
type OfflineTextInputHandle = {
    clear: () => void;
    setText: (text: string) => void;
    restoreIfEmpty: (text: string) => void;
};

function isTransientMessage(msg: Pick<ChatMessage, "id"> | string): boolean {
    return (typeof msg === "string" ? msg : msg.id).startsWith(TRANSIENT_MESSAGE_PREFIX);
}

function copyTextToClipboard(text: string): void {
    const fallbackCopy = () => {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        try { document.execCommand("copy"); } catch {}
        document.body.removeChild(ta);
    };
    if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).catch(fallbackCopy);
    } else {
        fallbackCopy();
    }
}

function MemoryWriteRequestCard({
    msg,
    onApprove,
    onIgnore,
}: {
    msg: ChatMessage;
    onApprove: (msg: ChatMessage) => void | Promise<void>;
    onIgnore: (msg: ChatMessage) => void;
}) {
    const status = msg.mediaData?.memoryRequestStatus || "pending";
    const content = msg.mediaData?.memoryContent || msg.content;
    const reason = msg.mediaData?.memoryReason;
    const importance = msg.mediaData?.memoryImportance;
    const statusText = status === "approved" ? "已写入长期记忆" : status === "ignored" ? "已忽略本次写入" : "等待你确认";

    return (
        <div className="w-[280px] rounded-2xl border border-[var(--c-border)] bg-[var(--c-card)]/95 backdrop-blur px-4 py-3 flex flex-col gap-3 ui-bubble-shadow">
            <div className="flex items-center justify-between gap-3">
                <span className="menu-label">对方想记住这件事</span>
                <span className="menu-desc !mt-0 shrink-0">{statusText}</span>
            </div>
            <div className="rounded-xl bg-[var(--c-input)]/70 px-3 py-2">
                <p className="menu-desc !mt-0 leading-6 whitespace-pre-wrap">{content}</p>
            </div>
            {(reason || typeof importance === "number") && (
                <div className="flex flex-col gap-1">
                    {reason && <span className="menu-desc !mt-0">原因：{reason}</span>}
                    {typeof importance === "number" && <span className="menu-desc !mt-0">重要性：{importance.toFixed(2)}</span>}
                </div>
            )}
            {status === "pending" ? (
                <div className="flex gap-2">
                    <button onClick={() => void onApprove(msg)} className="ui-btn ui-btn-primary flex-1">确认写入</button>
                    <button onClick={() => onIgnore(msg)} className="ui-btn ui-btn-outline flex-1">忽略</button>
                </div>
            ) : null}
        </div>
    );
}

function SystemInstructionCard({ content }: { content: string }) {
    return (
        <>
            <div className="chat-system-instruction-head">
                <span className="chat-system-instruction-title">系统指令</span>
            </div>
            <div className="chat-system-instruction-body">{content}</div>
        </>
    );
}

type CustomChatPlusPresentation = "panel" | "modal" | "fullscreen" | "none";

type ActiveCustomChatPlus = {
    app: InstalledCustomApp;
    action: RegisteredCustomAppChatPlusAction;
    presentation: Exclude<CustomChatPlusPresentation, "fullscreen">;
    launchContext: Record<string, unknown>;
};

function getCustomChatPlusPresentation(action: RegisteredCustomAppChatPlusAction): CustomChatPlusPresentation {
    if (action.presentation === "fullscreen" || action.presentation === "app") return "fullscreen";
    if (action.presentation === "modal") return "modal";
    if (action.presentation === "none") return "none";
    return "panel";
}

function normalizeCustomPanelHeight(value: unknown): string | undefined {
    const text = String(value ?? "").trim();
    if (!text) return undefined;
    if (/^\d{2,3}$/.test(text)) return `${Math.max(220, Math.min(680, Number(text)))}px`;
    if (/^\d{2,3}px$/.test(text)) return text;
    if (/^\d{2,3}vh$/.test(text)) return text;
    if (/^calc\([^)]+\)$/.test(text)) return text;
    return undefined;
}

// 功能列表（加号面板）的收藏夹与排序：{ order: 按显示顺序的 id 列表, favorites: 收藏的 id 列表 }
const PLUS_MENU_LAYOUT_KEY = "chat.plusMenu.layout.v1";
type PlusMenuLayout = { order: string[]; favorites: string[] };
function loadPlusMenuLayout(): PlusMenuLayout {
    try {
        const raw = kvGet(PLUS_MENU_LAYOUT_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<PlusMenuLayout> | null;
            const order = Array.isArray(parsed?.order) ? parsed!.order.filter((id): id is string => typeof id === "string") : [];
            const favorites = Array.isArray(parsed?.favorites) ? parsed!.favorites.filter((id): id is string => typeof id === "string") : [];
            return { order, favorites };
        }
    } catch { /* 忽略损坏的本地记录 */ }
    return { order: [], favorites: [] };
}

const ChatTextInputBar = memo(forwardRef<ChatTextInputHandle, {
    /** 当前会话，用于按会话保存未发送的输入草稿 */
    sessionId: string;
    characterName: string;
    characterId: string;
    isGroup: boolean;
    isSpectator: boolean;
    muteUntilMs: number;
    isGenerating: boolean;
    theaterMode: boolean;
    enterToSendEnabled: boolean;
    storyEntryEnabled: boolean;
    quotingMessage: ChatMessage | null;
    showEmojiPanel: boolean;
    showStickerPanel: boolean;
    showDanmakuPanel: boolean;
    showPlusMenu: boolean;
    /** 弹幕功能开关：false 时不显示弹幕按钮与面板 */
    danmakuEnabled?: boolean;
    /** 当前会话已生成的弹幕（按时间追加） */
    danmakuItems: string[];
    /** 从该下标起是最新一批弹幕，颜色更亮 */
    danmakuHighlightFrom: number;
    danmakuLoading: boolean;
    danmakuError: string | null;
    customPlusActions: RegisteredCustomAppChatPlusAction[];
    onClearQuote: () => void;
    onToggleOfflineMode: () => void;
    onClosePanels: () => void;
    onToggleEmojiPanel: () => void;
    onToggleStickerPanel: () => void;
    onToggleDanmakuPanel: () => void;
    onRefreshDanmaku: () => void;
    onTogglePlusMenu: () => void;
    onToggleTheaterMode: () => void;
    onCloseTheaterMode: () => void;
    onOpenRichModal: (modal: RichModalKind) => void;
    onOpenCustomPlusAction: (action: RegisteredCustomAppChatPlusAction) => void;
    onOpenChatStats: () => void;
    onOpenDaySchedule: () => void;
    onStartVideoCall: () => void;
    onStartVoiceCall: () => void;
    onReversePhone: () => void;
    onSendText: (text: string, options?: { autoReply?: boolean }) => boolean;
    onStopGeneration: () => void;
    onTriggerAIResponse: () => void;
    onSendSticker: (name: string, url?: string) => void;
    isQingjiao?: boolean;
}>(function ChatTextInputBar({
    sessionId,
    characterName,
    characterId,
    isGroup,
    isSpectator,
    muteUntilMs,
    isGenerating,
    theaterMode,
    enterToSendEnabled,
    storyEntryEnabled,
    quotingMessage,
    showEmojiPanel,
    showStickerPanel,
    showDanmakuPanel,
    showPlusMenu,
    danmakuEnabled,
    danmakuItems,
    danmakuHighlightFrom,
    danmakuLoading,
    danmakuError,
    customPlusActions,
    onClearQuote,
    onToggleOfflineMode,
    onClosePanels,
    onToggleEmojiPanel,
    onToggleStickerPanel,
    onToggleDanmakuPanel,
    onRefreshDanmaku,
    onTogglePlusMenu,
    onToggleTheaterMode,
    onCloseTheaterMode,
    onOpenRichModal,
    onOpenCustomPlusAction,
    onOpenChatStats,
    onOpenDaySchedule,
    onStartVideoCall,
    onStartVoiceCall,
    onReversePhone,
    onSendText,
    onStopGeneration,
    onTriggerAIResponse,
    onSendSticker,
    isQingjiao,
}, ref) {
    const [inputText, setInputText] = useState(() => loadChatOnlineDraft(sessionId));
    // 当前输入内容归属的会话（切换会话时草稿要写回原来的会话）
    const textOwnerRef = useRef(sessionId);
    const inputTextRef = useRef(inputText);
    useEffect(() => {
        inputTextRef.current = inputText;
        // 输入变化后防抖保存草稿：退出聊天室再进入时还能看到
        const timer = window.setTimeout(() => saveChatOnlineDraft(textOwnerRef.current, inputText), 300);
        return () => window.clearTimeout(timer);
    }, [inputText]);
    // 卸载（退出聊天室）时立即落盘，避免防抖还没触发就丢失
    useEffect(() => () => {
        saveChatOnlineDraft(textOwnerRef.current, inputTextRef.current);
    }, []);
    const composerRef = useRef<HTMLDivElement | null>(null);
    const compactComposer = isQingjiao === true;
    useChatComposerViewport(composerRef, compactComposer);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    // 表情包搜索联想：ESC/失焦置 true 隐藏，输入变化重新开启
    const [suggestClosed, setSuggestClosed] = useState(false);
    const [inputFocused, setInputFocused] = useState(false);
    // 围观群/被禁言：输入与富媒体入口全部锁定，只留线下切换和生成按钮
    const [muteNowTick, setMuteNowTick] = useState(() => Date.now());
    useEffect(() => {
        if (!muteUntilMs || muteUntilMs <= Date.now()) return;
        const timer = window.setInterval(() => setMuteNowTick(Date.now()), 30000);
        return () => window.clearInterval(timer);
    }, [muteUntilMs]);
    const muteRemainingMs = muteUntilMs > muteNowTick ? muteUntilMs - muteNowTick : 0;
    // 围观群也允许输入：输入内容作为「情景旁白」引导群聊，而不是本人发言
    const inputLocked = muteRemainingMs > 0;

    // 功能列表收藏夹/排序
    const plusMenuOrganizerEnabled = isQingjiao === true;
    const [plusMenuLayout, setPlusMenuLayout] = useState<PlusMenuLayout>(loadPlusMenuLayout);
    const [plusMenuEditing, setPlusMenuEditing] = useState(false);
    const [favoritesExpanded, setFavoritesExpanded] = useState(false);
    const plusMenuLongPressRef = useRef<number | null>(null);
    const plusMenuLongPressFiredRef = useRef(false);
    const plusMenuDragRef = useRef<{ id: string; pointerId: number } | null>(null);
    const [plusMenuDraggingId, setPlusMenuDraggingId] = useState<string | null>(null);
    const clearPlusMenuLongPress = () => {
        if (plusMenuLongPressRef.current !== null) {
            window.clearTimeout(plusMenuLongPressRef.current);
            plusMenuLongPressRef.current = null;
        }
    };
    // 结束拖动时直接把当前顺序落盘，不再需要「完成」按钮
    const finishPlusMenuDrag = useCallback((pointerId?: number) => {
        const drag = plusMenuDragRef.current;
        if (!drag) return;
        if (pointerId !== undefined && pointerId !== drag.pointerId) return;
        plusMenuDragRef.current = null;
        setPlusMenuDraggingId(null);
        setPlusMenuLayout(current => {
            kvSet(PLUS_MENU_LAYOUT_KEY, JSON.stringify(current));
            return current;
        });
        // 拖动后的这一次点击不应触发表项，延迟放开抑制标记
        window.setTimeout(() => { plusMenuLongPressFiredRef.current = false; }, 500);
    }, []);
    const beginPlusMenuLongPress = (event: React.PointerEvent<HTMLDivElement>, id: string) => {
        if (!plusMenuOrganizerEnabled) return;
        clearPlusMenuLongPress();
        plusMenuLongPressFiredRef.current = false;
        const pointerId = event.pointerId;
        plusMenuLongPressRef.current = window.setTimeout(() => {
            plusMenuLongPressRef.current = null;
            plusMenuLongPressFiredRef.current = true;
            setFavoritesExpanded(true);
            setPlusMenuEditing(true);
            plusMenuDragRef.current = { id, pointerId };
            setPlusMenuDraggingId(id);
            if (typeof navigator !== "undefined" && navigator.vibrate) navigator.vibrate(10);
        }, 500);
    };
    useEffect(() => {
        if (!showPlusMenu) setPlusMenuEditing(false);
    }, [showPlusMenu]);
    useEffect(() => () => clearPlusMenuLongPress(), []);

    const resetTextareaHeight = () => {
        if (textareaRef.current) textareaRef.current.style.height = "auto";
    };

    const resizeTextarea = useCallback(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.style.height = "auto";
        ta.style.height = Math.min(ta.scrollHeight, compactComposer ? 72 : 120) + "px";
    }, [compactComposer]);

    // 进入时把恢复的草稿撑开；切换会话时先把旧会话草稿落盘，再载入新会话草稿
    useEffect(() => {
        if (textOwnerRef.current === sessionId) {
            requestAnimationFrame(resizeTextarea);
            return;
        }
        saveChatOnlineDraft(textOwnerRef.current, inputTextRef.current);
        textOwnerRef.current = sessionId;
        setInputText(loadChatOnlineDraft(sessionId));
        requestAnimationFrame(resizeTextarea);
    }, [sessionId, resizeTextarea]);

    const appendText = useCallback((text: string, options?: { focus?: boolean }) => {
        setInputText(prev => prev + text);
        requestAnimationFrame(() => {
            const ta = textareaRef.current;
            if (!ta) return;
            ta.style.height = "auto";
            ta.style.height = Math.min(ta.scrollHeight, compactComposer ? 72 : 120) + "px";
            if (options?.focus !== false) ta.focus();
        });
    }, [compactComposer]);

    useImperativeHandle(ref, () => ({
        appendText,
        clear: () => {
            setInputText("");
            resetTextareaHeight();
        },
    }), [appendText]);

    const handleSubmit = () => {
        if (inputLocked) return;
        if (isGenerating) {
            onStopGeneration();
            return;
        }
        const trimmed = inputText.trim();
        if (!trimmed) return;
        if (!onSendText(trimmed)) return;
        setInputText("");
        resetTextareaHeight();
        onClosePanels();
    };

    const danmakuVisible = showDanmakuPanel && danmakuEnabled !== false;
    const panelOpen = showEmojiPanel || showStickerPanel || danmakuVisible || showPlusMenu;
    // 点底栏以外的任意位置（消息区、标题栏等）时收起功能面板
    useEffect(() => {
        if (!panelOpen) return;
        const handleOutside = (event: Event) => {
            const root = composerRef.current;
            const target = event.target as Node | null;
            if (!root || !target) return;
            if (!root.contains(target)) onClosePanels();
        };
        document.addEventListener("pointerdown", handleOutside, true);
        document.addEventListener("touchstart", handleOutside, true);
        document.addEventListener("click", handleOutside, true);
        return () => {
            document.removeEventListener("pointerdown", handleOutside, true);
            document.removeEventListener("touchstart", handleOutside, true);
            document.removeEventListener("click", handleOutside, true);
        };
    }, [panelOpen, onClosePanels]);
    const suggestEnabled = !inputLocked && !panelOpen && !suggestClosed && inputText.trim().length > 0;
    const plusMenuItems = [
        ...(compactComposer ? [{ id: "offline-mode", icon:<MessageCircle size={22} strokeWidth={1.5} color="var(--c-text)"/>, label:storyEntryEnabled ? "剧情入口" : "线下模式", onClick:onToggleOfflineMode}] : []),
        ...(!isGroup ? [{ id: "reverse-phone", icon: <PhoneCall size={22} strokeWidth={1.5} color="var(--c-text)" />, label: "他来查岗", onClick: onReversePhone }] : []),
        { id: "photo", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" /></svg>, label: "照片墙", onClick: () => onOpenRichModal("photo") },
        { id: "text-photo", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2" /><line x1="7" y1="8" x2="17" y2="8" /><line x1="7" y1="12" x2="14" y2="12" /><line x1="7" y1="16" x2="11" y2="16" /></svg>, label: "文字图片", onClick: () => onOpenRichModal("text_photo") },
        { id: "system-instruction", icon: <AlertCircle size={22} strokeWidth={1.5} color="var(--c-text)" />, label: "系统指令", onClick: () => onOpenRichModal("system_instruction") },
        { id: "theater-mode", icon: <Clapperboard size={22} strokeWidth={1.5} color={theaterMode ? "var(--c-icon-active)" : "var(--c-text)"} />, label: "番外指令模式", active: theaterMode, onClick: onToggleTheaterMode },
        { id: "video-call", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" /></svg>, label: "视频通话", onClick: onStartVideoCall },
        { id: "voice-call", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="22" /></svg>, label: "语音通话", onClick: onStartVoiceCall },
        { id: "red-packet", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="2" /><line x1="2" y1="10" x2="22" y2="10" /></svg>, label: "红包", onClick: () => onOpenRichModal("red_packet") },
        { id: "transfer", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><text x="12" y="16" textAnchor="middle" fontSize="12" fill="var(--c-text)" stroke="none">¥</text></svg>, label: "转账", onClick: () => onOpenRichModal(isGroup ? "transfer_target" : "transfer") },
        { id: "gift", icon: <Gift size={22} strokeWidth={1.5} color="var(--c-text)" />, label: "礼物", onClick: () => onOpenRichModal("gift") },
        { id: "listen-together", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6" /><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" /></svg>, label: "一起听", onClick: () => onOpenRichModal("listening" as any) },
        { id: "location", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" /></svg>, label: "位置", onClick: () => onOpenRichModal("location") },
        { id: "voice-msg", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" /><path d="M19 10v2a7 7 0 0 1-14 0v-2" /><line x1="12" y1="19" x2="12" y2="22" /><line x1="8" y1="22" x2="16" y2="22" /></svg>, label: "语音条", onClick: () => onOpenRichModal("voice_msg") },
        { id: "chat-stats", icon: <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--c-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><line x1="6" y1="20" x2="6" y2="11" /><line x1="12" y1="20" x2="12" y2="4" /><line x1="18" y1="20" x2="18" y2="8" /></svg>, label: "聊天统计", onClick: onOpenChatStats },
        { id: "day-schedule", icon: <CalendarDays size={22} strokeWidth={1.5} color="var(--c-text)" />, label: "日程", onClick: onOpenDaySchedule },
        ...customPlusActions.map(action => ({
            id: `custom:${action.appId}:${action.id}`,
            icon: action.appIconDataUrl
                ? <span className="chat-plus-custom-app-icon" style={{ backgroundImage: `url(${action.appIconDataUrl})` }} aria-hidden="true" />
                : <Blocks size={22} strokeWidth={1.5} color="var(--c-text)" />,
            label: action.label,
            onClick: () => onOpenCustomPlusAction(action),
        })),
    ];

    // 功能列表收藏夹/排序：按保存的顺序重排，并拆成「常用 / 收藏夹」两组
    const favoriteIdSet = useMemo(() => new Set(plusMenuLayout.favorites), [plusMenuLayout.favorites]);
    const orderedPlusMenuItems = useMemo(() => {
        const indexOf = new Map(plusMenuLayout.order.map((id, index) => [id, index]));
        return plusMenuItems
            .map((item, index) => ({ item, fallback: index }))
            .sort((a, b) => {
                const ai = indexOf.get(a.item.id);
                const bi = indexOf.get(b.item.id);
                if (ai === undefined && bi === undefined) return a.fallback - b.fallback;
                if (ai === undefined) return 1;
                if (bi === undefined) return -1;
                return ai - bi;
            })
            .map(entry => entry.item);
    }, [plusMenuItems, plusMenuLayout.order]);
    const favoritePlusMenuItems = orderedPlusMenuItems.filter(item => favoriteIdSet.has(item.id));
    const normalPlusMenuItems = orderedPlusMenuItems.filter(item => !favoriteIdSet.has(item.id));

    const persistPlusMenuLayout = (favorites: string[], order: string[]) => {
        const next: PlusMenuLayout = { order, favorites };
        setPlusMenuLayout(next);
        kvSet(PLUS_MENU_LAYOUT_KEY, JSON.stringify(next));
    };
    const togglePlusMenuFavorite = (id: string) => {
        const favorites = favoriteIdSet.has(id)
            ? plusMenuLayout.favorites.filter(favoriteId => favoriteId !== id)
            : [...plusMenuLayout.favorites, id];
        const order = orderedPlusMenuItems.map(item => item.id);
        persistPlusMenuLayout(favorites, order);
    };
    // 拖动排序时用最新分组数据，避免监听器里拿到过期闭包
    const plusMenuDragStateRef = useRef({ favoriteIdSet, favoritePlusMenuItems, normalPlusMenuItems, favorites: plusMenuLayout.favorites });
    plusMenuDragStateRef.current = { favoriteIdSet, favoritePlusMenuItems, normalPlusMenuItems, favorites: plusMenuLayout.favorites };
    useEffect(() => {
        if (!plusMenuDraggingId) return;
        const handleMove = (event: PointerEvent) => {
            const drag = plusMenuDragRef.current;
            if (!drag || event.pointerId !== drag.pointerId) return;
            event.preventDefault();
            const el = document.elementFromPoint(event.clientX, event.clientY);
            const targetId = el instanceof Element ? el.closest<HTMLElement>("[data-plus-item-id]")?.dataset.plusItemId : undefined;
            if (!targetId || targetId === drag.id) return;
            const live = plusMenuDragStateRef.current;
            const isFavorite = live.favoriteIdSet.has(drag.id);
            // 只在同一组（常用 / 收藏夹）内换位，跨组用「收藏/移出」
            if (isFavorite !== live.favoriteIdSet.has(targetId)) return;
            const group = (isFavorite ? live.favoritePlusMenuItems : live.normalPlusMenuItems).map(item => item.id);
            const from = group.indexOf(drag.id);
            const to = group.indexOf(targetId);
            if (from < 0 || to < 0) return;
            group.splice(from, 1);
            group.splice(to, 0, drag.id);
            const order = isFavorite
                ? [...live.normalPlusMenuItems.map(item => item.id), ...group]
                : [...group, ...live.favoritePlusMenuItems.map(item => item.id)];
            setPlusMenuLayout({ order, favorites: live.favorites });
        };
        const handleEnd = (event: PointerEvent) => finishPlusMenuDrag(event.pointerId);
        window.addEventListener("pointermove", handleMove, { passive: false });
        window.addEventListener("pointerup", handleEnd);
        window.addEventListener("pointercancel", handleEnd);
        return () => {
            window.removeEventListener("pointermove", handleMove);
            window.removeEventListener("pointerup", handleEnd);
            window.removeEventListener("pointercancel", handleEnd);
        };
    }, [plusMenuDraggingId, finishPlusMenuDrag]);

    const renderPlusMenuItem = (item: (typeof plusMenuItems)[number]) => (
        <div
            key={item.id}
            role="button"
            tabIndex={0}
            aria-label={item.label}
            title={item.label}
            className="chat-plus-menu-item flex flex-col items-center gap-1.5 cursor-pointer"
            data-plus-item-id={item.id}
            {...(item.active ? { "data-active": "" } : {})}
            {...(plusMenuEditing ? { "data-editing": "" } : {})}
            {...(plusMenuDraggingId === item.id ? { "data-dragging": "" } : {})}
            onClick={() => {
                if (plusMenuLongPressFiredRef.current) { plusMenuLongPressFiredRef.current = false; return; }
                if (!plusMenuEditing) item.onClick();
            }}
            onKeyDown={event => { if (!plusMenuEditing && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); item.onClick(); } }}
            onPointerDown={event => beginPlusMenuLongPress(event, item.id)}
            onPointerUp={event => { clearPlusMenuLongPress(); finishPlusMenuDrag(event.pointerId); }}
            onPointerLeave={clearPlusMenuLongPress}
            onPointerCancel={clearPlusMenuLongPress}
            onContextMenu={event => { event.preventDefault(); setPlusMenuEditing(true); }}
        >
            <div className="chat-plus-icon-box">{item.icon}</div>
            <span className="chat-plus-menu-label ts-11 text-[var(--c-text)]">{item.label}</span>
            {plusMenuEditing && (
                <span className="chat-plus-edit-actions">
                    <button type="button" className="chat-plus-edit-btn" onClick={event => { event.stopPropagation(); togglePlusMenuFavorite(item.id); }}>
                        {favoriteIdSet.has(item.id) ? "移出" : "收藏"}
                    </button>
                </span>
            )}
        </div>
    );

    const Entry = compactComposer ? "div" : Fragment;
    const Panels = compactComposer ? "section" : Fragment;

    // 弹幕面板内容：头部（标题 + 刷新）+ 可滚动列表
    const danmakuPanelContent = (
        <DanmakuPanelView
            items={danmakuItems}
            loading={danmakuLoading}
            error={danmakuError}
            onRefresh={onRefreshDanmaku}
            sessionId={sessionId}
            highlightFrom={danmakuHighlightFrom}
        />
    );

    return (
        <div
            ref={composerRef}
            data-compact-composer={compactComposer ? "" : undefined}
            data-panel-open={showPlusMenu || showEmojiPanel || showStickerPanel || danmakuVisible || undefined}
            className="chat-input-bar chat-room-main-pane flex flex-col"
            onClick={(event) => {
                if (!panelOpen) return;
                const target = event.target as HTMLElement | null;
                if (target?.closest(".chat-composer-panels, .chat-danmaku-panel-wrap, .chat-danmaku-panel, button, textarea, a, input, select")) return;
                onClosePanels();
            }}
            onFocusCapture={() => setInputFocused(true)}
            onBlurCapture={e => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setInputFocused(false);
            }}
            data-ui="input"
        >
            {theaterMode && (
                <div className="chat-theater-mode-strip" role="status">
                    <span className="chat-theater-mode-icon" aria-hidden="true">
                        <Clapperboard size={16} strokeWidth={1.8} />
                    </span>
                    <span className="chat-theater-mode-title">番外指令模式</span>
                    <button
                        type="button"
                        className="chat-theater-mode-close"
                        onClick={onCloseTheaterMode}
                        aria-label="关闭番外指令模式"
                        title="关闭番外指令模式"
                    >
                        <X size={14} strokeWidth={2} />
                    </button>
                </div>
            )}
            {quotingMessage && (
                <div className="chat-quote-bar">
                    <div className="flex-1 ts-12 text-[var(--c-icon)] overflow-hidden text-ellipsis whitespace-nowrap">
                        引用 {quotingMessage.role === "user" ? "你" : characterName}: {getQuotePreview(quotingMessage)}
                    </div>
                    <button onClick={onClearQuote} className="ui-bare-btn text-[var(--c-icon)] ts-16 leading-none p-[2px]">✕</button>
                </div>
            )}

            {suggestEnabled && (
                <StickerSearchSuggest
                    query={inputText}
                    onSend={(name, url) => {
                        onSendSticker(name, url);
                        setInputText("");
                        resetTextareaHeight();
                    }}
                    onClose={() => setSuggestClosed(true)}
                />
            )}
            <Entry {...(compactComposer ? {className:"chat-composer-entry"} : {})}>
            <textarea
                ref={textareaRef}
                rows={1}
                value={inputText}
                onChange={e => {
                    setInputText(e.target.value);
                    setSuggestClosed(false);
                    e.target.style.height = "auto";
                    e.target.style.height = Math.min(e.target.scrollHeight, compactComposer ? 72 : 120) + "px";
                }}
                onFocus={(e) => {
                    setInputFocused(true);
                    if (panelOpen) {
                        e.target.blur();
                        onClosePanels();
                        const target = e.target as HTMLTextAreaElement;
                        requestAnimationFrame(() => requestAnimationFrame(() => target.focus()));
                    }
                    setSuggestClosed(false);
                }}
                onBlur={() => {
                    setInputFocused(false);
                    setSuggestClosed(true);
                }}
                onKeyDown={e => {
                    if (e.key === "Escape") {
                        setSuggestClosed(true);
                        return;
                    }
                    if (shouldSendChatInputOnEnter(e, enterToSendEnabled)) {
                        e.preventDefault();
                        handleSubmit();
                    }
                }}
                enterKeyHint={enterToSendEnabled ? "send" : "enter"}
                className="chat-input-textarea"
                disabled={inputLocked}
                placeholder={inputLocked
                    ? (isSpectator ? "围观中，你不在这个群里" : `禁言中，剩余${Math.ceil(muteRemainingMs / 60000)}分钟`)
                    : (isSpectator ? "输入情景旁白，引导群聊…" : (theaterMode ? "写下番外指令..." : "输入消息…"))}
            />

            <div className="chat-input-actions">
                <button
                    onClick={onToggleOfflineMode}
                    className={`ui-bare-btn text-[var(--c-text)] ${isQingjiao ? "chat-offline-toggle" : ""}`}
                    aria-label={storyEntryEnabled ? "剧情入口" : "线下模式"}
                    title={storyEntryEnabled ? "剧情入口" : "线下模式"}
                >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0Z" />
                        <circle cx="12" cy="10" r="3" />
                    </svg>
                </button>
                <button onClick={onToggleEmojiPanel} disabled={inputLocked} className={`ui-bare-btn text-[var(--c-text)] ${isQingjiao ? "chat-emoji-toggle" : ""}`} style={inputLocked ? { opacity: 0.35 } : undefined}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2" /><line x1="9" y1="9" x2="9.01" y2="9" /><line x1="15" y1="9" x2="15.01" y2="9" /></svg>
                </button>
                <button onClick={onToggleStickerPanel} disabled={inputLocked} className={`ui-bare-btn text-[var(--c-text)] ${isQingjiao ? "chat-sticker-toggle" : ""}`} style={inputLocked ? { opacity: 0.35 } : undefined}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M15.5 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z" /><polyline points="14 3 14 8 21 8" /><path d="M8 13h0" /><path d="M16 13h0" /><path d="M10 17c.5.3 1.2.5 2 .5s1.5-.2 2-.5" /></svg>
                </button>
                {danmakuEnabled !== false && <button onClick={onToggleDanmakuPanel} className={`ui-bare-btn text-[var(--c-text)] ${isQingjiao ? "chat-danmaku-toggle" : ""}`} aria-label="弹幕" title="弹幕">
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="2.5" y="4" width="19" height="14" rx="3" />
                        <line x1="6" y1="8.5" x2="13" y2="8.5" />
                        <line x1="10.5" y1="12.5" x2="18" y2="12.5" />
                        <path d="M8 21h8" />
                    </svg>
                </button>}
                <button onClick={onTogglePlusMenu} disabled={inputLocked} className={`ui-bare-btn text-[var(--c-text)] ${isQingjiao ? "chat-plus-toggle" : ""}`} style={inputLocked ? { opacity: 0.35 } : undefined}>
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="16" /><line x1="8" y1="12" x2="16" y2="12" /></svg>
                </button>
                <button
                    onClick={handleSubmit}
                    onMouseDown={e => {
                        if (!inputText.trim()) e.preventDefault();
                    }}
                    disabled={!isGenerating && (inputLocked || !inputText.trim())}
                    style={inputLocked && !isGenerating ? { opacity: 0.35 } : undefined}
                    className={`ui-bare-btn text-[var(--c-text)] ${isQingjiao ? "chat-send-btn" : ""}`}
                    aria-label={isGenerating ? "停止本轮生成" : "发送"}
                    title={isGenerating ? "停止本轮生成" : "发送"}
                    {...(isGenerating ? { "data-generating": "" } : {})}
                >
                    {isGenerating ? (
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="10" />
                            <rect x="9" y="9" width="6" height="6" rx="1" />
                        </svg>
                    ) : (
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
                    )}
                </button>
                {!isGenerating && (
                    <button
                        className={`ui-bare-btn text-[var(--c-text)] ${isQingjiao ? "qingjiao-ai-reply-btn" : ""}`}
                        title={!inputLocked && inputText.trim() ? "发送输入框内容并触发回复" : "触发 AI 主动回复"}
                        onClick={() => {
                            const trimmed = inputText.trim();
                            if (!inputLocked && trimmed) {
                                if (!onSendText(trimmed, { autoReply: true })) return;
                                setInputText("");
                                resetTextareaHeight();
                            } else {
                                onTriggerAIResponse();
                            }
                            onClosePanels();
                        }}
                    >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.582a.5.5 0 0 1 0 .963L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
                            <path d="M20 3v4" /><path d="M22 5h-4" />
                        </svg>
                    </button>
                )}
            </div>

            </Entry>
            {(showPlusMenu || showEmojiPanel || showStickerPanel || danmakuVisible) && <Panels {...(compactComposer ? {className:"chat-composer-panels", "aria-label":"聊天功能面板"} : {})}>
                {compactComposer && <nav className="chat-composer-tabs" aria-label="功能分类">
                    <button type="button" aria-pressed={showPlusMenu} onClick={() => {if (!showPlusMenu) onTogglePlusMenu();}}>功能</button>
                    <button type="button" aria-pressed={showEmojiPanel} onClick={() => {if (!showEmojiPanel) onToggleEmojiPanel();}}>表情</button>
                    <button type="button" aria-pressed={showStickerPanel} onClick={() => {if (!showStickerPanel) onToggleStickerPanel();}}>贴纸</button>
                    {danmakuEnabled !== false && <button type="button" aria-pressed={showDanmakuPanel} onClick={() => {if (!showDanmakuPanel) onToggleDanmakuPanel();}}>弹幕</button>}
                    <button type="button" className="chat-composer-close" onClick={onClosePanels} aria-label="收起功能面板">收起</button>
                </nav>}
            {compactComposer && showPlusMenu && <ChatPluginSlot name="chat.inputToolbar" slotProps={{ isGroup }} className="chat-plugin-input-toolbar" />}
            {showPlusMenu && (
                <div className="chat-plus-menu" {...(plusMenuEditing ? { "data-editing": "" } : {})}>
                    {plusMenuOrganizerEnabled ? (
                        <>
                            {normalPlusMenuItems.map(renderPlusMenuItem)}
                            {favoritePlusMenuItems.length > 0 && (
                                <>
                                    <button
                                        type="button"
                                        className="chat-plus-menu-group-title"
                                        aria-expanded={favoritesExpanded}
                                        onClick={() => setFavoritesExpanded(value => !value)}
                                    >
                                        <span>收藏夹（{favoritePlusMenuItems.length}）</span>
                                        <span className="chat-plus-edit-chevron" aria-hidden="true">{favoritesExpanded ? "⌃" : "⌄"}</span>
                                    </button>
                                    {favoritesExpanded && favoritePlusMenuItems.map(renderPlusMenuItem)}
                                </>
                            )}
                        </>
                    ) : plusMenuItems.map(item => (
                        <button type="button" key={item.id} onClick={item.onClick} aria-label={item.label} title={item.label} className="chat-plus-menu-item flex flex-col items-center gap-1.5 cursor-pointer" {...(item.active ? { "data-active": "" } : {})}>
                            <div className="chat-plus-icon-box">
                                {item.icon}
                            </div>
                            <span className="chat-plus-menu-label ts-11 text-[var(--c-text)]">{item.label}</span>
                        </button>
                    ))}
                </div>
            )}

            {!compactComposer && showPlusMenu && <ChatPluginSlot name="chat.inputToolbar" slotProps={{ isGroup }} className="chat-plugin-input-toolbar" />}
            {showEmojiPanel && (
                <div className="chat-emoji-panel-wrap">
                    <EmojiPanel
                        onSelect={(emoji) => appendText(emoji, { focus: false })}
                        onEffectSend={(text) => {
                            if (inputLocked || isGenerating) return;
                            onSendText(text);
                            onClosePanels();
                        }}
                    />
                </div>
            )}

            {showStickerPanel && (
                <div className="chat-sticker-panel">
                    <StickerPanel onSend={onSendSticker} />
                </div>
            )}

            {danmakuVisible && (compactComposer
                ? danmakuPanelContent
                : <div className="chat-danmaku-panel-wrap">{danmakuPanelContent}</div>)}
            </Panels>}

        </div>
    );
}));

/** 弹幕面板内容：线上与线下输入栏共用 */
function DanmakuPanelView({ items, loading, error, onRefresh, sessionId, highlightFrom }: {
    items: string[];
    loading: boolean;
    error: string | null;
    onRefresh: () => void;
    /** 用于按会话记住滚动位置 */
    sessionId: string;
    /** 从该下标起是最新一批弹幕，颜色更亮 */
    highlightFrom: number;
}) {
    const listRef = useRef<HTMLDivElement | null>(null);
    const lastScrollTopRef = useRef(0);
    const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const sessionIdRef = useRef(sessionId);
    sessionIdRef.current = sessionId;

    // 打开面板时恢复上次的滚动位置（按会话记录）
    useLayoutEffect(() => {
        const el = listRef.current;
        if (!el) return;
        const top = loadDanmakuScrollTop(sessionId);
        lastScrollTopRef.current = top;
        el.scrollTop = top;
    }, [sessionId]);

    // 面板打开期间有新弹幕追加时滚到底部，保证新内容可见
    const prevCountRef = useRef(items.length);
    useEffect(() => {
        const el = listRef.current;
        if (items.length > prevCountRef.current) {
            prevCountRef.current = items.length;
            if (!el) return;
            el.scrollTop = el.scrollHeight;
            lastScrollTopRef.current = el.scrollTop;
            saveDanmakuScrollTop(sessionIdRef.current, el.scrollTop);
        } else {
            prevCountRef.current = items.length;
        }
    }, [items.length]);

    useEffect(() => () => {
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        saveDanmakuScrollTop(sessionIdRef.current, lastScrollTopRef.current);
    }, []);

    const handleScroll = () => {
        const el = listRef.current;
        if (!el) return;
        lastScrollTopRef.current = el.scrollTop;
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
        saveTimerRef.current = setTimeout(() => {
            saveDanmakuScrollTop(sessionIdRef.current, lastScrollTopRef.current);
        }, 200);
    };

    return (
        <div className="chat-danmaku-panel">
            <div className="chat-danmaku-header">
                <span className="chat-danmaku-title">弹幕</span>
                <button
                    type="button"
                    className="chat-danmaku-refresh"
                    onClick={onRefresh}
                    disabled={loading}
                    aria-label="刷新弹幕"
                    title="刷新弹幕"
                >
                    {loading ? "生成中…" : "刷新"}
                </button>
            </div>
            <div className="chat-danmaku-list" ref={listRef} onScroll={handleScroll}>
                {items.length === 0 ? (
                    <div className="chat-danmaku-empty">
                        {error || (loading ? "正在生成弹幕…" : "多聊几句，观众就会开始发弹幕了～")}
                    </div>
                ) : (
                    items.map((item, index) => (
                        <div className={`chat-danmaku-item${index >= highlightFrom ? " is-new" : ""}`} key={`${index}-${item}`}>
                            <span className="chat-danmaku-item-mark" aria-hidden="true">💬</span>
                            <span className="chat-danmaku-item-text">{item}</span>
                        </div>
                    ))
                )}
                {error && items.length > 0 && (
                    <div className="chat-danmaku-empty">{error}</div>
                )}
            </div>
        </div>
    );
}

const OfflineTextInputBar = memo(forwardRef<OfflineTextInputHandle, {
    /** 当前会话，用于按会话保存未发送的输入草稿 */
    sessionId: string;
    isOfflineGenerating: boolean;
    isSpectator: boolean;
    enterToSendEnabled: boolean;
    onToggleOfflineMode: () => void;
    onSendText: (text: string) => boolean;
    onStopGeneration: () => void;
    /** 生成失败/停止后要回填到输入栏的草稿（nonce 变化时生效） */
    restoreDraft?: { text: string; nonce: number } | null;
    /** 弹幕：线下输入栏同样支持查看 */
    danmakuEnabled: boolean;
    showDanmakuPanel: boolean;
    onToggleDanmakuPanel: () => void;
    danmakuItems: string[];
    /** 从该下标起是最新一批弹幕，颜色更亮 */
    danmakuHighlightFrom: number;
    danmakuLoading: boolean;
    danmakuError: string | null;
    onRefreshDanmaku: () => void;
    /** 线下生图：菜单开关 + 生成状态 */
    showImagePanel: boolean;
    imageBusy: boolean;
    onToggleImagePanel: () => void;
    onGenerateImage: (kind: "scene" | "single" | "group") => void;
}>(function OfflineTextInputBar({
    sessionId,
    isOfflineGenerating,
    isSpectator,
    enterToSendEnabled,
    onToggleOfflineMode,
    onSendText,
    onStopGeneration,
    restoreDraft,
    danmakuEnabled,
    showDanmakuPanel,
    onToggleDanmakuPanel,
    danmakuItems,
    danmakuHighlightFrom,
    danmakuLoading,
    danmakuError,
    onRefreshDanmaku,
    showImagePanel,
    imageBusy,
    onToggleImagePanel,
    onGenerateImage,
}, ref) {
    const [inputText, setInputText] = useState(() => loadChatOfflineDraft(sessionId));
    const inputTextRef = useRef(inputText);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const composerRef = useRef<HTMLDivElement | null>(null);
    useChatComposerViewport(composerRef, true);
    /** 输入法组词中不改 textarea 高度，避免打断组词/收键盘 */
    const composingRef = useRef(false);
    const resizeFrameRef = useRef(0);

    const resetTextareaHeight = () => {
        if (textareaRef.current) textareaRef.current.style.height = "auto";
    };

    const resizeTextarea = useCallback(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        ta.style.height = "auto";
        ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
    }, []);

    /** 延后到下一帧再改高度，避免在输入事件里同步重排打断移动端输入法 */
    const scheduleTextareaResize = useCallback((ta: HTMLTextAreaElement) => {
        if (composingRef.current) return;
        if (resizeFrameRef.current) window.cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = window.requestAnimationFrame(() => {
            resizeFrameRef.current = 0;
            // 下一帧到来时可能已经重新开始组词，此时再改高度会打断输入法
            if (composingRef.current || textareaRef.current !== ta) return;
            ta.style.height = "auto";
            ta.style.height = Math.min(ta.scrollHeight, 120) + "px";
        });
    }, []);

    useEffect(() => () => {
        if (resizeFrameRef.current) window.cancelAnimationFrame(resizeFrameRef.current);
    }, []);

    // 安卓线下输入框偶尔会自己失焦、连带收起键盘（线上输入栏不复现）。
    // 兜底：失焦时键盘仍开着，或刚点开输入框、键盘还没完全弹起就异常失焦，
    // 且用户没有主动点别的控件/按返回收起键盘，就把焦点补回来。
    const focusGuardGestureAtRef = useRef(0);
    useEffect(() => {
        const ta = textareaRef.current;
        if (!ta) return;
        const viewport = window.visualViewport;
        const keyboardInset = () => Math.max(
            0,
            viewport ? window.innerHeight - viewport.height - viewport.offsetTop : 0,
        );
        let focusedAt = 0;
        let keyboardOpenedAt = 0;
        let recentRecoveries: number[] = [];
        // 点输入框本身是「准备打字」，不算「离开输入框」的手势；
        // 点发送/弹幕/页面别处才算用户主动放弃焦点。
        const markGesture = (event: Event) => {
            const target = event.target;
            if (target instanceof HTMLElement && target === ta) return;
            focusGuardGestureAtRef.current = Date.now();
        };
        const markDismissKey = (event: KeyboardEvent) => {
            if (event.key === "Escape" || event.key === "GoBack" || event.keyCode === 4) {
                focusGuardGestureAtRef.current = Date.now();
            }
        };
        const onFocus = () => { focusedAt = Date.now(); };
        const onViewportChange = () => {
            if (keyboardInset() >= 80) keyboardOpenedAt = Date.now();
        };
        const onBlur = () => {
            const now = Date.now();
            // 用户刚有过触摸/点击/返回键：尊重用户操作
            if (now - focusGuardGestureAtRef.current < 500) return;
            const inset = keyboardInset();
            // 刚点开输入框时键盘可能还没把视口顶到 80px 就已被异常收起，
            // 这段窗口内也按异常失焦处理；键盘稳定打开很久后收起则视为用户主动收起。
            const justOpened = now - focusedAt < 700
                && (now - keyboardOpenedAt < 700 || inset >= 40);
            if (inset < 80 && !justOpened) return;
            // 防止极端情况下反复抢焦点形成死循环
            recentRecoveries = recentRecoveries.filter(ts => now - ts < 3000);
            if (recentRecoveries.length >= 8) return;
            recentRecoveries.push(now);
            console.warn("[OfflineInputFocusGuard] 恢复异常失焦", { inset, justOpened, focusedAgo: now - focusedAt });
            window.setTimeout(() => {
                if (!ta.isConnected || document.activeElement === ta) return;
                const active = document.activeElement;
                if (active && active !== document.body && active !== document.documentElement) return;
                ta.focus({ preventScroll: true });
            }, 40);
        };
        document.addEventListener("pointerdown", markGesture, true);
        document.addEventListener("touchstart", markGesture, true);
        document.addEventListener("keydown", markDismissKey, true);
        viewport?.addEventListener("resize", onViewportChange);
        window.addEventListener("resize", onViewportChange);
        ta.addEventListener("focus", onFocus);
        ta.addEventListener("blur", onBlur);
        return () => {
            document.removeEventListener("pointerdown", markGesture, true);
            document.removeEventListener("touchstart", markGesture, true);
            document.removeEventListener("keydown", markDismissKey, true);
            viewport?.removeEventListener("resize", onViewportChange);
            window.removeEventListener("resize", onViewportChange);
            ta.removeEventListener("focus", onFocus);
            ta.removeEventListener("blur", onBlur);
        };
    }, []);

    const setTextAndResize = useCallback((text: string) => {
        inputTextRef.current = text;
        setInputText(text);
        requestAnimationFrame(resizeTextarea);
    }, [resizeTextarea]);

    useImperativeHandle(ref, () => ({
        clear: () => {
            inputTextRef.current = "";
            setInputText("");
            resetTextareaHeight();
            clearChatOfflineDraft(sessionId);
        },
        setText: setTextAndResize,
        restoreIfEmpty: (text: string) => {
            if (inputTextRef.current.trim()) return;
            setTextAndResize(text);
        },
    }), [setTextAndResize, sessionId]);

    // 生成失败/主动停止后，把刚才发送的内容回填到输入栏（用户已重新输入则不覆盖）
    // nonce 用于去重：同一次回填只生效一次，避免发送后又被旧草稿填回来
    const appliedRestoreNonceRef = useRef(0);
    useEffect(() => {
        if (!restoreDraft) return;
        if (restoreDraft.nonce === appliedRestoreNonceRef.current) return;
        appliedRestoreNonceRef.current = restoreDraft.nonce;
        if (inputTextRef.current.trim()) return;
        setTextAndResize(restoreDraft.text);
    }, [restoreDraft, setTextAndResize]);

    // 进入时若恢复了上次未发送的草稿，按内容撑开输入框高度
    useEffect(() => {
        requestAnimationFrame(resizeTextarea);
    }, [resizeTextarea]);

    // 输入变化后防抖保存草稿：退出聊天室再进入时还能看到
    useEffect(() => {
        const timer = window.setTimeout(() => saveChatOfflineDraft(sessionId, inputText), 300);
        return () => window.clearTimeout(timer);
    }, [inputText, sessionId]);

    // 卸载时（退出聊天室/切回线上模式）立即落盘，避免防抖还没触发就丢失
    useEffect(() => () => {
        saveChatOfflineDraft(sessionId, inputTextRef.current);
    }, [sessionId]);

    const handleSubmit = () => {
        if (isOfflineGenerating) {
            // 生成中再点发送：内容真正被接收时才清空，避免失败回填后残留
            if (onSendText(inputTextRef.current)) {
                inputTextRef.current = "";
                setInputText("");
                resetTextareaHeight();
                clearChatOfflineDraft(sessionId);
            }
            return;
        }
        // 允许空输入发送：表示不带新消息，继续生成角色回复
        const trimmed = inputTextRef.current.trim();
        if (!onSendText(trimmed)) return;
        inputTextRef.current = "";
        setInputText("");
        resetTextareaHeight();
        clearChatOfflineDraft(sessionId);
    };

    return (
        <div ref={composerRef} className="chat-input-bar chat-room-main-pane chat-offline-input-bar" data-ui="input">
            {showDanmakuPanel && danmakuEnabled !== false && (
                <div className="chat-danmaku-panel-wrap chat-danmaku-panel-float">
                    <DanmakuPanelView
                        items={danmakuItems}
                        loading={danmakuLoading}
                        error={danmakuError}
                        onRefresh={onRefreshDanmaku}
                        sessionId={sessionId}
                        highlightFrom={danmakuHighlightFrom}
                    />
                </div>
            )}
            {showImagePanel && (
                <div className="chat-image-gen-popover" role="menu">
                    <button type="button" className="chat-image-gen-option" disabled={imageBusy} onClick={() => onGenerateImage("scene")}>
                        场景
                    </button>
                    <button type="button" className="chat-image-gen-option" disabled={imageBusy} onClick={() => onGenerateImage("single")}>
                        单人
                    </button>
                    <button type="button" className="chat-image-gen-option" disabled={imageBusy} onClick={() => onGenerateImage("group")}>
                        合照
                    </button>
                    {imageBusy && <div className="chat-image-gen-tip">正在生成图片…</div>}
                </div>
            )}
            <button
                type="button"
                onClick={onToggleOfflineMode}
                disabled={isOfflineGenerating}
                className="ui-bare-btn text-[var(--c-text)]"
                aria-label="切换到线上模式"
                title="切换到线上模式"
            >
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z" />
                    <path d="M8 9h8" />
                    <path d="M8 13h5" />
                </svg>
            </button>
            {danmakuEnabled !== false && (
                <button
                    type="button"
                    onClick={onToggleDanmakuPanel}
                    className={`ui-bare-btn chat-danmaku-btn text-[var(--c-text)] ${showDanmakuPanel ? "chat-danmaku-active" : ""}`}
                    aria-label="弹幕"
                    title="弹幕"
                >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="2.5" y="4" width="19" height="14" rx="3" />
                        <line x1="6" y1="8.5" x2="13" y2="8.5" />
                        <line x1="10.5" y1="12.5" x2="18" y2="12.5" />
                        <path d="M8 21h8" />
                    </svg>
                </button>
            )}
            <button
                type="button"
                onClick={onToggleImagePanel}
                disabled={imageBusy}
                className={`ui-bare-btn chat-imagegen-btn text-[var(--c-text)] ${showImagePanel ? "chat-imagegen-active" : ""} ${danmakuEnabled === false ? "chat-imagegen-btn-left" : ""}`}
                aria-label="生成图片"
                title="生成图片"
            >
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="4.5" width="18" height="15" rx="3" />
                    <circle cx="8.5" cy="9.5" r="1.6" />
                    <path d="M3.5 16.5 8.8 12l3.4 3.1 3.2-2.6 5.1 4" />
                </svg>
            </button>
            <textarea
                ref={textareaRef}
                rows={1}
                value={inputText}
                onChange={e => {
                    inputTextRef.current = e.target.value;
                    setInputText(e.target.value);
                    scheduleTextareaResize(e.target);
                }}
                onCompositionStart={() => { composingRef.current = true; }}
                onCompositionEnd={e => {
                    composingRef.current = false;
                    scheduleTextareaResize(e.currentTarget);
                }}
                onKeyDown={e => {
                    if (shouldSendChatInputOnEnter(e, enterToSendEnabled)) {
                        e.preventDefault();
                        handleSubmit();
                    }
                }}
                enterKeyHint={enterToSendEnabled ? "send" : "enter"}
                className="chat-input-textarea"
                placeholder={isSpectator ? "输入情景旁白，引导线下剧情…" : "输入消息…"}
            />
            <button
                type="button"
                onClick={() => { if (isOfflineGenerating) onStopGeneration(); else handleSubmit(); }}
                className="ui-bare-btn text-[var(--c-text)]"
                aria-label={isOfflineGenerating ? "停止线下生成" : "发送"}
                title={isOfflineGenerating ? "停止线下生成" : "发送"}
            >
                {isOfflineGenerating ? (
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" />
                        <rect x="9" y="9" width="6" height="6" rx="1" />
                    </svg>
                ) : (
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13" /><polygon points="22 2 15 22 11 13 2 9 22 2" /></svg>
                )}
            </button>
        </div>
    );
}));

export function ChatRoom({ session, onBack, onDeleted, onUserMessageSent, contactCallRequest, onContactCallHandled, inspection }: ChatRoomProps) {
    const [reversePhone, setReversePhone] = useState<{ resumeId?: string; autoContinue?: boolean; replayId?:string } | null>(null);
    const [reverseInvitation, setReverseInvitation] = useState<{ resumeId?: string } | null>(null);
    useEffect(() => {
        if (inspection) return;
        const open = (event: Event) => { const detail = (event as CustomEvent<{ sessionId: string; resumeId?: string; replay?:boolean }>).detail;
            if (detail?.sessionId !== session.id || !detail.resumeId) return;
            const record = loadReverseSession(detail.resumeId, false);
            if (!record || record.inviteSessionId !== session.id) return;
            if (record.accepted === true) setReversePhone({ resumeId: record.id, replayId:detail.replay?record.id:undefined });
            else if (record.status !== "stopped" && record.accepted !== false) setReverseInvitation({ resumeId: record.id }); };
        window.addEventListener(REVERSE_OPEN_EVENT, open);
        return () => window.removeEventListener(REVERSE_OPEN_EVENT, open);
    }, [session.id, !!inspection]);
    const [liveCSS, setLiveCSS] = useState(session.customCSS || "");
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [transientMessages, setTransientMessages] = useState<ChatMessage[]>([]);
    const [stickerReady, setStickerReady] = useState(false);
    const [character, setCharacter] = useState<Character | null>(() => {
        const chars = loadCharacters();
        return chars.find(c => c.id === session.contactId) || null;
    });
    const [showMusicPanel, setShowMusicPanel] = useState(false);
    const [isGenerating, setIsGenerating] = useState(false);
    const [offlineMode, setOfflineMode] = useState(false);
    /** 线下模式沉浸阅读：点一下正文隐藏顶栏，右侧出现上/下直达按钮 */
    const [offlineImmersive, setOfflineImmersive] = useState(false);
    /** 上/下直达按钮是否可见：滑动时出现，停下 1.2s 后淡出 */
    const [offlineJumpVisible, setOfflineJumpVisible] = useState(false);
    const offlineJumpTimerRef = useRef<number | null>(null);

    // 进入沉浸时先露一下按钮，之后由滚动触发显示、停下后淡出
    useEffect(() => {
        if (offlineJumpTimerRef.current !== null) {
            window.clearTimeout(offlineJumpTimerRef.current);
            offlineJumpTimerRef.current = null;
        }
        if (!offlineImmersive) { setOfflineJumpVisible(false); return; }
        setOfflineJumpVisible(true);
        offlineJumpTimerRef.current = window.setTimeout(() => setOfflineJumpVisible(false), 1200);
    }, [offlineImmersive]);

    // 卸载时清掉定时器
    useEffect(() => () => {
        if (offlineJumpTimerRef.current !== null) window.clearTimeout(offlineJumpTimerRef.current);
    }, []);
    const [theaterMode, setTheaterMode] = useState(() => kvGet(CHAT_THEATER_MODE_PREFIX + session.id) === "1");
    const [offlineTurns, setOfflineTurns] = useState<ChatOfflineTurn[]>([]);
    const [offlineVisibleCount, setOfflineVisibleCount] = useState(OFFLINE_INITIAL_LOAD);
    // 线下回复朗读：逐句台词独立合成，仅当前会话内缓存（刷新后重新合成）
    const [offlineVoiceBusyText, setOfflineVoiceBusyText] = useState<string | null>(null);
    const [offlineVoicePlayingText, setOfflineVoicePlayingText] = useState<string | null>(null);
    const offlineVoiceCacheRef = useRef<Map<string, Blob>>(new Map());
    const offlineVoicePlaybackRef = useRef<{ key: string; abort: () => void } | null>(null);
    useEffect(() => () => {
        offlineVoicePlaybackRef.current?.abort();
    }, []);
    // 线下生图消息：按时间穿插展示在剧情流里
    const offlineGeneratedImages = useMemo(
        () => messages.filter(m => m.mediaData?.offlineImage && (m.mediaType === "image" || m.mediaType === "media_file") && !m.isRetracted),
        [messages],
    );
    // 邀请卡同意后的倒计时提示需要定期刷新（与消息渲染解耦，每 30 秒一次）
    const [meetingNowTick, setMeetingNowTick] = useState(() => Date.now());
    // 倒计时悬浮卡：长按后可拖动，位置仅当前会话内保留
    const [meetingFloatPos, setMeetingFloatPos] = useState<{ left: number; top: number } | null>(null);
    const meetingFloatDragRef = useRef<{
        timer: number | null;
        startX: number;
        startY: number;
        baseLeft: number;
        baseTop: number;
        maxLeft: number;
        maxTop: number;
        /** 手机壳缩放比例：屏幕位移换算成容器内位移 */
        scale: number;
        active: boolean;
    } | null>(null);
    const [pendingOfflineUserText, setPendingOfflineUserText] = useState("");
    // 线下生成失败/停止时回填输入栏的草稿（state 驱动，避免组件引用为空时丢失）
    const [offlineDraftRestore, setOfflineDraftRestore] = useState<{ text: string; nonce: number } | null>(null);
    const [isOfflineGenerating, setIsOfflineGenerating] = useState(false);
    // 流式生成预览：线上（单聊/群聊）与线下各一份，生成中实时刷新，结束后清空
    const [streamPreview, setStreamPreview] = useState<null | {
        /** 单聊：按空行定型的分段气泡列表，最后一段在打字 */
        texts?: string[];
        parts?: { characterId: string; characterName: string; texts: string[] }[];
    }>(null);
    const [offlineStreamPreview, setOfflineStreamPreview] = useState<null | { content: string; summary: string }>(null);
    const streamAccumRef = useRef("");
    const offlineStreamAccumRef = useRef("");
    // 群聊/单聊流式预览解析的 rAF 合并帧（限频：一帧最多解析一次全文）
    const streamParseFrameRef = useRef(0);
    // 线下模式流式预览解析的 rAF 合并帧（独立于线上，避免互相干扰）
    const offlineStreamFrameRef = useRef(0);
    const [activeOfflineTarget, setActiveOfflineTarget] = useState<OfflineActionTarget | null>(null);
    const [editingOfflineTarget, setEditingOfflineTarget] = useState<OfflineActionTarget | null>(null);
    const [editingOfflineContent, setEditingOfflineContent] = useState("");
    const [regexRevision, setRegexRevision] = useState(0);
    // Whether there are unsent user messages waiting for AI generation
    const [pendingGenerate, setPendingGenerate] = useState(false);
    // 生成期间又来了一次回复请求（如拉黑/解除拉黑事件）且被判定为忙碌丢弃：
    // 记一笔，等当前这轮生成收尾后强制补跑一轮，不能靠 pendingGenerate（它只认「最后一条是用户消息」）
    const pendingReplyRequestRef = useRef(false);
    const [chatToast, setChatToast] = useState<string | null>(null);
    const chatToastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    // 自动生图失败：弹一次弹窗提示，关掉即消失（同一轮里多张失败只提示第一条）
    const [imageGenerationFailure, setImageGenerationFailure] = useState<string | null>(null);
    const [cloudDeletePending, setCloudDeletePending] = useState<{ count: number } | null>(null);
    const [showPlusMenu, setShowPlusMenu] = useState(false);
    const [customPlusActions, setCustomPlusActions] = useState<RegisteredCustomAppChatPlusAction[]>(() => loadCustomAppChatPlusActions());
    const [activeCustomChatPlus, setActiveCustomChatPlus] = useState<ActiveCustomChatPlus | null>(null);
    const [showSettings, setShowSettings] = useState(false);
    const [showChatStats, setShowChatStats] = useState(false);
    const [showDaySchedule, setShowDaySchedule] = useState(false);
    const [scheduleSheetMemberId, setScheduleSheetMemberId] = useState("");
    const [scheduleMemberPickerVisible, setScheduleMemberPickerVisible] = useState(false);
    const [showCharacterMoments, setShowCharacterMoments] = useState(false);
    // 日程默认不显示：当前时段有日程时标题栏才出现日历图标；显示/隐藏选择会被记住
    const [showScheduleBar, setShowScheduleBar] = useState(() => kvGet(SCHEDULE_BAR_VISIBLE_KEY) === "1");
    const [hasActiveSchedule, setHasActiveSchedule] = useState(false);
    const setScheduleBarVisible = (visible: boolean) => {
        setShowScheduleBar(visible);
        kvSet(SCHEDULE_BAR_VISIBLE_KEY, visible ? "1" : "0");
    };
    const avatarClickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => {
        if (avatarClickTimer.current !== null) clearTimeout(avatarClickTimer.current);
    }, []);
    const [showVoiceCall, setShowVoiceCall] = useState(false);
    const [showVideoCall, setShowVideoCall] = useState(false);
    const [callMinimized, setCallMinimized] = useState(false);
    const [callInitiator, setCallInitiator] = useState<"user" | "character">("user");
    const [callInitiatorName, setCallInitiatorName] = useState<string>("");
    const handledContactCall = useRef<string | null>(null);
    useEffect(() => {
        if (!contactCallRequest || handledContactCall.current === contactCallRequest.id) return;
        handledContactCall.current = contactCallRequest.id;
        cancelFollowUp(session.id);
        setShowPlusMenu(false); setCallInitiator("user");
        if (contactCallRequest.type === "voice") setShowVoiceCall(true); else setShowVideoCall(true);
        onContactCallHandled?.();
    }, [contactCallRequest, onContactCallHandled, session.id]);
    const [userIdentity, setUserIdentity] = useState<UserIdentity | null>(null);
    const [enterToSendEnabled, setEnterToSendEnabled] = useState(() => loadChatAppSettings().enterToSendEnabled === true);
    const [storyEntryEnabled, setStoryEntryEnabled] = useState(() => loadChatAppSettings().storyAsOfflineMode === true);
    const [storyEntryMigrationOpen, setStoryEntryMigrationOpen] = useState(false);
    const [forcedStoryTransition, setForcedStoryTransition] = useState(false);
    const forcedStoryLaunchingRef = useRef(false);
    const storyTransitionTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
    const pendingStoryRef=useRef<{description:string;source:string;kind:"proactive"|"arrival"}|undefined>(undefined);
    useEffect(()=>()=>{if(storyTransitionTimer.current)clearTimeout(storyTransitionTimer.current);},[]);
    const [chatAppSettingsRevision, setChatAppSettingsRevision] = useState(0);

    // Rich media input modals
    const [richModal, setRichModal] = useState<RichModalKind | null>(null);
    const [transferTarget, setTransferTarget] = useState<Character | null>(null);
    // Media detail modal (red packet / transfer detail view)
    const [mediaDetailMsg, setMediaDetailMsg] = useState<ChatMessage | null>(null);
    // Quote reply
    const [quotingMessage, setQuotingMessage] = useState<ChatMessage | null>(null);
    // Emoji panel
    const [showEmojiPanel, setShowEmojiPanel] = useState(false);
    const [showStickerPanel, setShowStickerPanel] = useState(false);
    // 弹幕面板：把当前对话当成电视剧，由观众视角生成弹幕
    const [showDanmakuPanel, setShowDanmakuPanel] = useState(false);
    // 线下生图：选择生成场景 / 单人 / 合照
    const [showOfflineImagePanel, setShowOfflineImagePanel] = useState(false);
    const [offlineImageBusy, setOfflineImageBusy] = useState(false);
    // 线下图片详情：查看提示词 / 重新生成
    const [offlineImageDetail, setOfflineImageDetail] = useState<ChatMessage | null>(null);
    const [offlineImageRegenerating, setOfflineImageRegenerating] = useState(false);
    // 右键/长按图片的操作菜单（下载 / 删除）
    const [offlineImageMenu, setOfflineImageMenu] = useState<{ img: ChatMessage; x: number; y: number } | null>(null);
    // 长按识别：长按弹出下载/删除菜单，普通单击打开提示词
    const offlineImageLongPressTimerRef = useRef<number | null>(null);
    const offlineImageLongPressFiredRef = useRef(false);
    const offlineImageLongPressStartRef = useRef<{ x: number; y: number } | null>(null);
    // 线上、线下共用一份弹幕列表（按会话持久化）
    const [danmakuItems, setDanmakuItems] = useState<string[]>(() => loadChatDanmaku(session.id));
    /** 最新一批弹幕的起始下标，用于高亮新弹幕 */
    const [danmakuHighlightFrom, setDanmakuHighlightFrom] = useState(Number.MAX_SAFE_INTEGER);
    const [danmakuLoading, setDanmakuLoading] = useState(false);
    const [danmakuError, setDanmakuError] = useState<string | null>(null);
    const danmakuGeneratingRef = useRef(false);
    const chatTextInputRef = useRef<ChatTextInputHandle | null>(null);
    const offlineTextInputRef = useRef<OfflineTextInputHandle | null>(null);

    const sessionIdRef = useRef(session.id);
    sessionIdRef.current = session.id;
    const danmakuItemsRef = useRef(danmakuItems);
    danmakuItemsRef.current = danmakuItems;

    // 追加弹幕：去重、最多 120 条，并立即持久化；同时标记最新一批用于高亮
    const appendDanmaku = useCallback((incoming: string[]) => {
        const prev = danmakuItemsRef.current;
        const merged = [...prev];
        const seen = new Set(merged);
        let added = 0;
        for (const item of incoming) {
            const text = typeof item === "string" ? item.trim() : "";
            if (!text || seen.has(text)) continue;
            seen.add(text);
            merged.push(text);
            added += 1;
        }
        if (added === 0) return;
        const nextList = merged.slice(-120);
        danmakuItemsRef.current = nextList;
        setDanmakuItems(nextList);
        setDanmakuHighlightFrom(Math.max(0, nextList.length - added));
        saveChatDanmaku(sessionIdRef.current, nextList);
    }, []);

    // 切换会话时恢复该会话已保存的弹幕
    useEffect(() => {
        const loaded = loadChatDanmaku(session.id);
        danmakuItemsRef.current = loaded;
        setDanmakuItems(loaded);
        setDanmakuHighlightFrom(Number.MAX_SAFE_INTEGER);
    }, [session.id]);

    // 生成一批弹幕：后台额外调用，任何失败都只记录在面板里，不影响聊天主流程
    const runDanmakuGeneration = async (mode: "online" | "offline") => {
        if (danmakuGeneratingRef.current) return;
        const chatMessages = messages
            .filter(message => (message.role === "user" || message.role === "assistant") && !!message.content?.trim() && !message.isRetracted)
            .map(message => ({ role: message.role, content: message.content }));
        danmakuGeneratingRef.current = true;
        setDanmakuLoading(true);
        setDanmakuError(null);
        try {
            const result = await generateDanmakuItems({
                characterId: session.contactId,
                characterName: character?.name,
                messages: chatMessages,
                mode,
            });
            if (result.items.length > 0) {
                appendDanmaku(result.items);
            }
            setDanmakuError(result.error ?? null);
        } catch {
            setDanmakuError("弹幕生成失败，请稍后重试");
        } finally {
            danmakuGeneratingRef.current = false;
            setDanmakuLoading(false);
        }
    };

    // 监听引擎在同一次回复中解析出的弹幕：按当前会话过滤后追加到对应模式（去重、最多 120 条）
    useEffect(() => {
        const onDanmakuGenerated = (event: Event) => {
            const detail = (event as CustomEvent<{ sessionId?: string; items?: string[] }>).detail;
            if (!detail || !Array.isArray(detail.items) || detail.items.length === 0) return;
            // 有 sessionId 时必须匹配当前会话；缺失时用「当前会话」兜底
            if (detail.sessionId && detail.sessionId !== session.id) return;
            appendDanmaku(detail.items);
            setDanmakuError(null);
        };
        window.addEventListener(CHAT_DANMAKU_GENERATED_EVENT, onDanmakuGenerated);
        return () => window.removeEventListener(CHAT_DANMAKU_GENERATED_EVENT, onDanmakuGenerated);
    }, [session.id, appendDanmaku]);

    useEffect(() => {
        const syncEnterToSend = () => {
            const latest = loadChatAppSettings();
            setEnterToSendEnabled(latest.enterToSendEnabled === true);
            setStoryEntryEnabled(latest.storyAsOfflineMode === true);
            setChatAppSettingsRevision(value => value + 1);
        };
        window.addEventListener(CHAT_APP_SETTINGS_UPDATED_EVENT, syncEnterToSend);
        return () => window.removeEventListener(CHAT_APP_SETTINGS_UPDATED_EVENT, syncEnterToSend);
    }, []);

    useEffect(() => {
        const syncStatusRegion = () => setChatAppSettingsRevision(value => value + 1);
        window.addEventListener(STATUS_REGION_UPDATED_EVENT, syncStatusRegion);
        return () => window.removeEventListener(STATUS_REGION_UPDATED_EVENT, syncStatusRegion);
    }, []);

    useEffect(() => {
        const syncCustomPlusActions = () => setCustomPlusActions(loadCustomAppChatPlusActions());
        window.addEventListener(CUSTOM_APPS_UPDATED_EVENT, syncCustomPlusActions);
        return () => window.removeEventListener(CUSTOM_APPS_UPDATED_EVENT, syncCustomPlusActions);
    }, []);

    useEffect(() => {
        setTheaterMode(kvGet(CHAT_THEATER_MODE_PREFIX + session.id) === "1");
    }, [session.id]);

    // 聊天插件：进入聊天广播 session.opened
    useEffect(() => {
        emitChatPluginEvent("session.opened", { sessionId: session.id, isGroup: !!session.isGroup });
    }, [session.id, session.isGroup]);

    // 聊天插件：监听插件 toast（支持常驻加载态 + 手动关闭）
    const chatToastIdRef = useRef<string | null>(null);
    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent<{ id?: string; text: string; durationMs?: number; close?: boolean }>).detail || { text: "" };
            // 关闭请求：仅当关闭的是当前正在显示的那条时才清除
            if (detail.close) {
                if (chatToastIdRef.current === detail.id) {
                    clearTimeout(chatToastTimer.current);
                    setChatToast(null);
                    chatToastIdRef.current = null;
                }
                return;
            }
            if (!detail.text) return;
            clearTimeout(chatToastTimer.current);
            chatToastIdRef.current = detail.id ?? null;
            setChatToast(detail.text);
            // durationMs <= 0 表示常驻（加载态），不自动消失；缺省用 2400ms
            if (detail.durationMs === undefined || detail.durationMs > 0) {
                chatToastTimer.current = setTimeout(() => {
                    setChatToast(null);
                    chatToastIdRef.current = null;
                }, detail.durationMs ?? 2400);
            }
        };
        window.addEventListener(CHAT_PLUGIN_TOAST_EVENT, handler);
        return () => window.removeEventListener(CHAT_PLUGIN_TOAST_EVENT, handler);
    }, []);

    const effectiveBackgroundImage = useMemo(
        () => resolveChatBackgroundImage(session),
        [session.backgroundImage, session.isGroup, chatAppSettingsRevision],
    );
    const effectiveUserAvatar = useMemo(
        () => resolveChatUserAvatar(session, userIdentity?.avatarUrl),
        [session.userAvatarOverride, session.isGroup, userIdentity?.avatarUrl, chatAppSettingsRevision],
    );
    const effectiveCharacterAvatar = useMemo(
        () => resolveChatCharacterAvatar(character),
        [character?.avatar, character?.chatAvatar, character?.chatAvatarEnabled],
    );
    // 群聊头像拼图（顶栏、线下消息卡片共用）：只排群成员头像，不包含 user
    const groupHeaderAvatarItems = useMemo(() => {
        if (!session.isGroup) return [];
        const chars = loadCharacters();
        return (session.participantIds || [])
            .map(id => chars.find(item => item.id === id))
            .filter((item): item is Character => !!item)
            .map(item => ({ id: item.id, avatar: resolveChatCharacterAvatar(item) }))
            .slice(0, 4);
    }, [session.isGroup, session.participantIds, chatAppSettingsRevision]);
    const globalChatCSS = useMemo(
        () => loadChatAppSettings().globalChatCustomCSS || "",
        [chatAppSettingsRevision],
    );
    const [bgImageResolved, setBgImageResolved] = useState<string | null>(null);
    const [bgLoading, setBgLoading] = useState(!!effectiveBackgroundImage);

    const wrapperRef = useRef<HTMLDivElement>(null);
    const isQingjiao = useMemo(
        () => !inspection && resolveChatUiStyle(session) === "qingjiao",
        [inspection, session.chatUiStyle, chatAppSettingsRevision],
    );
    const beautyPreset = useMemo(() => {
        return inspection ? "classic" : resolveChatBeautyPreset(session);
    }, [inspection, session.beautyPreset, session.glassBubblesEnabled, chatAppSettingsRevision]);
    const chatAppearance = useChatAppearance(bgImageResolved);
    useGlassContrast(wrapperRef, bgImageResolved, false, chatAppearance.dark);
    const [showHeaderCallMenu, setShowHeaderCallMenu] = useState(false);

    // 全屏特效：命中触发词的新消息播放表情雨/礼花（微信同款）
    const [activeScreenEffect, setActiveScreenEffect] = useState<ActiveScreenEffect | null>(null);
    const screenFxSeenRef = useRef<Set<string>>(new Set());
    const screenFxMountedAtRef = useRef(Date.now());

    useEffect(() => {
        const seen = screenFxSeenRef.current;
        let fired = activeScreenEffect !== null;
        for (const msg of messages) {
            if (seen.has(msg.id)) continue;
            seen.add(msg.id);
            if (msg.role !== "user" && msg.role !== "assistant") continue;
            // 只对本次打开聊天室之后产生的消息生效，历史加载/翻页不触发
            if (new Date(msg.createdAt).getTime() < screenFxMountedAtRef.current) continue;
            // 骰子气泡：气泡自己翻滚定格，这里同步播全屏骰子（点数一致）
            if (msg.mediaType === "dice") {
                if (fired) continue;
                const face = Math.min(6, Math.max(1, Number(msg.mediaData?.diceFace) || 1));
                setActiveScreenEffect({ runId: msg.id, effect: "dice", emojis: "", diceFace: face });
                fired = true;
                continue;
            }
            if (msg.mediaType || !msg.content) continue;
            const hit = matchChatScreenEffectRule(msg.content);
            if (!hit) continue;
            if (hit.effect === "dice") {
                // 单独一条骰子图标（角色发的）：原地转成骰子气泡（内容保持图标），
                // 点数由系统旁白公布，避免结果挂在角色消息上被模仿
                const face = rollChatDiceFace();
                const patch = {
                    mediaType: "dice" as const,
                    mediaData: { ...msg.mediaData, diceFace: face },
                };
                updateChatMessage(msg.id, patch);
                setMessages(prev => prev.map(m => (m.id === msg.id ? { ...m, ...patch } : m)));
                const diceAside = pushChatMessage({
                    sessionId: session.id,
                    role: "system",
                    content: formatChatDiceResultMessage(face),
                });
                setMessages(prev => [...prev, diceAside]);
                if (!fired) {
                    setActiveScreenEffect({ runId: msg.id, effect: "dice", emojis: "", diceFace: face });
                    fired = true;
                }
                continue;
            }
            if (fired) continue;
            setActiveScreenEffect({ runId: msg.id, ...hit });
            fired = true;
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [messages]);

    useEffect(() => {
        if (!effectiveBackgroundImage) {
            setBgImageResolved(null);
            setBgLoading(false);
            return;
        }
        if (effectiveBackgroundImage.startsWith("data:") || effectiveBackgroundImage.startsWith("http")) {
            setBgImageResolved(effectiveBackgroundImage);
            setBgLoading(false);
            return;
        }
        // It's an ID — load from IndexedDB
        setBgLoading(true);
        import("@/lib/chat-asset-storage").then(({ getChatImageFromIndexedDB }) => {
            getChatImageFromIndexedDB(effectiveBackgroundImage).then(dataUrl => {
                if (dataUrl) {
                    setBgImageResolved(dataUrl);
                }
                setBgLoading(false);
            });
        });
    }, [effectiveBackgroundImage]);

    // Message Actions state
    const [activeMessageId, setActiveMessageId] = useState<string | null>(null);
    const [contextMenuAnchor, setContextMenuAnchor] = useState<ContextMenuAnchor | null>(null);
    // 右键菜单打开瞬间的滚动锚定微调不应关闭菜单：记录打开时的滚动位置与时间
    const menuOpenScrollTopRef = useRef<number | null>(null);
    const menuOpenedAtRef = useRef(0);
    const [instructionRetryTargetId, setInstructionRetryTargetId] = useState<string | null>(null);
    const [instructionRetryDraft, setInstructionRetryDraft] = useState("");
    // 发帖到匿名论坛：右键消息 -> 选择发帖人 -> 生成预览 -> 进论坛发布
    const [forumPostTranscript, setForumPostTranscript] = useState("");
    const [forumPostStage, setForumPostStage] = useState<"role" | "preview" | null>(null);
    const [forumPostRole, setForumPostRole] = useState<"character" | "passerby">("character");
    const [forumPostCharacterId, setForumPostCharacterId] = useState("");
    const [forumPostDraft, setForumPostDraft] = useState<ForumPostDraft | null>(null);
    const [forumPostBusy, setForumPostBusy] = useState(false);
    // 生成过程中关闭弹窗时作废这次请求，避免结果回来又把弹窗弹起来
    const forumPostSeqRef = useRef(0);
    const [isMultiSelectMode, setIsMultiSelectMode] = useState(false);
    const [selectedMessageIds, setSelectedMessageIds] = useState<Set<string>>(new Set());
    const [showConfirmMultiDelete, setShowConfirmMultiDelete] = useState(false);
    const [expandedMonologueId, setExpandedThinkingId] = useState<string | null>(null);
    // 思维链底部弹窗：存当前查看的 reasoning 文本，null = 关闭
    const [reasoningSheetText, setReasoningSheetText] = useState<string | null>(null);
    // 悬浮框锚点：默认左下角贴住时钟图标；图标偏上时改为左上角贴住、向下展开
    const [reasoningAnchor, setReasoningAnchor] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
    /** 打开思考过程浮层：根据时钟图标的位置决定向上还是向下展开 */
    const openReasoningSheet = (text: string | null, trigger: HTMLElement) => {
        // 线下模式没有固定的时钟图标锚点，浮层跟着边缘图标定位会跑出屏幕，
        // 这里直接用遮罩层默认的居中布局；线上模式保持原来的锚点定位不变。
        if (offlineMode) {
            setReasoningAnchor(null);
            setReasoningSheetText(text);
            return;
        }
        if (typeof window !== "undefined") {
            const rect = trigger.getBoundingClientRect();
            const left = Math.max(12, rect.left);
            // 右侧留白与左侧保持一致，避免悬浮框贴住屏幕右边缘
            const width = Math.max(240, Math.min(380, window.innerWidth - left * 2));
            const spaceAbove = rect.top;
            const spaceBelow = window.innerHeight - rect.bottom;
            const maxHeight = window.innerHeight * 0.78;
            // 上方空间不足以展示面板时，改为从图标下方展开
            if (spaceAbove < window.innerHeight * 0.45) {
                setReasoningAnchor({
                    left,
                    width,
                    top: rect.bottom,
                    maxHeight: Math.max(160, Math.min(spaceBelow - 16, maxHeight)),
                });
            } else {
                setReasoningAnchor({
                    left,
                    width,
                    // 底边停在时钟图标上方，避免遮住图标
                    bottom: window.innerHeight - rect.top + 8,
                    maxHeight: Math.max(160, Math.min(spaceAbove - 24, maxHeight)),
                });
            }
        }
        setReasoningSheetText(text);
    };
    // 思维链翻译（弹窗内点击翻译按钮生成，切换弹窗内容时重置）
    const [reasoningTranslation, setReasoningTranslation] = useState<string | null>(null);
    const [reasoningTranslating, setReasoningTranslating] = useState(false);
    const [reasoningTranslateError, setReasoningTranslateError] = useState<string | null>(null);
    // 译文显示模式：对照（中文在上）/ 仅中文 / 仅原文
    const [reasoningViewMode, setReasoningViewMode] = useState<"both" | "zh" | "orig">("both");
    useEffect(() => {
        setReasoningTranslation(null);
        setReasoningTranslating(false);
        setReasoningTranslateError(null);
        setReasoningViewMode("both");
    }, [reasoningSheetText]);
    const handleTranslateReasoning = async () => {
        if (!reasoningSheetText || reasoningTranslating) return;
        if (reasoningTranslation) { setReasoningTranslation(null); setReasoningViewMode("both"); return; }
        setReasoningTranslating(true);
        setReasoningTranslateError(null);
        try {
            const result = await translateReasoningText(reasoningSheetText);
            if (result.content) { setReasoningTranslation(result.content); setReasoningViewMode("both"); }
            else setReasoningTranslateError(result.error || "翻译失败，请重试");
        } catch {
            setReasoningTranslateError("翻译失败，请重试");
        } finally {
            setReasoningTranslating(false);
        }
    };
    const [voiceTextIds, setVoiceTextIds] = useState<Set<string>>(new Set());
    const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
    const [editingContent, setEditingContent] = useState("");
    const [editingResponseBatchId, setEditingResponseBatchId] = useState<string | null>(null);
    const [editingResponseRoundId, setEditingResponseRoundId] = useState<string | null>(null);
    const [editingResponseContent, setEditingResponseContent] = useState("");
    const [expandedVoiceCallIds, setExpandedVoiceCallIds] = useState<Set<string>>(new Set());
    const [expandedBlacklistEventIds, setExpandedBlacklistEventIds] = useState<Set<string>>(new Set());
    const [highlightMessageId, setHighlightMessageId] = useState<string | null>(null);
    const [hasMore, setHasMore] = useState(false);
    const INITIAL_LOAD = CHAT_INITIAL_VISIBLE_MESSAGE_COUNT;
    const LOAD_MORE_COUNT = CHAT_LOAD_MORE_MESSAGE_COUNT;


    const longPressTimerRef = useRef<NodeJS.Timeout | null>(null);
    const startPosRef = useRef<{ x: number, y: number } | null>(null);
    const longPressTriggeredRef = useRef(false);

    const scrollRef = useRef<HTMLDivElement>(null);
    const mountedRef = useRef(true);
    const isGeneratingRef = useRef(false);
    // 本轮生成是否由当前这个组件实例发起（用于区分「自己收尾」与「接续别人的生成」）
    const generationOwnerRef = useRef(false);
    const visibleMessagesRef = useRef<ChatMessage[]>([]);
    const hasMoreRef = useRef(false);
    const offlineGenerationInputRef = useRef("");
    useEffect(() => () => { mountedRef.current = false; }, []);
    useEffect(() => { visibleMessagesRef.current = messages; }, [messages]);
    useEffect(() => { hasMoreRef.current = hasMore; }, [hasMore]);
    useChatBottomReserve(
        wrapperRef,
        scrollRef,
        `${session.id}:${offlineMode}:${isMultiSelectMode}:${showEmojiPanel}:${showStickerPanel}:${showPlusMenu}:${theaterMode}:${!!quotingMessage}`,
    );

    const selectStoredMessageWindow = useCallback((allMsgs: ChatMessage[]) => {
        if (inspection) return { nextMessages: allMsgs.filter(message => ["user", "assistant"].includes(message.role) && !message.isRetracted && !["tool_call", "tool_result", "memory_write_request"].includes(message.mediaType ?? "")).slice(-20), nextHasMore: false };
        if (allMsgs.length <= INITIAL_LOAD) {
            return { nextMessages: allMsgs, nextHasMore: false };
        }

        const visibleStoredMessages = visibleMessagesRef.current.filter(msg => !isTransientMessage(msg));
        const currentVisibleCount = Math.max(visibleStoredMessages.length, INITIAL_LOAD);

        if (!hasMoreRef.current && visibleStoredMessages.length >= allMsgs.length) {
            return { nextMessages: allMsgs, nextHasMore: false };
        }

        const firstVisibleId = visibleStoredMessages[0]?.id;
        const firstVisibleIndex = firstVisibleId
            ? allMsgs.findIndex(msg => msg.id === firstVisibleId)
            : -1;
        const startIndex = firstVisibleIndex >= 0
            ? firstVisibleIndex
            : Math.max(0, allMsgs.length - currentVisibleCount);

        return {
            nextMessages: allMsgs.slice(startIndex),
            nextHasMore: startIndex > 0,
        };
    }, [!!inspection]);

    const applyStoredMessageWindow = useCallback((allMsgs: ChatMessage[]) => {
        const { nextMessages, nextHasMore } = selectStoredMessageWindow(allMsgs);
        visibleMessagesRef.current = nextMessages;
        hasMoreRef.current = nextHasMore;
        setHasMore(nextHasMore);
        setMessages(nextMessages);
    }, [selectStoredMessageWindow]);

    const syncMessagesFromStorage = useCallback(() => {
        applyStoredMessageWindow(loadChatMessages(session.id));
    }, [applyStoredMessageWindow, session.id]);

    const closeContextMenu = () => {
        setActiveMessageId(null);
        setActiveOfflineTarget(null);
        setContextMenuAnchor(null);
        menuOpenScrollTopRef.current = null;
        menuOpenedAtRef.current = 0;
    };

    const markContextMenuOpened = () => {
        menuOpenScrollTopRef.current = scrollRef.current?.scrollTop ?? null;
        menuOpenedAtRef.current = Date.now();
    };

    // 悬浮菜单打开时，点击页面任何位置（消息区、标题栏、输入栏等）都要关闭；
    // 菜单内部与刚打开的一瞬间除外。
    useEffect(() => {
        if (!activeMessageId && !activeOfflineTarget) return;
        const handlePointerDown = (event: PointerEvent) => {
            if (Date.now() - menuOpenedAtRef.current < 250) return;
            const target = event.target as HTMLElement | null;
            if (target?.closest(".chat-floating-ctx-menu")) return;
            closeContextMenu();
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        return () => document.removeEventListener("pointerdown", handlePointerDown, true);
    }, [activeMessageId, activeOfflineTarget]);

    const openMessageContextMenu = (msgId: string, anchor: ContextMenuAnchor) => {
        setActiveOfflineTarget(null);
        setContextMenuAnchor(anchor);
        setActiveMessageId(msgId);
        markContextMenuOpened();
    };

    const openOfflineContextMenu = (target: OfflineActionTarget, anchor: ContextMenuAnchor) => {
        setActiveMessageId(null);
        setContextMenuAnchor(anchor);
        setActiveOfflineTarget(target);
        markContextMenuOpened();
    };

    const getContextMenuInitialStyle = () => {
        const anchor = contextMenuAnchor;
        if (!anchor) return { left: 0, top: 0 };
        return { left: anchor.x, top: Math.max(8, anchor.y - 90) };
    };

    const positionFloatingContextMenu = (el: HTMLDivElement | null) => {
        if (!el || !contextMenuAnchor) return;
        const margin = 8;
        const gap = 12;
        const anchor = contextMenuAnchor;
        const menuW = el.offsetWidth;
        const menuH = el.offsetHeight;
        const viewportW = window.innerWidth;
        const viewportH = window.innerHeight;
        let left = anchor.x - menuW / 2;
        left = Math.max(margin, Math.min(left, viewportW - menuW - margin));
        const placeBelow = anchor.y - menuH - gap < margin;
        let top = placeBelow ? anchor.y + gap : anchor.y - menuH - gap;
        top = Math.max(margin, Math.min(top, viewportH - menuH - margin));
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
        el.style.right = "auto";
        el.style.bottom = "auto";
        const tri = el.querySelector("[data-menu-triangle]") as HTMLElement | null;
        if (tri) {
            const triLeft = Math.max(14, Math.min(anchor.x - left, menuW - 14));
            tri.style.left = `${triLeft}px`;
            tri.style.right = "auto";
            tri.style.transform = "translateX(-50%)";
            if (placeBelow) {
                tri.style.top = "-6px";
                tri.style.bottom = "auto";
                tri.style.borderTop = "none";
                tri.style.borderBottom = "6px solid var(--ctx-menu-bg, #2c2c2c)";
            } else {
                tri.style.top = "auto";
                tri.style.bottom = "-6px";
                tri.style.borderBottom = "none";
                tri.style.borderTop = "6px solid var(--ctx-menu-bg, #2c2c2c)";
            }
        }
    };

    // --- Music action queue: send music operations as system messages ---
    useEffect(() => {
        const flushCallback = (text: string) => {
            const sysMsg = pushChatMessage({ sessionId: session.id, role: "system", content: text });
            setMessages(prev => [...prev, sysMsg]);
        };
        setChatActive(true, flushCallback);
        return () => { setChatActive(false); };
    }, [session.id]);

    // --- Follow-up: listen for background service events ---
    useEffect(() => {
        const onStarted = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail?.sessionId === session.id) {
                console.log("[ChatRoom] followup-started received, setting isGenerating=true");
                setIsGenerating(true);
            }
        };
        const onMessageSaved = (e: Event) => {
            const detail = (e as CustomEvent<{ sessionId?: string; message?: ChatMessage }>).detail;
            if (detail?.sessionId !== session.id || !detail.message) return;
            setMessages(prev => (
                prev.some(item => item.id === detail.message!.id)
                    ? prev
                    : [...prev, detail.message!]
            ));
        };
        const onFired = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail?.sessionId === session.id) {
                console.log("[ChatRoom] followup-fired received, reloading messages, setting isGenerating=false");
                // Reload messages from storage (the service already saved them)
                syncMessagesFromStorage();
                setIsGenerating(false);
            }
        };
        window.addEventListener("followup-started", onStarted);
        window.addEventListener("followup-message-saved", onMessageSaved);
        window.addEventListener("followup-fired", onFired);
        // 生成中途才进入聊天室会错过 followup-started 事件，
        // 挂载时主动查一次后台生成状态，把「正在输入」补回来
        if (isBackgroundReplyGenerating(session.id)) {
            setIsGenerating(true);
        }
        return () => {
            window.removeEventListener("followup-started", onStarted);
            window.removeEventListener("followup-message-saved", onMessageSaved);
            window.removeEventListener("followup-fired", onFired);
        };
    }, [session.id, syncMessagesFromStorage]);

    // Listen for live CSS updates from 小卷
    useEffect(() => {
        const onCSSUpdate = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail?.sessionId === session.id) {
                setLiveCSS(detail.css || "");
            }
        };
        window.addEventListener("chat-session-css-updated", onCSSUpdate);
        return () => window.removeEventListener("chat-session-css-updated", onCSSUpdate);
    }, [session.id]);

    // Listen for WeChat bridge: reload from storage (preserves rich formatting)
    useEffect(() => {
        const onWeixinUpdate = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail?.sessionId === session.id) {
                syncMessagesFromStorage();
            }
        };
        const onWeixinGenerating = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail?.sessionId === session.id) {
                setIsGenerating(Boolean(detail.generating));
                isGeneratingRef.current = Boolean(detail.generating);
            }
        };
        window.addEventListener("weixin-messages-updated", onWeixinUpdate);
        window.addEventListener("weixin-generating", onWeixinGenerating);
        return () => {
            window.removeEventListener("weixin-messages-updated", onWeixinUpdate);
            window.removeEventListener("weixin-generating", onWeixinGenerating);
        };
    }, [session.id, syncMessagesFromStorage]);

    // Listen for messages inserted by other apps, such as share-to-chat cards.
    useEffect(() => {
        const onExternalMessageUpdate = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail?.sessionId === session.id) {
                syncMessagesFromStorage();
            }
        };
        window.addEventListener("chat-messages-updated", onExternalMessageUpdate);
        return () => window.removeEventListener("chat-messages-updated", onExternalMessageUpdate);
    }, [session.id, syncMessagesFromStorage]);

    // --- Background generation: reload messages when a bg API call completes ---
    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail?.sessionId === session.id) {
                syncMessagesFromStorage();
                isGeneratingRef.current = false;
                setIsGenerating(false);
                clearGenerationLock(session.id);
            }
        };
        window.addEventListener(CHAT_BG_COMPLETE, handler);
        return () => window.removeEventListener(CHAT_BG_COMPLETE, handler);
    }, [session.id, syncMessagesFromStorage]);

    // --- 常驻生成服务（单聊）：组件被卸载时生成仍在跑，回来靠它续上预览与「正在输入」 ---
    useEffect(() => {
        return subscribeChatGeneration(session.id, snapshot => {
            if (snapshot.running) {
                setStreamPreview(snapshot.preview);
                return;
            }
            // 自己发起的那一轮，收尾流程已经刷新过界面，这里不重复打扰
            if (generationOwnerRef.current) return;
            setStreamPreview(null);
            syncMessagesFromStorage();
            isGeneratingRef.current = false;
            setIsGenerating(false);
            clearGenerationLock(session.id);
        });
    }, [session.id, syncMessagesFromStorage]);


    // Group chat: map of characterId → Character for quick lookup
    const groupCharMap = useMemo(() => {
        if (!session.isGroup) return new Map<string, Character>();
        const chars = loadCharacters();
        const map = new Map<string, Character>();
        for (const id of session.participantIds || []) {
            const c = chars.find(ch => ch.id === id);
            if (c) map.set(id, c);
        }
        return map;
    }, [session.isGroup, session.participantIds]);

    // Flat array of group characters for components that need it
    const groupCharacters = useMemo(() => [...groupCharMap.values()], [groupCharMap]);
    // 发帖时可选的发帖人：单聊是当前角色，群聊是全部群成员
    const forumPostCandidates = character ? [character] : (session.isGroup ? groupCharacters : []);
    const forumPostCharacter = forumPostCandidates.find(item => item.id === forumPostCharacterId) ?? null;
    const groupCharacterNames = useMemo(() => groupCharacters.map(item => item.name).filter(Boolean).join("、"), [groupCharacters]);
    // 日程条：单聊取当前角色，群聊取全部群成员（显示所有角色进行中的日程）
    const scheduleMembers = useMemo(
        () => session.isGroup
            ? groupCharacters.map(item => ({ id: item.id, name: item.name }))
            : character ? [{ id: character.id, name: character.name }] : [],
        [session.isGroup, groupCharacters, character]
    );
    // 「日程」弹窗：当前角色 / 全部群成员今天的全部日程
    // 「日程」弹窗：默认看第一位成员；群聊点左上角头像可切换角色
    const scheduleSheetMember = scheduleMembers.find(member => member.id === scheduleSheetMemberId) ?? scheduleMembers[0] ?? null;
    // 头像选择卡片的候选：单聊是当前角色，群聊是全部群成员
    const scheduleMemberOptions = useMemo(() => {
        const source = session.isGroup ? groupCharacters : character ? [character] : [];
        return source.map(item => ({ id: item.id, name: item.name, avatar: item.avatar }));
    }, [session.isGroup, groupCharacters, character]);
    const scheduleSheetAvatar = scheduleMemberOptions.find(item => item.id === scheduleSheetMember?.id)?.avatar;
    const todayScheduleEntries = useMemo(() => {
        const entries: Array<{ key: string; item: CalendarScheduleItem; ownerName?: string; active: boolean }> = [];
        if (!showDaySchedule || !scheduleSheetMember) return entries;
        const now = new Date();
        const todayIso = formatIsoDate(now);
        const nowMinutes = now.getHours() * 60 + now.getMinutes();
        const plan = loadCalendarWeekPlan("character", scheduleSheetMember.id, getWeekStartIso(now));
        if (!plan) return entries;
        plan.items.forEach(item => {
            if (item.date !== todayIso) return;
            const start = timeToMinutes(item.startTime);
            const end = timeToMinutes(item.endTime);
            entries.push({
                key: scheduleSheetMember.id + "|" + item.id,
                item,
                active: !Number.isNaN(start) && !Number.isNaN(end) && start <= nowMinutes && nowMinutes < end,
            });
        });
        return entries.sort((a, b) => timeToMinutes(a.item.startTime) - timeToMinutes(b.item.startTime));
    }, [showDaySchedule, scheduleSheetMember]);
    const todayScheduleLabel = `${new Date().getMonth() + 1}月${new Date().getDate()}日 ${getWeekdayLabel(new Date())}`;

    const activeRegexes = useMemo<RegexConfig[]>(() => {
        const bindings = loadBindingConfig();
        const activeSlot = resolveBinding(bindings, session.isGroup ? undefined : session.contactId, session.isGroup ? "group_chat" : "chat");
        const allRegexes = loadRegexes();
        return (activeSlot.regexIds || [])
            .map(id => allRegexes.find(regex => regex.id === id))
            .filter((regex): regex is RegexConfig => Boolean(regex));
    }, [regexRevision, session.contactId, session.isGroup]);

    // 流式预览的标签净化配置：与引擎同源（当前会话绑定的预设）。预设开启标签式思维链时，
    // 生成过程中的预览也要按同一套标签剥掉思考过程/摘要，否则最终消息里被引擎剥掉的内容
    // 会先在预览气泡里闪现（cleanStreamText 自身不猜配置型标签名，由这里统一传入）。
    const streamPreviewTagConfig = useMemo(() => {
        const bindings = loadBindingConfig();
        const slot = resolveBinding(bindings, session.isGroup ? undefined : session.contactId, session.isGroup ? "group_chat" : "chat");
        const presets = loadPresets();
        const preset = presets.find(item => item.id === slot.presetId) || presets.find(item => item.builtIn) || null;
        const withThoughtCompat = (tag: string): string[] => (tag === "thinking" ? ["thinking", "thought", "think"] : [tag]);
        return {
            online: preset?.online_thinking_enabled === true
                ? withThoughtCompat("thinking")
                : [],
            offlineThinking: preset?.offline_thinking_enabled === true
                ? withThoughtCompat("thinking")
                : [],
            summaryTag: "summary",
        };
    }, [regexRevision, session.contactId, session.isGroup]);

    const displayRegexMacroEngine = useMemo(() => {
        const charName = session.isGroup
            ? (session.groupName || groupCharacterNames || "群聊")
            : (character?.name || "对方");
        const engine = new MacroEngine(charName, userIdentity?.name || "你");
        engine.group = groupCharacterNames || (session.isGroup ? (session.groupName || "群聊") : "");
        return engine;
    }, [character?.name, groupCharacterNames, session.groupName, session.isGroup, userIdentity?.name]);

    const getRegexActiveTags = useCallback((isOffline: boolean) => (
        session.isGroup
            ? ["group_chat", isOffline ? "offline" : "text"]
            : ["chat", isOffline ? "offline" : "text"]
    ), [session.isGroup]);

    const renderDisplayText = useCallback((
        text: string,
        placement: 1 | 2 | 5 | 6,
        isOffline = false,
    ) => {
        if (!text || activeRegexes.length === 0) return text;
        return applyDisplayRegex(text, activeRegexes, placement, {
            macroEngine: displayRegexMacroEngine,
            activeTags: getRegexActiveTags(isOffline),
        });
    }, [activeRegexes, displayRegexMacroEngine, getRegexActiveTags]);

    const getMessageDisplayContent = useCallback((message: RenderChatMessage): string => (
        message.displayProjected
            ? message.content
            : renderDisplayText(message.content, message.role === "user" ? 1 : 2, false)
    ), [renderDisplayText]);

    const applyEditTextRegex = useCallback((
        text: string,
        placement: 1 | 2 | 5 | 6,
        isOffline = false,
    ) => {
        if (!text || activeRegexes.length === 0) return text;
        return applyEditRegex(text, activeRegexes, placement, {
            macroEngine: displayRegexMacroEngine,
            activeTags: getRegexActiveTags(isOffline),
        });
    }, [activeRegexes, displayRegexMacroEngine, getRegexActiveTags]);

    // 「丢弃角色输出的无效表情包」开关：滤除名称不在角色表情包/内置表情中的 sticker part
    const stripInvalidStickerParts = useCallback((parts: ParsedMessagePart[], senderCharacterId?: string): ParsedMessagePart[] => {
        if (session.discardInvalidStickers !== true) return parts;
        const characterIds = senderCharacterId
            ? [senderCharacterId]
            : (session.isGroup ? (session.participantIds ?? []) : [session.contactId]);
        return parts.filter(part => part.mediaType !== "sticker"
            || isKnownStickerLabel(part.mediaData?.label || "", characterIds));
    }, [session.discardInvalidStickers, session.isGroup, session.participantIds, session.contactId]);

    const normalizeDisplayParts = useCallback((parts: ReturnType<typeof parseAIResponse>["parts"]) => {
        const charN = character?.name || "对方";
        const userN = userIdentity?.name || "你";
        return parts.flatMap(part => {
            if (
                part.mediaType === "voice_call" ||
                part.mediaType === "video_call" ||
                part.mediaType === "accept_red_packet" ||
                part.mediaType === "decline_red_packet" ||
                part.mediaType === "accept_transfer" ||
                part.mediaType === "decline_transfer" ||
                part.mediaType === "accept_payment_request" ||
                part.mediaType === "decline_payment_request"
            ) {
                return [];
            }
            if (part.mediaType === "music") {
                const title = part.mediaData?.musicTitle || part.mediaData?.label;
                return title ? [{ content: `[音乐:${title}]` }] : [];
            }
            if (part.mediaType === "group_admin_notice") {
                const d = part.mediaData;
                if (!d?.adminAction || !d.adminActorName) return [];
                return [{
                    content: buildGroupAdminNoticeText(d.adminAction, d.adminActorName, d.adminTargetName || "", d.adminMuteMinutes),
                    mediaType: "group_admin_notice" as const,
                    mediaData: d,
                }];
            }
            if (part.mediaType === "poke") {
                const pokeSender = (part.mediaData?.pokeSender === "我" ? charN : part.mediaData?.pokeSender) || charN;
                const pokeTarget = part.mediaData?.pokeTarget || userN;
                return [{
                    content: `${pokeSender} 拍了拍 ${pokeTarget}`,
                    mediaType: "poke" as const,
                    mediaData: { pokeSender, pokeTarget },
                }];
            }
            return [part];
        }).filter(part => part.mediaType || part.content.trim());
    }, [character?.name, userIdentity?.name]);

    useEffect(() => {
        const refreshRegexes = () => setRegexRevision(value => value + 1);
        window.addEventListener("settings-regexes-updated", refreshRegexes);
        window.addEventListener("settings-bindings-updated", refreshRegexes);
        window.addEventListener("settings-presets-updated", refreshRegexes);
        return () => {
            window.removeEventListener("settings-regexes-updated", refreshRegexes);
            window.removeEventListener("settings-bindings-updated", refreshRegexes);
            window.removeEventListener("settings-presets-updated", refreshRegexes);
        };
    }, []);

    useEffect(() => {
        const refreshAvatars = () => {
            const latestCharacter = loadCharacters().find(item => item.id === session.contactId) || null;
            setCharacter(latestCharacter);
            setUserIdentity(resolveChatAccountUserIdentity(session.chatAccountId, session.contactId, "chat"));
        };
        window.addEventListener(CHARACTERS_UPDATED_EVENT, refreshAvatars);
        window.addEventListener(USER_IDENTITIES_UPDATED_EVENT, refreshAvatars);
        return () => {
            window.removeEventListener(CHARACTERS_UPDATED_EVENT, refreshAvatars);
            window.removeEventListener(USER_IDENTITIES_UPDATED_EVENT, refreshAvatars);
        };
    }, [session.chatAccountId, session.contactId]);

    const availableShoppingGifts = useMemo(
        () => loadDeliveredShoppingGifts(),
        [messages],
    );

    useEffect(() => {
        setUserIdentity(resolveChatAccountUserIdentity(session.chatAccountId, session.contactId, "chat"));
        setTransientMessages([]);
        setOfflineMode(!inspection && kvGet(CHAT_OFFLINE_MODE_PREFIX + session.id) === "1");
        setOfflineImmersive(false);
        setOfflineVisibleCount(OFFLINE_INITIAL_LOAD);
        // 输入框按 session.id 作为 key 重新挂载，草稿由组件自身恢复，这里不要清空
        setPendingOfflineUserText("");
        setOfflineDraftRestore(null);
        setIsOfflineGenerating(false);
        setActiveOfflineTarget(null);
        setContextMenuAnchor(null);
        setIsMultiSelectMode(false);
        setSelectedMessageIds(new Set());
        setShowConfirmMultiDelete(false);
        setEditingOfflineTarget(null);
        setEditingOfflineContent("");
        setOfflineTurns(loadChatOfflineTurns(session.id));

        // Prewarm sticker cache for all relevant characters, then load messages
        const allMsgs = loadChatMessages(session.id);
        const inspectionMessages = inspection ? allMsgs.filter(message => ["user", "assistant"].includes(message.role) && !message.isRetracted && !["tool_call", "tool_result", "memory_write_request"].includes(message.mediaType ?? "")).slice(-20) : allMsgs;
        const msgs = inspection ? inspectionMessages : allMsgs.length > INITIAL_LOAD ? allMsgs.slice(-INITIAL_LOAD) : allMsgs;
        const nextHasMore = !inspection && allMsgs.length > INITIAL_LOAD;
        hasMoreRef.current = nextHasMore;
        setHasMore(nextHasMore);
        const charIds = session.isGroup && session.participantIds
            ? session.participantIds
            : [session.contactId];
        Promise.all(charIds.map(id => prewarmStickerCache(id))).then(() => {
            setStickerReady(true);
            needsInitialScrollRef.current = true;
            prevMsgCountRef.current = 0;
            visibleMessagesRef.current = msgs;
            setMessages(msgs);
        });

        // If a background generation is still in progress, show loading indicator.
        // Old or expired locks are cleared so the room cannot stay frozen forever.
        // 生成也可能是在本组件卸载期间跑的：先问常驻服务要运行状态与流式预览，
        // 让「正在输入」和已经生成的部分文案在重新进入时立刻续上。
        const generationSnapshot = getChatGenerationSnapshot(session.id);
        if (generationSnapshot.preview) setStreamPreview(generationSnapshot.preview);
        if (generationSnapshot.running || hasActiveGenerationLock(session.id)) {
            isGeneratingRef.current = true;
            setIsGenerating(true);
        } else {
            isGeneratingRef.current = false;
            setIsGenerating(false);
        }

        // Auto-reply logic for newly added friends with a greeting
        if (inspection) return;
        const freshSession = loadChatSessions().find(s => s.id === session.id);
        const alreadyReplied = freshSession?.autoReplied;

        if (session.isGroup && !alreadyReplied && msgs.length === 1 && msgs[0].role === "system") {
            // Group chat initial greeting: single API call for all members
            const sessions2 = loadChatSessions();
            const sessIdx2 = sessions2.findIndex(s => s.id === session.id);
            if (sessIdx2 !== -1) {
                sessions2[sessIdx2].autoReplied = true;
                saveChatSessions(sessions2);
            }

            void runManagedGeneration({ history: msgs });
        } else if (!session.isGroup && !alreadyReplied &&
            msgs.length === 2 &&
            msgs[0].role === "system" && msgs[0].content.includes("已添加了") &&
            msgs[1].role === "user") {

            const sessions = loadChatSessions();
            const sessIdx = sessions.findIndex(s => s.id === session.id);
            if (sessIdx !== -1) {
                sessions[sessIdx].autoReplied = true;
                saveChatSessions(sessions);
            }

            void runManagedGeneration({ history: msgs, onDecline: triggerReply });
        }

        // Friend request accepted: trigger AI reply (localStorage flag set by handleAcceptFriendRequest)
        const pendingKey = PENDING_REPLY_PREFIX + session.id;
        if (kvGet(pendingKey)) {
            kvRemove(pendingKey);
            void runManagedGeneration({ history: msgs, onDecline: triggerReply });
        }
    }, [session.id]);

    const needsInitialScrollRef = useRef(true);
    const prevMsgCountRef = useRef(0);
    const loadingMoreRef = useRef(false);
    const loadMoreScrollRestoreRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
    const offlineLoadMoreRestoreRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
    const loadMoreAnchorRef = useRef<ScrollAnchorSnapshot | null>(null);
    const loadMoreResizeObserverRef = useRef<ResizeObserver | null>(null);
    const loadMoreAnchorTimerRef = useRef<number | null>(null);
    const initialScrollVersionRef = useRef(0);
    const pendingSearchJumpRef = useRef<PendingMessageJump | null>(null);
    const searchJumpHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const stopLoadMoreAnchorTracking = useCallback(() => {
        loadMoreResizeObserverRef.current?.disconnect();
        loadMoreResizeObserverRef.current = null;
        if (loadMoreAnchorTimerRef.current !== null) {
            window.clearTimeout(loadMoreAnchorTimerRef.current);
            loadMoreAnchorTimerRef.current = null;
        }
        loadMoreAnchorRef.current = null;
    }, []);

    useEffect(() => stopLoadMoreAnchorTracking, [stopLoadMoreAnchorTracking]);
    useEffect(() => () => {
        if (searchJumpHighlightTimerRef.current) clearTimeout(searchJumpHighlightTimerRef.current);
    }, []);

    const flashMessageHighlight = useCallback((messageId: string) => {
        setHighlightMessageId(messageId);
        if (searchJumpHighlightTimerRef.current) {
            clearTimeout(searchJumpHighlightTimerRef.current);
        }
        searchJumpHighlightTimerRef.current = setTimeout(() => {
            setHighlightMessageId(current => current === messageId ? null : current);
            searchJumpHighlightTimerRef.current = null;
        }, 2000);
    }, []);

    const captureScrollAnchor = useCallback((): ScrollAnchorSnapshot | null => {
        const el = scrollRef.current;
        if (!el) return null;
        const containerRect = el.getBoundingClientRect();
        const candidates = Array.from(el.querySelectorAll<HTMLElement>('[id^="message-"]'));
        for (const candidate of candidates) {
            const rect = candidate.getBoundingClientRect();
            if (rect.bottom <= containerRect.top) continue;
            if (rect.top >= containerRect.bottom) continue;
            return {
                messageId: candidate.id.replace(/^message-/, ""),
                offsetDelta: candidate.offsetTop - el.scrollTop,
            };
        }
        return null;
    }, []);

    const restoreScrollAnchor = useCallback((anchor: ScrollAnchorSnapshot | null): boolean => {
        const el = scrollRef.current;
        if (!el || !anchor) return false;
        const target = document.getElementById(`message-${anchor.messageId}`);
        if (!target) return false;
        el.scrollTop = target.offsetTop - anchor.offsetDelta;
        return true;
    }, []);

    const watchLoadMoreAnchorImages = useCallback((anchor: ScrollAnchorSnapshot | null) => {
        const el = scrollRef.current;
        if (!el || !anchor) {
            stopLoadMoreAnchorTracking();
            return;
        }
        const target = document.getElementById(`message-${anchor.messageId}`);
        if (!target) {
            stopLoadMoreAnchorTracking();
            return;
        }

        loadMoreResizeObserverRef.current?.disconnect();
        loadMoreResizeObserverRef.current = null;
        if (loadMoreAnchorTimerRef.current !== null) {
            window.clearTimeout(loadMoreAnchorTimerRef.current);
            loadMoreAnchorTimerRef.current = null;
        }

        const targetTop = target.getBoundingClientRect().top;
        const imagesAboveAnchor = Array.from(el.querySelectorAll("img"))
            .filter(img => img.getBoundingClientRect().top < targetTop);

        if (imagesAboveAnchor.length === 0) {
            stopLoadMoreAnchorTracking();
            return;
        }

        const restoreAfterImageResize = () => {
            if (loadMoreAnchorRef.current !== anchor) return;
            restoreScrollAnchor(anchor);
            requestAnimationFrame(() => restoreScrollAnchor(anchor));
        };

        if (typeof ResizeObserver !== "undefined") {
            const observer = new ResizeObserver(restoreAfterImageResize);
            imagesAboveAnchor.forEach(img => observer.observe(img));
            loadMoreResizeObserverRef.current = observer;
        }

        imagesAboveAnchor.forEach(img => {
            img.addEventListener("load", restoreAfterImageResize, { once: true });
            img.addEventListener("error", restoreAfterImageResize, { once: true });
            img.decode?.().then(restoreAfterImageResize).catch(() => {});
        });

        loadMoreAnchorTimerRef.current = window.setTimeout(() => {
            if (loadMoreAnchorRef.current === anchor) {
                stopLoadMoreAnchorTracking();
            }
        }, 3000);
    }, [restoreScrollAnchor, stopLoadMoreAnchorTracking]);

    const loadMore = useCallback(() => {
        if (!hasMore || loadingMoreRef.current) return;
        stopLoadMoreAnchorTracking();
        loadingMoreRef.current = true;
        initialScrollVersionRef.current += 1;
        const el = scrollRef.current;
        if (el) {
            loadMoreAnchorRef.current = captureScrollAnchor();
            loadMoreScrollRestoreRef.current = {
                scrollHeight: el.scrollHeight,
                scrollTop: el.scrollTop,
            };
        }
        const allMsgs = loadChatMessages(session.id);
        const currentCount = messages.length;
        const nextCount = Math.min(currentCount + LOAD_MORE_COUNT, allMsgs.length);
        if (nextCount <= currentCount) {
            hasMoreRef.current = false;
            setHasMore(false);
            stopLoadMoreAnchorTracking();
            loadMoreScrollRestoreRef.current = null;
            loadingMoreRef.current = false;
            return;
        }
        const nextMessages = allMsgs.slice(-nextCount);
        const nextHasMore = nextCount < allMsgs.length;
        visibleMessagesRef.current = nextMessages;
        hasMoreRef.current = nextHasMore;
        setHasMore(nextHasMore);
        setMessages(nextMessages);
    }, [captureScrollAnchor, hasMore, messages.length, session.id, stopLoadMoreAnchorTracking]);
    // useLayoutEffect: runs synchronously after DOM mutation, before browser paint
    // Prevents flash of wrong scroll position, works reliably under transform: scale()
    const displayMessages = useMemo(() => {
        return [...messages, ...transientMessages]
            .map((msg, index) => ({ msg, index }))
            .sort((a, b) => {
                const orderDiff = compareChatMessages(a.msg, b.msg);
                return orderDiff !== 0 ? orderDiff : a.index - b.index;
            })
            .map(item => item.msg);
    }, [messages, transientMessages]);

    useLayoutEffect(() => {
        const el = scrollRef.current;
        const anchor = loadMoreAnchorRef.current;
        const loadMoreRestore = loadMoreScrollRestoreRef.current;
        if (loadMoreRestore) {
            if (el && !restoreScrollAnchor(anchor)) {
                el.scrollTop = loadMoreRestore.scrollTop + (el.scrollHeight - loadMoreRestore.scrollHeight);
            }
            loadMoreScrollRestoreRef.current = null;
            loadingMoreRef.current = false;
            prevMsgCountRef.current = displayMessages.length;
            watchLoadMoreAnchorImages(anchor);
            return;
        }

        const pendingJump = pendingSearchJumpRef.current;
        if (pendingJump && el) {
            const jumpIds = pendingJump.fallbackMessageId && pendingJump.fallbackMessageId !== pendingJump.messageId
                ? [pendingJump.messageId, pendingJump.fallbackMessageId]
                : [pendingJump.messageId];
            const targetId = jumpIds.find(id => document.getElementById(`message-${id}`));
            const target = targetId ? document.getElementById(`message-${targetId}`) as HTMLElement | null : null;
            if (targetId && target) {
                pendingSearchJumpRef.current = null;
                scrollElementWithinContainer(el, target, { behavior: "smooth", block: "center" });
                flashMessageHighlight(targetId);
            } else {
                pendingSearchJumpRef.current = null;
            }
            prevMsgCountRef.current = displayMessages.length;
            return;
        }

        if (needsInitialScrollRef.current && displayMessages.length > 0 && el) {
            needsInitialScrollRef.current = false;
            prevMsgCountRef.current = displayMessages.length;
            const scrollVersion = ++initialScrollVersionRef.current;

            // Wait for all images inside the scroll container to finish loading, then scroll once
            const imgs = Array.from(el.querySelectorAll("img"));
            const pending = imgs.filter(img => !img.complete);
            console.log(`[SCROLL] imgs total=${imgs.length}, pending=${pending.length}`);

            if (pending.length === 0) {
                el.scrollTop = el.scrollHeight;
                console.log(`[SCROLL] done (no pending), sH=${el.scrollHeight}`);
            } else {
                let loaded = 0;
                const onDone = () => {
                    loaded++;
                    if (loaded >= pending.length) {
                        if (initialScrollVersionRef.current !== scrollVersion || loadingMoreRef.current) return;
                        el.scrollTop = el.scrollHeight;
                        console.log(`[SCROLL] done (all loaded), sH=${el.scrollHeight}`);
                    }
                };
                for (const img of pending) {
                    img.addEventListener("load", onDone, { once: true });
                    img.addEventListener("error", onDone, { once: true });
                }
            }
        } else if (displayMessages.length > prevMsgCountRef.current && el) {
            el.scrollTop = el.scrollHeight;
        }
        prevMsgCountRef.current = displayMessages.length;
    }, [displayMessages, flashMessageHighlight, restoreScrollAnchor, watchLoadMoreAnchorImages]);

    useLayoutEffect(() => {
        if (!offlineMode) return;
        const el = scrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [offlineMode, offlineTurns.length, isOfflineGenerating, pendingOfflineUserText]);

    // 流式预览增量更新时跟随滚动到底：仅在用户本来就停在底部附近时跟随，
    // 用户上翻历史/查看旧消息时绝不拽回底部（否则长回复生成中根本无法阅读）。
    const isNearBottomRef = useRef(true);
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const onScroll = () => {
            // 距底部 < 120px 视为"在底部附近"；用户上翻即停用自动跟随
            isNearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        };
        el.addEventListener("scroll", onScroll, { passive: true });
        return () => el.removeEventListener("scroll", onScroll);
    }, []);
    // 只在接近底部时才跟随，且用 rAF 合并到下一帧，避免每帧 setState 后 layout 抖动
    const streamFollowRef = useRef(0);
    const followStreamScroll = useCallback(() => {
        if (streamFollowRef.current) return;
        streamFollowRef.current = window.requestAnimationFrame(() => {
            streamFollowRef.current = 0;
            if (!isNearBottomRef.current) return;
            const el = scrollRef.current;
            if (el) el.scrollTop = el.scrollHeight;
        });
    }, []);
    useLayoutEffect(() => {
        if (!streamPreview && !offlineStreamPreview) return;
        followStreamScroll();
    }, [streamPreview, offlineStreamPreview, offlineMode, followStreamScroll]);

    // 卸载时清理挂起的流式预览 rAF 帧，防止切会话后回调残留触发 setState
    useEffect(() => {
        return () => {
            if (streamParseFrameRef.current) cancelAnimationFrame(streamParseFrameRef.current);
            if (offlineStreamFrameRef.current) cancelAnimationFrame(offlineStreamFrameRef.current);
            if (streamFollowRef.current) cancelAnimationFrame(streamFollowRef.current);
            streamParseFrameRef.current = 0;
            offlineStreamFrameRef.current = 0;
            streamFollowRef.current = 0;
        };
    }, []);

    // Sync current session+messages to debug store for DebugPromptPanel
    useEffect(() => {
        setDebugChatState({ session, messages });
        return () => { setDebugChatState(null); };
    }, [session, messages]);

    // Listen for AI-initiated call triggers from follow-up service
    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent).detail;
            if (detail?.sessionId === session.id) {
                // Only handle call if this ChatRoom is currently visible
                if (!isChatRoomElementVisible(wrapperRef.current)) return;
                setCallInitiator("character");
                if (detail.type === "voice") setShowVoiceCall(true);
                else if (detail.type === "video") setShowVideoCall(true);
                // Dismiss the global incoming-call bar (if showing)
                window.dispatchEvent(new CustomEvent("incoming-call-dismiss"));
            }
        };
        window.addEventListener("ai-call-trigger", handler);
        return () => window.removeEventListener("ai-call-trigger", handler);
    }, [session.id]);

    // Helper: handle AI accepting/declining user's red packet or transfer
    const buildAssistantActionEditMeta = (rawResponseText: string) => ({
        responseBatchId: createResponseBatchId(),
        rawResponseText,
    });

    const handleAIMediaAction = (actionType: string, charN: string, userN: string) => {
        // Find the target message in current messages (most recent matching user message with pending status)
        const targetMediaType = actionType.includes("payment_request")
            ? "payment_request"
            : actionType.includes("red_packet") ? "red_packet" : "transfer";
        const targetMsg = [...messages].reverse().find(
            m => m.role === "user" && m.mediaType === targetMediaType && m.mediaData?.status === "pending"
        );
        if (!targetMsg) return;

        let newStatus: "opened" | "received" | "declined" | "paid";
        let sysText: string;
        let rawResponseText: string;
        if (actionType === "accept_red_packet") {
            newStatus = "opened";
            const amt = targetMsg.mediaData?.amount;
            const amtStr = amt != null ? `，金额:${amt}元` : "";
            sysText = `${charN}领取了${userN}的红包${amtStr}`;
            rawResponseText = `[${charN}领取了${userN}的红包]`;
        } else if (actionType === "decline_red_packet") {
            newStatus = "declined";
            sysText = `${charN}退回了${userN}的红包`;
            rawResponseText = `[${charN}退回了${userN}的红包]`;
        } else if (actionType === "accept_transfer") {
            newStatus = "received";
            sysText = `${charN}领取了${userN}的转账`;
            rawResponseText = `[${charN}领取了${userN}的转账]`;
        } else if (actionType === "accept_payment_request") {
            newStatus = "paid";
            sysText = `${charN}接受了${userN}的代付请求`;
            rawResponseText = `[${charN}接受了${userN}的代付]`;
            settleShoppingPaymentRequest({
                orderId: targetMsg.mediaData?.shoppingOrderId,
                requestId: targetMsg.mediaData?.paymentRequestId,
                accepted: true,
                payerCharacterId: session.contactId,
                payerCharacterName: charN,
            });
        } else if (actionType === "decline_payment_request") {
            newStatus = "declined";
            sysText = `${charN}拒绝了${userN}的代付请求`;
            rawResponseText = `[${charN}拒绝了${userN}的代付]`;
            settleShoppingPaymentRequest({
                orderId: targetMsg.mediaData?.shoppingOrderId,
                requestId: targetMsg.mediaData?.paymentRequestId,
                accepted: false,
                payerCharacterId: session.contactId,
                payerCharacterName: charN,
            });
        } else {
            newStatus = "declined";
            sysText = `${charN}拒收了${userN}的转账`;
            rawResponseText = `[${charN}拒收了${userN}的转账]`;
        }

        const refundReason = actionType === "decline_red_packet" ? "红包退回" : actionType === "decline_transfer" ? "转账退回" : null;
        const updatedMediaData = {
            ...(refundReason ? refundOutgoingMoneyMessage(targetMsg, refundReason) : targetMsg.mediaData),
            status: newStatus,
            ...(targetMediaType === "payment_request" ? {
                paymentResolvedAt: new Date().toISOString(),
                paymentPayerId: session.contactId,
                paymentPayerName: charN,
            } : {}),
        };
        updateMessageMediaData(targetMsg.id, updatedMediaData);
        setMessages(prev => prev.map(m =>
            m.id === targetMsg.id ? { ...m, mediaData: updatedMediaData } : m
        ));
        // Insert action notification (correct role + mediaType for prompt formatting)
        const sysMsg = pushChatMessage({
            sessionId: session.id,
            role: "assistant",
            content: sysText,
            mediaType: actionType as ChatMessage["mediaType"],
            ...buildAssistantActionEditMeta(rawResponseText),
        });
        setMessages(prev => [...prev, sysMsg]);
    };

    // ── 群聊红包/转账动作处理 ──
    // 获取消息发送人显示名（user→用户名，assistant→角色名）
    const getMsgSender = (m: ChatMessage) =>
        m.role === "user" ? (userIdentity?.name || "你") : (m.senderName || "未知");

    // 红包：按 ownerName 匹配发送人，领取/退回
    // 拼手气红包：随机分配金额（二倍均值法）
    const calcRedPacketShare = (totalAmount: number, claimedAmounts: Record<string, number>, totalRecipients: number): number => {
        const claimedTotal = Object.values(claimedAmounts).reduce((s, v) => s + v, 0);
        const remaining = totalAmount - claimedTotal;
        const claimedCount = Object.keys(claimedAmounts).length;
        const leftCount = totalRecipients - claimedCount;
        if (leftCount <= 1) return Math.round(remaining * 100) / 100; // 最后一个人拿剩余
        const avg = remaining / leftCount;
        const max = avg * 2;
        const share = Math.max(0.01, Math.random() * max);
        return Math.round(Math.min(share, remaining - 0.01 * (leftCount - 1)) * 100) / 100;
    };

    const handleGroupRedPacketAction = (action: "accept" | "decline", claimerName: string, ownerName?: string) => {
        // 从 localStorage 读最新数据，避免 processGroupParts 循环中多人领取时闭包过期
        const freshMessages = loadChatMessages(session.id);
        const targetMsg = [...freshMessages].reverse().find(m => {
            if (m.mediaType !== "red_packet") return false;
            if (m.mediaData?.status !== "pending" && m.mediaData?.status !== "opened") return false;
            // 已被领完的跳过
            if (m.mediaData?.status === "opened") {
                const cnt = m.mediaData?.count || 1;
                if ((m.mediaData?.claimedBy?.length || 0) >= cnt) return false;
            }
            if (!ownerName) return true;
            return getMsgSender(m) === ownerName;
        });
        if (!targetMsg) return;
        // 已领过的不能重复领
        if (targetMsg.mediaData?.claimedBy?.includes(claimerName)) return;
        const owner = ownerName || getMsgSender(targetMsg);
        const ownerDisplay = owner === (userIdentity?.name) ? "你" : owner;
        // 发红包的人自己不能领
        if (claimerName === owner) return;
        const totalRecipients = targetMsg.mediaData?.count || 1;
        // 已领满则拒绝
        if ((targetMsg.mediaData?.claimedBy?.length || 0) >= totalRecipients) return;
        if (action === "accept") {
            const prevAmounts = targetMsg.mediaData?.claimedAmounts || {};
            const share = calcRedPacketShare(targetMsg.mediaData?.amount || 0, prevAmounts, totalRecipients);
            const claimedBy = [...(targetMsg.mediaData?.claimedBy || []), claimerName];
            const claimedAmounts = { ...prevAmounts, [claimerName]: share };
            // 所有人都领完才标记 opened，否则保持 pending 让其他人继续领
            const allClaimed = claimedBy.length >= totalRecipients;
            const newStatus = allClaimed ? "opened" as const : "pending" as const;
            const updatedData = { ...targetMsg.mediaData, status: newStatus, claimedBy, claimedAmounts };
            updateMessageMediaData(targetMsg.id, updatedData);
            setMessages(prev => prev.map(m => m.id === targetMsg.id ? { ...m, mediaData: updatedData } : m));
            const sysMsg = pushChatMessage({
                sessionId: session.id,
                role: "assistant",
                content: `${claimerName}领取了${ownerDisplay}的红包，金额:${share}元`,
                mediaType: "accept_red_packet",
                mediaData: { claimer: claimerName, owner: ownerDisplay },
                senderName: claimerName,
                ...buildAssistantActionEditMeta(`[${claimerName}领取了${ownerDisplay}的红包]`),
            });
            setMessages(prev => [...prev, sysMsg]);
        } else {
            const sysMsg = pushChatMessage({
                sessionId: session.id,
                role: "assistant",
                content: `${claimerName}退回了${ownerDisplay}的红包`,
                mediaType: "decline_red_packet",
                mediaData: { claimer: claimerName, owner: ownerDisplay },
                senderName: claimerName,
                ...buildAssistantActionEditMeta(`[${claimerName}退回了${ownerDisplay}的红包]`),
            });
            setMessages(prev => [...prev, sysMsg]);
        }
    };

    // 转账：按 ownerName 匹配发送人，且验证 claimerName === recipientName
    const handleGroupTransferAction = (action: "accept" | "decline", claimerName: string, ownerName?: string) => {
        const freshMessages = loadChatMessages(session.id);
        const targetMsg = [...freshMessages].reverse().find(m => {
            if (m.mediaType !== "transfer" || m.mediaData?.status !== "pending") return false;
            if (!ownerName) return true;
            const sender = m.mediaData?.senderName || getMsgSender(m);
            return sender === ownerName;
        });
        if (!targetMsg) return;
        // 验证：只有收款人才能接受/拒收
        const recipient = targetMsg.mediaData?.recipientName;
        if (recipient && recipient !== claimerName) return; // 非收款人，操作无效
        const owner = ownerName || targetMsg.mediaData?.senderName || getMsgSender(targetMsg);
        const ownerDisplay = owner === (userIdentity?.name) ? "你" : owner;
        const newStatus = action === "accept" ? "received" as const : "declined" as const;
        const refundData = action === "decline" && targetMsg.role === "user"
            ? refundOutgoingMoneyMessage(targetMsg, "转账退回")
            : targetMsg.mediaData;
        const updatedData = { ...refundData, status: newStatus };
        updateMessageMediaData(targetMsg.id, updatedData);
        setMessages(prev => prev.map(m => m.id === targetMsg.id ? { ...m, mediaData: updatedData } : m));
        const isAccept = action === "accept";
        const sysText = isAccept
            ? `${claimerName}领取了${ownerDisplay}的转账`
            : `${claimerName}退回了${ownerDisplay}的转账`;
        const sysMsg = pushChatMessage({
            sessionId: session.id,
            role: "assistant",
            content: sysText,
            mediaType: isAccept ? "accept_transfer" : "decline_transfer",
            mediaData: { claimer: claimerName, owner: ownerDisplay },
            senderName: claimerName,
            ...buildAssistantActionEditMeta(
                isAccept
                    ? `[${claimerName}领取了${ownerDisplay}的转账]`
                    : `[${claimerName}退回了${ownerDisplay}的转账]`
            ),
        });
        setMessages(prev => [...prev, sysMsg]);
    };

    const handleGroupPaymentRequestAction = (action: "accept" | "decline", claimerName: string, ownerName?: string) => {
        const freshMessages = loadChatMessages(session.id);
        const targetMsg = [...freshMessages].reverse().find(m => {
            if (m.mediaType !== "payment_request" || m.mediaData?.status !== "pending") return false;
            if (!ownerName) return true;
            const sender = m.mediaData?.paymentRequesterName || m.mediaData?.senderName || getMsgSender(m);
            return sender === ownerName;
        });
        if (!targetMsg) return;
        const owner = ownerName || targetMsg.mediaData?.paymentRequesterName || targetMsg.mediaData?.senderName || getMsgSender(targetMsg);
        const ownerDisplay = owner === (userIdentity?.name) ? "你" : owner;
        const isAccept = action === "accept";
        const updatedData = {
            ...targetMsg.mediaData,
            status: isAccept ? "paid" as const : "declined" as const,
            paymentResolvedAt: new Date().toISOString(),
            paymentPayerName: claimerName,
        };
        if (targetMsg.role === "user") {
            settleShoppingPaymentRequest({
                orderId: targetMsg.mediaData?.shoppingOrderId,
                requestId: targetMsg.mediaData?.paymentRequestId,
                accepted: isAccept,
                payerCharacterName: claimerName,
            });
        }
        updateMessageMediaData(targetMsg.id, updatedData);
        setMessages(prev => prev.map(m => m.id === targetMsg.id ? { ...m, mediaData: updatedData } : m));
        const sysText = isAccept
            ? `${claimerName}接受了${ownerDisplay}的代付请求`
            : `${claimerName}拒绝了${ownerDisplay}的代付请求`;
        const sysMsg = pushChatMessage({
            sessionId: session.id,
            role: "assistant",
            content: sysText,
            mediaType: isAccept ? "accept_payment_request" : "decline_payment_request",
            mediaData: { claimer: claimerName, owner: ownerDisplay },
            senderName: claimerName,
            ...buildAssistantActionEditMeta(
                isAccept
                    ? `[${claimerName}接受了${ownerDisplay}的代付]`
                    : `[${claimerName}拒绝了${ownerDisplay}的代付]`
            ),
        });
        setMessages(prev => [...prev, sysMsg]);
    };

    // Group admin action from AI output: validate permission + apply.
    // Returns display fields, or null when the tag must be silently dropped.
    const applyAIGroupAdminAction = (actorCharacterId: string, data: ChatMessage["mediaData"]) => {
        if (!session.isGroup || !data?.adminAction) return null;
        const action = data.adminAction as GroupAdminAction;
        const userN = userIdentity?.name || "用户";
        const actorKey = resolveGroupMemberKeyByName(session, data.adminActorName || "", userN);
        // 执行人必须是输出该标签的角色本人
        if (!actorKey || actorKey !== actorCharacterId) return null;
        const targetKey = resolveGroupMemberKeyByName(session, data.adminTargetName || "", userN, { includeOutsiders: action === "invite" });
        if (!targetKey) return null;
        if (!canGroupAdminAct(session, actorKey, action, targetKey)) return null;
        applyGroupAdminAction(session, action, actorKey, targetKey, data.adminMuteMinutes);
        const actorDisplay = getGroupMemberDisplayName(actorKey, userN);
        const targetDisplay = getGroupMemberDisplayName(targetKey, userN);
        return {
            content: buildGroupAdminNoticeText(action, actorDisplay, targetDisplay, data.adminMuteMinutes),
            mediaData: {
                adminAction: action,
                adminActorName: actorDisplay,
                adminTargetName: targetDisplay,
                ...(action === "mute" ? { adminMuteMinutes: data.adminMuteMinutes || 10 } : {}),
            } as ChatMessage["mediaData"],
            senderName: actorDisplay,
        };
    };

    // Helper: process group chat AI response parts with media filtering
    const processGroupParts = async (
        results: { characterId: string; characterName: string; responseText: string }[],
        msgsSetter: typeof setMessages,
        guard?: GenerationRunGuard,
        roundReasoning?: string,
        // 流式生成已让用户看着内容长出来了：落库改为立即放出，跳过 800ms 模拟打字节奏，
        // 否则预览流完一遍后消息又逐条「重播」一遍，观感像两次流式
        revealOptions?: { instantReveal?: boolean },
    ) => {
        throwIfGenerationStopped(guard);
        const responseRoundId = createResponseRoundId();
        const editableResponseText = buildEditableGroupRoundText(results);
        // 群聊一轮回复只有一份思维链，挂到本轮第一条落库消息上
        let reasoningAttached = !roundReasoning;
        const takeRoundReasoning = (): string | undefined => {
            if (reasoningAttached) return undefined;
            reasoningAttached = true;
            return roundReasoning;
        };
        const imageReplacementTasks: Promise<unknown>[] = [];
        const currentStateByCharacter = new Map<string, StateValue[]>();
        const getCurrentStateForCharacter = (characterId: string): StateValue[] => {
            const cached = currentStateByCharacter.get(characterId);
            if (cached) return cached;
            const latest = getLatestCharacterStateValues(characterId);
            currentStateByCharacter.set(characterId, latest);
            return latest;
        };
        let isFirst = true;
        for (const r of results) {
            throwIfGenerationStopped(guard);
            // 被踢出或禁言中的角色本轮不再发声
            if (!(session.participantIds || []).includes(r.characterId)) continue;
            if (isGroupMuted(session, r.characterId)) continue;
            const responseBatchId = createResponseBatchId();
            const groupResponseText = applyListeningRoomReply(r.responseText, session.id, r.characterId, responseBatchId);
            // 群聊：按实际发言成员各自结算情绪。
            const lastGroupUserMessage = [...messages].reverse().find(item => item.role === "user");
            noteEmotionReply({
                scopeId: session.id,
                characterId: r.characterId,
                userText: typeof lastGroupUserMessage?.content === "string" ? lastGroupUserMessage.content : "",
                assistantText: groupResponseText,
                messageId: lastGroupUserMessage?.id,
            });
            // 关系更新：按角色全局结算，群聊里的互动同样计入。
            noteRelationshipReply({
                characterId: r.characterId,
                userText: typeof lastGroupUserMessage?.content === "string" ? lastGroupUserMessage.content : "",
                assistantText: groupResponseText,
            });
            const { parts: rawParts, stateValues, freshStateValues, statusPanel, innerMonologue } = parseAIResponse(groupResponseText, getCurrentStateForCharacter(r.characterId));
            const parts = stripInvalidStickerParts(rawParts, r.characterId);
            let attachedState = false;
            let savedAnyPart = false;
            for (const part of parts) {
                throwIfGenerationStopped(guard);
                // Filter action types
                if (part.mediaType === "voice_call" || part.mediaType === "video_call") {
                    if (session.isSpectator) continue; // 围观群不能把用户卷进群通话
                    const callType = part.mediaType === "voice_call" ? "voice" : "video";
                    const isHidden = !mountedRef.current || !isChatRoomElementVisible(wrapperRef.current);
                    if (isHidden) {
                        window.dispatchEvent(new CustomEvent("ai-call-trigger", {
                            detail: { sessionId: session.id, type: callType, characterName: r.characterName },
                        }));
                    } else {
                        setCallInitiator("character");
                        setCallInitiatorName(r.characterName);
                        if (callType === "voice") setShowVoiceCall(true);
                        else setShowVideoCall(true);
                    }
                    continue;
                }
                if (part.mediaType === "accept_red_packet") {
                    throwIfGenerationStopped(guard);
                    const claimer = part.mediaData?.claimer || r.characterName;
                    const owner = part.mediaData?.owner;
                    handleGroupRedPacketAction("accept", claimer, owner);
                    continue;
                }
                if (part.mediaType === "decline_red_packet") {
                    throwIfGenerationStopped(guard);
                    const claimer = part.mediaData?.claimer || r.characterName;
                    const owner = part.mediaData?.owner;
                    handleGroupRedPacketAction("decline", claimer, owner);
                    continue;
                }
                if (part.mediaType === "accept_transfer") {
                    throwIfGenerationStopped(guard);
                    const claimer = part.mediaData?.claimer || r.characterName;
                    const owner = part.mediaData?.owner;
                    handleGroupTransferAction("accept", claimer, owner);
                    continue;
                }
                if (part.mediaType === "decline_transfer") {
                    throwIfGenerationStopped(guard);
                    const claimer = part.mediaData?.claimer || r.characterName;
                    const owner = part.mediaData?.owner;
                    handleGroupTransferAction("decline", claimer, owner);
                    continue;
                }
                if (part.mediaType === "accept_payment_request") {
                    throwIfGenerationStopped(guard);
                    const claimer = part.mediaData?.claimer || r.characterName;
                    const owner = part.mediaData?.owner;
                    handleGroupPaymentRequestAction("accept", claimer, owner);
                    continue;
                }
                if (part.mediaType === "decline_payment_request") {
                    throwIfGenerationStopped(guard);
                    const claimer = part.mediaData?.claimer || r.characterName;
                    const owner = part.mediaData?.owner;
                    handleGroupPaymentRequestAction("decline", claimer, owner);
                    continue;
                }
                if (part.mediaType === "group_admin_notice") {
                    if (!isFirst && !revealOptions?.instantReveal) await abortableDelay(800, guard?.signal);
                    throwIfGenerationStopped(guard);
                    const applied = applyAIGroupAdminAction(r.characterId, part.mediaData);
                    if (!applied) continue; // 无权限/名字不合法：整个标签静默丢弃
                    isFirst = false;
                    // 带上段落自己的 batch 元数据（与拍一拍同款）：
                    // 投影层按 batch 连续排布，缺了会被后续气泡挤到整段末尾
                    const msg = pushChatMessage({
                        sessionId: session.id, role: "assistant",
                        content: applied.content,
                        mediaType: "group_admin_notice",
                        mediaData: applied.mediaData,
                        responseBatchId,
                        rawResponseText: r.responseText,
                        responseRoundId,
                        editableResponseText,
                        // 系统小字样式不显示面板，不在这里挂载（见 canCarryFoldedPanel）
                        senderCharacterId: r.characterId,
                        senderName: applied.senderName,
                    });
                    savedAnyPart = true;
                    msgsSetter(prev => [...prev, msg]);
                    continue;
                }
                // Poke: keep it as a poke media message so UI renders it as a system notice.
                if (part.mediaType === "poke") {
                    const pokeSender = (part.mediaData?.pokeSender === "我" ? r.characterName : part.mediaData?.pokeSender) || r.characterName;
                    const pokeTarget = part.mediaData?.pokeTarget || "某人";
                    if (!isFirst && !revealOptions?.instantReveal) await abortableDelay(800, guard?.signal);
                    throwIfGenerationStopped(guard);
                    isFirst = false;
                    const msg = pushChatMessage({
                        sessionId: session.id, role: "assistant",
                        content: `${pokeSender} 拍了拍 ${pokeTarget}`,
                        mediaType: "poke",
                        mediaData: { pokeSender, pokeTarget },
                        responseBatchId,
                        rawResponseText: r.responseText,
                        responseRoundId,
                        editableResponseText,
                        // 系统小字样式不显示面板，不在这里挂载（见 canCarryFoldedPanel）
                        senderCharacterId: r.characterId,
                        senderName: pokeSender,
                    });
                    savedAnyPart = true;
                    msgsSetter(prev => [...prev, msg]);
                    dispatchChatMessageNotice({
                        sessionId: session.id,
                        senderName: session.groupName || "群聊",
                        body: `${pokeSender}: ${msg.content}`.slice(0, 80),
                        isGroup: true,
                    });
                    continue;
                }
                if (!isFirst && !revealOptions?.instantReveal) await abortableDelay(800, guard?.signal);
                throwIfGenerationStopped(guard);
                isFirst = false;
                const attachHere = !attachedState && canCarryFoldedPanel(part);
                const draft = buildAssistantMessageDraft(part, {
                    sessionId: session.id,
                    role: "assistant",
                    content: part.content,
                    mediaType: part.mediaType,
                    mediaData: part.mediaData,
                    responseBatchId,
                    rawResponseText: r.responseText,
                    responseRoundId,
                    editableResponseText,
                    statusPanel: attachHere && statusPanel ? statusPanel : undefined,
                    statusRegionMode: customStatusActive && attachHere && statusPanel ? "custom" as const : undefined,
                    innerMonologue: attachHere && innerMonologue ? innerMonologue : undefined,
                    reasoningText: takeRoundReasoning(),
                    stateValues: attachHere && stateValues.length > 0 ? stateValues : undefined,
                    freshStateValues: attachHere ? freshStateValues : undefined,
                    senderCharacterId: r.characterId,
                    senderName: r.characterName,
                }, guard);
                throwIfGenerationStopped(guard);
                const msg = pushChatMessage(draft);
                imageReplacementTasks.push(scheduleGeneratedImageReplacement(msg, r.characterId, guard));
                if (attachHere) attachedState = true;
                savedAnyPart = true;
                msgsSetter(prev => [...prev, msg]);
                const body = msg.content.trim()
                    || (msg.mediaType === "media_file" && msg.mediaData?.fileType === "image" && msg.mediaData?.label
                        ? `发了一张照片: ${msg.mediaData.label}`
                        : (msg.mediaType ? "发来一条消息" : ""));
                dispatchChatMessageNotice({
                    sessionId: session.id,
                    senderName: session.groupName || "群聊",
                    body: `${r.characterName}: ${body}`.slice(0, 80),
                    isGroup: true,
                });
            }
            // 面板没落到任何正常气泡上（纯静默，或整段只有拍一拍/群管理通知）→ 补空消息驮面板
            if (!attachedState && (statusPanel || innerMonologue || stateValues.length > 0)) {
                throwIfGenerationStopped(guard);
                const msg = pushChatMessage({
                    sessionId: session.id,
                    role: "assistant",
                    content: "",
                    responseBatchId,
                    rawResponseText: r.responseText,
                    responseRoundId,
                    editableResponseText,
                    statusPanel,
                    statusRegionMode: customStatusActive && statusPanel ? "custom" as const : undefined,
                    innerMonologue,
                    reasoningText: takeRoundReasoning(),
                    stateValues: stateValues.length > 0 ? stateValues : undefined,
                    freshStateValues,
                    senderCharacterId: r.characterId,
                    senderName: r.characterName,
                });
                msgsSetter(prev => [...prev, msg]);
            }
            if (stateValues.length > 0) {
                currentStateByCharacter.set(r.characterId, stateValues);
            }
        }
        if (imageReplacementTasks.length > 0) {
            await Promise.allSettled(imageReplacementTasks);
            throwIfGenerationStopped(guard);
        }
    };

    // AI auto-play: search & play a song by title/artist when AI recommends music
    const autoPlayMusic = async (title: string, charName: string, artist?: string) => {
        const musicBridge = getMusicControlBridge();
        if (!musicBridge) { console.warn("[AutoPlay] MusicPlayer not available"); return; }
        try {
            const found = await findPlayableMatch(title, artist);
            if (!found) {
                const playMsg = pushChatMessage({ sessionId: session.id, role: "system", content: `${charName}播放了「${title}」`, mediaType: "music_notify" });
                const failMsg = pushChatMessage({ sessionId: session.id, role: "system", content: "没有找到这个音乐哦~", mediaType: "music_not_found", mediaData: { musicTitle: title } });
                setMessages(prev => [...prev, playMsg, failMsg]);
                return;
            }

            let playedTitle = title;
            const { result: match, playUrl } = found;
            if (match.source === "local" && match.localTrack) {
                await musicBridge.playTrack(match.localTrack);
                playedTitle = match.localTrack.title;
            } else if (match.source === "netease" && match.neteaseResult && playUrl) {
                const r = match.neteaseResult;
                const detail = await getNeteaseSongDetail(r.id);
                const lyrics = await getNeteaseLyrics(r.id);
                playedTitle = detail?.name || r.name;
                await musicBridge.playTrack({
                    id: `netease_${r.id}`,
                    title: playedTitle,
                    artist: detail?.artists || r.artists,
                    duration: r.duration / 1000,
                    coverUrl: detail?.coverUrl,
                    lyrics,
                    liked: false,
                    addedAt: new Date().toISOString(),
                });
            }
            const okMsg = pushChatMessage({ sessionId: session.id, role: "system", content: `${charName}播放了「${playedTitle}」`, mediaType: "music_notify" });
            setMessages(prev => [...prev, okMsg]);
        } catch (err) {
            console.warn("[AutoPlay] Failed:", err);
            const playMsg = pushChatMessage({ sessionId: session.id, role: "system", content: `${charName}播放了「${title}」`, mediaType: "music_notify" });
            const failMsg = pushChatMessage({ sessionId: session.id, role: "system", content: "没有找到这个音乐哦~" });
            setMessages(prev => [...prev, playMsg, failMsg]);
        }
    };

    // ── Toast helper ──
    const clearChatToast = () => {
        clearTimeout(chatToastTimer.current);
        setChatToast(null);
    };

    const showChatToast = (text: string, duration = 2000) => {
        clearTimeout(chatToastTimer.current);
        setChatToast(text);
        if (duration > 0) {
            chatToastTimer.current = setTimeout(() => setChatToast(null), duration);
        }
    };

    const showPersistentChatToast = (text: string) => {
        clearTimeout(chatToastTimer.current);
        setChatToast(text);
    };

    const clearStuckGeneration = () => {
        const cancelledRun = cancelGenerationRun(session.id);
        cancelBackgroundGeneration(session.id);
        cancelBailoutKey(`reply:${session.id}`);
        if (cancelledRun?.pendingNativeToolCalls.length) {
            for (const call of cancelledRun.pendingNativeToolCalls) {
                pushChatMessage({
                    sessionId: session.id,
                    role: "tool",
                    content: "本次动作已被用户取消。",
                    mediaType: "tool_result",
                    nativeToolResult: {
                        toolCallId: call.id,
                        name: call.name,
                        content: "本次动作已被用户取消。",
                    },
                });
            }
        }
        isGeneratingRef.current = false;
        setIsGenerating(false);
        clearGenerationLock(session.id);
        setPendingGenerate(true);
        syncMessagesFromStorage();
        showChatToast("已停止本轮生成");
    };

    const clearOfflineGeneration = () => {
        const cancelled = cancelOfflineGenerationRun(session.id);
        if (!cancelled && !isOfflineGenerating) return;
        const pendingText = offlineGenerationInputRef.current || pendingOfflineUserText;
        offlineTextInputRef.current?.restoreIfEmpty(pendingText);
        if (pendingText.trim()) setOfflineDraftRestore({ text: pendingText, nonce: Date.now() });
        setPendingOfflineUserText("");
        offlineGenerationInputRef.current = "";
        setIsOfflineGenerating(false);
        showChatToast("已停止线下生成");
    };

    const stripEditableToolTags = (text: string) => text
        .replace(/\[[^\]]*?(?:获取指令|获取工具)[:：][^\]]*\]/g, "")
        .replace(/\[[^\]]*?(?:执行动作|工具调用)[:：][^\]]*?[（(][\s\S]*?[)）]\]/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();

    const cleanEditableAssistantText = (text: string) => {
        const { cleanText } = parseActionTags(text);
        return stripEditableToolTags(cleanText);
    };

    const hasKnownGroupSenderPrefix = (text: string) => {
        return groupCharacters.some((groupCharacter) => {
            const escapedName = groupCharacter.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            return new RegExp(`^\\[${escapedName}\\]:\\s*`, "m").test(text);
        });
    };

    const buildAssistantMessageDraft = (
        part: ParsedMessagePart,
        draft: AssistantMessageDraft,
        guard?: GenerationRunGuard,
    ): AssistantMessageDraft => {
        if (draft.mediaType === "tool_notice" || part.mediaType !== "image") return draft;

        const description = part.mediaData?.label?.trim();
        if (!description) return draft;

        throwIfGenerationStopped(guard);
        return {
            ...draft,
            mediaType: "image",
            mediaData: createPendingChatGeneratedImageData(part.mediaData, description),
        };
    };

    const scheduleGeneratedImageReplacement = (
        message: ChatMessage,
        characterId?: string,
        guard?: GenerationRunGuard,
    ): Promise<ChatMessage | null> => {
        if (!isPendingChatGeneratedImageMessage(message)) return Promise.resolve(null);
        return generateAndApplyChatGeneratedImage(message, characterId || session.contactId, { signal: guard?.signal })
            .catch(error => {
                if (!isAbortLikeError(error)) {
                    console.warn("[ImageGeneration] Failed to generate chat image:", error);
                    const reason = error instanceof Error ? error.message : String(error);
                    setImageGenerationFailure(prev => prev ?? reason);
                }
                return null;
            });
    };

    // ── Music Card Click-to-Play ──
    /** 卡片可能带着分享时的曲目（含 ASMR 在线直链），优先直接播它；没有才回退按标题搜索 */
    const handleMusicCardPlay = async (title: string, artist?: string, track?: import("@/lib/music-storage").MusicTrack) => {
        const musicBridge = getMusicControlBridge();
        if (!musicBridge) { showChatToast("音乐播放器未就绪"); return; }
        showPersistentChatToast("加载音乐中...");
        if (track) {
            try {
                await musicBridge.playTrack(track);
                clearChatToast();
                return;
            } catch {
                // 直链过期或音源不可用时，退回按标题搜索
            }
        }
        try {
            const found = await findPlayableMatch(title, artist);
            if (!found) {
                showChatToast("没有找到该音乐哦~");
                return;
            }
            const { result: match, playUrl } = found;
            if (match.source === "local" && match.localTrack) {
                await musicBridge.playTrack(match.localTrack);
            } else if (match.source === "netease" && match.neteaseResult && playUrl) {
                const r = match.neteaseResult;
                const detail = await getNeteaseSongDetail(r.id);
                const lyrics = await getNeteaseLyrics(r.id);
                await musicBridge.playTrack({
                    id: `netease_${r.id}`,
                    title: detail?.name || r.name,
                    artist: detail?.artists || r.artists,
                    duration: r.duration / 1000,
                    coverUrl: detail?.coverUrl,
                    lyrics,
                    liked: false,
                    addedAt: new Date().toISOString(),
                });
            }
            clearChatToast();
        } catch {
            showChatToast("没有找到该音乐哦~");
        }
    };

    const launchForcedOfflineStory = async (description: string, source:string, kind:"proactive"|"arrival"="proactive") => {
        const latestSession=loadChatSessions().find(item=>item.id===session.id)??session;
        if (inspection || session.isGroup || forcedStoryLaunchingRef.current || !resolveStoryAutomation(latestSession)[kind]) return;
        const scope=reverseScope();
        if((session.chatAccountId??null)!==scope.chatAccountId)return;
        try {
            if(!(await claimStoryEpisode(session.id,source)))return;
            forcedStoryLaunchingRef.current = true;
            setForcedStoryTransition(true);
            storyTransitionTimer.current=setTimeout(()=>{
                storyTransitionTimer.current=undefined;
                void (async()=>{
                    try {
                        if(reverseScope().key!==scope.key)throw new Error("当前身份已切换，已取消自动进入剧情。");
                        await hydrateStoryStorage();
                        if(!forcedStoryLaunchingRef.current)return;
                        const characterId=session.contactId,characterName=character?.name||"角色";
                        const mainSession=loadStorySessionsForOwner("single",characterId).find(item=>(item.branchId||"main")==="main")||createOrGetStorySession(characterId,{ownerType:"single",ownerId:characterId,branchId:"main"});
                        const now=new Date(),branchId=`automatic_${session.id}_${source}`;
                        const storySession=loadStorySessionsForOwner("single",characterId).find(item=>item.branchId===branchId)||createOrGetStorySession(characterId,{ownerType:"single",ownerId:characterId,participantIds:[characterId],branchId,branchName:`线下见面 · ${now.toLocaleString("zh-CN")}`,inheritRecentMemory:true,independentStory:false,baseSession:mainSession});
                        const context=loadChatMessages(session.id).filter(m=>["user","assistant"].includes(m.role)&&!m.isRetracted).slice(-20).map(m=>`${m.role==="user"?scope.userName:characterName}：${m.content.slice(0,1500)}`).join("\n");
                        const requestedAt=now.toISOString(),launchPrompt=`从刚才私聊自然承接本次线下见面，不重新开场。当前用户：${scope.userName}。${kind==="arrival"?"双方已确认见面":"角色主动开启现场互动"}。场景：${description}。不得替用户决定言行或反应。最近私聊：\n${context}`;
                        updateStorySession(storySession.id,{autoStartPrompt:launchPrompt,autoStartRequestedAt:requestedAt,facingIdentity:userIdentity});
                        saveStoryLaunchTarget({...storySession,autoStartPrompt:launchPrompt,autoStartRequestedAt:requestedAt,facingIdentity:userIdentity});
                        window.dispatchEvent(new CustomEvent("open-app",{detail:{appId:"story"}}));
                    } catch(error) {
                        await releaseStoryEpisode(session.id,source);showChatToast(error instanceof Error?error.message:"进入剧情失败，可稍后重试");
                    } finally {forcedStoryLaunchingRef.current=false;setForcedStoryTransition(false);}
                })();
            },1800);
        } catch(error){showChatToast(error instanceof Error?error.message:"自动进入设置读取失败");}
    };
    const processChatAutomation = async (actions:ReturnType<typeof extractChatAutomation>,source:string) => {
        if(inspection||session.isGroup||offlineMode)return;
        try {
            const latestSession=loadChatSessions().find(item=>item.id===session.id)??session;
            await rearmStoryAfterDeparture(session.id);
            const storyOptions=resolveStoryAutomation(latestSession);
            const arrival=storyOptions.arrival?confirmedArrival(session.id):undefined;
            const story=actions.story&&storyOptions[actions.story.kind]?actions.story:arrival?{kind:"arrival" as const,description:arrival}:undefined;
            const reverseIntent=actions.reverse??inferReverseIntent(session.id,actions.text);
            if(reverseIntent&&!reversePhoneBusy(reverseScope())){
                const record=await createDialogueReverse(latestSession,source,reverseIntent);
                if(record){if(story)pendingStoryRef.current={...story,source};setReversePhone({resumeId:record.id,autoContinue:true});return;}
            }
            if(story&&!reversePhone&&!reverseInvitation&&!reversePhoneBusy(reverseScope()))await launchForcedOfflineStory(story.description,source,story.kind);
        }catch(error){showChatToast(error instanceof Error?error.message:"自动操作未能启动，已保留聊天记录");}
    };
    const closeReversePhone = () => {
        const record=reversePhone?.resumeId?loadReverseSession(reversePhone.resumeId, false):undefined;
        setReversePhone(null);
        const pending=pendingStoryRef.current;pendingStoryRef.current=undefined;
        if(pending&&record?.status==="completed")void launchForcedOfflineStory(pending.description,pending.source,pending.kind);
    };

    // Helper: Split AI response by \n\n into multiple messages (online chat mode)
    // Uses shared parseAIResponse for rich-media support.
    // Returns { hasVisible, stateValues, hasDecline } — hasVisible is false if the AI chose [静默].
    const splitAndSaveAIMessages = async (
        aiResponseText: string,
        options?: {
            responseBatchId?: string;
            rawResponseText?: string;
            reasoningText?: string;
            /** 流式生成场景：用户已看过内容逐段长出，落库立即放出、跳过模拟打字节奏 */
            instantReveal?: boolean;
        } & GenerationRunGuard,
    ): Promise<{ hasVisible: boolean; stateValues: StateValue[]; triggerCall?: "voice" | "video"; hasDecline?: boolean }> => {
        throwIfGenerationStopped(options);
        const responseBatchId = options?.responseBatchId || createResponseBatchId();
        const automaticActions=extractChatAutomation(aiResponseText);
        aiResponseText=automaticActions.text;
        aiResponseText = applyListeningRoomReply(aiResponseText, session.id, session.contactId, responseBatchId);
        const rawResponseText=options?.rawResponseText?extractChatAutomation(options.rawResponseText).text:aiResponseText;
        const previousState = session.isGroup
            ? getLatestStateValues(session.id)
            : getLatestCharacterStateValues(session.contactId);

        // 情绪系统：先取走正文外的 [情绪:…] 标签做即时校准，再把这一轮排进异步判定队列。
        if (!session.isGroup) {
            const lastUserMessage = [...messages].reverse().find(item => item.role === "user");
            noteEmotionReply({
                scopeId: SOLO_EMOTION_SCOPE,
                characterId: session.contactId,
                userText: typeof lastUserMessage?.content === "string" ? lastUserMessage.content : "",
                assistantText: aiResponseText,
                messageId: lastUserMessage?.id,
            });
            // 关系更新（自动）：这一轮互动轻推好感/信任/亲密/张力，阶段变了会自动重写关系化人设。
            noteRelationshipReply({
                characterId: session.contactId,
                userText: typeof lastUserMessage?.content === "string" ? lastUserMessage.content : "",
                assistantText: aiResponseText,
            });
        }

        const { parts: rawParts, stateValues, freshStateValues, statusPanel, innerMonologue, characterRemarkForUser } = parseAIResponse(aiResponseText, previousState);
        if (!session.isGroup && characterRemarkForUser) {
            const normalizedRemark = characterRemarkForUser.replace(/[\r\n]/g, " ").trim().slice(0, 20);
            if (normalizedRemark) {
                const updatedAt = new Date().toISOString();
                const sessions = loadChatSessions();
                const index = sessions.findIndex(item => item.id === session.id);
                if (index >= 0) {
                    sessions[index] = {
                        ...sessions[index],
                        characterRemarkForUser: normalizedRemark,
                        characterRemarkForUserUpdatedAt: updatedAt,
                    };
                    saveChatSessions(sessions);
                }
                Object.assign(session, {
                    characterRemarkForUser: normalizedRemark,
                    characterRemarkForUserUpdatedAt: updatedAt,
                });
                window.dispatchEvent(new CustomEvent("chat-character-remark-updated", {
                    detail: { sessionId: session.id, remark: normalizedRemark, updatedAt },
                }));
            }
        }
        const parts = stripInvalidStickerParts(rawParts);
        throwIfGenerationStopped(options);

        // Detect call triggers and AI media actions, filter them out
        let triggerCall: "voice" | "video" | undefined;
        let hasDecline = false;
        const charN = character?.name || "对方";
        const userN = userIdentity?.name || "你";
        const filteredParts: typeof parts = [];
        const afterPublishEffects: Array<((message: ChatMessage) => void) | undefined> = [];
        const pushFilteredPart = (part: (typeof parts)[number], afterPublish?: (message: ChatMessage) => void) => {
            filteredParts.push(part);
            afterPublishEffects.push(afterPublish);
        };
        for (const p of parts) {
            throwIfGenerationStopped(options);
            if (p.mediaType === "voice_call") { triggerCall = "voice"; continue; }
            if (p.mediaType === "video_call") { triggerCall = "video"; continue; }
            if (p.mediaType === "meeting_invite") {
                // 仅允许私聊角色发起；把角色快照写进卡片，避免角色改名后旧邀请失去归属。
                if (session.isGroup) continue;
                pushFilteredPart({
                    ...p,
                    content: p.content || `${charN}发出了线下见面邀请`,
                    mediaData: {
                        ...p.mediaData,
                        meetingInviteStatus: "pending",
                        meetingInviteCharacterId: session.contactId,
                        meetingInviteCharacterName: charN,
                    },
                });
                continue;
            }
            if (p.mediaType === "accept_red_packet" || p.mediaType === "decline_red_packet"
                || p.mediaType === "accept_transfer" || p.mediaType === "decline_transfer"
                || p.mediaType === "accept_payment_request" || p.mediaType === "decline_payment_request") {
                if (p.mediaType === "decline_red_packet" || p.mediaType === "decline_transfer" || p.mediaType === "decline_payment_request") {
                    hasDecline = true;
                }
                throwIfGenerationStopped(options);
                handleAIMediaAction(p.mediaType, charN, userN);
                continue;
            }
            // Music: convert to plain text [音乐:xxx] (stays in history for AI), auto-play
            if (p.mediaType === "music") {
                const mTitle = p.mediaData?.musicTitle || p.mediaData?.label;
                if (mTitle) {
                    pushFilteredPart(
                        { content: `[音乐:${mTitle}]` },
                        () => autoPlayMusic(mTitle, charN, p.mediaData?.musicArtist || undefined),
                    );
                    continue;
                }
            }
            // Poke: keep mediaType so UI renders it as a system notice, while preserving response order.
            if (p.mediaType === "poke") {
                const pokeSender = (p.mediaData?.pokeSender === "我" ? charN : p.mediaData?.pokeSender) || charN;
                const pokeTarget = p.mediaData?.pokeTarget || userN;
                pushFilteredPart({
                    content: `${pokeSender} 拍了拍 ${pokeTarget}`,
                    mediaType: "poke",
                    mediaData: { pokeSender, pokeTarget },
                });
                continue;
            }
            pushFilteredPart(p);
        }

        if (filteredParts.length === 0) {
            // Silence: only status panel / inner monologue / reasoning, no visible chat text
            if (statusPanel || innerMonologue || options?.reasoningText) {
                throwIfGenerationStopped(options);
                const aiMsg = pushChatMessage({
                    sessionId: session.id,
                    role: "assistant",
                    content: "",
                    responseBatchId,
                    rawResponseText,
                    statusPanel,
                    statusRegionMode: customStatusActive && statusPanel ? "custom" as const : undefined,
                    innerMonologue,
                    reasoningText: options?.reasoningText,
                    stateValues: stateValues.length > 0 ? stateValues : undefined,
                    freshStateValues,
                });
                setMessages(prev => [...prev, aiMsg]);
            }
            void processChatAutomation(automaticActions,responseBatchId);
            return { hasVisible: false, stateValues, triggerCall, hasDecline };
        }

        // Build rich-media drafts first, then publish them in the same order as the UI display.
        const messageDrafts: Array<{ draft: AssistantMessageDraft; afterPublish?: (message: ChatMessage) => Promise<unknown> | void }> = [];
        const imageReplacementTasks: Promise<unknown>[] = [];
        // 面板挂到第一条能显示它的消息上；全是拍一拍等系统样式时补空消息驮面板
        let metaIdx = filteredParts.findIndex(canCarryFoldedPanel);
        if (metaIdx === -1 && (statusPanel || innerMonologue || stateValues.length > 0)) {
            pushFilteredPart({ content: "" });
            metaIdx = filteredParts.length - 1;
        }
        for (let idx = 0; idx < filteredParts.length; idx += 1) {
            throwIfGenerationStopped(options);
            const part = filteredParts[idx];
            const mediaType = part.mediaType;
            const draft = buildAssistantMessageDraft(part, {
                sessionId: session.id,
                role: "assistant",
                content: part.content,
                mediaType,
                mediaData: part.mediaData,
                responseBatchId,
                rawResponseText,
                statusPanel: idx === metaIdx && statusPanel ? statusPanel : undefined,
                statusRegionMode: customStatusActive && idx === metaIdx && statusPanel ? "custom" as const : undefined,
                innerMonologue: idx === metaIdx && innerMonologue ? innerMonologue : undefined,
                reasoningText: idx === metaIdx ? options?.reasoningText : undefined,
                stateValues: idx === metaIdx && stateValues.length > 0 ? stateValues : undefined,
                freshStateValues: idx === metaIdx ? freshStateValues : undefined,
            }, options);
            throwIfGenerationStopped(options);
            messageDrafts.push({
                draft,
                afterPublish: isPendingChatGeneratedImageMessage(draft)
                    ? (message) => scheduleGeneratedImageReplacement(message, session.contactId, options)
                    : afterPublishEffects[idx],
            });
        }

        const mediaLabels: Record<string, string> = {
            red_packet: "发了一个红包",
            transfer: "发了一笔转账",
            payment_request: "发起了代付请求",
            sticker: "发了一个表情",
            image: "发了一张照片",
            location: "分享了位置",
            audio: "发了一条语音",
            music_share: "分享了音乐",
            xiaohongshu_note_share: "分享了一条小红书帖子",
            app_card: "分享了一张应用卡片",
            quote: "引用回复",
        };
        const getNoticeBody = (m: ChatMessage): string => {
            const text = m.content.trim();
            if (text) return text;
            if (!m.mediaType) return "";
            if (m.mediaType === "sticker") return `发了一个表情 ${m.mediaData?.label || ""}`.trim();
            if (m.mediaType === "image") return m.mediaData?.label ? `发了一张照片: ${m.mediaData.label}` : "发了一张照片";
            if (m.mediaType === "media_file" && m.mediaData?.fileType === "image") {
                return m.mediaData?.label ? `发了一张照片: ${m.mediaData.label}` : "发了一张照片";
            }
            if (m.mediaType === "location") return `分享了位置: ${m.mediaData?.label || ""}`.trim();
            if (m.mediaType === "audio") return `发了一条语音: ${m.mediaData?.label || ""}`.trim();
            if (m.mediaType === "music_share") return `分享了音乐: ${m.mediaData?.musicTitle || ""}`.trim();
            if (m.mediaType === "xiaohongshu_note_share") return `分享了一条小红书帖子: ${m.mediaData?.xiaohongshuTitle || ""}`.trim();
            if (m.mediaType === "app_card") return `分享了${m.mediaData?.appName || "APP"}卡片: ${m.mediaData?.appCardTitle || m.mediaData?.appCardSummary || ""}`.trim();
            if (m.mediaType === "quote") return `引用回复: ${m.mediaData?.quotePreview || ""}`.trim();
            if (m.mediaType === "payment_request") return `发起了代付请求: ${m.mediaData?.paymentRequestAmountLabel || m.mediaData?.amount || ""}`.trim();
            return mediaLabels[m.mediaType] || "";
        };
        const dispatchVisibleNotice = (m: ChatMessage): void => {
            const body = getNoticeBody(m);
            if (!body) return;
            dispatchChatMessageNotice({
                sessionId: session.id,
                senderName: charN,
                avatar: effectiveCharacterAvatar || null,
                body: body.slice(0, 80),
            });
        };

        const publishVisibleMessage = (entry: { draft: AssistantMessageDraft; afterPublish?: (message: ChatMessage) => void }): ChatMessage => {
            throwIfGenerationStopped(options);
            const msg = pushChatMessage(entry.draft);
            setMessages(prev => [...prev, msg]);
            dispatchVisibleNotice(msg);
            const body = getNoticeBody(msg);
            if (body) {
                sendBrowserNotification(charN, { body: body.slice(0, 60), icon: effectiveCharacterAvatar || undefined });
            }
            const afterPublishResult = entry.afterPublish?.(msg);
            if (afterPublishResult) imageReplacementTasks.push(Promise.resolve(afterPublishResult));
            return msg;
        };

        // Display messages one by one with staggered delays; update preview and notice with the same rhythm.
        // 流式预览已经按段展示过一遍时（instantReveal）直接全部放出，避免二次「重播」。
        if (messageDrafts.length <= 1 || options?.instantReveal) {
            messageDrafts.forEach(publishVisibleMessage);
        } else {
            publishVisibleMessage(messageDrafts[0]);
            for (let i = 1; i < messageDrafts.length; i++) {
                await abortableDelay(800, options?.signal);
                throwIfGenerationStopped(options);
                publishVisibleMessage(messageDrafts[i]);
            }
        }
        if (imageReplacementTasks.length > 0) {
            await Promise.allSettled(imageReplacementTasks);
            throwIfGenerationStopped(options);
        }
        void processChatAutomation(automaticActions,responseBatchId);
        return { hasVisible: true, stateValues, triggerCall, hasDecline };
    };

    // Helper: handle AI-triggered call from splitAndSaveAIMessages result
    const handleCallTrigger = (triggerCall?: "voice" | "video") => {
        if (!triggerCall) return;
        setCallInitiator("character");
        if (triggerCall === "voice") setShowVoiceCall(true);
        else setShowVideoCall(true);
    };

    const persistHiddenToolResult = (content?: string, toolExecutionId?: string) => {
        if (!content) return;
        pushChatMessage({
            sessionId: session.id,
            role: "tool",
            content,
            mediaType: "tool_result",
            toolExecutionId,
        });
    };

    const persistHiddenAssistantToolCall = (content?: string, options?: {
        responseBatchId?: string;
        responseRoundId?: string;
        senderCharacterId?: string;
        senderName?: string;
    }) => {
        if (!content) return;
        pushChatMessage({
            sessionId: session.id,
            role: "assistant",
            content,
            mediaType: "tool_call",
            responseBatchId: options?.responseBatchId,
            responseRoundId: options?.responseRoundId,
            senderCharacterId: options?.senderCharacterId,
            senderName: options?.senderName,
        });
    };

    const persistToolNotice = (content?: string) => {
        if (!content) return;
        const msg = pushChatMessage({
            sessionId: session.id,
            role: "system",
            content,
            mediaType: "tool_notice",
        });
        setMessages(prev => [...prev, msg]);
    };

    const finishMomentsCoverChange = async (change: ChatCompletionResult["coverChange"], guard: GenerationRunGuard) => {
        if (!change) return;
        try {
            throwIfGenerationStopped(guard);
            if (change.action.kind === "generate") showChatToast("正在生成朋友圈封面…");
            const applied = await applyChatMomentsCover(session, change.request, change.action, guard.signal);
            if (applied) persistToolNotice("已更换朋友圈封面");
        } catch (error) {
            if (!guard.signal?.aborted && !isAbortLikeError(error)) {
                persistToolNotice(`朋友圈封面更新失败：${error instanceof Error ? error.message : "请稍后重试"}`);
            }
        }
    };

    const appendTransientMessage = (
        role: ChatMessage["role"],
        content: string,
        mediaType?: ChatMessage["mediaType"],
        mediaData?: ChatMessage["mediaData"],
    ) => {
        const transientMsg: ChatMessage = {
            id: `${TRANSIENT_MESSAGE_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            sessionId: session.id,
            role,
            content,
            status: "sent",
            createdAt: new Date().toISOString(),
            ...(mediaType ? { mediaType } : {}),
            ...(mediaData ? { mediaData } : {}),
        };
        setTransientMessages(prev => [...prev, transientMsg]);
    };

    const updateTransientMessage = (msgId: string, updater: (msg: ChatMessage) => ChatMessage) => {
        setTransientMessages(prev => prev.map(msg => msg.id === msgId ? updater(msg) : msg));
    };

    const removeTransientMessage = (msgId: string) => {
        setTransientMessages(prev => prev.filter(msg => msg.id !== msgId));
    };

    const handleToolExecution = (results: ToolResult[], guard?: GenerationRunGuard, toolExecutionId?: string) => {
        throwIfGenerationStopped(guard);
        const pending = results.find(result => result.pendingApproval && result.pendingRequest);
        if (pending?.pendingRequest) {
            throwIfGenerationStopped(guard);
            appendTransientMessage("system", pending.pendingRequest.content, "memory_write_request", {
                memoryContent: pending.pendingRequest.content,
                memoryReason: pending.pendingRequest.reason,
                memoryImportance: pending.pendingRequest.importance,
                memoryRequestStatus: "pending",
            });
        }
        for (const result of results) {
            for (const att of result.mediaAttachments || []) {
                throwIfGenerationStopped(guard);
                const msg = pushChatMessage({
                    sessionId: session.id,
                    role: "assistant",
                    content: att.title || "",
                    mediaType: "media_file",
                    mediaUrl: att.url,
                    mediaData: { fileType: att.type, fileName: att.title },
                    toolExecutionId,
                    ...(session.isGroup ? {
                        senderCharacterId: result.actorCharacterId,
                        senderName: result.actorName,
                    } : {}),
                });
                setMessages(prev => [...prev, msg]);
            }
        }
    };

    const handleApproveMemoryWrite = async (msg: ChatMessage) => {
        if (msg.mediaType !== "memory_write_request") return;
        persistHiddenToolResult("确认写入记忆");
        const request: MemoryWriteRequest = {
            capabilityId: "memory_write",
            sessionId: session.id,
            characterId: session.contactId,
            content: msg.mediaData?.memoryContent || msg.content,
            importance: msg.mediaData?.memoryImportance ?? 0.8,
            ...(msg.mediaData?.memoryReason ? { reason: msg.mediaData.memoryReason } : {}),
        };

        const result = await approveMemoryWriteRequest(request);
        if (result.success) {
            updateTransientMessage(msg.id, current => ({
                ...current,
                mediaData: {
                    ...current.mediaData,
                    memoryRequestStatus: "approved",
                },
            }));
        }

        persistToolNotice(result.userNotice || (result.success ? "已写入长期记忆" : (result.error || "记忆写入失败")));
    };

    const handleIgnoreMemoryWrite = (msg: ChatMessage) => {
        if (msg.mediaType !== "memory_write_request") return;
        persistHiddenToolResult("忽略写入记忆");
        updateTransientMessage(msg.id, current => ({
            ...current,
            mediaData: {
                ...current.mediaData,
                memoryRequestStatus: "ignored",
            },
        }));
        persistToolNotice("已忽略本次记忆写入");
    };

    // Helper: transform stored system message to UI display text
    // Stored (prompt): [XX向YY发起了语音通话] / [我向XX发起了语音通话]
    // UI: XX向群聊发起了视频通话 / 你向XX发起了语音通话 / XX向你发起了语音通话
    const formatSysMsgForUI = (content: string, msg?: ChatMessage): string => {
        let text = content;
        const charN = character?.name || "对方";
        const userN = userIdentity?.name;
        // Call initiation: [我向XX发起了语音/视频通话]
        text = text.replace(/\[我向(.+?)发起了((?:群?(?:语音|视频)通话))\]/, (_, target, callType) => {
            // 单聊：target=用户名 → 角色发起；target=角色名 → 用户发起
            // 群聊：target=群聊，用 role 判断
            if (userN && target === userN) return `${charN}向你发起了${callType}`;
            if (target === "群聊" && msg?.role === "assistant") {
                const sender = msg.senderName || charN;
                return `${sender}向群聊发起了${callType}`;
            }
            return `你向${target}发起了${callType}`;
        });
        // Follow-up AI initiated: [我发起了语音/视频通话]
        text = text.replace(/\[我发起了((?:语音|视频)通话)\]/, `${charN}发起了$1`);
        // Hangup: [我挂断了XX通话] (duration now in mediaData, not content)
        text = text.replace(/\[我挂断了(.+?通话)\](?:\(时长\s*(.+?)\))?/, (_, callType, dur) =>
            dur ? `你挂断了${callType}，时长 ${dur}` : `你挂断了${callType}`
        );
        // Reject: [我拒绝了XX通话]
        text = text.replace(/\[我拒绝了(.+?通话)\]/, `你拒绝了$1`);
        // Cancel: [我取消了XX通话]
        text = text.replace(/\[我取消了(.+?通话)\]/, `你取消了$1`);
        // General user name → "你"
        if (userN) text = text.replace(new RegExp(userN, "g"), "你");
        // Friend add normalization
        text = text.replace(/^.+(?=已添加了)/, "你");
        text = text.replace(/^.+向(.+)发起了好友申请\n.+通过了好友申请$/, "你已添加了$1，现在可以开始聊天了。");
        text = text.replace(/，备注：[\s\S]*$/, "");
        return text;
    };

    // QQ 式头衔徽标：群主/管理员，按当前群身份实时计算（被踢/卸任后旧消息不再显示）
    const renderGroupRoleBadge = (senderCharacterId?: string) => {
        if (!session.isGroup || !senderCharacterId) return null;
        if (!(session.participantIds || []).includes(senderCharacterId)) return null;
        const role = getGroupRole(session, senderCharacterId);
        if (role === "owner") return <span className="chat-role-badge chat-role-badge-owner">群主</span>;
        if (role === "admin") return <span className="chat-role-badge chat-role-badge-admin">管理员</span>;
        return null;
    };

    const runManagedGeneration = async ({
        history,
        errorPrefix = "发送失败",
        onDecline,
        retryInstruction,
    }: ManagedGenerationOptions) => {
        if (inspection || reversePhone || reverseInvitation) return;
        if (isGeneratingRef.current) {
            if (activeGenerationRuns.has(session.id)) return;
            // 上一轮被外部取消/顶替后收尾提前返回过，标记已是陈旧状态：复位后继续本次请求
            isGeneratingRef.current = false;
            setIsGenerating(false);
            clearGenerationLock(session.id);
        }

        const generationRun = createGenerationRun(session.id);
        const generationRunId = generationRun.runId;
        const isCurrentGeneration = () => isGenerationRunActive(session.id, generationRunId);
        const generationGuard: GenerationRunGuard = { signal: generationRun.controller.signal, isActive: isCurrentGeneration };
        let shouldRunDeclineReply = false;

        isGeneratingRef.current = true;
        setIsGenerating(true);
        setGenerationLock(session.id);
        // 单聊：把「生成中 + 流式预览」挂到常驻服务上，聊天室被卸载也不丢
        if (!session.isGroup) {
            generationOwnerRef.current = true;
            beginChatGeneration(session.id);
        }

        try {
            // 先让输入区与生成状态完成绘制，再开始本地上下文装配。
            await new Promise<void>(resolve => requestAnimationFrame(() => { setTimeout(resolve, 0); }));
            if (!isCurrentGeneration()) return;
            const trimmedRetryInstruction = retryInstruction?.trim();
            let generationHistory: ChatMessage[] = trimmedRetryInstruction
                ? [...history, {
                    id: `_instruction_retry_${Date.now()}`,
                    sessionId: session.id,
                    role: "system",
                    content: `【本次重新生成额外要求】\n${trimmedRetryInstruction}\n只在本次重新生成中遵守；不要复述、解释或向用户展示这段隐藏要求。`,
                    status: "sent",
                    createdAt: new Date().toISOString(),
                }]
                : history;
            const latestSession = loadChatSessions().find((item) => item.id === session.id);
            if (!session.isGroup && latestSession) {
                generationHistory = [...generationHistory, {
                    id: `_forced_story_capability_${Date.now()}`,
                    sessionId: session.id,
                    role: "system",
                    content: chatAutomationPrompt(latestSession),
                    status: "sent",
                    createdAt: new Date().toISOString(),
                }];
            }
            if (session.isGroup) {
                let roundReasoning: string | undefined;
                const results = await generateGroupChatCompletion(
                    session,
                    generationHistory,
                    {
                        onReasoning: (t) => { roundReasoning = t; },
                        onStreamDelta: (delta) => {
                            if (!isCurrentGeneration()) return;
                            streamAccumRef.current += delta;
                            // 群聊全文解析较重：合并到 rAF 下一帧执行，避免一帧多段增量重复解析
                            if (streamParseFrameRef.current) return;
                            streamParseFrameRef.current = window.requestAnimationFrame(() => {
                                streamParseFrameRef.current = 0;
                                if (!isCurrentGeneration()) return;
                                const nameToId = new Map(groupCharacters.map(item => [item.name, item.id]));
                                const rawParts = parseGroupChatResponse(streamAccumRef.current, nameToId);
                                const parts = rawParts
                                    .filter(item => item.responseText.trim())
                                    .map(item => ({
                                        characterId: item.characterId,
                                        characterName: item.characterName,
                                        texts: splitStreamPreviewSegments(cleanStreamText(item.responseText, { stripXmlTags: streamPreviewTagConfig.online })),
                                    }));
                                setStreamPreview({ parts });
                            });
                        },
                        onTextPart: () => {
                            if (streamParseFrameRef.current) {
                                cancelAnimationFrame(streamParseFrameRef.current);
                                streamParseFrameRef.current = 0;
                            }
                            streamAccumRef.current = "";
                            setStreamPreview(null);
                        },
                    },
                    {
                        signal: generationRun.controller.signal,
                        appTags: theaterMode ? ["group_chat"] : undefined,
                    },
                );
                if (!isCurrentGeneration()) return;
                await processGroupParts(results, setMessages, generationGuard, roundReasoning, { instantReveal: isSessionStreamingEnabled(session, true) });
            } else {
                let capturedReasoning: string | undefined;
                const cr = await generateChatCompletion(
                    session,
                    generationHistory,
                    {
                        appTags: theaterMode ? ["chat"] : ["chat", "text"],
                        allowMomentsCoverChange: true,
                        signal: generationRun.controller.signal,
                    },
                    {
                        onReasoning: (t) => { capturedReasoning = t; },
                        onStreamDelta: (delta) => {
                            if (!isCurrentGeneration()) return;
                            streamAccumRef.current += delta;
                            // 预览更新合并到 rAF 下一帧：每帧最多一次全文净化+setState，避免高频增量卡顿
                            if (streamParseFrameRef.current) return;
                            streamParseFrameRef.current = window.requestAnimationFrame(() => {
                                streamParseFrameRef.current = 0;
                                if (!isCurrentGeneration()) return;
                                const preview = { texts: splitStreamPreviewSegments(cleanStreamText(stripForcedStoryPreview(streamAccumRef.current), { stripXmlTags: streamPreviewTagConfig.online })) };
                                // 同步到常驻服务：聊天室被卸载后重新进入能直接续上这段预览
                                updateChatGenerationPreview(session.id, preview);
                                setStreamPreview(preview);
                            });
                        },
                        onTextPart: () => {
                            if (streamParseFrameRef.current) {
                                cancelAnimationFrame(streamParseFrameRef.current);
                                streamParseFrameRef.current = 0;
                            }
                            streamAccumRef.current = "";
                            clearChatGenerationPreview(session.id);
                            setStreamPreview(null);
                        },
                    },
                );
                if (!isCurrentGeneration()) return;
                const result = await splitAndSaveAIMessages(flattenCompletionResult(cr), { ...generationGuard, reasoningText: capturedReasoning, instantReveal: isSessionStreamingEnabled(session, true) });
                await finishMomentsCoverChange(cr.coverChange, generationGuard);
                if (!isCurrentGeneration()) return;
                scheduleFollowUp(session.id, 0, result.stateValues);
                handleCallTrigger(result.triggerCall);
                shouldRunDeclineReply = Boolean(result.hasDecline);
            }
        } catch (error: any) {
            if (!isCurrentGeneration() || isAbortLikeError(error)) return;
            const errorMsg = pushChatMessage({
                sessionId: session.id,
                role: "system",
                content: `⚠️ ${errorPrefix}: ${error?.message || String(error)}`,
            });
            setMessages(prev => [...prev, errorMsg]);
        } finally {
            if (finishGenerationRun(session.id, generationRunId)) {
                isGeneratingRef.current = false;
                setIsGenerating(false);
                clearGenerationLock(session.id);
                if (!session.isGroup) {
                    // 常驻服务收尾：即使聊天室已经卸载，也会广播完成，重新进入即可补齐落库内容
                    setStreamPreview(null);
                    finishChatGeneration(session.id);
                    generationOwnerRef.current = false;
                }
                if (!mountedRef.current) {
                    window.dispatchEvent(new CustomEvent(CHAT_BG_COMPLETE, { detail: { sessionId: session.id } }));
                }
            } else if (!activeGenerationRuns.has(session.id)) {
                // 本轮被外部取消且没有新一轮接手：仍需复位，否则「生成中」标记永久卡死，
                // 后续联动/追问的回复请求会被静默吞掉
                isGeneratingRef.current = false;
                setIsGenerating(false);
                clearGenerationLock(session.id);
                if (!session.isGroup) {
                    setStreamPreview(null);
                    finishChatGeneration(session.id);
                    generationOwnerRef.current = false;
                }
            }
        }

        if (shouldRunDeclineReply && onDecline) await onDecline();
    };

    // Helper: trigger one AI reply based on current chat history (for events like call connect/hangup, decline)
    const triggerReply = async () => {
        const latestMessages = loadChatMessages(session.id);
        applyStoredMessageWindow(latestMessages);
        await runManagedGeneration({ history: latestMessages });
    };

    // ── Rich media send helpers ──
    const getMoneyMediaAmount = (mediaData: ChatMessage["mediaData"]): number => {
        const amount = Number(mediaData?.amount ?? 0);
        return Number.isFinite(amount) ? Math.max(0, Math.round(amount * 100) / 100) : 0;
    };

    const debitOutgoingMoneyMessage = (
        mediaType: ChatMessage["mediaType"],
        mediaData: ChatMessage["mediaData"],
    ): { ok: boolean; mediaData?: ChatMessage["mediaData"] } => {
        if (mediaType !== "red_packet" && mediaType !== "transfer") return { ok: true, mediaData };
        const amount = getMoneyMediaAmount(mediaData);
        if (amount <= 0) {
            showChatToast("金额无效");
            return { ok: false };
        }
        const isRedPacket = mediaType === "red_packet";
        const result = payWithWalletBalance({
            amount,
            title: isRedPacket ? "发红包" : "发转账",
            detail: `${session.isGroup ? session.groupName || "群聊" : character?.name || "聊天"}：${isRedPacket ? "发红包" : "发转账"} ${amount.toFixed(2)} 元`,
            category: isRedPacket ? "红包" : "转账",
        });
        if (!result.ok || !result.transaction) {
            showChatToast(result.error ?? "余额不足");
            return { ok: false };
        }
        return {
            ok: true,
            mediaData: {
                ...mediaData,
                walletTransactionId: result.transaction.id,
            },
        };
    };

    const refundOutgoingMoneyMessage = (msg: ChatMessage, reason: "红包退回" | "转账退回"): ChatMessage["mediaData"] => {
        const data = msg.mediaData;
        if (!data?.walletTransactionId || data.walletRefundTransactionId) return data;
        const amount = getMoneyMediaAmount(data);
        if (amount <= 0) return data;
        const result = creditWalletBalance(amount, reason, `${reason}：${data.label || msg.content || "聊天款项"}`, "聊天退款");
        if (!result.ok || !result.transaction) return data;
        return {
            ...data,
            walletRefundTransactionId: result.transaction.id,
        };
    };

    const creditIncomingMoneyMessage = (msg: ChatMessage, actionType: string): ChatMessage => {
        if (actionType !== "accept_red_packet" && actionType !== "accept_transfer") return msg;
        const data = msg.mediaData;
        if (data?.walletDepositTransactionId) return msg;
        const userName = userIdentity?.name || "你";
        const amount = actionType === "accept_red_packet"
            ? Number(data?.claimedAmounts?.[userName] ?? data?.amount ?? 0)
            : Number(data?.amount ?? 0);
        const safeAmount = Number.isFinite(amount) ? Math.max(0, Math.round(amount * 100) / 100) : 0;
        if (safeAmount <= 0) return msg;
        const result = creditWalletBalance(
            safeAmount,
            actionType === "accept_red_packet" ? "领取红包" : "收款",
            `${actionType === "accept_red_packet" ? "领取红包" : "收款"}：${data?.label || msg.content || "聊天款项"}`,
            actionType === "accept_red_packet" ? "红包" : "转账",
        );
        if (!result.ok || !result.transaction) return msg;
        const updatedData = {
            ...data,
            walletDepositTransactionId: result.transaction.id,
        };
        updateMessageMediaData(msg.id, updatedData);
        return { ...msg, mediaData: updatedData };
    };

    const sendRichMessage = (mediaType: ChatMessage["mediaType"], mediaData: ChatMessage["mediaData"], content: string = "", mediaUrl?: string): boolean => {
        if (!ensureGroupSpeakPermission()) return false;
        if (isGenerating) {
            showChatToast("请先等待对方回复");
            return false;
        }
        cancelFollowUp(session.id);

        if (mediaType === "poke") {
            const pokeSender = userIdentity?.name || "你";
            const pokeTarget = mediaData?.pokeTarget || character?.name || "对方";
            const sysMsg = pushChatMessage({
                sessionId: session.id,
                role: "user",
                content: `${pokeSender} 拍了拍 ${pokeTarget}`,
                mediaType: "poke",
                mediaData: { pokeSender, pokeTarget },
            });
            setMessages(prev => [...prev, sysMsg]);
            setPendingGenerate(true);
            return true;
        }

        const walletDebit = debitOutgoingMoneyMessage(mediaType, mediaData);
        if (!walletDebit.ok) return false;

        const newMsg = pushChatMessage({
            sessionId: session.id,
            role: "user",
            content,
            mediaType,
            mediaData: walletDebit.mediaData,
            ...(mediaUrl ? { mediaUrl } : {}),
        });
        setMessages(prev => [...prev, newMsg]);
        onUserMessageSent?.(newMsg);
        setPendingGenerate(true);
        return true;
    };

    const sendSystemInstruction = (content: string): boolean => {
        if (isGenerating) {
            showChatToast("请先等待对方回复");
            return false;
        }
        const trimmed = content.trim();
        if (!trimmed) return false;

        cancelFollowUp(session.id);
        setQuotingMessage(null);

        const newMsg = pushChatMessage({
            sessionId: session.id,
            role: "system",
            content: trimmed,
            mediaType: "system_instruction",
        });
        setMessages(prev => [...prev, newMsg]);
        setPendingGenerate(true);
        return true;
    };

    const handleOpenCustomPlusAction = useCallback((action: RegisteredCustomAppChatPlusAction) => {
        setShowPlusMenu(false);
        setShowEmojiPanel(false);
        setShowStickerPanel(false);
        setShowDanmakuPanel(false);
        setRichModal(null);
        const app = getInstalledCustomApp(action.appId);
        if (!app) {
            showChatToast("这个自定义 APP 已不存在");
            setCustomPlusActions(loadCustomAppChatPlusActions());
            return;
        }
        const presentation = getCustomChatPlusPresentation(action);
        const launchContext = {
            source: "chat_plus_action",
            sessionId: session.id,
            characterId: session.contactId,
            characterName: character?.name,
            isGroup: Boolean(session.isGroup),
            groupName: session.groupName,
            participantIds: session.participantIds ?? [],
            participants: groupCharacters.map(item => ({ id: item.id, name: item.name })),
            actionId: action.id,
            actionLabel: action.label,
            entry: action.entry,
            directiveId: action.directiveId,
            sceneId: action.sceneId,
            sceneTag: action.sceneTag,
            appTags: action.tags,
            data: action.data,
            presentation,
            panelHeight: action.panelHeight,
            appId: action.appId,
            appName: action.appName,
        };
        if (presentation === "fullscreen") {
            window.dispatchEvent(new CustomEvent("open-app", {
                detail: {
                    appId: toCustomAppIconId(action.appId),
                    launchContext,
                },
            }));
            return;
        }
        setActiveCustomChatPlus({
            app,
            action,
            presentation,
            launchContext,
        });
    }, [character?.name, groupCharacters, session.contactId, session.groupName, session.id, session.isGroup, session.participantIds]);

    const sendShoppingGiftMessage = (gift: ShoppingGiftCandidate, recipient?: Character): boolean => {
        if (session.isGroup && !recipient) {
            showChatToast("请选择收礼对象");
            return false;
        }
        const sent = sendRichMessage("gift", {
            label: gift.productName,
            giftName: gift.productName,
            shoppingGiftId: gift.id,
            giftOrderId: gift.orderId,
            giftItemId: gift.itemId,
            giftMerchantLabel: gift.merchantLabel,
            giftPriceLabel: gift.priceLabel,
            giftPreviewIcon: gift.previewIcon,
            giftTone: gift.tone,
            giftDeliveredAt: gift.deliveredAt,
            giftSentAt: new Date().toISOString(),
            senderName: userIdentity?.name || "你",
            ...(recipient ? { recipientId: recipient.id, recipientName: recipient.name } : {}),
        });
        if (sent) showChatToast("礼物已送出");
        return sent;
    };

    const triggerAIResponse = async () => {
        if (inspection || reversePhone || reverseInvitation) return;
        if (isGeneratingRef.current) {
            if (activeGenerationRuns.has(session.id)) return;
            // 上一轮被外部取消/顶替后收尾提前返回过，标记已是陈旧状态：复位后继续本次请求
            isGeneratingRef.current = false;
            setIsGenerating(false);
            clearGenerationLock(session.id);
        }
        const generationRun = createGenerationRun(session.id);
        const generationRunId = generationRun.runId;
        const isCurrentGeneration = () => isGenerationRunActive(session.id, generationRunId);
        const generationGuard: GenerationRunGuard = { signal: generationRun.controller.signal, isActive: isCurrentGeneration };
        let shouldRunDeclineReply = false;
        isGeneratingRef.current = true;
        setIsGenerating(true);
        setPendingGenerate(false);
        setGenerationLock(session.id);
        streamAccumRef.current = "";
        setStreamPreview(null);
        // 单聊：把「生成中 + 流式预览」挂到常驻服务上，聊天室被卸载也不丢
        if (!session.isGroup) {
            generationOwnerRef.current = true;
            beginChatGeneration(session.id);
        }
        try {
            let latestMessages = loadChatMessages(session.id);
            const latestSession = loadChatSessions().find((item) => item.id === session.id);
            if (!session.isGroup && latestSession) {
                latestMessages = [...latestMessages, {
                    id: `_forced_story_capability_${Date.now()}`,
                    sessionId: session.id,
                    role: "system",
                    content: chatAutomationPrompt(latestSession),
                    status: "sent",
                    createdAt: new Date().toISOString(),
                }];
            }
            if (session.isGroup) {
                const streamedImageReplacementTasks: Promise<unknown>[] = [];
                // 每轮 LLM 调用的思维链：中间轮挂到该轮首条气泡，最终轮传给 processGroupParts
                let pendingGroupReasoning: string | undefined;
                const results = await generateGroupChatCompletion(session, latestMessages, {
                    onReasoning: (t) => { pendingGroupReasoning = t; },
                    onStreamDelta: (delta) => {
                        if (!isCurrentGeneration()) return;
                        streamAccumRef.current += delta;
                        // 群聊全文解析较重：合并到 rAF 下一帧执行，避免一帧多段增量重复解析
                        if (streamParseFrameRef.current) return;
                        streamParseFrameRef.current = window.requestAnimationFrame(() => {
                            streamParseFrameRef.current = 0;
                            if (!isCurrentGeneration()) return;
                            const nameToId = new Map(groupCharacters.map(item => [item.name, item.id]));
                            const rawParts = parseGroupChatResponse(streamAccumRef.current, nameToId);
                            const parts = rawParts
                                .filter(item => item.responseText.trim())
                                .map(item => ({
                                    characterId: item.characterId,
                                    characterName: item.characterName,
                                    texts: splitStreamPreviewSegments(cleanStreamText(item.responseText, { stripXmlTags: streamPreviewTagConfig.online })),
                                }));
                            setStreamPreview({ parts });
                        });
                    },
                    onTextPart: async (text, senderInfo, options) => {
                        if (!isCurrentGeneration()) return;
                        // 本轮群聊内容经 onTextPart 落库后重置，供下一轮（工具轮）重新预览
                        if (streamParseFrameRef.current) {
                            cancelAnimationFrame(streamParseFrameRef.current);
                            streamParseFrameRef.current = 0;
                        }
                        streamAccumRef.current = "";
                        setStreamPreview(null);
                        if (!text.trim() || !senderInfo) return;
                        const cleanedEditableText = cleanEditableAssistantText(text);
                        if (!cleanedEditableText) return;
                        const roundReasoning = pendingGroupReasoning;
                        pendingGroupReasoning = undefined;
                        const responseBatchId = options?.responseBatchId || createResponseBatchId();
                        const rawResponseText = options?.rawResponseText ?? text;
                        const responseRoundId = senderInfo.responseRoundId || createResponseRoundId();
                        const editableResponseText = senderInfo.editableResponseText || `[${senderInfo.characterName}]: ${cleanedEditableText}`;
                        const previousState = getLatestCharacterStateValues(senderInfo.characterId);
                        // 群聊：按实际发言成员各自结算情绪。
                        const lastGroupUserMessage = [...messages].reverse().find(item => item.role === "user");
                        noteEmotionReply({
                            scopeId: session.id,
                            characterId: senderInfo.characterId,
                            userText: typeof lastGroupUserMessage?.content === "string" ? lastGroupUserMessage.content : "",
                            assistantText: text,
                            messageId: lastGroupUserMessage?.id,
                        });
                        // 关系更新：按角色全局结算，群聊里的互动同样计入。
                        noteRelationshipReply({
                            characterId: senderInfo.characterId,
                            userText: typeof lastGroupUserMessage?.content === "string" ? lastGroupUserMessage.content : "",
                            assistantText: text,
                        });
                        const { parts: rawParts, stateValues, freshStateValues, statusPanel, innerMonologue } = parseAIResponse(text, previousState);
                        const parts = stripInvalidStickerParts(rawParts, senderInfo.characterId);
                        let attachedState = false;
                        let savedAnyPart = false;
                        for (const part of parts) {
                            throwIfGenerationStopped(generationGuard);
                            if (!part.content.trim() && !part.mediaType) continue;
                            const draft = buildAssistantMessageDraft(part, {
                                sessionId: session.id,
                                role: "assistant",
                                content: part.content,
                                mediaType: part.mediaType,
                                mediaData: part.mediaData,
                                responseBatchId,
                                rawResponseText,
                                responseRoundId,
                                editableResponseText,
                                statusPanel: !attachedState && statusPanel ? statusPanel : undefined,
                                statusRegionMode: customStatusActive && !attachedState && statusPanel ? "custom" as const : undefined,
                                innerMonologue: !attachedState && innerMonologue ? innerMonologue : undefined,
                                reasoningText: !attachedState ? roundReasoning : undefined,
                                stateValues: !attachedState && stateValues.length > 0 ? stateValues : undefined,
                                freshStateValues: !attachedState ? freshStateValues : undefined,
                                senderCharacterId: senderInfo.characterId,
                                senderName: senderInfo.characterName,
                            }, generationGuard);
                            throwIfGenerationStopped(generationGuard);
                            const msg = pushChatMessage(draft);
                            streamedImageReplacementTasks.push(scheduleGeneratedImageReplacement(msg, senderInfo.characterId, generationGuard));
                            attachedState = true;
                            savedAnyPart = true;
                            setMessages(prev => [...prev, msg]);
                        }
                        if (!savedAnyPart && (statusPanel || innerMonologue || roundReasoning)) {
                            throwIfGenerationStopped(generationGuard);
                            const msg = pushChatMessage({
                                sessionId: session.id,
                                role: "assistant",
                                content: "",
                                mediaType: undefined,
                                responseBatchId,
                                rawResponseText,
                                responseRoundId,
                                editableResponseText,
                                statusPanel,
                                statusRegionMode: customStatusActive && statusPanel ? "custom" as const : undefined,
                                innerMonologue,
                                reasoningText: roundReasoning,
                                stateValues: stateValues.length > 0 ? stateValues : undefined,
                                freshStateValues,
                                senderCharacterId: senderInfo.characterId,
                                senderName: senderInfo.characterName,
                            });
                            setMessages(prev => [...prev, msg]);
                        }
                    },
                    onToolNotice: (notice) => {
                        if (!isCurrentGeneration()) return;
                        persistToolNotice(notice);
                    },
                    onToolResult: (content, options) => {
                        if (!isCurrentGeneration()) return;
                        pushChatMessage({
                            sessionId: session.id,
                            role: "tool",
                            content,
                            mediaType: "tool_result",
                            toolExecutionId: options?.toolExecutionId,
                        });
                    },
                    onToolAssistantTurn: (content, options) => {
                        if (!isCurrentGeneration()) return;
                        persistHiddenAssistantToolCall(content, options);
                    },
                    onToolExecution: (results, _historyContent, options) => {
                        if (!isCurrentGeneration()) return;
                        handleToolExecution(results, generationGuard, options?.toolExecutionId);
                    },
                    onNativeToolAssistantTurn: async ({ content, rawContent, reasoning, openRouterReasoningDetails, toolCalls }) => {
                        if (!isCurrentGeneration()) return;
                        const nameToId = new Map(groupCharacters.map(item => [item.name, item.id]));
                        const visibleResults = parseGroupChatResponse(content, nameToId)
                            .filter(item => item.responseText.trim());
                        if (visibleResults.length > 0) {
                            await processGroupParts(visibleResults, setMessages, generationGuard, reasoning, { instantReveal: isSessionStreamingEnabled(session, true) });
                        }

                        throwIfGenerationStopped(generationGuard);
                        const firstActorName = typeof toolCalls[0]?.args?.actorName === "string"
                            ? toolCalls[0].args.actorName.trim()
                            : "";
                        const firstActor = groupCharacters.find(item => item.name === firstActorName);
                        pushChatMessage({
                            sessionId: session.id,
                            role: "assistant",
                            content: "",
                            rawResponseText: rawContent,
                            nativeToolCalls: toolCalls,
                            nativeToolReasoning: reasoning,
                            nativeToolOpenRouterReasoningDetails: openRouterReasoningDetails,
                            senderCharacterId: firstActor?.id,
                            senderName: firstActorName || firstActor?.name,
                        });
                        trackNativeToolCalls(session.id, generationRunId, toolCalls.map(call => ({ id: call.id, name: call.name })));
                    },
                    onNativeToolResult: ({ toolCallId, name, content, toolExecutionId }) => {
                        if (!isCurrentGeneration()) return;
                        pushChatMessage({
                            sessionId: session.id,
                            role: "tool",
                            content,
                            mediaType: "tool_result",
                            toolExecutionId,
                            nativeToolResult: { toolCallId, name, content },
                        });
                        resolveNativeToolCall(session.id, generationRunId, toolCallId);
                    },
                }, {
                    signal: generationRun.controller.signal,
                    appTags: theaterMode ? ["group_chat"] : undefined,
                });
                if (!isCurrentGeneration()) return;
                if (streamedImageReplacementTasks.length > 0) {
                    await Promise.allSettled(streamedImageReplacementTasks);
                    throwIfGenerationStopped(generationGuard);
                }
                await processGroupParts(results, setMessages, generationGuard, pendingGroupReasoning, { instantReveal: isSessionStreamingEnabled(session, true) });
            } else {
                let lastSendResult: Awaited<ReturnType<typeof splitAndSaveAIMessages>> | undefined;
                // 每轮 LLM 调用的思维链，onReasoning 先于该轮 onTextPart 触发
                let pendingReasoning: string | undefined;

                const result = await generateChatCompletion(session, latestMessages, {
                    appTags: theaterMode ? ["chat"] : ["chat", "text"],
                    allowMomentsCoverChange: true,
                    signal: generationRun.controller.signal,
                }, {
                    onReasoning: (t) => { pendingReasoning = t; },
                    onStreamDelta: (delta) => {
                        if (!isCurrentGeneration()) return;
                        streamAccumRef.current += delta;
                        // 预览更新合并到 rAF 下一帧：每帧最多一次全文净化+setState，避免高频增量卡顿
                        if (streamParseFrameRef.current) return;
                        streamParseFrameRef.current = window.requestAnimationFrame(() => {
                            streamParseFrameRef.current = 0;
                            if (!isCurrentGeneration()) return;
                            const preview = { texts: splitStreamPreviewSegments(cleanStreamText(stripForcedStoryPreview(streamAccumRef.current), { stripXmlTags: streamPreviewTagConfig.online })) };
                            // 同步到常驻服务：聊天室被卸载后重新进入能直接续上这段预览
                            updateChatGenerationPreview(session.id, preview);
                            setStreamPreview(preview);
                        });
                    },
                    onTextPart: async (text, _senderInfo, options) => {
                        if (!isCurrentGeneration()) return;
                        // 本轮流式已结束且内容经 splitAndSaveAIMessages 落库：清掉预览、重置累积，
                        // 供下一轮（工具轮）重新累积预览
                        if (streamParseFrameRef.current) {
                            cancelAnimationFrame(streamParseFrameRef.current);
                            streamParseFrameRef.current = 0;
                        }
                        streamAccumRef.current = "";
                        clearChatGenerationPreview(session.id);
                        setStreamPreview(null);
                        if (text.trim()) {
                            const reasoningText = pendingReasoning;
                            pendingReasoning = undefined;
                            lastSendResult = await splitAndSaveAIMessages(text, { ...options, ...generationGuard, reasoningText, instantReveal: isSessionStreamingEnabled(session, true) });
                        }
                    },
                    onToolNotice: (notice) => {
                        if (!isCurrentGeneration()) return;
                        persistToolNotice(notice);
                    },
                    onToolResult: (content, options) => {
                        if (!isCurrentGeneration()) return;
                        // Persist to history for future LLM context, hidden from UI
                        persistHiddenToolResult(content, options?.toolExecutionId);
                    },
                    onToolAssistantTurn: (content, options) => {
                        if (!isCurrentGeneration()) return;
                        persistHiddenAssistantToolCall(content, options);
                    },
                    onNativeToolAssistantTurn: async ({ content, rawContent, reasoning, openRouterReasoningDetails, toolCalls }) => {
                        if (!isCurrentGeneration()) return;
                        // Publish the visible turn (text + stickers / images / red packets /
                        // etc.) through the same splitter as normal replies, so rich media
                        // isn't dropped and blank-line-separated text becomes separate
                        // bubbles. The native tool-call metadata then rides on a separate
                        // empty carrier message — mirroring the group-chat path above.
                        if (content.trim()) {
                            await splitAndSaveAIMessages(content, { ...generationGuard, reasoningText: reasoning, instantReveal: isSessionStreamingEnabled(session, true) });
                        }
                        if (!isCurrentGeneration()) return;
                        const carrier = pushChatMessage({
                            sessionId: session.id,
                            role: "assistant",
                            content: "",
                            rawResponseText: rawContent,
                            nativeToolCalls: toolCalls,
                            nativeToolReasoning: reasoning,
                            nativeToolOpenRouterReasoningDetails: openRouterReasoningDetails,
                        });
                        setMessages(prev => [...prev, carrier]);
                        trackNativeToolCalls(session.id, generationRunId, toolCalls.map(call => ({ id: call.id, name: call.name })));
                    },
                    onNativeToolResult: ({ toolCallId, name, content, toolExecutionId }) => {
                        if (!isCurrentGeneration()) return;
                        const msg = pushChatMessage({
                            sessionId: session.id,
                            role: "tool",
                            content,
                            mediaType: "tool_result",
                            toolExecutionId,
                            nativeToolResult: { toolCallId, name, content },
                        });
                        setMessages(prev => [...prev, msg]);
                        resolveNativeToolCall(session.id, generationRunId, toolCallId);
                    },
                    onToolExecution: (results, _historyContent, options) => {
                        if (!isCurrentGeneration()) return;
                        handleToolExecution(results, generationGuard, options?.toolExecutionId);
                    },
                });
                if (!isCurrentGeneration()) return;

                await finishMomentsCoverChange(result.coverChange, generationGuard);
                if (!isCurrentGeneration()) return;

                if (lastSendResult) {
                    scheduleFollowUp(session.id, 0, lastSendResult.stateValues);
                    const isHidden = !mountedRef.current || !isChatRoomElementVisible(wrapperRef.current);
                    if (isHidden && lastSendResult.triggerCall) {
                        window.dispatchEvent(new CustomEvent("ai-call-trigger", {
                            detail: { sessionId: session.id, type: lastSendResult.triggerCall },
                        }));
                    } else {
                        handleCallTrigger(lastSendResult.triggerCall);
                    }
                    shouldRunDeclineReply = Boolean(lastSendResult.hasDecline);
                }
            }
        } catch (error: any) {
            if (!isCurrentGeneration() || isAbortLikeError(error)) return;
            const errorMsg = pushChatMessage({
                sessionId: session.id,
                role: "system",
                content: `⚠️ 发送失败: ${error?.message || String(error)}`
            });
            setMessages(prev => [...prev, errorMsg]);
        } finally {
            if (finishGenerationRun(session.id, generationRunId)) {
                isGeneratingRef.current = false;
                setIsGenerating(false);
                clearGenerationLock(session.id);
                if (!session.isGroup) {
                    // 常驻服务收尾：即使聊天室已经卸载，也会广播完成，重新进入即可补齐落库内容
                    setStreamPreview(null);
                    finishChatGeneration(session.id);
                    generationOwnerRef.current = false;
                }
                if (!mountedRef.current) {
                    window.dispatchEvent(new CustomEvent(CHAT_BG_COMPLETE, { detail: { sessionId: session.id } }));
                }
                // 生成期间被丢弃的回复请求（拉黑/解除拉黑等系统事件）优先补跑一轮，
                // 保证角色不会对生成期间发生的事件浑然不知；这类请求不满足下面
                // 「最后一条是用户消息」的 pendingGenerate 兜底条件，必须单独处理
                if (pendingReplyRequestRef.current) {
                    pendingReplyRequestRef.current = false;
                    void triggerAIResponse();
                } else {
                    // If user sent more messages while AI was generating, show the generate button again
                    const latestMsgs = loadChatMessages(session.id);
                    const last = latestMsgs[latestMsgs.length - 1];
                    if (last && last.role === "user") {
                        setPendingGenerate(true);
                    }
                }
            } else if (!activeGenerationRuns.has(session.id)) {
                // 本轮被外部取消且没有新一轮接手：仍需复位，否则「生成中」标记永久卡死，
                // 后续联动/追问的回复请求会被静默吞掉
                isGeneratingRef.current = false;
                setIsGenerating(false);
                clearGenerationLock(session.id);
                if (!session.isGroup) {
                    setStreamPreview(null);
                    finishChatGeneration(session.id);
                    generationOwnerRef.current = false;
                }
            }
        }
        if (shouldRunDeclineReply) await triggerReply();
    };

    // 收起键盘（或关掉表情/加号面板）并安静 N 秒后自动触发回复，
    // 等价于替用户点一次「触发回复」。判定全在 hook 内部，配置关掉后与手动模式一致。
    useKeyboardDismissAutoSend(wrapperRef, {
        active: !inspection && !reversePhone && !reverseInvitation && !offlineMode && !isMultiSelectMode,
        pending: pendingGenerate,
        generating: isGenerating,
        panelOpen: showEmojiPanel || showStickerPanel || showPlusMenu,
        sessionId: session.id,
        onTrigger: () => { void triggerAIResponse(); },
    });

    useEffect(() => {
        const handleCustomAppReplyRequest = (event: Event) => {
            const detail = (event as CustomEvent<{
                sessionId?: string;
                characterId?: string;
                handled?: boolean;
                busy?: boolean;
            }>).detail;
            const requestSessionId = typeof detail?.sessionId === "string" ? detail.sessionId : "";
            const requestCharacterId = typeof detail?.characterId === "string" ? detail.characterId : "";
            const matches = requestSessionId
                ? requestSessionId === session.id
                : Boolean(requestCharacterId && !session.isGroup && requestCharacterId === session.contactId);
            if (!matches || detail?.handled) return;

            if (detail) detail.handled = true;
            syncMessagesFromStorage();
            // 真在生成中：如实告知调用方（避免记成「已生成回应」）。
            // 注意：pendingGenerate 兜底只在「最后一条是用户消息」时才会补触发（见 finally 块），
            // 拉黑/解除拉黑等系统事件触发的回复请求最后一条是 role:"system"，走不到那条兜底——
            // 若这里直接丢弃，角色就会对生成期间发生的拉黑事件浑然不知（旧回复照常送达，
            // 且不会再补一轮「知情反应」）。用 pendingReplyRequestRef 记一笔，本轮结束后强制补跑。
            if (isGeneratingRef.current && activeGenerationRuns.has(session.id)) {
                if (detail) detail.busy = true;
                pendingReplyRequestRef.current = true;
                return;
            }
            void triggerAIResponse();
        };

        window.addEventListener(CHAT_REQUEST_REPLY_EVENT, handleCustomAppReplyRequest);
        return () => window.removeEventListener(CHAT_REQUEST_REPLY_EVENT, handleCustomAppReplyRequest);
    }, [session.contactId, session.id, session.isGroup, syncMessagesFromStorage, triggerAIResponse]);

    // 围观群/被禁言时用户不能发言
    const ensureGroupSpeakPermission = (): boolean => {
        if (!session.isGroup) return true;
        if (session.isSpectator) {
            showChatToast("围观群不能发言，只能点生成");
            return false;
        }
        const muteMs = getGroupMuteRemainingMs(session, GROUP_SELF_KEY);
        if (muteMs > 0) {
            showChatToast(`你已被禁言，剩余${formatMuteRemainingLabel(muteMs)}`);
            return false;
        }
        return true;
    };

    const handleSendText = (text: string, options?: { autoReply?: boolean }): boolean => {
        const narrationText = text.trim();
        // 围观群：输入内容作为情景旁白（不进群成员发言），并触发一轮群聊推进
        if (session.isGroup && session.isSpectator) {
            if (!narrationText) return false;
            if (isGenerating) {
                showChatToast("请先等待群聊回复");
                return false;
            }
            cancelFollowUp(session.id);
            pushChatMessage({ sessionId: session.id, role: "system", content: `【情景旁白】${narrationText}` });
            syncMessagesFromStorage();
            requestAnimationFrame(() => { void triggerAIResponse(); });
            return true;
        }
        if (!ensureGroupSpeakPermission()) return false;
        if (isGenerating) {
            showChatToast("请先等待对方回复");
            return false;
        }
        const trimmed = text.trim();
        if (!trimmed) return false;

        // Cancel any pending follow-up for this session
        cancelFollowUp(session.id);

        // If quoting a message, send as quote type
        const isQuoting = !!quotingMessage;
        const quoteData = quotingMessage ? {
            quoteMessageId: quotingMessage.id,
            quotePreview: getQuotePreview(quotingMessage),
            quoteRole: quotingMessage.role,
        } : undefined;
        setQuotingMessage(null);

        const commitSendText = (currentText: string) => {
            // 掷骰子：整条消息就是骰子图标时，发骰子气泡（内容仅图标），
            // 点数由系统旁白公布——避免结果挂在 user 消息上被角色模仿格式
            const diceOnly = !isQuoting && isDiceOnlyMessage(currentText);
            const diceFace = diceOnly ? rollChatDiceFace() : 0;

            const newMsg = pushChatMessage({
                sessionId: session.id,
                role: "user",
                content: currentText,
                mediaType: diceOnly ? "dice" : isQuoting ? "quote" : undefined,
                mediaData: diceOnly ? { diceFace } : isQuoting ? quoteData : undefined,
            });

            setMessages(prev => [...prev, newMsg]);
            if (diceOnly) {
                const diceAside = pushChatMessage({
                    sessionId: session.id,
                    role: "system",
                    content: formatChatDiceResultMessage(diceFace),
                });
                setMessages(prev => [...prev, diceAside]);
            }
            setPendingGenerate(true);
            // 按回复键发送：消息落库后立即触发模型回复（无论插件是否异步改写，
            // 都在消息真正写入后触发，避免回复基于旧上下文）
            if (options?.autoReply) requestAnimationFrame(() => { void triggerAIResponse(); });
        };

        // 聊天插件织入点 user.beforeSend：无插件时走原同步路径，
        // 有插件时输入框先清空，改写/取消在异步续体里完成
        if (getChatPluginHookBus().hasHandlers("user.beforeSend")) {
            void runChatPluginTransform("user.beforeSend", {
                text: trimmed,
                sessionId: session.id,
                isGroup: !!session.isGroup,
                cancelled: false,
            }).then(payload => {
                if (payload.cancelled) return;
                const finalText = typeof payload.text === "string" ? payload.text.trim() : trimmed;
                if (finalText) commitSendText(finalText);
            });
        } else {
            commitSendText(trimmed);
        }
        return true;
    };

    // 到见面时间后的触发统一由 meeting-appointment-service 全局处理：
    // 聊天模式在后台生成线下内容并通知，剧情模式直接开启剧情，不要求聊天室保持打开。

    const handleMeetingInviteAction = async (invite: ChatMessage, action: "accept" | "decline") => {
        if (invite.mediaData?.meetingInviteStatus && invite.mediaData.meetingInviteStatus !== "pending") return;
        const resolvedAt = new Date().toISOString();
        const inviteStoredId = (invite as ChatMessage & { displaySourceId?: string }).displaySourceId || invite.id;
        if (action === "decline") {
            const nextMediaData: ChatMessage["mediaData"] = {
                ...invite.mediaData,
                meetingInviteStatus: "declined",
                meetingInviteResolvedAt: resolvedAt,
            };
            updateMessageMediaData(inviteStoredId, nextMediaData);
            setMessages((current) => current.map((item) => {
                const sourceId = (item as ChatMessage & { displaySourceId?: string }).displaySourceId;
                return item.id === invite.id || item.id === inviteStoredId || sourceId === inviteStoredId
                    ? { ...item, mediaData: nextMediaData }
                    : item;
            }));
            // 按普通用户消息落库并立即触发回复，让角色真实收到拒绝而不是只改卡片外观。
            handleSendText("不同意", { autoReply: true });
            return;
        }

        // 同意后不立刻进入线下：按卡片的等待分钟数预约，到点再由聊天室触发
        const mode = loadChatAppSettings().meetingInviteAcceptMode === "story" ? "story" : "chat";
        // 同意时以卡片上显示的见面时间为准，修正模型写矛盾的等待分钟数。
        const inviteTiming = resolveMeetingInviteTime({
            见面时间: invite.mediaData?.meetingInviteMeetText ?? "",
            等待分钟: invite.mediaData?.meetingInviteWaitMinutes != null ? String(invite.mediaData.meetingInviteWaitMinutes) : "",
        });
        const waitMinutes = Math.min(Math.max(Math.round(inviteTiming.waitMinutes ?? 30), 0), 24 * 60);
        const fireAt = Date.now() + waitMinutes * 60_000;
        const characterId = invite.mediaData?.meetingInviteCharacterId || session.contactId;
        const characterName = invite.mediaData?.meetingInviteCharacterName || character?.name || "角色";
        const nextMediaData: ChatMessage["mediaData"] = {
            ...invite.mediaData,
            meetingInviteStatus: "accepted",
            meetingInviteResolvedAt: resolvedAt,
            meetingInviteFireAt: fireAt,
            meetingInviteWaitMinutes: waitMinutes,
            meetingInviteMeetText: inviteTiming.meetText ?? invite.mediaData?.meetingInviteMeetText,
        };
        // 投影出来的消息 id 可能不是存储 id；预约记录用 displaySourceId 兜底，方便到点找回卡片
        updateMessageMediaData(inviteStoredId, nextMediaData);
        setMessages((current) => current.map((item) => {
            const sourceId = (item as ChatMessage & { displaySourceId?: string }).displaySourceId;
            return item.id === invite.id || item.id === inviteStoredId || sourceId === inviteStoredId
                ? { ...item, mediaData: nextMediaData }
                : item;
        }));
        saveMeetingAppointment({
            id: makeMeetingAppointmentId(session.id),
            sessionId: session.id,
            inviteMessageId: inviteStoredId,
            characterId,
            characterName,
            fireAt,
            mode,
            createdAt: Date.now(),
            description: invite.mediaData?.meetingInviteDescription?.trim(),
            acceptResponse: invite.mediaData?.meetingInviteAcceptResponse?.trim(),
        });
        showChatToast(waitMinutes > 0
            ? `已同意，${waitMinutes} 分钟后（${formatChatUiTime(new Date(fireAt).toISOString())}）自动开始见面`
            : "已同意，现在开始见面");
    };

    // 手动修改邀请卡的见面时间：更新卡片字段；若已同意，同时顺延预约
    const handleMeetingInviteTimeChange = (invite: ChatMessage, waitMinutes: number, meetText: string) => {
        const inviteStoredId = (invite as ChatMessage & { displaySourceId?: string }).displaySourceId || invite.id;
        const fireAt = Date.now() + waitMinutes * 60_000;
        const nextMediaData: ChatMessage["mediaData"] = {
            ...invite.mediaData,
            meetingInviteMeetText: meetText,
            meetingInviteWaitMinutes: waitMinutes,
        };
        const appointment = loadMeetingAppointments()
            .find(item => item.sessionId === session.id && item.inviteMessageId === inviteStoredId);
        if (appointment) {
            nextMediaData.meetingInviteFireAt = fireAt;
            saveMeetingAppointment({ ...appointment, fireAt });
        }
        updateMessageMediaData(inviteStoredId, nextMediaData);
        setMessages((current) => current.map((item) => {
            const sourceId = (item as ChatMessage & { displaySourceId?: string }).displaySourceId;
            return item.id === invite.id || item.id === inviteStoredId || sourceId === inviteStoredId
                ? { ...item, mediaData: nextMediaData }
                : item;
        }));
        showChatToast(`见面时间已改为 ${waitMinutes} 分钟后`);
    };

    // 取消已同意的见面：删除预约，卡片保持「已接受」外观并标记已取消，同时让角色自动回应
    const handleCancelMeetingAppointment = () => {
        const appointment = loadMeetingAppointments().find(item => item.sessionId === session.id);
        if (!appointment) return;
        removeMeetingAppointment(appointment.id);
        const stored = loadChatMessages(session.id);
        const target = stored.find(item => item.id === appointment.inviteMessageId)
            ?? stored.find(item => (item as ChatMessage & { displaySourceId?: string }).displaySourceId === appointment.inviteMessageId);
        if (target) {
            const nextMediaData: ChatMessage["mediaData"] = {
                ...target.mediaData,
                meetingInviteCancelled: true,
                meetingInviteFireAt: undefined,
            };
            updateMessageMediaData(target.id, nextMediaData);
            setMessages(current => current.map(item => {
                const sourceId = (item as ChatMessage & { displaySourceId?: string }).displaySourceId;
                return item.id === target.id || sourceId === target.id
                    ? { ...item, mediaData: nextMediaData }
                    : item;
            }));
        }
        // 以隐藏系统指令的形式把「取消」事件写进上下文，并自动触发角色回复
        const userName = userIdentity?.name || "你";
        const eventMessage = pushChatMessage({
            sessionId: session.id,
            role: "system",
            mediaType: "system_instruction",
            mediaData: { compactSystemInstruction: true },
            content: `<hidden-system>${userName}取消了这次见面约会（事件发生在聊天之外，你刚刚收到取消通知）。请以角色身份自然地作出回应：可以询问原因、表达失落、理解或挽留，贴合人设与你们当前的关系，不要输出系统说明。</hidden-system>`,
        });
        setMessages(current => [...current, eventMessage]);
        setPendingGenerate(true);
        requestAnimationFrame(() => { void triggerAIResponse(); });
    };

    // 线下 XML 构造与提示词查看器共用 lib/offline-prompt-builder（社区 #108），
    // 保证「预览 = 真实发出的提示词」；此处仅包一层稳定引用。
    // 自定义状态栏：custom 生效时新消息盖戳，折叠区改走用户渲染代码；旧消息按原生渲染
    const statusRegionCfg = getStatusRegionConfig(session.id, !session.isGroup);
    const customStatusActive = isCustomStatusRegionActive(statusRegionCfg);

    const formatOfflineTurnXml = useCallback((turn: ChatOfflineTurn): string => formatOfflineTurnXmlShared(turn), []);

    const buildOfflinePromptHistory = (turns: ChatOfflineTurn[], pendingUserContent: string): ChatMessage[] =>
        buildOfflinePromptHistoryShared(session, turns, pendingUserContent);
    const getOfflineCopyText = (turn: ChatOfflineTurn, role: OfflineActionTarget["role"]): string => {
        if (role === "user") return turn.userContent;
        return formatOfflineTurnXml(turn);
    };

    const getOfflineDisplayText = useCallback((turn: ChatOfflineTurn) => {
        const rawSource = formatOfflineTurnXml(turn);
        const rawDisplay = renderDisplayText(rawSource, 2, true);
        const parsed = rawDisplay !== rawSource
            ? parseOfflineResponse(rawDisplay, turn.summaryTag || "summary")
            : null;
        const hasParsedDisplay = Boolean(parsed?.content.trim() || parsed?.summary.trim());
        // rawText 里可能残留 [内心]…[/内心] 与状态值标签，展示前统一剥离，避免漏进正文
        const stripInline = (text: string) => extractOfflineInnerMonologue(text).content;
        return {
            userContent: renderDisplayText(turn.userContent, 1, true),
            assistantContent: stripInline(hasParsedDisplay
                ? (parsed!.content.trim() || renderDisplayText(turn.assistantContent, 2, true))
                : renderDisplayText(turn.assistantContent, 2, true)),
            summary: stripInline(hasParsedDisplay
                ? (parsed!.summary.trim() || renderDisplayText(turn.summary, 2, true))
                : renderDisplayText(turn.summary, 2, true)),
            innerMonologue: renderDisplayText(turn.innerMonologue || extractOfflineInnerMonologue(rawSource).innerMonologue || "", 2, true),
        };
    }, [formatOfflineTurnXml, renderDisplayText]);

    /** 空输入「继续生成」时的上下文：按时间顺序合并线上/线下互动，交给模型判断接话题还是新开话题 */
    const buildOfflineContinuationHint = (): string => {
        const now = new Date();
        const truncate = (text: string, max: number) => {
            const normalized = text.replace(/\s+/g, " ").trim();
            return normalized.length > max ? `${normalized.slice(0, max)}…` : normalized;
        };
        type TimelineEntry = { at: number; label: string; text: string };
        const entries: TimelineEntry[] = [];

        const lastTurn = offlineTurns[offlineTurns.length - 1];
        const lastOfflineAt = lastTurn ? new Date(lastTurn.createdAt).getTime() : 0;
        for (const turn of offlineTurns.slice(-6)) {
            const at = new Date(turn.createdAt).getTime();
            if (!Number.isFinite(at)) continue;
            if (turn.userContent.trim()) {
                entries.push({ at: at - 1, label: "线下 你", text: truncate(turn.userContent, 100) });
            }
            entries.push({ at, label: `线下 ${character?.name || "角色"}`, text: truncate(turn.assistantContent, 140) });
        }

        let newestOnlineAt = 0;
        const onlineMessages = loadChatMessages(session.id)
            .filter(message => (message.role === "user" || message.role === "assistant")
                && !message.isRetracted
                && message.content.trim())
            .slice(-30);
        for (const message of onlineMessages) {
            const at = new Date(message.createdAt).getTime();
            if (!Number.isFinite(at)) continue;
            newestOnlineAt = Math.max(newestOnlineAt, at);
            entries.push({
                at,
                label: `线上 ${message.role === "user" ? (userIdentity?.name || "你") : (message.senderName || character?.name || "角色")}`,
                text: truncate(message.content, 100),
            });
        }

        entries.sort((a, b) => a.at - b.at);
        const lines: string[] = [
            "（以下是系统提供的续写背景，不是角色台词，不要直接回复或复述本段文字。）",
            `【继续生成】当前时间：${formatChatUiTime(now.toISOString())}。`,
        ];
        const recentEntries = entries.slice(-24);
        if (recentEntries.length > 0) {
            lines.push("最近的线上 / 线下互动（按时间先后排列）：");
            for (const entry of recentEntries) {
                lines.push(`${formatChatUiTime(new Date(entry.at).toISOString())} ${entry.label}：${entry.text}`);
            }
        }
        if (!lastTurn) {
            lines.push("请以当前时间为起点，自然开启这一刻的线下场景。");
        } else if (newestOnlineAt > lastOfflineAt) {
            lines.push("此后线上出现了新的互动。请结合当前时间与最新事件，自行判断是接着原话题继续，还是自然开启新的线下场景。");
        } else {
            lines.push("线上没有比上一轮线下更新的内容。请自然衔接上一轮线下回复，不必强行新开话题，但要体现当前时间。");
        }
        lines.push("结合角色记忆、性格与两人关系进展，用角色口吻描写此刻的场景与互动。");
        return lines.join("\n");
    };

    const visibleOfflineTurns = useMemo(() => {
        return offlineTurns.slice(-offlineVisibleCount);
    }, [offlineTurns, offlineVisibleCount]);

    const hasMoreOfflineTurns = visibleOfflineTurns.length < offlineTurns.length;

    const offlineDisplayByTurnId = useMemo(() => {
        const map = new Map<string, ReturnType<typeof getOfflineDisplayText>>();
        for (const turn of visibleOfflineTurns) {
            map.set(turn.id, getOfflineDisplayText(turn));
        }
        return map;
    }, [getOfflineDisplayText, visibleOfflineTurns]);

    /** 线下逐句台词朗读：点正在播的那句停止，其余情况先取缓存/合成再播放 */
    const handleOfflineVoicePlay = useCallback(async (rawText: string) => {
        const speechText = toOfflineSpeechText(rawText);
        if (!speechText) return;
        // 仍在点击手势内解锁播放，避免合成完成后媒体元素被浏览器拦截
        unlockAudioPlayback();

        const active = offlineVoicePlaybackRef.current;
        if (active?.key === speechText) {
            active.abort();
            return;
        }
        active?.abort();

        const characterId = character?.id;
        if (!characterId) return;

        const play = (blob: Blob) => {
            const playback = playAudioBlobViaMediaElement(blob);
            offlineVoicePlaybackRef.current = { key: speechText, abort: playback.abort };
            setOfflineVoicePlayingText(speechText);
            void playback.promise.finally(() => {
                if (offlineVoicePlaybackRef.current?.key === speechText) offlineVoicePlaybackRef.current = null;
                setOfflineVoicePlayingText(current => current === speechText ? null : current);
            });
        };

        const cached = offlineVoiceCacheRef.current.get(speechText);
        if (cached) {
            play(cached);
            return;
        }

        const voiceConfig = resolveVoiceConfig(characterId, "chat");
        if (!voiceConfig) {
            alert("请先在设置 - 绑定中为该角色配置并启用语音 API。");
            return;
        }

        setOfflineVoiceBusyText(speechText);
        try {
            const blob = await synthesizeSpeech(speechText, voiceConfig);
            if (!blob) throw new Error("未返回音频数据");
            offlineVoiceCacheRef.current.set(speechText, blob);
            play(blob);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error || "未知错误");
            alert(`语音合成失败：${message}`);
        } finally {
            setOfflineVoiceBusyText(current => current === speechText ? null : current);
        }
    }, [character?.id]);

    const loadMoreOfflineTurns = useCallback(() => {
        if (!hasMoreOfflineTurns) return;
        const el = scrollRef.current;
        if (el) {
            offlineLoadMoreRestoreRef.current = {
                scrollHeight: el.scrollHeight,
                scrollTop: el.scrollTop,
            };
        }
        setOfflineVisibleCount(count => Math.min(count + OFFLINE_LOAD_MORE_COUNT, offlineTurns.length));
    }, [hasMoreOfflineTurns, offlineTurns.length]);

    useLayoutEffect(() => {
        const restore = offlineLoadMoreRestoreRef.current;
        const el = scrollRef.current;
        if (!restore || !el) return;
        el.scrollTop = restore.scrollTop + (el.scrollHeight - restore.scrollHeight);
        offlineLoadMoreRestoreRef.current = null;
    }, [visibleOfflineTurns.length]);

    const handleOfflinePointerDown = (e: React.PointerEvent, target: OfflineActionTarget) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        e.preventDefault();
        const anchor = { x: e.clientX, y: e.clientY };
        startPosRef.current = anchor;
        longPressTriggeredRef.current = false;
        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = setTimeout(() => {
            longPressTriggeredRef.current = true;
            openOfflineContextMenu(target, anchor);
            longPressTimerRef.current = null;
        }, 500);
    };

    const handleOfflineEditStart = (turn: ChatOfflineTurn, role: OfflineActionTarget["role"]) => {
        setActiveOfflineTarget(null);
        setEditingOfflineTarget({ turnId: turn.id, role });
        setEditingOfflineContent(role === "user" ? turn.userContent : formatOfflineTurnXml(turn));
    };

    const openStoryEntry = async (migration: "summary" | "branch" | "none") => {
        if (session.isGroup) {
            window.dispatchEvent(new CustomEvent("open-app", { detail: { appId: "story" } }));
            return;
        }
        try {
            await hydrateStoryStorage();
            const characterId = session.contactId;
            const mainSession = loadStorySessionsForOwner("single", characterId)
                .find((item) => (item.branchId || "main") === "main")
                || createOrGetStorySession(characterId, { ownerType: "single", ownerId: characterId, branchId: "main" });
            const turns = loadChatOfflineTurns(session.id);
            let targetSession = mainSession;
            if (migration === "summary") {
                preserveChatOfflineSummaries(session.id);
                clearChatOfflineTurns(session.id);
            } else if (migration === "branch" && turns.length) {
                const now = new Date();
                const branchName = `旧线下记录 ${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
                targetSession = createOrGetStorySession(characterId, {
                    ownerType: "single",
                    ownerId: characterId,
                    participantIds: [characterId],
                    branchId: `offline_migration_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                    branchName,
                    inheritRecentMemory: true,
                    independentStory: false,
                    baseSession: mainSession,
                });
                const migratedMessages: StoryMessage[] = turns.flatMap((turn, index) => {
                    const baseTime = new Date(turn.createdAt).getTime();
                    const userCreatedAt = Number.isFinite(baseTime) ? new Date(baseTime).toISOString() : turn.createdAt;
                    const assistantCreatedAt = Number.isFinite(baseTime) ? new Date(baseTime + 1).toISOString() : turn.createdAt;
                    return [
                        {
                            id: `story_offline_user_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 6)}`,
                            sessionId: targetSession.id,
                            role: "user" as const,
                            rawContent: turn.userContent,
                            createdAt: userCreatedAt,
                        },
                        {
                            id: `story_offline_assistant_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 6)}`,
                            sessionId: targetSession.id,
                            role: "assistant" as const,
                            rawContent: turn.assistantContent,
                            storySummary: turn.summary || undefined,
                            createdAt: assistantCreatedAt,
                        },
                    ];
                });
                replaceStoryMessages(targetSession.id, migratedMessages);
                const last = migratedMessages[migratedMessages.length - 1];
                if (last) {
                    updateStorySession(targetSession.id, {
                        lastMessageId: last.id,
                        lastMessagePreview: last.rawContent.replace(/\s+/g, " ").trim().slice(0, 64),
                        lastMessageAt: last.createdAt,
                        updatedAt: last.createdAt,
                    });
                }
                clearChatOfflineTurns(session.id);
            }
            saveStoryLaunchTarget(targetSession);
            setStoryEntryMigrationOpen(false);
            setOfflineTurns([]);
            window.dispatchEvent(new CustomEvent("open-app", { detail: { appId: "story" } }));
        } catch (error) {
            showChatToast(error instanceof Error ? error.message : "进入剧情失败，请稍后再试");
        }
    };

    const toggleOfflineMode = () => {
        if (storyEntryEnabled && !offlineMode) {
            if (isGenerating) {
                showChatToast("请先等待对方回复");
                return;
            }
            const turns = loadChatOfflineTurns(session.id);
            if (turns.length) setStoryEntryMigrationOpen(true);
            else void openStoryEntry("none");
            return;
        }
        if (!offlineMode && isGenerating) {
            showChatToast("请先等待对方回复");
            return;
        }
        if (offlineMode && isOfflineGenerating) {
            showChatToast("线下回复生成中");
            return;
        }
        cancelFollowUp(session.id);
        setShowPlusMenu(false);
        setShowEmojiPanel(false);
        setShowStickerPanel(false);
        setShowDanmakuPanel(false);
        setRichModal(null);
        setQuotingMessage(null);
        setActiveOfflineTarget(null);
        setOfflineTurns(loadChatOfflineTurns(session.id));
        setOfflineVisibleCount(OFFLINE_INITIAL_LOAD);
        setOfflineImmersive(false);
        setOfflineMode(prev => {
            const next = !prev;
            kvSet(CHAT_OFFLINE_MODE_PREFIX + session.id, next ? "1" : "0");
            return next;
        });
    };

    const toggleTheaterMode = () => {
        setShowPlusMenu(false);
        setShowEmojiPanel(false);
        setShowStickerPanel(false);
        setShowDanmakuPanel(false);
        setTheaterMode(prev => {
            const next = !prev;
            if (next) kvSet(CHAT_THEATER_MODE_PREFIX + session.id, "1");
            else kvRemove(CHAT_THEATER_MODE_PREFIX + session.id);
            return next;
        });
    };

    const closeTheaterMode = () => {
        kvRemove(CHAT_THEATER_MODE_PREFIX + session.id);
        setTheaterMode(false);
    };

    const handleOfflineSend = (inputText: string): boolean => {
        if (isOfflineGenerating) {
            showChatToast("线下回复生成中");
            return false;
        }
        const currentText = inputText.trim();
        // 空输入表示「继续生成」：不新增用户消息，直接让角色接着回复

        cancelFollowUp(session.id);
        setShowPlusMenu(false);
        setShowEmojiPanel(false);
        setShowStickerPanel(false);
        setShowDanmakuPanel(false);
        setShowOfflineImagePanel(false);
        setRichModal(null);
        setPendingOfflineUserText(currentText);
        offlineGenerationInputRef.current = currentText;
        // 新一轮生成开始：作废上一轮失败回填的草稿，避免回复成功后又把旧文本塞回输入框
        setOfflineDraftRestore(null);
        setIsOfflineGenerating(true);
        offlineStreamAccumRef.current = "";
        setOfflineStreamPreview(null);
        const offlineRun = createOfflineGenerationRun(session.id);
        const offlineRunId = offlineRun.runId;
        const isCurrentOfflineRun = () => isOfflineGenerationRunActive(session.id, offlineRunId);

        void (async () => {
            let turnSaved = false;
            try {
                // 围观群：输入内容作为情景旁白传给模型，不当作群成员发言
                const promptUserContent = session.isGroup && session.isSpectator && currentText
                    ? `【情景旁白（引导剧情，不需要在对话中引用）】\n${currentText}`
                    : currentText;
                const history = buildOfflinePromptHistory(offlineTurns, promptUserContent);
                // 空输入=继续生成：把当前时间、距上轮线下的间隔与最近线上聊天一起交给模型
                const continuationHint = currentText ? undefined : buildOfflineContinuationHint();
                const onOfflineDelta = (delta: string) => {
                    if (!isCurrentOfflineRun()) return;
                    offlineStreamAccumRef.current += delta;
                    // 线下预览解析合并到 rAF 下一帧：每帧最多一次全文解析+setState
                    if (offlineStreamFrameRef.current) return;
                    offlineStreamFrameRef.current = window.requestAnimationFrame(() => {
                        offlineStreamFrameRef.current = 0;
                        if (!isCurrentOfflineRun()) return;
                        const previewRaw = offlineStreamAccumRef.current;
                        const parsed = parseOfflineResponse(previewRaw, streamPreviewTagConfig.summaryTag);
                        // 流式碎片阶段 XML 标签可能未闭合：content 提取不到时，剥掉开标签残片直接显示原文；
                        // 思维链/自定义摘要标签按当前预设整块隐藏，避免生成过程中闪现（与引擎最终清洗同源）
                        const previewContent = (parsed.content
                            ? stripXmlTagBlocks(parsed.content, [streamPreviewTagConfig.summaryTag, "danmaku", ...streamPreviewTagConfig.offlineThinking])
                            : stripXmlTagBlocks(previewRaw, [streamPreviewTagConfig.summaryTag, "danmaku", ...streamPreviewTagConfig.offlineThinking])
                                .replace(/<\/?(?:content|summary|thinking|thought|think)>/gi, "")
                                .replace(/<[^>]+>/g, "")
                        ).trim();
                        // 流式阶段先隐藏 [内心]…[/内心]，生成完成后走折叠卡片展示
                        setOfflineStreamPreview({ content: extractOfflineInnerMonologue(previewContent).content, summary: parsed.summary });
                    });
                };
                const result = session.isGroup
                    ? await generateGroupOfflineChatCompletion(session, history, { signal: offlineRun.controller.signal, onStreamDelta: onOfflineDelta, continuationHint })
                    : await generateOfflineChatCompletion(session, history, { signal: offlineRun.controller.signal, onStreamDelta: onOfflineDelta, continuationHint });
                if (!isCurrentOfflineRun()) return;
                const assistantContent = result.content.trim() || result.rawText.trim();
                if (!assistantContent) throw new Error("AI 没有返回线下正文");
                if (!result.summary.trim()) showChatToast(`未提取到 <${result.summaryTag}> 摘要`);
                // 线下模式不走 splitAndSaveAIMessages，这里单独把这一轮交给情绪系统
                const emotionCharacterIds = session.isGroup
                    ? (session.participantIds || []).slice(0, 3)
                    : [session.contactId];
                for (const emotionCharacterId of emotionCharacterIds) {
                    noteEmotionReply({
                        scopeId: session.isGroup ? session.id : SOLO_EMOTION_SCOPE,
                        characterId: emotionCharacterId,
                        userText: currentText,
                        assistantText: result.rawText,
                    });
                    // 关系更新：线下模式同样按角色全局结算。
                    noteRelationshipReply({
                        characterId: emotionCharacterId,
                        userText: currentText,
                        assistantText: result.rawText,
                    });
                }
                const saved = appendChatOfflineTurn({
                    sessionId: session.id,
                    userContent: currentText,
                    assistantContent,
                    summary: result.summary.trim(),
                    summaryTag: result.summaryTag,
                    rawText: result.rawText,
                    reasoningText: result.reasoning,
                    thinkingText: result.thinking,
                    thinkingTag: result.thinkingTag,
                    innerMonologue: result.innerMonologue,
                });
                setOfflineTurns(prev => [...prev, saved]);
                turnSaved = true;
                setOfflineDraftRestore(null);
                // 生成完成时若聊天室不可见（在列表/后台），记为线下未读
                if (isChatRoomVisible()) clearChatOfflineUnread(session.id);
                else incrementChatOfflineUnread(session.id);
            } catch (error: any) {
                if (!isCurrentOfflineRun()) return;
                if (!isAbortLikeError(error)) {
                    showChatToast(`线下生成失败: ${error?.message || String(error)}`, 3000);
                }
            } finally {
                if (!finishOfflineGenerationRun(session.id, offlineRunId)) return;
                // 本轮没有成功落库（生成失败/超时/被中止）：把用户刚发的内容放回输入框，避免消息凭空消失
                if (!turnSaved) {
                    offlineTextInputRef.current?.setText(currentText);
                    setOfflineDraftRestore({ text: currentText, nonce: Date.now() });
                }
                setPendingOfflineUserText("");
                offlineGenerationInputRef.current = "";
                setIsOfflineGenerating(false);
                offlineStreamAccumRef.current = "";
                setOfflineStreamPreview(null);
            }
        })();
        return true;
    };

    /** 线下生图：按最近一段剧情生成场景 / 单人 / 合照 */
    const handleOfflineGenerateImage = async (kind: "scene" | "single" | "group") => {
        if (offlineImageBusy) return;
        // 取最近几轮剧情（含用户发言），让模型据此判断角色当前所处环境
        const rawContext = offlineTurns
            .slice(-6)
            .map(turn => [
                turn.userContent.trim() ? `用户：${turn.userContent.trim()}` : "",
                turn.assistantContent.trim(),
            ].filter(Boolean).join("\n"))
            .join("\n\n")
            .trim();
        if (!rawContext) {
            showChatToast("还没有可参考的线下剧情");
            return;
        }
        const context = rawContext.length > 3000
            ? rawContext.slice(-3000)
            : rawContext;
        const charName = character?.name || "角色";
        const canUseReference = !session.isGroup && !!session.contactId;
        const useCharacterReference = canUseReference && kind !== "scene";
        const useUserReference = canUseReference && kind === "group";

        setShowOfflineImagePanel(false);
        setOfflineImageBusy(true);
        try {
            // 先用文字模型把剧情转成画面提示词，避免把整段小说原文当成提示词
            const promptResult = await buildOfflineImagePrompt({
                characterId: session.isGroup ? undefined : session.contactId,
                characterName: charName,
                kind,
                storyText: context,
            });
            const visualPrompt = promptResult.text;
            // 提示词不合格直接失败，不再用兜底词汇生图
            if (!visualPrompt) {
                const reason = (promptResult.error || "").slice(0, 80);
                showChatToast(`画面提示词生成失败${reason ? `：${reason}` : ""}`, 3200);
                return;
            }
            const description = kind === "scene"
                ? `空镜，画面中没有任何人，只表现环境、光线与陈设。${visualPrompt}`
                : kind === "single"
                    ? `单人画面，画面中只有一个人（${charName}），人物外观与参考图保持一致。${visualPrompt}`
                    : `双人合照，画面中只有两个人（${charName}与用户），人物外观与参考图保持一致。${visualPrompt}`;
            const pending = pushChatMessage({
                sessionId: session.id,
                role: "assistant",
                content: "图片",
                mediaType: "image",
                mediaData: createPendingChatGeneratedImageData({
                    label: description,
                    useReferenceImage: useCharacterReference,
                    useUserReferenceImage: useUserReference,
                    offlineImage: kind,
                }, description),
            });
            window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId: session.id, message: pending } }));
            await generateAndApplyChatGeneratedImage(pending, session.contactId, {
                description,
                useReferenceImage: useCharacterReference,
                useUserReferenceImage: useUserReference,
            });
        } catch (error) {
            showChatToast(error instanceof Error ? error.message : "图片生成失败", 3000);
        } finally {
            setOfflineImageBusy(false);
        }
    };

    /** 线下图片：清理长按计时 */
    const clearOfflineImageLongPress = () => {
        if (offlineImageLongPressTimerRef.current !== null) {
            window.clearTimeout(offlineImageLongPressTimerRef.current);
            offlineImageLongPressTimerRef.current = null;
        }
    };

    /** 线下图片：按下开始计时，450ms 后弹出下载/删除菜单 */
    const handleOfflineImagePointerDown = (img: ChatMessage, e: React.PointerEvent) => {
        if (e.pointerType === "mouse") return;
        clearOfflineImageLongPress();
        offlineImageLongPressFiredRef.current = false;
        offlineImageLongPressStartRef.current = { x: e.clientX, y: e.clientY };
        const { clientX: x, clientY: y } = e;
        offlineImageLongPressTimerRef.current = window.setTimeout(() => {
            offlineImageLongPressTimerRef.current = null;
            offlineImageLongPressFiredRef.current = true;
            setOfflineImageMenu({ img, x, y });
            if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(10);
        }, 450);
    };

    /** 线下图片：滑动超过 10px 视为滚动，取消长按 */
    const handleOfflineImagePointerMove = (e: React.PointerEvent) => {
        const start = offlineImageLongPressStartRef.current;
        if (!start) return;
        if (Math.abs(e.clientX - start.x) > 10 || Math.abs(e.clientY - start.y) > 10) clearOfflineImageLongPress();
    };

    /** 线下图片：单击打开提示词详情（长按已弹菜单时不再触发） */
    const handleOfflineImageClick = (img: ChatMessage) => {
        if (offlineImageLongPressFiredRef.current) {
            offlineImageLongPressFiredRef.current = false;
            return;
        }
        setOfflineImageDetail(img);
    };

    /** 线下图片：下载原图 */
    const handleDownloadOfflineImage = (img: ChatMessage) => {
        if (!img.mediaUrl || typeof document === "undefined") return;
        const link = document.createElement("a");
        link.href = img.mediaUrl;
        link.download = img.mediaData?.fileName || `图片-${Date.now()}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setOfflineImageMenu(null);
    };

    /** 线下图片：删除这条图片消息 */
    const handleDeleteOfflineImage = (img: ChatMessage) => {
        deleteChatMessage(img.id);
        window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId: session.id } }));
        setOfflineImageMenu(null);
        setOfflineImageDetail(prev => (prev?.id === img.id ? null : prev));
    };

    /** 线下图片详情：按原提示词重新生成 */
    const handleRegenerateOfflineImage = async () => {
        const target = offlineImageDetail;
        if (!target || offlineImageRegenerating) return;
        const description = target.mediaData?.label?.trim();
        if (!description) {
            showChatToast("缺少生图提示词");
            return;
        }
        setOfflineImageRegenerating(true);
        try {
            await retryChatGeneratedImage(
                target,
                session.isGroup ? undefined : session.contactId,
                description,
                target.mediaData?.useReferenceImage === true,
                target.mediaData?.useUserReferenceImage === true,
            );
            setOfflineImageDetail(null);
            showChatToast("正在重新生成图片…");
        } catch (error) {
            showChatToast(error instanceof Error ? error.message : "重新生成失败", 3000);
        } finally {
            setOfflineImageRegenerating(false);
        }
    };

    // 见面预约到点由全局服务触发（桌面/其他应用也会生效），这里只负责接收线下就绪事件。

    // 点击一起听卡片封面：打开一起听界面
    useEffect(() => {
        const onOpen = (event: Event) => {
            const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
            if (detail?.sessionId !== session.id) return;
            setShowMusicPanel(true);
        };
        window.addEventListener(OPEN_LISTENING_MUSIC_EVENT, onOpen);
        return () => window.removeEventListener(OPEN_LISTENING_MUSIC_EVENT, onOpen);
    }, [session.id]);

    // 后台预约服务已在到点时生成完线下内容：同步到当前聊天室
    useEffect(() => {
        const onReady = (event: Event) => {
            const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
            if (detail?.sessionId !== session.id) return;
            setOfflineTurns(loadChatOfflineTurns(session.id));
            setOfflineVisibleCount(OFFLINE_INITIAL_LOAD);
            setOfflineMode(true);
            showChatToast("到见面时间了，角色已发来线下消息");
        };
        window.addEventListener(MEETING_OFFLINE_READY_EVENT, onReady);
        return () => window.removeEventListener(MEETING_OFFLINE_READY_EVENT, onReady);
    }, [session.id]);

    // 线下未读：聊天室可见时视为已读；被列表盖住/后台生成时累计，回到聊天自动清零
    useEffect(() => {
        const clearIfVisible = () => {
            if (!isChatRoomVisible()) return;
            if (getChatOfflineUnread(session.id) > 0) clearChatOfflineUnread(session.id);
        };
        clearIfVisible();
        const timer = window.setInterval(clearIfVisible, 4000);
        document.addEventListener("visibilitychange", clearIfVisible);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", clearIfVisible);
        };
    }, [session.id]);

    const handleOfflineEditSave = () => {
        if (!editingOfflineTarget) return;
        const content = editingOfflineContent.trim();
        const turn = offlineTurns.find(item => item.id === editingOfflineTarget.turnId);
        if (!turn) {
            setEditingOfflineTarget(null);
            setEditingOfflineContent("");
            return;
        }
        if (!content) {
            showChatToast("编辑内容不能为空");
            return;
        }

        if (editingOfflineTarget.role === "user") {
            const nextContent = applyEditTextRegex(content, 1, true);
            const updated = updateChatOfflineTurn(session.id, turn.id, { userContent: nextContent });
            if (updated) setOfflineTurns(prev => prev.map(item => item.id === updated.id ? updated : item));
            setEditingOfflineTarget(null);
            setEditingOfflineContent("");
            return;
        }

        const nextContent = applyEditTextRegex(content, 2, true);
        const parsed = parseOfflineResponse(nextContent, turn.summaryTag || "summary");
        const assistantContent = parsed.content.trim() || parsed.rawText.trim();
        if (!assistantContent) {
            showChatToast("没有解析到线下正文");
            return;
        }
        if (!parsed.summary.trim()) showChatToast(`未提取到 <${parsed.summaryTag}> 摘要`);
        // 思维链：parseOfflineResponse 已回归官方两参数（不再提取 thinking）。
        // 若该条原本带标签思维链（预设开启线下标签解析），按原标签从编辑后的正文重新提取，否则保持无。
        const editedThinking = turn.thinkingText !== undefined
            ? (extractThinkingTag(nextContent, turn.thinkingTag) || undefined)
            : undefined;
        const updated = updateChatOfflineTurn(session.id, turn.id, {
            assistantContent,
            summary: parsed.summary.trim(),
            summaryTag: parsed.summaryTag,
            rawText: parsed.rawText,
            thinkingText: editedThinking,
            thinkingTag: editedThinking !== undefined ? turn.thinkingTag : undefined,
        });
        if (updated) setOfflineTurns(prev => prev.map(item => item.id === updated.id ? updated : item));
        setEditingOfflineTarget(null);
        setEditingOfflineContent("");
    };

    const handleOfflineDeleteTurn = (turnId: string, role: OfflineActionTarget["role"] = "user") => {
        setActiveOfflineTarget(null);
        if (role === "assistant") {
            // 只删除角色气泡：清空本轮的角色内容，保留上面的用户消息
            updateChatOfflineTurn(session.id, turnId, { assistantContent: "", summary: "", rawText: "", reasoningText: "", thinkingText: "", innerMonologue: "" });
            setOfflineTurns(loadChatOfflineTurns(session.id));
            return;
        }
        setOfflineTurns(deleteChatOfflineTurn(session.id, turnId));
    };

    const handleOfflineDeleteTurnsFrom = (turnId: string, role: OfflineActionTarget["role"] = "user") => {
        setActiveOfflineTarget(null);
        if (role === "assistant") {
            // 从角色气泡开始删：本轮只清角色内容（保留用户消息），后面的轮次全部删除
            const idx = offlineTurns.findIndex(turn => turn.id === turnId);
            updateChatOfflineTurn(session.id, turnId, { assistantContent: "", summary: "", rawText: "", reasoningText: "", thinkingText: "", innerMonologue: "" });
            const nextTurn = idx >= 0 ? offlineTurns[idx + 1] : undefined;
            setOfflineTurns(nextTurn ? deleteChatOfflineTurnsFrom(session.id, nextTurn.id) : loadChatOfflineTurns(session.id));
            return;
        }
        setOfflineTurns(deleteChatOfflineTurnsFrom(session.id, turnId));
    };

    const handleOfflineRetryFrom = async (turnId: string) => {
        if (isOfflineGenerating) {
            showChatToast("线下回复生成中");
            return;
        }
        const idx = offlineTurns.findIndex(turn => turn.id === turnId);
        if (idx < 0) return;
        const targetTurn = offlineTurns[idx];
        const baseTurns = offlineTurns.slice(0, idx);
        const retryInput = targetTurn.userContent.trim();
        if (!retryInput) {
            showChatToast("这一轮没有可重试的用户输入");
            return;
        }

        cancelFollowUp(session.id);
        setActiveOfflineTarget(null);
        setShowPlusMenu(false);
        setShowEmojiPanel(false);
        setShowStickerPanel(false);
        setShowDanmakuPanel(false);
        setRichModal(null);
        saveChatOfflineTurns(session.id, baseTurns);
        setOfflineTurns(baseTurns);
        setPendingOfflineUserText(retryInput);
        offlineGenerationInputRef.current = retryInput;
        setIsOfflineGenerating(true);
        offlineStreamAccumRef.current = "";
        setOfflineStreamPreview(null);
        const offlineRun = createOfflineGenerationRun(session.id);
        const offlineRunId = offlineRun.runId;
        const isCurrentOfflineRun = () => isOfflineGenerationRunActive(session.id, offlineRunId);

        try {
            const history = buildOfflinePromptHistory(baseTurns, retryInput);
            const onOfflineDelta = (delta: string) => {
                if (!isCurrentOfflineRun()) return;
                offlineStreamAccumRef.current += delta;
                // 线下预览解析合并到 rAF 下一帧：每帧最多一次全文解析+setState（与首次发送路径对齐）
                if (offlineStreamFrameRef.current) return;
                offlineStreamFrameRef.current = window.requestAnimationFrame(() => {
                    offlineStreamFrameRef.current = 0;
                    if (!isCurrentOfflineRun()) return;
                    const previewRaw = offlineStreamAccumRef.current;
                    const parsed = parseOfflineResponse(previewRaw, streamPreviewTagConfig.summaryTag);
                    // 流式碎片阶段 XML 标签可能未闭合：content 提取不到时，剥掉开标签残片直接显示原文；
                    // 思维链/自定义摘要标签按当前预设整块隐藏，避免生成过程中闪现（与引擎最终清洗同源）
                    const previewContent = (parsed.content
                        ? stripXmlTagBlocks(parsed.content, [streamPreviewTagConfig.summaryTag, "danmaku", ...streamPreviewTagConfig.offlineThinking])
                        : stripXmlTagBlocks(previewRaw, [streamPreviewTagConfig.summaryTag, "danmaku", ...streamPreviewTagConfig.offlineThinking])
                            .replace(/<\/?(?:content|summary|thinking|thought|think)>/gi, "")
                            .replace(/<[^>]+>/g, "")
                    ).trim();
                    // 流式阶段先隐藏 [内心]…[/内心]，生成完成后走折叠卡片展示
                    setOfflineStreamPreview({ content: extractOfflineInnerMonologue(previewContent).content, summary: parsed.summary });
                });
            };
            const result = session.isGroup
                ? await generateGroupOfflineChatCompletion(session, history, { signal: offlineRun.controller.signal, onStreamDelta: onOfflineDelta })
                : await generateOfflineChatCompletion(session, history, { signal: offlineRun.controller.signal, onStreamDelta: onOfflineDelta });
            if (!isCurrentOfflineRun()) return;
            const assistantContent = result.content.trim() || result.rawText.trim();
            if (!assistantContent) throw new Error("AI 没有返回线下正文");
            if (!result.summary.trim()) showChatToast(`未提取到 <${result.summaryTag}> 摘要`);
            const saved = appendChatOfflineTurn({
                sessionId: session.id,
                userContent: retryInput,
                assistantContent,
                summary: result.summary.trim(),
                summaryTag: result.summaryTag,
                rawText: result.rawText,
                reasoningText: result.reasoning,
                thinkingText: result.thinking,
                thinkingTag: result.thinkingTag,
                innerMonologue: result.innerMonologue,
            });
            setOfflineTurns([...baseTurns, saved]);
            if (isChatRoomVisible()) clearChatOfflineUnread(session.id);
            else incrementChatOfflineUnread(session.id);
        } catch (error: any) {
            if (!isCurrentOfflineRun() || isAbortLikeError(error)) return;
            offlineTextInputRef.current?.setText(retryInput);
            showChatToast(`线下重试失败: ${error?.message || String(error)}`, 3000);
        } finally {
            if (!finishOfflineGenerationRun(session.id, offlineRunId)) return;
            setPendingOfflineUserText("");
            offlineGenerationInputRef.current = "";
            setIsOfflineGenerating(false);
            offlineStreamAccumRef.current = "";
            setOfflineStreamPreview(null);
        }
    };

    const handleRetry = async (msgId: string, retryInstruction?: string) => {
        if (isGeneratingRef.current) return;
        const msgIndex = messages.findIndex(m => m.id === msgId);
        if (msgIndex === -1 || messages[msgIndex].role !== "assistant") return;

        const contextMessages = messages.slice(0, msgIndex);

        // Delete this message and everything after it
        deleteChatMessagesFrom(msgId);
        // 重新生成前先把这一轮的情绪回滚，避免旧回复的影响叠加在新回复上
        revertEmotionForDeletedMessages(messages.slice(msgIndex).map(m => m.id), messages);
        setMessages(prev => prev.slice(0, msgIndex));
        setActiveMessageId(null);

        // Cancel any pending follow-up for this session
        cancelFollowUp(session.id);

        await runManagedGeneration({
            history: contextMessages,
            errorPrefix: "重试失败",
            onDecline: triggerReply,
            retryInstruction,
        });
    };

    const handleRetractMessage = (msgId: string) => {
        retractChatMessage(msgId);
        setMessages(prev => prev.map(m => m.id === msgId ? { ...m, isRetracted: true } : m));
        setActiveMessageId(null);
    };

    const handleEditMessageStart = (msg: ChatMessage) => {
        setEditingResponseBatchId(null);
        setEditingResponseRoundId(null);
        setEditingResponseContent("");
        setEditingMessageId(msg.id);
        // 语音条的文字存在 mediaData.label 里，content 是空的
        setEditingContent(msg.mediaType === "audio" ? (msg.mediaData?.label || msg.content) : msg.content);
        setActiveMessageId(null);
    };

    const handleEditMessageSave = () => {
        if (!editingMessageId || !editingContent.trim()) {
            setEditingMessageId(null);
            setEditingContent("");
            return;
        }

        const originalMessage = messages.find(m => m.id === editingMessageId) || loadChatMessages(session.id).find(m => m.id === editingMessageId);
        const isEditingSystemInstruction = originalMessage ? isSystemInstructionMessage(originalMessage) : false;
        const placement = originalMessage?.role === "user" ? 1 : 2;
        const nextContent = isEditingSystemInstruction
            ? editingContent.trim()
            : applyEditTextRegex(editingContent.trim(), placement, false);
        if (originalMessage?.mediaType === "audio") {
            // 语音条的显示文字和 AI 上下文都读 mediaData.label，改 content 不生效；
            // synthesizedFromText 保留旧值，AI 语音会因文字不一致自动重新合成
            const nextMediaData = { ...originalMessage.mediaData, label: nextContent };
            updateMessageMediaData(editingMessageId, nextMediaData);
            setMessages(prev => prev.map(m => m.id === editingMessageId ? { ...m, mediaData: nextMediaData } : m));
        } else {
            editChatMessage(editingMessageId, nextContent);
            setMessages(prev => prev.map(m => m.id === editingMessageId ? { ...m, content: nextContent } : m));
        }
        setEditingMessageId(null);
        setEditingContent("");
        const ta = document.querySelector<HTMLTextAreaElement>(".chat-input-textarea");
        if (ta) ta.style.height = "auto";
    };

    const normalizeEditedAssistantParts = (
        parts: ReturnType<typeof parseAIResponse>["parts"],
        senderNameOverride?: string,
        options?: { omitHandledFinancialActions?: boolean },
    ) => {
        return parts.flatMap(part => {
            if (part.mediaType === "music") {
                const title = part.mediaData?.musicTitle || part.mediaData?.label || "未知歌曲";
                const artist = part.mediaData?.musicArtist ? `-${part.mediaData.musicArtist}` : "";
                return [{ content: `[音乐:${title}${artist}]` }];
            }
            if (part.mediaType === "voice_call") {
                return [{ content: "[我发起了语音通话]" }];
            }
            if (part.mediaType === "video_call") {
                return [{ content: "[我发起了视频通话]" }];
            }
            if (
                options?.omitHandledFinancialActions &&
                (
                    part.mediaType === "accept_red_packet" ||
                    part.mediaType === "decline_red_packet" ||
                    part.mediaType === "accept_transfer" ||
                    part.mediaType === "decline_transfer" ||
                    part.mediaType === "accept_payment_request" ||
                    part.mediaType === "decline_payment_request"
                )
            ) {
                return [];
            }
            if (part.mediaType === "accept_red_packet") {
                return [{ content: "[领取红包]" }];
            }
            if (part.mediaType === "decline_red_packet") {
                return [{ content: "[拒收红包]" }];
            }
            if (part.mediaType === "accept_transfer") {
                return [{ content: "[领取转账]" }];
            }
            if (part.mediaType === "decline_transfer") {
                return [{ content: "[拒收转账]" }];
            }
            if (part.mediaType === "accept_payment_request") {
                return [{ content: "[接受代付]" }];
            }
            if (part.mediaType === "decline_payment_request") {
                return [{ content: "[拒绝代付]" }];
            }
            if (part.mediaType === "poke") {
                const sender = (part.mediaData?.pokeSender === "我" ? senderNameOverride : part.mediaData?.pokeSender)
                    || senderNameOverride
                    || (character?.name || "对方");
                const target = part.mediaData?.pokeTarget || (userIdentity?.name || "你");
                return [{
                    content: `${sender} 拍了拍 ${target}`,
                    mediaType: "poke" as const,
                    mediaData: { pokeSender: sender, pokeTarget: target },
                }];
            }
            return [part];
        }).filter(part => part.mediaType || part.content.trim());
    };

    const handleEditResponseStart = (msg: ChatMessage) => {
        if (session.isGroup && msg.responseRoundId && msg.editableResponseText) {
            setEditingMessageId(null);
            setEditingContent("");
            setEditingResponseBatchId(null);
            setEditingResponseRoundId(msg.responseRoundId);
            setEditingResponseContent(msg.editableResponseText);
            setActiveMessageId(null);
            return;
        }
        if (!msg.responseBatchId || !msg.rawResponseText) {
            handleEditMessageStart(msg);
            return;
        }
        setEditingMessageId(null);
        setEditingContent("");
        setEditingResponseBatchId(msg.responseBatchId);
        setEditingResponseRoundId(null);
        setEditingResponseContent(msg.rawResponseText);
        setActiveMessageId(null);
    };

    const handleEditResponseSave = () => {
        if (!editingResponseContent.trim()) {
            setEditingResponseBatchId(null);
            setEditingResponseRoundId(null);
            setEditingResponseContent("");
            return;
        }

        const editedResponseContent = applyEditTextRegex(editingResponseContent.trim(), 2, false);

        if (session.isGroup && editingResponseRoundId) {
            const storedMessages = loadChatMessages(session.id);
            const roundMessages = storedMessages.filter(msg => msg.responseRoundId === editingResponseRoundId);
            if (roundMessages.length === 0) {
                showChatToast("没有找到这轮群聊回复");
                setEditingResponseRoundId(null);
                setEditingResponseContent("");
                return;
            }

            const firstRoundIndex = storedMessages.findIndex(msg => msg.id === roundMessages[0].id);
            const stateCutoff = storedMessages[firstRoundIndex];

            const nameToId = new Map<string, string>();
            groupCharacters.forEach((groupCharacter) => {
                nameToId.set(groupCharacter.name, groupCharacter.id);
            });
            if (!hasKnownGroupSenderPrefix(editedResponseContent)) {
                showChatToast("群聊编辑内容需要保留 [角色名]: 前缀");
                return;
            }
            const segments = parseGroupChatResponse(editedResponseContent, nameToId);
            if (segments.length === 0) {
                showChatToast("没有识别到可编辑的群聊成员前缀");
                return;
            }

            const replacementMessages: Array<{
                content: string;
                mediaType?: ChatMessage["mediaType"];
                mediaData?: ChatMessage["mediaData"];
                rawResponseText?: string;
                responseBatchId?: string;
                statusPanel?: string;
                statusRegionMode?: "custom";
                innerMonologue?: string;
                stateValues?: StateValue[];
                freshStateValues?: StateValue[];
                senderCharacterId?: string;
                senderName?: string;
            }> = [];

            const currentStateByCharacter = new Map<string, StateValue[]>();
            const getCurrentStateForCharacter = (characterId: string): StateValue[] => {
                const cached = currentStateByCharacter.get(characterId);
                if (cached) return cached;
                const latest = getLatestCharacterStateValues(characterId, stateCutoff ? { before: stateCutoff } : undefined);
                currentStateByCharacter.set(characterId, latest);
                return latest;
            };
            for (const segment of segments) {
                const responseBatchId = createResponseBatchId();
                const { parts: rawParts, stateValues, freshStateValues, statusPanel, innerMonologue } = parseAIResponse(segment.responseText, getCurrentStateForCharacter(segment.characterId));
                const parts = stripInvalidStickerParts(rawParts, segment.characterId);
                const normalizedParts = normalizeEditedAssistantParts(parts, segment.characterName, {
                    omitHandledFinancialActions: true,
                });
                let attachedState = false;
                for (const part of normalizedParts) {
                    if (!part.content.trim() && !part.mediaType && (!(statusPanel || innerMonologue) || attachedState)) continue;
                    // 面板只挂到能显示它的正常气泡上（拍一拍/通话留痕是系统小字）
                    const attachHere = !attachedState && canCarryFoldedPanel(part);
                    replacementMessages.push({
                        content: part.content,
                        mediaType: part.mediaType,
                        mediaData: part.mediaData,
                        rawResponseText: segment.responseText,
                        responseBatchId,
                        statusPanel: attachHere && statusPanel ? statusPanel : undefined,
                        statusRegionMode: customStatusActive && attachHere && statusPanel ? "custom" as const : undefined,
                        innerMonologue: attachHere && innerMonologue ? innerMonologue : undefined,
                        stateValues: attachHere && stateValues.length > 0 ? stateValues : undefined,
                        freshStateValues: attachHere ? freshStateValues : undefined,
                        senderCharacterId: segment.characterId,
                        senderName: segment.characterName,
                    });
                    if (attachHere) attachedState = true;
                }
                if (!attachedState && (statusPanel || innerMonologue || stateValues.length > 0)) {
                    replacementMessages.push({
                        content: "",
                        rawResponseText: segment.responseText,
                        responseBatchId,
                        statusPanel,
                        statusRegionMode: customStatusActive && statusPanel ? "custom" as const : undefined,
                        innerMonologue,
                        stateValues: stateValues.length > 0 ? stateValues : undefined,
                        freshStateValues,
                        senderCharacterId: segment.characterId,
                        senderName: segment.characterName,
                    });
                    attachedState = true;
                }
                const toolCallContent = extractTextToolDirectiveText(segment.responseText);
                if (toolCallContent) {
                    replacementMessages.push({
                        content: toolCallContent,
                        mediaType: "tool_call",
                        responseBatchId,
                        senderCharacterId: segment.characterId,
                        senderName: segment.characterName,
                    });
                }
                if (stateValues.length > 0) {
                    currentStateByCharacter.set(segment.characterId, stateValues);
                }
            }

            if (replacementMessages.length === 0) {
                showChatToast("编辑后的群聊回复没有可显示内容");
                return;
            }

            replaceGroupResponseRound(
                session.id,
                editingResponseRoundId,
                editedResponseContent,
                replacementMessages,
            );
            syncMessagesFromStorage();
            setEditingResponseBatchId(null);
            setEditingResponseRoundId(null);
            setEditingResponseContent("");
            setActiveMessageId(null);
            return;
        }

        if (!editingResponseBatchId) {
            setEditingResponseBatchId(null);
            setEditingResponseRoundId(null);
            setEditingResponseContent("");
            return;
        }

        const storedMessages = loadChatMessages(session.id);
        const batchMessages = storedMessages.filter(msg => msg.responseBatchId === editingResponseBatchId);
        if (batchMessages.length === 0) {
            showChatToast("没有找到这次回复的原始内容");
            setEditingResponseBatchId(null);
            setEditingResponseRoundId(null);
            setEditingResponseContent("");
            return;
        }

        const firstBatchIndex = storedMessages.findIndex(msg => msg.id === batchMessages[0].id);
        const stateCutoff = storedMessages[firstBatchIndex];
        const previousState = session.isGroup
            ? getLatestStateValues(session.id)
            : getLatestCharacterStateValues(session.contactId, stateCutoff ? { before: stateCutoff } : undefined);

        const { parts: rawParts, stateValues, freshStateValues, statusPanel, innerMonologue } = parseAIResponse(editedResponseContent, previousState);
        const parts = stripInvalidStickerParts(rawParts);
        const normalizedParts = normalizeEditedAssistantParts(parts);
        if (normalizedParts.length === 0 && (statusPanel || innerMonologue)) {
            normalizedParts.push({ content: "" });
        }
        if (normalizedParts.length === 0) {
            showChatToast("编辑后的回复没有可显示内容");
            return;
        }
        // 面板挂到第一条能显示它的消息上（编辑后第一条可能是拍一拍或通话留痕，
        // 那类系统小字不显示面板）；全是系统样式时补空消息驮面板
        let metaPartIndex = normalizedParts.findIndex(canCarryFoldedPanel);
        if (metaPartIndex === -1) {
            if (statusPanel || innerMonologue || stateValues.length > 0) {
                normalizedParts.push({ content: "" });
                metaPartIndex = normalizedParts.length - 1;
            } else {
                metaPartIndex = 0;
            }
        }

        // 编辑只改文字，不改这批消息生成时所处的状态栏模式——沿用原戳，
        // 否则编辑一次就退回原生渲染，而且切回原生后再编辑又会反向串档。
        const originalStatusRegionMode = batchMessages.find(m => m.statusRegionMode === "custom")?.statusRegionMode;

        replaceResponseBatchWithParts(
            session.id,
            editingResponseBatchId,
            editedResponseContent,
            normalizedParts,
            {
                statusPanel,
                statusRegionMode: originalStatusRegionMode,
                innerMonologue,
                stateValues: stateValues.length > 0 ? stateValues : undefined,
                freshStateValues,
                metaPartIndex,
                toolCallContent: extractTextToolDirectiveText(editedResponseContent),
            },
        );
        syncMessagesFromStorage();
        setEditingResponseBatchId(null);
        setEditingResponseRoundId(null);
        setEditingResponseContent("");
        setActiveMessageId(null);
    };

    const handleMessagePointerDown = (e: React.PointerEvent, msgId: string) => {
        if (isMultiSelectMode) return;
        // Prevent right click from triggering the timer, as it has its own context menu handler
        if (e.pointerType === 'mouse' && e.button !== 0) return;

        // Prevent text selection on long press
        e.preventDefault();

        const anchor = { x: e.clientX, y: e.clientY };
        startPosRef.current = anchor;
        longPressTriggeredRef.current = false;

        if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = setTimeout(() => {
            longPressTriggeredRef.current = true;
            openMessageContextMenu(msgId, anchor);
            longPressTimerRef.current = null;
        }, 500); // 500ms long press
    };

    const handleMessagePointerUp = (e: React.PointerEvent) => {
        startPosRef.current = null;
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
        // If a long press just triggered, stop the event from becoming a click
        if (longPressTriggeredRef.current) {
            e.stopPropagation();
            e.preventDefault();
            longPressTriggeredRef.current = false;
        }
    };

    const handleMessagePointerCancel = () => {
        startPosRef.current = null;
        longPressTriggeredRef.current = false;
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
    };

    // ── 左滑消息 = 引用该消息 ──
    const swipeQuoteRef = useRef<{ id: string; x: number; y: number; triggered: boolean } | null>(null);
    const suppressSwipeClickRef = useRef(false);
    const SWIPE_QUOTE_THRESHOLD = 48;

    const findSwipedMessageId = (target: EventTarget | null): string | null => {
        if (!(target instanceof Element)) return null;
        const wrapper = target.closest('[id^="message-"]');
        return wrapper ? wrapper.id.slice("message-".length) : null;
    };

    const triggerSwipeQuote = (swipe: { id: string; x: number; y: number; triggered: boolean }) => {
        const target = projectedMessages.find(item => item.id === swipe.id)
            || messages.find(item => item.id === swipe.id);
        if (!target) {
            swipeQuoteRef.current = null;
            return;
        }
        swipe.triggered = true;
        suppressSwipeClickRef.current = true;
        window.setTimeout(() => { suppressSwipeClickRef.current = false; }, 300);
        // 取消长按计时，避免左滑后又被当作长按弹出菜单
        startPosRef.current = null;
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
        // 桌面端拖拽会顺带选中文字，这里清掉选区
        window.getSelection()?.removeAllRanges();
        setContextMenuAnchor(null);
        setActiveMessageId(null);
        setQuotingMessage(target);
        if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(10);
    };

    const handleSwipeQuoteDown = (e: React.PointerEvent) => {
        if (isMultiSelectMode) return;
        if (e.pointerType === "mouse" && e.button !== 0) return;
        const id = findSwipedMessageId(e.target);
        if (!id) return;
        swipeQuoteRef.current = { id, x: e.clientX, y: e.clientY, triggered: false };
    };

    const handleSwipeQuoteMove = (e: React.PointerEvent) => {
        const swipe = swipeQuoteRef.current;
        if (!swipe || swipe.triggered) return;
        const dx = e.clientX - swipe.x;
        const dy = e.clientY - swipe.y;
        // 纵向位移过大视为滚动列表，放弃左滑引用
        if (Math.abs(dy) > 40) {
            swipeQuoteRef.current = null;
            return;
        }
        if (dx > -SWIPE_QUOTE_THRESHOLD) return;
        triggerSwipeQuote(swipe);
    };

    // 松手时兜底：快速左滑可能收不到中间的 pointermove
    const handleSwipeQuoteEnd = (e: React.PointerEvent) => {
        const swipe = swipeQuoteRef.current;
        swipeQuoteRef.current = null;
        if (!swipe || swipe.triggered) return;
        const dx = e.clientX - swipe.x;
        const dy = e.clientY - swipe.y;
        if (dx <= -SWIPE_QUOTE_THRESHOLD && Math.abs(dy) <= 40) triggerSwipeQuote(swipe);
    };

    const deleteWeixinCloudBeforeLocal = async (
        targetMessages: ChatMessage[],
        applyLocalDelete: () => void,
        successText?: string,
    ) => {
        if (cloudDeletePending) {
            showChatToast("正在删除云端记录，请稍候");
            return;
        }
        const cloudTargetCount = getWeixinCloudDeleteTargetCount(targetMessages);
        if (cloudTargetCount <= 0) {
            applyLocalDelete();
            if (successText) showChatToast(successText);
            return;
        }

        setCloudDeletePending({ count: cloudTargetCount });
        try {
            const deletedCount = await withTimeout(
                deleteWeixinCloudMessagesFromCloud(targetMessages),
                WEIXIN_CLOUD_DELETE_TIMEOUT_MS,
                "云端删除超时，请检查网络后重试。",
            );
            if (deletedCount < cloudTargetCount) {
                throw new Error("云端记录没有完全删除，请检查同步设置后重试。");
            }
            applyLocalDelete();
            if (successText) showChatToast(successText);
            // 删消息对象只解决"消息目录"这一半：删掉的历史早就烘焙进云端运行包的
            // bakedHistory 里，不重烘焙的话云端助手（微信）照样记得刚删的内容。
            // 事件监听那条重同步是 3 秒防抖，这里显式先跑；成功无感，失败必须报。
            void syncAllWeixinBotRuntimesToCloud()
                .catch(() => {
                    emitWeixinSyncToast("微信运行包同步失败：角色可能还记得刚删的内容，请到「设置 → 微信」手动同步运行包。", { id: "weixin-runtime", duration: 4500 });
                });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            showChatToast(`云端删除失败：${message}`, 3500);
        } finally {
            setCloudDeletePending(null);
        }
    };

    /**
     * 删掉消息后回滚那一轮的情绪。
     * 被删的是角色消息时，回滚到它前面最近的那条用户消息（情绪的锚点）。
     */
    const revertEmotionForDeletedMessages = (
        deletedIds: string[],
        pool?: ReturnType<typeof loadChatMessages>,
    ) => {
        if (!session) return;
        const stored = pool ?? loadChatMessages(session.id);
        const scopeId = session.isGroup ? session.id : SOLO_EMOTION_SCOPE;
        const characterIds = session.isGroup ? (session.participantIds ?? []) : [session.contactId];
        for (const messageId of deletedIds) {
            const index = stored.findIndex(msg => msg.id === messageId);
            const msg = index >= 0 ? stored[index] : null;
            let anchorId = messageId;
            if (msg && msg.role !== "user") {
                anchorId = "";
                for (let i = index - 1; i >= 0; i -= 1) {
                    if (stored[i].role === "user") {
                        anchorId = stored[i].id;
                        break;
                    }
                }
            }
            if (!anchorId) continue;
            for (const characterId of characterIds) {
                revertEmotionForMessage(scopeId, characterId, anchorId);
            }
        }
    };

    const handleDeleteMessage = (msgId: string) => {
        if (isTransientMessage(msgId)) {
            removeTransientMessage(msgId);
            setActiveMessageId(null);
            return;
        }
        setActiveMessageId(null);
        const pool = loadChatMessages(session.id);
        const targetMsg = pool.find(m => m.id === msgId);
        if (!targetMsg) return;
        void deleteWeixinCloudBeforeLocal([targetMsg], () => {
            deleteChatMessage(msgId);
            revertEmotionForDeletedMessages([msgId], pool);
            syncMessagesFromStorage();
        });
    };

    const handleDeleteMessagesFrom = (msgId: string) => {
        if (isTransientMessage(msgId)) {
            setTransientMessages(prev => {
                const idx = prev.findIndex(m => m.id === msgId);
                return idx >= 0 ? prev.slice(0, idx) : prev;
            });
            setActiveMessageId(null);
            return;
        }
        setActiveMessageId(null);
        const storedMessages = loadChatMessages(session.id);
        const targetMsg = storedMessages.find(m => m.id === msgId);
        if (!targetMsg) return;
        const targetMessages = storedMessages.filter(m => (
            m.sessionId === session.id && compareChatMessages(m, targetMsg) >= 0
        ));
        void deleteWeixinCloudBeforeLocal(targetMessages, () => {
            deleteChatMessagesFrom(msgId);
            revertEmotionForDeletedMessages(targetMessages.map(m => m.id), storedMessages);
            syncMessagesFromStorage();
        });
    };

    // ── 从对话中提取日程 ──
    const [scheduleDrafts, setScheduleDrafts] = useState<ConversationScheduleDraft[] | null>(null);
    const [scheduleExtracting, setScheduleExtracting] = useState(false);
    // 这条日程可能要同时记到多个角色的日历里
    const [scheduleCharacters, setScheduleCharacters] = useState<Character[]>([]);
    const [scheduleTargetIds, setScheduleTargetIds] = useState<string[]>([]);
    const toggleScheduleTarget = (characterId: string) => {
        setScheduleTargetIds(prev => (
            prev.includes(characterId) ? prev.filter(id => id !== characterId) : [...prev, characterId]
        ));
    };
    /** 编辑提取出来的日程草稿（日期/时间/地点） */
    const updateScheduleDraft = (index: number, patch: Partial<ConversationScheduleDraft>) => {
        setScheduleDrafts(prev => prev ? prev.map((item, i) => (i === index ? { ...item, ...patch } : item)) : prev);
    };

    type ScheduleConflict = {
        characterId: string;
        characterName: string;
        weekStart: string;
        itemId: string;
        date: string;
        startTime: string;
        endTime: string;
        title: string;
    };
    const [scheduleConflicts, setScheduleConflicts] = useState<ScheduleConflict[] | null>(null);

    /** 检查所选角色在该时间段是否已有日程 */
    const findScheduleConflicts = (): ScheduleConflict[] => {
        if (!scheduleDrafts || scheduleDrafts.length === 0) return [];
        const conflicts: ScheduleConflict[] = [];
        for (const characterId of scheduleTargetIds) {
            const characterName = scheduleCharacters.find(item => item.id === characterId)?.name || "角色";
            for (const draft of scheduleDrafts) {
                const weekStart = getWeekStartIso(new Date(`${draft.date}T00:00:00`));
                const plan = loadCalendarWeekPlan("character", characterId, weekStart);
                for (const existing of plan?.items ?? []) {
                    if (existing.date !== draft.date) continue;
                    if (draft.startTime < existing.endTime && draft.endTime > existing.startTime) {
                        conflicts.push({
                            characterId,
                            characterName,
                            weekStart,
                            itemId: existing.id,
                            date: existing.date,
                            startTime: existing.startTime,
                            endTime: existing.endTime,
                            title: existing.title,
                        });
                    }
                }
            }
        }
        return conflicts;
    };

    const extractScheduleFromText = async (conversationText: string) => {
        closeContextMenu();
        if (!character) {
            showChatToast("当前会话没有关联角色，无法添加日程");
            return;
        }
        if (!conversationText.trim()) {
            showChatToast("没有可分析的对话内容");
            return;
        }
        if (scheduleExtracting) return;
        setScheduleExtracting(true);
        showChatToast("正在分析对话中的约定…");
        try {
            const result = await extractScheduleItemsFromConversation("character", character.id, conversationText);
            if (!result.success || !result.items?.length) {
                showChatToast(result.error || "没有识别到明确的约定或计划");
                return;
            }
            const allCharacters = loadCharacters();
            setScheduleCharacters(allCharacters);
            setScheduleTargetIds(character && allCharacters.some(item => item.id === character.id) ? [character.id] : []);
            setScheduleDrafts(result.items);
        } catch (error) {
            showChatToast(error instanceof Error ? error.message : "分析对话失败");
        } finally {
            setScheduleExtracting(false);
        }
    };

    /** 线上消息：取被点消息前后的对话作为分析上下文 */
    const handleAddScheduleFromMessage = (m: ChatMessage) => {
        const index = messages.findIndex(item => item.id === m.id);
        const end = index < 0 ? messages.length : Math.min(messages.length, index + 2);
        const start = Math.max(0, (index < 0 ? messages.length : index) - 8);
        const roleName = (role: string) => (role === "user" ? "我" : character?.name || "对方");
        const text = messages
            .slice(start, end)
            .filter(item => typeof item.content === "string" && item.content.trim())
            .map(item => `${roleName(item.role)}：${stripXmlTagBlocks(item.content, ["thinking", "reasoning"])}`)
            .join("\n");
        void extractScheduleFromText(text);
    };

    /** 线下轮次：取最近两轮 + 当前轮 */
    const handleAddScheduleFromOfflineTurn = (turn: ChatOfflineTurn) => {
        const index = offlineTurns.findIndex(item => item.id === turn.id);
        const end = index < 0 ? offlineTurns.length : index + 1;
        const start = Math.max(0, (index < 0 ? offlineTurns.length : index) - 2);
        const text = offlineTurns
            .slice(start, end)
            .map(item => `我：${item.userContent}\n${character?.name || "对方"}：${item.assistantContent}`)
            .join("\n");
        void extractScheduleFromText(text);
    };

    /** 聊天发帖：把截止被点消息的最近 20 条对话整理成纯文本 */
    /** 拼出发帖用的聊天记录：用户一侧标成「用户」，避免模型把用户的话当成发帖人本人说的 */
    const buildForumPostTranscript = (m: ChatMessage) => {
        const index = messages.findIndex(item => item.id === m.id);
        const end = index < 0 ? messages.length : index + 1;
        const speakerName = (item: ChatMessage) => {
            if (item.role === "user") return "用户";
            if (session.isGroup) {
                const sender = item.senderCharacterId ? groupCharMap.get(item.senderCharacterId) : undefined;
                return item.senderName || sender?.name || "对方";
            }
            return character?.name || "对方";
        };
        return messages
            .slice(Math.max(0, end - 20), end)
            .filter(item => (item.role === "user" || item.role === "assistant") && typeof item.content === "string" && item.content.trim())
            .map(item => `${speakerName(item)}：${stripXmlTagBlocks(item.content, ["thinking", "reasoning"]).replace(/\s+/g, " ").trim().slice(0, 400)}`)
            .join("\n");
    };

    const resetForumPost = () => {
        forumPostSeqRef.current += 1;
        setForumPostTranscript("");
        setForumPostStage(null);
        setForumPostDraft(null);
        setForumPostBusy(false);
        setForumPostCharacterId("");
    };

    const startForumPost = (m: ChatMessage) => {
        setActiveMessageId(null);
        setContextMenuAnchor(null);
        setForumPostTranscript(buildForumPostTranscript(m).trim());
        setForumPostRole(forumPostCandidates.length ? "character" : "passerby");
        setForumPostCharacterId(forumPostCandidates[0]?.id || "");
        setForumPostDraft(null);
        setForumPostStage("role");
    };

    /** 线下模式：把截止被点轮次的最近 10 轮对话整理成纯文本 */
    const startForumPostFromOfflineTurn = (turn: ChatOfflineTurn) => {
        const index = offlineTurns.findIndex(item => item.id === turn.id);
        const end = index < 0 ? offlineTurns.length : index + 1;
        const transcript = offlineTurns
            .slice(Math.max(0, end - 10), end)
            .map(item => `用户：${stripXmlTagBlocks(item.userContent, ["thinking", "reasoning"]).trim()}\n${character?.name || "对方"}：${stripXmlTagBlocks(item.assistantContent, ["thinking", "reasoning"]).trim()}`)
            .join("\n")
            .trim();
        setActiveOfflineTarget(null);
        setContextMenuAnchor(null);
        setForumPostTranscript(transcript);
        setForumPostRole(forumPostCandidates.length ? "character" : "passerby");
        setForumPostCharacterId(forumPostCandidates[0]?.id || "");
        setForumPostDraft(null);
        setForumPostStage("role");
    };

    /** 兜底脱敏：把正文里的真实角色名替换成符合人物关系的代称，避免模型漏改或把关系写错 */
    const sanitizeForumPostText = (text: string, posterName: string) => {
        const selfName = (posterName || "").trim();
        const charIdByName = new Map<string, string>();
        loadCharacters().forEach(item => {
            const name = (item.name || "").trim();
            if (name.length >= 2) charIdByName.set(name, item.id);
        });
        forumPostCandidates.forEach(item => {
            const name = (item.name || "").trim();
            if (name.length >= 2 && !charIdByName.has(name)) charIdByName.set(name, item.id);
        });
        const posterId = forumPostRole === "character" ? forumPostCharacter?.id || "" : "";
        const group = posterId ? loadCharacterWorldGroups().find(item => item.memberIds.includes(posterId)) ?? null : null;
        // 只认「对方是我的 X」这一方向，避免反向关系误判成同一称呼
        const relationAlias = (otherId: string) => {
            if (!group || !posterId || !otherId || otherId === posterId) return "";
            const reverse = group.relations.find(item => item.fromCharacterId === otherId && item.toCharacterId === posterId);
            return reverse?.label?.trim() ? `我${reverse.label.trim()}` : "";
        };
        const fallbacks = ["我朋友", "同事", "一个熟人"];
        let fallbackIndex = 0;
        const aliasByName = new Map<string, string>();
        if (selfName.length >= 2) aliasByName.set(selfName, "我");
        // 用户身份名同样要脱敏：能查到关系就按关系称呼，否则用泛称
        const identityName = (userIdentity?.name || "").trim();
        if (identityName.length >= 2 && identityName !== selfName) {
            let userAlias = "对方";
            if (group && posterId && userIdentity) {
                const userIdNode = getCharacterWorldUserNodeId(userIdentity.id);
                const reverse = group.relations.find(item => item.fromCharacterId === userIdNode && item.toCharacterId === posterId);
                const label = reverse?.label?.trim() || "";
                if (label) userAlias = `我${label}`;
            }
            aliasByName.set(identityName, userAlias);
        }
        charIdByName.forEach((characterId, name) => {
            if (name === selfName) return;
            aliasByName.set(name, relationAlias(characterId) || fallbacks[fallbackIndex++ % fallbacks.length]);
        });
        let out = text;
        // 长名字优先替换，避免短名字先命中把长名字拆坏
        [...aliasByName.keys()].sort((a, b) => b.length - a.length).forEach(name => {
            if (!out.includes(name)) return;
            out = out.split(name).join(aliasByName.get(name) || "对方");
        });
        return out;
    };

    /** 用聊天 AI 通道生成论坛帖草稿：板块、标题、正文 */
    const generateForumPostDraft = async () => {
        if (!forumPostTranscript || forumPostBusy) return;
        const transcript = forumPostTranscript.trim();
        if (!transcript) {
            showChatToast("这段对话没有可用的文字内容");
            return;
        }
        const charId = forumPostCharacter?.id || "";
        const charName = forumPostCharacter?.name || "对方";
        const bindings = loadBindingConfig();
        const configs = loadApiConfigs();
        // 优先用「聊天辅助 API」，没有配置时回退到角色 chat 槽位/全局默认
        const auxId = bindings.chatAuxApiConfigId || bindings.chatScheduleApiConfigId || bindings.danmakuApiConfigId;
        const auxConfig = auxId ? configs.find(item => item.id === auxId) : undefined;
        const binding = resolveBinding(bindings, charId, "chat");
        const apiConfig = auxConfig || configs.find(item => item.id === binding.apiConfigId) || configs[0];
        if (!apiConfig) {
            showChatToast("还没有配置可用的文字 API");
            return;
        }
        const boards = FORUM_POST_BOARDS.map(item => `${item.id}=${item.name}`).join("，");
        // 角色本人发帖时带上人设摘要，帮助模型抓住 TA 的性格和说话方式
        const personaProfile = forumPostRole === "character"
            ? [forumPostCharacter?.personality, forumPostCharacter?.briefPersona || forumPostCharacter?.persona]
                .map(item => (item || "").trim())
                .filter(Boolean)
                .join("；")
                .slice(0, 320)
            : "";
        // 角色关系/世界设定：让模型知道提到的人到底是谁（发小、室友、同事…），避免一律写成「学长」
        const relationProfile = forumPostRole === "character" && charId
            ? formatCharacterRelationsForPrompt(charId).slice(0, 700)
            : "";
        // 聊天对象（用户）的身份与 TA 的关系：避免把用户笼统写成「我朋友」
        const userProfile = (() => {
            if (forumPostRole !== "character" || !charId || !userIdentity) return "";
            const details = [
                userIdentity.gender ? `性别：${userIdentity.gender}` : "",
                userIdentity.age ? `年龄：${userIdentity.age}` : "",
                userIdentity.occupation ? `职业：${userIdentity.occupation}` : "",
                userIdentity.bio?.trim() ? `简介：${userIdentity.bio.trim()}` : "",
                userIdentity.customSettings?.trim() ? `补充设定：${userIdentity.customSettings.trim()}` : "",
            ].filter(Boolean).join("；");
            const group = loadCharacterWorldGroups().find(item => item.memberIds.includes(charId)) ?? null;
            const userIdNode = getCharacterWorldUserNodeId(userIdentity.id);
            const nameById = new Map<string, string>();
            loadCharacters().forEach(item => nameById.set(item.id, item.name));
            nameById.set(userIdNode, userIdentity.name?.trim() || "用户");
            const relationLines: string[] = [];
            if (group) {
                for (const relation of group.relations) {
                    if (relation.fromCharacterId !== userIdNode && relation.toCharacterId !== userIdNode) continue;
                    const fromName = nameById.get(relation.fromCharacterId) || "某人";
                    const toName = nameById.get(relation.toCharacterId) || "某人";
                    relationLines.push(`${fromName}是${toName}的${relation.label}`);
                }
            }
            if (!details && relationLines.length === 0) return "";
            const lines = [`聊天对象（聊天记录里标为「用户」的人，不是发帖人本人）：${details || "暂无更多资料"}`];
            if (relationLines.length > 0) lines.push(`用户相关的关系：${relationLines.join("；")}`);
            lines.push("帖子里提到用户时，按 TA 在人物关系设定里的真实身份来称呼（例如关系里写明是某人的女友，就写成那层关系对应的说法）。");
            return lines.join("\n");
        })();
        const persona = forumPostRole === "character"
            ? `发帖人身份：${charName}本人。聊天记录里以「用户」开头的是和${charName}聊天的人（聊天对象）说的话，以「${charName}」开头的才是${charName}自己说的话。请完全站在${charName}的立场，用 TA 的第一人称「我」来写：写 TA 自己的见闻、感受和吐槽，不要把「用户」说过或做过的事安到发帖人头上，也不要模仿「用户」的语气。保留 TA 的性格和说话习惯，不要把聊天记录逐句照搬，改写成一篇像真人随手发的论坛帖。称呼只能用人物关系设定里明确写出的关系（写了室友就写「我室友」，写了同事就写「同事」，写了表哥就写「表哥」）；设定里没有关系的人一律用「我朋友」「一个熟人」这类泛称。每个人物按各自的关系设定称呼，不同人物用各自对应的称呼。即使以第一人称叙事，也绝对不能写出自己或任何人的真实姓名/角色名。${personaProfile ? `\n人物设定（仅用于把握语气，不要在文中出现）：${personaProfile}` : ""}${relationProfile ? `\n人物关系与世界观（仅供理解，正文中不要出现真实姓名）：\n${relationProfile}` : ""}${userProfile ? `\n${userProfile}` : ""}`
            : "发帖人身份：与聊天双方无关的匿名路人网友。用第三人称旁观口吻转述这件事。必须彻底脱敏：不得出现聊天里任何真实姓名或身份信息，把当事人自然代称为「我朋友」「路上偶遇的陌生人」「同事」等；不要暴露聊天记录原文，也不要写“聊天记录里”这类字眼。";
        setForumPostBusy(true);
        const seq = ++forumPostSeqRef.current;
        try {
            // 优先复用聊天预设组装：用户人设、世界书（前/后）、角色描述、角色性格、角色关系、
            // 栖所、日程、核心记忆、长期记忆 + 最近对话。只保留 marker 条目，排除聊天格式/工具提示词。
            let presetMessages: { role: string; content: string }[] = [];
            if (forumPostRole === "character" && charId) {
                try {
                    const built = await buildChatPromptMessages(session, messages.slice(-20), {
                        appId: "chat",
                        // 让「聊天发帖」预设条目（tags: forum/post）通过标签过滤
                        appTags: ["chat", "forum", "post"],
                        toolsAllowed: false,
                        promptProfile: {
                            id: "anonymous_forum_post",
                            label: "匿名论坛发帖",
                            include: ["chat_forum_post", "character_language_rule", "personaDescription", "worldInfoBefore", "charDescription", "charPersonality", "characterRelations", "worldInfoAfter", "dwellingContext", "calendarSchedule", "memoryCore", "memoryLongTerm", "shortTermMemory"],
                            enableWorldBooks: true,
                            enableRegexes: false,
                        },
                    });
                    presetMessages = built.llmMessages
                        .map(item => ({
                            role: item.role,
                            content: typeof item.content === "string"
                                ? item.content
                                : item.content.map(part => ("text" in part && typeof part.text === "string" ? part.text : "")).join(""),
                        }))
                        .filter(item => item.content.trim());
                } catch {
                    presetMessages = [];
                }
            }
            if (seq !== forumPostSeqRef.current) return;
            const hasPresetContext = presetMessages.length > 0;
            // 预设组装失败时才手动补角色记忆，避免重复注入
            let memoryProfile = "";
            if (!hasPresetContext && forumPostRole === "character" && charId) {
                try {
                    const memoryConfig = loadMemoryConfig();
                    const [coreMemories, longTermMemories] = await Promise.all([
                        retrieveCoreMemoriesForPrompt(charId, memoryConfig),
                        retrieveMemoriesForPrompt(charId, transcript, memoryConfig),
                    ]);
                    memoryProfile = [...coreMemories, ...longTermMemories]
                        .map(item => item.content.trim())
                        .filter(Boolean)
                        .join("\n")
                        .slice(0, 800);
                } catch {
                    memoryProfile = "";
                }
            }
            if (seq !== forumPostSeqRef.current) return;
            const requirements = `要求：\n1. 选出最合适的板块；\n2. 标题不超过 26 个字，可用【】前缀，要有让人想点进来的欲望；\n3. 正文 150~350 字，口语化，像真人打字，可分 1~2 段；\n4. 正文的主语必须是发帖人自己的第一人称「我」，视角与上面指定的发帖人身份完全一致；\n5. 标题和正文中严禁出现任何真实姓名、角色名、昵称或备注名（包括你自己和聊天里出现的所有人）；提到他人时只能使用人物关系设定里明确写出的称呼（如「我室友」「同事」「同学」），设定里没有关系的人一律用「我朋友」「一个熟人」这类泛称；直接讲故事，不要提到“聊天记录”“对话”这类字眼；\n6. 可选板块：${boards}；只输出 JSON，格式：{"board":"板块id","title":"标题","body":"正文"}`;
            const prompt = hasPresetContext
                ? `请按上面的「聊天发帖」要求，基于给定的角色设定、人物关系、记忆和最近聊天记录，以「${charName}」的身份写这篇匿名论坛帖。\n可选板块：${boards}\n只输出 JSON，格式：{"board":"板块id","title":"标题","body":"正文"}`
                : `请根据下面这段聊天记录，写一篇匿名论坛帖子。\n${persona}${memoryProfile ? `\n角色记忆（仅供理解，不要在正文里复述原句，也不要出现真实姓名）：\n${memoryProfile}` : ""}\n${requirements}\n\n聊天记录：\n${transcript}`;
            const systemPrompt = forumPostRole === "character"
                ? `你要扮演「${charName}」，把 TA 的经历写成一篇匿名论坛帖，全程用 TA 的第一人称「我」，不要用聊天对象的口吻。只输出 JSON，不要任何解释。`
                : "你是匿名论坛的资深网友，擅长把日常对话改写成有网感、有钩子、像真人随手发的论坛帖。只输出 JSON，不要任何解释。";
            // 多数模型只接受一条 system 消息（Anthropic 只取第一条），这里把预设的 system 块合并成一条
            const requestMessages = (() => {
                if (!hasPresetContext) {
                    return [{ role: "system", content: systemPrompt }, { role: "user", content: prompt }];
                }
                const systemText = presetMessages
                    .filter(item => item.role === "system")
                    .map(item => item.content)
                    .join("\n\n");
                const historyMessages = presetMessages
                    .filter(item => item.role !== "system")
                    .map(item => ({ role: item.role === "assistant" ? "assistant" : "user", content: item.content }));
                return [
                    ...(systemText.trim() ? [{ role: "system", content: systemText }] : []),
                    ...historyMessages,
                    { role: "user", content: prompt },
                ];
            })();
            const result = await simpleLLMCall(apiConfig, requestMessages, { max_tokens: 900, label: "论坛发帖" });
            if (seq !== forumPostSeqRef.current) return;
            if (!result.content) throw new Error(result.error || "生成失败，请重试");
            const raw = stripXmlTagBlocks(result.content, ["thinking", "reasoning", "think"]);
            const matched = raw.match(/\{[\s\S]*\}/);
            let parsed: { board?: unknown; title?: unknown; body?: unknown } | null = null;
            try {
                parsed = matched ? JSON.parse(matched[0]) : null;
            } catch {
                parsed = null;
            }
            const parsedBoard = typeof parsed?.board === "string" ? parsed.board : "";
            const board = FORUM_POST_BOARDS.some(item => item.id === parsedBoard) ? parsedBoard : "tree";
            const title = sanitizeForumPostText(String(parsed?.title || "").trim(), charName).slice(0, 40);
            const body = sanitizeForumPostText(String(parsed?.body || "").trim(), charName);
            if (!body) throw new Error("生成结果为空，请重试");
            setForumPostDraft({ board, title, body });
            setForumPostStage("preview");
        } catch (error) {
            if (seq === forumPostSeqRef.current) {
                showChatToast(error instanceof Error ? error.message : "生成失败，请重试");
            }
        } finally {
            if (seq === forumPostSeqRef.current) setForumPostBusy(false);
        }
    };

    /** 带着草稿打开内置匿名论坛，落到「我要发帖」页 */
    const openForumPost = () => {
        if (!forumPostDraft) return;
        const launchContext = {
            source: "chat_post",
            board: forumPostDraft.board,
            title: forumPostDraft.title,
            body: forumPostDraft.body,
            posterRole: forumPostRole,
            characterId: forumPostRole === "character" ? forumPostCharacter?.id || "" : "",
            characterName: forumPostRole === "character" ? forumPostCharacter?.name || "" : "",
            sessionId: session.id,
            returnTo: { appId: "chat", sessionId: session.id },
        };
        resetForumPost();
        window.dispatchEvent(new CustomEvent("open-app", { detail: { appId: "anonymous_forum", launchContext } }));
    };

    /** 写入日历；overwrite 时先删掉冲突的原有日程 */
    const writeScheduleItems = (conflictsToOverwrite: ScheduleConflict[]) => {
        if (!scheduleDrafts || scheduleDrafts.length === 0) return;
        try {
            for (const conflict of conflictsToOverwrite) {
                deleteCalendarScheduleItem("character", conflict.characterId, conflict.weekStart, conflict.itemId);
            }
            for (const characterId of scheduleTargetIds) {
                for (const draft of scheduleDrafts) {
                    const weekStart = getWeekStartIso(new Date(`${draft.date}T00:00:00`));
                    upsertCalendarScheduleItem("character", characterId, weekStart, {
                        date: draft.date,
                        startTime: draft.startTime,
                        endTime: draft.endTime,
                        location: draft.location,
                        title: draft.title,
                        emoji: draft.emoji || "",
                        source: "manual",
                    });
                }
            }
            showChatToast(scheduleDrafts.length > 1 ? `已添加 ${scheduleDrafts.length} 条日程` : `已添加日程：${scheduleDrafts[0].title}`);
            setScheduleDrafts(null);
            setScheduleConflicts(null);
        } catch (error) {
            showChatToast(error instanceof Error ? error.message : "写入日历失败");
        }
    };

    const confirmAddSchedule = () => {
        if (!scheduleDrafts || scheduleDrafts.length === 0) return;
        if (scheduleTargetIds.length === 0) {
            showChatToast("请至少选择一个要加入的日历角色");
            return;
        }
        for (const draft of scheduleDrafts) {
            if (!draft.title.trim()) {
                showChatToast("请填写日程事项");
                return;
            }
            if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) {
                showChatToast("日期格式不正确，请重新选择");
                return;
            }
            if (!draft.startTime || !draft.endTime || draft.startTime >= draft.endTime) {
                showChatToast("结束时间需要晚于开始时间");
                return;
            }
        }
        const conflicts = findScheduleConflicts();
        if (conflicts.length > 0) {
            // 该时间段已有日程：让用户选择新增还是覆盖
            setScheduleConflicts(conflicts);
            return;
        }
        writeScheduleItems([]);
    };

    const renderOfflineContextMenu = (turn: ChatOfflineTurn, role: OfflineActionTarget["role"]) => {
        const menu = (
            <div
                onPointerDown={e => e.stopPropagation()}
                ref={positionFloatingContextMenu}
                style={getContextMenuInitialStyle()}
                className="ctx-menu ctx-menu-vertical chat-floating-ctx-menu"
                data-role={role}
            >
                <CtxMenuItem label="复制" icon={<Copy size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => { copyTextToClipboard(getOfflineCopyText(turn, role)); setActiveOfflineTarget(null); }} />
                <CtxMenuItem label="编辑" icon={<SquarePen size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => handleOfflineEditStart(turn, role)} />
                <CtxMenuItem label="添加日程" icon={<CalendarDays size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => handleAddScheduleFromOfflineTurn(turn)} />
                <CtxMenuItem label="重试以下" danger icon={<RotateCcw size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => void handleOfflineRetryFrom(turn.id)} />
                <CtxMenuItem label="发帖" icon={<Newspaper size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => startForumPostFromOfflineTurn(turn)} />
                <CtxMenuDivider />
                <CtxMenuItem label="删除" danger icon={<Trash2 size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => handleOfflineDeleteTurn(turn.id, role)} />
                <CtxMenuItem label="删除以下" danger icon={<Trash size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => handleOfflineDeleteTurnsFrom(turn.id, role)} />
            </div>
        );
        return wrapperRef.current ? createPortal(menu, wrapperRef.current) : menu;
    };

    const getStoredActionMessageId = (msg: ChatMessage | RenderChatMessage): string => {
        return "displaySourceId" in msg && msg.displaySourceId ? msg.displaySourceId : msg.id;
    };

    const favoriteStoredMessages = async (messageIds: string[]) => {
        const targets = new Set(messageIds);
        const storedMessages = loadChatMessages(session.id).filter(message => targets.has(message.id));
        if (storedMessages.length === 0) {
            showChatToast("没有找到可收藏的消息");
            return;
        }
        try {
            await addChatFavorite({ session, messages: storedMessages });
            showChatToast(storedMessages.length > 1 ? `已收藏 ${storedMessages.length} 条消息` : "已收藏");
        } catch (error) {
            showChatToast(error instanceof Error ? error.message : "收藏失败");
        }
    };

    /** Reusable context menu for user/assistant bubbles */
    const renderBubbleContextMenu = (m: ChatMessage, options?: { allowMultiSelect?: boolean }) => {
        const storedMessageId = getStoredActionMessageId(m);
        const menu = (
            <div
                onPointerDown={e => e.stopPropagation()}
                ref={positionFloatingContextMenu}
                style={getContextMenuInitialStyle()}
                className="ctx-menu ctx-menu-vertical chat-floating-ctx-menu"
                data-role={m.role}>
                <CtxMenuItem label="复制" icon={<Copy size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => {
                    const text = m.content;
                    const fallbackCopy = () => {
                        const ta = document.createElement("textarea");
                        ta.value = text;
                        ta.style.cssText = "position:fixed;left:-9999px;top:-9999px;opacity:0";
                        document.body.appendChild(ta);
                        ta.focus();
                        ta.select();
                        try { document.execCommand("copy"); } catch {}
                        document.body.removeChild(ta);
                    };
                    if (navigator.clipboard?.writeText) {
                        navigator.clipboard.writeText(text).catch(fallbackCopy);
                    } else {
                        fallbackCopy();
                    }
                    setActiveMessageId(null);
                }} />
                <CtxMenuItem
                    label={m.role === "assistant" && (m.rawResponseText || m.editableResponseText) ? "编辑回复" : "编辑"}
                    icon={<SquarePen size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                    onClick={() => (m.role === "assistant" ? handleEditResponseStart(m) : handleEditMessageStart(m))}
                />
                <CtxMenuItem label="添加日程" icon={<CalendarDays size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => handleAddScheduleFromMessage(m)} />
                {m.mediaType === "audio" && m.mediaData?.label && (
                    <CtxMenuItem label="转文字" icon={<Languages size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => { setVoiceTextIds(prev => { const next = new Set(prev); if (next.has(m.id)) next.delete(m.id); else next.add(m.id); return next; }); setActiveMessageId(null); }} />
                )}
                {m.role === "user" && (
                    <CtxMenuItem label="撤回消息" icon={<Undo2 size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => handleRetractMessage(storedMessageId)} />
                )}
                {m.role === "assistant" && (
                    <>
                        <CtxMenuItem label="重试以下" danger icon={<RotateCcw size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => handleRetry(storedMessageId)} />
                        <CtxMenuItem label="指令重试" icon={<WandSparkles size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => { setInstructionRetryTargetId(storedMessageId); setInstructionRetryDraft(""); setActiveMessageId(null); }} />
                    </>
                )}
                <CtxMenuDivider />
                <CtxMenuItem label="引用" icon={<CornerUpLeft size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => { setQuotingMessage(m); setActiveMessageId(null); }} />
                <CtxMenuItem label="发帖" icon={<Newspaper size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => startForumPost(m)} />
                <CtxMenuItem label="收藏" icon={<BookmarkCheck size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => { setActiveMessageId(null); void favoriteStoredMessages([storedMessageId]); }} />
                {options?.allowMultiSelect !== false && (
                    <CtxMenuItem label="多选" icon={<ListChecks size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => startMultiSelectFromMessage(m)} />
                )}
                <CtxMenuItem label="删除" danger icon={<Trash2 size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => handleDeleteMessage(storedMessageId)} />
                <CtxMenuItem label="删除以下" danger icon={<Trash size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={() => handleDeleteMessagesFrom(storedMessageId)} />
                {(() => {
                    // 聊天插件注册的消息操作菜单项
                    const pluginActions = getChatPluginRuntime().getMessageActions(m);
                    if (pluginActions.length === 0) return null;
                    return (
                        <>
                            <CtxMenuDivider />
                            {pluginActions.map(action => (
                                <CtxMenuItem
                                    key={`${action.pluginId}:${action.id}`}
                                    label={action.label}
                                    icon={<Blocks size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                                    onClick={() => {
                                        getChatPluginRuntime().runMessageAction(action, m);
                                        setActiveMessageId(null);
                                    }}
                                />
                            ))}
                        </>
                    );
                })()}
            </div>
        );
        return wrapperRef.current ? createPortal(menu, wrapperRef.current) : menu;
    };

    const renderDeleteOnlyContextMenu = (onDelete: () => void, onMultiSelect?: () => void) => {
        const menu = (
            <div
                onPointerDown={e => e.stopPropagation()}
                ref={positionFloatingContextMenu}
                style={getContextMenuInitialStyle()}
                className="ctx-menu ctx-menu-vertical chat-floating-ctx-menu"
            >
                {onMultiSelect && (
                    <CtxMenuItem label="多选" icon={<ListChecks size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />} onClick={onMultiSelect} />
                )}
                <CtxMenuItem
                    label="删除"
                    danger
                    icon={<Trash2 size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                    onClick={() => {
                        onDelete();
                        closeContextMenu();
                    }}
                />
            </div>
        );
        return wrapperRef.current ? createPortal(menu, wrapperRef.current) : menu;
    };

    const renderSystemContextMenu = (msg: ChatMessage) => {
        const storedMessageId = getStoredActionMessageId(msg);
        if (isSystemInstructionMessage(msg)) {
            const instructionMenu = (
                <div
                    onPointerDown={e => e.stopPropagation()}
                    ref={positionFloatingContextMenu}
                    style={getContextMenuInitialStyle()}
                    className="ctx-menu ctx-menu-vertical chat-floating-ctx-menu"
                >
                    <CtxMenuItem
                        label="复制"
                        icon={<Copy size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                        onClick={() => {
                            copyTextToClipboard(msg.content);
                            closeContextMenu();
                        }}
                    />
                    <CtxMenuItem
                        label="编辑"
                        icon={<SquarePen size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                        onClick={() => {
                            handleEditMessageStart(msg);
                        }}
                    />
                    <CtxMenuItem
                        label="删除"
                        danger
                        icon={<Trash2 size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                        onClick={() => {
                            handleDeleteMessage(storedMessageId);
                            closeContextMenu();
                        }}
                    />
                </div>
            );
            return wrapperRef.current ? createPortal(instructionMenu, wrapperRef.current) : instructionMenu;
        }

        const menu = (
            <div
                onPointerDown={e => e.stopPropagation()}
                ref={positionFloatingContextMenu}
                style={getContextMenuInitialStyle()}
                className="ctx-menu ctx-menu-vertical chat-floating-ctx-menu"
            >
                <CtxMenuItem
                    label="复制"
                    icon={<Copy size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                    onClick={() => {
                        const text = msg.mediaType === "memory_write_request"
                            ? (msg.mediaData?.memoryContent || msg.content)
                            : msg.content;
                        copyTextToClipboard(text);
                        closeContextMenu();
                    }}
                />
                {(msg.rawResponseText || msg.responseBatchId || msg.editableResponseText) && (
                    <CtxMenuItem
                        label="编辑"
                        icon={<SquarePen size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                        onClick={() => {
                            handleEditResponseStart(msg);
                        }}
                    />
                )}
                <CtxMenuItem
                    label="多选"
                    icon={<ListChecks size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                    onClick={() => {
                        startMultiSelectFromMessage(msg);
                    }}
                />
                <CtxMenuItem
                    label="删除"
                    danger
                    icon={<Trash2 size={CTX_MENU_ICON_SIZE} strokeWidth={1.8} />}
                    onClick={() => {
                        handleDeleteMessage(storedMessageId);
                        closeContextMenu();
                    }}
                />
            </div>
        );
        return wrapperRef.current ? createPortal(menu, wrapperRef.current) : menu;
    };

    // ── Voice call message grouping ──────────────────
    // Deduplicate messages (staggered timeouts + concurrent reloads can cause duplicates)
    const dedupedMessages = useMemo(() => {
        const seen = new Set<string>();
        return displayMessages.filter(m => {
            if (isReadingDiscussMessage(m)) return false;
            // 线下生成的图片只在线下剧情流里展示，不混入线上聊天
            if (m.mediaData?.offlineImage) return false;
            if (seen.has(m.id)) return false;
            seen.add(m.id);
            return true;
        });
    }, [displayMessages]);

    const projectedMessages = useMemo<RenderChatMessage[]>(() => {
        const batches = new Map<string, ChatMessage[]>();
        for (const msg of dedupedMessages) {
            if (msg.role !== "assistant" || !msg.responseBatchId || !msg.rawResponseText?.trim()) continue;
            const key = `${msg.responseRoundId || ""}\x1f${msg.responseBatchId}\x1f${msg.rawResponseText}`;
            const batch = batches.get(key) || [];
            batch.push(msg);
            batches.set(key, batch);
        }

        const projected: RenderChatMessage[] = [];
        const consumedBatchKeys = new Set<string>();
        for (const msg of dedupedMessages) {
            const batchKey = msg.role === "assistant" && msg.responseBatchId && msg.rawResponseText?.trim()
                ? `${msg.responseRoundId || ""}\x1f${msg.responseBatchId}\x1f${msg.rawResponseText}`
                : "";
            if (!batchKey) {
                projected.push(msg);
                continue;
            }
            if (consumedBatchKeys.has(batchKey)) continue;
            consumedBatchKeys.add(batchKey);

            const batch = batches.get(batchKey) || [msg];
            const raw = batch[0]?.rawResponseText?.trim();
            if (!raw) {
                projected.push(...batch);
                continue;
            }
            const displayRaw = renderDisplayText(raw, 2, false);
            if (displayRaw === raw) {
                projected.push(...batch);
                continue;
            }
            const parsed = parseAIResponse(displayRaw, []);
            const parts = normalizeDisplayParts(parsed.parts);
            // 面板投影到第一条能显示它的消息上（拍一拍/通话留痕是系统小字，没有面板入口）
            const displayMetaIdx = parts.findIndex(canCarryFoldedPanel);
            const storedMeta = batch.find(m => m.statusPanel || m.innerMonologue || m.reasoningText || (m.stateValues && m.stateValues.length > 0));
            let metaProjected = false;
            parts.forEach((part, index) => {
                const base = batch[Math.min(index, batch.length - 1)] || batch[0];
                if (!base) return;
                // 邀请卡投影必须绑回存储的邀请消息：否则 id 会落到同批次别的消息上，
                // 用户点接受时状态写进了别的消息，卡片永远停留在 pending 还能再点开。
                const inviteSource = part.mediaType === "meeting_invite"
                    ? (base.mediaType === "meeting_invite" ? base : batch.find(m => m.mediaType === "meeting_invite"))
                    : undefined;
                // 旧版本把回应状态写到了同批次别的消息上（投影 id 对不上）时，
                // 从那条消息把状态取回来，顺便修复旧数据。
                const corruptInviteState = inviteSource
                    ? batch.find(m => m.mediaType !== "meeting_invite"
                        && m.mediaData?.meetingInviteStatus
                        && m.mediaData.meetingInviteStatus !== "pending")?.mediaData
                    : undefined;
                const inviteState = inviteSource?.mediaData?.meetingInviteStatus && inviteSource.mediaData.meetingInviteStatus !== "pending"
                    ? inviteSource.mediaData
                    : corruptInviteState || inviteSource?.mediaData;
                const sourceId = inviteSource?.id || base.id;
                const id = index < batch.length ? sourceId : `${batch[0].id}__display_${index}`;
                const isMetaSlot = index === displayMetaIdx;
                const statusPanelHere = isMetaSlot ? (parsed.statusPanel || storedMeta?.statusPanel) : undefined;
                // 面板从 storedMeta 挪到了别的槽位，戳要跟着面板走：光靠 ...base 展开会取到
                // 槽位那条消息的戳（多半是空的），投影后状态栏就退回原生渲染了。
                const statusRegionModeHere = isMetaSlot && statusPanelHere
                    ? (storedMeta?.statusRegionMode ?? base.statusRegionMode)
                    : undefined;
                const innerMonologueHere = isMetaSlot ? (parsed.innerMonologue || storedMeta?.innerMonologue) : undefined;
                const reasoningTextHere = isMetaSlot ? storedMeta?.reasoningText : undefined;
                const stateValuesHere = isMetaSlot ? storedMeta?.stateValues : undefined;
                const freshStateValuesHere = isMetaSlot ? storedMeta?.freshStateValues : undefined;
                if (isMetaSlot && (statusPanelHere || innerMonologueHere || reasoningTextHere || (stateValuesHere && stateValuesHere.length > 0))) {
                    metaProjected = true;
                }
                // 语音条的 mediaData 里存着播放必需的状态（synthesizedFromText/voiceDuration），
                // 直接用重解析结果整体替换会把它们丢掉，导致气泡永远判定"待重合成"而点不响。
                // 双方都是语音条时按存储值打底、重解析字段覆盖。
                const mediaData = part.mediaType === "audio" && base.mediaType === "audio" && base.mediaData
                    ? { ...base.mediaData, ...part.mediaData }
                    : inviteSource && inviteState
                        // 邀请卡：回应状态、预约时间等以存储为准，重解析的原始节点里永远是 pending
                        ? {
                            ...inviteState,
                            ...part.mediaData,
                            meetingInviteStatus: inviteState.meetingInviteStatus ?? part.mediaData?.meetingInviteStatus,
                            meetingInviteResolvedAt: inviteState.meetingInviteResolvedAt,
                            meetingInviteFireAt: inviteState.meetingInviteFireAt,
                            meetingInviteCancelled: inviteState.meetingInviteCancelled,
                            meetingInviteStorySessionId: inviteState.meetingInviteStorySessionId,
                            meetingInviteWaitMinutes: inviteState.meetingInviteWaitMinutes ?? part.mediaData?.meetingInviteWaitMinutes,
                            meetingInviteMeetText: inviteState.meetingInviteMeetText ?? part.mediaData?.meetingInviteMeetText,
                        }
                        : part.mediaData;
                projected.push({
                    ...base,
                    id,
                    content: part.content,
                    mediaType: part.mediaType,
                    mediaData,
                    statusPanel: statusPanelHere,
                    statusRegionMode: statusRegionModeHere,
                    innerMonologue: innerMonologueHere,
                    reasoningText: reasoningTextHere,
                    stateValues: stateValuesHere,
                    freshStateValues: freshStateValuesHere,
                    displayProjected: true,
                    displaySourceId: sourceId,
                });
            });
            // 投影后没有任何消息驮面板（比如整段只剩拍一拍/通话留痕）→ 补一条空投影消息
            if (!metaProjected && storedMeta) {
                projected.push({
                    ...storedMeta,
                    id: `${batch[0].id}__display_meta`,
                    content: "",
                    mediaType: undefined,
                    mediaData: undefined,
                    displayProjected: true,
                    displaySourceId: storedMeta.id,
                });
            }
        }
        // 邀请卡显示规则：只隐藏「用户未回应」的旧卡；已接受 / 已拒绝 / 接受后取消的都保留。
        const activeAppointment = typeof window !== "undefined"
            ? loadMeetingAppointments().find(item => item.sessionId === session.id && item.fireAt > Date.now())
            : undefined;
        const latestInviteIndex = projected.reduce(
            (last, msg, index) => (msg.mediaType === "meeting_invite" && !msg.isRetracted ? index : last),
            -1,
        );
        return projected.filter((msg, index) => {
            if (msg.mediaType !== "meeting_invite") return true;
            if (msg.isRetracted) return false;
            // 当前有效预约对应的邀请卡，或没有预约时的最新一张邀请卡，始终显示
            if (activeAppointment) {
                if (msg.id === activeAppointment.inviteMessageId || msg.displaySourceId === activeAppointment.inviteMessageId) return true;
            } else if (index === latestInviteIndex) {
                return true;
            }
            const status = msg.mediaData?.meetingInviteStatus;
            return status === "accepted" || status === "declined";
        });
    }, [dedupedMessages, normalizeDisplayParts, renderDisplayText, session.id, meetingNowTick]);

    // 只有确实存在见面预约、或未到时间的邀请卡倒计时时，才需要 30 秒心跳刷新；
    // 普通聊天不该每 30 秒把整段消息重投影、重渲染一次（移动端会明显卡一下）。
    const needsMeetingTick = useMemo(() => {
        if (typeof window === "undefined") return false;
        if (loadMeetingAppointments().some(item => item.sessionId === session.id)) return true;
        const now = Date.now();
        return projectedMessages.some(msg => {
            if (msg.mediaType !== "meeting_invite" || msg.isRetracted) return false;
            const fireAt = msg.mediaData?.meetingInviteFireAt;
            return typeof fireAt === "number" && fireAt > now;
        });
    }, [projectedMessages, session.id, meetingNowTick]);

    useEffect(() => {
        if (!needsMeetingTick) return;
        // 刚出现预约/倒计时时立即校准一次，否则会拿聊天室打开时的旧时间戳计算，
        // 把「现在开始」显示成「倒计时 N 分钟」。
        setMeetingNowTick(Date.now());
        const timer = window.setInterval(() => setMeetingNowTick(Date.now()), 30_000);
        return () => window.clearInterval(timer);
    }, [needsMeetingTick]);

    // Build a map: startMsgId → { startIdx, endIdx, duration }
    // and a set of all message indices that belong to a voice call group
    const voiceCallGroups = useMemo(() => {
        const groups: { startId: string; startIdx: number; endIdx: number; duration: string; callType: "voice" | "video" }[] = [];
        const memberSet = new Set<number>();

        let i = 0;
        while (i < projectedMessages.length) {
            const msg = projectedMessages[i];
            if (uiRole(msg) !== "system") { i++; continue; }
            // Detect call START precisely: "发起了语音通话" / "发起了视频通话"
            const isVoiceStart = msg.content.includes("发起了语音通话");
            const isVideoStart = msg.content.includes("发起了视频通话");
            if (isVoiceStart || isVideoStart) {
                const callType = isVideoStart ? "video" : "voice";
                const kw = isVideoStart ? "视频通话" : "语音通话";
                let endIdx = -1;
                let duration = "";
                for (let j = i + 1; j < projectedMessages.length; j++) {
                    if (uiRole(projectedMessages[j]) !== "system") continue;
                    const c = projectedMessages[j].content;
                    // Another call start → separate call, stop
                    if (c.includes("发起了语音通话") || c.includes("发起了视频通话")) break;
                    // Call end: 挂断/拒绝/取消（兼容"群语音通话"/"群视频通话"）
                    if (c.includes(`挂断了${kw}`) || c.includes(`挂断了群${kw}`) || c.includes(`拒绝了${kw}`) || c.includes(`拒绝了群${kw}`) || c.includes(`取消了${kw}`) || c.includes(`取消了群${kw}`)) {
                        endIdx = j;
                        const match = c.match(/时长\s*(\d+:\d+)/);
                        duration = match ? match[1] : "";
                        break;
                    }
                }
                if (endIdx > i) {
                    groups.push({ startId: msg.id, startIdx: i, endIdx, duration, callType });
                    for (let k = i; k <= endIdx; k++) memberSet.add(k);
                    i = endIdx + 1;
                    continue;
                }
            }
            i++;
        }
        return { groups, memberSet };
    }, [projectedMessages]);

    const getSelectableStoredMessageId = useCallback((msg: RenderChatMessage): string | null => {
        const id = msg.displaySourceId || msg.id;
        if (!id || id.startsWith("vc-") || isTransientMessage(id)) return null;
        return id;
    }, []);

    const visibleSelectableMessageIds = useMemo(() => {
        const ids: string[] = [];
        const seen = new Set<string>();
        projectedMessages.forEach((msg, idx) => {
            if (voiceCallGroups.memberSet.has(idx)) return;
            const storedId = getSelectableStoredMessageId(msg);
            if (!storedId || seen.has(storedId)) return;
            const displayContent = getMessageDisplayContent(msg);
            if (isHiddenChatFlowMessage(msg, displayContent)) return;
            seen.add(storedId);
            ids.push(storedId);
        });
        return ids;
    }, [getMessageDisplayContent, getSelectableStoredMessageId, projectedMessages, voiceCallGroups.memberSet]);

    const multiDeleteTargetIds = useMemo(() => {
        if (selectedMessageIds.size === 0) return [];
        const storedMessages = loadChatMessages(session.id);
        const storedIndexById = new Map(storedMessages.map((msg, index) => [msg.id, index]));
        const targets = new Set<string>();

        selectedMessageIds.forEach(id => {
            if (storedIndexById.has(id)) targets.add(id);
        });

        for (let i = 0; i < visibleSelectableMessageIds.length - 1; i += 1) {
            const leftId = visibleSelectableMessageIds[i];
            const rightId = visibleSelectableMessageIds[i + 1];
            if (!selectedMessageIds.has(leftId) || !selectedMessageIds.has(rightId)) continue;

            const leftIndex = storedIndexById.get(leftId);
            const rightIndex = storedIndexById.get(rightId);
            if (leftIndex === undefined || rightIndex === undefined || rightIndex <= leftIndex) continue;

            for (let storedIndex = leftIndex + 1; storedIndex < rightIndex; storedIndex += 1) {
                targets.add(storedMessages[storedIndex].id);
            }
        }

        return [...targets];
    }, [selectedMessageIds, session.id, visibleSelectableMessageIds]);

    const cancelMultiSelect = useCallback(() => {
        setIsMultiSelectMode(false);
        setSelectedMessageIds(new Set());
        setShowConfirmMultiDelete(false);
    }, []);

    const toggleMultiSelectedMessage = useCallback((messageId: string) => {
        setSelectedMessageIds(prev => {
            const next = new Set(prev);
            if (next.has(messageId)) next.delete(messageId);
            else next.add(messageId);
            return next;
        });
    }, []);

    const startMultiSelectFromMessage = useCallback((msg: RenderChatMessage) => {
        const storedId = getSelectableStoredMessageId(msg);
        if (!storedId) return;
        closeContextMenu();
        setShowEmojiPanel(false);
        setShowStickerPanel(false);
        setShowDanmakuPanel(false);
        setShowPlusMenu(false);
        setIsMultiSelectMode(true);
        setSelectedMessageIds(new Set([storedId]));
    }, [getSelectableStoredMessageId]);

    const confirmMultiDelete = useCallback(() => {
        if (multiDeleteTargetIds.length === 0) {
            showChatToast("请选择要删除的消息");
            return;
        }
        setShowConfirmMultiDelete(true);
    }, [multiDeleteTargetIds.length]);

    const handleMultiDeleteConfirmed = () => {
        const targetIds = new Set(multiDeleteTargetIds);
        const targetMessages = loadChatMessages(session.id).filter(msg => targetIds.has(msg.id));
        setShowConfirmMultiDelete(false);
        void deleteWeixinCloudBeforeLocal(targetMessages, () => {
            const deletedCount = deleteChatMessagesByIds(session.id, multiDeleteTargetIds);
            revertEmotionForDeletedMessages(targetMessages.map(msg => msg.id), targetMessages);
            syncMessagesFromStorage();
            cancelMultiSelect();
            if (deletedCount > 0) showChatToast(`已删除 ${deletedCount} 条历史`);
        });
    };

    /* Settings panel is rendered as an overlay (not early return) to preserve chat scroll position */

    const jumpToStoredMessage = useCallback((messageId: string) => {
        const allMsgs = loadChatMessages(session.id);
        const targetIndex = allMsgs.findIndex(msg => msg.id === messageId);
        if (targetIndex < 0) return;

        let nextCount = Math.min(INITIAL_LOAD, allMsgs.length);
        while (allMsgs.length - nextCount > targetIndex) {
            nextCount = Math.min(allMsgs.length, nextCount + LOAD_MORE_COUNT);
        }
        const computedStartIndex = Math.max(0, allMsgs.length - nextCount);
        const currentFirstVisibleId = visibleMessagesRef.current.find(msg => !isTransientMessage(msg))?.id;
        const currentStartIndex = currentFirstVisibleId
            ? allMsgs.findIndex(msg => msg.id === currentFirstVisibleId)
            : -1;
        const startIndex = currentStartIndex >= 0
            ? Math.min(computedStartIndex, currentStartIndex)
            : computedStartIndex;
        const nextMessages = allMsgs.slice(startIndex);
        const targetMsg = allMsgs[targetIndex];
        const batchKey = targetMsg?.role === "assistant" && targetMsg.responseBatchId && targetMsg.rawResponseText?.trim()
            ? `${targetMsg.responseRoundId || ""}\x1f${targetMsg.responseBatchId}\x1f${targetMsg.rawResponseText}`
            : "";
        const fallbackMessageId = batchKey
            ? nextMessages.find(msg => (
                msg.role === "assistant" &&
                msg.responseBatchId &&
                msg.rawResponseText?.trim() &&
                `${msg.responseRoundId || ""}\x1f${msg.responseBatchId}\x1f${msg.rawResponseText}` === batchKey
            ))?.id
            : undefined;

        stopLoadMoreAnchorTracking();
        loadMoreScrollRestoreRef.current = null;
        loadingMoreRef.current = false;
        initialScrollVersionRef.current += 1;
        needsInitialScrollRef.current = false;
        pendingSearchJumpRef.current = {
            messageId,
            ...(fallbackMessageId && fallbackMessageId !== messageId ? { fallbackMessageId } : {}),
        };

        const nextHasMore = startIndex > 0;
        visibleMessagesRef.current = nextMessages;
        hasMoreRef.current = nextHasMore;
        setHasMore(nextHasMore);
        setMessages(nextMessages);
    }, [session.id, stopLoadMoreAnchorTracking]);

    // Shared handler: reload messages + re-trigger scroll-to-bottom after call ends
    const returnFromCall = (hide: () => void) => {
        hide();
        setCallMinimized(false);
        needsInitialScrollRef.current = true;
        prevMsgCountRef.current = 0;
        syncMessagesFromStorage();
        triggerReply();
    };

    const editingMessage = editingMessageId ? messages.find(m => m.id === editingMessageId) : null;
    const editingSystemInstruction = editingMessage ? isSystemInstructionMessage(editingMessage) : false;

    const renderCharacterAvatar = (className: string) => (
        <button type="button" className={className} aria-label={`查看${character?.name || "角色"}的朋友圈`}
            onClick={event => {
                if (isMultiSelectMode || !character) return;
                if (avatarClickTimer.current !== null) clearTimeout(avatarClickTimer.current);
                const open = () => {
                    avatarClickTimer.current = null;
                    closeContextMenu();
                    setShowCharacterMoments(true);
                };
                if (event.detail === 0 || offlineMode) open();
                else avatarClickTimer.current = setTimeout(open, 300);
            }}
            onDoubleClick={() => {
                if (avatarClickTimer.current !== null) clearTimeout(avatarClickTimer.current);
                avatarClickTimer.current = null;
                if (character && !offlineMode && !isMultiSelectMode) sendRichMessage("poke", { pokeTarget: character.name });
            }}
        >
            {effectiveCharacterAvatar ? <img src={effectiveCharacterAvatar} className="w-full h-full object-cover" alt="" /> : <ChatFallbackAvatar />}
        </button>
    );

    // 群聊通话没有缩小悬浮窗，维持原有的整屏早退渲染
    if (showVoiceCall && session.isGroup && groupCharacters.length > 0) {
        return (
            <GroupCallScreen
                type="voice"
                session={session}
                characters={groupCharacters}
                initiator={callInitiator}
                initiatorName={callInitiatorName}
                onEnd={() => returnFromCall(() => setShowVoiceCall(false))}
            />
        );
    }

    if (showVideoCall && session.isGroup && groupCharacters.length > 0) {
        return (
            <GroupCallScreen
                type="video"
                session={session}
                characters={groupCharacters}
                initiator={callInitiator}
                initiatorName={callInitiatorName}
                onEnd={() => returnFromCall(() => setShowVideoCall(false))}
            />
        );
    }
    // 单聊语音/视频通话改为在下方主返回内联渲染（而非提前 return），
    // 这样缩小为悬浮窗时聊天页与通话组件可以同时挂载，通话状态（计时/字幕）不会丢失。

    const chatRoomBackgroundStyle = bgImageResolved ? {
        backgroundColor: "#fff",
        backgroundImage: `url(${bgImageResolved})`,
        backgroundPosition: "center",
        backgroundSize: "cover",
        backgroundRepeat: "no-repeat",
    } : undefined;

    // 已同意的见面预约：右上角悬浮倒计时卡片，预约存在期间不再允许出现新的邀请卡
    const activeMeetingAppointment = typeof window !== "undefined"
        ? loadMeetingAppointments().find(item => item.sessionId === session.id)
        : undefined;
    const activeMeetingMinutes = activeMeetingAppointment
        ? Math.max(0, Math.ceil((activeMeetingAppointment.fireAt - meetingNowTick) / 60_000))
        : 0;

    // 倒计时悬浮卡：长按 400ms 后进入拖动，位置限制在容器内
    const handleMeetingFloatPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary) return;
        const el = event.currentTarget;
        const wrapper = el.closest<HTMLElement>(".chat-room-wrapper");
        const wrapperRect = wrapper?.getBoundingClientRect();
        // 手机壳可能带 transform 缩放：屏幕位移要换算成容器内位移，位置也要用容器内坐标
        const scale = wrapper && wrapper.offsetWidth > 0 && wrapperRect
            ? wrapperRect.width / wrapper.offsetWidth
            : 1;
        meetingFloatDragRef.current = {
            timer: window.setTimeout(() => {
                const drag = meetingFloatDragRef.current;
                if (!drag) return;
                drag.active = true;
            }, 400),
            startX: event.clientX,
            startY: event.clientY,
            baseLeft: el.offsetLeft,
            baseTop: el.offsetTop,
            maxLeft: Math.max(0, (wrapper?.offsetWidth ?? window.innerWidth) - el.offsetWidth),
            maxTop: Math.max(0, (wrapper?.offsetHeight ?? window.innerHeight) - el.offsetHeight),
            scale: scale > 0 ? scale : 1,
            active: false,
        };
        try {
            event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
            // 部分 WebView 不支持指针捕获，拖动降级为普通移动事件
        }
    };
    const handleMeetingFloatPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = meetingFloatDragRef.current;
        if (!drag || !drag.active) return;
        event.preventDefault();
        const left = Math.min(
            Math.max(0, drag.baseLeft + (event.clientX - drag.startX) / drag.scale),
            drag.maxLeft,
        );
        const top = Math.min(
            Math.max(0, drag.baseTop + (event.clientY - drag.startY) / drag.scale),
            drag.maxTop,
        );
        setMeetingFloatPos({ left, top });
    };
    const handleMeetingFloatPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
        const drag = meetingFloatDragRef.current;
        if (drag?.timer) window.clearTimeout(drag.timer);
        meetingFloatDragRef.current = null;
        try {
            event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
            // 忽略释放失败
        }
    };

    // 聊天室是否真的在屏幕上（被会话列表等盖住时为 false，用于线下未读判定）
    // 用本聊天室自己的容器判断：会话列表里打开过的其他聊天室会常驻 DOM，
    // 用 querySelector 可能命中隐藏的旧聊天室，导致永远判为不可见。
    const isChatRoomVisible = () => {
        if (typeof document === "undefined" || document.visibilityState !== "visible") return false;
        const el = wrapperRef.current;
        if (!el) return false;
        // display:none / visibility:hidden 的旧聊天室（常驻 DOM）不算可见
        const checkVisibility = (el as HTMLElement & { checkVisibility?: (options?: { checkVisibilityCSS?: boolean; checkOpacity?: boolean }) => boolean }).checkVisibility;
        if (typeof checkVisibility === "function" && !checkVisibility.call(el, { checkVisibilityCSS: true, checkOpacity: false })) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    };

    return (
        <div
            ref={wrapperRef}
            className={`session-${session.id} chat-room-wrapper page-shell inset-0 flex flex-col z-20`}
            style={chatRoomBackgroundStyle}
            {...(isQingjiao ? { "data-qingjiao": "" } : {})}
            data-beauty-preset={beautyPreset}
            data-chat-dark={!inspection && chatAppearance.dark || undefined}
            data-dark-wallpaper={chatAppearance.darkWallpaper || undefined}
            {...(bgLoading ? { "data-loading": "" } : {})}
            {...(bgImageResolved ? { "data-has-bg-image": "" } : {})}
            {...(showSettings ? { "data-settings-open": "" } : {})}
            onPointerDown={(e) => {
                const target = e.target as HTMLElement;
                if (showHeaderCallMenu) {
                    setShowHeaderCallMenu(false);
                }
            }}
        >
            {/* CSS priority: session > global chat info > homepage appearance CSS. */}
            {globalChatCSS && (
                <SessionCustomCSS css={globalChatCSS} scope={`.session-${session.id}`} priority />
            )}
            {liveCSS && (
                <SessionCustomCSS css={liveCSS} scope={`.session-${session.id}`} priority />
            )}

            {/* 全屏特效层（表情雨/礼花），不拦截任何触摸操作 */}
            <ChatScreenEffectOverlay active={activeScreenEffect} onDone={() => setActiveScreenEffect(null)} />
            {/* 已同意邀请后的见面倒计时悬浮卡：与邀请卡同款卡面，长按可拖动 */}
            {!offlineMode && activeMeetingAppointment && (
                <div
                    className="chat-meeting-float"
                    role="status"
                    aria-label="见面倒计时，长按可移动"
                    style={meetingFloatPos ? { left: meetingFloatPos.left, top: meetingFloatPos.top, right: "auto" } : undefined}
                    onPointerDown={handleMeetingFloatPointerDown}
                    onPointerMove={handleMeetingFloatPointerMove}
                    onPointerUp={handleMeetingFloatPointerUp}
                    onPointerCancel={handleMeetingFloatPointerUp}
                >
                    <style>{NATIVE_MEETING_INVITE_CSS}</style>
                    <section className="meeting-invite-card meeting-invite-cover chat-meeting-float-card">
                        <button
                            type="button"
                            className="chat-meeting-float-cancel"
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={handleCancelMeetingAppointment}
                            aria-label="取消这次见面"
                        >
                            <Trash2 size={9} strokeWidth={1.8} />
                        </button>
                        <div className="meeting-invite-eyebrow">
                            {activeMeetingMinutes > 0 ? `倒计时 ${activeMeetingMinutes} 分钟` : "即将开始"}
                        </div>
                    </section>
                </div>
            )}
            {/* Header：线下模式沉浸阅读时整条顶栏收起 */}
            {!(offlineMode && offlineImmersive) && (
            <header className="page-header chat-room-main-pane" data-ui="header">
                <div className="page-header-safe-area" />
                {isQingjiao ? (
                    <div className="page-header-content qj-header">
                        <button className="qj-header-back" type="button" onClick={onBack} aria-label="返回">
                            <ChevronLeft size={24} strokeWidth={2} />
                        </button>
                        <div className="qj-header-contact" aria-label={session.isGroup ? "群聊" : "联系人"}>
                            <span className="qj-header-avatar">
                                {session.isGroup
                                    ? <GroupAvatarGrid items={groupHeaderAvatarItems} />
                                    : character
                                        ? renderCharacterAvatar("w-full h-full cursor-pointer")
                                        : (effectiveCharacterAvatar ? <img src={effectiveCharacterAvatar} alt="" /> : <ChatFallbackAvatar />)}
                            </span>
                            <span className="qj-header-text">
                                <span className="qj-header-name">
                                    {session.isGroup ? (session.groupName || "群聊") : (session.alias || character?.name || `User_${session.contactId.slice(-4)}`)}
                                </span>
                                {!session.isGroup && character && (
                                    <EmotionMiniBar scopeId={SOLO_EMOTION_SCOPE} characterId={session.contactId} />
                                )}
                            </span>
                        </div>
                        <div className="qj-header-actions">
                            {hasActiveSchedule && (
                                <button
                                    className="qj-header-action"
                                    type="button"
                                    aria-label={showScheduleBar ? "收起日程" : "显示日程"}
                                    title={showScheduleBar ? "收起日程" : "显示日程"}
                                    onClick={() => setScheduleBarVisible(!showScheduleBar)}
                                >
                                    <CalendarDays size={17} strokeWidth={1.8} aria-hidden="true" />
                                </button>
                            )}
                            {!offlineMode && (
                                <>
                                    <button
                                        className="qj-header-action"
                                        type="button"
                                        aria-label="视频通话"
                                        title="视频通话"
                                        onClick={() => {
                                            cancelFollowUp(session.id);
                                            setCallInitiator("user");
                                            setShowVideoCall(true);
                                        }}
                                    >
                                        <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><rect x="3" y="6" width="12" height="12" rx="3" /><path d="m15 10 5-3v10l-5-3Z" /></svg>
                                    </button>
                                    <button
                                        className="qj-header-action"
                                        type="button"
                                        aria-label="语音通话"
                                        onClick={() => {
                                            cancelFollowUp(session.id);
                                            setCallInitiator("user");
                                            setShowVoiceCall(true);
                                        }}
                                    >
                                        <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
                                            <path fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="M6.62 10.79a15.46 15.46 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24c1.12.37 2.33.57 3.57.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02Z" />
                                        </svg>
                                    </button>
                                </>
                            )}
                            <button
                                className="qj-header-action"
                                type="button"
                                onClick={() => setShowSettings(true)}
                                aria-label="更多"
                            >
                                <MoreHorizontal size={22} strokeWidth={2} />
                            </button>
                        </div>
                    </div>
                ) : (
                    <div className="page-header-content">
                        <button className="page-back-btn" type="button" data-reverse-target="back" onClick={onBack} aria-label="返回">
                            <ChevronLeft size={24} strokeWidth={1.5} />
                        </button>
                        <span className="page-title-wrap">
                            <span className="page-title" style={{ position: 'relative' }}>
                                {offlineMode ? "线下 · " : ""}
                                {session.isGroup
                                    ? `${session.groupName || "群聊"}(${(session.participantIds?.length || 0) + (session.isSpectator ? 0 : 1)})`
                                    : (session.alias || character?.name || `User_${session.contactId.slice(-4)}`)}
                                {(isGenerating || isOfflineGenerating) && (
                                    <span className="chat-typing-indicator">
                                        {offlineMode ? "线下生成中" : "对方正在输入"}<span className="chat-typing-dots"><i/><i/><i/></span>
                                    </span>
                                )}
                            </span>
                            {!session.isGroup && character && (
                                <EmotionMiniBar scopeId={SOLO_EMOTION_SCOPE} characterId={session.contactId} />
                            )}
                        </span>
                        <span className="page-header-right" style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                            {hasActiveSchedule && (
                                <button
                                    className="page-back-btn"
                                    type="button"
                                    onClick={() => setScheduleBarVisible(!showScheduleBar)}
                                    aria-label={showScheduleBar ? "收起日程" : "显示日程"}
                                    title={showScheduleBar ? "收起日程" : "显示日程"}
                                >
                                    <CalendarDays size={21} strokeWidth={1.5} />
                                </button>
                            )}
                            <button className="page-back-btn" type="button" onClick={() => setShowSettings(true)} aria-label="更多">
                                <MoreHorizontal size={22} strokeWidth={1.5} />
                            </button>
                        </span>
                    </div>
                )}
            </header>
            )}
            {scheduleMembers.length > 0 && (
                <CharacterScheduleCarousel
                    members={scheduleMembers}
                    visible={showScheduleBar}
                    onHide={() => setScheduleBarVisible(false)}
                    onAvailabilityChange={setHasActiveSchedule}
                />
            )}
            <ChatPluginSlot
                name="chat.header"
                slotProps={{ sessionId: session.id, isGroup: !!session.isGroup }}
                className="chat-plugin-header chat-room-main-pane"
            />

            {/* Message List */}
            <div
                ref={scrollRef}
                data-reverse-chat-scroll=""
                className="page-body chat-room-main-pane flex flex-col gap-4 chat-scroll-anchored"
                onScroll={(e) => {
                    if (activeMessageId || activeOfflineTarget) {
                        // 菜单弹出后的 300ms 内忽略滚动锚定等自动微调，避免菜单被瞬间关掉
                        if (Date.now() - menuOpenedAtRef.current < 300) return;
                        const openedScrollTop = menuOpenScrollTopRef.current;
                        const delta = openedScrollTop === null
                            ? Number.POSITIVE_INFINITY
                            : Math.abs(e.currentTarget.scrollTop - openedScrollTop);
                        if (delta > 4) closeContextMenu();
                    }
                    // 沉浸阅读的「上/下直达」按钮：滑动时出现，停下后慢慢淡出
                    if (offlineMode && offlineImmersive) {
                        setOfflineJumpVisible(true);
                        if (offlineJumpTimerRef.current !== null) window.clearTimeout(offlineJumpTimerRef.current);
                        offlineJumpTimerRef.current = window.setTimeout(() => setOfflineJumpVisible(false), 1200);
                    }
                }}
                onPointerDown={(e) => {
                    if (activeMessageId || activeOfflineTarget) closeContextMenu();
                    if (showEmojiPanel) setShowEmojiPanel(false);
                    if (showStickerPanel) setShowStickerPanel(false);
                    if (showDanmakuPanel) setShowDanmakuPanel(false);
                    if (showOfflineImagePanel) setShowOfflineImagePanel(false);
                    if (showPlusMenu) setShowPlusMenu(false);
                }}
                onPointerDownCapture={handleSwipeQuoteDown}
                onPointerMoveCapture={handleSwipeQuoteMove}
                onPointerUpCapture={handleSwipeQuoteEnd}
                onPointerCancelCapture={handleSwipeQuoteEnd}
                onClickCapture={(e) => {
                    // 左滑引用后松手会跟一个 click，拦掉避免触发消息自身的点击行为
                    if (!suppressSwipeClickRef.current) return;
                    e.stopPropagation();
                    e.preventDefault();
                }}
                onClick={(e) => {
                    if (!offlineMode) return;
                    const target = e.target as HTMLElement | null;
                    // 点到按钮、链接、输入、折叠块、音频等交互元素时不切换沉浸
                    if (target?.closest("button, a, input, textarea, select, audio, video, details, summary, [role='button'], .chat-offline-jump")) return;
                    setOfflineImmersive(value => !value);
                }}
            >
                {/* 沉浸阅读：右侧中间的「回到最上面 / 到最下面」按钮 */}
                {offlineMode && offlineImmersive && (
                    <div className="chat-offline-jump" role="group" aria-label="快速滚动" {...(offlineJumpVisible ? { "data-visible": "" } : {})}>
                        <button
                            type="button"
                            aria-label="回到最上面"
                            title="回到最上面"
                            onClick={() => scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
                        >
                            <ChevronUp size={18} strokeWidth={2} />
                        </button>
                        <span className="chat-offline-jump-divider" aria-hidden="true" />
                        <button
                            type="button"
                            aria-label="到最下面"
                            title="到最下面"
                            onClick={() => {
                                const host = scrollRef.current;
                                if (!host) return;
                                host.scrollTo({ top: host.scrollHeight, behavior: "smooth" });
                            }}
                        >
                            <ChevronDown size={18} strokeWidth={2} />
                        </button>
                    </div>
                )}

                {offlineMode && (
                    <div className="chat-offline-body">
                        {offlineTurns.length === 0 && !pendingOfflineUserText ? (
                            <div className="chat-offline-empty">
                                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0Z" /><circle cx="12" cy="10" r="3" /></svg>
                                线下模式
                            </div>
                        ) : null}
                        {hasMoreOfflineTurns && (
                            <button
                                type="button"
                                className="chat-sys-msg chat-load-more-button"
                                onClick={loadMoreOfflineTurns}
                            >
                                <span>查看更多线下记录</span>
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="18 15 12 9 6 15" />
                                </svg>
                            </button>
                        )}
                        {visibleOfflineTurns.map((turn, turnIdx) => {
                            const offlineDisplay = offlineDisplayByTurnId.get(turn.id) ?? getOfflineDisplayText(turn);
                            const assistantHasHtmlPreview = hasOfflineHtmlPreview(offlineDisplay.assistantContent);
                            const timeLabel = formatChatUiTime(turn.createdAt);
                            const nextTurn = visibleOfflineTurns[turnIdx + 1];
                            return (
                            <div key={turn.id} className="chat-offline-turn">
                                {offlineDisplay.userContent.trim() ? (
                                <div className="chat-offline-entry-row" data-row-role="user">
                                    <div className="chat-offline-entry" data-role="user">
                                        <div className="chat-offline-avatar" aria-hidden="true">
                                            {effectiveUserAvatar ? <img src={effectiveUserAvatar} alt="" /> : <User size={18} color="var(--c-text)" />}
                                        </div>
                                        <div className="chat-offline-label-row">
                                            <div className="chat-offline-time">{timeLabel}</div>
                                            <div className="chat-offline-label">{session.isGroup && session.isSpectator ? "旁白" : (userIdentity?.name || "你")}</div>
                                        </div>
                                        <div
                                            className="chat-offline-text"
                                            onPointerDown={(e) => { e.stopPropagation(); handleOfflinePointerDown(e, { turnId: turn.id, role: "user" }); }}
                                            onPointerUp={(e) => handleMessagePointerUp(e)}
                                            onPointerCancel={handleMessagePointerCancel}
                                            onPointerLeave={handleMessagePointerCancel}
                                            onPointerMove={(e) => {
                                                if (startPosRef.current) {
                                                    const dx = Math.abs(e.clientX - startPosRef.current.x);
                                                    const dy = Math.abs(e.clientY - startPosRef.current.y);
                                                    if (dx > 10 || dy > 10) handleMessagePointerCancel();
                                                }
                                            }}
                                            onContextMenu={(e) => { e.preventDefault(); openOfflineContextMenu({ turnId: turn.id, role: "user" }, { x: e.clientX, y: e.clientY }); }}
                                            {...(activeOfflineTarget?.turnId === turn.id && activeOfflineTarget.role === "user" ? { "data-active": "" } : {})}
                                        >
                                            {activeOfflineTarget?.turnId === turn.id && activeOfflineTarget.role === "user" && renderOfflineContextMenu(turn, "user")}
                                            <BilingualTextBlock
                                                text={offlineDisplay.userContent}
                                                mode="markdown"
                                                defaultExpanded={session.collapseBilingualTranslation !== false ? false : true}
                                            />
                                        </div>
                                    </div>
                                </div>
                                ) : null}
                                {(offlineDisplay.assistantContent.trim() || turn.summary.trim() || turn.innerMonologue || turn.thinkingText || turn.reasoningText) ? (
                                <div className="chat-offline-entry-row" data-row-role="assistant">
                                    <div className="chat-offline-entry" data-role="assistant">
                                        {session.isGroup ? (
                                            <div className="chat-offline-avatar" aria-hidden="true">
                                                <GroupAvatarGrid items={groupHeaderAvatarItems} />
                                            </div>
                                        ) : character ? renderCharacterAvatar("chat-offline-avatar") : <div className="chat-offline-avatar" aria-hidden="true">
                                            {effectiveCharacterAvatar ? <img src={effectiveCharacterAvatar} alt="" /> : <ChatFallbackAvatar />}
                                        </div>}
                                        <div className="chat-offline-label-row">
                                            <div className="chat-offline-label">{session.isGroup ? (session.groupName || "群聊") : (character?.name || "对方")}</div>
                                            <div className="chat-offline-time">{timeLabel}</div>
                                            {(turn.thinkingText || turn.reasoningText) && (
                                                <button
                                                    type="button"
                                                    className="chat-reasoning-icon"
                                                    aria-label="查看思考过程"
                                                    title="查看思考过程"
                                                    onClick={(e) => { e.stopPropagation(); openReasoningSheet(turn.thinkingText || turn.reasoningText || null, e.currentTarget); }}
                                                >
                                                    <Clock size={13} strokeWidth={1.8} />
                                                </button>
                                            )}
                                            {assistantHasHtmlPreview ? (
                                                <button
                                                    type="button"
                                                    className="chat-offline-menu-trigger"
                                                    aria-label="线下回复操作"
                                                    title="线下回复操作"
                                                    onPointerDown={(e) => { e.stopPropagation(); handleMessagePointerCancel(); }}
                                                    onClick={(e) => {
                                                        e.preventDefault();
                                                        e.stopPropagation();
                                                        const rect = e.currentTarget.getBoundingClientRect();
                                                        openOfflineContextMenu({ turnId: turn.id, role: "assistant" }, {
                                                            x: rect.left + rect.width / 2,
                                                            y: rect.bottom,
                                                        });
                                                    }}
                                                >
                                                    <MoreHorizontal size={16} strokeWidth={2} />
                                                </button>
                                            ) : null}
                                        </div>
                                        <div
                                            className="chat-offline-text"
                                            onPointerDown={(e) => { e.stopPropagation(); handleOfflinePointerDown(e, { turnId: turn.id, role: "assistant" }); }}
                                            onPointerUp={(e) => handleMessagePointerUp(e)}
                                            onPointerCancel={handleMessagePointerCancel}
                                            onPointerLeave={handleMessagePointerCancel}
                                            onPointerMove={(e) => {
                                                if (startPosRef.current) {
                                                    const dx = Math.abs(e.clientX - startPosRef.current.x);
                                                    const dy = Math.abs(e.clientY - startPosRef.current.y);
                                                    if (dx > 10 || dy > 10) handleMessagePointerCancel();
                                                }
                                            }}
                                            onContextMenu={(e) => { e.preventDefault(); openOfflineContextMenu({ turnId: turn.id, role: "assistant" }, { x: e.clientX, y: e.clientY }); }}
                                            {...(activeOfflineTarget?.turnId === turn.id && activeOfflineTarget.role === "assistant" ? { "data-active": "" } : {})}
                                        >
                                            {activeOfflineTarget?.turnId === turn.id && activeOfflineTarget.role === "assistant" && renderOfflineContextMenu(turn, "assistant")}
                                            <OfflineAssistantTextBlock
                                                text={offlineDisplay.assistantContent}
                                                defaultExpanded={session.collapseBilingualTranslation !== false ? false : true}
                                                voicePlaying={offlineVoicePlayingText}
                                                voiceBusy={offlineVoiceBusyText}
                                                onVoiceSpeak={!session.isGroup && character ? handleOfflineVoicePlay : undefined}
                                            />
                                        </div>
                                        {offlineDisplay.innerMonologue.trim() && (
                                            <details className="chat-offline-summary-fold chat-offline-inner-fold">
                                                <summary>内心独白</summary>
                                                <div className="chat-offline-summary-content chat-offline-inner-content">{offlineDisplay.innerMonologue.trim()}</div>
                                            </details>
                                        )}
                                        {turn.summary.trim() && (
                                            <details className="chat-offline-summary-fold">
                                                <summary>摘要（{turn.summaryTag || "summary"}）</summary>
                                                <div className="chat-offline-summary-content">
                                                    <BilingualTextBlock
                                                        text={offlineDisplay.summary}
                                                        mode="markdown"
                                                        defaultExpanded={session.collapseBilingualTranslation !== false ? false : true}
                                                    />
                                                </div>
                                            </details>
                                        )}
                                    </div>
                                </div>
                                ) : null}
                                {offlineGeneratedImages
                                    .filter(img => img.createdAt >= turn.createdAt && (!nextTurn || img.createdAt < nextTurn.createdAt))
                                    .map(img => (
                                        <div key={img.id} className="chat-offline-entry-row" data-row-role="assistant">
                                            <div className="chat-offline-entry" data-role="assistant">
                                                {session.isGroup ? (
                                                    <div className="chat-offline-avatar" aria-hidden="true">
                                                        <GroupAvatarGrid items={groupHeaderAvatarItems} />
                                                    </div>
                                                ) : character ? renderCharacterAvatar("chat-offline-avatar") : (
                                                    <div className="chat-offline-avatar" aria-hidden="true">
                                                        {effectiveCharacterAvatar ? <img src={effectiveCharacterAvatar} alt="" /> : <ChatFallbackAvatar />}
                                                    </div>
                                                )}
                                                <div className="chat-offline-label-row">
                                                    <div className="chat-offline-label">{session.isGroup ? (session.groupName || "群聊") : (character?.name || "对方")}</div>
                                                    <div className="chat-offline-time">{formatChatUiTime(img.createdAt)}</div>
                                                </div>
                                                <div className="chat-offline-generated-image">
                                                    {img.mediaData?.imageGenerationStatus === "pending" ? (
                                                        <div className="chat-offline-generated-image-state">正在生成图片…</div>
                                                    ) : img.mediaType === "media_file" && img.mediaUrl ? (
                                                        <button
                                                            type="button"
                                                            className="chat-offline-generated-image-btn"
                                                            title="查看提示词 / 重新生成"
                                                            onClick={e => { e.stopPropagation(); handleOfflineImageClick(img); }}
                                                            onPointerDown={e => handleOfflineImagePointerDown(img, e)}
                                                            onPointerMove={handleOfflineImagePointerMove}
                                                            onPointerUp={clearOfflineImageLongPress}
                                                            onPointerLeave={clearOfflineImageLongPress}
                                                            onPointerCancel={clearOfflineImageLongPress}
                                                            onContextMenu={e => {
                                                                e.preventDefault();
                                                                e.stopPropagation();
                                                                setOfflineImageMenu({ img, x: e.clientX, y: e.clientY });
                                                            }}
                                                        >
                                                            <img src={img.mediaUrl} alt={img.mediaData?.label || "生成图片"} />
                                                        </button>
                                                    ) : img.mediaData?.imageGenerationStatus === "failed" ? (
                                                        <div className="chat-offline-generated-image-state">生成失败{img.mediaData?.imageGenerationError ? `：${img.mediaData.imageGenerationError}` : ""}</div>
                                                    ) : (
                                                        <div className="chat-offline-generated-image-state">正在生成图片…</div>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    ))}
                            </div>
                            );
                        })}
                        {(pendingOfflineUserText || isOfflineGenerating) && (
                            <div className="chat-offline-turn">
                                <div className="chat-offline-entry" data-role="user" style={pendingOfflineUserText ? undefined : { display: "none" }}>
                                    {/* 头像占位：默认 display:none（见 chat.css），供自定义 CSS 显示 */}
                                    <div className="chat-offline-avatar" aria-hidden="true">
                                        {effectiveUserAvatar ? <img src={effectiveUserAvatar} alt="" /> : <User size={18} color="var(--c-text)" />}
                                    </div>
                                    <div className="chat-offline-label">{userIdentity?.name || "你"}</div>
                                    <div className="chat-offline-text">
                                        <BilingualTextBlock
                                            text={renderDisplayText(pendingOfflineUserText, 1, true)}
                                            mode="markdown"
                                            defaultExpanded={session.collapseBilingualTranslation !== false ? false : true}
                                        />
                                    </div>
                                </div>
                                {offlineStreamPreview?.content ? (
                                    /* 流式预览原地长出：与正式剧情正文同结构（头像/角色名/正文区），
                                       正文用轻量 pre-wrap 渲染（避免每帧 markdown/双语解析），落库时原地换成正式排版 */
                                    <div className="chat-offline-entry" data-role="assistant">
                                        {session.isGroup ? (
                                            <div className="chat-offline-avatar" aria-hidden="true">
                                                <GroupAvatarGrid items={groupHeaderAvatarItems} />
                                            </div>
                                        ) : character ? renderCharacterAvatar("chat-offline-avatar") : <div className="chat-offline-avatar" aria-hidden="true">
                                            {effectiveCharacterAvatar ? <img src={effectiveCharacterAvatar} alt="" /> : <ChatFallbackAvatar />}
                                        </div>}
                                        <div className="chat-offline-label-row">
                                            <div className="chat-offline-label">{session.isGroup ? (session.groupName || "群聊") : (character?.name || "对方")}</div>
                                        </div>
                                        <div className="chat-offline-text">
                                            <div className="chat-stream-text whitespace-pre-wrap break-words">{offlineStreamPreview.content}</div>
                                            <span className="chat-stream-cursor" aria-hidden="true" />
                                        </div>
                                    </div>
                                ) : (
                                    <div className="chat-offline-generating">
                                        <span>线下回复生成中</span>
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}
                {!offlineMode && hasMore && (
                    <button
                        type="button"
                        className="chat-sys-msg chat-load-more-button"
                        onClick={loadMore}
                    >
                        <span>查看更多消息</span>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="18 15 12 9 6 15" />
                        </svg>
                    </button>
                )}
                {!offlineMode && projectedMessages.map((msg, idx) => {
                    // ── Voice call group: collapsed widget ──
                    const vcGroup = voiceCallGroups.groups.find(g => g.startIdx === idx);
                    if (vcGroup) {
                        const isExpanded = expandedVoiceCallIds.has(vcGroup.startId);
                        const groupMessages = projectedMessages.slice(vcGroup.startIdx, vcGroup.endIdx + 1);
                        const chatCount = groupMessages.filter(m => uiRole(m) !== "system").length;
                        return (
                            <div key={`vc-${vcGroup.startId}`} className="flex flex-col gap-2">
                                <div
                                    onPointerDown={(e) => { e.stopPropagation(); handleMessagePointerDown(e, `vc-${vcGroup.startId}`); }}
                                    onPointerUp={(e) => handleMessagePointerUp(e)}
                                    onPointerCancel={handleMessagePointerCancel}
                                    onPointerLeave={handleMessagePointerCancel}
                                    onPointerMove={(e) => {
                                        if (startPosRef.current) {
                                            const dx = Math.abs(e.clientX - startPosRef.current.x);
                                            const dy = Math.abs(e.clientY - startPosRef.current.y);
                                            if (dx > 10 || dy > 10) handleMessagePointerCancel();
                                        }
                                    }}
                                    onContextMenu={(e) => { e.preventDefault(); openMessageContextMenu(`vc-${vcGroup.startId}`, { x: e.clientX, y: e.clientY }); }}
                                    onClick={() => {
                                        if (activeMessageId === `vc-${vcGroup.startId}`) return;
                                        setExpandedVoiceCallIds(prev => {
                                            const next = new Set(prev);
                                            if (next.has(vcGroup.startId)) next.delete(vcGroup.startId);
                                            else next.add(vcGroup.startId);
                                            return next;
                                        });
                                    }}
                                    className="chat-sys-msg flex items-center justify-center gap-[6px] py-[6px] px-[14px] mx-auto rounded-2xl cursor-pointer relative"
                                    {...(activeMessageId === `vc-${vcGroup.startId}` ? { "data-active": "" } : {})}
                                >
                                    {vcGroup.callType === "video" ? (
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                                        </svg>
                                    ) : (
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
                                        </svg>
                                    )}
                                    <span>{vcGroup.callType === "video" ? "视频通话" : "语音通话"}{vcGroup.duration ? ` ${vcGroup.duration}` : ""}{chatCount > 0 ? ` · ${chatCount}条消息` : ""}</span>
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                                        className="ui-chevron-down-flip" {...(isExpanded ? { "data-open": "" } : {})}>
                                        <polyline points="6 9 12 15 18 9" />
                                    </svg>
                                    {activeMessageId === `vc-${vcGroup.startId}` && renderDeleteOnlyContextMenu(() => {
                                        const groupMsgIds = groupMessages.map(m => m.id);
                                        void deleteWeixinCloudBeforeLocal(groupMessages, () => {
                                            groupMsgIds.forEach(id => deleteChatMessage(id));
                                            revertEmotionForDeletedMessages(groupMsgIds, groupMessages);
                                            setMessages(prev => prev.filter(m => !groupMsgIds.includes(m.id)));
                                        });
                                    })}
                                </div>
                                {isExpanded && (
                                    <div className="chat-vc-group-border">
                                        {groupMessages.map((gMsg) => (
                                            uiRole(gMsg) === "system" ? (
                                                <div key={gMsg.id} className="flex justify-center">
                                                    <div
                                                        onPointerDown={(e) => { e.stopPropagation(); handleMessagePointerDown(e, gMsg.id); }}
                                                        onPointerUp={(e) => handleMessagePointerUp(e)}
                                                        onPointerCancel={handleMessagePointerCancel}
                                                        onPointerLeave={handleMessagePointerCancel}
                                                        onPointerMove={(e) => {
                                                            if (startPosRef.current) {
                                                                const dx = Math.abs(e.clientX - startPosRef.current.x);
                                                                const dy = Math.abs(e.clientY - startPosRef.current.y);
                                                                if (dx > 10 || dy > 10) handleMessagePointerCancel();
                                                            }
                                                        }}
                                                        onContextMenu={(e) => { e.preventDefault(); openMessageContextMenu(gMsg.id, { x: e.clientX, y: e.clientY }); }}
                                                        className="chat-sys-msg relative cursor-pointer"
                                                        {...(activeMessageId === gMsg.id ? { "data-active": "" } : {})}
                                                    >
                                                        {formatSysMsgForUI(gMsg.content, gMsg)}
                                                        {activeMessageId === gMsg.id && renderDeleteOnlyContextMenu(() => handleDeleteMessage(getStoredActionMessageId(gMsg)))}
                                                    </div>
                                                </div>
                                            ) : (
                                                <div key={gMsg.id} className={`flex ${gMsg.role === "user" ? "justify-end" : "justify-start"}`}>
                                                    <div className="flex flex-col min-w-0 max-w-[75%]">
                                                        {session.isGroup && gMsg.role !== "user" && (
                                                            <span className="chat-group-sender-name">{gMsg.senderName || ""}{renderGroupRoleBadge(gMsg.senderCharacterId)}</span>
                                                        )}
                                                        <div
                                                            onPointerDown={(e) => { e.stopPropagation(); handleMessagePointerDown(e, gMsg.id); }}
                                                            onPointerUp={(e) => handleMessagePointerUp(e)}
                                                            onPointerCancel={handleMessagePointerCancel}
                                                            onPointerLeave={handleMessagePointerCancel}
                                                            onPointerMove={(e) => {
                                                                if (startPosRef.current) {
                                                                    const dx = Math.abs(e.clientX - startPosRef.current.x);
                                                                    const dy = Math.abs(e.clientY - startPosRef.current.y);
                                                                    if (dx > 10 || dy > 10) handleMessagePointerCancel();
                                                                }
                                                            }}
                                                            onContextMenu={(e) => { e.preventDefault(); openMessageContextMenu(gMsg.id, { x: e.clientX, y: e.clientY }); }}
                                                            className={`chat-bubble-role-${gMsg.role} py-2 px-3 rounded-md break-words relative cursor-pointer`}
                                                            {...(activeMessageId === gMsg.id ? { "data-active": "" } : {})}
                                                        >
                                                            <BilingualTextBlock
                                                                text={gMsg.displayProjected ? gMsg.content : renderDisplayText(gMsg.content, gMsg.role === "user" ? 1 : 2, false)}
                                                                mode="markdown"
                                                                defaultExpanded={session.collapseBilingualTranslation !== false ? false : true}
                                                            />
                                                            {activeMessageId === gMsg.id && renderBubbleContextMenu(gMsg, { allowMultiSelect: false })}
                                                        </div>
                                                    </div>
                                                </div>
                                            )
                                        ))}
                                    </div>
                                )}
                            </div>
                        );
                    }

                    // Skip messages that belong to a voice call group (rendered above)
                    if (voiceCallGroups.memberSet.has(idx)) return null;

                    const renderMsg = msg;
                    const isSystemInstruction = isSystemInstructionMessage(renderMsg);
                    const isCompactSystemInstruction = isSystemInstruction && renderMsg.mediaData?.compactSystemInstruction === true;
                    const bubbleDisplayContent = getMessageDisplayContent(renderMsg);
                    let prevVisibleMsg: RenderChatMessage | null = null;
                    for (let prevIdx = idx - 1; prevIdx >= 0; prevIdx -= 1) {
                        if (voiceCallGroups.memberSet.has(prevIdx)) continue;
                        const candidate = projectedMessages[prevIdx];
                        const candidateDisplayContent = getMessageDisplayContent(candidate);
                        if (isHiddenChatFlowMessage(candidate, candidateDisplayContent)) continue;
                        prevVisibleMsg = candidate;
                        break;
                    }
                    const showTime = shouldShowTimestamp(msg.createdAt, prevVisibleMsg?.createdAt ?? null);
                    const isConsecutive = prevVisibleMsg && !showTime && uiRole(prevVisibleMsg) === uiRole(msg) && uiRole(msg) !== "system"
                        && (!session.isGroup || prevVisibleMsg.senderCharacterId === msg.senderCharacterId);
                    // Hide bubbles with no visible content (empty text, stripped music tags, etc.)
                    const visibleContent = getChatFlowVisibleContent(renderMsg, bubbleDisplayContent);
                    const isVisualMedia = isChatVisualMedia(renderMsg);
                    const hiddenEmpty = isHiddenChatFlowMessage(renderMsg, bubbleDisplayContent);
                    const hasFoldedPanel = !!(renderMsg.statusPanel || renderMsg.innerMonologue);
                    // 内心卡片只展示本轮实际输出的状态值；旧数据没有 freshStateValues 时回退到合并快照
                    // 线下模式不画数值面板：线下是小说式叙事，数值破坏沉浸感；
                    // 数值仍由引擎照常解析更新，只是不在这里显示。
                    const cardStateValues = offlineMode ? undefined : (msg.freshStateValues ?? msg.stateValues);
                    const isSilentThought = !visibleContent && !renderMsg.mediaType && hasFoldedPanel && msg.role !== "user";
                    const isStandaloneHtmlPreview = !renderMsg.mediaType && isStandaloneHtmlPreviewContent(bubbleDisplayContent);
                    const isMediaBubble = (renderMsg.mediaType && CHAT_MEDIA_BUBBLE_TYPES.has(renderMsg.mediaType)) || isStandaloneHtmlPreview;
                    // Empty bubble: no visible content AND no visual media AND no folded panel.
                    const isEmptyBubble = !isVisualMedia && !visibleContent && uiRole(msg) !== "system" && !hasFoldedPanel;
                    const selectableStoredId = getSelectableStoredMessageId(msg);
                    const isMultiSelectable = isMultiSelectMode && !!selectableStoredId && !hiddenEmpty;
                    const isMultiSelected = !!selectableStoredId && selectedMessageIds.has(selectableStoredId);
                    const blacklistEvent = msg.mediaData?.blacklistEvent;
                    const isBlacklistEventExpanded = Boolean(blacklistEvent && expandedBlacklistEventIds.has(msg.id));
                    let nextVisibleMsg: RenderChatMessage | null = null;
                    for (let nextIdx = idx + 1; nextIdx < projectedMessages.length; nextIdx += 1) {
                        if (voiceCallGroups.memberSet.has(nextIdx)) continue;
                        const candidate = projectedMessages[nextIdx];
                        const candidateDisplayContent = getMessageDisplayContent(candidate);
                        if (isHiddenChatFlowMessage(candidate, candidateDisplayContent)) continue;
                        nextVisibleMsg = candidate;
                        break;
                    }
                    const nextIsSameSpeaker = nextVisibleMsg && uiRole(nextVisibleMsg) === uiRole(msg) && uiRole(msg) !== "system"
                        && (!session.isGroup || nextVisibleMsg.senderCharacterId === msg.senderCharacterId);
                    const isTail = !nextVisibleMsg || !nextIsSameSpeaker || shouldShowTimestamp(nextVisibleMsg.createdAt, msg.createdAt);
                    const multiSelectWrapperProps = isMultiSelectable ? {
                        onClickCapture: (e: React.MouseEvent) => {
                            e.preventDefault();
                            e.stopPropagation();
                            toggleMultiSelectedMessage(selectableStoredId!);
                        },
                        "data-multi-select": "",
                        ...(isMultiSelected ? { "data-selected": "" } : {}),
                    } : {};

                    return (
                        <div key={msg.id} className="flex flex-col gap-4" {...(hiddenEmpty ? { style: { display: "none" } } : {})} {...(isEmptyBubble && renderMsg.reasoningText && !showTime ? { "data-reasoning-only": "" } : {})}>
                            {showTime && (
                                <div className={`flex justify-center w-full${isQingjiao ? " qj-time-divider" : ""}`}>
                                    <span className="chat-sys-msg py-[2px] px-2 rounded select-none">
                                        {formatChatUiTime(msg.createdAt)}
                                    </span>
                                </div>
                            )}
                            {/* 思维链触发条（Claude app 风格）：点击打开底部弹窗 */}
                            {renderMsg.reasoningText && msg.role !== "user" && uiRole(msg) !== "system" && (
                                <div className="chat-msg-wrapper" data-role={uiRole(msg)} data-reasoning-row="" style={{ marginBottom: -8 }}>
                                    <div className="chat-reasoning-spacer" />
                                    <button
                                        type="button"
                                        className="chat-reasoning-icon"
                                        onClick={(e) => { e.stopPropagation(); openReasoningSheet(renderMsg.reasoningText || null, e.currentTarget); }}
                                        aria-label="查看思考过程"
                                        title="查看思考过程"
                                    >
                                        <Clock size={13} strokeWidth={1.8} />
                                    </button>
                                </div>
                            )}
                            <div
                                id={`message-${msg.id}`}
                                className="chat-msg-wrapper"
                                data-role={uiRole(msg)}
                                {...(isEmptyBubble && renderMsg.reasoningText ? { "data-reasoning-empty": "" } : {})}
                                {...(isConsecutive ? { "data-consecutive": "" } : {})}
                                {...(activeMessageId === msg.id ? { "data-active": "" } : {})}
                                {...(highlightMessageId === msg.id ? { "data-highlight": "" } : {})}
                                {...multiSelectWrapperProps}
                            >
                                {isMultiSelectable && (
                                    <span className="chat-multi-select-check" aria-hidden="true">
                                        {isMultiSelected && <Check size={14} strokeWidth={2.5} />}
                                    </span>
                                )}
                                {uiRole(msg) === "system" ? (
                                    <div
                                        onPointerDown={(e) => { e.stopPropagation(); handleMessagePointerDown(e, msg.id); }}
                                        onPointerUp={(e) => {
                                            const wasLongPress = longPressTriggeredRef.current;
                                            handleMessagePointerUp(e);
                                            if (blacklistEvent && !wasLongPress) {
                                                setExpandedBlacklistEventIds(prev => {
                                                    const next = new Set(prev);
                                                    if (next.has(msg.id)) next.delete(msg.id);
                                                    else next.add(msg.id);
                                                    return next;
                                                });
                                            }
                                        }}
                                        onPointerCancel={handleMessagePointerCancel}
                                        onPointerLeave={handleMessagePointerCancel}
                                        onPointerMove={(e) => {
                                            if (startPosRef.current) {
                                                const dx = Math.abs(e.clientX - startPosRef.current.x);
                                                const dy = Math.abs(e.clientY - startPosRef.current.y);
                                                if (dx > 10 || dy > 10) handleMessagePointerCancel();
                                            }
                                        }}
                                        onContextMenu={(e) => { e.preventDefault(); openMessageContextMenu(msg.id, { x: e.clientX, y: e.clientY }); }}
                                        className={isCompactSystemInstruction
                                            ? "chat-sys-msg break-all max-w-[90%] relative cursor-pointer"
                                            : isSystemInstruction
                                            ? "chat-system-instruction-card relative cursor-pointer"
                                            : `chat-sys-msg break-all max-w-[90%] relative cursor-pointer${blacklistEvent ? " chat-blacklist-event" : ""}${
                                                // 骰子旁白：等骰子落定再淡入，避免剧透点数
                                                msg.content.startsWith("🎲 掷出了") && Date.now() - new Date(msg.createdAt).getTime() < 6000
                                                    ? " dice-aside-reveal"
                                                    : ""
                                            }`}
                                        {...(activeMessageId === msg.id ? { "data-active": "" } : {})}
                                    >
                                        {isCompactSystemInstruction ? (
                                            <span>{getSystemInstructionDisplayContent(msg.content)}</span>
                                        ) : isSystemInstruction ? (
                                            <SystemInstructionCard content={msg.content} />
                                        ) : msg.mediaType === "memory_write_request" ? (
                                            <MemoryWriteRequestCard
                                                msg={msg}
                                                onApprove={handleApproveMemoryWrite}
                                                onIgnore={handleIgnoreMemoryWrite}
                                            />
                                        ) : blacklistEvent ? (
                                            <div className="chat-blacklist-event-content">
                                                <span className="chat-blacklist-event-summary">
                                                    {blacklistEvent === "block"
                                                        ? `${msg.mediaData?.blacklistCharacterName || character?.name || "对方"}被你拉黑了`
                                                        : `你解除了对${msg.mediaData?.blacklistCharacterName || character?.name || "对方"}的拉黑`}
                                                </span>
                                                {isBlacklistEventExpanded && (
                                                    <span className="chat-blacklist-event-detail">
                                                        <span>时间：{formatChatUiTime(msg.createdAt)}</span>
                                                        <span>{blacklistEvent === "block"
                                                            ? `${msg.mediaData?.blacklistUserName || userIdentity?.name || "用户"}把${msg.mediaData?.blacklistCharacterName || character?.name || "对方"}私聊拉黑了，${msg.mediaData?.blacklistCharacterName || character?.name || "对方"}发出的消息会被拒收`
                                                            : `${msg.mediaData?.blacklistUserName || userIdentity?.name || "用户"}解除了对${msg.mediaData?.blacklistCharacterName || character?.name || "对方"}的私聊拉黑，${msg.mediaData?.blacklistCharacterName || character?.name || "对方"}发出的消息恢复正常接收`}</span>
                                                    </span>
                                                )}
                                            </div>
                                        ) : (
                                            <>
                                                {msg.mediaType === "poke"
                                                    ? (() => {
                                                        const sender = msg.mediaData?.pokeSender || (msg.role === "user" ? "你" : (character?.name || "对方"));
                                                        const target = msg.mediaData?.pokeTarget || (msg.role === "user" ? (character?.name || "对方") : "你");
                                                        const displaySender = sender === userIdentity?.name ? "你" : sender;
                                                        const displayTarget = target === userIdentity?.name ? "你" : target;
                                                        return `${displaySender} 拍了拍 ${displayTarget}`;
                                                    })()
                                                    : formatSysMsgForUI(msg.content, msg)}
                                            </>
                                        )}
                                        {activeMessageId === msg.id && renderSystemContextMenu(msg)}
                                    </div>
                                ) : msg.isRetracted ? (
                                    <div
                                        onPointerDown={(e) => { e.stopPropagation(); handleMessagePointerDown(e, msg.id); }}
                                        onPointerUp={(e) => handleMessagePointerUp(e)}
                                        onPointerCancel={handleMessagePointerCancel}
                                        onPointerLeave={handleMessagePointerCancel}
                                        onPointerMove={(e) => {
                                            if (startPosRef.current) {
                                                const dx = Math.abs(e.clientX - startPosRef.current.x);
                                                const dy = Math.abs(e.clientY - startPosRef.current.y);
                                                if (dx > 10 || dy > 10) handleMessagePointerCancel();
                                            }
                                        }}
                                        onContextMenu={(e) => { e.preventDefault(); openMessageContextMenu(msg.id, { x: e.clientX, y: e.clientY }); }}
                                        className="chat-sys-msg mx-auto relative cursor-pointer"
                                        {...(activeMessageId === msg.id ? { "data-active": "" } : {})}
                                    >
                                        {msg.role === "user" ? "你" : (character?.name || "对方")}撤回了一条消息
                                        {activeMessageId === msg.id && renderDeleteOnlyContextMenu(() => handleDeleteMessage(getStoredActionMessageId(msg)), () => startMultiSelectFromMessage(msg))}
                                    </div>
                                ) : (
                                    <>
                                        {msg.role !== "user" && !isEmptyBubble && (
                                            isSilentThought ? (
                                                /* Silent + inner monologue: no avatar, just heart */
                                                <div
                                                    onPointerDown={(e) => { e.stopPropagation(); handleMessagePointerDown(e, msg.id); }}
                                                    onPointerUp={(e) => handleMessagePointerUp(e)}
                                                    onPointerCancel={handleMessagePointerCancel}
                                                    onPointerLeave={handleMessagePointerCancel}
                                                    onPointerMove={(e) => {
                                                        if (startPosRef.current) {
                                                            const dx = Math.abs(e.clientX - startPosRef.current.x);
                                                            const dy = Math.abs(e.clientY - startPosRef.current.y);
                                                            if (dx > 10 || dy > 10) handleMessagePointerCancel();
                                                        }
                                                    }}
                                                    onContextMenu={(e) => { e.preventDefault(); openMessageContextMenu(msg.id, { x: e.clientX, y: e.clientY }); }}
                                                    onClick={(e) => {
                                                        if (activeMessageId === msg.id) return;
                                                        e.stopPropagation();
                                                        setExpandedThinkingId(prev => prev === msg.id ? null : msg.id);
                                                    }}
                                                    className="chat-monologue-heart flex items-center justify-center shrink-0 w-[40px] h-[24px] relative cursor-pointer"
                                                    title={session.isGroup ? `${msg.senderName || "群成员"}的折叠状态` : "查看折叠状态"}
                                                    aria-label={session.isGroup ? `${msg.senderName || "群成员"}的折叠状态` : "查看折叠状态"}
                                                    {...(activeMessageId === msg.id ? { "data-active": "" } : {})}
                                                >
                                                    <span className="chat-monologue-heart ts-18 leading-none inline-block" {...(expandedMonologueId === msg.id ? { "data-active": "" } : {})}><svg viewBox="0 0 16 16" width="18" height="18" style={{display:"block"}}><path d="M8 14s-6-4-6-8c0-2.5 1.5-4 3.5-4 1 0 2 .5 2.5 1.5C8.5 2.5 9.5 2 10.5 2 12.5 2 14 3.5 14 6c0 4-6 8-6 8z" fill="currentColor"/></svg></span>
                                                    {activeMessageId === msg.id && renderDeleteOnlyContextMenu(() => handleDeleteMessage(getStoredActionMessageId(msg)), () => startMultiSelectFromMessage(msg))}
                                                </div>
                                            ) : (
                                                <div className="chat-msg-avatar flex flex-col items-center gap-1 shrink-0">
                                                    {character && !session.isGroup
                                                        ? renderCharacterAvatar("chat-avatar-moments-btn w-[40px] h-[40px] rounded-[20px] bg-[var(--c-input)] overflow-hidden")
                                                        : (() => {
                                                            const sender = (msg.senderCharacterId && groupCharMap.get(msg.senderCharacterId)) || character;
                                                            const avatar = resolveChatCharacterAvatar(sender);
                                                            return <div onDoubleClick={() => {
                                                                if (sender) sendRichMessage("poke", { pokeTarget: sender.name });
                                                            }} className="w-[40px] h-[40px] rounded-[20px] bg-[var(--c-input)] overflow-hidden cursor-pointer">
                                                                {avatar ? <img src={avatar} className="w-full h-full object-cover" alt="" /> : <ChatFallbackAvatar />}
                                                            </div>;
                                                        })()}
                                                </div>
                                            )
                                        )}
                                        {!isSilentThought && !isEmptyBubble && <div
                                            className={`chat-msg-content-wrap flex flex-col min-w-0 max-w-[70%] ${isStandaloneHtmlPreview ? "chat-msg-content-wrap-html" : ""}`}
                                            {...(isStandaloneHtmlPreview ? { "data-html": "true" } : {})}
                                        >
                                            {session.isGroup && msg.role !== "user" && (
                                                <span className="chat-group-sender-name">{msg.senderName || ""}{renderGroupRoleBadge(msg.senderCharacterId)}</span>
                                            )}
                                            <div
                                            {...(editingMessageId !== msg.id ? {
                                                onPointerDown: (e: React.PointerEvent) => { e.stopPropagation(); handleMessagePointerDown(e, msg.id); },
                                                onPointerUp: (e: React.PointerEvent) => handleMessagePointerUp(e),
                                                onPointerCancel: handleMessagePointerCancel,
                                                onPointerLeave: handleMessagePointerCancel,
                                                onPointerMove: (e: React.PointerEvent) => {
                                                    if (startPosRef.current) {
                                                        const dx = Math.abs(e.clientX - startPosRef.current.x);
                                                        const dy = Math.abs(e.clientY - startPosRef.current.y);
                                                        if (dx > 10 || dy > 10) handleMessagePointerCancel();
                                                    }
                                                },
                                                onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); openMessageContextMenu(msg.id, { x: e.clientX, y: e.clientY }); },
                                            } : {})}
                                            className={`chat-bubble-role-${msg.role} ${isMediaBubble ? "chat-bubble-media" : ""} ${isStandaloneHtmlPreview ? "chat-bubble-html-preview" : ""} ${renderMsg.mediaType === "music_share" ? "chat-bubble-music-share" : ""} ${renderMsg.mediaType === "gift" || renderMsg.mediaType === "image" || isStandaloneHtmlPreview ? "rounded-none" : "rounded-md"} break-words relative cursor-pointer select-none`}
                                            style={isStandaloneHtmlPreview ? STANDALONE_CARD_BUBBLE_STYLE : undefined}
                                            data-ui={msg.role === "user" ? "bubble-user" : "bubble-bot"}
                                            data-msg-id={msg.id}
                                            data-media-type={renderMsg.mediaType || "text"}
                                            {...(activeMessageId === msg.id ? { "data-active": "" } : {})}
                                            >
                                            {/* Message Actions Popup */}
                                            {activeMessageId === msg.id && renderBubbleContextMenu(msg)}

                                            <MessageBubble
                                                msg={renderMsg}
                                                quoteSource={renderMsg.mediaType === "quote" ? messages.find(source => source.id === renderMsg.mediaData?.quoteMessageId) : undefined}
                                                displayContent={msg.displayProjected ? undefined : bubbleDisplayContent}
                                                charName={character?.name}
                                                userName={userIdentity?.name || "你"}
                                                groupSize={session.isGroup ? (session.participantIds?.length || 0) + (session.isSpectator ? 0 : 1) : undefined}
                                                onShowDetail={setMediaDetailMsg}
                                                characterId={msg.senderCharacterId || session.contactId}
                                                onFavoriteMedia={() => void favoriteStoredMessages([getStoredActionMessageId(msg)])}
                                                onUpdate={(updated) => setMessages(prev => prev.map(m => m.id === updated.id ? updated : m))}
                                                onSystemMessage={(text) => {
                                                    const sysMsg = pushChatMessage({
                                                        sessionId: session.id,
                                                        role: "system",
                                                        content: text,
                                                    });
                                                    setMessages(prev => [...prev, sysMsg]);
                                                }}
                                                onMusicPlay={handleMusicCardPlay}
                                                onActionSelect={(text) => chatTextInputRef.current?.appendText(text)}
                                                onMeetingInviteAction={handleMeetingInviteAction}
                                                onMeetingInviteTimeChange={handleMeetingInviteTimeChange}
                                                defaultTranslationExpanded={session.collapseBilingualTranslation !== false ? false : true}
                                                voiceTextVisible={voiceTextIds.has(msg.id)}
                                                onToggleVoiceText={() => {
                                                    setVoiceTextIds(prev => {
                                                        const next = new Set(prev);
                                                        if (next.has(msg.id)) next.delete(msg.id); else next.add(msg.id);
                                                        return next;
                                                    });
                                                    setActiveMessageId(null);
                                                }}
                                            />
                                        </div>
                                        {/* 语音转文字：和语音条同列并排，宽度自动与语音条一致 */}
                                        {renderMsg.mediaType === "audio" && voiceTextIds.has(msg.id) && renderMsg.mediaData?.label && (
                                            <div className={`voice-msg-text-bubble${msg.role === "user" ? " voice-msg-text-bubble-user" : ""}`}>
                                                <BilingualTextBlock
                                                    text={msg.displayProjected ? (renderMsg.mediaData?.label || "") : renderDisplayText(renderMsg.mediaData?.label || "", msg.role === "user" ? 1 : 2, false)}
                                                    mode="markdown"
                                                    defaultExpanded={session.collapseBilingualTranslation !== false ? false : true}
                                                />
                                            </div>
                                        )}
                                        {isQingjiao && <span className="qj-msg-time">{formatChatUiTime(msg.createdAt)}</span>}
                                        </div>}
                                        {msg.role !== "user" && !isSilentThought && !isEmptyBubble && hasFoldedPanel && (
                                            <button
                                                onClick={(e) => { e.stopPropagation(); setExpandedThinkingId(prev => prev === msg.id ? null : msg.id); }}
                                                className="chat-monologue-heart bg-none border-none cursor-pointer p-1 ts-14 leading-none self-end shrink-0"
                                                {...(expandedMonologueId === msg.id ? { "data-active": "" } : {})}
                                                title="查看折叠状态"
                                                aria-label="查看折叠状态"
                                            >
                                                <svg viewBox="0 0 16 16" width="14" height="14" style={{display:"block"}}>
                                                    <path d="M8 14s-6-4-6-8c0-2.5 1.5-4 3.5-4 1 0 2 .5 2.5 1.5C8.5 2.5 9.5 2 10.5 2 12.5 2 14 3.5 14 6c0 4-6 8-6 8z" fill="currentColor"/>
                                                </svg>
                                            </button>
                                        )}
                                        {/* 仿真拉黑：角色消息被用户拒收的仿微信红色感叹号（角色气泡右侧） */}
                                        {msg.role === "assistant" && !isSilentThought && !isEmptyBubble && msg.status === "rejected" && (
                                            <span
                                                className="chat-msg-rejected-mark"
                                                role="img"
                                                aria-label="消息已发出，但被对方拒收了"
                                                title="消息已发出，但被对方拒收了"
                                            >
                                                <svg viewBox="0 0 20 20" width="18" height="18" style={{ display: "block" }}>
                                                    <circle cx="10" cy="10" r="9" fill="#fa5151" />
                                                    <rect x="9" y="4.6" width="2" height="7.4" rx="1" fill="#fff" />
                                                    <circle cx="10" cy="14.9" r="1.15" fill="#fff" />
                                                </svg>
                                            </span>
                                        )}
                                        {msg.role === "user" && !isEmptyBubble && (
                                            <div className="chat-msg-avatar w-[40px] h-[40px] rounded-[20px] bg-[var(--c-page-body-bg)] shrink-0 flex items-center justify-center overflow-hidden">
                                                {effectiveUserAvatar ? (
                                                    <img src={effectiveUserAvatar} alt="Me" className="w-full h-full object-cover rounded-[20px]" />
                                                ) : (
                                                    <User size={20} color="var(--c-text)" />
                                                )}
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>
                            {/* 仿真拉黑：拒收提示（仿微信灰字，靠角色一侧） */}
                            {msg.role === "assistant" && msg.status === "rejected" && (
                                <div className="chat-msg-rejected-note">消息已发出，但被对方拒收了</div>
                            )}
                            {/* 状态栏：一律裸渲染，不套便利贴外框（自定义模式下交给用户的渲染代码，
                                否则 [状态栏] 原文直接走 markdown/内联 HTML，让 AI 直出的卡片自己当外框）。
                                状态值跟内心独白走（留在便利贴里）；这轮没有内心独白时便利贴不出现，
                                数值裸放在状态栏上方。 */}
                            {/* 线下模式不渲染线上状态栏：只保留下面的内心独白卡片 */}
                            {hasFoldedPanel && !offlineMode && expandedMonologueId === msg.id
                                && (renderMsg.statusPanel || (!renderMsg.innerMonologue && cardStateValues && cardStateValues.length > 0)) && (
                                <div className="chat-status-bare">
                                    {!renderMsg.innerMonologue && cardStateValues && cardStateValues.length > 0 && (
                                        <StateValuesPanel stateValues={cardStateValues} />
                                    )}
                                    {renderMsg.statusPanel && (
                                        msg.statusRegionMode === "custom" && statusRegionCfg.renderHtml.trim() ? (
                                            <CustomStatusFrame html={statusRegionCfg.renderHtml} raw={renderMsg.statusPanel} />
                                        ) : (
                                            <BilingualTextBlock text={msg.displayProjected ? renderMsg.statusPanel : renderDisplayText(renderMsg.statusPanel, 6, false)} mode="markdown" defaultExpanded={session.collapseBilingualTranslation !== false ? false : true} />
                                        )
                                    )}
                                </div>
                            )}
                            {/* Inner monologue card (sticky note / journal style) */}
                            {hasFoldedPanel && expandedMonologueId === msg.id && renderMsg.innerMonologue && (
                                <div className="chat-thought-card">
                                    {/* Decorative washi tape */}
                                    <div className="chat-thought-tape-left" />
                                    <div className="chat-thought-tape-right" />
                                    {/* Title */}
                                    <div className="chat-thought-title">
                                        内心独白
                                    </div>
                                    {/* State values panel */}
                                    {cardStateValues && cardStateValues.length > 0 && (
                                        <StateValuesPanel stateValues={cardStateValues} />
                                    )}
                                    <div className="chat-thought-body">
                                        <BilingualTextBlock text={msg.displayProjected ? renderMsg.innerMonologue : renderDisplayText(renderMsg.innerMonologue, 6, false)} mode="markdown" defaultExpanded={session.collapseBilingualTranslation !== false ? false : true} />
                                    </div>
                                    {/* Signature */}
                                    <div className="chat-thought-sig">
                                        — {session.isGroup ? (msg.senderName || "群成员") : (character?.name || "TA")}
                                    </div>
                                </div>
                            )}
                            {/* 同意邀请后的倒计时 / 取消提示：聊天卡片外、居中灰字系统提示 */}
                            {renderMsg.mediaType === "meeting_invite"
                                && renderMsg.mediaData?.meetingInviteStatus === "accepted"
                                && (renderMsg.mediaData?.meetingInviteCancelled || renderMsg.mediaData?.meetingInviteFireAt) ? (
                                <div className="flex justify-center w-full">
                                    <span className="chat-sys-msg py-[2px] px-2 rounded select-none">
                                        {renderMsg.mediaData?.meetingInviteCancelled
                                            ? `${userIdentity?.name || "你"}取消了这次约会`
                                            : activeMeetingAppointment && (
                                                renderMsg.id === activeMeetingAppointment.inviteMessageId
                                                || (renderMsg as ChatMessage & { displaySourceId?: string }).displaySourceId === activeMeetingAppointment.inviteMessageId
                                            )
                                                ? (() => {
                                                    const remaining = Math.max(0, Math.ceil((renderMsg.mediaData!.meetingInviteFireAt! - meetingNowTick) / 60_000));
                                                    return remaining > 0 ? `已同意邀请，倒计时 ${remaining} 分钟` : "已同意邀请，正在进入见面…";
                                                })()
                                                : "已同意邀请"}
                                    </span>
                                </div>
                            ) : null}
                        </div>
                    );
                })}
                {/* 流式生成预览：生成中实时显示原文增量，结束后由正式消息替换 */}
                {!offlineMode && streamPreview && (
                    <div className="chat-stream-preview" data-ui="stream-preview">
                        {session.isGroup && streamPreview.parts && streamPreview.parts.length > 0 ? (
                            /* 按空行定型：写完的段落立即成为独立气泡（与最终拆条同规则），只有最后一段带光标打字 */
                            streamPreview.parts.map((part, i) => {
                                const senderChar = groupCharMap.get(part.characterId) || character;
                                const isLastPart = i === (streamPreview.parts?.length ?? 0) - 1;
                                return part.texts.map((segText, j) => {
                                    const isTyping = isLastPart && j === part.texts.length - 1;
                                    return (
                                        <div key={`stream-${part.characterId}-${i}-${j}`} className="chat-msg-wrapper" data-role="assistant">
                                            <div className="chat-msg-avatar flex flex-col items-center gap-1 shrink-0">
                                                <div className="w-[40px] h-[40px] rounded-[20px] bg-[var(--c-input)] overflow-hidden">
                                                    {resolveChatCharacterAvatar(senderChar) ? <img src={resolveChatCharacterAvatar(senderChar)} className="w-full h-full object-cover" alt="" /> : <ChatFallbackAvatar />}
                                                </div>
                                            </div>
                                            <div className="chat-msg-content-wrap flex flex-col min-w-0 max-w-[70%]">
                                                <span className="chat-group-sender-name">{part.characterName}</span>
                                                <div className="chat-bubble-role-assistant chat-stream-bubble break-words rounded-md px-3 py-2">
                                                    {/* 流式预览用轻量 pre-wrap 渲染：避免每帧跑 markdown/双语解析导致闪烁卡顿 */}
                                                    <div className="chat-stream-text whitespace-pre-wrap break-words">{segText}</div>
                                                    {isTyping && <span className="chat-stream-cursor" aria-hidden="true" />}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                });
                            })
                        ) : streamPreview.texts && streamPreview.texts.length > 0 ? (
                            streamPreview.texts.map((segText, j) => {
                                const isTyping = j === (streamPreview.texts?.length ?? 0) - 1;
                                return (
                                    <div key={`stream-seg-${j}`} className="chat-msg-wrapper" data-role="assistant">
                                        <div className="chat-msg-avatar flex flex-col items-center gap-1 shrink-0">
                                            {character && !session.isGroup ? renderCharacterAvatar("chat-avatar-moments-btn w-[40px] h-[40px] rounded-[20px] bg-[var(--c-input)] overflow-hidden") : <div className="w-[40px] h-[40px] rounded-[20px] bg-[var(--c-input)] overflow-hidden">
                                                {effectiveCharacterAvatar ? <img src={effectiveCharacterAvatar} className="w-full h-full object-cover" alt="" /> : <ChatFallbackAvatar />}
                                            </div>}
                                        </div>
                                        <div className="chat-msg-content-wrap flex flex-col min-w-0 max-w-[70%]">
                                            <div className="chat-bubble-role-assistant chat-stream-bubble break-words rounded-md px-3 py-2">
                                                {/* 流式预览用轻量 pre-wrap 渲染：避免每帧跑 markdown/双语解析导致闪烁卡顿 */}
                                                <div className="chat-stream-text whitespace-pre-wrap break-words">{segText}</div>
                                                {isTyping && <span className="chat-stream-cursor" aria-hidden="true" />}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })
                        ) : null}
                    </div>
                )}
                {/* Scroll anchor: browser keeps this in view when content above changes height */}
                <div style={{ overflowAnchor: 'auto', height: 1 }} />
            </div>

            {/* Input Bar — absolute at bottom, same layer as header */}
            {isMultiSelectMode && !offlineMode && (
                <div className="chat-multi-select-bar chat-room-main-pane" data-ui="multi-select">
                    <button
                        type="button"
                        className="chat-multi-select-icon-btn"
                        onClick={cancelMultiSelect}
                        aria-label="退出多选"
                        title="退出多选"
                    >
                        <X size={20} strokeWidth={1.8} />
                    </button>
                    <div className="chat-multi-select-summary">
                        <strong>已选 {selectedMessageIds.size} 条</strong>
                        <span>
                            {multiDeleteTargetIds.length > selectedMessageIds.size
                                ? `实际删除 ${multiDeleteTargetIds.length} 条，含隐藏历史`
                                : `实际删除 ${multiDeleteTargetIds.length} 条`}
                        </span>
                    </div>
                    <button
                        type="button"
                        className="chat-multi-select-delete-btn chat-multi-select-favorite-btn"
                        disabled={selectedMessageIds.size === 0}
                        onClick={async () => {
                            await favoriteStoredMessages(Array.from(selectedMessageIds));
                            cancelMultiSelect();
                        }}
                    >
                        <Bookmark size={18} strokeWidth={1.8} />
                        收藏
                    </button>
                    <button
                        type="button"
                        className="chat-multi-select-delete-btn"
                        disabled={selectedMessageIds.size === 0 || multiDeleteTargetIds.length === 0}
                        onClick={confirmMultiDelete}
                    >
                        <Trash2 size={18} strokeWidth={1.8} />
                        删除
                    </button>
                </div>
            )}
            {reverseInvitation && !inspection && <ReversePhoneInvitation key={reverseInvitation.resumeId ?? "new-invitation"} characterId={session.contactId} chatSessionId={session.id} resumeSessionId={reverseInvitation.resumeId}
                onAccepted={resumeId => { setReverseInvitation(null); setReversePhone({ resumeId, autoContinue: true }); }} onClose={() => setReverseInvitation(null)} />}
            {inspection ? <div className="chat-input-bar rp-chat-draft" data-reverse-target="draft">
                <span>{inspection.typing ? "他正在打字中" : "手机正在被他控制～"}</span>
                <textarea aria-label="角色代回复内容" value={inspection.draft ?? ""} readOnly />
                <button type="button" data-reverse-target="send" className={inspection.sending ? "rp-send-active" : ""}>发送</button>
            </div> : !isMultiSelectMode && (offlineMode ? (
                <OfflineTextInputBar
                    key={session.id}
                    ref={offlineTextInputRef}
                    sessionId={session.id}
                    isOfflineGenerating={isOfflineGenerating}
                    isSpectator={!!session.isGroup && !!session.isSpectator}
                    enterToSendEnabled={enterToSendEnabled}
                    onToggleOfflineMode={toggleOfflineMode}
                    onSendText={handleOfflineSend}
                    onStopGeneration={clearOfflineGeneration}
                    restoreDraft={offlineDraftRestore}
                    danmakuEnabled={session.danmakuEnabled !== false}
                    showDanmakuPanel={showDanmakuPanel}
                    onToggleDanmakuPanel={() => { setShowDanmakuPanel(!showDanmakuPanel); setShowOfflineImagePanel(false); setShowEmojiPanel(false); setShowStickerPanel(false); setShowPlusMenu(false); }}
                    danmakuItems={danmakuItems}
                    danmakuHighlightFrom={danmakuHighlightFrom}
                    danmakuLoading={danmakuLoading}
                    danmakuError={danmakuError}
                    onRefreshDanmaku={() => { void runDanmakuGeneration("offline"); }}
                    showImagePanel={showOfflineImagePanel}
                    imageBusy={offlineImageBusy}
                    onToggleImagePanel={() => { setShowOfflineImagePanel(v => !v); setShowDanmakuPanel(false); setShowEmojiPanel(false); setShowStickerPanel(false); setShowPlusMenu(false); }}
                    onGenerateImage={kind => { void handleOfflineGenerateImage(kind); }}
                />
            ) : (
            <ChatTextInputBar
                ref={chatTextInputRef}
                sessionId={session.id}
                characterName={character?.name || "对方"}
                characterId={session.contactId}
                isQingjiao={isQingjiao}
	                isGroup={!!session.isGroup}
	                isSpectator={!!session.isGroup && !!session.isSpectator}
	                muteUntilMs={session.isGroup && session.groupMutes?.[GROUP_SELF_KEY] ? new Date(session.groupMutes[GROUP_SELF_KEY]).getTime() : 0}
	                isGenerating={isGenerating}
	                theaterMode={theaterMode}
	                enterToSendEnabled={enterToSendEnabled}
	                storyEntryEnabled={storyEntryEnabled}
	                quotingMessage={quotingMessage}
                showEmojiPanel={showEmojiPanel}
                showStickerPanel={showStickerPanel}
                showDanmakuPanel={showDanmakuPanel}
                danmakuEnabled={session.danmakuEnabled !== false}
                showPlusMenu={showPlusMenu}
                danmakuItems={danmakuItems}
                danmakuHighlightFrom={danmakuHighlightFrom}
                danmakuLoading={danmakuLoading}
                danmakuError={danmakuError}
                customPlusActions={customPlusActions}
                onClearQuote={() => setQuotingMessage(null)}
                onToggleOfflineMode={toggleOfflineMode}
                onClosePanels={() => { setShowEmojiPanel(false); setShowStickerPanel(false); setShowDanmakuPanel(false); setShowPlusMenu(false); }}
	                onToggleEmojiPanel={() => { setShowEmojiPanel(!showEmojiPanel); setShowStickerPanel(false); setShowDanmakuPanel(false); setShowPlusMenu(false); }}
	                onToggleStickerPanel={() => { setShowStickerPanel(!showStickerPanel); setShowEmojiPanel(false); setShowDanmakuPanel(false); setShowPlusMenu(false); }}
	                onToggleDanmakuPanel={() => { setShowDanmakuPanel(!showDanmakuPanel); setShowEmojiPanel(false); setShowStickerPanel(false); setShowPlusMenu(false); }}
	                onRefreshDanmaku={() => { void runDanmakuGeneration(offlineMode ? "offline" : "online"); }}
	                onTogglePlusMenu={() => { setShowPlusMenu(!showPlusMenu); setShowEmojiPanel(false); setShowStickerPanel(false); setShowDanmakuPanel(false); }}
	                onToggleTheaterMode={toggleTheaterMode}
	                onCloseTheaterMode={closeTheaterMode}
	                onOpenRichModal={(modal) => { setShowPlusMenu(false); if ((modal as string) === "listening") setShowMusicPanel(true); else setRichModal(modal); }}
                onOpenCustomPlusAction={handleOpenCustomPlusAction}
                onOpenChatStats={() => { setShowPlusMenu(false); setShowChatStats(true); }}
                onOpenDaySchedule={() => { setShowPlusMenu(false); setScheduleMemberPickerVisible(false); setScheduleSheetMemberId(scheduleMembers[0]?.id || ""); setShowDaySchedule(true); }}
                onStartVideoCall={() => { cancelFollowUp(session.id); setShowPlusMenu(false); setCallInitiator("user"); setShowVideoCall(true); }}
                onStartVoiceCall={() => { cancelFollowUp(session.id); setShowPlusMenu(false); setCallInitiator("user"); setShowVoiceCall(true); }}
                onReversePhone={() => { cancelFollowUp(session.id); clearStuckGeneration(); setShowPlusMenu(false); if (!reverseInvitation) setReverseInvitation({}); }}
                onSendText={handleSendText}
                onStopGeneration={clearStuckGeneration}
                onTriggerAIResponse={triggerAIResponse}
                onSendSticker={(name, url) => { setShowStickerPanel(false); sendRichMessage("sticker", { label: name, stickerUrl: url }); }}
            />
            ))}

            {scheduleDrafts && scheduleDrafts.length > 0 && (
                <div className="modal-overlay" onClick={() => setScheduleDrafts(null)}>
                    <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            width: "min(72%, 288px)",
                            maxHeight: "70vh",
                            display: "flex",
                            flexDirection: "column",
                            gap: 12,
                            padding: "16px 14px 10px",
                            borderRadius: 22,
                            background: "color-mix(in srgb, var(--c-panel) 72%, transparent)",
                            backdropFilter: "blur(22px) saturate(150%)",
                            WebkitBackdropFilter: "blur(22px) saturate(150%)",
                            border: "1px solid color-mix(in srgb, var(--c-card-border) 40%, transparent)",
                            boxShadow: "0 18px 48px rgba(0,0,0,.18), inset 0 1px 0 rgba(255,255,255,.5)",
                        }}
                    >
                        <div className="text-center font-semibold text-[calc(15px*var(--app-text-scale,1))] text-[var(--c-text-title)]">添加到日历</div>
                        <div className="flex min-h-0 flex-col gap-3" style={{ overflowY: "auto" }}>
                            {scheduleDrafts.map((item, index) => (
                                <div
                                    key={index}
                                    className="flex flex-col gap-2 rounded-2xl px-4 py-3"
                                    style={{
                                        textAlign: "left",
                                        background: "color-mix(in srgb, var(--c-card) 62%, transparent)",
                                        border: "1px solid color-mix(in srgb, var(--c-card-border) 45%, transparent)",
                                    }}
                                >
                                    <input
                                        type="text"
                                        value={item.title}
                                        placeholder="事项"
                                        onChange={(e) => updateScheduleDraft(index, { title: e.target.value })}
                                        className="w-full bg-transparent p-0 text-[calc(14.5px*var(--app-text-scale,1))] font-bold leading-snug text-[var(--c-text-title)] outline-none placeholder:font-bold placeholder:text-[var(--c-text-muted)]"
                                        style={{ border: "none" }}
                                    />
                                    <div className="flex flex-col gap-1.5">
                                        <div className="flex items-center gap-3">
                                            <span className="w-[32px] shrink-0 text-[calc(11.5px*var(--app-text-scale,1))] text-[var(--c-text-muted)]">日期</span>
                                            <div className="relative flex min-w-0 flex-1 items-center">
                                                <div className="pointer-events-none flex min-w-0 items-center gap-1.5">
                                                    <span className="text-[calc(12.5px*var(--app-text-scale,1))] text-[var(--c-text-title)]">
                                                        {item.date ? item.date.replaceAll("-", "/") : "选择日期"}
                                                    </span>
                                                    {/^\d{4}-\d{2}-\d{2}$/.test(item.date) && (
                                                        <span className="shrink-0 text-[calc(12px*var(--app-text-scale,1))] text-[var(--c-text-muted)]">
                                                            {getWeekdayLabel(item.date)}
                                                        </span>
                                                    )}
                                                </div>
                                                {/* 透明原生输入铺满整行：点一下直接进系统日期选择器，也不显示自带箭头 */}
                                                <input
                                                    type="date"
                                                    value={item.date}
                                                    onChange={(e) => updateScheduleDraft(index, { date: e.target.value })}
                                                    onClick={(e) => {
                                                        try { e.currentTarget.showPicker?.(); } catch {}
                                                    }}
                                                    aria-label="选择日期"
                                                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                                                    style={{ border: "none" }}
                                                />
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className="w-[32px] shrink-0 text-[calc(11.5px*var(--app-text-scale,1))] text-[var(--c-text-muted)]">时间</span>
                                            <div className="relative flex min-w-0 flex-1 items-center gap-1 text-[calc(12.5px*var(--app-text-scale,1))] text-[var(--c-text-title)]">
                                                <span className="pointer-events-none">{item.startTime || "--:--"}</span>
                                                <span className="pointer-events-none">–</span>
                                                <span className="pointer-events-none">{item.endTime || "--:--"}</span>
                                                {/* 透明原生输入分别盖在左右两段时间上，点哪段就改哪段 */}
                                                <input
                                                    type="time"
                                                    value={item.startTime}
                                                    onChange={(e) => updateScheduleDraft(index, { startTime: e.target.value })}
                                                    onClick={(e) => {
                                                        try { e.currentTarget.showPicker?.(); } catch {}
                                                    }}
                                                    aria-label="开始时间"
                                                    className="absolute left-0 top-0 h-full cursor-pointer opacity-0"
                                                    style={{ border: "none", width: "45%" }}
                                                />
                                                <input
                                                    type="time"
                                                    value={item.endTime}
                                                    onChange={(e) => updateScheduleDraft(index, { endTime: e.target.value })}
                                                    onClick={(e) => {
                                                        try { e.currentTarget.showPicker?.(); } catch {}
                                                    }}
                                                    aria-label="结束时间"
                                                    className="absolute right-0 top-0 h-full cursor-pointer opacity-0"
                                                    style={{ border: "none", width: "45%" }}
                                                />
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-3">
                                            <span className="w-[32px] shrink-0 text-[calc(11.5px*var(--app-text-scale,1))] text-[var(--c-text-muted)]">地点</span>
                                            <input
                                                type="text"
                                                value={item.location}
                                                placeholder="未定"
                                                onChange={(e) => updateScheduleDraft(index, { location: e.target.value })}
                                                className="min-w-0 flex-1 bg-transparent p-0 text-[calc(12.5px*var(--app-text-scale,1))] text-[var(--c-text-title)] outline-none placeholder:text-[var(--c-text-muted)]"
                                                style={{ border: "none" }}
                                            />
                                        </div>
                                    </div>
                                </div>
                            ))}
                            <div className="flex flex-col gap-2" style={{ textAlign: "left" }}>
                                <span className="text-[calc(11.5px*var(--app-text-scale,1))] text-[var(--c-text-muted)]">加入日历（可多选）</span>
                                <div className="flex flex-wrap gap-2">
                                    {scheduleCharacters.map(item => {
                                        const selected = scheduleTargetIds.includes(item.id);
                                        return (
                                            <button
                                                key={item.id}
                                                type="button"
                                                onClick={() => toggleScheduleTarget(item.id)}
                                                className="rounded-full px-3 py-1.5 text-[calc(12px*var(--app-text-scale,1))] font-medium transition-colors"
                                                style={selected
                                                    ? { background: "rgba(255,255,255,0.62)", color: "var(--c-text-title)", border: "1px solid rgba(255,255,255,0.85)" }
                                                    : { background: "color-mix(in srgb, var(--c-card) 70%, transparent)", color: "var(--c-text)", border: "1px solid transparent" }}
                                            >
                                                {item.name}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                        <div className="flex items-center justify-end gap-5 pt-1">
                            <button
                                type="button"
                                onClick={() => setScheduleDrafts(null)}
                                className="bg-transparent px-1 py-1 text-[calc(13px*var(--app-text-scale,1))] text-[var(--c-text-muted)]"
                            >
                                取消
                            </button>
                            <button
                                type="button"
                                onClick={confirmAddSchedule}
                                className="bg-transparent px-1 py-1 text-[calc(13px*var(--app-text-scale,1))] font-semibold"
                                style={{ color: "var(--c-icon-active)" }}
                            >
                                加入日历
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {scheduleConflicts && scheduleConflicts.length > 0 && (
                <div className="modal-overlay" onClick={() => setScheduleConflicts(null)}>
                    <div
                        onClick={(e) => e.stopPropagation()}
                        style={{
                            width: "min(72%, 300px)",
                            display: "flex",
                            flexDirection: "column",
                            gap: 12,
                            padding: "16px 14px 10px",
                            borderRadius: 22,
                            background: "color-mix(in srgb, var(--c-panel) 72%, transparent)",
                            backdropFilter: "blur(22px) saturate(150%)",
                            WebkitBackdropFilter: "blur(22px) saturate(150%)",
                            border: "1px solid color-mix(in srgb, var(--c-card-border) 40%, transparent)",
                            boxShadow: "0 18px 48px rgba(0,0,0,.18), inset 0 1px 0 rgba(255,255,255,.5)",
                        }}
                    >
                        <div className="text-center font-semibold text-[calc(15px*var(--app-text-scale,1))] text-[var(--c-text-title)]">该时间已有日程</div>
                        <div className="flex flex-col gap-2" style={{ textAlign: "left", maxHeight: "36vh", overflowY: "auto" }}>
                            {scheduleConflicts.map(conflict => (
                                <div
                                    key={`${conflict.characterId}-${conflict.itemId}`}
                                    className="rounded-xl px-3 py-2"
                                    style={{ background: "color-mix(in srgb, var(--c-card) 62%, transparent)" }}
                                >
                                    <div className="truncate text-[calc(13px*var(--app-text-scale,1))] font-semibold text-[var(--c-text-title)]">{conflict.title}</div>
                                    <div className="menu-desc truncate">{conflict.characterName} · {conflict.date} {conflict.startTime}-{conflict.endTime}</div>
                                </div>
                            ))}
                        </div>
                        <div className="flex items-center justify-end gap-4 pt-1">
                            <button
                                type="button"
                                onClick={() => setScheduleConflicts(null)}
                                className="bg-transparent px-1 py-1 text-[calc(13px*var(--app-text-scale,1))] text-[var(--c-text-muted)]"
                            >
                                取消
                            </button>
                            <button
                                type="button"
                                onClick={() => writeScheduleItems([])}
                                className="bg-transparent px-1 py-1 text-[calc(13px*var(--app-text-scale,1))] font-semibold text-[var(--c-text-title)]"
                            >
                                新增
                            </button>
                            <button
                                type="button"
                                onClick={() => writeScheduleItems(scheduleConflicts)}
                                className="bg-transparent px-1 py-1 text-[calc(13px*var(--app-text-scale,1))] font-semibold"
                                style={{ color: "var(--c-icon-active)" }}
                            >
                                覆盖原日程
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {showConfirmMultiDelete && (
                <ConfirmDialog
                    title="删除选中消息？"
                    message={
                        multiDeleteTargetIds.length > selectedMessageIds.size
                            ? `将删除已选消息，并一并删除相邻已选消息之间的隐藏历史。实际删除 ${multiDeleteTargetIds.length} 条，删除后无法恢复。`
                            : `将删除已选的 ${multiDeleteTargetIds.length} 条消息，删除后无法恢复。`
                    }
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="删除"
                    cancelLabel="取消"
                    onConfirm={handleMultiDeleteConfirmed}
                    onCancel={() => setShowConfirmMultiDelete(false)}
                />
            )}

            {showCharacterMoments && character && wrapperRef.current?.parentElement && createPortal(
                <div className="chat-settings-layer absolute inset-0 z-50 bg-[var(--c-page-body-bg)]">
                    <MomentsFeed profileCharacterId={character.id} profileChatAccountId={session.chatAccountId ?? null} onCloseApp={() => setShowCharacterMoments(false)} />
                </div>,
                wrapperRef.current.parentElement
            )}

            {/* Settings Panel — portaled outside session-scoped CSS, preserves chat room mount */}
            {showSettings && wrapperRef.current?.parentElement && createPortal(
                <div className="chat-settings-layer absolute inset-0 z-50">
                    <ChatSettingsPanel
                        session={session}
                        onClose={() => {
                            setShowSettings(false);
                            // Reload messages in case history was cleared
                            syncMessagesFromStorage();
                        }}
                        onJumpToMessage={(messageId) => {
                            setShowSettings(false);
                            jumpToStoredMessage(messageId);
                        }}
                        onToolHistoryCleared={syncMessagesFromStorage}
                        offlineHistoryBusy={isOfflineGenerating}
                        onOfflineHistoryCleared={() => {
                            setOfflineTurns([]);
                            setOfflineVisibleCount(OFFLINE_INITIAL_LOAD);
                            setPendingOfflineUserText("");
                            offlineGenerationInputRef.current = "";
                            setActiveOfflineTarget(null);
                            setContextMenuAnchor(null);
                            setEditingOfflineTarget(null);
                            setEditingOfflineContent("");
                            showChatToast("已清空线下聊天记录");
                        }}
                        onDeleteFriend={() => onBack()}
                        onSessionDeleted={() => {
                            setShowSettings(false);
                            (onDeleted ?? onBack)();
                        }}
                    />
                </div>,
                wrapperRef.current.parentElement
            )}

            {showChatStats && (
                <ChatStatsOverlay
                    currentSessionId={session.id}
                    userAvatar={effectiveUserAvatar}
                    userName={userIdentity?.name || "你"}
                    onClose={() => setShowChatStats(false)}
                />
            )}

            {showDaySchedule && (
                <div className="modal-overlay" data-ui="modal" role="dialog" aria-modal="true" aria-label="今日日程" onClick={() => setShowDaySchedule(false)}>
                    <div
                        onClick={event => {
                            event.stopPropagation();
                            if (scheduleMemberPickerVisible) setScheduleMemberPickerVisible(false);
                        }}
                        style={{
                            width: "min(78%, 320px)",
                            maxHeight: "84%",
                            overflowY: "auto",
                            display: "flex",
                            flexDirection: "column",
                            gap: 12,
                            padding: "16px 14px 12px",
                            borderRadius: 22,
                            background: "color-mix(in srgb, var(--c-panel) 74%, transparent)",
                            backdropFilter: "blur(22px) saturate(150%)",
                            WebkitBackdropFilter: "blur(22px) saturate(150%)",
                            border: "1px solid color-mix(in srgb, var(--c-card-border) 40%, transparent)",
                            boxShadow: "0 18px 48px rgba(0,0,0,.18), inset 0 1px 0 rgba(255,255,255,.5)",
                        }}
                    >
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <div style={{ position: "relative", flexShrink: 0 }}>
                                <button
                                    type="button"
                                    onClick={event => {
                                        event.stopPropagation();
                                        if (!session.isGroup || scheduleMembers.length <= 1) return;
                                        setScheduleMemberPickerVisible(visible => !visible);
                                    }}
                                    aria-label={session.isGroup && scheduleMembers.length > 1 ? "切换角色" : undefined}
                                    style={{ width: 36, height: 36, padding: 0, minHeight: 0, border: 0, borderRadius: "50%", overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, fontWeight: 700, color: "var(--c-text-title)", background: "color-mix(in srgb, var(--c-accent) 14%, transparent)", cursor: session.isGroup && scheduleMembers.length > 1 ? "pointer" : "default" }}
                                >
                                    {scheduleSheetAvatar ? (
                                        <img src={scheduleSheetAvatar} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                                    ) : ((scheduleSheetMember?.name || "?").trim().charAt(0))}
                                </button>
                                {scheduleMemberPickerVisible && scheduleMemberOptions.length > 0 && (
                                    <div
                                        onClick={event => event.stopPropagation()}
                                        style={{
                                            position: "absolute",
                                            top: 42,
                                            left: 0,
                                            zIndex: 30,
                                            display: "flex",
                                            gap: 4,
                                            padding: 6,
                                            borderRadius: 14,
                                            maxWidth: 180,
                                            overflowX: "auto",
                                            background: "color-mix(in srgb, var(--c-panel) 92%, transparent)",
                                            backdropFilter: "blur(20px) saturate(150%)",
                                            WebkitBackdropFilter: "blur(20px) saturate(150%)",
                                            border: "1px solid color-mix(in srgb, var(--c-card-border) 45%, transparent)",
                                            boxShadow: "0 12px 30px rgba(0,0,0,.22)",
                                        }}
                                    >
                                        {scheduleMemberOptions.map(item => {
                                            const selected = item.id === scheduleSheetMember?.id;
                                            return (
                                                <button
                                                    key={item.id}
                                                    type="button"
                                                    onClick={() => { setScheduleSheetMemberId(item.id); setScheduleMemberPickerVisible(false); }}
                                                    style={{ flex: "0 0 auto", width: 30, display: "flex", flexDirection: "column", alignItems: "center", gap: 3, padding: 0, minHeight: 0, border: 0, background: "none", cursor: "pointer" }}
                                                >
                                                    <span style={{ width: 16, height: 16, borderRadius: "50%", overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 8, fontWeight: 700, color: "var(--c-text-title)", background: "color-mix(in srgb, var(--c-accent) 14%, transparent)", boxShadow: selected ? "0 0 0 1.5px var(--c-icon-active)" : "none" }}>
                                                        {item.avatar ? <img src={item.avatar} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : (item.name || "?").trim().charAt(0)}
                                                    </span>
                                                    <span className="truncate" style={{ maxWidth: 30, fontSize: 9.5, fontWeight: selected ? 700 : 500, color: selected ? "var(--c-text-title)" : "var(--c-text-sub)" }}>{item.name || "未命名"}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                            <div style={{ flex: 1, minWidth: 0, textAlign: "center" }}>
                                <div className="text-[calc(15px*var(--app-text-scale,1))] font-semibold text-[var(--c-text-title)]">今日日程</div>
                                <div className="menu-desc" style={{ marginTop: 2 }}>
                                    {todayScheduleLabel} · {(scheduleSheetMember?.name || (session.isGroup ? "群成员" : "对方"))}
                                </div>
                            </div>
                            <div style={{ width: 36, flexShrink: 0 }} />
                        </div>
                        {todayScheduleEntries.length === 0 ? (
                            <p className="menu-desc" style={{ textAlign: "center", padding: "16px 0" }}>今天没有安排日程</p>
                        ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                                {todayScheduleEntries.map(entry => (
                                    <div
                                        key={entry.key}
                                        style={{
                                            display: "flex",
                                            gap: 10,
                                            padding: "10px 12px",
                                            borderRadius: 14,
                                            background: entry.active ? "color-mix(in srgb, var(--c-accent) 10%, transparent)" : "color-mix(in srgb, var(--c-card) 62%, transparent)",
                                            border: entry.active ? "1px solid color-mix(in srgb, var(--c-accent) 45%, transparent)" : "1px solid transparent",
                                        }}
                                    >
                                        <div style={{ width: 44, flexShrink: 0 }}>
                                            <div className="text-[calc(12.5px*var(--app-text-scale,1))] font-bold text-[var(--c-text-title)]">{entry.item.startTime}</div>
                                            <div className="text-[calc(10.5px*var(--app-text-scale,1))] text-[var(--c-text-sub)]">{entry.item.endTime}</div>
                                        </div>
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                            <div className="text-[calc(13px*var(--app-text-scale,1))] font-semibold text-[var(--c-text-title)]" style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                                <span style={{ wordBreak: "break-word" }}>{entry.item.emoji ? `${entry.item.emoji} ` : ""}{entry.item.title}</span>
                                                {entry.active && (
                                                    <span className="text-[calc(9.5px*var(--app-text-scale,1))] font-bold" style={{ color: "var(--c-icon-active)", border: "1px solid currentColor", borderRadius: 999, padding: "0 5px", lineHeight: 1.5 }}>进行中</span>
                                                )}
                                            </div>
                                            {(entry.ownerName || entry.item.location) && (
                                                <div className="menu-desc" style={{ marginTop: 2, whiteSpace: "normal", overflow: "visible", textOverflow: "clip", wordBreak: "break-word" }}>
                                                    {entry.ownerName ? `${entry.ownerName}${entry.item.location ? " · " : ""}` : ""}{entry.item.location || ""}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            )}

            {!inspection && !session.isGroup && <ReversePhoneNotice key={`reverse-notice-${session.id}`} characterId={session.contactId} blocked={!!reversePhone || !!reverseInvitation || showSettings || showVoiceCall || showVideoCall || forcedStoryTransition} onView={id=>setReversePhone({replayId:id})} />}
            {reversePhone && !inspection && <ReversePhoneLayer><ReversePhoneApp initialCharacterId={session.contactId} resumeSessionId={reversePhone.resumeId} autoContinue={reversePhone.autoContinue} initialReplayId={reversePhone.replayId} initialPanel={reversePhone.replayId?"history":undefined} onClose={closeReversePhone} /></ReversePhoneLayer>}
            {activeCustomChatPlus && activeCustomChatPlus.presentation === "none" && (
                <div className="chat-custom-app-headless" aria-hidden="true">
                    <CustomAppRunner
                        app={activeCustomChatPlus.app}
                        launchContext={activeCustomChatPlus.launchContext}
                        embedded
                        onClose={() => setActiveCustomChatPlus(null)}
                        onNotice={showChatToast}
                    />
                </div>
            )}

            {activeCustomChatPlus && activeCustomChatPlus.presentation !== "none" && (
                <div
                    className={`chat-custom-app-layer is-${activeCustomChatPlus.presentation}`}
                    role="presentation"
                    onClick={() => setActiveCustomChatPlus(null)}
                >
                    <div
                        className="chat-custom-app-shell"
                        role="dialog"
                        aria-modal="true"
                        aria-label={activeCustomChatPlus.action.label}
                        style={{
                            "--chat-custom-app-panel-height": normalizeCustomPanelHeight(activeCustomChatPlus.action.panelHeight) ?? undefined,
                        } as React.CSSProperties}
                        onClick={event => event.stopPropagation()}
                    >
                        <div className="chat-custom-app-head">
                            <div className="chat-custom-app-title">
                                <span className="chat-custom-app-icon" aria-hidden="true">
                                    {activeCustomChatPlus.app.iconDataUrl ? <img src={activeCustomChatPlus.app.iconDataUrl} alt="" /> : <Blocks size={18} />}
                                </span>
                                <span>{activeCustomChatPlus.action.label}</span>
                            </div>
                            <button
                                type="button"
                                className="chat-custom-app-close"
                                onClick={() => setActiveCustomChatPlus(null)}
                                aria-label="关闭"
                            >
                                <X size={18} strokeWidth={2} />
                            </button>
                        </div>
                        <div className="chat-custom-app-body">
                            <CustomAppForegroundBoundary
                                key={activeCustomChatPlus.app.id}
                                appName={activeCustomChatPlus.app.name}
                                appId={activeCustomChatPlus.app.id}
                                appVersion={activeCustomChatPlus.app.version}
                                manifestId={activeCustomChatPlus.app.manifest?.id}
                                closeLabel="返回聊天"
                                onClose={() => setActiveCustomChatPlus(null)}
                            >
                                <CustomAppRunner
                                    app={activeCustomChatPlus.app}
                                    launchContext={activeCustomChatPlus.launchContext}
                                    embedded
                                    onClose={() => setActiveCustomChatPlus(null)}
                                    onNotice={showChatToast}
                                />
                            </CustomAppForegroundBoundary>
                        </div>
                    </div>
                </div>
            )}

            {/* Rich Media Input Modals */}
            {richModal === "voice_msg" && (
                <VoiceRecordModal
                    characterId={session.contactId}
                    onSend={(text, audioDataUrl) => {
                        setRichModal(null);
                        sendRichMessage("audio", { label: text }, "", audioDataUrl);
                    }}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "text_photo" && (
                <TextPhotoModal
                    onSend={(text) => { setRichModal(null); sendRichMessage("image", { label: text }); }}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "photo" && (
                <PhotoInputModal
                    onSend={(desc, imageDataUrl) => { setRichModal(null); sendRichMessage("image", { label: desc }, "", imageDataUrl); }}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "gift" && (
                <GiftPickerModal
                    gifts={availableShoppingGifts}
                    isGroup={session.isGroup}
                    recipients={groupCharacters}
                    onSend={(gift, recipient) => {
                        const sent = sendShoppingGiftMessage(gift, recipient);
                        if (sent) setRichModal(null);
                    }}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "red_packet" && (
                <RedPacketModal
                    mode="red_packet"
                    isGroup={session.isGroup}
                    onSend={(amount, label, count) => {
                        const sent = sendRichMessage("red_packet", { amount, label, status: "pending", count: count || 1 });
                        if (sent) setRichModal(null);
                    }}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "transfer_target" && session.isGroup && (
                <TransferTargetModal
                    participants={groupCharacters}
                    onSelect={(char) => {
                        setTransferTarget(char);
                        setRichModal("transfer");
                    }}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "transfer" && (
                <RedPacketModal
                    mode="transfer"
                    onSend={(amount, label) => {
                        if (session.isGroup && transferTarget) {
                            const sent = sendRichMessage("transfer", {
                                amount, label, status: "pending",
                                senderName: userIdentity?.name || "你",
                                recipientId: transferTarget.id,
                                recipientName: transferTarget.name,
                            });
                            if (sent) {
                                setRichModal(null);
                                setTransferTarget(null);
                            }
                        } else {
                            const sent = sendRichMessage("transfer", { amount, label, status: "pending" });
                            if (sent) setRichModal(null);
                        }
                    }}
                    onClose={() => { setRichModal(null); setTransferTarget(null); }}
                />
            )}
            {richModal === "location" && (
                <LocationInputModal
                    onSend={(loc) => { setRichModal(null); sendRichMessage("location", { label: loc }); }}
                    onClose={() => setRichModal(null)}
                />
            )}
            {richModal === "system_instruction" && (
                <SystemInstructionModal
                    onSend={(text) => {
                        const sent = sendSystemInstruction(text);
                        if (sent) setRichModal(null);
                    }}
                    onClose={() => setRichModal(null)}
                />
            )}

            {instructionRetryTargetId && (
                <div className="modal-overlay" data-ui="modal" role="dialog" aria-modal="true" aria-label="指令重试" onClick={() => setInstructionRetryTargetId(null)}>
                    <div className="modal-dialog" onClick={event => event.stopPropagation()}>
                        <span className="modal-header-title">指令重试</span>
                        <p className="menu-desc">填写希望下一句怎样改变。内容只作为本次重新生成的隐藏提示词，不会出现在聊天记录里。</p>
                        <textarea
                            autoFocus
                            className="ui-textarea min-h-[110px] w-full"
                            value={instructionRetryDraft}
                            onChange={event => setInstructionRetryDraft(event.target.value)}
                            placeholder="例如：语气更克制，不要道歉；结合刚才的图片主动追问细节"
                        />
                        <div className="grid w-full grid-cols-2 gap-2">
                            <button type="button" className="ui-btn ui-btn-ghost" onClick={() => setInstructionRetryTargetId(null)}>取消</button>
                            <button
                                type="button"
                                className="ui-btn ui-btn-primary"
                                disabled={!instructionRetryDraft.trim()}
                                onClick={() => {
                                    const targetId = instructionRetryTargetId;
                                    const instruction = instructionRetryDraft.trim();
                                    setInstructionRetryTargetId(null);
                                    setInstructionRetryDraft("");
                                    void handleRetry(targetId, instruction);
                                }}
                            >重新生成</button>
                        </div>
                    </div>
                </div>
            )}

            {forumPostStage === "role" && forumPostTranscript && (
                <div className="modal-overlay" data-ui="modal" role="dialog" aria-modal="true" aria-label="发帖" onClick={resetForumPost}>
                    <div className="modal-dialog" style={{ overflowY: "auto" }} onClick={event => event.stopPropagation()}>
                        <span className="modal-header-title">发帖</span>
                        <p className="menu-desc">选择发帖角色（群聊可选任一成员）</p>
                        <div style={{ display: "flex", gap: 12, overflowX: "auto", width: "100%", paddingBottom: 4 }}>
                            {forumPostCandidates.map(item => {
                                const selected = forumPostRole === "character" && forumPostCharacterId === item.id;
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        onClick={() => {
                                            setForumPostRole("character");
                                            setForumPostCharacterId(item.id);
                                        }}
                                        style={{ border: 0, background: "none", padding: 0, minHeight: 0, width: 46, flex: "0 0 auto", display: "flex", flexDirection: "column", alignItems: "center", gap: 5, cursor: "pointer" }}
                                    >
                                        <span style={{ width: 24, height: 24, borderRadius: "50%", overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, color: "#fff", background: selected ? "var(--c-accent)" : "rgba(0,0,0,.12)", boxShadow: selected ? "0 0 0 2px var(--c-accent)" : "none", transition: "all .15s ease" }}>
                                            {item.avatar
                                                ? <img src={item.avatar} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                                                : (item.name || "?").trim().charAt(0)}
                                        </span>
                                        <span style={{ maxWidth: 46, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 10, color: selected ? "var(--c-accent)" : "var(--c-text-sub, #71717a)" }}>{item.name || "未命名"}</span>
                                    </button>
                                );
                            })}
                            <button
                                type="button"
                                onClick={() => {
                                    setForumPostRole("passerby");
                                    setForumPostCharacterId("");
                                }}
                                style={{ border: 0, background: "none", padding: 0, minHeight: 0, width: 46, flex: "0 0 auto", display: "flex", flexDirection: "column", alignItems: "center", gap: 5, cursor: "pointer" }}
                            >
                                <span style={{ width: 24, height: 24, borderRadius: "50%", overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, color: "#111", background: "#f1f2f4", boxShadow: forumPostRole === "passerby" ? "0 0 0 2px var(--c-accent)" : "none", transition: "all .15s ease" }}>匿</span>
                                <span style={{ maxWidth: 46, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 10, color: forumPostRole === "passerby" ? "var(--c-accent)" : "var(--c-text-sub, #71717a)" }}>匿名路人</span>
                            </button>
                        </div>
                        <p className="menu-desc" style={{ minHeight: 34 }}>
                            {forumPostRole === "passerby"
                                ? "以匿名路人视角转述，角色名会脱敏成「我朋友」「那个学长」「路上偶遇的陌生人」等。"
                                : forumPostCharacter
                                    ? `以「${forumPostCharacter.name || "角色"}」的身份匿名发帖，正文用 TA 的第一人称口吻。`
                                    : ""}
                        </p>
                        <div className="grid w-full grid-cols-2 gap-2">
                            <button type="button" className="ui-btn ui-btn-ghost" style={{ minHeight: 0, padding: "4px 10px", fontSize: 10, borderRadius: 8 }} onClick={resetForumPost}>取消</button>
                            <button
                                type="button"
                                className="ui-btn ui-btn-primary"
                                style={{ minHeight: 0, padding: "4px 10px", fontSize: 10, borderRadius: 8 }}
                                disabled={forumPostBusy}
                                onClick={() => void generateForumPostDraft()}
                            >{forumPostBusy ? "生成中…" : "生成预览"}</button>
                        </div>
                    </div>
                </div>
            )}

            {forumPostStage === "preview" && forumPostDraft && (
                <div className="modal-overlay" data-ui="modal" role="dialog" aria-modal="true" aria-label="发帖预览" onClick={resetForumPost}>
                    <div className="modal-dialog" style={{ overflowY: "auto" }} onClick={event => event.stopPropagation()}>
                        <span className="modal-header-title">发帖预览</span>
                        <p className="menu-desc">{forumPostRole === "character" ? `以「${forumPostCharacter?.name || "角色"}本人」的口吻` : "以匿名路人视角"}生成，可改板块、标题和正文后再进论坛。</p>
                        <label className="w-full">
                            <span className="menu-desc">板块</span>
                            <select
                                className="ui-textarea w-full"
                                style={{ minHeight: 44, height: 44 }}
                                value={forumPostDraft.board}
                                onChange={event => setForumPostDraft(prev => (prev ? { ...prev, board: event.target.value } : prev))}
                            >
                                {FORUM_POST_BOARDS.map(item => (
                                    <option key={item.id} value={item.id}>{item.name}</option>
                                ))}
                            </select>
                        </label>
                        <input
                            className="ui-textarea w-full"
                            style={{ minHeight: 46 }}
                            value={forumPostDraft.title}
                            onChange={event => setForumPostDraft(prev => (prev ? { ...prev, title: event.target.value } : prev))}
                            placeholder="标题"
                        />
                        <textarea
                            className="ui-textarea min-h-[160px] w-full"
                            value={forumPostDraft.body}
                            onChange={event => setForumPostDraft(prev => (prev ? { ...prev, body: event.target.value } : prev))}
                            placeholder="正文"
                        />
                        <div className="grid w-full grid-cols-2 gap-2">
                            <button type="button" className="ui-btn ui-btn-ghost" disabled={forumPostBusy} onClick={() => void generateForumPostDraft()}>{forumPostBusy ? "生成中…" : "换一版"}</button>
                            <button type="button" className="ui-btn ui-btn-ghost" onClick={resetForumPost}>取消</button>
                        </div>
                        <button
                            type="button"
                            className="ui-btn ui-btn-primary w-full"
                            disabled={!forumPostDraft.title.trim() || !forumPostDraft.body.trim()}
                            onClick={openForumPost}
                        >直接发布</button>
                    </div>
                </div>
            )}

            {storyEntryMigrationOpen && (
                <div className="modal-overlay" data-ui="modal" role="dialog" aria-modal="true" aria-label="迁移旧线下消息" onClick={() => setStoryEntryMigrationOpen(false)}>
                    <div className="modal-dialog" onClick={event => event.stopPropagation()}>
                        <span className="modal-header-title">检测到旧线下模式消息</span>
                        <p className="menu-desc">进入剧情前请选择处理方式。处理成功后旧线下正文会从聊天页清空。</p>
                        <button type="button" className="menu-item w-full text-left" onClick={() => void openStoryEntry("summary")}>
                            <span className="menu-label-group"><span className="menu-label">只保留摘要在短期记忆</span><span className="menu-desc">清空旧线下正文，但保留已有摘要供角色记忆调用</span></span>
                        </button>
                        <button type="button" className="menu-item w-full text-left" onClick={() => void openStoryEntry("branch")}>
                            <span className="menu-label-group"><span className="menu-label">传送到新的剧情分线</span><span className="menu-desc">完整迁移用户与角色消息；不推荐再合并进主线</span></span>
                        </button>
                        <button type="button" className="ui-btn ui-btn-ghost w-full" onClick={() => setStoryEntryMigrationOpen(false)}>取消</button>
                    </div>
                </div>
            )}

            {forcedStoryTransition && (
                <div className="modal-overlay" data-ui="modal" role="dialog" aria-modal="true" aria-label="正在进入线下剧情">
                    <div className="modal-dialog items-center text-center">
                        <Loader2 size={30} className="animate-spin text-[var(--c-accent)]" />
                        <span className="modal-header-title">正在自动进入剧情</span>
                        <p className="menu-desc">承接当前见面，进入剧情 APP……</p>
                        <button className="ui-btn ui-btn-ghost" onClick={()=>{if(storyTransitionTimer.current)clearTimeout(storyTransitionTimer.current);storyTransitionTimer.current=undefined;forcedStoryLaunchingRef.current=false;setForcedStoryTransition(false);}}>本次取消</button>
                    </div>
                </div>
            )}

            {/* 思维链底部弹窗（Claude app 风格） */}
            {reasoningSheetText !== null && (
                <div
                    className="modal-overlay"
                    data-ui="modal"
                    role="dialog"
                    aria-modal="true"
                    aria-label="思考过程"
                    onClick={() => { setReasoningSheetText(null); setReasoningAnchor(null); }}
                >
                    <div
                        className="modal-dialog chat-reasoning-sheet"
                        onClick={(e) => e.stopPropagation()}
                        style={reasoningAnchor ? {
                            position: "fixed",
                            left: reasoningAnchor.left,
                            width: reasoningAnchor.width,
                            ...(reasoningAnchor.top !== undefined ? { top: reasoningAnchor.top } : {}),
                            ...(reasoningAnchor.bottom !== undefined ? { bottom: reasoningAnchor.bottom } : {}),
                            maxHeight: reasoningAnchor.maxHeight,
                        } : undefined}
                    >
                        <div className="chat-reasoning-sheet-header">
                            <button
                                type="button"
                                className="chat-reasoning-sheet-close"
                                onClick={handleTranslateReasoning}
                                aria-label={reasoningTranslation ? "隐藏译文" : "翻译思考过程"}
                                title={reasoningTranslation ? "隐藏译文" : "翻译思考过程"}
                            >
                                {reasoningTranslating
                                    ? <Loader2 size={18} strokeWidth={2} className="animate-spin" />
                                    : <Languages size={18} strokeWidth={2} {...(reasoningTranslation ? { color: "var(--c-icon-active)" } : {})} />}
                            </button>
                            <span className="chat-reasoning-sheet-title">思考过程</span>
                            <button
                                type="button"
                                className="chat-reasoning-sheet-close"
                                onClick={() => { setReasoningSheetText(null); setReasoningAnchor(null); }}
                                aria-label="关闭"
                            >
                                <X size={18} strokeWidth={2} />
                            </button>
                        </div>
                        <div className="chat-reasoning-sheet-body">
                            {reasoningTranslateError && (
                                <div className="chat-reasoning-translate-error">{reasoningTranslateError}</div>
                            )}
                            {reasoningTranslation && (
                                <div className="chat-reasoning-view-switch">
                                    {([["zh", "中文"], ["orig", "原文"], ["both", "对照"]] as const).map(([mode, text]) => (
                                        <button
                                            key={mode}
                                            type="button"
                                            className="chat-reasoning-view-btn"
                                            {...(reasoningViewMode === mode ? { "data-active": "" } : {})}
                                            onClick={() => setReasoningViewMode(mode)}
                                        >{text}</button>
                                    ))}
                                </div>
                            )}
                            {reasoningTranslation && reasoningViewMode !== "orig" && (
                                <div className={reasoningViewMode === "both" ? "chat-reasoning-translation" : undefined}>
                                    <BilingualTextBlock text={reasoningTranslation} mode="markdown" defaultExpanded />
                                </div>
                            )}
                            {(reasoningViewMode !== "zh" || !reasoningTranslation) && (
                                <BilingualTextBlock text={reasoningSheetText} mode="markdown" defaultExpanded />
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Red Packet / Transfer Detail Modal */}
            {mediaDetailMsg && (
                <MediaDetailModal
                    msg={mediaDetailMsg}
                    userName={userIdentity?.name || "你"}
                    groupSize={session.isGroup ? (session.participantIds?.length || 0) + (session.isSpectator ? 0 : 1) : undefined}
                    onAccept={(updatedMsg, sysText, actionType) => {
                        const walletUpdatedMsg = updatedMsg.role === "assistant"
                            ? creditIncomingMoneyMessage(updatedMsg, actionType)
                            : updatedMsg;
                        setMessages(prev => prev.map(m => m.id === walletUpdatedMsg.id ? walletUpdatedMsg : m));
                        setMediaDetailMsg(null);
                        const claimerN = userIdentity?.name || "你";
                        const ownerN = walletUpdatedMsg.senderName || (walletUpdatedMsg.role === "assistant" ? (character?.name || "对方") : claimerN);
                        const sysMsg = pushChatMessage({
                            sessionId: session.id, role: "user", content: sysText,
                            mediaType: actionType as ChatMessage["mediaType"],
                            ...(session.isGroup ? { mediaData: { claimer: claimerN, owner: ownerN }, senderName: claimerN } : {}),
                        });
                        setMessages(prev => [...prev, sysMsg]);
                    }}
                    onClose={() => setMediaDetailMsg(null)}
                />
            )}

            {offlineImageDetail && typeof document !== "undefined" && createPortal(
                <div className="modal-overlay" data-ui="modal" role="dialog" aria-modal="true" aria-label="生成的图片" onClick={() => setOfflineImageDetail(null)}>
                    <div className="modal-dialog chat-offline-image-detail" onClick={e => e.stopPropagation()}>
                        <div className="chat-offline-image-detail-header">
                            <span>生成的图片</span>
                            <button type="button" className="ui-bare-btn" aria-label="关闭" onClick={() => setOfflineImageDetail(null)}>
                                <X size={18} strokeWidth={2} />
                            </button>
                        </div>
                        <div className="chat-offline-image-detail-body">
                            {offlineImageDetail.mediaUrl && (
                                <img src={offlineImageDetail.mediaUrl} alt={offlineImageDetail.mediaData?.label || "生成图片"} />
                            )}
                            <div className="chat-offline-image-prompt">
                                <div className="chat-offline-image-prompt-title">生图提示词</div>
                                <div>{offlineImageDetail.mediaData?.label || "（无）"}</div>
                            </div>
                        </div>
                        <div className="chat-offline-image-detail-footer">
                            <button
                                type="button"
                                className="chat-offline-image-regenerate"
                                disabled={offlineImageRegenerating}
                                onClick={() => { void handleRegenerateOfflineImage(); }}
                            >
                                {offlineImageRegenerating ? "生成中…" : "重新生成"}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body,
            )}
            {offlineImageMenu && typeof document !== "undefined" && createPortal(
                <div
                    className="chat-offline-image-menu-overlay"
                    onClick={() => setOfflineImageMenu(null)}
                    onContextMenu={e => { e.preventDefault(); setOfflineImageMenu(null); }}
                >
                    <div
                        className="chat-offline-image-menu"
                        style={{
                            left: Math.min(offlineImageMenu.x, window.innerWidth - 160),
                            top: Math.min(offlineImageMenu.y, window.innerHeight - 150),
                        }}
                        onClick={e => e.stopPropagation()}
                    >
                        <button type="button" onClick={() => handleDownloadOfflineImage(offlineImageMenu.img)}>下载图片</button>
                        <button type="button" onClick={() => { setOfflineImageDetail(offlineImageMenu.img); setOfflineImageMenu(null); }}>查看提示词</button>
                        <button type="button" className="danger" onClick={() => handleDeleteOfflineImage(offlineImageMenu.img)}>删除图片</button>
                    </div>
                </div>,
                document.body,
            )}
            {editingOfflineTarget && (
                <div className="chat-html-overlay" onClick={() => { setEditingOfflineTarget(null); setEditingOfflineContent(""); }}>
                    <div
                        className="g-card w-[min(84vw,420px)] max-h-[78vh] p-4 flex flex-col gap-3"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between gap-3">
                            <div className="flex flex-col gap-1">
                                <span className="menu-label">
                                    {editingOfflineTarget.role === "user" ? "编辑线下输入" : "编辑线下回复"}
                                </span>
                                <span className="menu-desc !mt-0">
                                    {editingOfflineTarget.role === "user"
                                        ? "保存后会更新这一轮线下历史"
                                        : "保存后会重新解析 content 和摘要，并更新短期记忆事件流"}
                                </span>
                            </div>
                            <button
                                onClick={() => { setEditingOfflineTarget(null); setEditingOfflineContent(""); }}
                                className="ui-bare-btn text-[var(--c-icon)] ts-18 leading-none"
                                type="button"
                            >✕</button>
                        </div>
                        <textarea
                            autoFocus
                            value={editingOfflineContent}
                            onChange={(e) => setEditingOfflineContent(e.target.value)}
                            className="w-full min-h-[220px] max-h-[52vh] resize-none rounded-2xl border border-[var(--c-border)] bg-[var(--c-input)] px-4 py-3 ts-14 text-[var(--c-text)] outline-none"
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                onClick={() => { setEditingOfflineTarget(null); setEditingOfflineContent(""); }}
                                className="ui-btn ui-btn-outline"
                                type="button"
                            >取消</button>
                            <button
                                onClick={handleOfflineEditSave}
                                disabled={!editingOfflineContent.trim()}
                                className="ui-btn ui-btn-primary"
                                type="button"
                            >保存</button>
                        </div>
                    </div>
                </div>
            )}

            {editingMessageId && (
                <div className="chat-html-overlay" onClick={() => { setEditingMessageId(null); setEditingContent(""); }}>
                    <div
                        className="g-card w-[min(84vw,420px)] max-h-[78vh] p-4 flex flex-col gap-3"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between gap-3">
                            <div className="flex flex-col gap-1">
                                <span className="menu-label">{editingSystemInstruction ? "编辑系统指令" : "编辑消息"}</span>
                                <span className="menu-desc !mt-0">{editingSystemInstruction ? "保存后会按当前位置更新后续上下文" : "保存后会同步更新聊天记录和后续上下文"}</span>
                            </div>
                            <button
                                onClick={() => { setEditingMessageId(null); setEditingContent(""); }}
                                className="ui-bare-btn text-[var(--c-icon)] ts-18 leading-none"
                                type="button"
                            >✕</button>
                        </div>
                        <textarea
                            autoFocus
                            value={editingContent}
                            onChange={(e) => setEditingContent(e.target.value)}
                            className="w-full min-h-[180px] max-h-[52vh] resize-none rounded-2xl border border-[var(--c-border)] bg-[var(--c-input)] px-4 py-3 ts-14 text-[var(--c-text)] outline-none"
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                onClick={() => { setEditingMessageId(null); setEditingContent(""); }}
                                className="ui-btn ui-btn-outline"
                                type="button"
                            >取消</button>
                            <button
                                onClick={handleEditMessageSave}
                                disabled={!editingContent.trim()}
                                className="ui-btn ui-btn-primary"
                                type="button"
                            >保存</button>
                        </div>
                    </div>
                </div>
            )}

            {(editingResponseBatchId || editingResponseRoundId) && (
                <div className="chat-html-overlay" onClick={() => { setEditingResponseBatchId(null); setEditingResponseRoundId(null); setEditingResponseContent(""); }}>
                    <div
                        className="g-card w-[min(84vw,420px)] max-h-[78vh] p-4 flex flex-col gap-3"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className="flex items-center justify-between gap-3">
                            <div className="flex flex-col gap-1">
                                <span className="menu-label">编辑本次回复</span>
                                <span className="menu-desc !mt-0">保存后会按新的编辑文本重新拆分这次 AI 回复</span>
                            </div>
                            <button
                                onClick={() => { setEditingResponseBatchId(null); setEditingResponseRoundId(null); setEditingResponseContent(""); }}
                                className="ui-bare-btn text-[var(--c-icon)] ts-18 leading-none"
                                type="button"
                            >✕</button>
                        </div>
                        <textarea
                            autoFocus
                            value={editingResponseContent}
                            onChange={(e) => setEditingResponseContent(e.target.value)}
                            className="w-full min-h-[220px] max-h-[52vh] resize-none rounded-2xl border border-[var(--c-border)] bg-[var(--c-input)] px-4 py-3 ts-14 text-[var(--c-text)] outline-none"
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                onClick={() => { setEditingResponseBatchId(null); setEditingResponseRoundId(null); setEditingResponseContent(""); }}
                                className="ui-btn ui-btn-outline"
                                type="button"
                            >取消</button>
                            <button
                                onClick={handleEditResponseSave}
                                disabled={!editingResponseContent.trim()}
                                className="ui-btn ui-btn-primary"
                                type="button"
                            >保存</button>
                        </div>
                    </div>
                </div>
            )}

            {cloudDeletePending && (
                <div className="modal-overlay" data-ui="modal" role="alertdialog" aria-modal="true" aria-label="正在删除云端记录">
                    <div className="modal-dialog" data-ui="modal-dialog" onClick={(e) => e.stopPropagation()}>
                        <Loader2 size={30} className="animate-spin text-[var(--c-accent)]" />
                        <div className="flex flex-col items-center gap-2 text-center">
                            <h3 className="modal-title">正在删除云端记录</h3>
                            <p className="menu-desc !mt-0">
                                正在删除 {cloudDeletePending.count} 条微信云端记录，请不要关闭页面。
                            </p>
                            <p className="menu-desc !mt-0">
                                超过 {Math.round(WEIXIN_CLOUD_DELETE_TIMEOUT_MS / 1000)} 秒未完成会自动判定失败。
                            </p>
                        </div>
                    </div>
                </div>
            )}

            {imageGenerationFailure && (
                <GeneratedImageErrorDialog
                    message={imageGenerationFailure}
                    onClose={() => setImageGenerationFailure(null)}
                />
            )}

            {/* Chat toast notification (overlay, does not affect layout) */}
            {chatToast && (
                <div className="chat-toast-overlay">
                    <div className="wp-toast chat-toast-floating">
                        {chatToast === "加载音乐中..." ? (
                            <span className="ui-loading-toast-content">
                                <span className="ui-loading-spinner" />
                                <span>{chatToast}</span>
                            </span>
                        ) : chatToast}
                    </div>
                </div>
            )}

            {/* 单聊语音/视频通话：内联挂载（而非提前 return），使缩小为悬浮窗时通话组件
                不被卸载，计时/字幕等状态得以保留；组件内部依据 minimized 决定渲染
                全屏界面还是左侧悬浮窗 */}
            {/* 通话层挂到聊天室的父容器，脱离 session 自定义 CSS 的作用域。
                这样用户美化 header/footer、定位和 z-index 时不会遮挡通话顶栏/底栏。 */}
            {wrapperRef.current?.parentElement && showVoiceCall && character && createPortal(
                <VoiceCallScreen
                    session={session}
                    character={character}
                    initiator={callInitiator}
                    minimized={callMinimized}
                    onMinimize={() => setCallMinimized(true)}
                    onRestore={() => setCallMinimized(false)}
                    onEnd={() => returnFromCall(() => setShowVoiceCall(false))}
                />,
                wrapperRef.current.parentElement,
            )}
            {wrapperRef.current?.parentElement && showVideoCall && character && createPortal(
                <VideoCallScreen
                    session={session}
                    character={character}
                    initiator={callInitiator}
                    minimized={callMinimized}
                    onMinimize={() => setCallMinimized(true)}
                    onRestore={() => setCallMinimized(false)}
                    onEnd={() => returnFromCall(() => setShowVideoCall(false))}
                />,
                wrapperRef.current.parentElement,
            )}

            {showMusicPanel && !inspection && wrapperRef.current?.parentElement && createPortal(
                <ChatMusicPanel sessionId={session.id} characterId={session.contactId}
                    name={session.isGroup ? session.groupName || "群聊" : character?.name || "对方"}
                    avatar={effectiveCharacterAvatar || undefined} onClose={() => setShowMusicPanel(false)} />,
                wrapperRef.current.parentElement,
            )}

        </div >
    );
}
