// lib/world-state-weather.ts
// 世界天气：真实城市走 Open-Meteo（免 Key）；架空世界/取数失败时按季节与世界观生成。
// 手动覆盖今天/明天由 App 调用 setManualWorldWeather。

import { loadCharacterWorldGroups } from "./character-world-storage";
import { addWorldDays, formatWorldDateKey, resolveWorldNow, resolveWorldTimeMode } from "./world-state-clock";
import { loadWorldState, saveWorldState } from "./world-state-storage";
import {
    isCityWeatherFresh,
    loadCityWeather,
    normalizeCityKey,
    resolveCityLocalClock,
    saveCityWeather,
    type CityWeatherEntry,
} from "./world-weather-city-store";
import { getCharacterWeatherCity, resolveWorldWeatherCity } from "./weather-resource-store";
import type { WorldState, WorldWeather, WorldWeatherHour, WorldWeatherKind } from "./world-state-types";

const WEATHER_TTL_MS = 30 * 60 * 1000;
const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

type WmoMeta = { kind: WorldWeatherKind; text: string; feel?: string };

const WMO_MAP: Record<number, WmoMeta> = {
    0: { kind: "clear", text: "晴" },
    1: { kind: "clear", text: "大部晴朗" },
    2: { kind: "cloudy", text: "多云" },
    3: { kind: "overcast", text: "阴" },
    45: { kind: "fog", text: "有雾", feel: "能见度较低" },
    48: { kind: "fog", text: "雾凇" },
    51: { kind: "rain", text: "毛毛雨", feel: "湿润微凉" },
    53: { kind: "rain", text: "细雨" },
    55: { kind: "rain", text: "密集小雨" },
    56: { kind: "rain", text: "冻毛毛雨", feel: "路面湿滑" },
    57: { kind: "rain", text: "冻雨", feel: "路面湿滑" },
    61: { kind: "rain", text: "小雨" },
    63: { kind: "rain", text: "中雨" },
    65: { kind: "rain", text: "大雨", feel: "最好带伞" },
    66: { kind: "rain", text: "冻雨", feel: "路面湿滑" },
    67: { kind: "rain", text: "强冻雨", feel: "路面湿滑" },
    71: { kind: "snow", text: "小雪" },
    73: { kind: "snow", text: "中雪" },
    75: { kind: "snow", text: "大雪", feel: "注意保暖" },
    77: { kind: "snow", text: "米雪" },
    80: { kind: "rain", text: "阵雨" },
    81: { kind: "rain", text: "强阵雨" },
    82: { kind: "rain", text: "暴雨", feel: "尽量别在户外久留" },
    85: { kind: "snow", text: "阵雪" },
    86: { kind: "snow", text: "强阵雪" },
    95: { kind: "thunder", text: "雷雨", feel: "打雷时避免空旷处" },
    96: { kind: "thunder", text: "雷雨伴冰雹" },
    99: { kind: "thunder", text: "强雷暴冰雹" },
};

