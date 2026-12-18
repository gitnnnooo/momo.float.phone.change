// lib/relationship-service.ts
// 「关系更新」的结算与生成。v5 起：
// - 关系底色（四值）只有一份，属于「这个角色和你」，每轮结算一次；
// - 关系描述只有一条，把并存的关系写在同一句里（师生 + 恋人不用拆开）；
// - 再由「关系描述 + 底色 + 原人设」总结出行为描述，注入在「性格」之后。

import { simpleLLMCall } from "./api-helpers";
import { loadChatContacts, loadChatMessages, loadChatSessions } from "./chat-storage";
import { loadCharacters } from "./character-storage";
import type { Character } from "./character-types";
import { parseEmotionTag } from "./emotion-tag-parser";
import type { MoodLabel } from "./emotion-types";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";
import {
    DEFAULT_RELATIONSHIP_CONFIG,
    computeRelationshipScore,
    createRelationshipValues,
    describeRelationship,
    describeValues,
    describeValuesSentence,
    valueSignature,
    type RelationshipConfig,
    type RelationshipPatchMeta,
    type RelationshipPatchSource,
    type RelationshipSettleRecord,
    type RelationshipState,
    type RelationshipValues,
} from "./relationship-types";
import {
    createRelationshipState,
    loadRelationshipConfig,
    loadRelationshipState,
    saveRelationshipState,
} from "./relationship-storage";

/** 每天没有互动时张力自然消退的点数。 */
const TENSION_DECAY_PER_DAY = 3;
/** 超过这个天数没有互动，亲密开始缓慢回落。 */
const INTIMACY_IDLE_DAYS = 5;
const INTIMACY_DECAY_PER_DAY = 0.6;
/** 判读时最多带上这么多字的最近对话。 */
const EXCERPT_LIMIT = 700;

const CONFLICT_PATTERN = /分手|离婚|绝交|滚开|滚啊|讨厌你|别烦我|不想理你|烦死|受够了|拉黑|不想见你/;
const SOOTHE_PATTERN = /对不起|我错了|别生气|和好|原谅我|抱抱|哄你|没事的|不怪你/;
const AFFECTION_PATTERN = /喜欢你|爱你|想你|亲亲|抱一下|么么|晚安|早安|想见你|一直在/;

/** 情绪标签对关系的影响：正向拉近，负向抬高张力。 */
const MOOD_INFLUENCE: Partial<Record<MoodLabel, { goodwill?: number; trust?: number; intimacy?: number; tension?: number }>> = {
    心动: { intimacy: 1.2, goodwill: 0.6 },
    害羞: { intimacy: 0.8, goodwill: 0.4 },
    雀跃: { goodwill: 0.8 },
    安心: { trust: 0.7 },
    心疼: { intimacy: 0.5, trust: 0.4 },
    吃醋: { tension: 1.2, intimacy: 0.3 },
    生气: { tension: 2.5, trust: -0.4 },
    烦躁: { tension: 2.2 },
    委屈: { tension: 1.8, trust: -0.2 },
    低落: { tension: 1.2, trust: 0.2 },
    失落: { tension: 1.0 },
    不安: { tension: 1.4, trust: -0.3 },
    舍不得: { intimacy: 0.5 },
    想念: { intimacy: 0.4 },
};

/** 正在后台判读的角色：同一个人不重复发请求。 */
const pendingJudges = new Set<string>();

function clamp(value: number): number {
    return Math.min(100, Math.max(0, Math.round(value * 10) / 10));
}

/** 按剩余空间给增益：越满涨得越慢，避免数值飘到 100。 */
function headroomGain(base: number, value: number): number {
    return base * (1 - value / 100);
}

/** 关系指数（0-100），界面上当刻度用。 */
export function relationshipScore(values: RelationshipValues): number {
    return Math.round(computeRelationshipScore(values));
}

/** 这个角色是否开启关系系统（没配名单时视为全部开启）。 */
export function isRelationshipEnabledForCharacter(
    characterId: string,
    config: RelationshipConfig = loadRelationshipConfig(),
): boolean {
    if (!config.enabled || !characterId) return false;
    const ids = config.enabledCharacterIds;
    if (!ids) return true;
    return ids.includes(characterId);
}

