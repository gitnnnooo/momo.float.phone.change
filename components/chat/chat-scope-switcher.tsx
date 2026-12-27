"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, Flower, Globe2, MessageCircleMore, Plus, RotateCcw, SlidersHorizontal, UserRound } from "lucide-react";
import { BottomSheet } from "@/components/ui/modal";
import { loadUserIdentities, resolveUserIdentity } from "@/lib/settings-storage";
import { loadCharacterWorldGroups } from "@/lib/character-world-storage";
import {
    CHAT_SCOPE_UPDATED_EVENT,
    DEFAULT_CHAT_SCOPE,
    clearChatScope,
    getChatScopeLabel,
    loadChatScope,
    normalizeChatScope,
    resolveBoundUserIdentityId,
    saveChatScope,
    type ChatScopeState,
} from "@/lib/chat-scope-storage";
import {
    CHAT_ALT_ACCOUNTS_UPDATED_EVENT,
    createChatAltAccount,
    loadChatAltAccounts,
    updateChatAltAccount,
    deleteChatAltAccount,
} from "@/lib/chat-alt-account-storage";

export function ChatScopeSwitcher({ onScopeChange, showAllOption, children, scope: controlledScope }: {
    onScopeChange?: (scope: ChatScopeState) => void;
    showAllOption?: boolean;
    children?: ReactNode;
    /** 受控模式：由调用方提供并保存 scope；不传时读写全局聊天 scope */
    scope?: ChatScopeState;
}) {
    const hasCustomTrigger = children !== undefined;
    const isControlled = controlledScope !== undefined;
    const [open, setOpen] = useState(false);
    const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
    const [expanded, setExpanded] = useState<"account" | "identity" | "world" | null>(null);
    const [internalScope, setInternalScope] = useState<ChatScopeState>(() => loadChatScope());
    const scope = controlledScope ?? internalScope;
    const [creatingAccount, setCreatingAccount] = useState(false);
    const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
    const [accountDraft, setAccountDraft] = useState({ userIdentityId: "", nickname: "", gender: "", age: "", signature: "", avatarUrl: "" });
    const customRootRef = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        if (isControlled) return;
        const sync = () => setInternalScope(loadChatScope());
        window.addEventListener(CHAT_SCOPE_UPDATED_EVENT, sync);
        window.addEventListener("character-worlds-updated", sync);
        window.addEventListener("user-identities-updated", sync);
        window.addEventListener(CHAT_ALT_ACCOUNTS_UPDATED_EVENT, sync);
        return () => {
            window.removeEventListener(CHAT_SCOPE_UPDATED_EVENT, sync);
            window.removeEventListener("character-worlds-updated", sync);
            window.removeEventListener("user-identities-updated", sync);
            window.removeEventListener(CHAT_ALT_ACCOUNTS_UPDATED_EVENT, sync);
        };
    }, [isControlled]);

    useEffect(() => {
        if (!open || !hasCustomTrigger) return;
        const onPointerDown = (event: PointerEvent) => {
            if (!customRootRef.current?.contains(event.target as Node)) setOpen(false);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setOpen(false);
        };
        document.addEventListener("pointerdown", onPointerDown);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [open, hasCustomTrigger]);

    const update = (patch: Partial<ChatScopeState>) => {
        const merged = normalizeChatScope({ ...scope, ...patch });
        const next = isControlled ? merged : saveChatScope(merged);
        if (!isControlled) setInternalScope(next);
        onScopeChange?.(next);
    };

    const reset = () => {
        const next = isControlled ? { ...DEFAULT_CHAT_SCOPE } : clearChatScope();
        if (!isControlled) setInternalScope(next);
        setExpanded(null);
        onScopeChange?.(next);
    };

    const identities = open ? loadUserIdentities() : [];
    const allWorlds = open ? loadCharacterWorldGroups() : [];
    const worlds = allWorlds;
    const accounts = open ? loadChatAltAccounts().filter(account => !account.deletedAt) : [];
    const isFiltered = Boolean(scope.chatAccountId || scope.userIdentityId || scope.worldId);
    // 提供「全部」时选中态只认显式选择的身份，不再回落到默认身份
    const activeIdentityId = hasCustomTrigger && showAllOption
        ? scope.userIdentityId
        : scope.userIdentityId || (open ? resolveUserIdentity()?.id : null);

    return (
        <span ref={customRootRef} className={hasCustomTrigger ? "relative inline-flex min-w-0 max-w-full items-center justify-center" : "contents"}>
            <button
                type="button"
                className={hasCustomTrigger ? "ui-bare-btn inline-flex min-w-0 max-w-full items-center justify-center text-[var(--c-text-title)] active:scale-[0.97] transition-transform" : "page-back-btn relative"}
                aria-label={hasCustomTrigger ? "切换面具" : "切换身份和世界观"}
                aria-expanded={open}
                title={getChatScopeLabel(scope)}
                onClick={(event) => {
                    // Keep the sheet out of the header's backdrop/stacking context.
                    // Nested phones must keep their filter inside their own screen.
                    setPortalTarget(event.currentTarget.closest<HTMLElement>(
                        '.story-floating-chat-app, .story-mini-phone-modal-layer, [data-ui="phone-screen"]',
                    ) ?? event.currentTarget.closest<HTMLElement>(".chat-app") ?? document.body);
                    setExpanded(hasCustomTrigger ? (scope.chatAccountId ? "account" : "identity") : null);
                    setCreatingAccount(false);
                    setOpen(current => hasCustomTrigger ? !current : true);
                }}
            >
                {children ?? <SlidersHorizontal size={21} strokeWidth={1.65} />}
                {isFiltered && !hasCustomTrigger && <span className="absolute right-[5px] top-[5px] h-2 w-2 rounded-full bg-[#ff4d6d] ring-2 ring-[var(--c-page-header-bg,#fff)]" />}
            </button>

            {hasCustomTrigger && open && (
                <span
                    role="dialog"
                    aria-label="切换面具"
                    className="absolute left-1/2 top-[calc(100%+7px)] z-[1500] block w-max min-w-[132px] max-w-[210px] -translate-x-1/2 rounded-[14px] border-0 bg-[var(--c-card)] p-[4px] text-left shadow-[0_6px_20px_rgba(0,0,0,0.08)]"
                >
                    <span className="block px-[8px] pb-[3px] pt-[3px] ts-11 font-medium text-[var(--c-icon)]">切换面具</span>
                    {showAllOption && (
                        <button
                            type="button"
                            aria-label="查看全部身份"
                            className={`flex w-full items-center gap-[6px] rounded-[10px] px-[7px] py-[5px] text-left ${!scope.userIdentityId ? "bg-[var(--c-page-body-bg)]" : ""}`}
                            onClick={() => {
                                update({ userIdentityId: null, worldId: null });
                                setOpen(false);
                            }}
                        >
                            <span className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full bg-[rgba(236,220,198,0.85)] text-[#a0917b]"><Flower size={15} strokeWidth={1.6} /></span>
                            <span className="max-w-[118px] truncate ts-12 font-medium text-[var(--c-text-title)]">全部</span>
                            {!scope.userIdentityId && <span className="ml-auto mr-[3px] h-[6px] w-[6px] shrink-0 rounded-full bg-[var(--c-text-title)]" aria-hidden="true" />}
                        </button>
                    )}
                    {identities.length === 0 && !showAllOption ? (
                        <span className="block px-[10px] py-[10px] ts-12 text-[var(--c-icon)]">暂无可切换面具</span>
                    ) : identities.map(identity => {
                        const selected = activeIdentityId === identity.id;
                        return (
                            <button
                                key={identity.id}
                                type="button"
                                aria-label={`切换到${identity.name || "未命名身份"}`}
                                className={`flex w-full items-center gap-[6px] rounded-[10px] px-[7px] py-[5px] text-left ${selected ? "bg-[var(--c-page-body-bg)]" : ""}`}
                                onClick={() => {
                                    update({ userIdentityId: identity.id });
                                    setOpen(false);
                                }}
                            >
                                {identity.avatarUrl ? (
                                    <img src={identity.avatarUrl} alt="" className="h-[26px] w-[26px] shrink-0 rounded-full object-cover" />
                                ) : (
                                    <span className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-full bg-[var(--c-input)] text-[var(--c-icon)]"><UserRound size={14} /></span>
                                )}
                                <span className="max-w-[118px] truncate ts-12 font-medium text-[var(--c-text-title)]">{identity.name || "未命名身份"}</span>
                                {selected && <span className="ml-auto mr-[3px] h-[6px] w-[6px] shrink-0 rounded-full bg-[var(--c-text-title)]" aria-hidden="true" />}
                            </button>
                        );
                    })}
                </span>
            )}

            {!hasCustomTrigger && open && portalTarget && createPortal(
                <div className={`chat-scope-modal-layer${portalTarget === document.body ? " chat-scope-viewport-layer" : ""}`} role="dialog" aria-modal="true" aria-label={hasCustomTrigger ? "切换面具" : "筛选主页内容"}>
                <BottomSheet title={hasCustomTrigger ? "切换面具" : "筛选主页内容"} onClose={() => setOpen(false)}>
                    <div className="flex max-h-[58vh] flex-col overflow-y-auto pb-3">
                        <div className="menu-group overflow-hidden">
                            <ScopeMenuRow
                                icon={<MessageCircleMore size={18} />}
                                label="选择小号聊天"
                                value={scope.chatAccountId
                                    ? accounts.find(item => item.id === scope.chatAccountId)?.nickname || "已选择小号"
                                    : "主号聊天"}
                                expanded={expanded === "account"}
                                onClick={() => {
                                    setCreatingAccount(false);
                                    setExpanded(current => current === "account" ? null : "account");
                                }}
                            />
                            {expanded === "account" && (
                                <div className="border-t border-[var(--c-border)] bg-[var(--c-page-body-bg)] px-2 py-1">
                                    {!creatingAccount ? (
                                        <>
                                            <ScopeOption
                                                label="主号聊天"
                                                description="使用原有身份绑定、通讯录和聊天记录"
                                                selected={!scope.chatAccountId}
                                                onClick={() => {
                                                    update({ chatAccountId: null, userIdentityId: null, worldId: null });
                                                    setExpanded(null);
                                                }}
                                            />
                                            {Array.from(new Set(accounts.map(account => account.userIdentityId))).map(identityId => (
                                                <details key={identityId} open className="my-1 rounded-xl border border-[var(--c-border)]">
                                                <summary className="cursor-pointer px-3 py-2 ts-12">{identities.find(item => item.id === identityId)?.name || "未分组身份"}</summary>
                                                {accounts.filter(account => account.userIdentityId === identityId).map(account => (
                                                <div key={account.id}>
                                                <ScopeOption
                                                    key={account.id}
                                                    label={account.nickname}
                                                    description={`${identities.find(item => item.id === account.userIdentityId)?.name || "身份已失效"}${account.signature ? ` · ${account.signature}` : ""}`}
                                                    image={account.avatarUrl}
                                                    selected={scope.chatAccountId === account.id}
                                                    onClick={() => {
                                                        update({ chatAccountId: account.id, userIdentityId: account.userIdentityId, worldId: null });
                                                        setExpanded(null);
                                                    }}
                                                />
                                                <div className="flex justify-end gap-3 px-3 pb-2 ts-12">
                                                    <button type="button" onClick={() => {
                                                        setEditingAccountId(account.id);
                                                        setAccountDraft({ ...account, avatarUrl: account.avatarUrl || "" });
                                                        setCreatingAccount(true);
                                                    }}>编辑</button>
                                                    <button type="button" onClick={() => {
                                                        if (!window.confirm(`删除“${account.nickname}”？历史聊天和记忆将保留。`)) return;
                                                        deleteChatAltAccount(account.id);
                                                        if (scope.chatAccountId === account.id) update({ chatAccountId: null, userIdentityId: null, worldId: null });
                                                    }}>删除</button>
                                                </div>
                                                </div>
                                                ))}
                                                </details>
                                            ))}
                                            <button
                                                type="button"
                                                className="menu-item w-full text-left"
                                                onClick={() => {
                                                    setAccountDraft({ userIdentityId: identities[0]?.id || "", nickname: "", gender: "", age: "", signature: "", avatarUrl: "" });
                                                    setEditingAccountId(null);
                                                    setCreatingAccount(true);
                                                }}
                                            >
                                                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--c-input)] text-[var(--c-icon-active)]"><Plus size={17} /></span>
                                                <span className="min-w-0 flex-1"><span className="menu-label block">创建小号</span><span className="menu-desc block">从一个用户身份创建独立聊天空间</span></span>
                                            </button>
                                        </>
                                    ) : (
                                        <div className="flex flex-col gap-3 px-2 py-3">
                                            <label className="flex flex-col gap-1 ts-12 text-[var(--c-text)]">
                                                <span>收纳到用户身份</span>
                                                <select className="ui-input" value={accountDraft.userIdentityId} onChange={event => setAccountDraft(current => ({ ...current, userIdentityId: event.target.value }))}>
                                                    {identities.map(identity => <option key={identity.id} value={identity.id}>{identity.name || "未命名身份"}</option>)}
                                                </select>
                                            </label>
                                            <label className="flex flex-col gap-1 ts-12 text-[var(--c-text)]"><span>网名</span><input className="ui-input" value={accountDraft.nickname} onChange={event => setAccountDraft(current => ({ ...current, nickname: event.target.value }))} placeholder="必填" /></label>
                                            <label className="flex flex-col gap-1 ts-12 text-[var(--c-text)]"><span>头像地址</span><input className="ui-input" value={accountDraft.avatarUrl} onChange={event => setAccountDraft(current => ({ ...current, avatarUrl: event.target.value }))} placeholder="选填" /></label>
                                            <div className="grid grid-cols-2 gap-2">
                                                <label className="flex flex-col gap-1 ts-12 text-[var(--c-text)]"><span>性别</span><input className="ui-input" value={accountDraft.gender} onChange={event => setAccountDraft(current => ({ ...current, gender: event.target.value }))} placeholder="选填" /></label>
                                                <label className="flex flex-col gap-1 ts-12 text-[var(--c-text)]"><span>年龄</span><input className="ui-input" value={accountDraft.age} onChange={event => setAccountDraft(current => ({ ...current, age: event.target.value }))} placeholder="选填" /></label>
                                            </div>
                                            <label className="flex flex-col gap-1 ts-12 text-[var(--c-text)]"><span>个性签名</span><textarea className="ui-textarea min-h-[72px]" value={accountDraft.signature} onChange={event => setAccountDraft(current => ({ ...current, signature: event.target.value }))} placeholder="选填" /></label>
                                            <div className="grid grid-cols-2 gap-2">
                                                <button type="button" className="ui-btn ui-btn-ghost" onClick={() => setCreatingAccount(false)}>取消</button>
                                                <button
                                                    type="button"
                                                    className="ui-btn ui-btn-primary"
                                                    disabled={!accountDraft.userIdentityId || !accountDraft.nickname.trim()}
                                                    onClick={() => {
                                                        const account = editingAccountId
                                                            ? accounts.find(item => item.id === editingAccountId)!
                                                            : createChatAltAccount(accountDraft);
                                                        updateChatAltAccount(account.id, accountDraft);
                                                        update({ chatAccountId: account.id, userIdentityId: account.userIdentityId, worldId: null });
                                                        setCreatingAccount(false);
                                                        setExpanded(null);
                                                    }}
                                                >保存并切换</button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}

                            <ScopeMenuRow
                                icon={<UserRound size={18} />}
                                label={scope.chatAccountId ? "绑定身份（固定）" : "选择身份"}
                                value={scope.userIdentityId
                                    ? identities.find(item => item.id === scope.userIdentityId)?.name || "已选择身份"
                                    : "全部身份"}
                                expanded={expanded === "identity"}
                                onClick={() => {
                                    if (scope.chatAccountId) return;
                                    setExpanded(current => current === "identity" ? null : "identity");
                                }}
                            />
                            {expanded === "identity" && (
                                <div className="border-t border-[var(--c-border)] bg-[var(--c-page-body-bg)] px-2 py-1">
                                <ScopeOption
                                    label="全部身份"
                                    description="显示所有身份绑定的内容"
                                    selected={!scope.userIdentityId}
                                    onClick={() => {
                                        update({ userIdentityId: null });
                                        setExpanded(null);
                                        if (hasCustomTrigger) setOpen(false);
                                    }}
                                />
                                {identities.map(identity => (
                                    <ScopeOption
                                        key={identity.id}
                                        label={identity.name || "未命名身份"}
                                        description={identity.occupation || identity.bio || "用户身份"}
                                        image={identity.avatarUrl}
                                        selected={scope.userIdentityId === identity.id}
                                        onClick={() => {
                                            update({ userIdentityId: identity.id });
                                            setExpanded(null);
                                            if (hasCustomTrigger) setOpen(false);
                                        }}
                                    />
                                ))}
                                </div>
                            )}

                            <ScopeMenuRow
                                icon={<Globe2 size={18} />}
                                label="选择世界观"
                                value={scope.worldId
                                    ? worlds.find(item => item.id === scope.worldId)?.name || "已选择世界观"
                                    : "全部世界观"}
                                expanded={expanded === "world"}
                                onClick={() => setExpanded(current => current === "world" ? null : "world")}
                            />
                            {expanded === "world" && (
                                <div className="border-t border-[var(--c-border)] bg-[var(--c-page-body-bg)] px-2 py-1">
                                <ScopeOption
                                    label="全部世界观"
                                    description="显示所有世界中的内容"
                                    selected={!scope.worldId}
                                    onClick={() => {
                                        update({ worldId: null });
                                        setExpanded(null);
                                    }}
                                />
                                {worlds.map(world => (
                                    <ScopeOption
                                        key={world.id}
                                        label={world.name || "未命名世界"}
                                        description={`${world.memberIds.length} 位角色${world.description ? ` · ${world.description}` : ""}`}
                                        selected={scope.worldId === world.id}
                                        onClick={() => {
                                            update({ worldId: world.id });
                                            setExpanded(null);
                                        }}
                                    />
                                ))}
                                </div>
                            )}

                            <button type="button" className="menu-item w-full text-left" onClick={reset}>
                                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--c-input)] text-[var(--c-icon)]">
                                    <RotateCcw size={17} />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="menu-label block">恢复全部</span>
                                    <span className="menu-desc block truncate">清除身份和世界观筛选</span>
                                </span>
                            </button>
                        </div>
                    </div>
                </BottomSheet>
                </div>,
                portalTarget,
            )}
        </span>
    );
}

