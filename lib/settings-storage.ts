import type {
    GenerationParameterKey,
    PresetConfig,
    WorldBookConfig,
    WorldBookFolder,
    WorldBookEntry,
    RegexConfig,
    RegexRule,
    ApiConfig,
    VoiceApiConfig,
    ImageGenerationSettings,
    OpenAiImagePreset,
    BindingConfig,
    BindingSlot,
    CharacterBinding,
    Prompt,
    PromptOrderEntry,
} from "./settings-types";
import type { UserIdentity } from "@/components/settings/user-identity";
import { createBuiltinPreset, BUILTIN_PRESET_VERSION, CUSTOM_APP_PROMPT_SECTION_ID, CUSTOM_APP_PROMPT_SECTION_NAME, createEmotionStatePrompt, createChatEmotionTagPrompt, createMailboxLetterPrompt, createThinkingPrompts, isBuiltinContentSectionGroup } from "./builtin-preset";
import { resolveCompositePresets } from "./composite-preset";
import { NSFW_EXTENSION_PRESET_ID, createNsfwExtensionPreset, createNsfwFrameworkPrompts, cleanupRepeatedFormatDisclaimer, migrateNsfwExtensionContent, migrateDetailDefaultToggles, migrateThinkingDefaultToggles, ensureJailbreakHeadPlaceholder } from "./nsfw-extension-preset";
import { normalizeFaceCrop } from "./face-crop";
import {
    NOVELAI_DEFAULT_MODEL,
    NOVELAI_DEFAULT_NOISE_SCHEDULE,
    NOVELAI_DEFAULT_RESOLUTION,
    NOVELAI_DEFAULT_SAMPLER,
    NOVELAI_DEFAULT_SCALE,
    NOVELAI_DEFAULT_STEPS,
    normalizeNovelAiModel,
    normalizeNovelAiNoiseSchedule,
    normalizeNovelAiResolution,
    normalizeNovelAiSampler,
    normalizeNovelAiScale,
    normalizeNovelAiSteps,
} from "./novelai-image-config";
import { areTagsEqual, normalizePromptScopeTags, normalizeTags } from "./content-tag-utils";
import {
    readPresetsCache, writePresetsCache,
    writePresetsCacheAsync,
    readWorldBooksCache, writeWorldBooksCache,
    readRegexesCache, writeRegexesCache,
    hydrateSettingsDb,
} from "./settings-db";
import { kvGet, kvSet, kvRemove, registerKvMigration } from "./kv-db";
import { isGenerationParameterKey } from "./generation-parameters";
import { getActiveImageGenerationBindingId, getImageGenerationBindingOptions } from "./image-generation-binding";

// --- Unsupported import format detection ---
export const UNSUPPORTED_IMPORT_FORMAT = "UNSUPPORTED_IMPORT_FORMAT";

/** Preset fingerprint fields never present in our exports. */
const UNSUPPORTED_PRESET_FIELDS = [
    // API/model provider fields
    "chat_completion_source", "openai_model", "claude_model", "windowai_model",
    "reverse_proxy", "proxy_password", "mancer_model", "togetherai_model",
    "ollama_model", "preset_settings_type", "api_url_scale",
    // External generation/feature fields
    "assistant_prefill", "assistant_impersonation", "claude_use_sysprompt",
    "use_makersuite_sysprompt", "squash_system_messages", "image_inlining",
    "continue_prefill", "function_calling", "seed", "n",
];

function isUnsupportedPresetFormat(obj: Record<string, unknown>): boolean {
    return UNSUPPORTED_PRESET_FIELDS.some(f => f in obj);
}

/** World book shapes with unsupported root/entry fields. */
const UNSUPPORTED_WB_ROOT_FIELDS = ["recursiveScan", "caseSensitive", "originalData", "globalSelect"];
const UNSUPPORTED_WB_ENTRY_FIELDS = ["selectiveLogic", "secondary_keys", "extensions", "characterFilter", "vectorized"];

function isUnsupportedWorldBookFormat(obj: Record<string, unknown>): boolean {
    // Root-level external fields
    if (UNSUPPORTED_WB_ROOT_FIELDS.some(f => f in obj)) return true;
    // Dictionary entries are treated as unsupported import format
    if (obj.entries && typeof obj.entries === "object" && !Array.isArray(obj.entries)) return true;
    // Check entry-level external fields
    const entries = Array.isArray(obj.entries) ? obj.entries : (obj.entries && typeof obj.entries === "object" ? Object.values(obj.entries) : []);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (entries.length > 0 && entries.some((e: any) => e && UNSUPPORTED_WB_ENTRY_FIELDS.some(f => f in e))) return true;
    return false;
}

// --- Keys ---
const API_CONFIGS_KEY = "ai_phone_api_configs_v1";
const VOICE_CONFIGS_KEY = "ai_phone_voice_configs_v1";
const IMAGE_GENERATION_SETTINGS_KEY = "ai_phone_image_generation_settings_v1";
const BINDINGS_KEY = "ai_phone_bindings_v1";
const FOLLOW_UP_CONFIG_KEY = "ai_phone_follow_up_config_v1";
const CHAT_SEND_CONFIG_KEY = "ai_phone_chat_send_config_v1";
const USER_IDENTITIES_KEY = "ai_phone_user_identities_v1";

// Legacy key for migration
const LEGACY_OVERRIDES_KEY = "ai_phone_char_settings_v1";
registerKvMigration(API_CONFIGS_KEY);
registerKvMigration(VOICE_CONFIGS_KEY);
registerKvMigration(IMAGE_GENERATION_SETTINGS_KEY);
registerKvMigration(BINDINGS_KEY);
registerKvMigration(FOLLOW_UP_CONFIG_KEY);
registerKvMigration(CHAT_SEND_CONFIG_KEY);
registerKvMigration(USER_IDENTITIES_KEY);
registerKvMigration(LEGACY_OVERRIDES_KEY);

// --- Helpers ---
function generateId(prefix: string) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function getNow() {
    return Date.now();
}

const CUSTOM_APP_PROMPT_IDENTIFIER_PREFIX = "custom_app_";
const CUSTOM_APP_PROMPT_IDENTIFIER_SEGMENT = "_prompt_";

function isCustomAppPromptIdentifier(identifier: unknown): identifier is string {
    return typeof identifier === "string"
        && identifier.startsWith(CUSTOM_APP_PROMPT_IDENTIFIER_PREFIX)
        && identifier.includes(CUSTOM_APP_PROMPT_IDENTIFIER_SEGMENT);
}

function collectCustomAppPresetPrompts(preset: PresetConfig | null | undefined): Prompt[] {
    if (!preset) return [];
    const seen = new Set<string>();
    const prompts: Prompt[] = [];
    for (const prompt of preset.prompts ?? []) {
        if (!isCustomAppPromptIdentifier(prompt.identifier) || seen.has(prompt.identifier)) continue;
        seen.add(prompt.identifier);
        prompts.push(prompt);
    }
    return prompts;
}

function collectCustomAppPromptOrder(
    preset: PresetConfig,
    customPromptIds: Set<string>,
    customPrompts: Prompt[],
): PromptOrderEntry[] {
    const seen = new Set<string>();
    const entries: PromptOrderEntry[] = [];
    for (const entry of preset.prompt_order ?? []) {
        if (!customPromptIds.has(entry.identifier) || seen.has(entry.identifier)) continue;
        seen.add(entry.identifier);
        entries.push({ identifier: entry.identifier, enabled: entry.enabled !== false });
    }
    for (const prompt of customPrompts) {
        if (seen.has(prompt.identifier)) continue;
        seen.add(prompt.identifier);
        entries.push({ identifier: prompt.identifier, enabled: prompt.enabled !== false });
    }
    return entries;
}

function preserveCustomAppPresetPrompts(fresh: PresetConfig, previous: PresetConfig | null | undefined): PresetConfig {
    const customPrompts = collectCustomAppPresetPrompts(previous);
    if (!previous || customPrompts.length === 0) return fresh;

    const customPromptIds = new Set(customPrompts.map(prompt => prompt.identifier));
    const customOrder = collectCustomAppPromptOrder(previous, customPromptIds, customPrompts);
    const basePrompts = (fresh.prompts ?? []).filter(prompt => (
        !customPromptIds.has(prompt.identifier) && !isCustomAppPromptIdentifier(prompt.identifier)
    ));
    const baseOrder = (fresh.prompt_order ?? []).filter(entry => (
        !customPromptIds.has(entry.identifier) && !isCustomAppPromptIdentifier(entry.identifier)
    ));
    const dividerIndex = baseOrder.findIndex(entry => entry.identifier === "shortTermMemory" || entry.identifier === "chatHistory");
    // 应用市场应用条目排在通用内容区块（叙事总则等）之后，排在原有场景区块之前
    let insertIndex = dividerIndex + 1;
    for (let i = baseOrder.length - 1; i > dividerIndex; i -= 1) {
        if (isBuiltinContentSectionGroup(fresh.promptGroupMap?.[baseOrder[i].identifier])) {
            insertIndex = i + 1;
            break;
        }
    }
    const promptOrder = dividerIndex >= 0
        ? [
            ...baseOrder.slice(0, insertIndex),
            ...customOrder,
            ...baseOrder.slice(insertIndex),
        ]
        : [...baseOrder, ...customOrder];

    const promptGroupMap = {
        ...(fresh.promptGroupMap ?? {}),
        ...Object.fromEntries(customPrompts.map(prompt => [prompt.identifier, CUSTOM_APP_PROMPT_SECTION_ID])),
    };
    const promptGroups = (fresh.promptGroups ?? []).some(group => group.id === CUSTOM_APP_PROMPT_SECTION_ID)
        ? fresh.promptGroups
        : [...(fresh.promptGroups ?? []), { id: CUSTOM_APP_PROMPT_SECTION_ID, name: CUSTOM_APP_PROMPT_SECTION_NAME }];

    return {
        ...fresh,
        prompts: [...basePrompts, ...customPrompts],
        prompt_order: promptOrder,
        promptGroups,
        promptGroupMap,
    };
}


// --- Presets ──────────────────────────────────────────

/** 旧版内置预设里的摘要时间规则；只有这行还在时才做替换，避免覆盖用户自己的改法。 */
const LEGACY_SUMMARY_DATE_RULE = "- 摘要里提到的日期或星期必须写成带星期的绝对日期";
/** 旧版线下格式里「禁止输出 [内心]」的那行，需要放开以便线下拥有内心独白卡片 */
const LEGACY_INNER_FORBIDDEN_RULE = "- 禁止输出 [好感度:X]、[内心]...[/内心]、[表情包:...] 等方括号协议或状态标签。";
/** 上一版迁移误加的「状态值供系统记录」提示：线下并不读取状态值，遇到就删掉 */
const LEGACY_OFFLINE_STATE_NOTE = "线下正文之外仍按需输出状态值标签供系统记录";
/** 上一版迁移写入的过渡版禁令行，统一升级为当前文案 */
const LEGACY_INNER_BAN_V1 = "- 除 [内心]…[/内心] 外，禁止输出 [好感度:X]、[表情包:...] 等方括号协议或状态标签。";
const OFFLINE_STATE_BAN_RULE = "- 除 [内心]…[/内心] 外，禁止输出 [好感度:X]、[占有欲:X]、[焦虑值:X]、[表情包:...] 等方括号协议或状态标签（线下不读取状态值）。";

