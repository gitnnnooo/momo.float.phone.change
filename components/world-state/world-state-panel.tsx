"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, Check, ChevronDown, Clock, CloudSun, Copy, MapPin, RefreshCw, Sparkles, Thermometer } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import {
    CHARACTER_WORLDS_UPDATED_EVENT,
    loadCharacterWorldGroups,
    updateCharacterWorldCity,
    type CharacterWorldGroup,
} from "@/lib/character-world-storage";
import { kvGet, kvSet } from "@/lib/kv-db";
import { loadChatAppSettings } from "@/lib/chat-storage";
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
    clearManualWorldWeather,
    refreshWorldWeather,
    setManualWorldWeather,
} from "@/lib/world-state-weather";
import { refreshWorldWeekly, WORLD_WEEKLY_TTL_MS } from "@/lib/world-state-weekly";
import { buildWorldStateBrief, resolveWorldBriefScene, type WorldSceneIntent, type WorldSceneOccasion } from "@/lib/world-state-brief";
import type { WorldState, WorldWeather, WorldWeatherKind } from "@/lib/world-state-types";
import { WORLD_WEATHER_KIND_LABELS } from "@/lib/world-state-types";

const WORLD_STATE_WORLD_KEY = "ai_phone_world_state_world_v1";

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

function toLocalInput(iso: string | null): string {
    const date = iso ? new Date(iso) : new Date();
    if (Number.isNaN(date.getTime())) return "";
    const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatRemaining(iso: string): string {
    const target = new Date(iso).getTime();
    if (!Number.isFinite(target)) return "已可刷新";
    const diff = target - Date.now();
    if (diff <= 0) return "已可刷新";
    const minutes = Math.ceil(diff / 60000);
    return `冷却中，约 ${minutes} 分钟后可刷新`;
}

function weatherSummary(weather: WorldWeather | null): string {
    if (!weather) return "还没有天气数据";
    return `${weather.text || WORLD_WEATHER_KIND_LABELS[weather.kind]} ${weather.tempLow}~${weather.tempHigh}°C`;
}

export function WorldStateApp({ onClose }: { onClose: () => void }) {
    const [worlds, setWorlds] = useState<CharacterWorldGroup[]>(() => loadCharacterWorldGroups());
    const [worldId, setWorldId] = useState<string>(() => kvGet(WORLD_STATE_WORLD_KEY) || loadCharacterWorldGroups()[0]?.id || "");
    const [showWorldPicker, setShowWorldPicker] = useState(false);
    const [state, setState] = useState<WorldState>(() => loadWorldState(kvGet(WORLD_STATE_WORLD_KEY) || loadCharacterWorldGroups()[0]?.id || ""));
    const [busy, setBusy] = useState<"" | "weather" | "weekly">("");
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");
    const [virtualDraft, setVirtualDraft] = useState("");
    const [editingDay, setEditingDay] = useState<"today" | "tomorrow" | null>(null);
    const [weatherDraft, setWeatherDraft] = useState<{ kind: WorldWeatherKind; tempLow: string; tempHigh: string; text: string }>({ kind: "cloudy", tempLow: "18", tempHigh: "26", text: "" });
    const [cityDraft, setCityDraft] = useState("");
    const [editingCity, setEditingCity] = useState(false);
    const [previewChannel, setPreviewChannel] = useState<"online" | "offline">("online");
    const [previewOccasion, setPreviewOccasion] = useState<WorldSceneOccasion>("unspecified");
    const [previewIntent, setPreviewIntent] = useState<WorldSceneIntent>("idle");
    const [previewPeople, setPreviewPeople] = useState(2);
    const [copied, setCopied] = useState(false);

    const world = worlds.find(item => item.id === worldId) ?? worlds[0] ?? null;
    const timeAware = loadChatAppSettings().timeAware !== false;
    const worldNow = useMemo(() => resolveWorldNow(state), [state]);
    const todayKey = formatWorldDateKey(worldNow);
    const tomorrowDate = new Date(worldNow.getFullYear(), worldNow.getMonth(), worldNow.getDate() + 1);
    const tomorrowKey = formatWorldDateKey(tomorrowDate);
    const todayWeather = resolveWorldWeather(state, todayKey);
    const tomorrowWeather = resolveWorldWeather(state, tomorrowKey);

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
        if (worldId) kvSet(WORLD_STATE_WORLD_KEY, worldId);
    }, [worldId]);

    useEffect(() => {
        setVirtualDraft(toLocalInput(state.virtualNow));
        setCityDraft(world?.city ?? "");
        setEditingCity(false);
        setEditingDay(null);
    }, [state.virtualNow, world?.id, world?.city]);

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
        setNotice("城市已保存，真实天气会按新城市获取");
    };

    const doRefreshWeather = async () => {
        if (!world) return;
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

    const doRefreshWeekly = async () => {
        if (!world) return;
        setBusy("weekly");
        setError("");
        setNotice("");
        try {
            const result = await refreshWorldWeekly(world.id);
            setState(result.state);
            if (result.error) setError(result.error);
            else setNotice(result.generated ? "本周世界动态已刷新" : "还在 30 分钟冷却中，稍后再试");
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setBusy("");
        }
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
    const weeklyExpires = weekly?.expiresAt ?? "";
    const weeklyCooling = Boolean(weeklyExpires) && new Date(weeklyExpires).getTime() > Date.now();

    return (
        <section className="world-state-app">
            <PageShell
                title="世界动态"
                onBack={onClose}
                rightAction={(
                    <button type="button" className="ws-world-btn" onClick={() => setShowWorldPicker(value => !value)}>
                        <span>{world?.name ?? "选择世界"}</span>
                        <ChevronDown size={14} />
                    </button>
                )}
            >
                <div className="ws-body">
                    {showWorldPicker && (
                        <div className="ws-world-list">
                            {worlds.map(item => (
                                <button
                                    key={item.id}
                                    type="button"
                                    className={item.id === worldId ? "ws-world-item is-active" : "ws-world-item"}
                                    onClick={() => {
                                        setWorldId(item.id);
                                        setShowWorldPicker(false);
                                    }}
                                >
                                    <span>{item.name}</span>
                                    <span className="ws-world-meta">{item.memberIds.length} 个角色</span>
                                </button>
                            ))}
                        </div>
                    )}

                    {notice && <div className="ws-banner ws-banner-good">{notice}</div>}
                    {error && <div className="ws-banner ws-banner-bad">{error}</div>}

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
                            <button type="button" className="ws-text-btn" onClick={() => setEditingCity(value => !value)}>
                                {editingCity ? "取消" : "修改"}
                            </button>
                        </div>
                        {editingCity ? (
                            <div className="ws-inline-form">
                                <input className="ws-input" value={cityDraft} onChange={event => setCityDraft(event.target.value)} placeholder="输入城市名，例如：杭州" />
                                <button type="button" className="ws-primary-btn" onClick={saveCity} disabled={!cityDraft.trim()}>保存</button>
                            </div>
                        ) : (
                            <p className="ws-hint">{world?.city?.trim() ? `当前世界城市：${world.city}` : "未设置城市。真实模式会回退为按世界观生成天气。"}</p>
                        )}
                    </div>

                    <div className="ws-card">
                        <div className="ws-card-head">
                            <span className="ws-card-title"><CloudSun size={15} /> 天气</span>
                            <button type="button" className="ws-refresh-btn" onClick={doRefreshWeather} disabled={busy === "weather"}>
                                <RefreshCw size={13} className={busy === "weather" ? "is-spinning" : ""} /> 刷新
                            </button>
                        </div>
                        {(["today", "tomorrow"] as const).map(day => {
                            const weather = day === "today" ? todayWeather : tomorrowWeather;
                            const dateLabel = day === "today" ? "今天" : "明天";
                            const isManual = Boolean(state.manualWeather[day === "today" ? todayKey : tomorrowKey]);
                            return (
                                <div className="ws-weather-row" key={day}>
                                    <div className="ws-weather-main">
                                        <span className="ws-weather-day">{dateLabel}</span>
                                        <span className="ws-weather-text">{weatherSummary(weather)}</span>
                                        {isManual && <span className="ws-tag is-warn">手动</span>}
                                    </div>
                                    {weather?.feel && <p className="ws-hint">{weather.feel}</p>}
                                    {editingDay === day ? (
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
                                    ) : (
                                        <div className="ws-inline-form">
                                            <button type="button" className="ws-text-btn" onClick={() => beginEditWeather(day)}>手动覆盖</button>
                                            {isManual && <button type="button" className="ws-text-btn" onClick={() => clearManual(day)}>恢复自动</button>}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    <div className="ws-card">
                        <div className="ws-card-head">
                            <span className="ws-card-title"><CalendarDays size={15} /> 本周世界动态</span>
                            <button type="button" className="ws-refresh-btn" onClick={doRefreshWeekly} disabled={busy === "weekly" || weeklyCooling}>
                                <RefreshCw size={13} className={busy === "weekly" ? "is-spinning" : ""} /> 刷新
                            </button>
                        </div>
                        <p className="ws-hint">{weekly ? formatRemaining(weeklyExpires) : `还没有生成，刷新后每 ${Math.round(WORLD_WEEKLY_TTL_MS / 60000)} 分钟可再次刷新`}{weekly?.source === "fallback" ? "（本地兜底内容）" : ""}</p>

                        {weekly?.events?.length ? (
                            <div className="ws-section">
                                <h4>活动</h4>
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

                        {weekly?.shops?.length ? (
                            <div className="ws-section">
                                <h4>场所</h4>
                                {weekly.shops.map(shop => (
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
                </div>
            </PageShell>
        </section>
    );
}
