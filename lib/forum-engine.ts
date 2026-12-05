import { loadCharacters } from "./character-storage";
import { loadCharacterWorldGroups, type CharacterWorldGroup } from "./character-world-storage";
import type { Character } from "./character-types";
import { loadApiConfigs, loadBindingConfig } from "./settings-storage";
import type { ApiConfig } from "./settings-types";
import type { LLMMessage } from "./llm-prompt-assembler";
import { sendLLMRequest } from "./chat-engine";
import { formatIsoDate } from "./calendar-utils";
import { addForumPosts, ensureForumNicknames, getForumLastGeneratedDate, loadForumState, markForumWorldGenerated } from "./forum-storage";
import { FORUM_BOARDS, type ForumBoardId, type ForumComment, type ForumPost } from "./forum-types";

const POSTS_PER_DAY = 6;

export type ForumGenerationResult =
    | { status: "generated"; count: number }
    | { status: "skipped"; reason: string }
    | { status: "error"; error: string };

function resolveForumApiConfig(): ApiConfig | null {
    const configs = loadApiConfigs();
    const binding = loadBindingConfig();
    if (binding.globalDefaults.apiConfigId) {
        return configs.find(config => config.id === binding.globalDefaults.apiConfigId) ?? null;
    }
    return configs[0] ?? null;
}

