// lib/music-theme.ts — Day/Night theme management for the Music App
// 只有日间 / 夜间两种实际外观：默认夜间，且不跟随系统（旧数据里的 "auto" 一律按夜间处理）。
// Changes broadcast via window event.

import { kvGet, kvSet, registerKvMigration } from "./kv-db";

export type MusicThemeMode = "light" | "dark" | "auto";
export type ResolvedMusicTheme = "light" | "dark";

const MUSIC_THEME_KEY = "music-theme-mode-v1";
registerKvMigration(MUSIC_THEME_KEY);

export const MUSIC_THEME_EVENT = "music-theme-change";

export function loadMusicThemeMode(): MusicThemeMode {
    if (typeof window === "undefined") return "dark";
    try {
        const stored = kvGet(MUSIC_THEME_KEY);
        if (stored === "light" || stored === "dark") {
            return stored;
        }
        // 没存过或存的是历史遗留的 "auto"：统一走夜间
        return "dark";
    } catch {
        return "dark";
    }
}

export function saveMusicThemeMode(mode: MusicThemeMode): void {
    if (typeof window === "undefined") return;
    try {
        kvSet(MUSIC_THEME_KEY, mode);
        window.dispatchEvent(new CustomEvent(MUSIC_THEME_EVENT, { detail: { mode } }));
    } catch {
        // ignore
    }
}

export function resolveMusicTheme(mode: MusicThemeMode): ResolvedMusicTheme {
    // 不再跟随系统：只有明确选过日间才用白色主题
    return mode === "light" ? "light" : "dark";
}
