// ASMR18（asmr18.fans）音源：作品列表/搜索走后端路由。
// 站点是 WordPress，解析都在 /api/music/asmr18 路由里做。
// 音频是 HLS：地址由站点签名且只放行站点 Origin，统一走后端代理（/api/music/asmr18/stream.m3u8）。

export type Asmr18Work = {
    /** 作品 slug，形如 rj01478161。 */
    slug: string;
    /** 分区：girls / boys / allages。 */
    section: string;
    title: string;
    /** 封面（走后端代理，图床国内直连不通）。 */
    coverUrl?: string;
    /** 站点上的发布时间文案。 */
    date?: string;
};

export type Asmr18WorkDetail = {
    slug: string;
    title: string;
    coverUrl?: string;
    /** CDN 上的 m3u8 绝对地址，可直接交给播放器。 */
    streamUrl: string;
};

/** 封面走后端代理：DLsite 图床 CORS 与网络都不友好，浏览器直连显示不出来。 */
export function asmr18CoverUrl(url: string): string {
    return `/api/music/asmr18/cover?url=${encodeURIComponent(url)}`;
}

/** RJ 号：slug 形如 rj01478161，CDN 目录与文件名用大写。 */
export function asmr18RjCode(slug: string): string {
    return slug.trim().toUpperCase();
}

/** 播放地址：站点签名 CDN 只放行站点自己的 Origin，浏览器直连会 403，走同源代理。 */
export function asmr18StreamUrl(slug: string, section = "girls"): string {
    const params = new URLSearchParams({ slug: slug.trim().toLowerCase(), section: section || "girls" });
    return `/api/music/asmr18/stream.m3u8?${params.toString()}`;
}

/** 站点导航上的六个分类：三个受众向 + 三个排序榜。 */
export type Asmr18Category = "girls" | "boys" | "allages" | "trend" | "popularity" | "rated";

/** 分类条：顺序与站点头部导航一致。 */
export const ASMR18_CATEGORIES: { id: Asmr18Category; label: string }[] = [
    { id: "girls", label: "乙女向" },
    { id: "boys", label: "男性向" },
    { id: "allages", label: "全年龄" },
    { id: "trend", label: "急上昇" },
    { id: "popularity", label: "人气" },
    { id: "rated", label: "高评分" },
];

/** 分区名，用作列表里的副标题。 */
export function asmr18SectionLabel(section: string): string {
    if (section === "girls") return "乙女向";
    if (section === "boys") return "男性向";
    if (section === "allages") return "全年齢";
    return "ASMR18";
}

/** 站点日期文案（2026年7月25日4時）→ 2026/7/25：只留日期，去掉小时。 */
export function asmr18DateLabel(date?: string): string | undefined {
    const raw = date?.trim();
    if (!raw) return undefined;
    const match = raw.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (!match) return raw;
    return `${match[1]}/${match[2]}/${match[3]}`;
}

/** 一部作品只有一条音频，直接由列表数据加成可播放的曲目信息。 */
export function toAsmr18Detail(work: Asmr18Work): Asmr18WorkDetail {
    return {
        slug: work.slug,
        title: work.title,
        coverUrl: work.coverUrl,
        streamUrl: asmr18StreamUrl(work.slug, work.section),
    };
}

type ApiPayload = { data?: unknown; error?: string; status?: number };

async function callApi(path: string): Promise<ApiPayload> {
    try {
        const res = await fetch(`/api/music/asmr18/${path}`, { cache: "no-store" });
        const text = await res.text();
        if (!res.ok) {
            // 路由统一返回 { error }，拿不到就按状态码兜底
            let message = "";
            try {
                const parsed = JSON.parse(text) as { error?: string };
                message = typeof parsed?.error === "string" ? parsed.error : "";
            } catch { /* 非 JSON 就忽略 */ }
            return { error: message || `ASMR18 返回 ${res.status}`, status: res.status };
        }
        return { data: JSON.parse(text) };
    } catch {
        return { error: "无法连接 ASMR18" };
    }
}

