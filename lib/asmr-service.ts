// ASMR.one 音源：搜索作品、取曲目、生成本地代理播放地址。
// 接口非官方公开文档，字段做了容错处理；媒体地址不落库，播放时再解析。

import { kvGet, kvSet } from "./kv-db";

const TOKEN_KEY = "asmr_one_token_v1";

export function loadAsmrToken(): string {
    try {
        return (kvGet(TOKEN_KEY) || "").trim();
    } catch {
        return "";
    }
}

export function saveAsmrToken(token: string): void {
    kvSet(TOKEN_KEY, token.trim());
}

export type AsmrWork = {
    id: number;
    title: string;
    circle?: string;
    vas: string[];
    tags: string[];
    hasSubtitle: boolean;
    /** 封面（走本地代理，避免直连被挡）。 */
    coverUrl?: string;
};

/** 封面地址：type 可用 main / sam / 240x240。 */
export function asmrCoverUrl(workId: number, type: "main" | "sam" | "240x240" = "240x240"): string {
    return `/api/music/asmr/cover/${workId}.jpg?type=${type}`;
}

export type AsmrTrack = {
    /** workId-index，给播放器当稳定 id。 */
    id: string;
    title: string;
    /** 上游原始媒体地址（绝对地址）。 */
    url: string;
    duration?: number;
    /** 同名字幕（.vtt / .lrc）的地址；播放时再取。 */
    subtitleUrl?: string;
};

function headers(): Record<string, string> {
    const token = loadAsmrToken();
    return token ? { "x-asmr-token": token } : {};
}

/** 音频走后端代理：同源、支持 Range、token 不外泄。 */
export function asmrMediaUrl(url: string): string {
    return `/api/music/asmr/media?url=${encodeURIComponent(url)}`;
}

type ApiResult = { data?: unknown; error?: string; status?: number };

async function callApi(path: string): Promise<ApiResult> {
    try {
        const res = await fetch(`/api/music/asmr/${path}`, { headers: headers(), cache: "no-store" });
        const text = await res.text();
        if (!res.ok) {
            // 公开接口一般不需要登录；真返回 401 说明这条内容受限
            if (res.status === 401 || /authorization token/i.test(text)) {
                return { error: "这条内容在 ASMR.one 上需要登录才能访问", status: 401 };
            }
            return { error: `ASMR.one 返回 ${res.status}`, status: res.status };
        }
        const data = JSON.parse(text) as Record<string, unknown> | unknown[];
        return { data };
    } catch {
        return { error: "无法连接 ASMR.one" };
    }
}

function textOf(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

function mapWork(raw: Record<string, unknown>): AsmrWork | null {
    const id = Number(raw.id);
    if (!Number.isFinite(id)) return null;
    const vas = Array.isArray(raw.vas)
        ? raw.vas.map(item => textOf((item as Record<string, unknown>)?.name)).filter(Boolean)
        : [];
    const tags = Array.isArray(raw.tags)
        ? raw.tags.map(item => textOf((item as Record<string, unknown>)?.name)).filter(Boolean)
        : [];
    return {
        id,
        title: textOf(raw.title) || `作品 ${id}`,
        circle: textOf(raw.name) || undefined,
        vas,
        tags,
        hasSubtitle: raw.has_subtitle === true,
        coverUrl: asmrCoverUrl(id),
    };
}

export type AsmrTag = {
    id: number;
    name: string;
    /** 该标签下的作品数，用来排「热门标签」。 */
    count: number;
};

let tagCache: AsmrTag[] | null = null;

/** 全部标签（公开接口，一次拉取后缓存在内存）。 */
export async function listAsmrTags(): Promise<{ tags: AsmrTag[]; error?: string }> {
    if (tagCache) return { tags: tagCache };
    const result = await callApi("tags");
    if (result.error) return { tags: [], error: result.error };
    const list = Array.isArray(result.data) ? result.data as Record<string, unknown>[] : [];
    const tags = list
        .map(item => ({
            id: Number(item.id),
            name: textOf(item.name),
            count: Number.isFinite(Number(item.count)) ? Number(item.count) : 0,
        }))
        .filter(item => Number.isFinite(item.id) && !!item.name);
    tagCache = tags;
    return { tags };
}

/**
 * 搜索作品。
 * 用 /api/search/{关键词}：它同时匹配标题与标签；
 * /api/works?search= 只会做很松的标题匹配，选标签时结果几乎不变。
 */
export async function searchAsmrWorks(query: string, page = 1): Promise<{ works: AsmrWork[]; error?: string }> {
    const keyword = query.trim();
    if (!keyword) return { works: [] };
    const params = new URLSearchParams({
        page: String(page),
        pageSize: "20",
        subtitle: "0",
        order: "create_date",
        includeTranslationWorks: "true",
    });
    const result = await callApi(`search/${encodeURIComponent(keyword)}?${params.toString()}`);
    if (result.error) return { works: [], error: result.error };
    const payload = result.data as Record<string, unknown> | null;
    const list = payload && Array.isArray(payload.works) ? payload.works as Record<string, unknown>[] : [];
    return { works: list.map(mapWork).filter((item): item is AsmrWork => !!item) };
}

type FlatNode = { trail: string[]; raw: Record<string, unknown> };

function textOfAbs(value: string): string {
    return /^https?:\/\//i.test(value) ? value : `https://api.asmr.one${value.startsWith("/") ? "" : "/"}${value}`;
}

function nodeKey(trail: string[], title: string): string {
    return [...trail, title].join(" / ");
}

function stripSubtitleExt(title: string): string {
    return title.replace(/\.(vtt|lrc)$/i, "");
}

/** 递归收集叶子节点（音频与字幕同层）。 */
function collectNodes(nodes: unknown, out: FlatNode[], trail: string[] = []): void {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
        if (!node || typeof node !== "object") continue;
        const raw = node as Record<string, unknown>;
        const title = textOf(raw.title);
        const children = Array.isArray(raw.children) ? raw.children : [];
        if (children.length > 0) {
            collectNodes(children, out, title ? [...trail, title] : trail);
            continue;
        }
        out.push({ trail, raw });
    }
}

