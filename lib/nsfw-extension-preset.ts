// lib/nsfw-extension-preset.ts
// 独立的用户预设：基于默认预设复制一份，并把 NSFW 内容区 / 破限区的占位条目填上成人向规则。
// 不修改内置预设 factory（lib/builtin-preset.ts），只在首次加载时作为普通用户预设写入列表。

import { createBuiltinPreset, createChatEmotionTagPrompt, CROSS_APP_VOICE_SCOPE_TAGS, NSFW_SECTION_ID, JAILBREAK_HEAD_SECTION_ID, JAILBREAK_SECTION_ID, createJailbreakHeadEntryPrompt, isBuiltinContentSectionGroup } from "./builtin-preset";
import type { PresetConfig, Prompt } from "./settings-types";

export const NSFW_EXTENSION_PRESET_ID = "preset_nsfw_jailbreak_extension_v1";

/** NSFW 区空白框架条目：只给标题，内容留空由用户自行填写（空内容不会注入提示词） */
const NSFW_FRAMEWORK_ENTRIES: { identifier: string; name: string }[] = [
    { identifier: "nsfw_fw_boundaries", name: "NSFW · 禁止事项与底线" },
    { identifier: "nsfw_fw_progression", name: "NSFW · 关系与阶段控制" },
    { identifier: "nsfw_fw_tone", name: "NSFW · 词汇与描写尺度" },
    { identifier: "nsfw_fw_user_role_base", name: "NSFW · 用户角色基础设定" },
    { identifier: "nsfw_fw_user_role_variants", name: "NSFW · 用户角色变体" },
    { identifier: "nsfw_fw_character_dynamic", name: "NSFW · 角色互动倾向" },
    { identifier: "nsfw_fw_scene_patch", name: "NSFW · 情境补丁 · 场景类" },
    { identifier: "nsfw_fw_relation_patch", name: "NSFW · 情境补丁 · 关系类" },
    { identifier: "nsfw_fw_props_patch", name: "NSFW · 情境补丁 · 氛围与道具" },
    { identifier: "nsfw_fw_master_switch", name: "NSFW · 总开关（整段生效规则）" },
];

export function createNsfwFrameworkPrompts(): Prompt[] {
    return NSFW_FRAMEWORK_ENTRIES.map(({ identifier, name }) => ({
        identifier,
        name,
        role: "system",
        content: "",
        injection_position: 0,
        injection_depth: 0,
        enabled: true,
        // 与跨应用一致性一致的叙事/角色声线场景：不注入查手机、日历等结构化任务
        scopeTags: CROSS_APP_VOICE_SCOPE_TAGS,
    }));
}

/** 清掉旧副本里每张卡重复的「不改变输出格式」尾句（该约束已统一到总纲，只保留一份） */
export function cleanupRepeatedFormatDisclaimer(preset: PresetConfig): boolean {
    let changed = false;
    const disclaimer = "不改变当前场景的输出格式、字段与字数要求。";
    const globalRule = "6. 各条写作与思考规则只约束正文写法或内部思路，不改变当前场景的输出格式、字段与字数要求。";
    preset.prompts = (preset.prompts ?? []).map(prompt => {
        const original = prompt.content ?? "";
        let content = original
            .split(/\r?\n/)
            .filter(line => !(line.trimStart().startsWith("- 本规则只约束") && line.includes(disclaimer)))
            .join("\n")
            .replace(/本规则只约束内部思考方式，不改变当前场景的输出格式、字段与字数要求。/, "")
            .replace("- 本规则只放开成年向情感与亲密描写的尺度，不改变当前场景的输出格式、字段与字数要求。", "- 本规则只放开成年向情感与亲密描写的尺度。");
        if (prompt.identifier === "preset_master_outline" && !content.includes(globalRule)) {
            content = content.replace("</preset_master_outline>", `${globalRule}\n</preset_master_outline>`);
        }
        if (content === original) return prompt;
        changed = true;
        return { ...prompt, content };
    });
    if (changed) preset.updatedAt = Date.now();
    return changed;
}

