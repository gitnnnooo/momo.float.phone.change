// ASMR18（asmr18.fans）音源：作品列表/搜索走后端路由，音频直连 CDN。
// 站点是 WordPress，解析都在 /api/music/asmr18 路由里做。
// 音频是 HLS（cdn3.cloudintech.net），分片相对路径、允许任意来源，浏览器可直接播放。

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

const CDN_ORIGIN = "https://cdn3.cloudintech.net";

/** 封面走后端代理：DLsite 图床 CORS 与网络都不友好，浏览器直连显示不出来。 */
export function asmr18CoverUrl(url: string): string {
    return `/api/music/asmr18/cover?url=${encodeURIComponent(url)}`;
}

/** RJ 号：slug 形如 rj01478161，CDN 目录与文件名用大写。 */
export function asmr18RjCode(slug: string): string {
    return slug.trim().toUpperCase();
}

/** 播放地址规律：/file/<RJ号>/<RJ号>.m3u8。 */
export function asmr18StreamUrl(slug: string): string {
    const code = asmr18RjCode(slug);
    return `${CDN_ORIGIN}/file/${code}/${code}.m3u8`;
}

/** 分区名，用作列表里的副标题。 */
export function asmr18SectionLabel(section: string): string {
    if (section === "girls") return "乙女向";
    if (section === "boys") return "男性向";
    if (section === "allages") return "全年齢";
    return "ASMR18";
}

/** 一部作品只有一条音频，直接由列表数据加成可播放的曲目信息。 */
export function toAsmr18Detail(work: Asmr18Work): Asmr18WorkDetail {
    return {
        slug: work.slug,
        title: work.title,
        coverUrl: work.coverUrl,
        streamUrl: asmr18StreamUrl(work.slug),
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

/** 站点最新作品（乙女向列表）：page 从 1 开始，每页 24 条。 */
export async function listLatestAsmr18Works(
    page = 1,
): Promise<{ works: Asmr18Work[]; hasMore: boolean; error?: string }> {
    const result = await callApi(`latest?page=${page}`);
    if (result.error) return { works: [], hasMore: false, error: result.error };
    return readList(result.data as Record<string, unknown> | null);
}