/** 读取档案；不存在就按默认建一份（只给界面用，注入侧不会凭空造数据）。 */
export function ensureRelationshipState(characterId: string): RelationshipState {
    const existing = loadRelationshipState(characterId);
    if (existing) return existing;
    const created = createRelationshipState(characterId);
    saveRelationshipState(created);
    return created;
}

// 延迟引入角色存储，避免循环依赖（character-storage 不依赖本模块）。
function loadCharactersLazy(characterId: string): Character | null {
    return loadCharacters().find(item => item.id === characterId) ?? null;
}

/**
 * 从真实聊天记录里取判读依据：最近对话 + 认识时长。
 * 关系功能可能是在聊了很久之后才开启的，只靠本模块累积的摘录会把老朋友判成「刚认识」。
 */
function collectChatContext(characterId: string): { transcript: string; days: number } {
    try {
        const contacts = loadChatContacts().filter(contact => contact.characterId === characterId);
        if (contacts.length === 0) return { transcript: "", days: 0 };
        const sessions = loadChatSessions()
            .filter(session => contacts.some(contact => contact.id === session.contactId))
            .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""));
        const session = sessions[0];
        if (!session) return { transcript: "", days: 0 };
        const messages = loadChatMessages(session.id, 80)
            .filter(message => message.role === "user" || message.role === "assistant")
            .filter(message => (message.content || "").trim());
        const transcript = messages.slice(-14)
            .map(message => `${message.role === "user" ? "用户" : "TA"}：${message.content.replace(/\s+/g, " ").slice(0, 240)}`)
            .join("\n");
        const addedAt = contacts
            .map(contact => Date.parse(contact.addedAt || ""))
            .filter(value => Number.isFinite(value))
            .sort((a, b) => a - b)[0];
        const days = Number.isFinite(addedAt) ? Math.max(0, Math.round((Date.now() - addedAt) / 86_400_000)) : 0;
        return { transcript, days };
    } catch {
        return { transcript: "", days: 0 };
    }
}

// ── 关系描述：AI 判读 / 手写 ──────────────────────────────

/** 手写关系描述：写下来的就是定论，AI 判读不再覆盖（除非解锁）。 */
export function setRelationshipLabel(
    characterId: string,
    label: string,
    evidence?: string,
): RelationshipState {
    const current = ensureRelationshipState(characterId);
    const trimmed = label.trim().slice(0, 120);
    const now = Date.now();
    const changed = trimmed !== current.label;
    let next: RelationshipState = {
        ...current,
        label: trimmed,
        evidence: evidence?.trim() ? evidence.trim().slice(0, 120) : current.evidence,
        labelMeta: { at: now, source: "manual", locked: current.labelMeta?.locked },
        labelHistory: changed
            ? [...current.labelHistory, { at: now, label: trimmed, source: "manual" as const }].slice(-20)
            : current.labelHistory,
        updatedAt: now,
    };
    const character = loadCharactersLazy(characterId);
    if (character && next.personaPatchMeta?.locked !== true) {
        next = rewritePatchByTemplate(character, next, loadRelationshipConfig());
    }
    saveRelationshipState(next);
    return next;
}

/** 锁定 / 解锁关系描述：锁定后 AI 不改这句话。 */
export function setRelationshipLabelLocked(characterId: string, locked: boolean): RelationshipState {
    const current = ensureRelationshipState(characterId);
    const next: RelationshipState = {
        ...current,
        labelMeta: {
            at: current.labelMeta?.at ?? Date.now(),
            source: current.labelMeta?.source ?? "manual",
            locked,
        },
        updatedAt: Date.now(),
    };
    saveRelationshipState(next);
    return next;
}

// ── 行为描述：模板生成 ────────────────────────────────────

/** 原卡要点摘录：行为描述要挂在原设定上，不能凭空立人。 */
function coreExcerpt(character: Character, maxChars = 90): string {
    const raw = (character.personality?.trim() || character.persona?.trim() || "").replace(/\s+/g, " ");
    if (!raw) return "";
    return raw.length > maxChars ? `${raw.slice(0, maxChars)}…` : raw;
}

