// lib/relationship-storage.ts
// 「关系更新」的持久化：一个角色一份，按角色全局共享（所有会话通用），
// 与情绪系统分开存，互不覆盖。
//
// v5 起只有一条关系描述（把并存的关系写在同一句里），底色也只有一份；
// 更早的存档（v1 单轨道 / v2 多轨道 / v3、v4 多关系线）在这里合并迁移。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import {
    DEFAULT_RELATIONSHIP_CONFIG,
    createRelationshipValues,
    valueSignature,
    type RelationshipConfig,
    type RelationshipLabelMeta,
    type RelationshipLabelRecord,
    type RelationshipPatchMeta,
    type RelationshipPatchSnapshot,
    type RelationshipSettleRecord,
    type RelationshipState,
    type RelationshipValues,
    type RelationshipValuesMeta,
} from "./relationship-types";

const RELATIONSHIP_STATES_KEY = "ai_phone_relationship_states_v1";
const RELATIONSHIP_CONFIG_KEY = "ai_phone_relationship_config_v1";

registerKvMigration(RELATIONSHIP_STATES_KEY);
registerKvMigration(RELATIONSHIP_CONFIG_KEY);

/** 关系数据变更后广播，界面与注入侧据此刷新。 */
export const RELATIONSHIP_UPDATED_EVENT = "ai-phone-relationship-updated";

type RelationshipStateMap = Record<string, RelationshipState>;

/** 旧版轨道 id → 中文：迁移时至少让用户知道原来是什么关系。 */
const LEGACY_TRACK_LABELS: Record<string, string> = {
    friend: "朋友",
    partner: "恋人",
    casual: "无名分",
    peer: "同侪",
    family: "家人",
    marriage: "婚姻",
    mentor: "师徒",
    hierarchy: "上下",
    service: "服务",
    public: "公众",
    ended: "已结束",
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object";
}

function clampValue(value: unknown, fallback: number): number {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(100, Math.max(0, num));
}

function readStateMap(): RelationshipStateMap {
    if (typeof window === "undefined") return {};
    const raw = kvGet(RELATIONSHIP_STATES_KEY);
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed as RelationshipStateMap : {};
    } catch {
        return {};
    }
}

function writeStateMap(map: RelationshipStateMap): void {
    if (typeof window === "undefined") return;
    kvSet(RELATIONSHIP_STATES_KEY, JSON.stringify(map));
}

function normalizeValues(raw: Partial<RelationshipValues> | undefined): RelationshipValues {
    const defaults = createRelationshipValues();
    return {
        goodwill: clampValue(raw?.goodwill, defaults.goodwill),
        trust: clampValue(raw?.trust, defaults.trust),
        intimacy: clampValue(raw?.intimacy, defaults.intimacy),
        tension: clampValue(raw?.tension, defaults.tension),
    };
}

/** 旧版关系名：v1 用 track，v2 用 kind，v3/v4 用 label。 */
function legacyLabelOf(raw: Record<string, unknown>): string {
    if (typeof raw.label === "string" && raw.label.trim()) return raw.label.trim();
    const trackId = typeof raw.kind === "string" ? raw.kind : typeof raw.track === "string" ? raw.track : "";
    if (trackId === "partner" && raw.stageId === "promise") return "婚姻";
    if (trackId === "hierarchy" && raw.stageId === "friend") return "师徒";
    return LEGACY_TRACK_LABELS[trackId] ?? "";
}

/** 旧版多条关系线合并成一句话：主关系在前，重复的去掉。 */
function mergeLegacyLabels(lines: Record<string, unknown>[], primary: Record<string, unknown> | undefined): string {
    const ordered = primary ? [primary, ...lines.filter(line => line !== primary)] : lines;
    const labels: string[] = [];
    for (const line of ordered) {
        const label = legacyLabelOf(line);
        if (!label || labels.includes(label)) continue;
        labels.push(label);
    }
    return labels.join("；").slice(0, 120);
}

function normalizeLabelMeta(raw: unknown, label: string, fallbackAt: number): RelationshipLabelMeta | undefined {
    if (isRecord(raw)) {
        const item = raw as Partial<RelationshipLabelMeta>;
        return {
            at: Number.isFinite(item.at) ? Number(item.at) : fallbackAt,
            source: item.source === "ai" ? "ai" : item.source === "manual" ? "manual" : "template",
            locked: item.locked === true,
        };
    }
    // 旧档没有这句话的来源：标成 template，AI 可以放心覆盖。
    return label ? { at: fallbackAt, source: "template" } : undefined;
}

function normalizeLabelHistory(raw: unknown, label: string, fallbackAt: number): RelationshipLabelRecord[] {
    if (Array.isArray(raw)) {
        return raw
            .map(entry => {
                if (!isRecord(entry)) return null;
                const item = entry as Partial<RelationshipLabelRecord>;
                if (!Number.isFinite(item.at) || typeof item.label !== "string") return null;
                return {
                    at: Number(item.at),
                    label: item.label.slice(0, 120),
                    source: item.source === "manual" ? "manual" : item.source === "ai" ? "ai" : "template",
                } as RelationshipLabelRecord;
            })
            .filter((entry): entry is RelationshipLabelRecord => Boolean(entry))
            .slice(-20);
    }
    return label ? [{ at: fallbackAt, label, source: "template" }] : [];
}

