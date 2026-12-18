"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
    Building2,
    CalendarDays,
    Check,
    ChevronDown,
    Clock,
    Cloud,
    CloudFog,
    CloudLightning,
    CloudRain,
    CloudSun,
    Copy,
    Earth,
    GraduationCap,
    Haze,
    Home,
    Landmark,
    MapPin,
    MapPinned,
    Pencil,
    Pin,
    Plus,
    RefreshCw,
    ScrollText,
    Settings as SettingsIcon,
    Shirt,
    Snowflake,
    Sparkles,
    Store,
    Sun,
    Thermometer,
    Ticket,
    TrainFront,
    Trash2,
    UtensilsCrossed,
    Wind,
    Map,
    Compass,
} from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { CityGuideApp } from "@/components/city-guide/city-guide-app";
import {
    ACTIVE_WORLD_KEY,
    CHARACTER_WORLDS_UPDATED_EVENT,
    loadCharacterWorldGroups,
    updateCharacterWorldCity,
    type CharacterWorldGroup,
} from "@/lib/character-world-storage";
import { kvGet, kvSet } from "@/lib/kv-db";
import { loadChatAppSettings } from "@/lib/chat-storage";
import {
    getCityGuideEventKindLabel,
    loadCityGuideEvents,
    loadCityGuidePlans,
    type CityGuideEvent,
    type CityGuidePlanCard,
} from "@/lib/city-guide-storage";
import { syncCityGuideWorldbook } from "@/lib/city-guide-worldbook";
import {
    alignWorldVirtualNowToSystem,
    formatWorldClock,
    formatWorldDateKey,
    formatWorldDateLabel,
    resolveWorldNow,
    setWorldVirtualNow,
} from "@/lib/world-state-clock";
import {
    WORLD_STATE_UPDATED_EVENT,
    loadWorldState,
    resolveWorldWeather,
    updateWorldState,
} from "@/lib/world-state-storage";
import {
    buildClothingAdvice,
    clearManualWorldWeather,
    refreshWorldWeather,
    resolveHourlyWeather,
    setManualWorldWeather,
} from "@/lib/world-state-weather";
import { listCachedCities } from "@/lib/world-weather-city-store";
import { WeatherTempCurve } from "./weather-temp-curve";
import { WeatherHourlyCurve } from "./weather-hourly-curve";
import { WorldMonthCalendar } from "./world-month-calendar";
import { WorldMapView } from "./world-map-view";
import { WorldCityMap } from "./world-city-map";
import {
    completeCustomDistrictProfile,
    completePlaceDetail,
    ensureWorldMap,
    generatePlacesFromRequest,
    type GeneratedPlaceDraft,
} from "@/lib/world-map-generator";
import {
    addBasicPlaces,
    addCustomDistrict,
    addUserPlaceAt,
    addUserPlaces,
    clearAllPlaces,
    deletePlace,
    updatePlace,
    type AddPlaceAtInput,
} from "@/lib/world-map-editor";
import { generateBasicFacilities } from "@/lib/world-basics";
import { seedInitialMapPlaces } from "@/lib/world-map-seed";
import { resolveEntryDistrict } from "@/lib/world-map-generator";
import { WORLD_DISTRICT_LABELS, worldPlaceName } from "@/lib/world-map-types";
import { resolveCharacterPresences, type WorldPresence } from "@/lib/world-presence";
import { loadWorldMap } from "@/lib/world-map-storage";
import type { WorldMapPlace, WorldMapPoint, WorldMapState } from "@/lib/world-map-types";
import { refreshWorldWeekly } from "@/lib/world-state-weekly";
import { buildWorldStateBrief, resolveWorldBriefScene, type WorldSceneIntent, type WorldSceneOccasion } from "@/lib/world-state-brief";
import { WORLD_DIRECTORY_CATEGORIES, WORLD_DIRECTORY_RING_LABELS, getWorldDirectoryCategoryMeta } from "@/lib/world-directory-meta";
import {
    deleteWorldDirectoryEntry,
    refreshWorldDirectoryCategory,
    toggleWorldDirectoryEntryPinned,
    upsertWorldDirectoryEntry,
} from "@/lib/world-directory-engine";
import type {
    WorldDirectoryCategoryId,
    WorldDirectoryEntry,
    WorldDirectoryRing,
    WorldState,
    WorldWeather,
    WorldWeatherKind,
} from "@/lib/world-state-types";
import { WORLD_WEATHER_KIND_LABELS } from "@/lib/world-state-types";

const OCCASION_OPTIONS: Array<{ value: WorldSceneOccasion; label: string }> = [
    { value: "unspecified", label: "未指定" },
    { value: "commute", label: "路上" },
    { value: "work", label: "上班/上课" },
    { value: "meal", label: "吃饭" },
    { value: "date", label: "约会见面" },
    { value: "gathering", label: "多人聚会" },
    { value: "errand", label: "出门办事" },
    { value: "home", label: "在家" },
];

const INTENT_OPTIONS: Array<{ value: WorldSceneIntent; label: string }> = [
    { value: "idle", label: "闲聊" },
    { value: "planning", label: "筹划安排" },
    { value: "ongoing", label: "正在发生" },
];

const WEATHER_KINDS = Object.keys(WORLD_WEATHER_KIND_LABELS) as WorldWeatherKind[];

/** 天气自动刷新间隔：两小时 */
const WEATHER_AUTO_REFRESH_MS = 2 * 60 * 60 * 1000;

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const WEATHER_ICONS: Record<WorldWeatherKind, typeof Sun> = {
    clear: Sun,
    cloudy: CloudSun,
    overcast: Cloud,
    rain: CloudRain,
    thunder: CloudLightning,
    snow: Snowflake,
    fog: CloudFog,
    wind: Wind,
    haze: Haze,
};

const DIRECTORY_ICONS: Record<WorldDirectoryCategoryId, typeof Store> = {
    shops: Store,
    dining: UtensilsCrossed,
    malls: Building2,
    transit: TrainFront,
    services: Landmark,
    venues: Ticket,
    housing: Home,
    campus: GraduationCap,
    districts: MapPinned,
    rules: ScrollText,
};

type EntryDraft = {
    name: string;
    area: string;
    ring: WorldDirectoryRing;
    hours: string;
    price: string;
    status: string;
    note: string;
};

const EMPTY_ENTRY_DRAFT: EntryDraft = { name: "", area: "", ring: "nearby", hours: "", price: "", status: "", note: "" };

function toLocalInput(iso: string | null): string {
    const date = iso ? new Date(iso) : new Date();
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function weatherSummary(weather: WorldWeather | null): string {
    if (!weather) return "还没有天气数据";
    return `${weather.text || WORLD_WEATHER_KIND_LABELS[weather.kind]} ${weather.tempLow}~${weather.tempHigh}°C`;
}

function formatRefreshedAt(iso?: string | null): string {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return date.toDateString() === new Date().toDateString()
        ? `今天 ${time}`
        : `${date.getMonth() + 1}-${date.getDate()} ${time}`;
}

/** 限制并发生成数量，避免一键刷新时同时打满所有分类请求。 */
async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
    const results = new Array<T>(tasks.length);
    let nextIndex = 0;
    const worker = async () => {
        while (nextIndex < tasks.length) {
            const index = nextIndex;
            nextIndex += 1;
            results[index] = await tasks[index]();
        }
    };
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
    return results;
}