const BUILTIN_SUMMARY_TIME_RULES = [
    "- 摘要开头禁止出现日期或时间：本轮时间由系统单独标注，再写一遍就是重复。",
    "- 摘要里出现的其它日期或时刻（约定、安排、回忆、几天后的事）必须同时写绝对日期与时间点，例如「2026-12-12（周六）15:00」，不能只写「周六」「明天」「三点」。",
    "- 以本轮为基准的相对说法（当天、前一天、两天后）可以保留；跨时段用「从深夜到凌晨」这类描述，不要补写具体时刻。",
];

const OFFLINE_INNER_MARKER = "[内心]…[/内心]：以";
/** 线下格式里的情绪标签要求：老预设缺这一行时补上（只加单聊线下）。 */
const OFFLINE_EMOTION_TAG_MARKER = "[情绪:标签|强度|原因]";
const OFFLINE_EMOTION_ANCHOR = "- 不要在 XML 外输出任何解释、标题、Markdown 或额外文本。";
const OFFLINE_EMOTION_TAG_RULE = "- 在 <content> 正文的最后另起一行输出情绪标签行 [情绪:标签|强度|原因]（标签、强度、原因的写法同线上聊天）；这一行会被系统取走，不要写进摘要，也不要解释它。";
/** 群聊格式里的情绪标签要求：每个发言角色各自一行。 */
const GROUP_EMOTION_TAG_MARKER = "每个发言角色在自己那块消息的最后另起一行输出";
const GROUP_EMOTION_TAG_RULE = "- 每个发言角色在自己那块消息的最后另起一行输出 [情绪:标签|强度|原因]（标签取白名单词、强度 0-100、原因不超过 20 字）；这一行会被系统取走，不要写进摘要或状态值，也不要解释它。";
const GROUP_EMOTION_TAG_ANCHOR = "{{statusRegionSection}}";

function indentOf(line: string): string {
    return line.slice(0, line.length - line.trimStart().length);
}

/** 逐行升级单条预设正文：摘要时间规则、线下内心独白要求。 */
function migratePromptContent(content: string): string {
    const nextLines: string[] = [];
    for (const rawLine of content.split("\n")) {
        const trimmed = rawLine.trim();
        const indent = indentOf(rawLine);
        if (trimmed.startsWith(LEGACY_SUMMARY_DATE_RULE)) {
            BUILTIN_SUMMARY_TIME_RULES.forEach(rule => nextLines.push(`${indent}${rule}`));
            continue;
        }
        if (trimmed === LEGACY_INNER_FORBIDDEN_RULE || trimmed === LEGACY_INNER_BAN_V1) {
            nextLines.push(`${indent}${OFFLINE_STATE_BAN_RULE}`);
            continue;
        }
        // 上一轮迁移写进去的旧提示：直接丢弃
        if (trimmed.includes(LEGACY_OFFLINE_STATE_NOTE)) continue;
        nextLines.push(
            rawLine
                .replace("、不复述本条事件自身的时间（系统会单独标注）", "")
                .replace("、不复述本条事件自身的时间", ""),
        );
        // 线下格式缺「[内心] 要求」时补上（单聊与群聊的摘要行不同，分别处理）
        if (!content.includes(OFFLINE_INNER_MARKER)) {
            if (trimmed.includes("<{{offlineSummaryTag}}> 中写本轮互动")) {
                nextLines.push(`${indent}- 摘要之前必须单独输出一行 [内心]…[/内心]：以{{char}}第一人称写本轮没说出口的心理（60–120 字），要具体、有拉扯感，不要写成对措辞的解释或回复计划。`);
            } else if (trimmed.includes("<{{offlineSummaryTag}}> 中写本轮群体互动")) {
                nextLines.push(`${indent}- 摘要之前必须单独输出一行 [内心]…[/内心]：以本轮主要出场角色第一人称写没说出口的心理（60–120 字），只写一位主视角角色，不要为每个成员各写一份。`);
            }
        }
    }
    const joined = nextLines.join("\n");
    // 单聊线下格式缺情绪标签要求时补上（群聊线下不读这一行，避免多角色混淆）
    if (joined.includes("<chat_offline_format>") && !joined.includes(OFFLINE_EMOTION_TAG_MARKER)) {
        return joined.replace(OFFLINE_EMOTION_ANCHOR, `${OFFLINE_EMOTION_ANCHOR}\n${OFFLINE_EMOTION_TAG_RULE}`);
    }
    // 群聊线上格式：每个发言角色各自输出一行情绪标签
    if (joined.includes("<group_chat_format>") && !joined.includes(GROUP_EMOTION_TAG_MARKER)) {
        return joined.replace(GROUP_EMOTION_TAG_ANCHOR, `${GROUP_EMOTION_TAG_ANCHOR}\n${GROUP_EMOTION_TAG_RULE}`);
    }
    return joined;
}

/** 把内置预设升级到当前文案；返回是否发生了修改。 */
function migrateBuiltinSummaryTimeRules(preset: PresetConfig): boolean {
    let changed = false;
    const prompts = (preset.prompts ?? []).map(prompt => {
        if (typeof prompt.content !== "string" || !prompt.content.trim()) return prompt;
        const next = migratePromptContent(prompt.content);
        if (next === prompt.content) return prompt;
        changed = true;
        return { ...prompt, content: next };
    });
    if (changed) preset.prompts = prompts;
    return changed;
}

/** 角色日记不再输出待办块：从内置预设旧版「角色写日记」条目里摘掉 todo 说明与示例。 */
const LEGACY_JOURNAL_TODO_RULE = "- todo 表示待办或完成事项清单，items 里 done=true 为已完成，done=false 为待办";
const LEGACY_JOURNAL_TODO_JSON = '{"type":"todo","title":"待办","items":[{"text":"事项","done":false}]},';

function migrateBuiltinJournalNoTodo(preset: PresetConfig): boolean {
    let changed = false;
    const prompts = (preset.prompts ?? []).map(prompt => {
        if (typeof prompt.content !== "string") return prompt;
        if (!prompt.content.includes(LEGACY_JOURNAL_TODO_RULE) && !prompt.content.includes(LEGACY_JOURNAL_TODO_JSON)) return prompt;
        const next = prompt.content
            .split("\n")
            .filter(line => line.trim() !== LEGACY_JOURNAL_TODO_RULE)
            .join("\n")
            .replace(LEGACY_JOURNAL_TODO_JSON, "");
        if (next === prompt.content) return prompt;
        changed = true;
        return { ...prompt, content: next };
    });
    if (changed) preset.prompts = prompts;
    return changed;
}

/**
 * 给内置预设补上情绪系统的两个条目（不升版本，避免冲掉用户对内置预设的其它改动）：
 * - emotionState：角色情绪注入位，排在 worldState 之后、memoryCore 之前
 * - chat_emotion_tag：线上聊天的情绪标签契约，排在 chat_output_format 之后
 */
function migrateBuiltinEmotionEntries(preset: PresetConfig): boolean {
    const prompts = [...(preset.prompts ?? [])];
    const order = [...(preset.prompt_order ?? [])];
    let changed = false;

    if (!prompts.some(prompt => prompt.identifier === "emotionState")) {
        const worldIdx = order.findIndex(entry => entry.identifier === "worldState");
        const memoryIdx = order.findIndex(entry => entry.identifier === "memoryCore");
        const insertAt = worldIdx >= 0 ? worldIdx + 1 : memoryIdx >= 0 ? memoryIdx : 0;
        order.splice(insertAt, 0, { identifier: "emotionState", enabled: true });
        const promptIdx = prompts.findIndex(prompt => prompt.identifier === "memoryCore");
        prompts.splice(promptIdx >= 0 ? promptIdx : prompts.length, 0, createEmotionStatePrompt());
        changed = true;
    }

    if (!prompts.some(prompt => prompt.identifier === "chat_emotion_tag")) {
        const outputIdx = order.findIndex(entry => entry.identifier === "chat_output_format");
        order.splice(outputIdx >= 0 ? outputIdx + 1 : order.length, 0, { identifier: "chat_emotion_tag", enabled: true });
        const promptIdx = prompts.findIndex(prompt => prompt.identifier === "chat_blacklist");
        prompts.splice(promptIdx >= 0 ? promptIdx : prompts.length, 0, createChatEmotionTagPrompt());
        changed = true;
    }

    if (!changed) return false;
    preset.prompts = prompts;
    preset.prompt_order = order;
    return true;
}

/** 给内置预设补上信箱写信提示词条目（不升版本，避免冲掉用户对内置预设的其它改动） */
function migrateBuiltinMailboxPrompt(preset: PresetConfig): boolean {
    const prompts = [...(preset.prompts ?? [])];
    const order = [...(preset.prompt_order ?? [])];
    let changed = false;
    if (!prompts.some(prompt => prompt.identifier === "mailbox_letter_generation")) {
        const journalIdx = prompts.findIndex(prompt => prompt.identifier === "journal_resonance_voice");
        prompts.splice(journalIdx >= 0 ? journalIdx + 1 : prompts.length, 0, createMailboxLetterPrompt());
        changed = true;
    } else {
        // 早期版本把它标成了独立「信箱」应用：并回日记簿，与其它日记簿条目归在一起
        const promptIdx = prompts.findIndex(prompt => prompt.identifier === "mailbox_letter_generation");
        const mailboxPrompt = prompts[promptIdx];
        const tagSets = mailboxPrompt.tags && areTagsEqual(mailboxPrompt.tags, ["mailbox", "letters"]);
        const needsName = mailboxPrompt.name === "▸ 信箱 · 角色写信";
        if (tagSets || needsName) {
            prompts[promptIdx] = {
                ...mailboxPrompt,
                name: needsName ? "▸ 日记簿 · 角色写信" : mailboxPrompt.name,
                tags: tagSets ? ["journal", "mailbox"] : mailboxPrompt.tags,
            };
            changed = true;
        }
    }
    if (!order.some(entry => entry.identifier === "mailbox_letter_generation")) {
        const orderIdx = order.findIndex(entry => entry.identifier === "journal_resonance_voice");
        order.splice(orderIdx >= 0 ? orderIdx + 1 : order.length, 0, { identifier: "mailbox_letter_generation", enabled: true });
        changed = true;
    }
    if (!changed) return false;
    preset.prompts = prompts;
    preset.prompt_order = order;
    return true;
}

/**
 * 内置预设思考链升级（不升版本，保留用户改动）：
 * 1) 思考链适用范围补上线上文字聊天与群聊文字聊天；
 * 2) 旧版要求「以角色第一人称写思维链」的文案改为「分步分析」，避免思考过程变成角色内心独白。
 */
