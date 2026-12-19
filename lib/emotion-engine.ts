// lib/emotion-engine.ts
// 情绪引擎：纯函数，负责时间推进（惰性结算）、事件结算与档位判定。
// 不依赖浏览器 API 之外的任何东西，方便单测与在任意入口复用。

import {
    DEFAULT_EMOTION_TEMPERAMENT,
    DRIVE_IDS,
    DRIVE_LABELS,
    DRIVE_RULES,
    EMOTION_EVENT_EFFECTS,
    EMOTION_MARKER_LIMIT,
    EMOTION_SNAPSHOT_LIMIT,
    EMOTION_TEMPERAMENT_FACTOR,
    MOOD_CAUSE_LABELS,
    type DriveId,
    type DriveState,
    type DriveTier,
    type EmotionEventType,
    type EmotionMarker,
    type EmotionMood,
    type EmotionSnapshot,
    type EmotionState,
    type EmotionTag,
    type EmotionTemperament,
    type EmotionTemperamentTier,
} from "./emotion-types";

const HOUR_MS = 60 * 60 * 1000;
/** 惰性结算最多回溯 30 天，避免长时间没打开时循环过久。 */
const MAX_TICK_STEPS = 24 * 30;
/** 情绪回落静息位置（0-100 刻度）。 */
export const MOOD_VALENCE_BASELINE = 55;
export const MOOD_AROUSAL_BASELINE = 30;
/** 饱足期最长 2.5 小时。 */
const SATIETY_MS = 2.5 * HOUR_MS;
/** 同一种互动一小时内再来，效果减半（原版只作用于「松一截」）。 */
const ANTI_SPAM_MS = HOUR_MS;
/** 怎么松都不会低于天花板的 35%。 */
const RELAX_FLOOR_RATIO = 0.35;
/** 同一场架里吵架的涨幅逐次递减（原版 CONFLICT_STEP）。 */
const CONFLICT_STEP = 0.7;
/** 负面事件最多把驱力顶到哪（原版 NEG_EVENT_CAP：愤怒 0.85、难过/偏爱 0.75）。 */
const NEG_RAISE_CAP: Partial<Record<DriveId, number>> = { anger: 85, sadness: 75, partiality: 75 };
/** 一场架的判定窗口：四小时内、中间没有和好。 */
const CONFLICT_LOOKBACK_MS = 4 * HOUR_MS;
/** 起因情绪亮多久（原版 causeHoldMin = 15 分钟）。 */
const CAUSE_HOLD_MS = 15 * 60_000;
/** 底子情绪换词的最小间隔（原版 baseHoldMin = 10 分钟）。 */
const BASE_LABEL_HOLD_MS = 10 * 60_000;
/** 轴变化超过这个量才允许提前换词（原版 margin = 0.10）。 */
const BASE_LABEL_SHIFT = 10;
/** 哄：还在气时被亲昵，只软一小截，最低停到静线（原版 SOOTHE）。 */
const SOOTHE = { first: 0.10, step: 0.05, max: 0.25, floor: 25 };
/** 生气每回落一点，三成转成难过（原版 ANGER_TO_GRIEVE）。 */
const ANGER_TO_GRIEVE = 0.3;
/** 明确松口的说法（原版 EXPLICIT_MAKEUP）；问句不算。 */
const EXPLICIT_MAKEUP = /原谅|不气了|不生气|没生气|气消|消气|和好|不怪你|没事了|不吵|不闹/;
const QUESTION_TAIL = /[?？]\s*$|(吗|么|呢|嘛)[~～。.!！\s]*$/;
/** 这些互动会在时间线上留浮标。 */
const MARKER_EVENT_TYPES: EmotionEventType[] = ["conflict", "loss", "reconciliation", "affection", "intimacy", "slighted"];
/** 事件落浮标时用的情绪词：浮标记的是「被点亮的那一下」，不该显示底子词。 */
const EVENT_MARKER_LABELS: Partial<Record<EmotionEventType, EmotionMood["label"]>> = {
    conflict: "生气",
    loss: "失落",
    slighted: "委屈",
    affection: "心动",
    intimacy: "心动",
    reconciliation: "安心",
};

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function emptyDrive(): DriveState {
    return { value: 0 };
}

