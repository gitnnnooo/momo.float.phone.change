// ASMR.one 代理：转发搜索/曲目接口，并把音频流按 Range 透传给 <audio>。
// 浏览器直连 api.asmr.one 有两个问题：接口 CORS 只放行官网域名，且部分网络需要走系统代理；
// 这里用本地同源路由 + undici 代理转发解决，token 也不会出现在媒体请求里。
//
// 代理地址优先级：ASMR_PROXY / HTTPS_PROXY / HTTP_PROXY 环境变量 → Windows 系统代理设置。

import { NextRequest, NextResponse } from "next/server";
import { execSync } from "node:child_process";
import { ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const API_BASE = "https://api.asmr.one";
/** 媒体域名白名单：官方域名及其音频 CDN（niptan 系列）。 */
const ALLOWED_MEDIA_SUFFIXES = ["asmr.one", "niptan.one", "kiko-play-niptan.one"];
function isAllowedMediaHost(host: string): boolean {
    const name = host.toLowerCase();
    return ALLOWED_MEDIA_SUFFIXES.some(suffix => name === suffix || name.endsWith(`.${suffix}`));
}
/** 原样回传的响应头。 */
const PASS_HEADERS = [
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "cache-control",
    "etag",
    "last-modified",
];

let proxyResolved = false;
let proxyDispatcher: Dispatcher | null = null;

/** 找一次代理地址并缓存（没配代理时为 null，走直连）。 */
function dispatcher(): Dispatcher | undefined {
    if (!proxyResolved) {
        proxyResolved = true;
        const envProxy = process.env.ASMR_PROXY || process.env.HTTPS_PROXY || process.env.https_proxy
            || process.env.HTTP_PROXY || process.env.http_proxy;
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

function copyHeaders(upstream: { headers: Headers }): Headers {
    const headers = new Headers();
    for (const key of PASS_HEADERS) {
        const value = upstream.headers.get(key);
        if (value) headers.set(key, value);
    }
    return headers;
}

function tokenHeaders(req: NextRequest): Record<string, string> {
    const token = req.headers.get("x-asmr-token")?.trim();
    return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ path?: string[] }> },
) {
    const { path } = await params;
    const segments = path ?? [];
    const auth = tokenHeaders(req);
    const dispatcherOption = dispatcher();

    // 音频流：/api/music/asmr/media?url=<encoded>
    if (segments[0] === "media") {
        const target = req.nextUrl.searchParams.get("url") || "";
        let parsed: URL;
        try {
            parsed = new URL(target);
        } catch {
            return new NextResponse("无效的音频地址", { status: 400 });
        }
        if (!isAllowedMediaHost(parsed.hostname)) {
            return new NextResponse("音频地址不在白名单内", { status: 403 });
        }
        const range = req.headers.get("range");
        const upstream = await undiciFetch(parsed.toString(), {
            headers: { ...auth, ...(range ? { Range: range } : {}) },
            dispatcher: dispatcherOption,
        }).catch(() => null);
        if (!upstream) return new NextResponse("音频源连接失败", { status: 502 });
        if (!upstream.ok && upstream.status !== 206) {
            const text = await upstream.text().catch(() => "");
            return new NextResponse(text || "音频源返回错误", {
                status: upstream.status,
                headers: { "content-type": "text/plain; charset=utf-8" },
            });
        }
        return new NextResponse(upstream.body as unknown as BodyInit, {
            status: upstream.status,
            headers: copyHeaders(upstream),
        });
    }

    // JSON 接口：/api/music/asmr/works?search=... 等
    // 上游的标签列表必须带尾斜杠（/api/tags/），这里补上
    const joined = segments.map(encodeURIComponent).join("/");
    const trailingSlash = joined === "tags" ? "/" : "";
    const targetUrl = `${API_BASE}/api/${joined}${trailingSlash}${req.nextUrl.search}`;
    const upstream = await undiciFetch(targetUrl, {
        headers: { ...auth },
        dispatcher: dispatcherOption,
    }).catch(() => null);
    if (!upstream) return NextResponse.json({ error: "ASMR.one 连接失败" }, { status: 502 });
    const headers = copyHeaders(upstream);
    // 封面（/api/music/asmr/cover/<id>.jpg）与 Fans / Blgo 一致缓存 1 天，
    // 避免每次打开应用都回源 ASMR.one 重新拉图；音频流与 JSON 接口仍保持 no-store。
    headers.set("cache-control", segments[0] === "cover" && upstream.ok ? "public, max-age=86400" : "no-store");
    return new NextResponse(upstream.body as unknown as BodyInit, { status: upstream.status, headers });
}
