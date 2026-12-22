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

/** 站点最新作品（乙女向列表）。 */
async function handleLatest(req: NextRequest) {
    const page = pageOf(req);
    const url = page === 1 ? `${SITE_ORIGIN}/girls/` : `${SITE_ORIGIN}/girls/page/${page}/`;
    const fetched = await fetchHtml(url);
    if (fetched.error) return fail(fetched.error, 502);
    const works = parseCards(fetched.html ?? "");
    return NextResponse.json(
        { works, hasMore: works.length >= PAGE_SIZE },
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