/** 这一段算同一场架：中间没有和好的吵架次数。 */
function conflictStreak(events: EmotionState["events"], now: number): number {
    let count = 0;
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (now - event.at > CONFLICT_LOOKBACK_MS) break;
        if (event.type === "reconciliation") break;
        if (event.type === "conflict") count += 1;
    }
    return count;
}

/** 这一场架里哄过几次（和好之后重新算）。 */
function sootheCount(events: EmotionState["events"], now: number): number {
    let count = 0;
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (now - event.at > CONFLICT_LOOKBACK_MS) break;
        if (event.type === "reconciliation") break;
        if (event.type === "soothe") count += 1;
    }
    return count;
}

/** 这一句是否真的在松口（陈述式，问句不算）。 */
export function explicitMakeup(text: string): boolean {
    return String(text ?? "")
        .split(/[。！!；;\n，,]/)
        .some(clause => EXPLICIT_MAKEUP.test(clause) && !QUESTION_TAIL.test(clause.trim()));
}

/** 这一场架里是否已经和好过（中间没有新的冲突）。 */
export function hasReconciliationThisEpisode(events: EmotionState["events"], now: number): boolean {
    for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (now - event.at > CONFLICT_LOOKBACK_MS) break;
        if (event.type === "conflict") return false;
        if (event.type === "reconciliation") return true;
    }
    return false;
}

/** 两根轴落成一个底子情绪词。 */
export function moodLabelFromAxes(valence: number, arousal: number): EmotionMood["label"] {
    if (valence >= 65 && arousal >= 55) return "雀跃";
    if (valence < 45 && arousal >= 55) return "烦躁";
    if (valence < 45) return "低落";
    if (valence >= 60 && arousal < 45) return "安心";
    if (arousal >= 65) return "紧绷";
    if (valence >= 60) return "安心";
    if (arousal < 22 && valence < 58) return "倦";
    if (valence >= 55 && arousal < 30) return "松弛";
    return "平静";
}

export function createInitialEmotionState(scopeId: string, characterId: string, now = Date.now()): EmotionState {
    const drives = {} as Record<DriveId, DriveState>;
    for (const id of DRIVE_IDS) drives[id] = emptyDrive();
    return {
        schemaVersion: 1,
        scopeId: scopeId || "solo",
        characterId,
        drives,
        mood: {
            label: moodLabelFromAxes(MOOD_VALENCE_BASELINE, MOOD_AROUSAL_BASELINE),
            intensity: 30,
            valence: MOOD_VALENCE_BASELINE,
            arousal: MOOD_AROUSAL_BASELINE,
            updatedAt: now,
            trend: "flat",
        },
        events: [],
        snapshots: [],
        markers: [],
        lastSnapshotAt: now,
        lastTickAt: now,
        lastClassifyAt: 0,
        pending: [],
        updatedAt: now,
    };
}

/** 凌晨 1:00–8:00 大部分驱力不涨：TA 睡觉时不会越憋越满。 */
function isFrozenHour(hour: number): boolean {
    return hour >= 1 && hour < 8;
}

/** 22:00–6:00 想念与情欲只按平时 40% 的速度涨。 */
function isSlowNightHour(hour: number): boolean {
    return hour >= 22 || hour < 6;
}

function decayToward(value: number, baseline: number, halfLifeHours: number, hours: number): number {
    if (hours <= 0 || value === baseline) return value;
    return baseline + (value - baseline) * Math.pow(0.5, hours / halfLifeHours);
}

/** 取角色的情绪体质，没设置按普通处理。 */
function temperamentOf(state: EmotionState): EmotionTemperament {
    return state.temperament ?? DEFAULT_EMOTION_TEMPERAMENT;
}

function tierFactor(tier: EmotionTemperamentTier): number {
    return EMOTION_TEMPERAMENT_FACTOR[tier] ?? 1;
}

/**
 * 惰性结算：把 lastTickAt 到 now 之间的时间一次性推进。
 * - 会自己涨的驱力按时速涨到天花板（考虑凌晨冻结、夜里放慢、饱足期）
 * - 只由事件抬起的驱力按半衰期回落
 * - 情绪两根轴向静息位置回落
 */