/** 用模板拼一份行为描述：不调模型，界面与自动重写都用它兜底。 */
export function buildTemplatePatch(character: Character, values: RelationshipValues, config: RelationshipConfig): string {
    const text = [
        `关系底色（内部参考，禁止报数，也不要复述本段）：好感 ${Math.round(values.goodwill)}、信任 ${Math.round(values.trust)}、亲密 ${Math.round(values.intimacy)}、张力 ${Math.round(values.tension)}。`,
        `现状：${describeValuesSentence(values)}`,
        "分寸：关系描述与底色冲突时以关系描述为准；底色只决定距离、语气与主动程度，不替你改身份、立场和对别人的态度。",
    ];
    const excerpt = coreExcerpt(character);
    if (config.protectCore) {
        text.push(`保持原设定不动：身份背景、价值观、口癖、说话节奏都不因这段关系改变。${excerpt ? `原设定要点：${excerpt}` : ""}`);
    } else if (excerpt) {
        text.push(`原设定要点：${excerpt}`);
    }
    return text.join("\n");
}

function patchMeta(state: RelationshipState, source: RelationshipPatchSource): RelationshipPatchMeta {
    return {
        generatedAt: Date.now(),
        label: state.label,
        signature: valueSignature(state.values),
        source,
        locked: state.personaPatchMeta?.locked,
    };
}

/** 写入一份新行为描述，并把旧的推进历史（供回滚）。 */
export function commitPatch(
    state: RelationshipState,
    text: string,
    source: RelationshipPatchSource,
): RelationshipState {
    const trimmed = text.trim();
    const history = state.personaPatch.trim()
        ? [...state.patchHistory, { at: Date.now(), label: state.label, text: state.personaPatch }].slice(-10)
        : state.patchHistory;
    return {
        ...state,
        personaPatch: trimmed,
        personaPatchMeta: patchMeta(state, source),
        patchHistory: history,
        updatedAt: Date.now(),
    };
}

/** 按当前关系描述 + 底色用模板重写行为描述。 */
export function rewritePatchByTemplate(
    character: Character,
    state: RelationshipState,
    config = loadRelationshipConfig(),
): RelationshipState {
    return commitPatch(state, buildTemplatePatch(character, state.values, config), "template");
}

/** 行为描述是否过期：没写过，或写的时候关系描述/底色档位和现在不一样。 */
export function isRelationshipPatchStale(state: RelationshipState): boolean {
    const meta = state.personaPatchMeta;
    if (!state.personaPatch.trim() || !meta) return true;
    return meta.label !== state.label || meta.signature !== valueSignature(state.values);
}

// ── 底色结算 ──────────────────────────────────────────────

/** 时间推移：张力自然消退，长期不联系则亲密回落。 */
function settleValuesByTime(state: RelationshipState, now: number): RelationshipValues {
    const elapsedDays = (now - state.lastSettleAt) / 86_400_000;
    if (elapsedDays <= 0.05) return state.values;
    const idleDays = state.lastInteractionAt > 0 ? (now - state.lastInteractionAt) / 86_400_000 : elapsedDays;
    return {
        ...state.values,
        tension: clamp(state.values.tension - TENSION_DECAY_PER_DAY * elapsedDays),
        intimacy: idleDays > INTIMACY_IDLE_DAYS
            ? clamp(state.values.intimacy - INTIMACY_DECAY_PER_DAY * (idleDays - INTIMACY_IDLE_DAYS))
            : state.values.intimacy,
    };
}

