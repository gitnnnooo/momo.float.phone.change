// lib/world-map-types.ts
// 生活圈地图：以锚点为中心的街区网格，地点挂在街道上。
// 数据按「世界组」隔离，与世界动态共享同一套 worldGroupId。

import type { CityGuideSceneId } from "./city-guide-storage";
import type { WorldDirectoryCategoryId, WorldDirectoryRing } from "./world-state-types";

export type WorldMapPoint = { x: number; y: number };

export type WorldMapDistrictKind =
    | "campus"
    | "business"
    | "sports"
    | "station"
    | "airport"
    | "office"
    | "amusement"
    | "scenic"
    | "nightlife"
    | "hospital"
    | "other";

/** 圈子中文名，城市地图与目录标签共用。 */
export const WORLD_DISTRICT_LABELS: Record<WorldMapDistrictKind, string> = {
    campus: "大学城",
    business: "商圈",
    sports: "文体区",
    station: "火车站",
    airport: "机场",
    office: "办公区",
    amusement: "游乐园",
    scenic: "景区",
    nightlife: "夜市",
    hospital: "医院",
    other: "其他",
};

/** 城市级圈子：大学城、商圈、交通枢纽等。点开后进入该圈子自己的街区。 */
export type WorldMapDistrict = {
    id: string;
    name: string;
    kind: WorldMapDistrictKind;
    /** 城市示意图上的位置（格） */
    grid: WorldMapPoint;
    summary?: string;
    /** 从大学城出发的大致耗时（分钟），校园本身为 0 */
    travelMinutes?: number;
    /** 该圈子独立的锚点与街区路网 */
    anchors: WorldMapAnchor[];
    streets: WorldStreet[];
    /** 用户在地图上自建的圈子 */
    custom?: boolean;
};

/**
 * 用户自建的功能圈。
 * 系统圈子由目录推导，每次同步重建；自建圈由这里持久保留，同步时原样并入。
 */
export type WorldMapCustomDistrict = {
    id: string;
    name: string;
    kind: WorldMapDistrictKind;
    /** 城市示意图上的位置（格） */
    grid: WorldMapPoint;
    /** 一句话简介 */
    summary?: string;
    /** AI 补全或用户填写的详细资料 */
    profile?: string;
    createdAt: string;
};

/** 锚点：生活圈的圆心，一般是家与学校。 */
export type WorldMapAnchor = {
    id: string;
    kind: "home" | "school" | "work" | "other";
    name: string;
    /** 网格坐标，单位为格 */
    grid: WorldMapPoint;
    characterId?: string;
    locked?: boolean;
};

export type WorldStreet = {
    id: string;
    name: string;
    orientation: "horizontal" | "vertical";
    level: "main" | "branch";
    from: WorldMapPoint;
    to: WorldMapPoint;
    nameLocked?: boolean;
};

/** 用户覆盖过的字段，系统刷新一律跳过。 */
export type WorldPlaceOverrides = {
    name?: string;
    category?: WorldDirectoryCategoryId;
    streetId?: string;
    offset?: number;
    side?: 0 | 1;
    note?: string;
};

export type WorldMapPlace = {
    id: string;
    /** 系统名称；展示时优先 overrides.name */
    name: string;
    category: WorldDirectoryCategoryId;
    /** 所属城市圈子；缺省视为大学城 */
    districtId?: string;
    streetId: string;
    /** 沿街位置 0-1 */
    offset: number;
    side: 0 | 1;
    anchorId: string;
    /** 步行分钟数，由路网推导 */
    walkMinutes: number;
    ring: WorldDirectoryRing;
    /** 系统按设定生成，或用户手动添加 */
    source: "system" | "user";
    overrides?: WorldPlaceOverrides;
    aliases?: string[];
    familiarity: number;
    firstSeenAt: string;
    lastSeenAt?: string;
    locked?: boolean;
    /** 目录条目里可直接展示的补充信息 */
    detail?: {
        area?: string;
        address?: string;
        hours?: string;
        price?: string;
        note?: string;
    };
    /** 从城市指南收进地图的地点：记录来源，便于回链与去重。 */
    guideRef?: {
        city: string;
        rankingId: string;
        spotId: string;
        sceneId?: CityGuideSceneId;
        /** 是否由「收进地图」新建：撤销时新建的删掉，原有的只去掉收藏 */
        created?: boolean;
    };
    /** 用户主动收藏（只有收藏/常去/想去的地点在指南里标记为已上图）。 */
    favorite?: boolean;
    /** 到访状态：想去 / 去过 / 常去。 */
    visitStatus?: "wanted" | "visited" | "regular";
};

/** 记忆里出现、但还没落位的地点。 */
export type WorldPendingPlace = {
    id: string;
    name: string;
    evidence: string;
    sourceCharacterId?: string;
    mentionedAt: string;
};

/** 用户删除过的地点，阻止重新生成时复活。 */
export type WorldPlaceTombstone = {
    id: string;
    normalizedName: string;
    deletedAt: string;
};

/** 系统按区域补充的新地点，用于让世界持续生长。 */
export type WorldGeneratedPlace = {
    id: string;
    name: string;
    districtId: string;
    category: WorldDirectoryCategoryId;
    createdAt: string;
};

export type WorldMapState = {
    groupId: string;
    schemaVersion: 1;
    anchors: WorldMapAnchor[];
    streets: WorldStreet[];
    /** 城市级圈子 */
    districts: WorldMapDistrict[];
    /** 用户自建的功能圈，同步时保留 */
    customDistricts: WorldMapCustomDistrict[];
    places: WorldMapPlace[];
    /** 更新时按区域补充的新地点 */
    generatedPlaces: WorldGeneratedPlace[];
    /** 用户手动新增或编辑过的地点，同步时始终保留 */
    userPlaces: WorldMapPlace[];
    pendingPlaces: WorldPendingPlace[];
    tombstones: WorldPlaceTombstone[];
    /** 用户手动清空过地点的时间；有值时不会自动按目录重新生成 */
    clearedAt?: string;
    /** 出厂初始地点已铺过的时间；铺过之后即使被逐个删空也不再补回 */
    seededAt?: string;
    /** 已配置过基础设施的圈子：districtId -> 配置时间；配过后不再重复配置 */
    basicConfiguredAt?: Record<string, string>;
    updatedAt: string;
};

export function worldPlaceName(place: WorldMapPlace): string {
    return place.overrides?.name?.trim() || place.name;
}

export function worldPlaceCategory(place: WorldMapPlace): WorldDirectoryCategoryId {
    return place.overrides?.category ?? place.category;
}

/** 名称归一化：去空格、标点与常见后缀，用于去重与墓碑匹配。 */
export function normalizePlaceName(name: string): string {
    return name
        .toLowerCase()
        .replace(/[\s·・\-\u2014\u3000]/g, "")
        .replace(/[（(].*?[)）]/g, "")
        .replace(/[，,。.、!！?？"'“”‘’]/g, "")
        .trim();
}
