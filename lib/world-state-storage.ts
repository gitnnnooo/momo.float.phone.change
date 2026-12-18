// lib/world-state-storage.ts
// 「世界动态」按世界组的持久化。所有读写都走 kv-db，方便与工厂/云端同步。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import type {
    WorldDirectory,
    WorldDirectoryCategory,
    WorldDirectoryCategoryId,
    WorldDirectoryEntry,
    WorldLifeDetail,
    WorldState,
    WorldWeather,
    WorldWeatherHour,
    WorldWeeklyState,
} from "./world-state-types";

const WORLD_STATES_KEY = "ai_phone_world_states_v1";
export const WORLD_STATE_UPDATED_EVENT = "world-state-updated";

registerKvMigration(WORLD_STATES_KEY);

export function isWorldStateStorageBrowser(): boolean {
    return typeof window !== "undefined";
}

function dispatchUpdated(groupId?: string): void {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(WORLD_STATE_UPDATED_EVENT, { detail: { groupId } }));
}

export function createDefaultWorldState(groupId: string): WorldState {
    return {
        groupId,
        enabled: true,
        timeMode: "real",
        virtualNow: null,
        needsVirtualTimeInput: false,
        weatherCity: "",
        weather: {},
        manualWeather: {},
        weekly: null,
        lifeDetails: [],
        directory: {},
        updatedAt: new Date().toISOString(),
    };
}

function normalizeWeatherHour(raw: unknown): WorldWeatherHour | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const hour = Number(record.hour);
    const temp = Number(record.temp);
    if (!Number.isFinite(hour) || hour < 0 || hour > 23 || !Number.isFinite(temp)) return null;
    return {
        hour: Math.round(hour),
        temp: Math.round(temp),
        kind: typeof record.kind === "string" ? record.kind as WorldWeatherHour["kind"] : undefined,
    };
}

function normalizeWeather(raw: unknown): WorldWeather | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const date = typeof record.date === "string" ? record.date.trim() : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const kind = typeof record.kind === "string" ? record.kind : "cloudy";
    const num = (value: unknown, fallback: number) => {
        const n = typeof value === "number" ? value : Number(value);
        return Number.isFinite(n) ? Math.round(n) : fallback;
    };
    const source = record.source === "real" || record.source === "manual" ? record.source : "generated";
    const hourly = Array.isArray(record.hourly)
        ? record.hourly.map(normalizeWeatherHour).filter((item): item is WorldWeatherHour => Boolean(item))
            .sort((a, b) => a.hour - b.hour)
            .slice(0, 24)
        : [];
    return {
        date,
        kind: kind as WorldWeather["kind"],
        text: typeof record.text === "string" ? record.text.trim().slice(0, 40) : "",
        tempLow: num(record.tempLow, 18),
        tempHigh: num(record.tempHigh, 26),
        source,
        place: typeof record.place === "string" ? record.place.trim().slice(0, 60) : undefined,
        feel: typeof record.feel === "string" ? record.feel.trim().slice(0, 60) : undefined,
        hourly: hourly.length > 0 ? hourly : undefined,
        fetchedAt: typeof record.fetchedAt === "string" ? record.fetchedAt : new Date().toISOString(),
    };
}

function normalizeWeatherMap(raw: unknown): Record<string, WorldWeather> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const result: Record<string, WorldWeather> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const weather = normalizeWeather(value);
        if (weather && /^\d{4}-\d{2}-\d{2}$/.test(key)) result[key] = weather;
    }
    return result;
}

function normalizeWeekly(raw: unknown): WorldWeeklyState | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    const weekStart = typeof record.weekStart === "string" ? record.weekStart.trim() : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) return null;
    const events = Array.isArray(record.events)
        ? record.events.map((item, index) => {
            if (!item || typeof item !== "object") return null;
            const entry = item as Record<string, unknown>;
            const title = typeof entry.title === "string" ? entry.title.trim() : "";
            if (!title) return null;
            return {
                id: typeof entry.id === "string" && entry.id ? entry.id : `event_${index + 1}`,
                title: title.slice(0, 80),
                date: typeof entry.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.date) ? entry.date : undefined,
                time: typeof entry.time === "string" ? entry.time.trim().slice(0, 10) : undefined,
                place: typeof entry.place === "string" ? entry.place.trim().slice(0, 40) : undefined,
                note: typeof entry.note === "string" ? entry.note.trim().slice(0, 120) : undefined,
            };
        }).filter(Boolean) as WorldWeeklyState["events"]
        : [];
    const shops = Array.isArray(record.shops)
        ? record.shops.map(item => {
            if (!item || typeof item !== "object") return null;
            const entry = item as Record<string, unknown>;
            const name = typeof entry.name === "string" ? entry.name.trim() : "";
            if (!name) return null;
            return {
                name: name.slice(0, 40),
                status: typeof entry.status === "string" ? entry.status.trim().slice(0, 40) : "",
                note: typeof entry.note === "string" ? entry.note.trim().slice(0, 120) : undefined,
            };
        }).filter(Boolean) as WorldWeeklyState["shops"]
        : [];
    const microChanges = Array.isArray(record.microChanges)
        ? record.microChanges
            .map(item => (typeof item === "string" ? item.trim().slice(0, 120) : ""))
            .filter(Boolean)
            .slice(0, 12)
        : [];
    return {
        weekStart,
        events: events.slice(0, 20),
        shops: shops.slice(0, 20),
        microChanges,
        generatedAt: typeof record.generatedAt === "string" ? record.generatedAt : new Date().toISOString(),
        expiresAt: typeof record.expiresAt === "string" ? record.expiresAt : new Date(0).toISOString(),
        clockAtGeneration: typeof record.clockAtGeneration === "string" ? record.clockAtGeneration : new Date().toISOString(),
        source: record.source === "fallback" ? "fallback" : "llm",
    };
}

