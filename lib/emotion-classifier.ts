// lib/emotion-classifier.ts
// 异步情绪判定：调用「情绪系统 API」（未绑定则继承全局默认），
// 把一段互动判定成事件类型 + 情绪标签。落后一条消息生效，不阻塞回复。

import { resolveAuxiliaryApiConfig } from "./settings-storage";
import { simpleLLMCall } from "./api-helpers";
import { parseJsonWithRepair } from "./checkphone-json-repair";
import {
    DRIVE_IDS,
    DRIVE_LABELS,
    EMOTION_EVENT_LABELS,
    EMOTION_EVENT_TYPES,
    isKnownMoodLabel,
    MOOD_BASE_LABELS,
    MOOD_CAUSE_LABELS,
    type DriveId,
    type EmpathyTarget,
    type EmotionEventType,
    type EmotionTag,
    type EmotionTemperament,
    type EmotionTemperamentTier,
} from "./emotion-types";

export type EmotionClassifyResult = {
    event: EmotionEventType;
    summary?: string;
    mood?: EmotionTag;
    /** 共情对象（只有 event=empathy 时有意义）。 */
    empathyTarget?: EmpathyTarget;
};

export type EmotionClassifyInput = {
    characterName: string;
    userName?: string;
    exchanges: { userText: string; assistantText: string }[];
    /** 当前驱力概况，帮判定模型理解「此刻」。 */
    drivesBrief?: string;
    signal?: AbortSignal;
};

const EVENT_HINTS: Record<EmotionEventType, string> = {
    companionship: "普通陪伴闲聊、有一搭没一搭地待着",
    affection: "抱抱、亲亲、撒娇、情话之类的亲昵",
    intimacy: "明确的身体亲密或性内容",
    sharing: "分享自己发现的事、感受、想讲给人听的东西",
    discovery: "一起弄明白了什么、有新的发现",
    task_progress: "把某件事往前推进了一步",
    reflection: "认真复盘、想通了一件事",
    reconciliation: "对方明确松口、关系缓和",
    soothe: "还在生气时，对方来哄、来亲近（没有明确松口）",
    conflict: "吵起来、顶撞、明显的不快",
    loss: "失去、坏消息、舍不得的分别",
    slighted: "被冷落、被晾着、吃醋、被忘记",
    intrigued: "对方只说半句、卖关子，勾起了好奇",
    empathy: "为对方或别人的遭遇动心（心疼、不平）",
    none: "平常，没有明显起伏",
};

function buildInstruction(input: EmotionClassifyInput): string {
    const eventLines = EMOTION_EVENT_TYPES
        // 「哄」由系统按原话降级得出，不让模型直接选。
        .filter(type => type !== "soothe")
        .map(type => `- ${type}（${EMOTION_EVENT_LABELS[type]}）：${EVENT_HINTS[type]}`)
        .join("\n");
    const exchanges = input.exchanges
        .map((item, index) => `第${index + 1}段\n对方：${item.userText || "（无）"}\n${input.characterName}：${item.assistantText || "（无）"}`)
        .join("\n\n");
    return [
        `你是情绪判定器。阅读${input.userName || "用户"}与「${input.characterName}」最近的一段互动，判断它属于哪一种互动类型，并给出${input.characterName}此刻的情绪。`,
        "",
        "只输出一个 JSON 对象，不要解释、不要 Markdown：",
        '{"event":"<互动类型英文标识>","summary":"<不超过20字的事件摘要>","empathyTarget":"self|family|known|stranger（仅当 event 是 empathy 时填：难受的是她自己、她家人、她认识的人、还是陌生人）","mood":{"label":"<情绪词>","intensity":<0-100整数>,"cause":"<不超过15字的来由>"}}',
        "",
        "互动类型只能从这里选一个：",
        eventLines,
        "",
        `情绪词只能从这里选：底子（${MOOD_BASE_LABELS.join("、")}）；起因（${MOOD_CAUSE_LABELS.join("、")}）。`,
        "有明确起因时用起因词，否则用底子词。判断要克制：一次普通聊天就是 companionship，不要硬凑冲突或亲密。",
        input.drivesBrief ? `\n此刻的驱力概况（仅供参考）：${input.drivesBrief}` : "",
        "",
        "【互动内容】",
        exchanges,
    ].filter(Boolean).join("\n");
}

