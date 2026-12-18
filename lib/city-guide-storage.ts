import { kvGet, kvSet, registerKvMigration } from "./kv-db";

const CITY_GUIDE_KEY = "ai_phone_city_guides_v1";

registerKvMigration(CITY_GUIDE_KEY);

// ── 第一层：生活场景 ──────────────────────────────────────

export type CityGuideSceneId =
    | "dining"
    | "shopping"
    | "leisure"
    | "culture"
    | "sports"
    | "nature"
    | "social"
    | "solo"
    | "work"
    | "night"
    | "living"
    | "explore"
    | "petFamily"
    | "publicService";

export type CityGuideScene = {
    id: CityGuideSceneId;
    label: string;
    hint: string;
};

export const CITY_GUIDE_SCENES: CityGuideScene[] = [
    { id: "dining", label: "餐饮与食材", hint: "早餐、夜宵、咖啡、菜市场、做饭" },
    { id: "shopping", label: "购物与礼物", hint: "日用品、服饰、花店、手作、礼物" },
    { id: "leisure", label: "休闲娱乐", hint: "电影、演出、桌游、KTV、密室、游乐园、主题乐园" },
    { id: "culture", label: "文化与学习", hint: "图书馆、博物馆、书店、展览" },
    { id: "sports", label: "运动与健康", hint: "健身、球类、游泳、按摩、药房" },
    { id: "nature", label: "自然与户外", hint: "公园、植物园、露营、看花、散步" },
    { id: "social", label: "社交与关系", hint: "约会、聚会、见家长、道歉和好" },
    { id: "solo", label: "独处与疗愈", hint: "放空、失眠、压力大、想哭时去哪" },
    { id: "work", label: "工作与学业", hint: "自习、办公、打印、面试、兼职" },
    { id: "night", label: "夜间与季节", hint: "夜景、夜市、夜跑、节日、换季" },
    { id: "living", label: "居住与社区", hint: "租房、家居、维修、洗衣、快递" },
    { id: "explore", label: "出行与探索", hint: "步行路线、公交周边、老街、小众去处" },
    { id: "petFamily", label: "宠物与亲子", hint: "宠物店、宠物公园、亲子、照护" },
    { id: "publicService", label: "公共服务", hint: "政务、银行、医院、派出所、失物招领" },
];

export const CITY_GUIDE_SCENE_GROUPS: Array<{ label: string; sceneIds: CityGuideSceneId[] }> = [
    { label: "日常", sceneIds: ["dining", "shopping", "living", "publicService"] },
    { label: "玩乐", sceneIds: ["leisure", "culture", "nature", "night"] },
    { label: "身心", sceneIds: ["sports", "solo"] },
    { label: "关系", sceneIds: ["social", "petFamily"] },
    { label: "成长", sceneIds: ["work", "explore"] },
];

export function getCityGuideScene(sceneId: CityGuideSceneId): CityGuideScene | null {
    return CITY_GUIDE_SCENES.find(item => item.id === sceneId) ?? null;
}

// ── 第二层：情境榜 ────────────────────────────────────────

export type CityGuideRanking = {
    id: string;
    sceneId: CityGuideSceneId;
    title: string;
    subtitle: string;
    tags: string[];
};

// ── 第三层：地点 ─────────────────────────────────────────

export type CityGuideConfidence = "reputed" | "promoted" | "suspicious";

export type CityGuideSpotTags = {
    /** 关系阶段：独处 / 朋友 / 暧昧 / 恋爱 / 见家长 / 道歉 / 纪念日 */
    relation: string[];
    /** 情绪动机：放松 / 逃离 / 仪式感 / 被陪伴 / 好奇心 */
    mood: string[];
    people: string;
    budget: string;
    duration: string;
    weather: string[];
    indoor: string;
    distance: string;
    personality: string[];
    energy: string;
    season: string[];
    reservation: string;
};

export type CityGuideSpot = {
    id: string;
    rankingId: string;
    name: string;
    rating: number;
    priceLabel: string;
    areaLabel: string;
    reason: string;
    confidence: CityGuideConfidence;
    tags: CityGuideSpotTags;
    /** 剧情钩子：在这里可能发生什么 */
    hook: string;
    /** 对话开场：角色可以自然说出口的一句话 */
    opener: string;
};

// ── 地点详情：测评报告与评论 ──────────────────────────────

export type CityGuideReview = {
    summary: string;
    pros: string[];
    cons: string[];
    bestFor: string[];
    report: string;
    recommendCount: number;
    notRecommendCount: number;
};

export type CityGuideCommentStance = "positive" | "negative" | "neutral" | "suspicious";

