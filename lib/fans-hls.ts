// ASMR18 / BLGO18 共用的新版 HLS 地址解析（2026-12 站点改版后）。
// 作品页不再写死音频地址，而是给 <video data-hls="..." data-file="...">：
// token 是 base64url 后反转的字符串；data-hls 解出作品编号（如 RJ01445278），
// data-file 解出文件名（如 RJ01445278.m3u8）。再由主题的 api/play.php?v=<编号>
// 签发有时效的 base（https://hls.<站点>/s/<签名>/<过期时间>/<编号>/），
// 播放地址 = base + file。签名 CDN 只放行站点自己的 Origin，浏览器直连会 403，
// 所以清单和分片都要经后端代理转发。

export type FansHlsSource = {
    /** 播放器页签上的文件编号（BLGO 用，如 RJ01445278）；没有页签时退回编号本身。 */
    code: string;
    /** data-hls 解码：作品编号。 */
    cid: string;
    /** data-file 解码：清单文件名。 */
    file: string;
};

/** 与站点 hls-player.js 的 decode() 对应：base64url → 反转。 */
export function decodeFansToken(token: string): string {
    const raw = token.trim();
    if (!raw) return "";
    try {
        const b = raw.replace(/-/g, "+").replace(/_/g, "/");
        const padded = b + "=".repeat((4 - (b.length % 4)) % 4);
        return Buffer.from(padded, "base64").toString("utf8").split("").reverse().join("");
    } catch {
        return "";
    }
}

function tagAttr(tag: string, name: string): string {
    const match = new RegExp(`\\b${name}=["']([^"']*)["']`, "i").exec(tag);
    return match ? match[1].trim() : "";
}

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 从作品页解析所有带音频的 <video>，按页面顺序返回。 */
export function parseFansHlsSources(html: string): FansHlsSource[] {
    const sources: FansHlsSource[] = [];
    const seen = new Set<string>();
    const videoPattern = /<video\b[^>]*>/gi;
    let match: RegExpExecArray | null;
    while ((match = videoPattern.exec(html)) !== null) {
        const tag = match[0];
        const cid = decodeFansToken(tagAttr(tag, "data-hls"));
        const file = decodeFansToken(tagAttr(tag, "data-file"));
        if (!cid || !file || seen.has(cid)) continue;
        seen.add(cid);
        // 页签结构：<label class="tab_item" for="file1">RJ01445278</label> 对应 <video id="player1">
        let code = "";
        const videoId = tagAttr(tag, "id");
        if (/^player/.test(videoId)) {
            const fileId = videoId.replace(/^player/, "file");
            const label = new RegExp(
                `<label[^>]*\\bfor=["']${escapeRegExp(fileId)}["'][^>]*>([\\s\\S]*?)<\\/label>`,
                "i",
            ).exec(html);
            if (label) code = label[1].replace(/<[^>]*>/g, "").trim();
        }
        sources.push({ code: code || cid, cid, file });
    }
    return sources;
}

/** 按文件编号挑音频；没给编号时取第一条。 */
export function pickFansHlsSource(sources: FansHlsSource[], code: string): FansHlsSource | null {
    if (sources.length === 0) return null;
    const want = code.trim().toLowerCase();
    if (!want) return sources[0];
    return sources.find(item => item.code.toLowerCase() === want || item.cid.toLowerCase() === want) ?? null;
}

/** 签名 base 形如 https://hls.blgo18.fans/s/<签名>/<过期秒>/<编号>/，取出过期时间（毫秒）。 */
export function signedBaseExpiry(base: string): number {
    try {
        const parts = new URL(base).pathname.split("/").filter(Boolean);
        const exp = Number(parts[parts.length - 2]);
        if (Number.isFinite(exp) && exp > 0) return exp * 1000;
    } catch { /* 解析不了就按短缓存处理 */ }
    return Date.now() + 10 * 60 * 1000;
}

/**
 * 重写 m3u8：把分片 / 子清单的相对地址换成代理地址。
 * makeSegmentUrl 收到相对清单目录的路径（可能带查询串）。
 */
export function rewriteFansPlaylist(
    text: string,
    playlistUrl: string,
    makeSegmentUrl: (relativePath: string) => string,
): string {
    let dir: URL;
    try {
        dir = new URL(".", playlistUrl);
    } catch {
        return text;
    }
    return text.split(/\r?\n/).map(line => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) return line;
        try {
            const abs = new URL(trimmed, dir);
            if (abs.origin !== dir.origin) return line;
            const relative = abs.href.startsWith(dir.href)
                ? abs.href.slice(dir.href.length)
                : `${abs.pathname}${abs.search}`;
            return makeSegmentUrl(relative);
        } catch {
            return line;
        }
    }).join("\n");
}

/** 分片相对路径合法性：不接受协议、绝对 URL 或上级目录。 */
export function isSafeFansSegmentPath(relative: string): boolean {
    if (!relative || relative.length > 512) return false;
    if (relative.includes("..")) return false;
    if (/^[a-z][a-z0-9+.-]*:/i.test(relative)) return false;
    if (relative.startsWith("//")) return false;
    return true;
}
