import { simpleLLMCall } from "./api-helpers";
import { parseJsonWithRepair } from "./checkphone-json-repair";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";
import type { ApiConfig } from "./settings-types";
import {
    CITY_GUIDE_EVENT_KINDS,
    CITY_GUIDE_PLAN_KINDS,
    type CityGuideComment,
    type CityGuideCommentStance,
    type CityGuideConfidence,
    type CityGuideEvent,
    type CityGuideEventBoard,
    type CityGuideEventKind,
    type CityGuideGiftTier,
    type CityGuidePlanAlternative,
    type CityGuidePlanCard,
    type CityGuidePlanDetail,
    type CityGuidePlanKind,
    type CityGuidePlanStop,
    type CityGuideRanking,
    type CityGuideReview,
    type CityGuideScene,
    type CityGuideSceneId,
    type CityGuideSpot,
    type CityGuideSpotDetail,
    type CityGuideSpotTags,
} from "./city-guide-storage";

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

function toStringList(value: unknown, limit: number): string[] {
    if (!Array.isArray(value)) return [];
    return value
        .map(item => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean)
        .slice(0, limit);
}

function toRating(value: unknown): number {
    const num = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.max(0, Math.min(5, Math.round(num * 10) / 10));
}

function toCount(value: unknown, fallback = 0): number {
    const num = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.round(num));
}

function toConfidence(value: unknown): CityGuideConfidence {
    return value === "promoted" || value === "suspicious" ? value : "reputed";
}

function toStance(value: unknown): CityGuideCommentStance {
    if (value === "negative" || value === "neutral" || value === "suspicious") return value;
    return "positive";
}

function parseJsonObject(text: string | null): Record<string, unknown> | null {
    if (!text) return null;
    const result = parseJsonWithRepair(text, { textFieldKeys: [] });
    if (!result.parsed || typeof result.parsed !== "object" || Array.isArray(result.parsed)) return null;
    return result.parsed as Record<string, unknown>;
}

function buildCityLines(city: string, worldName: string, worldDescription: string): string[] {
    return [
        `城市：${city.trim()}`,
        worldName.trim() ? `世界：${worldName.trim()}` : "世界：现代都市",
        worldDescription.trim() ? `世界设定：${worldDescription.trim()}` : "",
    ].filter(Boolean);
}

// ── 第二层：情境榜 ────────────────────────────────────────

const rankingsInflight = new Map<string, Promise<CityGuideRanking[]>>();

function normalizeRankings(raw: unknown, sceneId: CityGuideSceneId): CityGuideRanking[] {
    if (!Array.isArray(raw)) return [];
    const rankings: CityGuideRanking[] = [];
    for (const rawItem of raw) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const item = rawItem as Record<string, unknown>;
        const title = toText(item.title);
        if (!title) continue;
        rankings.push({
            id: `${sceneId}_r${rankings.length + 1}`,
            sceneId,
            title,
            subtitle: toText(item.subtitle),
            tags: toStringList(item.tags, 4),
        });
    }
    return rankings.slice(0, 4);
}

/** 为某个生活场景生成 3 个情境榜（按动机/关系/天气/预算分，而不是按品类分）。 */
export function generateCityGuideRankings(
    city: string,
    worldName: string,
    worldDescription: string,
    scene: CityGuideScene,
): Promise<CityGuideRanking[]> {
    const key = `${city.trim()}::${scene.id}`;
    const existing = rankingsInflight.get(key);
    if (existing) return existing;
    const task = requestCityGuideRankings(city, worldName, worldDescription, scene)
        .finally(() => rankingsInflight.delete(key));
    rankingsInflight.set(key, task);
    return task;
}