export type CityGuideComment = {
    id: string;
    author: string;
    rating?: number;
    text: string;
    timeLabel: string;
    likes: number;
    stance: CityGuideCommentStance;
};

export type CityGuideSpotDetail = {
    review: CityGuideReview;
    comments: CityGuideComment[];
    generatedAt: string;
};

// ── 路线攻略 ─────────────────────────────────────────────

export type CityGuidePlanKind =
    | "outing"
    | "date"
    | "gift"
    | "family"
    | "friends"
    | "solo"
    | "rainy"
    | "foodie";

export const CITY_GUIDE_PLAN_KINDS: Array<{ id: CityGuidePlanKind; label: string; hint: string }> = [
    { id: "outing", label: "出游", hint: "节假日、周末的一日游路线" },
    { id: "date", label: "约会", hint: "节日或纪念日的约会安排" },
    { id: "gift", label: "送礼", hint: "按预算和对象挑礼物" },
    { id: "family", label: "陪长辈", hint: "带爸妈、长辈的轻松路线" },
    { id: "friends", label: "聚会", hint: "朋友来玩怎么安排" },
    { id: "solo", label: "一个人", hint: "独处放空的路线" },
    { id: "rainy", label: "雨天", hint: "下雨天的室内备选" },
    { id: "foodie", label: "吃一天", hint: "从早吃到晚的本地路线" },
];

export function getCityGuidePlanKindLabel(kind: CityGuidePlanKind): string {
    return CITY_GUIDE_PLAN_KINDS.find(item => item.id === kind)?.label ?? kind;
}

export type CityGuidePlanCard = {
    id: string;
    kind: CityGuidePlanKind;
    title: string;
    subtitle: string;
    durationLabel: string;
    budgetLabel: string;
    summary: string;
    tags: string[];
};

export type CityGuidePlanStop = {
    timeLabel: string;
    title: string;
    place: string;
    description: string;
    tip: string;
    costLabel: string;
};

export type CityGuideGiftItem = {
    name: string;
    priceLabel: string;
    why: string;
    where: string;
};

export type CityGuideGiftTier = {
    budgetLabel: string;
    items: CityGuideGiftItem[];
};

export type CityGuidePlanAlternative = {
    title: string;
    description: string;
};

export type CityGuidePlanDetail = {
    intro: string;
    stops: CityGuidePlanStop[];
    giftTiers: CityGuideGiftTier[];
    tips: string[];
    alternatives: CityGuidePlanAlternative[];
    generatedAt: string;
};

// ── 限时事件 ─────────────────────────────────────────────

export type CityGuideEventKind =
    | "market"
    | "exhibition"
    | "performance"
    | "competition"
    | "recruitment"
    | "volunteer"
    | "community"
    | "weather"
    | "other";

export const CITY_GUIDE_EVENT_KINDS: Array<{ id: CityGuideEventKind; label: string }> = [
    { id: "market", label: "市集" },
    { id: "exhibition", label: "展览" },
    { id: "performance", label: "演出" },
    { id: "competition", label: "比赛" },
    { id: "recruitment", label: "招募" },
    { id: "volunteer", label: "志愿" },
    { id: "community", label: "社区" },
    { id: "weather", label: "天气" },
    { id: "other", label: "其他" },
];

export function getCityGuideEventKindLabel(kind: CityGuideEventKind): string {
    return CITY_GUIDE_EVENT_KINDS.find(item => item.id === kind)?.label ?? kind;
}

export type CityGuideEvent = {
    id: string;
    kind: CityGuideEventKind;
    title: string;
    subtitle: string;
    dateLabel: string;
    timeLabel: string;
    place: string;
    areaLabel: string;
    priceLabel: string;
    reason: string;
    hook: string;
    opener: string;
    urgency: "today" | "weekend" | "limited";
    tags: string[];
};

export type CityGuideEventBoard = {
    city: string;
    generatedAt: string;
    expiresAt: string;
    periodLabel: string;
    events: CityGuideEvent[];
};

// ── 存储 ────────────────────────────────────────────────

export type CityGuideStore = {
    version: 1;
    cities: Record<string, {
        rankings?: Record<string, CityGuideRanking[]>;
        spots?: Record<string, CityGuideSpot[]>;
        spotDetails?: Record<string, CityGuideSpotDetail>;
        plans?: CityGuidePlanCard[];
        planDetails?: Record<string, CityGuidePlanDetail>;
        events?: CityGuideEventBoard;
    }>;
};

export function normalizeCityKey(city: string): string {
    return city.trim();
}

