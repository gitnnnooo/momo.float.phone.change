"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Cloud, CloudFog, CloudLightning, CloudRain, CloudSun, Clock, Haze, MapPin, MapPinCheck, MapPinPlus, RefreshCw, Settings, Snowflake, Sun, Wallet, Wind, X } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import {
    ACTIVE_WORLD_KEY,
    CHARACTER_WORLDS_UPDATED_EVENT,
    loadCharacterWorldGroups,
    type CharacterWorldGroup,
} from "@/lib/character-world-storage";
import {
    CITY_GUIDE_SCENE_GROUPS,
    clearCityGuideEvents,
    clearCityGuidePlans,
    clearCityGuideRankingSpots,
    clearCityGuideScene,
    findCityGuideSpotById,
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
import { kvGet } from "@/lib/kv-db";
import { formatWorldDateKey, resolveWorldNow } from "@/lib/world-state-clock";
import { loadWorldState, resolveWorldWeather } from "@/lib/world-state-storage";
import type { WorldWeather, WorldWeatherKind } from "@/lib/world-state-types";
import {
    findMappedGuideSpots,
    importGuideSpotToMap,
    listGuideTargetWorlds,
    markGuideSpotVisit,
    readGuideSpotVisit,
    removeGuideSpotFromMap,
    suggestDistrictId,
} from "@/lib/world-map-guide";
import { syncCityGuideWorldbook } from "@/lib/city-guide-worldbook";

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

/** 天气图标：和世界动态里用同一套。 */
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

export function CityGuideApp({
    onClose,
    onOpenSettings,
    initialSpot,
    initialTab,
}: {
    onClose: () => void;
    /** 打开世界动态的设置页（城市、世界都在那里改）。 */
    onOpenSettings?: () => void;
    /** 从世界动态点「查看全部」时，直接落到某个页签。 */
    initialTab?: HomeTab;
    /** 从世界地图点「看指南详情」进来时，直接定位到这家店。 */
    initialSpot?: {
        city: string;
        rankingId: string;
        spotId: string;
        sceneId?: CityGuideSceneId;
    };
}) {
    // 世界与城市统一取「世界动态」设置里的数据，指南内不再提供选择
    const [worlds, setWorlds] = useState<CharacterWorldGroup[]>(() => loadCharacterWorldGroups());
    const [activeWorldId, setActiveWorldId] = useState<string>(() => kvGet(ACTIVE_WORLD_KEY) || "");
    const [homeTab, setHomeTab] = useState<HomeTab>(initialTab ?? "scenes");

    const world = worlds.find(item => item.id === activeWorldId) ?? worlds[0] ?? null;
    const city = world?.city?.trim() ?? "";

    // 今天的世界天气（来自世界动态）：给指南一句提示，并把室外地点排到后面
    const todayWeather = useMemo<WorldWeather | null>(() => {
        if (!world) return null;
        const state = loadWorldState(world.id);
        if (!state) return null;
        return resolveWorldWeather(state, formatWorldDateKey(resolveWorldNow(state)));
    }, [world?.id, city]);

    const wetWeather = !!todayWeather && ["rain", "thunder", "snow"].includes(todayWeather.kind);
    const WeatherIcon = todayWeather ? WEATHER_ICONS[todayWeather.kind] : null;

    /** 指南数据有更新就同步给世界书：新条目写入、旧条目删除。 */
    const refreshWorldbook = () => {
        if (world?.id) syncCityGuideWorldbook(world.id);
    };

    // 场景 → 地点（情境榜只在内部承接，不再单独展示一层）
    const [activeSceneId, setActiveSceneId] = useState<CityGuideSceneId | null>(null);
    const [activeRanking, setActiveRanking] = useState<CityGuideRanking | null>(null);
    /** 直接从场景进店：跳过错开的情境选择，自动落到该场景的第一条榜单 */
    const [directScene, setDirectScene] = useState(false);
    const [activeSpot, setActiveSpot] = useState<CityGuideSpot | null>(null);
    const [activeSpotSceneId, setActiveSpotSceneId] = useState<CityGuideSceneId | null>(null);
    const scene = activeSceneId ? getCityGuideScene(activeSceneId) : null;
    const activeSpotScene = activeSpotSceneId ? getCityGuideScene(activeSpotSceneId) : null;
    const [confirmRegenerate, setConfirmRegenerate] = useState<null | { kind: "scene" | "ranking" | "plans" }>(null);

    // 收进地图：选世界 → 选圈子 → 写入世界地图
    const [saveTarget, setSaveTarget] = useState<null | { spot: CityGuideSpot; rankingId: string; sceneId?: CityGuideSceneId }>(null);
    const [saveDistrictId, setSaveDistrictId] = useState("");
    const [saving, setSaving] = useState(false);
    const [saveNotice, setSaveNotice] = useState("");
    /** 哪些店已经收进地图：spotId → 地图位置，用于切换「收进 / 移除」 */
    const [mappedSpots, setMappedSpots] = useState<Map<string, { created: boolean; placeName: string }>>(new Map());
    const [saveError, setSaveError] = useState("");

    // 打卡：这家店在世界地图里的到访状态（去过 / 常去）
    const [visitStatus, setVisitStatus] = useState<"wanted" | "visited" | "regular" | null>(null);
    const [visitMessage, setVisitMessage] = useState("");

    const [rankings, setRankings] = useState<CityGuideRanking[] | null>(null);
    const [rankingsLoading, setRankingsLoading] = useState(false);
    const [rankingsError, setRankingsError] = useState("");
    const [rankingsRetry, setRankingsRetry] = useState(0);

    const [spots, setSpots] = useState<CityGuideSpot[] | null>(null);
    /** 换一批时临时存下已收进地图的店，生成完再放回来 */
    const pinnedKeepRef = useRef<CityGuideSpot[]>([]);
    const [spotsLoading, setSpotsLoading] = useState(false);
    const [spotsError, setSpotsError] = useState("");
    const [spotsRetry, setSpotsRetry] = useState(0);

    const [spotDetail, setSpotDetail] = useState<CityGuideSpotDetail | null>(null);
    const [spotDetailLoading, setSpotDetailLoading] = useState(false);
    const [spotDetailError, setSpotDetailError] = useState("");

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

    useEffect(() => {
        const refresh = () => {
            setWorlds(loadCharacterWorldGroups());
            setActiveWorldId(kvGet(ACTIVE_WORLD_KEY) || "");
        };
        window.addEventListener(CHARACTER_WORLDS_UPDATED_EVENT, refresh);
        return () => window.removeEventListener(CHARACTER_WORLDS_UPDATED_EVENT, refresh);
    }, []);

    // 换城市后回到场景入口；首次挂载不重置，允许外部指定页签
    const mountedCityRef = useRef(city);
    useEffect(() => {
        if (mountedCityRef.current === city) return;
        mountedCityRef.current = city;
        setActiveSceneId(null);
        setActiveRanking(null);
        setDirectScene(false);
        setActiveSpot(null);
        setActiveSpotSceneId(null);
        setActivePlan(null);
        setHomeTab("scenes");
    }, [city]);

    // 从地图进来：按 guideRef 找到对应的店，直接打开它的详情
    useEffect(() => {
        if (!initialSpot || !city) return;
        const found = findCityGuideSpotById(city, initialSpot.spotId);
        if (!found) return;
        setActiveSpot(found.spot);
        setActiveSpotSceneId(initialSpot.sceneId ?? found.sceneId);
    }, [city, initialSpot?.spotId, initialSpot?.sceneId]);

    // 直接看店：场景的榜单一到位就自动进入第一条，不再让用户挑情境
    useEffect(() => {
        if (!directScene || activeRanking) return;
        if (!rankings || rankings.length === 0) return;
        setActiveRanking(rankings[0]);
    }, [directScene, activeRanking, rankings]);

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
                // 换一批时把已收进地图的店接回来：收进地图就等于固定，放在前面
                const kept = pinnedKeepRef.current;
                pinnedKeepRef.current = [];
                const merged = [
                    ...kept,
                    ...result.filter(spot => !kept.some(item => item.name === spot.name)),
                ];
                saveCityGuideSpots(city, activeRanking.id, merged);
                refreshWorldbook();
                if (cancelled) return;
                setSpots(merged);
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

    // 地点详情：只读取已经生成过的测评，进入页面不自动生成
    useEffect(() => {
        if (!city || !activeSpot) {
            setSpotDetail(null);
            setSpotDetailLoading(false);
            setSpotDetailError("");
            return;
        }
        const cached = loadCityGuideSpotDetail(city, activeSpot.id);
        setSpotDetail(cached ?? null);
        setSpotDetailLoading(false);
        setSpotDetailError("");
    }, [city, activeSpot]);

    /** 手动生成这家店的测评与评论（标题下方按钮触发）。 */
    const generateSpotDetailNow = () => {
        if (!city || !activeSpot || spotDetailLoading) return;
        if (!activeSpotScene) {
            // 从地图跳进来时可能只带了店名，缺场景就退回指南首页再选一次
            setSpotDetailError("这家店缺少场景信息，请回指南首页按场景重新打开");
            return;
        }
        const spot = activeSpot;
        const sceneForDetail = activeSpotScene;
        setSpotDetailLoading(true);
        setSpotDetailError("");
        generateCityGuideSpotDetail(city, world?.name ?? "", world?.description ?? "", sceneForDetail, spot)
            .then(result => {
                saveCityGuideSpotDetail(city, spot.id, result);
                setSpotDetail(result);
            })
            .catch(error => {
                setSpotDetailError(formatError(error));
            })
            .finally(() => {
                setSpotDetailLoading(false);
            });
    };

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
                refreshWorldbook();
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
                refreshWorldbook();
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
                refreshWorldbook();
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

    /** 雨天/雪天把室外地点排到后面，其余保持原顺序（sort 稳定）。 */
    const displaySpots = useMemo(() => {
        if (!spots || !wetWeather) return spots;
        const rank = (spot: CityGuideSpot) =>
            spot.tags.indoor === "室外" ? 2 : spot.tags.indoor === "半室内" ? 1 : 0;
        return [...spots].sort((a, b) => rank(a) - rank(b));
    }, [spots, wetWeather]);

    const backAction = activeSpot
        ? () => { setActiveSpot(null); setActiveSpotSceneId(null); }
        : activeRanking
            ? () => {
                setActiveSpot(null);
                setActiveSpotSceneId(null);
                setActiveRanking(null);
                // 直接看店没有情境层，返回直接回场景列表
                if (directScene) {
                    setActiveSceneId(null);
                    setDirectScene(false);
                }
            }
            : scene
                ? () => { setActiveSpot(null); setActiveSpotSceneId(null); setActiveRanking(null); setActiveSceneId(null); }
                : activePlan
                    ? () => setActivePlan(null)
                    : onClose;

    const title = activeSpot
        ? "地点详情"
        : activeRanking
            ? (directScene && scene ? scene.label : "情境榜")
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

    // 店或世界变化时刷新「已收进地图」标记
    useEffect(() => {
        setMappedSpots(findMappedGuideSpots(city));
    }, [city, spots, activeWorldId]);

    /** 换一批地点：清掉当前榜单的缓存后重新生成，已收进地图的店保留。 */
    const regenerateSpotsNow = () => {
        if (!city || !activeRanking) return;
        pinnedKeepRef.current = (spots ?? []).filter(spot => mappedSpots.has(spot.id));
        clearCityGuideRankingSpots(city, activeRanking.id);
        setSpots(null);
        setActiveSpot(null);
        setActiveSpotSceneId(null);
        setSpotsRetry(value => value + 1);
    };

    // 打卡状态跟着店走：换店就重新读一次地图
    useEffect(() => {
        setVisitMessage("");
        if (!activeSpot || !activeWorldId) {
            setVisitStatus(null);
            return;
        }
        setVisitStatus(readGuideSpotVisit(activeWorldId, activeSpot.name));
    }, [activeSpot, activeWorldId]);

    /** 去过 / 常去，再点一次取消；状态写进世界地图，地图和简报都会跟着变。 */
    const toggleVisit = (status: "visited" | "regular") => {
        if (!activeSpot) return;
        const next = visitStatus === status ? "wanted" : status;
        const result = markGuideSpotVisit({
            groupId: world?.id ?? activeWorldId,
            city,
            sceneId: activeSpotSceneId ?? undefined,
            rankingId: activeSpot.rankingId,
            spot: activeSpot,
            status: next,
        });
        if (!result.ok) {
            setVisitMessage(result.error);
            return;
        }
        setVisitStatus(next);
        setVisitMessage(next === "regular"
            ? `已把「${result.placeName}」标为常去，会写进世界地图的「常去」里`
            : next === "visited"
                ? `已把「${result.placeName}」标为去过`
                : `已取消「${result.placeName}」的打卡`);
    };

    /** 只在打开「收进地图」时读世界与圈子，避免每次渲染都扫存档。 */
    const saveWorlds = useMemo(() => (saveTarget ? listGuideTargetWorlds(city) : []), [saveTarget, city]);
    /** 收进地图也统一落到设置里的当前世界，不再让用户另选。 */
    const saveWorld = saveWorlds.find(item => item.groupId === activeWorldId) ?? saveWorlds[0] ?? null;

    /** 打开「收进地图」：按当前世界的城市，并按场景推荐一个圈子。 */
    const openSaveToMap = (spot: CityGuideSpot, rankingId: string, sceneId?: CityGuideSceneId) => {
        const possibilities = listGuideTargetWorlds(city);
        const target = possibilities.find(item => item.groupId === activeWorldId) ?? possibilities[0] ?? null;
        setSaveTarget({ spot, rankingId, sceneId });
        setSaveDistrictId(target ? suggestDistrictId(target, sceneId) : "");
        setSaveError("");
        setSaveNotice("");
    };

    const closeSaveToMap = () => {
        setSaveTarget(null);
        setSaveError("");
        setSaving(false);
    };

    const confirmSaveToMap = () => {
        if (!saveTarget) return;
        if (!saveWorld) {
            setSaveError("当前世界还没有城市地图，先去「世界动态 → 城市地图」生成圈子");
            return;
        }
        if (!saveDistrictId) {
            setSaveError("请选择要放进的圈子");
            return;
        }
        setSaving(true);
        const result = importGuideSpotToMap({
            groupId: saveWorld.groupId,
            districtId: saveDistrictId,
            city,
            sceneId: saveTarget.sceneId,
            rankingId: saveTarget.rankingId,
            spot: saveTarget.spot,
        });
        setSaving(false);
        if (!result.ok) {
            setSaveError(result.error);
            return;
        }
        setSaveNotice(result.duplicated
            ? `「${result.placeName}」已经在 ${result.worldName} 的地图里，已补上收藏标记`
            : `已把「${result.placeName}」收进 ${result.worldName} · ${result.districtName}`);
        setSaveTarget(null);
        setMappedSpots(findMappedGuideSpots(city));
    };

    /** 已经收进地图的店：再点一次就撤出来。 */
    const removeFromMap = (spot: CityGuideSpot) => {
        const result = removeGuideSpotFromMap(city, spot.id);
        setMappedSpots(findMappedGuideSpots(city));
        setSaveNotice(result.ok ? `已从地图移除「${result.placeName}」` : "这家店不在任何地图里");
    };

    return (
        <section className="city-guide-app">
            <PageShell
                title={title}
                onBack={backAction}
                rightAction={onOpenSettings ? (
                    <button
                        type="button"
                        className="cg-icon-btn"
                        onClick={onOpenSettings}
                        aria-label="设置"
                        title="设置"
                    >
                        <Settings size={17} />
                    </button>
                ) : null}
            >
                <div className="cg-body">
                    {saveNotice && (
                        <div className="cg-map-notice">
                            <span>{saveNotice}</span>
                            <button type="button" className="cg-text-btn" onClick={() => setSaveNotice("")}>知道了</button>
                        </div>
                    )}
                    {!city && (
                        <div className="cg-setup">
                            <span className="cg-setup-icon" aria-hidden>
                                <MapPin size={22} />
                            </span>
                            <h2>「{world?.name ?? "当前世界"}」还没有设置城市</h2>
                            <p>城市统一取「世界动态 → 设置」里的数据。先去那里填好城市，指南会按场景给出情境榜、具体地点和路线攻略。</p>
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
                            <div className="cg-scenes-head">
                                <p className="cg-section-hint">选一个生活场景，直接看具体的店和去处</p>
                                {todayWeather && (
                                    <span className="cg-weather-chip">
                                        {WeatherIcon && <WeatherIcon size={12} />}
                                        {todayWeather.text} · {Math.round(todayWeather.tempLow)}~{Math.round(todayWeather.tempHigh)}°C
                                    </span>
                                )}
                            </div>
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
                                                        setDirectScene(true);
                                                        setActiveSpot(null);
                                                        setActiveSpotSceneId(null);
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
                                    <p>正在挑「{scene.label}」的具体地点…</p>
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

                            {!rankingsLoading && !rankingsError && rankings && !directScene && (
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

                    {/* 第三层：地点列表（只列具体地点，不再展示情境卡片） */}
                    {city && scene && activeRanking && !activeSpot && (
                        <>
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
                                    <div className="cg-list-head">
                                        <span className="cg-list-count">{displaySpots?.length ?? 0} 家</span>
                                        <button type="button" className="cg-text-btn" onClick={regenerateSpotsNow}>
                                            换一批
                                        </button>
                                    </div>
                                    {wetWeather && todayWeather && (
                                        <div className="cg-weather-inline">
                                            {WeatherIcon && <WeatherIcon size={12} />}
                                            今天 {todayWeather.text}，室内地点已经排在前面
                                        </div>
                                    )}
                                    {displaySpots?.map((spot, index) => {
                                        const confidence = CONFIDENCE_META[spot.confidence];
                                        return (
                                            <div key={spot.id} className="cg-entry-row">
                                                <button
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
                                                    </span>
                                                </button>
                                                <button
                                                    type="button"
                                                    className="cg-save-btn"
                                                    data-active={mappedSpots.has(spot.id) ? "" : undefined}
                                                    title={mappedSpots.has(spot.id) ? "已收进地图，点击移除" : "收进世界地图"}
                                                    aria-label={mappedSpots.has(spot.id) ? `把 ${spot.name} 从地图移除` : `把 ${spot.name} 收进世界地图`}
                                                    onClick={() => (mappedSpots.has(spot.id)
                                                        ? removeFromMap(spot)
                                                        : openSaveToMap(spot, activeRanking?.id ?? "", scene.id))}
                                                >
                                                    {mappedSpots.has(spot.id) ? <MapPinCheck size={14} /> : <MapPinPlus size={14} />}
                                                </button>
                                            </div>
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
                            <div className="cg-detail-actions">
                                <button
                                    type="button"
                                    className="cg-primary-btn"
                                    onClick={() => (mappedSpots.has(activeSpot.id)
                                        ? removeFromMap(activeSpot)
                                        : openSaveToMap(activeSpot, activeSpot.rankingId, activeSpotSceneId ?? undefined))}
                                >
                                    {mappedSpots.has(activeSpot.id)
                                        ? <><MapPinCheck size={14} /> 从地图移除</>
                                        : <><MapPinPlus size={14} /> 收进地图</>}
                                </button>
                                <button
                                    type="button"
                                    className={`cg-chip${visitStatus === "visited" ? " is-on" : ""}`}
                                    onClick={() => toggleVisit("visited")}
                                >
                                    去过
                                </button>
                                <button
                                    type="button"
                                    className={`cg-chip${visitStatus === "regular" ? " is-on" : ""}`}
                                    onClick={() => toggleVisit("regular")}
                                >
                                    常去
                                </button>
                            </div>
                            {visitMessage && <p className="cg-visit-note">{visitMessage}</p>}

                            {!spotDetail && !spotDetailLoading && !spotDetailError && (
                                <section className="cg-card">
                                    <h3>测评与评论</h3>
                                    <p className="cg-review-summary">这家店还没有生成过测评，需要的话现在写一份。</p>
                                    <button type="button" className="cg-primary-btn cg-inline-action" onClick={generateSpotDetailNow}>
                                        生成测评与评论
                                    </button>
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
                                    <button type="button" className="cg-primary-btn" onClick={generateSpotDetailNow}>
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

            {saveTarget && (
                <div className="cg-modal" data-ui="modal" onClick={closeSaveToMap}>
                    <div className="cg-save-sheet" onClick={event => event.stopPropagation()}>
                        <header className="cg-save-head">
                            <h3>收进地图</h3>
                            <button type="button" className="cg-text-btn" aria-label="关闭" onClick={closeSaveToMap}>
                                <X size={16} />
                            </button>
                        </header>
                        <p className="cg-save-spot">{saveTarget.spot.name}</p>
                        {saveWorlds.length === 0 ? (
                            <p className="cg-save-hint">
                                还没有建过城市地图的世界。先去「世界动态 → 城市地图」生成圈子，再回来收藏。
                            </p>
                        ) : (
                            <>
                                <label className="cg-save-field">
                                    <span>放进哪个圈子</span>
                                    <select value={saveDistrictId} onChange={event => setSaveDistrictId(event.target.value)}>
                                        {(saveWorld?.districts ?? []).map(district => (
                                            <option key={district.id} value={district.id} disabled={!district.hasStreets}>
                                                {district.name}{district.hasStreets ? "" : "（暂无街道）"}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <p className="cg-save-hint">
                                    {saveWorld?.name ?? "当前世界"} · 先挂在圈子里，之后可以在地图里拖到具体位置。
                                </p>
                            </>
                        )}
                        {saveError && <p className="cg-save-error">{saveError}</p>}
                        <div className="cg-save-actions">
                            <button type="button" className="cg-secondary-btn" onClick={closeSaveToMap}>取消</button>
                            <button
                                type="button"
                                className="cg-primary-btn"
                                disabled={saving || !saveDistrictId || saveWorlds.length === 0}
                                onClick={confirmSaveToMap}
                            >{saving ? "写入中…" : "收进地图"}</button>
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