async function requestCityGuideRankings(
    city: string,
    worldName: string,
    worldDescription: string,
    scene: CityGuideScene,
): Promise<CityGuideRanking[]> {
    const apiConfig = resolveApiConfig();
    if (!apiConfig) throw new Error("还没有配置可用的 API，请先在设置里添加模型");

    const prompt = [
        "你正在为虚拟手机应用「城市指南」设计情境榜。",
        ...buildCityLines(city, worldName, worldDescription),
        "",
        `生活场景：${scene.label}（${scene.hint}）`,
        "",
        "请生成 3 个「情境榜」。情境榜不是品类榜（不要「咖啡厅榜」「餐厅榜」），而是按角色的动机、关系、天气、预算或时间分，例如：",
        "- 雨天想躲雨时去哪",
        "- 50 元以内的约会",
        "- 一个人去也不尴尬",
        "- 道歉和好路线",
        "- 深夜还开着的地方",
        "",
        "每个情境榜包含：",
        "1. title：10-14 字，直接写情境，例如「雨天躲雨咖啡」「50 元约会」「社恐也能待」。",
        "2. subtitle：一句话说明，25 字内。",
        "3. tags：2-3 个横向标签，例如「暧昧」「雨天」「低预算」「2 人」。",
        "",
        "要求：",
        "- 内容要贴合这座城市与世界观；不要出现真实人物姓名。",
        "- 三个榜的动机要有明显差异，不要互相重复。",
        "",
        "只输出 JSON，不要任何解释、不要 Markdown 代码块：",
        '{"rankings":[{"title":"","subtitle":"","tags":[""]}]}',
    ].filter(Boolean).join("\n");

    const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
        temperature: 0.8,
        max_tokens: 1400,
        label: "城市指南",
    });
    if (!result.content) throw new Error(result.error || "模型没有返回内容");

    const parsed = parseJsonObject(result.content);
    const rankings = normalizeRankings(parsed?.rankings, scene.id);
    if (rankings.length === 0) throw new Error("情境榜内容为空，请重试");
    return rankings;
}

// ── 第三层：地点 ─────────────────────────────────────────

const spotsInflight = new Map<string, Promise<CityGuideSpot[]>>();

function normalizeSpotTags(raw: unknown): CityGuideSpotTags {
    const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    return {
        relation: toStringList(source.relation, 5),
        mood: toStringList(source.mood, 5),
        people: toText(source.people),
        budget: toText(source.budget),
        duration: toText(source.duration),
        weather: toStringList(source.weather, 3),
        indoor: toText(source.indoor),
        distance: toText(source.distance),
        personality: toStringList(source.personality, 4),
        energy: toText(source.energy),
        season: toStringList(source.season, 3),
        reservation: toText(source.reservation),
    };
}

function normalizeSpots(raw: unknown, ranking: CityGuideRanking): CityGuideSpot[] {
    if (!Array.isArray(raw)) return [];
    const spots: CityGuideSpot[] = [];
    for (const rawItem of raw) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const item = rawItem as Record<string, unknown>;
        const name = toText(item.name);
        if (!name) continue;
        spots.push({
            id: `${ranking.id}_s${spots.length + 1}`,
            rankingId: ranking.id,
            name,
            rating: toRating(item.rating),
            priceLabel: toText(item.priceLabel),
            areaLabel: toText(item.areaLabel),
            reason: toText(item.reason),
            confidence: toConfidence(item.confidence),
            tags: normalizeSpotTags(item.tags),
            hook: toText(item.hook),
            opener: toText(item.opener),
        });
    }
    return spots.slice(0, 8);
}

/** 为某个情境榜生成 6 个地点，带横向标签、剧情钩子和对话开场。 */
export function generateCityGuideSpots(
    city: string,
    worldName: string,
    worldDescription: string,
    scene: CityGuideScene,
    ranking: CityGuideRanking,
): Promise<CityGuideSpot[]> {
    const key = `${city.trim()}::${ranking.id}`;
    const existing = spotsInflight.get(key);
    if (existing) return existing;
    const task = requestCityGuideSpots(city, worldName, worldDescription, scene, ranking)
        .finally(() => spotsInflight.delete(key));
    spotsInflight.set(key, task);
    return task;
}

