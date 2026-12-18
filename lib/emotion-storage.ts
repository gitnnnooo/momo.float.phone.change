// lib/emotion-storage.ts
// 情绪系统的持久化：状态表与全局配置都存 IndexedDB（走 kv-db 的同步缓存）。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import {
    DEFAULT_EMOTION_CONFIG,
    DRIVE_IDS,
    EMOTION_MARKER_LIMIT,
    EMOTION_SNAPSHOT_LIMIT,
    type DriveId,
    type DriveState,
    type EmotionConfig,
    type EmotionState,
    type EmotionTemperament,
    type EmotionTemperamentTier,
} from "./emotion-types";

const EMOTION_STATES_KEY = "ai_phone_emotion_states_v1";
const EMOTION_CONFIG_KEY = "ai_phone_emotion_config_v1";

registerKvMigration(EMOTION_STATES_KEY);
registerKvMigration(EMOTION_CONFIG_KEY);

/** 情绪状态的存储键：单聊用 solo，群聊按会话 id 各存一份。 */
export function emotionStateKey(scopeId: string, characterId: string): string {
    return `${scopeId || "solo"}::${characterId}`;
}

type EmotionStateMap = Record<string, EmotionState>;

function readStateMap(): EmotionStateMap {
    if (typeof window === "undefined") return {};
    const raw = kvGet(EMOTION_STATES_KEY);
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed as EmotionStateMap : {};
    } catch {
        return {};
    }
}

function writeStateMap(map: EmotionStateMap): void {
    if (typeof window === "undefined") return;
    kvSet(EMOTION_STATES_KEY, JSON.stringify(map));
}

function normalizeDrive(raw: unknown): DriveState {
    if (!raw || typeof raw !== "object") return { value: 0 };
    const value = Number((raw as DriveState).value);
    const satietyUntil = Number((raw as DriveState).satietyUntil);
    const lastChangeAt = Number((raw as DriveState).lastChangeAt);
    const delta2h = Number((raw as DriveState).delta2h);
    return {
        value: Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0,
        satietyUntil: Number.isFinite(satietyUntil) ? satietyUntil : undefined,
        lastChangeAt: Number.isFinite(lastChangeAt) ? lastChangeAt : undefined,
        delta2h: Number.isFinite(delta2h) ? delta2h : 0,
    };
}

function normalizeState(raw: EmotionState): EmotionState {
    const drives = {} as Record<DriveId, DriveState>;
    for (const id of DRIVE_IDS) {
        drives[id] = normalizeDrive(raw.drives?.[id]);
    }    const moodRaw = raw.mood;
    const valence = Number(moodRaw?.valence);
    const arousal = Number(moodRaw?.arousal);
    const intensity = Number(moodRaw?.intensity);
    const updatedAt = Number(moodRaw?.updatedAt);
    const mood = {
        label: (typeof moodRaw?.label === "string" && moodRaw.label) ? moodRaw.label : "平静",
        intensity: Number.isFinite(intensity) ? Math.min(100, Math.max(0, intensity)) : 30,
        cause: typeof moodRaw?.cause === "string" ? moodRaw.cause : undefined,
        valence: Number.isFinite(valence) ? Math.min(100, Math.max(0, valence)) : 55,
        arousal: Number.isFinite(arousal) ? Math.min(100, Math.max(0, arousal)) : 30,
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
        trend: moodRaw?.trend,
    } as EmotionState["mood"];
    const undoRaw = raw.undo;
    const undo = undoRaw && undoRaw.snapshot && typeof undoRaw.snapshot === "object"
        ? {
            at: Number(undoRaw.at) || 0,
            label: typeof undoRaw.label === "string" ? undoRaw.label : "手动事件",
            snapshot: normalizeState({ ...undoRaw.snapshot, undo: undefined } as EmotionState),
        }
        : undefined;
    return {
        ...raw,
        schemaVersion: 1,
        drives,
        mood,
        events: Array.isArray(raw.events) ? raw.events.slice(-50) : [],
        snapshots: Array.isArray(raw.snapshots) ? raw.snapshots.slice(-EMOTION_SNAPSHOT_LIMIT) : [],
        // 旧版本落下过一批没有来由的浮标（只有一个强度 30），读档时直接丢掉。
        markers: Array.isArray(raw.markers)
            ? raw.markers
                .filter(marker => Boolean(marker?.cause?.trim() || marker?.snippet?.trim()))
                .slice(-EMOTION_MARKER_LIMIT)
            : [],
        lastSnapshotAt: Number.isFinite(raw.lastSnapshotAt) ? raw.lastSnapshotAt : 0,
        pending: Array.isArray(raw.pending) ? raw.pending.slice(-20) : [],
        undo,
        lastTickAt: Number.isFinite(raw.lastTickAt) ? raw.lastTickAt : Date.now(),
        lastClassifyAt: Number.isFinite(raw.lastClassifyAt) ? raw.lastClassifyAt : 0,
        updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    };
}

