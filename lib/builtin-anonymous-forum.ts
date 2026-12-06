import { applyCustomAppRegistrationsAsync } from "@/lib/custom-app-registration";
import { BUILTIN_ANONYMOUS_FORUM_DATA_ID_KEY, type CustomAppManifest, type InstalledCustomApp } from "@/lib/custom-app-types";
import { kvGet, kvSet } from "@/lib/kv-db";

const BASE = "/builtin-apps/anonymous-forum";
const PRESETS_REV_KEY = "ai_phone_builtin_anonymous_forum_presets_rev_v1";
/** 板块预设内容变化时改这里，启动时会重新写入「默认预设（内置）」 */
const PRESETS_REV = "10-boards-quote-format-v1";
const FALLBACK_ID = "builtin.anonymous.forum";

let inflight: Promise<void> | null = null;

function buildPresetApp(manifest: CustomAppManifest, presetsText: string): InstalledCustomApp {
    const now = new Date().toISOString();
    return {
        id: kvGet(BUILTIN_ANONYMOUS_FORUM_DATA_ID_KEY) || FALLBACK_ID,
        name: manifest.name || "匿名论坛",
        version: manifest.version || "3.3.1",
        author: manifest.author,
        description: manifest.description,
        entryHtml: "",
        permissions: manifest.permissions ?? [],
        manifest,
        assets: {
            "presets.json": {
                path: "presets.json",
                mime: "application/json",
                dataUrl: `data:application/json,${encodeURIComponent(presetsText)}`,
            },
        },
        installedAt: now,
        updatedAt: now,
    };
}

/** 把内置匿名论坛的板块预设写进「默认预设（内置）」；已是最新版本时直接跳过 */
export function registerBuiltinAnonymousForumPresets(app: InstalledCustomApp): Promise<void> {
    if (kvGet(PRESETS_REV_KEY) === PRESETS_REV) return Promise.resolve();
    if (inflight) return inflight;
    inflight = (async () => {
        try {
            await applyCustomAppRegistrationsAsync(app);
            kvSet(PRESETS_REV_KEY, PRESETS_REV);
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}

/** 应用启动时调用：不打开匿名论坛也能把最新板块预设写进默认预设 */
export function ensureBuiltinAnonymousForumPresets(): Promise<void> {
    if (kvGet(PRESETS_REV_KEY) === PRESETS_REV) return Promise.resolve();
    if (inflight) return inflight;
    inflight = (async () => {
        try {
            const [manifestRes, presetsRes] = await Promise.all([
                fetch(`${BASE}/manifest.json`),
                fetch(`${BASE}/presets.json`),
            ]);
            if (!manifestRes.ok || !presetsRes.ok) return;
            const manifest = (await manifestRes.json()) as CustomAppManifest;
            const presetsText = await presetsRes.text();
            await applyCustomAppRegistrationsAsync(buildPresetApp(manifest, presetsText));
            kvSet(PRESETS_REV_KEY, PRESETS_REV);
        } catch {
            // 下次启动重试
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}
