// lib/emotion-types.ts
// 情绪系统（心潮）的公共类型与常量：11 股驱力、情绪标签白名单、事件类型。
// 数值统一用 0-100 存储，与界面、注入文本保持一致。

/** 11 股驱力：前 8 股会自己上涨，后 3 股只由事件抬起后回落。 */
export type DriveId =
    | "missing"
    | "concern"
    | "share"
    | "curiosity"
    | "boredom"
    | "ambition"
    | "desire"
    | "reflection"
    | "sadness"
    | "anger"
    | "partiality";

export const DRIVE_IDS: DriveId[] = [
    "missing",
    "concern",
    "share",
    "curiosity",
    "boredom",
    "ambition",
    "desire",
    "reflection",
    "sadness",
    "anger",
    "partiality",
];

export const DRIVE_LABELS: Record<DriveId, string> = {
    missing: "想念",
    concern: "牵挂",
    share: "分享欲",
    curiosity: "好奇",
    boredom: "无聊",
    ambition: "野心",
    desire: "情欲",
    reflection: "反思",
    sadness: "难过",
    anger: "愤怒",
    partiality: "偏爱",
};

export type DriveRule = {
    /** 每小时自己上涨的点数（0-100 刻度）。0 表示不会自己涨。 */
    ratePerHour: number;
    /** 静息天花板：自己最多涨到这里。 */
    cap: number;
    /** 不会自己涨的驱力用半衰期回落（小时）。 */
    halfLifeHours?: number;
};

export const DRIVE_RULES: Record<DriveId, DriveRule> = {
    missing: { ratePerHour: 10.5, cap: 82 },
    concern: { ratePerHour: 9.0, cap: 78 },
    share: { ratePerHour: 4.5, cap: 55 },
    curiosity: { ratePerHour: 3.0, cap: 50 },
    boredom: { ratePerHour: 3.0, cap: 50 },
    ambition: { ratePerHour: 2.2, cap: 45 },
    desire: { ratePerHour: 2.0, cap: 50 },
    reflection: { ratePerHour: 1.3, cap: 42 },
    sadness: { ratePerHour: 0, cap: 55, halfLifeHours: 10 },
    anger: { ratePerHour: 0, cap: 55, halfLifeHours: 6 },
    partiality: { ratePerHour: 0, cap: 55, halfLifeHours: 12 },
};

/** 情绪词白名单：前 8 个是底子，后 14 个是起因。 */
export const MOOD_BASE_LABELS = ["雀跃", "安心", "平静", "松弛", "紧绷", "倦", "低落", "烦躁"] as const;
export const MOOD_CAUSE_LABELS = [
    "心动", "害羞", "得意", "骄傲", "心疼", "不平", "自责",
    "委屈", "失落", "舍不得", "生气", "吃醋", "想念", "不安",
] as const;

export type MoodLabel = (typeof MOOD_BASE_LABELS)[number] | (typeof MOOD_CAUSE_LABELS)[number];

export function isKnownMoodLabel(value: unknown): value is MoodLabel {
    if (typeof value !== "string") return false;
    return (MOOD_BASE_LABELS as readonly string[]).includes(value)
        || (MOOD_CAUSE_LABELS as readonly string[]).includes(value);
}

/** 互动类型：由判定模型给出，决定哪几股驱力被满足或被抬起。 */
export type EmotionEventType =
    | "companionship"
    | "affection"
    | "intimacy"
    | "sharing"
    | "discovery"
    | "task_progress"
    | "reflection"
    | "reconciliation"
    | "soothe"
    | "conflict"
    | "loss"
    | "slighted"
    | "intrigued"
    | "empathy"
    | "none";

export const EMOTION_EVENT_LABELS: Record<EmotionEventType, string> = {
    companionship: "陪伴",
    affection: "亲昵",
    intimacy: "亲密",
    sharing: "分享",
    discovery: "发现",
    task_progress: "推进",
    reflection: "反思",
    reconciliation: "和好",
    soothe: "哄",
    conflict: "冲突",
    loss: "失落",
    slighted: "被冷落",
    intrigued: "卖关子",
    empathy: "共情",
    none: "平常",
};

export const EMOTION_EVENT_TYPES: EmotionEventType[] = [
    "companionship", "affection", "intimacy", "sharing", "discovery",
    "task_progress", "reflection", "reconciliation", "soothe", "conflict",
    "loss", "slighted", "intrigued", "empathy", "none",];

export type EmotionEventEffect = {
    /** 被满足的驱力：按当前值的百分比往下松。 */
    relax?: Partial<Record<DriveId, number>>;
    /** 被抬起的驱力：按点数往上抬。 */
    raise?: Partial<Record<DriveId, number>>;
    /** 对愉悦/唤醒的推拉（0-100 刻度）。 */
    valence?: number;
    arousal?: number;
};

