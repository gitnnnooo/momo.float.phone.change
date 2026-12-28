// lib/world-state-brief.ts
// 把世界状态压缩成一段可注入提示词的生活体感简报（≤350 中文字）。
// 渠道/场合/意图/人数只用于内部挑选相关条目，不写进简报正文，避免和其他提示词重复。

import { loadCharacterWorldGroups } from "./character-world-storage";
import { loadCharacters } from "./character-storage";
import { loadCityGuideEvents, loadCityGuidePlans } from "./city-guide-storage";
import { loadWorldMap } from "./world-map-storage";
import { worldPlaceName } from "./world-map-types";
import {
    formatWorldClock,
    formatWorldDateKey,
    formatWorldDateLabel,
    getWorldWeekStart,
    resolveWorldDayPart,
    resolveWorldNow,
} from "./world-state-clock";
import { loadWorldState, resolveWorldWeather } from "./world-state-storage";
import { resolveHourlyWeather } from "./world-state-weather";
import { resolveCharacterMappedWeather, type CharacterMappedWeather } from "./weather-resource-store";
import { getWorldDirectoryCategoryMeta } from "./world-directory-meta";
import { WORLD_WEATHER_KIND_LABELS } from "./world-state-types";
import type { WorldDirectoryCategoryId, WorldDirectoryEntry, WorldState, WorldWeather } from "./world-state-types";

export type WorldSceneChannel = "online" | "offline";
export type WorldSceneOccasion = "commute" | "work" | "meal" | "date" | "gathering" | "errand" | "home" | "unspecified";
export type WorldSceneIntent = "idle" | "planning" | "ongoing";

export type WorldBriefScene = {
    channel: WorldSceneChannel;
    occasion: WorldSceneOccasion;
    intent: WorldSceneIntent;
    peopleCount: number;
    /** 线下时具体地点线索（当前日程 / 栖所 / 上次聊天地点） */
    placeHint?: string;
};

export type WorldBriefOptions = {
    groupId: string;
    scene: WorldBriefScene;
    /** 当前日程原文（getCurrentCalendarScheduleForPrompt 的结果，「无」表示没有） */
    currentSchedule?: string;
    /** 单个角色：若该角色映射了真实城市，天气改用映射城市的真实天气 */
    characterId?: string;
    /** 群聊成员：各自映射城市不同时逐人列出天气 */
    members?: Array<{ characterId: string; name: string }>;
};

const MAX_BRIEF_CHARS = 350;

function includesAny(text: string, words: string[]): boolean {
    return words.some(word => text.includes(word));
}

/** 纯规则判定聊天场景：渠道 + 场合 + 意图 + 人数。 */
export function resolveWorldBriefScene(input: {
    offline: boolean;
    isGroup?: boolean;
    memberCount?: number;
    userText?: string;
    currentSchedule?: string;
    placeHint?: string;
}): WorldBriefScene {
    const text = (input.userText ?? "").slice(-400);
    const schedule = (input.currentSchedule ?? "").trim();
    const hasSchedule = schedule && schedule !== "无";

    let occasion: WorldSceneOccasion = "unspecified";
    if (includesAny(text, ["吃饭", "午饭", "晚饭", "早饭", "外卖", "餐厅", "食堂", "吃点", "宵夜", "喝一杯", "咖啡"])) occasion = "meal";
    else if (includesAny(text, ["上班", "上课", "公司", "学校", "开会", "会议", "打卡", "加班", "工位", "教室"])) occasion = "work";
    else if (includesAny(text, ["约会", "见面", "碰头", "来找你", "去找你", "一起走"])) occasion = "date";
    else if (includesAny(text, ["聚会", "大家", "几个人", "朋友一起", "聚餐", "团建"])) occasion = "gathering";
    else if (includesAny(text, ["寄", "取", "买", "办事", "排队", "缴费", "挂号", "办证"])) occasion = "errand";
    else if (includesAny(text, ["回家", "在家", "到家", "家里", "躺", "洗澡", "睡前"])) occasion = "home";
    else if (includesAny(text, ["路上", "地铁", "公交", "打车", "堵车", "通勤", "骑车"])) occasion = "commute";
    else if (hasSchedule) {
        if (includesAny(schedule, ["班", "课", "会", "工作", "实习"])) occasion = "work";
        else if (includesAny(schedule, ["饭", "餐", "咖啡"])) occasion = "meal";
        else if (includesAny(schedule, ["约", "见", "电影", "展"])) occasion = "date";
    }

    if (!input.offline && occasion === "unspecified") {
        // 线上聊天不做场景地点推断，交给默认闲聊
        occasion = "unspecified";
    }

    let intent: WorldSceneIntent = "idle";
    if (includesAny(text, ["要不要", "去不去", "明天", "周末", "计划", "安排", "约", "定个", "几点", "去哪"])) intent = "planning";
    if (includesAny(text, ["正在", "现在在", "刚", "已经", "马上", "路上", "到了", "还在"])) intent = "ongoing";

    const peopleCount = input.isGroup
        ? Math.max(2, (input.memberCount ?? 0) + 1)
        : 2;

    let placeHint = input.placeHint?.trim();
    if (input.offline) {
        if (hasSchedule) placeHint = schedule;
        else if (!placeHint) placeHint = "栖所或附近的日常空间";
    }

    return {
        channel: input.offline ? "offline" : "online",
        occasion,
        intent,
        peopleCount,
        placeHint,
    };
}

