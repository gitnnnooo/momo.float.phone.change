// lib/relationship-types.ts
// 关系与亲密系统（「关系更新」）的公共类型。
// 情绪系统管「此刻」，这里管「长久」。
//
// v5 起不再拆关系线：一个人和你之间只有一条描述，把同时存在的关系写在同一句里
// （例：师生（他是你的历史系教授），同时是恋人（刚在一起，没公开））。
// 关系底色（四值）也只有一份，用来决定这段关系里 TA 的分寸。

/** 四值：关系底色，0-100。 */
export type RelationshipValues = {
    goodwill: number;
    trust: number;
    intimacy: number;
    tension: number;
};

export const RELATIONSHIP_VALUE_META: { id: keyof RelationshipValues; label: string; hint: string }[] = [
    { id: "goodwill", label: "好感", hint: "喜不喜欢跟对方相处" },
    { id: "trust", label: "信任", hint: "敢不敢把事交给对方" },
    { id: "intimacy", label: "亲密", hint: "能靠到多近、说多私密的话" },
    { id: "tension", label: "张力", hint: "没解开的别扭与戒备" },
];

/** 关系指数：四值合成一个 0-100 的进度，界面上当刻度用。 */
export function computeRelationshipScore(values: RelationshipValues): number {
    const base = values.goodwill * 0.34 + values.trust * 0.34 + values.intimacy * 0.32;
    return Math.max(0, Math.min(100, base - values.tension * 0.25));
}

const BAND_LABELS = ["低", "中", "偏高", "高"] as const;

/** 四值分档（每 25 一档）：用来判断「跨档」，也是给模型的定性描述。 */
export function valueBand(value: number): (typeof BAND_LABELS)[number] {
    const clamped = Math.min(100, Math.max(0, value));
    return BAND_LABELS[Math.min(3, Math.floor(clamped / 25))];
}

/** 四值档位签名：档位一变，关系与行为描述就该跟着重判。 */
export function valueSignature(values: RelationshipValues): string {
    return `g${Math.floor(values.goodwill / 25)}t${Math.floor(values.trust / 25)}i${Math.floor(values.intimacy / 25)}x${Math.floor(values.tension / 25)}`;
}

/** 「好感偏高、信任中、亲密偏高、张力高」：给模型和界面用的定性描述，不报数字。 */
export function describeValues(values: RelationshipValues): string {
    return RELATIONSHIP_VALUE_META
        .map(meta => `${meta.label}${valueBand(values[meta.id])}`)
        .join("、");
}

/** 只用四值写一句「现状」，没有关系描述时兜底行为描述也靠它。 */
export function describeValuesSentence(values: RelationshipValues): string {
    if (values.tension >= 70) {
        return "关系里有没解开的矛盾：语气容易发紧，翻旧账、说狠话、冷处理轮着来，随时可能摊牌。";
    }
    if (values.intimacy >= 70 && values.tension < 40) {
        return "靠得很近：话不必说完也懂，亲昵自然，遇事第一个想到对方。";
    }
    if (values.intimacy >= 45) {
        return "能靠近也能收住：会分享私事，偶尔试探边界，还没完全放下防备。";
    }
    if (values.goodwill >= 50 && values.trust >= 50) {
        return "相处顺畅：愿意搭话、愿意帮忙，客气里带着熟悉。";
    }
    return "还隔着距离：礼貌、简短，只聊当下的事，不主动打听私事。";
}

export type RelationshipLabelSource = "ai" | "manual" | "template";

export type RelationshipLabelMeta = {
    at: number;
    source: RelationshipLabelSource;
    /** 锁定后 AI 判读不再覆盖这条描述。 */
    locked?: boolean;
};

/** 关系描述的变化记录：什么时候、被谁改成了什么。 */
export type RelationshipLabelRecord = {
    at: number;
    label: string;
    source: RelationshipLabelSource;
};

export type RelationshipPatchSource = "template" | "ai" | "manual";

export type RelationshipPatchMeta = {
    generatedAt: number;
    /** 生成时依据的关系描述与四值档位：对不上就说明这份描述该重写了。 */
    label: string;
    signature: string;
    source: RelationshipPatchSource;
    /** 锁定后不会自动重写，只能手动触发。 */
    locked?: boolean;
};

export type RelationshipPatchSnapshot = {
    at: number;
    label: string;
    text: string;
};

/** 一次四值结算留下的流水：界面用它讲清「哪一轮、从多少到多少」。 */
export type RelationshipSettleRecord = {
    at: number;
    source: "auto" | "manual";
    before: RelationshipValues;
    after: RelationshipValues;
    /** 这一笔由什么触发（冲突、和好、情绪标签…），自动结算才有。 */
    note?: string;
};

/** 底色是谁定的：init = 新建默认，ai = 判读给出，manual = 手动拖过。 */
export type RelationshipValuesMeta = {
    at: number;
    source: "init" | "ai" | "manual";
};

export type RelationshipState = {
    schemaVersion: 5;
    characterId: string;
    /** 唯一一份底色：属于「这个角色和你」。 */
    values: RelationshipValues;
    valuesMeta?: RelationshipValuesMeta;
    /** 一句话描述所有关系：可以并列多种关系，用「；」或逗号分开。 */
    label: string;
    /** 判读依据：对话里最直接的一句话/情节，给用户看来源。 */
    evidence?: string;
    labelMeta?: RelationshipLabelMeta;
    labelHistory: RelationshipLabelRecord[];
    /** 行为描述：这段关系里 TA 的称呼、边界、主动性、情绪表达。 */
    personaPatch: string;
    personaPatchMeta?: RelationshipPatchMeta;
    /** 行为描述历史：用于回滚。 */
    patchHistory: RelationshipPatchSnapshot[];
    /** 四值结算流水。 */
    settleHistory: RelationshipSettleRecord[];
    /** 最近几轮对话摘录：AI 判读时当证据。 */
    recentExcerpt?: string;
    interactions: number;
    lastInteractionAt: number;
    lastSettleAt: number;
    updatedAt: number;
};

/** 界面上显示的关系描述：没判读就给个占位。 */
export function describeRelationship(state: RelationshipState): string {
    return state.label.trim() || "还没判读";
}

export type RelationshipConfig = {
    enabled: boolean;
    /** 是否把行为描述注入提示词。 */
    injectionEnabled: boolean;
    /** 自动更新：每轮回复后结算四值；跨档时自动重判关系并重写行为描述。 */
    autoUpdate: boolean;
    /** 关系描述或四值档位变化时，自动重写行为描述（有 API 用 AI，没有就用模板）。 */
    autoRewritePatch: boolean;
    /** 保护核心项：价值观、口癖、说话节奏不改，只调关系表现。 */
    protectCore: boolean;
    enabledCharacterIds?: string[];
    promptMaxChars: number;
};

export const DEFAULT_RELATIONSHIP_CONFIG: RelationshipConfig = {
    enabled: true,
    injectionEnabled: true,
    autoUpdate: true,
    autoRewritePatch: true,
    protectCore: true,
    promptMaxChars: 600,
};

/** 新档案的默认底色：还不熟，但也没有矛盾。 */
export function createRelationshipValues(): RelationshipValues {
    return { goodwill: 10, trust: 8, intimacy: 5, tension: 0 };
}
