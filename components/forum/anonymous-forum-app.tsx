"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { CustomAppForegroundBoundary } from "@/components/app-market/custom-app-failure";
import { registerBuiltinAnonymousForumPresets } from "@/lib/builtin-anonymous-forum";
import { kvGet } from "@/lib/kv-db";
import type { CustomAppManifest, InstalledCustomApp } from "@/lib/custom-app-types";
import { BUILTIN_ANONYMOUS_FORUM_DATA_ID_KEY } from "@/lib/custom-app-types";

const CustomAppRunner = dynamic(
    () => import("@/components/app-market/custom-app-runner").then(mod => mod.CustomAppRunner),
    { ssr: false },
);

const BASE = "/builtin-apps/anonymous-forum";
const FALLBACK_ID = "builtin.anonymous.forum";

let cachedApp: InstalledCustomApp | null = null;

async function loadBundledApp(): Promise<InstalledCustomApp> {
    if (cachedApp) return cachedApp;
    const [htmlRes, manifestRes, presetsRes] = await Promise.all([
        fetch(`${BASE}/index.html`),
        fetch(`${BASE}/manifest.json`),
        fetch(`${BASE}/presets.json`),
    ]);
    if (!htmlRes.ok || !manifestRes.ok) throw new Error("内置应用资源加载失败");
    const entryHtml = await htmlRes.text();
    const manifest = (await manifestRes.json()) as CustomAppManifest;
    const presetsText = presetsRes.ok ? await presetsRes.text() : "";
    const id = kvGet(BUILTIN_ANONYMOUS_FORUM_DATA_ID_KEY) || FALLBACK_ID;
    const now = new Date().toISOString();
    const app: InstalledCustomApp = {
        id,
        name: manifest.name || "匿名论坛",
        version: manifest.version || "3.3.1",
        author: manifest.author,
        description: manifest.description,
        entryHtml,
        permissions: manifest.permissions ?? [],
        manifest,
        assets: presetsText
            ? {
                "presets.json": {
                    path: "presets.json",
                    mime: "application/json",
                    dataUrl: `data:application/json,${encodeURIComponent(presetsText)}`,
                },
            }
            : {},
        installedAt: now,
        updatedAt: now,
    };
    cachedApp = app;
    return app;
}

export function AnonymousForumApp({ onClose, onNotice, launchContext }: {
    onClose: () => void;
    onNotice?: (message: string) => void;
    /** 聊天「发帖」带入的草稿：板块、标题、正文、发帖人 */
    launchContext?: Record<string, unknown> | null;
}) {
    const [app, setApp] = useState<InstalledCustomApp | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        loadBundledApp()
            .then(loaded => {
                if (!cancelled) setApp(loaded);
                void registerBuiltinAnonymousForumPresets(loaded).catch(() => {
                    // 预设注册失败不影响应用本体使用
                });
            })
            .catch(err => {
                if (!cancelled) setError(err instanceof Error ? err.message : String(err));
            });
        return () => { cancelled = true; };
    }, []);

    if (error) {
        return (
            <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, padding: 24, background: "var(--c-bg, #f6f6f7)", color: "#666", fontSize: 13 }}>
                <span>{error}</span>
                <button type="button" onClick={onClose} style={{ border: "none", borderRadius: 999, padding: "8px 18px", background: "rgba(0,0,0,.06)", color: "#333", fontSize: 13 }}>返回</button>
            </div>
        );
    }

    if (!app) {
        return (
            <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "var(--c-bg, #f6f6f7)", color: "#888", fontSize: 13 }}>
                正在打开匿名论坛…
            </div>
        );
    }

    return (
        <CustomAppForegroundBoundary
            appName={app.name}
            appId={app.id}
            appVersion={app.version}
            manifestId={app.manifest?.id}
            onClose={onClose}
        >
            <CustomAppRunner app={app} onClose={onClose} onNotice={onNotice} launchContext={launchContext} hideCapsule />
        </CustomAppForegroundBoundary>
    );
}
