// ASMR18（asmr18.fans）代理：站点是 WordPress，列表/搜索页直接抓 HTML 用正则解析。
// 音频是 HLS，但 CDN（cdn3.cloudintech.net）带 Access-Control-Allow-Origin: *，
// 浏览器可以直连播放，所以这里不做媒体代理，只代理页面与封面。
// 上游请求统一带浏览器 UA + Referer；代理地址优先级：ASMR18_PROXY / ASMR_PROXY /
// HTTPS_PROXY 环境变量 → Windows 系统代理设置。
// 注意：云端（Netlify 等）出口在机房，站点 Cloudflare 可能直接回 403，需要显式配代理。

import { NextRequest, NextResponse } from "next/server";
import { execSync } from "node:child_process";
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SITE_ORIGIN = "https://asmr18.fans";
/** 封面图床：DLsite 官方图片站。 */
const IMAGE_HOSTS = ["dlsite.jp", "dlsite.com"];
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const REFERER = "https://asmr18.fans/";
/** 列表页每页条数：用来判断「还有下一页」。 */
const PAGE_SIZE = 24;

let proxyResolved = false;
let proxyDispatcher: Dispatcher | null = null;

/** 找一次代理地址并缓存（没配代理时为 null，走直连）。 */
function dispatcher(): Dispatcher | undefined {
    if (!proxyResolved) {
        proxyResolved = true;
        const envProxy = process.env.ASMR18_PROXY || process.env.ASMR_PROXY || process.env.HTTPS_PROXY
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
        // 允许只写 host:port（云平台上很常见），补上默认协议
        if (server && !/^[a-z][a-z0-9+.-]*:\/\//i.test(server)) server = `http://${server}`;
        try {
            proxyDispatcher = server ? new ProxyAgent(server) : null;
        } catch {
            // 代理地址不合法或不支持的协议（如 socks5）时退回直连
            proxyDispatcher = null;
        }
    }
    return proxyDispatcher ?? undefined;
}

/** 统一的上游请求：始终带 UA + Referer。 */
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

/** 模拟浏览器导航请求头，降低被 Cloudflare 风控误判的概率。 */
const NAV_HEADERS: Record<string, string> = {
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "sec-ch-ua": '"Chromium";v="131", "Not_A Brand";v="24"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
    "sec-fetch-dest": "document",
    "sec-fetch-mode": "navigate",
    "sec-fetch-site": "none",
    "sec-fetch-user": "?1",
    "upgrade-insecure-requests": "1",
    "cache-control": "no-cache",
    pragma: "no-cache",
};

function fail(message: string, status = 500) {
    return NextResponse.json({ error: message }, { status });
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

type ListWork = { slug: string; section: string; title: string; coverUrl?: string; date?: string };

/**
 * 列表卡片：<a href="https://asmr18.fans/<section>/<slug>/"> 里包含封面 img 与标题 span。
 * section 是 girls / boys / allages；搜索页三种都会出现。
 */
function parseCards(html: string): ListWork[] {
    const works: ListWork[] = [];
    const seen = new Set<string>();
    const anchorPattern = /<a href="https:\/\/asmr18\.fans\/(girls|boys|allages)\/([a-z0-9]+)\/">([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while ((match = anchorPattern.exec(html)) !== null) {
        const [, section, slug, inner] = match;
        if (seen.has(slug)) continue;
        seen.add(slug);
        const cover = (inner.match(/<img[^>]+src="([^"]+)"/) || [])[1] || "";
        const spanText = (inner.match(/<span>([\s\S]*?)<\/span>/) || [])[1] || "";
        const altText = (inner.match(/alt="([^"]*)"/) || [])[1] || "";
        const date = (inner.match(/class="post-list-time">([^<]*)</) || [])[1] || "";
        works.push({
            slug,
            section,
            title: decodeText(spanText) || decodeText(altText) || slug.toUpperCase(),
            coverUrl: cover || undefined,
            date: date.trim() || undefined,
        });
    }
    return works;
}

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ path?: string[] }> },
) {
    const { path } = await params;
    const segments = path ?? [];
    const route = segments[0] ?? "";

    try {
        if (route === "latest") return await handleLatest(req);
        if (route === "search") return await handleSearch(req);
        if (route === "tags") return await handleTags(req);
        if (route === "related") return await handleRelated(req);
        if (route === "browse") return await handleBrowse(req);
        if (route === "cv") return await handleCv(req);
        if (route === "cover") return await handleCover(req);
        return fail("未知的 ASMR18 接口", 404);
    } catch {
        return fail("ASMR18 请求失败，请稍后重试", 502);
    }
}

/** 上游页面：只接受 text/html，避免把 Cloudflare 拦截页当成功。 */
async function fetchHtml(url: string): Promise<{ html?: string; error?: string }> {
    const upstream = await fetchUpstream(url, NAV_HEADERS).catch(() => null);
    if (!upstream) return { error: "ASMR18 站点连接失败" };
    // 403/429 基本是 Cloudflare 风控：云函数机房的出口 IP 被拦，换请求头也过不去
    if (upstream.status === 403 || upstream.status === 429) {
        return { error: `ASMR18 站点拒绝访问（${upstream.status}）：部署环境出口 IP 被站点风控拦截，配置 ASMR18_PROXY 代理后再试` };
    }
    if (!upstream.ok) return { error: `ASMR18 站点返回 ${upstream.status}` };
    const html = await upstream.text().catch(() => "");
    if (!html.trim()) return { error: "ASMR18 站点返回空页面" };
    return { html };
}

function pageOf(req: NextRequest): number {
    const raw = Number(req.nextUrl.searchParams.get("page") || "1");
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
}

/** 站点导航上的分区：三个受众向 + 三个排序榜，路径与站点一一对应。 */
const SECTIONS = ["girls", "boys", "allages", "trend", "popularity", "rated"] as const;

function sectionOf(req: NextRequest): string {
    const raw = (req.nextUrl.searchParams.get("section") || "").trim().toLowerCase();
    return (SECTIONS as readonly string[]).includes(raw) ? raw : "girls";
}

/** 站点分区列表（默认乙女向）。排行榜（急上昇/人气/高评分）只有一页，不做翻页。 */
async function handleLatest(req: NextRequest) {
    const page = pageOf(req);
    const section = sectionOf(req);
    const url = page === 1 ? `${SITE_ORIGIN}/${section}/` : `${SITE_ORIGIN}/${section}/page/${page}/`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    const works = parseCards(fetched.html ?? "");
    const paginated = section === "girls" || section === "boys" || section === "allages";
    return NextResponse.json(
        { works, hasMore: paginated && works.length >= PAGE_SIZE },
        { headers: { "cache-control": "no-store" } },
    );
}

/** 关键词搜索：WordPress 默认搜索页，分页用 paged 参数。 */
async function handleSearch(req: NextRequest) {
    const keyword = (req.nextUrl.searchParams.get("keyword") || "").trim();
    if (!keyword) return fail("缺少搜索关键词", 400);
    const page = pageOf(req);
    const encoded = encodeURIComponent(keyword);
    const url = page === 1
        ? `${SITE_ORIGIN}/?s=${encoded}`
        : `${SITE_ORIGIN}/?s=${encoded}&paged=${page}`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    const works = parseCards(fetched.html ?? "");
    return NextResponse.json(
        { works, hasMore: works.length >= PAGE_SIZE },
        { headers: { "cache-control": "no-store" } },
    );
}

/** 作品页 meta 里各类标签的中文归类：只取声优 / 社团 / 类型三类。 */
const POST_TAG_KINDS: Record<string, "cv" | "circle" | "genre"> = {
    "声優": "cv",
    "サークル": "circle",
    "ジャンル": "genre",
};

type PostTag = { name: string; kind: "cv" | "circle" | "genre"; href: string };

/**
 * 作品页的标签都在 <div id="post-tag"> 里，形如
 * <span>声優</span><a href=".../cv/xxx/">名字</a><span>ジャンル</span><a ...>标签</a>。
 */
function parsePostTags(html: string): PostTag[] {
    const start = html.indexOf('id="post-tag"');
    if (start < 0) return [];
    const end = html.indexOf("</div>", start);
    const block = html.slice(start, end < 0 ? start + 4000 : end);
    const items: PostTag[] = [];
    const seen = new Set<string>();
    const token = /<span>([^<]+)<\/span>|<a[^>]*href="(https:\/\/asmr18\.fans\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let kind: PostTag["kind"] | null = null;
    let match: RegExpExecArray | null;
    while ((match = token.exec(block)) !== null) {
        if (match[1]) {
            kind = POST_TAG_KINDS[decodeText(match[1])] ?? null;
            continue;
        }
        if (!kind) continue;
        const name = decodeText(match[3]);
        const href = match[2];
        if (!name || seen.has(href)) continue;
        seen.add(href);
        // 只留路径，前端点击时原样回传
        try {
            items.push({ name, kind, href: new URL(href).pathname });
        } catch { /* 地址不合法就跳过 */ }
    }
    return items;
}

/** 作品页上的标签：声优 / 社团 / 类型，带跳转路径。 */
async function handleTags(req: NextRequest) {
    const slug = (req.nextUrl.searchParams.get("slug") || "").trim().toLowerCase();
    const section = sectionOf(req);
    if (!/^[a-z0-9]+$/.test(slug)) return fail("作品编号不合法", 400);
    const url = `${SITE_ORIGIN}/${section}/${slug}/`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    return NextResponse.json(
        { tags: parsePostTags(fetched.html ?? "") },
        { headers: { "cache-control": "no-store" } },
    );
}

/** 作品页底部的「関連」作品：都在 <div id="list-data"> 里，卡片结构和列表页一致。 */
async function handleRelated(req: NextRequest) {
    const slug = (req.nextUrl.searchParams.get("slug") || "").trim().toLowerCase();
    const section = sectionOf(req);
    if (!/^[a-z0-9]+$/.test(slug)) return fail("作品编号不合法", 400);
    const url = `${SITE_ORIGIN}/${section}/${slug}/`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    const html = fetched.html ?? "";
    const start = html.indexOf('id="list-data"');
    const block = start < 0 ? "" : html.slice(start);
    const works = parseCards(block)
        .filter(work => work.slug !== slug)
        .slice(0, 12);
    return NextResponse.json(
        { works },
        { headers: { "cache-control": "no-store" } },
    );
}

/** 允许按标签筛列表的站点路径：类型 / 声优 / 社团 / 系列等归档页。 */
const BROWSE_PREFIXES = ["/genre/", "/cv/", "/circle/", "/series/", "/scenario/", "/illustrator/", "/music/"];

/** 按标签筛列表：path 是站点上的归档路径，如 /genre/耳舐め/ 。 */
async function handleBrowse(req: NextRequest) {
    const raw = req.nextUrl.searchParams.get("path") || "";
    const page = pageOf(req);
    let target: URL;
    try {
        target = new URL(raw, SITE_ORIGIN);
    } catch {
        return fail("筛选路径不合法", 400);
    }
    if (target.origin !== SITE_ORIGIN) return fail("筛选路径不合法", 400);
    const path = target.pathname.endsWith("/") ? target.pathname : `${target.pathname}/`;
    if (!BROWSE_PREFIXES.some(prefix => path.startsWith(prefix))) return fail("不支持的筛选路径", 400);
    const url = page === 1 ? `${SITE_ORIGIN}${path}` : `${SITE_ORIGIN}${path}page/${page}/`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    const works = parseCards(fetched.html ?? "");
    return NextResponse.json(
        { works, hasMore: works.length >= PAGE_SIZE },
        { headers: { "cache-control": "no-store" } },
    );
}

/** 声优名缓存：列表卡片里没有声优信息，只能回作品页取，来回滚动不重复抓。 */
const cvCache = new Map<string, string>();

/** 一部作品的声优名（多人用「/」连起来），取不到返回空串。 */
async function fetchCvName(section: string, slug: string): Promise<string> {
    const key = `${section}:${slug}`;
    const cached = cvCache.get(key);
    if (cached !== undefined) return cached;
    const fetched = await fetchHtml(`${SITE_ORIGIN}/${section}/${slug}/`);
    const name = fetched.html
        ? parsePostTags(fetched.html).filter(tag => tag.kind === "cv").map(tag => tag.name).slice(0, 2).join(" / ")
        : "";
    // 简单限容：缓存过大就整体清掉，避免长进程里无限增长
    if (cvCache.size >= 600) cvCache.clear();
    cvCache.set(key, name);
    return name;
}

/** 列表副标题要显示 CV：按 items=section:slug,... 批量补，一次最多 24 部。 */
async function handleCv(req: NextRequest) {
    const raw = req.nextUrl.searchParams.get("items") || "";
    const items: { section: string; slug: string }[] = [];
    for (const piece of raw.split(",")) {
        const [section, slug] = piece.split(":");
        if (!section || !slug) continue;
        if (!/^(girls|boys|allages)$/.test(section)) continue;
        if (!/^[a-z0-9]+$/.test(slug)) continue;
        if (items.some(item => item.slug === slug)) continue;
        items.push({ section, slug });
        if (items.length >= 24) break;
    }
    const cv: Record<string, string> = {};
    const queue = [...items];
    // 并发 6：一页 24 部大约两秒补完，再高容易触发站点风控
    await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
        for (;;) {
            const next = queue.shift();
            if (!next) return;
            const name = await fetchCvName(next.section, next.slug).catch(() => "");
            if (name) cv[next.slug] = name;
        }
    }));
    // 边缘缓存一天：serverless 冷启动后也不用为同一批作品反复回源
    return NextResponse.json({ cv }, {
        headers: { "cache-control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800" },
    });
}

/** 封面：图床在国内直连不通，统一走后端代理。 */
async function handleCover(req: NextRequest) {
    const raw = req.nextUrl.searchParams.get("url") || "";
    let target: URL;
    try {
        target = new URL(raw);
    } catch {
        return fail("图片地址不合法", 400);
    }
    const host = target.hostname.toLowerCase();
    const allowed = IMAGE_HOSTS.some(item => host === item || host.endsWith(`.${item}`));
    if (!allowed) return fail("图片地址不在白名单内", 403);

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