async function requestCityGuideSpots(
    city: string,
    worldName: string,
    worldDescription: string,
    scene: CityGuideScene,
    ranking: CityGuideRanking,
): Promise<CityGuideSpot[]> {
    const apiConfig = resolveApiConfig();
    if (!apiConfig) throw new Error("还没有配置可用的 API，请先在设置里添加模型");

    const prompt = [
        "你正在为虚拟手机应用「城市指南」生成情境榜里的具体地点。",
        ...buildCityLines(city, worldName, worldDescription),
        "",
        `场景：${scene.label}（${scene.hint}）`,
        `情境榜：${ranking.title}${ranking.subtitle ? `（${ranking.subtitle}）` : ""}`,
        ranking.tags.length > 0 ? `情境标签：${ranking.tags.join("、")}` : "",
        "",
        "请生成 6 个具体地点，按推荐度从高到低排序。每个地点包含：",
        "1. name：名称（优先真实地标/老字号，不确定的店名可虚构）。",
        "2. rating：1-5 分，保留一位小数。",
        "3. priceLabel：人均或价位，例如「人均 50」「免费」「300-800」。",
        "4. areaLabel：所在商圈/区域。",
        "5. reason：一句推荐理由，30 字内。",
        "6. confidence：口碑用 reputed，推广用 promoted，疑似买榜用 suspicious。",
        "7. tags：对象，包含 relation（关系阶段数组，如「暧昧」「恋爱」「独处」）、mood（情绪动机数组，如「放松」「逃离」「仪式感」）、people（人数）、budget（预算）、duration（时长）、weather（天气数组）、indoor（室内/室外/半室内）、distance（交通）、personality（性格适配数组，如「社恐友好」「文艺」）、energy（低能量/中能量/高能量）、season（季节数组）、reservation（是否需要预约）。",
        "",
        "要求：",
        "- 地点必须符合这个情境榜的动机，不要混入无关的店。",
        scene.id === "leisure"
            ? "- 休闲娱乐要覆盖不同玩法：影院、演出、桌游/KTV/密室、游乐园或主题乐园、电玩或运动娱乐，不要 6 个全是同一种。"
            : "",
        "- 标签要具体，不要都写「适合所有人」。",
        "- 如果世界设定是古代、仙侠或科幻，地点与活动要符合该世界的时代与风格。",
        "- 不要出现真实人物姓名。",
        "",
        "只输出 JSON，不要任何解释、不要 Markdown 代码块：",
        '{"spots":[{"name":"","rating":4.6,"priceLabel":"","areaLabel":"","reason":"","confidence":"reputed","tags":{"relation":[""],"mood":[""],"people":"","budget":"","duration":"","weather":[""],"indoor":"","distance":"","personality":[""],"energy":"","season":[""],"reservation":""}}]}',
    ].filter(Boolean).join("\n");

    const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
        temperature: 0.85,
        max_tokens: 4200,
        label: "城市指南",
    });
    if (!result.content) throw new Error(result.error || "模型没有返回内容");

    const parsed = parseJsonObject(result.content);
    const spots = normalizeSpots(parsed?.spots, ranking);
    if (spots.length === 0) throw new Error("地点内容为空，请重试");
    return spots;
}

// ── 地点详情：测评与评论 ─────────────────────────────────

const spotDetailInflight = new Map<string, Promise<CityGuideSpotDetail>>();

function normalizeSpotDetail(raw: Record<string, unknown>, spotId: string): CityGuideSpotDetail {
    const rawReview = raw.review && typeof raw.review === "object"
        ? raw.review as Record<string, unknown>
        : {};
    const review: CityGuideReview = {
        summary: toText(rawReview.summary),
        pros: toStringList(rawReview.pros, 5),
        cons: toStringList(rawReview.cons, 5),
        bestFor: toStringList(rawReview.bestFor, 4),
        report: toText(rawReview.report),
        recommendCount: toCount(rawReview.recommendCount, 0),
        notRecommendCount: toCount(rawReview.notRecommendCount, 0),
    };

    const comments: CityGuideComment[] = Array.isArray(raw.comments)
        ? raw.comments
            .slice(0, 12)
            .map((rawComment, index) => {
                if (!rawComment || typeof rawComment !== "object") return null;
                const item = rawComment as Record<string, unknown>;
                const text = toText(item.text);
                if (!text) return null;
                const rating = toRating(item.rating);
                return {
                    id: `${spotId}_c${index + 1}`,
                    author: toText(item.author) || "匿名用户",
                    ...(rating > 0 ? { rating } : {}),
                    text,
                    timeLabel: toText(item.timeLabel) || "最近",
                    likes: toCount(item.likes, 0),
                    stance: toStance(item.stance),
                } satisfies CityGuideComment;
            })
            .filter((item): item is CityGuideComment => Boolean(item))
        : [];

    if (!review.summary && !review.report) throw new Error("测评内容为空，请重试");
    if (comments.length === 0) throw new Error("评论内容为空，请重试");

    return { review, comments, generatedAt: new Date().toISOString() };
}

export function generateCityGuideSpotDetail(
    city: string,
    worldName: string,
    worldDescription: string,
    scene: CityGuideScene,
    spot: CityGuideSpot,
): Promise<CityGuideSpotDetail> {
    const key = `${city.trim()}::${spot.id}`;
    const existing = spotDetailInflight.get(key);
    if (existing) return existing;
    const task = requestCityGuideSpotDetail(city, worldName, worldDescription, scene, spot)
        .finally(() => spotDetailInflight.delete(key));
    spotDetailInflight.set(key, task);
    return task;
}