/** 作品曲目树拍平成可播放列表：只保留音频，同名字幕挂到对应曲目上。 */
function flattenTracks(workId: number, nodes: unknown, out: AsmrTrack[]): void {
    const leaves: FlatNode[] = [];
    collectNodes(nodes, leaves);

    // 先记下字幕：<曲目名>.vtt / .lrc
    const subtitles = new Map<string, string>();
    for (const leaf of leaves) {
        const title = textOf(leaf.raw.title);
        if (!/\.(vtt|lrc)$/i.test(title)) continue;
        const url = textOf(leaf.raw.mediaStreamUrl) || textOf(leaf.raw.mediaDownloadUrl) || textOf(leaf.raw.url);
        if (!url) continue;
        subtitles.set(nodeKey(leaf.trail, stripSubtitleExt(title)), textOfAbs(url));
    }

    for (const leaf of leaves) {
        const raw = leaf.raw;
        const title = textOf(raw.title);
        // 曲目树里混着字幕、台本文本，只收音频
        if (textOf(raw.type) && textOf(raw.type) !== "audio") continue;
        // 音频常挂在 raw CDN 上，代理白名单里已放行
        const url = textOf(raw.mediaStreamUrl) || textOf(raw.mediaDownloadUrl) || textOf(raw.url);
        if (!url) continue;
        const trackName = title || `曲目 ${out.length + 1}`;
        out.push({
            id: `asmr_${workId}_${out.length}`,
            // 曲目名放最前，文件夹层级跟在后面
            title: leaf.trail.length > 0 ? `${trackName} · ${leaf.trail.join(" / ")}` : trackName,
            url: textOfAbs(url),
            duration: Number.isFinite(Number(raw.duration)) ? Number(raw.duration) : undefined,
            subtitleUrl: subtitles.get(nodeKey(leaf.trail, title)),
        });
    }
}

/** 关联作品：同一部作品在库内的其他语言版本（Kikoeru 作品页的「关联作品」）。 */
export type AsmrRelatedWork = {
    id: number;
    title: string;
    /** 语言版本，如「简体中文」「繁體中文」「日本語」 */
    lang: string;
    coverUrl: string;
};

/**
 * 读作品的关联作品。
 * 公开接口能拿到两类：
 * 1) workInfo 里的 other_language_editions_in_db（库内已有的其他语言版本）；
 * 2) 同社团的其他作品（作品页「关联作品」里大多是同系列，同社团覆盖得最全）。
 * 站点内部还有完整的「系列」数据，但公开接口没有暴露，这里用上面两类近似。
 */
const relatedCache = new Map<number, AsmrRelatedWork[]>();