/** 一轮互动对四值的推拉。 */
function applyInteractionDeltas(values0: RelationshipValues, userText: string, assistantText: string): RelationshipValues {
    const values = { ...values0 };
    const combined = `${userText}\n${assistantText}`;

    values.goodwill = clamp(values.goodwill + headroomGain(0.8, values.goodwill));
    values.trust = clamp(values.trust + headroomGain(0.6, values.trust));
    values.intimacy = clamp(values.intimacy + headroomGain(0.5, values.intimacy));

    if (AFFECTION_PATTERN.test(combined)) {
        values.intimacy = clamp(values.intimacy + headroomGain(1.2, values.intimacy));
        values.goodwill = clamp(values.goodwill + headroomGain(0.5, values.goodwill));
        values.tension = clamp(values.tension - 0.6);
    }
    if (CONFLICT_PATTERN.test(combined)) {
        values.tension = clamp(values.tension + 7);
        values.trust = clamp(values.trust - 1);
    }
    if (SOOTHE_PATTERN.test(combined)) {
        values.tension = clamp(values.tension - 5);
        values.intimacy = clamp(values.intimacy + headroomGain(0.6, values.intimacy));
    }

    const mood = parseEmotionTag(assistantText).tag?.label;
    const influence = mood ? MOOD_INFLUENCE[mood] : undefined;
    if (influence) {
        if (influence.goodwill) values.goodwill = clamp(values.goodwill + influence.goodwill);
        if (influence.trust) values.trust = clamp(values.trust + influence.trust);
        if (influence.intimacy) values.intimacy = clamp(values.intimacy + headroomGain(influence.intimacy, values.intimacy));
        if (influence.tension) values.tension = clamp(values.tension + influence.tension);
    }
    return values;
}

/** 这一轮为什么动：给流水写一句人话，没命中就不写。 */
function describeInteraction(userText: string, assistantText: string): string {
    const combined = `${userText}\n${assistantText}`;
    const parts: string[] = [];
    if (CONFLICT_PATTERN.test(combined)) parts.push("有冲突");
    else if (SOOTHE_PATTERN.test(combined)) parts.push("和好/安抚");
    if (AFFECTION_PATTERN.test(combined)) parts.push("表达亲近");
    const mood = parseEmotionTag(assistantText).tag?.label;
    if (mood) parts.push(`情绪 ${mood}`);
    return parts.join("、");
}

/** 四值有实际变化才记一条流水（0.1 是存档精度），避免被无变化的轮次刷满。 */
function appendSettleRecord(
    state: RelationshipState,
    before: RelationshipValues,
    source: "auto" | "manual",
    note?: string,
): RelationshipSettleRecord[] {
    const after = state.values;
    const changed = (Object.keys(before) as (keyof RelationshipValues)[])
        .some(key => Math.abs(after[key] - before[key]) >= 0.1);
    if (!changed) return state.settleHistory;
    const record: RelationshipSettleRecord = {
        at: Date.now(),
        source,
        before: { ...before },
        after: { ...after },
        note: note?.trim() || undefined,
    };
    return [...state.settleHistory, record].slice(-40);
}

/** 拼一段最近对话给判读当证据。 */
function appendExcerpt(previous: string | undefined, userText: string, assistantText: string): string | undefined {
    if (!userText.trim() && !assistantText.trim()) return previous;
    const piece = `用户：${userText.trim()}\nTA：${assistantText.trim()}`;
    const merged = previous ? `${previous}\n\n${piece}` : piece;
    return merged.length > EXCERPT_LIMIT ? merged.slice(merged.length - EXCERPT_LIMIT) : merged;
}

/**
 * 主模型回复落库后调用（自动更新）：
 * 时间推演 + 这一轮互动的四值变化；底色跨档或还没判读过关系时在后台触发一次判读。
 */
export function noteRelationshipReply(params: {
    characterId: string;
    userText?: string;
    assistantText: string;
}): RelationshipState | null {
    const characterId = params.characterId;
    if (!characterId) return null;
    const config = loadRelationshipConfig();
    if (!isRelationshipEnabledForCharacter(characterId, config) || !config.autoUpdate) return null;
    const existing = loadRelationshipState(characterId);
    if (!existing) return null;

    const now = Date.now();
    const userText = params.userText || "";
    const assistantText = params.assistantText || "";
    const before = existing.values;
    const beforeSignature = valueSignature(before);
    const next: RelationshipState = {
        ...existing,
        values: applyInteractionDeltas(settleValuesByTime(existing, now), userText, assistantText),
        recentExcerpt: appendExcerpt(existing.recentExcerpt, userText, assistantText),
        interactions: existing.interactions + 1,
        lastInteractionAt: now,
        lastSettleAt: now,
        updatedAt: now,
    };
    next.settleHistory = appendSettleRecord(next, before, "auto", describeInteraction(userText, assistantText));

    saveRelationshipState(next);
    const crossedBand = valueSignature(next.values) !== beforeSignature;
    if (config.autoRewritePatch && (crossedBand || !next.label.trim())) scheduleJudge(characterId);
    return next;
}

