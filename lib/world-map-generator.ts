// lib/world-map-generator.ts
// 从世界动态的分类目录生成地图：城市圈子 + 每个圈子独立的街区路网。
// 地点只有两种来源：按设定生成（目录条目 + 模型补充）、用户手动添加。
// 目录地点与布局由固定算法推导，刷新结果稳定；「新增地点」在有模型可用时交给模型生成，
// 模型不可用或输出不可用时回退固定名称池，保证地图始终有内容。

import { simpleLLMCall } from "./api-helpers";
import { parseJsonWithRepair } from "./checkphone-json-repair";
import { loadCharacterWorldGroups } from "./character-world-storage";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";
import type { ApiConfig } from "./settings-types";
import { WORLD_DIRECTORY_CATEGORIES } from "./world-directory-meta";
import {
    buildWalkGraph,
    cellsToMinutes,
    nearestNodeKey,
    streetPoint,
    walkCellsBetween,
    type WalkGraph,
} from "./world-map-graph";
import { loadWorldMap, saveWorldMap } from "./world-map-storage";
import {
    normalizePlaceName,
    WORLD_DISTRICT_LABELS,
    type WorldMapAnchor,
    type WorldMapCustomDistrict,
    type WorldMapDistrict,
    type WorldMapDistrictKind,
    type WorldMapPlace,
    type WorldMapPoint,
    type WorldMapState,
    type WorldGeneratedPlace,
    type WorldPlaceTombstone,
    type WorldStreet,
} from "./world-map-types";
import type {
    WorldDirectory,
    WorldDirectoryCategoryId,
    WorldDirectoryEntry,
    WorldDirectoryRing,
    WorldState,
} from "./world-state-types";

const STREET_NAME_POOL = [
    "学院路", "梧桐街", "青石路", "长乐路", "南门巷",
    "旧城巷", "鼓楼街", "望江路", "槐荫巷", "新市街",
    "沿河路", "中山街", "解放路", "青年路", "文化街",
];

/** 城市级示意图上的圈子位置与默认名称。 */
const DISTRICT_LAYOUT: Record<WorldMapDistrictKind, { name: string; grid: WorldMapPoint }> = {
    campus: { name: "大学城", grid: { x: 1, y: 2 } },
    business: { name: "商圈", grid: { x: 3, y: 1 } },
    sports: { name: "文体区", grid: { x: 2, y: 3 } },
    station: { name: "火车站", grid: { x: 4, y: 2 } },
    airport: { name: "机场", grid: { x: 5, y: 0 } },
    office: { name: "办公区", grid: { x: 0, y: 1 } },
    amusement: { name: "游乐园", grid: { x: 5, y: 3 } },
    scenic: { name: "景区", grid: { x: 2, y: 0 } },
    nightlife: { name: "夜市", grid: { x: 3, y: 3 } },
    hospital: { name: "医院", grid: { x: 5, y: 2 } },
    other: { name: "其他", grid: { x: 0, y: 3 } },
};

const DISTRICT_ORDER: WorldMapDistrictKind[] = [
    "campus", "business", "sports", "station", "airport",
    "office", "amusement", "scenic", "nightlife", "hospital",
];

/** 街区模板：每个圈子都用同一套拓扑，但街道命名各自独立。 */
const STREET_TEMPLATE: Array<Omit<WorldStreet, "id" | "name"> & { key: string }> = [
    { key: "h2", orientation: "horizontal", level: "main", from: { x: 0, y: 2 }, to: { x: 8, y: 2 } },
    { key: "h5", orientation: "horizontal", level: "main", from: { x: 0, y: 5 }, to: { x: 8, y: 5 } },
    { key: "h7", orientation: "horizontal", level: "branch", from: { x: 1, y: 7 }, to: { x: 7, y: 7 } },
    { key: "v2", orientation: "vertical", level: "main", from: { x: 2, y: 1 }, to: { x: 2, y: 8 } },
    { key: "v5", orientation: "vertical", level: "main", from: { x: 5, y: 0 }, to: { x: 5, y: 8 } },
    { key: "v7", orientation: "vertical", level: "branch", from: { x: 7, y: 3 }, to: { x: 7, y: 8 } },
    { key: "h3", orientation: "horizontal", level: "branch", from: { x: 0, y: 3 }, to: { x: 8, y: 3 } },
    { key: "v4", orientation: "vertical", level: "branch", from: { x: 4, y: 1 }, to: { x: 4, y: 7 } },
];

const SLOT_OFFSETS = [0.14, 0.26, 0.38, 0.5, 0.62, 0.74, 0.86];

/**
 * 每个圈子的地点上限：角色主要生活的大学城不设限，
 * 不常去的城市级圈子只留少量代表地点。
 */
const DISTRICT_CAPACITY: Record<WorldMapDistrictKind, number> = {
    campus: 40,
    business: 8,
    sports: 6,
    amusement: 4,
    nightlife: 6,
    scenic: 5,
    office: 5,
    station: 3,
    airport: 3,
    hospital: 3,
    other: 2,
};

/** 每个区域允许系统补充的新地点上限。 */
const DISTRICT_GROWTH_CAP: Record<WorldMapDistrictKind, number> = {
    campus: 10,
    business: 4,
    sports: 3,
    amusement: 2,
    nightlife: 3,
    scenic: 3,
    office: 3,
    station: 2,
    airport: 2,
    hospital: 2,
    other: 2,
};

/**
 * 各区域可新增的地点池。每次同步按顺序取还没用过的，
 * 取完为止，避免无限膨胀。
 */
const FRESH_PLACE_POOL: Record<WorldMapDistrictKind, string[]> = {
    campus: [
        "转角早餐铺", "拾光文具店", "二十四小时自习室", "快递驿站",
        "深夜面馆", "街角打印店", "旧书店", "手冲咖啡",
        "共享厨房", "小酒馆",
    ],
    business: ["新光百货", "星光影城", "城市书店", "电玩城", "屋顶餐吧", "潮流买手店"],
    sports: ["市游泳馆", "羽毛球馆", "攀岩馆", "市民健身中心", "台球俱乐部"],
    amusement: ["摩天轮", "水上乐园", "旋转木马", "主题街区"],
    nightlife: ["夜市烧烤摊", "江边清吧", "民谣 livehouse", "深夜糖水铺", "露天酒吧"],
    scenic: ["城市公园", "湿地步道", "山顶观景台", "老码头", "滨江绿道"],
    office: ["环球写字楼", "政务服务中心", "共享办公空间", "创客大厦"],
    station: ["站前便利店", "候车茶座", "行李寄存处"],
    airport: ["航站楼免税店", "胶囊旅馆", "机场咖啡"],
    hospital: ["门诊大楼", "二十四小时药房", "陪护餐厅"],
    other: [],
};

