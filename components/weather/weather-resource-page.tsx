"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
    Cloud,
    CloudFog,
    CloudLightning,
    CloudRain,
    CloudSun,
    Haze,
    MapPin,
    RefreshCw,
    Search,
    Shirt,
    Snowflake,
    Sun,
    Wind,
    X,
} from "lucide-react";
import { WeatherHourlyCurve } from "@/components/world-state/weather-hourly-curve";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import {
    CHARACTER_WORLDS_UPDATED_EVENT,
    loadCharacterWorldGroups,
    type CharacterWorldGroup,
} from "@/lib/character-world-storage";
import {
    addWeatherBookmarkCity,
    loadPlaceWeatherMap,
    loadWeatherBookmarkCities,
    normalizePlaceWeatherKey,
    removeWeatherBookmarkCity,
    resolveCharacterCityName,
    resolveWorldWeatherCity,
    saveWeatherBookmarkCities,
    setPlaceWeatherCity,
    WEATHER_BOOKMARKS_UPDATED_EVENT,
    WEATHER_PLACE_MAP_UPDATED_EVENT,
} from "@/lib/weather-resource-store";
import {
    buildClothingAdvice,
    refreshRealCityWeather,
    refreshWorldWeather,
    resolveHourlyWeather,
    searchRealCities,
    type RealCitySearchResult,
} from "@/lib/world-state-weather";
import { updateWorldState } from "@/lib/world-state-storage";
import {
    CITY_WEATHER_UPDATED_EVENT,
    listCachedCities,
    loadCityWeather,
    resolveCityCurrentWeather,
    type CityCurrentWeather,
    type CityWeatherEntry,
} from "@/lib/world-weather-city-store";
import type { WorldWeatherKind } from "@/lib/world-state-types";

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

function pad2(value: number): string {
    return value < 10 ? `0${value}` : `${value}`;
}

function dateKeyOf(date: Date): string {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatDateLabel(dateKey: string): string {
    const [year, month, day] = dateKey.split("-").map(Number);
    if (!year || !month || !day) return dateKey;
    const date = new Date(year, month - 1, day);
    return `${month}月${day}日 ${WEEKDAY_LABELS[date.getDay()]}`;
}

function formatUpdatedAt(iso?: string): string {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
    return date.toDateString() === new Date().toDateString()
        ? `今天 ${time}`
        : `${date.getMonth() + 1}-${date.getDate()} ${time}`;
}

function dedupeCities(cities: string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const city of cities) {
        const name = city.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(name);
    }
    return result;
}

/** 初始城市列表：收藏城市；没有收藏时用已缓存的城市与已映射城市。 */
function initialBookmarks(): string[] {
    const stored = loadWeatherBookmarkCities();
    if (stored.length > 0) return stored;
    return dedupeCities([
        ...listCachedCities().map(entry => entry.city),
        ...Object.values(loadPlaceWeatherMap()),
    ]);
}

