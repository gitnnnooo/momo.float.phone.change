import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import { FORUM_BOARDS, type ForumBoardId, type ForumComment, type ForumPost, type ForumState } from "./forum-types";

const FORUM_STATE_KEY = "ai_phone_forum_state_v1";
const FORUM_PREFS_KEY = "ai_phone_forum_prefs_v1";
export const FORUM_UPDATED_EVENT = "forum-updated";

/** 论坛设置：当前使用的面具（用户身份）与浏览的世界 */
export type ForumPrefs = {
    identityId: string | null;
    worldId: string | null;
    /** 消息页最后一次已读时间（ISO）；比它新的回复算未读 */
    messagesReadAt: string | null;
};

export function loadForumPrefs(): ForumPrefs {
    if (typeof window === "undefined") return { identityId: null, worldId: null, messagesReadAt: null };
    try {
        const raw = kvGet(FORUM_PREFS_KEY);
        const parsed = raw ? JSON.parse(raw) as Partial<ForumPrefs> : null;
        return {
            identityId: typeof parsed?.identityId === "string" ? parsed.identityId : null,
            worldId: typeof parsed?.worldId === "string" ? parsed.worldId : null,
            messagesReadAt: typeof parsed?.messagesReadAt === "string" ? parsed.messagesReadAt : null,
        };
    } catch {
        return { identityId: null, worldId: null, messagesReadAt: null };
    }
}

export function saveForumPrefs(prefs: ForumPrefs): ForumPrefs {
    if (typeof window !== "undefined") {
        kvSet(FORUM_PREFS_KEY, JSON.stringify(prefs));
    }
    return prefs;
}
/** 每个世界最多保留的帖子数量，避免论坛无限增长 */
const MAX_POSTS_PER_WORLD = 80;

/** 校园感昵称：论坛全员匿名，不暴露真实姓名 */
const NICKNAME_PREFIXES = [
    "凌晨两点", "早八", "二食堂", "图书馆", "操场", "南门", "北门", "天台",
    "银杏道", "宿舍楼下", "小卖部", "自习室", "实验楼", "夜跑", "赶due",
    "奶茶店", "选修课", "期末周", "社团", "篮球场", "快递站", "校车",
    "便利店", "湖边", "钟楼", "老教学楼", "樱花道", "新校区", "食堂阿姨",
];
const NICKNAME_SUFFIXES = [
    "的猫", "常客", "钉子户", "观察员", "退役选手", "守门人", "在逃人员",
    "干饭王", "路人甲", "柠檬精", "小透明", "不睡觉", "摸鱼中", "今天也困",
    "退堂鼓手", "课代表", "逃课选手", "捡球人", "保温杯", "夜宵搭子",
    "嘴替", "冲浪选手", "占座侠", "热心同学", "隔壁班", "神秘人", "小号",
    "吃瓜群众",
];

function hashNicknameSeed(seed: string): number {
    let hash = 0;
    for (let index = 0; index < seed.length; index += 1) {
        hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
    }
    return hash;
}

function createNickname(characterId: string, used: Set<string>): string {
    const hash = hashNicknameSeed(characterId);
    const prefix = NICKNAME_PREFIXES[hash % NICKNAME_PREFIXES.length];
    const suffix = NICKNAME_SUFFIXES[Math.floor(hash / NICKNAME_PREFIXES.length) % NICKNAME_SUFFIXES.length];
    const base = `${prefix}${suffix}`;
    let candidate = base;
    let attempt = 2;
    while (used.has(candidate)) {
        candidate = `${base}${attempt}`;
        attempt += 1;
    }
    return candidate;
}

/** 为角色补齐稳定的论坛昵称；已有昵称保持不变 */
export function ensureForumNicknames(characterIds: string[]): Record<string, string> {
    if (typeof window === "undefined") return {};
    const state = loadForumState();
    const used = new Set(Object.values(state.nicknames));
    let changed = false;
    for (const characterId of characterIds) {
        if (!characterId || state.nicknames[characterId]) continue;
        const nickname = createNickname(characterId, used);
        used.add(nickname);
        state.nicknames[characterId] = nickname;
        changed = true;
    }
    if (changed) saveForumState(state);
    return { ...state.nicknames };
}

