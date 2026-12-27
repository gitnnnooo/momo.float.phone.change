// BLGO18（blgo18.fans）音源：BL 音声作品列表/搜索走后端路由。
// 站点是 WordPress，解析都在 /api/music/blgo 路由里做。
// 音频是 HLS：地址由站点签名且只放行站点 Origin，统一走后端代理（/api/music/blgo/stream.m3u8）。

export type BlgoWork = {
    /** 作品编号（站点上的数字 id）。 */
    slug: string;
    /** 分区：asmr（BLボイス）/ fanfiction（BL二次創作）。 */
    section: string;
    title: string;
    /** 封面（走后端代理，图床国内直连不通）。 */
    coverUrl?: string;
    /** 站点上的发布日期文案。 */
    date?: string;
    /** 列表卡片上带的声优名。 */
    cvs?: string[];
};

/** 作品页标签：声优 / 系列 / 标签，href 是站点归档路径。 */
export type BlgoTag = { name: string; kind: string; href: string };

/** 作品详情：多个音频文件（页签）+ 标签 + 关联作品。 */
export type BlgoDetail = {
    /** 播放器页签上的文件编号，如 BJ277630；每部作品通常只有一个。 */
    codes: string[];
    tags: BlgoTag[];
    related: BlgoWork[];
};

export type BlgoCategory = "asmr" | "fanfiction" | "trend" | "popularity" | "rated";

/** 分类条：顺序与站点头部导航一致。 */
export const BLGO_CATEGORIES: { id: BlgoCategory; label: string }[] = [
    { id: "asmr", label: "BL配音" },
    { id: "fanfiction", label: "BL二次创作" },
    { id: "trend", label: "急上昇" },
    { id: "popularity", label: "人气" },
    { id: "rated", label: "高评分" },
];

/** 封面走后端代理：DLsite 图床 CORS 与网络都不友好，浏览器直连显示不出来。 */
export function blgoCoverUrl(url: string): string {
    return `/api/music/blgo/cover?url=${encodeURIComponent(url)}`;
}

/** 播放地址：站点签名 CDN 只放行站点自己的 Origin，浏览器直连会 403，走同源代理。 */
export function blgoStreamUrl(slug: string, section: string, code: string): string {
    const params = new URLSearchParams({ slug, section: section || "asmr", code: code.trim() });
    return `/api/music/blgo/stream.m3u8?${params.toString()}`;
}

/** 分区名，用作列表里的副标题。 */
export function blgoSectionLabel(section: string): string {
    if (section === "asmr") return "BL配音";
    if (section === "fanfiction") return "BL二次创作";
    if (section === "trend") return "急上昇";
    if (section === "popularity") return "人气";
    if (section === "rated") return "高评分";
    return "BLGO";
}

/** 曲目 id：把作品编号和文件编号都带上，播放页据此取标签与关联作品。 */
export function blgoTrackId(slug: string, code: string): string {
    return `blgo_${slug}_${code}`;
}

/** 从曲目 id 里取作品编号。 */
export function blgoSlugOf(trackId: string): string | null {
    const match = /^blgo_(\d+)_/.exec(trackId);
    return match ? match[1] : null;
}

type ApiPayload = { data?: unknown; error?: string; status?: number };

async function callApi(path: string): Promise<ApiPayload> {
    try {
        const res = await fetch(`/api/music/blgo/${path}`, { cache: "no-store" });
        const text = await res.text();
        if (!res.ok) {
            let message = "";
            try {
                const parsed = JSON.parse(text) as { error?: string };
                message = typeof parsed?.error === "string" ? parsed.error : "";
            } catch { /* 非 JSON 就忽略 */ }
            return { error: message || `BLGO 返回 ${res.status}`, status: res.status };
        }
        return { data: JSON.parse(text) };
    } catch {
        return { error: "无法连接 BLGO" };
    }
}

