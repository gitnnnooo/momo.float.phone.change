// lib/danmaku-engine.ts
// 聊天室弹幕引擎：把当前对话当成一部正在播出的电视剧，
// 用「观众」视角生成 8-12 条中文弹幕。
//
// 只在后台额外调用，失败仅返回 error，不抛异常，避免影响聊天主流程。
// API 配置解析顺序：辅助 API「弹幕刷新 API」→ 角色 chat 槽位 → 绑定全局默认 → 无配置则报错。

import { simpleLLMCall } from "./api-helpers";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";

/** 参与生成弹幕的消息（线上/线下共用） */
export type DanmakuMessageInput = {
    role: string;
    content: string;
    characterName?: string;
};

export type GenerateDanmakuParams = {
    characterId?: string;
    characterName?: string;
    messages: DanmakuMessageInput[];
    mode: "online" | "offline";
    signal?: AbortSignal;
};

/** 只取最近这些条对话，避免提示词过长 */
const RECENT_MESSAGE_LIMIT = 24;
/** 单条消息截断长度 */
const MESSAGE_CLIP_LENGTH = 300;
/** 最多保留的弹幕条数 */
const MAX_DANMAKU = 12;
/** 超过这个长度的行视为模型跑题，直接丢弃 */
const MAX_DANMAKU_LINE_LENGTH = 60;

/** 弹幕生成完成后的浏览器事件名（引擎解析出弹幕后广播给聊天室） */
export const CHAT_DANMAKU_GENERATED_EVENT = "chat-danmaku-generated";

/** 可编辑的弹幕「生成要求」默认提示词（观众视角、条数、字数、只输出弹幕）。 */
export const DEFAULT_DANMAKU_PROMPT = [
    "你是一名坐在屏幕前看剧的观众，习惯边看边发弹幕。",
    "现在把当前对话当成一部正在播出的电视剧：说话的人就是剧中角色，他们的每句话都是剧情。",
    "请从观众视角，针对刚刚发生的剧情发 8-12 条中文弹幕：",
    "- 每条不超过 40 字，短、口语、有网感",
    "- 可以吐槽、共鸣、玩梗、站 CP、预测剧情，语气贴合当前剧情氛围",
    "- 不要复述原文，不要分析剧情，不要解释",
    "- 只输出弹幕本身，每行一条；不要编号、引号、空行、标题",
].join("\n");

/** 线上聊天必须遵守的弹幕输出格式要求（会拼在提示词之后）。 */
export const DANMAKU_ONLINE_INSTRUCTION = [
    "输出格式要求（必须遵守）：",
    "在本次回复正文的最末尾，额外输出一段弹幕，用 <danmaku> 与 </danmaku> 包裹（标签名小写）。",
    "每行一条，不要编号、引号或空行。",
    "弹幕只用于界面的弹幕面板展示，不属于正文；正文其它位置不得出现该标签，也不要解释或引用弹幕。",
].join("\n");

/** 线下模式（XML 结构化输出）必须遵守的弹幕字段格式要求。 */
export const DANMAKU_OFFLINE_INSTRUCTION = [
    "输出格式要求（必须遵守）：",
    "除了正文与摘要字段外，最后再额外输出一个 <danmaku> 字段：",
    "<danmaku>",
    "每行一条弹幕",
    "</danmaku>",
    "该字段只用于弹幕面板展示，不属于正文；不要在正文其它位置出现该标签。",
].join("\n");

/** 拼接完整弹幕指令：自定义提示词（为空用默认） + 对应模式的必守输出格式。 */
export function buildDanmakuInstruction(mode: "online" | "offline", customPrompt?: string): string {
    const prompt = customPrompt?.trim() || DEFAULT_DANMAKU_PROMPT;
    const formatInstruction = mode === "offline" ? DANMAKU_OFFLINE_INSTRUCTION : DANMAKU_ONLINE_INSTRUCTION;
    return `${prompt}\n\n${formatInstruction}`;
}

/** 把一段对话拼成剧本格式的记录 */
function buildTranscript(messages: DanmakuMessageInput[], fallbackName?: string): string {
    return messages
        .map(message => {
            const name = message.role === "user"
                ? "观众"
                : (message.characterName?.trim() || fallbackName?.trim() || "角色");
            const text = message.content.replace(/\s+/g, " ").trim().slice(0, MESSAGE_CLIP_LENGTH);
            return text ? `${name}：${text}` : "";
        })
        .filter(Boolean)
        .join("\n");
}