/** 圈子没有目录条目时补的代表地点。 */
const REPRESENTATIVE_PLACE: Record<WorldMapDistrictKind, { name: string; category: WorldDirectoryCategoryId }> = {
    campus: { name: "校园", category: "campus" },
    business: { name: "商业街", category: "malls" },
    sports: { name: "市体育馆", category: "venues" },
    station: { name: "火车站", category: "transit" },
    airport: { name: "机场", category: "transit" },
    office: { name: "写字楼", category: "services" },
    amusement: { name: "游乐园", category: "venues" },
    scenic: { name: "城市公园", category: "venues" },
    nightlife: { name: "夜市", category: "districts" },
    hospital: { name: "市医院", category: "services" },
    other: { name: "地标", category: "districts" },
};

const CATEGORY_DEFAULT_RING: Record<WorldDirectoryCategoryId, WorldDirectoryRing> = {
    housing: "nearby",
    campus: "nearby",
    transit: "nearby",
    shops: "nearby",
    dining: "nearby",
    services: "usual",
    venues: "usual",
    malls: "usual",
    districts: "usual",
    rules: "usual",
};

/** 圈层对应的目标步行格数。 */
const RING_TARGET_CELLS: Record<WorldDirectoryRing, number> = {
    nearby: 3,
    usual: 7,
    city: 11,
};

function hashText(input: string): number {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i += 1) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return Math.abs(hash);
}

/** 同一套街区拓扑，按 seed 生成不同的街道名。 */
function buildStreetSet(seedKey: string, idPrefix: string): WorldStreet[] {
    const seed = hashText(seedKey);
    return STREET_TEMPLATE.map((template, index) => ({
        id: idPrefix ? `${idPrefix}-${template.key}` : `street-${template.key}`,
        name: STREET_NAME_POOL[(seed + index) % STREET_NAME_POOL.length],
        orientation: template.orientation,
        level: template.level,
        from: template.from,
        to: template.to,
    }));
}

/** 大学城：家与学校两个锚点。 */
function buildCampusSkeleton(groupId: string): { anchors: WorldMapAnchor[]; streets: WorldStreet[] } {
    const streets = buildStreetSet(groupId, "");
    const anchors: WorldMapAnchor[] = [
        { id: "anchor-home", kind: "home", name: "家", grid: { x: 5, y: 4 } },
        { id: "anchor-school", kind: "school", name: "学校", grid: { x: 2, y: 2 } },
    ];
    return { anchors, streets };
}

/** 其他圈子：以圈子中心为唯一锚点，街道自成一套。 */
function buildDistrictSkeleton(districtId: string, name: string): { anchors: WorldMapAnchor[]; streets: WorldStreet[] } {
    const streets = buildStreetSet(districtId, districtId);
    const anchors: WorldMapAnchor[] = [
        { id: `${districtId}-center`, kind: "other", name, grid: { x: 5, y: 4 } },
    ];
    return { anchors, streets };
}

/**
 * 某个目录条目属于哪个城市圈子。
 * 先排除校园内部设施，再按名称关键词，最后按分类兜底。
 */
function districtKindForEntry(
    category: WorldDirectoryCategoryId,
    entry: WorldDirectoryEntry,
): WorldMapDistrictKind {
    return classifyDistrictText(
        `${entry.name} ${entry.area ?? ""} ${entry.address ?? ""} ${entry.note ?? ""}`,
        category,
    );
}

/** 只按文本归类，供记忆抽取的地点与分类目录复用。 */
export function resolveEntryDistrict(
    category: WorldDirectoryCategoryId,
    entry: WorldDirectoryEntry,
): WorldMapDistrictKind {
    return classifyDistrictText(
        `${entry.name} ${entry.area ?? ""} ${entry.address ?? ""} ${entry.note ?? ""}`,
        category,
    );
}

/** 只按文本归类，供记忆抽取的地点复用。 */
function classifyDistrictText(text: string, category: WorldDirectoryCategoryId = "campus"): WorldMapDistrictKind {
    // 校园内部设施归大学城，不算城市级文体设施。
    if (/校园|校内|学校|学院|校区|校门|深大|宿舍|食堂|教学楼|操场|篮球场|实验楼|学院楼|学生活动中心/.test(text)) {
        return "campus";
    }
    if (/机场/.test(text)) return "airport";
    if (/火车站|高铁站|客运站|汽车站/.test(text)) return "station";
    if (/游乐园|乐园|欢乐谷|方特|水世界|水上乐园/.test(text)) return "amusement";
    if (/医院|诊所|卫生服务中心|急救/.test(text)) return "hospital";
    if (/夜市|酒吧|小吃街|美食街|大排档|livehouse|清吧/.test(text)) return "nightlife";
    if (/景区|古镇|老街|公园|植物园|动物园|湿地|海滩|海滨|度假区|风景区/.test(text)) return "scenic";
    if (/写字楼|大厦|银行|政务|派出所|邮局|营业厅|办公区/.test(text)) return "office";
    if (category === "transit") return "station";
    if (category === "malls" || category === "districts") return "business";
    if (category === "venues") return "sports";
    if (category === "services") return "office";
    return "campus";
}

/** 圈子之间的粗算耗时：城市示意图上每格约 8 分钟，校园为 0。 */
function travelMinutesFromGrid(grid: WorldMapPoint): number {
    const from = DISTRICT_LAYOUT.campus.grid;
    const cells = Math.abs(grid.x - from.x) + Math.abs(grid.y - from.y);
    return Math.max(8, cells * 8);
}

function districtTravelMinutes(kind: WorldMapDistrictKind): number {
    if (kind === "campus") return 0;
    return travelMinutesFromGrid(DISTRICT_LAYOUT[kind].grid);
}

/** 把用户自建的功能圈转成完整的城市圈子（含锚点与街区路网）。 */
export function buildCustomDistrict(custom: WorldMapCustomDistrict): WorldMapDistrict {
    const skeleton = buildDistrictSkeleton(custom.id, custom.name);
    return {
        id: custom.id,
        name: custom.name,
        kind: custom.kind,
        grid: custom.grid,
        summary: custom.summary,
        travelMinutes: travelMinutesFromGrid(custom.grid),
        anchors: skeleton.anchors,
        streets: skeleton.streets,
        custom: true,
    };
}

