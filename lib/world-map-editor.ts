// lib/world-map-editor.ts
// 用户对地图的编辑：新增、改名/改类别、删除。
// 编辑结果写入 userPlaces，并在同步时始终保留。

import {
    buildWalkGraph,
    cellsToMinutes,
    nearestNodeKey,
    nearestStreetPoint,
    streetPoint,
    walkCellsBetween,
    walkMinutesFromAnchor,
    type WalkGraph,
} from "./world-map-graph";
import { buildCustomDistrict } from "./world-map-generator";
import { saveWorldMap } from "./world-map-storage";
import {
    normalizePlaceName,
    type WorldMapCustomDistrict,
    type WorldMapDistrict,
    type WorldMapDistrictKind,
    type WorldMapPlace,
    type WorldMapPoint,
    type WorldMapState,
} from "./world-map-types";
import type { WorldDirectoryCategoryId } from "./world-state-types";

const SLOT_OFFSETS = [0.14, 0.26, 0.38, 0.5, 0.62, 0.74, 0.86];

/** 城市示意图的格子范围，与 world-city-map.tsx 的 6×4 网格保持一致。 */
const GRID_MAX_X = 5;
const GRID_MAX_Y = 3;
/** 自建功能圈数量上限，避免城市地图被塞满。 */
const CUSTOM_DISTRICT_LIMIT = 12;

export type EditResult = { map: WorldMapState; error?: string };

