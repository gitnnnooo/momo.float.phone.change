// Otome（otomekoe.moe）代理：站点是 WordPress，直接抓页面 HTML 用正则解析。
// 音频是 HLS（一条 m3u8 + 相对路径的 ts 分片），站点 CORS 不友好，浏览器不能直连，
// 所以这里把 m3u8 里的分片地址改写成同源代理地址，交给 hls.js 播放。
//
// 上游请求统一带浏览器 UA + Referer；带 Origin 会被 Cloudflare 拦成 HTML，所以不加。
// 代理地址优先级：OTOME_PROXY / ASMR_PROXY / HTTPS_PROXY 环境变量 → Windows 系统代理设置。

import { NextRequest, NextResponse } from "next/server";
import { execSync } from "node:child_process";
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SITE_ORIGIN = "https://otomekoe.moe";
/** 图床：列表页封面在这里；详情页正文图片在 img.weeabo0.xyz。 */
const PIC_ORIGIN = "https://pic.weeabo0.xyz";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const REFERER = "https://otomekoe.moe/";
/** 搜索页每页条数，用本页条数是否够一页来判断「还有下一页」。 */
const PAGE_SIZE = 14;
/**
 * 域名白名单（防 SSRF）：站点、媒体 CDN、图床。
 * 注意 CDN 与图床的 0 位置不同（v.weeab0o / pic.weeabo0），两套拼写都放行。
 */
const ALLOWED_HOSTS = ["otomekoe.moe", "weeab0o.xyz", "weeabo0.xyz"];
/** 分片透传的响应头。 */
const MEDIA_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges"];

let proxyResolved = false;
let proxyDispatcher: Dispatcher | null = null;

/** 找一次代理地址并缓存（没配代理时为 null，走直连）。 */
function dispatcher(): Dispatcher | undefined {
    if (!proxyResolved) {
        proxyResolved = true;
        const envProxy = process.env.OTOME_PROXY || process.env.ASMR_PROXY || process.env.HTTPS_PROXY
            || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
        let server = envProxy?.trim() || "";
        if (!server && process.platform === "win32") {
            try {
                const out = execSync(
                    'reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings" /v ProxyServer',
                    { encoding: "utf8", timeout: 3000, windowsHide: true },
                );
                const match = out.match(/ProxyServer\s+REG_SZ\s+(\S+)/);
                if (match) server = `http://${match[1]}`;
            } catch { /* 读不到就直连 */ }
        }
        proxyDispatcher = server ? new ProxyAgent(server) : null;
    }
    return proxyDispatcher ?? undefined;
}

/** 统一的上游请求：始终带 UA + Referer，绝不带 Origin。 */
function fetchUpstream(url: string, extra?: Record<string, string>) {
    return undiciFetch(url, {
        headers: {
            "user-agent": UA,
            referer: REFERER,
            "accept-language": "ja,en;q=0.9,zh-CN;q=0.8",
            ...(extra ?? {}),
        },
        dispatcher: dispatcher(),
    });
}

function fail(message: string, status = 500) {
    return NextResponse.json({ error: message }, { status });
}

function isAllowedHost(hostname: string): boolean {
    const name = hostname.toLowerCase();
    return ALLOWED_HOSTS.some(host => name === host || name.endsWith(`.${host}`));
}

/** 解析出来的目标地址必须 http(s) 且在白名单里。 */
function safeTarget(raw: string): URL | null {
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
        return isAllowedHost(parsed.hostname) ? parsed : null;
    } catch {
        return null;
    }
}