function emptyStore(): CityGuideStore {
    return { version: 1, cities: {} };
}

function loadStore(): CityGuideStore {
    if (typeof window === "undefined") return emptyStore();
    const raw = kvGet(CITY_GUIDE_KEY);
    if (!raw) return emptyStore();
    try {
        const parsed = JSON.parse(raw) as CityGuideStore;
        if (!parsed || typeof parsed !== "object" || !parsed.cities || typeof parsed.cities !== "object") {
            return emptyStore();
        }
        return { version: 1, cities: parsed.cities };
    } catch {
        return emptyStore();
    }
}

function saveStore(store: CityGuideStore): void {
    if (typeof window === "undefined") return;
    kvSet(CITY_GUIDE_KEY, JSON.stringify(store));
}

export function loadCityGuideRankings(city: string, sceneId: CityGuideSceneId): CityGuideRanking[] | null {
    const key = normalizeCityKey(city);
    if (!key) return null;
    return loadStore().cities[key]?.rankings?.[sceneId] ?? null;
}

export function saveCityGuideRankings(city: string, sceneId: CityGuideSceneId, rankings: CityGuideRanking[]): void {
    const key = normalizeCityKey(city);
    if (!key) return;
    const store = loadStore();
    const cityData = store.cities[key] ?? {};
    store.cities[key] = {
        ...cityData,
        rankings: { ...(cityData.rankings ?? {}), [sceneId]: rankings },
    };
    saveStore(store);
}

export function loadCityGuideSpots(city: string, rankingId: string): CityGuideSpot[] | null {
    const key = normalizeCityKey(city);
    if (!key || !rankingId) return null;
    return loadStore().cities[key]?.spots?.[rankingId] ?? null;
}

/** 当前城市所有已生成的地点（跨情境榜），供世界书组装。 */
export function loadAllCityGuideSpots(city: string): CityGuideSpot[] {
    const key = normalizeCityKey(city);
    if (!key) return [];
    const spots = loadStore().cities[key]?.spots ?? {};
    return Object.values(spots).flat();
}

export function saveCityGuideSpots(city: string, rankingId: string, spots: CityGuideSpot[]): void {
    const key = normalizeCityKey(city);
    if (!key || !rankingId) return;
    const store = loadStore();
    const cityData = store.cities[key] ?? {};
    store.cities[key] = {
        ...cityData,
        spots: { ...(cityData.spots ?? {}), [rankingId]: spots },
    };
    saveStore(store);
}

/** 清掉一个场景的情境榜，以及这些榜下的地点和测评缓存。 */
export function clearCityGuideScene(city: string, sceneId: CityGuideSceneId): void {
    const key = normalizeCityKey(city);
    if (!key) return;
    const store = loadStore();
    const cityData = store.cities[key];
    if (!cityData) return;
    const rankingIds = new Set((cityData.rankings?.[sceneId] ?? []).map(item => item.id));
    const spots = { ...(cityData.spots ?? {}) };
    const spotDetails = { ...(cityData.spotDetails ?? {}) };
    for (const rankingId of rankingIds) {
        for (const spot of spots[rankingId] ?? []) delete spotDetails[spot.id];
        delete spots[rankingId];
    }
    const rankings = { ...(cityData.rankings ?? {}) };
    delete rankings[sceneId];
    store.cities[key] = { ...cityData, rankings, spots, spotDetails };
    saveStore(store);
}

/** 清掉一个情境榜下的地点和测评缓存。 */
export function clearCityGuideRankingSpots(city: string, rankingId: string): void {
    const key = normalizeCityKey(city);
    if (!key || !rankingId) return;
    const store = loadStore();
    const cityData = store.cities[key];
    if (!cityData) return;
    const spotDetails = { ...(cityData.spotDetails ?? {}) };
    for (const spot of cityData.spots?.[rankingId] ?? []) delete spotDetails[spot.id];
    const spots = { ...(cityData.spots ?? {}) };
    delete spots[rankingId];
    store.cities[key] = { ...cityData, spots, spotDetails };
    saveStore(store);
}

/** 清掉路线攻略及其详情缓存。 */
export function clearCityGuidePlans(city: string): void {
    const key = normalizeCityKey(city);
    if (!key) return;
    const store = loadStore();
    const cityData = store.cities[key];
    if (!cityData) return;
    const next = { ...cityData };
    delete next.plans;
    delete next.planDetails;
    store.cities[key] = next;
    saveStore(store);
}

function normalizeSpotName(value: string): string {
    return value.replace(/\s+/g, "").replace(/[（(].*?[)）]/g, "").trim();
}

