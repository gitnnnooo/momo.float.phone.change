import { loadChatSessions } from "./chat-storage";
import { formatChatTimestamp } from "./llm-prompt-assembler";
import { stripEmotionTags } from "./emotion-tag-parser";
import { kvGet, kvRemove, kvSet, registerDynamicPrefix } from "./kv-db";

const CHAT_OFFLINE_TURNS_PREFIX = "ai_phone_chat_offline_turns:";
const CHAT_OFFLINE_MIGRATED_SUMMARIES_PREFIX = "ai_phone_chat_offline_migrated_summaries:";
registerDynamicPrefix(CHAT_OFFLINE_TURNS_PREFIX);
registerDynamicPrefix(CHAT_OFFLINE_MIGRATED_SUMMARIES_PREFIX);

export type ChatOfflineTurn = {
    id: string;
    sessionId: string;
    userContent: string;
    assistantContent: string;
    summary: string;
    summaryTag: string;
    rawText?: string;
    reasoningText?: string; // 模型思维链（reasoning/CoT）内容
    thinkingText?: string; // 预设格式 <thinking> 标签解析出的思维链（展示优先于 reasoningText）
    thinkingTag?: string; // 实际用于提取思维链的标签名（preset.thinking_tag 或默认 thinking）
    /** 线下正文里的 [内心]…[/内心]，渲染为线下专属的内心独白卡片（不显示数值） */
    innerMonologue?: string;
    createdAt: string;
};

export type ChatOfflineProjectionEntry = {
    id: string;
    sessionId: string;
    groupSessionId?: string;
    timestamp: string;
    content: string;
};

export type ParsedOfflineResponse = {
    rawText: string;
    content: string;
    summary: string;
    summaryTag: string;
    thinking?: string; // 预设格式 <thinking> 标签内容（与模型 API 原生 reasoning 无关）
    thinkingTag?: string; // 实际用于提取思维链的标签名
};

function storageKey(sessionId: string): string {
    return `${CHAT_OFFLINE_TURNS_PREFIX}${sessionId}`;
}

function migratedSummaryKey(sessionId: string): string {
    return `${CHAT_OFFLINE_MIGRATED_SUMMARIES_PREFIX}${sessionId}`;
}

function loadMigratedSummaryEntries(sessionId: string): ChatOfflineProjectionEntry[] {
    try {
        const parsed = JSON.parse(kvGet(migratedSummaryKey(sessionId)) || "[]") as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((item): item is ChatOfflineProjectionEntry => Boolean(
            item && typeof item === "object"
            && typeof (item as ChatOfflineProjectionEntry).id === "string"
            && typeof (item as ChatOfflineProjectionEntry).timestamp === "string"
            && typeof (item as ChatOfflineProjectionEntry).content === "string",
        ));
    } catch {
        return [];
    }
}

/** 清空旧线下正文前，把已有摘要转成独立的短期事件投影。 */
export function preserveChatOfflineSummaries(sessionId: string): number {
    const existing = loadMigratedSummaryEntries(sessionId);
    const known = new Set(existing.map((item) => item.id));
    const additions = loadChatOfflineTurns(sessionId).flatMap((turn): ChatOfflineProjectionEntry[] => {
        const summaryText = compactProjectionText(turn.summary, 500);
        const id = `chat_offline_migrated_${turn.id}`;
        if (!summaryText || known.has(id)) return [];
        return [{
            id,
            sessionId,
            timestamp: turn.createdAt,
            content: `[事件 ${formatChatTimestamp(turn.createdAt)}] ${summaryText}`,
        }];
    });
    if (additions.length) kvSet(migratedSummaryKey(sessionId), JSON.stringify([...existing, ...additions]));
    return additions.length;
}