function weatherAdvice(weather: WorldWeather, dayPart: string): string {
    switch (weather.kind) {
        case "rain":
        case "thunder":
            return "出门最好带伞，路面可能湿滑";
        case "snow":
            return "路面可能结冰，注意保暖防滑";
        case "wind":
            return "风比较大，体感会比温度更冷";
        case "haze":
            return "空气不太好，不适合久待户外";
        case "fog":
            return "能见度不高，出行会慢一些";
        case "clear":
            if (weather.tempHigh >= 30) return "日头偏晒，注意补水和避暑";
            if (weather.tempLow <= 5) return "早晚温差大，出门要多穿一点";
            return dayPart === "中午" || dayPart === "下午" ? "阳光不错，适合户外活动" : "天气清爽";
        case "overcast":
        case "cloudy":
        default:
            if (weather.tempHigh >= 30) return "闷热，容易出汗";
            if (weather.tempLow <= 5) return "偏冷，注意保暖";
            return "体感平稳，适合正常安排";
    }
}

function limitBrief(text: string): string {
    const chars = Array.from(text);
    if (chars.length <= MAX_BRIEF_CHARS) return text;
    const clipped = chars.slice(0, MAX_BRIEF_CHARS - 1).join("");
    const lastBreak = Math.max(clipped.lastIndexOf("\n"), clipped.lastIndexOf("。"), clipped.lastIndexOf("；"));
    return `${(lastBreak > MAX_BRIEF_CHARS * 0.6 ? clipped.slice(0, lastBreak + 1) : clipped).trim()}…`;
}

/** 按场景与天气挑选要注入的分类目录。 */
function resolveDirectoryCategoryIds(scene: WorldBriefScene, weather: WorldWeather | null): WorldDirectoryCategoryId[] {
    const byOccasion: Record<WorldSceneOccasion, WorldDirectoryCategoryId[]> = {
        meal: ["dining", "shops"],
        commute: ["transit", "campus"],
        work: ["campus", "transit"],
        date: ["venues", "dining"],
        gathering: ["venues", "districts"],
        errand: ["services", "districts"],
        home: ["housing", "shops"],
        unspecified: ["districts", "rules"],
    };
    const ids: WorldDirectoryCategoryId[] = [...byOccasion[scene.occasion]];
    // 筹划安排类（日程/日历/计划）优先给交通与场所，便于排出可执行的地点与时间
    if (scene.intent === "planning") {
        ids.unshift("transit", "venues");
    }
    if (weather && (weather.kind === "rain" || weather.kind === "thunder" || weather.kind === "snow")) {
        ids.push("malls", "shops");
    } else if (weather?.kind === "haze") {
        ids.push("venues");
    }
    if (scene.channel === "offline" && scene.occasion === "unspecified") ids.push("rules");
    return Array.from(new Set(ids));
}