function scheduleJudge(characterId: string): void {
    if (pendingJudges.has(characterId)) return;
    pendingJudges.add(characterId);
    // 后台判读，不阻塞这一轮回复；失败就静默保留现有描述。
    void judgeRelationship(characterId, { silent: true })
        .catch(() => null)
        .finally(() => pendingJudges.delete(characterId));
}

// ── AI 判读关系 ───────────────────────────────────────────

function stripJsonFence(text: string): string {
    const trimmed = text.trim();
    const fenced = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    if (fenced !== trimmed) return fenced.trim();
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    return start >= 0 && end > start ? trimmed.slice(start, end + 1) : trimmed;
}

type JudgeResult = {
    label: string;
    evidence?: string;
    behavior?: string;
    values?: Partial<RelationshipValues>;
};

function parseJudgeResult(text: string): JudgeResult | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stripJsonFence(text));
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const box = parsed as Record<string, unknown>;
    if (typeof box.label !== "string" || !box.label.trim()) return null;
    const rawValues = box.values;
    let values: Partial<RelationshipValues> | undefined;
    if (rawValues && typeof rawValues === "object") {
        const item = rawValues as Record<string, unknown>;
        const pick = (value: unknown): number | undefined => {
            const num = Number(value);
            return Number.isFinite(num) ? Math.min(100, Math.max(0, num)) : undefined;
        };
        const parsedValues: Partial<RelationshipValues> = {
            goodwill: pick(item.goodwill),
            trust: pick(item.trust),
            intimacy: pick(item.intimacy),
            tension: pick(item.tension),
        };
        if (Object.values(parsedValues).some(value => typeof value === "number")) values = parsedValues;
    }
    return {
        label: box.label,
        evidence: typeof box.evidence === "string" ? box.evidence : undefined,
        behavior: typeof box.behavior === "string" ? box.behavior : undefined,
        values,
    };
}