export function tickEmotionState(
    state: EmotionState,
    now = Date.now(),
    /** 关系联动：给情绪底子一个轻量偏移（正负几点），不改账本结构。 */
    baselineOffset?: { valence?: number; arousal?: number },
): EmotionState {
    const lastTickAt = Number.isFinite(state.lastTickAt) ? state.lastTickAt : now;
    if (now <= lastTickAt) {
        return { ...state, lastTickAt: Math.max(lastTickAt, now) };
    }

    const elapsedHours = (now - lastTickAt) / HOUR_MS;
    // 恢复力越高，回落半衰期越短
    const recovery = tierFactor(temperamentOf(state).recovery);
    // 近两小时变化量：上次的余量按两小时半衰，再加上这次推进的变化，近似一个滚动窗口。
    const deltaKeep = Math.pow(0.5, elapsedHours / 2);
    const drives = {} as Record<DriveId, DriveState>;
    for (const id of DRIVE_IDS) {
        const prev = state.drives[id] ?? emptyDrive();
        drives[id] = { ...prev, delta2h: (prev.delta2h ?? 0) * deltaKeep };
    }

    // 起因情绪只亮十几分钟（原版 causeHoldMin=15）：之后退回两根轴落出来的底子词。
    const causeExpired = Boolean(state.mood.cause?.trim()) && now - (state.mood.updatedAt || 0) > CAUSE_HOLD_MS;
    // 情绪轴与强度跟着循环逐小时回落：解析解，和一直开着等价。
    let valence = state.mood.valence;
    let arousal = state.mood.arousal;
    let intensity = state.mood.intensity;
    const snapshots = state.snapshots ?? [];
    let nextSnapshots = snapshots;
    let nextSnapshotAt = state.lastSnapshotAt ?? 0;

    const windowStart = now - 2 * HOUR_MS;
    // 关系联动：静息底子按关系偏置抬一点或压一点（不传则完全是原来的常量）。
    const valenceBaseline = clamp(MOOD_VALENCE_BASELINE + (baselineOffset?.valence ?? 0), 0, 100);
    const arousalBaseline = clamp(MOOD_AROUSAL_BASELINE + (baselineOffset?.arousal ?? 0), 0, 100);
    let cursor = lastTickAt;
    let steps = 0;
    while (cursor < now && steps < MAX_TICK_STEPS) {
        const stepEnd = Math.min(now, cursor + HOUR_MS);
        const stepHours = (stepEnd - cursor) / HOUR_MS;
        const hourOfDay = new Date(cursor).getHours();
        const frozen = isFrozenHour(hourOfDay);
        const slowNight = isSlowNightHour(hourOfDay);

        valence = clamp(decayToward(valence, valenceBaseline, 6 / recovery, stepHours), 0, 100);
        arousal = clamp(decayToward(arousal, arousalBaseline, 3 / recovery, stepHours), 0, 100);
        intensity = clamp(decayToward(intensity, 30, 0.5 / recovery, stepHours), 0, 100);

        for (const id of DRIVE_IDS) {
            const rule = DRIVE_RULES[id];
            const drive = drives[id];
            if (rule.ratePerHour > 0) {
                if (frozen) continue;
                let rate = rule.ratePerHour;
                if (slowNight && (id === "missing" || id === "desire")) rate *= 0.4;
                const satietyUntil = drive.satietyUntil ?? 0;
                const activeStart = Math.max(cursor, satietyUntil);
                if (stepEnd <= activeStart) continue;
                const activeHours = (stepEnd - activeStart) / HOUR_MS;
                const next = Math.min(rule.cap, drive.value + rate * activeHours);
                if (next > drive.value) {
                    if (stepEnd > windowStart) drive.delta2h = (drive.delta2h ?? 0) + (next - drive.value);
                    drive.value = next;
                }
                continue;
            }
            if (rule.halfLifeHours && drive.value > 0) {
                const next = drive.value * Math.pow(0.5, stepHours / (rule.halfLifeHours / recovery));
                const reduce = drive.value - next;
                if (stepEnd > windowStart) drive.delta2h = (drive.delta2h ?? 0) + (next - drive.value);
                drive.value = next;
                // 气慢慢变委屈：生气每回落一点，三成转成难过（原版 ANGER_TO_GRIEVE）。
                if (id === "anger" && reduce > 0) {
                    const sadness = drives.sadness;
                    const add = Math.min(Math.max(0, 75 - sadness.value), reduce * ANGER_TO_GRIEVE);
                    if (add > 0) {
                        sadness.value += add;
                        sadness.delta2h = (sadness.delta2h ?? 0) + add;
                    }
                }
            }
        }
        cursor = stepEnd;
        steps += 1;
        // 每跨过一小时补一个采样点，关掉很久也不会缺掉中间那段曲线。
        if (cursor - nextSnapshotAt >= HOUR_MS) {
            const drivePoints: Partial<Record<DriveId, number>> = {};
            for (const id of DRIVE_IDS) drivePoints[id] = Math.round(drives[id].value);
            nextSnapshots = [...nextSnapshots, {
                at: cursor,
                mood: moodLabelFromAxes(valence, arousal),
                valence: Math.round(valence),
                arousal: Math.round(arousal),
                drives: drivePoints,
            }].slice(-EMOTION_SNAPSHOT_LIMIT);
            nextSnapshotAt = cursor;
        }
    }

    const mood = state.mood;
    // 情绪惯性：底子词至少停 10 分钟才换，除非两根轴真的跳了一大截。
    const proposedLabel = moodLabelFromAxes(valence, arousal);
    const bigShift = Math.abs(intensity - mood.intensity) >= BASE_LABEL_SHIFT
        || Math.abs(valence - mood.valence) >= BASE_LABEL_SHIFT
        || Math.abs(arousal - mood.arousal) >= BASE_LABEL_SHIFT;
    const holdBaseLabel = now - (mood.updatedAt || 0) < BASE_LABEL_HOLD_MS && !bigShift;
    const nextMood: EmotionMood = {
        ...mood,
        valence,
        arousal,
        intensity: Math.round(intensity),
        cause: causeExpired ? undefined : mood.cause,
        // 没有（或过期的）起因时，底子词跟着两根轴走（受上面的惯性约束）
        label: !causeExpired && mood.cause?.trim()
            ? mood.label
            : (holdBaseLabel ? mood.label : proposedLabel),
        trend: valence + 0.5 < mood.valence ? "down" : valence > mood.valence + 0.5 ? "up" : "flat",
    };

    return {
        ...state,
        drives,
        mood: nextMood,
        snapshots: nextSnapshots,
        lastSnapshotAt: nextSnapshotAt,
        lastTickAt: now,
        updatedAt: now,
    };
}

