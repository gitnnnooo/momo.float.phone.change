// lib/world-directory-engine.ts
// 世界分类目录：按分类生成客观事实条目（LLM），30 分钟节流；支持手动增删改与置顶。
// 与「城市指南」保持独立：这里是事实档案，不是推荐榜。

import { simpleLLMCall } from "./api-helpers";
import { parseJsonWithRepair } from "./checkphone-json-repair";
import { loadApiConfigs, loadBindingConfig, loadWorldBooks, resolveBinding } from "./settings-storage";
import type { ApiConfig } from "./settings-types";
import { loadCharacterWorldGroups } from "./character-world-storage";
import { loadCharacters } from "./character-storage";
import type { Character } from "./character-types";
import { formatWorldClock, formatWorldDateLabel, formatWorldDateKey, resolveWorldNow } from "./world-state-clock";
import { loadWorldState, resolveWorldWeather, updateWorldState } from "./world-state-storage";
import { getWorldDirectoryCategoryMeta } from "./world-directory-meta";
import type {
    WorldDirectoryCategory,
    WorldDirectoryCategoryId,
    WorldDirectoryEntry,
    WorldDirectoryRing,
    WorldState,
} from "./world-state-types";

export const WORLD_DIRECTORY_TTL_MS = 30 * 60 * 1000;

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

function makeEntryId(categoryId: WorldDirectoryCategoryId, index: number): string {
    return `dir_${categoryId}_${index + 1}_${Math.random().toString(36).slice(2, 7)}`;
}

/** 未标注圈层时按分类给默认值：日常类默认 nearby，商圈/场所/街区默认 usual。 */
function defaultRingFor(categoryId: WorldDirectoryCategoryId): WorldDirectoryRing | undefined {
    if (categoryId === "rules") return undefined;
    if (categoryId === "malls" || categoryId === "venues" || categoryId === "districts") return "usual";
    return "nearby";
}

/** 汇总世界组成员的绑定世界书要点，用于判断角色的日常生活范围。 */
function collectWorldBookFacts(members: Character[]): string[] {
    const books = loadWorldBooks();
    if (books.length === 0) return [];
    const bindings = loadBindingConfig();
    const seen = new Set<string>();
    const facts: string[] = [];
    for (const character of members) {
        const slot = resolveBinding(bindings, character.id, "chat");
        for (const bookId of slot.worldBookIds ?? []) {
            const book = books.find(item => item.id === bookId);
            if (!book) continue;
            for (const entry of book.entries) {
                if (entry.disable) continue;
                const text = `${entry.comment ? `${entry.comment}：` : ""}${entry.content}`.replace(/\s+/g, " ").trim();
                if (!text || seen.has(text)) continue;
                seen.add(text);
                facts.push(text.slice(0, 160));
                if (facts.length >= 8) return facts;
            }
        }
    }
    return facts;
}

function normalizeEntry(raw: unknown, categoryId: WorldDirectoryCategoryId, index: number): WorldDirectoryEntry | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    const name = toText(record.name).slice(0, 60);
    if (!name) return null;
    const ring = record.ring === "nearby" || record.ring === "usual" || record.ring === "city"
        ? record.ring
        : undefined;
    return {
        id: toText(record.id) || makeEntryId(categoryId, index),
        name,
        ring,
        area: toText(record.area).slice(0, 40) || undefined,
        address: toText(record.address).slice(0, 80) || undefined,
        hours: toText(record.hours).slice(0, 40) || undefined,
        price: toText(record.price).slice(0, 30) || undefined,
        status: toText(record.status).slice(0, 40) || undefined,
        tags: Array.isArray(record.tags)
            ? record.tags.map(tag => toText(tag).slice(0, 16)).filter(Boolean).slice(0, 5)
            : [],
        note: toText(record.note).slice(0, 140) || undefined,
        pinned: record.pinned === true,
    };
}

export function isWorldDirectoryExpired(category: WorldDirectoryCategory | null | undefined): boolean {
    if (!category) return true;
    const expires = new Date(category.expiresAt).getTime();
    return !Number.isFinite(expires) || Date.now() >= expires;
}

export function getWorldDirectoryCategory(
    state: WorldState,
    categoryId: WorldDirectoryCategoryId,
): WorldDirectoryCategory | null {
    return state.directory?.[categoryId] ?? null;
}

