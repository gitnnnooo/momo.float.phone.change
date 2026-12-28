// lib/weather-resource-store.ts
// 资源库「天气」：收藏的真实城市 + 城市 → 现实城市映射。
// 映射以「城市名」（角色所在地 / 世界城市这类虚构地名）为键：同一城市的角色与世界共用同一个现实城市，
// 一个城市只能绑定一个现实城市；绑定后相关天气（聊天简报、日记天气、自定义 APP 读取、世界动态）会改用该现实城市的天气。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import { loadCharacters } from "./character-storage";
import { getCharacterWorldGroupId, loadCharacterWorldGroups } from "./character-world-storage";
import {
    listCachedCities,
    loadCityWeather,
    normalizeCityKey,
    resolveCityCurrentWeather,
    type CityCurrentWeather,
    type CityWeatherEntry,
} from "./world-weather-city-store";
import type { WorldWeather, WorldWeatherKind } from "./world-state-types";

const BOOKMARK_KEY = "ai_phone_weather_city_bookmarks_v1";
const PLACE_MAP_KEY = "ai_phone_weather_place_cities_v1";
/** 旧版按角色/按世界保存的映射，仅用于首次迁移 */
const LEGACY_CHARACTER_MAP_KEY = "ai_phone_weather_character_cities_v1";
const LEGACY_WORLD_MAP_KEY = "ai_phone_weather_world_cities_v1";
export const WEATHER_BOOKMARKS_UPDATED_EVENT = "weather-city-bookmarks-updated";
export const WEATHER_PLACE_MAP_UPDATED_EVENT = "weather-place-map-updated";
/** @deprecated 城市映射统一用 WEATHER_PLACE_MAP_UPDATED_EVENT，保留旧事件名兼容监听方 */
export const WEATHER_CHARACTER_MAP_UPDATED_EVENT = "weather-character-map-updated";
/** @deprecated 城市映射统一用 WEATHER_PLACE_MAP_UPDATED_EVENT，保留旧事件名兼容监听方 */
export const WEATHER_WORLD_MAP_UPDATED_EVENT = "weather-world-map-updated";

registerKvMigration(BOOKMARK_KEY);
registerKvMigration(PLACE_MAP_KEY);
registerKvMigration(LEGACY_CHARACTER_MAP_KEY);
registerKvMigration(LEGACY_WORLD_MAP_KEY);

function isBrowser(): boolean {
    return typeof window !== "undefined";
}

function dispatch(eventName: string): void {
    if (!isBrowser()) return;
    window.dispatchEvent(new CustomEvent(eventName));
}

function dedupeCities(cities: string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of cities) {
        const city = typeof raw === "string" ? raw.trim() : "";
        if (!city) continue;
        const key = normalizeCityKey(city);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(city);
    }
    return result;
}

function parseCityList(raw: string | null): string[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? dedupeCities(parsed.filter((item): item is string => typeof item === "string")) : [];
    } catch {
        return [];
    }
}

function parseStringMap(raw: string | null): Record<string, string> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const map: Record<string, string> = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (!key || typeof value !== "string") continue;
            const city = value.trim();
            if (city) map[key] = city;
        }
        return map;
    } catch {
        return {};
    }
}

/** 城市名（虚构地名）归一化 key：去空格、统一小写。 */
export function normalizePlaceWeatherKey(place: string): string {
    return place.trim().toLowerCase();
}

/** 资源库天气页收藏的真实城市。 */
export function loadWeatherBookmarkCities(): string[] {
    return parseCityList(kvGet(BOOKMARK_KEY));
}

export function saveWeatherBookmarkCities(cities: string[]): string[] {
    const next = dedupeCities(cities);
    if (isBrowser()) {
        kvSet(BOOKMARK_KEY, JSON.stringify(next));
        dispatch(WEATHER_BOOKMARKS_UPDATED_EVENT);
    }
    return next;
}

export function addWeatherBookmarkCity(city: string): string[] {
    return saveWeatherBookmarkCities([...loadWeatherBookmarkCities(), city]);
}