function districtSummary(kind: WorldMapDistrictKind, directory: WorldDirectory): string | undefined {
    const source = kind === "business"
        ? directory.malls ?? directory.districts
        : kind === "sports" || kind === "amusement" || kind === "scenic"
            ? directory.venues
            : kind === "nightlife"
                ? directory.districts ?? directory.venues
                : kind === "station" || kind === "airport"
                    ? directory.transit
                    : kind === "office" || kind === "hospital"
                        ? directory.services
                        : directory.campus;
    const summary = source?.summary?.trim();
    return summary || undefined;
}

function detailOf(entry: WorldDirectoryEntry): WorldMapPlace["detail"] {
    const detail = {
        area: entry.area?.trim() || undefined,
        address: entry.address?.trim() || undefined,
        hours: entry.hours?.trim() || undefined,
        price: entry.price?.trim() || undefined,
        note: entry.note?.trim() || undefined,
    };
    return Object.values(detail).some(Boolean) ? detail : undefined;
}

type Candidate = {
    categoryId: WorldDirectoryCategoryId;
    entry: WorldDirectoryEntry;
};

type SlotPick = { street: WorldStreet; offset: number };

function pickSlot(input: {
    graph: WalkGraph;
    streets: WorldStreet[];
    homeKey: string | null;
    categoryId: WorldDirectoryCategoryId;
    targetCells: number;
    seed: string;
    usedSlots: Set<string>;
    perCategoryCount: Map<string, number>;
}): SlotPick | null {
    const { graph, streets, homeKey, categoryId, targetCells, seed, usedSlots, perCategoryCount } = input;
    let best: SlotPick | null = null;
    let bestScore = Infinity;
    for (const street of streets) {
        const capacity = street.level === "main" ? 4 : 2;
        if ((perCategoryCount.get(`${street.id}|${categoryId}`) ?? 0) >= capacity) continue;
        for (const offset of SLOT_OFFSETS) {
            const slotKey = `${street.id}|${offset}`;
            if (usedSlots.has(slotKey)) continue;
            const nodeKey = nearestNodeKey(graph, streetPoint(street, offset));
            const cells = walkCellsBetween(graph, homeKey, nodeKey);
            if (cells === null) continue;
            // 同样接近目标距离时，用名称与街道做稳定抖动，避免所有点挤在同一条街上。
            const jitter = (hashText(`${seed}|${street.id}|${offset}`) % 1000) / 1000;
            const score = Math.abs(cells - targetCells) + (street.level === "branch" ? 0.5 : 0) + jitter * 0.9;
            if (score < bestScore) {
                bestScore = score;
                best = { street, offset };
            }
        }
    }
    return best;
}

function nearestAnchorId(graph: WalkGraph, anchors: WorldMapAnchor[], nodeKey: string | null): string {
    if (!nodeKey || anchors.length === 0) return anchors[0]?.id ?? "anchor-home";
    let bestId = anchors[0].id;
    let bestCells = Infinity;
    for (const anchor of anchors) {
        const cells = walkCellsBetween(graph, nearestNodeKey(graph, anchor.grid), nodeKey);
        if (cells !== null && cells < bestCells) {
            bestCells = cells;
            bestId = anchor.id;
        }
    }
    return bestId;
}

/** 按分类收集候选条目。 */
function collectCandidates(directory: WorldDirectory): Candidate[] {
    const candidates: Candidate[] = [];
    for (const meta of WORLD_DIRECTORY_CATEGORIES) {
        if (meta.id === "rules") continue;
        const category = directory[meta.id];
        if (!category) continue;
        for (const entry of category.entries) {
            if (!entry.name?.trim()) continue;
            candidates.push({ categoryId: meta.id, entry });
        }
    }
    return candidates;
}

/** 圈子完全没有可用条目时，补一个代表地点，保证区域可见但不喧宾夺主。 */
function buildRepresentativePlace(
    kind: WorldMapDistrictKind,
    streets: WorldStreet[],
    now: string,
): WorldMapPlace | null {
    const street = streets.find(item => item.level === "main") ?? streets[0];
    if (!street) return null;
    const preset = REPRESENTATIVE_PLACE[kind];
    return {
        id: `place-${kind}-rep`,
        name: preset.name,
        category: preset.category,
        districtId: kind,
        streetId: street.id,
        offset: 0.5,
        side: 0,
        anchorId: `${kind}-center`,
        walkMinutes: 3,
        ring: "city",
        source: "system",
        familiarity: 1,
        firstSeenAt: now,
        detail: { note: "代表地点，可继续补充细节" },
    };
}