/** 调模型判读：一句话说清所有关系 + 依据 + 行为描述；失败抛错。 */
async function callJudgeAI(character: Character, state: RelationshipState, config: RelationshipConfig): Promise<JudgeResult> {
    const bindings = loadBindingConfig();
    const slot = resolveBinding(bindings, character.id, "chat");
    if (!slot.apiConfigId) throw new Error("尚未绑定 API 配置，请先在绑定设置里配置。");
    const apiConfig = loadApiConfigs().find(cfg => cfg.id === slot.apiConfigId);
    if (!apiConfig) throw new Error("绑定的 API 配置不存在。");

    const values = state.values;
    const chat = collectChatContext(character.id);
    const transcript = chat.transcript || state.recentExcerpt?.trim() || "";
    const systemPrompt = [
        `你在判断角色「${character.name}」和用户之间现在是什么关系，并写出这段关系里 TA 该怎么表现。`,
        "",
        `【原角色卡】\n${character.persona?.trim() || "（暂无）"}`,
        ...(character.personality?.trim() ? ["", `【性格】\n${character.personality.trim()}`] : []),
        "",
        `【上一版关系描述】${state.label.trim() || "（还没判读）"}`,
        ...(state.evidence?.trim() ? [`【上一版依据】${state.evidence.trim()}`] : []),
        `【关系底色】${describeValues(values)}（好感 ${Math.round(values.goodwill)}、信任 ${Math.round(values.trust)}、亲密 ${Math.round(values.intimacy)}、张力 ${Math.round(values.tension)}；禁止报数，不要写进正文）`,
        ...(chat.days > 0 ? [`【认识时长】约 ${chat.days} 天`] : []),
        `【累计互动】${state.interactions} 轮`,
        transcript ? `【最近对话】\n${transcript}` : "【最近对话】（暂无，只能依据底色与已有描述）",
        "",
        "要求：",
        "- label：只用一句话就把同时存在的关系都写进去，不要拆成多条。需要写清「身份/位置 + 亲疏」，例：师生（他是你的历史系教授），同时是恋人（刚在一起，没公开）；沈淮之的侄子，你是小叔身边的人，目前只是点头之交，但他对你有点在意",
        "- 一般 20~50 字；最多 80 字。可以并列多种关系，用逗号或分号分开；不要只写「刚认识」这类空泛判断",
        "- 判断亲疏要看【认识时长】与【累计互动】：认识很久、互动很多，就不能写成「刚认识」或「不熟」",
        "- 只写「关系」，不要把性格印象、单次态度当关系（「刚认识的长辈式客气」不是关系）",
        "- 只有最近的对话或底色给出了明确证据才改；证据不足就沿用上一版，不要凭空降级为「刚认识」",
        "- evidence：一句最直接的依据（原话或发生的事），没有就留空字符串",
        "- behavior：150~260 字，写这段关系里 TA 对{{user}}的称呼、边界与禁忌、主动性、情绪表达。多种关系并存时要写清切换（例：公开场合叫老师，私下才用名字）。以原角色卡为基准，不改身份、价值观、口癖与对别人的态度",
        "- values：按这段关系给底色，四项都是 0~100 的整数，必须给。锚点：",
        "  好感＝在意程度与想不想相处：厌恶 0~15，普通 30~45，喜欢 60~75，暗恋/热恋 75~90",
        "  信任＝敢不敢交底：陌生 10~25，熟人 40~55，交心 70~90",
        "  亲密＝实际能靠近的距离与话题深度：客套 0~20，朋友 30~45，暧昧 45~60，恋人/家人 65~85",
        "  张力＝没解开的别扭与戒备：平和 0~15，有摩擦 25~45，冷战/激烈冲突 60~90",
        "  注意：暗恋/单恋是「好感高、亲密偏低、张力中等」，不要给低好感；关系越近，信任与亲密越高",
        config.protectCore ? "- 保护核心项：不得改写角色身份与基本性格" : "- 允许微调性格表现，但不能换掉身份与基本价值观",
        "- behavior 里不要出现数值，也不要提到「关系系统/判读/补丁」这类设定词",
        '- 只输出 JSON：{"label":"","evidence":"","behavior":"","values":{"goodwill":0,"trust":0,"intimacy":0,"tension":0}}，不要任何额外文字',
    ].join("\n");

    const result = await simpleLLMCall(
        apiConfig,
        [
            { role: "system", content: systemPrompt },
            { role: "user", content: "请按上面的要求输出 JSON。" },
        ],
        { temperature: 0.4, max_tokens: 8192 },
    );
    if (result.error || !result.content?.trim()) {
        throw new Error(result.error || "模型返回了空内容，请重试。");
    }
    const parsed = parseJudgeResult(result.content);
    if (!parsed) throw new Error("模型没有返回可解析的关系判读，请重试。");
    return parsed;
}

/**
 * AI 判读给的底色：首判直接采用；之后每次最多靠近 20；
 * 手动拖过的底色按 8 的步长慢慢靠（自己的手感优先，但不至于和关系描述完全脱节）。
 */
