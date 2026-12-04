// lib/offline-image-prompt.ts
// 线下生图：先用文字模型把剧情片段转写成一段画面提示词，
// 再交给生图服务，避免把整段小说原文当成提示词。

import { simpleLLMCall } from "./api-helpers";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";

export type OfflineImageKind = "scene" | "single" | "group";

const COMMON_RULES = [
    "你是 AI 绘画提示词工程师。把给定剧情片段转写成可直接用于文生图的画面提示词。",
    "硬性规则：",
    "1. 只写画面：地点、空间结构、陈设、光线、天气、色调、氛围、镜头与构图；人物部分只写外貌、服装、发型、表情、姿态，不写对白、心理活动、剧情经过。",
    "2. 画面中的人物数量必须严格符合指定类型，不得出现任何多余人物（含背景路人、人影、身体局部、镜中倒影）。",
    "3. 不复述剧情、不解释、不加标题或引号，中文 80~160 字，只输出一段描述。",
].join("\n");

const KIND_RULES: Record<OfflineImageKind, string> = {
    scene: [
        "本张是「空镜」：只允许描写环境本身，画中必须没有任何人。",
        "不要使用「她/他/角色/两人」等人物主语，改从环境视角描述（如：窗边、沙发上、桌面、墙上的光影）。",
        "禁止出现：人物、人影、路人、背影、手、腿、脸部、衣物穿在人身上的描述；原文中的人物动作一律忽略，只提取「事情发生在哪里」。",
        "可以保留环境痕迹（如沙发上的外套、桌上的两杯水、半开的门），但不能有人。",
        "示例：午后阳光透过白纱窗帘落在浅木色地板上；靠窗的布艺沙发搭着针织毯，旁边是木质茶几与几盆绿植，空气中浮着细微尘埃。",
        "输出模板：空镜，[地点与环境结构]，[时间/天气/光线]，[陈设细节]，[色调与氛围]，[镜头视角与构图]，画面中空无一人。",
    ].join("\n"),
    single: [
        "本张是「单人画面」：只允许出现「{name}」一个人，不得出现用户或其他任何人。",
        "必须描写：姿态动作、表情、服装与发型、所处位置与周围环境。",
        "输出模板：[name]单人画面：[姿态动作]，[表情]，[服装与发型]，身处[环境]，[光线与氛围]，[镜头]；画面中只有「{name}」一个人。",
    ].join("\n"),
    group: [
        "本张是「合照」：只允许出现「{name}」和用户两个人，不得出现第三人。",
        "必须明确两人的位置关系（并肩/相对/拥抱/牵手等）、各自动作表情与朝向，以及共同所处的环境。",
        "输出模板：[name]与用户的合照：两人[位置关系与互动]，[各自姿态与表情]，[服装]，位于[环境]，[光线与氛围]，[镜头]；画面中只有两个人物。",
    ].join("\n"),
};

/** 空镜里出现这些词，视为模型仍写到了人，需要重写/过滤 */
const PERSON_WORD_PATTERN = /(人物|人影|路人|人群|背影|身影|他们|她们|他的|她的|用户|两人|三人|男人|女人|少年|少女|孩子|穿着|裙子|衬衫|外套穿|发丝|手臂|肩膀|嘴唇|眼睛|脸庞|双腿)/;

/** 去掉「没有任何人/空无一人」这类否定表达，避免把合规描述误判成写了人物 */
function normalizeForPersonCheck(text: string): string {
    return text
        .replace(/(没有|无)(任何)?(其他)?人物/g, "")
        .replace(/空无一人|空无旁人|不见人影|无人/g, "");
}

function hasPersonWords(text: string): boolean {
    return PERSON_WORD_PATTERN.test(normalizeForPersonCheck(text));
}

function stripScenePeople(text: string): string {
    // 按句号和逗号切分：只删掉含人物的分句，保留同一句里的环境描写
    const parts = text
        .split(/[。；;！!？?\n，,]/)
        .map(item => item.trim())
        .filter(Boolean)
        .filter(part => !hasPersonWords(part));
    if (parts.length === 0) return "";
    return `${parts.join("，")}。`;
}

async function callModel(
    apiConfig: NonNullable<ReturnType<typeof loadApiConfigs>[number] | undefined>,
    prompt: string,
    signal?: AbortSignal,
): Promise<{ text: string | null; error?: string }> {
    try {
        const result = await simpleLLMCall(apiConfig, [
            { role: "system", content: "你是专业的 AI 绘画提示词工程师，擅长把小说剧情转写成可直接用于文生图模型的画面描述。" },
            { role: "user", content: prompt },
        ], { temperature: 0.7, label: "线下生图提示词", signal });
        const text = result.content?.trim();
        if (!text) return { text: null, error: result.error || "模型没有返回内容" };
        return { text: text.replace(/^["“”]+|["“”]+$/g, "").slice(0, 400) };
    } catch (error) {
        return { text: null, error: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * 把一段线下剧情转写成文生图提示词。
 * 失败时返回 error，由调用方回退并提示原因。
 */
export async function buildOfflineImagePrompt(params: {
    characterId?: string;
    characterName: string;
    kind: OfflineImageKind;
    storyText: string;
    signal?: AbortSignal;
}): Promise<{ text: string | null; error?: string }> {
    const story = params.storyText.trim();
    if (!story) return { text: null, error: "没有可参考的剧情" };

    const bindings = loadBindingConfig();
    const apiConfigs = loadApiConfigs();
    const slot = resolveBinding(bindings, params.characterId, "chat");
    const apiConfigId = slot.apiConfigId || bindings.globalDefaults.apiConfigId;
    const apiConfig = apiConfigId ? apiConfigs.find(config => config.id === apiConfigId) : undefined;
    if (!apiConfig) return { text: null, error: "未配置可用的聊天模型" };

    const rule = KIND_RULES[params.kind].replace(/\{name\}/g, params.characterName);
    const buildPrompt = (extra = "") => [
        "下面是角色最近的对话与剧情上下文（按时间顺序，可能包含多轮）：",
        '"""',
        story.slice(-3000),
        '"""',
        "",
        "请先根据上下文判断角色此刻身处的具体环境（地点、室内/室外、时间、天气、光线、周围陈设与氛围），环境描写必须来自上下文，不要臆造无关场景。",
        "",
        COMMON_RULES,
        "",
        rule,
        extra ? `\n补充要求：${extra}` : "",
    ].join("\n");

    let result = await callModel(apiConfig, buildPrompt(), params.signal);
    if (!result.text) {
        console.warn("[offline-image-prompt] 画面提示词生成失败：", result.error);
        return result;
    }
    let text = result.text;

    // 空镜兜底：模型仍写到人时，先强硬重写一次，再按句子过滤人物描述
    if (params.kind === "scene" && hasPersonWords(text)) {
        result = await callModel(
            apiConfig,
            buildPrompt("这是空镜，输出中不得出现任何人物词汇或人物动作，只能写环境、陈设、光线与氛围。"),
            params.signal,
        );
        if (!result.text) return result;
        text = result.text;
        if (hasPersonWords(text)) {
            const stripped = stripScenePeople(text);
            return stripped
                ? { text: stripped }
                : { text: null, error: "模型返回的画面仍包含人物描写" };
        }
    }
    return { text };
}
