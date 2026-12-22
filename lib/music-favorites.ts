// 音乐收藏夹：喜欢的曲目存在本地，播放页左侧心形入口随时查看/播放。
// 与「收藏到歌单」（云音乐歌单 / 一起听共同歌单）是两套东西，这里只做本地收藏。

import { kvGet, kvSet } from "./kv-db";
import type { MusicTrack } from "./music-storage";

const FAVORITES_KEY = "ai_phone_music_favorites_v1";
/** 收藏上限，避免无限增长 */
const FAVORITES_MAX = 300;

function normalize(raw: unknown): MusicTrack[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((item): item is MusicTrack => (
            !!item
            && typeof item === "object"
            && typeof (item as MusicTrack).id === "string"
            && typeof (item as MusicTrack).title === "string"
        ))
        .slice(0, FAVORITES_MAX);
}

/** 读出全部收藏（新收藏排在最前）。 */
export function loadFavorites(): MusicTrack[] {
    try {
        const raw = kvGet(FAVORITES_KEY);
        if (!raw) return [];
        return normalize(JSON.parse(raw));
    } catch {
        return [];
    }
}

function saveFavorites(list: MusicTrack[]): void {
    try {
        kvSet(FAVORITES_KEY, JSON.stringify(list.slice(0, FAVORITES_MAX)));
    } catch { /* 存储失败不影响当前播放 */ }
}

/** 切换收藏：返回切换后的状态（true = 已收藏）。 */
export function toggleFavorite(track: MusicTrack): boolean {
    const list = loadFavorites();
    const exists = list.some(item => item.id === track.id);
    const next = exists
        ? list.filter(item => item.id !== track.id)
        : [{ ...track, liked: true }, ...list];
    saveFavorites(next);
    return !exists;
}

/** 直接取消收藏。 */
export function removeFavorite(trackId: string): void {
    saveFavorites(loadFavorites().filter(item => item.id !== trackId));
}
