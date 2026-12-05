export type ForumBoardId = "square" | "food" | "goods" | "activity" | "treehole";

export type ForumBoard = {
    id: ForumBoardId;
    label: string;
    emoji: string;
    description: string;
};

export const FORUM_BOARDS: ForumBoard[] = [
    { id: "square", label: "校园广场", emoji: "💬", description: "日常灌水、吐槽、求助、失物招领" },
    { id: "food", label: "美食探店", emoji: "🍜", description: "食堂、周边小店、外卖和夜宵" },
    { id: "goods", label: "种草拔草", emoji: "🛍️", description: "好物推荐与避雷" },
    { id: "activity", label: "活动组队", emoji: "🏀", description: "社团、球局、自习和演出" },
    { id: "treehole", label: "匿名树洞", emoji: "🌳", description: "匿名吐槽、心事和表白" },
];

export function resolveForumBoard(boardId: string): ForumBoard {
    return FORUM_BOARDS.find(board => board.id === boardId) ?? FORUM_BOARDS[0];
}

export type ForumAuthorType = "character" | "user";

export type ForumComment = {
    id: string;
    authorType: ForumAuthorType;
    authorId: string | null;
    authorName: string;
    content: string;
    createdAt: string;
    /** 用户以路人身份匿名回复时为 true：展示路人马甲，不显示“我/楼主” */
    passerby?: boolean;
    /** 引用的回复（快照，避免原回复改动后显示错乱） */
    replyToId?: string;
    replyToName?: string;
    replyToContent?: string;
    likeCount?: number;
    likedByUser?: boolean;
};

export type ForumPost = {
    id: string;
    worldId: string;
    boardId: ForumBoardId;
    authorType: ForumAuthorType;
    authorId: string | null;
    authorName: string;
    /** 匿名帖显示的马甲名；有值时作者信息不展示 */
    anonymousName?: string;
    title: string;
    content: string;
    tags: string[];
    likeCount: number;
    likedByUser: boolean;
    favoritedByUser?: boolean;
    /** 用户发帖时上传的图片（data URL） */
    images?: string[];
    comments: ForumComment[];
    createdAt: string;
};

export type ForumState = {
    posts: ForumPost[];
    /** worldId -> 最后一次自动补帖的本地日期（YYYY-MM-DD） */
    lastGeneratedDateByWorld: Record<string, string>;
    /** 角色 id -> 论坛昵称；论坛全员匿名，展示和生成都只用昵称 */
    nicknames: Record<string, string>;
};
