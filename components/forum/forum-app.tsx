"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Bookmark, Check, ChevronRight, Compass, CornerUpLeft, Ghost, Globe2, Heart, Home, ImagePlus, MessageCircle, Quote, RefreshCw, Search, Send, SquarePen, Trash2, UserRound, X } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { ConfirmDialog } from "@/components/ui/modal";
import { AvatarCropDialog } from "@/components/ui/avatar-crop-dialog";
import type { UserIdentity } from "@/components/settings/user-identity";
import { loadCharacterWorldGroups } from "@/lib/character-world-storage";
import { loadCharacters } from "@/lib/character-storage";
import { loadChatScope } from "@/lib/chat-scope-storage";
import { ensureForumDailyPosts, generateForumReplies } from "@/lib/forum-engine";
import {
    FORUM_UPDATED_EVENT,
    addForumComment,
    addForumPost,
    deleteForumPosts,
    ensureForumNicknames,
    getForumPostsForWorld,
    loadForumPrefs,
    saveForumPrefs,
    toggleForumCommentLike,
    toggleForumFavorite,
    toggleForumPostLike,
    updateForumPost,
} from "@/lib/forum-storage";
import { loadUserIdentities, resolveUserIdentity, saveUserIdentities } from "@/lib/settings-storage";
import {
    FORUM_BOARDS,
    resolveForumBoard,
    type ForumBoardId,
    type ForumComment,
    type ForumPost,
} from "@/lib/forum-types";

type CampusForumAppProps = {
    onClose: () => void;
};