async function requestCityGuideSpotDetail(
    city: string,
    worldName: string,
    worldDescription: string,
    scene: CityGuideScene,
    spot: CityGuideSpot,
): Promise<CityGuideSpotDetail> {
    const apiConfig = resolveApiConfig();
    if (!apiConfig) throw new Error("还没有配置可用的 API，请先在设置里添加模型");

    const tagLine = [
        spot.tags.mood.length > 0 ? `情绪：${spot.tags.mood.join("、")}` : "",
        spot.tags.relation.length > 0 ? `关系：${spot.tags.relation.join("、")}` : "",
        spot.tags.budget ? `预算：${spot.tags.budget}` : "",
        spot.tags.weather.length > 0 ? `天气：${spot.tags.weather.join("、")}` : "",
    ].filter(Boolean).join("；");

    const prompt = [
        "你正在为虚拟手机应用「城市指南」写一篇地点测评和评论。",
        ...buildCityLines(city, worldName, worldDescription),
        "",
        `场景：${scene.label}`,
        `地点：${spot.name}（${spot.priceLabel || "价位未标注"}，${spot.areaLabel || "区域未标注"}）`,
        `推荐理由：${spot.reason || "无"}`,
        tagLine ? `标签：${tagLine}` : "",
        spot.hook ? `剧情钩子：${spot.hook}` : "",
        "",
        "要求：",
        "1. review.summary：120-200 字总评，客观，有具体细节。",
        "2. review.pros：3 条优点；review.cons：2 条缺点；review.bestFor：2-3 个适合的场景或人群。",
        "3. review.report：300-500 字完整测评，像真去过的本地人写的，包含体验过程、推荐项目、避坑提醒，可以呼应剧情钩子。",
        "4. review.recommendCount / review.notRecommendCount：合理的整数，比例要符合口碑。",
        "5. comments：8 条评论，每条包含 author、rating（可省略）、text（30-80 字）、timeLabel、likes、stance（positive/negative/neutral/suspicious）。",
        "6. 评论要有人味，不要都夸；至少 2 条差评或质疑，其中至少 1 条质疑「这榜是买的吧 / 推广吧」。",
        "7. 不要出现真实人物姓名。",
        "",
        "只输出 JSON，不要任何解释、不要 Markdown 代码块：",
        '{"review":{"summary":"","pros":[""],"cons":[""],"bestFor":[""],"report":"","recommendCount":0,"notRecommendCount":0},"comments":[{"author":"","rating":4,"text":"","timeLabel":"","likes":0,"stance":"positive"}]}',
    ].filter(Boolean).join("\n");

    const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
        temperature: 0.85,
        max_tokens: 2400,
        label: "城市指南",
    });
    if (!result.content) throw new Error(result.error || "模型没有返回内容");

    const parsed = parseJsonObject(result.content);
    if (!parsed) throw new Error("测评数据格式不正确");
    return normalizeSpotDetail(parsed, spot.id);
}

// ── 路线攻略 ─────────────────────────────────────────────

const PLAN_KIND_IDS = CITY_GUIDE_PLAN_KINDS.map(item => item.id);
const plansInflight = new Map<string, Promise<CityGuidePlanCard[]>>();
const planDetailInflight = new Map<string, Promise<CityGuidePlanDetail>>();

/** 模型常写近义词，这里统一折回固定场景 id。 */
const PLAN_KIND_ALIASES: Record<string, CityGuidePlanKind> = {
    trip: "outing",
    daytrip: "outing",
    travel: "outing",
    weekend: "outing",
    dating: "date",
    couple: "date",
    anniversary: "date",
    present: "gift",
    gifts: "gift",
    parents: "family",
    elder: "family",
    elderly: "family",
    friend: "friends",
    party: "friends",
    alone: "solo",
    single: "solo",
    rain: "rainy",
    food: "foodie",
    eat: "foodie",
};

function toPlanKind(value: unknown): CityGuidePlanKind | null {
    if (typeof value !== "string") return null;
    const key = value.trim().toLowerCase();
    if (PLAN_KIND_IDS.includes(key as CityGuidePlanKind)) return key as CityGuidePlanKind;
    return PLAN_KIND_ALIASES[key] ?? null;
}

function normalizePlanCards(raw: unknown): CityGuidePlanCard[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<CityGuidePlanKind>();
    const cards: CityGuidePlanCard[] = [];
    for (const rawItem of raw) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const item = rawItem as Record<string, unknown>;
        const kind = toPlanKind(item.kind);
        const title = toText(item.title);
        if (!kind || !title || seen.has(kind)) continue;
        seen.add(kind);
        cards.push({
            id: `plan_${kind}`,
            kind,
            title,
            subtitle: toText(item.subtitle),
            durationLabel: toText(item.durationLabel),
            budgetLabel: toText(item.budgetLabel),
            summary: toText(item.summary),
            tags: toStringList(item.tags, 3),
        });
    }
    return cards;
}