/** HTML 实体与标签：标题里可能带 &amp; / &#8217; 之类。 */
function decodeText(raw: string): string {
    const stripped = raw.replace(/<[^>]*>/g, "");
    const decoded = stripped
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#0*39;/g, "'")
        .replace(/&#(\d+);/g, (all, code: string) => safeFromCodePoint(parseInt(code, 10), all))
        .replace(/&#x([0-9a-f]+);/gi, (all, code: string) => safeFromCodePoint(parseInt(code, 16), all));
    return decoded.replace(/\s+/g, " ").trim();
}

function safeFromCodePoint(code: number, fallback: string): string {
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return fallback;
    try {
        return String.fromCodePoint(code);
    } catch {
        return fallback;
    }
}

// ── 列表页解析 ──

type ListWork = { id: string; title: string; coverUrl?: string; categories: string[] };

/**
 * 搜索页每条作品是一个 <li class="site-archive-post">：
 * 分类在 entry-tagline、标题在 entry-title、封面在 entry-excerpt 里的 data-src。
 */
function parseSearchPage(html: string): ListWork[] {
    const works: ListWork[] = [];
    const seen = new Set<string>();
    // 按列表项切块，避免把相邻作品的封面/分类配错
    const blocks = html.split('<li class="site-archive-post');
    for (const block of blocks.slice(1)) {
        const titleMatch = block.match(/<h2 class="entry-title"><a href="https?:\/\/otomekoe\.moe\/(\d+)\/">([\s\S]*?)<\/a>/);
        if (!titleMatch) continue;
        const id = titleMatch[1];
        if (seen.has(id)) continue;
        seen.add(id);
        const categories: string[] = [];
        const categoryPattern = /rel="category tag"[^>]*>([^<]*)</g;
        let categoryMatch: RegExpExecArray | null;
        while ((categoryMatch = categoryPattern.exec(block)) !== null) {
            const name = decodeText(categoryMatch[1]);
            if (name && !categories.includes(name)) categories.push(name);
        }
        const coverMatch = block.match(/data-src="(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i);
        works.push({
            id,
            title: decodeText(titleMatch[2]) || `作品 ${id}`,
            coverUrl: coverMatch ? coverMatch[1] : undefined,
            categories,
        });
    }
    return works;
}

// ── 详情页解析 ──

type DetailChapter = { title: string; startMs: number };
type WorkDetail = { id: string; title: string; coverUrl?: string; streamUrl: string; chapters: DetailChapter[] };

/** 章节表里 data-value 是秒（例：698 → 11:38），统一换算成毫秒给前端。 */
function parseChapters(html: string): DetailChapter[] {
    const chapters: DetailChapter[] = [];
    const seen = new Set<string>();
    const anchorPattern = /<a\b[^>]*data-track-title="([^"]*)"[^>]*>/g;
    let anchor: RegExpExecArray | null;
    while ((anchor = anchorPattern.exec(html)) !== null) {
        const tag = anchor[0];
        const valueMatch = tag.match(/data-value="(\d+)"/);
        if (!valueMatch) continue;
        const startMs = Number(valueMatch[1]) * 1000;
        const title = decodeText(anchor[1]) || `Tr.${chapters.length + 1}`;
        const key = `${title}|${startMs}`;
        if (seen.has(key)) continue;
        seen.add(key);
        chapters.push({ title, startMs: Number.isFinite(startMs) ? startMs : 0 });
    }
    // 站点可能同时渲染桌面/移动两套章节表，排序后去重不彻底也无妨：按起点排序
    chapters.sort((a, b) => a.startMs - b.startMs);
    return chapters;
}

/** 从 m3u8 地址里取 RJ 号，拼出图床封面（与列表页封面一致）。 */
function coverFromStream(streamUrl: string): string | undefined {
    const match = streamUrl.match(/\/(RJ\d+)\.m3u8(?:\?|$)/i);
    return match ? `${PIC_ORIGIN}/${match[1]}_img_main.jpg` : undefined;
}

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ path?: string[] }> },
) {
    const { path } = await params;
    const segments = path ?? [];
    const route = segments[0] ?? "";

    try {
        if (route === "search") return await handleSearch(req);
        if (route === "latest") return await handleLatest(req);
        if (route === "work") return await handleWork(req);
        if (route === "cover") return await handleCover(req);
        if (route === "media") return await handleMedia(req);
        return fail("未知的 Otome 接口", 404);
    } catch {
        return fail("Otome 请求失败，请稍后重试", 502);
    }
}

/** 上游页面：只接受 text/html，避免把 Cloudflare 拦截页当成功。 */
async function fetchHtml(url: string): Promise<{ html?: string; error?: string }> {
    const upstream = await fetchUpstream(url, { accept: "text/html,application/xhtml+xml" }).catch(() => null);
    if (!upstream) return { error: "Otome 站点连接失败" };
    if (!upstream.ok) return { error: `Otome 站点返回 ${upstream.status}` };
    const html = await upstream.text().catch(() => "");
    if (!html.trim()) return { error: "Otome 站点返回空页面" };
    return { html };
}

async function handleSearch(req: NextRequest) {
    const keyword = (req.nextUrl.searchParams.get("keyword") || "").trim();
    if (!keyword) return fail("缺少搜索关键词", 400);
    const pageRaw = Number(req.nextUrl.searchParams.get("page") || "1");
    const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
    const encoded = encodeURIComponent(keyword);
    const url = page === 1
        ? `${SITE_ORIGIN}/search/${encoded}/`
        : `${SITE_ORIGIN}/search/${encoded}/page/${page}/`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    const works = parseSearchPage(fetched.html ?? "");
    return NextResponse.json(
        { works, hasMore: works.length >= PAGE_SIZE },
        { headers: { "cache-control": "no-store" } },
    );
}

async function handleLatest(req: NextRequest) {
    // 首页就是最新作品列表，翻页走 /page/N/
    const pageRaw = Number(req.nextUrl.searchParams.get("page") || "1");
    const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : 1;
    const url = page === 1 ? `${SITE_ORIGIN}/` : `${SITE_ORIGIN}/page/${page}/`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    const works = parseSearchPage(fetched.html ?? "");
    return NextResponse.json(
        { works, hasMore: works.length >= PAGE_SIZE },
        { headers: { "cache-control": "no-store" } },
    );
}

