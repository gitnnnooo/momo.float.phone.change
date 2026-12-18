// lib/world-map-seed.ts
// 出厂初始城市地图：第一次建图时铺上的默认地点。
// 部署后新打开 App（本地没有数据）时，城市地图与城市圈都不会是空的。
// 只铺系统圈子的地点；用户已经有地点、或清空过地点时不再补回。

import { addUserPlaces } from "./world-map-editor";
import { saveWorldMap } from "./world-map-storage";
import type { WorldMapDistrictKind, WorldMapState } from "./world-map-types";
import type { WorldDirectoryCategoryId } from "./world-state-types";

type SeedPlace = { name: string; category: WorldDirectoryCategoryId };

/** 出厂地点：大学城 7 处、商圈 6 处，其余圈子留给用户自己添加。 */
const INITIAL_CITY_PLACES: Array<{ kind: WorldMapDistrictKind; items: SeedPlace[] }> = [
    {
        kind: "campus",
        items: [
            { name: "转角早餐铺", category: "dining" },
            { name: "拾光文具店", category: "shops" },
            { name: "二十四小时自习室", category: "services" },
            { name: "快递驿站", category: "services" },
            { name: "深夜面馆", category: "dining" },
            { name: "旧书店", category: "shops" },
            { name: "手冲咖啡", category: "dining" },
        ],
    },
    {
        kind: "business",
        items: [
            { name: "新光百货", category: "malls" },
            { name: "星光影城", category: "venues" },
            { name: "城市书店", category: "shops" },
            { name: "电玩城", category: "venues" },
            { name: "屋顶餐吧", category: "dining" },
            { name: "潮流买手店", category: "malls" },
        ],
    },
];

/** 第一次建图后铺上出厂地点；已有地点、清空过地点或已经铺过时原样返回。 */
export function seedInitialMapPlaces(map: WorldMapState): WorldMapState {
    if (map.places.length > 0 || map.clearedAt || map.seededAt) return map;
    if (map.districts.length === 0) return map;
    let working = map;
    for (const group of INITIAL_CITY_PLACES) {
        const district = working.districts.find(item => !item.custom && item.kind === group.kind);
        if (!district) continue;
        const result = addUserPlaces(working, district.id, group.items);
        if (!result.error) working = result.map;
    }
    if (working === map) return map;
    const next: WorldMapState = { ...working, seededAt: new Date().toISOString() };
    saveWorldMap(next);
    return next;
}