function createId(prefix: string): string {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function findDistrict(map: WorldMapState, districtId: string) {
    return map.districts.find(district => district.id === districtId) ?? null;
}

type Slot = { streetId: string; offset: number; walkMinutes: number };

/** 在指定圈子内找一个空位。 */
function findSlot(map: WorldMapState, districtId: string): Slot | null {
    const district = findDistrict(map, districtId);
    if (!district || district.streets.length === 0) return null;
    const graph = buildWalkGraph(district.streets);
    const anchor = district.anchors[0];
    const anchorKey = anchor ? nearestNodeKey(graph, anchor.grid) : null;
    const used = new Set(
        map.places
            .filter(place => place.districtId === districtId)
            .map(place => `${place.streetId}|${place.offset.toFixed(2)}`),
    );
    for (const street of district.streets) {
        for (const offset of SLOT_OFFSETS) {
            if (used.has(`${street.id}|${offset.toFixed(2)}`)) continue;
            const nodeKey = nearestNodeKey(graph, streetPoint(street, offset));
            const cells = walkCellsBetween(graph, anchorKey, nodeKey);
            return {
                streetId: street.id,
                offset,
                walkMinutes: cells === null ? 3 : cellsToMinutes(cells),
            };
        }
    }
    return null;
}

function ringForMinutes(minutes: number): WorldMapPlace["ring"] {
    if (minutes <= 15) return "nearby";
    if (minutes <= 30) return "usual";
    return "city";
}

function nameTaken(map: WorldMapState, name: string, districtId: string, exceptId?: string): boolean {
    const key = normalizePlaceName(name);
    return map.places.some(place =>
        place.id !== exceptId
        && (place.districtId ?? "campus") === districtId
        && normalizePlaceName(place.name) === key);
}

export function addUserPlace(
    map: WorldMapState,
    districtId: string,
    rawName: string,
    category: WorldDirectoryCategoryId,
): EditResult {
    const name = rawName.trim();
    if (!name) return { map, error: "地点名不能为空" };
    if (name.length > 20) return { map, error: "地点名不能超过 20 个字" };
    if (nameTaken(map, name, districtId)) return { map, error: "已经有同名地点了" };
    const slot = findSlot(map, districtId);
    if (!slot) return { map, error: "这个圈子已经没有空位了" };

    const district = findDistrict(map, districtId);
    const place: WorldMapPlace = {
        id: createId("user"),
        name,
        category,
        districtId,
        streetId: slot.streetId,
        offset: slot.offset,
        side: 0,
        anchorId: district?.anchors[0]?.id ?? districtId,
        walkMinutes: slot.walkMinutes,
        ring: ringForMinutes(slot.walkMinutes),
        source: "user",
        familiarity: 2,
        firstSeenAt: new Date().toISOString(),
    };

    const next: WorldMapState = {
        ...map,
        places: [...map.places, place],
        userPlaces: [...map.userPlaces, place],
    };
    saveWorldMap(next);
    return { map: next };
}

export type AddPlaceAtInput = {
    name: string;
    category: WorldDirectoryCategoryId;
    /** 圈内网格坐标 0..8 */
    grid: WorldMapPoint;
    /** 用户填写或 AI 补全的细节 */
    detail?: WorldMapPlace["detail"];
};

export type AddPlaceAtResult = EditResult & { placeId?: string };

const DISTRICT_MAX_GRID = 8;
const MIN_OFFSET_GAP = 0.03;

/** 同一街道上已有地点挨太近时，把新地点顺延一点，避免圆点叠在一起。 */
function resolveFreeOffset(
    map: WorldMapState,
    districtId: string,
    streetId: string,
    offset: number,
): number {
    const clampOffset = (value: number) => Math.min(0.96, Math.max(0.04, value));
    const used = map.places
        .filter(place => place.districtId === districtId && place.streetId === streetId)
        .map(place => place.offset);
    let candidate = clampOffset(offset);
    for (let i = 0; i < 30; i += 1) {
        if (used.every(item => Math.abs(item - candidate) >= MIN_OFFSET_GAP)) return candidate;
        candidate = candidate >= 0.96 ? 0.04 : clampOffset(candidate + MIN_OFFSET_GAP);
    }
    return clampOffset(offset);
}

/** 在圈子里点击的位置新增一个地点，落点吸附到最近的街道。 */
export function addUserPlaceAt(
    map: WorldMapState,
    districtId: string,
    input: AddPlaceAtInput,
): AddPlaceAtResult {
    const name = input.name.trim();
    if (!name) return { map, error: "地点名不能为空" };
    if (name.length > 20) return { map, error: "地点名不能超过 20 个字" };
    if (nameTaken(map, name, districtId)) return { map, error: "已经有同名地点了" };

    const district = findDistrict(map, districtId);
    if (!district || district.streets.length === 0) {
        return { map, error: "这个圈子还没有可用的街道" };
    }

    const grid: WorldMapPoint = {
        x: Math.min(DISTRICT_MAX_GRID, Math.max(0, input.grid.x)),
        y: Math.min(DISTRICT_MAX_GRID, Math.max(0, input.grid.y)),
    };
    const hit = nearestStreetPoint(district.streets, grid);
    if (!hit) return { map, error: "这个位置附近没有街道" };

    const offset = resolveFreeOffset(map, districtId, hit.street.id, hit.offset);
    const walkMinutes = walkMinutesFromAnchor(
        district.anchors,
        district.streets,
        streetPoint(hit.street, offset),
    );

    const place: WorldMapPlace = {
        id: createId("user"),
        name,
        category: input.category,
        districtId,
        streetId: hit.street.id,
        offset,
        side: 0,
        anchorId: district.anchors[0]?.id ?? districtId,
        walkMinutes,
        ring: ringForMinutes(walkMinutes),
        source: "user",
        familiarity: 2,
        firstSeenAt: new Date().toISOString(),
        detail: input.detail,
    };

    const next: WorldMapState = {
        ...map,
        places: [...map.places, place],
        userPlaces: [...map.userPlaces, place],
    };
    saveWorldMap(next);
    return { map: next, placeId: place.id };
}

export type AddPlaceBatchInput = Array<{
    name: string;
    category: WorldDirectoryCategoryId;
    detail?: WorldMapPlace["detail"];
}>;

export type AddPlaceBatchResult = EditResult & { added: number };

/**
 * 批量新增地点（按需求让 AI 生成的一批）。
 * 依次落在不同街道上，尽量分散，避免全部挤在一条街。
 */
export function addUserPlaces(
    map: WorldMapState,
    districtId: string,
    items: AddPlaceBatchInput,
): AddPlaceBatchResult {
    const district = findDistrict(map, districtId);
    if (!district || district.streets.length === 0) {
        return { map, error: "这个圈子还没有可用的街道", added: 0 };
    }
    if (items.length === 0) return { map, error: "没有可添加的地点", added: 0 };

    let working = map;
    let added = 0;
    const streets = district.streets;
    items.forEach((item, index) => {
        const street = streets[index % streets.length];
        // 每条街换几个落点，避免同一位置反复堆叠。
        const offset = 0.18 + (index % 4) * 0.2;
        const result = addUserPlaceAt(working, districtId, {
            name: item.name,
            category: item.category,
            grid: streetPoint(street, offset),
            detail: item.detail,
        });
        if (!result.error) {
            working = result.map;
            added += 1;
        }
    });

    if (added === 0) {
        return { map, error: "这些地点都没能放上去（可能重名或没有空位）", added: 0 };
    }
    return { map: working, added };
}

export type AddBasicPlaceInput = {
    name: string;
    category: WorldDirectoryCategoryId;
    /** 期望的步行分钟数，用于挑落点 */
    minutes: number;
    detail?: WorldMapPlace["detail"];
};

export type AddBasicPlaceResult = EditResult & { added: number };

/** 从锚点出发，算出路网各节点的步行格数。 */
function walkDistances(graph: WalkGraph, startKey: string | null): Map<string, number> {
    const distances = new Map<string, number>();
    if (!startKey) return distances;
    distances.set(startKey, 0);
    let frontier: string[] = [startKey];
    while (frontier.length > 0) {
        const next: string[] = [];
        for (const key of frontier) {
            const depth = (distances.get(key) ?? 0) + 1;
            for (const neighbor of graph.get(key) ?? []) {
                if (distances.has(neighbor)) continue;
                distances.set(neighbor, depth);
                next.push(neighbor);
            }
        }
        frontier = next;
    }
    return distances;
}

/** 选一个最接近目标步行分钟、且没被占用的落点。 */
function pickPointByMinutes(
    graph: WalkGraph,
    district: WorldMapDistrict,
    distances: Map<string, number>,
    targetMinutes: number,
    used: Set<string>,
): WorldMapPoint | null {
    let best: { point: WorldMapPoint; score: number } | null = null;
    for (const street of district.streets) {
        for (const offset of SLOT_OFFSETS) {
            if (used.has(`${street.id}|${offset.toFixed(2)}`)) continue;
            const point = streetPoint(street, offset);
            const nodeKey = nearestNodeKey(graph, point);
            if (!nodeKey) continue;
            const cells = distances.get(nodeKey);
            if (cells === undefined) continue;
            const minutes = cellsToMinutes(cells);
            const score = Math.abs(minutes - targetMinutes);
            if (!best || score < best.score) best = { point, score };
        }
    }
    return best?.point ?? null;
}

/**
 * 一键配置基础设施：按模板给的期望距离落位，成功后记录配置时间。
 * 已经配置过的圈子不再重复添加。
 */
export function addBasicPlaces(
    map: WorldMapState,
    districtId: string,
    items: AddBasicPlaceInput[],
): AddBasicPlaceResult {
    const district = findDistrict(map, districtId);
    if (!district || district.streets.length === 0) {
        return { map, error: "这个圈子还没有可用的街道", added: 0 };
    }
    if (map.basicConfiguredAt?.[districtId]) {
        return { map, error: "这个圈子已经配置过基础设施了", added: 0 };
    }
    if (items.length === 0) return { map, error: "没有可配置的基础设施", added: 0 };

    const graph = buildWalkGraph(district.streets);
    const anchor = district.anchors[0];
    const anchorKey = anchor ? nearestNodeKey(graph, anchor.grid) : null;
    const distances = walkDistances(graph, anchorKey);
    const used = new Set(
        map.places
            .filter(place => place.districtId === districtId)
            .map(place => `${place.streetId}|${place.offset.toFixed(2)}`),
    );

    let working = map;
    let added = 0;
    for (const item of items) {
        const point = pickPointByMinutes(graph, district, distances, item.minutes, used);
        if (!point) continue;
        const result = addUserPlaceAt(working, districtId, {
            name: item.name,
            category: item.category,
            grid: point,
            detail: item.detail,
        });
        if (result.error || !result.placeId) continue;
        working = result.map;
        added += 1;
        const place = working.places.find(current => current.id === result.placeId);
        if (place) used.add(`${place.streetId}|${place.offset.toFixed(2)}`);
    }

    if (added === 0) {
        return { map, error: "基础设施没能放上去（可能重名或没有空位）", added: 0 };
    }

    const next: WorldMapState = {
        ...working,
        basicConfiguredAt: {
            ...(working.basicConfiguredAt ?? {}),
            [districtId]: new Date().toISOString(),
        },
    };
    saveWorldMap(next);
    return { map: next, added };
}

export function updatePlace(
    map: WorldMapState,
    placeId: string,
    patch: { name?: string; category?: WorldDirectoryCategoryId },
): EditResult {
    const target = map.places.find(place => place.id === placeId);
    if (!target) return { map, error: "地点不存在" };

    const name = (patch.name ?? target.name).trim();
    if (!name) return { map, error: "地点名不能为空" };
    if (name.length > 20) return { map, error: "地点名不能超过 20 个字" };
    if (nameTaken(map, name, target.districtId ?? "campus", placeId)) return { map, error: "已经有同名地点了" };

    // 编辑过的地点统一转成用户地点，同步时不会被覆盖。
    const edited: WorldMapPlace = {
        ...target,
        name,
        category: patch.category ?? target.category,
        source: "user",
        overrides: undefined,
    };

    const tombstones = target.source === "user"
        ? map.tombstones
        : [
            ...map.tombstones,
            {
                id: `tombstone-${normalizePlaceName(target.name)}`,
                normalizedName: normalizePlaceName(target.name),
                deletedAt: new Date().toISOString(),
            },
        ];

    const next: WorldMapState = {
        ...map,
        places: map.places.map(place => (place.id === placeId ? edited : place)),
        userPlaces: map.userPlaces.some(place => place.id === placeId)
            ? map.userPlaces.map(place => (place.id === placeId ? edited : place))
            : [...map.userPlaces, edited],
        tombstones,
    };
    saveWorldMap(next);
    return { map: next };
}

export function deletePlace(map: WorldMapState, placeId: string): EditResult {
    const target = map.places.find(place => place.id === placeId);
    if (!target) return { map, error: "地点不存在" };

    const tombstones = target.source === "user"
        ? map.tombstones
        : [
            ...map.tombstones,
            {
                id: `tombstone-${normalizePlaceName(target.name)}`,
                normalizedName: normalizePlaceName(target.name),
                deletedAt: new Date().toISOString(),
            },
        ];

    const next: WorldMapState = {
        ...map,
        places: map.places.filter(place => place.id !== placeId),
        userPlaces: map.userPlaces.filter(place => place.id !== placeId),
        tombstones,
    };
    saveWorldMap(next);
    return { map: next };
}

/** 清空地图上的所有地点，圈子与街道框架保留。 */
export function clearAllPlaces(map: WorldMapState): EditResult {
    const next: WorldMapState = {
        ...map,
        places: [],
        generatedPlaces: [],
        userPlaces: [],
        // 记下清空时间，同步时不再自动按目录生成，避免一进地图就复活。
        clearedAt: new Date().toISOString(),
        // 地点都清空了，圈子需要重新配置基础设施。
        basicConfiguredAt: {},
    };
    saveWorldMap(next);
    return { map: next };
}

/** 在地图上新增一个用户自建的功能圈。 */
export function addCustomDistrict(
    map: WorldMapState,
    input: {
        name: string;
        grid: WorldMapPoint;
        summary?: string;
        profile?: string;
        kind?: WorldMapDistrictKind;
    },
): EditResult {
    const name = input.name.trim();
    if (!name) return { map, error: "功能圈名称不能为空" };
    if (name.length > 12) return { map, error: "功能圈名称不能超过 12 个字" };
    if (map.customDistricts.length >= CUSTOM_DISTRICT_LIMIT) {
        return { map, error: `最多只能建 ${CUSTOM_DISTRICT_LIMIT} 个功能圈` };
    }

    const key = normalizePlaceName(name);
    const nameTaken = map.districts.some(district => normalizePlaceName(district.name) === key);
    if (nameTaken) return { map, error: "已经有同名圈子了" };

    const grid: WorldMapPoint = {
        x: Math.min(GRID_MAX_X, Math.max(0, Math.round(input.grid.x))),
        y: Math.min(GRID_MAX_Y, Math.max(0, Math.round(input.grid.y))),
    };
    const cellTaken = map.districts.some(district =>
        Math.round(district.grid.x) === grid.x && Math.round(district.grid.y) === grid.y);
    if (cellTaken) return { map, error: "这个位置已经有圈子了，换个地方再点" };

    const custom: WorldMapCustomDistrict = {
        id: createId("custom"),
        name,
        kind: input.kind ?? "other",
        grid,
        summary: input.summary?.trim() || undefined,
        profile: input.profile?.trim() || undefined,
        createdAt: new Date().toISOString(),
    };

    const next: WorldMapState = {
        ...map,
        customDistricts: [...map.customDistricts, custom],
        districts: [...map.districts, buildCustomDistrict(custom)],
    };
    saveWorldMap(next);
    return { map: next };
}
