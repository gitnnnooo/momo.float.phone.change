// BLGO18（blgo18.fans）代理：BL 音源「BLボイス / BL二次創作」。
// 站点同样是 WordPress，列表/搜索/作品页直接抓 HTML 用正则解析。
// 音频是 HLS（cdn3.cloudintech.net，与 ASMR18 同一个 CDN），带 CORS，浏览器可直连播放。
// 上游请求统一带浏览器 UA + Referer；代理地址优先级与 ASMR18 路由保持一致。

import { NextRequest, NextResponse } from "next/server";
import { execSync } from "node:child_process";
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SITE_ORIGIN = "https://blgo18.fans";
/** 封面图床：DLsite 官方图片站。 */
const IMAGE_HOSTS = ["dlsite.jp", "dlsite.com"];
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const REFERER = "https://blgo18.fans/";
const PAGE_SIZE = 24;

let proxyResolved = false;
let proxyDispatcher: Dispatcher | null = null;

/** 找一次代理地址并缓存（没配代理时为 null，走直连）。 */
function dispatcher(): Dispatcher | undefined {
    if (!proxyResolved) {
        proxyResolved = true;
        const envProxy = process.env.BLGO_PROXY || process.env.ASMR18_PROXY || process.env.ASMR_PROXY
            || process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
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
        if (server && !/^[a-z][a-z0-9+.-]*:\/\//i.test(server)) server = `http://${server}`;
        try {
            proxyDispatcher = server ? new ProxyAgent(server) : null;
        } catch {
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

type ListWork = { slug: string; section: string; title: string; coverUrl?: string; date?: string; cvs?: string[] };

/**
 * 列表卡片：<a href="https://blgo18.fans/<asmr|fanfiction>/<数字>/">，
 * 里面依次是声优、封面、日期、标题。分页链接（/asmr/page/2/）不会被匹配。
 */
function parseCards(html: string): ListWork[] {
    const works: ListWork[] = [];
    const seen = new Set<string>();
    const anchorPattern = /<a[^>]+href="https:\/\/blgo18\.fans\/(asmr|fanfiction)\/(\d+)\/"[^>]*>([\s\S]*?)<\/a>/gi;
    let match: RegExpExecArray | null;
    while ((match = anchorPattern.exec(html)) !== null) {
        const [, section, slug, inner] = match;
        if (seen.has(slug)) continue;
        seen.add(slug);
        const cover = (inner.match(/<img[^>]+src="([^"]+)"/) || [])[1] || "";
        const titleText = (inner.match(/class="post-list-title"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || "";
        const altText = (inner.match(/alt="([^"]*)"/) || [])[1] || "";
        const date = (inner.match(/class="post-list-time"[^>]*>(?:<span>)?([^<]*)</) || [])[1] || "";
        const cvText = (inner.match(/class="post-list-original"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || "";
        const cvs = decodeText(cvText)
            .split(/\s*CV\./)
            .map(item => item.trim())
            .filter(Boolean);
        works.push({
            slug,
            section,
            title: decodeText(titleText) || decodeText(altText) || slug,
            coverUrl: cover || undefined,
            date: date.trim() || undefined,
            cvs: cvs.length > 0 ? cvs : undefined,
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
        if (route === "detail") return await handleDetail(req);
        if (route === "browse") return await handleBrowse(req);
        if (route === "cover") return await handleCover(req);
        return fail("未知的 BLGO 接口", 404);
    } catch {
        return fail("BLGO 请求失败，请稍后重试", 502);
    }
}

/** 上游页面：只接受 text/html，避免把 Cloudflare 拦截页当成功。 */
async function fetchHtml(url: string): Promise<{ html?: string; error?: string }> {
    const upstream = await fetchUpstream(url, NAV_HEADERS).catch(() => null);
    if (!upstream) return { error: "BLGO 站点连接失败" };
    if (upstream.status === 403 || upstream.status === 429) {
        return { error: `BLGO 站点拒绝访问（${upstream.status}）：部署环境出口 IP 被站点风控拦截，配置代理后再试` };
    }
    if (!upstream.ok) return { error: `BLGO 站点返回 ${upstream.status}` };
    const html = await upstream.text().catch(() => "");
    if (!html.trim()) return { error: "BLGO 站点返回空页面" };
    return { html };
}

function pageOf(req: NextRequest): number {
    const raw = Number(req.nextUrl.searchParams.get("page") || "1");
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
}

/** 站点导航上的分区：BLボイス / BL二次創作 + 三个排行榜。 */
const SECTIONS = ["asmr", "fanfiction", "trend", "popularity", "rated"] as const;

function sectionOf(req: NextRequest): string {
    const raw = (req.nextUrl.searchParams.get("section") || "").trim().toLowerCase();
    return (SECTIONS as readonly string[]).includes(raw) ? raw : "asmr";
}

/** 分区列表（默认 BLボイス）。排行榜只有一页，不做翻页。 */
async function handleLatest(req: NextRequest) {
    const page = pageOf(req);
    const section = sectionOf(req);
    const url = page === 1 ? `${SITE_ORIGIN}/${section}/` : `${SITE_ORIGIN}/${section}/page/${page}/`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    const works = parseCards(fetched.html ?? "");
    const paginated = section === "asmr" || section === "fanfiction";
    return NextResponse.json(
        { works, hasMore: paginated && works.length >= PAGE_SIZE },
        { headers: { "cache-control": "no-store" } },
    );
}

/** 关键词搜索：WordPress 默认搜索页。 */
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

/** 作品页 meta 里的标签：声优 / 系列 / 标签（タグ）。 */
const POST_TAG_KINDS: Record<string, string> = {
    "声優": "cv",
    "シリーズ": "series",
    "タグ": "tag",
};

type PostTag = { name: string; kind: string; href: string };

/** 作品页标签都在 <div id="post-tag"> 里：<strong>声優</strong><span><a>名字</a></span>。 */
function parsePostTags(html: string): PostTag[] {
    const start = html.indexOf('id="post-tag"');
    if (start < 0) return [];
    const end = html.indexOf("</div>", start);
    const block = html.slice(start, end < 0 ? start + 4000 : end);
    const items: PostTag[] = [];
    const seen = new Set<string>();
    const token = /<strong>([^<]+)<\/strong>|<a[^>]*href="(https:\/\/blgo18\.fans\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let kind: string | null = null;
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
        try {
            items.push({ name, kind, href: new URL(href).pathname });
        } catch { /* 地址不合法就跳过 */ }
    }
    return items;
}

/**
 * 作品详情：一次抓作品页，同时给出音频文件、标签、关联作品。
 * 音频文件编号来自播放器页签：<label class="tab_item" for="file1">BJ277630</label>，
 * 播放地址规律与 ASMR18 一致：/file/<编号>/<编号>.m3u8。
 */
async function handleDetail(req: NextRequest) {
    const slug = (req.nextUrl.searchParams.get("slug") || "").trim();
    const section = sectionOf(req);
    if (!/^\d+$/.test(slug)) return fail("作品编号不合法", 400);
    const url = `${SITE_ORIGIN}/${section}/${slug}/`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    const html = fetched.html ?? "";

    const codes: string[] = [];
    const labelPattern = /<label class="tab_item" for="file\d+">([^<]+)<\/label>/gi;
    let labelMatch: RegExpExecArray | null;
    while ((labelMatch = labelPattern.exec(html)) !== null) {
        const code = labelMatch[1].trim();
        if (code && !codes.includes(code)) codes.push(code);
    }

    const relatedStart = html.indexOf('id="list-data"');
    const related = relatedStart < 0 ? [] : parseCards(html.slice(relatedStart)).filter(work => work.slug !== slug).slice(0, 12);

    return NextResponse.json(
        { codes, tags: parsePostTags(html), related },
        { headers: { "cache-control": "no-store" } },
    );
}

/** 允许按标签筛列表的站点路径：标签 / 声优 / 系列 / 原作 / 角色 / 配对。 */
const BROWSE_PREFIXES = ["/tag/", "/cv/", "/series/", "/original/", "/character/", "/coupling/"];

/** 按标签筛列表：path 是站点上的归档路径。 */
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
