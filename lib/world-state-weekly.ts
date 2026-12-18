// lib/world-state-weekly.ts
// 每周活动 / 店铺动态 / 微小变化：LLM 生成，手动刷新，30 分钟节流。
// 失败时保留旧数据；从未成功过则写入规则兜底，保证 UI 不空。

import { simpleLLMCall } from "./api-helpers";
import { parseJsonWithRepair } from "./checkphone-json-repair";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";
import type { ApiConfig } from "./settings-types";
import { loadCharacterWorldGroups } from "./character-world-storage";
import {
    addWorldDays,
    formatWorldClock,
    formatWorldDateKey,
    formatWorldDateLabel,
    resolveWorldNow,
    getWorldWeekStart,
} from "./world-state-clock";
import { loadWorldState, resolveWorldWeather, saveWorldState } from "./world-state-storage";
import { buildWeekHolidayPrompt, getWeekHolidays, summarizeHolidayDay } from "./holiday-calendar";
import { loadWorldMap } from "./world-map-storage";
import { normalizePlaceName, worldPlaceName } from "./world-map-types";
import type {
    WorldLifeDetail,
    WorldShopState,
    WorldState,
    WorldWeather,
    WorldWeeklyEvent,
    WorldWeeklyState,
} from "./world-state-types";

export const WORLD_WEEKLY_TTL_MS = 30 * 60 * 1000;
const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

function resolveApiConfig(): ApiConfig | null {
    const configs = loadApiConfigs();
    if (configs.length === 0) return null;
    const bindingConfig = loadBindingConfig();
    const binding = resolveBinding(bindingConfig);
    // 世界动态专用 API 优先，没配就回退到全局文本 API
    return configs.find(config => config.id === (bindingConfig.worldStateApiConfigId || binding.apiConfigId)) ?? configs[0] ?? null;
}

function toText(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function parseJsonObject(text: string | null): Record<string, unknown> | null {
    if (!text) return null;
    const result = parseJsonWithRepair(text, { textFieldKeys: [] });
    if (!result.parsed || typeof result.parsed !== "object" || Array.isArray(result.parsed)) return null;
    return result.parsed as Record<string, unknown>;
}

export function isWorldWeeklyExpired(state: WorldState, worldNow: Date): boolean {
    const weekly = state.weekly;
    if (!weekly) return true;
    if (weekly.weekStart !== getWorldWeekStart(worldNow)) return true;
    const expires = new Date(weekly.expiresAt).getTime();
    return !Number.isFinite(expires) || Date.now() >= expires;
}

function weatherLine(weather: WorldWeather | null): string {
    if (!weather) return "";
    return `${weather.text} ${weather.tempLow}~${weather.tempHigh}°C${weather.feel ? `（${weather.feel}）` : ""}`;
}

function buildWeekDates(worldNow: Date): { date: string; label: string }[] {
    const start = new Date(worldNow.getFullYear(), worldNow.getMonth(), worldNow.getDate());
    const dayOffset = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - dayOffset);
    return Array.from({ length: 7 }, (_, index) => {
        const date = addWorldDays(start, index);
        return { date: formatWorldDateKey(date), label: WEEKDAY_LABELS[index] };
    });
}

function normalizeEvents(raw: unknown, weekDates: string[]): WorldWeeklyEvent[] {
    if (!Array.isArray(raw)) return [];
    const allowed = new Set(weekDates);
    return raw.map((item, index) => {
        if (!item || typeof item !== "object") return null;
        const record = item as Record<string, unknown>;
        const title = toText(record.title);
        if (!title) return null;
        const date = toText(record.date);
        return {
            id: `event_${index + 1}`,
            title: title.slice(0, 80),
            date: allowed.has(date) ? date : undefined,
            time: toText(record.time).slice(0, 10) || undefined,
            place: toText(record.place).slice(0, 40) || undefined,
            note: toText(record.note).slice(0, 120) || undefined,
        } as WorldWeeklyEvent;
    }).filter(Boolean) as WorldWeeklyEvent[];
}

