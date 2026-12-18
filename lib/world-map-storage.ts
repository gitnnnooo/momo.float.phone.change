// lib/world-map-storage.ts
// 生活圈地图按世界组的持久化。读写统一走 kv-db，便于与工厂/云端同步。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import type {
    WorldMapAnchor,
    WorldMapCustomDistrict,
    WorldMapDistrict,
    WorldMapPlace,
    WorldMapState,
    WorldGeneratedPlace,
    WorldPendingPlace,
    WorldPlaceTombstone,
    WorldStreet,
} from "./world-map-types";

const WORLD_MAPS_KEY = "ai_phone_world_maps_v1";
export const WORLD_MAP_UPDATED_EVENT = "world-map-updated";

registerKvMigration(WORLD_MAPS_KEY);

export function createEmptyWorldMap(groupId: string): WorldMapState {
    return {
        groupId,
        schemaVersion: 1,
        anchors: [],
        streets: [],
        districts: [],
        customDistricts: [],
        places: [],
        generatedPlaces: [],
        userPlaces: [],
        pendingPlaces: [],
        tombstones: [],
        basicConfiguredAt: {},
        updatedAt: new Date().toISOString(),
    };
}

function asNumber(value: unknown, fallback = 0): number {
    const num = typeof value === "number" ? value : Number(value);
    return Number.isFinite(num) ? num : fallback;
}

function asPoint(value: unknown): { x: number; y: number } {
    const record = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    return { x: asNumber(record.x), y: asNumber(record.y) };
}

function asString(value: unknown, fallback = ""): string {
    return typeof value === "string" ? value.trim() : fallback;
}

function normalizeAnchor(raw: unknown): WorldMapAnchor | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const id = asString(record.id);
    if (!id) return null;
    const kind = record.kind === "school" || record.kind === "work" || record.kind === "other" ? record.kind : "home";
    return {
        id,
        kind,
        name: asString(record.name, kind === "home" ? "家" : "学校"),
        grid: asPoint(record.grid),
        characterId: asString(record.characterId) || undefined,
        locked: record.locked === true,
    };
}

function normalizeStreet(raw: unknown): WorldStreet | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const id = asString(record.id);
    const name = asString(record.name);
    if (!id || !name) return null;
    return {
        id,
        name,
        orientation: record.orientation === "vertical" ? "vertical" : "horizontal",
        level: record.level === "branch" ? "branch" : "main",
        from: asPoint(record.from),
        to: asPoint(record.to),
        nameLocked: record.nameLocked === true,
    };
}

function normalizePlace(raw: unknown): WorldMapPlace | null {    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const id = asString(record.id);
    const name = asString(record.name);
    const streetId = asString(record.streetId);
    if (!id || !name || !streetId) return null;
    const ring = record.ring === "nearby" || record.ring === "city" ? record.ring : "usual";
    const source = record.source === "user" ? record.source : "system";
    return {
        id,
        name,
        category: (asString(record.category, "venues") as WorldMapPlace["category"]),
        districtId: asString(record.districtId) || undefined,
        streetId,
        offset: Math.min(1, Math.max(0, asNumber(record.offset, 0.5))),
        side: record.side === 1 ? 1 : 0,
        anchorId: asString(record.anchorId),
        walkMinutes: Math.max(0, asNumber(record.walkMinutes)),
        ring,
        source,
        overrides: record.overrides && typeof record.overrides === "object"
            ? (record.overrides as WorldMapPlace["overrides"])
            : undefined,
        aliases: Array.isArray(record.aliases) ? record.aliases.filter(item => typeof item === "string") : undefined,
        familiarity: Math.max(0, asNumber(record.familiarity, 1)),
        firstSeenAt: asString(record.firstSeenAt, new Date().toISOString()),
        lastSeenAt: asString(record.lastSeenAt) || undefined,
        locked: record.locked === true,
        detail: record.detail && typeof record.detail === "object"
            ? (record.detail as WorldMapPlace["detail"])
            : undefined,
        guideRef: record.guideRef && typeof record.guideRef === "object"
            ? (record.guideRef as WorldMapPlace["guideRef"])
            : undefined,
        favorite: record.favorite === true,
        visitStatus: record.visitStatus === "wanted" || record.visitStatus === "visited" || record.visitStatus === "regular"
            ? record.visitStatus
            : undefined,
    };
}

function normalizeDistrict(raw: unknown): WorldMapDistrict | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const id = asString(record.id);
    const name = asString(record.name);
    if (!id || !name) return null;
    const kind = [
        "campus", "business", "sports", "station", "airport", "office",
        "amusement", "scenic", "nightlife", "hospital",
    ].includes(asString(record.kind))
        ? (record.kind as WorldMapDistrict["kind"])
        : "other";
    return {
        id,
        name,
        kind,
        grid: asPoint(record.grid),
        summary: asString(record.summary) || undefined,
        travelMinutes: Math.max(0, asNumber(record.travelMinutes)),
        anchors: asArray(record.anchors, normalizeAnchor),
        streets: asArray(record.streets, normalizeStreet),
        custom: record.custom === true,
    };
}

