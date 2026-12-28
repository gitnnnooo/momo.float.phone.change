// lib/character-language.ts
// 角色设定语言：角色设定里选的语言决定预设里的语言规则
// （正文叙述用中文，角色对白与内心使用角色设定语言；中文角色不注入规则）

export type CharacterLanguageOption = { value: string; label: string };

export const CHARACTER_LANGUAGE_OPTIONS: CharacterLanguageOption[] = [
    { value: "", label: "中文（默认）" },
    { value: "英语（English）", label: "英语（English）" },
    { value: "日语（日本語）", label: "日语（日本語）" },
    { value: "韩语（한국어）", label: "韩语（한국어）" },
    { value: "法语（Français）", label: "法语（Français）" },
    { value: "德语（Deutsch）", label: "德语（Deutsch）" },
    { value: "西班牙语（Español）", label: "西班牙语（Español）" },
    { value: "葡萄牙语（Português）", label: "葡萄牙语（Português）" },
    { value: "俄语（Русский）", label: "俄语（Русский）" },
    { value: "意大利语（Italiano）", label: "意大利语（Italiano）" },
    { value: "泰语（ไทย）", label: "泰语（ไทย）" },
    { value: "越南语（Tiếng Việt）", label: "越南语（Tiếng Việt）" },
    { value: "阿拉伯语（العربية）", label: "阿拉伯语（العربية）" },
];

export function normalizeCharacterLanguage(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed || undefined;
}

function isChineseLanguage(value: string): boolean {
    return /^(中文|汉语|普通话|简体中文|繁體中文|繁体中文|chinese|zh(?:\b|-|_))/i.test(value);
}

/** 非中文的角色语言返回其名称；中文或未设置返回 undefined */
export function resolveCharacterForeignLanguage(value?: string | null): string | undefined {
    const normalized = normalizeCharacterLanguage(value);
    if (!normalized || isChineseLanguage(normalized)) return undefined;
    return normalized;
}

/** 生成注入预设的「角色语言」规则；中文角色返回空字符串（整条不注入） */
export function buildCharacterLanguageInstruction(language?: string | null): string {
    const foreign = resolveCharacterForeignLanguage(language);
    if (!foreign) return "";
    return [
        "<character_language_rule>",
        `- 当前角色 {{char}} 的设定语言是${foreign}。`,
        "- 正文的叙述、旁白、动作、神态、环境描写与摘要一律使用简体中文书写。",
        `- {{char}} 开口说出的对白，以及{{char}}的内心活动（内心独白、心理描写与 [内心] 字段）一律使用${foreign}书写。`,
        "- 若当前场景另有双语翻译规则，按该规则在原文后附加中文译文，不要用译文替换原文；否则不再额外翻译。",
        "- 叙述与角色语言之间自然切换，不逐句标注语言名称，也不逐句翻译。",
        "</character_language_rule>",
    ].join("\n");
}

// 角色本人发言/书写的场景：整段内容都是角色本人的话，直接使用角色设定语言
// （聊天线上文字/语音/视频/追发等、群聊线上、朋友圈本人发帖/评论/回复、小红书本人互动、
// 日记/便签/共鸣心声/信件、阅读批注讨论、访谈回答、加好友留言、论坛发帖）
// 注意：线下/剧情/漫卷/共创正文/冒险是带旁白的叙事场景，走叙事版规则；NPC 任务不在此列
export function isCharacterOwnVoiceAppTags(activeTags: string[]): boolean {
    const tagSet = new Set(activeTags);
    const isOffline = tagSet.has("offline");
    if (tagSet.has("chat")) return !isOffline;
    if (tagSet.has("group_chat")) return !isOffline;
    if (tagSet.has("story") || tagSet.has("vn") || tagSet.has("adventure")) return false;
    if (tagSet.has("cocreate")) return false;
    if (tagSet.has("moments")) return tagSet.has("post") || tagSet.has("comment") || tagSet.has("reply");
    if (tagSet.has("journal")) return true;
    if (tagSet.has("diary")) {
        return tagSet.has("entries") || tagSet.has("notewall") || tagSet.has("notewall_reply") || tagSet.has("personal_notes");
    }
    if (tagSet.has("xiaohongshu")) {
        return tagSet.has("activity") || tagSet.has("reaction") || tagSet.has("comment") || tagSet.has("mention");
    }
    if (tagSet.has("reading")) return tagSet.has("annotate") || tagSet.has("discuss");
    if (tagSet.has("interview_magazine")) return tagSet.has("answer");
    if (tagSet.has("add_friend")) return true;
    if (tagSet.has("forum")) return tagSet.has("post");
    return false;
}

