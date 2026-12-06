"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, ImageOff, Trash2, X } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { ConfirmDialog } from "@/components/ui/modal";
import { deleteChatMessage, loadChatMessages, loadChatSessions, type ChatSession } from "@/lib/chat-storage";
import { getChatImageFromIndexedDB } from "@/lib/chat-asset-storage";
import { isMediaStoreRef, loadMediaObjectUrl } from "@/lib/media-cache-storage";
import { loadCharacters } from "@/lib/character-storage";
import { deleteMomentPost, loadMomentPosts, updateMomentPost } from "@/lib/moments-storage";
import type { Character } from "@/lib/character-types";

type ImageSource = "online" | "offline" | "moments";

type ManagedImage = {
    id: string;
    url: string;
    source: ImageSource;
    sessionId?: string;
    messageId?: string;
    postId?: string;
    /** 朋友圈帖子里的具体图片地址（多图时用于精确删除） */
    photoUrl?: string;
    createdAt: string;
    contextLabel: string;
    detailLabel?: string;
};

const FILTERS: Array<{ id: "all" | ImageSource; label: string }> = [
    { id: "all", label: "全部" },
    { id: "online", label: "线上" },
    { id: "offline", label: "线下" },
    { id: "moments", label: "朋友圈" },
];

const SOURCE_LABELS: Record<ImageSource, string> = {
    online: "线上",
    offline: "线下",
    moments: "朋友圈",
};

const SOURCE_BADGE_STYLES: Record<ImageSource, string> = {
    online: "bg-[#246bfd]/85",
    offline: "bg-[#c07355]/90",
    moments: "bg-[#0ea5e9]/85",
};

function resolveSessionLabel(session: ChatSession, characters: Character[]): string {
    if (session.isGroup) return session.groupName?.trim() || "群聊";
    if (session.alias?.trim()) return session.alias.trim();
    return characters.find(item => item.id === session.contactId)?.name || "聊天";
}

