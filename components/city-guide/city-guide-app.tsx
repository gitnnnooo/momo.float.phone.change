"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Clock, MapPin, RefreshCw, Wallet } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import {
    CHARACTER_WORLDS_UPDATED_EVENT,
    DEFAULT_CHARACTER_WORLD_ID,
    loadCharacterWorldGroups,
    updateCharacterWorldCity,
    type CharacterWorldGroup,
} from "@/lib/character-world-storage";
import {
    CITY_GUIDE_SCENE_GROUPS,
    clearCityGuideEvents,
    clearCityGuidePlans,
    clearCityGuideRankingSpots,
    clearCityGuideScene,
    findCityGuideSpotByName,
    getCityGuideEventKindLabel,
    getCityGuidePlanKindLabel,
    getCityGuideScene,
    loadCityGuidePlanDetail,
    loadCityGuidePlans,
    loadCityGuideRankings,
    loadCityGuideSpotDetail,
    loadCityGuideSpots,
    loadCityGuideEvents,
    saveCityGuidePlanDetail,
    saveCityGuidePlans,
    saveCityGuideRankings,
    saveCityGuideSpotDetail,
    saveCityGuideSpots,
    saveCityGuideEvents,
    type CityGuideCommentStance,
    type CityGuideConfidence,
    type CityGuideEvent,
    type CityGuideEventBoard,
    type CityGuidePlanCard,
    type CityGuidePlanDetail,
    type CityGuideRanking,
    type CityGuideSceneId,
    type CityGuideSpot,
    type CityGuideSpotDetail,
} from "@/lib/city-guide-storage";
import {
    generateCityGuideEvents,
    generateCityGuidePlanDetail,
    generateCityGuidePlans,
    generateCityGuideRankings,
    generateCityGuideSpotDetail,
    generateCityGuideSpots,
} from "@/lib/city-guide-engine";
import { kvGet, kvSet } from "@/lib/kv-db";

const CITY_GUIDE_WORLD_KEY = "ai_phone_city_guide_world_v1";

const CONFIDENCE_META: Record<CityGuideConfidence, { label: string; tone: string }> = {
    reputed: { label: "口碑", tone: "good" },
    promoted: { label: "推广", tone: "warn" },
    suspicious: { label: "疑似买榜", tone: "bad" },
};

const STANCE_META: Record<CityGuideCommentStance, { label: string; tone: string }> = {
    positive: { label: "推荐", tone: "good" },
    negative: { label: "不推荐", tone: "bad" },
    neutral: { label: "中立", tone: "neutral" },
    suspicious: { label: "质疑买榜", tone: "warn" },
};

type HomeTab = "scenes" | "routes" | "events";