function weatherLine(weather: ReturnType<typeof resolveWorldWeather>): string {
    if (!weather) return "";
    return `${weather.text} ${weather.tempLow}~${weather.tempHigh}°C`;
}

function buildFallbackDirectory(
    categoryId: WorldDirectoryCategoryId,
    worldName: string,
    city: string,
    weatherText: string,
): WorldDirectoryCategory {
    const place = city || "这一带";
    const rawEntries: Array<Partial<WorldDirectoryEntry>> = (() => {
        switch (categoryId) {
            case "shops":
                return [
                    { name: "街角便利店", hours: "24 小时", price: "平价", status: "正常营业", tags: ["夜间", "应急"] },
                    { name: "早餐铺", hours: "06:00-10:30", price: "5-15 元", status: "午后收摊", tags: ["早餐"] },
                    { name: "社区药店", hours: "08:00-22:00", price: "—", status: "正常营业", tags: ["应急"] },
                    { name: "五金杂货店", hours: "09:00-20:00", price: "—", ring: "usual", status: weatherText.includes("雨") ? "今天人少" : "正常营业" },
                ];
            case "dining":
                return [
                    { name: "家常菜馆", hours: "11:00-21:00", price: "人均 40-60 元", status: "饭点会排队", tags: ["正餐"] },
                    { name: "街口面馆", hours: "07:00-20:00", price: "人均 20 元", status: "出餐快", tags: ["快餐"] },
                    { name: "小咖啡馆", hours: "10:00-22:00", price: "人均 30 元", status: weatherText.includes("雨") ? "今天人多" : "安静", tags: ["坐一会儿"] },
                    { name: "夜市小摊", hours: "18:00-24:00", price: "人均 15-30 元", ring: "usual", status: "周末更热闹", tags: ["宵夜"] },
                ];
            case "malls":
                return [
                    { name: `${place}中心商场`, hours: "10:00-22:00", price: "—", status: "正常营业", tags: ["室内", "避雨"] },
                    { name: "街区商业街", hours: "全天", price: "—", status: "傍晚人流多", tags: ["露天"] },
                ];
            case "transit":
                return [
                    { name: "地铁 2 号线", hours: "06:00-23:30", price: "3-6 元", status: "早晚高峰拥挤", tags: ["通勤"] },
                    { name: "公交 17 路", hours: "05:50-23:00", price: "2 元", status: "平峰较空", tags: ["公交"] },
                    { name: "打车", hours: "全天", price: "起步价 10 元", status: weatherText.includes("雨") ? "雨天难叫" : "正常", tags: ["雨天"] },
                ];
            case "services":
                return [
                    { name: "社区医院", hours: "08:00-17:30", price: "—", status: "工作日常规门诊", tags: ["看病"] },
                    { name: "银行网点", hours: "09:00-17:00", price: "—", status: "工作日营业", tags: ["办事"] },
                    { name: "邮局", hours: "09:00-17:00", price: "—", status: "周末缩短营业", tags: ["寄件"] },
                    { name: "图书馆", hours: "09:00-21:00", price: "免费", status: "周一闭馆", tags: ["自习"] },
                ];
            case "venues":
                return [
                    { name: "街心公园", hours: "全天", price: "免费", ring: "nearby", status: weatherText.includes("雨") ? "人少" : "傍晚人多", tags: ["散步"] },
                    { name: "电影院", hours: "10:00-24:00", price: "35-60 元", status: "周末场次紧俏", tags: ["约会"] },
                    { name: "健身房", hours: "06:00-23:00", price: "月卡为主", status: "晚高峰人多", tags: ["运动"] },
                ];
            case "housing":
                return [
                    { name: "住处小区", hours: "—", price: "租金中等", status: "晚上比较安静", tags: ["居家"] },
                    { name: "快递驿站", hours: "09:00-21:00", price: "—", status: "下班后人最多", tags: ["取件"] },
                    { name: "邻居", hours: "—", price: "—", status: "对门住着一对老夫妻", tags: ["邻里"] },
                ];
            case "campus":
                return [
                    { name: "大学主校区", hours: "全天开放", price: "—", status: "白天人多", tags: ["校园"] },
                    { name: "学生食堂", hours: "06:30-19:30", price: "人均 12 元", status: "饭点排队", tags: ["吃饭"] },
                    { name: "图书馆", hours: "08:00-22:00", price: "免费", status: "期末座位紧张", tags: ["自习"] },
                    { name: "社团活动室", hours: "课余开放", price: "—", status: "周三晚上有活动", tags: ["社团"] },
                ];
            case "districts":
                return [
                    { name: "大学城", hours: "全天", price: "消费偏低", ring: "nearby", status: "晚上最热闹", tags: ["学生"] },
                    { name: "小吃街", hours: "17:00-24:00", price: "人均 10-25 元", ring: "nearby", status: "周末人挤人", tags: ["宵夜"] },
                    { name: "老城区", hours: "全天", price: "—", ring: "city", status: weatherText.includes("雨") ? "雨天冷清" : "白天适合闲逛", tags: ["老店"] },
                ];
            case "rules":
            default:
                return [
                    { name: "物价习惯", note: "日常吃饭人均二十到四十，打车起步价十元上下。", tags: ["物价"] },
                    { name: "排队与让座", note: "地铁早晚高峰排队，老弱专座一般没人占。", tags: ["习惯"] },
                    { name: "问路", note: `本地人说方向爱用「往前走到路口再拐」，${place}的地名常按老称呼叫。`, tags: ["方言"] },
                    { name: "节庆", note: "节日前后街边会摆摊，商场活动集中在周末。", tags: ["节庆"] },
                ];
        }
    })();

    const entries: WorldDirectoryEntry[] = rawEntries.map((entry, index) => ({
        id: makeEntryId(categoryId, index),
        name: entry.name || "",
        ring: entry.ring ?? defaultRingFor(categoryId),
        area: entry.area,
        address: entry.address,
        hours: entry.hours,
        price: entry.price,
        status: entry.status,
        tags: entry.tags ?? [],
        note: entry.note,
        pinned: false,
    }));

    const meta = getWorldDirectoryCategoryMeta(categoryId);
    const summary = categoryId === "transit"
        ? "地铁与公交都能覆盖日常通勤，雨天打车会慢一些。"
        : categoryId === "rules"
            ? "本地生活习惯比较固定，物价和排队规矩都很日常。"
            : categoryId === "campus"
                ? "食堂和图书馆都在步行范围内，晚上社团活动室有人。"
                : categoryId === "districts"
                    ? "大学城和小吃街是学生最常去的两片区域，晚上更热闹。"
                    : `${meta.name}信息是按${worldName || "当前世界"}的设定补全的，供日常参考。`;

    return {
        categoryId,
        summary,
        entries,
        generatedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + WORLD_DIRECTORY_TTL_MS).toISOString(),
        clockAtGeneration: new Date().toISOString(),
        source: "fallback",
    };
}