/** 追加浮标；同一情绪词半小内重复出现时合并成一个，避免刷屏。 */
function pushMarker(state: EmotionState, marker: EmotionMarker): EmotionMarker[] {
    const markers = [...(state.markers ?? [])];
    const last = markers[markers.length - 1];
    if (last
        && last.label === marker.label
        && (last.cause || "") === (marker.cause || "")
        && marker.at - last.at < 30 * 60 * 1000) {
        markers[markers.length - 1] = { ...marker, id: last.id };
        return markers;
    }
    return [...markers, marker].slice(-EMOTION_MARKER_LIMIT);
}

function applyMoodDelta(current: number, baseline: number, delta: number): number {
    // 惯性：高兴时再高兴推得少，从低落里爬起来推得多。
    const room = delta > 0
        ? Math.max(0.35, 1 - Math.max(0, current - baseline) / 60)
        : Math.max(0.35, 1 - Math.max(0, baseline - current) / 60);
    return clamp(current + delta * room, 0, 100);
}

/** 事件结算：被满足的驱力松一截，被抬起的驱力抬一截。 */
export function applyEmotionEvent(
    state: EmotionState,
    type: EmotionEventType,
    options?: { now?: number; summary?: string; id?: string; effectScale?: number; messageId?: string },
): EmotionState {
    const now = options?.now ?? Date.now();
    const effect = EMOTION_EVENT_EFFECTS[type];
    if (!effect || type === "none") {
        return { ...state, lastTickAt: state.lastTickAt, updatedAt: now };
    }
    // 共情等场景按剩余额度缩放这一次的效果（1 = 完整生效）。
    const effectScale = clamp(options?.effectScale ?? 1, 0, 1);
    const lastSame = [...state.events].reverse().find(event => event.type === type);
    const factor = lastSame && now - lastSame.at < ANTI_SPAM_MS ? 0.5 : 1;

    const drives = {} as Record<DriveId, DriveState>;
    for (const id of DRIVE_IDS) {
        const prev = state.drives[id] ?? emptyDrive();
        drives[id] = { ...prev };
    }

    const deltas: Partial<Record<DriveId, number>> = {};
    const relaxed: DriveId[] = [];

    for (const [key, pct] of Object.entries(effect.relax ?? {}) as [DriveId, number][]) {
        const drive = drives[key];
        const cap = DRIVE_RULES[key].cap;
        const floor = cap * RELAX_FLOOR_RATIO;
        const next = Math.max(floor, drive.value * (1 - pct * factor));
        if (Math.abs(next - drive.value) > 0.01) {
            deltas[key] = (deltas[key] ?? 0) + (next - drive.value);
            drive.delta2h = (drive.delta2h ?? 0) + (next - drive.value);
            drive.value = next;
            drive.lastChangeAt = now;
        }
        if (pct > 0) relaxed.push(key);
    }
    // 吵架：同一场架里涨幅逐次 ×0.7
    const conflictFactor = type === "conflict" ? Math.pow(CONFLICT_STEP, conflictStreak(state.events, now)) : 1;
    // 哄：还气着时被亲昵，按这一场哄过的次数逐档软化，最低只到静线
    if (type === "soothe") {
        const anger = drives.anger;
        const before = anger.value;
        const pct = Math.min(SOOTHE.max, SOOTHE.first + SOOTHE.step * sootheCount(state.events, now));
        const next = Math.max(SOOTHE.floor, before * (1 - pct));
        if (next < before - 0.01) {
            deltas.anger = (deltas.anger ?? 0) + (next - before);
            anger.delta2h = (anger.delta2h ?? 0) + (next - before);
            anger.value = next;
            anger.lastChangeAt = now;
        }
    }
    // 情绪体质：负面事件按敏感度、正面事件按外放度放大或缩小
    const temperament = temperamentOf(state);
    const sensitivity = tierFactor(temperament.sensitivity);
    const expressiveness = tierFactor(temperament.expressiveness);
    for (const [key, points] of Object.entries(effect.raise ?? {}) as [DriveId, number][]) {
        const drive = drives[key];
        const before = drive.value;
        const trait = NEG_RAISE_CAP[key] !== undefined ? sensitivity : expressiveness;
        const next = clamp(before + points * conflictFactor * effectScale * trait, 0, NEG_RAISE_CAP[key] ?? 100);
        if (next > before) {
            deltas[key] = (deltas[key] ?? 0) + (next - before);
            drive.delta2h = (drive.delta2h ?? 0) + (next - before);
            drive.value = next;
            drive.lastChangeAt = now;
        }
    }
    if (relaxed.length > 0) {
        for (const id of relaxed) {
            const prev = drives[id].satietyUntil ?? 0;
            drives[id].satietyUntil = Math.max(prev, now + SATIETY_MS);
        }
    }

    const mood = state.mood;
    const valence = effect.valence ? applyMoodDelta(mood.valence, MOOD_VALENCE_BASELINE, effect.valence * effectScale) : mood.valence;
    const arousal = effect.arousal ? applyMoodDelta(mood.arousal, MOOD_AROUSAL_BASELINE, effect.arousal * effectScale) : mood.arousal;
    // 强度要跟着这次事件打出来的水花走，否则会一直停在旧值上（浮标全是同一个数）。
    const impulse = (Math.abs(valence - mood.valence) * 2.2 + Math.abs(arousal - mood.arousal) * 1.6) * expressiveness;
    const nextIntensity = clamp(Math.max(mood.intensity, Math.round(impulse)), 0, 100);
    const nextMood: EmotionMood = {
        ...mood,
        valence,
        arousal,
        intensity: nextIntensity,
        label: mood.cause?.trim() ? mood.label : moodLabelFromAxes(valence, arousal),
        trend: valence + 0.5 < mood.valence ? "down" : valence > mood.valence + 0.5 ? "up" : "flat",
        updatedAt: now,
    };

    const record = {
        id: options?.id ?? `ev_${now}_${Math.random().toString(36).slice(2, 7)}`,
        at: now,
        type,
        summary: options?.summary,
        deltas,
        // 记下这一笔把两根轴推了多少，删消息时可以按量回退
        moodDeltas: {
            valence: Math.round((valence - mood.valence) * 10) / 10,
            arousal: Math.round((arousal - mood.arousal) * 10) / 10,
            intensity: nextIntensity - mood.intensity,
        },
        messageId: options?.messageId,
    };

    // 强烈事件留一个浮标，时间线里能点开看到起因。
    const markers = MARKER_EVENT_TYPES.includes(type)
        ? pushMarker(state, {
            id: `mk_${now}_${Math.random().toString(36).slice(2, 7)}`,
            at: now,
            label: EVENT_MARKER_LABELS[type] ?? nextMood.label,
            intensity: Math.round(nextMood.intensity),
            cause: options?.summary || formatDriveDeltas(deltas) || undefined,
            messageId: options?.messageId,
        })
        : (state.markers ?? []);

    return {
        ...state,
        drives,
        mood: nextMood,
        events: [...state.events, record].slice(-50),
        markers,
        updatedAt: now,
    };
}