function normalizeLifeDetails(raw: unknown): WorldLifeDetail[] {
    if (!Array.isArray(raw)) return [];
    return raw.map(item => {
        if (!item || typeof item !== "object") return null;
        const entry = item as Record<string, unknown>;
        const label = typeof entry.label === "string" ? entry.label.trim().slice(0, 20) : "";
        const value = typeof entry.value === "string" ? entry.value.trim().slice(0, 120) : "";
        if (!label || !value) return null;
        return { label, value };
    }).filter(Boolean) as WorldLifeDetail[];
}

const DIRECTORY_CATEGORY_IDS: WorldDirectoryCategoryId[] = [
    "shops", "dining", "malls", "transit", "services", "venues", "housing", "campus", "districts", "rules",
];

function normalizeDirectoryEntry(raw: unknown, index: number): WorldDirectoryEntry | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim().slice(0, 60) : "";
    if (!name) return null;
    const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : undefined);
    const ring = record.ring === "nearby" || record.ring === "usual" || record.ring === "city"
        ? record.ring
        : undefined;
    return {
        id: typeof record.id === "string" && record.id ? record.id : `entry_${index + 1}`,
        name,
        ring,
        area: text(record.area, 40),
        address: text(record.address, 80),
        hours: text(record.hours, 40),
        price: text(record.price, 30),
        status: text(record.status, 40),
        tags: Array.isArray(record.tags)
            ? record.tags.map(tag => (typeof tag === "string" ? tag.trim().slice(0, 16) : "")).filter(Boolean).slice(0, 5)
            : [],
        note: text(record.note, 140),
        pinned: record.pinned === true,
    };
}

function normalizeDirectoryCategory(raw: unknown, categoryId: WorldDirectoryCategoryId): WorldDirectoryCategory | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const entries = Array.isArray(record.entries)
        ? record.entries.map((item, index) => normalizeDirectoryEntry(item, index)).filter(Boolean) as WorldDirectoryEntry[]
        : [];
    return {
        categoryId,
        summary: typeof record.summary === "string" ? record.summary.trim().slice(0, 120) : "",
        entries: entries.slice(0, 20),
        generatedAt: typeof record.generatedAt === "string" ? record.generatedAt : new Date().toISOString(),
        expiresAt: typeof record.expiresAt === "string" ? record.expiresAt : new Date(0).toISOString(),
        clockAtGeneration: typeof record.clockAtGeneration === "string" ? record.clockAtGeneration : new Date().toISOString(),
        source: record.source === "fallback" ? "fallback" : record.source === "manual" ? "manual" : "llm",
    };
}

function normalizeDirectory(raw: unknown): WorldDirectory {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const record = raw as Record<string, unknown>;
    const directory: WorldDirectory = {};
    for (const categoryId of DIRECTORY_CATEGORY_IDS) {
        const category = normalizeDirectoryCategory(record[categoryId], categoryId);
        if (category) directory[categoryId] = category;
    }
    return directory;
}

export function normalizeWorldState(raw: unknown, groupId: string): WorldState {
    const fallback = createDefaultWorldState(groupId);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
    const record = raw as Record<string, unknown>;
    const virtualNow = typeof record.virtualNow === "string" && !Number.isNaN(new Date(record.virtualNow).getTime())
        ? record.virtualNow
        : null;
    return {
        groupId,
        enabled: record.enabled !== false,
        timeMode: record.timeMode === "virtual" ? "virtual" : "real",
        virtualNow,
        needsVirtualTimeInput: record.needsVirtualTimeInput === true,
        weatherCity: typeof record.weatherCity === "string" ? record.weatherCity.trim().slice(0, 60) : "",
        weather: normalizeWeatherMap(record.weather),
        manualWeather: normalizeWeatherMap(record.manualWeather),
        weekly: normalizeWeekly(record.weekly),
        lifeDetails: normalizeLifeDetails(record.lifeDetails),
        directory: normalizeDirectory(record.directory),
        updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : fallback.updatedAt,
    };
}

function loadAllWorldStates(): Record<string, WorldState> {
    const raw = kvGet(WORLD_STATES_KEY);
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const result: Record<string, WorldState> = {};
        for (const [groupId, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (!groupId) continue;
            result[groupId] = normalizeWorldState(value, groupId);
        }
        return result;
    } catch {
        return {};
    }
}

function saveAllWorldStates(states: Record<string, WorldState>): void {
    if (!isWorldStateStorageBrowser()) return;
    kvSet(WORLD_STATES_KEY, JSON.stringify(states));
}

export function loadWorldState(groupId: string): WorldState {
    const states = loadAllWorldStates();
    return states[groupId] ?? createDefaultWorldState(groupId);
}

export function saveWorldState(state: WorldState): void {
    const states = loadAllWorldStates();
    states[state.groupId] = { ...state, updatedAt: new Date().toISOString() };
    saveAllWorldStates(states);
    dispatchUpdated(state.groupId);
}

export function updateWorldState(groupId: string, updater: (state: WorldState) => WorldState): WorldState {
    const next = updater(loadWorldState(groupId));
    saveWorldState({ ...next, groupId });
    return next;
}

export function deleteWorldState(groupId: string): void {
    const states = loadAllWorldStates();
    if (!(groupId in states)) return;
    delete states[groupId];
    saveAllWorldStates(states);
    dispatchUpdated(groupId);
}

/** 取某个世界日期的有效天气：手动覆盖优先，其次缓存。 */
export function resolveWorldWeather(state: WorldState, date: string): WorldWeather | null {
    return state.manualWeather[date] ?? state.weather[date] ?? null;
}