function hashString(value: string): number {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
        hash ^= value.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

/**
 * 没有真实逐小时数据时（生成/手动/旧缓存），按当天最低最高温推导一条日内曲线：
 * 5 点最低、14 点最高，中间线性过渡。保证按小时展示永远有数据。
 */
export function buildHourlyCurve(tempLow: number, tempHigh: number): WorldWeatherHour[] {
    const low = Math.min(tempLow, tempHigh);
    const high = Math.max(tempLow, tempHigh);
    const mid = Math.round((low + high) / 2);
    const anchors: Array<[number, number]> = [
        [0, low + 1],
        [5, low],
        [9, mid],
        [14, high],
        [19, mid - 1],
        [24, low + 1],
    ];
    return Array.from({ length: 24 }, (_, hour) => {
        let from = anchors[0];
        let to = anchors[anchors.length - 1];
        for (let index = 0; index < anchors.length - 1; index += 1) {
            if (hour >= anchors[index][0] && hour <= anchors[index + 1][0]) {
                from = anchors[index];
                to = anchors[index + 1];
                break;
            }
        }
        const span = to[0] - from[0] || 1;
        const ratio = (hour - from[0]) / span;
        return { hour, temp: Math.round(from[1] + (to[1] - from[1]) * ratio) };
    });
}

/** 取某一天的逐小时温度：有真实数据用真实数据，否则按最低最高温推导。 */
export function resolveHourlyWeather(weather: WorldWeather | null | undefined): WorldWeatherHour[] {
    if (!weather) return [];
    if (weather.hourly && weather.hourly.length > 0) {
        return [...weather.hourly].sort((a, b) => a.hour - b.hour);
    }
    return buildHourlyCurve(weather.tempLow, weather.tempHigh);
}

function pickFrom<T>(items: T[], seed: number): T {
    return items[seed % items.length];
}

/** 无城市/架空世界/取数失败时的兜底天气：按季节 + 世界观关键词生成。 */
export function generateFallbackWeather(
    groupId: string,
    worldName: string,
    description: string,
    date: Date,
): WorldWeather {
    const text = `${worldName} ${description}`.toLowerCase();
    const seed = hashString(`${groupId}|${formatWorldDateKey(date)}|${worldName}`);
    const month = date.getMonth();
    const isColdWorld = /雪|冰|寒|极地|冻/.test(text);
    const isHotWorld = /沙漠|热带|炎热|赤道|火山/.test(text);
    const isRainyWorld = /雨林|多雨|潮|海|岛|港/.test(text);
    const isWasteland = /废土|末世|荒芜|灰/.test(text);

    // 北半球季节基准温度
    const seasonal = [4, 6, 12, 18, 23, 27, 30, 29, 25, 19, 12, 6][month];
    let base = seasonal;
    if (isColdWorld) base -= 16;
    if (isHotWorld) base += 10;
    if (isRainyWorld) base += 2;
    base += (seed % 7) - 3;

    const roll = (seed >> 8) % 100;
    let kind: WorldWeatherKind;
    if (isColdWorld) {
        kind = roll < 35 ? "snow" : roll < 70 ? "overcast" : roll < 88 ? "fog" : "wind";
    } else if (isHotWorld) {
        kind = roll < 62 ? "clear" : roll < 82 ? "cloudy" : roll < 92 ? "wind" : "haze";
    } else if (isRainyWorld) {
        kind = roll < 42 ? "rain" : roll < 60 ? "cloudy" : roll < 78 ? "overcast" : roll < 90 ? "clear" : "thunder";
    } else if (isWasteland) {
        kind = roll < 40 ? "haze" : roll < 65 ? "wind" : roll < 82 ? "overcast" : "clear";
    } else {
        kind = roll < 35 ? "clear" : roll < 55 ? "cloudy" : roll < 70 ? "overcast" : roll < 84 ? "rain" : roll < 92 ? "wind" : "fog";
    }

    const textMap: Record<WorldWeatherKind, string> = {
        clear: "晴",
        cloudy: "多云",
        overcast: "阴",
        rain: "小雨",
        thunder: "雷阵雨",
        snow: "小雪",
        fog: "有雾",
        wind: "大风",
        haze: "有霾",
    };
    const shift = kind === "rain" || kind === "thunder" ? -2 : kind === "clear" ? 2 : 0;
    const tempLow = Math.round(base + shift - 3 - (seed % 3));
    const tempHigh = Math.round(base + shift + 4 + (seed % 4));
    const feel = kind === "rain" ? "空气湿凉，出门最好带伞"
        : kind === "snow" ? "地面可能结冰，注意保暖防滑"
            : kind === "wind" ? "风比较大，体感偏冷"
                : kind === "haze" ? "能见度不高，呼吸不太舒服"
                    : kind === "thunder" ? "雷声闷闷的，不适合在户外久留"
                        : undefined;

    return {
        date: formatWorldDateKey(date),
        kind,
        text: textMap[kind],
        tempLow,
        tempHigh,
        source: "generated",
        feel,
        fetchedAt: new Date().toISOString(),
    };
}

type GeocodeResult = { name: string; latitude: number; longitude: number; country?: string; admin1?: string };

async function geocodeCity(city: string): Promise<GeocodeResult | null> {
    const url = `${GEOCODE_URL}?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json() as { results?: Array<Record<string, unknown>> };
    const first = data.results?.[0];
    if (!first) return null;
    const latitude = Number(first.latitude);
    const longitude = Number(first.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    return {
        name: typeof first.name === "string" ? first.name : city,
        latitude,
        longitude,
        country: typeof first.country === "string" ? first.country : undefined,
        admin1: typeof first.admin1 === "string" ? first.admin1 : undefined,
    };
}

type RealWeatherFetchResult = {
    days: WorldWeather[];
    place?: string;
    utcOffsetSeconds?: number;
};

async function fetchRealWeather(city: string): Promise<RealWeatherFetchResult | null> {
    const place = await geocodeCity(city);
    if (!place) return null;
    const url = `${FORECAST_URL}?latitude=${place.latitude}&longitude=${place.longitude}`
        + "&daily=weather_code,temperature_2m_max,temperature_2m_min"
        + "&hourly=temperature_2m,weather_code"
        + "&timezone=auto&forecast_days=8";
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json() as {
        utc_offset_seconds?: number;
        daily?: {
            time?: string[];
            weather_code?: number[];
            temperature_2m_max?: number[];
            temperature_2m_min?: number[];
        };
        hourly?: {
            time?: string[];
            temperature_2m?: number[];
            weather_code?: number[];
        };
    };
    const daily = data.daily;
    if (!daily?.time?.length) return null;
    const placeLabel = [place.name, place.admin1, place.country].filter(Boolean).join(" · ");

    // 逐小时数据按日期分组，挂到对应那天的天气上
    const hoursByDate = new Map<string, WorldWeatherHour[]>();
    const hourlyTimes = data.hourly?.time ?? [];
    hourlyTimes.forEach((time, index) => {
        const [datePart, timePart] = time.split("T");
        const hour = Number(timePart?.slice(0, 2));
        const temp = Number(data.hourly?.temperature_2m?.[index]);
        if (!datePart || !Number.isFinite(hour) || !Number.isFinite(temp)) return;
        const meta = WMO_MAP[Number(data.hourly?.weather_code?.[index])];
        const list = hoursByDate.get(datePart) ?? [];
        list.push({ hour, temp: Math.round(temp), kind: meta?.kind });
        hoursByDate.set(datePart, list);
    });

    const results: WorldWeather[] = [];
    for (let index = 0; index < daily.time.length; index += 1) {
        const date = daily.time[index];
        const code = Number(daily.weather_code?.[index] ?? 3);
        const meta = WMO_MAP[code] ?? { kind: "cloudy" as WorldWeatherKind, text: "多云" };
        const high = Number(daily.temperature_2m_max?.[index]);
        const low = Number(daily.temperature_2m_min?.[index]);
        const hourly = hoursByDate.get(date);
        results.push({
            date,
            kind: meta.kind,
            text: meta.text,
            tempLow: Number.isFinite(low) ? Math.round(low) : 18,
            tempHigh: Number.isFinite(high) ? Math.round(high) : 26,
            source: "real",
            place: placeLabel,
            feel: meta.feel,
            hourly: hourly && hourly.length > 0 ? hourly.sort((a, b) => a.hour - b.hour).slice(0, 24) : undefined,
            fetchedAt: new Date().toISOString(),
        });
    }
    const offset = Number(data.utc_offset_seconds);
    return {
        days: results,
        place: placeLabel,
        utcOffsetSeconds: Number.isFinite(offset) ? offset : undefined,
    };
}

export type RealCitySearchResult = {
    name: string;
    admin1?: string;
    country?: string;
    latitude: number;
    longitude: number;
    /** 展示用完整地名，如「杭州 · 浙江 · 中国」 */
    label: string;
};

/** 搜索真实城市（Open-Meteo 地理编码，免 Key），供资源库天气页手动选择。 */
export async function searchRealCities(query: string, count = 5): Promise<RealCitySearchResult[]> {
    const keyword = query.trim();
    if (!keyword) return [];
    const url = `${GEOCODE_URL}?name=${encodeURIComponent(keyword)}&count=${Math.max(1, Math.min(10, count))}&language=zh&format=json`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`城市搜索失败（${res.status}）`);
    const data = await res.json() as { results?: Array<Record<string, unknown>> };
    const results: RealCitySearchResult[] = [];
    const seen = new Set<string>();
    for (const item of data.results ?? []) {
        const name = typeof item.name === "string" ? item.name.trim() : "";
        const latitude = Number(item.latitude);
        const longitude = Number(item.longitude);
        if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
        const key = normalizeCityKey(name);
        if (seen.has(key)) continue;
        seen.add(key);
        const admin1 = typeof item.admin1 === "string" ? item.admin1 : undefined;
        const country = typeof item.country === "string" ? item.country : undefined;
        results.push({
            name,
            admin1,
            country,
            latitude,
            longitude,
            label: [name, admin1, country].filter(Boolean).join(" · "),
        });
    }
    return results;
}

export type RealCityWeatherRefreshResult = {
    entry: CityWeatherEntry | null;
    /** 是否直接命中未过期的城市缓存 */
    cached: boolean;
    error?: string;
};

function hasFullForecast(entry: CityWeatherEntry | null): boolean {
    if (!entry) return false;
    const { dateKey } = resolveCityLocalClock(entry);
    const [year, month, day] = dateKey.split("-").map(Number);
    if (!year || !month || !day) return false;
    return Array.from({ length: 8 }, (_, index) => {
        const date = new Date(year, month - 1, day + index);
        return Boolean(entry.days[formatWorldDateKey(date)]);
    }).every(Boolean);
}

/**
 * 拉取某个现实城市的天气（资源库天气页用，不受世界时间模式限制）。
 * 缓存 1 小时内且 8 天数据完整时直接复用；拉取失败返回旧缓存与错误信息。
 */
export async function refreshRealCityWeather(
    city: string,
    options?: { force?: boolean },
): Promise<RealCityWeatherRefreshResult> {
    const trimmed = city.trim();
    if (!trimmed) return { entry: null, cached: false, error: "请填写城市名" };
    const cached = loadCityWeather(trimmed);
    if (cached && !options?.force && isCityWeatherFresh(cached) && hasFullForecast(cached)) {
        return { entry: cached, cached: true };
    }
    try {
        const real = await fetchRealWeather(trimmed);
        if (real && real.days.length > 0) {
            const days: Record<string, WorldWeather> = {};
            for (const weather of real.days) days[weather.date] = weather;
            const entry: CityWeatherEntry = {
                city: trimmed,
                place: real.place,
                utcOffsetSeconds: real.utcOffsetSeconds,
                fetchedAt: new Date().toISOString(),
                days,
            };
            saveCityWeather(trimmed, entry);
            broadcastCityWeather(trimmed, days);
            return { entry, cached: false };
        }
        return {
            entry: cached,
            cached: Boolean(cached),
            error: "未找到该城市，或天气接口没有返回结果",
        };
    } catch (err) {
        return {
            entry: cached,
            cached: Boolean(cached),
            error: err instanceof Error ? err.message : String(err),
        };
    }
}

function isFresh(weather: WorldWeather | null | undefined): boolean {
    if (!weather) return false;
    if (weather.source === "manual") return true;
    const fetched = new Date(weather.fetchedAt).getTime();
    if (!Number.isFinite(fetched)) return false;
    return Date.now() - fetched < WEATHER_TTL_MS;
}

/**
 * 把某城市的最新真实天气同步给所有使用同一城市的世界。
 * 手动覆盖（manualWeather）各自独立，不受影响。
 */
function broadcastCityWeather(
    city: string,
    days: Record<string, WorldWeather>,
    sourceGroupId?: string,
): void {
    const cityKey = normalizeCityKey(city);
    if (!cityKey) return;
    for (const group of loadCharacterWorldGroups()) {
        if (group.id === sourceGroupId) continue;
        const target = loadWorldState(group.id);
        const targetCity = resolveWorldWeatherCity(group);
        if (normalizeCityKey(targetCity) !== cityKey) continue;
        saveWorldState({ ...target, weather: { ...target.weather, ...days } });
    }
}

export type WorldWeatherRefreshResult = {
    state: WorldState;
    mode: "real" | "generated";
    error?: string;
};

/**
 * 刷新今天与未来七天的天气（共 8 天）。
 * - force=false 且缓存新鲜时直接返回。
 * - 真实模式下取真实天气，失败回退生成。
 */
export async function refreshWorldWeather(
    groupId: string,
    options?: { force?: boolean },
): Promise<WorldWeatherRefreshResult> {
    const worldGroup = loadCharacterWorldGroups().find(item => item.id === groupId);
    // 同世界角色可能各自绑定了不同的真实城市：先把这些城市的天气缓存刷新一遍
    const mappedCities = Array.from(new Set(
        (worldGroup?.memberIds ?? [])
            .map(characterId => getCharacterWeatherCity(characterId))
            .filter((city): city is string => Boolean(city)),
    ));
    if (mappedCities.length > 0) {
        await Promise.all(mappedCities.map(city => refreshRealCityWeather(city, options).catch(() => null)));
    }

    const state = loadWorldState(groupId);
    const worldNow = resolveWorldNow(state);
    const today = new Date(worldNow.getFullYear(), worldNow.getMonth(), worldNow.getDate());
    const days = Array.from({ length: 8 }, (_, index) => addWorldDays(today, index));
    const dates = days.map(date => formatWorldDateKey(date));

    const cached = dates.map(date => state.weather[date] ?? null);
    if (!options?.force && cached.every(item => isFresh(item))) {
        return { state, mode: state.weather[dates[0]]?.source === "real" ? "real" : "generated" };
    }

    const worldName = worldGroup?.name || "当前世界";
    const description = worldGroup?.description || "";
    // 世界动态不再单独设置天气城市：从资源库「天气」取（角色映射城市 / 收藏城市 / 已缓存城市）
    const weatherCity = resolveWorldWeatherCity(worldGroup);

    const nextWeather = { ...state.weather };
    let mode: "real" | "generated" = "generated";
    let error: string | undefined;

    if (weatherCity && resolveWorldTimeMode() === "real") {
        try {
            // 同城共用一份城市天气：缓存新鲜就直接复用，不再重复请求
            const cached = loadCityWeather(weatherCity);
            const useCache = Boolean(cached)
                && !options?.force
                && isCityWeatherFresh(cached)
                && dates.every(date => Boolean(cached && cached.days[date]));
            const fetched = !useCache || !cached ? await fetchRealWeather(weatherCity) : null;
            const real: RealWeatherFetchResult | null = useCache && cached
                ? {
                    days: dates
                        .map(date => cached.days[date])
                        .filter((item): item is WorldWeather => Boolean(item)),
                    place: cached.place,
                    utcOffsetSeconds: cached.utcOffsetSeconds,
                }
                : fetched;
            if (real && real.days.length > 0) {
                for (const weather of real.days) nextWeather[weather.date] = weather;
                mode = "real";
                if (!useCache) {
                    const cityDays: Record<string, WorldWeather> = {};
                    for (const weather of real.days) cityDays[weather.date] = weather;
                    // 写回城市级数据，并同步给所有使用同一城市的世界
                    saveCityWeather(weatherCity, {
                        city: weatherCity,
                        place: real.place ?? real.days[0].place,
                        utcOffsetSeconds: real.utcOffsetSeconds,
                        fetchedAt: new Date().toISOString(),
                        days: cityDays,
                    });
                    broadcastCityWeather(weatherCity, cityDays, groupId);
                }
            } else {
                error = "地理编码或天气接口没有返回结果";
            }
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        }
    } else if (!weatherCity) {
        error = "还没有可用的天气城市（可在资源库「天气」里添加城市，或为角色绑定真实城市）";
    }

    if (mode !== "real") {
        // 保留未过期的人工/真实数据，其余补生成
        days.forEach((date, index) => {
            const dateKey = dates[index];
            if (options?.force || !isFresh(nextWeather[dateKey]) || nextWeather[dateKey]?.source === "real") {
                nextWeather[dateKey] = generateFallbackWeather(groupId, worldName, description, date);
            }
        });
    }

    const nextState: WorldState = { ...state, weather: nextWeather };
    saveWorldState(nextState);
    return { state: nextState, mode, error };
}

/** 手动覆盖某天天气（今天/明天）。 */
export function setManualWorldWeather(
    groupId: string,
    date: string,
    patch: Partial<Pick<WorldWeather, "kind" | "text" | "tempLow" | "tempHigh" | "feel">>,
): WorldWeather {
    const state = loadWorldState(groupId);
    const existing = state.manualWeather[date] ?? state.weather[date];
    const kind = patch.kind ?? existing?.kind ?? "cloudy";
    const weather: WorldWeather = {
        date,
        kind,
        text: patch.text?.trim() || existing?.text || "",
        tempLow: Number.isFinite(patch.tempLow as number) ? Number(patch.tempLow) : (existing?.tempLow ?? 18),
        tempHigh: Number.isFinite(patch.tempHigh as number) ? Number(patch.tempHigh) : (existing?.tempHigh ?? 26),
        source: "manual",
        place: existing?.place,
        feel: patch.feel?.trim() || existing?.feel,
        fetchedAt: new Date().toISOString(),
    };
    saveWorldState({ ...state, manualWeather: { ...state.manualWeather, [date]: weather } });
    return weather;
}

export function clearManualWorldWeather(groupId: string, date: string): void {
    const state = loadWorldState(groupId);
    if (!(date in state.manualWeather)) return;
    const nextManual = { ...state.manualWeather };
    delete nextManual[date];
    saveWorldState({ ...state, manualWeather: nextManual });
}

export function worldWeatherTtlMs(): number {
    return WEATHER_TTL_MS;
}

export type ClothingAdvice = {
    title: string;
    detail: string;
};

/** 按天气与温度给出穿衣建议（纯规则，不调用模型）。 */
export function buildClothingAdvice(weather: WorldWeather | null): ClothingAdvice {
    if (!weather) {
        return { title: "暂无穿衣建议", detail: "获取到天气后会按温度、降雨和大风给出建议。" };
    }
    const average = Math.round((weather.tempHigh + weather.tempLow) / 2);
    const span = weather.tempHigh - weather.tempLow;
    let title = "";
    let detail = "";
    if (average >= 30) {
        title = "宜穿短袖";
        detail = "天气炎热，穿透气的短袖短裤，注意防晒补水。";
    } else if (average >= 24) {
        title = "宜穿薄长袖";
        detail = "体感偏热，短袖或薄长袖都合适，室内可以备件薄外套。";
    } else if (average >= 18) {
        title = "宜穿薄外套";
        detail = "早晚有点凉，长袖加一件薄外套刚好。";
    } else if (average >= 12) {
        title = "宜穿夹克";
        detail = "天气偏凉，外套或夹克配长裤比较稳妥。";
    } else if (average >= 5) {
        title = "宜穿毛衣";
        detail = "有点冷，毛衣加厚外套会更舒服。";
    } else if (average >= 0) {
        title = "宜穿棉衣";
        detail = "天冷了，棉衣或羽绒服，配上围巾手套。";
    } else {
        title = "宜穿厚羽绒";
        detail = "气温很低，厚羽绒、帽子围巾手套都要带好。";
    }
    const extras: string[] = [];
    if (weather.kind === "rain" || weather.kind === "thunder") extras.push("记得带伞");
    if (weather.kind === "snow") extras.push("注意防滑保暖");
    if (weather.kind === "wind") extras.push("风大，外套选防风一点");
    if (weather.kind === "haze") extras.push("空气不好，外出可以戴口罩");
    if (span >= 10) extras.push(`早晚温差 ${span}°，带件可增减的外套`);
    if (extras.length > 0) detail += `${extras.join("；")}。`;
    return { title, detail };
}

