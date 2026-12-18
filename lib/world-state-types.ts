// lib/world-state-types.ts
// 世界状态（世界动态）：时间、天气、每周活动、生活细节。
// 数据按「世界组」隔离，同世界角色共享；持久化见 world-state-storage.ts。

export type WorldTimeMode = "real" | "virtual";

export type WorldWeatherKind =
    | "clear"
    | "cloudy"
    | "overcast"
    | "rain"
    | "thunder"
    | "snow"
    | "fog"
    | "wind"
    | "haze";

export type WorldWeatherSource = "real" | "generated" | "manual";

/** 某一天的逐小时天气；真实天气由接口返回，其它来源按日内曲线推导。 */
export type WorldWeatherHour = {
    /** 0-23 点 */
    hour: number;
    temp: number;
    /** 该小时的天气类型（只有真实天气才有） */
    kind?: WorldWeatherKind;
};

export type WorldWeather = {
    /** 世界日期 YYYY-MM-DD */
    date: string;
    kind: WorldWeatherKind;
    /** 简短描述，如「小雨」「晴转多云」 */
    text: string;
    tempLow: number;
    tempHigh: number;
    source: WorldWeatherSource;
    /** 实际定位到的地名（真实天气） */
    place?: string;
    /** 体感补充，例如「风大，体感偏冷」 */
    feel?: string;
    /** 逐小时温度，最多 24 条 */
    hourly?: WorldWeatherHour[];
    fetchedAt: string;
};

export type WorldWeeklyEvent = {
    id: string;
    title: string;
    /** 世界日期 YYYY-MM-DD；留空表示本周内不固定 */
    date?: string;
    /** 如 19:30 */
    time?: string;
    place?: string;
    note?: string;
};

export type WorldShopState = {
    name: string;
    /** 营业状态，如「正常营业」「今日休息」「午后打烊」 */
    status: string;
    note?: string;
};

export type WorldWeeklyState = {
    /** 世界周起始日 YYYY-MM-DD（周一） */
    weekStart: string;
    events: WorldWeeklyEvent[];
    shops: WorldShopState[];
    /** 城市/街区里细微但可感知的变化 */
    microChanges: string[];
    generatedAt: string;
    /** 节流：此时刻之前不重复生成 */
    expiresAt: string;
    /** 生成时使用的世界时刻，便于判断是否过期 */
    clockAtGeneration: string;
    source: "llm" | "fallback";
};

export type WorldLifeDetail = {
    label: string;
    value: string;
};

/** 世界分类目录：给世界动态提供客观事实的 8 个分类。 */
export type WorldDirectoryCategoryId =
    | "shops"
    | "dining"
    | "malls"
    | "transit"
    | "services"
    | "venues"
    | "housing"
    | "campus"
    | "districts"
    | "rules";

export type WorldDirectoryRing = "nearby" | "usual" | "city";

export type WorldDirectoryEntry = {
    id: string;
    name: string;
    /** 所在区域/街区 */
    area?: string;
    address?: string;
    /** 营业时间 */
    hours?: string;
    /** 价格带或人均 */
    price?: string;
    /** 此刻/本周状态 */
    status?: string;
    tags?: string[];
    note?: string;
    /** 生活圈层：nearby 日常步行圈，usual 常去，city 城市级/需专门前往 */
    ring?: WorldDirectoryRing;
    /** 置顶为常用，优先进入聊天简报 */
    pinned?: boolean;
};

export type WorldDirectoryCategory = {
    categoryId: WorldDirectoryCategoryId;
    /** 一句话「此刻摘要」，用于注入简报 */
    summary: string;
    entries: WorldDirectoryEntry[];
    generatedAt: string;
    expiresAt: string;
    clockAtGeneration: string;
    source: "llm" | "fallback" | "manual";
};

export type WorldDirectory = Partial<Record<WorldDirectoryCategoryId, WorldDirectoryCategory>>;

export type WorldState = {
    groupId: string;
    /** 总开关：关闭后不再注入世界动态简报 */
    enabled: boolean;
    /** 时间模式：跟随「真实时间感知」开关 */
    timeMode: WorldTimeMode;
    /** 虚拟时钟冻结时刻（ISO）。真实模式下为 null。 */
    virtualNow: string | null;
    /** 首次切到虚拟模式时需要用户手动填写时间 */
    needsVirtualTimeInput: boolean;
    /** 现实天气取数城市；留空时跟随角色所在城市（世界组的 city）。 */
    weatherCity: string;
    /** 按世界日期缓存的天气（非手动） */
    weather: Record<string, WorldWeather>;
    /** 手动覆盖的天气，按世界日期；优先于 weather */
    manualWeather: Record<string, WorldWeather>;
    weekly: WorldWeeklyState | null;
    lifeDetails: WorldLifeDetail[];
    /** 分类目录（商店/餐饮/交通等），按世界组共享 */
    directory: WorldDirectory;
    updatedAt: string;
};

export const WORLD_WEATHER_KIND_LABELS: Record<WorldWeatherKind, string> = {
    clear: "晴",
    cloudy: "多云",
    overcast: "阴",
    rain: "雨",
    thunder: "雷雨",
    snow: "雪",
    fog: "雾",
    wind: "大风",
    haze: "霾",
};
