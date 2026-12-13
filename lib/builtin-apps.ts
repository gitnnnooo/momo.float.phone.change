// lib/builtin-apps.ts
// 内置自定义 APP：首次启动时按本地打包的 HTML 安装，之后跟随版本号更新。
// 走的是和「应用市场安装」完全相同的运行路径，因此不需要额外维护一套运行时。

import {
    CUSTOM_APP_PLACE_DESKTOP_EVENT,
    installCustomAppAsync,
    loadInstalledCustomApps,
    normalizeCustomAppManifest,
} from "./custom-app-storage";
import type { CustomAppPermission, InstalledCustomApp } from "./custom-app-types";
import { applyCustomAppRegistrations } from "./custom-app-registration";
import { hydrateKvDb } from "./kv-db";

const BUILTIN_APPS = [
    {
        id: "holiday.calendar",
        htmlPath: "/builtin-apps/holiday-calendar/index.html",
        manifestPath: "/builtin-apps/holiday-calendar/manifest.json",
        presetsPath: "/builtin-apps/holiday-calendar/presets.json",
    },
];

function bytesToBase64(bytes: Uint8Array): string {
    let binary = "";
    const chunk = 8192;
    for (let index = 0; index < bytes.length; index += chunk) {
        binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
}

function toJsonDataUrl(text: string): string {
    return `data:application/json;charset=utf-8;base64,${bytesToBase64(new TextEncoder().encode(text))}`;
}

let bootstrapping: Promise<void> | null = null;

/** 幂等：同一轮启动只执行一次。 */
export function ensureBuiltinApps(): Promise<void> {
    if (!bootstrapping) bootstrapping = runBootstrap();
    return bootstrapping;
}

async function runBootstrap(): Promise<void> {
    if (typeof window === "undefined") return;
    await hydrateKvDb();

    for (const item of BUILTIN_APPS) {
        try {
            const existing = loadInstalledCustomApps().find(app => app.id === item.id);
            const [html, manifestText, presetsText] = await Promise.all([
                fetch(item.htmlPath).then(response => {
                    if (!response.ok) throw new Error(`加载 ${item.htmlPath} 失败`);
                    return response.text();
                }),
                fetch(item.manifestPath).then(response => {
                    if (!response.ok) throw new Error(`加载 ${item.manifestPath} 失败`);
                    return response.text();
                }),
                fetch(item.presetsPath).then(response => {
                    if (!response.ok) throw new Error(`加载 ${item.presetsPath} 失败`);
                    return response.text();
                }),
            ]);
            const manifest = normalizeCustomAppManifest(JSON.parse(manifestText));
            // 图标交给桌面统一的白线字形渲染，这里顺手清掉历史遗留的图片图标
            const legacyIcon = Boolean(existing?.iconDataUrl);
            if (existing && existing.version === manifest.version && existing.entryHtml === html && !legacyIcon) continue;

            const now = new Date().toISOString();
            const app: InstalledCustomApp = {
                id: item.id,
                name: manifest.name,
                version: manifest.version,
                author: manifest.author,
                description: manifest.description,
                entryHtml: html,
                permissions: manifest.permissions as CustomAppPermission[],
                manifest,
                assets: {
                    "presets.json": {
                        path: "presets.json",
                        mime: "application/json",
                        dataUrl: toJsonDataUrl(presetsText),
                    },
                },
                installedAt: existing?.installedAt ?? now,
                updatedAt: now,
            };
            await installCustomAppAsync(app);
            applyCustomAppRegistrations(app);
            if (!existing) {
                window.dispatchEvent(new CustomEvent(CUSTOM_APP_PLACE_DESKTOP_EVENT, {
                    detail: { appId: item.id },
                }));
            }
        } catch (error) {
            console.warn("[builtin-apps] 安装内置应用失败：", item.id, error);
        }
    }
}
