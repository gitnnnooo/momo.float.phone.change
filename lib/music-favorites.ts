// 音乐收藏夹：喜欢的曲目存在本地，播放页左侧心形入口随时查看/播放。
// 与「收藏到歌单」（云音乐歌单 / 一起听共同歌单）是两套东西，这里只做本地收藏。
// 收藏按播放通道分两份：音乐 APP（music）与独立 ASMR APP（asmr）互不相通。

import { kvGet, kvSet } from "./kv-db";
import { isAsmrTrack, type MusicTrack } from "./music-storage";
import type { MusicScope } from "./music-context";

/** music 沿用老 key（老数据不丢），asmr 用新 key */
const FAVORITES_KEYS: Record<MusicScope, string> = {
    music: "ai_phone_music_favorites_v1",
    asmr: "ai_phone_asmr_favorites_v1",
};
/** 收藏上限，避免无限增长 */
const FAVORITES_MAX = 300;

/** 喜欢列表变动时派发（ASMR 主页等别处的列表据此刷新） */
export const MUSIC_FAVORITES_EVENT = "music-favorites-updated";

function notifyChanged(): void {
    if (typeof window !== "undefined") window.dispatchEvent(new Event(MUSIC_FAVORITES_EVENT));
}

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

/** 读出指定通道的全部收藏（新收藏排在最前）。 */
export function loadFavorites(scope: MusicScope = "music"): MusicTrack[] {
    try {
        const raw = kvGet(FAVORITES_KEYS[scope]);
        if (!raw) return [];
        const list = normalize(JSON.parse(raw));
        // 音乐收藏只留音乐：历史版本可能混进过 ASMR 曲目
        return scope === "music" ? list.filter(track => !isAsmrTrack(track)) : list;
    } catch {
        return [];
    }
}

function saveFavorites(list: MusicTrack[], scope: MusicScope = "music"): void {
    try {
        // 落盘前按通道过滤，避免 ASMR 曲目再写进音乐收藏
        const cleaned = scope === "music" ? list.filter(track => !isAsmrTrack(track)) : list;
        kvSet(FAVORITES_KEYS[scope], JSON.stringify(cleaned.slice(0, FAVORITES_MAX)));
    } catch { /* 存储失败不影响当前播放 */ }
}

/** 切换收藏：返回切换后的状态（true = 已收藏）。 */
export function toggleFavorite(track: MusicTrack, scope: MusicScope = "music"): boolean {
    const list = loadFavorites(scope);
    const exists = list.some(item => item.id === track.id);
    const next = exists
        ? list.filter(item => item.id !== track.id)
        : [{ ...track, liked: true }, ...list];
    saveFavorites(next, scope);
    notifyChanged();
    return !exists;
}

/** 直接取消收藏。 */
export function removeFavorite(trackId: string, scope: MusicScope = "music"): void {
    saveFavorites(loadFavorites(scope).filter(item => item.id !== trackId), scope);
    notifyChanged();
}

/** 「我喜欢的音乐」拖动排序：把第 from 首挪到第 to 首的位置。 */
export function moveFavorite(from: number, to: number, scope: MusicScope = "music"): void {
    const list = loadFavorites(scope);
    const a = Math.min(Math.max(from, 0), list.length - 1);
    const b = Math.min(Math.max(to, 0), list.length - 1);
    if (a === b) return;
    const next = [...list];
    const [moved] = next.splice(a, 1);
    if (!moved) return;
    next.splice(b, 0, moved);
    saveFavorites(next, scope);
    notifyChanged();
}