registerKvMigration(FORUM_STATE_KEY);

function cleanText(value: unknown, maxLength: number): string {
    return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, maxLength);
}

function normalizeTags(value: unknown): string[] {
    const list = Array.isArray(value) ? value : [];
    return Array.from(new Set(list
        .map(tag => cleanText(tag, 20).replace(/^#/, ""))
        .filter(tag => tag.length > 0)))
        .slice(0, 6);
}

function normalizeBoardId(value: unknown): ForumBoardId {
    return FORUM_BOARDS.some(board => board.id === value) ? value as ForumBoardId : "square";
}

function normalizeComment(value: unknown): ForumComment | null {
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    const id = cleanText(record.id, 120);
    const content = cleanText(record.content, 500);
    if (!id || !content) return null;
    const authorType = record.authorType === "user" ? "user" : "character";
    return {
        id,
        authorType,
        authorId: typeof record.authorId === "string" ? record.authorId : null,
        authorName: cleanText(record.authorName, 60) || (authorType === "user" ? "我" : "匿名同学"),
        content,
        createdAt: cleanText(record.createdAt, 40) || new Date().toISOString(),
        passerby: authorType === "user" && record.passerby === true ? true : undefined,
        replyToId: typeof record.replyToId === "string" ? record.replyToId : undefined,
        replyToName: cleanText(record.replyToName, 60) || undefined,
        replyToContent: cleanText(record.replyToContent, 120) || undefined,
        likeCount: Math.max(0, Math.min(9999, Number(record.likeCount) || 0)),
        likedByUser: record.likedByUser === true,
    };
}

function normalizePost(value: unknown): ForumPost | null {
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    const id = cleanText(record.id, 120);
    const worldId = cleanText(record.worldId, 120);
    const title = cleanText(record.title, 120);
    const content = cleanText(record.content, 2000);
    if (!id || !worldId || !title || !content) return null;
    const authorType = record.authorType === "user" ? "user" : "character";
    const comments = Array.isArray(record.comments)
        ? record.comments.map(normalizeComment).filter((comment): comment is ForumComment => Boolean(comment))
        : [];
    const images = Array.isArray(record.images)
        ? record.images.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 4)
        : [];
    return {
        id,
        worldId,
        boardId: normalizeBoardId(record.boardId),
        authorType,
        authorId: typeof record.authorId === "string" ? record.authorId : null,
        authorName: cleanText(record.authorName, 60) || (authorType === "user" ? "我" : "匿名同学"),
        anonymousName: cleanText(record.anonymousName, 40) || undefined,
        title,
        content,
        tags: normalizeTags(record.tags),
        likeCount: Math.max(0, Math.min(9999, Number(record.likeCount) || 0)),
        likedByUser: record.likedByUser === true,
        favoritedByUser: record.favoritedByUser === true,
        images: images.length > 0 ? images : undefined,
        comments,
        createdAt: cleanText(record.createdAt, 40) || new Date().toISOString(),
    };
}

function normalizeState(value: unknown): ForumState {
    const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const posts = Array.isArray(record.posts)
        ? record.posts.map(normalizePost).filter((post): post is ForumPost => Boolean(post))
        : [];
    const rawDates = record.lastGeneratedDateByWorld && typeof record.lastGeneratedDateByWorld === "object"
        ? record.lastGeneratedDateByWorld as Record<string, unknown>
        : {};
    const lastGeneratedDateByWorld: Record<string, string> = {};
    for (const [worldId, date] of Object.entries(rawDates)) {
        const cleanId = cleanText(worldId, 120);
        const cleanDate = cleanText(date, 20);
        if (cleanId && cleanDate) lastGeneratedDateByWorld[cleanId] = cleanDate;
    }
    const rawNicknames = record.nicknames && typeof record.nicknames === "object"
        ? record.nicknames as Record<string, unknown>
        : {};
    const nicknames: Record<string, string> = {};
    for (const [characterId, nickname] of Object.entries(rawNicknames)) {
        const cleanId = cleanText(characterId, 120);
        const cleanNickname = cleanText(nickname, 20);
        if (cleanId && cleanNickname) nicknames[cleanId] = cleanNickname;
    }
    posts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { posts: trimPosts(posts), lastGeneratedDateByWorld, nicknames };
}

function trimPosts(posts: ForumPost[]): ForumPost[] {
    const counts = new Map<string, number>();
    return posts.filter(post => {
        const count = counts.get(post.worldId) ?? 0;
        if (count >= MAX_POSTS_PER_WORLD) return false;
        counts.set(post.worldId, count + 1);
        return true;
    });
}

export function loadForumState(): ForumState {
    if (typeof window === "undefined") return { posts: [], lastGeneratedDateByWorld: {}, nicknames: {} };
    try {
        const raw = kvGet(FORUM_STATE_KEY);
        return normalizeState(raw ? JSON.parse(raw) : null);
    } catch {
        return { posts: [], lastGeneratedDateByWorld: {}, nicknames: {} };
    }
}

export function saveForumState(state: ForumState): void {
    if (typeof window === "undefined") return;
    kvSet(FORUM_STATE_KEY, JSON.stringify(state));
}

export function dispatchForumUpdated(): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(FORUM_UPDATED_EVENT));
}

