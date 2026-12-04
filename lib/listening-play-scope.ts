// lib/listening-play-scope.ts
// 「一起听某一首/某个歌单」的播放范围：范围播完后自动结束一起听。
import type { MusicTrack } from "./music-storage";
import type { NeteaseSearchResult } from "./music-service";

/** 请求打开「和谁一起听」选择框（detail: { tracks: MusicTrack[] }） */
export const LISTEN_TOGETHER_REQUEST_EVENT = "music-listen-together-request";

export type ListeningPlayScope = {
    roomId: string;
    sessionId: string;
    /** 本次一起听按顺序播放的曲目 id 列表 */
    trackIds: string[];
};

let scope: ListeningPlayScope | null = null;

export function setListeningPlayScope(value: ListeningPlayScope | null) {
    scope = value;
}

export function getListeningPlayScope(): ListeningPlayScope | null {
    return scope;
}

export function clearListeningPlayScope() {
    scope = null;
}

// 邀请被接受前暂存的曲目：接受后按这批曲目开始播放
const pendingTracks = new Map<string, { sessionId: string; tracks: MusicTrack[] }>();

export function setPendingListenTogether(roomId: string, sessionId: string, tracks: MusicTrack[]) {
    pendingTracks.set(roomId, { sessionId, tracks });
}

export function takePendingListenTogether(roomId: string): { sessionId: string; tracks: MusicTrack[] } | null {
    const value = pendingTracks.get(roomId) ?? null;
    pendingTracks.delete(roomId);
    return value;
}

export function clearPendingListenTogether(roomId: string) {
    pendingTracks.delete(roomId);
}

/** 点击歌曲/歌单后的「一起听」：交给音乐 App 弹出选择聊天 */
export function requestListenTogether(tracks: MusicTrack[]) {
    if (typeof window === "undefined" || tracks.length === 0) return;
    window.dispatchEvent(new CustomEvent(LISTEN_TOGETHER_REQUEST_EVENT, { detail: { tracks } }));
}

export function neteaseSongToMusicTrack(song: NeteaseSearchResult): MusicTrack {
    return {
        id: `netease_${song.id}`,
        title: song.name,
        artist: song.artists,
        duration: song.duration / 1000,
        coverUrl: song.coverUrl,
        liked: false,
        addedAt: new Date().toISOString(),
    };
}