function ScopeMenuRow({
    icon,
    label,
    value,
    expanded,
    onClick,
}: {
    icon: ReactNode;
    label: string;
    value: string;
    expanded: boolean;
    onClick: () => void;
}) {
    return (
        <button type="button" className="menu-item w-full text-left" onClick={onClick} aria-expanded={expanded}>
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--c-input)] text-[var(--c-icon)]">
                {icon}
            </span>
            <span className="min-w-0 flex-1">
                <span className="menu-label block">{label}</span>
                <span className="menu-desc block truncate">当前：{value}</span>
            </span>
            <ChevronRight
                size={18}
                className={`shrink-0 text-[var(--c-icon)] transition-transform ${expanded ? "rotate-90" : ""}`}
            />
        </button>
    );
}

function ScopeOption({
    label,
    description,
    image,
    selected,
    onClick,
}: {
    label: string;
    description: string;
    image?: string;
    selected: boolean;
    onClick: () => void;
}) {
    return (
        <button type="button" className="menu-item w-full text-left" onClick={onClick}>
            {image ? (
                <img src={image} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />
            ) : (
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--c-input)] text-[var(--c-icon)]">
                    {label.includes("世界") ? <Globe2 size={17} /> : <UserRound size={17} />}
                </span>
            )}
            <span className="min-w-0 flex-1">
                <span className="menu-label block truncate">{label}</span>
                <span className="menu-desc block truncate">{description}</span>
            </span>
            {selected && <Check size={18} className="shrink-0 text-[var(--c-success)]" />}
        </button>
    );
}