const LEGACY_THINKING_SCOPE = JSON.stringify([["story"], ["chat", "offline"], ["group_chat", "offline"]]);
const THINKING_PROMPT_ID_SET = new Set([
    "thinking_perspective",
    "thinking_chain_light",
    "thinking_chain_full",
    "thinking_scene_goals",
]);
const THINKING_LINE_MIGRATIONS: Array<[string, string]> = [
    [
        "- 剧情与线下模式：在思维链中以{{char}}的第一人称和立场思考，做出符合人设与当下情境的反应；不替{{user}}思考、决定或预写{{user}}的回应。",
        "- 剧情与线下模式：站在{{char}}的立场、只凭{{char}}已知的信息判断，做出符合人设与当下情境的反应；不替{{user}}思考、决定或预写{{user}}的回应。",
    ],
    [
        "- 思考只在内部完成，不输出思考过程；若当前场景明确要求用指定标签（如 <thinking>）输出思考过程，则把思考写进该标签块。",
        "- 思考按步骤简明分析，不写成角色第一人称的内心独白、台词或正文；思考只在内部完成，不输出思考过程，若当前场景明确要求用指定标签（如 <thinking>）输出思考过程，则把思考步骤写进该标签块。",
    ],
    [
        "- 输出前先在内部按顺序过一遍：读懂{{user}}本轮输入 → 确认当前场景、在场角色与关系 → 定下本轮要达成的目标 → 核对视角、人称与禁用项 → 再正式输出。",
        "- 输出前先按顺序过一遍：①读懂{{user}}本轮输入与意图 → ②确认当前场景、在场角色与关系 → ③定下本轮要达成的目标 → ④核对视角、人称与禁用项 → 再正式输出。\n- 你的思考/推理过程（无论是否用 <thinking> 标签展示）都按这四个步骤逐项写清判断依据，每步一两句即可；用简体中文、分析口吻，不要写成角色第一人称的内心独白、台词或连续小作文。",
    ],
    [
        "- 输出前先在内部按顺序过一遍：①读懂{{user}}本轮输入与意图 → ②确认当前场景、在场角色与关系 → ③定下本轮要达成的目标 → ④核对视角、人称与禁用项 → 再正式输出。\n- 思考写成简明的分步分析（每一步用一两句写清判断依据即可），不要写成角色第一人称的内心独白、台词或连续小作文。",
        "- 输出前先按顺序过一遍：①读懂{{user}}本轮输入与意图 → ②确认当前场景、在场角色与关系 → ③定下本轮要达成的目标 → ④核对视角、人称与禁用项 → 再正式输出。\n- 你的思考/推理过程（无论是否用 <thinking> 标签展示）都按这四个步骤逐项写清判断依据，每步一两句即可；用简体中文、分析口吻，不要写成角色第一人称的内心独白、台词或连续小作文。",
    ],
    [
        "- 动笔前在内部依次确认：读懂{{user}}本轮输入 → 确认场景、在场角色与关系 → 定下本轮目标 → 核对视角、人称与禁用项 → 检查是否复述了前文或{{user}}刚说过的话 → 估算本轮推进速度（不抢跑、不原地打转） → 想好结尾落在哪个动作、对白或画面上 → 再正式输出。",
        "- 动笔前依次确认：①读懂{{user}}本轮输入与意图 → ②确认场景、在场角色与关系 → ③定下本轮目标 → ④核对视角、人称与禁用项 → ⑤检查是否复述了前文或{{user}}刚说过的话 → ⑥估算本轮推进速度（不抢跑、不原地打转） → ⑦想好结尾落在哪个动作、对白或画面上 → 再正式输出。\n- 你的思考/推理过程（无论是否用 <thinking> 标签展示）都按这些步骤逐项写清判断依据，每步一两句即可；用简体中文、分析口吻，不要写成角色第一人称的内心独白、台词或连续小作文。",
    ],
    [
        "- 动笔前在内部依次确认：①读懂{{user}}本轮输入与意图 → ②确认场景、在场角色与关系 → ③定下本轮目标 → ④核对视角、人称与禁用项 → ⑤检查是否复述了前文或{{user}}刚说过的话 → ⑥估算本轮推进速度（不抢跑、不原地打转） → ⑦想好结尾落在哪个动作、对白或画面上 → 再正式输出。\n- 思考写成简明的分步分析（每一步用一两句写清判断依据即可），不要写成角色第一人称的内心独白、台词或连续小作文。",
        "- 动笔前依次确认：①读懂{{user}}本轮输入与意图 → ②确认场景、在场角色与关系 → ③定下本轮目标 → ④核对视角、人称与禁用项 → ⑤检查是否复述了前文或{{user}}刚说过的话 → ⑥估算本轮推进速度（不抢跑、不原地打转） → ⑦想好结尾落在哪个动作、对白或画面上 → 再正式输出。\n- 你的思考/推理过程（无论是否用 <thinking> 标签展示）都按这些步骤逐项写清判断依据，每步一两句即可；用简体中文、分析口吻，不要写成角色第一人称的内心独白、台词或连续小作文。",
    ],
    [
        "- 三个答案只从当前设定、人物关系和{{user}}本轮输入里得出，不临时加设定或凭空制造冲突。",
        "- 三个答案只从当前设定、人物关系和{{user}}本轮输入里得出，不临时加设定或凭空制造冲突；用简体中文简短作答，不要写成长段内心戏。",
    ],
    [
        "- 三个答案只从当前设定、人物关系和{{user}}本轮输入里得出，不临时加设定或凭空制造冲突；用简短分析句作答，不要写成长段内心戏。",
        "- 三个答案只从当前设定、人物关系和{{user}}本轮输入里得出，不临时加设定或凭空制造冲突；用简体中文简短作答，不要写成长段内心戏。",
    ],
    [
        "- 每次动笔前在内部回答三个问题：{{char}}此刻想要什么；挡在他面前的是什么；这一轮结束时局面有什么具体变化。",
        "- 每次动笔前回答三个问题：{{char}}此刻想要什么；挡在他面前的是什么；这一轮结束时局面有什么具体变化。",
    ],
    [
        "- 思考写成简明的分步分析（每一步用一两句写清判断依据即可），不要写成角色第一人称的内心独白、台词或连续小作文。",
        "- 你的思考/推理过程（无论是否用 <thinking> 标签展示）都按这些步骤逐项写清判断依据，每步一两句即可；用简体中文、分析口吻，不要写成角色第一人称的内心独白、台词或连续小作文。",
    ],
    [
        "在你的思维链中，必须以{{char}}第一人称思考，做出符合其人设及现实逻辑的反应。",
        "在你的思维链中，以{{char}}的立场和已知信息判断，做出符合其人设及现实逻辑的反应；思考按启用的思维链步骤简明分析，不要写成角色第一人称的内心独白或台词。",
    ],
];

function migrateBuiltinThinkingPrompts(preset: PresetConfig): boolean {
    const freshScopeById = new Map(createThinkingPrompts().map(prompt => [prompt.identifier, prompt.scopeTags]));
    let changed = false;
    const prompts = (preset.prompts ?? []).map(prompt => {
        if (typeof prompt.content !== "string") return prompt;
        let next = prompt;
        if (THINKING_PROMPT_ID_SET.has(prompt.identifier)
            && Array.isArray(prompt.scopeTags)
            && JSON.stringify(prompt.scopeTags) === LEGACY_THINKING_SCOPE) {
            const scopeTags = freshScopeById.get(prompt.identifier);
            if (scopeTags) {
                next = { ...next, scopeTags };
                changed = true;
            }
        }
        let content = next.content;
        for (const [from, to] of THINKING_LINE_MIGRATIONS) {
            if (content.includes(from)) content = content.split(from).join(to);
        }
        if (content !== next.content) {
            next = { ...next, content };
            changed = true;
        }
        return next;
    });
    if (changed) preset.prompts = prompts;
    return changed;
}

/** 已下线或未使用的内置条目：清掉旧预设里仍残留的对应 prompt。 */
const OBSOLETE_BUILTIN_PROMPT_IDS = new Set([
    "journal_peek_reaction",
    "diary_entry_generation",
    "diary_notewall_generation",
    "diary_notewall_reply",
]);

function stripRemovedDiaryPrompts(preset: PresetConfig): boolean {
    const removed = new Set<string>();
    const prompts = (preset.prompts ?? []).filter(prompt => {
        const tags = normalizePromptScopeTags(prompt.tags) ?? [];
        const obsolete = OBSOLETE_BUILTIN_PROMPT_IDS.has(prompt.identifier)
            || tags.includes("diary")
            || prompt.featureTag === "diary";
        if (obsolete) removed.add(prompt.identifier);
        return !obsolete;
    });
    if (removed.size === 0) return false;
    preset.prompts = prompts;
    preset.prompt_order = (preset.prompt_order ?? []).filter(entry => !removed.has(entry.identifier));
    if (preset.promptGroupMap) {
        const nextMap = { ...preset.promptGroupMap };
        for (const identifier of removed) delete nextMap[identifier];
        preset.promptGroupMap = nextMap;
    }
    return true;
}

const NSFW_EXTENSION_PRESET_SEED_KEY = "nsfw_extension_preset_seeded_v1";
const NSFW_EXTENSION_DETAIL_DEFAULTS_KEY = "nsfw_extension_detail_defaults_v1";
const NSFW_EXTENSION_THINKING_DEFAULTS_KEY = "nsfw_extension_thinking_defaults_v1";

/** 首次加载时把 NSFW/破限扩展预设作为普通用户预设加入列表；只播种一次，用户删除后不会复活。
 *  已存在时补齐后来新增的空白框架条目（只补缺失项，不覆盖用户自己写的内容）。 */
function seedNsfwExtensionPreset(presets: PresetConfig[]): boolean {
    const existing = presets.find(p => p.id === NSFW_EXTENSION_PRESET_ID);
    if (!existing) {
        if (kvGet(NSFW_EXTENSION_PRESET_SEED_KEY)) return false;
        kvSet(NSFW_EXTENSION_PRESET_SEED_KEY, "1");
        presets.push(createNsfwExtensionPreset());
        return true;
    }
    if (!kvGet(NSFW_EXTENSION_PRESET_SEED_KEY)) kvSet(NSFW_EXTENSION_PRESET_SEED_KEY, "1");
    let changed = cleanupRepeatedFormatDisclaimer(existing);
    if (migrateNsfwExtensionContent(existing)) changed = true;
    if (ensureJailbreakHeadPlaceholder(existing)) changed = true;
    if (!kvGet(NSFW_EXTENSION_DETAIL_DEFAULTS_KEY)) {
        if (migrateDetailDefaultToggles(existing)) changed = true;
        kvSet(NSFW_EXTENSION_DETAIL_DEFAULTS_KEY, "1");
    }
    if (!kvGet(NSFW_EXTENSION_THINKING_DEFAULTS_KEY)) {
        if (migrateThinkingDefaultToggles(existing)) changed = true;
        kvSet(NSFW_EXTENSION_THINKING_DEFAULTS_KEY, "1");
    }
    const missing = createNsfwFrameworkPrompts()
        .filter(prompt => !(existing.prompts ?? []).some(item => item.identifier === prompt.identifier));
    if (missing.length === 0) return changed;
    const mapping = existing.promptGroupMap ?? {};
    const order = [...(existing.prompt_order ?? [])];
    let insertAt = order.findIndex(entry => entry.identifier === "nsfw_custom_entry");
    if (insertAt >= 0) {
        insertAt += 1;
    } else {
        insertAt = order.length;
        for (let i = order.length - 1; i >= 0; i -= 1) {
            if (mapping[order[i].identifier] === "section_nsfw") {
                insertAt = i + 1;
                break;
            }
        }
    }
    order.splice(insertAt, 0, ...missing.map(prompt => ({ identifier: prompt.identifier, enabled: prompt.enabled })));
    existing.prompts = [...(existing.prompts ?? []), ...missing];
    existing.prompt_order = order;
    existing.promptGroupMap = {
        ...mapping,
        ...Object.fromEntries(missing.map(prompt => [prompt.identifier, "section_nsfw"])),
    };
    existing.updatedAt = Date.now();
    changed = true;
    return changed;
}