/**
 * 主模型顺手输出的情绪标签：即时校准情绪（不等待判定模型）。
 * 标签只覆盖情绪词与强度，两根轴只做轻微随动，避免一条标签把心情拽到底。
 */
export function applyEmotionTag(
    state: EmotionState,
    tag: EmotionTag,
    now = Date.now(),
    snippet?: string,
    messageId?: string,
): EmotionState {
    const intensity = clamp(Math.round(tag.intensity), 0, 100);
    const prev = state.mood;
    const pull = clamp((intensity - 50) / 50, -1, 1);
    const valence = clamp(prev.valence + pull * 8, 0, 100);
    const arousal = clamp(prev.arousal + Math.abs(pull) * 6, 0, 100);
    // 起因词亮起且强度够高时，留一个浮标；说不出为什么的不落（原版同规则）。
    const lit = (MOOD_CAUSE_LABELS as readonly string[]).includes(tag.label);
    const reason = tag.cause?.trim() || snippet?.trim() || "";
    const markers = ((lit && intensity >= 50) || intensity >= 70) && reason
        ? pushMarker(state, {
            id: `mk_${now}_${Math.random().toString(36).slice(2, 7)}`,
            at: now,
            label: tag.label,
            intensity,
            cause: tag.cause?.trim(),
            snippet: snippet?.trim().slice(0, 40) || undefined,
            messageId,
        })
        : (state.markers ?? []);
    return {
        ...state,
        mood: {
            label: tag.label,
            intensity,
            cause: tag.cause?.trim() || prev.cause,
            valence,
            arousal,
            updatedAt: now,
            trend: intensity > prev.intensity + 3 ? "up" : intensity < prev.intensity - 3 ? "down" : "flat",
        },
        markers,
        updatedAt: now,
    };
}