function textOf(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function mapWork(raw: Record<string, unknown>): BlgoWork | null {
    const slug = textOf(raw.slug);
    if (!slug) return null;
    const cover = textOf(raw.coverUrl);
    const cvs = Array.isArray(raw.cvs)
        ? raw.cvs.filter((item): item is string => typeof item === "string" && !!item)
        : undefined;
    return {
        slug,
        section: textOf(raw.section) || "asmr",
        title: textOf(raw.title) || slug,
        coverUrl: cover ? blgoCoverUrl(cover) : undefined,
        date: textOf(raw.date) || undefined,
        cvs: cvs && cvs.length > 0 ? cvs : undefined,
    };
}

function readList(payload: Record<string, unknown> | null): { works: BlgoWork[]; hasMore: boolean } {
    const list = payload && Array.isArray(payload.works) ? payload.works as Record<string, unknown>[] : [];
    return {
        works: list.map(mapWork).filter((item): item is BlgoWork => !!item),
        hasMore: payload?.hasMore === true,
    };
}

/** 分类列表：page 从 1 开始，每页 24 条。 */
export async function listBlgoWorks(
    category: BlgoCategory,
    page = 1,
): Promise<{ works: BlgoWork[]; hasMore: boolean; error?: string }> {
    const params = new URLSearchParams({ section: category, page: String(page) });
    const result = await callApi(`latest?${params.toString()}`);
    if (result.error) return { works: [], hasMore: false, error: result.error };
    return readList(result.data as Record<string, unknown> | null);
}

/** 搜索作品。 */
export async function searchBlgoWorks(
    keyword: string,
    page = 1,
): Promise<{ works: BlgoWork[]; hasMore: boolean; error?: string }> {
    const query = keyword.trim();
    if (!query) return { works: [], hasMore: false };
    const params = new URLSearchParams({ keyword: query, page: String(page) });
    const result = await callApi(`search?${params.toString()}`);
    if (result.error) return { works: [], hasMore: false, error: result.error };
    return readList(result.data as Record<string, unknown> | null);
}

/** 按标签筛列表：path 形如 /tag/xxx/、/cv/名字/、/series/xxx/。 */
export async function listBlgoByPath(
    path: string,
    page = 1,
): Promise<{ works: BlgoWork[]; hasMore: boolean; error?: string }> {
    const params = new URLSearchParams({ path, page: String(page) });
    const result = await callApi(`browse?${params.toString()}`);
    if (result.error) return { works: [], hasMore: false, error: result.error };
    return readList(result.data as Record<string, unknown> | null);
}

/** 作品详情缓存：同一部作品来回播放不重复抓页面。 */
const detailCache = new Map<string, BlgoDetail>();

/** 取作品详情（音频文件编号 / 标签 / 关联作品），失败时返回空数据。 */
export async function getBlgoDetail(slug: string, section?: string): Promise<BlgoDetail> {
    const key = `${section || "asmr"}:${slug}`;
    const cached = detailCache.get(key);
    if (cached) return cached;
    const params = new URLSearchParams({ slug, section: section || "asmr" });
    const result = await callApi(`detail?${params.toString()}`);
    const empty: BlgoDetail = { codes: [], tags: [], related: [] };
    if (result.error) return empty;
    const payload = result.data as Record<string, unknown> | null;
    const codes = Array.isArray(payload?.codes)
        ? (payload!.codes as unknown[]).filter((item): item is string => typeof item === "string" && !!item)
        : [];
    const tags = Array.isArray(payload?.tags)
        ? (payload!.tags as Record<string, unknown>[])
            .map(item => {
                const name = typeof item?.name === "string" ? item.name.trim() : "";
                const href = typeof item?.href === "string" ? item.href : "";
                const kind = typeof item?.kind === "string" ? item.kind : "tag";
                return name && href ? { name, kind, href } : null;
            })
            .filter((item): item is BlgoTag => !!item)
        : [];
    const related = Array.isArray(payload?.related)
        ? (payload!.related as Record<string, unknown>[])
            .map(mapWork)
            .filter((item): item is BlgoWork => !!item)
        : [];
    const detail: BlgoDetail = { codes, tags, related };
    detailCache.set(key, detail);
    return detail;
}
