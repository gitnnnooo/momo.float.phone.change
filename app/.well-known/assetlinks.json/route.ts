import { NextResponse } from "next/server";

export const runtime = "nodejs";

/**
 * Android TWA（套壳 APK）域名校验文件。
 *
 * 打包工具（PWABuilder / Bubblewrap）会生成一份 assetlinks.json，
 * 把其中的完整 JSON 数组原样填到 Netlify 环境变量 TWA_ASSET_LINKS 即可，
 * 这样签名指纹不用写进仓库；改完环境变量后重新部署一次生效。
 */
export function GET() {
  const raw = process.env.TWA_ASSET_LINKS?.trim();
  let body = "[]";
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) body = JSON.stringify(parsed);
    } catch {
      // 配置不是合法 JSON 时返回空数组：校验失败但不影响网站正常运行
    }
  }

  return new NextResponse(body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