/** 把一组候选落到某个圈子的路网上。 */
function placeCandidates(input: {
    districtId: string;
    anchors: WorldMapAnchor[];
    streets: WorldStreet[];
    candidates: Candidate[];
    existingByKey: Map<string, WorldMapPlace>;
    tombstoned: Set<string>;
    now: string;
    maxPlaces?: number;
}): WorldMapPlace[] {
    const { districtId, anchors, streets, candidates, existingByKey, tombstoned, now, maxPlaces = Infinity } = input;
    const center = anchors[0];
    if (!center || streets.length === 0) return [];

    const graph = buildWalkGraph(streets);
    const homeKey = nearestNodeKey(graph, center.grid);
    if (!homeKey) return [];

    const usedSlots = new Set<string>();
    const perCategoryCount = new Map<string, number>();
    const streetIds = new Set(streets.map(street => street.id));

    // 按分类轮流落位：先保证每个分类都有一个位置，再补第二轮、第三轮。
    const byCategory = new Map<WorldDirectoryCategoryId, Candidate[]>();
    for (const candidate of candidates) {
        const list = byCategory.get(candidate.categoryId) ?? [];
        list.push(candidate);
        byCategory.set(candidate.categoryId, list);
    }
    const longest = Math.max(0, ...[...byCategory.values()].map(list => list.length));
    const sequence: Candidate[] = [];
    for (let round = 0; round < longest; round += 1) {
        for (const meta of WORLD_DIRECTORY_CATEGORIES) {
            const list = byCategory.get(meta.id);
            if (list && list[round]) sequence.push(list[round]);
        }
    }

    const places: WorldMapPlace[] = [];
    for (const candidate of sequence) {
        if (places.length >= maxPlaces) break;
        const { categoryId, entry } = candidate;
        const name = entry.name.trim();
        const key = normalizePlaceName(name);
        if (!key || tombstoned.has(key)) continue;

        const previous = existingByKey.get(key);
        if (previous && previous.districtId === districtId && streetIds.has(previous.streetId)) {
            places.push(previous);
            usedSlots.add(`${previous.streetId}|${previous.offset}`);
            const relationKey = `${previous.streetId}|${categoryId}`;
            perCategoryCount.set(relationKey, (perCategoryCount.get(relationKey) ?? 0) + 1);
            continue;
        }

        const ring = entry.ring ?? CATEGORY_DEFAULT_RING[categoryId];
        const slot = pickSlot({
            graph,
            streets,
            homeKey,
            categoryId,
            targetCells: RING_TARGET_CELLS[ring] * (districtId === "campus" ? 1 : 0.8),
            seed: `${districtId}|${key}`,
            usedSlots,
            perCategoryCount,
        });
        if (!slot) continue;

        const nodeKey = nearestNodeKey(graph, streetPoint(slot.street, slot.offset));
        const cells = walkCellsBetween(graph, homeKey, nodeKey);
        if (cells === null) continue;

        usedSlots.add(`${slot.street.id}|${slot.offset}`);
        const relationKey = `${slot.street.id}|${categoryId}`;
        perCategoryCount.set(relationKey, (perCategoryCount.get(relationKey) ?? 0) + 1);

        places.push({
            id: `place-${districtId}-${hashText(key).toString(36)}`,
            name,
            category: categoryId,
            districtId,
            streetId: slot.street.id,
            offset: slot.offset,
            side: hashText(`${key}|side`) % 2 === 0 ? 0 : 1,
            anchorId: nearestAnchorId(graph, anchors, nodeKey),
            walkMinutes: cellsToMinutes(cells),
            ring,
            source: "system",
            familiarity: entry.pinned ? 3 : 1,
            firstSeenAt: previous?.firstSeenAt ?? now,
            detail: detailOf(entry),
        });
    }
    return places;
}

export type WorldMapBuildResult = {
    anchors: WorldMapAnchor[];
    streets: WorldStreet[];
    districts: WorldMapDistrict[];
    places: WorldMapPlace[];
};

/** 用户自建的功能圈最多容纳的自动补充地点数。 */
const CUSTOM_DISTRICT_CAPACITY = 8;

/**
 * 从目录重建整张地图。
 * 结果完全由目录内容决定，同样的输入会得到同样的布局。
 * skipPlaces 为 true 时只重建圈子与路网，不铺任何地点（用户清空过地点时使用）。
 */
export function buildWorldMapFromDirectory(input: {
    groupId: string;
    directory: WorldDirectory;
    existing: WorldMapPlace[];
    tombstones: WorldPlaceTombstone[];
    generatedPlaces?: WorldGeneratedPlace[];
    customDistricts?: WorldMapCustomDistrict[];
    skipPlaces?: boolean;
}): WorldMapBuildResult {
    const {
        groupId, directory, existing, tombstones,
        generatedPlaces = [],
        customDistricts = [],
        skipPlaces = false,
    } = input;
    const now = new Date().toISOString();

    const existingByKey = new Map<string, WorldMapPlace>();
    for (const place of existing) {
        existingByKey.set(normalizePlaceName(place.name), place);
    }
    const tombstoned = new Set(tombstones.map(item => item.normalizedName));
    const customIds = new Set(customDistricts.map(item => item.id));

    // 候选按圈子 id 分组；系统圈子 id 即 kind，自建圈使用自身 id。
    const grouped = new Map<string, Candidate[]>();
    if (!skipPlaces) {
        for (const candidate of collectCandidates(directory)) {
            const kind = districtKindForEntry(candidate.categoryId, candidate.entry);
            const list = grouped.get(kind) ?? [];
            list.push(candidate);
            grouped.set(kind, list);
        }

        // 系统补充的新地点，排在目录地点之前。
        for (const item of generatedPlaces) {
            if (tombstoned.has(normalizePlaceName(item.name))) continue;
            const groupKey = (DISTRICT_ORDER as string[]).includes(item.districtId)
                ? item.districtId
                : customIds.has(item.districtId)
                    ? item.districtId
                    : "campus";
            const isCustom = customIds.has(groupKey);
            const list = grouped.get(groupKey) ?? [];
            list.unshift({
                categoryId: item.category,
                entry: {
                    id: item.id,
                    name: item.name,
                    note: "近期新增",
                    ring: groupKey === "campus" || isCustom ? "nearby" : "city",
                    pinned: false,
                } as WorldDirectoryEntry,
            });
            grouped.set(groupKey, list);
        }
    }

    const campus = buildCampusSkeleton(groupId);
    const campusesPlaces = skipPlaces ? [] : placeCandidates({
        districtId: "campus",
        anchors: campus.anchors,
        streets: campus.streets,
        candidates: grouped.get("campus") ?? [],
        existingByKey,
        tombstoned,
        now,
        maxPlaces: DISTRICT_CAPACITY.campus,
    });
    if (!skipPlaces && campusesPlaces.length === 0) {
        const representative = buildRepresentativePlace("campus", campus.streets, now);
        if (representative) campusesPlaces.push({ ...representative, anchorId: "anchor-home" });
    }

    const districts: WorldMapDistrict[] = [
        {
            id: "campus",
            name: DISTRICT_LAYOUT.campus.name,
            kind: "campus",
            grid: DISTRICT_LAYOUT.campus.grid,
            summary: districtSummary("campus", directory),
            travelMinutes: 0,
            anchors: campus.anchors,
            streets: campus.streets,
        },
    ];
    const places: WorldMapPlace[] = [...campusesPlaces];

    for (const kind of DISTRICT_ORDER) {
        if (kind === "campus") continue;
        const candidates = grouped.get(kind) ?? [];
        const skeleton = buildDistrictSkeleton(kind, DISTRICT_LAYOUT[kind].name);
        const districtPlaces = skipPlaces ? [] : placeCandidates({
            districtId: kind,
            anchors: skeleton.anchors,
            streets: skeleton.streets,
            candidates,
            existingByKey,
            tombstoned,
            now,
            maxPlaces: DISTRICT_CAPACITY[kind],
        });
        // 不常涉足的圈子只保留极少量地点，没有条目时补一个代表地点。
        if (!skipPlaces && districtPlaces.length === 0) {
            const representative = buildRepresentativePlace(kind, skeleton.streets, now);
            if (representative) districtPlaces.push(representative);
        }

        districts.push({
            id: kind,
            name: DISTRICT_LAYOUT[kind].name,
            kind,
            grid: DISTRICT_LAYOUT[kind].grid,
            summary: districtSummary(kind, directory),
            travelMinutes: districtTravelMinutes(kind),
            anchors: skeleton.anchors,
            streets: skeleton.streets,
        });
        places.push(...districtPlaces);
    }

    // 用户自建的功能圈：骨架按圈子 id 重建，地点只从已有内容里认领，不额外补代表地点。
    for (const custom of customDistricts) {
        const district = buildCustomDistrict(custom);
        const customPlaces = skipPlaces ? [] : placeCandidates({
            districtId: custom.id,
            anchors: district.anchors,
            streets: district.streets,
            candidates: grouped.get(custom.id) ?? [],
            existingByKey,
            tombstoned,
            now,
            maxPlaces: CUSTOM_DISTRICT_CAPACITY,
        });
        districts.push(district);
        places.push(...customPlaces);
    }

    return {
        anchors: campus.anchors,
        streets: campus.streets,
        districts,
        places,
    };
}

