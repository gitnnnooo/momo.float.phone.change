// Otome（otomekoe.moe）音源：搜索作品、取章节、生成本地代理播放地址。
// 站点是 WordPress 页面，解析都在 /api/music/otome 路由里做，这里只做前端友好的封装。
// 音频是 HLS（同一作品所有章节共用一条 m3u8，只靠起点区分），播放交给 hls.js。

export type OtomeWork = {
    /** WordPress 文章 id，也是详情页路径 /<id>/。 */
    id: string;
    title: string;
    /** 封面（走本地代理，避免直连被挡）。 */
    coverUrl?: string;
    /** 分类，含社团名与「女性向け」之类的标签。 */
    categories: string[];
};

export type OtomeChapter = {
    title: string;
    /** 章节在该流里的起点（毫秒）。 */
    startMs: number;
};

export type OtomeWorkDetail = {
    id: string;
    title: string;
    /** 封面（走本地代理）。 */
    coverUrl?: string;
    /** 上游 m3u8 绝对地址，播放前需套 otomeStreamUrl。 */
    streamUrl: string;
    chapters: OtomeChapter[];
};

/** 封面走后端代理：站点图床 CORS 不友好，浏览器直连显示不出来。 */
export function otomeCoverUrl(url: string): string {
    return `/api/music/otome/cover?url=${encodeURIComponent(url)}`;
}

/** 音频（m3u8 与分片）都走后端代理：同源、支持 Range。 */
export function otomeStreamUrl(upstreamUrl: string): string {
    return `/api/music/otome/media?url=${encodeURIComponent(upstreamUrl)}`;
}

type ApiPayload = { data?: unknown; error?: string; status?: number };

async function callApi(path: string): Promise<ApiPayload> {
    try {
        const res = await fetch(`/api/music/otome/${path}`, { cache: "no-store" });
        const text = await res.text();
        if (!res.ok) {
            // 路由统一返回 { error }，拿不到就按状态码兜底
            let message = "";
            try {
                const parsed = JSON.parse(text) as { error?: string };
                message = typeof parsed?.error === "string" ? parsed.error : "";
            } catch { /* 非 JSON 就忽略 */ }
            return { error: message || `Otome 返回 ${res.status}`, status: res.status };
        }
        return { data: JSON.parse(text) };
    } catch {
        return { error: "无法连接 Otome" };
    }
}

function textOf(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function mapWork(raw: Record<string, unknown>): OtomeWork | null {
    const id = textOf(raw.id);
    if (!id) return null;
    const categories = Array.isArray(raw.categories)
        ? raw.categories.map(item => textOf(item)).filter(Boolean)
        : [];
    const cover = textOf(raw.coverUrl);
    return {
        id,
        title: textOf(raw.title) || `作品 ${id}`,
        coverUrl: cover ? otomeCoverUrl(cover) : undefined,
        categories,
    };
}

/** 搜索作品：page 从 1 开始，每页 14 条。 */
export async function searchOtomeWorks(
    keyword: string,
    page = 1,
): Promise<{ works: OtomeWork[]; hasMore: boolean; error?: string }> {
    const query = keyword.trim();
    if (!query) return { works: [], hasMore: false };
    const params = new URLSearchParams({ keyword: query, page: String(page) });
    const result = await callApi(`search?${params.toString()}`);
    if (result.error) return { works: [], hasMore: false, error: result.error };
    const payload = result.data as Record<string, unknown> | null;
    const list = payload && Array.isArray(payload.works) ? payload.works as Record<string, unknown>[] : [];
    return {
        works: list.map(mapWork).filter((item): item is OtomeWork => !!item),
        hasMore: payload?.hasMore === true,
    };
}

/** 站点最新作品（首页列表）：page 从 1 开始，每页 14 条。 */
export async function listLatestOtomeWorks(
    page = 1,
): Promise<{ works: OtomeWork[]; hasMore: boolean; error?: string }> {
    const result = await callApi(`latest?page=${page}`);
    if (result.error) return { works: [], hasMore: false, error: result.error };
    const payload = result.data as Record<string, unknown> | null;
    const list = payload && Array.isArray(payload.works) ? payload.works as Record<string, unknown>[] : [];
    return {
        works: list.map(mapWork).filter((item): item is OtomeWork => !!item),
        hasMore: payload?.hasMore === true,
    };
}

/** 取一部作品的信息与章节表（音频是一条完整 HLS 流，章节只有起点）。 */
export async function loadOtomeWork(id: string): Promise<{ work?: OtomeWorkDetail; error?: string }> {
    const workId = id.trim();
    if (!workId) return { error: "缺少作品 id" };
    const result = await callApi(`work?id=${encodeURIComponent(workId)}`);
    if (result.error) return { error: result.error };
    const payload = result.data as Record<string, unknown> | null;
    const streamUrl = textOf(payload?.streamUrl);
    if (!payload || !streamUrl) return { error: "没有找到可播放的音频地址" };
    const cover = textOf(payload.coverUrl);
    const chapters = Array.isArray(payload.chapters)
        ? (payload.chapters as Record<string, unknown>[]).map((item, index) => ({
            title: textOf(item?.title) || `Tr.${index + 1}`,
            startMs: Number.isFinite(Number(item?.startMs)) ? Math.max(0, Number(item.startMs)) : 0,
        }))
        : [];
    return {
        work: {
            id: textOf(payload.id) || workId,
            title: textOf(payload.title) || `作品 ${workId}`,
            coverUrl: cover ? otomeCoverUrl(cover) : undefined,
            streamUrl,
            chapters,
        },
    };
}