/** 手册第 3、4 章的互动效果表。 */
export const EMOTION_EVENT_EFFECTS: Record<EmotionEventType, EmotionEventEffect> = {
    companionship: {
        relax: { concern: 0.18, partiality: 0.15, share: 0.08, missing: 0.06 },
        valence: 6,
        arousal: 2,
    },
    affection: {
        relax: { partiality: 0.35, missing: 0.22, concern: 0.15 },
        valence: 12,
        arousal: 8,
    },
    intimacy: {
        relax: { desire: 0.55, missing: 0.45, partiality: 0.45, concern: 0.15 },
        valence: 15,
        arousal: 20,
    },
    sharing: {
        relax: { share: 0.14, partiality: 0.10, curiosity: 0.10 },
        valence: 8,
        arousal: 6,
    },
    discovery: {
        relax: { curiosity: 0.15, boredom: 0.12 },
        valence: 5,
        arousal: 10,
    },
    task_progress: {
        relax: { ambition: 0.15 },
        valence: 4,
        arousal: 0,
    },
    reflection: {
        relax: { reflection: 0.15 },
        valence: 0,
        arousal: -8,
    },
    reconciliation: {
        relax: { anger: 0.65, sadness: 0.45, partiality: 0.40, concern: 0.04 },
        valence: 14,
        arousal: -5,
    },
    conflict: {
        raise: { anger: 25, sadness: 12 },
        valence: -18,
        arousal: 20,
    },
    loss: {
        raise: { sadness: 25, concern: 4 },
        valence: -15,
        arousal: -5,
    },
    slighted: {
        raise: { partiality: 25 },
        valence: -10,
        arousal: 6,
    },
    intrigued: {
        raise: { curiosity: 15 },
        valence: 3,
        arousal: 8,
    },
    empathy: {
        raise: { sadness: 12, anger: 6 },
        valence: -4,
        arousal: 4,
    },
    // 哄：按这一场里哄过几次逐档软化，具体百分比在引擎里算。
    soothe: {},
    none: {},
};

/** 驱力档位：注入文本里显示的「静/平/涨/落/涌」。 */
export type DriveTier = "静" | "平" | "涨" | "落" | "涌";

export type DriveSnapshot = {
    value: number;
    tier: DriveTier;
    /** 最近两小时的变化量（用于判定涨/落）。 */
    delta2h: number;
};

export type DriveState = {
    value: number;
    /** 饱足期结束时间：这之前不再上涨。 */
    satietyUntil?: number;
    /** 最近一次变化时间。 */
    lastChangeAt?: number;
    /** 最近两小时的净变化，用于判定「涨 / 落」档位。 */
    delta2h?: number;
};

export type EmotionMood = {
    /** 展示用情绪词（白名单内）。 */
    label: MoodLabel;
    /** 强度 0-100。 */
    intensity: number;
    /** 起因/来由，≤20 字。 */
    cause?: string;
    /** 愉悦轴 0-100。 */
    valence: number;
    /** 唤醒轴 0-100。 */
    arousal: number;
    updatedAt: number;
    /** 最近一次变化的方向，用于「正在回落」之类的描述。 */
    trend?: "up" | "down" | "flat";
};

export type EmotionEventRecord = {
    id: string;
    at: number;
    type: EmotionEventType;
    /** ≤30 字的事件摘要，来自判定结果。 */
    summary?: string;
    /** 本次事件对驱力的实际改动（点数）。 */
    deltas?: Partial<Record<DriveId, number>>;
    /** 这次事件改动的情绪两根轴与强度（删消息回滚用）。 */
    moodDeltas?: { valence?: number; arousal?: number; intensity?: number };
    /** 触发这一笔的那条用户消息 id：删除该消息时按它回滚。 */
    messageId?: string;
};

/** 按小时采样的潮汐快照，供曲线使用（最多保留 7 天）。 */
export type EmotionSnapshot = {
    at: number;
    mood: MoodLabel;
    valence: number;
    arousal: number;
    drives: Partial<Record<DriveId, number>>;
};

/** 浮标：情绪被点亮过的时刻，点开能看到是哪句话。 */
export type EmotionMarker = {
    id: string;
    at: number;
    label: MoodLabel;
    intensity: number;
    cause?: string;
    /** 触发这一下的原文片段（≤40 字）。 */
    snippet?: string;
    /** 触发这一下的用户消息 id：删消息时一起清掉。 */
    messageId?: string;
};

/** 潮汐快照上限：约 7 天的小时采样。 */
export const EMOTION_SNAPSHOT_LIMIT = 24 * 7;
/** 浮标上限。 */
export const EMOTION_MARKER_LIMIT = 60;