/** 只有用户在地图上添加过的地点，才允许出现在「场所」里。 */
function collectMyPlaceNames(groupId: string): string[] {
    if (!groupId) return [];
    const map = loadWorldMap(groupId);
    const names: string[] = [];
    const seen = new Set<string>();
    for (const place of map.userPlaces) {
        const name = worldPlaceName(place).trim();
        const key = normalizePlaceName(name);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        names.push(name);
    }
    return names.slice(0, 8);
}

function normalizeShops(raw: unknown, allowed: Map<string, string>): WorldShopState[] {
    if (!Array.isArray(raw) || allowed.size === 0) return [];
    const seen = new Set<string>();
    const result: WorldShopState[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const record = item as Record<string, unknown>;
        const name = toText(record.name);
        // 模型只能报用户已添加的地点，名称以地图里的写法为准。
        const canonical = allowed.get(normalizePlaceName(name));
        if (!canonical || seen.has(canonical)) continue;
        seen.add(canonical);
        result.push({
            name: canonical,
            status: toText(record.status).slice(0, 40) || "正常营业",
            note: toText(record.note).slice(0, 120) || undefined,
        });
        if (result.length >= 4) break;
    }
    return result;
}

function normalizeLifeDetails(raw: unknown): WorldLifeDetail[] {
    if (!Array.isArray(raw)) return [];
    return raw.map(item => {
        if (!item || typeof item !== "object") return null;
        const record = item as Record<string, unknown>;
        const label = toText(record.label).slice(0, 20);
        const value = toText(record.value).slice(0, 120);
        if (!label || !value) return null;
        return { label, value };
    }).filter(Boolean) as WorldLifeDetail[];
}

function normalizeMicroChanges(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .map(item => toText(item).slice(0, 120))
        .filter(Boolean)
        .slice(0, 8);
}

function buildFallbackWeekly(
    groupId: string,
    worldName: string,
    description: string,
    weather: WorldWeather | null,
    worldNow: Date,
    existingLifeDetails: WorldLifeDetail[],
    myPlaceNames: string[],
): WorldWeeklyState {
    const weekStart = getWorldWeekStart(worldNow);
    const weekDates = buildWeekDates(worldNow);
    const weekend = weekDates.slice(5);
    const kind = weather?.kind ?? "cloudy";
    const events: WorldWeeklyEvent[] = [];
    if (kind === "rain" || kind === "thunder" || kind === "snow") {
        events.push({
            id: "event_1",
            title: kind === "snow" ? "室内暖场小聚" : "雨天躲雨的去处",
            date: formatWorldDateKey(worldNow),
            time: "19:00",
            place: "街区室内空间",
            note: "天气不好，活动多在室内",
        });
    } else {
        events.push({
            id: "event_1",
            title: "街区周末小市集",
            date: weekend[0]?.date,
            time: "10:00",
            place: "主街空地",
            note: "摊位不多，但氛围不错",
        });
    }
    events.push({
        id: "event_2",
        title: "夜间小演出",
        date: weekend[1]?.date ?? weekend[0]?.date,
        time: "20:00",
        place: "河边或小广场",
        note: "音量不大，适合散步时顺路听",
    });

    // 场所只用用户自己添加的地点，不编造新店。
    const shops: WorldShopState[] = myPlaceNames.slice(0, 3).map((name, index) => ({
        name,
        status: index === 0 && (kind === "rain" || kind === "thunder" || kind === "snow")
            ? "今天人多"
            : "正常营业",
    }));

    // 本周有节令时，兜底活动也要落在节令当天，避免和假期安排冲突
    const holidayDay = getWeekHolidays(weekStart).find(day => day.isRest || day.festivals.length > 0);
    if (holidayDay) {
        const holidayName = summarizeHolidayDay(holidayDay);
        events.unshift({
            id: "event_holiday",
            title: holidayDay.isRest ? `${holidayName}假期街区活动` : `${holidayName}应景小活动`,
            date: holidayDay.date,
            time: "10:00",
            place: "主街空地",
            note: holidayDay.isRest ? "放假期间人流比平时多" : "节日前后，街区会有些应景布置",
        });
    }

    const microChanges = [
        kind === "rain" ? "路面湿了，很多人撑伞走得比平时快。" : "",
        kind === "snow" ? "路边积了薄雪，脚印一层叠一层。" : "",
        kind === "wind" ? "风把广告牌吹得作响，行人缩着肩走。" : "",
        worldName ? `${worldName}这周比平时安静一点，也可能是天气的缘故。` : "这周比平时安静一点。",
    ].filter(Boolean);

    return {
        weekStart,
        events,
        shops,
        microChanges,
        generatedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + WORLD_WEEKLY_TTL_MS).toISOString(),
        clockAtGeneration: worldNow.toISOString(),
        source: "fallback",
    };
}

