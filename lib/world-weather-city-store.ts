// lib/world-weather-city-store.ts
// 真实城市天气数据：按城市名存一份 8 天预报（含逐小时），供多个世界共享。
// 世界在「设置 → 天气城市」里选中的城市就是这里的 key；
// 同一城市的世界读到的是同一份数据，任何一个世界刷新都会写回这份城市数据。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import type { WorldWeather } from "./world-state-types";

const CITY_WEATHER_KEY = "ai_phone_real_city_weather_v1";
export const CITY_WEATHER_UPDATED_EVENT = "world-weather-city-updated";
/** 城市天气保鲜期：两小时，超过就重新拉取 */
export const CITY_WEATHER_TTL_MS = 2 * 60 * 60 * 1000;

export type CityWeatherEntry = {
    /** 展示用的原始城市名 */
    city: string;
    /** 地理编码后定位到的地名 */
    place?: string;
    fetchedAt: string;
    /** 日期 YYYY-MM-DD -> 当天天气（含逐小时） */
    days: Record<string, WorldWeather>;
};

type CityWeatherMap = Record<string, CityWeatherEntry>;

registerKvMigration(CITY_WEATHER_KEY);

/** 城市 key 归一化：去空格、统一小写，避免「合肥 / 合肥 」存成两份。 */
export function normalizeCityKey(city: string): string {
    return city.trim().toLowerCase();
}

function isBrowser(): boolean {
    return typeof window !== "undefined";
}

function normalizeEntry(raw: unknown): CityWeatherEntry | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const city = typeof record.city === "string" ? record.city.trim() : "";
    if (!city) return null;
    const daysRaw = record.days && typeof record.days === "object" ? record.days as Record<string, unknown> : {};
    const days: Record<string, WorldWeather> = {};
    for (const [date, value] of Object.entries(daysRaw)) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
        if (!value || typeof value !== "object") continue;
        const day = value as WorldWeather;
        if (typeof day.tempLow !== "number" || typeof day.tempHigh !== "number") continue;
        days[date] = { ...day, date };
    }
    if (Object.keys(days).length === 0) return null;
    return {
        city,
        place: typeof record.place === "string" ? record.place : undefined,
        fetchedAt: typeof record.fetchedAt === "string" ? record.fetchedAt : new Date(0).toISOString(),
        days,
    };
}

function loadAll(): CityWeatherMap {
    const raw = kvGet(CITY_WEATHER_KEY);
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const result: CityWeatherMap = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (!key) continue;
            const entry = normalizeEntry(value);
            if (entry) result[key] = entry;
        }
        return result;
    } catch {
        return {};
    }
}

function saveAll(map: CityWeatherMap): void {
    if (!isBrowser()) return;
    kvSet(CITY_WEATHER_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent(CITY_WEATHER_UPDATED_EVENT));
}

/** 读取某座城市已缓存的天气数据。 */
export function loadCityWeather(city: string): CityWeatherEntry | null {
    const key = normalizeCityKey(city);
    if (!key) return null;
    return loadAll()[key] ?? null;
}

/** 写入某座城市的天气数据（覆盖该城市的 8 天预报）。 */
export function saveCityWeather(city: string, entry: CityWeatherEntry): void {
    const key = normalizeCityKey(city);
    if (!key) return;
    const map = loadAll();
    map[key] = entry;
    saveAll(map);
}

/** 城市天气是否还在保鲜期内。 */
export function isCityWeatherFresh(entry: CityWeatherEntry | null, maxAgeMs = CITY_WEATHER_TTL_MS): boolean {
    if (!entry) return false;
    const fetched = new Date(entry.fetchedAt).getTime();
    if (!Number.isFinite(fetched)) return false;
    return Date.now() - fetched < maxAgeMs;
}

/** 已缓存的真实城市列表，按最近刷新时间倒序。 */
export function listCachedCities(): CityWeatherEntry[] {
    return Object.values(loadAll()).sort((a, b) => {
        const left = new Date(b.fetchedAt).getTime();
        const right = new Date(a.fetchedAt).getTime();
        return (Number.isFinite(left) ? left : 0) - (Number.isFinite(right) ? right : 0);
    });
}