const directoryInflight = new Map<string, Promise<{ state: WorldState; generated: boolean; error?: string }>>();

export type WorldDirectoryRefreshResult = {
    state: WorldState;
    generated: boolean;
    error?: string;
};

/** 刷新某个分类：未过期且非强制时直接返回；失败保留旧数据。 */
export function refreshWorldDirectoryCategory(
    groupId: string,
    categoryId: WorldDirectoryCategoryId,
    options?: { force?: boolean },
): Promise<WorldDirectoryRefreshResult> {
    const key = `${groupId}::${categoryId}`;
    const existing = directoryInflight.get(key);
    if (existing) return existing;
    const task = requestWorldDirectoryCategory(groupId, categoryId, options).finally(() => directoryInflight.delete(key));
    directoryInflight.set(key, task);
    return task;
}

async function requestWorldDirectoryCategory(
    groupId: string,
    categoryId: WorldDirectoryCategoryId,
    options?: { force?: boolean },
): Promise<WorldDirectoryRefreshResult> {
    const state = loadWorldState(groupId);
    const category = getWorldDirectoryCategory(state, categoryId);
    if (!options?.force && category && !isWorldDirectoryExpired(category)) {
        return { state, generated: false };
    }

    const meta = getWorldDirectoryCategoryMeta(categoryId);
    const worldGroup = loadCharacterWorldGroups().find(item => item.id === groupId);
    const worldName = worldGroup?.name || "当前世界";
    const description = worldGroup?.description || "";
    const city = worldGroup?.city?.trim() || "";
    const memberIds = new Set(worldGroup?.memberIds ?? []);
    const members = loadCharacters().filter(character => memberIds.has(character.id));
    const memberHints = members
        .slice(0, 3)
        .map(character => `${character.name}${character.persona ? `（${character.persona.replace(/\s+/g, " ").slice(0, 100)}）` : ""}`);
    const worldBookFacts = collectWorldBookFacts(members);
    const worldNow = resolveWorldNow(state);
    const weather = resolveWorldWeather(state, formatWorldDateKey(worldNow));

    const fallback = () => {
        const generated = buildFallbackDirectory(categoryId, worldName, city, weatherLine(weather));
        const nextState = updateWorldState(groupId, current => ({
            ...current,
            directory: { ...current.directory, [categoryId]: generated },
        }));
        return { state: nextState, generated: true };
    };

    const apiConfig = resolveApiConfig();
    if (!apiConfig) {
        const result = fallback();
        return { ...result, error: "还没有配置可用的 API，已使用本地兜底内容" };
    }

    const weeklyLines = state.weekly?.events?.length
        ? state.weekly.events.slice(0, 4).map(event => `${event.title}${event.date ? `（${event.date}）` : ""}`).join("；")
        : "";

    const prompt = [
        "你在为虚拟手机应用「世界动态」维护一份世界事实档案，不写剧情、不针对某个角色。",
        `世界：${worldName}`,
        description ? `世界设定：${description}` : "世界设定：现代都市日常",
        memberHints.length > 0 ? `主要角色（据此判断生活重心与常去地点）：${memberHints.join("；")}` : "",
        worldBookFacts.length > 0 ? `世界书要点（角色的生活背景与常去场所）：${worldBookFacts.join("；")}` : "",
        city ? `城市：${city}` : "城市：未指定（按世界观合理设定）",
        `此刻：${formatWorldDateLabel(worldNow)} ${formatWorldClock(worldNow)}`,
        weather ? `天气：${weatherLine(weather)}` : "",
        weeklyLines ? `本周已发生/将发生：${weeklyLines}` : "",
        "",
        `本次要生成分类：${meta.name}。`,
        `分类侧重：${meta.focus}。`,
        "",
        `请输出 ${meta.entryRange} 条具体条目，并给一句「此刻摘要」。`,
        "要求：",
        "- 【生活圈优先】先从角色人设、世界书和城市判断角色的日常活动中心（学校/公司/住处所在片区），所有地点围绕这个中心由近到远铺开。",
        "- 优先写角色每天都会经过的地方（宿舍、食堂、教学楼、校门口、通勤站），再写周末或偶尔才会去的稍远地点。",
        `- 圈层分配：${meta.ringPlan}。`,
        "- ring 只能是 nearby（步行 15 分钟内，每天会经过）、usual（30-60 分钟，周末或常去）、city（跨区，需要专门前往）；优先 nearby，city 要克制。",
        "- area 写具体片区或街道，同一分类内的地点尽量集中在同一片生活圈，不要散落到互不相干的城区。",
        "- 条目要具体、可被角色自然提到，不要空泛口号；贴合世界观、季节与天气。",
        "- 不要出现真实品牌、真实人物姓名、真实机构全称（可模糊成「社区医院」「中心商场」）。",
        "- status 写此刻或本周的状态（营业中/休息/排队/人少/雨天难叫等），没有就留空。",
        "- 城市规则类条目用 name 写规则名，note 写具体内容，hours/price 可留空。",
        "",
        "只输出 JSON，不要解释、不要 Markdown 代码块：",
        '{"summary":"","entries":[{"name":"","ring":"","area":"","address":"","hours":"","price":"","status":"","tags":[""],"note":""}]}',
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
        if (category) {
            return { state, generated: false, error: error || "生成失败，已保留上一次的分类内容" };
        }
        const result = fallback();
        return { ...result, error: error || "生成失败，已使用本地兜底内容" };
    }

    const entries = Array.isArray(parsed.entries)
        ? parsed.entries.map((item, index) => normalizeEntry(item, categoryId, index)).filter(Boolean) as WorldDirectoryEntry[]
        : [];
    if (entries.length === 0) {
        if (category) return { state, generated: false, error: error || "模型没有给出有效条目，已保留旧内容" };
        const result = fallback();
        return { ...result, error: "模型没有给出有效条目，已使用本地兜底内容" };
    }

    // 保留置顶状态与手动添加的条目
    const pinnedNames = new Set((category?.entries ?? []).filter(entry => entry.pinned).map(entry => entry.name));
    const manualEntries = (category?.entries ?? []).filter(entry => entry.id.startsWith("manual_"));
    const merged = entries.map(entry => {
        const withRing = entry.ring ? entry : { ...entry, ring: defaultRingFor(categoryId) };
        return pinnedNames.has(entry.name) ? { ...withRing, pinned: true } : withRing;
    });
    for (const manual of manualEntries) {
        if (merged.some(entry => entry.name === manual.name)) continue;
        merged.push(manual);
    }

    const nextCategory: WorldDirectoryCategory = {
        categoryId,
        summary: toText(parsed.summary).slice(0, 120) || `${meta.name}档案已生成，共 ${merged.length} 条。`,
        entries: merged.slice(0, 20),
        generatedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + WORLD_DIRECTORY_TTL_MS).toISOString(),
        clockAtGeneration: worldNow.toISOString(),
        source: "llm",
    };
    const nextState = updateWorldState(groupId, current => ({
        ...current,
        directory: { ...current.directory, [categoryId]: nextCategory },
    }));
    return { state: nextState, generated: true };
}