export async function classifyEmotionExchange(
    input: EmotionClassifyInput,
): Promise<{ result?: EmotionClassifyResult; error?: string }> {
    const apiConfig = resolveAuxiliaryApiConfig("emotionApiConfigId");
    if (!apiConfig) return { error: "未配置情绪系统 API" };

    const response = await simpleLLMCall(apiConfig, [
        { role: "user", content: buildInstruction(input) },
    ], { temperature: 0.3, signal: input.signal, label: "情绪判定" });
    if (!response.content?.trim()) return { error: response.error || "情绪判定没有返回内容" };

    const parsed = parseJsonWithRepair(response.content, { textFieldKeys: ["summary", "cause", "label"] });
    const data = parsed.parsed as Record<string, unknown> | null;
    if (!data) return { error: "情绪判定返回无法解析" };

    const eventRaw = typeof data.event === "string" ? data.event.trim().toLowerCase() : "";
    const event = (EMOTION_EVENT_TYPES as string[]).includes(eventRaw)
        ? eventRaw as EmotionEventType
        : "none";
    const summary = typeof data.summary === "string" ? data.summary.trim().slice(0, 30) : undefined;
    const targetRaw = typeof data.empathyTarget === "string" ? data.empathyTarget.trim().toLowerCase() : "";
    const empathyTarget = (["self", "family", "known", "stranger"] as string[]).includes(targetRaw)
        ? targetRaw as EmpathyTarget
        : undefined;

    let mood: EmotionTag | undefined;
    const moodRaw = data.mood;
    if (moodRaw && typeof moodRaw === "object") {
        mood = parseMoodTag(moodRaw as Record<string, unknown>);
    }

    return { result: { event, summary, mood, empathyTarget } };
}

/** 解析模型给的情绪对象；词不在白名单就丢掉。 */
function parseMoodTag(record: Record<string, unknown>): EmotionTag | undefined {
    const label = typeof record.label === "string" ? record.label.trim() : "";
    if (!isKnownMoodLabel(label)) return undefined;
    const intensityRaw = Number(record.intensity);
    return {
        label,
        intensity: Number.isFinite(intensityRaw) ? Math.min(100, Math.max(0, Math.round(intensityRaw))) : 55,
        cause: typeof record.cause === "string" ? record.cause.trim().slice(0, 20) : undefined,
    };
}

// ── 冷启动校准：用最近一段真实对话估一次底色 ──

export type EmotionCalibrationInput = {
    characterName: string;
    userName?: string;
    exchanges: { userText: string; assistantText: string }[];
    signal?: AbortSignal;
};

export type EmotionCalibrationResult = {
    drives: Partial<Record<DriveId, number>>;
    mood?: EmotionTag;
};

const DRIVE_MEANING: Record<DriveId, string> = {
    missing: "想念：多久没见、想不想主动找对方",
    concern: "牵挂：对方最近过得怎么样、有没有让人惦记的事",
    share: "分享欲：攒了多少想讲给对方听的琐事",
    curiosity: "好奇：对对方或外部世界的新鲜兴趣",
    boredom: "无聊：手头空不空、闷不闷",
    ambition: "野心：手头正事推进的劲头",
    desire: "情欲：身体亲密的需要",
    reflection: "反思：最近在反复咀嚼、放不下的事",
    sadness: "难过：压着还没化开的低落",
    anger: "愤怒：还没消的气",
    partiality: "偏爱：对对方的偏心程度",
};

function buildCalibrationInstruction(input: EmotionCalibrationInput): string {
    const drives = DRIVE_IDS.map(id => `- ${id}（${DRIVE_LABELS[id]}）：${DRIVE_MEANING[id]}`).join("\n");
    const exchanges = input.exchanges
        .map((item, index) => `第${index + 1}段\n对方：${item.userText || "（无）"}\n${input.characterName}：${item.assistantText || "（无）"}`)
        .join("\n\n");
    const driveKeys = DRIVE_IDS.map(id => `"${id}":0`).join(",");
    return [
        `你是情绪校准器。阅读${input.userName || "用户"}与「${input.characterName}」最近的一段真实对话，推断${input.characterName}此刻的 11 股驱力底色。`,
        "这反映的是长期相处留下的状态，不是某一句对话的即时反应；要克制，普通关系不要给高分。",
        "刻度：0 完全没有，20 有点，40 中等，60 明显，80 很强。",
        "",
        "只输出一个 JSON 对象，不要解释、不要 Markdown：",
        `{"drives":{${driveKeys}},"mood":{"label":"<情绪词>","intensity":<0-100整数>,"cause":"<不超过15字的来由，没有就省略>"}}`,
        "",
        "drives 必须包含且只包含下面这些键，值为 0-100 的整数：",
        drives,
        "",
        `情绪词只能从这里选：底子（${MOOD_BASE_LABELS.join("、")}）；起因（${MOOD_CAUSE_LABELS.join("、")}）。`,
        "",
        "【对话】",
        exchanges,
    ].join("\n");
}