/** 把驱力变化格式化成一行文字，用于事件摘要、浮标来由与手动事件反馈。 */
export function formatDriveDeltas(deltas?: Partial<Record<DriveId, number>>): string {
    if (!deltas) return "";
    return DRIVE_IDS
        .filter(id => Math.abs(deltas[id] ?? 0) >= 1)
        .map(id => {
            const delta = Math.round(deltas[id] ?? 0);
            return `${DRIVE_LABELS[id]} ${delta > 0 ? "+" : ""}${delta}`;
        })
        .join("、");
}

export function driveTier(id: DriveId, drive: DriveState, valueOverride?: number): DriveTier {
    const value = valueOverride ?? drive.value;
    const rule = DRIVE_RULES[id];
    if (value >= 90 || value > rule.cap + 0.5) return "涌";
    const delta = drive.delta2h ?? 0;
    if (delta >= 8) return "涨";
    if (delta <= -8) return "落";
    if (value < 25) return "静";
    return "平";
}

/** 活跃驱力：按数值取前 n 个（并列时按驱动表顺序）。 */
export function topDrives(state: EmotionState, count = 3): { id: DriveId; drive: DriveState }[] {
    return DRIVE_IDS
        .map(id => ({ id, drive: state.drives[id] ?? emptyDrive() }))
        .filter(item => item.drive.value >= 1)
        .sort((a, b) => b.drive.value - a.drive.value)
        .slice(0, count);
}

export function moodTrendText(state: EmotionState): string {
    const trend = state.mood.trend;
    if (trend === "down") return "正在回落";
    if (trend === "up") return "还在往上走";
    return "稳住了";
}