/** 按场景给步行时间设上限，避免推荐需要跑很远的地方。 */
const SCENE_WALK_BUDGET: Record<WorldSceneOccasion, number> = {
    meal: 15,
    home: 12,
    commute: 20,
    work: 20,
    errand: 20,
    unspecified: 20,
    date: 30,
    gathering: 30,
};

/**
 * 从生活圈地图里挑地点：只用主角日常圈（大学城）里步行可达的点，
 * 并按场景限制步行分钟数。返回 null 表示地图里没有可用地点，回退到目录。
 */
function buildMapPlaceLines(state: WorldState, scene: WorldBriefScene): string[] {
    const map = loadWorldMap(state.groupId);
    if (map.places.length === 0) return [];
    const ids = new Set(resolveDirectoryCategoryIds(scene, null));
    const budget = SCENE_WALK_BUDGET[scene.occasion] ?? 20;

    const campusPicks = map.places
        .filter(place =>
            ids.has(place.category)
            && (place.districtId ?? "campus") === "campus"
            && place.ring !== "city"
            && place.walkMinutes <= budget)
        .slice()
        .sort((a, b) => a.walkMinutes - b.walkMinutes)
        .slice(0, 2);

    const lines: string[] = [];
    if (campusPicks.length > 0) {
        const parts = campusPicks.map(place => `${place.name.slice(0, 20)}（步行约 ${place.walkMinutes} 分钟）`);
        lines.push(`【日常地点】${parts.join("；")}。`);
    }

    // 约会、聚会可以跨圈子，按圈子之间的粗算耗时挑一个目的地。
    if (scene.occasion === "date" || scene.occasion === "gathering") {
        const travel = new Map(map.districts.map(district => [district.id, district.travelMinutes ?? 0]));
        const destination = map.places
            .filter(place =>
                (place.districtId ?? "campus") !== "campus"
                && ids.has(place.category)
                && (travel.get(place.districtId ?? "") ?? 99) <= 45)
            .slice()
            .sort((a, b) =>
                (travel.get(a.districtId ?? "") ?? 99) - (travel.get(b.districtId ?? "") ?? 99)
                || a.walkMinutes - b.walkMinutes)[0];
        if (destination) {
            const minutes = travel.get(destination.districtId ?? "") ?? 0;
            const mode = minutes <= 20 ? "步行" : "车程";
            lines.push(`【可去的地方】${destination.name.slice(0, 20)}（${mode}约 ${minutes} 分钟）。`);
        }
    }

    return lines;
}

function buildDirectoryLines(state: WorldState, scene: WorldBriefScene, weather: WorldWeather | null): string[] {
    const ids = resolveDirectoryCategoryIds(scene, weather);
    const summaries: string[] = [];
    for (const id of ids) {
        const category = state.directory?.[id];
        if (!category?.summary) continue;
        summaries.push(`${getWorldDirectoryCategoryMeta(id).name}：${category.summary}`);
        if (summaries.length >= 1) break;
    }
    const lines = summaries.length > 0 ? [`【周边】${summaries.join("；")}。`] : [];

    // 地图已生成时优先用地图里的地点，距离是真实路网步行分钟数。
    const mapLines = buildMapPlaceLines(state, scene);
    if (mapLines.length > 0) {
        lines.push(...mapLines);
        return lines;
    }

    // 日常地点：常用与 nearby 优先，绝不在简报里给 city 级地点，避免角色跑到很远的地方
    const ringWeight = (entry: WorldDirectoryEntry): number => {
        if (entry.ring === "nearby") return 0;
        if (entry.ring === "usual") return 2;
        return 5;
    };
    const candidates: WorldDirectoryEntry[] = [];
    ids.forEach(id => {
        for (const entry of state.directory?.[id]?.entries ?? []) candidates.push(entry);
    });
    const pickable = candidates
        .filter(entry => entry.ring !== "city")
        .sort((a, b) => {
            const pinnedDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
            return pinnedDiff !== 0 ? pinnedDiff : ringWeight(a) - ringWeight(b);
        });
    const picked: string[] = [];
    const seenNames = new Set<string>();
    for (const entry of pickable) {
        if (picked.length >= 2) break;
        if (seenNames.has(entry.name)) continue;
        seenNames.add(entry.name);
        const place = entry.area || "附近";
        const ring = entry.ring === "nearby" ? "步行可达" : entry.ring === "usual" ? "常去" : "";
        picked.push(`${entry.name.slice(0, 20)}（${place.slice(0, 12)}${ring ? `，${ring}` : ""}）`);
    }
    if (picked.length > 0) lines.push(`【日常地点】${picked.join("；")}。`);
    return lines;
}