/** 旧存档没有四值流水；坏数据直接丢，不让一条脏记录拖垮面板。 */
function normalizeSettleRecord(raw: unknown): RelationshipSettleRecord | null {
    if (!isRecord(raw)) return null;
    const item = raw as Partial<RelationshipSettleRecord>;
    const before = item.before as Partial<Record<keyof RelationshipValues, unknown>> | undefined;
    const after = item.after as Partial<Record<keyof RelationshipValues, unknown>> | undefined;
    if (!Number.isFinite(item.at) || !before || !after) return null;
    return {
        at: Number(item.at),
        source: item.source === "manual" ? "manual" : "auto",
        before: normalizeValues(before as Partial<RelationshipValues>),
        after: normalizeValues(after as Partial<RelationshipValues>),
        note: typeof item.note === "string" ? item.note.slice(0, 40) : undefined,
    };
}

function normalizePatchSnapshot(raw: unknown, label: string): RelationshipPatchSnapshot | null {
    if (!isRecord(raw)) return null;
    const item = raw as Partial<RelationshipPatchSnapshot>;
    if (!Number.isFinite(item.at) || typeof item.text !== "string") return null;
    return {
        at: Number(item.at),
        label: typeof item.label === "string" ? item.label.slice(0, 120) : label,
        text: item.text,
    };
}

function normalizePatchMeta(
    raw: unknown,
    label: string,
    values: RelationshipValues,
): RelationshipPatchMeta | undefined {
    if (!isRecord(raw)) return undefined;
    const item = raw as Partial<RelationshipPatchMeta>;
    return {
        generatedAt: Number.isFinite(item.generatedAt) ? Number(item.generatedAt) : Date.now(),
        label: typeof item.label === "string" ? item.label : label,
        signature: typeof item.signature === "string" ? item.signature : valueSignature(values),
        source: item.source === "ai" ? "ai" : item.source === "manual" ? "manual" : "template",
        locked: item.locked === true,
    };
}

function normalizeValuesMeta(raw: unknown, fallbackAt: number): RelationshipValuesMeta {
    if (isRecord(raw)) {
        const item = raw as Partial<RelationshipValuesMeta>;
        return {
            at: Number.isFinite(item.at) ? Number(item.at) : fallbackAt,
            source: item.source === "ai" ? "ai" : item.source === "manual" ? "manual" : "init",
        };
    }
    // 旧档没有记录来源：当成 AI/模板留下的，允许判读校准。
    return { at: fallbackAt, source: "ai" };
}

export function normalizeRelationshipState(raw: RelationshipState | Record<string, unknown>): RelationshipState {
    const item = raw as Record<string, unknown>;
    const characterId = typeof item.characterId === "string" ? item.characterId : "";
    const now = Date.now();

    // 旧存档的关系散在 lines 里；v1 则是档案本身。
    const rawLines = Array.isArray(item.lines) ? item.lines.filter(isRecord) : [];
    const primaryLine: Record<string, unknown> | undefined = rawLines.find(line => line.id === item.primaryLineId)
        ?? rawLines[0]
        ?? item;

    const label = typeof item.label === "string" && item.label.trim()
        ? item.label.trim().slice(0, 120)
        : mergeLegacyLabels(rawLines.length > 0 ? rawLines : [item], rawLines.length > 0 ? primaryLine : undefined);

    const values = normalizeValues(
        (item.values as Partial<RelationshipValues> | undefined)
        ?? (primaryLine.values as Partial<RelationshipValues> | undefined),
    );

    const pickString = (key: string): string | undefined => {
        const own = item[key];
        if (typeof own === "string" && own.trim()) return own;
        const fromLine = primaryLine[key];
        return typeof fromLine === "string" && fromLine.trim() ? fromLine : undefined;
    };

    const patchMetaRaw = item.personaPatchMeta ?? primaryLine.personaPatchMeta;
    const historyRaw = Array.isArray(item.patchHistory)
        ? item.patchHistory
        : Array.isArray(primaryLine.patchHistory)
            ? primaryLine.patchHistory
            : [];
    const labelHistoryRaw = Array.isArray(item.labelHistory)
        ? item.labelHistory
        : Array.isArray(primaryLine.labelHistory)
            ? primaryLine.labelHistory
            : undefined;

    // 流水：v5 在档案上；更早散在各条线里，取并集。
    const settleHistory: RelationshipSettleRecord[] = [];
    for (const entry of [item, ...rawLines]) {
        if (!Array.isArray(entry.settleHistory)) continue;
        settleHistory.push(...entry.settleHistory
            .map(normalizeSettleRecord)
            .filter((record): record is RelationshipSettleRecord => Boolean(record)));
    }
    settleHistory.sort((a, b) => a.at - b.at);

    const maxNumber = (key: "interactions" | "lastInteractionAt" | "lastSettleAt"): number => {
        const candidates = [item[key], ...rawLines.map(line => line[key])]
            .map(value => Number(value))
            .filter(value => Number.isFinite(value));
        return candidates.length > 0 ? Math.max(...candidates) : 0;
    };

    const updatedAt = Number.isFinite(item.updatedAt) ? Number(item.updatedAt) : now;
    return {
        schemaVersion: 5,
        characterId,
        values,
        valuesMeta: normalizeValuesMeta(item.valuesMeta, updatedAt),
        label,
        evidence: pickString("evidence")?.slice(0, 120),
        labelMeta: normalizeLabelMeta(item.labelMeta ?? primaryLine.labelMeta, label, updatedAt),
        labelHistory: normalizeLabelHistory(labelHistoryRaw, label, updatedAt),
        personaPatch: pickString("personaPatch") ?? "",
        personaPatchMeta: normalizePatchMeta(patchMetaRaw, label, values),
        patchHistory: historyRaw
            .map(entry => normalizePatchSnapshot(entry, label))
            .filter((entry): entry is RelationshipPatchSnapshot => Boolean(entry))
            .slice(-10),
        settleHistory: settleHistory.slice(-40),
        recentExcerpt: pickString("recentExcerpt")?.slice(-800),
        interactions: maxNumber("interactions"),
        lastInteractionAt: maxNumber("lastInteractionAt"),
        lastSettleAt: maxNumber("lastSettleAt") || now,
        updatedAt,
    };
}