/** 在本城市的已生成地点里按名称找一条，用于路线攻略跳转。 */
export function findCityGuideSpotByName(
    city: string,
    name: string,
): { spot: CityGuideSpot; sceneId: CityGuideSceneId } | null {
    const key = normalizeCityKey(city);
    const target = normalizeSpotName(name);
    if (!key || !target) return null;
    const cityData = loadStore().cities[key];
    if (!cityData?.spots) return null;
    let fuzzy: CityGuideSpot | null = null;
    for (const list of Object.values(cityData.spots)) {
        for (const spot of list) {
            const spotName = normalizeSpotName(spot.name);
            if (!spotName) continue;
            const sceneId = spot.rankingId.split("_r")[0] as CityGuideSceneId;
            if (!getCityGuideScene(sceneId)) continue;
            if (spotName === target) return { spot, sceneId };
            if (!fuzzy && target.length >= 2 && (spotName.includes(target) || target.includes(spotName))) {
                fuzzy = spot;
            }
        }
    }
    if (!fuzzy) return null;
    return {
        spot: fuzzy,
        sceneId: fuzzy.rankingId.split("_r")[0] as CityGuideSceneId,
    };
}

/** 按 id 反查一份地点：地图回链用，不依赖榜单 id。 */
export function findCityGuideSpotById(
    city: string,
    spotId: string,
): { spot: CityGuideSpot; sceneId: CityGuideSceneId } | null {
    const key = normalizeCityKey(city);
    if (!key || !spotId) return null;
    const cityData = loadStore().cities[key];
    if (!cityData?.spots) return null;
    for (const list of Object.values(cityData.spots)) {
        const spot = list.find(item => item.id === spotId);
        if (!spot) continue;
        const sceneId = spot.rankingId.split("_r")[0] as CityGuideSceneId;
        if (!getCityGuideScene(sceneId)) continue;
        return { spot, sceneId };
    }
    return null;
}

export function loadCityGuideSpotDetail(city: string, spotId: string): CityGuideSpotDetail | null {
    const key = normalizeCityKey(city);
    if (!key || !spotId) return null;
    return loadStore().cities[key]?.spotDetails?.[spotId] ?? null;
}

export function saveCityGuideSpotDetail(city: string, spotId: string, detail: CityGuideSpotDetail): void {
    const key = normalizeCityKey(city);
    if (!key || !spotId) return;
    const store = loadStore();
    const cityData = store.cities[key] ?? {};
    store.cities[key] = {
        ...cityData,
        spotDetails: { ...(cityData.spotDetails ?? {}), [spotId]: detail },
    };
    saveStore(store);
}

export function loadCityGuidePlans(city: string): CityGuidePlanCard[] | null {
    const key = normalizeCityKey(city);
    if (!key) return null;
    return loadStore().cities[key]?.plans ?? null;
}

export function saveCityGuidePlans(city: string, plans: CityGuidePlanCard[]): void {
    const key = normalizeCityKey(city);
    if (!key) return;
    const store = loadStore();
    store.cities[key] = { ...store.cities[key], plans };
    saveStore(store);
}

export function loadCityGuidePlanDetail(city: string, planId: string): CityGuidePlanDetail | null {
    const key = normalizeCityKey(city);
    if (!key || !planId) return null;
    return loadStore().cities[key]?.planDetails?.[planId] ?? null;
}

export function saveCityGuidePlanDetail(city: string, planId: string, detail: CityGuidePlanDetail): void {
    const key = normalizeCityKey(city);
    if (!key || !planId) return;
    const store = loadStore();
    const cityData = store.cities[key] ?? {};
    store.cities[key] = {
        ...cityData,
        planDetails: { ...(cityData.planDetails ?? {}), [planId]: detail },
    };
    saveStore(store);
}

export function loadCityGuideEvents(city: string): CityGuideEventBoard | null {
    const key = normalizeCityKey(city);
    if (!key) return null;
    return loadStore().cities[key]?.events ?? null;
}

export function saveCityGuideEvents(city: string, board: CityGuideEventBoard): void {
    const key = normalizeCityKey(city);
    if (!key) return;
    const store = loadStore();
    store.cities[key] = { ...store.cities[key], events: { ...board, city: key } };
    saveStore(store);
}

export function clearCityGuideEvents(city: string): void {
    const key = normalizeCityKey(city);
    if (!key) return;
    const store = loadStore();
    const cityData = store.cities[key];
    if (!cityData) return;
    const next = { ...cityData };
    delete next.events;
    store.cities[key] = next;
    saveStore(store);
}