/**
 * 用户在世界地图里标成「常去」的地方：单独一句，角色聊天时更容易自然带到。
 * 最多两处，按步行分钟数排，避免每次都提同一家。
 */
function buildRegularPlaceLine(groupId: string): string {
    const map = loadWorldMap(groupId);
    const regular = map.places
        .filter(place => place.visitStatus === "regular")
        .slice()
        .sort((a, b) => a.walkMinutes - b.walkMinutes)
        .slice(0, 2);
    if (regular.length === 0) return "";
    const parts = regular.map(place => {
        const mode = place.walkMinutes <= 20 ? "步行" : "车程";
        return `${worldPlaceName(place).slice(0, 16)}（${mode}约 ${place.walkMinutes} 分钟）`;
    });
    return `【常去】${parts.join("；")}。`;
}

/**
 * 从城市指南收进地图的收藏地点：只取收藏 / 常去 / 想去，最多 3 条。
 * 常去排在最前，避免每次注入都变。
 */
function buildSavedPlaceLine(groupId: string): string {
    const map = loadWorldMap(groupId);
    const districtNames = new Map(map.districts.map(district => [district.id, district.name]));
    const weight = (place: { visitStatus?: "wanted" | "visited" | "regular" }): number =>
        place.visitStatus === "regular" ? 0 : place.visitStatus === "wanted" ? 1 : 2;
    const picked = map.places
        // 常去已经单独说过了，这里不再重复
        .filter(place => place.visitStatus !== "regular"
            && (place.favorite || place.visitStatus === "wanted"))
        .sort((a, b) => weight(a) - weight(b))
        .slice(0, 3);
    if (picked.length === 0) return "";
    const items = picked.map(place => {
        const name = worldPlaceName(place).slice(0, 16);
        const area = (place.districtId ? districtNames.get(place.districtId) : "") || place.detail?.area || "地图上";
        const status = place.visitStatus === "regular" ? "常去" : place.visitStatus === "visited" ? "去过" : "想去";
        return `${name}（${area}，${status}）`;
    });
    return `【地图收藏】${items.join("；")}。`;
}

/**
 * 城市指南里「值得专门去」的活动：只取今天/本周末，最多两条。
 * 和世界动态里的生活圈活动分开——这类是要安排时间、专门跑一趟的。
 */
function buildGuideEventLine(groupId: string): string {
    const city = loadCharacterWorldGroups().find(item => item.id === groupId)?.city?.trim();
    if (!city) return "";
    const board = loadCityGuideEvents(city);
    if (!board || Date.parse(board.expiresAt) <= Date.now()) return "";
    const picked = board.events
        .filter(event => event.urgency === "today" || event.urgency === "weekend")
        .slice(0, 2);
    if (picked.length === 0) return "";
    const parts = picked.map(event =>
        `${event.title.slice(0, 16)}（${[event.dateLabel, event.timeLabel, event.place]
            .filter(Boolean)
            .join(" ")}）`);
    return `【值得专门去】${parts.join("；")}。`;
}

/** 城市指南里现成的路线攻略：拿一条最省事的，给角色一个「可以这样安排」的说法。 */
function buildGuidePlanLine(groupId: string): string {
    const city = loadCharacterWorldGroups().find(item => item.id === groupId)?.city?.trim();
    if (!city) return "";
    const plans = loadCityGuidePlans(city);
    const plan = plans?.[0];
    if (!plan) return "";
    const meta = [plan.durationLabel, plan.budgetLabel].filter(Boolean).join("，");
    return `【可以这样安排】${plan.title.slice(0, 18)}${meta ? `（${meta}）` : ""}。`;
}

function pickTodayEvents(state: WorldState, todayKey: string, tomorrowKey: string) {
    const weekly = state.weekly;
    if (!weekly) return [];
    const events = weekly.events.filter(event => event.date === todayKey || event.date === tomorrowKey);
    const rest = weekly.events.filter(event => !event.date || (event.date !== todayKey && event.date !== tomorrowKey));
    return [...events, ...rest].slice(0, 2);
}