function compact(value: string | undefined | null, maxLength: number): string {
    return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function getWorldGroup(worldId: string): CharacterWorldGroup | null {
    return loadCharacterWorldGroups().find(group => group.id === worldId) ?? null;
}

function getWorldCharacters(worldId: string): Character[] {
    const group = getWorldGroup(worldId);
    if (!group) return [];
    const memberIds = new Set(group.memberIds);
    return loadCharacters().filter(character => memberIds.has(character.id));
}

function buildCharacterLine(character: Character, nickname: string, nameMap: Map<string, string>): string {
    const persona = anonymizeForumNames(compact(character.personality || character.briefPersona || character.persona, 160), nameMap);
    return `- 昵称「${nickname}」${persona ? `：${persona}` : ""}`;
}

/** 真实姓名 -> 论坛昵称；论坛全员匿名，生成和展示都不能出现真名 */
function buildNameToNicknameMap(characters: Character[], nicknames: Record<string, string>): Map<string, string> {
    return new Map(characters
        .map(character => [character.name.trim(), nicknames[character.id] || ""] as const)
        .filter(([name, nickname]) => name.length >= 2 && Boolean(nickname)));
}

function anonymizeForumNames(text: string, nameMap: Map<string, string>): string {
    if (!text || nameMap.size === 0) return text;
    let result = text;
    // 长名字优先替换，避免短名字先替换后破坏长名字
    const entries = [...nameMap.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [name, nickname] of entries) {
        if (name && result.includes(name)) result = result.split(name).join(nickname);
    }
    return result;
}

function buildBoardLines(): string {
    return FORUM_BOARDS.map(board => `- ${board.label}（${board.id}）：${board.description}`).join("\n");
}

function buildDailyPrompt(group: CharacterWorldGroup, characters: Character[], nicknames: Record<string, string>, nameMap: Map<string, string>, count: number): string {
    const worldDescription = compact(group.description, 400);
    return [
        "<forum_daily_instruction>",
        `你是「${group.name}」校园论坛的内容生成器，需要生成今天论坛里新出现的 ${count} 条帖子和若干评论。`,
        "",
        `世界：${group.name}`,
        worldDescription ? `世界设定：${worldDescription}` : "",
        "",
        "可用昵称（发帖人和评论人只能从这里选择，必须使用昵称；论坛全员匿名，任何人都不知道对方的真实身份）：",
        ...characters.slice(0, 30).map(character => buildCharacterLine(character, nicknames[character.id], nameMap)),
        "",
        "板块：",
        buildBoardLines(),
        "",
        "要求：",
        "- 帖子要像真实大学生发的：口语化，有具体细节（课程、食堂、社团、地点、价格、时间），不要写成小说、旁白或系统说明。",
        "- 不同帖子尽量使用不同昵称，并覆盖不同板块；至少包含 1 条美食探店、1 条活动组队或种草拔草。",
        "- 每条帖子配 8~12 条评论，评论人必须使用不同昵称，语气符合各自性格，可以接梗、反驳、爆料或附和。",
        "- 论坛全员匿名：所有人发帖、评论都只用昵称，绝不出现真实姓名，也不要自报身份、猜测或点破他人的真实身份。",
        "- 允许匿名发帖；匿名帖仍然填写昵称，只把 [匿名] 写成“是”。",
        "- 标题、正文和评论一律使用简体中文，不要整段使用英文或其他语言；角色人设明确是外国人时也只允许少量口语化外语。",
        "- 不要提及用户、AI、模型或论坛以外的应用。",
        "- 标题不超过 20 字；正文 40~150 字；每条评论 5~40 字。",
        "",
        "输出格式（严格按块输出，不要 JSON、Markdown 或解释）：",
        "#帖子1",
        "[板块]美食探店",
        "[作者]昵称",
        "[匿名]否",
        "[标题]帖子标题",
        "[正文]帖子正文",
        "[标签]食堂,夜宵",
        "[点赞]23",
        "#评论1-1",
        "[作者]昵称",
        "[内容]评论内容",
        "#评论1-2",
        "[作者]昵称",
        "[内容]评论内容",
        "（每条帖子按 #评论序号-序号 递增输出 8~12 条评论）",
        "#帖子2",
        "...",
        "</forum_daily_instruction>",
    ].filter(line => line !== "").join("\n");
}

type FieldBlock = {
    kind: "post" | "comment";
    postIndex: number;
    commentIndex?: number;
    fields: Record<string, string>;
};

function parseFieldBlocks(raw: string): FieldBlock[] {
    const blocks: FieldBlock[] = [];
    let current: FieldBlock | null = null;
    let activeKey = "";
    for (const line of raw.replace(/\r/g, "").split("\n")) {
        const heading = line.trim().match(/^#\s*(帖子|评论)\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*$/);
        if (heading) {
            current = {
                kind: heading[1] === "帖子" ? "post" : "comment",
                postIndex: Number(heading[2]),
                commentIndex: heading[3] ? Number(heading[3]) : undefined,
                fields: {},
            };
            blocks.push(current);
            activeKey = "";
            continue;
        }
        if (!current) continue;
        const field = line.match(/^\s*\[([^\]]+)\]\s*(.*)$/);
        if (field) {
            activeKey = field[1].trim();
            current.fields[activeKey] = field[2].trim();
            continue;
        }
        if (activeKey && line.trim()) {
            current.fields[activeKey] = `${current.fields[activeKey]}\n${line.trim()}`;
        }
    }
    return blocks;
}

function resolveBoard(value: string): ForumBoardId {
    const text = compact(value, 20);
    return FORUM_BOARDS.find(board => board.label === text || board.id === text)?.id ?? "square";
}

function resolveAuthor(value: string, characters: Character[], nicknames: Record<string, string>): Character | null {
    const handle = compact(value, 60).replace(/^[@＠]/, "");
    return characters.find(character => nicknames[character.id] === handle) ?? null;
}

function parseTagList(value: string): string[] {
    return Array.from(new Set(value
        .split(/[,，、\s]+/)
        .map(tag => tag.replace(/^#/, "").trim())
        .filter(tag => tag.length > 0)))
        .slice(0, 5);
}

const ANONYMOUS_ALIASES = ["柠檬", "栗子", "团子", "海盐", "薄荷", "山楂", "月亮", "松鼠", "青柠", "小满"];

function createAnonymousName(seed: string): string {
    let hash = 0;
    for (let index = 0; index < seed.length; index += 1) {
        hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
    }
    return `匿名·${ANONYMOUS_ALIASES[hash % ANONYMOUS_ALIASES.length]}`;
}

function createId(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseDailyPosts(
    raw: string,
    worldId: string,
    characters: Character[],
    nicknames: Record<string, string>,
    nameMap: Map<string, string>,
): ForumPost[] {
    const now = Date.now();
    const blocks = parseFieldBlocks(raw);
    const posts = new Map<number, ForumPost>();
    const order: number[] = [];

    for (const block of blocks) {
        if (block.kind === "post") {
            const author = resolveAuthor(block.fields["作者"] || "", characters, nicknames);
            const content = anonymizeForumNames(compact(block.fields["正文"] || "", 2000), nameMap);
            if (!author || !content) continue;
            const title = anonymizeForumNames(compact(block.fields["标题"] || "", 120), nameMap) || compact(content, 20);
            const anonymous = /^(是|yes|true|1)$/i.test(compact(block.fields["匿名"] || "", 10));
            const likeCount = Math.max(0, Math.min(999, parseInt(block.fields["点赞"] || "0", 10) || 0));
            const post: ForumPost = {
                id: createId("forum_post"),
                worldId,
                boardId: resolveBoard(block.fields["板块"] || ""),
                authorType: "character",
                authorId: author.id,
                authorName: nicknames[author.id] || author.name,
                anonymousName: anonymous ? createAnonymousName(`${author.id}${title}`) : undefined,
                title,
                content,
                tags: parseTagList(block.fields["标签"] || ""),
                likeCount,
                likedByUser: false,
                comments: [],
                createdAt: new Date(now - order.length * 3 * 60 * 1000).toISOString(),
            };
            posts.set(block.postIndex, post);
            order.push(block.postIndex);
            continue;
        }

        const post = posts.get(block.postIndex);
        if (!post) continue;
        const author = resolveAuthor(block.fields["作者"] || "", characters, nicknames);
        const content = anonymizeForumNames(compact(block.fields["内容"] || "", 500), nameMap);
        if (!author || !content) continue;
        post.comments.push({
            id: createId("forum_comment"),
            authorType: "character",
            authorId: author.id,
            authorName: nicknames[author.id] || author.name,
            content,
            createdAt: new Date(now - order.length * 3 * 60 * 1000 + post.comments.length * 45 * 1000).toISOString(),
        });
    }

    return order.map(index => posts.get(index)).filter((post): post is ForumPost => Boolean(post));
}

function dedupePosts(posts: ForumPost[]): ForumPost[] {
    const existing = new Set(loadForumState().posts.map(post => `${post.worldId}|${post.title}|${post.content}`));
    return posts.filter(post => {
        const signature = `${post.worldId}|${post.title}|${post.content}`;
        if (existing.has(signature)) return false;
        existing.add(signature);
        return true;
    });
}

async function generateDailyPosts(worldId: string, countOverride?: number): Promise<ForumGenerationResult> {
    const group = getWorldGroup(worldId);
    if (!group) return { status: "error", error: "找不到对应的世界" };
    const characters = getWorldCharacters(worldId);
    if (characters.length < 2) return { status: "error", error: "当前世界的角色不足，至少需要 2 个角色" };

    const apiConfig = resolveForumApiConfig();
    if (!apiConfig) return { status: "error", error: "未找到可用的 API 配置" };

    const nicknames = ensureForumNicknames(characters.map(character => character.id));
    const nameMap = buildNameToNicknameMap(characters, nicknames);
    const count = Math.max(1, Math.min(countOverride ?? (POSTS_PER_DAY + Math.floor(Math.random() * 2)), 3));
    const prompt = buildDailyPrompt(group, characters, nicknames, nameMap, count);
    try {
        const raw = await sendLLMRequest(
            apiConfig,
            null,
            [{ role: "user", content: prompt }] as LLMMessage[],
            [],
            { characterName: "校园论坛" },
            { skipOutputRegex: true, appId: "forum" },
        );
        const posts = dedupePosts(parseDailyPosts(raw || "", worldId, characters, nicknames, nameMap));
        if (posts.length === 0) return { status: "error", error: "论坛内容生成失败，请稍后重试" };
        addForumPosts(worldId, posts);
        markForumWorldGenerated(worldId, formatIsoDate(new Date()));
        return { status: "generated", count: posts.length };
    } catch (error) {
        return { status: "error", error: error instanceof Error ? error.message : "论坛内容生成失败" };
    }
}

const inflightDailyGenerations = new Map<string, Promise<ForumGenerationResult>>();

/** 每天第一次进入某个世界的论坛时补一批帖子；force 用于手动重试或手动刷新（count 最多 3 篇） */
export function ensureForumDailyPosts(worldId: string, options?: { force?: boolean; count?: number }): Promise<ForumGenerationResult> {
    if (!worldId) return Promise.resolve({ status: "error", error: "缺少世界信息" });
    const today = formatIsoDate(new Date());
    if (!options?.force && getForumLastGeneratedDate(worldId) === today) {
        return Promise.resolve({ status: "skipped", reason: "today-done" });
    }
    const running = inflightDailyGenerations.get(worldId);
    if (running) return running;
    const task = generateDailyPosts(worldId, options?.count).finally(() => inflightDailyGenerations.delete(worldId));
    inflightDailyGenerations.set(worldId, task);
    return task;
}

type CommentKind = "post" | "comment";

function buildCommentPrompt(
    group: CharacterWorldGroup,
    characters: Character[],
    nicknames: Record<string, string>,
    nameMap: Map<string, string>,
    post: ForumPost,
    kind: CommentKind,
    userComment?: string,
    asPasserby?: boolean,
): string {
    const postHandle = post.anonymousName || (post.authorId ? nicknames[post.authorId] : undefined);
    const authorLine = post.authorType === "user"
        ? "楼主是一个匿名用户（不要猜测或点破身份）"
        : `楼主是昵称「${postHandle || "匿名用户"}」`;
    const replierLine = asPasserby
        ? "一位匿名路人回复了帖子"
        : post.authorType === "user"
            ? "楼主回复了帖子"
            : "一位匿名用户回复了帖子";
    const numberedComments = post.comments.map((comment, index) => (
        `- ${index + 1}. ${comment.authorName}：${anonymizeForumNames(comment.content, nameMap)}`
    ));
    const startNumber = post.comments.length + 1;
    return [
        "<forum_comment_instruction>",
        `你正在模拟「${group.name}」校园论坛里其他角色看到帖子后的真实评论。`,
        `板块：${FORUM_BOARDS.find(board => board.id === post.boardId)?.label || "校园广场"}`,
        `帖子标题：${anonymizeForumNames(post.title, nameMap)}`,
        `帖子正文：${anonymizeForumNames(post.content, nameMap)}`,
        post.tags.length > 0 ? `帖子标签：${post.tags.join("、")}` : "",
        authorLine,
        userComment ? `${replierLine}：${anonymizeForumNames(userComment, nameMap)}` : "",
        post.comments.length > 0
            ? ["已有评论（编号从 1 开始，不要重复，可在此基础上继续讨论）：", ...numberedComments.slice(-30)].join("\n")
            : "",
        "",
        "可用昵称（只能从这里选择评论人，必须使用昵称；论坛全员匿名，没有人知道彼此真实身份）：",
        ...characters.slice(0, 30).map(character => buildCharacterLine(character, nicknames[character.id], nameMap)),
        "",
        "要求：",
        kind === "post"
            ? "- 生成 8~12 条来自不同昵称的评论，语气符合各自性格，可以接梗、反驳、爆料、附和。"
            : "- 生成 8~12 条来自昵称的回复，要针对楼主的回复自然接话，可以调侃、补充或安慰。",
        `- 本次生成的回复在帖子中的编号从 ${startNumber} 开始（第 1 条新回复是 ${startNumber}，第 2 条是 ${startNumber + 1}，以此类推）。`,
        "- 让回复之间有互动：本次生成的回复里只挑 2~3 条使用引用，其余全部填 [引用]0，绝对不要每条都引用。",
        "- 被引用的编号必须比自己小（可以是已有评论，也可以是本次生成的更早回复），在 [引用] 里填写该编号。",
        "- 引用后要顺着被引用的内容接话，可以反驳、补充或玩梗，不要生硬重复。",
        "- 评论只用昵称，绝不出现真实姓名，也不要自报身份、猜测或点破他人身份。",
        "- 每条评论 5~40 字，口语化，不要提及 AI、模型或系统。",
        "- 不要重复已经出现过的评论内容。",
        "",
        "输出格式（严格按块输出，不要 JSON、Markdown 或解释）：",
        "#评论1",
        "[作者]昵称",
        "[引用]0",
        "[内容]评论内容",
        "#评论2",
        "[作者]昵称",
        "[引用]1",
        "[内容]评论内容",
        "</forum_comment_instruction>",
    ].filter(line => line !== "").join("\n");
}

/** 用户发帖/评论后，让其他角色补充评论；失败时静默返回空数组 */
export async function generateForumReplies(
    post: ForumPost,
    kind: CommentKind,
    userComment?: string,
    asPasserby?: boolean,
): Promise<ForumComment[]> {
    const group = getWorldGroup(post.worldId);
    if (!group) return [];
    const characters = getWorldCharacters(post.worldId);
    if (characters.length === 0) return [];
    const apiConfig = resolveForumApiConfig();
    if (!apiConfig) return [];

    const nicknames = ensureForumNicknames(characters.map(character => character.id));
    const nameMap = buildNameToNicknameMap(characters, nicknames);

    try {
        const raw = await sendLLMRequest(
            apiConfig,
            null,
            [{ role: "user", content: buildCommentPrompt(group, characters, nicknames, nameMap, post, kind, userComment, asPasserby) }] as LLMMessage[],
            [],
            { characterName: "校园论坛" },
            { skipOutputRegex: true, appId: "forum" },
        );
        const existing = new Set(post.comments.map(comment => comment.content));
        const blocks = parseFieldBlocks(raw || "").filter(block => block.kind === "comment");
        const slots: Array<ForumComment | null> = [];
        const refNumbers = new Map<string, number>();
        for (const block of blocks) {
            const author = resolveAuthor(block.fields["作者"] || "", characters, nicknames);
            const content = anonymizeForumNames(compact(block.fields["内容"] || "", 500), nameMap);
            if (!author || !content || existing.has(content)) {
                slots.push(null);
                continue;
            }
            existing.add(content);
            const comment: ForumComment = {
                id: createId("forum_comment"),
                authorType: "character",
                authorId: author.id,
                authorName: nicknames[author.id] || author.name,
                content,
                createdAt: new Date(Date.now() + slots.length * 1000).toISOString(),
            };
            slots.push(comment);
            const ref = parseInt(block.fields["引用"] || "0", 10);
            if (Number.isFinite(ref) && ref > 0) refNumbers.set(comment.id, ref);
        }

        // 编号小的回复才能被引用；同批生成里编号靠前的也可以被后面的引用
        // 每批最多保留 3 条引用，避免每条回复都在引用
        const existingCount = post.comments.length;
        let quotedCount = 0;
        for (let index = 0; index < slots.length; index += 1) {
            const comment = slots[index];
            if (!comment) continue;
            const ref = refNumbers.get(comment.id);
            if (!ref) continue;
            const globalNumber = existingCount + index + 1;
            if (ref >= globalNumber) continue;
            const target = ref <= existingCount
                ? post.comments[ref - 1]
                : slots[ref - existingCount - 1] ?? null;
            if (!target) continue;
            if (quotedCount >= 3) continue;
            quotedCount += 1;
            comment.replyToId = target.id;
            comment.replyToName = target.authorName;
            comment.replyToContent = target.content.slice(0, 80);
        }
        return slots.filter((comment): comment is ForumComment => Boolean(comment));
    } catch {
        return [];
    }
}