function createId(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const PASSERBY_ALIASES = ["柠檬", "栗子", "团子", "海盐", "薄荷", "山楂", "月亮", "松鼠", "青柠", "小满"];

/** 路人与马甲：同一世界保持稳定，看起来是同一位匿名路人 */
function createPasserbyName(seed: string): string {
    let hash = 0;
    for (let index = 0; index < seed.length; index += 1) {
        hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
    }
    return `路人·${PASSERBY_ALIASES[hash % PASSERBY_ALIASES.length]}`;
}

function formatForumTime(iso: string): string {
    const time = new Date(iso);
    if (Number.isNaN(time.getTime())) return "";
    const now = new Date();
    const diff = now.getTime() - time.getTime();
    if (diff < 60 * 1000) return "刚刚";
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / (60 * 1000))} 分钟前`;
    const sameDay = time.getFullYear() === now.getFullYear()
        && time.getMonth() === now.getMonth()
        && time.getDate() === now.getDate();
    const clock = `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`;
    if (sameDay) return clock;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const isYesterday = time.getFullYear() === yesterday.getFullYear()
        && time.getMonth() === yesterday.getMonth()
        && time.getDate() === yesterday.getDate();
    if (isYesterday) return `昨天 ${clock}`;
    return `${String(time.getMonth() + 1).padStart(2, "0")}-${String(time.getDate()).padStart(2, "0")} ${clock}`;
}

function avatarTone(handle: string): number {
    let hash = 0;
    for (let index = 0; index < handle.length; index += 1) {
        hash = (hash * 31 + handle.charCodeAt(index)) >>> 0;
    }
    return hash % 5;
}

function extractTags(content: string): string[] {
    const matches = content.match(/#[^\s#，,、]{1,12}/g) ?? [];
    return Array.from(new Set(matches.map(tag => tag.slice(1)))).slice(0, 4);
}

export function CampusForumApp({ onClose }: CampusForumAppProps) {
    const worlds = useMemo(() => loadCharacterWorldGroups(), []);
    const [identities, setIdentities] = useState<UserIdentity[]>(() => loadUserIdentities());
    const [selectedWorldId, setSelectedWorldId] = useState(() => {
        const prefs = loadForumPrefs();
        const scope = loadChatScope();
        const groups = loadCharacterWorldGroups();
        if (prefs.worldId && groups.some(group => group.id === prefs.worldId)) return prefs.worldId;
        if (scope.worldId && groups.some(group => group.id === scope.worldId)) return scope.worldId;
        return groups[0]?.id ?? "";
    });
    const [selectedIdentityId, setSelectedIdentityId] = useState<string | null>(() => {
        const prefs = loadForumPrefs();
        return prefs.identityId;
    });
    const [settingsPicker, setSettingsPicker] = useState<"mask" | "world" | null>(null);
    const [editingName, setEditingName] = useState(false);
    const [nameDraft, setNameDraft] = useState("");
    const [cropSrc, setCropSrc] = useState<string | null>(null);
    const avatarInputRef = useRef<HTMLInputElement>(null);
    const [posts, setPosts] = useState<ForumPost[]>(() => (
        selectedWorldId ? getForumPostsForWorld(selectedWorldId) : []
    ));
    const [selectedPostId, setSelectedPostId] = useState<string | null>(null);
    const [activeBoard, setActiveBoard] = useState<"all" | ForumBoardId>("all");
    const [activeTag, setActiveTag] = useState<string | null>(null);
    const [generating, setGenerating] = useState(false);
    const [generationError, setGenerationError] = useState<string | null>(null);
    const [retryNonce, setRetryNonce] = useState(0);
    const [composerOpen, setComposerOpen] = useState(false);
    const [draftBoard, setDraftBoard] = useState<ForumBoardId>("square");
    const [draftTitle, setDraftTitle] = useState("");
    const [draftContent, setDraftContent] = useState("");
    const [draftAnonymous, setDraftAnonymous] = useState(false);
    const [composeError, setComposeError] = useState("");
    const [commentDraft, setCommentDraft] = useState("");
    const [commentAsPasserby, setCommentAsPasserby] = useState(false);
    const [quoteTarget, setQuoteTarget] = useState<{ id: string; name: string; content: string } | null>(null);
    const commentInputRef = useRef<HTMLInputElement>(null);
    const postImageInputRef = useRef<HTMLInputElement>(null);
    const [messagesReadAt, setMessagesReadAt] = useState<string | null>(() => loadForumPrefs().messagesReadAt);
    const [commentSort, setCommentSort] = useState<"latest" | "hot">("latest");
    const [highlightCommentId, setHighlightCommentId] = useState<string | null>(null);
    const [draftImages, setDraftImages] = useState<string[]>([]);
    const [searchQuery, setSearchQuery] = useState("");
    const [postSort, setPostSort] = useState<"latest" | "hot" | "comments">("latest");
    const [editingPostId, setEditingPostId] = useState<string | null>(null);
    const [confirmDeletePost, setConfirmDeletePost] = useState(false);
    const [profileView, setProfileView] = useState<{ kind: "character"; characterId: string } | { kind: "other" } | null>(null);
    const [characterPickerOpen, setCharacterPickerOpen] = useState(false);
    const [replyLoading, setReplyLoading] = useState(false);
    const [extraReplyLoading, setExtraReplyLoading] = useState(false);
    const [activeSection, setActiveSection] = useState<"home" | "circle" | "messages" | "profile">("home");
    const [refreshing, setRefreshing] = useState(false);
    const [manageMode, setManageMode] = useState(false);
    const [selectedPostIds, setSelectedPostIds] = useState<Set<string>>(new Set());
    const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);

    const [nicknames] = useState<Record<string, string>>(() => (
        ensureForumNicknames(worlds.flatMap(world => world.memberIds))
    ));

    /** 角色头像：用于发帖/回复时展示（名字仍用昵称，保持匿名） */
    const characterAvatars = useMemo(() => {
        const map = new Map<string, string>();
        for (const character of loadCharacters()) {
            const src = (character.avatar || character.chatAvatar || "").trim();
            if (src) map.set(character.id, src);
        }
        return map;
    }, []);

    const characterList = useMemo(() => loadCharacters(), []);
    const characterById = useMemo(
        () => new Map(characterList.map(character => [character.id, character] as const)),
        [characterList],
    );
    /** 切换角色浮层：优先展示当前世界的角色 */
    const pickerCharacters = useMemo(() => {
        const group = worlds.find(world => world.id === selectedWorldId);
        if (!group) return characterList;
        const memberIds = new Set(group.memberIds);
        const list = characterList.filter(character => memberIds.has(character.id));
        return list.length > 0 ? list : characterList;
    }, [worlds, selectedWorldId, characterList]);

    const selectedIdentity = useMemo(
        () => identities.find(identity => identity.id === selectedIdentityId) ?? null,
        [identities, selectedIdentityId],
    );
    /** 未显式选择面具时，默认使用当前绑定的用户身份 */
    const defaultIdentityId = useMemo(() => resolveUserIdentity()?.id ?? null, []);
    const activeIdentity = selectedIdentity
        ?? identities.find(identity => identity.id === defaultIdentityId)
        ?? identities[0]
        ?? null;
    const selectedWorld = worlds.find(world => world.id === selectedWorldId) ?? null;

    /** 切换面具：只影响论坛，不改动聊天筛选 */
    const selectIdentity = (identityId: string | null) => {
        setSelectedIdentityId(identityId);
        saveForumPrefs({ ...loadForumPrefs(), identityId });
        setSettingsPicker(null);
    };

    /** 切换世界：重新加载该世界的帖子 */
    const selectWorld = (worldId: string) => {
        setSelectedWorldId(worldId);
        setRetryNonce(0);
        saveForumPrefs({ ...loadForumPrefs(), worldId });
        setSettingsPicker(null);
    };

    /** 修改当前面具的名字或头像，直接写回用户身份 */
    const updateActiveIdentity = (updates: Partial<UserIdentity>) => {
        if (!activeIdentity) return;
        const next = loadUserIdentities().map(identity => (
            identity.id === activeIdentity.id ? { ...identity, ...updates } : identity
        ));
        saveUserIdentities(next);
        setIdentities(next);
    };

    const startEditName = () => {
        if (!activeIdentity) return;
        setNameDraft(activeIdentity.name || "");
        setEditingName(true);
    };

    const commitName = () => {
        const name = nameDraft.trim();
        if (name && activeIdentity && name !== activeIdentity.name) updateActiveIdentity({ name });
        setEditingName(false);
    };

    const pickAvatar = (file: File | null | undefined) => {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => setCropSrc(reader.result as string);
        reader.readAsDataURL(file);
    };

    /** 论坛全员匿名：只展示昵称，不展示真实姓名和头像 */
    const resolveHandle = (authorType: "character" | "user", authorId: string | null, anonymousName?: string): string => {
        if (anonymousName) return anonymousName;
        if (authorType === "user") return "我";
        return (authorId ? nicknames[authorId] : "") || "匿名同学";
    };

    const refreshPosts = useCallback(() => {
        setPosts(selectedWorldId ? getForumPostsForWorld(selectedWorldId) : []);
    }, [selectedWorldId]);

    useEffect(() => {
        setActiveBoard("all");
        setActiveTag(null);
        setSearchQuery("");
        setSelectedPostId(null);
        setGenerationError(null);
        setManageMode(false);
        setSelectedPostIds(new Set());
        refreshPosts();
    }, [refreshPosts]);

    useEffect(() => {
        const handleUpdated = () => refreshPosts();
        window.addEventListener(FORUM_UPDATED_EVENT, handleUpdated);
        return () => window.removeEventListener(FORUM_UPDATED_EVENT, handleUpdated);
    }, [refreshPosts]);

    /** 切换帖子时，回复身份恢复为默认（本人/楼主） */
    useEffect(() => {
        setCommentAsPasserby(false);
        setQuoteTarget(null);
    }, [selectedPostId]);

    useEffect(() => {
        if (!selectedWorldId) return;
        let cancelled = false;
        setGenerating(true);
        setGenerationError(null);
        ensureForumDailyPosts(selectedWorldId, { force: retryNonce > 0 })
            .then(result => {
                if (cancelled) return;
                if (result.status === "error") setGenerationError(result.error);
            })
            .catch(error => {
                if (!cancelled) setGenerationError(error instanceof Error ? error.message : "论坛刷新失败");
            })
            .finally(() => {
                if (!cancelled) setGenerating(false);
            });
        return () => {
            cancelled = true;
        };
    }, [selectedWorldId, retryNonce]);

    const hotTags = useMemo(() => {
        const counts = new Map<string, number>();
        for (const post of posts) {
            for (const tag of post.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
        return [...counts.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 6)
            .map(([tag]) => tag);
    }, [posts]);

    const visiblePosts = useMemo(() => {
        const query = searchQuery.trim().toLowerCase();
        const list = posts.filter(post => {
            if (activeBoard !== "all" && post.boardId !== activeBoard) return false;
            if (activeTag && !post.tags.includes(activeTag)) return false;
            if (query) {
                const haystack = `${post.title} ${post.content} ${post.tags.join(" ")}`.toLowerCase();
                if (!haystack.includes(query)) return false;
            }
            return true;
        });
        if (postSort === "hot") {
            list.sort((a, b) => b.likeCount - a.likeCount || b.createdAt.localeCompare(a.createdAt));
        } else if (postSort === "comments") {
            list.sort((a, b) => b.comments.length - a.comments.length || b.createdAt.localeCompare(a.createdAt));
        } else {
            list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        }
        return list;
    }, [posts, activeBoard, activeTag, searchQuery, postSort]);

    const selectedPost = selectedPostId ? posts.find(post => post.id === selectedPostId) ?? null : null;
    const selectedPostHandle = selectedPost
        ? resolveHandle(selectedPost.authorType, selectedPost.authorId, selectedPost.anonymousName)
        : "";

    const myPosts = useMemo(() => posts.filter(post => post.authorType === "user"), [posts]);
    const favoritePosts = useMemo(() => posts.filter(post => post.favoritedByUser), [posts]);

    /** 按角色归类的帖子（匿名帖也归到角色名下） */
    const postsByCharacter = useMemo(() => {
        const map = new Map<string, ForumPost[]>();
        for (const post of posts) {
            if (post.authorType !== "character" || !post.authorId) continue;
            if (!characterById.has(post.authorId)) continue;
            const list = map.get(post.authorId) ?? [];
            list.push(post);
            map.set(post.authorId, list);
        }
        return map;
    }, [posts, characterById]);

    /** 其他：既不是 user 也不是已知角色（如生成失败的 NPC）的帖子 */
    const otherPosts = useMemo(() => posts.filter(post => {
        if (post.authorType === "user") return false;
        if (!post.authorId) return true;
        return !characterById.has(post.authorId);
    }), [posts, characterById]);

    const profileCharacter = profileView?.kind === "character"
        ? characterById.get(profileView.characterId) ?? null
        : null;
    const profilePosts = profileView?.kind === "character"
        ? postsByCharacter.get(profileView.characterId) ?? []
        : profileView?.kind === "other"
            ? otherPosts
            : [];
    const profileName = profileView?.kind === "character"
        ? (nicknames[profileView.characterId] || profileCharacter?.name || "角色")
        : "其他";
    const profileAvatar = profileCharacter
        ? (profileCharacter.avatar || profileCharacter.chatAvatar || "").trim()
        : "";
    const profileStats = {
        posts: profilePosts.length,
        likes: profilePosts.reduce((total, post) => total + post.likeCount, 0),
        comments: profilePosts.reduce((total, post) => total + post.comments.length, 0),
    };

    /** 点击头像进入对应主页：user -> 我的主页，已知角色 -> 角色主页，其余 -> 其他 */
    const openProfileForAuthor = (authorType: "character" | "user", authorId: string | null) => {
        if (authorType === "user") {
            setSelectedPostId(null);
            setProfileView(null);
            setActiveSection("profile");
            return;
        }
        setSelectedPostId(null);
        if (authorId && characterById.has(authorId)) {
            setProfileView({ kind: "character", characterId: authorId });
        } else {
            setProfileView({ kind: "other" });
        }
    };

    /** 消息页：别人对我帖子/评论的新回复 */
    const messageItems = useMemo(() => {
        type ForumMessage = {
            id: string;
            postId: string;
            who: string;
            whoId: string | null;
            text: string;
            postTitle: string;
            createdAt: string;
            kind: "post" | "comment";
        };
        const items: ForumMessage[] = [];
        for (const post of posts) {
            const myPost = post.authorType === "user";
            const myCommentIndexes = post.comments
                .map((comment, index) => (comment.authorType === "user" ? index : -1))
                .filter(index => index >= 0);
            post.comments.forEach((comment, index) => {
                if (comment.authorType === "user") return;
                const repliesToPost = myPost;
                const repliesToComment = myCommentIndexes.some(myIndex => myIndex < index);
                if (!repliesToPost && !repliesToComment) return;
                items.push({
                    id: `${post.id}_${comment.id}`,
                    postId: post.id,
                    who: resolveHandle(comment.authorType, comment.authorId),
                    whoId: comment.authorId,
                    text: comment.content,
                    postTitle: post.title,
                    createdAt: comment.createdAt,
                    kind: repliesToPost ? "post" : "comment",
                });
            });
        }
        return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 60);
    }, [posts, nicknames]);

    /** 未读消息：比上次已读时间更新的回复 */
    const unreadMessageIds = useMemo(() => {
        if (!messagesReadAt) return new Set(messageItems.map(item => item.id));
        return new Set(messageItems.filter(item => item.createdAt > messagesReadAt).map(item => item.id));
    }, [messageItems, messagesReadAt]);

    const sortedComments = useMemo(() => {
        if (!selectedPost) return [];
        const list = [...selectedPost.comments];
        if (commentSort === "hot") {
            list.sort((a, b) => (b.likeCount ?? 0) - (a.likeCount ?? 0) || b.createdAt.localeCompare(a.createdAt));
        } else {
            list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        }
        return list;
    }, [selectedPost, commentSort]);

    const markMessagesRead = () => {
        const now = new Date().toISOString();
        setMessagesReadAt(now);
        saveForumPrefs({ ...loadForumPrefs(), messagesReadAt: now });
    };

    const jumpToReply = (comment: ForumComment) => {
        if (!comment.replyToId) return;
        const target = document.getElementById(`forum-comment-${comment.replyToId}`);
        if (!target) return;
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        setHighlightCommentId(comment.replyToId);
        window.setTimeout(() => {
            setHighlightCommentId(current => current === comment.replyToId ? null : current);
        }, 1600);
    };

    const handleCommentLike = (commentId: string) => {
        if (!selectedPost) return;
        toggleForumCommentLike(selectedPost.id, commentId);
    };

    const renderAvatar = (handle: string, isUser: boolean, authorId?: string | null) => {
        const avatarSrc = !isUser && authorId ? characterAvatars.get(authorId) : "";
        return (
            <span className={`forum-avatar ${isUser ? "forum-avatar-user" : "forum-avatar-nick"} forum-avatar-tone-${avatarTone(handle)}`}>
                {avatarSrc
                    ? <img className="forum-avatar-img" src={avatarSrc} alt="" draggable={false} />
                    : handle.slice(0, 1)}
            </span>
        );
    };

    const handleToggleLike = (postId: string) => {
        toggleForumPostLike(postId);
    };

    /** 手动刷新：强制造一批新帖（同标题/正文会自动去重） */
    const handleRefresh = async () => {
        if (!selectedWorldId || refreshing || generating) return;
        setRefreshing(true);
        setGenerationError(null);
        try {
            const result = await ensureForumDailyPosts(selectedWorldId, { force: true, count: 3 });
            if (result.status === "error") setGenerationError(result.error);
        } catch (error) {
            setGenerationError(error instanceof Error ? error.message : "论坛刷新失败");
        } finally {
            setRefreshing(false);
        }
    };

    const togglePostSelection = (postId: string) => {
        setSelectedPostIds(prev => {
            const next = new Set(prev);
            if (next.has(postId)) next.delete(postId);
            else next.add(postId);
            return next;
        });
    };

    const allVisibleSelected = visiblePosts.length > 0 && visiblePosts.every(post => selectedPostIds.has(post.id));

    const toggleSelectAll = () => {
        setSelectedPostIds(prev => {
            const next = new Set(prev);
            if (visiblePosts.every(post => next.has(post.id))) {
                for (const post of visiblePosts) next.delete(post.id);
            } else {
                for (const post of visiblePosts) next.add(post.id);
            }
            return next;
        });
    };

    const exitManageMode = () => {
        setManageMode(false);
        setSelectedPostIds(new Set());
    };

    const handleBatchDelete = () => {
        deleteForumPosts([...selectedPostIds]);
        setConfirmBatchDelete(false);
        exitManageMode();
    };

    // ── 长按帖子卡片进入管理 ──
    const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pressOrigin = useRef<{ x: number; y: number } | null>(null);
    const suppressClickRef = useRef(false);

    const clearLongPress = useCallback(() => {
        if (longPressTimer.current) {
            clearTimeout(longPressTimer.current);
            longPressTimer.current = null;
        }
        pressOrigin.current = null;
    }, []);

    useEffect(() => clearLongPress, [clearLongPress]);

    const handleCardPointerDown = (event: ReactPointerEvent<HTMLDivElement>, postId: string) => {
        if (manageMode) return;
        // 点赞/评论等按钮上的按压不触发长按
        if ((event.target as HTMLElement).closest("button")) return;
        if (event.pointerType === "mouse" && event.button !== 0) return;
        clearLongPress();
        suppressClickRef.current = false;
        pressOrigin.current = { x: event.clientX, y: event.clientY };
        longPressTimer.current = setTimeout(() => {
            longPressTimer.current = null;
            suppressClickRef.current = true;
            setManageMode(true);
            setSelectedPostIds(prev => new Set(prev).add(postId));
            if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(10);
        }, 450);
    };

    const handleCardPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!pressOrigin.current) return;
        const dx = event.clientX - pressOrigin.current.x;
        const dy = event.clientY - pressOrigin.current.y;
        // 移动超过 8px 视为滚动，取消长按
        if (dx * dx + dy * dy > 64) clearLongPress();
    };

    const openComposer = () => {
        setEditingPostId(null);
        setDraftBoard("square");
        setDraftTitle("");
        setDraftContent("");
        setDraftAnonymous(false);
        setDraftImages([]);
        setComposeError("");
        setComposerOpen(true);
    };

    const openEditComposer = (post: ForumPost) => {
        setEditingPostId(post.id);
        setDraftBoard(post.boardId);
        setDraftTitle(post.title);
        setDraftContent(post.content);
        setDraftAnonymous(Boolean(post.anonymousName));
        setDraftImages(post.images ?? []);
        setComposeError("");
        setComposerOpen(true);
    };

    const handleSubmitPost = () => {
        const title = draftTitle.trim();
        const content = draftContent.trim();
        if (!title || !content) {
            setComposeError("标题和正文都要填写");
            return;
        }
        if (!selectedWorldId) return;
        if (editingPostId) {
            updateForumPost(editingPostId, post => {
                post.boardId = draftBoard;
                post.title = title.slice(0, 60);
                post.content = content.slice(0, 1200);
                post.anonymousName = draftAnonymous ? "匿名同学" : undefined;
                post.tags = extractTags(content);
                post.images = draftImages.length > 0 ? draftImages : undefined;
            });
            setComposerOpen(false);
            setEditingPostId(null);
            return;
        }
        const post: ForumPost = {
            id: createId("forum_post"),
            worldId: selectedWorldId,
            boardId: draftBoard,
            authorType: "user",
            authorId: null,
            authorName: "我",
            anonymousName: draftAnonymous ? "匿名同学" : undefined,
            title: title.slice(0, 60),
            content: content.slice(0, 1200),
            tags: extractTags(content),
            likeCount: 0,
            likedByUser: false,
            images: draftImages.length > 0 ? draftImages : undefined,
            comments: [],
            createdAt: new Date().toISOString(),
        };
        addForumPost(post);
        setComposerOpen(false);
        setSelectedPostId(post.id);
        setReplyLoading(true);
        generateForumReplies(post, "post")
            .then(comments => {
                for (const comment of comments) addForumComment(post.id, comment);
            })
            .finally(() => setReplyLoading(false));
    };

    /** 发帖配图：最多 4 张 */
    const addPostImages = (files: FileList | null | undefined) => {
        if (!files || files.length === 0) return;
        const remaining = Math.max(0, 4 - draftImages.length);
        const picked = Array.from(files).slice(0, remaining);
        if (picked.length === 0) return;
        Promise.all(picked.map(file => new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as string);
            reader.onerror = reject;
            reader.readAsDataURL(file);
        })))
            .then(urls => setDraftImages(prev => [...prev, ...urls].slice(0, 4)))
            .catch(() => {});
    };

    const removeDraftImage = (index: number) => {
        setDraftImages(prev => prev.filter((_, itemIndex) => itemIndex !== index));
    };

    const handleSubmitComment = () => {
        if (!selectedPost || !commentDraft.trim()) return;
        const content = commentDraft.trim().slice(0, 300);
        const passerby = commentAsPasserby;
        const comment: ForumComment = {
            id: createId("forum_comment"),
            authorType: "user",
            authorId: null,
            authorName: passerby ? createPasserbyName(selectedPost.worldId) : "我",
            passerby: passerby || undefined,
            replyToId: quoteTarget?.id,
            replyToName: quoteTarget?.name,
            replyToContent: quoteTarget?.content,
            content,
            createdAt: new Date().toISOString(),
        };
        addForumComment(selectedPost.id, comment);
        setCommentDraft("");
        setQuoteTarget(null);
        const updatedPost = getForumPostsForWorld(selectedPost.worldId).find(post => post.id === selectedPost.id) ?? selectedPost;
        setReplyLoading(true);
        generateForumReplies(updatedPost, "comment", content, passerby)
            .then(comments => {
                for (const reply of comments) addForumComment(selectedPost.id, reply);
            })
            .finally(() => setReplyLoading(false));
    };

    /** 继续生成一批回复（8~12 条） */
    const handleGenerateMoreReplies = async () => {
        if (!selectedPost || replyLoading || extraReplyLoading) return;
        setExtraReplyLoading(true);
        try {
            const comments = await generateForumReplies(selectedPost, "post");
            for (const comment of comments) addForumComment(selectedPost.id, comment);
        } finally {
            setExtraReplyLoading(false);
        }
    };

    const sectionTitle = activeSection === "circle" ? "圈子"
        : activeSection === "messages" ? "消息"
            : activeSection === "profile" ? "主页"
                : "校园论坛";
    const headerTitle = selectedPost ? "帖子详情" : profileView ? profileName : sectionTitle;

    return (
        <div className="forum-app-root">
            <PageShell
                className="forum-shell"
                title={headerTitle}
                onBack={selectedPost
                    ? () => setSelectedPostId(null)
                    : profileView
                        ? () => setProfileView(null)
                        : onClose}
                rightAction={profileView ? undefined : selectedPost ? (
                    selectedPost.authorType === "user" ? (
                        <div className="forum-header-actions">
                            <button
                                className="page-back-btn"
                                type="button"
                                onClick={() => openEditComposer(selectedPost)}
                                aria-label="编辑帖子"
                            >
                                <SquarePen size={19} strokeWidth={1.8} />
                            </button>
                            <button
                                className="page-back-btn"
                                type="button"
                                onClick={() => setConfirmDeletePost(true)}
                                aria-label="删除帖子"
                            >
                                <Trash2 size={19} strokeWidth={1.8} />
                            </button>
                        </div>
                    ) : (
                        <div className="forum-header-actions">
                            <button
                                className="page-back-btn"
                                type="button"
                                onClick={() => setConfirmDeletePost(true)}
                                aria-label="删除帖子"
                            >
                                <Trash2 size={19} strokeWidth={1.8} />
                            </button>
                        </div>
                    )
                ) : (
                    <div className="forum-header-actions">
                        <button
                            className="page-back-btn"
                            type="button"
                            onClick={handleRefresh}
                            disabled={refreshing || generating}
                            aria-label="刷新新帖"
                        >
                            <RefreshCw size={19} strokeWidth={1.8} className={refreshing || generating ? "forum-status-spin" : undefined} />
                        </button>
                        <button className="page-back-btn" type="button" onClick={openComposer} aria-label="发帖">
                            <SquarePen size={21} strokeWidth={1.8} />
                        </button>
                    </div>
                )}
                footer={selectedPost ? (
                    <div className="forum-comment-footer">
                        {quoteTarget && (
                            <div className="forum-quote-preview">
                                <Quote size={13} className="forum-quote-preview-icon" />
                                <span className="forum-quote-preview-name">@{quoteTarget.name}</span>
                                <span className="forum-quote-preview-text">{quoteTarget.content}</span>
                                <button
                                    type="button"
                                    className="forum-quote-preview-close"
                                    onClick={() => setQuoteTarget(null)}
                                    aria-label="取消引用"
                                >
                                    <X size={14} />
                                </button>
                            </div>
                        )}
                        <div className="forum-comment-bar">
                            <button
                                type="button"
                                className={`forum-comment-identity${commentAsPasserby ? " is-passerby" : ""}`}
                                onClick={() => setCommentAsPasserby(value => !value)}
                                aria-label={commentAsPasserby ? "当前以路人身份回复，点击切换为本人" : "当前以本人身份回复，点击切换为路人"}
                                title={commentAsPasserby ? "路人身份" : (selectedPost.authorType === "user" ? "楼主身份" : "本人身份")}
                            >
                                {commentAsPasserby
                                    ? <Ghost size={16} strokeWidth={1.9} />
                                    : <UserRound size={16} strokeWidth={1.9} />}
                                <span>{commentAsPasserby ? "路人" : (selectedPost.authorType === "user" ? "楼主" : "我")}</span>
                            </button>
                            <input
                                ref={commentInputRef}
                                className="forum-comment-input"
                                value={commentDraft}
                                onChange={event => setCommentDraft(event.target.value)}
                                onKeyDown={event => {
                                    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                                        event.preventDefault();
                                        handleSubmitComment();
                                    }
                                }}
                                placeholder={quoteTarget ? `回复 @${quoteTarget.name}…` : "说点什么…"}
                                maxLength={300}
                            />
                            <button
                                className="forum-comment-send"
                                type="button"
                                onClick={() => {
                                    if (commentDraft.trim()) handleSubmitComment();
                                    else void handleGenerateMoreReplies();
                                }}
                                disabled={replyLoading || extraReplyLoading}
                                aria-label={commentDraft.trim() ? "发送评论" : "生成回复"}
                            >
                                {extraReplyLoading ? (
                                    <RefreshCw size={17} strokeWidth={2} className="forum-status-spin" />
                                ) : (
                                    <Send size={18} strokeWidth={2} />
                                )}
                            </button>
                        </div>
                    </div>
                ) : profileView ? null : (
                    <nav className="forum-tabbar" aria-label="论坛导航">
                        {([
                            { id: "home", label: "首页", icon: Home },
                            { id: "circle", label: "圈子", icon: Compass },
                        ] as const).map(item => (
                            <button
                                key={item.id}
                                type="button"
                                className={`forum-tabbar-item${activeSection === item.id ? " is-active" : ""}`}
                                onClick={() => {
                                    if (activeSection === "messages") markMessagesRead();
                                    setActiveSection(item.id);
                                }}
                            >
                                <item.icon size={21} strokeWidth={1.8} />
                                <span>{item.label}</span>
                            </button>
                        ))}
                        <button type="button" className="forum-tabbar-compose" onClick={openComposer} aria-label="发帖">
                            <SquarePen size={22} strokeWidth={1.8} />
                        </button>
                        {([
                            { id: "messages", label: "消息", icon: MessageCircle },
                            { id: "profile", label: "主页", icon: UserRound },
                        ] as const).map(item => (
                            <button
                                key={item.id}
                                type="button"
                                className={`forum-tabbar-item${activeSection === item.id ? " is-active" : ""}`}
                                onClick={() => {
                                    if (activeSection === "messages" && item.id !== "messages") markMessagesRead();
                                    setActiveSection(item.id);
                                }}
                            >
                                <item.icon size={21} strokeWidth={1.8} />
                                <span>{item.label}</span>
                                {item.id === "messages" && unreadMessageIds.size > 0 && <i className="forum-tabbar-dot" />}
                            </button>
                        ))}
                    </nav>
                )}
            >
                {selectedPost ? (
                    <div className="forum-detail">
                        <article className="forum-detail-post">
                            <div className="forum-post-meta">
                                <span className="forum-board-tag">
                                    {resolveForumBoard(selectedPost.boardId).emoji} {resolveForumBoard(selectedPost.boardId).label}
                                </span>
                                <span className="forum-post-time">{formatForumTime(selectedPost.createdAt)}</span>
                            </div>
                            <h2 className="forum-detail-title">{selectedPost.title}</h2>
                            <p className="forum-detail-content">{selectedPost.content}</p>
                            {selectedPost.images && selectedPost.images.length > 0 && (
                                <div className="forum-detail-images">
                                    {selectedPost.images.map((src, index) => (
                                        <img key={index} src={src} alt="" />
                                    ))}
                                </div>
                            )}
                            {selectedPost.tags.length > 0 && (
                                <div className="forum-post-tags">
                                    {selectedPost.tags.map(tag => (
                                        <span key={tag} className="forum-tag">#{tag}</span>
                                    ))}
                                </div>
                            )}
                            <div className="forum-post-author">
                                <button
                                    type="button"
                                    className="forum-avatar-btn"
                                    onClick={() => openProfileForAuthor(selectedPost.authorType, selectedPost.authorId)}
                                    aria-label="查看主页"
                                >
                                    {renderAvatar(selectedPostHandle, selectedPost.authorType === "user", selectedPost.authorId)}
                                </button>
                                <span className="forum-author-name">
                                    {selectedPostHandle}
                                </span>
                                <button
                                    className={`forum-like-btn${selectedPost.likedByUser ? " is-liked" : ""}`}
                                    type="button"
                                    onClick={() => handleToggleLike(selectedPost.id)}
                                    aria-label="点赞"
                                >
                                    <Heart size={15} strokeWidth={2} fill={selectedPost.likedByUser ? "currentColor" : "none"} />
                                    <span>{selectedPost.likeCount}</span>
                                </button>
                                <button
                                    className={`forum-like-btn${selectedPost.favoritedByUser ? " is-favorited" : ""}`}
                                    type="button"
                                    onClick={() => toggleForumFavorite(selectedPost.id)}
                                    aria-label={selectedPost.favoritedByUser ? "取消收藏" : "收藏"}
                                >
                                    <Bookmark size={15} strokeWidth={2} fill={selectedPost.favoritedByUser ? "currentColor" : "none"} />
                                </button>
                            </div>
                        </article>

                        <section className="forum-comments">
                            <div className="forum-comments-heading">
                                <MessageCircle size={15} strokeWidth={2} />
                                <span>全部评论 {selectedPost.comments.length}</span>
                                <div className="forum-comment-sort">
                                    <button
                                        type="button"
                                        className={commentSort === "latest" ? "is-active" : ""}
                                        onClick={() => setCommentSort("latest")}
                                    >
                                        最新
                                    </button>
                                    <button
                                        type="button"
                                        className={commentSort === "hot" ? "is-active" : ""}
                                        onClick={() => setCommentSort("hot")}
                                    >
                                        最热
                                    </button>
                                </div>
                            </div>
                            {selectedPost.comments.length === 0 && !replyLoading && (
                                <p className="forum-empty-hint">还没有人评论，来抢沙发吧。</p>
                            )}
                            {sortedComments.map(comment => {
                                const isPasserby = comment.authorType === "user" && comment.passerby === true;
                                const isSelf = comment.authorType === "user" && !isPasserby;
                                const handle = isPasserby
                                    ? (comment.authorName || "路人")
                                    : isSelf && selectedPost.authorType === "user"
                                        ? "楼主"
                                        : resolveHandle(comment.authorType, comment.authorId);
                                return (
                                    <div
                                        key={comment.id}
                                        id={`forum-comment-${comment.id}`}
                                        className={`forum-comment-row${highlightCommentId === comment.id ? " is-highlight" : ""}`}
                                    >
                                        <button
                                            type="button"
                                            className="forum-avatar-btn"
                                            onClick={() => openProfileForAuthor(comment.authorType, comment.authorId)}
                                            aria-label="查看主页"
                                        >
                                            {renderAvatar(handle, isSelf, comment.authorId)}
                                        </button>
                                        <div className="forum-comment-body">
                                            <div className="forum-comment-head">
                                                <span className="forum-author-name">{handle}</span>
                                                <span className="forum-post-time">{formatForumTime(comment.createdAt)}</span>
                                            </div>
                                            {comment.replyToName && (
                                                <button
                                                    type="button"
                                                    className="forum-comment-quote"
                                                    onClick={() => jumpToReply(comment)}
                                                >
                                                    <span className="forum-comment-quote-name">@{comment.replyToName}</span>
                                                    <span className="forum-comment-quote-text">{comment.replyToContent}</span>
                                                </button>
                                            )}
                                            <p className="forum-comment-content">{comment.content}</p>
                                            <div className="forum-comment-actions">
                                                <button
                                                    type="button"
                                                    className={`forum-comment-like-btn${comment.likedByUser ? " is-liked" : ""}`}
                                                    aria-label="点赞这条回复"
                                                    onClick={() => handleCommentLike(comment.id)}
                                                >
                                                    <Heart
                                                        size={13}
                                                        strokeWidth={2}
                                                        fill={comment.likedByUser ? "currentColor" : "none"}
                                                    />
                                                    <span>{comment.likeCount ?? 0}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    className={`forum-comment-quote-btn${quoteTarget?.id === comment.id ? " is-active" : ""}`}
                                                    aria-label="引用这条回复"
                                                    onClick={() => {
                                                        setQuoteTarget({
                                                            id: comment.id,
                                                            name: handle,
                                                            content: comment.content,
                                                        });
                                                        commentInputRef.current?.focus();
                                                    }}
                                                >
                                                    <CornerUpLeft size={14} strokeWidth={2} />
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                            {replyLoading && (
                                <p className="forum-reply-loading">同学们正在赶来评论…</p>
                            )}
                        </section>
                    </div>
                ) : profileView ? (
                    <div className="forum-profile-page">
                        <div className="forum-profile-head">
                            <button
                                type="button"
                                className="forum-profile-avatar-btn"
                                onClick={() => {
                                    if (profileView.kind === "character") setCharacterPickerOpen(true);
                                }}
                                aria-label={profileView.kind === "character" ? "切换角色" : "其他身份"}
                            >
                                {profileView.kind === "character" ? (
                                    profileAvatar ? (
                                        <img className="forum-profile-avatar-img" src={profileAvatar} alt="" />
                                    ) : (
                                        <span className={`forum-avatar forum-avatar-nick forum-avatar-tone-${avatarTone(profileName)}`}>
                                            {profileName.slice(0, 1)}
                                        </span>
                                    )
                                ) : (
                                    <span className="forum-avatar forum-avatar-nick forum-avatar-tone-0">
                                        <Ghost size={22} strokeWidth={1.7} />
                                    </span>
                                )}
                            </button>
                            <div className="forum-profile-info">
                                <div className="forum-profile-name-static">{profileName}</div>
                                <div className="forum-profile-desc">
                                    {profileView.kind === "character"
                                        ? "角色主页 · 点击头像可切换角色"
                                        : "其他身份的帖子"}
                                </div>
                            </div>
                        </div>
                        <div className="forum-profile-stats">
                            <div><strong>{profileStats.posts}</strong><span>发帖</span></div>
                            <div><strong>{profileStats.likes}</strong><span>获赞</span></div>
                            <div><strong>{profileStats.comments}</strong><span>评论</span></div>
                        </div>
                        <div className="forum-profile-title">TA 的帖子</div>
                        {profilePosts.length === 0 ? (
                            <p className="forum-empty-hint">还没有帖子。</p>
                        ) : profilePosts.map(post => (
                            <button
                                key={post.id}
                                type="button"
                                className="forum-profile-post"
                                onClick={() => setSelectedPostId(post.id)}
                            >
                                <span className="forum-profile-post-title">{post.title}</span>
                                <span className="forum-profile-post-meta">
                                    {formatForumTime(post.createdAt)} · {post.likeCount} 赞 · {post.comments.length} 评论
                                </span>
                            </button>
                        ))}
                    </div>
                ) : (
                    <div className="forum-feed">
                        {activeSection === "home" && (
                            <>
                        {hotTags.length > 0 && (
                            <div className="forum-hot-topics">
                                <span className="forum-hot-label">🔥 热门话题</span>
                                <div className="forum-hot-chips">
                                    {hotTags.map(tag => (
                                        <button
                                            key={tag}
                                            type="button"
                                            className={`forum-hot-chip${activeTag === tag ? " is-active" : ""}`}
                                            onClick={() => setActiveTag(current => current === tag ? null : tag)}
                                        >
                                            #{tag}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div className="forum-search-row">
                            <span className="forum-search-box">
                                <Search size={15} strokeWidth={2} />
                                <input
                                    className="forum-search-input"
                                    value={searchQuery}
                                    onChange={event => setSearchQuery(event.target.value)}
                                    placeholder="搜索帖子、正文或标签"
                                    maxLength={40}
                                />
                            </span>
                            <select
                                className="forum-sort-select"
                                value={postSort}
                                onChange={event => setPostSort(event.target.value as "latest" | "hot" | "comments")}
                                aria-label="帖子排序"
                            >
                                <option value="latest">最新</option>
                                <option value="hot">最热</option>
                                <option value="comments">评论多</option>
                            </select>
                        </div>

                        <div className="forum-board-tabs" role="tablist" aria-label="板块">
                            <button
                                type="button"
                                className={`forum-board-tab${activeBoard === "all" ? " is-active" : ""}`}
                                onClick={() => setActiveBoard("all")}
                            >
                                全部
                            </button>
                            {FORUM_BOARDS.map(board => (
                                <button
                                    key={board.id}
                                    type="button"
                                    className={`forum-board-tab${activeBoard === board.id ? " is-active" : ""}`}
                                    onClick={() => setActiveBoard(board.id)}
                                >
                                    {board.emoji} {board.label}
                                </button>
                            ))}
                        </div>

                        {manageMode && (
                            <div className="forum-manage-row">
                                <button type="button" className="forum-manage-btn" onClick={toggleSelectAll}>
                                    {allVisibleSelected ? "取消全选" : "全选"}
                                </button>
                                <button
                                    type="button"
                                    className="forum-manage-btn forum-manage-danger"
                                    disabled={selectedPostIds.size === 0}
                                    onClick={() => setConfirmBatchDelete(true)}
                                >
                                    删除{selectedPostIds.size > 0 ? ` ${selectedPostIds.size}` : ""}
                                </button>
                                <button type="button" className="forum-manage-btn" onClick={exitManageMode}>
                                    完成
                                </button>
                            </div>
                        )}

                        {generating && (
                            <div className="forum-status" role="status">
                                <RefreshCw size={15} className="forum-status-spin" />
                                <span>正在刷新校园论坛…</span>
                            </div>
                        )}

                        {generationError && (
                            <div className="forum-error">
                                <span>{generationError}</span>
                                <button type="button" onClick={() => setRetryNonce(nonce => nonce + 1)}>重试</button>
                            </div>
                        )}

                        {visiblePosts.map(post => {
                            const board = resolveForumBoard(post.boardId);
                            const handle = resolveHandle(post.authorType, post.authorId, post.anonymousName);
                            return (
                                <div
                                    key={post.id}
                                    className={`forum-post-card${manageMode ? " is-manage" : ""}${selectedPostIds.has(post.id) ? " is-selected" : ""}`}
                                    role="button"
                                    tabIndex={0}
                                    onPointerDown={event => handleCardPointerDown(event, post.id)}
                                    onPointerMove={handleCardPointerMove}
                                    onPointerUp={clearLongPress}
                                    onPointerLeave={clearLongPress}
                                    onPointerCancel={clearLongPress}
                                    onClick={() => {
                                        if (suppressClickRef.current) {
                                            suppressClickRef.current = false;
                                            return;
                                        }
                                        if (manageMode) togglePostSelection(post.id);
                                        else setSelectedPostId(post.id);
                                    }}
                                    onKeyDown={event => {
                                        if (event.key === "Enter" || event.key === " ") {
                                            event.preventDefault();
                                            if (manageMode) togglePostSelection(post.id);
                                            else setSelectedPostId(post.id);
                                        }
                                    }}
                                >
                                    <div className="forum-post-meta">
                                        <span className="forum-board-tag">{board.emoji} {board.label}</span>
                                        <span className="forum-post-time">{formatForumTime(post.createdAt)}</span>
                                    </div>
                                    <h3 className="forum-post-title">{post.title}</h3>
                                    <p className="forum-post-excerpt">
                                        {post.content.length > 90 ? `${post.content.slice(0, 90)}…` : post.content}
                                    </p>
                                    {post.images && post.images.length > 0 && (
                                        <div className="forum-post-images">
                                            {post.images.map((src, index) => (
                                                <img key={index} src={src} alt="" loading="lazy" />
                                            ))}
                                        </div>
                                    )}
                                    {post.tags.length > 0 && (
                                        <div className="forum-post-tags">
                                            {post.tags.map(tag => (
                                                <span key={tag} className="forum-tag">#{tag}</span>
                                            ))}
                                        </div>
                                    )}
                                    <div className="forum-post-author">
                                        <button
                                            type="button"
                                            className="forum-avatar-btn"
                                            onClick={event => {
                                                event.stopPropagation();
                                                openProfileForAuthor(post.authorType, post.authorId);
                                            }}
                                            aria-label="查看主页"
                                        >
                                            {renderAvatar(handle, post.authorType === "user", post.authorId)}
                                        </button>
                                        <span className="forum-author-name">{handle}</span>
                                        <span className="forum-post-actions">
                                            <button
                                                type="button"
                                                className={`forum-like-btn${post.likedByUser ? " is-liked" : ""}`}
                                                onClick={event => {
                                                    event.stopPropagation();
                                                    handleToggleLike(post.id);
                                                }}
                                                aria-label="点赞"
                                            >
                                                <Heart size={15} strokeWidth={2} fill={post.likedByUser ? "currentColor" : "none"} />
                                                <span>{post.likeCount}</span>
                                            </button>
                                            <span className="forum-like-btn">
                                                <MessageCircle size={15} strokeWidth={2} />
                                                <span>{post.comments.length}</span>
                                            </span>
                                            <button
                                                type="button"
                                                className={`forum-like-btn${post.favoritedByUser ? " is-favorited" : ""}`}
                                                onClick={event => {
                                                    event.stopPropagation();
                                                    toggleForumFavorite(post.id);
                                                }}
                                                aria-label={post.favoritedByUser ? "取消收藏" : "收藏"}
                                            >
                                                <Bookmark size={15} strokeWidth={2} fill={post.favoritedByUser ? "currentColor" : "none"} />
                                            </button>
                                        </span>
                                    </div>
                                </div>
                            );
                        })}

                        {!generating && !generationError && visiblePosts.length === 0 && (
                            <div className="forum-empty">
                                <p>{activeBoard !== "all" || activeTag ? "这个板块还没有帖子" : "今天的论坛还很安静"}</p>
                                <button type="button" onClick={() => setRetryNonce(nonce => nonce + 1)}>
                                    生成今日帖子
                                </button>
                            </div>
                        )}

                        {worlds.length === 0 && (
                            <div className="forum-empty">
                                <p>还没有任何世界，先在角色应用中创建世界和角色。</p>
                            </div>
                        )}
                            </>
                        )}

                        {activeSection === "circle" && (
                            <div className="forum-circle-grid">
                                {FORUM_BOARDS.map(board => {
                                    const count = posts.filter(post => post.boardId === board.id).length;
                                    return (
                                        <button
                                            key={board.id}
                                            type="button"
                                            className="forum-circle-card"
                                            onClick={() => {
                                                setActiveBoard(board.id);
                                                setActiveTag(null);
                                                setActiveSection("home");
                                            }}
                                        >
                                            <span className="forum-circle-emoji">{board.emoji}</span>
                                            <span className="forum-circle-name">{board.label}</span>
                                            <span className="forum-circle-desc">{board.description}</span>
                                            <span className="forum-circle-count">{count} 帖</span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {activeSection === "messages" && (
                            messageItems.length > 0 ? (
                                <div className="forum-message-list">
                                    {messageItems.map(item => {
                                        const unread = unreadMessageIds.has(item.id);
                                        return (
                                        <button
                                            key={item.id}
                                            type="button"
                                            className={`forum-message-item${unread ? " is-unread" : ""}`}
                                            onClick={() => {
                                                markMessagesRead();
                                                setSelectedPostId(item.postId);
                                            }}
                                        >
                                            {renderAvatar(item.who, false, item.whoId)}
                                            <span className="forum-message-body">
                                                <span className="forum-message-head">
                                                    <span className="forum-author-name">
                                                        {item.who}
                                                        {unread && <i className="forum-message-unread-dot" />}
                                                    </span>
                                                    <span className="forum-post-time">{formatForumTime(item.createdAt)}</span>
                                                </span>
                                                <span className="forum-message-text">{item.text}</span>
                                                <span className="forum-message-ref">
                                                    {item.kind === "post" ? "回复了你的帖子" : "回复了你的评论"} · {item.postTitle}
                                                </span>
                                            </span>
                                        </button>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div className="forum-empty">
                                    <p>还没有人回复你，去发个帖子吧。</p>
                                </div>
                            )
                        )}

                        {activeSection === "profile" && (
                            <div className="forum-profile">
                                <div className="forum-profile-head">
                                    <button
                                        type="button"
                                        className="forum-profile-avatar-btn"
                                        onClick={() => avatarInputRef.current?.click()}
                                        aria-label="上传头像"
                                        disabled={!activeIdentity}
                                    >
                                        {activeIdentity?.avatarUrl ? (
                                            <img className="forum-profile-avatar-img" src={activeIdentity.avatarUrl} alt="" />
                                        ) : (
                                            <span className="forum-avatar forum-avatar-user forum-avatar-tone-0">
                                                {(activeIdentity?.name || "我").slice(0, 1)}
                                            </span>
                                        )}
                                    </button>
                                    <div className="forum-profile-info">
                                        {editingName && activeIdentity ? (
                                            <input
                                                className="forum-profile-name-input"
                                                value={nameDraft}
                                                onChange={event => setNameDraft(event.target.value)}
                                                onBlur={commitName}
                                                onKeyDown={event => {
                                                    if (event.key === "Enter") {
                                                        event.preventDefault();
                                                        commitName();
                                                    } else if (event.key === "Escape") {
                                                        setEditingName(false);
                                                    }
                                                }}
                                                maxLength={20}
                                                autoFocus
                                            />
                                        ) : (
                                            <button
                                                type="button"
                                                className="forum-profile-name-btn"
                                                onClick={startEditName}
                                                disabled={!activeIdentity}
                                            >
                                                {activeIdentity?.name || "我"}
                                            </button>
                                        )}
                                        <div className="forum-profile-desc">在论坛里匿名发帖，其他人只能看到昵称</div>
                                    </div>
                                    <input
                                        ref={avatarInputRef}
                                        type="file"
                                        accept="image/*"
                                        className="forum-hidden-file"
                                        onChange={event => {
                                            pickAvatar(event.target.files?.[0]);
                                            event.target.value = "";
                                        }}
                                    />
                                </div>
                                <div className="forum-profile-stats">
                                    <div><strong>{myPosts.length}</strong><span>发帖</span></div>
                                    <div><strong>{myPosts.reduce((total, post) => total + post.likeCount, 0)}</strong><span>获赞</span></div>
                                    <div><strong>{myPosts.reduce((total, post) => total + post.comments.length, 0)}</strong><span>评论</span></div>
                                </div>

                                <div className="forum-settings">
                                    <div className="forum-settings-title">设置</div>
                                    <button
                                        type="button"
                                        className={`forum-setting-row${settingsPicker === "mask" ? " is-open" : ""}`}
                                        onClick={() => setSettingsPicker(current => current === "mask" ? null : "mask")}
                                        aria-expanded={settingsPicker === "mask"}
                                    >
                                        <UserRound size={17} strokeWidth={1.8} />
                                        <span className="forum-setting-label">面具</span>
                                        <span className="forum-setting-value">{activeIdentity?.name || "默认身份"}</span>
                                        <ChevronRight size={16} className={`forum-setting-chevron${settingsPicker === "mask" ? " is-open" : ""}`} />
                                    </button>
                                    {settingsPicker === "mask" && (
                                        <div className="forum-setting-options">
                                            <button
                                                type="button"
                                                className={`forum-setting-option${!selectedIdentityId ? " is-active" : ""}`}
                                                onClick={() => selectIdentity(null)}
                                            >
                                                <span className="forum-setting-option-avatar forum-setting-option-avatar-fallback">
                                                    <UserRound size={14} />
                                                </span>
                                                <span className="forum-setting-option-name">默认身份</span>
                                                {!selectedIdentityId && <Check size={15} />}
                                            </button>
                                            {identities.map(identity => (
                                                <button
                                                    key={identity.id}
                                                    type="button"
                                                    className={`forum-setting-option${selectedIdentityId === identity.id ? " is-active" : ""}`}
                                                    onClick={() => selectIdentity(identity.id)}
                                                >
                                                    {identity.avatarUrl ? (
                                                        <img className="forum-setting-option-avatar" src={identity.avatarUrl} alt="" />
                                                    ) : (
                                                        <span className="forum-setting-option-avatar forum-setting-option-avatar-fallback">
                                                            <UserRound size={14} />
                                                        </span>
                                                    )}
                                                    <span className="forum-setting-option-name">{identity.name || "未命名身份"}</span>
                                                    {selectedIdentityId === identity.id && <Check size={15} />}
                                                </button>
                                            ))}
                                            {identities.length === 0 && (
                                                <p className="forum-setting-empty">还没有面具，先去设置里创建用户身份。</p>
                                            )}
                                        </div>
                                    )}

                                    <button
                                        type="button"
                                        className={`forum-setting-row${settingsPicker === "world" ? " is-open" : ""}`}
                                        onClick={() => setSettingsPicker(current => current === "world" ? null : "world")}
                                        aria-expanded={settingsPicker === "world"}
                                    >
                                        <Globe2 size={17} strokeWidth={1.8} />
                                        <span className="forum-setting-label">世界</span>
                                        <span className="forum-setting-value">{selectedWorld?.name || "未选择"}</span>
                                        <ChevronRight size={16} className={`forum-setting-chevron${settingsPicker === "world" ? " is-open" : ""}`} />
                                    </button>
                                    {settingsPicker === "world" && (
                                        <div className="forum-setting-options">
                                            {worlds.map(world => (
                                                <button
                                                    key={world.id}
                                                    type="button"
                                                    className={`forum-setting-option${selectedWorldId === world.id ? " is-active" : ""}`}
                                                    onClick={() => selectWorld(world.id)}
                                                >
                                                    <span className="forum-setting-option-avatar forum-setting-option-avatar-fallback">
                                                        <Globe2 size={14} />
                                                    </span>
                                                    <span className="forum-setting-option-name">{world.name || "未命名世界"}</span>
                                                    <span className="forum-setting-option-desc">{world.memberIds.length} 位角色</span>
                                                    {selectedWorldId === world.id && <Check size={15} />}
                                                </button>
                                            ))}
                                            {worlds.length === 0 && (
                                                <p className="forum-setting-empty">还没有世界，先去角色应用创建世界。</p>
                                            )}
                                        </div>
                                    )}
                                </div>

                                <div className="forum-profile-title">我的帖子</div>
                                {myPosts.length === 0 ? (
                                    <p className="forum-empty-hint">还没有发过帖子，点中间的按钮发一条吧。</p>
                                ) : myPosts.map(post => (
                                    <button
                                        key={post.id}
                                        type="button"
                                        className="forum-profile-post"
                                        onClick={() => setSelectedPostId(post.id)}
                                    >
                                        <span className="forum-profile-post-title">{post.title}</span>
                                        <span className="forum-profile-post-meta">{formatForumTime(post.createdAt)} · {post.comments.length} 评论</span>
                                    </button>
                                ))}

                                <div className="forum-profile-title">我的收藏</div>
                                {favoritePosts.length === 0 ? (
                                    <p className="forum-empty-hint">还没有收藏帖子，点帖子右下角的书签收藏。</p>
                                ) : favoritePosts.map(post => (
                                    <button
                                        key={post.id}
                                        type="button"
                                        className="forum-profile-post"
                                        onClick={() => setSelectedPostId(post.id)}
                                    >
                                        <span className="forum-profile-post-title">{post.title}</span>
                                        <span className="forum-profile-post-meta">{formatForumTime(post.createdAt)} · {post.comments.length} 评论</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </PageShell>

            {composerOpen && (
                <div className="forum-composer-layer" onClick={() => setComposerOpen(false)}>
                    <div className="forum-composer-sheet" onClick={event => event.stopPropagation()}>
                        <div className="forum-composer-head">
                            <span>{editingPostId ? "编辑帖子" : "发帖"}</span>
                            <button type="button" onClick={() => setComposerOpen(false)}>取消</button>
                        </div>
                        <div className="forum-composer-boards">
                            {FORUM_BOARDS.map(board => (
                                <button
                                    key={board.id}
                                    type="button"
                                    className={`forum-board-tab${draftBoard === board.id ? " is-active" : ""}`}
                                    onClick={() => setDraftBoard(board.id)}
                                >
                                    {board.emoji} {board.label}
                                </button>
                            ))}
                        </div>
                        <input
                            className="forum-composer-title"
                            value={draftTitle}
                            onChange={event => setDraftTitle(event.target.value)}
                            placeholder="标题"
                            maxLength={60}
                        />
                        <textarea
                            className="forum-composer-content"
                            value={draftContent}
                            onChange={event => setDraftContent(event.target.value)}
                            placeholder="分享点什么… 可以用 #话题 添加标签"
                            maxLength={1200}
                        />
                        <div className="forum-composer-images">
                            {draftImages.map((src, index) => (
                                <span key={index} className="forum-composer-image">
                                    <img src={src} alt="" />
                                    <button
                                        type="button"
                                        className="forum-composer-image-remove"
                                        onClick={() => removeDraftImage(index)}
                                        aria-label="删除图片"
                                    >
                                        <X size={11} />
                                    </button>
                                </span>
                            ))}
                            {draftImages.length < 4 && (
                                <button
                                    type="button"
                                    className="forum-composer-image-add"
                                    onClick={() => postImageInputRef.current?.click()}
                                >
                                    <ImagePlus size={17} />
                                    <span>{draftImages.length}/4</span>
                                </button>
                            )}
                        </div>
                        <input
                            ref={postImageInputRef}
                            type="file"
                            accept="image/*"
                            multiple
                            className="forum-hidden-file"
                            onChange={event => {
                                addPostImages(event.target.files);
                                event.target.value = "";
                            }}
                        />
                        <label className="forum-composer-anonymous">
                            <input
                                type="checkbox"
                                checked={draftAnonymous}
                                onChange={event => setDraftAnonymous(event.target.checked)}
                            />
                            <span>匿名发帖</span>
                        </label>
                        {composeError && <p className="forum-compose-error">{composeError}</p>}
                        <button className="forum-composer-submit" type="button" onClick={handleSubmitPost}>
                            {editingPostId ? "保存" : "发布"}
                        </button>
                    </div>
                </div>
            )}
            {confirmBatchDelete && (
                <ConfirmDialog
                    title="删除帖子"
                    message={`确定删除选中的 ${selectedPostIds.size} 篇帖子吗？删除后无法恢复。`}
                    variant="danger"
                    confirmLabel="删除"
                    onCancel={() => setConfirmBatchDelete(false)}
                    onConfirm={handleBatchDelete}
                />
            )}
            {confirmDeletePost && selectedPost && (
                <ConfirmDialog
                    title="删除帖子"
                    message="确定删除这篇帖子吗？删除后无法恢复。"
                    variant="danger"
                    confirmLabel="删除"
                    onCancel={() => setConfirmDeletePost(false)}
                    onConfirm={() => {
                        deleteForumPosts([selectedPost.id]);
                        setSelectedPostId(null);
                        setConfirmDeletePost(false);
                    }}
                />
            )}
            {characterPickerOpen && (
                <div className="forum-picker-mask" onClick={() => setCharacterPickerOpen(false)}>
                    <div className="forum-picker-sheet" onClick={event => event.stopPropagation()}>
                        <div className="forum-picker-head">
                            <span>切换角色</span>
                            <button
                                type="button"
                                className="forum-picker-close"
                                onClick={() => setCharacterPickerOpen(false)}
                                aria-label="关闭"
                            >
                                <X size={16} />
                            </button>
                        </div>
                        <div className="forum-picker-grid">
                            {pickerCharacters.map(character => {
                                const name = nicknames[character.id] || character.name;
                                const avatar = (character.avatar || character.chatAvatar || "").trim();
                                const count = postsByCharacter.get(character.id)?.length ?? 0;
                                const active = profileView?.kind === "character" && profileView.characterId === character.id;
                                return (
                                    <button
                                        key={character.id}
                                        type="button"
                                        className={`forum-picker-item${active ? " is-active" : ""}`}
                                        onClick={() => {
                                            setProfileView({ kind: "character", characterId: character.id });
                                            setCharacterPickerOpen(false);
                                        }}
                                    >
                                        {avatar ? (
                                            <img className="forum-picker-avatar" src={avatar} alt="" />
                                        ) : (
                                            <span className={`forum-avatar forum-avatar-nick forum-avatar-tone-${avatarTone(name)}`}>
                                                {name.slice(0, 1)}
                                            </span>
                                        )}
                                        <span className="forum-picker-name">{name}</span>
                                        <span className="forum-picker-count">{count} 帖</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}
            {cropSrc && (
                <AvatarCropDialog
                    src={cropSrc}
                    onCancel={() => setCropSrc(null)}
                    onConfirm={dataUrl => {
                        updateActiveIdentity({ avatarUrl: dataUrl });
                        setCropSrc(null);
                    }}
                />
            )}
        </div>
    );
}