function emptyCategory(categoryId: WorldDirectoryCategoryId): WorldDirectoryCategory {
    return {
        categoryId,
        summary: "",
        entries: [],
        generatedAt: new Date().toISOString(),
        expiresAt: new Date(0).toISOString(),
        clockAtGeneration: new Date().toISOString(),
        source: "manual",
    };
}

/** 新增或更新一条手动条目（id 为空或 __new__ 时新增）。 */
export function upsertWorldDirectoryEntry(
    groupId: string,
    categoryId: WorldDirectoryCategoryId,
    patch: Partial<WorldDirectoryEntry> & { id?: string },
): WorldDirectoryEntry {
    const name = (patch.name ?? "").trim();
    if (!name) throw new Error("条目名称不能为空。");
    const state = loadWorldState(groupId);
    const category = state.directory[categoryId] ?? emptyCategory(categoryId);
    const isNew = !patch.id || patch.id === "__new__";
    const entry: WorldDirectoryEntry = {
        id: isNew ? `manual_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}` : patch.id as string,
        name,
        area: patch.area?.trim() || undefined,
        address: patch.address?.trim() || undefined,
        hours: patch.hours?.trim() || undefined,
        price: patch.price?.trim() || undefined,
        status: patch.status?.trim() || undefined,
        tags: patch.tags ?? [],
        note: patch.note?.trim() || undefined,
        ring: patch.ring,
        pinned: patch.pinned === true,
    };
    const entries = isNew
        ? [...category.entries, entry]
        : category.entries.map(item => item.id === entry.id ? entry : item);
    updateWorldState(groupId, current => ({
        ...current,
        directory: {
            ...current.directory,
            [categoryId]: { ...category, entries },
        },
    }));
    return entry;
}

export function deleteWorldDirectoryEntry(
    groupId: string,
    categoryId: WorldDirectoryCategoryId,
    entryId: string,
): void {
    const state = loadWorldState(groupId);
    const category = state.directory[categoryId];
    if (!category) return;
    updateWorldState(groupId, current => ({
        ...current,
        directory: {
            ...current.directory,
            [categoryId]: { ...category, entries: category.entries.filter(entry => entry.id !== entryId) },
        },
    }));
}

export function toggleWorldDirectoryEntryPinned(
    groupId: string,
    categoryId: WorldDirectoryCategoryId,
    entryId: string,
): void {
    const state = loadWorldState(groupId);
    const category = state.directory[categoryId];
    if (!category) return;
    updateWorldState(groupId, current => ({
        ...current,
        directory: {
            ...current.directory,
            [categoryId]: {
                ...category,
                entries: category.entries.map(entry =>
                    entry.id === entryId ? { ...entry, pinned: !entry.pinned } : entry
                ),
            },
        },
    }));
}