function createTurnId(): string {
    return `offline_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeTurn(value: unknown): ChatOfflineTurn | null {
    if (!value || typeof value !== "object") return null;
    const item = value as Partial<ChatOfflineTurn>;
    if (typeof item.id !== "string" || typeof item.sessionId !== "string") return null;
    if (typeof item.userContent !== "string" || typeof item.assistantContent !== "string") return null;
    if (typeof item.createdAt !== "string") return null;
    return {
        id: item.id,
        sessionId: item.sessionId,
        userContent: item.userContent,
        assistantContent: item.assistantContent,
        summary: typeof item.summary === "string" ? item.summary : "",
        summaryTag: typeof item.summaryTag === "string" && item.summaryTag.trim() ? item.summaryTag.trim() : "summary",
        rawText: typeof item.rawText === "string" ? item.rawText : undefined,
        reasoningText: typeof item.reasoningText === "string" ? item.reasoningText : undefined,
        thinkingText: typeof item.thinkingText === "string" ? item.thinkingText : undefined,
        thinkingTag: typeof item.thinkingTag === "string" ? item.thinkingTag : undefined,
        innerMonologue: typeof item.innerMonologue === "string" && item.innerMonologue.trim()
            ? item.innerMonologue
            : undefined,
        createdAt: item.createdAt,
    };
}

export function loadChatOfflineTurns(sessionId: string): ChatOfflineTurn[] {
    try {
        const raw = kvGet(storageKey(sessionId));
        const parsed = raw ? JSON.parse(raw) as unknown : [];
        if (!Array.isArray(parsed)) return [];
        return parsed
            .map(normalizeTurn)
            .filter((turn): turn is ChatOfflineTurn => Boolean(turn))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    } catch {
        return [];
    }
}

export function saveChatOfflineTurns(sessionId: string, turns: ChatOfflineTurn[]): void {
    const normalized = turns
        .map(normalizeTurn)
        .filter((turn): turn is ChatOfflineTurn => Boolean(turn))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    kvSet(storageKey(sessionId), JSON.stringify(normalized));
}

export function clearChatOfflineTurns(sessionId: string): void {
    kvRemove(storageKey(sessionId));
}

export function appendChatOfflineTurn(input: {
    sessionId: string;
    userContent: string;
    assistantContent: string;
    summary: string;
    summaryTag: string;
    rawText?: string;
    reasoningText?: string;
    thinkingText?: string;
    thinkingTag?: string;
    innerMonologue?: string;
}): ChatOfflineTurn {
    const createdAt = new Date().toISOString();
    const turn: ChatOfflineTurn = {
        id: createTurnId(),
        sessionId: input.sessionId,
        userContent: input.userContent,
        assistantContent: input.assistantContent,
        // 摘要开头若复述了本轮时间，直接剥掉，避免和消息时间戳重复。
        summary: stripLeadingTurnTimestamp(input.summary, createdAt),
        summaryTag: input.summaryTag.trim() || "summary",
        rawText: input.rawText,
        reasoningText: input.reasoningText,
        thinkingText: input.thinkingText,
        thinkingTag: input.thinkingTag,
        innerMonologue: input.innerMonologue?.trim() || undefined,
        createdAt,
    };
    saveChatOfflineTurns(input.sessionId, [...loadChatOfflineTurns(input.sessionId), turn]);
    return turn;
}

export function updateChatOfflineTurn(
    sessionId: string,
    turnId: string,
    patch: Partial<Pick<ChatOfflineTurn, "userContent" | "assistantContent" | "summary" | "summaryTag" | "rawText" | "reasoningText" | "thinkingText" | "thinkingTag" | "innerMonologue">>,
): ChatOfflineTurn | null {
    let updated: ChatOfflineTurn | null = null;
    const turns = loadChatOfflineTurns(sessionId).map((turn) => {
        if (turn.id !== turnId) return turn;
        updated = {
            ...turn,
            ...patch,
            // 重新解析/重新生成摘要时同样剥掉与本轮重复的时间前缀。
            summary: typeof patch.summary === "string"
                ? stripLeadingTurnTimestamp(patch.summary, turn.createdAt)
                : turn.summary,
            summaryTag: patch.summaryTag?.trim() || turn.summaryTag || "summary",
        };
        return updated;
    });
    if (updated) saveChatOfflineTurns(sessionId, turns);
    return updated;
}

export function deleteChatOfflineTurn(sessionId: string, turnId: string): ChatOfflineTurn[] {
    const next = loadChatOfflineTurns(sessionId).filter((turn) => turn.id !== turnId);
    saveChatOfflineTurns(sessionId, next);
    return next;
}

export function deleteChatOfflineTurnsFrom(sessionId: string, turnId: string): ChatOfflineTurn[] {
    const turns = loadChatOfflineTurns(sessionId);
    const idx = turns.findIndex((turn) => turn.id === turnId);
    if (idx < 0) return turns;
    const next = turns.slice(0, idx);
    saveChatOfflineTurns(sessionId, next);
    return next;
}

function compactProjectionText(text: string, maxLen: number): string {
    const plain = text
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/[#>*_`-]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    if (!plain) return "";
    return plain.length > maxLen ? `${plain.slice(0, maxLen)}...` : plain;
}