export async function calibrateEmotionFromDialogue(
    input: EmotionCalibrationInput,
): Promise<{ result?: EmotionCalibrationResult; error?: string }> {
    const apiConfig = resolveAuxiliaryApiConfig("emotionApiConfigId");
    if (!apiConfig) return { error: "未配置情绪系统 API" };

    const response = await simpleLLMCall(apiConfig, [
        { role: "user", content: buildCalibrationInstruction(input) },
    ], { temperature: 0.4, signal: input.signal, label: "情绪校准" });
    if (!response.content?.trim()) return { error: response.error || "情绪校准没有返回内容" };

    const parsed = parseJsonWithRepair(response.content, { textFieldKeys: ["summary", "cause", "label"] });
    const data = parsed.parsed as Record<string, unknown> | null;
    if (!data) return { error: "情绪校准返回无法解析" };

    const drives: Partial<Record<DriveId, number>> = {};
    const rawDrives = data.drives;
    if (rawDrives && typeof rawDrives === "object") {
        const record = rawDrives as Record<string, unknown>;
        for (const id of DRIVE_IDS) {
            const value = Number(record[id]);
            if (Number.isFinite(value)) drives[id] = Math.min(100, Math.max(0, Math.round(value)));
        }
    }
    if (Object.keys(drives).length === 0) return { error: "情绪校准没有给出驱力数值" };

    const mood = data.mood && typeof data.mood === "object"
        ? parseMoodTag(data.mood as Record<string, unknown>)
        : undefined;
    return { result: { drives, mood } };
}

// ── 情绪体质推断：按角色人设推荐三档 ──

export type EmotionTemperamentInferInput = {
    characterName: string;
    /** 人设 + 性格，拼成一段给模型读。 */
    personaText?: string;
    signal?: AbortSignal;
};

const TEMPERAMENT_TIERS: EmotionTemperamentTier[] = ["low", "normal", "high"];

/** 非法档位一律按普通处理。 */
function parseTemperamentTier(value: unknown): EmotionTemperamentTier {
    const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
    return (TEMPERAMENT_TIERS as string[]).includes(raw)
        ? raw as EmotionTemperamentTier
        : "normal";
}

function buildTemperamentInstruction(input: EmotionTemperamentInferInput): string {
    return [
        `你是情绪体质评估器。读下面的角色设定，判断「${input.characterName}」在情绪上的三个倾向，各给一档：low（低）/ normal（普通）/ high（高）。`,
        "",
        "只输出一个 JSON 对象，不要解释、不要 Markdown：",
        '{"sensitivity":"low|normal|high","expressiveness":"low|normal|high","recovery":"low|normal|high"}',
        "",
        "- sensitivity（负面敏感度）：生气、难过、吃醋这类负面事件对 TA 的冲击有多大。敏感、易碎、爱较真的给 high；钝感、抗压、不往心里去的给 low。",
        "- expressiveness（外放度）：开心、心动写在脸上、藏不住的程度，也决定正面事件能把 TA 推多高。外放、爱表达、情绪起伏明显的给 high；内敛、克制、不动声色的给 low。",
        "- recovery（恢复力）：情绪回落的速度。过去就过去、不记仇的给 high；情绪拖得很长、反复咀嚼的给 low。",
        "判断要克制：没有明显倾向的一律给 normal，不要把设定里没有的特质硬凑上去。",
        "",
        `【角色】${input.characterName}`,
        input.personaText?.trim()
            ? `【设定】\n${input.personaText.trim().slice(0, 1200)}`
            : "【设定】（空，全部按 normal）",
    ].join("\n");
}

export async function inferEmotionTemperament(
    input: EmotionTemperamentInferInput,
): Promise<{ result?: EmotionTemperament; error?: string }> {
    const apiConfig = resolveAuxiliaryApiConfig("emotionApiConfigId");
    if (!apiConfig) return { error: "未配置情绪系统 API" };

    const response = await simpleLLMCall(apiConfig, [
        { role: "user", content: buildTemperamentInstruction(input) },
    ], { temperature: 0.2, signal: input.signal, label: "情绪体质推断" });
    if (!response.content?.trim()) return { error: response.error || "情绪体质推断没有返回内容" };

    const parsed = parseJsonWithRepair(response.content, { textFieldKeys: ["sensitivity", "expressiveness", "recovery"] });
    const data = parsed.parsed as Record<string, unknown> | null;
    if (!data) return { error: "情绪体质推断返回无法解析" };

    return {
        result: {
            sensitivity: parseTemperamentTier(data.sensitivity),
            expressiveness: parseTemperamentTier(data.expressiveness),
            recovery: parseTemperamentTier(data.recovery),
        },
    };
}