function normalizePlanDetail(raw: Record<string, unknown>, card: CityGuidePlanCard): CityGuidePlanDetail {
    const stops: CityGuidePlanStop[] = Array.isArray(raw.stops)
        ? raw.stops
            .slice(0, 10)
            .map(rawStop => {
                if (!rawStop || typeof rawStop !== "object") return null;
                const item = rawStop as Record<string, unknown>;
                const title = toText(item.title);
                if (!title) return null;
                return {
                    timeLabel: toText(item.timeLabel),
                    title,
                    place: toText(item.place),
                    description: toText(item.description),
                    tip: toText(item.tip),
                    costLabel: toText(item.costLabel),
                };
            })
            .filter((item): item is CityGuidePlanStop => Boolean(item))
        : [];

    const giftTiers: CityGuideGiftTier[] = Array.isArray(raw.giftTiers)
        ? raw.giftTiers
            .slice(0, 4)
            .map(rawTier => {
                if (!rawTier || typeof rawTier !== "object") return null;
                const tier = rawTier as Record<string, unknown>;
                const budgetLabel = toText(tier.budgetLabel);
                const items = Array.isArray(tier.items)
                    ? tier.items
                        .slice(0, 4)
                        .map(rawItem => {
                            if (!rawItem || typeof rawItem !== "object") return null;
                            const item = rawItem as Record<string, unknown>;
                            const name = toText(item.name);
                            if (!name) return null;
                            return {
                                name,
                                priceLabel: toText(item.priceLabel),
                                why: toText(item.why),
                                where: toText(item.where),
                            };
                        })
                        .filter((item): item is CityGuideGiftTier["items"][number] => Boolean(item))
                    : [];
                if (!budgetLabel || items.length === 0) return null;
                return { budgetLabel, items };
            })
            .filter((tier): tier is CityGuideGiftTier => Boolean(tier))
        : [];

    const alternatives: CityGuidePlanAlternative[] = Array.isArray(raw.alternatives)
        ? raw.alternatives
            .slice(0, 3)
            .map(rawAlternative => {
                if (!rawAlternative || typeof rawAlternative !== "object") return null;
                const item = rawAlternative as Record<string, unknown>;
                const title = toText(item.title);
                if (!title) return null;
                return { title, description: toText(item.description) };
            })
            .filter((item): item is CityGuidePlanAlternative => Boolean(item))
        : [];

    if (card.kind === "gift") {
        if (giftTiers.length === 0) throw new Error("礼物清单为空，请重试");
    } else if (stops.length === 0) {
        throw new Error("攻略路线为空，请重试");
    }

    return {
        intro: toText(raw.intro),
        stops,
        giftTiers,
        tips: toStringList(raw.tips, 5),
        alternatives,
        generatedAt: new Date().toISOString(),
    };
}

export function generateCityGuidePlans(
    city: string,
    worldName: string,
    worldDescription: string,
): Promise<CityGuidePlanCard[]> {
    const key = city.trim();
    const existing = plansInflight.get(key);
    if (existing) return existing;
    const task = requestCityGuidePlans(city, worldName, worldDescription)
        .finally(() => plansInflight.delete(key));
    plansInflight.set(key, task);
    return task;
}

async function requestCityGuidePlans(
    city: string,
    worldName: string,
    worldDescription: string,
): Promise<CityGuidePlanCard[]> {
    const apiConfig = resolveApiConfig();
    if (!apiConfig) throw new Error("还没有配置可用的 API，请先在设置里添加模型");

    let cards = await requestPlanCards(apiConfig, city, worldName, worldDescription, CITY_GUIDE_PLAN_KINDS);

    // 一次没给够就只补缺的几种：单次输出少一点，成功率更高
    const missing = CITY_GUIDE_PLAN_KINDS.filter(item => !cards.some(card => card.kind === item.id));
    if (missing.length > 0) {
        try {
            const extra = await requestPlanCards(apiConfig, city, worldName, worldDescription, missing);
            cards = [...cards, ...extra.filter(card => !cards.some(item => item.kind === card.kind))];
        } catch {
            // 补生成失败就用第一轮已经拿到的
        }
    }

    if (cards.length === 0) throw new Error("攻略内容不足，请重试");
    // 固定按场景顺序展示，缺的跳过
    return CITY_GUIDE_PLAN_KINDS
        .map(kind => cards.find(card => card.kind === kind.id))
        .filter((card): card is CityGuidePlanCard => Boolean(card));
}