export function removeWeatherBookmarkCity(city: string): string[] {
    const key = normalizeCityKey(city);
    return saveWeatherBookmarkCities(loadWeatherBookmarkCities().filter(item => normalizeCityKey(item) !== key));
}

/** 角色所在的城市名：优先角色所在地，未填写时回退所在世界的城市。 */
export function resolveCharacterCityName(characterId: string | null | undefined): string {
    if (!characterId) return "";
    const character = loadCharacters().find(item => item.id === characterId);
    const location = character?.location?.trim() || "";
    if (location) return location;
    const worldId = getCharacterWorldGroupId(characterId);
    const group = worldId ? loadCharacterWorldGroups().find(item => item.id === worldId) : undefined;
    return group?.city?.trim() || "";
}

function readPlaceWeatherMapRaw(): Record<string, string> {
    return parseStringMap(kvGet(PLACE_MAP_KEY));
}

/** 旧版按角色/按世界保存的映射迁移成「城市名 → 现实城市」；同一城市出现多个映射时保留第一个。 */
let didMigrateLegacyMaps = false;
function migrateLegacyMapsOnce(): void {
    if (didMigrateLegacyMaps) return;
    didMigrateLegacyMaps = true;
    if (!isBrowser()) return;
    try {
        const placeMap = readPlaceWeatherMapRaw();
        let changed = false;
        const legacyCharacters = parseStringMap(kvGet(LEGACY_CHARACTER_MAP_KEY));
        for (const [characterId, realCity] of Object.entries(legacyCharacters)) {
            const place = resolveCharacterCityName(characterId);
            if (!place) continue;
            const key = normalizePlaceWeatherKey(place);
            if (!placeMap[key]) {
                placeMap[key] = realCity;
                changed = true;
            }
        }
        const legacyWorlds = parseStringMap(kvGet(LEGACY_WORLD_MAP_KEY));
        if (Object.keys(legacyWorlds).length > 0) {
            const groups = loadCharacterWorldGroups();
            for (const [worldId, realCity] of Object.entries(legacyWorlds)) {
                const place = groups.find(item => item.id === worldId)?.city?.trim() || "";
                if (!place) continue;
                const key = normalizePlaceWeatherKey(place);
                if (!placeMap[key]) {
                    placeMap[key] = realCity;
                    changed = true;
                }
            }
        }
        if (changed) kvSet(PLACE_MAP_KEY, JSON.stringify(placeMap));
    } catch {
        // 迁移失败不影响正常使用，后续重新绑定时会写回新结构
    }
}

/** 城市名（角色所在地 / 世界城市）→ 现实城市名。 */
export function loadPlaceWeatherMap(): Record<string, string> {
    migrateLegacyMapsOnce();
    return readPlaceWeatherMapRaw();
}

export function getPlaceWeatherCity(place: string | null | undefined): string {
    if (!place || !place.trim()) return "";
    return loadPlaceWeatherMap()[normalizePlaceWeatherKey(place)]?.trim() || "";
}

/** 给一个城市绑定现实城市；清空则解除绑定。同一城市只保留一个现实城市。 */
export function setPlaceWeatherCity(place: string, city: string): void {
    const key = normalizePlaceWeatherKey(place);
    if (!key) return;
    migrateLegacyMapsOnce();
    const map = readPlaceWeatherMapRaw();
    const name = city.trim();
    if (name) map[key] = name;
    else delete map[key];
    if (isBrowser()) {
        kvSet(PLACE_MAP_KEY, JSON.stringify(map));
        dispatch(WEATHER_PLACE_MAP_UPDATED_EVENT);
        // 兼容仍监听旧事件名的页面
        dispatch(WEATHER_CHARACTER_MAP_UPDATED_EVENT);
        dispatch(WEATHER_WORLD_MAP_UPDATED_EVENT);
    }
}

export function listPlaceMappedCities(): string[] {
    return dedupeCities(Object.values(loadPlaceWeatherMap()));
}

/** 角色对应的现实城市：跟随角色所在城市的统一绑定，同城角色自动一致。 */
export function getCharacterWeatherCity(characterId: string | null | undefined): string {
    if (!characterId) return "";
    const place = resolveCharacterCityName(characterId);
    return place ? getPlaceWeatherCity(place) : "";
}