function normalizeCustomDistrict(raw: unknown): WorldMapCustomDistrict | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const id = asString(record.id);
    const name = asString(record.name);
    if (!id || !name) return null;
    const kind = [
        "campus", "business", "sports", "station", "airport", "office",
        "amusement", "scenic", "nightlife", "hospital",
    ].includes(asString(record.kind))
        ? (record.kind as WorldMapCustomDistrict["kind"])
        : "other";
    return {
        id,
        name,
        kind,
        grid: asPoint(record.grid),
        summary: asString(record.summary) || undefined,
        profile: asString(record.profile) || undefined,
        createdAt: asString(record.createdAt, new Date().toISOString()),
    };
}

function normalizeGeneratedPlace(raw: unknown): WorldGeneratedPlace | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const name = asString(record.name);
    const districtId = asString(record.districtId);
    if (!name || !districtId) return null;
    return {
        id: asString(record.id) || `gen-${districtId}-${name}`,
        name,
        districtId,
        category: asString(record.category, "venues") as WorldGeneratedPlace["category"],
        createdAt: asString(record.createdAt, new Date().toISOString()),
    };
}

function normalizePending(raw: unknown): WorldPendingPlace | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const name = asString(record.name);
    if (!name) return null;
    return {
        id: asString(record.id) || `pending-${name}`,
        name,
        evidence: asString(record.evidence),
        sourceCharacterId: asString(record.sourceCharacterId) || undefined,
        mentionedAt: asString(record.mentionedAt, new Date().toISOString()),
    };
}

function normalizeTombstone(raw: unknown): WorldPlaceTombstone | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const normalizedName = asString(record.normalizedName);
    if (!normalizedName) return null;
    return {
        id: asString(record.id) || `tombstone-${normalizedName}`,
        normalizedName,
        deletedAt: asString(record.deletedAt, new Date().toISOString()),
    };
}

function asArray<T>(value: unknown, normalize: (raw: unknown) => T | null): T[] {
    if (!Array.isArray(value)) return [];
    return value.map(normalize).filter((item): item is T => Boolean(item));
}

function asStringRecord(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result: Record<string, string> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        const text = asString(raw);
        if (key && text) result[key] = text;
    }
    return result;
}

function normalizeWorldMap(raw: unknown, groupId: string): WorldMapState {
    const fallback = createEmptyWorldMap(groupId);
    if (!raw || typeof raw !== "object") return fallback;
    const record = raw as Record<string, unknown>;
    const places = asArray(record.places, normalizePlace);
    return {
        groupId,
        schemaVersion: 1,
        anchors: asArray(record.anchors, normalizeAnchor),
        streets: asArray(record.streets, normalizeStreet),
        districts: asArray(record.districts, normalizeDistrict),
        customDistricts: asArray(record.customDistricts, normalizeCustomDistrict),
        places,
        generatedPlaces: asArray(record.generatedPlaces, normalizeGeneratedPlace),
        userPlaces: asArray(record.userPlaces, normalizePlace),
        pendingPlaces: asArray(record.pendingPlaces, normalizePending),
        tombstones: asArray(record.tombstones, normalizeTombstone),
        clearedAt: asString(record.clearedAt) || undefined,
        seededAt: asString(record.seededAt) || undefined,
        // 没有任何地点时视为基础设施未配置，避免清空后按钮一直禁用。
        basicConfiguredAt: places.length > 0 ? asStringRecord(record.basicConfiguredAt) : {},
        updatedAt: asString(record.updatedAt, fallback.updatedAt),
    };
}

function loadAllWorldMaps(): Record<string, WorldMapState> {
    const raw = kvGet(WORLD_MAPS_KEY);
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const result: Record<string, WorldMapState> = {};
        for (const [groupId, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (!groupId) continue;
            result[groupId] = normalizeWorldMap(value, groupId);
        }
        return result;
    } catch {
        return {};
    }
}

function saveAllWorldMaps(maps: Record<string, WorldMapState>): void {
    if (typeof window === "undefined") return;
    kvSet(WORLD_MAPS_KEY, JSON.stringify(maps));
}

export function loadWorldMap(groupId: string): WorldMapState {
    const maps = loadAllWorldMaps();
    return maps[groupId] ?? createEmptyWorldMap(groupId);
}

export function saveWorldMap(map: WorldMapState): void {
    if (typeof window === "undefined") return;
    const maps = loadAllWorldMaps();
    const next = { ...map, groupId: map.groupId, updatedAt: new Date().toISOString() };
    maps[map.groupId] = next;
    saveAllWorldMaps(maps);
    window.dispatchEvent(new CustomEvent(WORLD_MAP_UPDATED_EVENT, { detail: { groupId: map.groupId } }));
}
