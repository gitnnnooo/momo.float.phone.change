// lib/world-map-guide.ts
// 城市指南 → 世界地图的桥：
// 指南生成的地点（spot）只有名字和描述，这里把它写进某个世界的城市地图，
// 落到用户指定的圈子里（区域聚合），并记录来源，便于去重与回链。

import { loadCharacterWorldGroups } from "./character-world-storage";
import { addUserPlaces } from "./world-map-editor";
import { loadWorldMap, saveWorldMap } from "./world-map-storage";
import { normalizePlaceName, worldPlaceName, type WorldMapPlace } from "./world-map-types";
import type { CityGuideSceneId, CityGuideSpot } from "./city-guide-storage";
import type { WorldDirectoryCategoryId } from "./world-state-types";

/** 指南的场景 → 地图地点的分类。 */
const SCENE_CATEGORY: Record<CityGuideSceneId, WorldDirectoryCategoryId> = {
    dining: "dining",
    shopping: "shops",
    leisure: "venues",
    culture: "venues",
    sports: "venues",
    nature: "venues",
    social: "venues",
    solo: "venues",
    work: "services",
    night: "venues",
    living: "housing",
    explore: "venues",
    petFamily: "services",
    publicService: "services",
};

export type GuideTargetDistrict = {
    id: string;
    name: string;
    kind: string;
    /** 圈子还没有街道时无法落点，界面要提示先去生成地图。 */
    hasStreets: boolean;
};

export type GuideTargetWorld = {
    groupId: string;
    name: string;
    city: string;
    /** 与世界组城市同名：可以直接默认选中。 */
    cityMatches: boolean;
    districts: GuideTargetDistrict[];
};

/** 城市名比较：去空白与「市」，忽略大小写。 */
function normalizeCity(city: string): string {
    return city.toLowerCase().replace(/[\s·・]/g, "").replace(/市$/, "");
}

/** 可用于收纳指南地点的世界：已经建过城市圈子的世界。 */
export function listGuideTargetWorlds(city: string): GuideTargetWorld[] {
    const targetCity = normalizeCity(city);
    return loadCharacterWorldGroups()
        .map(group => {
            const map = loadWorldMap(group.id);
            const districts: GuideTargetDistrict[] = [
                ...map.districts.map(district => ({
                    id: district.id,
                    name: district.name,
                    kind: district.kind,
                    hasStreets: district.streets.length > 0,
                })),
                ...(map.customDistricts ?? []).map(district => ({
                    id: district.id,
                    name: district.name,
                    kind: district.kind,
                    // 自定义圈子没有街道数据，不能落点，界面里禁选。
                    hasStreets: false,
                })),
            ];
            return {
                groupId: group.id,
                name: group.name,
                city: group.city,
                cityMatches: Boolean(targetCity) && normalizeCity(group.city) === targetCity,
                districts,
            };
        })
        .filter(world => world.districts.length > 0);
}

/** 按类别给一个默认圈子：餐饮→商圈/夜市，文化→大学城…找不到就用第一个。 */
export function suggestDistrictId(world: GuideTargetWorld, sceneId?: CityGuideSceneId): string {
    const preferred: string[] = sceneId === "dining"
        ? ["business", "nightlife"]
        : sceneId === "culture" || sceneId === "work"
            ? ["campus", "business"]
            : sceneId === "sports"
                ? ["sports", "campus"]
                : sceneId === "nature"
                    ? ["scenic", "other"]
                    : ["business", "campus"];
    for (const kind of preferred) {
        const hit = world.districts.find(district => district.kind === kind && district.hasStreets);
        if (hit) return hit.id;
    }
    return world.districts.find(district => district.hasStreets)?.id ?? world.districts[0]?.id ?? "";
}

/** 这个 spot 是否已经收进过地图（按名字归一化判断）。 */
export function findGuidePlace(mapPlaces: WorldMapPlace[], spotName: string): WorldMapPlace | null {
    const target = normalizePlaceName(spotName);
    return mapPlaces.find(place => normalizePlaceName(worldPlaceName(place)) === target
        || (place.aliases ?? []).some(alias => normalizePlaceName(alias) === target))
        ?? null;
}

export type MappedGuideSpot = {
    groupId: string;
    placeId: string;
    placeName: string;
    /** 由「收进地图」新建：撤销时直接删除 */
    created: boolean;
};

/** 当前城市的指南地点已经收进哪些地图：按 spotId 索引。 */
export function findMappedGuideSpots(city: string): Map<string, MappedGuideSpot> {
    const result = new Map<string, MappedGuideSpot>();
    for (const world of listGuideTargetWorlds(city)) {
        for (const place of loadWorldMap(world.groupId).places) {
            const spotId = place.guideRef?.spotId;
            if (!spotId || result.has(spotId)) continue;
            result.set(spotId, {
                groupId: world.groupId,
                placeId: place.id,
                placeName: worldPlaceName(place),
                created: place.guideRef?.created !== false,
            });
        }
    }
    return result;
}

/** 从地图里撤掉一个指南地点：导入时新建的直接删，原有的只去掉收藏与回链。 */
export function removeGuideSpotFromMap(city: string, spotId: string): { ok: boolean; placeName: string } {
    const mapped = findMappedGuideSpots(city).get(spotId);
    if (!mapped) return { ok: false, placeName: "" };
    const map = loadWorldMap(mapped.groupId);
    const target = map.places.find(place => place.id === mapped.placeId);
    if (!target) return { ok: false, placeName: mapped.placeName };
    const places = mapped.created
        ? map.places.filter(place => place.id !== target.id)
        : map.places.map(place => (place.id === target.id
            ? { ...place, guideRef: undefined, favorite: false }
            : place));
    saveWorldMap({ ...map, places, updatedAt: new Date().toISOString() });
    return { ok: true, placeName: worldPlaceName(target) };
}