/** 为角色所在城市绑定现实城市（同城其他角色自动生效）。 */
export function setCharacterWeatherCity(characterId: string, city: string): void {
    if (!characterId) return;
    const place = resolveCharacterCityName(characterId);
    if (place) setPlaceWeatherCity(place, city);
}

export function listCharacterMappedCities(): string[] {
    return listPlaceMappedCities();
}

/** 世界对应的现实城市：跟随世界城市的统一绑定。 */
export function getWorldWeatherCity(worldId: string | null | undefined): string {
    if (!worldId) return "";
    const group = loadCharacterWorldGroups().find(item => item.id === worldId);
    const place = group?.city?.trim() || "";
    return place ? getPlaceWeatherCity(place) : "";
}

/** 为世界城市绑定现实城市（与该城市同名的角色所在地一起生效）。 */
export function setWorldWeatherCity(worldId: string, city: string): void {
    if (!worldId) return;
    const group = loadCharacterWorldGroups().find(item => item.id === worldId);
    const place = group?.city?.trim() || "";
    if (place) setPlaceWeatherCity(place, city);
}

export function listWorldMappedCities(): string[] {
    return listPlaceMappedCities();
}

/**
 * 世界级（世界动态、日记簿顶部等）用的天气城市：统一从资源库「天气」取数。
 * 1. 世界城市（含与角色所在地同名的城市）绑定的现实城市（固定跟随，不受角色绑定顺序影响）
 * 2. 世界内角色所在城市绑定的现实城市
 * 3. 收藏城市 / 已缓存的真实城市
 * 4. 最后回退到世界自带的城市名（兼容没有配置天气模块的旧数据）
 */
export function resolveWorldWeatherCity(
    world: { id?: string; memberIds?: string[]; city?: string } | null | undefined,
): string {
    const worldCity = world?.city?.trim() || "";
    if (worldCity) {
        const mapped = getPlaceWeatherCity(worldCity);
        if (mapped) return mapped;
    }
    for (const characterId of world?.memberIds ?? []) {
        const city = getCharacterWeatherCity(characterId);
        if (city) return city;
    }
    const bookmarked = loadWeatherBookmarkCities()[0];
    if (bookmarked) return bookmarked;
    const cached = listCachedCities()[0]?.city;
    if (cached) return cached;
    return worldCity;
}

export type WeatherModuleCurrent = {
    city: string;
    text: string;
    temp: number;
    kind: WorldWeatherKind;
    day: WorldWeather;
};

/**
 * 资源库「天气」缓存里某世界（或全局收藏）对应的当前天气，只读缓存不联网。
 * 供日记簿等页面使用，统一从天气页的映射/收藏城市取数。
 */
export function resolveWorldModuleWeather(
    world: { id?: string; memberIds?: string[]; city?: string } | null | undefined,
): WeatherModuleCurrent | null {
    const city = resolveWorldWeatherCity(world);
    if (!city) return null;
    const entry = loadCityWeather(city);
    if (!entry) return null;
    const current = resolveCityCurrentWeather(entry);
    if (!current) return null;
    return { city, text: current.text, temp: current.temp, kind: current.kind, day: current.day };
}

export type CharacterMappedWeather = {
    city: string;
    entry: CityWeatherEntry;
    /** 角色对应的真实城市当天天气（dateKey 命中时优先，否则用城市当前日） */
    day: WorldWeather;
    current: CityCurrentWeather;
};

/**
 * 取角色映射城市的天气（只读缓存，不联网）。
 * 需要缓存由「资源库 → 天气」或世界天气刷新时预先写入城市天气库。
 */
export function resolveCharacterMappedWeather(
    characterId: string | null | undefined,
    dateKey?: string,
): CharacterMappedWeather | null {
    const city = getCharacterWeatherCity(characterId);
    if (!city) return null;
    const entry = loadCityWeather(city);
    if (!entry) return null;
    const current = resolveCityCurrentWeather(entry);
    if (!current) return null;
    const day = (dateKey && entry.days[dateKey]) || current.day;
    return { city, entry, day, current };
}