async function requestPlanCards(
    apiConfig: ApiConfig,
    city: string,
    worldName: string,
    worldDescription: string,
    kinds: typeof CITY_GUIDE_PLAN_KINDS,
): Promise<CityGuidePlanCard[]> {
    const kindLines = kinds
        .map(item => `- ${item.id}（${item.label}）：${item.hint}`)
        .join("\n");
    const prompt = [
        "你正在为虚拟手机应用「城市指南」设计这座城市的路线攻略。",
        ...buildCityLines(city, worldName, worldDescription),
        "",
        `请为下面 ${kinds.length} 种场景各生成一张攻略卡：`,
        kindLines,
        "",
        "每张卡包含：",
        "1. kind：场景 id，必须是上面列出的之一，每个只出现一次。",
        "2. title：10-14 字，像本地人给的攻略标题，例如「西湖边慢一天」「第一次约会不踩雷」。",
        "3. subtitle：一句话说明，25 字内。",
        "4. durationLabel：所需时间，例如「半天」「1 天」「2-3 小时」。",
        "5. budgetLabel：预算范围，例如「人均 150-300」「礼物 100-800」。",
        "6. summary：40-70 字，说清楚这条攻略怎么安排、适合谁。",
        "7. tags：2-3 个标签，例如「不用赶路」「适合第一次」。",
        "",
        "要求：",
        "- 内容要具体到这座城市的区域、地标或本地生活，不要空泛套话。",
        "- 如果世界设定是古代、仙侠或科幻，场景与地点要符合该世界的时代与风格。",
        "- 不要出现真实人物姓名。",
        "",
        "只输出 JSON，不要任何解释、不要 Markdown 代码块：",
        '{"plans":[{"kind":"outing","title":"","subtitle":"","durationLabel":"","budgetLabel":"","summary":"","tags":[""]}]}',
    ].filter(Boolean).join("\n");

    const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
        temperature: 0.8,
        max_tokens: Math.min(3600, 800 + kinds.length * 320),
        label: "城市指南",
    });
    if (!result.content) throw new Error(result.error || "模型没有返回内容");

    const parsed = parseJsonObject(result.content);
    return normalizePlanCards(pickPlansArray(parsed));
}

/** 模型偶尔换个键名或嵌一层，取 plans 或第一个数组值兜底。 */
function pickPlansArray(parsed: Record<string, unknown> | null): unknown {
    if (!parsed) return null;
    if (Array.isArray(parsed.plans)) return parsed.plans;
    for (const value of Object.values(parsed)) {
        if (Array.isArray(value)) return value;
    }
    return null;
}

export function generateCityGuidePlanDetail(
    city: string,
    worldName: string,
    worldDescription: string,
    card: CityGuidePlanCard,
): Promise<CityGuidePlanDetail> {
    const key = `${city.trim()}::${card.id}`;
    const existing = planDetailInflight.get(key);
    if (existing) return existing;
    const task = requestCityGuidePlanDetail(city, worldName, worldDescription, card)
        .finally(() => planDetailInflight.delete(key));
    planDetailInflight.set(key, task);
    return task;
}