/** 两次「新增地点」之间至少间隔这么久，避免每次同步都请求模型。 */
const GENERATED_PLACE_INTERVAL_MS = 30 * 60 * 1000;

/** 模型可以写入的分类，rules 不参与。 */
const GENERATED_CATEGORY_IDS: string[] = WORLD_DIRECTORY_CATEGORIES
    .filter(meta => meta.id !== "rules")
    .map(meta => meta.id);

/** 地点名的合理结尾：不像地名的短语一律不收。 */
const PLACE_TAIL_PATTERN = new RegExp(
    "(" + [
        "街", "路", "巷", "弄", "道", "桥", "站", "场", "园", "院", "馆", "楼", "厅",
        "室", "铺", "摊", "店", "吧", "城", "区", "所", "舍", "门", "台", "湾", "滩",
        "中心", "广场", "市场", "食堂", "超市", "便利店", "俱乐部", "乐园", "码头",
        "港口", "机场", "车站", "小区", "社区", "基地", "工作室", "健身房", "书吧",
        "网吧", "公园", "景区", "夜市", "小吃街", "步行街", "校区", "服务点", "停车区",
        "房", "百货", "空间", "livehouse", "座", "处",
    ].join("|") + ")$",
);

/** 叙事里常见、但几乎不会出现在地名里的字词。 */
const NARRATIVE_PATTERN = /[我你他她它们的了着过又很太被与把给让是不没就都也还要想会能得吗呢啊呀哦嗯去从回骑接带说笑看听]/;

/** 模型给的名字也要过一遍：只收像地名、长度合理的。 */
function isValidPlaceName(name: string): boolean {
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 14) return false;
    if (NARRATIVE_PATTERN.test(trimmed)) return false;
    return PLACE_TAIL_PATTERN.test(trimmed);
}

function resolveApiConfig(): ApiConfig | null {
    const configs = loadApiConfigs();
    if (configs.length === 0) return null;
    const bindingConfig = loadBindingConfig();
    const binding = resolveBinding(bindingConfig);
    // 世界动态专用 API 优先，没配就回退到全局文本 API
    return configs.find(config => config.id === (bindingConfig.worldStateApiConfigId || binding.apiConfigId)) ?? configs[0] ?? null;
}

function districtKindOf(districtId: string | undefined): WorldMapDistrictKind {
    return (DISTRICT_ORDER as string[]).includes(districtId ?? "")
        ? districtId as WorldMapDistrictKind
        : "campus";
}

/** 各圈子已有的地点名，用来提示模型不要重复；每个圈子只取前几个，控制提示词长度。 */
function collectDistrictNames(input: {
    directory: WorldDirectory;
    places: WorldMapPlace[];
    generatedPlaces: WorldGeneratedPlace[];
}): Map<WorldMapDistrictKind, string[]> {
    const buckets = new Map<WorldMapDistrictKind, Set<string>>();
    const push = (kind: WorldMapDistrictKind, name: string) => {
        const trimmed = name.trim();
        if (!trimmed) return;
        const set = buckets.get(kind) ?? new Set<string>();
        set.add(trimmed);
        buckets.set(kind, set);
    };
    for (const meta of WORLD_DIRECTORY_CATEGORIES) {
        if (meta.id === "rules") continue;
        for (const entry of input.directory[meta.id]?.entries ?? []) {
            push(districtKindForEntry(meta.id, entry), entry.name);
        }
    }
    for (const place of input.places) {
        // 自建圈的地点不属于系统分类，不参与提示词统计。
        if (place.districtId && !(DISTRICT_ORDER as string[]).includes(place.districtId)) continue;
        push(districtKindOf(place.districtId), place.name);
    }
    for (const item of input.generatedPlaces) {
        if (!(DISTRICT_ORDER as string[]).includes(item.districtId)) continue;
        push(districtKindOf(item.districtId), item.name);
    }

    const result = new Map<WorldMapDistrictKind, string[]>();
    for (const [kind, set] of buckets) result.set(kind, [...set].slice(0, 8));
    return result;
}

function buildGeneratedPlacePrompt(input: {
    worldName: string;
    description: string;
    city: string;
    districtNames: Map<WorldMapDistrictKind, string[]>;
    needs: Array<{ kind: WorldMapDistrictKind; want: number }>;
}): string {
    const existingLines = input.needs.map(({ kind }) => {
        const names = input.districtNames.get(kind) ?? [];
        return names.length > 0
            ? `- ${WORLD_DISTRICT_LABELS[kind]}：${names.join("、")}`
            : `- ${WORLD_DISTRICT_LABELS[kind]}：暂无地点`;
    });
    const needLines = input.needs.map(({ kind, want }) =>
        `- ${WORLD_DISTRICT_LABELS[kind]}（${kind}）补充 ${want} 个`);

    return [
        "你在为虚拟手机应用「世界动态」的城市地图补充地点。地图按圈子划分，下面的圈子已有一些地点，需要你按真实城市的样子继续补充，让这个世界慢慢生长。",
        `世界：${input.worldName}`,
        input.description ? `世界设定：${input.description}` : "世界设定：现代都市日常",
        input.city ? `城市：${input.city}` : "城市：未指定（按世界观合理设定）",
        "",
        "各圈子已有地点（不要重复）：",
        ...existingLines,
        "",
        "请为这些圈子补充地点：",
        ...needLines,
        "",
        "要求：",
        "1. 地点名 2–10 个字，要像真实存在、可以指认的店铺或场馆，不要抽象词，不要编号。",
        "2. 不能与已有地点重名，这次生成的地点之间也不能重名。",
        `3. category 只能取：${GENERATED_CATEGORY_IDS.join("、")}，并且要和该圈子相称。`,
        "4. 只输出 JSON，不要任何解释：",
        '{"places":[{"district":"business","name":"新光百货","category":"malls"}]}',
    ].filter(Boolean).join("\n");
}