export function loadEmotionStates(): EmotionStateMap {
    return readStateMap();
}

export function loadEmotionState(scopeId: string, characterId: string): EmotionState | null {
    if (!characterId) return null;
    const state = readStateMap()[emotionStateKey(scopeId, characterId)];
    return state ? normalizeState(state) : null;
}

export function saveEmotionState(state: EmotionState): void {
    const map = readStateMap();
    map[emotionStateKey(state.scopeId, state.characterId)] = state;
    writeStateMap(map);
}

export function deleteEmotionState(scopeId: string, characterId: string): void {
    const map = readStateMap();
    delete map[emotionStateKey(scopeId, characterId)];
    writeStateMap(map);
}

/** 体质档位只认 low/high，其余一律普通。 */
function normalizeTier(raw: unknown): EmotionTemperamentTier {
    return raw === "low" || raw === "high" ? raw : "normal";
}

/** 体质表：key = characterId；空表按未设置处理。 */
function normalizeTemperaments(raw: unknown): Record<string, EmotionTemperament> | undefined {
    if (!raw || typeof raw !== "object") return undefined;
    const result: Record<string, EmotionTemperament> = {};
    for (const [characterId, value] of Object.entries(raw as Record<string, unknown>)) {
        if (!characterId || !value || typeof value !== "object") continue;
        const record = value as Record<string, unknown>;
        result[characterId] = {
            sensitivity: normalizeTier(record.sensitivity),
            expressiveness: normalizeTier(record.expressiveness),
            recovery: normalizeTier(record.recovery),
        };
    }
    return Object.keys(result).length > 0 ? result : undefined;
}

export function loadEmotionConfig(): EmotionConfig {
    if (typeof window === "undefined") return { ...DEFAULT_EMOTION_CONFIG };
    const raw = kvGet(EMOTION_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_EMOTION_CONFIG };
    try {
        const parsed = JSON.parse(raw) as Partial<EmotionConfig>;
        const maxChars = Number(parsed.promptMaxChars);
        // 只有明确存过 true 才算启用；缺字段（旧配置）按新默认关闭处理。
        const enabled = parsed.enabled === true;
        const injectionEnabled = parsed.injectionEnabled === true;
        // 没存过名单视为「一个都没选」，需要用户在设置里手动勾选角色。
        const enabledCharacterIds = Array.isArray(parsed.enabledCharacterIds)
            ? Array.from(new Set(parsed.enabledCharacterIds.filter(id => typeof id === "string" && id)))
            : [];
        const memoryLink = parsed.memoryLink === "off" || parsed.memoryLink === "medium" ? parsed.memoryLink : "light";
        return {
            enabled,
            injectionEnabled,
            enabledCharacterIds,
            temperaments: normalizeTemperaments(parsed.temperaments),
            memoryLink,
            relationshipLink: parsed.relationshipLink !== false,
            promptMaxChars: Number.isFinite(maxChars) && maxChars > 0 ? Math.min(600, maxChars) : DEFAULT_EMOTION_CONFIG.promptMaxChars,
        };
    } catch {
        return { ...DEFAULT_EMOTION_CONFIG };
    }
}

export function saveEmotionConfig(config: EmotionConfig): void {
    if (typeof window === "undefined") return;
    kvSet(EMOTION_CONFIG_KEY, JSON.stringify(config));
}

// ── 导出 / 导入 ──────────────────────────────────────────

type EmotionExportPayload = {
    version: 1;
    exportedAt: number;
    config: EmotionConfig;
    states: EmotionStateMap;
};

/** 导出全部情绪档案与配置为 JSON 文本。 */
export function exportEmotionData(): string {
    const payload: EmotionExportPayload = {
        version: 1,
        exportedAt: Date.now(),
        config: loadEmotionConfig(),
        states: readStateMap(),
    };
    return JSON.stringify(payload, null, 2);
}

/** 导入情绪档案：按 key 覆盖同名档案，返回导入数量。 */
export function importEmotionData(text: string): { imported: number; error?: string } {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return { imported: 0, error: "不是合法的 JSON 文件" };
    }
    const payload = parsed as Partial<EmotionExportPayload> | null;
    if (!payload || typeof payload !== "object" || !payload.states || typeof payload.states !== "object") {
        return { imported: 0, error: "文件格式不对：缺少 states 字段" };
    }
    const map = readStateMap();
    let imported = 0;
    for (const [key, raw] of Object.entries(payload.states)) {
        if (!raw || typeof raw !== "object") continue;
        const state = raw as EmotionState;
        if (!state.characterId) continue;
        map[key] = normalizeState({ ...state, scopeId: state.scopeId || "solo" });
        imported += 1;
    }
    if (imported > 0) writeStateMap(map);
    if (payload.config && typeof payload.config === "object") {
        const config = payload.config;
        saveEmotionConfig({
            ...DEFAULT_EMOTION_CONFIG,
            ...config,
        });
    }
    return { imported };
}