export function getForumPostsForWorld(worldId: string): ForumPost[] {
    return loadForumState().posts.filter(post => post.worldId === worldId);
}

export function addForumPosts(worldId: string, posts: ForumPost[]): void {
    if (posts.length === 0) return;
    const state = loadForumState();
    state.posts = trimPosts([...posts, ...state.posts].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
    saveForumState(state);
    dispatchForumUpdated();
}

export function addForumPost(post: ForumPost): void {
    addForumPosts(post.worldId, [post]);
}

/** 批量删除帖子，返回实际删除数量 */
export function deleteForumPosts(postIds: string[]): number {
    const ids = new Set(postIds);
    if (ids.size === 0) return 0;
    const state = loadForumState();
    const next = state.posts.filter(post => !ids.has(post.id));
    const removed = state.posts.length - next.length;
    if (removed === 0) return 0;
    state.posts = next;
    saveForumState(state);
    dispatchForumUpdated();
    return removed;
}

export function updateForumPost(postId: string, updater: (post: ForumPost) => void): ForumPost | null {
    const state = loadForumState();
    const post = state.posts.find(item => item.id === postId);
    if (!post) return null;
    updater(post);
    saveForumState(state);
    dispatchForumUpdated();
    return post;
}

export function toggleForumPostLike(postId: string): void {
    updateForumPost(postId, post => {
        post.likedByUser = !post.likedByUser;
        post.likeCount = Math.max(0, post.likeCount + (post.likedByUser ? 1 : -1));
    });
}

export function toggleForumFavorite(postId: string): void {
    updateForumPost(postId, post => {
        post.favoritedByUser = !post.favoritedByUser;
    });
}

export function toggleForumCommentLike(postId: string, commentId: string): void {
    updateForumPost(postId, post => {
        const comment = post.comments.find(item => item.id === commentId);
        if (!comment) return;
        const liked = !comment.likedByUser;
        comment.likedByUser = liked;
        comment.likeCount = Math.max(0, (comment.likeCount ?? 0) + (liked ? 1 : -1));
    });
}

export function addForumComment(postId: string, comment: ForumComment): void {
    updateForumPost(postId, post => {
        post.comments = [...post.comments, comment];
    });
}

export function markForumWorldGenerated(worldId: string, date: string): void {
    const state = loadForumState();
    state.lastGeneratedDateByWorld[worldId] = date;
    saveForumState(state);
}

export function getForumLastGeneratedDate(worldId: string): string | null {
    return loadForumState().lastGeneratedDateByWorld[worldId] ?? null;
}