/** 把某天天气压成一行体感描述；currentHour 用于取城市/世界当下的逐小时数据。 */
function buildWeatherLine(
    weather: WorldWeather | null,
    currentHour: number,
    dayPart: string,
    prefixName?: string,
    includeAdvice = true,
): { line: string; effective: WorldWeather | null } {
    if (!weather) return { line: "", effective: null };
    const current = resolveHourlyWeather(weather).find(item => item.hour === currentHour);
    const currentTemp = current?.temp;
    const effective = current?.kind ? { ...weather, kind: current.kind } : weather;
    const weatherText = current?.kind && current.kind !== weather.kind
        ? WORLD_WEATHER_KIND_LABELS[current.kind]
        : weather.text;
    const tempText = currentTemp === undefined
        ? `${weather.tempLow}~${weather.tempHigh}°C`
        : `此刻约 ${currentTemp}°C（全天 ${weather.tempLow}~${weather.tempHigh}°C）`;
    const advice = includeAdvice && !weather.feel ? `${weatherAdvice(effective, dayPart)}。` : "";
    const prefix = prefixName ? `${prefixName}：` : "";
    return {
        effective,
        line: `${prefix}${weatherText}，${tempText}${weather.feel ? `，${weather.feel}` : ""}。${advice}`,
    };
}

/** 角色设定里单独填写的所在地；未填时返回空串。 */
function resolveCharacterLocation(characterId: string | undefined): string {
    if (!characterId) return "";
    return loadCharacters().find(character => character.id === characterId)?.location?.trim() || "";
}