export type ImportGuideSpotResult =
    | {
        ok: true;
        duplicated: boolean;
        placeName: string;
        districtName: string;
        worldName: string;
    }
    | { ok: false; error: string };

/** 读某个指南地点在当前世界地图里的到访状态；不在图里返回 null。 */
export function readGuideSpotVisit(
    groupId: string,
    spotName: string,
): "wanted" | "visited" | "regular" | null {
    if (!groupId || !spotName) return null;
    const map = loadWorldMap(groupId);
    return findGuidePlace(map.places, spotName)?.visitStatus ?? null;
}

/**
 * 打卡：把指南地点标成去过/常去。
 * 还没收进地图时先按场景落进推荐圈子，再打上状态；常去会同时提到「常去」圈层。
 */
export function markGuideSpotVisit(params: {
    groupId: string;
    city: string;
    sceneId?: CityGuideSceneId;
    rankingId: string;
    spot: CityGuideSpot;
    status: "visited" | "regular" | "wanted";
}): ImportGuideSpotResult {
    const target = listGuideTargetWorlds(params.city).find(world => world.groupId === params.groupId) ?? null;
    const districtId = target ? suggestDistrictId(target, params.sceneId) : "";
    if (!target || !districtId) {
        return { ok: false, error: "这个世界的城市地图还没生成，先去「世界动态 → 城市地图」建好圈子" };
    }
    return importGuideSpotToMap({
        groupId: params.groupId,
        districtId,
        city: params.city,
        sceneId: params.sceneId,
        rankingId: params.rankingId,
        spot: params.spot,
        visitStatus: params.status,
        ring: params.status === "regular" ? "usual" : undefined,
    });
}

/**
 * 把一个指南地点写进指定世界的指定圈子。
 * 已存在同名地点时不重复创建，只补上收藏标记与来源。
 */
export function importGuideSpotToMap(params: {
    groupId: string;
    districtId: string;
    city: string;
    sceneId?: CityGuideSceneId;
    rankingId: string;
    spot: CityGuideSpot;
    /** 到访状态：收进地图默认「想去」，打卡时直接给去过/常去。 */
    visitStatus?: WorldMapPlace["visitStatus"];
    /** 圈层：常去会放到「常去」里，方便简报与地图里区分。 */
    ring?: WorldMapPlace["ring"];
}): ImportGuideSpotResult {
    const group = loadCharacterWorldGroups().find(item => item.id === params.groupId);
    if (!group) return { ok: false, error: "找不到这个世界，请重新选择" };
    const map = loadWorldMap(params.groupId);
    if (map.districts.length === 0 && (map.customDistricts ?? []).length === 0) {
        return { ok: false, error: "这个世界的城市地图还没生成，先去「世界动态 → 城市地图」建好圈子" };
    }
    const district = listGuideTargetWorlds(params.city)
        .find(world => world.groupId === params.groupId)
        ?.districts.find(item => item.id === params.districtId);
    const districtName = district?.name ?? "未分配区域";

    const existing = findGuidePlace(map.places, params.spot.name);
    const guideRef = {
        city: params.city,
        rankingId: params.rankingId,
        spotId: params.spot.id,
        sceneId: params.sceneId,
        created: false,
    };
    const detail: WorldMapPlace["detail"] = {
        ...(existing?.detail ?? {}),
        area: existing?.detail?.area || params.spot.areaLabel || undefined,
        price: existing?.detail?.price || params.spot.priceLabel || undefined,
        note: existing?.detail?.note || params.spot.reason || undefined,
    };

    if (existing) {
        const places = map.places.map(place => place.id === existing.id
            ? {
                ...place,
                detail: { ...place.detail, ...detail },
                aliases: Array.from(new Set([...(place.aliases ?? []), params.spot.name])),
                guideRef,
                favorite: true,
                visitStatus: params.visitStatus ?? place.visitStatus ?? "wanted",
                ring: params.ring ?? place.ring,
            }
            : place);
        saveWorldMap({ ...map, places, updatedAt: new Date().toISOString() });
        return { ok: true, duplicated: true, placeName: worldPlaceName(existing), districtName, worldName: group.name };
    }

    const category = SCENE_CATEGORY[params.sceneId ?? "dining"] ?? "venues";
    const result = addUserPlaces(map, params.districtId, [{
        name: params.spot.name,
        category,
        detail,
    }]);
    if (result.error) return { ok: false, error: result.error };

    const target = normalizePlaceName(params.spot.name);
    const created = result.map.places.find(place => place.source === "user"
        && normalizePlaceName(worldPlaceName(place)) === target);
    const places = result.map.places.map(place => place.id === created?.id
        ? {
            ...place,
            aliases: Array.from(new Set([...(place.aliases ?? []), params.spot.name])),
            guideRef: { ...guideRef, created: true },
            favorite: true,
            visitStatus: params.visitStatus ?? "wanted",
            ring: params.ring ?? place.ring,
        }
        : place);
    saveWorldMap({ ...result.map, places, updatedAt: new Date().toISOString() });
    return {
        ok: true,
        duplicated: false,
        placeName: params.spot.name,
        districtName,
        worldName: group.name,
    };
}