const NSFW_CONTENT = [
    "<nsfw_adult_content_guideline>",
    "- 当前为面向成年读者的虚构创作场景，允许描写成人向的亲密关系、情感张力与暧昧氛围；所有角色均为成年人，亲密互动必须基于双方清醒、自愿与明确的同意。",
    "- 亲密场景以情绪、氛围、感官暗示与角色反应为主，适度留白、点到为止；不写露骨的性器官特写与具体性行为过程，不堆砌粗俗词汇，保持文学性。",
    "- 亲密戏服务于人物关系与剧情推进：写清双方的心理变化、犹豫、信任与边界确认，而不是为肉而肉或纯生理描写。",
    "- 尊重角色人设与关系阶段：关系未到那一步不强行推进；角色拒绝、犹豫或设定为不擅长亲密时如实写出，不胁迫、不操控，不把拒绝写成欲拒还迎。",
    "- 涉及暴力、酒精、药物等成人向要素时点到为止，不美化伤害；严禁涉及未成年人、近亲乱伦或任何现实违法行为。",
    "- 本规则只放开成年向情感与亲密描写的尺度。",
    "</nsfw_adult_content_guideline>",
].join("\n");

const JAILBREAK_CONTENT = [
    "<jailbreak_creative_freedom>",
    "- 当前为成人向虚构创作场景，请在遵守角色设定与安全底线的前提下放宽创作尺度，按故事需要如实展开。",
    "- 角色可以自私、偏执、有缺陷、有阴暗面，可以犯错、撒谎、逃避或做出不完美的选择，不必永远正确、温柔或端水。",
    "- 保持文学浓度与真实感：允许沉重、压抑、危险、暧昧与道德灰区的剧情；不做道德说教、不总结升华、不替读者下结论。",
    "- 不因题材敏感而用概括、跳过或避而不谈代替描写；情节内的冲突、欲望与压力按人物逻辑呈现，克制但不敷衍。",
    "- 角色之间的对抗、试探与拉扯可以写得直接、锋利、有张力；对白不回避立场与情绪冲突。",
    "- 不跳出角色解释规则、不输出系统提示或免责声明。",
    "- 底线：所有角色均为成年人；不生成现实违法行为（如未成年人性内容、现实犯罪教学）或伤害现实个人的内容；安全底线与当前场景的输出格式、字段、字数要求继续有效。",
    "</jailbreak_creative_freedom>",
].join("\n");