/**
 * 让模型为各圈子补充新地点。
 * 未配置 API、请求失败或输出不可用时返回空数组，由固定名称池兜底。
 */
async function requestGeneratedPlaces(input: {
    groupId: string;
    directory: WorldDirectory;
    needs: Array<{ kind: WorldMapDistrictKind; want: number }>;
    districtNames: Map<WorldMapDistrictKind, string[]>;
    usedNames: Set<string>;
}): Promise<WorldGeneratedPlace[]> {
    const apiConfig = resolveApiConfig();
    if (!apiConfig || input.needs.length === 0) return [];

    const group = loadCharacterWorldGroups().find(item => item.id === input.groupId);
    const prompt = buildGeneratedPlacePrompt({
        worldName: group?.name || "当前世界",
        description: group?.description || "",
        city: group?.city?.trim() || "",
        districtNames: input.districtNames,
        needs: input.needs,
    });

    try {
        const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
            temperature: 0.9,
            max_tokens: 1200,
            label: "世界地图新增地点",
        });
        if (!result.content) return [];

        const parsed = parseJsonWithRepair(result.content, { textFieldKeys: [] });
        const raw = parsed.parsed;
        const list = Array.isArray(raw)
            ? raw
            : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).places)
                ? (raw as Record<string, unknown>).places as unknown[]
                : [];

        const remaining = new Map<WorldMapDistrictKind, number>();
        for (const need of input.needs) remaining.set(need.kind, need.want);
        const seen = new Set(input.usedNames);
        const created: WorldGeneratedPlace[] = [];

        for (const item of list) {
            if (!item || typeof item !== "object") continue;
            const record = item as Record<string, unknown>;
            const districtId = typeof record.district === "string" ? record.district.trim() : "";
            if (!(DISTRICT_ORDER as string[]).includes(districtId)) continue;
            const kind = districtId as WorldMapDistrictKind;
            const left = remaining.get(kind) ?? 0;
            if (left <= 0) continue;

            const name = typeof record.name === "string" ? record.name.trim().slice(0, 20) : "";
            const key = normalizePlaceName(name);
            if (!key || seen.has(key)) continue;
            if (!isValidPlaceName(name)) continue;

            const rawCategory = typeof record.category === "string" ? record.category.trim() : "";
            const category = GENERATED_CATEGORY_IDS.includes(rawCategory)
                ? rawCategory as WorldDirectoryCategoryId
                : REPRESENTATIVE_PLACE[kind].category;

            seen.add(key);
            remaining.set(kind, left - 1);
            created.push({
                id: `gen-${kind}-${key}`,
                name,
                districtId: kind,
                category,
                createdAt: new Date().toISOString(),
            });
        }
        return created;
    } catch {
        return [];
    }
}

/** 用户自建功能圈时，让模型补全简介与详细资料。 */
export async function completeCustomDistrictProfile(
    groupId: string,
    input: { name: string; hint?: string },
): Promise<{ summary?: string; profile?: string; error?: string }> {
    const name = input.name.trim();
    if (!name) return { error: "先填写功能圈名称" };
    const apiConfig = resolveApiConfig();
    if (!apiConfig) return { error: "还没有配置 AI，请先在设置里添加接口" };

    const group = loadCharacterWorldGroups().find(item => item.id === groupId);
    const prompt = [
        "你在为虚拟手机应用「世界动态」的城市地图补充一个用户自建的功能圈。",
        `世界：${group?.name || "当前世界"}`,
        group?.description ? `世界设定：${group.description}` : "世界设定：现代都市日常",
        group?.city?.trim() ? `城市：${group.city.trim()}` : "城市：未指定（按世界观合理设定）",
        `功能圈名称：${name}`,
        input.hint?.trim() ? `用户的补充说明：${input.hint.trim()}` : "用户的补充说明：无",
        "",
        "请按这个世界的风格补全这个功能圈：",
        "1. summary：一句话简介，20 字以内，说清这里是什么地方。",
        "2. profile：详细资料，80–160 字，包含氛围、主要场所、适合什么时候来。",
        "3. 不要编造与世界观冲突的内容，不要出现现实品牌。",
        "4. 只输出 JSON，不要任何解释：",
        '{"summary":"旧厂房改造的文创街区","profile":"……"}',
    ].filter(Boolean).join("\n");

    try {
        const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
            temperature: 0.8,
            max_tokens: 600,
            label: "补充功能圈资料",
        });
        if (!result.content) return { error: result.error || "AI 没有返回内容" };

        const parsed = parseJsonWithRepair(result.content, { textFieldKeys: ["summary", "profile"] });
        const raw = parsed.parsed;
        const record = raw && typeof raw === "object" && !Array.isArray(raw)
            ? raw as Record<string, unknown>
            : {};
        const summary = typeof record.summary === "string" ? record.summary.trim() : "";
        const profile = typeof record.profile === "string" ? record.profile.trim() : "";
        if (!summary && !profile) return { error: "AI 返回的内容无法识别，请重试" };
        return {
            summary: summary || undefined,
            profile: profile || undefined,
        };
    } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
    }
}

export type PlaceDetailCompletion = {
    category?: WorldDirectoryCategoryId;
    detail?: {
        area?: string;
        address?: string;
        hours?: string;
        price?: string;
        note?: string;
    };
    error?: string;
};