/** 汇总线上聊天、线下生成与朋友圈里的全部图片 */
function collectManagedImages(): ManagedImage[] {
    const items: ManagedImage[] = [];
    const characters = loadCharacters();
    const sessions = loadChatSessions();

    for (const session of sessions) {
        const sessionLabel = resolveSessionLabel(session, characters);
        for (const message of loadChatMessages(session.id)) {
            if (message.isRetracted || !message.mediaUrl) continue;
            const isImage = message.mediaType === "image"
                || (message.mediaType === "media_file" && message.mediaData?.fileType === "image");
            if (!isImage) continue;
            if (message.mediaData?.imageGenerationStatus === "pending" || message.mediaData?.imageGenerationStatus === "failed") continue;
            items.push({
                id: `chat:${message.id}`,
                url: message.mediaUrl,
                source: message.mediaData?.offlineImage ? "offline" : "online",
                sessionId: session.id,
                messageId: message.id,
                createdAt: message.createdAt,
                contextLabel: sessionLabel,
                detailLabel: message.mediaData?.label?.trim() || message.mediaData?.fileName,
            });
        }
    }

    for (const post of loadMomentPosts()) {
        const urls = post.photoUrls && post.photoUrls.length > 0
            ? post.photoUrls
            : post.photoUrl ? [post.photoUrl] : [];
        if (urls.length === 0) continue;
        if (post.photoGenerationStatus === "pending" || post.photoGenerationStatus === "failed") continue;
        const author = post.authorType === "user"
            ? "我"
            : characters.find(item => item.id === post.authorId)?.name || "角色";
        urls.forEach((url, index) => {
            items.push({
                id: `moment:${post.id}:${index}`,
                url,
                source: "moments",
                postId: post.id,
                photoUrl: url,
                createdAt: post.createdAt,
                contextLabel: post.content.trim().slice(0, 40) || "朋友圈图片",
                detailLabel: author,
            });
        });
    }

    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function formatDate(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function downloadImage(item: ManagedImage, url: string) {
    const mime = /^data:image\/([\w+.-]+)/.exec(url)?.[1] || "jpg";
    const link = document.createElement("a");
    link.href = url;
    link.download = `chat-image-${item.source}-${item.createdAt.replace(/[:.]/g, "-")}.${mime === "jpeg" ? "jpg" : mime}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
}

/** 图片引用可能是 IndexedDB 资产或媒体缓存，需要先解析成可渲染的地址 */
async function resolveImageSrc(ref: string): Promise<string | null> {
    if (ref.startsWith("asset://")) return getChatImageFromIndexedDB(ref.slice("asset://".length));
    if (ref.startsWith("theme-asset://")) return getChatImageFromIndexedDB(ref.slice("theme-asset://".length));
    if (isMediaStoreRef(ref)) return loadMediaObjectUrl(ref);
    return ref;
}

export function ChatImageManager({ onBack }: { onBack: () => void }) {
    const [items, setItems] = useState<ManagedImage[]>([]);
    const [filter, setFilter] = useState<"all" | ImageSource>("all");
    const [previewId, setPreviewId] = useState<string | null>(null);
    const [pendingDelete, setPendingDelete] = useState<ManagedImage | null>(null);
    const [showCleanupMenu, setShowCleanupMenu] = useState(false);
    const [cleanupPendingDays, setCleanupPendingDays] = useState<number | null>(null);

    const reload = useCallback(() => {
        setItems(collectManagedImages());
    }, []);

    useEffect(() => {
        reload();
    }, [reload]);

    // 把 asset:// / 媒体缓存引用解析成可显示的图片地址
    const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
    useEffect(() => {
        let cancelled = false;
        const objectUrls: string[] = [];
        setResolvedUrls({});
        void (async () => {
            for (const item of items) {
                const objectUrlRef = isMediaStoreRef(item.url);
                const src = await resolveImageSrc(item.url).catch(() => null);
                if (!src) continue;
                if (objectUrlRef) objectUrls.push(src);
                if (cancelled) return;
                setResolvedUrls(prev => ({ ...prev, [item.id]: src }));
            }
        })();
        return () => {
            cancelled = true;
            objectUrls.forEach(url => URL.revokeObjectURL(url));
        };
    }, [items]);

    const filtered = useMemo(
        () => (filter === "all" ? items : items.filter(item => item.source === filter)),
        [items, filter],
    );
    const preview = items.find(item => item.id === previewId) || null;
    const previewSrc = preview ? resolvedUrls[preview.id] : "";

    /** 删除单张图片对应的数据（不负责刷新与事件通知） */
    const applyDelete = (item: ManagedImage) => {
        if (item.source === "moments" && item.postId) {
            const post = loadMomentPosts().find(entry => entry.id === item.postId);
            if (!post) return;
            const allUrls = post.photoUrls && post.photoUrls.length > 0
                ? post.photoUrls
                : post.photoUrl ? [post.photoUrl] : [];
            const remaining = item.photoUrl ? allUrls.filter(url => url !== item.photoUrl) : [];
            const hasText = Boolean(post.content.trim());
            if (remaining.length > 0) {
                // 多图只删除当前这张，其余保留
                updateMomentPost(item.postId, {
                    photoUrls: remaining,
                    photoUrl: remaining[0],
                });
            } else if (hasText) {
                // 帖子还有文字：只清掉图片，保留正文
                updateMomentPost(item.postId, {
                    photoUrl: "",
                    photoUrls: undefined,
                    photoDescription: "",
                    photoGenerationStatus: undefined,
                    photoGenerationPrompt: "",
                });
            } else {
                deleteMomentPost(item.postId);
            }
        } else if (item.messageId) {
            deleteChatMessage(item.messageId);
        }
    };

    const notifyDeleted = (deleted: ManagedImage[]) => {
        if (deleted.some(item => item.source === "moments")) {
            window.dispatchEvent(new CustomEvent("moments-updated"));
        }
        const sessionIds = new Set(deleted.map(item => item.sessionId).filter(Boolean));
        sessionIds.forEach(sessionId => {
            window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId } }));
        });
    };

    const handleDelete = (item: ManagedImage) => {
        applyDelete(item);
        notifyDeleted([item]);
        setPendingDelete(null);
        setPreviewId(current => (current === item.id ? null : current));
        reload();
    };

    const expiredImages = useMemo(() => {
        if (cleanupPendingDays === null) return [];
        const cutoff = Date.now() - cleanupPendingDays * 24 * 60 * 60 * 1000;
        return items.filter(item => {
            const time = Date.parse(item.createdAt);
            return Number.isFinite(time) && time < cutoff;
        });
    }, [cleanupPendingDays, items]);

    const handleCleanup = (days: number) => {
        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        const expired = items.filter(item => {
            const time = Date.parse(item.createdAt);
            return Number.isFinite(time) && time < cutoff;
        });
        expired.forEach(applyDelete);
        setCleanupPendingDays(null);
        if (expired.length > 0) {
            notifyDeleted(expired);
            setPreviewId(current => (current && expired.some(item => item.id === current) ? null : current));
            reload();
        }
    };

    return (
        <PageShell
            title="图片管理"
            onBack={onBack}
            className="absolute inset-0 z-[100]"
            rightAction={(
                <div className="relative">
                    <button
                        type="button"
                        className="page-back-btn"
                        aria-label="批量清理图片"
                        aria-expanded={showCleanupMenu}
                        onClick={() => setShowCleanupMenu(open => !open)}
                    >
                        <Trash2 size={20} strokeWidth={1.5} />
                    </button>
                    {showCleanupMenu && (
                        <div className="moments-cleanup-menu" role="menu">
                            <div className="moments-cleanup-title">清理图片</div>
                            {[1, 7, 15, 30].map(days => (
                                <button
                                    key={days}
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                        setShowCleanupMenu(false);
                                        setCleanupPendingDays(days);
                                    }}
                                >
                                    保留最近 {days} 天
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}
        >
            <div className="flex flex-col flex-1 min-h-0">
                <div className="flex items-center gap-2 px-4 pt-3 pb-2 overflow-x-auto">
                    {FILTERS.map(entry => {
                        const count = entry.id === "all" ? items.length : items.filter(item => item.source === entry.id).length;
                        const active = filter === entry.id;
                        return (
                            <button
                                key={entry.id}
                                type="button"
                                onClick={() => setFilter(entry.id)}
                                className={`shrink-0 rounded-full px-3 py-1.5 ts-12 font-semibold transition-colors ${active ? "bg-[var(--c-text-title)] text-white" : "bg-[var(--c-card)] text-[var(--c-text)]"}`}
                            >
                                {entry.label} {count}
                            </button>
                        );
                    })}
                </div>

                {filtered.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[var(--c-text)] opacity-70">
                        <ImageOff size={30} strokeWidth={1.4} />
                        <span className="ts-13">暂无图片</span>
                    </div>
                ) : (
                    <div
                        className="grid grid-cols-3 gap-1.5 px-4 pb-6 overflow-y-auto"
                        style={{ scrollbarWidth: "none" }}
                    >
                        {filtered.map(item => {
                            const src = resolvedUrls[item.id];
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    className="relative block w-full overflow-hidden rounded-lg bg-[var(--c-input)]"
                                    onClick={() => setPreviewId(item.id)}
                                >
                                    {/* 用百分比 padding 撑出正方形：不依赖图片自身宽高比，
                                        否则横向长图会把整个格子压成一条细缝、看起来像叠在一起 */}
                                    <span aria-hidden className="block w-full" style={{ paddingTop: "100%" }} />
                                    {src ? (
                                        <img src={src} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
                                    ) : (
                                        <span className="absolute inset-0 animate-pulse bg-[var(--c-input)]" />
                                    )}
                                    <span className={`absolute left-1 top-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none text-white ${SOURCE_BADGE_STYLES[item.source]}`}>
                                        {SOURCE_LABELS[item.source]}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>

            {preview && (
                <div
                    className="fixed inset-0 z-[220] flex items-center justify-center bg-black/60 px-[18px] py-6"
                    style={{ WebkitBackdropFilter: "blur(3px)", backdropFilter: "blur(3px)" }}
                    onClick={() => setPreviewId(null)}
                >
                    {/* 半屏浮层：信息与按钮叠在图片上 */}
                    <div
                        className="relative max-w-full overflow-hidden rounded-2xl bg-[#141414] shadow-[0_18px_48px_rgba(0,0,0,0.45)]"
                        onClick={event => event.stopPropagation()}
                    >
                        {previewSrc ? (
                            <img
                                src={previewSrc}
                                alt=""
                                className="block h-auto w-auto object-contain"
                                style={{ maxWidth: "min(86vw, 430px)", maxHeight: "52vh" }}
                            />
                        ) : (
                            <span className="block px-[72px] py-[58px] ts-12 text-white/60">图片加载中…</span>
                        )}

                        <div className="absolute inset-x-0 top-0 z-[2] flex items-start justify-between gap-2 bg-gradient-to-b from-black/70 to-transparent px-3 pb-[22px] pt-[10px]">
                            <div className="flex min-w-0 flex-col gap-0.5">
                                <span className="ts-11 font-semibold text-white">
                                    {SOURCE_LABELS[preview.source]} · {preview.contextLabel}
                                </span>
                                <span className="text-[9.5px] text-white/70">
                                    {[preview.detailLabel, formatDate(preview.createdAt)].filter(Boolean).join(" · ")}
                                </span>
                            </div>
                            <button
                                type="button"
                                className="min-h-0 shrink-0 p-1 text-white/90"
                                aria-label="关闭"
                                onClick={() => setPreviewId(null)}
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <div className="absolute inset-x-0 bottom-0 z-[2] flex items-center justify-center gap-5 bg-gradient-to-t from-black/70 to-transparent px-3.5 pb-3 pt-5">
                            <button
                                type="button"
                                className="flex min-h-0 items-center gap-1 border-0 bg-transparent p-[2px] ts-11 font-semibold text-white/95 disabled:opacity-40"
                                disabled={!previewSrc}
                                onClick={() => previewSrc && downloadImage(preview, previewSrc)}
                            >
                                <Download size={13} />
                                下载
                            </button>
                            <button
                                type="button"
                                className="flex min-h-0 items-center gap-1 border-0 bg-transparent p-[2px] ts-11 font-semibold text-[#ff8078]"
                                onClick={() => setPendingDelete(preview)}
                            >
                                <Trash2 size={13} />
                                删除
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {pendingDelete && (
                <ConfirmDialog
                    title="删除这张图片？"
                    message="删除后无法恢复，聊天记录或朋友圈里的这张图片会一并移除。"
                    confirmLabel="删除"
                    variant="danger"
                    onConfirm={() => handleDelete(pendingDelete)}
                    onCancel={() => setPendingDelete(null)}
                />
            )}

            {cleanupPendingDays !== null && (
                <ConfirmDialog
                    title={`保留最近 ${cleanupPendingDays} 天的图片？`}
                    message={expiredImages.length > 0
                        ? `更早的 ${expiredImages.length} 张图片将被删除，删除后无法恢复。`
                        : "没有更早的图片需要删除。"}
                    confirmLabel="删除"
                    variant="danger"
                    onConfirm={() => handleCleanup(cleanupPendingDays)}
                    onCancel={() => setCleanupPendingDays(null)}
                />
            )}
        </PageShell>
    );
}