async function handleWork(req: NextRequest) {
    const id = (req.nextUrl.searchParams.get("id") || "").trim();
    if (!/^\d+$/.test(id)) return fail("缺少作品 id", 400);
    const fetched = await fetchHtml(`${SITE_ORIGIN}/${id}/`);
    if (fetched.error) return fail(fetched.error, 502);
    const html = fetched.html ?? "";

    const audioMatch = html.match(/<audio\b[^>]*\bsrc="([^"]+)"/i);
    const streamUrl = audioMatch ? audioMatch[1].replace(/&amp;/g, "&").trim() : "";
    if (!streamUrl) return fail("这部作品没有找到音频地址", 404);
    if (!/^https?:\/\//i.test(streamUrl)) return fail("音频地址格式异常", 502);

    const titleMatch = html.match(/<h1 class="page-title">([\s\S]*?)<\/h1>/i);
    const title = (titleMatch ? decodeText(titleMatch[1]) : "") || `作品 ${id}`;

    const imgMainMatch = html.match(/data-src="(https?:\/\/[^"]*_img_main\.jpg[^"]*)"/i);
    const anyImgMatch = html.match(/data-src="(https?:\/\/[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i);
    const coverUrl = coverFromStream(streamUrl)
        || (imgMainMatch ? imgMainMatch[1] : undefined)
        || (anyImgMatch ? anyImgMatch[1] : undefined);

    let chapters = parseChapters(html);
    // 没有章节表时给一条整篇，保证作品仍可播放
    if (chapters.length === 0) chapters = [{ title: "全篇", startMs: 0 }];

    const payload: WorkDetail = {
        id,
        title,
        coverUrl,
        streamUrl,
        chapters,
    };
    return NextResponse.json(payload, { headers: { "cache-control": "no-store" } });
}

async function handleCover(req: NextRequest) {
    const target = safeTarget(req.nextUrl.searchParams.get("url") || "");
    if (!target) return fail("图片地址不在白名单内", 403);
    const upstream = await fetchUpstream(target.toString(), { accept: "image/*,*/*;q=0.8" }).catch(() => null);
    if (!upstream) return fail("图片源连接失败", 502);
    if (!upstream.ok) return fail(`图片源返回 ${upstream.status}`, upstream.status === 404 ? 404 : 502);
    return new NextResponse(upstream.body as unknown as BodyInit, {
        status: 200,
        headers: {
            "content-type": upstream.headers.get("content-type") || "image/jpeg",
            "cache-control": "public, max-age=86400",
        },
    });
}

/** m3u8：把分片行改写成同源代理地址；ts：带 Range 透传。 */
async function handleMedia(req: NextRequest) {
    const target = safeTarget(req.nextUrl.searchParams.get("url") || "");
    if (!target) return fail("媒体地址不在白名单内", 403);

    const isPlaylist = /\.m3u8$/i.test(target.pathname);
    if (!isPlaylist) {
        const range = req.headers.get("range");
        const upstream = await fetchUpstream(target.toString(), range ? { range } : undefined).catch(() => null);
        if (!upstream) return fail("媒体源连接失败", 502);
        if (!upstream.ok && upstream.status !== 206) {
            return fail(`媒体源返回 ${upstream.status}`, upstream.status === 404 ? 404 : 502);
        }
        const headers = new Headers();
        for (const key of MEDIA_HEADERS) {
            const value = upstream.headers.get(key);
            if (value) headers.set(key, value);
        }
        if (!headers.has("content-type")) headers.set("content-type", "video/mp2t");
        headers.set("cache-control", "no-store");
        return new NextResponse(upstream.body as unknown as BodyInit, { status: upstream.status, headers });
    }

    const upstream = await fetchUpstream(target.toString(), { accept: "application/vnd.apple.mpegurl,*/*;q=0.8" })
        .catch(() => null);
    if (!upstream) return fail("媒体源连接失败", 502);
    if (!upstream.ok) return fail(`媒体源返回 ${upstream.status}`, 502);
    const text = await upstream.text().catch(() => "");
    if (!/^#EXTM3U/.test(text.trim())) return fail("媒体源返回的不是播放列表（可能被站点拦截）", 502);

    const lines = text.split(/\r?\n/).map(line => {
        const trimmed = line.trim();
        // 空行与 # 指令原样保留，其余是分片地址（相对路径需拼成绝对地址）
        if (!trimmed || trimmed.startsWith("#")) return line;
        let absolute: string;
        try {
            absolute = new URL(trimmed, target).toString();
        } catch {
            return line;
        }
        return `/api/music/otome/media?url=${encodeURIComponent(absolute)}`;
    });

    return new NextResponse(lines.join("\n"), {
        status: 200,
        headers: {
            "content-type": "application/vnd.apple.mpegurl",
            "cache-control": "no-store",
        },
    });
}