function formatError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function formatDateLabel(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function renderStars(rating: number): string {
    const full = Math.max(0, Math.min(5, Math.round(rating)));
    return "★★★★★".slice(0, full).padEnd(5, "☆");
}

function getRecommendPercent(recommend: number, notRecommend: number): number {
    const total = recommend + notRecommend;
    if (total <= 0) return 0;
    return Math.round((recommend / total) * 100);
}

export function CityGuideApp({ onClose }: { onClose: () => void }) {
    const [worlds, setWorlds] = useState<CharacterWorldGroup[]>(() => loadCharacterWorldGroups());
    const [worldId, setWorldId] = useState<string>(() => kvGet(CITY_GUIDE_WORLD_KEY) || DEFAULT_CHARACTER_WORLD_ID);
    const [showWorldPicker, setShowWorldPicker] = useState(false);
    const [cityDraft, setCityDraft] = useState("");
    const [editingCity, setEditingCity] = useState(false);
    const [homeTab, setHomeTab] = useState<HomeTab>("scenes");

    const world = worlds.find(item => item.id === worldId) ?? worlds[0] ?? null;
    const city = world?.city?.trim() ?? "";

    // 场景 → 情境榜 → 地点
    const [activeSceneId, setActiveSceneId] = useState<CityGuideSceneId | null>(null);
    const [activeRanking, setActiveRanking] = useState<CityGuideRanking | null>(null);
    const [activeSpot, setActiveSpot] = useState<CityGuideSpot | null>(null);
    const [activeSpotSceneId, setActiveSpotSceneId] = useState<CityGuideSceneId | null>(null);
    const scene = activeSceneId ? getCityGuideScene(activeSceneId) : null;
    const activeSpotScene = activeSpotSceneId ? getCityGuideScene(activeSpotSceneId) : null;
    const [confirmRegenerate, setConfirmRegenerate] = useState<null | { kind: "scene" | "ranking" | "plans" }>(null);
    const [copiedOpener, setCopiedOpener] = useState(false);

    const [rankings, setRankings] = useState<CityGuideRanking[] | null>(null);
    const [rankingsLoading, setRankingsLoading] = useState(false);
    const [rankingsError, setRankingsError] = useState("");
    const [rankingsRetry, setRankingsRetry] = useState(0);

    const [spots, setSpots] = useState<CityGuideSpot[] | null>(null);
    const [spotsLoading, setSpotsLoading] = useState(false);
    const [spotsError, setSpotsError] = useState("");
    const [spotsRetry, setSpotsRetry] = useState(0);

    const [spotDetail, setSpotDetail] = useState<CityGuideSpotDetail | null>(null);
    const [spotDetailLoading, setSpotDetailLoading] = useState(false);
    const [spotDetailError, setSpotDetailError] = useState("");
    const [spotDetailRetry, setSpotDetailRetry] = useState(0);

    // 路线攻略
    const [plans, setPlans] = useState<CityGuidePlanCard[] | null>(null);
    const [plansLoading, setPlansLoading] = useState(false);
    const [plansError, setPlansError] = useState("");
    const [plansRetry, setPlansRetry] = useState(0);
    const [activePlan, setActivePlan] = useState<CityGuidePlanCard | null>(null);
    const [planDetail, setPlanDetail] = useState<CityGuidePlanDetail | null>(null);
    const [planDetailLoading, setPlanDetailLoading] = useState(false);
    const [planDetailError, setPlanDetailError] = useState("");
    const [planDetailRetry, setPlanDetailRetry] = useState(0);

    // 限时事件
    const [eventBoard, setEventBoard] = useState<CityGuideEventBoard | null>(null);
    const [eventsLoading, setEventsLoading] = useState(false);
    const [eventsError, setEventsError] = useState("");
    const [eventsRetry, setEventsRetry] = useState(0);
    const [copiedEventId, setCopiedEventId] = useState<string | null>(null);

    useEffect(() => {
        const refresh = () => setWorlds(loadCharacterWorldGroups());
        window.addEventListener(CHARACTER_WORLDS_UPDATED_EVENT, refresh);
        return () => window.removeEventListener(CHARACTER_WORLDS_UPDATED_EVENT, refresh);
    }, []);

    useEffect(() => {
        kvSet(CITY_GUIDE_WORLD_KEY, worldId);
    }, [worldId]);

    useEffect(() => {
        setCityDraft(world?.city?.trim() ?? "");
        setEditingCity(false);
    }, [world?.id, world?.city]);

    // 换城市后回到场景入口
    useEffect(() => {
        setActiveSceneId(null);
        setActiveRanking(null);
        setActiveSpot(null);
        setActiveSpotSceneId(null);
        setActivePlan(null);
        setHomeTab("scenes");
    }, [city]);

    // 场景 → 情境榜
    useEffect(() => {
        let cancelled = false;
        if (!city || !scene) {
            setRankings(null);
            setRankingsLoading(false);
            setRankingsError("");
            return;
        }
        const cached = loadCityGuideRankings(city, scene.id);
        if (cached) {
            setRankings(cached);
            setRankingsLoading(false);
            setRankingsError("");
            return;
        }
        setRankings(null);
        setRankingsLoading(true);
        setRankingsError("");
        generateCityGuideRankings(city, world?.name ?? "", world?.description ?? "", scene)
            .then(result => {
                saveCityGuideRankings(city, scene.id, result);
                if (cancelled) return;
                setRankings(result);
            })
            .catch(error => {
                if (cancelled) return;
                setRankingsError(formatError(error));
            })
            .finally(() => {
                if (!cancelled) setRankingsLoading(false);
            });
        return () => { cancelled = true; };
    }, [city, scene?.id, world?.name, world?.description, rankingsRetry]);

    // 情境榜 → 地点
    useEffect(() => {
        let cancelled = false;
        if (!city || !scene || !activeRanking) {
            setSpots(null);
            setSpotsLoading(false);
            setSpotsError("");
            return;
        }
        const cached = loadCityGuideSpots(city, activeRanking.id);
        if (cached) {
            setSpots(cached);
            setSpotsLoading(false);
            setSpotsError("");
            return;
        }
        setSpots(null);
        setSpotsLoading(true);
        setSpotsError("");
        generateCityGuideSpots(city, world?.name ?? "", world?.description ?? "", scene, activeRanking)
            .then(result => {
                saveCityGuideSpots(city, activeRanking.id, result);
                if (cancelled) return;
                setSpots(result);
            })
            .catch(error => {
                if (cancelled) return;
                setSpotsError(formatError(error));
            })
            .finally(() => {
                if (!cancelled) setSpotsLoading(false);
            });
        return () => { cancelled = true; };
    }, [city, scene?.id, activeRanking, world?.name, world?.description, spotsRetry]);

    // 地点详情：测评与评论
    useEffect(() => {
        let cancelled = false;
        if (!city || !activeSpotScene || !activeSpot) {
            setSpotDetail(null);
            setSpotDetailLoading(false);
            setSpotDetailError("");
            return;
        }
        const cached = loadCityGuideSpotDetail(city, activeSpot.id);
        if (cached) {
            setSpotDetail(cached);
            setSpotDetailLoading(false);
            setSpotDetailError("");
            return;
        }
        setSpotDetail(null);
        setSpotDetailLoading(true);
        setSpotDetailError("");
        generateCityGuideSpotDetail(city, world?.name ?? "", world?.description ?? "", activeSpotScene, activeSpot)
            .then(result => {
                saveCityGuideSpotDetail(city, activeSpot.id, result);
                if (cancelled) return;
                setSpotDetail(result);
            })
            .catch(error => {
                if (cancelled) return;
                setSpotDetailError(formatError(error));
            })
            .finally(() => {
                if (!cancelled) setSpotDetailLoading(false);
            });
        return () => { cancelled = true; };
    }, [city, activeSpotScene?.id, activeSpot, world?.name, world?.description, spotDetailRetry]);

    // 路线攻略列表：切到路线页签才生成
    useEffect(() => {
        let cancelled = false;
        if (!city || homeTab !== "routes") {
            setPlansLoading(false);
            return;
        }
        const cached = loadCityGuidePlans(city);
        if (cached) {
            setPlans(cached);
            setPlansError("");
            setPlansLoading(false);
            return;
        }
        setPlans(null);
        setPlansError("");
        setPlansLoading(true);
        generateCityGuidePlans(city, world?.name ?? "", world?.description ?? "")
            .then(result => {
                saveCityGuidePlans(city, result);
                if (cancelled) return;
                setPlans(result);
            })
            .catch(error => {
                if (cancelled) return;
                setPlansError(formatError(error));
            })
            .finally(() => {
                if (!cancelled) setPlansLoading(false);
            });
        return () => { cancelled = true; };
    }, [city, world?.name, world?.description, homeTab, plansRetry]);

    // 路线详情
    useEffect(() => {
        let cancelled = false;
        if (!city || !activePlan) {
            setPlanDetail(null);
            setPlanDetailLoading(false);
            setPlanDetailError("");
            return;
        }
        const cached = loadCityGuidePlanDetail(city, activePlan.id);
        if (cached) {
            setPlanDetail(cached);
            setPlanDetailLoading(false);
            setPlanDetailError("");
            return;
        }
        setPlanDetail(null);
        setPlanDetailLoading(true);
        setPlanDetailError("");
        generateCityGuidePlanDetail(city, world?.name ?? "", world?.description ?? "", activePlan)
            .then(result => {
                saveCityGuidePlanDetail(city, activePlan.id, result);
                if (cancelled) return;
                setPlanDetail(result);
            })
            .catch(error => {
                if (cancelled) return;
                setPlanDetailError(formatError(error));
            })
            .finally(() => {
                if (!cancelled) setPlanDetailLoading(false);
            });
        return () => { cancelled = true; };
    }, [city, activePlan, world?.name, world?.description, planDetailRetry]);

    // 限时事件：有未过期缓存就直接用，过期或没有才生成
    useEffect(() => {
        let cancelled = false;
        if (!city || homeTab !== "events") {
            setEventsLoading(false);
            return;
        }
        const cached = loadCityGuideEvents(city);
        if (cached && Date.parse(cached.expiresAt) > Date.now()) {
            setEventBoard(cached);
            setEventsError("");
            setEventsLoading(false);
            return;
        }
        setEventBoard(null);
        setEventsError("");
        setEventsLoading(true);
        generateCityGuideEvents(city, world?.name ?? "", world?.description ?? "")
            .then(board => {
                saveCityGuideEvents(city, board);
                if (cancelled) return;
                setEventBoard(board);
            })
            .catch(error => {
                if (cancelled) return;
                setEventsError(formatError(error));
            })
            .finally(() => {
                if (!cancelled) setEventsLoading(false);
            });
        return () => { cancelled = true; };
    }, [city, world?.name, world?.description, homeTab, eventsRetry]);

    const saveCity = () => {
        if (!world) return;
        updateCharacterWorldCity(world.id, cityDraft.trim());
        setEditingCity(false);
        setWorlds(loadCharacterWorldGroups());
    };

    const selectWorld = (nextWorldId: string) => {
        setWorldId(nextWorldId);
        setShowWorldPicker(false);
        setActiveSceneId(null);
        setActiveRanking(null);
        setActiveSpot(null);
        setActiveSpotSceneId(null);
        setActivePlan(null);
        setHomeTab("scenes");
    };

    const backAction = activeSpot
        ? () => { setActiveSpot(null); setActiveSpotSceneId(null); }
        : activeRanking
            ? () => { setActiveSpot(null); setActiveSpotSceneId(null); setActiveRanking(null); }
            : scene
                ? () => { setActiveSpot(null); setActiveSpotSceneId(null); setActiveRanking(null); setActiveSceneId(null); }
                : activePlan
                    ? () => setActivePlan(null)
                    : onClose;

    const title = activeSpot
        ? "地点详情"
        : activeRanking
            ? "情境榜"
            : scene
                ? scene.label
                : activePlan
                    ? "攻略详情"
                    : "城市指南";
    const showSegment = !scene && !activePlan;

    const spotTagRows = activeSpot ? [
        { label: "动机", values: activeSpot.tags.mood },
        { label: "关系", values: activeSpot.tags.relation },
        { label: "人数", values: [activeSpot.tags.people] },
        { label: "预算", values: [activeSpot.tags.budget] },
        { label: "时长", values: [activeSpot.tags.duration] },
        { label: "天气", values: activeSpot.tags.weather },
        { label: "场所", values: [activeSpot.tags.indoor] },
        { label: "交通", values: [activeSpot.tags.distance] },
        { label: "性格", values: activeSpot.tags.personality },
        { label: "能量", values: [activeSpot.tags.energy] },
        { label: "季节", values: activeSpot.tags.season },
        { label: "预约", values: [activeSpot.tags.reservation] },
    ].filter(row => row.values.some(Boolean)) : [];

    // 路线攻略里的站点，如果在本城市地点库里出现过，就能直接跳过去看测评
    const routeSpotLinks = useMemo(() => {
        const links: Partial<Record<number, { spot: CityGuideSpot; sceneId: CityGuideSceneId }>> = {};
        if (!city || !planDetail) return links;
        planDetail.stops.forEach((stop, index) => {
            const match = findCityGuideSpotByName(city, stop.place || stop.title);
            if (match) links[index] = match;
        });
        return links;
    }, [city, planDetail]);

    const openSpot = (spot: CityGuideSpot, sceneId: CityGuideSceneId) => {
        setActiveSpot(spot);
        setActiveSpotSceneId(sceneId);
        setCopiedOpener(false);
    };

    const copyOpener = async () => {
        if (!activeSpot?.opener) return;
        try {
            await navigator.clipboard.writeText(activeSpot.opener);
            setCopiedOpener(true);
            window.setTimeout(() => setCopiedOpener(false), 1600);
        } catch {
            setCopiedOpener(false);
        }
    };

    const copyEventOpener = async (event: CityGuideEvent) => {
        if (!event.opener) return;
        try {
            await navigator.clipboard.writeText(event.opener);
            setCopiedEventId(event.id);
            window.setTimeout(() => {
                setCopiedEventId(current => (current === event.id ? null : current));
            }, 1600);
        } catch {
            setCopiedEventId(null);
        }
    };

    const regenerateEvents = () => {
        if (!city) return;
        clearCityGuideEvents(city);
        setEventBoard(null);
        setEventsError("");
        setEventsRetry(value => value + 1);
    };

    const regenerate = () => {
        if (!confirmRegenerate || !city) return;
        if (confirmRegenerate.kind === "scene" && scene) {
            clearCityGuideScene(city, scene.id);
            setRankings(null);
            setActiveRanking(null);
            setActiveSpot(null);
            setActiveSpotSceneId(null);
            setRankingsRetry(value => value + 1);
        } else if (confirmRegenerate.kind === "ranking" && activeRanking) {
            clearCityGuideRankingSpots(city, activeRanking.id);
            setSpots(null);
            setActiveSpot(null);
            setActiveSpotSceneId(null);
            setSpotsRetry(value => value + 1);
        } else if (confirmRegenerate.kind === "plans") {
            clearCityGuidePlans(city);
            setPlans(null);
            setActivePlan(null);
            setPlanDetail(null);
            setPlansRetry(value => value + 1);
        }
        setConfirmRegenerate(null);
    };

    return (
        <section className="city-guide-app">
            <PageShell
                title={title}
                onBack={backAction}
                rightAction={(
                    <button
                        type="button"
                        className="cg-world-btn"
                        onClick={() => setShowWorldPicker(true)}
                        aria-label="切换世界"
                    >
                        <span>{world?.name ?? "选择世界"}</span>
                        <ChevronDown size={14} />
                    </button>
                )}
            >
                <div className="cg-body">
                    {city && (
                        <div className="cg-city-bar">
                            <div className="cg-city-main">
                                <MapPin size={15} />
                                <span className="cg-city-name">{city}</span>
                                <span className="cg-city-world">{world?.name}</span>
                            </div>
                            <button
                                type="button"
                                className="cg-text-btn"
                                onClick={() => setEditingCity(value => !value)}
                            >
                                {editingCity ? "取消" : "修改城市"}
                            </button>
                        </div>
                    )}

                    {editingCity && city && (
                        <div className="cg-city-edit">
                            <input
                                className="cg-input"
                                value={cityDraft}
                                onChange={event => setCityDraft(event.target.value)}
                                placeholder="输入城市名，例如：杭州"
                                onKeyDown={event => { if (event.key === "Enter") saveCity(); }}
                            />
                            <button type="button" className="cg-primary-btn" onClick={saveCity} disabled={!cityDraft.trim()}>
                                保存
                            </button>
                        </div>
                    )}

                    {!city && (
                        <div className="cg-setup">
                            <span className="cg-setup-icon" aria-hidden>
                                <MapPin size={22} />
                            </span>
                            <h2>「{world?.name ?? "当前世界"}」还没有设置城市</h2>
                            <p>填一个城市后，城市指南会按场景给出情境榜、具体地点和路线攻略，同一世界的角色共用。</p>
                            <div className="cg-city-edit">
                                <input
                                    className="cg-input"
                                    value={cityDraft}
                                    onChange={event => setCityDraft(event.target.value)}
                                    placeholder="输入城市名，例如：杭州"
                                    onKeyDown={event => { if (event.key === "Enter") saveCity(); }}
                                />
                                <button type="button" className="cg-primary-btn" onClick={saveCity} disabled={!cityDraft.trim()}>
                                    保存
                                </button>
                            </div>
                        </div>
                    )}

                    {city && showSegment && (
                        <div className="cg-segment" role="tablist" aria-label="城市指南内容">
                            <button
                                type="button"
                                role="tab"
                                aria-selected={homeTab === "scenes"}
                                className={homeTab === "scenes" ? "is-active" : ""}
                                onClick={() => setHomeTab("scenes")}
                            >
                                生活场景
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={homeTab === "routes"}
                                className={homeTab === "routes" ? "is-active" : ""}
                                onClick={() => setHomeTab("routes")}
                            >
                                路线攻略
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={homeTab === "events"}
                                className={homeTab === "events" ? "is-active" : ""}
                                onClick={() => setHomeTab("events")}
                            >
                                城市事件
                            </button>
                        </div>
                    )}

                    {/* 第一层：生活场景 */}
                    {city && homeTab === "scenes" && !scene && !activeSpot && (
                        <div className="cg-scenes">
                            <p className="cg-section-hint">先选一个生活场景，再挑情境，不用一家家翻</p>
                            {CITY_GUIDE_SCENE_GROUPS.map(group => (
                                <section className="cg-scene-group" key={group.label}>
                                    <h3 className="cg-scene-group-title">{group.label}</h3>
                                    <div className="cg-scene-grid">
                                        {group.sceneIds.map(sceneId => {
                                            const item = getCityGuideScene(sceneId);
                                            if (!item) return null;
                                            return (
                                                <button
                                                    key={sceneId}
                                                    type="button"
                                                    className="cg-scene-card"
                                                    onClick={() => {
                                                        setActiveSceneId(sceneId);
                                                        setActiveRanking(null);
                                                        setActiveSpot(null);
                                                    }}
                                                >
                                                    <strong>{item.label}</strong>
                                                    <span>{item.hint}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </section>
                            ))}
                        </div>
                    )}

                    {/* 第二层：情境榜 */}
                    {city && scene && !activeRanking && (
                        <>
                            <div className="cg-scene-head">
                                <p className="cg-scene-intro">{scene.hint}</p>
                                <button
                                    type="button"
                                    className="cg-text-btn"
                                    onClick={() => setConfirmRegenerate({ kind: "scene" })}
                                    disabled={rankingsLoading}
                                >
                                    换一批
                                </button>
                            </div>

                            {rankingsLoading && (
                                <div className="cg-loading">
                                    <span className="cg-spinner" aria-hidden />
                                    <p>正在整理「{scene.label}」的情境…</p>
                                    <span>首次打开需要一点时间，生成后会固定保存</span>
                                </div>
                            )}

                            {!rankingsLoading && rankingsError && (
                                <div className="cg-error">
                                    <p>情境榜生成失败</p>
                                    <span>{rankingsError}</span>
                                    <button type="button" className="cg-primary-btn" onClick={() => setRankingsRetry(value => value + 1)}>
                                        <RefreshCw size={14} /> 重试
                                    </button>
                                </div>
                            )}

                            {!rankingsLoading && !rankingsError && rankings && (
                                <div className="cg-rankings">
                                    {rankings.map(ranking => (
                                        <button
                                            key={ranking.id}
                                            type="button"
                                            className="cg-ranking-card"
                                            onClick={() => {
                                                setActiveRanking(ranking);
                                                setActiveSpot(null);
                                            }}
                                        >
                                            <strong>{ranking.title}</strong>
                                            {ranking.subtitle && <span className="cg-ranking-subtitle">{ranking.subtitle}</span>}
                                            {ranking.tags.length > 0 && (
                                                <span className="cg-tags">
                                                    {ranking.tags.map(tag => <i key={tag}>{tag}</i>)}
                                                </span>
                                            )}
                                        </button>
                                    ))}
                                    {rankings.length === 0 && <p className="cg-empty">这个场景还没有情境榜</p>}
                                </div>
                            )}
                        </>
                    )}

                    {/* 第三层：地点列表 */}
                    {city && scene && activeRanking && !activeSpot && (
                        <>
                            <div className="cg-detail-hero">
                                <span className="cg-plan-kind">{scene.label}</span>
                                <h2 className="cg-plan-detail-title">{activeRanking.title}</h2>
                                {activeRanking.subtitle && <p className="cg-plan-detail-subtitle">{activeRanking.subtitle}</p>}
                                {activeRanking.tags.length > 0 && (
                                    <div className="cg-tags">
                                        {activeRanking.tags.map(tag => <i key={tag}>{tag}</i>)}
                                    </div>
                                )}
                                <button
                                    type="button"
                                    className="cg-text-btn cg-inline-action"
                                    onClick={() => setConfirmRegenerate({ kind: "ranking" })}
                                    disabled={spotsLoading}
                                >
                                    换一批地点
                                </button>
                            </div>

                            {spotsLoading && (
                                <div className="cg-loading">
                                    <span className="cg-spinner" aria-hidden />
                                    <p>正在挑具体地点…</p>
                                    <span>生成后会固定保存</span>
                                </div>
                            )}

                            {!spotsLoading && spotsError && (
                                <div className="cg-error">
                                    <p>地点生成失败</p>
                                    <span>{spotsError}</span>
                                    <button type="button" className="cg-primary-btn" onClick={() => setSpotsRetry(value => value + 1)}>
                                        <RefreshCw size={14} /> 重试
                                    </button>
                                </div>
                            )}

                            {!spotsLoading && !spotsError && spots && (
                                <div className="cg-list">
                                    {spots.map((spot, index) => {
                                        const confidence = CONFIDENCE_META[spot.confidence];
                                        return (
                                            <button
                                                key={spot.id}
                                                type="button"
                                                className="cg-entry"
                                                onClick={() => openSpot(spot, scene.id)}
                                            >
                                                <span className="cg-rank" data-top={index < 3 ? "" : undefined}>
                                                    {index + 1}
                                                </span>
                                                <span className="cg-entry-main">
                                                    <span className="cg-entry-head">
                                                        <strong>{spot.name}</strong>
                                                        <span className={`cg-badge cg-badge-${confidence.tone}`}>
                                                            {confidence.label}
                                                        </span>
                                                    </span>
                                                    <span className="cg-entry-meta">
                                                        {spot.rating > 0 && <span className="cg-score">{renderStars(spot.rating)} {spot.rating.toFixed(1)}</span>}
                                                        {spot.priceLabel && <span>{spot.priceLabel}</span>}
                                                        {spot.areaLabel && <span>{spot.areaLabel}</span>}
                                                    </span>
                                                    {spot.reason && <span className="cg-reason">{spot.reason}</span>}
                                                    <span className="cg-spot-chips">
                                                        {spot.tags.mood.slice(0, 2).map(tag => <i key={`m-${tag}`}>{tag}</i>)}
                                                        {spot.tags.relation.slice(0, 1).map(tag => <i key={`r-${tag}`}>{tag}</i>)}
                                                        {spot.tags.budget && <i>{spot.tags.budget}</i>}
                                                    </span>
                                                    {spot.hook && <span className="cg-spot-hook">钩子：{spot.hook}</span>}
                                                </span>
                                            </button>
                                        );
                                    })}
                                    {spots.length === 0 && <p className="cg-empty">这个情境还没有地点</p>}
                                </div>
                            )}
                        </>
                    )}

                    {/* 地点详情 */}
                    {city && activeSpot && (
                        <div className="cg-detail">
                            <div className="cg-detail-hero">
                                <div className="cg-detail-title">
                                    <h2>{activeSpot.name}</h2>
                                    <span className={`cg-badge cg-badge-${CONFIDENCE_META[activeSpot.confidence].tone}`}>
                                        {CONFIDENCE_META[activeSpot.confidence].label}
                                    </span>
                                </div>
                                <div className="cg-detail-meta">
                                    <span className="cg-detail-category">{activeRanking?.title ?? activeSpotScene?.label ?? "地点"}</span>
                                    {activeSpot.rating > 0 && <span>{activeSpot.rating.toFixed(1)} 分</span>}
                                    {activeSpot.priceLabel && <span>{activeSpot.priceLabel}</span>}
                                    {activeSpot.areaLabel && <span>{activeSpot.areaLabel}</span>}
                                </div>
                                {activeSpot.reason && <p className="cg-detail-reason">{activeSpot.reason}</p>}
                                {spotTagRows.length > 0 && (
                                    <div className="cg-tag-rows">
                                        {spotTagRows.map(row => (
                                            <div className="cg-tag-row" key={row.label}>
                                                <span className="cg-tag-label">{row.label}</span>
                                                {row.values.filter(Boolean).map(value => <i key={value}>{value}</i>)}
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>

                            {(activeSpot.hook || activeSpot.opener) && (
                                <section className="cg-card cg-hook-card">
                                    {activeSpot.hook && (
                                        <div className="cg-hook">
                                            <h4>剧情钩子</h4>
                                            <p>{activeSpot.hook}</p>
                                        </div>
                                    )}
                                    {activeSpot.opener && (
                                        <div className="cg-opener">
                                            <div className="cg-opener-head">
                                                <h4>对话开场</h4>
                                                <button type="button" className="cg-text-btn" onClick={copyOpener}>
                                                    {copiedOpener ? "已复制" : "复制"}
                                                </button>
                                            </div>
                                            <p>“{activeSpot.opener}”</p>
                                        </div>
                                    )}
                                </section>
                            )}

                            {spotDetailLoading && (
                                <div className="cg-loading cg-loading-inline">
                                    <span className="cg-spinner" aria-hidden />
                                    <p>正在写测评和评论…</p>
                                </div>
                            )}

                            {!spotDetailLoading && spotDetailError && (
                                <div className="cg-error">
                                    <p>测评生成失败</p>
                                    <span>{spotDetailError}</span>
                                    <button type="button" className="cg-primary-btn" onClick={() => setSpotDetailRetry(value => value + 1)}>
                                        <RefreshCw size={14} /> 重试
                                    </button>
                                </div>
                            )}

                            {!spotDetailLoading && !spotDetailError && spotDetail && (
                                <>
                                    <section className="cg-card">
                                        <h3>测评报告</h3>
                                        {spotDetail.review.summary && <p className="cg-review-summary">{spotDetail.review.summary}</p>}
                                        {spotDetail.review.pros.length > 0 && (
                                            <div className="cg-review-block">
                                                <h4>值得</h4>
                                                <ul>
                                                    {spotDetail.review.pros.map((item, index) => <li key={index}>{item}</li>)}
                                                </ul>
                                            </div>
                                        )}
                                        {spotDetail.review.cons.length > 0 && (
                                            <div className="cg-review-block">
                                                <h4>槽点</h4>
                                                <ul>
                                                    {spotDetail.review.cons.map((item, index) => <li key={index}>{item}</li>)}
                                                </ul>
                                            </div>
                                        )}
                                        {spotDetail.review.bestFor.length > 0 && (
                                            <div className="cg-review-block">
                                                <h4>适合</h4>
                                                <div className="cg-tags">
                                                    {spotDetail.review.bestFor.map((item, index) => <i key={index}>{item}</i>)}
                                                </div>
                                            </div>
                                        )}
                                        {spotDetail.review.report && (
                                            <p className="cg-review-report">{spotDetail.review.report}</p>
                                        )}
                                    </section>

                                    <section className="cg-card cg-ratio">
                                        <div className="cg-ratio-head">
                                            <span>推荐 {spotDetail.review.recommendCount}</span>
                                            <span>不推荐 {spotDetail.review.notRecommendCount}</span>
                                        </div>
                                        <div className="cg-ratio-bar">
                                            <i style={{ width: `${getRecommendPercent(spotDetail.review.recommendCount, spotDetail.review.notRecommendCount)}%` }} />
                                        </div>
                                        <span className="cg-ratio-caption">
                                            {getRecommendPercent(spotDetail.review.recommendCount, spotDetail.review.notRecommendCount)}% 的人推荐
                                        </span>
                                    </section>

                                    <section className="cg-card">
                                        <h3>评论 <span className="cg-comment-count">{spotDetail.comments.length}</span></h3>
                                        <div className="cg-comments">
                                            {spotDetail.comments.map(comment => {
                                                const stance = STANCE_META[comment.stance];
                                                return (
                                                    <article key={comment.id} className="cg-comment" data-stance={comment.stance}>
                                                        <div className="cg-comment-head">
                                                            <span className="cg-avatar">{comment.author.slice(0, 1)}</span>
                                                            <div className="cg-comment-author">
                                                                <strong>{comment.author}</strong>
                                                                <span>{comment.timeLabel}</span>
                                                            </div>
                                                            <em className={`cg-badge cg-badge-${stance.tone}`}>{stance.label}</em>
                                                        </div>
                                                        {comment.rating ? (
                                                            <div className="cg-comment-stars">{renderStars(comment.rating)}</div>
                                                        ) : null}
                                                        <p>{comment.text}</p>
                                                        <span className="cg-likes">赞 {comment.likes}</span>
                                                    </article>
                                                );
                                            })}
                                        </div>
                                    </section>
                                </>
                            )}
                        </div>
                    )}

                    {/* 路线攻略列表 */}
                    {city && homeTab === "routes" && !activePlan && (
                        <>
                            {plansLoading && (
                                <div className="cg-loading">
                                    <span className="cg-spinner" aria-hidden />
                                    <p>正在规划「{city}」怎么玩…</p>
                                    <span>首次打开需要一点时间，生成后会固定保存</span>
                                </div>
                            )}

                            {!plansLoading && plansError && (
                                <div className="cg-error">
                                    <p>攻略生成失败</p>
                                    <span>{plansError}</span>
                                    <button type="button" className="cg-primary-btn" onClick={() => setPlansRetry(value => value + 1)}>
                                        <RefreshCw size={14} /> 重试
                                    </button>
                                </div>
                            )}

                            {!plansLoading && !plansError && plans && (
                                <div className="cg-plans">
                                    <div className="cg-scene-head">
                                        <p className="cg-section-hint">半日、一日、约会、送礼，直接照着走</p>
                                        <button
                                            type="button"
                                            className="cg-text-btn"
                                            onClick={() => setConfirmRegenerate({ kind: "plans" })}
                                            disabled={plansLoading}
                                        >
                                            换一批
                                        </button>
                                    </div>
                                    {plans.map(plan => (
                                        <button
                                            key={plan.id}
                                            type="button"
                                            className="cg-plan-card"
                                            onClick={() => setActivePlan(plan)}
                                        >
                                            <span className="cg-plan-head">
                                                <span className="cg-plan-kind">{getCityGuidePlanKindLabel(plan.kind)}</span>
                                                <strong className="cg-plan-title">{plan.title}</strong>
                                            </span>
                                            {plan.subtitle && <span className="cg-plan-subtitle">{plan.subtitle}</span>}
                                            <span className="cg-plan-meta">
                                                {plan.durationLabel && (
                                                    <span><Clock size={12} />{plan.durationLabel}</span>
                                                )}
                                                {plan.budgetLabel && (
                                                    <span><Wallet size={12} />{plan.budgetLabel}</span>
                                                )}
                                            </span>
                                            {plan.summary && <span className="cg-plan-summary">{plan.summary}</span>}
                                            {plan.tags.length > 0 && (
                                                <span className="cg-tags">
                                                    {plan.tags.map(tag => <i key={tag}>{tag}</i>)}
                                                </span>
                                            )}
                                        </button>
                                    ))}
                                    {plans.length === 0 && <p className="cg-empty">这个城市还没有攻略</p>}
                                </div>
                            )}
                        </>
                    )}

                    {/* 限时事件 */}
                    {city && homeTab === "events" && (
                        <>
                            {eventsLoading && (
                                <div className="cg-loading">
                                    <span className="cg-spinner" aria-hidden />
                                    <p>正在打听「{city}」最近的活动…</p>
                                    <span>事件有效期 7 天，过期会自动换一批</span>
                                </div>
                            )}

                            {!eventsLoading && eventsError && (
                                <div className="cg-error">
                                    <p>城市事件生成失败</p>
                                    <span>{eventsError}</span>
                                    <button type="button" className="cg-primary-btn" onClick={() => setEventsRetry(value => value + 1)}>
                                        <RefreshCw size={14} /> 重试
                                    </button>
                                </div>
                            )}

                            {!eventsLoading && !eventsError && eventBoard && (
                                <div className="cg-events">
                                    <div className="cg-scene-head">
                                        <p className="cg-section-hint">
                                            {eventBoard.periodLabel} · 有效至 {formatDateLabel(eventBoard.expiresAt)}
                                        </p>
                                        <button type="button" className="cg-text-btn" onClick={regenerateEvents}>
                                            换一批
                                        </button>
                                    </div>

                                    {eventBoard.events.map(event => {
                                        const urgency = event.urgency === "today"
                                            ? { label: "今天", tone: "bad" }
                                            : event.urgency === "weekend"
                                                ? { label: "周末", tone: "warn" }
                                                : { label: "限时", tone: "neutral" };
                                        return (
                                            <article className="cg-event-card" key={event.id}>
                                                <div className="cg-event-head">
                                                    <span className="cg-plan-kind">{getCityGuideEventKindLabel(event.kind)}</span>
                                                    <strong className="cg-event-title">{event.title}</strong>
                                                    <span className={`cg-badge cg-badge-${urgency.tone}`}>{urgency.label}</span>
                                                </div>
                                                {event.subtitle && <p className="cg-event-subtitle">{event.subtitle}</p>}
                                                <div className="cg-event-meta">
                                                    {event.dateLabel && <span>{event.dateLabel}</span>}
                                                    {event.timeLabel && <span>{event.timeLabel}</span>}
                                                    {event.priceLabel && <span>{event.priceLabel}</span>}
                                                </div>
                                                {(event.place || event.areaLabel) && (
                                                    <div className="cg-event-place">
                                                        <MapPin size={12} />
                                                        {event.place}{event.areaLabel ? ` · ${event.areaLabel}` : ""}
                                                    </div>
                                                )}
                                                {event.reason && <p className="cg-event-reason">{event.reason}</p>}
                                                {event.tags.length > 0 && (
                                                    <div className="cg-tags">
                                                        {event.tags.map(tag => <i key={tag}>{tag}</i>)}
                                                    </div>
                                                )}
                                                {event.hook && (
                                                    <div className="cg-event-hook">
                                                        <span>钩子</span>
                                                        <p>{event.hook}</p>
                                                    </div>
                                                )}
                                                {event.opener && (
                                                    <div className="cg-event-opener">
                                                        <span>开场</span>
                                                        <p>“{event.opener}”</p>
                                                        <button type="button" className="cg-text-btn" onClick={() => copyEventOpener(event)}>
                                                            {copiedEventId === event.id ? "已复制" : "复制"}
                                                        </button>
                                                    </div>
                                                )}
                                            </article>
                                        );
                                    })}
                                    {eventBoard.events.length === 0 && <p className="cg-empty">最近还没有事件</p>}
                                </div>
                            )}
                        </>
                    )}

                    {/* 路线详情 */}
                    {city && activePlan && !activeSpot && (
                        <div className="cg-detail">
                            <div className="cg-detail-hero">
                                <div className="cg-plan-head">
                                    <span className="cg-plan-kind">{getCityGuidePlanKindLabel(activePlan.kind)}</span>
                                    <h2 className="cg-plan-detail-title">{activePlan.title}</h2>
                                </div>
                                {activePlan.subtitle && <p className="cg-plan-detail-subtitle">{activePlan.subtitle}</p>}
                                <div className="cg-plan-meta">
                                    {activePlan.durationLabel && (
                                        <span><Clock size={12} />{activePlan.durationLabel}</span>
                                    )}
                                    {activePlan.budgetLabel && (
                                        <span><Wallet size={12} />{activePlan.budgetLabel}</span>
                                    )}
                                </div>
                                {activePlan.tags.length > 0 && (
                                    <div className="cg-tags">
                                        {activePlan.tags.map(tag => <i key={tag}>{tag}</i>)}
                                    </div>
                                )}
                            </div>

                            {planDetailLoading && (
                                <div className="cg-loading cg-loading-inline">
                                    <span className="cg-spinner" aria-hidden />
                                    <p>正在写具体安排…</p>
                                </div>
                            )}

                            {!planDetailLoading && planDetailError && (
                                <div className="cg-error">
                                    <p>攻略生成失败</p>
                                    <span>{planDetailError}</span>
                                    <button type="button" className="cg-primary-btn" onClick={() => setPlanDetailRetry(value => value + 1)}>
                                        <RefreshCw size={14} /> 重试
                                    </button>
                                </div>
                            )}

                            {!planDetailLoading && !planDetailError && planDetail && (
                                <>
                                    <section className="cg-card">
                                        <h3>{activePlan.kind === "gift" ? "礼物清单" : "怎么安排"}</h3>
                                        {planDetail.intro && <p className="cg-plan-intro">{planDetail.intro}</p>}

                                        {activePlan.kind === "gift" ? (
                                            <div className="cg-gift-tiers">
                                                {planDetail.giftTiers.map(tier => (
                                                    <div className="cg-gift-tier" key={tier.budgetLabel}>
                                                        <h4>{tier.budgetLabel}</h4>
                                                        <div className="cg-gift-items">
                                                            {tier.items.map(item => (
                                                                <div className="cg-gift-item" key={item.name}>
                                                                    <div className="cg-gift-item-head">
                                                                        <strong>{item.name}</strong>
                                                                        {item.priceLabel && <span>{item.priceLabel}</span>}
                                                                    </div>
                                                                    {item.why && <p>{item.why}</p>}
                                                                    {item.where && <span className="cg-gift-where">在 {item.where} 买</span>}
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>
                                        ) : (
                                            <ol className="cg-timeline">
                                                {planDetail.stops.map((stop, index) => (
                                                    <li key={`${stop.timeLabel}-${index}`}>
                                                        <span className="cg-time">{stop.timeLabel || "—"}</span>
                                                        <div className="cg-stop-body">
                                                            <strong>
                                                                {stop.title}
                                                                {stop.place && <span className="cg-stop-place"> · {stop.place}</span>}
                                                            </strong>
                                                            {stop.costLabel && <span className="cg-stop-cost">{stop.costLabel}</span>}
                                                            {stop.description && <p>{stop.description}</p>}
                                                            {stop.tip && <span className="cg-stop-tip">提醒：{stop.tip}</span>}
                                                            {routeSpotLinks[index] && (
                                                                <button
                                                                    type="button"
                                                                    className="cg-text-btn cg-stop-link"
                                                                    onClick={() => {
                                                                        const link = routeSpotLinks[index];
                                                                        if (link) openSpot(link.spot, link.sceneId);
                                                                    }}
                                                                >
                                                                    查看这家的测评
                                                                </button>
                                                            )}
                                                        </div>
                                                    </li>
                                                ))}
                                            </ol>
                                        )}
                                    </section>

                                    {planDetail.tips.length > 0 && (
                                        <section className="cg-card">
                                            <h3>本地人提醒</h3>
                                            <ul className="cg-tip-list">
                                                {planDetail.tips.map((tip, index) => <li key={index}>{tip}</li>)}
                                            </ul>
                                        </section>
                                    )}

                                    {planDetail.alternatives.length > 0 && (
                                        <section className="cg-card">
                                            <h3>备选方案</h3>
                                            <div className="cg-alternatives">
                                                {planDetail.alternatives.map((alternative, index) => (
                                                    <div className="cg-alternative" key={`${alternative.title}-${index}`}>
                                                        <strong>{alternative.title}</strong>
                                                        {alternative.description && <p>{alternative.description}</p>}
                                                    </div>
                                                ))}
                                            </div>
                                        </section>
                                    )}
                                </>
                            )}
                        </div>
                    )}
                </div>
            </PageShell>

            {showWorldPicker && (
                <div className="cg-modal" data-ui="modal" onClick={() => setShowWorldPicker(false)}>
                    <div className="cg-sheet" onClick={event => event.stopPropagation()}>
                        <header className="cg-sheet-head">
                            <h3>选择世界</h3>
                            <button type="button" className="cg-text-btn" aria-label="关闭" onClick={() => setShowWorldPicker(false)}>
                                关闭
                            </button>
                        </header>
                        <div className="cg-sheet-list">
                            {worlds.map(item => (
                                <button
                                    key={item.id}
                                    type="button"
                                    className={`cg-world-item ${item.id === world?.id ? "is-active" : ""}`}
                                    onClick={() => selectWorld(item.id)}
                                >
                                    <span className="cg-world-item-name">{item.name}</span>
                                    <span className="cg-world-item-city">{item.city?.trim() || "未设置城市"}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {confirmRegenerate && (
                <div className="cg-modal" data-ui="modal" onClick={() => setConfirmRegenerate(null)}>
                    <div className="cg-confirm" onClick={event => event.stopPropagation()}>
                        <h3>换一批？</h3>
                        <p>当前生成的内容会被丢弃，重新生成后固定保存。</p>
                        <div className="cg-confirm-actions">
                            <button type="button" className="cg-secondary-btn" aria-label="关闭" onClick={() => setConfirmRegenerate(null)}>
                                取消
                            </button>
                            <button type="button" className="cg-primary-btn" onClick={regenerate}>
                                确定
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
}