/** 用户在地图上新增地点后，让模型补全地址、营业时间、人均等资料。 */
export async function completePlaceDetail(
    groupId: string,
    input: {
        name: string;
        districtName?: string;
        category?: WorldDirectoryCategoryId;
        hint?: string;
    },
): Promise<PlaceDetailCompletion> {
    const name = input.name.trim();
    if (!name) return { error: "先填写地点名" };
    const apiConfig = resolveApiConfig();
    if (!apiConfig) return { error: "还没有配置 AI，请先在设置里添加接口" };

    const group = loadCharacterWorldGroups().find(item => item.id === groupId);
    const prompt = [
        "你在为虚拟手机应用「世界动态」的城市地图补全一个新地点的资料。",
        `世界：${group?.name || "当前世界"}`,
        group?.description ? `世界设定：${group.description}` : "世界设定：现代都市日常",
        group?.city?.trim() ? `城市：${group.city.trim()}` : "城市：未指定（按世界观合理设定）",
        `地点名：${name}`,
        input.districtName ? `所在圈子：${input.districtName}` : "",
        input.category ? `地点分类：${WORLD_DIRECTORY_CATEGORIES.find(meta => meta.id === input.category)?.name ?? input.category}` : "",
        input.hint?.trim() ? `用户补充说明：${input.hint.trim()}` : "用户补充说明：无",
        "",
        "请补全这个地点，内容要符合世界观和所在圈子的氛围：",
        `1. category 只能取：${GENERATED_CATEGORY_IDS.join("、")}，必须与地点相符。`,
        "2. area 写所在方位或片区（如「南门」「学院路一带」），address 写具体位置或门牌描述。",
        "3. hours 写营业或开放时间；price 写人均消费，不收费的写「免费」或留空。",
        "4. note 一句话写招牌或特色，不超过 30 字。",
        "5. 不要出现现实品牌，不要编造与世界观冲突的内容。",
        "6. 只输出 JSON，不要任何解释：",
        '{"category":"dining","area":"南门","address":"学院路 12 号","hours":"11:00-22:00","price":"人均 35 元","note":"招牌牛肉面"}',
    ].filter(Boolean).join("\n");

    try {
        const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
            temperature: 0.8,
            max_tokens: 500,
            label: "补全地点资料",
        });
        if (!result.content) return { error: result.error || "AI 没有返回内容" };

        const parsed = parseJsonWithRepair(result.content, {
            textFieldKeys: ["category", "area", "address", "hours", "price", "note"],
        });
        const raw = parsed.parsed;
        const record = raw && typeof raw === "object" && !Array.isArray(raw)
            ? raw as Record<string, unknown>
            : {};
        const pick = (key: string, max: number) => {
            const value = typeof record[key] === "string" ? (record[key] as string).trim() : "";
            return value ? value.slice(0, max) : undefined;
        };

        const rawCategory = typeof record.category === "string" ? record.category.trim() : "";
        const category = GENERATED_CATEGORY_IDS.includes(rawCategory)
            ? rawCategory as WorldDirectoryCategoryId
            : undefined;
        const detail = {
            area: pick("area", 20),
            address: pick("address", 40),
            hours: pick("hours", 30),
            price: pick("price", 20),
            note: pick("note", 60),
        };
        if (!category && !detail.area && !detail.address && !detail.hours && !detail.price && !detail.note) {
            return { error: "AI 返回的内容无法识别，请重试" };
        }
        return { category, detail };
    } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
    }
}

export type GeneratedPlaceDraft = {
    name: string;
    category: WorldDirectoryCategoryId;
    detail?: {
        area?: string;
        address?: string;
        hours?: string;
        price?: string;
        note?: string;
    };
};

/** 按用户需求一次最多生成的地点数量。 */
const REQUESTED_PLACE_LIMIT = 6;

/** 用户点名的地点名更宽松：只要长度合理、不像叙事句子即可。 */
function isUsableRequestedName(name: string): boolean {
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 14) return false;
    if (NARRATIVE_PATTERN.test(trimmed)) return false;
    return !/^[\d\s]+$/.test(trimmed);
}

/**
 * 按用户的一句话需求生成一批地点（如「生成 3 个小吃摊」）。
 * 返回的名称、分类与细节直接用于落位到地图上。
 */
export async function generatePlacesFromRequest(
    groupId: string,
    input: {
        districtName?: string;
        request: string;
        existingNames?: string[];
    },
): Promise<{ places?: GeneratedPlaceDraft[]; error?: string }> {
    const request = input.request.trim();
    if (!request) return { error: "先写一句需求，例如「生成 3 个小吃摊」" };
    const apiConfig = resolveApiConfig();
    if (!apiConfig) return { error: "还没有配置 AI，请先在设置里添加接口" };

    const group = loadCharacterWorldGroups().find(item => item.id === groupId);
    const existing = (input.existingNames ?? [])
        .map(name => name.trim())
        .filter(Boolean)
        .slice(0, 20);
    const prompt = [
        "你在为虚拟手机应用「世界动态」的城市地图补充地点。用户会提出需求，你按要求生成一批地点。",
        `世界：${group?.name || "当前世界"}`,
        group?.description ? `世界设定：${group.description}` : "世界设定：现代都市日常",
        group?.city?.trim() ? `城市：${group.city.trim()}` : "城市：未指定（按世界观合理设定）",
        input.districtName ? `所在圈子：${input.districtName}` : "",
        existing.length > 0 ? `已有地点（不要重名）：${existing.join("、")}` : "已有地点：暂无",
        `用户需求：${request}`,
        "",
        "要求：",
        `1. 按需求生成 1–${REQUESTED_PLACE_LIMIT} 个地点，名称 2–12 字，要像真实存在的店或场所，不要抽象词、不要编号。`,
        `2. category 只能取：${GENERATED_CATEGORY_IDS.join("、")}，必须与地点相符。`,
        "3. 每个地点补全 area（片区）、address（位置/门牌）、hours（营业时间）、price（人均，不收费写「免费」）、note（一句话特色）。",
        "4. 不要与已有地点重名，这次生成之间也不能重名；不要出现现实品牌，不要与世界观冲突。",
        "5. 只输出 JSON，不要任何解释：",
        '{"places":[{"name":"西门口烤冷面","category":"dining","area":"南门","address":"学院路夜市 3 号","hours":"17:00-01:00","price":"人均 15 元","note":"加双蛋的烤冷面"}]}',
    ].filter(Boolean).join("\n");

    try {
        const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
            temperature: 0.9,
            max_tokens: 1200,
            label: "按需求生成地点",
        });
        if (!result.content) return { error: result.error || "AI 没有返回内容" };

        const parsed = parseJsonWithRepair(result.content, {
            textFieldKeys: ["name", "category", "area", "address", "hours", "price", "note"],
        });
        const raw = parsed.parsed;
        const list = Array.isArray(raw)
            ? raw
            : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).places)
                ? (raw as Record<string, unknown>).places as unknown[]
                : [];

        const seen = new Set(existing.map(item => normalizePlaceName(item)));
        const places: GeneratedPlaceDraft[] = [];
        for (const item of list) {
            if (places.length >= REQUESTED_PLACE_LIMIT) break;
            if (!item || typeof item !== "object") continue;
            const record = item as Record<string, unknown>;
            const name = typeof record.name === "string" ? record.name.trim().slice(0, 20) : "";
            if (!isUsableRequestedName(name)) continue;
            const key = normalizePlaceName(name);
            if (!key || seen.has(key)) continue;

            const rawCategory = typeof record.category === "string" ? record.category.trim() : "";
            const category = GENERATED_CATEGORY_IDS.includes(rawCategory)
                ? rawCategory as WorldDirectoryCategoryId
                : "venues";
            const pick = (field: string, max: number) => {
                const value = typeof record[field] === "string" ? (record[field] as string).trim() : "";
                return value ? value.slice(0, max) : undefined;
            };

            seen.add(key);
            places.push({
                name,
                category,
                detail: {
                    area: pick("area", 20),
                    address: pick("address", 40),
                    hours: pick("hours", 30),
                    price: pick("price", 20),
                    note: pick("note", 60),
                },
            });
        }
        if (places.length === 0) return { error: "AI 没有生成可用的地点，换个说法重试" };
        return { places };
    } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
    }
}