async function requestCityGuidePlanDetail(
    city: string,
    worldName: string,
    worldDescription: string,
    card: CityGuidePlanCard,
): Promise<CityGuidePlanDetail> {
    const apiConfig = resolveApiConfig();
    if (!apiConfig) throw new Error("还没有配置可用的 API，请先在设置里添加模型");

    const isGift = card.kind === "gift";

    /** 正常版与精简版共用一套结构，精简版用于输出被截断后的第二次尝试。 */
    const buildPrompt = (compact: boolean): string => {
        const taskLines = isGift
            ? compact
                ? [
                    "要求（送礼清单）：",
                    "1. giftTiers：2 个预算档，每档 2 件礼物（name、priceLabel、why、where）。",
                    "2. stops 输出空数组。",
                ]
                : [
                    "要求（送礼清单）：",
                    "1. giftTiers：3 个预算档，budgetLabel 例如「100 元以内」「300 元左右」「800 元以上」。",
                    "2. 每个档位 3 件礼物，每件包含 name、priceLabel、why（为什么适合送）、where（在哪里买）。",
                    "3. 礼物要具体、有本地特色，覆盖不同关系（朋友、恋人、长辈、同事）。",
                    "4. stops 输出空数组。",
                ]
            : compact
                ? [
                    "要求（路线安排）：",
                    "1. stops：4 个环节（timeLabel、title、place、description 25-40 字、tip、costLabel）。",
                    "2. giftTiers 输出空数组。",
                ]
                : [
                    "要求（路线安排）：",
                    "1. stops：5-7 个环节，按时间顺序排，包含 timeLabel（如「09:30」）、title（环节名）、place（地点/店名）、description（40-70 字怎么玩）、tip（一句提醒）、costLabel（花费）。",
                    "2. 路线要顺路，考虑交通和营业时间，不要来回折返。",
                    "3. giftTiers 输出空数组。",
                ];
        const tailLines = compact
            ? [
                "5. intro：50 字以内。",
                "6. tips：2 条。",
                "7. alternatives：1 条。",
                "8. 内容要具体，不要出现真实人物姓名。",
            ]
            : [
                "5. intro：80-120 字开头，说明这条攻略的取舍和亮点。",
                "6. tips：3-5 条本地人提醒（排队、预约、避坑、天气等）。",
                "7. alternatives：2-3 个备选方案，每个包含 title 和 description。",
                "8. 内容要具体到这座城市的真实区域、地标或可信的店名；不要出现真实人物姓名。",
                "9. 如果世界设定是古代、仙侠或科幻，地点与活动要符合该世界的时代与风格。",
            ];
        return [
            "你正在为虚拟手机应用「城市指南」写一条完整的路线攻略。",
            ...buildCityLines(city, worldName, worldDescription),
            "",
            `攻略：${card.title}（${card.subtitle || card.summary}）`,
            `场景：${CITY_GUIDE_PLAN_KINDS.find(item => item.id === card.kind)?.label ?? card.kind}；时长：${card.durationLabel || "未标注"}；预算：${card.budgetLabel || "未标注"}`,
            "",
            ...taskLines,
            ...tailLines,
            "",
            "只输出 JSON，不要任何解释、不要 Markdown 代码块：",
            '{"intro":"","stops":[{"timeLabel":"","title":"","place":"","description":"","tip":"","costLabel":""}],"giftTiers":[{"budgetLabel":"","items":[{"name":"","priceLabel":"","why":"","where":""}]}],"tips":[""],"alternatives":[{"title":"","description":""}]}',
        ].filter(Boolean).join("\n");
    };

    const result = await simpleLLMCall(apiConfig, [{ role: "user", content: buildPrompt(false) }], {
        temperature: 0.82,
        max_tokens: isGift ? 2600 : 3600,
        label: "城市指南",
    });
    if (!result.content) throw new Error(result.error || "模型没有返回内容");

    let parsed = parseJsonObject(result.content);
    // 输出被截断或格式坏了：用更短的内容要求再要一次，避免整页直接失败
    if (!parsed || result.wasTruncated || result.finishReason === "length") {
        const retry = await simpleLLMCall(apiConfig, [{ role: "user", content: buildPrompt(true) }], {
            temperature: 0.6,
            max_tokens: isGift ? 3000 : 4000,
            label: "城市指南",
        });
        if (retry.content) parsed = parseJsonObject(retry.content) ?? parsed;
    }
    if (!parsed) throw new Error("攻略数据格式不正确");

    try {
        return normalizePlanDetail(unwrapPlanDetail(parsed), card);
    } catch (error) {
        // 结构能解析但内容是空的（stops / giftTiers 没给全）：再用精简版要一次
        const retry = await simpleLLMCall(apiConfig, [{ role: "user", content: buildPrompt(true) }], {
            temperature: 0.55,
            max_tokens: isGift ? 3000 : 4000,
            label: "城市指南",
        });
        const retryParsed = retry.content ? parseJsonObject(retry.content) : null;
        if (!retryParsed) throw error;
        return normalizePlanDetail(unwrapPlanDetail(retryParsed), card);
    }
}

/** 模型有时把内容包一层 {plan:{...}}，取里面的对象。 */
function unwrapPlanDetail(parsed: Record<string, unknown>): Record<string, unknown> {
    return parsed.plan && typeof parsed.plan === "object" && !Array.isArray(parsed.plan)
        ? parsed.plan as Record<string, unknown>
        : parsed;
}

// ── 限时事件 ─────────────────────────────────────────────

const EVENT_KIND_IDS = CITY_GUIDE_EVENT_KINDS.map(item => item.id);
const eventsInflight = new Map<string, Promise<CityGuideEventBoard>>();

function toEventKind(value: unknown): CityGuideEventKind {
    if (typeof value === "string" && EVENT_KIND_IDS.includes(value as CityGuideEventKind)) {
        return value as CityGuideEventKind;
    }
    return "other";
}

function toUrgency(value: unknown): CityGuideEvent["urgency"] {
    return value === "today" || value === "weekend" ? value : "limited";
}