function applyJudgedValues(
    state: RelationshipState,
    judged: Partial<RelationshipValues> | undefined,
): RelationshipState {
    if (!judged) return state;
    const source = state.valuesMeta?.source ?? "init";
    const limit = source === "init" ? 100 : source === "manual" ? 8 : 20;
    const before = state.values;
    const values: RelationshipValues = { ...before };
    let changed = false;
    for (const key of ["goodwill", "trust", "intimacy", "tension"] as (keyof RelationshipValues)[]) {
        const target = judged[key];
        if (typeof target !== "number") continue;
        const stepped = clamp(before[key] + Math.max(-limit, Math.min(limit, target - before[key])));
        values[key] = stepped;
        if (Math.abs(stepped - before[key]) >= 0.5) changed = true;
    }
    if (!changed) return state;
    const now = Date.now();
    const next: RelationshipState = {
        ...state,
        values,
        valuesMeta: { at: now, source: source === "manual" ? "manual" : "ai" },
        // 底色变了，行为描述的档位签名跟着更新，避免马上被标成过期。
        personaPatchMeta: state.personaPatchMeta
            ? { ...state.personaPatchMeta, signature: valueSignature(values) }
            : state.personaPatchMeta,
        updatedAt: now,
    };
    next.settleHistory = appendSettleRecord(next, before, "auto", "AI 判读校准");
    return next;
}

/**
 * 判读关系（一条描述涵盖所有关系）：
 * - 关系描述被锁定时只重写行为，不改那句话；
 * - 没有 API / 调用失败：静默时保留现状，手动点击时抛错。
 */
export async function judgeRelationship(
    characterId: string,
    options?: { silent?: boolean },
): Promise<RelationshipState | null> {
    const current = ensureRelationshipState(characterId);
    const character = loadCharactersLazy(characterId);
    if (!character) {
        if (options?.silent) return current;
        throw new Error("找不到这个角色。");
    }
    const config = loadRelationshipConfig();

    let judged: JudgeResult | null = null;
    let failure = "";
    try {
        judged = await callJudgeAI(character, current, config);
    } catch (error) {
        failure = error instanceof Error ? error.message : "判读失败，请重试";
    }
    if (!judged) {
        if (options?.silent) return current;
        throw new Error(failure || "判读失败，请重试");
    }

    const now = Date.now();
    const labelLocked = current.labelMeta?.locked === true;
    const nextLabel = labelLocked ? current.label : judged.label.trim().slice(0, 120);
    const changed = nextLabel !== current.label;
    let next: RelationshipState = {
        ...current,
        label: nextLabel,
        evidence: judged.evidence?.trim() ? judged.evidence.trim().slice(0, 120) : current.evidence,
        labelMeta: { at: now, source: "ai", locked: current.labelMeta?.locked },
        labelHistory: changed
            ? [...current.labelHistory, { at: now, label: nextLabel, source: "ai" as const }].slice(-20)
            : current.labelHistory,
        updatedAt: now,
    };
    const behavior = judged.behavior?.trim();
    next = behavior
        ? commitPatch(next, behavior, "ai")
        : rewritePatchByTemplate(character, next, config);
    next = applyJudgedValues(next, judged.values);
    saveRelationshipState(next);
    return next;
}

// ── 注入 ──────────────────────────────────────────────────

/**
 * 提示词注入段：关系描述 + 行为描述。
 * 没有档案或没开注入时返回空串，不占位。
 */
export function getRelationshipPromptSection(characterId: string): string {
    if (!characterId) return "";
    const config = loadRelationshipConfig();
    if (!isRelationshipEnabledForCharacter(characterId, config) || !config.injectionEnabled) return "";
    let state = loadRelationshipState(characterId);
    if (!state) return "";
    const character = loadCharactersLazy(characterId);
    // 没有行为描述时先用模板补一份；已有的不在注入时改写，跨档重写交给后台判读。
    if (!state.personaPatch.trim() && character && state.personaPatchMeta?.locked !== true) {
        state = rewritePatchByTemplate(character, state, config);
        saveRelationshipState(state);
    }
    if (!state.personaPatch.trim()) return "";
    // 关系名与依据统一由注入侧给，避免 AI 正文和模板各写一半。
    const header = [
        "【关系更新｜长期人设，优先于角色卡里旧的关系描写】",
        `你和{{user}}的关系：${describeRelationship(state)}`,
        ...(state.evidence?.trim() ? [`判读依据：${state.evidence.trim()}`] : []),
    ].join("\n");
    const text = `${header}\n\n${state.personaPatch.trim()}`;
    return text.length > config.promptMaxChars ? `${text.slice(0, config.promptMaxChars)}…` : text;
}