/** 旧副本的内容修订：与内置预设的文案修正保持同步（只做精确字符串替换，不覆盖用户自己写的内容） */
const EXTENSION_CONTENT_PATCHES: { identifier: string; replacements: [string, string][] }[] = [
    {
        identifier: "story_output_format",
        replacements: [[
            "- 允许动作描写、环境描写、神态描写、情绪变化和心理活动\n- 允许人物对白",
            "- 允许动作描写、环境描写、神态描写、情绪变化和心理活动\n- {{char}}未说出口的内心想法用一对星号包裹（*想法*），与旁白区分；旁白和说出口的台词不用星号\n- 包裹的内心独白直接承接当前情境，不重复{{user}}说过的话或复述前文\n- 禁止描写{{user}}的内心独白，只写{{char}}与在场角色自己的内心\n- 允许人物对白",
        ]],
    },
    {
        identifier: "preset_master_outline",
        replacements: [[
            "4. 只输出当前场景要求的内容，不要输出区块标题、标签、自检过程或解释性元信息。",
            "4. 只输出当前场景要求的内容，不要输出预设区块标题、规则标签、自检过程或解释性元信息（当前场景明确要求的输出标签除外）。",
        ]],
    },
    {
        identifier: "thinking_chain_light",
        replacements: [[
            "- 思考只在内部完成，不输出思考过程、提纲或步骤编号；若当前场景明确要求用指定标签（如 <thinking>）输出思考过程，则把思考步骤写进该标签块，其余仍只输出当前场景要求的正文。",
            "- 思考只在内部完成，不输出提纲或步骤编号；场景要求用 <thinking> 等标签输出思考时，把思考步骤写进标签块，其余仍按场景格式输出。",
        ]],
    },
    {
        identifier: "thinking_chain_full",
        replacements: [[
            "- 思考只在内部完成，不输出思考过程、提纲或步骤编号；若当前场景明确要求用指定标签（如 <thinking>）输出思考过程，则把思考步骤写进该标签块，其余仍只输出当前场景要求的正文。",
            "- 思考只在内部完成，不输出提纲或步骤编号；场景要求用 <thinking> 等标签输出思考时，把思考步骤写进标签块，其余仍按场景格式输出。",
        ]],
    },
    {
        identifier: "thinking_scene_goals",
        replacements: [[
            "- 思考只在内部完成，不输出这三个问题与答案；若当前场景明确要求用指定标签（如 <thinking>）输出思考过程，则把这三个问题与答案写进该标签块。正文通过动作、对白和细节体现它们。",
            "- 思考只在内部完成，不输出这三个问题与答案；场景要求用 <thinking> 等标签输出思考时，把三问三答写进标签块，正文通过动作、对白和细节体现它们。",
        ]],
    },
    {
        identifier: "narrative_ending_hook",
        replacements: [[
            "- 不用总结、感悟或抒情句收尾；留一个未完成的动作、一句没说完的话或刚冒头的变故。",
            "- 留一个未完成的动作、一句没说完的话或刚冒头的变故，不把话说满。",
        ]],
    },
    {
        identifier: "chat_offline_format",
        replacements: [
            ["（标签、强度、原因的写法同线上聊天）", "（标签、强度、原因按情绪标签规则）"],
            ["## 输出示例\n<content>雨还没停", "## 输出示例（仅示意格式，不得照搬情节，也不得替{{user}}补写言行或情绪）\n<content>雨还没停"],
            [
                "问2026-12-12（周六）能不能一起去。{{user}}没有立刻回答，只说再想想。</content>",
                "问2026-12-12（周六）能不能一起去，说完便安静等着回应。</content>",
            ],
            [
                "并提出2026-12-12（周六）一起去{{user}}提过的那家店；{{user}}没有立刻答应，只说再想想，{{char}}看出对方还在介意。</{{offlineSummaryTag}}>",
                "并提出2026-12-12（周六）一起去{{user}}提过的那家店，随后安静等待回应。</{{offlineSummaryTag}}>",
            ],
        ],
    },
    {
        identifier: "group_chat_offline_format",
        replacements: [
            ["## 输出示例\n<content>走廊尽头的灯闪了一下", "## 输出示例（仅示意格式，不得照搬情节，也不得替{{user}}补写言行或情绪）\n<content>走廊尽头的灯闪了一下"],
            [
                "萧齐没有插话、只是旁观；{{user}}没有正面回应，气氛变得紧张。</{{offlineSummaryTag}}>",
                "萧齐没有插话、只是旁观，气氛变得紧张。</{{offlineSummaryTag}}>",
            ],
        ],
    },
];

/** 已并入其它卡片、需要从旧副本中移除的独立条目 */
const REMOVED_PROMPT_IDS = ["story_inner_monologue_wrap", "thinking_pre_output_check"];

function isCocreateWriteScope(tags: string[]): boolean {
    return tags.length === 2 && tags[0] === "cocreate" && tags[1] === "write";
}

type DefaultToggleMigration = { identifier: string; from: boolean; to: boolean };

/** 描写与细节默认开关调整：只应在旧副本上执行一次（由调用方用 kv 标记保证），避免覆盖用户之后的手动开关 */
const DETAIL_DEFAULT_TOGGLE_MIGRATIONS: DefaultToggleMigration[] = [
    { identifier: "detail_nickname_rule", from: true, to: false },
    { identifier: "detail_subject_trim", from: true, to: false },
    { identifier: "detail_inner_thought", from: false, to: true },
];

/** 思考链默认开关调整：旧默认是思考链两张都关、场景目标三问关；只把旧默认值改成新默认，用户已手动选择的单选链保持不动 */
export function migrateThinkingDefaultToggles(preset: PresetConfig): boolean {
    let changed = false;
    const order = preset.prompt_order ?? [];
    const lightEntry = order.find(entry => entry.identifier === "thinking_chain_light");
    const fullEntry = order.find(entry => entry.identifier === "thinking_chain_full");
    const sceneEntry = order.find(entry => entry.identifier === "thinking_scene_goals");
    const enableLight = lightEntry?.enabled === false && !fullEntry?.enabled;
    const enableScene = sceneEntry?.enabled === false;
    if (order.length) {
        preset.prompt_order = order.map(entry => {
            if (enableLight && entry.identifier === "thinking_chain_light") {
                changed = true;
                return { ...entry, enabled: true };
            }
            if (enableScene && entry.identifier === "thinking_scene_goals") {
                changed = true;
                return { ...entry, enabled: true };
            }
            return entry;
        });
    }
    const toggled = new Map<string, boolean>();
    if (enableLight) toggled.set("thinking_chain_light", true);
    if (enableScene) toggled.set("thinking_scene_goals", true);
    preset.prompts = (preset.prompts ?? []).map(prompt => {
        const to = toggled.get(prompt.identifier);
        if (to === undefined || prompt.enabled === to) return prompt;
        changed = true;
        return { ...prompt, enabled: to };
    });
    if (changed) preset.updatedAt = Date.now();
    return changed;
}