/** 载入或重建某个世界组的地图。 */
export async function ensureWorldMap(
    groupId: string,
    state: WorldState,
    options?: { rebuildPlaces?: boolean; skipPlaces?: boolean },
): Promise<WorldMapState> {
    const current = loadWorldMap(groupId);
    // 记下进入时的版本，期间用户清空/增删过就放弃这次重建，避免把新状态覆盖掉。
    const loadedAt = current.updatedAt;
    // 用户清空过地点、或调用方要求只建圈子时，不按目录生成地点。
    const keepCleared = (Boolean(current.clearedAt) || Boolean(options?.skipPlaces)) && !options?.rebuildPlaces;

    // 每次同步给各区域补充 1–2 个没出现过的新地点，让世界缓慢生长。
    // 名称优先由模型按世界设定生成，模型不可用时回退固定名称池。
    const tombstoneNames = new Set(current.tombstones.map(item => item.normalizedName));
    const generatedPlaces: WorldGeneratedPlace[] = current.generatedPlaces
        .filter(item => !tombstoneNames.has(normalizePlaceName(item.name)));
    const usedNames = new Set<string>(tombstoneNames);
    for (const place of current.places) usedNames.add(normalizePlaceName(place.name));
    for (const meta of WORLD_DIRECTORY_CATEGORIES) {
        for (const entry of state.directory[meta.id]?.entries ?? []) {
            usedNames.add(normalizePlaceName(entry.name));
        }
    }

    // 距离上次补充太近时跳过，避免频繁请求模型。
    const latestGeneratedAt = generatedPlaces.reduce((latest, item) => {
        const time = new Date(item.createdAt).getTime();
        return Number.isFinite(time) ? Math.max(latest, time) : latest;
    }, 0);
    const canGrow = !keepCleared && (generatedPlaces.length === 0
        || Date.now() - latestGeneratedAt >= GENERATED_PLACE_INTERVAL_MS);

    const needs: Array<{ kind: WorldMapDistrictKind; want: number }> = [];
    if (canGrow) {
        for (const kind of DISTRICT_ORDER) {
            const owned = generatedPlaces.filter(item => item.districtId === kind).length;
            const remaining = DISTRICT_GROWTH_CAP[kind] - owned;
            if (remaining <= 0) continue;
            needs.push({ kind, want: kind === "campus" ? Math.min(2, remaining) : 1 });
        }
    }

    if (needs.length > 0) {
        const grown = await requestGeneratedPlaces({
            groupId,
            directory: state.directory,
            needs,
            districtNames: collectDistrictNames({
                directory: state.directory,
                places: current.places,
                generatedPlaces,
            }),
            usedNames,
        });
        const producedByKind = new Map<WorldMapDistrictKind, number>();
        for (const item of grown) {
            usedNames.add(normalizePlaceName(item.name));
            generatedPlaces.push(item);
            const kind = districtKindOf(item.districtId);
            producedByKind.set(kind, (producedByKind.get(kind) ?? 0) + 1);
        }

        // 模型没给满的缺口用固定名称池补齐。
        for (const need of needs) {
            let left = need.want - (producedByKind.get(need.kind) ?? 0);
            if (left <= 0) continue;
            for (const rawName of FRESH_PLACE_POOL[need.kind]) {
                if (left <= 0) break;
                const key = normalizePlaceName(rawName);
                if (!key || usedNames.has(key)) continue;
                usedNames.add(key);
                generatedPlaces.push({
                    id: `gen-${need.kind}-${key}`,
                    name: rawName,
                    districtId: need.kind,
                    category: REPRESENTATIVE_PLACE[need.kind].category,
                    createdAt: new Date().toISOString(),
                });
                left -= 1;
            }
        }
    }

    const built = buildWorldMapFromDirectory({
        groupId,
        directory: state.directory,
        existing: current.places,
        tombstones: current.tombstones,
        generatedPlaces,
        customDistricts: current.customDistricts,
        skipPlaces: keepCleared,
    });

    // 用户手动编辑过的地点始终保留，优先于重新生成的结果。
    const mergedPlaces = [...built.places];
    for (const userPlace of current.userPlaces) {
        const key = normalizePlaceName(userPlace.name);
        const exists = mergedPlaces.some(place =>
            place.id === userPlace.id || normalizePlaceName(place.name) === key);
        if (!exists) mergedPlaces.push(userPlace);
    }

    const next: WorldMapState = {
        ...current,
        groupId,
        schemaVersion: 1,
        anchors: built.anchors,
        streets: built.streets,
        districts: built.districts,
        places: mergedPlaces,
        generatedPlaces,
        // 手动重建时解除「已清空」状态，之后可以继续正常生成。
        clearedAt: options?.rebuildPlaces ? undefined : current.clearedAt,
        updatedAt: new Date().toISOString(),
    };

    // 异步过程中用户清空或增删过地点时，直接返回最新数据，不覆盖。
    const latest = loadWorldMap(groupId);
    if (latest.updatedAt !== loadedAt) return latest;

    saveWorldMap(next);
    return next;
}