export type EmotionPendingExchange = {
    id: string;
    at: number;
    userText: string;
    assistantText: string;
    /** 这一轮的用户消息 id；删消息时把还没判定的互动一起丢掉。 */
    messageId?: string;
};

/** 误操作回滚点：手动事件前的一整份状态。 */
export type EmotionUndo = {
    at: number;
    /** 被撤销的那一笔叫什么（如「失落」）。 */
    label: string;
    snapshot: Omit<EmotionState, "undo">;
};

export type EmotionState = {
    schemaVersion: 1;
    scopeId: string;
    characterId: string;
    drives: Record<DriveId, DriveState>;
    mood: EmotionMood;
    events: EmotionEventRecord[];
    /** 小时级潮汐快照（曲线用）。 */
    snapshots: EmotionSnapshot[];
    /** 浮标：被点亮的情绪时刻。 */
    markers: EmotionMarker[];
    /** 上一次采样时间。 */
    lastSnapshotAt: number;
    lastTickAt: number;
    lastClassifyAt: number;
    pending: EmotionPendingExchange[];
    /** 今天共情已用掉的额度（按亲疏档位，原版每天有上限）。 */
    empathyDay?: { date: string; spent: Partial<Record<EmpathyTarget, number>> };
    /** 记忆联动：哪条记忆什么时候把牵挂推高过（六小时冷却 + 每日上限）。 */
    memoryBumps?: { id: string; at: number; amount?: number }[];
    /** 最近一次手动事件的回滚点；自动判定或新事件会把它顶掉。 */
    undo?: EmotionUndo;
    /** 情绪体质：影响增减幅度与回落速度（缺省按普通处理）。 */
    temperament?: EmotionTemperament;
    updatedAt: number;
};

export type EmpathyTarget = "self" | "family" | "known" | "stranger";

/** 情绪体质档位：低 / 普通 / 高 */
export type EmotionTemperamentTier = "low" | "normal" | "high";

/**
 * 每个角色的情绪体质：
 * - sensitivity：对负面事件（生气、难过、偏心）的敏感度
 * - expressiveness：正面事件与情绪强度的外放程度
 * - recovery：回落速度（越高回落越快）
 */
export type EmotionTemperament = {
    sensitivity: EmotionTemperamentTier;
    expressiveness: EmotionTemperamentTier;
    recovery: EmotionTemperamentTier;
};

export const DEFAULT_EMOTION_TEMPERAMENT: EmotionTemperament = {
    sensitivity: "normal",
    expressiveness: "normal",
    recovery: "normal",
};

/** 档位 → 倍率。 */
export const EMOTION_TEMPERAMENT_FACTOR: Record<EmotionTemperamentTier, number> = {
    low: 0.75,
    normal: 1,
    high: 1.35,
};

export const EMOTION_TEMPERAMENT_LABELS: Record<EmotionTemperamentTier, string> = {
    low: "低",
    normal: "普通",
    high: "高",
};

/** 每一档每天最多给出多少共情（0-100 刻度，原版 0.5 / 0.4 / 0.3 / 0.15）。 */
export const EMPATHY_DAILY_CAP: Record<EmpathyTarget, number> = {
    self: 50,
    family: 40,
    known: 30,
    stranger: 15,
};

export const EMPATHY_TARGET_LABELS: Record<EmpathyTarget, string> = {
    self: "她自己",
    family: "她的家人",
    known: "她认识的人",
    stranger: "陌生人",
};

export type EmotionConfig = {
    enabled: boolean;
    injectionEnabled: boolean;
    /** 参与情绪系统的角色；undefined = 全部角色（兼容旧配置），空数组 = 全部关闭（默认）。 */
    enabledCharacterIds?: string[];
    /** 每个角色的情绪体质：key = characterId。 */
    temperaments?: Record<string, EmotionTemperament>;
    /** 注入文本最大字数，默认 200。 */
    promptMaxChars: number;
    /** 记忆联动档位：off 关闭，light 轻（默认），medium 中。 */
    memoryLink: "off" | "light" | "medium";
    /** 关系联动：关系底色轻微影响情绪静息位置（默认开，幅度很小）。 */
    relationshipLink: boolean;
};

/** 默认不启用、不注入、不选中任何角色：由用户手动打开后再选人。 */
export const DEFAULT_EMOTION_CONFIG: EmotionConfig = {
    enabled: false,
    injectionEnabled: false,
    enabledCharacterIds: [],
    promptMaxChars: 200,
    memoryLink: "light",
    relationshipLink: true,
};

export type EmotionTag = {
    label: MoodLabel;
    intensity: number;
    cause?: string;
};