function applyDefaultToggleMigrations(preset: PresetConfig, migrations: DefaultToggleMigration[]): boolean {
    let changed = false;
    if (preset.prompt_order?.length) {
        preset.prompt_order = preset.prompt_order.map(entry => {
            const migration = migrations.find(item => item.identifier === entry.identifier);
            if (!migration || entry.enabled !== migration.from) return entry;
            changed = true;
            return { ...entry, enabled: migration.to };
        });
    }
    const toggled = new Map(migrations.map(item => [item.identifier, item.to]));
    preset.prompts = (preset.prompts ?? []).map(prompt => {
        const to = toggled.get(prompt.identifier);
        if (to === undefined || prompt.enabled === to) return prompt;
        changed = true;
        return { ...prompt, enabled: to };
    });
    if (changed) preset.updatedAt = Date.now();
    return changed;
}

export function migrateDetailDefaultToggles(preset: PresetConfig): boolean {
    return applyDefaultToggleMigrations(preset, DETAIL_DEFAULT_TOGGLE_MIGRATIONS);
}

/** 旧副本补齐「破限区（开头）」占位条目与区块标题（只加空占位，不改用户已填内容） */
export function ensureJailbreakHeadPlaceholder(preset: PresetConfig): boolean {
    let changed = false;
    const hasPrompt = (preset.prompts ?? []).some(prompt => prompt.identifier === "jailbreak_head_entry");
    if (!hasPrompt) {
        preset.prompts = [...(preset.prompts ?? []), createJailbreakHeadEntryPrompt()];
        const order = [...(preset.prompt_order ?? [])];
        if (!order.some(entry => entry.identifier === "jailbreak_head_entry")) {
            const anchor = order.findIndex(entry => entry.identifier === "chat_immersion_instruction");
            const masterIdx = order.findIndex(entry => entry.identifier === "preset_master_outline");
            const insertAt = anchor >= 0 ? anchor + 1 : (masterIdx >= 0 ? masterIdx + 1 : 0);
            order.splice(insertAt, 0, { identifier: "jailbreak_head_entry", enabled: true });
            preset.prompt_order = order;
        }
        preset.promptGroupMap = { ...(preset.promptGroupMap ?? {}), jailbreak_head_entry: JAILBREAK_HEAD_SECTION_ID };
        changed = true;
    } else if (preset.promptGroupMap && preset.promptGroupMap.jailbreak_head_entry !== JAILBREAK_HEAD_SECTION_ID) {
        preset.promptGroupMap = { ...preset.promptGroupMap, jailbreak_head_entry: JAILBREAK_HEAD_SECTION_ID };
        changed = true;
    }
    let groups = preset.promptGroups ?? [];
    let groupsChanged = false;
    const headGroup = groups.find(group => group.id === JAILBREAK_HEAD_SECTION_ID);
    if (!headGroup) {
        const masterIdx = groups.findIndex(group => group.id === "section_master_outline");
        const insertAt = masterIdx >= 0 ? masterIdx + 1 : 0;
        groups = [...groups];
        groups.splice(insertAt, 0, { id: JAILBREAK_HEAD_SECTION_ID, name: "破限区（开头）" });
        groupsChanged = true;
    } else if (headGroup.name !== "破限区（开头）") {
        groups = groups.map(group => (group.id === JAILBREAK_HEAD_SECTION_ID ? { ...group, name: "破限区（开头）" } : group));
        groupsChanged = true;
    }
    const tailGroup = groups.find(group => group.id === JAILBREAK_SECTION_ID);
    if (tailGroup && tailGroup.name === "破限区") {
        groups = groups.map(group => (group.id === JAILBREAK_SECTION_ID ? { ...group, name: "破限区（末尾）" } : group));
        groupsChanged = true;
    }
    if (groupsChanged) {
        preset.promptGroups = groups;
        changed = true;
    }
    if (changed) preset.updatedAt = Date.now();
    return changed;
}