const weeklyInflight = new Map<string, Promise<{ state: WorldState; generated: boolean; error?: string }>>();

export type WorldWeeklyRefreshResult = {
    state: WorldState;
    generated: boolean;
    error?: string;
};

/**
 * 刷新本周世界动态。
 * - 未过期且非强制时直接返回。
 * - 生成失败保留旧数据；从未成功过则写兜底。
 */
export function refreshWorldWeekly(
    groupId: string,
    options?: { force?: boolean },
): Promise<WorldWeeklyRefreshResult> {
    const existing = weeklyInflight.get(groupId);
    if (existing) return existing;
    const task = requestWorldWeekly(groupId, options).finally(() => weeklyInflight.delete(groupId));
    weeklyInflight.set(groupId, task);
    return task;
}

async function requestWorldWeekly(
    groupId: string,
    options?: { force?: boolean },
): Promise<WorldWeeklyRefreshResult> {
    const state = loadWorldState(groupId);
    const worldNow = resolveWorldNow(state);
    if (!options?.force && state.weekly && !isWorldWeeklyExpired(state, worldNow)) {
        return { state, generated: false };
    }

    const worldGroup = loadCharacterWorldGroups().find(item => item.id === groupId);
    const worldName = worldGroup?.name || "当前世界";
    const description = worldGroup?.description || "";
    const city = worldGroup?.city?.trim() || "";
    const weather = resolveWorldWeather(state, formatWorldDateKey(worldNow));
    const weekDates = buildWeekDates(worldNow);
    const weekStart = getWorldWeekStart(worldNow);
    const holidayPrompt = buildWeekHolidayPrompt(weekStart);
    // 场所只用用户在地图上添加过的地点。
    const myPlaceNames = collectMyPlaceNames(groupId);

    const apiConfig = resolveApiConfig();
    if (!apiConfig) {
        const weekly = buildFallbackWeekly(groupId, worldName, description, weather, worldNow, state.lifeDetails, myPlaceNames);
        const nextState = { ...state, weekly, lifeDetails: state.lifeDetails.length > 0 ? state.lifeDetails : weeklyLifeDefaults() };
        saveWorldState(nextState);
        return { state: nextState, generated: true, error: "还没有配置可用的 API，已使用本地兜底内容" };
    }

    const prompt = [
        "你在为虚拟手机应用「世界动态」生成这一周的世界事实层。它不是剧情，也不针对某个角色，而是这个世界里客观发生、可被角色感知的信息。",
        `世界：${worldName}`,
        description ? `世界设定：${description}` : "世界设定：现代都市日常",
        city ? `城市：${city}` : "城市：未指定（按世界观合理设定）",
        `此刻：${formatWorldDateLabel(worldNow)} ${formatWorldClock(worldNow)}`,
        weather ? `今日天气：${weatherLine(weather)}` : "",
        holidayPrompt ? `本周节令：${holidayPrompt}` : "本周暂无节令，按普通一周处理。",
        myPlaceNames.length > 0
            ? `用户已添加的地点（shops 只能从这里选，不得新增）：${myPlaceNames.join("、")}`
            : "用户还没有添加地点，shops 直接返回空数组 []，不要编造场所。",
        "",
        "请输出这一周（周一到周日）的世界动态，日期只能取以下之一：",
        weekDates.map(item => `${item.label}=${item.date}`).join("，"),
        "",
        "要求：",
        "1. events：2-5 个本周内的公共事件或固定活动（市集、演出、展览、街区活动、考试周、招聘、节庆等）。这些必须是角色生活圈里的事：校园、大学城、住处周边，下课或下班顺路遛个弯就能碰到——步行 15 分钟内、免费或很便宜、随到随看、不需要预约。不要写需要跨区专程前往、要花半天以上、要提前买票或排进行程的活动，那类不属于这里。",
        "2. shops：只能从「用户已添加的地点」里选 0-3 个，写它们本周的状态（营业/休息/排队/换季/促销/临时关闭），不得出现清单之外的名称；清单为空时返回 []。",
        "3. microChanges：2-5 条细微可感知的变化（修路、落叶、新店装潢、路灯坏了、物价小涨、街角多了只猫）。",
        "4. lifeDetails：2-4 条长期生活信息（物价水平、通勤节奏、公共秩序、当地习惯、常用说法），不要和本周事件重复。",
        "5. 内容要贴合世界观与季节天气，具体、克制，像真实生活的侧面，不要空泛口号。",
        "6. 【近处优先】每一条 event 都要能从日常动线里顺带遇到，地点写成生活圈内的具体位置（教学楼前广场、南门、宿舍楼下、街区小广场），而不是城市地标。",
        "7. 【节令一致】活动必须符合本周节令：法定假期写假期氛围（出行、人多、营业时间调整、节庆活动），调休补班日写正常上班上课；节日当天优先写与该节日相关的活动。不要出现与节令冲突的安排（例如假期当天写「正常上课」「照常上班」）。",
        "",
        "只输出 JSON，不要解释、不要 Markdown 代码块：",
        '{"events":[{"title":"","date":"YYYY-MM-DD","time":"","place":"","note":""}],"shops":[{"name":"","status":"","note":""}],"microChanges":[""],"lifeDetails":[{"label":"","value":""}]}',
    ].filter(Boolean).join("\n");

    let content: string | null = null;
    let error: string | undefined;
    try {
        const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
            temperature: 0.85,
            max_tokens: 1600,
            label: "世界动态",
        });
        content = result.content;
        if (!content) error = result.error || "模型没有返回内容";
    } catch (err) {
        error = err instanceof Error ? err.message : String(err);
    }

    const parsed = parseJsonObject(content);
    if (!parsed) {
        if (state.weekly) {
            // 失败保留旧数据
            return { state, generated: false, error: error || "生成失败，已保留上一次的世界动态" };
        }
        const weekly = buildFallbackWeekly(groupId, worldName, description, weather, worldNow, state.lifeDetails, myPlaceNames);
        const nextState = { ...state, weekly, lifeDetails: state.lifeDetails.length > 0 ? state.lifeDetails : weeklyLifeDefaults() };
        saveWorldState(nextState);
        return { state: nextState, generated: true, error: error || "生成失败，已使用本地兜底内容" };
    }

    const allowedShopNames = new Map(myPlaceNames.map(name => [normalizePlaceName(name), name]));
    const weekly: WorldWeeklyState = {
        weekStart: getWorldWeekStart(worldNow),
        events: normalizeEvents(parsed.events, weekDates.map(item => item.date)),
        shops: normalizeShops(parsed.shops, allowedShopNames),
        microChanges: normalizeMicroChanges(parsed.microChanges),
        generatedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + WORLD_WEEKLY_TTL_MS).toISOString(),
        clockAtGeneration: worldNow.toISOString(),
        source: "llm",
    };
    const lifeDetails = normalizeLifeDetails(parsed.lifeDetails);
    const nextState: WorldState = {
        ...state,
        weekly,
        lifeDetails: lifeDetails.length > 0 ? lifeDetails : state.lifeDetails,
    };
    saveWorldState(nextState);
    return { state: nextState, generated: true };
}

function weeklyLifeDefaults(): WorldLifeDetail[] {
    return [
        { label: "物价", value: "和平时差不多，日常消费没有明显变化。" },
        { label: "节奏", value: "工作日人流集中在早晚，周末午后更热闹。" },
    ];
}
