"use client";

import React, { useState, useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, ChevronLeft, ChevronRight, MoreHorizontal, Search, X } from "lucide-react";
import { CHAT_MESSAGE_PUSHED_EVENT, CHAT_APP_SETTINGS_UPDATED_EVENT, CHAT_FOLDERS_UPDATED_EVENT, loadChatAppSettings, loadChatSessions, loadChatContacts, loadChatFolders, loadCollapsedChatFolderIds, createChatFolder, renameChatFolder, deleteChatFolder, setChatSessionFolder, setChatFolderCollapsed, deleteChatSession, ChatSession, ChatFolder, createOrGetSession, createGroupSession, pushChatMessage, addChatContact, loadChatMessages, getLastVisibleSessionMessage, getChatMessagePreview, resolveChatCharacterAvatar } from "@/lib/chat-storage";
import { loadCharacters } from "@/lib/character-storage";
import { loadCharacterWorldGroups } from "@/lib/character-world-storage";
import { resolveChatUiStyle } from "@/lib/chat-beauty-preset";
import { pinyin } from "pinyin-pro";
import { Character } from "@/lib/character-types";
import { resolveUserIdentity, USER_IDENTITIES_UPDATED_EVENT } from "@/lib/settings-storage";
import type { UserIdentity } from "@/components/settings/user-identity";
import { PENDING_REPLY_PREFIX } from "@/lib/friend-request-engine";
import { CHAT_OFFLINE_UNREAD_UPDATED_EVENT, getChatOfflineUnread } from "@/lib/chat-offline-unread";
import { clearRequestsForCharacter, dispatchFriendRequestUpdated } from "@/lib/friend-request-storage";
import { UserProfilePanel } from "./user-profile-panel";
import { PageShell } from "@/components/ui/page-shell";
import { GroupCreateModal } from "./group-create-modal";
import { Toggle } from "@/components/ui/form";
import { formatChatUiTime } from "@/lib/chat-time";
import { getChatOfflineTurnPreview, getLastChatOfflineTurn } from "@/lib/chat-offline-storage";
import {
    dismissMergeSignatures,
    findPromptableDuplicateSessionGroups,
    mergeDuplicateSessionGroup,
    type DuplicateSessionGroup,
} from "@/lib/chat-session-merge";
import { kvSet } from "@/lib/kv-db";
import { ChatFallbackAvatar } from "./chat-fallback-avatar";
import { ChatScopeSwitcher } from "./chat-scope-switcher";
import {
    CHAT_SCOPE_UPDATED_EVENT,
    characterMatchesChatScope,
    groupMatchesChatScope,
    loadChatScope,
    resolveChatScopeUserIdentity,
    sessionMatchesChatScope,
    type ChatScopeState,
} from "@/lib/chat-scope-storage";
import { addChatAltAccountFriend, findChatAltAccount } from "@/lib/chat-alt-account-storage";
import {
    getMascotLastPreview,
    getMascotChatSnapshot,
    hydrateMascotChat,
    subscribeMascotChat,
} from "@/lib/mascot-chat-store";
import {
    DEFAULT_MASCOT_AVATAR,
    getMascotSettingsSnapshot,
    resolveMascotImageRef,
    subscribeMascotSettings,
    updateMascotSettings,
} from "@/lib/mascot-settings";

function parseTime(value?: string | null): number {
    if (!value) return 0;
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? 0 : time;
}

function getChatFolderInitial(name: string): string {
    const first = name.trim().charAt(0);
    if (!first) return "#";
    if (/[a-z]/i.test(first)) return first.toUpperCase();
    try {
        const result = pinyin(first, { toneType: "none", type: "array" });
        const initial = result[0]?.charAt(0);
        return initial && /[a-z]/i.test(initial) ? initial.toUpperCase() : "#";
    } catch {
        return "#";
    }
}

function compareChatFolders(left: ChatFolder, right: ChatFolder): number {
    const leftInitial = getChatFolderInitial(left.name);
    const rightInitial = getChatFolderInitial(right.name);
    if (leftInitial !== rightInitial) {
        if (leftInitial === "#") return 1;
        if (rightInitial === "#") return -1;
        return leftInitial.localeCompare(rightInitial);
    }
    return left.name.localeCompare(right.name, "zh-CN")
        || left.createdAt.localeCompare(right.createdAt)
        || left.id.localeCompare(right.id);
}

/** 取两个时间里更晚的那个（空值视为最早） */
function pickLaterTime(a?: string | null, b?: string | null): string {
    if (!a) return b || "";
    if (!b) return a;
    return parseTime(a) >= parseTime(b) ? a : b;
}

/**
 * 会话在列表里是否有内容：线上可见消息、线下模式记录都算。
 * 只在线下聊过的会话（或线上记录被清空的会话）不该从列表里消失。
 */
function hasSessionListContent(sessionId: string): boolean {
    return Boolean(getLastVisibleSessionMessage(sessionId)) || Boolean(getLastChatOfflineTurn(sessionId));
}

/** 列表排序用的活跃时间：线上最后一条与线下最后一条里更晚的那个 */
function getSessionListTime(session: ChatSession): string {
    const onlineTime = getLastVisibleSessionMessage(session.id)?.createdAt;
    const offlineTime = getLastChatOfflineTurn(session.id)?.createdAt;
    return pickLaterTime(onlineTime, offlineTime) || session.updatedAt;
}

/** Fallback: find last non-empty, non-system message preview when session preview is empty */
function getLastNonEmptyPreview(sessionId: string): string {
    try {
        const lastVisible = getLastVisibleSessionMessage(sessionId);
        if (lastVisible) {
            const preview = getChatMessagePreview(lastVisible) || lastVisible.content;
            if (preview.trim()) return preview;
        }
        const offlinePreview = getChatOfflineTurnPreview(getLastChatOfflineTurn(sessionId));
        if (offlinePreview.trim()) return offlinePreview;
    } catch { /* ignore */ }
    return "暂无消息...";
}

/** 分组名原位编辑：回车保存、Esc 取消、失焦保存 */
function FolderTitleInlineInput({ initialValue, onCommit, onCancel }: { initialValue: string; onCommit: (value: string) => void; onCancel: () => void }) {
    const [value, setValue] = useState(initialValue);
    const doneRef = React.useRef(false);
    const finish = (commit: boolean) => {
        if (doneRef.current) return;
        doneRef.current = true;
        if (commit) onCommit(value);
        else onCancel();
    };
    return (
        <>
            <input
                autoFocus
                className="chat-folder-title-input"
                value={value}
                aria-label="分组名称"
                onChange={event => setValue(event.target.value)}
                onBlur={() => finish(true)}
                onPointerDown={event => event.stopPropagation()}
                onClick={event => event.stopPropagation()}
                onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter") {
                        event.preventDefault();
                        finish(true);
                    } else if (event.key === "Escape") {
                        event.preventDefault();
                        finish(false);
                    }
                }}
            />
            {/* 阻止按下时输入框失焦，避免点击按钮前先触发失焦保存 */}
            <button
                type="button"
                className="chat-folder-title-action"
                onPointerDown={event => event.preventDefault()}
                onClick={() => finish(false)}
            >
                取消
            </button>
            <button
                type="button"
                className="chat-folder-title-action chat-folder-title-action-primary"
                onPointerDown={event => event.preventDefault()}
                onClick={() => finish(true)}
            >
                保存
            </button>
        </>
    );
}

type ChatMessageListProps = {
    inspection?: {sessionIds:readonly string[];characterId:string;sameWorldCharacterIds:readonly string[]};
    onCloseApp: () => void;
    activeSession: ChatSession | null;
    onSelectSession: (session: ChatSession | null) => void;
    onSelectMascot: () => void;
};