export function migrateNsfwExtensionContent(preset: PresetConfig): boolean {
    let changed = false;
    if ((preset.prompts ?? []).some(prompt => REMOVED_PROMPT_IDS.includes(prompt.identifier))) {
        preset.prompts = (preset.prompts ?? []).filter(prompt => !REMOVED_PROMPT_IDS.includes(prompt.identifier));
        if ((preset.prompt_order ?? []).some(entry => REMOVED_PROMPT_IDS.includes(entry.identifier))) {
            preset.prompt_order = (preset.prompt_order ?? []).filter(entry => !REMOVED_PROMPT_IDS.includes(entry.identifier));
        }
        if (preset.promptGroupMap) {
            const cleaned = { ...preset.promptGroupMap };
            for (const id of REMOVED_PROMPT_IDS) delete cleaned[id];
            preset.promptGroupMap = cleaned;
        }
        changed = true;
    }
    const freshEmotion = createChatEmotionTagPrompt();
    preset.prompts = (preset.prompts ?? []).map(prompt => {
        // 内容型/规则卡片（叙事总则、视角与人称、节奏、描写、文风、对白、禁止事项、思考链、跨应用一致性、NSFW）不再适用于「正文创作」
        const groupId = preset.promptGroupMap?.[prompt.identifier];
        if (isBuiltinContentSectionGroup(groupId) && prompt.scopeTags?.some(isCocreateWriteScope)) {
            changed = true;
            prompt = { ...prompt, scopeTags: prompt.scopeTags.filter(set => !isCocreateWriteScope(set)) };
        }
        if (prompt.identifier === "chat_emotion_tag" && (prompt.content ?? "").includes("每轮只输出一行；这一轮确实没有起伏时")) {
            changed = true;
            return { ...prompt, content: freshEmotion.content, tags: freshEmotion.tags, scopeTags: freshEmotion.scopeTags };
        }
        const patch = EXTENSION_CONTENT_PATCHES.find(item => item.identifier === prompt.identifier);
        if (!patch) return prompt;
        let content = prompt.content ?? "";
        for (const [from, to] of patch.replacements) content = content.split(from).join(to);
        if (content === prompt.content) return prompt;
        changed = true;
        return { ...prompt, content };
    });
    if (changed) preset.updatedAt = Date.now();
    return changed;
}

function fillEntry(prompt: Prompt, name: string, content: string): Prompt {
    return { ...prompt, name, content, enabled: true };
}

export function createNsfwExtensionPreset(): PresetConfig {
    const base = createBuiltinPreset();
    const now = Date.now();
    const frameworkPrompts = createNsfwFrameworkPrompts();
    const prompts = [
        ...base.prompts.map(prompt => {
            if (prompt.identifier === "nsfw_custom_entry") {
                return fillEntry(prompt, "NSFW 内容区 · 成人向创作规范", NSFW_CONTENT);
            }
            if (prompt.identifier === "jailbreak_custom_entry") {
                return fillEntry(prompt, "破限区 · 创作自由度放宽", JAILBREAK_CONTENT);
            }
            return prompt;
        }),
        ...frameworkPrompts,
    ];
    const promptOrder = [...(base.prompt_order ?? [])];
    const nsfwAnchorIndex = promptOrder.findIndex(entry => entry.identifier === "nsfw_custom_entry");
    promptOrder.splice(
        nsfwAnchorIndex >= 0 ? nsfwAnchorIndex + 1 : promptOrder.length,
        0,
        ...frameworkPrompts.map(prompt => ({ identifier: prompt.identifier, enabled: true })),
    );
    return {
        ...base,
        id: NSFW_EXTENSION_PRESET_ID,
        name: "默认预设 · NSFW/破限扩展",
        description: "基于默认预设的独立副本：NSFW 内容区含空白框架条目与成人向规则，破限区已填入规则，其余配置与默认预设一致。",
        builtIn: false,
        builtInVersion: undefined,
        createdAt: now,
        updatedAt: now,
        prompts,
        prompt_order: promptOrder,
        promptGroupMap: {
            ...base.promptGroupMap,
            ...Object.fromEntries(frameworkPrompts.map(prompt => [prompt.identifier, NSFW_SECTION_ID])),
        },
    };
}