export function loadRelationshipStates(): RelationshipStateMap {
    const map = readStateMap();
    const next: RelationshipStateMap = {};
    for (const [characterId, state] of Object.entries(map)) {
        next[characterId] = normalizeRelationshipState(state);
    }
    return next;
}

export function loadRelationshipState(characterId: string): RelationshipState | null {
    if (!characterId) return null;
    const state = readStateMap()[characterId];
    return state ? normalizeRelationshipState(state) : null;
}

export function saveRelationshipState(state: RelationshipState): void {
    if (typeof window === "undefined") return;
    const map = readStateMap();
    map[state.characterId] = state;
    writeStateMap(map);
    try {
        window.dispatchEvent(new CustomEvent(RELATIONSHIP_UPDATED_EVENT, { detail: { characterId: state.characterId } }));
    } catch { }
}

export function deleteRelationshipState(characterId: string): void {
    if (!characterId) return;
    const map = readStateMap();
    delete map[characterId];
    writeStateMap(map);
    // 和保存一样广播一次，让注入侧与界面同步刷新。
    try {
        window.dispatchEvent(new CustomEvent(RELATIONSHIP_UPDATED_EVENT, { detail: { characterId } }));
    } catch { }
}

/** 新建一份关系档案：一份默认底色 + 还没判读的关系描述。 */
export function createRelationshipState(characterId: string, now = Date.now()): RelationshipState {
    return {
        schemaVersion: 5,
        characterId,
        values: createRelationshipValues(),
        valuesMeta: { at: now, source: "init" },
        label: "",
        labelHistory: [],
        personaPatch: "",
        patchHistory: [],
        settleHistory: [],
        interactions: 0,
        lastInteractionAt: 0,
        lastSettleAt: now,
        updatedAt: now,
    };
}

export function loadRelationshipConfig(): RelationshipConfig {
    if (typeof window === "undefined") return { ...DEFAULT_RELATIONSHIP_CONFIG };
    const raw = kvGet(RELATIONSHIP_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_RELATIONSHIP_CONFIG };
    try {
        const parsed = JSON.parse(raw) as Partial<RelationshipConfig>;
        const maxChars = Number(parsed.promptMaxChars);
        const enabledCharacterIds = Array.isArray(parsed.enabledCharacterIds)
            ? Array.from(new Set(parsed.enabledCharacterIds.filter(id => typeof id === "string" && id)))
            : undefined;
        return {
            enabled: parsed.enabled !== false,
            injectionEnabled: parsed.injectionEnabled !== false,
            autoUpdate: parsed.autoUpdate !== false,
            autoRewritePatch: parsed.autoRewritePatch !== false,
            protectCore: parsed.protectCore !== false,
            enabledCharacterIds,
            promptMaxChars: Number.isFinite(maxChars) && maxChars > 0 ? Math.min(1200, maxChars) : DEFAULT_RELATIONSHIP_CONFIG.promptMaxChars,
        };
    } catch {
        return { ...DEFAULT_RELATIONSHIP_CONFIG };
    }
}

export function saveRelationshipConfig(config: RelationshipConfig): void {
    if (typeof window === "undefined") return;
    kvSet(RELATIONSHIP_CONFIG_KEY, JSON.stringify(config));
}