export function loadPresets(): PresetConfig[] {
    if (typeof window === "undefined") return [];
    try {
        const cachedPresets = readPresetsCache();
        const presets: PresetConfig[] = cachedPresets.map(stripDeprecatedPresetFields);
        let shouldPersistCleanup = JSON.stringify(cachedPresets) !== JSON.stringify(presets);

        // Ensure built-in preset exists and is up-to-date
        const existingBuiltin = presets.find(p => p.builtIn);
        if (!existingBuiltin) {
            const builtin = createBuiltinPreset();
            presets.unshift(builtin);
            savePresets(presets);
            shouldPersistCleanup = false;
        } else if ((existingBuiltin.builtInVersion ?? 0) < BUILTIN_PRESET_VERSION) {
            const fresh = preserveCustomAppPresetPrompts(createBuiltinPreset(), existingBuiltin);
            fresh.id = existingBuiltin.id;
            const idx = presets.indexOf(existingBuiltin);
            presets[idx] = fresh;
            savePresets(presets);
            shouldPersistCleanup = false;
        }

        // 内置预设的摘要时间规则升级：只在旧文案还在时替换，保留用户对其它条目的修改。
        const builtinTarget = presets.find(p => p.builtIn);
        const contentMigrated = builtinTarget ? migrateBuiltinSummaryTimeRules(builtinTarget) : false;
        const emotionMigrated = builtinTarget ? migrateBuiltinEmotionEntries(builtinTarget) : false;
        const mailboxMigrated = builtinTarget ? migrateBuiltinMailboxPrompt(builtinTarget) : false;
        const journalMigrated = builtinTarget ? migrateBuiltinJournalNoTodo(builtinTarget) : false;
        const thinkingMigrated = builtinTarget ? migrateBuiltinThinkingPrompts(builtinTarget) : false;
        if (builtinTarget && (contentMigrated || emotionMigrated || mailboxMigrated || journalMigrated || thinkingMigrated)) {
            savePresets(presets);
            shouldPersistCleanup = false;
        } else if (shouldPersistCleanup) {
            savePresets(presets);
        }

        const removedDiaryPrompts = presets.reduce(
            (changed, preset) => stripRemovedDiaryPrompts(preset) || changed,
            false,
        );
        if (removedDiaryPrompts) savePresets(presets);

        if (seedNsfwExtensionPreset(presets)) savePresets(presets);

        return resolveCompositePresets(presets);
    } catch {
        return [];
    }
}

/** Reset the built-in preset to factory defaults. */
export function resetBuiltinPreset(): void {
    const presets = loadPresets();
    const idx = presets.findIndex(p => p.builtIn);
    const previous = idx >= 0 ? presets[idx] : null;
    const fresh = preserveCustomAppPresetPrompts(createBuiltinPreset(), previous);
    if (idx >= 0) {
        fresh.id = presets[idx].id; // preserve ID to avoid binding breakage
        presets[idx] = fresh;
    } else {
        presets.unshift(fresh);
    }
    savePresets(presets);
}

/** 把采样参数规整到 2 位小数，保留 undefined（泛型保持原字段的可选性）。 */
function round2<T extends number | undefined>(value: T): T {
    return (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) / 100 : value) as T;
}

function stripDeprecatedPresetFields(preset: PresetConfig & { fold_tags?: unknown }): PresetConfig {
    const { fold_tags: _foldTags, ...rest } = preset;
    return {
        ...rest,
        // 采样浮点参数规整为 2 位小数：滑块 step="any" 会产生 1.7000000000000002 这类长浮点，
        // 这里在加载时一并清洗老数据（loadPresets 的 shouldPersistCleanup 会自动回写）。
        temperature: round2(rest.temperature),
        top_p: round2(rest.top_p),
        min_p: round2(rest.min_p),
        top_a: round2(rest.top_a),
        repetition_penalty: round2(rest.repetition_penalty),
        frequency_penalty: round2(rest.frequency_penalty),
        presence_penalty: round2(rest.presence_penalty),
        prompts: rest.prompts.map(({ injection_order: _injectionOrder, ...prompt }) => normalizePresetPromptScope(prompt)),
        // 老数据里可能只有 prompts 没有 prompt_order（早期新建/导入的预设）。
        // 这里按数组顺序补齐：界面和组装器从此读的是同一份顺序表。
        prompt_order: rest.prompt_order?.length
            ? rest.prompt_order
            : rest.prompts.map(p => ({ identifier: p.identifier, enabled: p.enabled })),
    };
}

function normalizePresetPromptScope(prompt: Prompt): Prompt {
    const legacyTags = prompt.tags && prompt.tags.length > 0
        ? prompt.tags
        : [
            ...(prompt.featureTag ? [prompt.featureTag] : []),
            ...(prompt.followUpOnly ? (prompt.featureTag ? ["followup"] : ["chat", "followup"]) : []),
        ];
    const normalizedTags = normalizePromptScopeTags(legacyTags);
    const rawScopeTags = prompt.scopeTags;
    const scopeTags: string[][] = [];
    if (Array.isArray(rawScopeTags)) {
        for (const raw of rawScopeTags) {
            const normalized = normalizePromptScopeTags(raw);
            if (normalized && !scopeTags.some(set => areTagsEqual(set, normalized))) scopeTags.push(normalized);
        }
    }
    // 保留显式空数组（表示“取消全部范围/不注入”），与未设置的“通用”区分开
    const normalizedScopeTags = Array.isArray(rawScopeTags)
        ? (rawScopeTags.length === 0 ? [] : (scopeTags.length > 0 ? scopeTags : undefined))
        : undefined;
    return {
        ...prompt,
        tags: normalizedTags,
        scopeTags: normalizedScopeTags,
        featureTag: undefined,
        followUpOnly: undefined,
    };
}

export function savePresets(presets: PresetConfig[]): void {
    if (typeof window === "undefined") return;
    writePresetsCache(resolveCompositePresets(presets).map(stripDeprecatedPresetFields));
    // 统一变更通知：预设管理器直接编辑保存此前不发事件，挂载中的聊天页（流式预览
    // 标签配置等）拿不到新配置，最终清洗按新预设、预览按旧预设。监听方刷新是幂等的。
    window.dispatchEvent(new CustomEvent("settings-presets-updated"));
}

export async function savePresetsAsync(presets: PresetConfig[]): Promise<void> {
    if (typeof window === "undefined") return;
    await writePresetsCacheAsync(resolveCompositePresets(presets).map(stripDeprecatedPresetFields));
    window.dispatchEvent(new CustomEvent("settings-presets-updated"));
}

export async function ensureSettingsStorageHydrated(): Promise<void> {
    await hydrateSettingsDb();
}

export function createPreset(name: string): PresetConfig {
    const now = getNow();
    return {
        id: generateId("preset"),
        name,
        description: "",
        createdAt: now,
        updatedAt: now,
        temperature: 1,
        top_p: 1,
        top_k: 0,
        frequency_penalty: 0,
        presence_penalty: 0,
        repetition_penalty: 1,
        openai_max_tokens: 0,
        openai_max_context: 100000,
        prompts: [],
        // 新建预设从第一天起就带上顺序表，避免出现「有条目但没有 order」的中间态
        prompt_order: [],
    };
}

