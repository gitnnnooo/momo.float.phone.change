// ASMR 本地收藏夹：主页里新建命名收藏夹，把作品/曲目加进去，点开直接播放。
// 与「喜欢」（music-favorites 的 asmr 通道）互不影响：喜欢是一份扁平列表，收藏夹可建多张。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import type { MusicTrack } from "./music-storage";

/** 收藏夹数据（本地） */
export type AsmrCollection = {
    id: string;
    name: string;
    createdAt: string;
    tracks: MusicTrack[];
};

/** 收藏夹有变动（新建 / 改名 / 删除 / 增删曲目）时派发，主页据此刷新 */
export const ASMR_COLLECTIONS_EVENT = "asmr-collections-updated";

const COLLECTIONS_KEY = "ai_phone_asmr_collections_v1";
/** 数量上限，避免无限增长 */
const COLLECTIONS_MAX = 50;
const TRACKS_PER_COLLECTION_MAX = 300;

registerKvMigration(COLLECTIONS_KEY);

function normalizeTrack(raw: unknown): MusicTrack | null {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as MusicTrack;
    if (typeof item.id !== "string" || typeof item.title !== "string") return null;
    return item;
}

function normalize(raw: unknown): AsmrCollection[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((item): item is AsmrCollection => (
            !!item
            && typeof item === "object"
            && typeof (item as AsmrCollection).id === "string"
            && typeof (item as AsmrCollection).name === "string"
        ))
        .map(item => ({
            id: item.id,
            name: item.name,
            createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date().toISOString(),
            tracks: Array.isArray(item.tracks)
                ? item.tracks.map(normalizeTrack).filter((track): track is MusicTrack => track !== null).slice(0, TRACKS_PER_COLLECTION_MAX)
                : [],
        }))
        .slice(0, COLLECTIONS_MAX);
}

/** 读出全部收藏夹（新建的排在前面）。 */
export function loadCollections(): AsmrCollection[] {
    try {
        const raw = kvGet(COLLECTIONS_KEY);
        if (!raw) return [];
        return normalize(JSON.parse(raw));
    } catch {
        return [];
    }
}

function saveCollections(list: AsmrCollection[]): void {
    try {
        kvSet(COLLECTIONS_KEY, JSON.stringify(list.slice(0, COLLECTIONS_MAX)));
    } catch { /* 存储失败不影响当前播放 */ }
    // 同一页面里其他组件（主页、播放页弹窗）跟着刷新
    if (typeof window !== "undefined") window.dispatchEvent(new Event(ASMR_COLLECTIONS_EVENT));
}

/** 新建收藏夹；名称为空或重复时返回 null。 */
export function createCollection(name: string): AsmrCollection | null {
    const trimmed = name.trim().slice(0, 20);
    if (!trimmed) return null;
    const list = loadCollections();
    if (list.some(item => item.name === trimmed)) return null;
    const collection: AsmrCollection = {
        id: `asmr_col_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: trimmed,
        createdAt: new Date().toISOString(),
        tracks: [],
    };
    saveCollections([collection, ...list]);
    return collection;
}

/** 改名；新名称为空或与其他收藏夹重名时返回 false。 */
export function renameCollection(id: string, name: string): boolean {
    const trimmed = name.trim().slice(0, 20);
    if (!trimmed) return false;
    const list = loadCollections();
    if (list.some(item => item.id !== id && item.name === trimmed)) return false;
    let changed = false;
    const next = list.map(item => {
        if (item.id !== id || item.name === trimmed) return item;
        changed = true;
        return { ...item, name: trimmed };
    });
    if (changed) saveCollections(next);
    return changed;
}

/** 删除整张收藏夹。 */
export function deleteCollection(id: string): void {
    const list = loadCollections();
    if (!list.some(item => item.id === id)) return;
    saveCollections(list.filter(item => item.id !== id));
}

/** 把曲目加进收藏夹（已在里面就只更新元信息，不重复）。 */
export function addTracksToCollection(id: string, tracks: MusicTrack[]): void {
    if (tracks.length === 0) return;
    const list = loadCollections();
    let changed = false;
    const next = list.map(item => {
        if (item.id !== id) return item;
        const incoming = new Map(tracks.map(track => [track.id, track] as const));
        const merged = item.tracks.map(track => incoming.get(track.id) ?? track);
        const exists = new Set(merged.map(track => track.id));
        const missing = tracks.filter(track => !exists.has(track.id));
        if (missing.length === 0 && merged.every((track, index) => track === item.tracks[index])) return item;
        changed = true;
        return { ...item, tracks: [...merged, ...missing].slice(0, TRACKS_PER_COLLECTION_MAX) };
    });
    if (changed) saveCollections(next);
}

/** 从收藏夹里移除一首。 */
export function removeTrackFromCollection(id: string, trackId: string): void {
    const list = loadCollections();
    let changed = false;
    const next = list.map(item => {
        if (item.id !== id || !item.tracks.some(track => track.id === trackId)) return item;
        changed = true;
        return { ...item, tracks: item.tracks.filter(track => track.id !== trackId) };
    });
    if (changed) saveCollections(next);
}

/** 收藏夹里是否已有这首（播放页显示「已加入」用）。 */
export function collectionHasTrack(id: string, trackId: string): boolean {
    return loadCollections().some(item => item.id === id && item.tracks.some(track => track.id === trackId));
}

/** 歌单内拖动排序：把第 from 首挪到第 to 首的位置。 */
export function moveTrackInCollection(id: string, from: number, to: number): void {
    const list = loadCollections();
    let changed = false;
    const next = list.map(item => {
        if (item.id !== id) return item;
        const total = item.tracks.length;
        const a = Math.min(Math.max(from, 0), total - 1);
        const b = Math.min(Math.max(to, 0), total - 1);
        if (a === b) return item;
        const tracks = [...item.tracks];
        const [moved] = tracks.splice(a, 1);
        if (!moved) return item;
        tracks.splice(b, 0, moved);
        changed = true;
        return { ...item, tracks };
    });
    if (changed) saveCollections(next);
}