export async function listAsmrRelatedWorks(workId: number): Promise<AsmrRelatedWork[]> {
    const cached = relatedCache.get(workId);
    if (cached) return cached;
    const result = await callApi(`workInfo/${workId}`);
    if (result.error) return [];
    const raw = result.data as Record<string, unknown> | null;
    if (!raw) return [];
    const seen = new Set<number>([workId]);
    const out: AsmrRelatedWork[] = [];
    const editions = Array.isArray(raw.other_language_editions_in_db)
        ? raw.other_language_editions_in_db as Record<string, unknown>[]
        : [];
    editions.forEach(item => {
        const id = Number(item.id);
        if (!Number.isFinite(id) || seen.has(id)) return;
        seen.add(id);
        out.push({ id, title: textOf(item.title), lang: textOf(item.lang), coverUrl: asmrCoverUrl(id) });
    });
    // 同社团作品：用社团名搜索（搜索会匹配标题/标签/社团），再按社团名精确过滤
    const circle = textOf(raw.name);
    if (circle) {
        const found = await searchAsmrWorks(circle, 1);
        found.works.forEach(work => {
            if (seen.has(work.id) || work.circle !== circle) return;
            seen.add(work.id);
            out.push({ id: work.id, title: work.title, lang: "", coverUrl: asmrCoverUrl(work.id) });
        });
    }
    const list = out.slice(0, 12);
    if (list.length > 0) relatedCache.set(workId, list);
    return list;
}

/** 作品的基础信息（标题/社团/声优/标签）：播放关联作品时用来补齐歌手与标签。 */
export async function getAsmrWorkBrief(workId: number): Promise<{ title: string; artist: string; tags: string[] } | null> {
    const result = await callApi(`workInfo/${workId}`);
    if (result.error) return null;
    const raw = result.data as Record<string, unknown> | null;
    if (!raw) return null;
    const vas = Array.isArray(raw.vas)
        ? raw.vas.map(item => textOf((item as Record<string, unknown>)?.name)).filter(Boolean)
        : [];
    const tags = Array.isArray(raw.tags)
        ? raw.tags.map(item => textOf((item as Record<string, unknown>)?.name)).filter(Boolean)
        : [];
    return {
        title: textOf(raw.title) || `作品 ${workId}`,
        artist: textOf(raw.name) || vas.join(" / ") || "ASMR.one",
        tags,
    };
}

/** 作品的声优（作品页「CV」一栏）：播放页显示在标签最前面。 */
const vasCache = new Map<number, string[]>();

export async function getAsmrWorkVas(workId: number): Promise<string[]> {
    const cached = vasCache.get(workId);
    if (cached) return cached;
    const result = await callApi(`workInfo/${workId}`);
    if (result.error) return [];
    const raw = result.data as Record<string, unknown> | null;
    if (!raw) return [];
    const vas = Array.isArray(raw.vas)
        ? raw.vas.map(item => textOf((item as Record<string, unknown>)?.name)).filter(Boolean)
        : [];
    if (vas.length > 0) vasCache.set(workId, vas);
    return vas;
}

/** 取一部作品的曲目；公开接口 /api/tracks/{id} 无需登录。 */export async function listAsmrTracks(workId: number): Promise<{ tracks: AsmrTrack[]; error?: string }> {
    const result = await callApi(`tracks/${workId}`);
    if (result.error) return { tracks: [], error: result.error };
    const out: AsmrTrack[] = [];
    const payload = result.data as Record<string, unknown> | unknown[] | null;
    const nodes = Array.isArray(payload) ? payload : payload?.tracks;
    flattenTracks(workId, nodes, out);
    return { tracks: out };
}

// ── 字幕：.vtt → LRC，交给播放器的歌词视图同步显示 ──

/** "00:01:02.500" / "01:02.500" → "01:02"（LRC 时间戳，只到秒）。 */
function vttTimestamp(raw: string): string | undefined {
    const match = raw.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
    if (!match) return undefined;
    const hours = match[1] ? parseInt(match[1], 10) : 0;
    const minutes = parseInt(match[2], 10) + hours * 60;
    return `${String(minutes).padStart(2, "0")}:${match[3]}`;
}

export function vttToLrc(content: string): string | undefined {
    const blocks = content.replace(/\r/g, "").split(/\n{2,}/);
    const lines: string[] = [];
    for (const block of blocks) {
        const rows = block.split("\n").filter(row => row.trim());
        const timeIndex = rows.findIndex(row => row.includes("-->"));
        if (timeIndex < 0) continue;
        const start = vttTimestamp(rows[timeIndex].split("-->")[0]);
        if (!start) continue;
        const text = rows.slice(timeIndex + 1).join(" ").replace(/<[^>]+>/g, "").trim();
        if (!text) continue;
        lines.push(`[${start}]${text}`);
    }
    return lines.length > 0 ? lines.join("\n") : undefined;
}

/** 拉取字幕并转成 LRC；没有字幕或请求失败都返回 undefined。 */
export async function loadAsmrSubtitle(url: string): Promise<string | undefined> {
    try {
        const res = await fetch(asmrMediaUrl(url), { cache: "no-store" });
        if (!res.ok) return undefined;
        const text = await res.text();
        if (/^WEBVTT/i.test(text.trim())) return vttToLrc(text);
        // 已经是 LRC 就直接用
        return /\[\d{1,2}:\d{2}/.test(text) ? text : undefined;
    } catch {
        return undefined;
    }
}