export function WorldStateApp({ onClose }: { onClose: () => void }) {
    const [worlds, setWorlds] = useState<CharacterWorldGroup[]>(() => loadCharacterWorldGroups());
    const [worldId, setWorldId] = useState<string>(() => kvGet(ACTIVE_WORLD_KEY) || loadCharacterWorldGroups()[0]?.id || "");
    const [state, setState] = useState<WorldState>(() => loadWorldState(kvGet(ACTIVE_WORLD_KEY) || loadCharacterWorldGroups()[0]?.id || ""));
    const [busy, setBusy] = useState<"" | "weather" | "weekly" | "all">("");
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");
    const [virtualDraft, setVirtualDraft] = useState("");
    const [editingDay, setEditingDay] = useState<"today" | "tomorrow" | null>(null);
    const [weatherDraft, setWeatherDraft] = useState<{ kind: WorldWeatherKind; tempLow: string; tempHigh: string; text: string }>({ kind: "cloudy", tempLow: "18", tempHigh: "26", text: "" });
    const [cityDraft, setCityDraft] = useState("");
    const [editingCity, setEditingCity] = useState(false);
    const [weatherCityDraft, setWeatherCityDraft] = useState("");
    const [editingWeatherCity, setEditingWeatherCity] = useState(false);
    const [previewChannel, setPreviewChannel] = useState<"online" | "offline">("online");
    const [previewOccasion, setPreviewOccasion] = useState<WorldSceneOccasion>("unspecified");
    const [previewIntent, setPreviewIntent] = useState<WorldSceneIntent>("idle");
    const [previewPeople, setPreviewPeople] = useState(2);
    const [copied, setCopied] = useState(false);
    const [view, setView] = useState<"home" | "settings" | "category" | "map" | "district" | "districts">("home");
    /** 从哪进的设置：返回时回到对应页面（城市指南 / 城市圈 / 城市地图 / 首页） */
    const [settingsReturn, setSettingsReturn] = useState<"home" | "districts" | "map" | "guide">("home");
    const [guideOpen, setGuideOpen] = useState(false);
    /** 从地图点「看指南详情」带过去的定位；关掉指南就清空，下次从首页进。 */
    const [guideTarget, setGuideTarget] = useState<WorldMapPlace["guideRef"] | null>(null);
    /** 从「查看全部」进指南时直接落到城市事件页。 */
    const [guideTab, setGuideTab] = useState<"scenes" | "routes" | "events" | null>(null);
    const [mapState, setMapState] = useState<WorldMapState | null>(null);
    const [presences, setPresences] = useState<WorldPresence[]>([]);
    const [busyMap, setBusyMap] = useState(false);
    const [busyBasics, setBusyBasics] = useState(false);
    const [activeDistrictId, setActiveDistrictId] = useState<string | null>(null);
    const [worldPickerOpen, setWorldPickerOpen] = useState(false);
    const [activeCategory, setActiveCategory] = useState<WorldDirectoryCategoryId | null>(null);
    const [busyDirectory, setBusyDirectory] = useState<WorldDirectoryCategoryId | null>(null);
    const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
    const [entryDraft, setEntryDraft] = useState<EntryDraft>(EMPTY_ENTRY_DRAFT);
    const [districtDraft, setDistrictDraft] = useState<WorldMapPoint | null>(null);
    const [districtForm, setDistrictForm] = useState({ name: "", summary: "", profile: "" });
    const [busyDistrictAI, setBusyDistrictAI] = useState(false);
    const [districtError, setDistrictError] = useState("");

    const world = worlds.find(item => item.id === worldId) ?? worlds[0] ?? null;
    const timeAware = loadChatAppSettings().timeAware !== false;
    const worldNow = useMemo(() => resolveWorldNow(state), [state]);
    const todayKey = formatWorldDateKey(worldNow);
    const tomorrowDate = new Date(worldNow.getFullYear(), worldNow.getMonth(), worldNow.getDate() + 1);
    const tomorrowKey = formatWorldDateKey(tomorrowDate);
    const todayWeather = resolveWorldWeather(state, todayKey);
    const tomorrowWeather = resolveWorldWeather(state, tomorrowKey);
    const forecastDays = useMemo(() => Array.from({ length: 7 }, (_, index) => {
        const date = new Date(worldNow.getFullYear(), worldNow.getMonth(), worldNow.getDate() + index + 1);
        const key = formatWorldDateKey(date);
        return {
            key,
            date,
            label: index === 0 ? "明天" : WEEKDAY_LABELS[date.getDay()],
            weather: resolveWorldWeather(state, key),
        };
    }), [state, worldNow]);
    const clothingAdvice = buildClothingAdvice(todayWeather);
    /** 今天的逐小时温度：真实天气用接口数据，其它来源按日内曲线推导 */
    const todayHourly = useMemo(() => resolveHourlyWeather(todayWeather), [todayWeather]);
    const currentHour = worldNow.getHours();
    /** 已经取过天气的真实城市，可给任意世界直接选用 */
    const cachedWeatherCities = editingWeatherCity ? listCachedCities() : [];

    /** 城市指南生成的限时活动：有未过期缓存就并到本周动态里，临近的排前面。 */
    const guideEvents = useMemo(() => {
        const city = world?.city?.trim();
        if (!city) return null;
        const board = loadCityGuideEvents(city);
        if (!board || Date.parse(board.expiresAt) <= Date.now()) return null;
        const weight = (event: CityGuideEvent) =>
            event.urgency === "today" ? 0 : event.urgency === "weekend" ? 1 : 2;
        return { ...board, events: [...board.events].sort((a, b) => weight(a) - weight(b)) };
    }, [world?.id, world?.city, guideOpen]);

    /** 城市指南里已生成的路线攻略：只读缓存，不在这里花模型调用。 */
    const guidePlans = useMemo<CityGuidePlanCard[] | null>(() => {
        const city = world?.city?.trim();
        if (!city) return null;
        const cached = loadCityGuidePlans(city);
        return cached && cached.length > 0 ? cached : null;
    }, [world?.id, world?.city, guideOpen]);

    const reload = useCallback(() => {
        const nextWorlds = loadCharacterWorldGroups();
        setWorlds(nextWorlds);
        const effectiveId = nextWorlds.some(item => item.id === worldId) ? worldId : nextWorlds[0]?.id ?? "";
        if (effectiveId !== worldId) setWorldId(effectiveId);
        setState(loadWorldState(effectiveId));
    }, [worldId]);

    useEffect(() => {
        reload();
    }, [reload]);

    // 世界书跟着指南数据走：进世界动态或换世界时对齐一次
    useEffect(() => {
        if (worldId) syncCityGuideWorldbook(worldId);
    }, [worldId]);

    useEffect(() => {
        const handleWorlds = () => setWorlds(loadCharacterWorldGroups());
        const handleState = () => setState(loadWorldState(worldId));
        window.addEventListener(CHARACTER_WORLDS_UPDATED_EVENT, handleWorlds);
        window.addEventListener(WORLD_STATE_UPDATED_EVENT, handleState);
        return () => {
            window.removeEventListener(CHARACTER_WORLDS_UPDATED_EVENT, handleWorlds);
            window.removeEventListener(WORLD_STATE_UPDATED_EVENT, handleState);
        };
    }, [worldId]);

    useEffect(() => {
        if (worldId) kvSet(ACTIVE_WORLD_KEY, worldId);
    }, [worldId]);

    // 天气自动刷新：进入时先检查一次，之后每两小时刷新一次（打开着页面也会自己更新）
    useEffect(() => {
        if (!worldId) return;
        let cancelled = false;
        const refreshIfOlderThan = (maxAgeMs: number) => {
            const current = loadWorldState(worldId);
            const todayWeatherCached = resolveWorldWeather(current, formatWorldDateKey(resolveWorldNow(current)));
            const fetchedAt = todayWeatherCached ? new Date(todayWeatherCached.fetchedAt).getTime() : 0;
            const age = Date.now() - fetchedAt;
            if (Number.isFinite(age) && age >= 0 && age < maxAgeMs) return;
            void refreshWorldWeather(worldId)
                .then(result => {
                    if (!cancelled) setState(result.state);
                })
                .catch(() => {
                    // 自动刷新失败不打扰用户，下次定时器或手动刷新再试
                });
        };
        refreshIfOlderThan(WEATHER_AUTO_REFRESH_MS);
        const timer = window.setInterval(() => refreshIfOlderThan(WEATHER_AUTO_REFRESH_MS), WEATHER_AUTO_REFRESH_MS);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, [worldId]);

    useEffect(() => {
        if (!state.groupId) return;
        // 圈子已建好但一条地点都没有时，进入即补上出厂初始地点
        setMapState(seedInitialMapPlaces(loadWorldMap(state.groupId)));
        setPresences(resolveCharacterPresences(
            loadCharacterWorldGroups().find(item => item.id === state.groupId)?.memberIds ?? [],
            state.groupId,
        ));
    }, [state.groupId]);

    useEffect(() => {
        setVirtualDraft(toLocalInput(state.virtualNow));
        setCityDraft(world?.city ?? "");
        setEditingCity(false);
        setWeatherCityDraft(state.weatherCity ?? "");
        setEditingWeatherCity(false);
        setEditingDay(null);
    }, [state.virtualNow, state.weatherCity, world?.id, world?.city]);

    const needsVirtualInput = !timeAware && (!state.virtualNow || state.needsVirtualTimeInput);

    const saveVirtualTime = () => {
        if (!virtualDraft) return;
        const date = new Date(virtualDraft);
        if (Number.isNaN(date.getTime())) {
            setError("虚拟时间格式不正确");
            return;
        }
        setWorldVirtualNow(state.groupId, date.toISOString());
        setError("");
        setNotice("虚拟时间已保存，关闭期间不会自动推进");
    };

    const saveCity = () => {
        if (!world) return;
        updateCharacterWorldCity(world.id, cityDraft);
        setEditingCity(false);
        setNotice("角色所在城市已保存");
    };

    const saveWeatherCity = () => {
        updateWorldState(state.groupId, current => ({ ...current, weatherCity: weatherCityDraft.trim() }));
        setEditingWeatherCity(false);
        setNotice(weatherCityDraft.trim() ? "天气城市已保存" : "天气城市已清空，将跟随角色所在城市");
        // 换了城市立刻拉一次该城市的天气（同一城市已有缓存时各世界直接共用）
        if (weatherCityDraft.trim()) {
            void refreshWorldWeather(state.groupId, { force: true })
                .then(result => setState(result.state))
                .catch(() => {});
        }
    };

    const doRefreshWeather = async () => {        if (!world) return;
        setBusy("weather");
        setError("");
        setNotice("");
        try {
            const result = await refreshWorldWeather(world.id, { force: true });
            setState(result.state);
            if (result.error) setError(result.error);
            else setNotice(result.mode === "real" ? "已获取真实天气" : "已按世界观生成天气");
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy("");
        }
    };

    const doRefreshAll = async () => {
        if (!world) return;
        setBusy("all");
        setError("");
        setNotice("");
        let failed = 0;
        try {
            const weatherResult = await refreshWorldWeather(world.id, { force: true });
            if (weatherResult.error) failed += 1;
            const categoryTasks = WORLD_DIRECTORY_CATEGORIES.map(category => () =>
                refreshWorldDirectoryCategory(world.id, category.id, { force: true })
            );
            const [weeklyResult, categoryResults] = await Promise.all([
                refreshWorldWeekly(world.id, { force: true }),
                runWithConcurrency(categoryTasks, 3),
            ]);
            if (weeklyResult.error) failed += 1;
            failed += categoryResults.filter(result => result.error).length;
            setState(loadWorldState(world.id));
            if (failed > 0) setError(`有 ${failed} 项刷新失败，可稍后重试`);
            else setNotice("全部内容已刷新");
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy("");
        }
    };

    const doRefreshWeekly = async () => {
        if (!world) return;
        setBusy("weekly");
        setError("");
        setNotice("");
        try {
            const result = await refreshWorldWeekly(world.id, { force: true });
            setState(result.state);
            if (result.error) setError(result.error);
            else setNotice("本周世界动态已刷新");
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy("");
        }
    };

    const activeDirectory = activeCategory ? state.directory[activeCategory] ?? null : null;
    const activeDistrict = activeDistrictId
        ? mapState?.districts.find(district => district.id === activeDistrictId) ?? null
        : null;
    const activeMeta = activeCategory ? getWorldDirectoryCategoryMeta(activeCategory) : null;
    const ActiveIcon = activeCategory ? DIRECTORY_ICONS[activeCategory] : null;

    const syncMapData = (options?: { rebuildPlaces?: boolean; skipPlaces?: boolean }) =>
        ensureWorldMap(state.groupId, state, options);

    /** 首次建图：先建圈子与街道，再铺出厂的初始地点，避免新装打开一片空白。 */
    const ensureMapReady = async () => {
        const existing = loadWorldMap(state.groupId);
        // 圈子已经建过但一条地点都没有（部署后首次点进来）：直接补出厂地点。
        if (existing.districts.length > 0) return seedInitialMapPlaces(existing);
        const built = await syncMapData({ skipPlaces: true });
        return seedInitialMapPlaces(built);
    };

    const refreshPresences = () => {
        const group = loadCharacterWorldGroups().find(item => item.id === state.groupId);
        setPresences(resolveCharacterPresences(group?.memberIds ?? [], state.groupId));
    };

    const openMap = () => {
        setActiveDistrictId(null);
        setView("map");
        setNotice("");
        setError("");
        // 地图已经建过时直接读取，不再按设定重新生成地点；只有首次进入才建圈子与街道。
        const existing = loadWorldMap(state.groupId);
        if (existing.districts.length > 0) {
            setMapState(seedInitialMapPlaces(existing));
            refreshPresences();
            return;
        }
        setBusyMap(true);
        void ensureMapReady()
            .then(next => {
                setMapState(next);
                refreshPresences();
            })
            .catch(err => setError(err instanceof Error ? err.message : String(err)))
            .finally(() => setBusyMap(false));
    };

    /** 城市圈列表：新装时列表也是空的，这里同样先把圈子与初始地点建出来。 */
    const openDistricts = () => {
        setActiveDistrictId(null);
        setView("districts");
        setNotice("");
        setError("");
        const existing = loadWorldMap(state.groupId);
        if (existing.districts.length > 0) {
            setMapState(seedInitialMapPlaces(existing));
            return;
        }
        setBusyMap(true);
        void ensureMapReady()
            .then(next => setMapState(next))
            .catch(err => setError(err instanceof Error ? err.message : String(err)))
            .finally(() => setBusyMap(false));
    };

    const openDistrict = (districtId: string) => {
        setActiveDistrictId(districtId);
        setView("district");
        setNotice("");
        setError("");
    };

    const handleAddPlaceAt = (districtId: string, input: AddPlaceAtInput) => {
        if (!mapState) return "地图还没加载";
        const result = addUserPlaceAt(mapState, districtId, input);
        if (result.error) return result.error;
        setMapState(result.map);
        setNotice(`已在「${input.name.trim()}」标注地点`);
        return undefined;
    };

    const handleGeneratePlaces = (request: string) =>
        generatePlacesFromRequest(state.groupId, {
            districtName: activeDistrict?.name,
            request,
            existingNames: (mapState?.places ?? [])
                .filter(place => (place.districtId ?? "campus") === activeDistrictId)
                .map(place => worldPlaceName(place)),
        });

    const handleAddGeneratedPlaces = (districtId: string, places: GeneratedPlaceDraft[]) => {
        if (!mapState) return { error: "地图还没加载" };
        const result = addUserPlaces(mapState, districtId, places);
        if (result.error) return { error: result.error };
        setMapState(result.map);
        setNotice(`已在地图上新增 ${result.added} 个地点`);
        return { added: result.added };
    };

    /** 一键配置圈子的最低配基础设施。 */
    const handleConfigureBasics = async () => {
        if (!mapState || !activeDistrictId || !activeDistrict || busyBasics) return;
        setBusyBasics(true);
        setError("");
        try {
            const items = await generateBasicFacilities(state.groupId, {
                kind: activeDistrict.kind,
                districtName: activeDistrict.name,
                existingNames: mapState.places
                    .filter(place => (place.districtId ?? "campus") === activeDistrictId)
                    .map(place => worldPlaceName(place)),
            });
            const result = addBasicPlaces(mapState, activeDistrictId, items);
            if (result.error) {
                setError(result.error);
                return;
            }
            setMapState(result.map);
            setNotice(`已为「${activeDistrict.name}」配置 ${result.added} 个基础设施`);
        } catch {
            setError("基础设施配置失败，请稍后再试");
        } finally {
            setBusyBasics(false);
        }
    };

    const handleCompletePlace = (input: {
        name: string;
        category?: WorldDirectoryCategoryId;
        hint?: string;
    }) => completePlaceDetail(state.groupId, {
        ...input,
        districtName: activeDistrict?.name,
    });

    const handleUpdatePlace = (
        placeId: string,
        patch: { name?: string; category?: WorldDirectoryCategoryId },
    ) => {
        if (!mapState) return "地图还没加载";
        const result = updatePlace(mapState, placeId, patch);
        if (result.error) return result.error;
        setMapState(result.map);
        return undefined;
    };

    const handleDeletePlace = (placeId: string) => {
        if (!mapState) return;
        setMapState(deletePlace(mapState, placeId).map);
    };

    const handleClearPlaces = () => {
        if (!mapState) return;
        const total = mapState.places.length;
        if (total === 0) return;
        if (!window.confirm(`清空这个世界的 ${total} 个地点？\n圈子与街道会保留，基础设施配置也会重置，之后需要手动新增地点。`)) return;
        setMapState(clearAllPlaces(mapState).map);
        setNotice("地点已清空");
    };

    const startDistrictDraft = (grid: WorldMapPoint) => {
        // 已经打开表单时只移动位置，保留已填内容。
        if (!districtDraft) {
            setDistrictForm({ name: "", summary: "", profile: "" });
        }
        setDistrictDraft(grid);
        setDistrictError("");
        setNotice("");
        setError("");
    };

    const cancelDistrictDraft = () => {
        setDistrictDraft(null);
        setDistrictForm({ name: "", summary: "", profile: "" });
        setDistrictError("");
    };

    const handleCompleteDistrict = async () => {
        if (!districtForm.name.trim()) {
            setDistrictError("先填写功能圈名称");
            return;
        }
        setBusyDistrictAI(true);
        setDistrictError("");
        try {
            const result = await completeCustomDistrictProfile(state.groupId, {
                name: districtForm.name,
                hint: districtForm.summary,
            });
            if (result.error) {
                setDistrictError(result.error);
                return;
            }
            setDistrictForm(prev => ({
                name: prev.name,
                summary: result.summary ?? prev.summary,
                profile: result.profile ?? prev.profile,
            }));
            setNotice("已用 AI 补全功能圈资料");
        } finally {
            setBusyDistrictAI(false);
        }
    };

    const handleSaveDistrict = () => {
        if (!mapState || !districtDraft) return;
        const result = addCustomDistrict(mapState, {
            name: districtForm.name,
            grid: districtDraft,
            summary: districtForm.summary,
            profile: districtForm.profile,
        });
        if (result.error) {
            setDistrictError(result.error);
            return;
        }
        setMapState(result.map);
        setNotice(`已新增功能圈「${districtForm.name.trim()}」`);
        const created = result.map.districts.find(district =>
            district.custom && district.name === districtForm.name.trim());
        cancelDistrictDraft();
        if (created) openDistrict(created.id);
    };

    const openCategory = (categoryId: WorldDirectoryCategoryId) => {
        setActiveCategory(categoryId);
        setView("category");
        setEditingEntryId(null);
        setEntryDraft(EMPTY_ENTRY_DRAFT);
        setNotice("");
        setError("");
    };

    const closeCategory = () => {
        setView("home");
        setActiveCategory(null);
        setEditingEntryId(null);
        setEntryDraft(EMPTY_ENTRY_DRAFT);
    };

    const doRefreshDirectory = async () => {
        if (!activeCategory) return;
        setBusyDirectory(activeCategory);
        setError("");
        setNotice("");
        try {
            const result = await refreshWorldDirectoryCategory(state.groupId, activeCategory, { force: true });
            setState(result.state);
            if (result.error) setError(result.error);
            else setNotice(`${getWorldDirectoryCategoryMeta(activeCategory).name}已刷新`);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusyDirectory(null);
        }
    };

    const startEditEntry = (entry: WorldDirectoryEntry | null) => {
        setEditingEntryId(entry?.id ?? "__new__");
        setEntryDraft({
            name: entry?.name ?? "",
            area: entry?.area ?? "",
            ring: entry?.ring ?? "nearby",
            hours: entry?.hours ?? "",
            price: entry?.price ?? "",
            status: entry?.status ?? "",
            note: entry?.note ?? "",
        });
    };

    const saveEntry = () => {
        if (!activeCategory) return;
        if (!entryDraft.name.trim()) {
            setError("请填写条目名称");
            return;
        }
        upsertWorldDirectoryEntry(state.groupId, activeCategory, {
            id: editingEntryId ?? "__new__",
            name: entryDraft.name,
            area: entryDraft.area,
            ring: entryDraft.ring,
            hours: entryDraft.hours,
            price: entryDraft.price,
            status: entryDraft.status,
            note: entryDraft.note,
        });
        setEditingEntryId(null);
        setEntryDraft(EMPTY_ENTRY_DRAFT);
        setError("");
        setNotice("条目已保存");
    };

    const removeEntry = (entry: WorldDirectoryEntry) => {
        if (!activeCategory) return;
        if (!window.confirm(`删除「${entry.name}」？`)) return;
        deleteWorldDirectoryEntry(state.groupId, activeCategory, entry.id);
        setNotice("条目已删除");
    };

    const togglePin = (entry: WorldDirectoryEntry) => {
        if (!activeCategory) return;
        toggleWorldDirectoryEntryPinned(state.groupId, activeCategory, entry.id);
        setNotice(entry.pinned ? "已取消常用" : "已设为常用，会优先进入聊天简报");
    };

    const beginEditWeather = (day: "today" | "tomorrow") => {
        const weather = day === "today" ? todayWeather : tomorrowWeather;
        setEditingDay(day);
        setWeatherDraft({
            kind: weather?.kind ?? "cloudy",
            tempLow: String(weather?.tempLow ?? 18),
            tempHigh: String(weather?.tempHigh ?? 26),
            text: weather?.text ?? "",
        });
    };

    const saveManualWeather = () => {
        if (!editingDay) return;
        const date = editingDay === "today" ? todayKey : tomorrowKey;
        setManualWorldWeather(state.groupId, date, {
            kind: weatherDraft.kind,
            text: weatherDraft.text,
            tempLow: Number(weatherDraft.tempLow),
            tempHigh: Number(weatherDraft.tempHigh),
        });
        setEditingDay(null);
        setNotice("已手动覆盖天气");
    };

    const clearManual = (day: "today" | "tomorrow") => {
        const date = day === "today" ? todayKey : tomorrowKey;
        clearManualWorldWeather(state.groupId, date);
        setNotice("已恢复自动天气");
    };

    const previewScene = resolveWorldBriefScene({
        offline: previewChannel === "offline",
        isGroup: previewPeople > 2,
        memberCount: Math.max(0, previewPeople - 1),
        userText: previewIntent === "planning" ? "周末要不要一起出去" : "",
    });
    const previewBrief = buildWorldStateBrief({
        groupId: state.groupId,
        scene: {
            ...previewScene,
            channel: previewChannel,
            occasion: previewOccasion,
            intent: previewIntent,
            peopleCount: previewPeople,
        },
    });

    const copyBrief = async () => {
        if (!previewBrief) return;
        try {
            await navigator.clipboard.writeText(previewBrief);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            setError("复制失败，请手动选择文本");
        }
    };

    const weekly = state.weekly;
    // 场所只展示用户自己添加过的地点。
    const myShopNames = new Set((mapState?.userPlaces ?? []).map(worldPlaceName));
    const weeklyShops = (weekly?.shops ?? []).filter(shop => myShopNames.has(shop.name));

    // 城市指南已并入世界动态：保留底部 dock，指南作为其中一页。
    if (guideOpen) {
        const leaveGuide = (action: () => void) => () => {
            setGuideOpen(false);
            setGuideTarget(null);
            setGuideTab(null);
            action();
        };
        return (
            <section className="world-state-app ws-guide-shell">
                <CityGuideApp
                    initialSpot={guideTarget ?? undefined}
                    initialTab={guideTab ?? undefined}
                    onClose={() => {
                        setGuideOpen(false);
                        setGuideTarget(null);
                        setGuideTab(null);
                    }}
                    onOpenSettings={() => {
                        setSettingsReturn("guide");
                        setGuideOpen(false);
                        setGuideTarget(null);
                        setGuideTab(null);
                        setView("settings");
                    }}
                />
                <nav className="ws-tabbar">
                    <button type="button" className="ws-tab" onClick={leaveGuide(() => setView("home"))}>
                        <CalendarDays size={18} />
                        <span>本周世界动态</span>
                    </button>
                    <button type="button" className="ws-tab" onClick={leaveGuide(() => openDistricts())}>
                        <Compass size={18} />
                        <span>城市圈</span>
                    </button>
                    <button type="button" className="ws-tab" onClick={leaveGuide(() => openMap())}>
                        <Map size={18} />
                        <span>城市地图</span>
                    </button>
                    <button type="button" className="ws-tab is-active" onClick={() => setGuideOpen(true)}>
                        <MapPinned size={18} />
                        <span>城市指南</span>
                    </button>
                </nav>
            </section>
        );
    }

    return (
        <section className="world-state-app">
            <PageShell
                title={view === "district" ? (activeDistrict?.name ?? "圈子") : view === "map" ? "城市地图" : view === "districts" ? "城市圈" : view === "category" ? (activeMeta?.name ?? "分类") : view === "settings" ? "设置" : "世界动态"}
                onBack={view === "district" ? () => setView("districts") : view === "map" || view === "districts" ? onClose : view === "category" ? closeCategory : view === "settings" ? () => {
                    if (settingsReturn === "guide") {
                        setView("home");
                        setGuideOpen(true);
                        return;
                    }
                    setView(settingsReturn);
                } : onClose}
                rightAction={view === "home" || view === "districts" || view === "map" ? (
                    <div className="ws-header-actions">
                        <button type="button" className="ws-icon-btn" onClick={() => { setSettingsReturn(view === "districts" ? "districts" : view === "map" ? "map" : "home"); setView("settings"); }} aria-label="设置">
                            <SettingsIcon size={16} />
                        </button>
                    </div>
                ) : null}
            >
                <div className="ws-body">
                    {notice && <div className="ws-banner ws-banner-good">{notice}</div>}
                    {error && <div className="ws-banner ws-banner-bad">{error}</div>}

                    {view === "category" && activeCategory && activeMeta && (
                        <>
                    <div className="ws-card">
                        <div className="ws-card-head">
                            <span className="ws-card-title">{ActiveIcon && <ActiveIcon size={15} />} {activeMeta.name}</span>
                            <div className="ws-refresh-group">
                                {activeDirectory?.generatedAt && (
                                    <span className="ws-refresh-time">上次刷新 {formatRefreshedAt(activeDirectory.generatedAt)}</span>
                                )}
                                <button type="button" className="ws-refresh-btn" onClick={doRefreshDirectory} disabled={busyDirectory !== null}>
                                    <RefreshCw size={13} className={busyDirectory === activeCategory ? "is-spinning" : ""} /> 刷新
                                </button>
                            </div>
                        </div>
                        <p className="ws-hint">{activeMeta.hint}</p>
                        {activeDirectory?.summary
                            ? <p className="ws-dir-summary">{activeDirectory.summary}</p>
                            : <p className="ws-hint">{activeMeta.emptyHint}</p>}
                        <p className="ws-hint">
                            {activeDirectory
                                ? "内容可随时刷新"
                                : "点击右上角刷新生成"}
                            {activeDirectory?.source === "fallback" ? "（本地兜底内容）" : ""}
                        </p>
                    </div>

                    {editingEntryId && (
                        <div className="ws-card">
                            <div className="ws-card-head">
                                <span className="ws-card-title"><Pencil size={15} /> {editingEntryId === "__new__" ? "添加条目" : "编辑条目"}</span>
                            </div>
                            <div className="ws-dir-form">
                                <input
                                    className="ws-input"
                                    value={entryDraft.name}
                                    onChange={event => setEntryDraft(draft => ({ ...draft, name: event.target.value }))}
                                    placeholder="名称（必填）"
                                />
                                <input
                                    className="ws-input"
                                    value={entryDraft.area}
                                    onChange={event => setEntryDraft(draft => ({ ...draft, area: event.target.value }))}
                                    placeholder="区域/街区"
                                />
                                <select
                                    className="ws-input"
                                    value={entryDraft.ring}
                                    onChange={event => setEntryDraft(draft => ({ ...draft, ring: event.target.value as WorldDirectoryRing }))}
                                >
                                    <option value="nearby">日常圈（步行 15 分钟内）</option>
                                    <option value="usual">常去（30-60 分钟）</option>
                                    <option value="city">城市级（需专门前往）</option>
                                </select>
                                <input
                                    className="ws-input"
                                    value={entryDraft.hours}
                                    onChange={event => setEntryDraft(draft => ({ ...draft, hours: event.target.value }))}
                                    placeholder="营业时间"
                                />
                                <input
                                    className="ws-input"
                                    value={entryDraft.price}
                                    onChange={event => setEntryDraft(draft => ({ ...draft, price: event.target.value }))}
                                    placeholder="价格/人均"
                                />
                                <input
                                    className="ws-input"
                                    value={entryDraft.status}
                                    onChange={event => setEntryDraft(draft => ({ ...draft, status: event.target.value }))}
                                    placeholder="此刻状态（可选）"
                                />
                                <textarea
                                    className="ws-input ws-textarea"
                                    value={entryDraft.note}
                                    onChange={event => setEntryDraft(draft => ({ ...draft, note: event.target.value }))}
                                    placeholder="补充说明（可选）"
                                />
                            </div>
                            <div className="ws-inline-form">
                                <button type="button" className="ws-primary-btn" onClick={saveEntry}>保存</button>
                                <button type="button" className="ws-text-btn" onClick={() => { setEditingEntryId(null); setEntryDraft(EMPTY_ENTRY_DRAFT); }}>取消</button>
                            </div>
                        </div>
                    )}

                    <div className="ws-dir-list">
                        {[...(activeDirectory?.entries ?? [])].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))).map(entry => (
                            <div key={entry.id} className="ws-dir-entry">
                                <div className="ws-dir-entry-head">
                                    <span className="ws-dir-name">{entry.name}</span>
                                    {entry.ring && <span className="ws-tag ws-ring-tag">{WORLD_DIRECTORY_RING_LABELS[entry.ring]}</span>}
                                    {activeCategory && (
                                        <span className="ws-tag ws-district-tag">
                                            {WORLD_DISTRICT_LABELS[resolveEntryDistrict(activeCategory, entry)]}
                                        </span>
                                    )}
                                    {entry.pinned && <span className="ws-tag">常用</span>}
                                    {entry.status && <span className="ws-dir-status">{entry.status}</span>}
                                </div>
                                {(entry.area || entry.hours || entry.price) && (
                                    <p className="ws-dir-meta">{[entry.area, entry.hours, entry.price].filter(Boolean).join(" · ")}</p>
                                )}
                                {entry.tags && entry.tags.length > 0 && (
                                    <div className="ws-dir-tags">
                                        {entry.tags.map(tag => <span key={tag} className="ws-dir-tag">{tag}</span>)}
                                    </div>
                                )}
                                {entry.note && <p className="ws-hint">{entry.note}</p>}
                                <div className="ws-dir-actions">
                                    <button type="button" className="ws-text-btn" onClick={() => togglePin(entry)}>
                                        <Pin size={12} /> {entry.pinned ? "取消常用" : "设为常用"}
                                    </button>
                                    <button type="button" className="ws-text-btn" onClick={() => startEditEntry(entry)}>
                                        <Pencil size={12} /> 编辑
                                    </button>
                                    <button type="button" className="ws-text-btn is-danger" onClick={() => removeEntry(entry)}>
                                        <Trash2 size={12} /> 删除
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>

                    {!editingEntryId && (
                        <button type="button" className="ws-add-btn" onClick={() => startEditEntry(null)}>
                            <Plus size={14} /> 添加条目
                        </button>
                    )}
                        </>
                    )}

                    {view === "settings" && (
                        <>
                    <div className="ws-card">
                        <div className="ws-card-head">
                            <span className="ws-card-title"><Sparkles size={15} /> 总开关</span>
                            <label className="ws-switch">
                                <input
                                    type="checkbox"
                                    checked={state.enabled}
                                    onChange={event => {
                                        updateWorldState(state.groupId, current => ({ ...current, enabled: event.target.checked }));
                                        setNotice(event.target.checked ? "世界动态已开启，会注入聊天" : "世界动态已关闭，不再注入聊天");
                                    }}
                                />
                                <span>{state.enabled ? "开启" : "关闭"}</span>
                            </label>
                        </div>
                        <p className="ws-hint">关闭后聊天里不再出现时间/天气/活动等世界事实，但已有数据会保留。</p>
                    </div>

                    <div className="ws-card">
                        <button
                            type="button"
                            className="ws-card-head ws-collapse-head"
                            onClick={() => setWorldPickerOpen(open => !open)}
                        >
                            <span className="ws-card-title"><Earth size={15} /> 世界</span>
                            <span className="ws-collapse-right">
                                <span className="ws-world-current">{world?.name ?? "选择世界"}</span>
                                <ChevronDown size={14} className={worldPickerOpen ? "is-open" : ""} />
                            </span>
                        </button>
                        {worldPickerOpen && (
                            <div className="ws-world-list ws-world-list-inline">
                                {worlds.map(item => (
                                    <button
                                        key={item.id}
                                        type="button"
                                        className={item.id === worldId ? "ws-world-item is-active" : "ws-world-item"}
                                        onClick={() => {
                                            setWorldId(item.id);
                                            setWorldPickerOpen(false);
                                        }}
                                    >
                                        <span>{item.name}</span>
                                        <span className="ws-world-meta">{item.memberIds.length} 个角色</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>

                    <div className="ws-card">
                        <div className="ws-card-head">
                            <span className="ws-card-title"><Clock size={15} /> 世界时间</span>
                            <span className={timeAware ? "ws-tag" : "ws-tag is-warn"}>{timeAware ? "真实时间" : "虚拟时间"}</span>
                        </div>
                        <p className="ws-now">{formatWorldDateLabel(worldNow)} {formatWorldClock(worldNow)}</p>
                        <p className="ws-hint">
                            {timeAware
                                ? "当前跟随「真实时间感知」开关，使用系统时间。"
                                : "虚拟时间关闭期间不推进。第一次关闭真实时间感知时，请在下方填一个时间。"}
                        </p>
                        {needsVirtualInput && (
                            <div className="ws-inline-form">
                                <input
                                    className="ws-input"
                                    type="datetime-local"
                                    value={virtualDraft}
                                    onChange={event => setVirtualDraft(event.target.value)}
                                />
                                <button type="button" className="ws-primary-btn" onClick={saveVirtualTime} disabled={!virtualDraft}>保存</button>
                                <button type="button" className="ws-text-btn" onClick={() => { alignWorldVirtualNowToSystem(state.groupId); setNotice("已对齐到当前真实时间"); }}>用现在</button>
                            </div>
                        )}
                        {!timeAware && !needsVirtualInput && (
                            <div className="ws-inline-form">
                                <button type="button" className="ws-text-btn" onClick={() => updateWorldState(state.groupId, current => ({ ...current, needsVirtualTimeInput: true }))}>修改虚拟时间</button>
                            </div>
                        )}
                    </div>

                    <div className="ws-card">
                        <div className="ws-card-head">
                            <span className="ws-card-title"><MapPin size={15} /> 城市</span>
                        </div>

                        <div className="ws-city-row">
                            <div className="ws-city-info">
                                <p className="ws-city-label">角色所在城市</p>
                                <p className="ws-hint">{world?.city?.trim() || "未设置（可填真实或虚构城市，用于角色资料与世界观）"}</p>
                            </div>
                            <button type="button" className="ws-text-btn" onClick={() => setEditingCity(value => !value)}>
                                {editingCity ? "取消" : "修改"}
                            </button>
                        </div>
                        {editingCity && (
                            <div className="ws-inline-form">
                                <input className="ws-input" value={cityDraft} onChange={event => setCityDraft(event.target.value)} placeholder="例如：杭州、临川城" />
                                <button type="button" className="ws-primary-btn" onClick={saveCity} disabled={!cityDraft.trim()}>保存</button>
                            </div>
                        )}

                        <div className="ws-city-row">
                            <div className="ws-city-info">
                                <p className="ws-city-label">天气城市</p>
                                <p className="ws-hint">
                                    {state.weatherCity?.trim()
                                        ? state.weatherCity
                                        : `未单独设置，跟随角色城市（${world?.city?.trim() || "未设置"}）`}
                                </p>
                            </div>
                            <button type="button" className="ws-text-btn" onClick={() => setEditingWeatherCity(value => !value)}>
                                {editingWeatherCity ? "取消" : "修改"}
                            </button>
                        </div>
                        {editingWeatherCity && (
                            <>
                                <div className="ws-inline-form">
                                    <input className="ws-input" value={weatherCityDraft} onChange={event => setWeatherCityDraft(event.target.value)} placeholder="输入真实城市名，例如：杭州" />
                                    <button type="button" className="ws-primary-btn" onClick={saveWeatherCity}>保存</button>
                                </div>
                                {/* 已经取过天气的城市可以直接选，多个世界可以共用同一座城市的数据 */}
                                {cachedWeatherCities.length > 0 && (
                                    <div className="ws-inline-form">
                                        {cachedWeatherCities.map(item => (
                                            <button
                                                key={item.city}
                                                type="button"
                                                className="ws-text-btn"
                                                onClick={() => setWeatherCityDraft(item.city)}
                                            >
                                                {item.city}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </>
                        )}
                        <p className="ws-hint">天气城市只用于获取真实天气，不会出现在角色资料里；留空则跟随角色所在城市。</p>
                    </div>

                    <div className="ws-card">
                        <div className="ws-card-head">
                            <span className="ws-card-title"><CloudSun size={15} /> 天气</span>
                            <div className="ws-refresh-group">
                                {todayWeather?.fetchedAt && (
                                    <span className="ws-refresh-time">上次刷新 {formatRefreshedAt(todayWeather.fetchedAt)}</span>
                                )}
                                <button type="button" className="ws-refresh-btn" onClick={doRefreshWeather} disabled={busy === "weather"}>
                                    <RefreshCw size={13} className={busy === "weather" ? "is-spinning" : ""} /> 刷新
                                </button>
                            </div>
                        </div>
                        {todayWeather ? (
                            <div className="ws-weather-today">
                                <div className="ws-weather-today-main">
                                    <span className="ws-weather-today-date">今天 · {formatWorldDateLabel(worldNow)}</span>
                                    <span className="ws-weather-today-text">{weatherSummary(todayWeather)}</span>
                                    {todayWeather.feel && <span className="ws-hint">{todayWeather.feel}</span>}
                                </div>
                                <span className="ws-weather-today-icon">
                                    {(() => {
                                        const Icon = WEATHER_ICONS[todayWeather.kind];
                                        return <Icon size={40} />;
                                    })()}
                                </span>
                            </div>
                        ) : (
                            <p className="ws-hint">还没有天气数据，点右上角刷新获取。</p>
                        )}

                        {todayHourly.length > 0 && (
                            <div className="ws-hourly">
                                <p className="ws-forecast-title">今天逐小时温度</p>
                                <WeatherHourlyCurve hours={todayHourly} currentHour={currentHour} />
                            </div>
                        )}

                        <div className="ws-clothing">
                            <span className="ws-clothing-icon"><Shirt size={22} /></span>
                            <div className="ws-clothing-text">
                                <span className="ws-clothing-title">{clothingAdvice.title}</span>
                                <span className="ws-hint">{clothingAdvice.detail}</span>
                            </div>
                        </div>

                        <div className="ws-inline-form">
                            <button type="button" className="ws-text-btn" onClick={() => beginEditWeather("today")}>手动覆盖今天</button>
                            {state.manualWeather[todayKey] && (
                                <button type="button" className="ws-text-btn" onClick={() => clearManual("today")}>恢复自动</button>
                            )}
                        </div>

                        {editingDay && (
                            <>
                                <p className="ws-hint">手动覆盖：{editingDay === "today" ? "今天" : "明天"}</p>
                                <div className="ws-weather-edit">
                                    <select className="ws-input" value={weatherDraft.kind} onChange={event => setWeatherDraft(draft => ({ ...draft, kind: event.target.value as WorldWeatherKind }))}>
                                        {WEATHER_KINDS.map(kind => (
                                            <option key={kind} value={kind}>{WORLD_WEATHER_KIND_LABELS[kind]}</option>
                                        ))}
                                    </select>
                                    <input className="ws-input" value={weatherDraft.text} onChange={event => setWeatherDraft(draft => ({ ...draft, text: event.target.value }))} placeholder="描述（可选）" />
                                    <input className="ws-input ws-input-small" type="number" value={weatherDraft.tempLow} onChange={event => setWeatherDraft(draft => ({ ...draft, tempLow: event.target.value }))} placeholder="最低" />
                                    <input className="ws-input ws-input-small" type="number" value={weatherDraft.tempHigh} onChange={event => setWeatherDraft(draft => ({ ...draft, tempHigh: event.target.value }))} placeholder="最高" />
                                    <button type="button" className="ws-primary-btn" onClick={saveManualWeather}>保存</button>
                                    <button type="button" className="ws-text-btn" onClick={() => setEditingDay(null)}>取消</button>
                                </div>
                            </>
                        )}

                        <div className="ws-forecast">
                            <p className="ws-forecast-title">未来七天</p>
                            <div className="ws-forecast-scroll">
                                {forecastDays.map((item, index) => {
                                    const Icon = item.weather ? WEATHER_ICONS[item.weather.kind] : Cloud;
                                    const manual = Boolean(state.manualWeather[item.key]);
                                    return (
                                        <div key={item.key} className="ws-forecast-col">
                                            <span className="ws-forecast-day">{item.label}</span>
                                            <span className="ws-forecast-date">{item.date.getMonth() + 1}/{item.date.getDate()}</span>
                                            <span className="ws-forecast-icon"><Icon size={18} /></span>
                                            <span className="ws-forecast-text">{item.weather?.text || "—"}</span>
                                            <span className="ws-forecast-temp">{item.weather ? `${item.weather.tempLow}~${item.weather.tempHigh}°` : "--"}</span>
                                            {manual && <span className="ws-tag is-warn">手动</span>}
                                            {index === 0 && !editingDay && (
                                                <button type="button" className="ws-text-btn ws-forecast-manual" onClick={() => beginEditWeather("tomorrow")}>手动</button>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="ws-temp-curve">
                            <p className="ws-forecast-title">温度曲线</p>
                            <WeatherTempCurve days={forecastDays} />
                            <div className="ws-curve-legend">
                                <span className="ws-curve-legend-high">最高</span>
                                <span className="ws-curve-legend-low">最低</span>
                            </div>
                        </div>
                    </div>
                        </>
                    )}

                    {view === "map" && (
                        <>
                            <WorldCityMap
                                map={mapState}
                                onOpen={openDistrict}
                                onAddDistrict={startDistrictDraft}
                            />
                            {districtDraft && (
                                <div className="ws-card ws-district-form">
                                    <div className="ws-card-head">
                                        <span className="ws-card-title">新增功能圈</span>
                                        <span className="ws-hint">
                                            位于第 {districtDraft.x + 1} 列 · 第 {districtDraft.y + 1} 行
                                        </span>
                                    </div>
                                    <input
                                        className="ws-input"
                                        placeholder="功能圈名称，例如「旧码头文创区」"
                                        value={districtForm.name}
                                        onChange={event => setDistrictForm(prev => ({ ...prev, name: event.target.value }))}
                                    />
                                    <input
                                        className="ws-input"
                                        placeholder="一句话简介（可留空，交给 AI 补全）"
                                        value={districtForm.summary}
                                        onChange={event => setDistrictForm(prev => ({ ...prev, summary: event.target.value }))}
                                    />
                                    <textarea
                                        className="ws-input ws-textarea"
                                        placeholder="详细资料：氛围、主要场所、适合什么时候来……"
                                        value={districtForm.profile}
                                        onChange={event => setDistrictForm(prev => ({ ...prev, profile: event.target.value }))}
                                    />
                                    {districtError && <p className="ws-hint ws-form-error">{districtError}</p>}
                                    <div className="ws-inline-form">
                                        <button
                                            type="button"
                                            className="ws-text-btn"
                                            onClick={handleCompleteDistrict}
                                            disabled={busyDistrictAI}
                                        >
                                            {busyDistrictAI ? "AI 补全中…" : "AI 补全"}
                                        </button>
                                        <button type="button" className="ws-primary-btn" onClick={handleSaveDistrict}>
                                            保存
                                        </button>
                                        <button type="button" className="ws-text-btn" onClick={cancelDistrictDraft}>
                                            取消
                                        </button>
                                    </div>
                                </div>
                            )}
                        </>
                    )}

                    {view === "district" && activeDistrictId && (
                        <WorldMapView
                            map={mapState}
                            districtId={activeDistrictId}
                            onAddPlaceAt={handleAddPlaceAt}
                            onCompletePlace={handleCompletePlace}
                            onGeneratePlaces={handleGeneratePlaces}
                            onAddGeneratedPlaces={handleAddGeneratedPlaces}
                            onUpdatePlace={handleUpdatePlace}
                            onDeletePlace={handleDeletePlace}
                            basicConfigured={Boolean(activeDistrictId && mapState?.basicConfiguredAt?.[activeDistrictId])}
                            basicBusy={busyBasics}
                            onConfigureBasics={handleConfigureBasics}
                            presences={presences}
                            onOpenGuide={place => {
                                if (!place.guideRef) return;
                                setGuideTarget(place.guideRef);
                                setGuideOpen(true);
                            }}
                        />
                    )}

                    {view === "districts" && (
                        <>
                            {(mapState?.districts ?? []).length > 0 ? (
                                <div className="ws-category-grid">
                                    {(mapState?.districts ?? []).map(district => {
                                        const count = mapState?.places.filter(place =>
                                            (place.districtId ?? "campus") === district.id).length ?? 0;
                                        return (
                                            <button
                                                key={district.id}
                                                type="button"
                                                className="ws-category-card"
                                                onClick={() => openDistrict(district.id)}
                                            >
                                                <span className="ws-category-icon ws-district-icon">
                                                    {district.custom
                                                        ? (district.name.slice(0, 1) || "圈")
                                                        : WORLD_DISTRICT_LABELS[district.kind].slice(0, 1)}
                                                </span>
                                                <span className="ws-category-top">
                                                    <span className="ws-category-name">{district.name}</span>
                                                    <span className="ws-category-count">{count} 处</span>
                                                </span>
                                                <span className="ws-category-summary">
                                                    {district.travelMinutes ? `车程 ${district.travelMinutes} 分钟` : "日常圈"}
                                                    {district.summary ? ` · ${district.summary}` : ""}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            ) : (
                                <p className="ws-hint">还没有城市圈子。点「城市地图」进去建立圈子。</p>
                            )}
                            {(mapState?.places.length ?? 0) > 0 && (
                                <button
                                    type="button"
                                    className="ws-text-btn is-danger ws-clear-places"
                                    onClick={handleClearPlaces}
                                >
                                    清空所有地点
                                </button>
                            )}
                        </>
                    )}

                    {view === "home" && (
                        <>
                    <div className="ws-card">
                        <div className="ws-card-head">
                            <span className="ws-card-title"><CalendarDays size={15} /> 本周世界动态</span>
                            <div className="ws-refresh-group">
                                {weekly?.generatedAt && (
                                    <span className="ws-refresh-time">上次刷新 {formatRefreshedAt(weekly.generatedAt)}</span>
                                )}
                                <button type="button" className="ws-refresh-btn" onClick={doRefreshWeekly} disabled={busy === "weekly"}>
                                    <RefreshCw size={13} className={busy === "weekly" ? "is-spinning" : ""} /> 刷新
                                </button>
                            </div>
                        </div>
                        <p className="ws-hint">{weekly ? "内容可随时刷新" : "还没有生成，点刷新"}{weekly?.source === "fallback" ? "（本地兜底内容）" : ""}</p>

                        <WorldMonthCalendar todayKey={todayKey} />

                        {weekly?.events?.length ? (
                            <div className="ws-section">
                                <h4>生活圈活动</h4>
                                {weekly.events.map(event => (
                                    <div key={event.id} className="ws-event-row">
                                        <span className="ws-event-title">{event.title}</span>
                                        <span className="ws-event-meta">
                                            {[event.date === todayKey ? "今天" : event.date === tomorrowKey ? "明天" : event.date, event.time, event.place].filter(Boolean).join(" · ")}
                                        </span>
                                        {event.note && <p className="ws-hint">{event.note}</p>}
                                    </div>
                                ))}
                            </div>
                        ) : null}

                        {guidePlans ? (
                            <div className="ws-section">
                                <div className="ws-section-head">
                                    <h4>周末安排</h4>
                                    <button
                                        type="button"
                                        className="ws-text-btn"
                                        onClick={() => {
                                            setGuideTarget(null);
                                            setGuideTab("routes");
                                            setGuideOpen(true);
                                        }}
                                    >
                                        查看全部
                                    </button>
                                </div>
                                {guidePlans.slice(0, 2).map(plan => (
                                    <div key={plan.id} className="ws-event-row">
                                        <span className="ws-event-title">{plan.title}</span>
                                        <span className="ws-event-meta">
                                            {[plan.subtitle, plan.durationLabel, plan.budgetLabel]
                                                .filter(Boolean)
                                                .join(" · ")}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        ) : null}

                        {guideEvents?.events.length ? (
                            <div className="ws-section">
                                <div className="ws-section-head">
                                    <h4>城市指南活动</h4>
                                    <button
                                        type="button"
                                        className="ws-text-btn"
                                        onClick={() => {
                                            setGuideTarget(null);
                                            setGuideTab("events");
                                            setGuideOpen(true);
                                        }}
                                    >
                                        查看全部
                                    </button>
                                </div>
                                {guideEvents.events.slice(0, 3).map(event => (
                                    <div key={event.id} className="ws-event-row">
                                        <span className="ws-event-title">{event.title}</span>
                                        <span className="ws-event-meta">
                                            {[getCityGuideEventKindLabel(event.kind), event.dateLabel, event.timeLabel, event.place]
                                                .filter(Boolean)
                                                .join(" · ")}
                                        </span>
                                        {event.reason && <p className="ws-hint">{event.reason}</p>}
                                    </div>
                                ))}
                            </div>
                        ) : null}

                        {weeklyShops.length ? (
                            <div className="ws-section">
                                <h4>场所</h4>
                                {weeklyShops.map(shop => (
                                    <div key={shop.name} className="ws-shop-row">
                                        <span>{shop.name}</span>
                                        <span className="ws-shop-status">{shop.status}</span>
                                    </div>
                                ))}
                            </div>
                        ) : null}

                        {weekly?.microChanges?.length ? (
                            <div className="ws-section">
                                <h4>微小变化</h4>
                                <ul className="ws-list">
                                    {weekly.microChanges.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}
                                </ul>
                            </div>
                        ) : null}

                        {state.lifeDetails.length ? (
                            <div className="ws-section">
                                <h4>日常</h4>
                                <ul className="ws-list">
                                    {state.lifeDetails.map(item => <li key={item.label}><strong>{item.label}：</strong>{item.value}</li>)}
                                </ul>
                            </div>
                        ) : null}
                    </div>

                    <div className="ws-card">
                        <div className="ws-card-head">
                            <span className="ws-card-title"><Thermometer size={15} /> 注入预览</span>
                            <button type="button" className="ws-refresh-btn" onClick={copyBrief}>
                                {copied ? <Check size={13} /> : <Copy size={13} />} 复制
                            </button>
                        </div>
                        <div className="ws-preview-controls">
                            <select className="ws-input" value={previewChannel} onChange={event => setPreviewChannel(event.target.value as "online" | "offline")}>
                                <option value="online">线上</option>
                                <option value="offline">线下</option>
                            </select>
                            <select className="ws-input" value={previewOccasion} onChange={event => setPreviewOccasion(event.target.value as WorldSceneOccasion)}>
                                {OCCASION_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                            </select>
                            <select className="ws-input" value={previewIntent} onChange={event => setPreviewIntent(event.target.value as WorldSceneIntent)}>
                                {INTENT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                            </select>
                            <input className="ws-input ws-input-small" type="number" min={2} max={50} value={previewPeople} onChange={event => setPreviewPeople(Math.max(2, Math.min(50, Number(event.target.value) || 2)))} />
                        </div>
                        <pre className="ws-brief">{previewBrief || "当前世界已关闭世界动态，或还没有数据。"}</pre>
                    </div>
                        </>
                    )}
                </div>
            </PageShell>
            {(view === "home" || view === "districts" || view === "map" || view === "district") && (
                <nav className="ws-tabbar">
                    <button
                        type="button"
                        className={view === "home" ? "ws-tab is-active" : "ws-tab"}
                        onClick={() => setView("home")}
                    >
                        <CalendarDays size={18} />
                        <span>本周世界动态</span>
                    </button>
                    <button
                        type="button"
                        className={view === "districts" || view === "district" ? "ws-tab is-active" : "ws-tab"}
                        onClick={openDistricts}
                    >
                        <Compass size={18} />
                        <span>城市圈</span>
                    </button>
                    <button
                        type="button"
                        className={view === "map" ? "ws-tab is-active" : "ws-tab"}
                        onClick={openMap}
                    >
                        <Map size={18} />
                        <span>城市地图</span>
                    </button>
                    <button
                        type="button"
                        className="ws-tab"
                        onClick={() => {
                            setGuideTarget(null);
                            setGuideTab(null);
                            setGuideOpen(true);
                        }}
                    >
                        <MapPinned size={18} />
                        <span>城市指南</span>
                    </button>
                </nav>
            )}
        </section>
    );
}