export function ChatMessageList({ inspection, onCloseApp, activeSession, onSelectSession, onSelectMascot }: ChatMessageListProps) {
    const inspectionSessionIds = inspection ? new Set(inspection.sessionIds) : null;
    const inspectionWorldIds = new Set(inspection?.sameWorldCharacterIds ?? []);
    const [sessions, setSessions] = useState<ChatSession[]>([]);
    const [chatFolders, setChatFolders] = useState<ChatFolder[]>(() => loadChatFolders());
    const sortedChatFolders = React.useMemo(() => [...chatFolders].sort(compareChatFolders), [chatFolders]);
    const [collapsedFolderIds, setCollapsedFolderIds] = useState<Set<string>>(() => new Set(loadCollapsedChatFolderIds()));
    const [folderMenuSessionId, setFolderMenuSessionId] = useState<string | null>(null);
    const [folderNameModal, setFolderNameModal] = useState<{ sessionId?: string } | null>(null);
    const [inlineFolderRenameId, setInlineFolderRenameId] = useState<string | null>(null);
    const [folderDeleteTarget, setFolderDeleteTarget] = useState<ChatFolder | null>(null);
    // 分组标题左滑显示删除按钮
    const [folderSwipe, setFolderSwipe] = useState<{ id: string; offset: number; dragging: boolean } | null>(null);
    const folderSwipeRef = useRef<{ id: string; startX: number; startY: number; axis: "x" | "y" | null; openOffset: number } | null>(null);
    const [folderName, setFolderName] = useState("");
    const [folderNameError, setFolderNameError] = useState("");
    const [listFilter, setListFilter] = useState("");
    const [showListSearch, setShowListSearch] = useState(false);
    const [searchCharacterIds, setSearchCharacterIds] = useState<string[]>([]);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const closeListSearch = () => {
        setListFilter("");
        setSearchCharacterIds([]);
        setShowListSearch(false);
    };
    useEffect(() => {
        if (showListSearch) {
            setTimeout(() => searchInputRef.current?.focus(), 50);
        }
    }, [showListSearch]);
    const [listTab, setListTab] = useState<"all" | "private" | "group">("all");
    const [showPlusMenu, setShowPlusMenu] = useState(false);
    const [showFilterMenu, setShowFilterMenu] = useState(false);
    const plusMenuRef = React.useRef<HTMLSpanElement>(null);
    useEffect(() => {
        if (!showPlusMenu && !showFilterMenu) return;
        const handler = (e: PointerEvent) => {
            if (plusMenuRef.current && !plusMenuRef.current.contains(e.target as Node)) {
                setShowPlusMenu(false);
                setShowFilterMenu(false);
            }
        };
        document.addEventListener("pointerdown", handler);
        return () => document.removeEventListener("pointerdown", handler);
    }, [showPlusMenu, showFilterMenu]);
    const [isSearchModalOpen, setIsSearchModalOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState("");
    const [searchResult, setSearchResult] = useState<Character | null | undefined>(undefined);
    // undefined: not searched yet, null: searched and not found, Character: found

    const [isSendingRequest, setIsSendingRequest] = useState(false);
    const [greetingText, setGreetingText] = useState("");

    const [showUserProfile, setShowUserProfile] = useState(false);
    const [showContactPicker, setShowContactPicker] = useState(false);
    const [showGroupCreate, setShowGroupCreate] = useState(false);
    // 重复会话合并弹窗：进列表时检测一次，用户按组勾选
    const [mergePrompt, setMergePrompt] = useState<DuplicateSessionGroup[] | null>(null);
    const [mergeSelected, setMergeSelected] = useState<Set<string>>(new Set());
    const [identity, setIdentity] = useState<UserIdentity | null>(null);
    const [chatScope, setChatScope] = useState<ChatScopeState>(() => loadChatScope());
    const mascotSettings = useSyncExternalStore(subscribeMascotSettings, getMascotSettingsSnapshot, getMascotSettingsSnapshot);
    const mascotChat = useSyncExternalStore(subscribeMascotChat, getMascotChatSnapshot, getMascotChatSnapshot);
    const [mascotAvatarUrl, setMascotAvatarUrl] = useState(mascotSettings.avatarImage || DEFAULT_MASCOT_AVATAR);

    useEffect(() => {
        setIdentity(resolveChatScopeUserIdentity());
        const syncIdentity = () => {
            setChatScope(loadChatScope());
            setIdentity(resolveChatScopeUserIdentity());
        };
        window.addEventListener(USER_IDENTITIES_UPDATED_EVENT, syncIdentity);
        window.addEventListener(CHAT_SCOPE_UPDATED_EVENT, syncIdentity);
        window.addEventListener("settings-bindings-updated", syncIdentity);
        window.addEventListener("character-worlds-updated", syncIdentity);
        return () => {
            window.removeEventListener(USER_IDENTITIES_UPDATED_EVENT, syncIdentity);
            window.removeEventListener(CHAT_SCOPE_UPDATED_EVENT, syncIdentity);
            window.removeEventListener("settings-bindings-updated", syncIdentity);
            window.removeEventListener("character-worlds-updated", syncIdentity);
        };
    }, []);

    useEffect(() => {
        void hydrateMascotChat();
    }, []);

    useEffect(() => {
        let cancelled = false;
        resolveMascotImageRef(mascotSettings.avatarImage).then((url) => {
            if (!cancelled) setMascotAvatarUrl(url);
        });
        return () => { cancelled = true; };
    }, [mascotSettings.avatarImage]);

    useEffect(() => {
        if (!activeSession) {
            setSessions(loadChatSessions());
        }
    }, [activeSession]);

    useEffect(() => {
        const refreshSessions = () => setSessions([...loadChatSessions()]);
        const refreshFolders = () => {
            setChatFolders(loadChatFolders());
            setCollapsedFolderIds(new Set(loadCollapsedChatFolderIds()));
            refreshSessions();
        };
        window.addEventListener("weixin-messages-updated", refreshSessions);
        window.addEventListener("chat-messages-updated", refreshSessions);
        window.addEventListener(CHAT_MESSAGE_PUSHED_EVENT, refreshSessions);
        window.addEventListener("characters-updated", refreshSessions);
        window.addEventListener(CHAT_OFFLINE_UNREAD_UPDATED_EVENT, refreshSessions);
        window.addEventListener(CHAT_FOLDERS_UPDATED_EVENT, refreshFolders);
        return () => {
            window.removeEventListener("weixin-messages-updated", refreshSessions);
            window.removeEventListener("chat-messages-updated", refreshSessions);
            window.removeEventListener(CHAT_MESSAGE_PUSHED_EVENT, refreshSessions);
            window.removeEventListener("characters-updated", refreshSessions);
            window.removeEventListener(CHAT_OFFLINE_UNREAD_UPDATED_EVENT, refreshSessions);
            window.removeEventListener(CHAT_FOLDERS_UPDATED_EVENT, refreshFolders);
        };
    }, []);

    // 进列表时检测重复会话（同一角色的单聊 / 同一批成员的群聊），默认全选
    useEffect(() => {
        if (inspection) { setMergePrompt(null); return; }
        const groups = findPromptableDuplicateSessionGroups();
        if (groups.length === 0) return;
        setMergePrompt(groups);
        setMergeSelected(new Set(groups.map(g => g.signature)));
    }, [Boolean(inspection)]);

    const handleMergeConfirm = () => {
        if (!mergePrompt) return;
        for (const group of mergePrompt) {
            if (mergeSelected.has(group.signature)) mergeDuplicateSessionGroup(group);
        }
        // 没勾的按签名记账：这批会话不再提醒，新出现的重复照常提示
        dismissMergeSignatures(mergePrompt.filter(g => !mergeSelected.has(g.signature)).map(g => g.signature));
        setMergePrompt(null);
        setSessions(loadChatSessions());
    };

    const handleMergeDismiss = () => {
        if (!mergePrompt) return;
        dismissMergeSignatures(mergePrompt.map(g => g.signature));
        setMergePrompt(null);
    };

    const folderMenuSession = folderMenuSessionId
        ? sessions.find(session => session.id === folderMenuSessionId) || null
        : null;
    const folderMenuCurrentFolderId = folderMenuSession?.folderId
        && chatFolders.some(folder => folder.id === folderMenuSession.folderId)
        ? folderMenuSession.folderId
        : null;

    const openFolderCreate = (sessionId?: string) => {
        setShowPlusMenu(false);
        setShowFilterMenu(false);
        setFolderMenuSessionId(null);
        setFolderName("");
        setFolderNameError("");
        setFolderNameModal(sessionId ? { sessionId } : {});
    };

    const openFolderRename = (folder: ChatFolder) => {
        setFolderMenuSessionId(null);
        setInlineFolderRenameId(folder.id);
    };

    /** 原位重命名：空名或重名时保持原名 */
    const commitFolderRename = (folderId: string, name: string) => {
        setInlineFolderRenameId(null);
        if (!name.trim()) return;
        try {
            renameChatFolder(folderId, name);
        } catch {
            /* 名称不合法（空/重名）时放弃修改 */
        }
    };

    const toggleFolder = (folderId: string) => {
        setChatFolderCollapsed(folderId, !collapsedFolderIds.has(folderId));
    };

    const FOLDER_DELETE_WIDTH = 72;
    /** 分组标题左滑：与删除聊天一致的交互 */
    const handleFolderSwipeDown = (folderId: string) => (event: React.PointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
        folderSwipeRef.current = {
            id: folderId,
            startX: event.clientX,
            startY: event.clientY,
            axis: null,
            openOffset: folderSwipe?.id === folderId ? folderSwipe.offset : 0,
        };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    };
    const handleFolderSwipeMove = (folderId: string) => (event: React.PointerEvent<HTMLDivElement>) => {
        const swipe = folderSwipeRef.current;
        if (!swipe || swipe.id !== folderId) return;
        const dx = event.clientX - swipe.startX;
        const dy = event.clientY - swipe.startY;
        if (!swipe.axis) {
            if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) swipe.axis = "x";
            else if (Math.abs(dy) > 8) swipe.axis = "y";
        }
        if (swipe.axis !== "x") return;
        setFolderSwipe({
            id: folderId,
            offset: Math.min(0, Math.max(-FOLDER_DELETE_WIDTH, swipe.openOffset + dx)),
            dragging: true,
        });
    };
    const handleFolderSwipeUp = (folderId: string) => () => {
        const swipe = folderSwipeRef.current;
        folderSwipeRef.current = null;
        if (!swipe || swipe.id !== folderId || swipe.axis !== "x") return;
        const current = folderSwipe?.id === folderId ? folderSwipe.offset : 0;
        setFolderSwipe({
            id: folderId,
            offset: current <= -FOLDER_DELETE_WIDTH / 2 ? -FOLDER_DELETE_WIDTH : 0,
            dragging: false,
        });
    };
    const closeFolderSwipe = (folderId: string) => {
        if (folderSwipe?.id === folderId) setFolderSwipe(null);
    };
    const handleFolderToggle = (folderId: string) => {
        if (folderSwipe?.id === folderId && folderSwipe.offset !== 0) {
            setFolderSwipe({ id: folderId, offset: 0, dragging: false });
            return;
        }
        toggleFolder(folderId);
    };

    /** 删除分组：组内会话自动回到未分组 */
    const confirmDeleteFolder = () => {
        if (!folderDeleteTarget) return;
        deleteChatFolder(folderDeleteTarget.id);
        setFolderDeleteTarget(null);
        setChatFolders(loadChatFolders());
        setCollapsedFolderIds(new Set(loadCollapsedChatFolderIds()));
        setSessions([...loadChatSessions()]);
    };

    const handleMoveSessionToFolder = (folderId?: string) => {
        if (!folderMenuSession) return;
        setChatSessionFolder(folderMenuSession.id, folderId);
        setFolderMenuSessionId(null);
    };

    const handleCreateFolder = () => {
        if (!folderNameModal) return;
        try {
            const folder = createChatFolder(folderName);
            if (folderNameModal.sessionId) setChatSessionFolder(folderNameModal.sessionId, folder.id);
            setFolderNameModal(null);
        } catch (error) {
            setFolderNameError(error instanceof Error ? error.message : "创建分组失败");
        }
    };

    // 搜索时可按角色（单个/多个）定位聊天：候选为当前账号范围内有会话的角色
    const searchCharacterOptions = React.useMemo(() => {
        if (!showListSearch || inspection) return [] as Character[];
        if (sessions.length === 0) return [] as Character[];
        const characterMap = new Map(loadCharacters().map(character => [character.id, character] as const));
        const ids = new Set<string>();
        for (const session of sessions) {
            if (!sessionMatchesChatScope(session, chatScope)) continue;
            if (session.isGroup) {
                if (!groupMatchesChatScope(session.participantIds, chatScope)) continue;
                for (const id of session.participantIds ?? []) ids.add(id);
            } else if (session.contactId && characterMatchesChatScope(session.contactId, chatScope)) {
                ids.add(session.contactId);
            }
        }
        // 按世界分组排列：同一个世界的角色排在一起，世界之间按世界列表顺序
        const worldGroups = loadCharacterWorldGroups();
        const worldOrder = new Map<string, number>();
        const characterWorld = new Map<string, string>();
        worldGroups.forEach((group, index) => {
            worldOrder.set(group.id, index);
            group.memberIds.forEach(id => characterWorld.set(id, group.id));
        });
        return [...ids]
            .map(id => characterMap.get(id))
            .filter((character): character is Character => Boolean(character))
            .sort((a, b) => {
                const aOrder = worldOrder.get(characterWorld.get(a.id) ?? "") ?? Number.MAX_SAFE_INTEGER;
                const bOrder = worldOrder.get(characterWorld.get(b.id) ?? "") ?? Number.MAX_SAFE_INTEGER;
                if (aOrder !== bOrder) return aOrder - bOrder;
                // 同世界内按角色创建顺序排列
                return a.createdAt.localeCompare(b.createdAt);
            });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showListSearch, inspection, sessions, chatScope]);

    return (
        <div className="relative flex-1 h-full">
            <PageShell
                leftAction={
                    showListSearch ? (
                        <button className="page-back-btn shrink-0" type="button" onClick={closeListSearch} aria-label="取消搜索">
                            <ChevronLeft size={24} strokeWidth={1.5} />
                        </button>
                    ) : (
                        <button className="page-back-btn shrink-0" type="button" onClick={onCloseApp} aria-label="返回">
                            <ChevronLeft size={24} strokeWidth={1.5} />
                        </button>
                    )
                }
                title={
                    showListSearch ? (
                        <div className="chat-header-search-bar">
                            <Search size={16} className="shrink-0" />
                            <input
                                ref={searchInputRef}
                                className="chat-header-search-input"
                                id="chat-session-search"
                                placeholder="搜索聊天"
                                value={listFilter}
                                onChange={(e) => setListFilter(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Escape") closeListSearch();
                                }}
                            />
                            {listFilter && (
                                <button
                                    type="button"
                                    className="ui-bare-btn shrink-0 w-[24px] h-[24px] flex items-center justify-center text-[var(--c-icon)]"
                                    aria-label="清空搜索"
                                    onClick={() => setListFilter("")}
                                >
                                    <X size={14} />
                                </button>
                            )}
                        </div>
                    ) : (
                        <ChatScopeSwitcher onScopeChange={() => setIdentity(resolveChatScopeUserIdentity())}>
                            <span className="flex min-w-0 items-center justify-center gap-[8px]">
                                <span className="w-[36px] h-[36px] rounded-full overflow-hidden bg-[var(--c-input)] flex items-center justify-center shrink-0">
                                    {identity?.avatarUrl ? (
                                        <img src={identity.avatarUrl} alt="" className="w-full h-full object-cover" />
                                    ) : (
                                        <ChatFallbackAvatar />
                                    )}
                                </span>
                                <span className="ts-16 font-medium text-[var(--c-text-title)] leading-tight whitespace-nowrap truncate">{identity?.name || "用户"}</span>
                            </span>
                        </ChatScopeSwitcher>
                    )
                }
                rightAction={
                    showListSearch ? (
                        <button
                            className="page-back-btn chat-header-search-cancel"
                            type="button"
                            onClick={closeListSearch}
                        >
                            取消
                        </button>
                    ) : (
                        <span className="relative flex items-center gap-1" ref={plusMenuRef}>
                            <button
                                onClick={() => { setShowListSearch(true); setShowPlusMenu(false); }}
                                className="page-back-btn"
                                aria-label="搜索聊天"
                                aria-expanded={showListSearch}
                                aria-controls="chat-session-search"
                                type="button"
                            >
                                <Search size={22} strokeWidth={1.7} />
                            </button>
                            <button onClick={() => setShowPlusMenu(!showPlusMenu)} className="page-back-btn" type="button" aria-label="新建">
                                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M12 8v8M8 12h8" /></svg>
                            </button>
                            {showPlusMenu && (
                                <div className="g-dropdown absolute top-[40px] right-0 py-2 px-0 w-[140px] z-[100]">
                                    <MenuOption icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>} label="发起聊天" onClick={() => { setShowPlusMenu(false); setShowContactPicker(true); }} />
                                    <MenuOption icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>} label="创建群聊" onClick={() => { setShowPlusMenu(false); setShowGroupCreate(true); }} />
                                    <MenuOption icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><path d="M12 10v6M9 13h6"></path></svg>} label="新建分组" onClick={() => openFolderCreate()} />
                                    <MenuOption icon={<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="20" y1="8" x2="20" y2="14"></line><line x1="23" y1="11" x2="17" y2="11"></line></svg>} label="添加好友" onClick={() => { setShowPlusMenu(false); setIsSearchModalOpen(true); setSearchQuery(""); setSearchResult(undefined); setIsSendingRequest(false); setGreetingText(identity?.name ? `我是${identity.name}` : "你好"); }} />
                                </div>
                            )}
                        </span>
                    )
                }
            >
                <div className="px-5 pt-2 flex flex-col gap-2">
                    {showListSearch && !inspection && searchCharacterOptions.length > 0 && (
                        <div className="chat-search-char-row" role="group" aria-label="按角色筛选聊天">
                            {searchCharacterOptions.map(character => {
                                const active = searchCharacterIds.includes(character.id);
                                const avatarUrl = resolveChatCharacterAvatar(character);
                                return (
                                    <button
                                        key={character.id}
                                        type="button"
                                        className={`chat-search-char-chip${active ? " is-active" : ""}`}
                                        aria-pressed={active}
                                        title={character.name}
                                        onClick={() => setSearchCharacterIds(prev => (
                                            prev.includes(character.id)
                                                ? prev.filter(id => id !== character.id)
                                                : [...prev, character.id]
                                        ))}
                                    >
                                        <span className="chat-search-char-avatar">
                                            {avatarUrl ? (
                                                <img src={avatarUrl} alt="" />
                                            ) : (
                                                <span className="chat-search-char-initial">{character.name.slice(0, 1)}</span>
                                            )}
                                        </span>
                                        <span className="chat-search-char-name">{character.name}</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                    {(() => {
                            const altAccount = findChatAltAccount(chatScope.chatAccountId);
                            const contactIds = new Set(altAccount ? altAccount.friendCharacterIds : loadChatContacts().map(c => c.characterId));
                            const allChars = loadCharacters();
                            const characterById = new Map(allChars.map(character => [character.id, character] as const));
                            const keyword = listFilter.trim().toLowerCase();
                            const searchTerms = keyword ? keyword.split(/\s+/).filter(Boolean) : [];
                            const selectedCharacterIds = new Set(searchCharacterIds);
                            const showMascot = !inspection && mascotSettings.chatEnabled
                                && searchCharacterIds.length === 0
                                && listTab !== "group"
                                && (!keyword || (mascotSettings.nickname || "AI助手").toLowerCase().includes(keyword));
                            const listableSessions = [...sessions].filter(s => {
                                if (!sessionMatchesChatScope(s, chatScope)) return false;
                                // Render the same allow-list the inspection engine reads, before applying ordinary list filters.
                                if (inspectionSessionIds) return !s.isGroup && inspectionSessionIds.has(s.id);
                                if (!(s.isGroup || contactIds.has(s.contactId))) return false;
                                if (s.isGroup) {
                                    if (!groupMatchesChatScope(s.participantIds, chatScope)) return false;
                                } else if (!characterMatchesChatScope(s.contactId, chatScope)) {
                                    return false;
                                }
                                return hasSessionListContent(s.id);
                            });
                            const regularSessions = listableSessions
                            .filter(s => {
                                if (selectedCharacterIds.size > 0) {
                                    if (selectedCharacterIds.size > 1) {
                                        // 多选角色：只显示同时包含所有所选角色的群聊
                                        if (!s.isGroup) return false;
                                        const participantIds = s.participantIds ?? [];
                                        if (![...selectedCharacterIds].every(id => participantIds.includes(id))) return false;
                                    } else {
                                        const involvedIds = s.isGroup ? (s.participantIds ?? []) : [s.contactId];
                                        if (!involvedIds.some(id => id && selectedCharacterIds.has(id))) return false;
                                    }
                                }
                                if (listTab === "private" && s.isGroup) return false;
                                if (listTab === "group" && !s.isGroup) return false;
                                if (searchTerms.length === 0) return true;
                                const term = searchTerms[0] || "";
                                if (s.isGroup) {
                                    const participantNames = (s.participantIds ?? [])
                                        .map(id => characterById.get(id)?.name.trim().toLowerCase() || "")
                                        .filter(name => name.length > 0);
                                    if (searchTerms.length > 1) {
                                        return searchTerms.every(name => participantNames.some(participant => participant.includes(name)));
                                    }
                                    return (s.groupName || "群聊").toLowerCase().includes(term)
                                        || participantNames.some(name => name.includes(term));
                                }
                                if (searchTerms.length > 1) return false;
                                const characterName = characterById.get(s.contactId)?.name.toLowerCase() || "";
                                const alias = s.alias?.trim().toLowerCase() || "";
                                return characterName.includes(term) || alias.includes(term);
                            })
                            .sort((a, b) => {
                                if (inspection) {
                                    const rank = (item:ChatSession) => item.contactId === inspection.characterId ? 0 : inspectionWorldIds.has(item.contactId) ? 1 : 2;
                                    const difference = rank(a) - rank(b);
                                    if (difference) return difference;
                                }
                                if (a.isPinned && !b.isPinned) return -1;
                                if (!a.isPinned && b.isPinned) return 1;
                                const aTime = getSessionListTime(a);
                                const bTime = getSessionListTime(b);
                                return parseTime(bTime) - parseTime(aTime);
                            });
                            const renderSession = (session: ChatSession) => (
                                <div key={session.id}>
                                    <SessionItem
                                        session={session}
                                        onSelect={() => onSelectSession(session)}
                                        onOpenFolderMenu={inspection ? undefined : () => setFolderMenuSessionId(session.id)}
                                        isPinned={!!session.isPinned}
                                        onDeleted={() => setSessions(loadChatSessions())}
                                    />
                                </div>
                            );
                            const hasActiveChatScope = Boolean(chatScope.chatAccountId || chatScope.userIdentityId || chatScope.worldId);
                            const visibleChatFolders = hasActiveChatScope
                                ? sortedChatFolders.filter(folder => regularSessions.some(session => session.folderId === folder.id))
                                : sortedChatFolders;
                            const showFolderSections = !inspection && !keyword && searchCharacterIds.length === 0 && visibleChatFolders.length > 0;
                            if (!showMascot && regularSessions.length === 0 && !showFolderSections) {
                                return (
                                    <div className="px-5 py-10 text-center text-[var(--c-icon)] ts-14">
                                        {inspection ? "当前没有获准查看的聊天会话" : (keyword || searchCharacterIds.length > 0) ? "未找到相关聊天" : "暂无聊天记录，点击右上角「+」发起聊天"}
                                    </div>
                                );
                            }
                            const folderIds = new Set(chatFolders.map(folder => folder.id));
                            const isUngrouped = (session: ChatSession) => !session.folderId || !folderIds.has(session.folderId);
                            const ungroupedSessions = regularSessions.filter(isUngrouped);
                            const getUnreadTotal = (items: ChatSession[]) => items.reduce((total, session) => total + Math.max(0, Number(session.unreadCount) || 0) + getChatOfflineUnread(session.id), 0);
                            return (
                                <>
                                    {showFolderSections ? (
                                        <>
                                            {ungroupedSessions.map(renderSession)}
                                            {visibleChatFolders.map(folder => {
                                                const folderSessions = regularSessions.filter(session => session.folderId === folder.id);
                                                const folderUnreadCount = getUnreadTotal(listableSessions.filter(session => session.folderId === folder.id));
                                                const collapsed = collapsedFolderIds.has(folder.id);
                                                const folderOffset = folderSwipe?.id === folder.id ? folderSwipe.offset : 0;
                                                const folderDragging = Boolean(folderSwipe?.id === folder.id && folderSwipe.dragging);
                                                return (
                                                    <section className="chat-folder-section" key={folder.id}>
                                                        <div className="chat-folder-swipe" style={{ overflow: folderOffset !== 0 || folderDragging ? "hidden" : "visible" }}>
                                                        <button
                                                            type="button"
                                                            className="chat-folder-swipe-delete"
                                                            aria-label={`删除分组${folder.name}`}
                                                            style={{
                                                                opacity: folderOffset < 0 || folderDragging ? 1 : 0,
                                                                pointerEvents: folderOffset < 0 ? "auto" : "none",
                                                            }}
                                                            onClick={(event) => {
                                                                event.stopPropagation();
                                                                setFolderSwipe(null);
                                                                setFolderDeleteTarget(folder);
                                                            }}
                                                        >
                                                            删除
                                                        </button>
                                                        <div
                                                            className="chat-folder-heading"
                                                            style={{
                                                                position: "relative",
                                                                zIndex: 1,
                                                                transform: `translateX(${folderOffset}px)`,
                                                                transition: folderDragging ? "none" : "transform 0.2s ease",
                                                                touchAction: "pan-y",
                                                            }}
                                                            onPointerDown={handleFolderSwipeDown(folder.id)}
                                                            onPointerMove={handleFolderSwipeMove(folder.id)}
                                                            onPointerUp={handleFolderSwipeUp(folder.id)}
                                                            onPointerCancel={() => closeFolderSwipe(folder.id)}
                                                        >
                                                            {inlineFolderRenameId === folder.id ? (
                                                                <FolderTitleInlineInput
                                                                    initialValue={folder.name}
                                                                    onCommit={name => commitFolderRename(folder.id, name)}
                                                                    onCancel={() => setInlineFolderRenameId(null)}
                                                                />
                                                            ) : (
                                                                <>
                                                                    <button
                                                                        type="button"
                                                                        className="chat-folder-toggle"
                                                                        aria-expanded={!collapsed}
                                                                        aria-label={`${collapsed ? "展开" : "折叠"}分组${folder.name}`}
                                                                        onClick={() => handleFolderToggle(folder.id)}
                                                                    >
                                                                        {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                                                                        <span className="chat-folder-title">{folder.name}</span>
                                                                        {folderUnreadCount > 0 && <span className="chat-folder-count" aria-label={`${folderUnreadCount} 条未读消息`}>{folderUnreadCount}</span>}
                                                                    </button>
                                                                    <button type="button" className="chat-folder-rename" aria-label={`重命名分组${folder.name}`} onClick={() => openFolderRename(folder)}>
                                                                        <MoreHorizontal size={17} />
                                                                    </button>
                                                                </>
                                                            )}
                                                        </div>
                                                        </div>
                                                        {!collapsed && (folderSessions.length > 0
                                                            ? folderSessions.map(renderSession)
                                                            : <div className="chat-folder-empty">暂无会话</div>)}
                                                    </section>
                                                );
                                            })}
                                        </>
                                    ) : regularSessions.map(renderSession)}
                                    {showMascot && (
                                        <MascotSessionItem
                                            name={mascotSettings.nickname || "AI助手"}
                                            avatarUrl={mascotAvatarUrl}
                                            preview={getMascotLastPreview()}
                                            isThinking={mascotChat.isThinking}
                                            onSelect={onSelectMascot}
                                        />
                                    )}
                                </>
                            );
                        })()}
                </div>
            </PageShell>

            {/* Add Friend Search Modal */}
            {isSearchModalOpen && (
                <div style={{ position: 'absolute', inset: 0, zIndex: 9999, background: '#ffffff' }}>
                <div style={{ position: 'absolute', inset: 0, background: 'var(--c-page-body-bg)' }}>
                <PageShell title="添加朋友" onBack={() => setIsSearchModalOpen(false)}>

                    {!searchResult && searchResult !== null && (
                        <div className="page-menu">
                            <div className="menu-group">
                                <div className="menu-item">
                                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--c-icon)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                                    <input
                                        autoFocus
                                        placeholder="微信号/手机号"
                                        value={searchQuery}
                                        onChange={(e) => {
                                            setSearchQuery(e.target.value);
                                            setSearchResult(undefined);
                                        }}
                                        className="ui-input ui-input-inline"
                                    />
                                    {searchQuery && (
                                        <button onClick={() => setSearchQuery("")} className="ui-bare-btn text-[var(--c-icon)]">
                                            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10 10-4.47 10-10S17.53 2 12 2zm5 13.59L15.59 17 12 13.41 8.41 17 7 15.59 10.59 12 7 8.41 8.41 7 12 10.59 15.59 7 17 8.41 13.41 12 17 15.59z" /></svg>
                                        </button>
                                    )}
                                </div>

                                {searchQuery.trim().length > 0 && (
                                    <button
                                        className="menu-item"
                                        onClick={() => {
                                            const chars = loadCharacters();
                                            const found = chars.find(c => (c.wechatID === searchQuery.trim() || c.id === searchQuery.trim()) && characterMatchesChatScope(c.id, chatScope));
                                            setSearchResult(found || null);
                                        }}
                                    >
                                        <div className="menu-icon">
                                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--c-success)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                                        </div>
                                        <div className="menu-label-group">
                                            <span className="menu-label">搜索：<span className="text-[var(--c-success)]">{searchQuery}</span></span>
                                        </div>
                                    </button>
                                )}
                            </div>

                            {/* 备选：已有角色卡但还不在联系人里，点击直接填入号码 */}
                            {(() => {
                                const altAccount = findChatAltAccount(chatScope.chatAccountId);
                                const contactIds = new Set(altAccount ? altAccount.friendCharacterIds : loadChatContacts().map(c => c.characterId));
                                const candidates = loadCharacters().filter(c => !contactIds.has(c.id) && characterMatchesChatScope(c.id, chatScope));
                                if (candidates.length === 0 && mascotSettings.chatEnabled) return null;
                                return (
                                    <div className="menu-group" style={{ marginTop: 12 }}>
                                        <div className="menu-item" style={{ pointerEvents: "none" }}>
                                            <span className="menu-desc">还不是好友的角色（点击填入号码）</span>
                                        </div>
                                        {!mascotSettings.chatEnabled && (
                                            <button
                                                className="menu-item"
                                                onClick={() => {
                                                    updateMascotSettings({ chatEnabled: true });
                                                    setIsSearchModalOpen(false);
                                                    setSearchQuery("");
                                                    setSearchResult(undefined);
                                                    onSelectMascot();
                                                }}
                                            >
                                                <div className="add-friend-avatar" style={{ width: 36, height: 36, borderRadius: 8, overflow: "hidden", flexShrink: 0, background: "#fff" }}>
                                                    <img src={mascotAvatarUrl} className="w-full h-full object-contain p-[2px]" alt="" />
                                                </div>
                                                <div className="menu-label-group" style={{ minWidth: 0 }}>
                                                    <span className="menu-label">AI助手</span>
                                                    <span className="menu-desc">内置创作助手</span>
                                                </div>
                                            </button>
                                        )}
                                        {candidates.map(c => (
                                            <button
                                                key={c.id}
                                                className="menu-item"
                                                onClick={() => {
                                                    setSearchQuery(c.wechatID?.trim() || c.id);
                                                    setSearchResult(undefined);
                                                }}
                                            >
                                                <div className="add-friend-avatar" style={{ width: 36, height: 36, borderRadius: 8, overflow: "hidden", flexShrink: 0 }}>
                                                    {resolveChatCharacterAvatar(c) ? (
                                                        <img src={resolveChatCharacterAvatar(c)} className="w-full h-full object-cover" alt="" />
                                                    ) : (
                                                        <div className="w-full h-full flex items-center justify-center bg-[var(--c-page-body-bg)] text-[var(--c-icon)]" style={{ fontSize: 14 }}>
                                                            {c.name.slice(0, 1)}
                                                        </div>
                                                    )}
                                                </div>
                                                <div className="menu-label-group" style={{ minWidth: 0 }}>
                                                    <span className="menu-label" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</span>
                                                    <span className="menu-desc" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.wechatID?.trim() || c.id}</span>
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                );
                            })()}
                        </div>
                    )}

                    {searchResult === null && (
                        <div className="ui-empty">
                            <span className="menu-desc">该用户不存在</span>
                        </div>
                    )}

                    {searchResult && !isSendingRequest && (
                        <div className="page-menu">
                            <div className="menu-group">
                                <div className="menu-item !items-start">
                                    <div className="add-friend-avatar">
                                        {resolveChatCharacterAvatar(searchResult) ? (
                                            <img src={resolveChatCharacterAvatar(searchResult)} className="w-full h-full object-cover" alt="" />
                                        ) : (
                                            <ChatFallbackAvatar />
                                        )}
                                    </div>
                                    <div className="menu-label-group">
                                        <div className="ts-18 font-bold text-[var(--c-text-title)] mb-1">{searchResult.name || "UNNAMED"}</div>
                                        <div className="menu-desc">微信号: {searchResult.wechatID || "N/A"}</div>
                                        <div className="menu-desc">个性签名: {searchResult.persona ? searchResult.persona.slice(0, 30) + (searchResult.persona.length > 30 ? "..." : "") : "暂无"}</div>
                                    </div>
                                </div>
                            </div>
                            <button
                                onClick={() => setIsSendingRequest(true)}
                                className="ui-btn ui-btn-success w-full"
                            >
                                添加到通讯录
                            </button>
                        </div>
                    )}

                    {isSendingRequest && searchResult && (
                        <div className="page-menu">
                            <p className="menu-group-desc mx-0">发送添加朋友申请</p>
                            <div className="menu-group">
                                <div className="menu-item !items-start">
                                    <textarea
                                        autoFocus
                                        value={greetingText}
                                        onChange={e => setGreetingText(e.target.value)}
                                        placeholder="输入打招呼信息..."
                                        className="ui-textarea ui-input-inline min-h-[60px]"
                                    />
                                    <button onClick={() => setGreetingText("")} className="ui-bare-btn text-[var(--c-icon)]">
                                        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" /></svg>
                                    </button>
                                </div>
                            </div>
                            <div className="flex flex-col gap-3">
                                <button
                                    onClick={() => {
                                        // 1. Add to contacts
                                        if (chatScope.chatAccountId) addChatAltAccountFriend(chatScope.chatAccountId, searchResult.id);
                                        else addChatContact(searchResult.id);
                                        clearRequestsForCharacter(searchResult.id);
                                        dispatchFriendRequestUpdated();
                                        // 2. Create or get session
                                        const newSession = createOrGetSession(searchResult.id);

                                        // Check if re-adding (session already has messages)
                                        const isReAdd = loadChatMessages(newSession.id).length > 0;

                                        // Resolve character-bound user identity
                                        const charIdentity = resolveChatScopeUserIdentity(searchResult.id, "chat");
                                        const userName = charIdentity?.name || identity?.name || "你";

                                        // 3. Insert system message(s)
                                        if (isReAdd) {
                                            // Re-add: single message with both lines for memory
                                            const charName = searchResult.name || "用户";
                                            pushChatMessage({
                                                sessionId: newSession.id,
                                                role: "system",
                                                content: `${userName}向${charName}发起了好友申请\n${charName}通过了好友申请`,
                                                status: "sent"
                                            });
                                            // Set flag to trigger AI reply on chat room mount
                                            kvSet(PENDING_REPLY_PREFIX + newSession.id, "1");
                                        } else {
                                            pushChatMessage({
                                                sessionId: newSession.id,
                                                role: "system",
                                                content: `${userName}已添加了${searchResult.name || "用户"}，现在可以开始聊天了。`,
                                                status: "sent"
                                            });
                                        }

                                        // 4. Insert user greeting message if any
                                        if (greetingText.trim()) {
                                            pushChatMessage({
                                                sessionId: newSession.id,
                                                role: "user",
                                                content: greetingText.trim(),
                                                status: "sent"
                                            });
                                        }

                                        // 6. Open Chat
                                        setSessions(loadChatSessions());
                                        onSelectSession(newSession);
                                        setIsSearchModalOpen(false);
                                        setSearchQuery("");
                                        setSearchResult(undefined);
                                        setIsSendingRequest(false);
                                    }}
                                    className="ui-btn ui-btn-success w-full"
                                >
                                    发送
                                </button>
                                <button
                                    onClick={() => setIsSendingRequest(false)}
                                    className="ui-btn ui-btn-ghost w-full"
                                >
                                    取消
                                </button>
                            </div>
                        </div>
                    )}
                </PageShell>
                </div>
                </div>
            )}

            {/* Contact Picker */}
            {showContactPicker && (
                <ContactPicker
                    onClose={() => setShowContactPicker(false)}
                    onSelect={(charId) => {
                        const session = createOrGetSession(charId);
                        setSessions(loadChatSessions());
                        onSelectSession(session);
                        setShowContactPicker(false);
                    }}
                />
            )}

            {/* Merge Duplicate Sessions Modal */}
            {mergePrompt && (
                <div className="modal-overlay" onClick={() => setMergePrompt(null)}>
                    <div className="modal-dialog" onClick={e => e.stopPropagation()}>
                        <span className="modal-header-title">检测到相同角色的重复会话</span>
                        <p className="ts-13 text-[var(--c-text)] opacity-80 mb-3">
                            勾选要合并的组：聊天记录（含线下）将并入最近活跃的会话，其余重复会话被删除；不勾选的组之后不再提醒。
                        </p>
                        <div className="flex flex-col gap-2 w-full max-h-[40vh] overflow-y-auto mb-3">
                            {mergePrompt.map(group => (
                                <div key={group.signature} className="flex items-center gap-3 p-2 rounded-lg bg-[var(--c-input)]">
                                    <div className="flex-1 overflow-hidden">
                                        <div className="ts-14 font-medium text-[var(--c-text-title)] truncate">
                                            {group.isGroup ? "群聊 " : "单聊 "}{group.label}
                                        </div>
                                        <div className="ts-12 text-[var(--c-icon)] truncate">
                                            {group.sessions.length} 个会话
                                            {group.isGroup ? ` · 成员：${group.memberNames.join("、")}` : ""}
                                        </div>
                                    </div>
                                    <Toggle
                                        checked={mergeSelected.has(group.signature)}
                                        onChange={(next) => {
                                            setMergeSelected(prev => {
                                                const nextSet = new Set(prev);
                                                if (next) nextSet.add(group.signature);
                                                else nextSet.delete(group.signature);
                                                return nextSet;
                                            });
                                        }}
                                    />
                                </div>
                            ))}
                        </div>
                        <div className="flex gap-2 w-full">
                            <button className="ui-btn ui-btn-ghost flex-1" onClick={handleMergeDismiss}>
                                暂不合并
                            </button>
                            <button
                                className="ui-btn ui-btn-primary flex-1"
                                disabled={mergeSelected.size === 0}
                                onClick={handleMergeConfirm}
                            >
                                合并所选
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Session Folder Menu */}
            {folderMenuSession && (
                <div className="modal-overlay" onClick={() => setFolderMenuSessionId(null)}>
                    <div className="modal-dialog chat-folder-dialog" onClick={event => event.stopPropagation()}>
                        <span className="modal-header-title">移动到分组</span>
                        <div className="chat-folder-menu">
                            {sortedChatFolders.map(folder => (
                                <button
                                    type="button"
                                    className="chat-folder-menu-item"
                                    key={folder.id}
                                    onClick={() => handleMoveSessionToFolder(folder.id)}
                                >
                                    <span>{folder.name}</span>
                                    {folderMenuCurrentFolderId === folder.id && <Check size={17} aria-label="当前分组" />}
                                </button>
                            ))}
                            <button type="button" className="chat-folder-menu-item" onClick={() => handleMoveSessionToFolder()}>
                                <span>未分组</span>
                                {!folderMenuCurrentFolderId && <Check size={17} aria-label="当前分组" />}
                            </button>
                            <button type="button" className="chat-folder-menu-item chat-folder-create-action" onClick={() => openFolderCreate(folderMenuSession.id)}>
                                <span>新建分组并移入</span>
                            </button>
                        </div>
                        <button type="button" className="ui-btn ui-btn-ghost w-full" onClick={() => setFolderMenuSessionId(null)}>取消</button>
                    </div>
                </div>
            )}

            {/* Folder Name Modal */}
            {folderNameModal && (
                <div className="modal-overlay" onClick={() => setFolderNameModal(null)}>
                    <div className="modal-dialog chat-folder-dialog" onClick={event => event.stopPropagation()}>
                        <span className="modal-header-title">新建分组</span>
                        <input
                            autoFocus
                            className="ui-input"
                            placeholder="请输入分组名称"
                            value={folderName}
                            onChange={event => { setFolderName(event.target.value); setFolderNameError(""); }}
                            onKeyDown={event => {
                                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                                    event.preventDefault();
                                    handleCreateFolder();
                                }
                            }}
                        />
                        {folderNameError && <p className="chat-folder-form-error" role="alert">{folderNameError}</p>}
                        <div className="flex gap-2 w-full">
                            <button type="button" className="ui-btn ui-btn-ghost flex-1" onClick={() => setFolderNameModal(null)}>取消</button>
                            <button type="button" className="ui-btn ui-btn-primary flex-1" onClick={handleCreateFolder}>创建</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Folder Delete Confirm */}
            {folderDeleteTarget && (
                <div className="modal-overlay" onClick={() => setFolderDeleteTarget(null)}>
                    <div className="modal-dialog chat-folder-dialog" onClick={event => event.stopPropagation()}>
                        <span className="modal-header-title">删除分组</span>
                        <p className="menu-desc">删除「{folderDeleteTarget.name}」后，组内聊天会回到「未分组」，聊天记录不会被删除。</p>
                        <div className="flex gap-2 w-full">
                            <button type="button" className="ui-btn ui-btn-ghost flex-1" onClick={() => setFolderDeleteTarget(null)}>取消</button>
                            <button type="button" className="ui-btn ui-btn-primary flex-1" onClick={confirmDeleteFolder}>删除</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Group Create Modal */}
            {showGroupCreate && (
                <GroupCreateModal
                    onClose={() => setShowGroupCreate(false)}
                    onOpenExistingGroup={(group) => {
                        setShowGroupCreate(false);
                        onSelectSession(group);
                    }}
                    onCreate={(groupName, participantIds, isSpectator) => {
                        const newSession = createGroupSession(groupName, participantIds, { isSpectator });
                                        const userName = resolveChatScopeUserIdentity(undefined, "group_chat")?.name ?? "用户";
                        const allChars = loadCharacters();
                        const memberNames = participantIds
                            .map(id => allChars.find(c => c.id === id)?.name ?? "未知")
                            .join("、");
                        pushChatMessage({
                            sessionId: newSession.id,
                            role: "system",
                            // 围观群：用户不在群里，开群消息不能提到用户
                            content: isSpectator
                                ? `${memberNames}加入了群聊`
                                : `${userName}邀请${memberNames}加入群聊`,
                            status: "sent",
                        });
                        setSessions(loadChatSessions());
                        onSelectSession(newSession);
                        setShowGroupCreate(false);
                    }}
                />
            )}

            {/* User Profile Panel */}
            {showUserProfile && (
                <UserProfilePanel onClose={() => { setShowUserProfile(false); setIdentity(resolveChatScopeUserIdentity()); }} className="absolute inset-0 z-[100]" />
            )}
        </div>
    );
}

function MenuOption({ icon, label, onClick }: { icon: React.ReactNode, label: string, onClick?: () => void }) {
    return (
        <div
            onClick={onClick}
            className="menu-option-border flex items-center gap-3 px-4 py-3 ts-14 text-[var(--c-text)] cursor-pointer"
        >
            <span className="flex items-center text-[var(--c-text)]">{icon}</span>
            <span>{label}</span>
        </div>
    );
}

function MascotSessionItem({
    name,
    avatarUrl,
    preview,
    isThinking,
    onSelect,
}: {
    name: string;
    avatarUrl: string;
    preview: string;
    isThinking: boolean;
    onSelect: () => void;
}) {
    return (
        <div className="minimal-list-item glass-list-card" onClick={onSelect}>
            <div className="minimal-avatar-wrapper chat-list-avatar bg-white">
                <img src={avatarUrl} className="w-full h-full object-contain pointer-events-none rounded-full p-[2px]" alt="" />
            </div>
            <div className="flex-1 overflow-hidden h-[40px] flex flex-col justify-center gap-1">
                <div className="flex justify-between items-center">
                    <span className="ts-16 font-medium text-[var(--c-text-title)] truncate">{name}</span>
                    <span className="ts-12 text-[var(--c-icon)] font-medium">AI</span>
                </div>
                <div className="flex justify-between items-center gap-2">
                    <span className="ts-13 text-[var(--c-text)] opacity-80 truncate font-normal">
                        {isThinking ? "正在思考..." : preview}
                    </span>
                </div>
            </div>
        </div>
    );
}

function ContactPicker({ onClose, onSelect }: { onClose: () => void; onSelect: (charId: string) => void }) {
    const currentScope = loadChatScope();
    const altAccount = findChatAltAccount(currentScope.chatAccountId);
    const contacts = altAccount
        ? altAccount.friendCharacterIds.map(characterId => ({ id: `alt-contact:${altAccount.id}:${characterId}`, characterId, addedAt: altAccount.createdAt }))
        : loadChatContacts();
    const chars = loadCharacters();

    const enrichedContacts = contacts
        .map(c => ({ ...c, char: chars.find(ch => ch.id === c.characterId) }))
        .filter(c => c.char && characterMatchesChatScope(c.characterId, currentScope)) as (typeof contacts[number] & { char: Character })[];

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal-dialog" onClick={e => e.stopPropagation()}>
                <span className="modal-header-title">选择联系人</span>
                {enrichedContacts.length === 0 ? (
                    <span className="menu-desc">暂无联系人，请先添加好友</span>
                ) : (
                    <div className="chat-contact-list">
                        {enrichedContacts.map(c => (
                            <div
                                key={c.characterId}
                                className="chat-contact-item"
                                onClick={() => onSelect(c.characterId)}
                            >
                                <div className="chat-contact-avatar">
                                    {resolveChatCharacterAvatar(c.char) ? (
                                        <img src={resolveChatCharacterAvatar(c.char)} alt="" />
                                    ) : (
                                        <ChatFallbackAvatar />
                                    )}
                                </div>
                                <span className="chat-contact-name">{c.char.name}</span>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

function SessionItem({ session, onSelect, onOpenFolderMenu, isPinned, onDeleted }: { session: ChatSession, onSelect: () => void, onOpenFolderMenu?: () => void, isPinned?: boolean, onDeleted?: () => void }) {
    const longPressTimerRef = React.useRef<number | null>(null);
    const longPressStartRef = React.useRef<{ x: number; y: number } | null>(null);
    const suppressClickRef = React.useRef(false);
    // ── 左滑显示删除按钮 ──
    const DELETE_WIDTH = 72;
    const [swipeOffset, setSwipeOffset] = React.useState(0);
    const [swipeDragging, setSwipeDragging] = React.useState(false);
    const swipeOffsetRef = React.useRef(0);
    const swipeRef = React.useRef<{ startX: number; startY: number; axis: "x" | "y" | null; openOffset: number } | null>(null);
    // 群头像点击后的群成员悬浮卡片（记录锚点位置）
    const [memberCard, setMemberCard] = React.useState<{ left: number; top?: number; bottom?: number } | null>(null);
    const applySwipeOffset = React.useCallback((value: number) => {
        swipeOffsetRef.current = value;
        setSwipeOffset(value);
    }, []);
    const clearLongPress = React.useCallback(() => {
        if (longPressTimerRef.current !== null) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
        longPressStartRef.current = null;
    }, []);
    React.useEffect(() => () => clearLongPress(), [clearLongPress]);

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
        clearLongPress();
        suppressClickRef.current = false;
        swipeRef.current = { startX: event.clientX, startY: event.clientY, axis: null, openOffset: swipeOffsetRef.current };
        // 捕获指针：左滑时卡片跟着手指移动，指针离开卡片也能继续接收到移动/松手事件
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        if (!onOpenFolderMenu) return;
        longPressStartRef.current = { x: event.clientX, y: event.clientY };
        longPressTimerRef.current = window.setTimeout(() => {
            longPressTimerRef.current = null;
            longPressStartRef.current = null;
            suppressClickRef.current = true;
            onOpenFolderMenu();
        }, 500);
    };

    const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const swipe = swipeRef.current;
        if (!swipe) return;
        const dx = event.clientX - swipe.startX;
        const dy = event.clientY - swipe.startY;
        if (!swipe.axis) {
            if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) {
                swipe.axis = "x";
                clearLongPress();
                setSwipeDragging(true);
            } else if (Math.abs(dy) > 8) {
                swipe.axis = "y";
            }
        }
        if (swipe.axis !== "x") return;
        applySwipeOffset(Math.min(0, Math.max(-DELETE_WIDTH, swipe.openOffset + dx)));
    };

    const handlePointerUp = () => {
        const swipe = swipeRef.current;
        swipeRef.current = null;
        clearLongPress();
        if (swipe?.axis === "x") {
            setSwipeDragging(false);
            const nextOpen = swipeOffsetRef.current <= -DELETE_WIDTH / 2;
            applySwipeOffset(nextOpen ? -DELETE_WIDTH : 0);
            // 左滑后松手会跟一个 click，拦掉避免直接打开会话
            suppressClickRef.current = true;
            window.setTimeout(() => { suppressClickRef.current = false; }, 300);
            return;
        }
        // 长按打开的菜单等已消费掉这次点击，等 click 事件走完再恢复
        if (suppressClickRef.current) {
            window.setTimeout(() => { suppressClickRef.current = false; }, 0);
        }
    };

    const chars = loadCharacters();
    const character = chars.find(c => c.id === session.contactId);
    const lastVisibleMessage = getLastVisibleSessionMessage(session.id);
    const lastOfflineTurn = getLastChatOfflineTurn(session.id);
    // 线下记录比线上消息新时（含只在线下聊过的会话），列表展示线下摘要
    const offlineIsNewer = Boolean(lastOfflineTurn)
        && parseTime(lastOfflineTurn?.createdAt) > parseTime(lastVisibleMessage?.createdAt);
    const onlinePreview = lastVisibleMessage ? (getChatMessagePreview(lastVisibleMessage) || lastVisibleMessage.content) : "";
    const preview = offlineIsNewer ? getChatOfflineTurnPreview(lastOfflineTurn) : onlinePreview;
    const displayTime = pickLaterTime(lastVisibleMessage?.createdAt, lastOfflineTurn?.createdAt) || session.updatedAt;
    // 线下消息未读：与线上未读合并显示，存在线下未读时角标用灰橙色
    const offlineUnread = getChatOfflineUnread(session.id);
    const totalUnread = Math.max(0, Number(session.unreadCount) || 0) + offlineUnread;

    // Group chat: build grid of participant avatars (2×2)
    const isGroup = session.isGroup;
    // 围观群的 user 不在群里，拼图里不能放 user 的头像
    const userIdentity = isGroup && !session.isSpectator ? resolveUserIdentity(undefined, "group_chat") : null;
    const groupMemberItems = isGroup
        ? [
            ...(userIdentity ? [{ id: "self", name: userIdentity.name || "我", avatar: userIdentity.avatarUrl || "", isSelf: true }] : []),
            ...((session.participantIds || [])
                .map(id => chars.find(c => c.id === id))
                .filter(Boolean) as Character[])
                .map(c => ({ id: c.id, name: c.name, avatar: resolveChatCharacterAvatar(c), isSelf: false })),
        ]
        : [];
    const groupAvatarItems = groupMemberItems.slice(0, 4);

    const openMemberCard = (event: React.MouseEvent<HTMLDivElement>) => {
        event.stopPropagation();
        if (!isGroup) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const width = Math.min(320, window.innerWidth - 24);
        const left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12);
        // 横向排列，按每行可容纳的成员数估算高度，用于决定向上还是向下展开
        const perRow = Math.max(1, Math.floor((width - 16) / 34));
        const rows = Math.ceil(groupMemberItems.length / perRow);
        const estimatedHeight = Math.min(16 + rows * 40, Math.round(window.innerHeight * 0.55));
        if (rect.bottom + 8 + estimatedHeight > window.innerHeight - 12) {
            setMemberCard({ left, bottom: window.innerHeight - rect.top + 8 });
        } else {
            setMemberCard({ left, top: rect.bottom + 8 });
        }
    };

    React.useEffect(() => {
        if (!memberCard) return;
        const close = () => setMemberCard(null);
        const handleScroll = (event: Event) => {
            const target = event.target;
            if (target instanceof Element && target.closest(".chat-member-card")) return;
            close();
        };
        window.addEventListener("resize", close);
        window.addEventListener("scroll", handleScroll, true);
        return () => {
            window.removeEventListener("resize", close);
            window.removeEventListener("scroll", handleScroll, true);
        };
    }, [memberCard]);

    return (
        <>
        <div
            className="chat-session-swipe"
            style={{ overflow: swipeOffset !== 0 || swipeDragging ? "hidden" : "visible" }}
        >
            <button
                type="button"
                className="chat-session-delete"
                aria-label="删除该聊天"
                style={{
                    opacity: swipeOffset < 0 || swipeDragging ? 1 : 0,
                    pointerEvents: swipeOffset < 0 ? "auto" : "none",
                }}
                onClick={(event) => {
                    event.stopPropagation();
                    deleteChatSession(session.id);
                    applySwipeOffset(0);
                    onDeleted?.();
                }}
            >
                删除
            </button>
        <div
            className={`minimal-list-item glass-list-card${isPinned ? ' chat-pinned' : ''}`}
            data-reverse-session={session.id}
            style={{
                position: "relative",
                zIndex: 1,
                transform: `translateX(${swipeOffset}px)`,
                transition: swipeDragging ? "none" : "transform 0.2s ease",
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => { clearLongPress(); suppressClickRef.current = false; }}
            onLostPointerCapture={clearLongPress}
            onContextMenu={event => {
                if (!onOpenFolderMenu) return;
                event.preventDefault();
                if (suppressClickRef.current) return;
                clearLongPress();
                onOpenFolderMenu();
            }}
            onClick={() => {
                if (suppressClickRef.current) {
                    suppressClickRef.current = false;
                    return;
                }
                // 已滑开时点击卡片先收起，不进会话
                if (swipeOffsetRef.current !== 0) {
                    applySwipeOffset(0);
                    return;
                }
                onSelect();
            }}
        >
            {isGroup ? (
                <div
                    className="minimal-avatar-wrapper chat-list-avatar grid grid-cols-2 grid-rows-2 gap-[1px] p-[2px] bg-[var(--c-card-border)] rounded-full overflow-hidden"
                    onClick={openMemberCard}
                    onPointerDown={event => event.stopPropagation()}
                    role="button"
                    aria-label="查看群成员"
                >
                    {groupAvatarItems.map((c) => (
                        <div key={c.id} className="overflow-hidden rounded-[3px] bg-[var(--c-page-body-bg)]">
                            {c.avatar ? (
                                <img src={c.avatar} className="w-full h-full object-cover pointer-events-none" alt="" />
                            ) : (
                                <ChatFallbackAvatar className="pointer-events-none" />
                            )}
                        </div>
                    ))}
                    {Array.from({ length: Math.max(0, 4 - groupAvatarItems.length) }).map((_, i) => (
                        <div key={`empty-${i}`} className="overflow-hidden rounded-[3px] bg-[var(--c-page-body-bg)]" />
                    ))}
                </div>
            ) : (
                <div className="minimal-avatar-wrapper chat-list-avatar">
                    {resolveChatCharacterAvatar(character) ? (
                        <img src={resolveChatCharacterAvatar(character)} className="w-full h-full object-cover pointer-events-none rounded-full" alt="" />
                    ) : (
                        <ChatFallbackAvatar className="pointer-events-none rounded-full" />
                    )}
                </div>
            )}
            <div className="flex-1 overflow-hidden h-[40px] flex flex-col justify-center gap-1">
                <div className="flex justify-between items-center">
                    <span className="ts-16 font-medium text-[var(--c-text-title)] truncate">
                        <span className="truncate">{isGroup ? (session.groupName || "群聊") : (session.alias || character?.name || `User_${session.contactId.slice(-4)}`)}</span>
                    </span>
                    <span className="ts-12 text-[var(--c-icon)] font-medium">
                        {formatChatUiTime(displayTime)}
                    </span>
                </div>
                <div className="flex justify-between items-center gap-2">
                    <span className="ts-13 text-[var(--c-text)] opacity-80 truncate font-normal">
                        {preview || getLastNonEmptyPreview(session.id)}
                    </span>
                    {totalUnread > 0 && (
                        <span
                            className="min-w-[18px] h-[18px] px-1 rounded-full text-white text-[10px] leading-[18px] text-center font-semibold shrink-0"
                            style={{ backgroundColor: offlineUnread > 0 ? "#c08a63" : "#8296aa" }}
                            aria-label={`${totalUnread} 条未读消息`}
                        >
                            {totalUnread > 99 ? "99+" : totalUnread}
                        </span>
                    )}
                </div>
            </div>
        </div>
        </div>
        {memberCard && isGroup && typeof document !== "undefined" && createPortal(
            <div className="chat-member-card-overlay" onClick={() => setMemberCard(null)}>
                <div
                    className="chat-member-card"
                    style={{ left: memberCard.left, top: memberCard.top, bottom: memberCard.bottom }}
                    onClick={event => event.stopPropagation()}
                >
                    <div className="chat-member-card-list">
                        {groupMemberItems.map(member => (
                            <div key={member.id} className="chat-member-card-item">
                                <div className="chat-member-card-avatar">
                                    {member.avatar ? (
                                        <img src={member.avatar} alt="" />
                                    ) : (
                                        <ChatFallbackAvatar />
                                    )}
                                </div>
                                <span className="chat-member-card-name">{member.name}</span>
                            </div>
                        ))}
                    </div>
                </div>
            </div>,
            document.body,
        )}
        </>
    );
}