/** 角色本人发言/书写场景（聊天、朋友圈、日记、小红书等）的语言规则；中文角色返回空字符串（整条不注入） */
export function buildCharacterAppLanguageInstruction(language?: string | null): string {
    const foreign = resolveCharacterForeignLanguage(language);
    if (!foreign) return "";
    return [
        "<character_language_rule>",
        `- 当前角色 {{char}} 的设定语言是${foreign}。`,
        `- 本场景中{{char}}本人发言或书写的内容（聊天消息、朋友圈动态与评论、评论回复、日记、信件、帖子等）一律使用${foreign}书写，不要翻译成中文。`,
        "- 场景里其他路人、NPC 等非{{char}}角色的发言保持简体中文。",
        "- 方括号格式标签、字段名、JSON 键名、话题标签、固定选项与情绪标签等格式部分保持原样，不翻译；提示里的中文示例只用来示意格式与语气，不要求正文写成中文。",
        "- 若当前场景另有双语翻译规则，按该规则在原文后附加中文译文，不要用译文替换原文；否则不再额外翻译。",
        "- 不逐句标注语言名称。",
        "</character_language_rule>",
    ].join("\n");
}

export type CharacterLanguageMember = { name: string; language?: string | null };

function collectForeignMembers(members: CharacterLanguageMember[]): Array<{ name: string; language: string }> {
    return members
        .map(member => ({
            name: member.name.trim(),
            language: resolveCharacterForeignLanguage(member.language),
        }))
        .filter((member): member is { name: string; language: string } => Boolean(member.name && member.language));
}

/** 多人群聊/多角色叙事场景：按成员列出各自语言（旁白中文，对白与内心用各自语言）；没有非中文成员时返回空字符串 */
export function buildGroupCharacterLanguageInstruction(members: CharacterLanguageMember[]): string {
    const entries = collectForeignMembers(members);
    if (entries.length === 0) return "";
    const mapping = entries.map(entry => `${entry.name}：${entry.language}`).join("；");
    return [
        "<character_language_rule>",
        `- 本场角色的设定语言：${mapping}。未列出的角色使用简体中文。`,
        "- 正文的叙述、旁白、动作、神态、环境描写与摘要一律使用简体中文书写。",
        "- 列出的角色开口说出的对白，以及该角色的内心活动（内心独白、心理描写与 [内心] 字段）一律使用各自设定的语言；不同角色可以使用不同语言。",
        "- 未列出的角色，对白与内心保持简体中文。",
        "- 方括号格式标签、字段名、JSON 键名、固定选项与情绪标签等格式部分保持原样，不翻译。",
        "- 若当前场景另有双语翻译规则，按该规则在原文后附加中文译文，不要用译文替换原文；否则不再额外翻译。",
        "- 叙述与各角色语言之间自然切换，不逐句标注语言名称，也不逐句翻译。",
        "</character_language_rule>",
    ].join("\n");
}

/** 多角色本人发言/书写场景（线上群聊、共鸣心声、多人写信等）：各角色用自己的设定语言；没有非中文成员时返回空字符串 */
export function buildGroupCharacterAppLanguageInstruction(members: CharacterLanguageMember[]): string {
    const entries = collectForeignMembers(members);
    if (entries.length === 0) return "";
    const mapping = entries.map(entry => `${entry.name}：${entry.language}`).join("；");
    return [
        "<character_language_rule>",
        `- 本场角色的设定语言：${mapping}。未列出的角色使用简体中文。`,
        "- 本场景中角色本人发言或书写的内容（聊天消息、评论、回复、日记、心声、信件等）一律使用各自设定的语言书写，不要翻译成中文；不同角色可以使用不同语言。",
        "- 未列出的角色以及场景里的路人、NPC 等发言保持简体中文。",
        "- 方括号格式标签、字段名、JSON 键名、话题标签、固定选项与情绪标签等格式部分保持原样，不翻译；提示里的中文示例只用来示意格式与语气，不要求正文写成中文。",
        "- 若当前场景另有双语翻译规则，按该规则在原文后附加中文译文，不要用译文替换原文；否则不再额外翻译。",
        "- 不逐句标注语言名称。",
        "</character_language_rule>",
    ].join("\n");
}