// ── 手动更新：界面上的直接操作 ────────────────────────────

export function setRelationshipValues(characterId: string, values: Partial<RelationshipValues>): RelationshipState {
    const current = ensureRelationshipState(characterId);
    const before = current.values;
    const merged: RelationshipValues = {
        goodwill: clamp(values.goodwill ?? current.values.goodwill),
        trust: clamp(values.trust ?? current.values.trust),
        intimacy: clamp(values.intimacy ?? current.values.intimacy),
        tension: clamp(values.tension ?? current.values.tension),
    };
    let next: RelationshipState = { ...current, values: merged, valuesMeta: { at: Date.now(), source: "manual" }, updatedAt: Date.now() };
    next.settleHistory = appendSettleRecord(next, before, "manual", "手动调整");
    const character = loadCharactersLazy(characterId);
    if (character && next.personaPatchMeta?.locked !== true) {
        next = rewritePatchByTemplate(character, next, loadRelationshipConfig());
    }
    saveRelationshipState(next);
    return next;
}

/** 手动编辑行为描述：直接存，标为 manual。 */
export function setRelationshipPatchText(characterId: string, text: string): RelationshipState {
    const current = ensureRelationshipState(characterId);
    const next = commitPatch(current, text, "manual");
    saveRelationshipState(next);
    return next;
}

/** 一键用模板重写（手动更新，不受自动开关影响）。 */
export function regeneratePatchByTemplate(characterId: string): RelationshipState | null {
    const current = loadRelationshipState(characterId);
    const character = loadCharactersLazy(characterId);
    if (!current || !character) return null;
    const next = rewritePatchByTemplate(character, current, loadRelationshipConfig());
    saveRelationshipState(next);
    return next;
}

/** 回滚到上一份行为描述（历史里有才生效）。 */
export function rollbackRelationshipPatch(characterId: string): RelationshipState | null {
    const current = loadRelationshipState(characterId);
    if (!current || current.patchHistory.length === 0) return null;
    const history = [...current.patchHistory];
    const last = history.pop()!;
    const next: RelationshipState = {
        ...current,
        personaPatch: last.text,
        personaPatchMeta: {
            generatedAt: Date.now(),
            label: current.label,
            signature: valueSignature(current.values),
            source: "manual",
            locked: current.personaPatchMeta?.locked,
        },
        patchHistory: history,
        updatedAt: Date.now(),
    };
    saveRelationshipState(next);
    return next;
}

/** 锁定 / 解锁行为描述：锁定后自动重写不再碰它，只能手动改。 */
export function setRelationshipPatchLocked(characterId: string, locked: boolean): RelationshipState {
    const current = ensureRelationshipState(characterId);
    const next: RelationshipState = {
        ...current,
        personaPatchMeta: {
            generatedAt: current.personaPatchMeta?.generatedAt ?? Date.now(),
            label: current.personaPatchMeta?.label ?? current.label,
            signature: current.personaPatchMeta?.signature ?? valueSignature(current.values),
            source: current.personaPatchMeta?.source ?? "template",
            locked,
        },
        updatedAt: Date.now(),
    };
    saveRelationshipState(next);
    return next;
}

/** 重置关系档案：清掉关系描述与行为描述，底色与流水保留。 */
export function resetRelationship(characterId: string): RelationshipState {
    const current = ensureRelationshipState(characterId);
    const fresh: RelationshipState = {
        ...createRelationshipState(characterId),
        values: current.values,
        settleHistory: current.settleHistory,
        interactions: current.interactions,
        lastInteractionAt: current.lastInteractionAt,
        lastSettleAt: current.lastSettleAt,
        recentExcerpt: current.recentExcerpt,
    };
    const character = loadCharactersLazy(characterId);
    const next = character ? rewritePatchByTemplate(character, fresh, loadRelationshipConfig()) : fresh;
    saveRelationshipState(next);
    return next;
}

/** 设置页/首次使用：把默认配置取出来给界面。 */
export function getDefaultRelationshipConfig(): RelationshipConfig {
    return { ...DEFAULT_RELATIONSHIP_CONFIG };
}