/** 生成注入用世界动态简报。返回空串表示不注入（总开关关闭或无数据）。 */
export function buildWorldStateBrief(options: WorldBriefOptions): string {
    const state = loadWorldState(options.groupId);
    if (!state.enabled) return "";

    const worldNow = resolveWorldNow(state);
    const todayKey = formatWorldDateKey(worldNow);
    const tomorrow = new Date(worldNow.getFullYear(), worldNow.getMonth(), worldNow.getDate() + 1);
    const tomorrowKey = formatWorldDateKey(tomorrow);
    const mappedSingle = !options.members?.length && options.characterId
        ? resolveCharacterMappedWeather(options.characterId, todayKey)
        : null;
    const weather = mappedSingle?.day ?? resolveWorldWeather(state, todayKey);
    const dayPart = resolveWorldDayPart(worldNow);
    // 当前小时的实际天气（真实逐小时数据可用时以它为准），用于目录挑选与体感建议
    let effectiveWeather: WorldWeather | null = weather;
    const candidates: string[] = [];

    candidates.push(`【此刻】${formatWorldDateLabel(worldNow)} ${formatWorldClock(worldNow)}，${dayPart}${state.timeMode === "virtual" || state.needsVirtualTimeInput ? "（虚拟世界时间，不随现实推进）" : ""}。`);

    if (options.members && options.members.length > 0) {
        const locations = options.members
            .map(member => ({ name: member.name, location: resolveCharacterLocation(member.characterId) }))
            .filter(item => item.location);
        const distinctLocations = new Set(locations.map(item => item.location));
        if (locations.length > 0 && distinctLocations.size === 1) {
            candidates.push(`【所在地】${locations[0].location}。`);
        } else if (distinctLocations.size > 1) {
            candidates.push(`【所在地】${locations.map(item => `${item.name}：${item.location}`).join("；")}。`);
        }
    } else {
        const location = resolveCharacterLocation(options.characterId);
        if (location) candidates.push(`【所在地】${location}。`);
    }

    const weatherLines: string[] = [];
    if (options.members && options.members.length > 0) {
        const mappedMembers = options.members
            .map(member => ({
                name: member.name,
                mapped: resolveCharacterMappedWeather(member.characterId, todayKey),
            }))
            .filter((item): item is { name: string; mapped: CharacterMappedWeather } => Boolean(item.mapped));
        const distinctCities = new Set(mappedMembers.map(item => item.mapped.city));
        if (distinctCities.size === 1 && mappedMembers[0]) {
            const mapped = mappedMembers[0].mapped;
            const built = buildWeatherLine(mapped.day, mapped.current.hour, dayPart);
            effectiveWeather = built.effective;
            if (built.line) weatherLines.push(`【天气体感】${built.line}`);
        } else if (distinctCities.size > 1) {
            const parts = mappedMembers.map(item =>
                buildWeatherLine(item.mapped.day, item.mapped.current.hour, dayPart, item.name, false).line
            ).filter(Boolean);
            effectiveWeather = buildWeatherLine(
                mappedMembers[0].mapped.day,
                mappedMembers[0].mapped.current.hour,
                dayPart,
                undefined,
                false,
            ).effective;
            if (parts.length > 0) weatherLines.push(`【天气体感】${parts.join(" ")}`);
        }
    }
    if (weatherLines.length === 0 && weather) {
        const built = buildWeatherLine(
            weather,
            mappedSingle ? mappedSingle.current.hour : worldNow.getHours(),
            dayPart,
        );
        effectiveWeather = built.effective;
        if (built.line) weatherLines.push(`【天气体感】${built.line}`);
    }
    candidates.push(...weatherLines);

    const schedule = (options.currentSchedule ?? "").trim();
    if (schedule && schedule !== "无") {
        candidates.push(`【当前日程】${schedule}。`);
    }

    candidates.push(...buildDirectoryLines(state, options.scene, effectiveWeather));

    const regularPlaces = buildRegularPlaceLine(state.groupId);
    if (regularPlaces) candidates.push(regularPlaces);

    const savedPlaces = buildSavedPlaceLine(state.groupId);
    if (savedPlaces) candidates.push(savedPlaces);

    const guidePlan = buildGuidePlanLine(state.groupId);
    if (guidePlan) candidates.push(guidePlan);

    const guideEvents = buildGuideEventLine(state.groupId);
    if (guideEvents) candidates.push(guideEvents);

    const weekly = state.weekly && state.weekly.weekStart === getWorldWeekStart(worldNow) ? state.weekly : null;
    if (weekly) {
        // 场所只取用户自己添加过的地点，避免把模型编的店注入聊天。
        const myShopNames = new Set(loadWorldMap(state.groupId).userPlaces.map(worldPlaceName));
        const shopLines = weekly.shops
            .filter(shop => myShopNames.has(shop.name))
            .slice(0, 2)
            .map(shop => `${shop.name}${shop.status ? `（${shop.status}）` : ""}`);
        const todayEvents = pickTodayEvents(state, todayKey, tomorrowKey);
        const rhythm = [
            shopLines.length > 0 ? `常去场所：${shopLines.join("、")}` : "",
            todayEvents.length > 0
                ? `近期活动：${todayEvents.map(event => `${event.title}${event.date === todayKey ? "（今天）" : event.date === tomorrowKey ? "（明天）" : ""}${event.time ? ` ${event.time}` : ""}`).join("；")}`
                : "",
        ].filter(Boolean);
        if (rhythm.length > 0) candidates.push(`【城市节律】${rhythm.join("。")}。`);

        const micro = weekly.microChanges.slice(0, 2);
        if (micro.length > 0) candidates.push(`【微小变化】${micro.join(" ")}`);
    }

    if (state.lifeDetails.length > 0) {
        const detail = state.lifeDetails[0];
        candidates.push(`【日常】${detail.label}：${detail.value}`);
    }

    let body = "";
    for (const line of candidates) {
        if (!line) continue;
        const next = body ? `${body}\n${line}` : line;
        if (Array.from(next).length > MAX_BRIEF_CHARS) break;
        body = next;
    }
    return limitBrief(body);
}

/** 便捷入口：按角色找到所属世界组并生成简报。角色不属于任何世界组时返回空串。 */
export function buildWorldStateBriefForCharacter(input: {
    characterId?: string;
    groupId?: string;
    scene: WorldBriefScene;
    currentSchedule?: string;
}): string {
    const groupId = input.groupId || loadCharacterWorldGroups().find(group => input.characterId && group.memberIds.includes(input.characterId))?.id;
    if (!groupId) return "";
    return buildWorldStateBrief({
        groupId,
        characterId: input.characterId,
        scene: input.scene,
        currentSchedule: input.currentSchedule,
    });
}
