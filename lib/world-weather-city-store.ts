// lib/world-weather-city-store.ts
// 真实城市天气数据：按城市名存一份 8 天预报（含逐小时），供多个世界共享。
// 世界在「设置 → 天气城市」里选中的城市就是这里的 key；
// 同一城市的世界读到的是同一份数据，任何一个世界刷新都会写回这份城市数据。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import { WORLD_WEATHER_KIND_LABELS } from "./world-state-types";
import type { WorldWeather, WorldWeatherKind } from "./world-state-types";

const CITY_WEATHER_KEY = "ai_phone_real_city_weather_v1";
export const CITY_WEATHER_UPDATED_EVENT = "world-weather-city-updated";
/** 城市天气保鲜期：一小时，超过就重新拉取 */
export const CITY_WEATHER_TTL_MS = 60 * 60 * 1000;

export type CityWeatherEntry = {
    /** 展示用的原始城市名 */
    city: string;
    /** 地理编码后定位到的地名 */
    place?: string;
    fetchedAt: string;
    /** 城市所在时区的 UTC 偏移秒数（Open-Meteo 返回），用于算当地日期与当前小时 */
    utcOffsetSeconds?: number;
    /** 日期 YYYY-MM-DD -> 当天天气（含逐小时） */
    days: Record<string, WorldWeather>;
};

export type CityCurrentWeather = {
    /** 城市当地日期 YYYY-MM-DD */
    dateKey: string;
    /** 城市当地小时 0-23 */
    hour: number;
    /** 当天天气（缓存里最近的一天） */
    day: WorldWeather;
    /** 此刻温度 */
    temp: number;
    kind: WorldWeatherKind;
    text: string;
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
    const offset = Number(record.utcOffsetSeconds);
    return {
        city,
        place: typeof record.place === "string" ? record.place : undefined,
        utcOffsetSeconds: Number.isFinite(offset) ? offset : undefined,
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

/** 城市所在时区的 UTC 偏移秒数；旧缓存没存时退回本机时区。 */
export function resolveCityUtcOffsetSeconds(entry: CityWeatherEntry): number {
    if (typeof entry.utcOffsetSeconds === "number" && Number.isFinite(entry.utcOffsetSeconds)) {
        return entry.utcOffsetSeconds;
    }
    return -new Date().getTimezoneOffset() * 60;
}

/** 按城市当地时区算此刻的当地日期与小时。 */
export function resolveCityLocalClock(entry: CityWeatherEntry, nowMs = Date.now()): { dateKey: string; hour: number } {
    const shifted = new Date(nowMs + resolveCityUtcOffsetSeconds(entry) * 1000);
    const pad = (value: number) => (value < 10 ? `0${value}` : `${value}`);
    return {
        dateKey: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
        hour: shifted.getUTCHours(),
    };
}

/** 某城市此刻的天气：按当地日期/小时取逐小时数据，缺逐小时时退回当天均值。 */
export function resolveCityCurrentWeather(entry: CityWeatherEntry, nowMs = Date.now()): CityCurrentWeather | null {
    const { dateKey, hour } = resolveCityLocalClock(entry, nowMs);
    const keys = Object.keys(entry.days).sort();
    if (keys.length === 0) return null;
    const previousKey = keys.filter(key => key <= dateKey).pop();
    const day = entry.days[dateKey] ?? (previousKey ? entry.days[previousKey] : undefined) ?? entry.days[keys[0]];
    if (!day) return null;
    const hourItem = day.hourly?.find(item => item.hour === hour);
    const kind = hourItem?.kind ?? day.kind;
    const text = hourItem?.kind && hourItem.kind !== day.kind
        ? WORLD_WEATHER_KIND_LABELS[hourItem.kind]
        : (day.text || WORLD_WEATHER_KIND_LABELS[day.kind]);
    return {
        dateKey,
        hour,
        day,
        temp: hourItem?.temp ?? Math.round((day.tempLow + day.tempHigh) / 2),
        kind,
        text,
    };
}