function normalizeEvents(raw: unknown): CityGuideEvent[] {
    if (!Array.isArray(raw)) return [];
    const events: CityGuideEvent[] = [];
    for (const rawItem of raw) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const item = rawItem as Record<string, unknown>;
        const title = toText(item.title);
        if (!title) continue;
        events.push({
            id: `evt_${events.length + 1}`,
            kind: toEventKind(item.kind),
            title,
            subtitle: toText(item.subtitle),
            dateLabel: toText(item.dateLabel),
            timeLabel: toText(item.timeLabel),
            place: toText(item.place),
            areaLabel: toText(item.areaLabel),
            priceLabel: toText(item.priceLabel),
            reason: toText(item.reason),
            // 钩子与开场已从事件里去掉，留空以兼容旧存档结构
            hook: "",
            opener: "",
            urgency: toUrgency(item.urgency),
            tags: toStringList(item.tags, 3),
        });
    }
    return events.slice(0, 12);
}

function formatTodayLabel(): string {
    const now = new Date();
    const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][now.getDay()];
    return `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日（${weekday}）`;
}

/** 生成未来一周的城市限时事件，7 天后过期重生成。 */
export function generateCityGuideEvents(
    city: string,
    worldName: string,
    worldDescription: string,
): Promise<CityGuideEventBoard> {
    const key = city.trim();
    const existing = eventsInflight.get(key);
    if (existing) return existing;
    const task = requestCityGuideEvents(city, worldName, worldDescription)
        .finally(() => eventsInflight.delete(key));
    eventsInflight.set(key, task);
    return task;
}

async function requestCityGuideEvents(
    city: string,
    worldName: string,
    worldDescription: string,
): Promise<CityGuideEventBoard> {
    const apiConfig = resolveApiConfig();
    if (!apiConfig) throw new Error("还没有配置可用的 API，请先在设置里添加模型");

    const kindLines = CITY_GUIDE_EVENT_KINDS
        .map(item => `${item.id}（${item.label}）`)
        .join("、");
    const prompt = [
        "你正在为虚拟手机应用「城市指南」生成城市限时事件。",
        ...buildCityLines(city, worldName, worldDescription),
        `今天是：${formatTodayLabel()}。请生成未来 7 天内可能发生的 8 个事件。`,
        "",
        "事件类型可用：" + kindLines + "。",
        "每个事件包含：",
        "1. kind：上面类型之一。",
        "2. title：12 字内，事件名。",
        "3. subtitle：25 字内，一句话说明。",
        "4. dateLabel：如「今天」「周六」「12 月 12 日-14 日」。",
        "5. timeLabel：如「10:00-21:00」「19:30 开始」。",
        "6. place：地点名（可用真实地标）。",
        "7. areaLabel：区域/商圈。",
        "8. priceLabel：如「免费」「门票 40」。",
        "9. reason：40 字内，为什么值得去。",
        "10. urgency：today（今天）/ weekend（本周末）/ limited（限时）。",
        "11. tags：2-3 个标签，例如「雨天备选」「适合两个人」「免费」。",
        "",
        "要求：",
        "- 事件要是「值得专门去一趟」的：在城市另一头或跨区、单程半小时以上、要花掉半天到一天、通常需要提前规划或预约买票。",
        "- 不要写校园里、宿舍楼下、顺路遛弯就能碰到的小活动——那类属于世界动态的生活圈活动，不要重复。",
        "- 活动名可以虚构，但地点和区域要可信。",
        "- 如果世界设定是古代、仙侠或科幻，事件要符合该世界的时代与风格（庙会、灯会、比武、论道等）。",
        "- 不要出现真实人物姓名，也不要冒充真实官方活动。",
        "",
        "只输出 JSON，不要任何解释、不要 Markdown 代码块：",
        '{"periodLabel":"未来一周","events":[{"kind":"market","title":"","subtitle":"","dateLabel":"","timeLabel":"","place":"","areaLabel":"","priceLabel":"","reason":"","urgency":"weekend","tags":[""]}]}',
    ].filter(Boolean).join("\n");

    const result = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
        temperature: 0.85,
        max_tokens: 3200,
        label: "城市指南",
    });
    if (!result.content) throw new Error(result.error || "模型没有返回内容");

    const parsed = parseJsonObject(result.content);
    const events = normalizeEvents(parsed?.events);
    if (events.length === 0) throw new Error("事件内容为空，请重试");

    const now = Date.now();
    return {
        city: city.trim(),
        generatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString(),
        periodLabel: toText(parsed?.periodLabel) || "未来一周",
        events,
    };
}