export function loadChatOfflineProjectionEntries(
    characterId: string,
    options?: {
        afterTimestamp?: string;
        excludeSessionId?: string;
        chatAccountId?: string | null;
        /** 线下记忆注入形式：summary=摘要，raw=最近 N 轮原文。 */
        offlineMemoryMode?: "summary" | "raw";
        offlineRawTurns?: number;
    },
): ChatOfflineProjectionEntry[] {
    const sessions = loadChatSessions().filter((session) => {
        if (session.id === options?.excludeSessionId) return false;
        if (
            options?.chatAccountId !== undefined
            && (session.chatAccountId || null) !== options.chatAccountId
        ) return false;
        if (session.isGroup) return session.participantIds?.includes(characterId);
        return session.contactId === characterId;
    });

    const entries: ChatOfflineProjectionEntry[] = [];
    const allTurns: Array<{ session: (typeof sessions)[number]; turn: ChatOfflineTurn }> = [];
    for (const session of sessions) {
        entries.push(...loadMigratedSummaryEntries(session.id));
        const turns = loadChatOfflineTurns(session.id)
            .filter(turn => !options?.afterTimestamp || turn.createdAt > options.afterTimestamp);
        for (const turn of turns) allTurns.push({ session, turn });
    }
    // 全局按时间排序：原文模式只有整体最近的 N 轮使用原文，更早的仍用摘要。
    allTurns.sort((a, b) => a.turn.createdAt.localeCompare(b.turn.createdAt));
    const rawLimit = Math.max(1, Math.round(options?.offlineRawTurns ?? 5));
    const rawStart = options?.offlineMemoryMode === "raw"
        ? Math.max(0, allTurns.length - rawLimit)
        : allTurns.length;
    for (let index = 0; index < allTurns.length; index++) {
        const { session, turn } = allTurns[index];
        const isRaw = index >= rawStart;
        // 原文模式只保留角色正文，用户输入必须单独补上；摘要模式摘要本身已覆盖用户输入，不再重复注入。
        const userText = compactProjectionText(turn.userContent, isRaw ? 1500 : 300);
        const summaryText = compactProjectionText(turn.summary, 500);
        let content: string;
        if (isRaw) {
            const assistantText = compactProjectionText(turn.assistantContent, 4000);
            content = [userText ? `用户：${userText}` : "", assistantText ? `角色：${assistantText}` : ""].filter(Boolean).join(" ｜ ");
        } else if (summaryText) {
            content = summaryText;
        } else {
            // 摘要缺失时退回正文摘要，此时补上用户输入，避免整轮丢失用户信息。
            const fallbackText = compactProjectionText(turn.assistantContent, 500);
            content = [userText ? `用户：${userText}` : "", fallbackText].filter(Boolean).join(" ｜ ");
        }
        if (!content) continue;
        const ts = formatChatTimestamp(turn.createdAt);
        entries.push({
            id: `chat_offline_projection_${turn.id}`,
            sessionId: session.id,
            ...(session.isGroup ? { groupSessionId: session.id } : {}),
            timestamp: turn.createdAt,
            content: `[事件 ${ts}] ${content}`,
        });
    }

    return entries.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function escapeTagName(tag: string): string {
    return tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractXmlField(rawText: string, tags: string[]): string {
    const candidates = tags
        .map((tag) => tag.trim())
        .filter(Boolean)
        .filter((tag, index, list) => list.indexOf(tag) === index);
    for (const tag of candidates) {
        const escaped = escapeTagName(tag);
        const match = rawText.match(new RegExp(`<${escaped}>([\\s\\S]*?)</${escaped}>`, "i"));
        const content = match?.[1]?.trim();
        if (content) return content;
    }
    return "";
}

function stripXmlField(rawText: string, tag: string): string {
    if (!tag.trim()) return rawText;
    const escaped = escapeTagName(tag.trim());
    return rawText.replace(new RegExp(`<${escaped}>[\\s\\S]*?</${escaped}>`, "gi"), "").trim();
}

/** 从原始输出中提取指定标签包裹的思维链（仅当预设开启标签解析时调用）。
 *  默认标签 thinking 时兼容 thought / think（DeepSeek R1 系模型输出 <think>）。 */
export function extractThinkingTag(rawText: string, tag?: string): string {
    const effective = (tag || "thinking").trim() || "thinking";
    const tags = effective === "thinking" ? ["thinking", "thought", "think"] : [effective];
    return extractXmlField(rawText.trim(), tags).trim();
}

// ── 摘要开头的本轮时间清理 ─────────────────────────────
// 模型习惯在摘要开头复述本条消息的日期与时间，而消息本身和记忆卡片已单独标注时间。
// 这里只在「开头时间与本轮时间一致」时剥掉；写成其它日期/时刻的保留，那是有意义的跨时间信息。
const LEADING_SUMMARY_TIME = /^[\s\[（(【]*(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*[日号]?\s*[】\]）)]*\s*(?:[（(]\s*周[一二三四五六日天]\s*[）)])?\s*(?:[（(【\[]*\s*(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*分)?\s*[】\]）)]*)?\s*[，,、。：:—\-~～]?\s*/;

/** 剥掉摘要开头与本轮消息时间重复的日期 / 时刻前缀。 */
export function stripLeadingTurnTimestamp(summary: string, turnTimestamp: string): string {
    const text = summary.trim();
    if (!text) return "";
    const match = LEADING_SUMMARY_TIME.exec(text);
    if (!match) return text;
    const [, year, month, day, hour, minute] = match;
    const parsed = new Date(
        Number(year),
        Number(month) - 1,
        Number(day),
        hour ? Number(hour) : 0,
        minute ? Number(minute) : 0,
    );
    const turn = new Date(turnTimestamp);
    if (Number.isNaN(parsed.getTime()) || Number.isNaN(turn.getTime())) return text;
    // 日期不同 → 模型写的是别的日子，保留
    if (parsed.getFullYear() !== turn.getFullYear()
        || parsed.getMonth() !== turn.getMonth()
        || parsed.getDate() !== turn.getDate()) {
        return text;
    }
    // 同一天但时刻差得远 → 也是另一次事件，保留
    if (hour) {
        const diffMinutes = Math.abs(
            (parsed.getHours() - turn.getHours()) * 60 + (parsed.getMinutes() - turn.getMinutes()),
        );
        if (diffMinutes > 30) return text;
    }
    const stripped = text.slice(match[0].length).trim();
    return stripped || text;
}

// ── 线下内心独白 ─────────────────────────────
/** 从线下正文里抽出 [内心]…[/内心]，并把状态数值标签一并从正文里剥掉（数值仍会入库，只是不进叙事文本）。 */
export function extractOfflineInnerMonologue(content: string): { content: string; innerMonologue?: string } {
    const text = content ?? "";
    let innerMonologue: string | undefined;
    const take = (raw: string) => {
        const trimmed = raw.trim();
        if (trimmed && !innerMonologue) innerMonologue = trimmed;
    };
    // 兼容全角括号、尖括号写法；先处理成对的标签
    let working = text
        .replace(/[\[【［]\s*内心\s*[\]】］]([\s\S]*?)[\[【［]\s*\/\s*内心\s*[\]】］]/g, (_match, inner: string) => {
            take(inner);
            return "";
        })
        .replace(/<\s*内心\s*>([\s\S]*?)<\s*\/\s*内心\s*>/g, (_match, inner: string) => {
            take(inner);
            return "";
        });
    // 兜底：只有开标签没闭合时，把该行剩下的内容当作独白
    if (!innerMonologue) {
        const unclosed = working.match(/[\[【［]\s*内心\s*[\]】］][ \t]*([^\n]*)/);
        if (unclosed && unclosed[1].trim()) {
            take(unclosed[1]);
            working = working.replace(unclosed[0], "");
        }
    }
    const cleaned = working
        .replace(/\[好感度[:：]\s*\d+\]/g, "")
        .replace(/\[占有欲[:：]\s*\d+\]/g, "")
        .replace(/\[焦虑值[:：]\s*\d+\]/g, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    return { content: cleaned, innerMonologue };
}

export function parseOfflineResponse(rawText: string, summaryTag: string): ParsedOfflineResponse {
    const trimmed = rawText.trim();
    const effectiveSummaryTag = summaryTag.trim() || "summary";
    const summary = extractXmlField(trimmed, [effectiveSummaryTag, "summary"]);
    let content = extractXmlField(trimmed, ["content"]);
    if (!content) {
        // 无 <content> 标签时回退到剥掉摘要标签后的全文
        content = stripXmlField(stripXmlField(trimmed, effectiveSummaryTag), "summary");
    }
    return {
        rawText: trimmed,
        // 情绪标签是给系统看的协议行，落库前剥掉，避免线下正文里露出来。
        content: stripEmotionTags(content.trim()),
        summary: stripEmotionTags(summary.trim()),
        summaryTag: effectiveSummaryTag,
    };
}

// ── 聊天列表用：最后一条线下记录 ─────────────────────────────
// 聊天列表在每次渲染时都会逐会话读取，这里按原始 JSON 串缓存解析结果，
// 避免把整段线下记录反复 parse。
const lastTurnCache = new Map<string, { raw: string; turn: ChatOfflineTurn | null }>();

export function getLastChatOfflineTurn(sessionId: string): ChatOfflineTurn | null {
    let raw = "";
    try {
        raw = kvGet(storageKey(sessionId)) || "";
    } catch {
        return null;
    }
    const cached = lastTurnCache.get(sessionId);
    if (cached && cached.raw === raw) return cached.turn;
    const turns = raw ? loadChatOfflineTurns(sessionId) : [];
    const turn = turns.length ? turns[turns.length - 1] : null;
    lastTurnCache.set(sessionId, { raw, turn });
    return turn;
}

// 线下记录没有普通消息那样的 preview 字段，这里从摘要/正文里压一条出来，
// 并带上「线下」标记，方便在列表里跟线上消息区分。
export function getChatOfflineTurnPreview(turn: ChatOfflineTurn | null): string {
    if (!turn) return "";
    const source = turn.summary.trim() || turn.assistantContent.trim() || turn.userContent.trim();
    const text = compactProjectionText(source, 60);
    return text ? `[线下] ${text}` : "";
}