function sameCityName(left: string, right: string): boolean {
    return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function buildForecastDays(entry: CityWeatherEntry | null, todayKey: string) {
    if (!entry) return [];
    const [year, month, day] = todayKey.split("-").map(Number);
    if (!year || !month || !day) return [];
    return Array.from({ length: 7 }, (_, index) => {
        const date = new Date(year, month - 1, day + index + 1);
        const key = dateKeyOf(date);
        return {
            key,
            date,
            label: index === 0 ? "明天" : WEEKDAY_LABELS[date.getDay()],
            weather: entry.days[key] ?? null,
        };
    });
}

export function WeatherResourcePage({ onNotice }: { onNotice?: (msg: string) => void }) {
    const [characters, setCharacters] = useState<Character[]>(() => loadCharacters());
    const [worlds, setWorlds] = useState<CharacterWorldGroup[]>(() => loadCharacterWorldGroups());
    const [bookmarks, setBookmarks] = useState<string[]>(() => initialBookmarks());
    const [placeMappings, setPlaceMappings] = useState<Record<string, string>>(() => loadPlaceWeatherMap());
    const [selectedCity, setSelectedCity] = useState<string>(() => initialBookmarks()[0] ?? "");
    const [entries, setEntries] = useState<Record<string, CityWeatherEntry>>(() => {
        const map: Record<string, CityWeatherEntry> = {};
        for (const city of initialBookmarks()) {
            const entry = loadCityWeather(city);
            if (entry) map[city] = entry;
        }
        return map;
    });
    const [loading, setLoading] = useState<Record<string, boolean>>({});
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [query, setQuery] = useState("");
    const [searching, setSearching] = useState(false);
    const [results, setResults] = useState<RealCitySearchResult[]>([]);
    const [searchError, setSearchError] = useState("");
    const inFlightRef = useRef<Map<string, Promise<void>>>(new Map());

    const syncFromStores = useCallback(() => {
        setCharacters(loadCharacters());
        setWorlds(loadCharacterWorldGroups());
        const placeMap = loadPlaceWeatherMap();
        setPlaceMappings(placeMap);
        const stored = loadWeatherBookmarkCities();
        setBookmarks(stored);
        setEntries(prev => {
            const next: Record<string, CityWeatherEntry> = {};
            const cities = new Set([...stored, ...Object.values(placeMap), ...Object.keys(prev)]);
            for (const city of cities) {
                const entry = loadCityWeather(city);
                if (entry) next[city] = entry;
            }
            return next;
        });
    }, []);

    const refreshCity = useCallback(async (city: string, force = false): Promise<void> => {
        const name = city.trim();
        if (!name) return;
        if (!force) {
            const existing = inFlightRef.current.get(name);
            if (existing) return existing;
        }
        const task = (async () => {
            setLoading(prev => ({ ...prev, [name]: true }));
            setErrors(prev => {
                if (!(name in prev)) return prev;
                const next = { ...prev };
                delete next[name];
                return next;
            });
            try {
                const result = await refreshRealCityWeather(name, { force });
                const entry = result.entry ?? loadCityWeather(name);
                if (entry) setEntries(prev => ({ ...prev, [name]: entry }));
                if (result.error) {
                    setErrors(prev => ({ ...prev, [name]: result.error ?? "获取天气失败" }));
                } else if (force) {
                    onNotice?.(`${name} 天气已更新`);
                }
            } catch (err) {
                setErrors(prev => ({ ...prev, [name]: err instanceof Error ? err.message : String(err) }));
            } finally {
                setLoading(prev => {
                    if (!prev[name]) return prev;
                    const next = { ...prev };
                    delete next[name];
                    return next;
                });
            }
        })();
        inFlightRef.current.set(name, task);
        try {
            await task;
        } finally {
            if (inFlightRef.current.get(name) === task) inFlightRef.current.delete(name);
        }
    }, [onNotice]);

    // 进入页面时刷新列表与缓存天气（缓存 1 小时内不会重复请求）
    const didInitRefresh = useRef(false);
    useEffect(() => {
        const handleUpdate = () => syncFromStores();
        window.addEventListener(CHARACTER_WORLDS_UPDATED_EVENT, handleUpdate);
        window.addEventListener(WEATHER_BOOKMARKS_UPDATED_EVENT, handleUpdate);
        window.addEventListener(WEATHER_PLACE_MAP_UPDATED_EVENT, handleUpdate);
        window.addEventListener(CITY_WEATHER_UPDATED_EVENT, handleUpdate);
        return () => {
            window.removeEventListener(CHARACTER_WORLDS_UPDATED_EVENT, handleUpdate);
            window.removeEventListener(WEATHER_BOOKMARKS_UPDATED_EVENT, handleUpdate);
            window.removeEventListener(WEATHER_PLACE_MAP_UPDATED_EVENT, handleUpdate);
            window.removeEventListener(CITY_WEATHER_UPDATED_EVENT, handleUpdate);
        };
    }, [syncFromStores]);

    useEffect(() => {
        if (didInitRefresh.current) return;
        didInitRefresh.current = true;
        const cities = initialBookmarks();
        if (cities.length === 0) return;
        // 首次从世界天气已缓存城市初始化收藏列表，避免后续事件刷新时丢失
        if (loadWeatherBookmarkCities().length === 0) {
            saveWeatherBookmarkCities(cities);
        }
        void Promise.all(cities.map(city => refreshCity(city)));
    }, [refreshCity]);

    // 页面打开期间每过 1 小时自动刷新一次收藏城市与城市映射的现实城市
    useEffect(() => {
        const timer = window.setInterval(() => {
            const cities = dedupeCities([...bookmarks, ...Object.values(placeMappings)]);
            for (const city of cities) {
                void refreshCity(city, true);
            }
        }, 60 * 60 * 1000);
        return () => window.clearInterval(timer);
    }, [bookmarks, placeMappings, refreshCity]);

    const selectedEntry = selectedCity ? entries[selectedCity] ?? null : null;
    const current = useMemo<CityCurrentWeather | null>(
        () => (selectedEntry ? resolveCityCurrentWeather(selectedEntry) : null),
        [selectedEntry],
    );
    const hourly = useMemo(() => (current ? resolveHourlyWeather(current.day) : []), [current]);
    const clothing = useMemo(() => buildClothingAdvice(current?.day ?? null), [current]);
    const forecastDays = useMemo(
        () => (current ? buildForecastDays(selectedEntry, current.dateKey) : []),
        [selectedEntry, current],
    );
    const CurrentIcon = current ? WEATHER_ICONS[current.kind] ?? Cloud : Cloud;
    const selectedLoading = Boolean(selectedCity && loading[selectedCity]);
    const selectedError = selectedCity ? errors[selectedCity] : "";

    const handleSearch = async (event?: FormEvent) => {
        event?.preventDefault();
        const keyword = query.trim();
        if (!keyword || searching) return;
        setSearching(true);
        setSearchError("");
        setResults([]);
        try {
            const found = await searchRealCities(keyword, 6);
            setResults(found);
            if (found.length === 0) setSearchError("没有找到匹配的城市，换个写法试试（如：杭州、Tokyo）");
        } catch (err) {
            setSearchError(err instanceof Error ? err.message : "搜索失败，请稍后重试");
        } finally {
            setSearching(false);
        }
    };

    const handleAddCity = (city: string) => {
        const name = city.trim();
        if (!name) return;
        const existing = bookmarks.find(item => item.trim().toLowerCase() === name.toLowerCase());
        const target = existing ?? name;
        if (!existing) {
            const next = addWeatherBookmarkCity(name);
            setBookmarks(next);
        }
        setSelectedCity(target);
        setResults([]);
        setSearchError("");
        setQuery("");
        void refreshCity(target);
    };

    const handleRemoveCity = (city: string) => {
        const next = removeWeatherBookmarkCity(city);
        setBookmarks(next);
        setEntries(prev => {
            if (!(city in prev)) return prev;
            const copy = { ...prev };
            delete copy[city];
            return copy;
        });
        if (selectedCity === city) setSelectedCity(next[0] ?? "");
    };

    const handleSelectCity = (city: string) => {
        setSelectedCity(city);
        void refreshCity(city);
    };

    /** 给一个城市（角色所在地 / 世界城市）绑定现实城市：同城角色和同名世界城市共用，自动同步 */
    const handleMapPlace = (placeName: string, city: string) => {
        const place = placeName.trim();
        if (!place) return;
        setPlaceWeatherCity(place, city);
        setPlaceMappings(loadPlaceWeatherMap());
        const name = city.trim();
        const key = normalizePlaceWeatherKey(place);
        // 受影响的世界：世界城市同名，或有角色所在城市同名
        const affectedWorlds = loadCharacterWorldGroups().filter(group => {
            if (normalizePlaceWeatherKey(group.city || "") === key) return true;
            return group.memberIds.some(id => normalizePlaceWeatherKey(resolveCharacterCityName(id)) === key);
        });
        const resyncWorlds = () => {
            for (const group of affectedWorlds) {
                if (name && !sameCityName(resolveWorldWeatherCity(group), name)) continue;
                updateWorldState(group.id, current => ({ ...current, weather: {} }));
                void refreshWorldWeather(group.id).catch(() => {});
            }
        };
        if (!name) {
            resyncWorlds();
            return;
        }
        if (!bookmarks.some(item => sameCityName(item, name))) {
            setBookmarks(addWeatherBookmarkCity(name));
        }
        if (!selectedCity) setSelectedCity(name);
        // 先拉取该城市天气写入城市缓存，再让受影响世界的动态按新映射同步
        void refreshCity(name).then(resyncWorlds).catch(() => {});
    };

    return (
        <div className="weather-resource-page">
            <div className="ws-card">
                <div className="ws-card-head">
                    <span className="ws-card-title"><Search size={15} /> 添加现实城市</span>
                </div>
                <form className="wx-search-form" onSubmit={handleSearch}>
                    <input
                        className="ws-input"
                        value={query}
                        onChange={event => setQuery(event.target.value)}
                        placeholder="输入真实城市名，如：杭州、成都"
                        aria-label="搜索真实城市"
                    />
                    <button
                        type="submit"
                        className="ws-primary-btn"
                        disabled={searching || !query.trim()}
                    >
                        {searching ? "搜索中…" : "搜索"}
                    </button>
                </form>
                {searchError && <p className="ws-hint wx-error">{searchError}</p>}
                {results.length > 0 && (
                    <div className="wx-search-results">
                        {results.map(item => {
                            const added = bookmarks.some(city => city.trim().toLowerCase() === item.name.trim().toLowerCase());
                            return (
                                <div key={`${item.name}-${item.latitude}-${item.longitude}`} className="wx-search-row">
                                    <div className="wx-search-info">
                                        <span className="wx-search-name">{item.name}</span>
                                        <span className="ws-hint">{[item.admin1, item.country].filter(Boolean).join(" · ") || "—"}</span>
                                    </div>
                                    <button type="button" className="ws-text-btn" onClick={() => handleAddCity(item.name)}>
                                        {added ? "查看" : "添加"}
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                )}
                <p className="ws-hint">城市天气来自 Open-Meteo，按城市缓存 1 小时。</p>
            </div>

            {bookmarks.length > 0 ? (
                <>
                    <div className="wx-city-bar" role="tablist" aria-label="已添加城市">
                        {bookmarks.map(city => {
                            const entry = entries[city] ?? null;
                            const info = entry ? resolveCityCurrentWeather(entry) : null;
                            const isActive = city === selectedCity;
                            return (
                                <button
                                    key={city}
                                    type="button"
                                    role="tab"
                                    aria-selected={isActive}
                                    className={`wx-city-chip${isActive ? " is-active" : ""}`}
                                    onClick={() => handleSelectCity(city)}
                                >
                                    <span className="wx-city-chip-name">{city}</span>
                                    <span className="wx-city-chip-temp">
                                        {info ? `${info.temp}°` : loading[city] ? "…" : "--"}
                                    </span>
                                </button>
                            );
                        })}
                    </div>

                    {selectedCity && (
                        <div className="ws-card">
                            <div className="ws-card-head">
                                <span className="ws-card-title">
                                    <MapPin size={15} /> {selectedCity}
                                    {selectedEntry?.place && (
                                        <span className="wx-current-place">{selectedEntry.place}</span>
                                    )}
                                </span>
                                <div className="ws-refresh-group">
                                    {selectedEntry?.fetchedAt && (
                                        <span className="ws-refresh-time">更新于 {formatUpdatedAt(selectedEntry.fetchedAt)}</span>
                                    )}
                                    <button
                                        type="button"
                                        className="ws-refresh-btn"
                                        onClick={() => void refreshCity(selectedCity, true)}
                                        disabled={selectedLoading}
                                    >
                                        <RefreshCw size={13} className={selectedLoading ? "is-spinning" : ""} /> 刷新
                                    </button>
                                    <button
                                        type="button"
                                        className="ws-refresh-btn wx-remove-btn"
                                        onClick={() => handleRemoveCity(selectedCity)}
                                        aria-label={`移除${selectedCity}`}
                                        title="从列表移除"
                                    >
                                        <X size={13} />
                                    </button>
                                </div>
                            </div>

                            {selectedError && (
                                <p className="ws-hint wx-error">
                                    {selectedError}{selectedEntry ? "（显示上次缓存）" : ""}
                                </p>
                            )}

                            {selectedEntry && current ? (
                                <>
                                    <div className="ws-weather-today">
                                        <div className="ws-weather-today-main">
                                            <span className="ws-weather-today-date">
                                                今天 · {formatDateLabel(current.dateKey)} · 当地 {pad2(current.hour)}:00
                                            </span>
                                            <span className="ws-weather-today-text">
                                                {current.text} · 此刻 {current.temp}°C
                                            </span>
                                            <span className="ws-hint">
                                                全天 {current.day.tempLow}~{current.day.tempHigh}°C
                                                {current.day.feel ? ` · ${current.day.feel}` : ""}
                                            </span>
                                        </div>
                                        <span className="ws-weather-today-icon">
                                            <CurrentIcon size={42} />
                                        </span>
                                    </div>

                                    {hourly.length > 0 && (
                                        <div className="ws-hourly">
                                            <p className="ws-forecast-title">今天逐小时温度</p>
                                            <WeatherHourlyCurve hours={hourly} currentHour={current.hour} />
                                        </div>
                                    )}

                                    <div className="ws-clothing">
                                        <span className="ws-clothing-icon"><Shirt size={22} /></span>
                                        <div className="ws-clothing-text">
                                            <span className="ws-clothing-title">{clothing.title}</span>
                                            <span className="ws-hint">{clothing.detail}</span>
                                        </div>
                                    </div>

                                    <div className="ws-forecast">
                                        <p className="ws-forecast-title">未来七天</p>
                                        <div className="ws-forecast-scroll">
                                            {forecastDays.map(item => {
                                                const Icon = item.weather ? WEATHER_ICONS[item.weather.kind] : Cloud;
                                                return (
                                                    <div key={item.key} className="ws-forecast-col">
                                                        <span className="ws-forecast-day">{item.label}</span>
                                                        <span className="ws-forecast-date">{item.date.getMonth() + 1}/{item.date.getDate()}</span>
                                                        <span className="ws-forecast-icon"><Icon size={18} /></span>
                                                        <span className="ws-forecast-text">{item.weather?.text || "—"}</span>
                                                        <span className="ws-forecast-temp">
                                                            {item.weather ? `${item.weather.tempLow}~${item.weather.tempHigh}°` : "--"}
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>
                                </>
                            ) : selectedLoading ? (
                                <p className="ws-hint">正在获取天气…</p>
                            ) : (
                                <p className="ws-hint">暂时没有天气数据，点击右上角刷新重试。</p>
                            )}
                        </div>
                    )}
                </>
            ) : (
                <div className="ws-card">
                    <p className="ws-hint">还没有添加城市。搜索并添加一个现实城市，就能查看当前天气、逐小时、穿衣建议和未来七天。</p>
                </div>
            )}

            <div className="ws-card">
                <div className="ws-card-head">
                    <span className="ws-card-title"><MapPin size={15} /> 世界城市 → 真实城市</span>
                </div>
                <p className="ws-hint">
                    同一城市（世界城市或角色所在地同名）共用一个现实城市映射，一个城市只能绑定一个现实城市。世界级天气（世界动态、日记簿顶部）优先跟随世界城市的映射；绑定后同名的角色所在地也会自动跟随。
                </p>
                {worlds.length === 0 ? (
                    <p className="ws-hint">还没有世界。</p>
                ) : (
                    <div className="wx-char-list">
                        {worlds.map(world => {
                            const worldCity = world.city?.trim() || "";
                            const mappedCity = worldCity ? (placeMappings[normalizePlaceWeatherKey(worldCity)]?.trim() || "") : "";
                            const mappedEntry = mappedCity ? entries[mappedCity] ?? loadCityWeather(mappedCity) : null;
                            const mappedInfo = mappedEntry ? resolveCityCurrentWeather(mappedEntry) : null;
                            const options = mappedCity && !bookmarks.some(city => sameCityName(city, mappedCity))
                                ? [mappedCity, ...bookmarks]
                                : bookmarks;
                            return (
                                <div key={world.id} className="wx-char-row">
                                    <span className="wx-char-avatar">
                                        {world.name.trim().slice(0, 1) || "世"}
                                    </span>
                                    <div className="wx-char-info">
                                        <span className="wx-char-name">{world.name}</span>
                                        <span className="ws-hint">
                                            世界城市：{worldCity || "未设置（先在角色设定里填写）"}
                                        </span>
                                        {mappedCity && (
                                            <span className="wx-char-mapped">
                                                映射到 {mappedCity}
                                                {mappedInfo ? ` · ${mappedInfo.text} ${mappedInfo.temp}°` : "（天气获取中）"}
                                            </span>
                                        )}
                                    </div>
                                    <select
                                        className="ws-input wx-char-select"
                                        value={mappedCity}
                                        onChange={event => handleMapPlace(worldCity, event.target.value)}
                                        disabled={!worldCity}
                                        aria-label={`${world.name} 对应的真实城市`}
                                    >
                                        <option value="">不绑定</option>
                                        {options.map(city => (
                                            <option key={city} value={city}>{city}</option>
                                        ))}
                                    </select>
                                </div>
                            );
                        })}
                    </div>
                )}
                {bookmarks.length === 0 && worlds.length > 0 && (
                    <p className="ws-hint">先在上方添加至少一个现实城市，再回来为世界选择。</p>
                )}
            </div>

            <div className="ws-card">
                <div className="ws-card-head">
                    <span className="ws-card-title"><MapPin size={15} /> 角色所在地 → 真实城市</span>
                </div>
                <p className="ws-hint">
                    按角色所在地绑定现实城市（架空地名不会自动匹配；未填写所在地时跟随所在世界的城市）。同一城市的角色自动共用同一个现实城市，修改任意一个即可全部生效，不能出现一个城市绑定两个现实城市。
                </p>
                {characters.length === 0 ? (
                    <p className="ws-hint">还没有角色。</p>
                ) : (
                    <div className="wx-char-list">
                        {characters.map(character => {
                            const group = worlds.find(item => item.memberIds.includes(character.id));
                            const cityName = character.location?.trim() || group?.city?.trim() || "";
                            const mappedCity = cityName ? (placeMappings[normalizePlaceWeatherKey(cityName)]?.trim() || "") : "";
                            const mappedEntry = mappedCity ? entries[mappedCity] ?? loadCityWeather(mappedCity) : null;
                            const mappedInfo = mappedEntry ? resolveCityCurrentWeather(mappedEntry) : null;
                            const options = mappedCity && !bookmarks.some(city => sameCityName(city, mappedCity))
                                ? [mappedCity, ...bookmarks]
                                : bookmarks;
                            return (
                                <div key={character.id} className="wx-char-row">
                                    <span className="wx-char-avatar">
                                        {character.avatar
                                            ? <img src={character.avatar} alt="" />
                                            : (character.name.trim().slice(0, 1) || "?")}
                                    </span>
                                    <div className="wx-char-info">
                                        <span className="wx-char-name">{character.name}</span>
                                        <span className="ws-hint">
                                            {group
                                                ? `${group.name} · 所在地：${cityName || "未设置"}`
                                                : `所在地：${cityName || "未设置"}`}
                                        </span>
                                        {mappedCity && (
                                            <span className="wx-char-mapped">
                                                映射到 {mappedCity}
                                                {mappedInfo ? ` · ${mappedInfo.text} ${mappedInfo.temp}°` : "（天气获取中）"}
                                            </span>
                                        )}
                                    </div>
                                    <select
                                        className="ws-input wx-char-select"
                                        value={mappedCity}
                                        onChange={event => handleMapPlace(cityName, event.target.value)}
                                        disabled={!cityName}
                                        aria-label={`${character.name} 对应城市的真实城市`}
                                    >
                                        <option value="">不绑定</option>
                                        {options.map(city => (
                                            <option key={city} value={city}>{city}</option>
                                        ))}
                                    </select>
                                </div>
                            );
                        })}
                    </div>
                )}
                {bookmarks.length === 0 && characters.length > 0 && (
                    <p className="ws-hint">先在上方添加至少一个现实城市，再回到这里为角色选择。</p>
                )}
            </div>
        </div>
    );
}