export function parsePresetFromJson(text: string, fallbackName: string = "导入的预设"): PresetConfig | null {
    try {
        const obj = JSON.parse(text);
        if (!obj || typeof obj !== "object") return null;

        if (isUnsupportedPresetFormat(obj)) throw new Error(UNSUPPORTED_IMPORT_FORMAT);

        const preset = createPreset(obj.name || fallbackName);

        // Extract basic fields
        if (typeof obj.temperature === "number") preset.temperature = obj.temperature;
        if (typeof obj.top_p === "number") preset.top_p = obj.top_p;
        if (typeof obj.top_k === "number") preset.top_k = obj.top_k;
        if (typeof obj.frequency_penalty === "number") preset.frequency_penalty = obj.frequency_penalty;
        if (typeof obj.presence_penalty === "number") preset.presence_penalty = obj.presence_penalty;
        if (typeof obj.repetition_penalty === "number") preset.repetition_penalty = obj.repetition_penalty;
        if (typeof obj.openai_max_tokens === "number") preset.openai_max_tokens = obj.openai_max_tokens;
        if (typeof obj.openai_max_context === "number") preset.openai_max_context = obj.openai_max_context;
        if (Array.isArray(obj.enabled_generation_parameters)) {
            preset.enabled_generation_parameters = Array.from(
                new Set<GenerationParameterKey>(obj.enabled_generation_parameters.filter(isGenerationParameterKey)),
            );
        }
        // New preset globals
        if (typeof obj.top_a === "number") preset.top_a = obj.top_a;
        if (typeof obj.min_p === "number") preset.min_p = obj.min_p;
        if (typeof obj.wrap_in_quotes === "boolean") preset.wrap_in_quotes = obj.wrap_in_quotes;
        if (typeof obj.names_behavior === "number") preset.names_behavior = obj.names_behavior;
        if (typeof obj.send_if_empty === "string") preset.send_if_empty = obj.send_if_empty;
        if (typeof obj.impersonation_prompt === "string") preset.impersonation_prompt = obj.impersonation_prompt;
        if (typeof obj.new_chat_prompt === "string") preset.new_chat_prompt = obj.new_chat_prompt;
        if (typeof obj.new_group_chat_prompt === "string") preset.new_group_chat_prompt = obj.new_group_chat_prompt;
        if (typeof obj.new_example_chat_prompt === "string") preset.new_example_chat_prompt = obj.new_example_chat_prompt;
        if (typeof obj.continue_nudge_prompt === "string") preset.continue_nudge_prompt = obj.continue_nudge_prompt;
        if (typeof obj.group_nudge_prompt === "string") preset.group_nudge_prompt = obj.group_nudge_prompt;
        if (typeof obj.bias_preset_selected === "string") preset.bias_preset_selected = obj.bias_preset_selected;
        if (typeof obj.max_context_unlocked === "boolean") preset.max_context_unlocked = obj.max_context_unlocked;
        if (typeof obj.wi_format === "string") preset.wi_format = obj.wi_format;
        if (typeof obj.scenario_format === "string") preset.scenario_format = obj.scenario_format;
        if (typeof obj.personality_format === "string") preset.personality_format = obj.personality_format;
        // 思维链标签解析（导出走整对象展开，导入这里必须逐项接住，否则配置静默丢失）
        if (typeof obj.online_thinking_enabled === "boolean") preset.online_thinking_enabled = obj.online_thinking_enabled;
        if (typeof obj.offline_thinking_enabled === "boolean") preset.offline_thinking_enabled = obj.offline_thinking_enabled;
        // 条目分组（仅展示用，导出走整对象展开，导入这里需要接住）
        if (Array.isArray(obj.promptGroups)) {
            preset.promptGroups = obj.promptGroups
                .filter((group: unknown): group is { id?: unknown; name?: unknown } => !!group && typeof group === "object")
                .map((group: { id?: unknown; name?: unknown }) => ({
                    id: String(group.id || `group_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
                    name: String(group.name || "分组"),
                }));
        }
        if (obj.promptGroupMap && typeof obj.promptGroupMap === "object" && !Array.isArray(obj.promptGroupMap)) {
            preset.promptGroupMap = Object.fromEntries(
                Object.entries(obj.promptGroupMap as Record<string, unknown>)
                    .filter(([, groupId]) => typeof groupId === "string"),
            ) as Record<string, string>;
        }
        // 条目单选组（同组只允许开一条）
        if (Array.isArray(obj.promptChoiceGroups)) {
            preset.promptChoiceGroups = (obj.promptChoiceGroups as unknown[])
                .filter((group: unknown): group is { id?: unknown; name?: unknown; identifiers?: unknown } => !!group && typeof group === "object")
                .map((group, index) => ({
                    id: String(group.id || `choice_${Date.now()}_${index}`),
                    name: String(group.name || "单选组"),
                    identifiers: Array.isArray(group.identifiers)
                        ? group.identifiers.filter((identifier: unknown): identifier is string => typeof identifier === "string")
                        : [],
                }))
                .filter(group => group.identifiers.length > 0);
        }

        // Parse prompts if array
        if (Array.isArray(obj.prompts)) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            preset.prompts = obj.prompts.map((p: any) => normalizePresetPromptScope({
                identifier: p.identifier || p.name || `prompt_${Date.now()}_${Math.random().toString(36).slice(2)}`,
                name: String(p.name || "未命名"),
                role: String(p.role || "system"),
                content: String(p.content || ""),
                injection_depth: Number(p.injection_depth) || 0,
                enabled: p.enabled !== false,
                system_prompt: Boolean(p.system_prompt || false),
                marker: Boolean(p.marker || false),
                forbid_overrides: Boolean(p.forbid_overrides || false),
                injection_position: Number(p.injection_position) || 0,
                featureTag: p.featureTag || undefined,
                followUpOnly: p.followUpOnly === true ? true : undefined,
                tags: Array.isArray(p.tags) && p.tags.length > 0 ? p.tags.map(String) : undefined,
            }));
        }

        // Parse prompt_order from the current flat export format.
        if (Array.isArray(obj.prompt_order)) {
            const rawOrder: Array<{ identifier: string; enabled?: unknown }> =
                (obj.prompt_order as unknown[]).filter((entry: unknown): entry is { identifier: string; enabled?: unknown } =>
                    !!entry && typeof entry === "object" && typeof (entry as { identifier?: unknown }).identifier === "string"
                );
            if (rawOrder.length > 0) {
                preset.prompt_order = rawOrder.map((entry) => {
                    return {
                        identifier: String(entry.identifier),
                        enabled: entry.enabled !== false,
                    };
                });
            }
        }

        // 导入的 JSON 没带顺序表时，按 prompts 数组顺序补一份，
        // 保证界面看到的顺序和组装时用的顺序永远是同一份。
        if (!preset.prompt_order?.length && preset.prompts.length > 0) {
            preset.prompt_order = preset.prompts.map(p => ({ identifier: p.identifier, enabled: p.enabled }));
        }

        return preset;
    } catch (e) {
        if (e instanceof Error && e.message === UNSUPPORTED_IMPORT_FORMAT) throw e;
        return null;
    }
}

// --- WorldBooks ──────────────────────────────────────────

export function loadWorldBooks(): WorldBookConfig[] {
    if (typeof window === "undefined") return [];
    return [...readWorldBooksCache()];
}

export function saveWorldBooks(books: WorldBookConfig[]): void {
    if (typeof window === "undefined") return;
    writeWorldBooksCache(books);
}

const WORLD_BOOK_FOLDERS_KEY = "settings_worldbook_folders_v1";

export function loadWorldBookFolders(): WorldBookFolder[] {
    if (typeof window === "undefined") return [];
    try {
        const parsed = JSON.parse(kvGet(WORLD_BOOK_FOLDERS_KEY) || "[]") as unknown;
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((item): item is WorldBookFolder => Boolean(item && typeof item === "object" && typeof (item as WorldBookFolder).id === "string" && typeof (item as WorldBookFolder).name === "string"))
            .sort((left, right) => left.order - right.order || left.createdAt - right.createdAt);
    } catch {
        return [];
    }
}

export function saveWorldBookFolders(folders: WorldBookFolder[]): void {
    if (typeof window === "undefined") return;
    kvSet(WORLD_BOOK_FOLDERS_KEY, JSON.stringify(folders));
}

export function createWorldBook(name: string): WorldBookConfig {
    const now = getNow();
    return {
        id: generateId("wb"),
        name,
        description: "",
        createdAt: now,
        updatedAt: now,
        entries: []
    };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseWorldBookEntry(e: any): WorldBookEntry {
    // Resolve key: support arrays, strings, and fallback field names
    let key = "";
    if (Array.isArray(e.key)) {
        key = e.key.join(",");
    } else {
        key = String(e.key ?? e.keysecondary ?? e.keyword ?? e.keys?.join(",") ?? "");
    }
    // Merge disable/disabled/enabled: entry is disabled if disable=true OR enabled=false
    const isDisabled = Boolean(e.disable || e.disabled || false) || (e.enabled === false);
    return {
        uid: e.uid ? String(e.uid) : String(e.id || generateId("wb-entry")),
        key,
        content: String(e.content ?? ""),
        comment: String(e.comment ?? ""),
        use_regex: Boolean(e.use_regex || e.isRegex || false),
        disable: isDisabled,
        constant: Boolean(e.constant || false),
        position: e.position !== undefined ? (typeof e.position === "string" && /^\d+$/.test(e.position) ? Number(e.position) : e.position) : "before_char",
        depth: Number(e.depth) || 0,
        probability: Number(e.probability) || 100,
        useProbability: Boolean(e.useProbability || false),
        role: Number(e.role) || 0,
        insertion_order: Number(e.order ?? e.insertion_order ?? 50),
    };
}

export function parseWorldBookFromJson(text: string): WorldBookConfig | null {
    try {
        const obj = JSON.parse(text);
        if (!obj || typeof obj !== "object") return null;

        if (isUnsupportedWorldBookFormat(obj)) throw new Error(UNSUPPORTED_IMPORT_FORMAT);

        const wb = createWorldBook(obj.name || "导入的世界书");
        if (Array.isArray(obj.entries)) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const parsedEntries = obj.entries.map((e: any) => parseWorldBookEntry(e));

            // Note: some formats might use dictionary-shaped entries.
            wb.entries = parsedEntries;
        } else if (typeof obj.entries === "object" && obj.entries !== null) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const parsedEntries = Object.values(obj.entries).map((e: any) => parseWorldBookEntry(e));
            wb.entries = parsedEntries;
        }

        return wb;
    } catch (e) {
        if (e instanceof Error && e.message === UNSUPPORTED_IMPORT_FORMAT) throw e;
        return null;
    }
}

/**
 * 酒馆世界书：宽松解析 SillyTavern / 酒馆导出的世界书（entries 为字典、
 * 带 secondary_keys/extensions/selectiveLogic/originalData 等外部字段）。
 * 不走标准导入的兼容性黑名单，尽力把可用字段映射成本应用的条目格式。
 */
export function parseTavernWorldBookFromJson(text: string): WorldBookConfig | null {
    try {
        const obj = JSON.parse(text);
        if (!obj || typeof obj !== "object") return null;
        const root = obj as Record<string, unknown>;
        const nested = root.data && typeof root.data === "object" ? root.data as Record<string, unknown> : null;
        const rawEntries = root.entries ?? nested?.entries;
        let list: unknown[] = [];
        if (Array.isArray(rawEntries)) list = rawEntries;
        else if (rawEntries && typeof rawEntries === "object") list = Object.values(rawEntries as Record<string, unknown>);
        if (list.length === 0) return null;
        const entries = list
            .filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item))
            .map(item => parseWorldBookEntry(item));
        const nameCandidate = typeof root.name === "string" ? root.name.trim() : "";
        const commentCandidate = entries.find(entry => entry.comment.trim())?.comment.trim() || "";
        const wb = createWorldBook(nameCandidate || commentCandidate || "导入的世界书");
        wb.entries = entries;
        return wb;
    } catch {
        return null;
    }
}

// --- Regexes ──────────────────────────────────────────

function normalizeRegexRuleTags(tags: unknown): string[] | undefined {
    const normalized = normalizeTags(tags);
    if (!normalized) return undefined;
    if (areTagsEqual(normalized, ["chat"])) return ["chat", "text"];
    if (areTagsEqual(normalized, ["group_chat"])) return ["group_chat", "text"];
    return normalized;
}

function normalizeRegexRuleScope(rule: RegexRule): RegexRule {
    const currentTags = normalizeTags(rule.tags);
    const nextTags = normalizeRegexRuleTags(rule.tags);

    if (!nextTags) {
        return rule.tags === undefined ? rule : { ...rule, tags: undefined };
    }

    if (currentTags && areTagsEqual(currentTags, nextTags)) return rule;
    return { ...rule, tags: nextTags };
}

function normalizeRegexGroupScopes(group: RegexConfig): RegexConfig {
    const currentRules = group.rules || [];
    const rules = currentRules.map(normalizeRegexRuleScope);
    return rules.every((rule, index) => rule === currentRules[index])
        ? group
        : { ...group, rules };
}

export function loadRegexes(): RegexConfig[] {
    if (typeof window === "undefined") return [];
    try {
        return readRegexesCache().map(normalizeRegexGroupScopes);
    } catch {
        return [];
    }
}

export function saveRegexes(regexes: RegexConfig[]): void {
    if (typeof window === "undefined") return;
    writeRegexesCache(regexes);
    window.dispatchEvent(new CustomEvent("settings-regexes-updated"));
}

export function createRegexGroup(name: string): RegexConfig {
    const now = getNow();
    return {
        id: generateId("regex"),
        name,
        description: "",
        createdAt: now,
        updatedAt: now,
        rules: []
    };
}

export function parseRegexFromJson(text: string, fallbackName: string = "导入的正则组"): RegexConfig | null {
    try {
        const obj = JSON.parse(text);
        if (!obj) return null;

        let rulesArray = [];
        if (Array.isArray(obj)) {
            // Raw array of rules is an unsupported import format.
            throw new Error(UNSUPPORTED_IMPORT_FORMAT);
        } else if (obj.rules && Array.isArray(obj.rules)) {
            // Group format: { name, rules: [...] } — our format
            rulesArray = obj.rules;
        } else if (obj.findRegex || obj.scriptName) {
            // Single regex script object without group wrapper is unsupported.
            throw new Error(UNSUPPORTED_IMPORT_FORMAT);
        } else {
            return null; // Don't know how to parse
        }

        // Determine group name: JSON name > filename > first rule's scriptName > default
        const groupName = obj.name || obj.scriptName || fallbackName
            || (rulesArray[0]?.scriptName ? String(rulesArray[0].scriptName) : "导入的正则组");

        const group = createRegexGroup(groupName);
        if (obj.description) group.description = String(obj.description);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        group.rules = rulesArray.map((r: any) => {
            // --- placement mapping ---
            // Some imports use promptOnly/markdownOnly flags alongside placement array.
            // If only promptOnly is set and placement is missing, default to [1] (input).
            let placement: number[] = Array.isArray(r.placement) ? r.placement.map(Number) : [1];
            if (r.promptOnly && !r.markdownOnly && placement.length === 0) {
                placement = [1];
            }

            // --- trimStrings ---
            let trimStrings: string[] | undefined;
            if (Array.isArray(r.trimStrings) && r.trimStrings.length > 0) {
                trimStrings = r.trimStrings.map(String);
            }

            return {
                id: r.id || generateId("regex-rule"),
                scriptName: String(r.scriptName || r.name || "未命名规则"),
                findRegex: String(r.findRegex || r.regex || ""),
                replaceString: String(r.replaceString || r.replace || ""),
                tags: normalizeRegexRuleTags(r.tags),
                disabled: Boolean(r.disabled || false),
                placement,
                trimStrings,
                markdownOnly: r.markdownOnly === true ? true : undefined,
                promptOnly: r.promptOnly === true ? true : undefined,
                runOnEdit: r.runOnEdit === true ? true : undefined,
                substituteRegex: typeof r.substituteRegex === "number" ? r.substituteRegex : undefined,
                minDepth: typeof r.minDepth === "number" && !isNaN(r.minDepth) ? r.minDepth : undefined,
                maxDepth: typeof r.maxDepth === "number" && !isNaN(r.maxDepth) ? r.maxDepth : undefined,
            };
        });

        return group;
    } catch (e) {
        if (e instanceof Error && e.message === UNSUPPORTED_IMPORT_FORMAT) throw e;
        return null;
    }
}

// --- API Configs ──────────────────────────────────────────

type LegacyApiConfig = ApiConfig & {
    toolProtocol?: "text" | "openai-compatible" | "anthropic" | "gemini";
};

function normalizeApiConfig(config: LegacyApiConfig): ApiConfig {
    const rest: Partial<LegacyApiConfig> = { ...config };
    delete rest.toolProtocol;
    return {
        ...(rest as ApiConfig),
        enableNativeTools: typeof config.enableNativeTools === "boolean"
            ? config.enableNativeTools
            : true,
        preventEmptyGenerateRambling: typeof config.preventEmptyGenerateRambling === "boolean"
            ? config.preventEmptyGenerateRambling
            : true,
    };
}

export function loadApiConfigs(): ApiConfig[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(API_CONFIGS_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw) as LegacyApiConfig[];
        return Array.isArray(parsed) ? parsed.map(normalizeApiConfig) : [];
    } catch {
        return [];
    }
}

export function saveApiConfigs(configs: ApiConfig[]): void {
    if (typeof window === "undefined") return;
    kvSet(API_CONFIGS_KEY, JSON.stringify(configs.map(normalizeApiConfig)));
}

// --- Voice Configs ──────────────────────────────────────────

export function loadVoiceConfigs(): VoiceApiConfig[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(VOICE_CONFIGS_KEY);
        if (!raw) return [];
        return JSON.parse(raw) as VoiceApiConfig[];
    } catch {
        return [];
    }
}

export function saveVoiceConfigs(configs: VoiceApiConfig[]): void {
    if (typeof window === "undefined") return;
    kvSet(VOICE_CONFIGS_KEY, JSON.stringify(configs));
}

// --- Image Generation Settings ──────────────────────────────────────────

export const DEFAULT_NOVELAI_PRESET: import("./settings-types").NovelAiPreset = {
    id: "preset_default_anime",
    name: "默认动漫预设",
    model: NOVELAI_DEFAULT_MODEL,
    resolution: NOVELAI_DEFAULT_RESOLUTION,
    steps: NOVELAI_DEFAULT_STEPS,
    scale: NOVELAI_DEFAULT_SCALE,
    sampler: NOVELAI_DEFAULT_SAMPLER,
    noiseSchedule: NOVELAI_DEFAULT_NOISE_SCHEDULE,
    positivePrompt: "masterpiece, best quality, amazing quality, very aesthetic, absurdres",
    negativePrompt: "lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, fewer digits, cropped, worst quality, low quality, normal quality, jpeg artifacts, signature, watermark, username, blurry, artist name",
    qualityToggle: true,
    smea: false,
    smeaDyn: false,
};

export const DEFAULT_IMAGE_GENERATION_SETTINGS: ImageGenerationSettings = {
    enabled: false,
    provider: "openai",
    requestMode: "direct",
    apiKey: "",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-image-2",
    size: "1024x1024",
    quality: "auto",
    extraPrompt: "",
    novelai: {
        apiKey: "",
        requestMode: "direct",
        customUrlEnabled: false,
        customUrl: "",
        activePresetId: DEFAULT_NOVELAI_PRESET.id,
        presets: [DEFAULT_NOVELAI_PRESET],
    },
    characterReferences: {},
    userReferences: {},
    imageHosting: {
        provider: "none",
        imgbbApiKey: "",
        defaultExpirationSeconds: 0,
        maxUploadBytes: 900 * 1024,
        autoConvertToWebp: true,
        allowMascotUpload: false,
    },
};

function normalizeNovelAiPreset(preset: Partial<import("./settings-types").NovelAiPreset> | null | undefined, index: number): import("./settings-types").NovelAiPreset {
    return {
        id: typeof preset?.id === "string" && preset.id.trim() ? preset.id.trim() : `preset_nai_${Date.now()}_${index}`,
        name: typeof preset?.name === "string" && preset.name.trim() ? preset.name.trim() : `预设 ${index + 1}`,
        model: normalizeNovelAiModel(preset?.model),
        resolution: normalizeNovelAiResolution(preset?.resolution),
        steps: normalizeNovelAiSteps(preset?.steps),
        scale: normalizeNovelAiScale(preset?.scale),
        sampler: normalizeNovelAiSampler(preset?.sampler),
        noiseSchedule: normalizeNovelAiNoiseSchedule(preset?.noiseSchedule),
        positivePrompt: typeof preset?.positivePrompt === "string" ? preset.positivePrompt : DEFAULT_NOVELAI_PRESET.positivePrompt,
        negativePrompt: typeof preset?.negativePrompt === "string" ? preset.negativePrompt : DEFAULT_NOVELAI_PRESET.negativePrompt,
        qualityToggle: preset?.qualityToggle !== false,
        smea: preset?.smea === true,
        smeaDyn: preset?.smeaDyn === true,
    };
}

function normalizePresetModels(model: string, models: unknown): string[] {
    const list = Array.isArray(models)
        ? [...new Set(models.filter((item): item is string => typeof item === "string").map(item => item.trim()).filter(Boolean))]
        : [];
    const active = model.trim();
    if (active) {
        const index = list.indexOf(active);
        if (index === -1) list.unshift(active);
        else if (index >= 3) {
            list.splice(index, 1);
            list.unshift(active);
        }
    }
    return list.slice(0, 3);
}

/** 整理生图预设里保存的 Key：最多 5 个，按添加顺序，当前 apiKey 必须包含在内 */
function normalizePresetApiKeys(apiKey: string, apiKeys: unknown): { name: string; key: string }[] {
    const unique: { name: string; key: string }[] = [];
    const rawList: unknown[] = Array.isArray(apiKeys) ? apiKeys : [];
    for (const raw of rawList) {
        if (!raw || typeof raw !== "object") continue;
        const entry = raw as { name?: unknown; key?: unknown };
        const key = typeof entry.key === "string" ? entry.key.trim() : "";
        if (!key || unique.some(item => item.key === key)) continue;
        const name = typeof entry.name === "string" ? entry.name.trim() : "";
        unique.push({ name: name || `Key ${unique.length + 1}`, key });
    }
    const active = apiKey.trim();
    if (active && !unique.some(item => item.key === active)) {
        unique.push({ name: "默认", key: active });
    }
    return unique.slice(0, 5);
}

function normalizeOpenAiPreset(preset: Partial<OpenAiImagePreset> | null | undefined, index: number): OpenAiImagePreset {
    const model = typeof preset?.model === "string" ? preset.model : DEFAULT_IMAGE_GENERATION_SETTINGS.model;
    const apiKey = typeof preset?.apiKey === "string" ? preset.apiKey : "";
    return {
        id: typeof preset?.id === "string" && preset.id.trim() ? preset.id.trim() : `preset_openai_${Date.now()}_${index}`,
        name: typeof preset?.name === "string" && preset.name.trim() ? preset.name.trim() : "默认方案",
        requestMode: preset?.requestMode === "server" || preset?.requestMode === "direct" ? preset.requestMode : DEFAULT_IMAGE_GENERATION_SETTINGS.requestMode,
        apiKey,
        apiKeys: normalizePresetApiKeys(apiKey, preset?.apiKeys),
        baseUrl: typeof preset?.baseUrl === "string" ? preset.baseUrl : DEFAULT_IMAGE_GENERATION_SETTINGS.baseUrl,
        model,
        models: normalizePresetModels(model, preset?.models),
        size: typeof preset?.size === "string" ? preset.size : DEFAULT_IMAGE_GENERATION_SETTINGS.size,
        quality: typeof preset?.quality === "string" ? preset.quality : DEFAULT_IMAGE_GENERATION_SETTINGS.quality,
        extraPrompt: typeof preset?.extraPrompt === "string" ? preset.extraPrompt : "",
    };
}

function normalizeImageGenerationSettings(settings: Partial<ImageGenerationSettings> | null | undefined): ImageGenerationSettings {
    const rawRefs = settings?.characterReferences && typeof settings.characterReferences === "object"
        ? settings.characterReferences
        : {};
    const refs: ImageGenerationSettings["characterReferences"] = {};
    for (const [characterId, rawRef] of Object.entries(rawRefs)) {
        if (!rawRef || typeof rawRef !== "object") continue;
        const crop = rawRef.faceCrop;
        refs[characterId] = {
            assetId: typeof rawRef.assetId === "string" && rawRef.assetId ? rawRef.assetId : undefined,
            updatedAt: typeof rawRef.updatedAt === "number" ? rawRef.updatedAt : Date.now(),
            featurePrompt: typeof rawRef.featurePrompt === "string" ? rawRef.featurePrompt : "",
            novelAiFeaturePromptEnabled: rawRef.novelAiFeaturePromptEnabled !== false,
            enabled: rawRef.enabled !== false,
            selfieOnly: rawRef.selfieOnly !== false,
            faceCrop: normalizeFaceCrop(crop),
            anchors: Array.isArray(rawRef.anchors)
                ? rawRef.anchors.flatMap((anchor, index) => {
                    if (!anchor || typeof anchor !== "object") return [];
                    const category = anchor.category === "accessory" || anchor.category === "clothing"
                        || anchor.category === "feature" || anchor.category === "other"
                        ? anchor.category
                        : "other";
                    return [{
                        id: typeof anchor.id === "string" && anchor.id ? anchor.id : `anchor_${characterId}_${index}`,
                        name: typeof anchor.name === "string" ? anchor.name : "未命名锚点",
                        category,
                        description: typeof anchor.description === "string" ? anchor.description : "",
                        assetId: typeof anchor.assetId === "string" && anchor.assetId ? anchor.assetId : undefined,
                        enabled: anchor.enabled !== false,
                        updatedAt: typeof anchor.updatedAt === "number" ? anchor.updatedAt : Date.now(),
                    }];
                })
                : [],
        };
    }
    const rawUserRefs = settings?.userReferences && typeof settings.userReferences === "object"
        ? settings.userReferences
        : {};
    const userReferences: NonNullable<ImageGenerationSettings["userReferences"]> = {};
    for (const [identityId, rawRef] of Object.entries(rawUserRefs)) {
        if (!rawRef || typeof rawRef !== "object") continue;
        const crop = rawRef.faceCrop;
        userReferences[identityId] = {
            assetId: typeof rawRef.assetId === "string" && rawRef.assetId ? rawRef.assetId : undefined,
            updatedAt: typeof rawRef.updatedAt === "number" ? rawRef.updatedAt : Date.now(),
            enabled: rawRef.enabled !== false,
            faceCrop: normalizeFaceCrop(crop),
        };
    }
    const provider = settings?.provider === "novelai" ? "novelai" : "openai";
    const requestMode = settings?.requestMode === "server" || settings?.requestMode === "direct"
        ? settings.requestMode
        : DEFAULT_IMAGE_GENERATION_SETTINGS.requestMode;
    const hosting: Partial<ImageGenerationSettings["imageHosting"]> = settings?.imageHosting && typeof settings.imageHosting === "object"
        ? settings.imageHosting
        : {};
    const hostingProvider = hosting.provider === "imgbb" ? "imgbb" : "none";
    const defaultExpirationSeconds = typeof hosting.defaultExpirationSeconds === "number"
        ? Math.max(0, Math.min(15552000, Math.floor(hosting.defaultExpirationSeconds)))
        : DEFAULT_IMAGE_GENERATION_SETTINGS.imageHosting.defaultExpirationSeconds;
    const maxUploadBytes = typeof hosting.maxUploadBytes === "number"
        ? Math.max(64 * 1024, Math.min(32 * 1024 * 1024, Math.floor(hosting.maxUploadBytes)))
        : DEFAULT_IMAGE_GENERATION_SETTINGS.imageHosting.maxUploadBytes;

    const rawOpenAiPresets = settings?.openaiPresets;
    const openaiPresets = Array.isArray(rawOpenAiPresets) && rawOpenAiPresets.length > 0
        ? rawOpenAiPresets.map((preset, index) => normalizeOpenAiPreset(preset, index))
        : [normalizeOpenAiPreset({
            id: "preset_openai_default",
            name: "默认方案",
            requestMode,
            apiKey: settings?.apiKey,
            baseUrl: settings?.baseUrl,
            model: settings?.model,
            size: settings?.size,
            quality: settings?.quality,
            extraPrompt: settings?.extraPrompt,
        }, 0)];
    const activeOpenAiPresetId = typeof settings?.activeOpenAiPresetId === "string"
        && openaiPresets.some(preset => preset.id === settings.activeOpenAiPresetId)
        ? settings.activeOpenAiPresetId
        : openaiPresets[0].id;
    const activeOpenAiPreset = openaiPresets.find(preset => preset.id === activeOpenAiPresetId) || openaiPresets[0];

    const rawNai = settings?.novelai;
    let naiPresets = Array.isArray(rawNai?.presets) && rawNai.presets.length > 0
        ? rawNai.presets.map((p, idx) => normalizeNovelAiPreset(p, idx))
        : [DEFAULT_NOVELAI_PRESET];
    let activePresetId = typeof rawNai?.activePresetId === "string" ? rawNai.activePresetId : naiPresets[0].id;
    if (!naiPresets.some(p => p.id === activePresetId)) {
        activePresetId = naiPresets[0].id;
    }

    const novelai: import("./settings-types").NovelAiSettings = {
        apiKey: typeof rawNai?.apiKey === "string" ? rawNai.apiKey : "",
        requestMode: rawNai?.requestMode === "server" || rawNai?.requestMode === "direct"
            ? rawNai.requestMode
            : requestMode,
        customUrlEnabled: rawNai?.customUrlEnabled === true,
        customUrl: typeof rawNai?.customUrl === "string" ? rawNai.customUrl.trim() : "",
        activePresetId,
        presets: naiPresets,
    };

    return {
        ...DEFAULT_IMAGE_GENERATION_SETTINGS,
        ...(settings || {}),
        provider,
        requestMode: activeOpenAiPreset.requestMode,
        apiKey: activeOpenAiPreset.apiKey,
        baseUrl: activeOpenAiPreset.baseUrl,
        model: activeOpenAiPreset.model,
        size: activeOpenAiPreset.size,
        quality: activeOpenAiPreset.quality,
        extraPrompt: activeOpenAiPreset.extraPrompt,
        openaiPresets,
        activeOpenAiPresetId,
        novelai,
        characterReferences: refs,
        userReferences,
        imageHosting: {
            ...DEFAULT_IMAGE_GENERATION_SETTINGS.imageHosting,
            ...hosting,
            provider: hostingProvider,
            defaultExpirationSeconds,
            maxUploadBytes,
            autoConvertToWebp: hosting.autoConvertToWebp !== false,
            allowMascotUpload: hosting.allowMascotUpload === true,
            imgbbApiKey: typeof hosting.imgbbApiKey === "string" ? hosting.imgbbApiKey : "",
        },
    };
}

export function loadImageGenerationSettings(): ImageGenerationSettings {
    if (typeof window === "undefined") return { ...DEFAULT_IMAGE_GENERATION_SETTINGS };
    try {
        const raw = kvGet(IMAGE_GENERATION_SETTINGS_KEY);
        if (!raw) return { ...DEFAULT_IMAGE_GENERATION_SETTINGS };
        return normalizeImageGenerationSettings(JSON.parse(raw) as Partial<ImageGenerationSettings>);
    } catch {
        return { ...DEFAULT_IMAGE_GENERATION_SETTINGS };
    }
}

export function saveImageGenerationSettings(settings: ImageGenerationSettings): void {
    if (typeof window === "undefined") return;
    kvSet(IMAGE_GENERATION_SETTINGS_KEY, JSON.stringify(normalizeImageGenerationSettings(settings)));
    window.dispatchEvent(new CustomEvent("settings-image-generation-updated"));
}

// --- Binding Config ──────────────────────────────────────────

const DEFAULT_BINDING_CONFIG: BindingConfig = {
    globalDefaults: {},
    appDefaults: {},
    characterBindings: []
};

function normalizeBindingConfig(config: BindingConfig): { config: BindingConfig; changed: boolean } {
    let changed = false;
    const characterBindings = config.characterBindings.map(binding => {
        const appOverrides = { ...binding.appOverrides } as Record<string, BindingSlot | undefined>;
        if (appOverrides.weibo) {
            if (!appOverrides.game) appOverrides.game = appOverrides.weibo;
            delete appOverrides.weibo;
            changed = true;
        }
        if (appOverrides.fortune) {
            if (!appOverrides.interview_magazine) appOverrides.interview_magazine = appOverrides.fortune;
            delete appOverrides.fortune;
            changed = true;
        }
        if (appOverrides.forum) {
            if (!appOverrides.cocreate) appOverrides.cocreate = appOverrides.forum;
            delete appOverrides.forum;
            changed = true;
        }
        return { ...binding, appOverrides: appOverrides as CharacterBinding["appOverrides"] };
    });
    const next: BindingConfig = {
        ...config,
        appDefaults: config.appDefaults && typeof config.appDefaults === "object" ? config.appDefaults : {},
        characterBindings,
    };
    // 聊天日程 / 弹幕刷新合并为「聊天辅助 API」：旧配置迁移到新字段后删除旧键
    if (!next.chatAuxApiConfigId) {
        const legacy = next.chatScheduleApiConfigId || next.danmakuApiConfigId;
        if (legacy) {
            next.chatAuxApiConfigId = legacy;
            changed = true;
        }
    }
    if (next.chatScheduleApiConfigId || next.danmakuApiConfigId) {
        delete next.chatScheduleApiConfigId;
        delete next.danmakuApiConfigId;
        changed = true;
    }
    return { config: next, changed };
}

export function loadBindingConfig(): BindingConfig {
    if (typeof window === "undefined") return { ...DEFAULT_BINDING_CONFIG };
    try {
        const raw = kvGet(BINDINGS_KEY);
        if (!raw) {
            // Attempt migration from legacy overrides
            const migrated = migrateLegacyOverrides();
            if (migrated) {
                saveBindingConfig(migrated, false);
                return migrated;
            }
            return { ...DEFAULT_BINDING_CONFIG };
        }
        const normalized = normalizeBindingConfig(JSON.parse(raw) as BindingConfig);
        if (normalized.changed) saveBindingConfig(normalized.config, false);
        return normalized.config;
    } catch {
        return { ...DEFAULT_BINDING_CONFIG };
    }
}

export function saveBindingConfig(config: BindingConfig, notify: boolean = true): void {
    if (typeof window === "undefined") return;
    kvSet(BINDINGS_KEY, JSON.stringify(config));
    if (notify) window.dispatchEvent(new CustomEvent("settings-bindings-updated"));
}

/**
 * 全局默认绑定「所见即所得」：文本、生图、预设、用户身份不再有"未设置"态。
 * 未设置（或指向已删除对象）时，把实际兜底值写进存储——API=第一个配置、
 * 预设=内置预设、身份=列表第一条——让绑定界面显示的就是实际生效的，
 * 消灭"没绑却悄悄用了第一个"的静默兜底（多身份用户曾因此身份错乱进记忆）。
 * 列表为空的项保持缺省。应用启动和绑定界面加载时各跑一次即可，不在热路径调用。
 */
export function ensureGlobalBindingDefaults(): void {
    if (typeof window === "undefined") return;
    const config = loadBindingConfig();
    const global = config.globalDefaults;
    let changed = false;

    const apiConfigs = loadApiConfigs();
    if (apiConfigs.length > 0 && !apiConfigs.some(c => c.id === global.apiConfigId)) {
        global.apiConfigId = apiConfigs[0].id;
        changed = true;
    }
    const imageSettings = loadImageGenerationSettings();
    const imageBindingOptions = getImageGenerationBindingOptions(imageSettings);
    if (imageBindingOptions.length > 0 && !imageBindingOptions.some(option => option.id === global.imageConfigId)) {
        global.imageConfigId = getActiveImageGenerationBindingId(imageSettings);
        changed = true;
    }
    const presets = loadPresets();
    if (presets.length > 0 && !presets.some(p => p.id === global.presetId)) {
        global.presetId = (presets.find(p => p.builtIn) ?? presets[0]).id;
        changed = true;
    }
    const identities = loadUserIdentities();
    if (identities.length > 0 && !identities.some(i => i.id === global.userIdentityId)) {
        global.userIdentityId = identities[0].id;
        changed = true;
    }

    if (changed) saveBindingConfig(config);
}

/**
 * 删除 API 配置后清理绑定里的悬空引用。
 * 不清理的话，指向已删除配置的绑定会让配置解析抛错（剧情模式曾因此整页白屏）。
 */
export function removeApiConfigReferences(apiConfigId: string): void {
    const config = loadBindingConfig();
    let changed = false;
    const cleanSlot = (slot: BindingSlot): BindingSlot => {
        if (slot.apiConfigId !== apiConfigId) return slot;
        changed = true;
        const { apiConfigId: _removed, ...rest } = slot;
        return rest;
    };
    const cleanSlotMap = <T extends Partial<Record<string, BindingSlot>>>(slots: T): T => {
        const next: Partial<Record<string, BindingSlot>> = {};
        for (const [key, slot] of Object.entries(slots)) {
            next[key] = slot ? cleanSlot(slot) : slot;
        }
        return next as T;
    };
    const next: BindingConfig = {
        ...config,
        globalDefaults: cleanSlot(config.globalDefaults),
        characterBindings: config.characterBindings.map(binding => ({
            ...binding,
            defaults: cleanSlot(binding.defaults),
            appOverrides: cleanSlotMap(binding.appOverrides),
        })),
    };
    if (config.appDefaults) next.appDefaults = cleanSlotMap(config.appDefaults);
    const auxFields = [
        "memorySummaryApiConfigId",
        "embeddingApiConfigId",
        "mascotApiConfigId",
        "qaApiConfigId",
        "reasoningTranslateApiConfigId",
        "chatAuxApiConfigId",
        "emotionApiConfigId",
    ] as const;
    for (const field of auxFields) {
        if (next[field] === apiConfigId) {
            delete next[field];
            changed = true;
        }
    }
    if (changed) saveBindingConfig(next);
}

export function getCharacterBinding(config: BindingConfig, characterId: string): CharacterBinding {
    const existing = config.characterBindings.find(b => b.characterId === characterId);
    if (existing) return existing;
    return { characterId, defaults: {}, appOverrides: {} };
}

export function setCharacterBinding(config: BindingConfig, binding: CharacterBinding): BindingConfig {
    const index = config.characterBindings.findIndex(b => b.characterId === binding.characterId);
    const newBindings = [...config.characterBindings];
    if (index >= 0) {
        newBindings[index] = binding;
    } else {
        newBindings.push(binding);
    }
    return { ...config, characterBindings: newBindings };
}

/**
 * Cascade resolution: global defaults → APP defaults → character defaults → character APP overrides.
 * Effective priority: character binding > APP binding > global binding.
 * undefined/empty fields mean "inherit from parent level".
 */
export function resolveBinding(
    config: BindingConfig,
    characterId?: string,
    appId?: string
): BindingSlot {
    const global = config.globalDefaults;

    // Start with global defaults
    const resolved: BindingSlot = {
        apiConfigId: global.apiConfigId,
        imageConfigId: global.imageConfigId,
        voiceConfigId: global.voiceConfigId,
        presetId: global.presetId,
        userIdentityId: global.userIdentityId,
        worldBookIds: global.worldBookIds ? [...global.worldBookIds] : undefined,
        regexIds: global.regexIds ? [...global.regexIds] : undefined,
    };

    const applySlot = (slot: BindingSlot, includeVoice = true): void => {
        if (slot.apiConfigId) resolved.apiConfigId = slot.apiConfigId;
        if (slot.imageConfigId) resolved.imageConfigId = slot.imageConfigId;
        if (includeVoice && slot.voiceConfigId) resolved.voiceConfigId = slot.voiceConfigId;
        if (slot.presetId) resolved.presetId = slot.presetId;
        if (slot.userIdentityId) resolved.userIdentityId = slot.userIdentityId;
        if (slot.worldBookIds && slot.worldBookIds.length > 0) resolved.worldBookIds = [...slot.worldBookIds];
        if (slot.regexIds && slot.regexIds.length > 0) resolved.regexIds = [...slot.regexIds];
    };

    // APP 默认高于全局默认；即使没有角色（例如群聊），也必须生效。
    if (appId && config.appDefaults?.[appId]) {
        applySlot(config.appDefaults[appId]!, false);
    }

    if (!characterId) return resolved;

    // Apply character defaults
    const charBinding = config.characterBindings.find(b => b.characterId === characterId);
    if (charBinding) {
        applySlot(charBinding.defaults);
    }

    // 角色的专属 APP 覆盖是最精确的一层，优先级最高。
    if (appId && charBinding?.appOverrides[appId]) {
        applySlot(charBinding.appOverrides[appId]!, false);
    }

    return resolved;
}

/**
 * 与 resolveBinding 相同，但当 appId 没有任何显式绑定时回退到 fallbackAppId。
 * 用于「日记簿」这类新拆出的 APP：没单独配置时继续继承「手记」的绑定，避免老用户失效。
 */
export function resolveBindingWithFallback(
    config: BindingConfig,
    characterId: string | undefined,
    appId: string,
    fallbackAppId: string
): BindingSlot {
    if (appId === fallbackAppId) return resolveBinding(config, characterId, appId);
    const charBinding = characterId
        ? config.characterBindings.find(b => b.characterId === characterId)
        : undefined;
    const hasExplicitBinding = Boolean(
        config.appDefaults?.[appId] || charBinding?.appOverrides[appId]
    );
    return resolveBinding(config, characterId, hasExplicitBinding ? appId : fallbackAppId);
}

/**
 * Resolve auxiliary API config for system features.
 * Falls back to global default apiConfigId if not explicitly set.
 */
export function resolveAuxiliaryApiConfig(
    field: "memorySummaryApiConfigId" | "embeddingApiConfigId" | "mascotApiConfigId" | "reasoningTranslateApiConfigId" | "qaApiConfigId" | "chatAuxApiConfigId" | "emotionApiConfigId"
): ApiConfig | null {
    const config = loadBindingConfig();
    const apiConfigs = loadApiConfigs();
    const auxId = config[field];
    if (auxId) {
        const found = apiConfigs.find(c => c.id === auxId);
        if (found) return found;
    }
    // Fallback: global default API config
    if (config.globalDefaults.apiConfigId) {
        return apiConfigs.find(c => c.id === config.globalDefaults.apiConfigId) ?? null;
    }
    return null;
}

// --- Migration from legacy CharacterSettingsOverride ---

type LegacyOverride = {
    characterId: string;
    presetId?: string;
    worldBookId?: string;
    regexId?: string;
};

// --- Follow-up Config ──────────────────────────────────────────

export type FollowUpConfig = {
    /** 开启后默认关闭所有角色追发，仅 allowCharacterIds 中的角色例外。 */
    disableAllCharacters: boolean;
    allowCharacterIds: string[];
    prompt: string;              // 追发提示词，支持 {{count}} {{delay}} 占位符
    anxietyThreshold: number;    // 触发阈值（默认 50，0-100）
    anxietyFieldName: string;    // 状态值字段名（默认 "焦虑值"）
    anxietyMinDelay: number;     // 最短延迟 秒（焦虑=100 时，默认 15）
    anxietyMaxDelay: number;     // 最长延迟 秒（焦虑=阈值时，默认 180）
};

export type ChatSendConfig = {
    multiSendGapMs: number;      // 连续多发消息间隙（毫秒）
};

const DEFAULT_FOLLOW_UP_PROMPT = `你已经在未收到{{user}}回复的情况下主动发送了{{count}}条消息。距你上次发消息已过{{delay}}秒。请根据{{char}}的性格决定是静默还是继续发消息。
如果继续发消息，内容应该自然，遵循chat_output_format的格式，不要重复之前说过的话。
如果决定静默，只输出状态值和内心想法，不输出任何聊天消息。`;


export function getDefaultFollowUpConfig(): FollowUpConfig {
    return {
        disableAllCharacters: false,
        allowCharacterIds: [],
        prompt: DEFAULT_FOLLOW_UP_PROMPT,
        anxietyThreshold: 50,
        anxietyFieldName: "焦虑值",
        anxietyMinDelay: 15,
        anxietyMaxDelay: 180,
    };
}

export function getDefaultChatSendConfig(): ChatSendConfig {
    return {
        multiSendGapMs: 1500,
    };
}

export function loadFollowUpConfig(): FollowUpConfig {
    if (typeof window === "undefined") return getDefaultFollowUpConfig();
    try {
        const raw = kvGet(FOLLOW_UP_CONFIG_KEY);
        if (!raw) return getDefaultFollowUpConfig();
        const parsed = JSON.parse(raw) as Partial<FollowUpConfig>;
        const defaults = getDefaultFollowUpConfig();
        return {
            disableAllCharacters: parsed.disableAllCharacters === true,
            allowCharacterIds: Array.isArray(parsed.allowCharacterIds)
                ? Array.from(new Set(parsed.allowCharacterIds.filter((id): id is string => typeof id === "string" && !!id.trim()).map(id => id.trim())))
                : defaults.allowCharacterIds,
            prompt: typeof parsed.prompt === "string" && parsed.prompt.trim() ? parsed.prompt : defaults.prompt,
            anxietyThreshold: typeof parsed.anxietyThreshold === "number" ? Math.max(0, Math.min(100, parsed.anxietyThreshold)) : defaults.anxietyThreshold,
            anxietyFieldName: typeof parsed.anxietyFieldName === "string" && parsed.anxietyFieldName.trim() ? parsed.anxietyFieldName : defaults.anxietyFieldName,
            anxietyMinDelay: typeof parsed.anxietyMinDelay === "number" ? Math.max(5, Math.min(300, parsed.anxietyMinDelay)) : defaults.anxietyMinDelay,
            anxietyMaxDelay: typeof parsed.anxietyMaxDelay === "number" ? Math.max(15, Math.min(600, parsed.anxietyMaxDelay)) : defaults.anxietyMaxDelay,
        };
    } catch {
        return getDefaultFollowUpConfig();
    }
}

export function saveFollowUpConfig(config: FollowUpConfig): void {
    if (typeof window === "undefined") return;
    kvSet(FOLLOW_UP_CONFIG_KEY, JSON.stringify(config));
}

export function loadChatSendConfig(): ChatSendConfig {
    if (typeof window === "undefined") return getDefaultChatSendConfig();
    try {
        const raw = kvGet(CHAT_SEND_CONFIG_KEY);
        if (!raw) return getDefaultChatSendConfig();
        const parsed = JSON.parse(raw) as Partial<ChatSendConfig>;
        const defaults = getDefaultChatSendConfig();
        return {
            multiSendGapMs: typeof parsed.multiSendGapMs === "number"
                ? Math.max(500, Math.min(10000, Math.round(parsed.multiSendGapMs / 500) * 500))
                : defaults.multiSendGapMs,
        };
    } catch {
        return getDefaultChatSendConfig();
    }
}

export function saveChatSendConfig(config: ChatSendConfig): void {
    if (typeof window === "undefined") return;
    const normalized = {
        multiSendGapMs: Math.max(500, Math.min(10000, Math.round(config.multiSendGapMs / 500) * 500)),
    };
    kvSet(CHAT_SEND_CONFIG_KEY, JSON.stringify(normalized));
}

// --- User Identities ──────────────────────────────────────────

export function loadUserIdentities(): UserIdentity[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(USER_IDENTITIES_KEY);
        if (!raw) return [];
        return JSON.parse(raw) as UserIdentity[];
    } catch {
        return [];
    }
}

export function saveUserIdentities(identities: UserIdentity[]): void {
    if (typeof window === "undefined") return;
    kvSet(USER_IDENTITIES_KEY, JSON.stringify(identities));
    window.dispatchEvent(new CustomEvent(USER_IDENTITIES_UPDATED_EVENT));
}

export const USER_IDENTITIES_UPDATED_EVENT = "user-identities-updated";

/**
 * Resolve user identity through the binding cascade:
 *   global defaults → APP defaults → character defaults → character APP overrides.
 * Falls back to first identity if binding has no userIdentityId set.
 */
export function resolveUserIdentity(characterId?: string, appId?: string): UserIdentity | null {
    const identities = loadUserIdentities();
    if (identities.length === 0) return null;
    const config = loadBindingConfig();
    const resolved = resolveBinding(config, characterId, appId);
    if (resolved.userIdentityId) {
        return identities.find(i => i.id === resolved.userIdentityId) || identities[0];
    }
    return identities[0];
}

// --- Migration from legacy CharacterSettingsOverride ---

function migrateLegacyOverrides(): BindingConfig | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = kvGet(LEGACY_OVERRIDES_KEY);
        if (!raw) return null;

        const legacyOverrides = JSON.parse(raw) as LegacyOverride[];
        if (!Array.isArray(legacyOverrides) || legacyOverrides.length === 0) return null;

        const config: BindingConfig = {
            globalDefaults: {},
            appDefaults: {},
            characterBindings: legacyOverrides.map(o => ({
                characterId: o.characterId,
                defaults: {
                    presetId: o.presetId,
                    worldBookIds: o.worldBookId ? [o.worldBookId] : undefined,
                    regexIds: o.regexId ? [o.regexId] : undefined,
                },
                appOverrides: {}
            }))
        };

        return config;
    } catch {
        return null;
    }
}