function textOf(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function mapWork(raw: Record<string, unknown>): Asmr18Work | null {
    const slug = textOf(raw.slug);
    if (!slug) return null;
    const cover = textOf(raw.coverUrl);
    return {
        slug,
        section: textOf(raw.section) || "girls",
        title: textOf(raw.title) || slug.toUpperCase(),
        coverUrl: cover ? asmr18CoverUrl(cover) : undefined,
        date: textOf(raw.date) || undefined,
    };
}

function readList(payload: Record<string, unknown> | null): { works: Asmr18Work[]; hasMore: boolean } {
    const list = payload && Array.isArray(payload.works) ? payload.works as Record<string, unknown>[] : [];
    return {
        works: list.map(mapWork).filter((item): item is Asmr18Work => !!item),
        hasMore: payload?.hasMore === true,
    };
}

/** 搜索作品：page 从 1 开始，每页 24 条。 */
export async function searchAsmr18Works(
    keyword: string,
    page = 1,
): Promise<{ works: Asmr18Work[]; hasMore: boolean; error?: string }> {
    const query = keyword.trim();
    if (!query) return { works: [], hasMore: false };
    const params = new URLSearchParams({ keyword: query, page: String(page) });
    const result = await callApi(`search?${params.toString()}`);
    if (result.error) return { works: [], hasMore: false, error: result.error };
    return readList(result.data as Record<string, unknown> | null);
}

/** 站点某个分类的作品列表：page 从 1 开始，每页 24 条。 */
export async function listAsmr18Works(
    category: Asmr18Category,
    page = 1,
): Promise<{ works: Asmr18Work[]; hasMore: boolean; error?: string }> {
    const params = new URLSearchParams({ section: category, page: String(page) });
    const result = await callApi(`latest?${params.toString()}`);
    if (result.error) return { works: [], hasMore: false, error: result.error };
    return readList(result.data as Record<string, unknown> | null);
}

/** 乙女向列表（兼容旧调用）。 */
export async function listLatestAsmr18Works(
    page = 1,
): Promise<{ works: Asmr18Work[]; hasMore: boolean; error?: string }> {
    return listAsmr18Works("girls", page);
}

/** 作品页标签：声优 / 社团 / 类型，href 是站点上的归档路径。 */
export type Asmr18Tag = { name: string; kind: "cv" | "circle" | "genre"; href: string };

/** 按标签筛列表：path 形如 /genre/耳舐め/、/cv/名字/、/circle/社团/。 */
export async function listAsmr18ByPath(
    path: string,
    page = 1,
): Promise<{ works: Asmr18Work[]; hasMore: boolean; error?: string }> {
    const params = new URLSearchParams({ path, page: String(page) });
    const result = await callApi(`browse?${params.toString()}`);
    if (result.error) return { works: [], hasMore: false, error: result.error };
    return readList(result.data as Record<string, unknown> | null);
}

/** 作品标签缓存：同一部作品来回播放不重复抓页面。 */
const workTagsCache = new Map<string, Asmr18Tag[]>();

/** 列表要显示声优：列表卡片里没有 CV，按作品页批量补（一次最多 24 部，返回 slug → 声优名）。 */
export async function getAsmr18CvNames(items: { section: string; slug: string }[]): Promise<Record<string, string>> {
    if (items.length === 0) return {};
    const param = items.slice(0, 24).map(item => `${item.section}:${item.slug}`).join(",");
    const result = await callApi(`cv?items=${encodeURIComponent(param)}`);
    const payload = result.data as { cv?: unknown } | null;
    const cv = payload?.cv;
    if (!cv || typeof cv !== "object") return {};
    const map: Record<string, string> = {};
    for (const [slug, name] of Object.entries(cv as Record<string, unknown>)) {
        const text = textOf(name);
        if (text) map[slug] = text;
    }
    return map;
}

/** 关联作品缓存：作品页底部的「関連」列表，同一部作品不重复抓。 */
const relatedCache = new Map<string, Asmr18Work[]>();

/** 取作品页底部的关联作品，失败时返回空数组。 */
export async function getAsmr18RelatedWorks(slug: string, section?: string): Promise<Asmr18Work[]> {
    const key = `${section || "girls"}:${slug}`;
    const cached = relatedCache.get(key);
    if (cached) return cached;
    const params = new URLSearchParams({ slug, section: section || "girls" });
    const result = await callApi(`related?${params.toString()}`);
    if (result.error) return [];
    const works = readList(result.data as Record<string, unknown> | null).works;
    relatedCache.set(key, works);
    return works;
}

/** 取作品页上的标签（声优 / 社团 / 类型），失败时返回空数组。 */
export async function getAsmr18WorkTags(slug: string, section?: string): Promise<Asmr18Tag[]> {
    const key = `${section || "girls"}:${slug}`;
    const cached = workTagsCache.get(key);
    if (cached) return cached;
    const params = new URLSearchParams({ slug, section: section || "girls" });
    const result = await callApi(`tags?${params.toString()}`);
    if (result.error) return [];
    const payload = result.data as { tags?: unknown } | null;
    const tags = Array.isArray(payload?.tags)
        ? (payload!.tags as Record<string, unknown>[])
            .map(item => {
                const name = typeof item?.name === "string" ? item.name.trim() : "";
                const href = typeof item?.href === "string" ? item.href : "";
                const kind = item?.kind === "cv" || item?.kind === "circle" ? item.kind : "genre";
                return name && href ? { name, kind, href } as Asmr18Tag : null;
            })
            .filter((item): item is Asmr18Tag => !!item)
        : [];
    workTagsCache.set(key, tags);
    return tags;
}