/** 清理模型输出的一行：去掉编号、项目符号与首尾引号 */
function cleanDanmakuLine(raw: string): string {
    let line = raw.trim();
    // 去掉行首编号（1. / 1、 / (1) 等）与项目符号
    line = line.replace(/^(?:[-*•·—]+|\d+\s*[.、)）]|[（(]\s*\d+\s*[)）])\s*/, "");
    // 去掉首尾成对引号
    line = line.replace(/^["'“”‘’「『]+/, "").replace(/["'“”‘’」』]+$/, "");
    return line.trim();
}

/** 清理并按规则筛选一批弹幕文本（手动生成与主模型内联解析共用） */
function pickDanmakuLines(rawContent: string): string[] {
    const seen = new Set<string>();
    const items: string[] = [];
    for (const rawLine of rawContent.split(/\r?\n/)) {
        const line = cleanDanmakuLine(rawLine);
        if (!line) continue;
        if (line.length > MAX_DANMAKU_LINE_LENGTH) continue;
        if (seen.has(line)) continue;
        seen.add(line);
        items.push(line);
        if (items.length >= MAX_DANMAKU) break;
    }
    return items;
}

/**
 * 从模型输出中提取 `<danmaku>…</danmaku>` 块并返回去掉该块后的正文。
 * 支持多段、大小写混写；只有开标签没闭合时剥到文本末尾。其它位置残留的
 * 闭合标签也会清掉，保证正文里不出现弹幕协议。
 */
export function parseDanmakuBlock(rawText: string): { items: string[]; cleanedText: string } {
    if (!rawText) return { items: [], cleanedText: rawText || "" };
    const bodies: string[] = [];
    let cleanedText = rawText.replace(/<danmaku\b[^>]*>([\s\S]*?)<\/danmaku\s*>/gi, (_match, body: string) => {
        if (typeof body === "string") bodies.push(body);
        return "";
    });
    // 只有开标签没有闭合：从开标签起剥到文本末尾
    cleanedText = cleanedText.replace(/<danmaku\b[^>]*>([\s\S]*)$/gi, (_match, body: string) => {
        if (typeof body === "string") bodies.push(body);
        return "";
    });
    // 兜底：落单的闭合标签不进入正文
    cleanedText = cleanedText.replace(/<\/danmaku\s*>/gi, "");
    const seen = new Set<string>();
    const items: string[] = [];
    for (const body of bodies) {
        for (const item of pickDanmakuLines(body)) {
            if (seen.has(item)) continue;
            seen.add(item);
            items.push(item);
            if (items.length >= MAX_DANMAKU) break;
        }
        if (items.length >= MAX_DANMAKU) break;
    }
    return { items, cleanedText: cleanedText.trim() };
}

/** 在浏览器环境把解析出的弹幕广播给聊天室；无有效条目时静默忽略。 */
export function dispatchDanmakuGenerated(
    sessionId: string | undefined,
    items: string[],
    mode?: "online" | "offline",
): void {
    if (typeof window === "undefined" || items.length === 0) return;
    const detail = { ...(sessionId ? { sessionId } : {}), ...(mode ? { mode } : {}), items };
    window.dispatchEvent(new CustomEvent(CHAT_DANMAKU_GENERATED_EVENT, { detail }));
}

/**
 * 生成弹幕条目（仅供面板「刷新」按钮手动调用）。有 API 配置问题或模型失败时返回 `{ items: [], error }`。
 * 不足 8 条也会原样返回已有结果。
 */
export async function generateDanmakuItems(params: GenerateDanmakuParams): Promise<{ items: string[]; error?: string }> {
    const recentMessages = params.messages.slice(-RECENT_MESSAGE_LIMIT);
    const transcript = buildTranscript(recentMessages, params.characterName);
    if (!transcript) return { items: [], error: "还没有可以生成弹幕的对话" };

    // 优先使用辅助 API 中单独配置的「聊天辅助 API」，未配置时回退到角色 chat 槽位/全局默认
    const bindings = loadBindingConfig();
    const apiConfigs = loadApiConfigs();
    const auxId = bindings.chatAuxApiConfigId || bindings.chatScheduleApiConfigId || bindings.danmakuApiConfigId;
    const auxApiConfig = auxId
        ? apiConfigs.find(config => config.id === auxId)
        : undefined;
    const slot = resolveBinding(bindings, params.characterId, "chat");
    const apiConfigId = slot.apiConfigId || bindings.globalDefaults.apiConfigId;
    const apiConfig = auxApiConfig ?? (apiConfigId ? apiConfigs.find(config => config.id === apiConfigId) : undefined);
    if (!apiConfig) return { items: [], error: "请先配置可用的模型接口" };

    const modeHint = params.mode === "offline"
        ? "这段对话发生在可自由掌控剧情的线下模式里。"
        : "这段对话发生在聊天室里。";

    const systemPrompt = [
        "你是一名坐在屏幕前看剧的观众，习惯边看边发弹幕。",
        "现在把下面这段聊天对话当成一部正在播出的电视剧：说话的人就是剧中角色，他们的每句话都是剧情。",
        modeHint,
        "",
        "请从观众视角，针对刚刚发生的剧情发 8-12 条中文弹幕。",
        "要求：",
        "- 每条不超过 40 字，短、口语、有网感",
        "- 可以吐槽、共鸣、玩梗、站 CP、预测剧情，语气贴合当前剧情氛围",
        "- 不要复述原文，不要分析剧情，不要解释",
        "- 只输出弹幕本身，每行一条；不要编号、引号、空行、标题",
    ].join("\n");

    const result = await simpleLLMCall(
        apiConfig,
        [
            { role: "system", content: systemPrompt },
            { role: "user", content: `【本集剧情】\n${transcript}` },
        ],
        { temperature: 1.0, max_tokens: 800, signal: params.signal, label: "聊天室弹幕" },
    );

    if (result.error) return { items: [], error: result.error };
    // 兼容思考模型把思考过程写进正文的情况
    const rawContent = (result.content || "")
        .replace(/<(?:think|thinking)>[\s\S]*?<\/(?:think|thinking)>/gi, "")
        .replace(/^```[^\n]*\n?/i, "")
        .replace(/\n?```$/i, "")
        .trim();
    if (!rawContent) return { items: [], error: "模型没有返回可用的弹幕，请重试" };

    const items = pickDanmakuLines(rawContent);

    if (items.length === 0) return { items: [], error: "模型没有返回可用的弹幕，请重试" };
    return { items };
}
