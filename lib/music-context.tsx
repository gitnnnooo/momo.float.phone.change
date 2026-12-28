// lib/music-context.tsx — Global music playback state & <audio> management
"use client";

import { createContext, useContext, useState, useRef, useCallback, useEffect, useMemo, type ReactNode } from "react";
import type { MusicTrack } from "./music-storage";
import { getAudioBlob, isAsmrTrack, markTrackPlayed } from "./music-storage";
import { findPlayableMatch, getNeteaseLyrics, getNeteaseLyricData, getNeteasePlayUrl, getNeteasePlayInfo, getNeteaseSongDetail } from "./music-service";
import { isKvHydrated, kvGet, kvRemove, kvSet, registerKvMigration } from "./kv-db";
import { registerMusicControlBridge } from "./music-control-bridge";
import { getListeningPlayScope, clearListeningPlayScope, type ListeningPlayScope } from "./listening-play-scope";
import { getListeningRoom, leaveListeningRoom } from "./listen-together";
import { pushChatMessage } from "./chat-storage";
import { loadAsmrSubtitle } from "./asmr-service";
import { asmr18StreamUrl } from "./asmr18-service";
import { blgoStreamUrl } from "./blgo-service";

/** 旧版 Fans / Blgo 曲目存的是 CDN 直链（现已拒绝浏览器跨域请求），播放前换成本地代理地址。 */
export function repairFansStreamUrl(track: MusicTrack): MusicTrack {
    const url = track.streamUrl;
    if (!url || !url.includes("cdn3.cloudintech.net")) return track;
    if (track.id.startsWith("asmr18_")) {
        const slug = track.id.slice("asmr18_".length);
        if (!slug) return track;
        return { ...track, streamUrl: asmr18StreamUrl(slug, track.workSection || "girls") };
    }
    if (track.id.startsWith("blgo_")) {
        const slug = track.workSlug || /^blgo_(\d+)_/.exec(track.id)?.[1] || "";
        const prefix = `blgo_${slug}_`;
        const code = slug && track.id.startsWith(prefix) ? track.id.slice(prefix.length) : "";
        if (!slug || !code) return track;
        return { ...track, streamUrl: blgoStreamUrl(slug, track.workSection || "asmr", code) };
    }
    return track;
}

/** 一起听的播放范围播完后：结束一起听并告知聊天 */
function endListeningScope(scope: ListeningPlayScope) {
    const room = getListeningRoom();
    if (!room || room.id !== scope.roomId) return;
    leaveListeningRoom(room.sessionId);
    pushChatMessage({ sessionId: room.sessionId, role: "system", content: room.isGroup ? "用户退出了一起听。" : "用户结束了一起听。" });
    window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId: room.sessionId } }));
}

// ── Types ──

export type PlayMode = "sequence" | "shuffle" | "repeat-one";

/** 播放通道：音乐 APP 与独立 ASMR APP 共用同一个 <audio>，但数据各存各的 */
export type MusicScope = "music" | "asmr";

export type MusicState = {
    /** 当前 <audio> 绑定的是哪个通道的队列 */
    scope: MusicScope;
    currentTrack: MusicTrack | null;
    isPlaying: boolean;
    currentTime: number;
    duration: number;
    playMode: PlayMode;
    queue: MusicTrack[];
    volume: number;
    showFullPlayer: boolean;
    floatDismissed: boolean;
};

export type MusicActions = {
    /** 切换播放通道：先把当前通道落盘，再卸载音源、载入目标通道 */
    activateScope: (scope: MusicScope) => void;
    playTrack: (track: MusicTrack) => void;
    playUrl: (url: string, track: MusicTrack) => void; // play from URL (online streams)
    pause: () => void;
    resume: () => void;
    togglePlay: () => void;
    next: () => void;
    prev: () => void;
    seek: (time: number) => void;
    setPlayMode: (mode: PlayMode) => void;
    setQueue: (tracks: MusicTrack[]) => void;
    removeFromQueue: (trackId: string) => void;
    setVolume: (vol: number) => void;
    stop: () => void;
    dismissFloat: () => void;
    openFullPlayer: () => void;
    closeFullPlayer: () => void;
};

type MusicContextValue = MusicState & MusicActions;
export type MusicControlsValue = Omit<MusicContextValue, "currentTime">;

const MusicContext = createContext<MusicContextValue | null>(null);
const MusicControlsContext = createContext<MusicControlsValue | null>(null);

export function useMusicPlayer(): MusicContextValue {
    const ctx = useContext(MusicContext);
    if (!ctx) throw new Error("useMusicPlayer must be used within <MusicProvider>");
    return ctx;
}

// Optional: use in components that may render outside provider
export function useMusicPlayerOptional(): MusicContextValue | null {
    return useContext(MusicContext);
}

export function useMusicControls(): MusicControlsValue {
    const ctx = useContext(MusicControlsContext);
    if (!ctx) throw new Error("useMusicControls must be used within <MusicProvider>");
    return ctx;
}

export function useMusicControlsOptional(): MusicControlsValue | null {
    return useContext(MusicControlsContext);
}

// ── Queue persistence（按通道分 key：music 沿用老 key，asmr 用新 key） ──

const QUEUE_MAX_SIZE = 200;
/** 进度落盘节流：timeupdate 很频繁，不必每帧都写库 */
const POSITION_PERSIST_INTERVAL_MS = 3000;

type PersistedPosition = { id: string; time: number };

const SCOPE_STORAGE_KEYS: Record<MusicScope, { queue: string; current: string; position: string }> = {
    music: {
        queue: "ai_phone_music_queue_v1",
        current: "ai_phone_music_current_v1",
        position: "ai_phone_music_position_v1",
    },
    asmr: {
        queue: "ai_phone_asmr_queue_v1",
        current: "ai_phone_asmr_current_v1",
        position: "ai_phone_asmr_position_v1",
    },
};
// music 的队列 key 之前已登记过；这里补上 asmr 的三份新 key
registerKvMigration(SCOPE_STORAGE_KEYS.asmr.queue);
registerKvMigration(SCOPE_STORAGE_KEYS.asmr.current);
registerKvMigration(SCOPE_STORAGE_KEYS.asmr.position);

/** 音量按通道独立保存：主列表（ASMR）与背景列表互不覆盖 */
export const MAIN_VOLUME_STORAGE_KEYS: Record<MusicScope, string> = {
    music: "ai_phone_music_volume_v1",
    asmr: "ai_phone_asmr_volume_v1",
};
registerKvMigration(MAIN_VOLUME_STORAGE_KEYS.music);
registerKvMigration(MAIN_VOLUME_STORAGE_KEYS.asmr);

function loadPersistedVolume(scope: MusicScope): number {
    if (typeof window === "undefined") return 0.8;
    try {
        const raw = kvGet(MAIN_VOLUME_STORAGE_KEYS[scope]);
        if (!raw) return 0.8;
        const value = Number(raw);
        return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.8;
    } catch { return 0.8; }
}

function persistVolume(scope: MusicScope, vol: number): void {
    try { kvSet(MAIN_VOLUME_STORAGE_KEYS[scope], String(vol)); } catch { /* ignore */ }
}

/** 载入某通道的播放列表（音乐通道会剔除 ASMR 曲目）。 */
function loadPersistedQueue(scope: MusicScope = "music"): MusicTrack[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(SCOPE_STORAGE_KEYS[scope].queue);
        if (!raw) return [];
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return [];
        const list = arr as MusicTrack[];
        // 音乐通道只放音乐：历史版本可能把 ASMR 曲目写进来过，载入时剔除
        const cleaned = scope === "music" ? list.filter(track => !isAsmrTrack(track)) : list;
        return cleaned.slice(0, QUEUE_MAX_SIZE).map(repairFansStreamUrl);
    } catch { return []; }
}

function persistQueue(q: MusicTrack[], scope: MusicScope = "music"): void {
    try {
        // 落盘前同样按通道过滤，避免 ASMR 曲目再混进音乐播放列表
        const list = scope === "music" ? q.filter(track => !isAsmrTrack(track)) : q;
        kvSet(SCOPE_STORAGE_KEYS[scope].queue, JSON.stringify(list.slice(0, QUEUE_MAX_SIZE)));
    } catch { /* ignore */ }
}

// ── 上次播放的曲目与进度（关掉音乐再打开，默认还是这首，并从原位置续播） ──

function loadPersistedCurrentTrack(scope: MusicScope = "music"): MusicTrack | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = kvGet(SCOPE_STORAGE_KEYS[scope].current);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as MusicTrack | null;
        if (!parsed || typeof parsed.id !== "string") return null;
        // 音乐通道恢复的「上一首」不该是 ASMR 曲目
        if (scope === "music" && isAsmrTrack(parsed)) return null;
        return repairFansStreamUrl(parsed);
    } catch { return null; }
}

function persistCurrentTrack(track: MusicTrack | null, scope: MusicScope = "music"): void {
    try {
        const key = SCOPE_STORAGE_KEYS[scope].current;
        if (!track) { kvRemove(key); return; }
        kvSet(key, JSON.stringify(track));
    } catch { /* 存储失败不影响播放 */ }
}

function loadPersistedPosition(scope: MusicScope = "music"): PersistedPosition | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = kvGet(SCOPE_STORAGE_KEYS[scope].position);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<PersistedPosition> | null;
        if (!parsed || typeof parsed.id !== "string") return null;
        const time = Number(parsed.time);
        return Number.isFinite(time) && time > 0 ? { id: parsed.id, time } : null;
    } catch { return null; }
}

function persistPosition(id: string, time: number, scope: MusicScope = "music"): void {
    try { kvSet(SCOPE_STORAGE_KEYS[scope].position, JSON.stringify({ id, time })); } catch { /* ignore */ }
}

function clearPersistedPosition(scope: MusicScope = "music"): void {
    try { kvRemove(SCOPE_STORAGE_KEYS[scope].position); } catch { /* ignore */ }
}

// ── Provider ──

export function MusicProvider({ children }: { children: ReactNode }) {
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const blobUrlRef = useRef<string | null>(null);
    /** HLS 实例（Otome 这类 m3u8 音源）：同一个 <audio> 只能挂一个，换曲前要销毁。 */
    const hlsRef = useRef<{ destroy: () => void } | null>(null);
    const queueRef = useRef<MusicTrack[]>([]);
    const loadAndPlayRef = useRef<((track: MusicTrack) => void) | null>(null);
    /** 当前曲目 id（供 timeupdate / loadedmetadata 这类原生监听读取最新值） */
    const currentTrackIdRef = useRef<string | null>(null);
    /** 当前曲目对象（切换通道时要把旧通道的曲目落盘） */
    const currentTrackRef = useRef<MusicTrack | null>(null);
    const lastPositionSaveRef = useRef(0);
    /** 当前生效的通道；写存储时一律读 ref，避免闭包拿到旧值 */
    const scopeRef = useRef<MusicScope>("music");

    // 上次退出的曲目与进度：恢复成「待播放」，点播放从原位置续播
    const [restoredPlayback] = useState(() => {
        const track = loadPersistedCurrentTrack("music");
        const position = loadPersistedPosition("music");
        return { track, position: track && position && position.id === track.id ? position : null };
    });
    /** 恢复出来的进度：等音源加载完再 seek 过去，只用一次 */
    const pendingResumeRef = useRef<PersistedPosition | null>(restoredPlayback.position);

    const [scope, setScope] = useState<MusicScope>("music");
    const [currentTrack, setCurrentTrack] = useState<MusicTrack | null>(restoredPlayback.track);
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(restoredPlayback.position?.time ?? 0);
    const [duration, setDuration] = useState(0);
    const [playMode, setPlayMode] = useState<PlayMode>("sequence");
    const [queue, setQueueRaw] = useState<MusicTrack[]>(() => loadPersistedQueue("music"));
    const [volume, setVolumeState] = useState(() => loadPersistedVolume("music"));
    const volumeRef = useRef(volume);
    const [showFullPlayer, setShowFullPlayer] = useState(false);
    const [floatDismissed, setFloatDismissed] = useState(false);

    // Persist queue on change（写入当前通道的 key）。
    useEffect(() => {
        queueRef.current = queue;
        // 本地库还没水合时读到的队列一定是空的：这时候写回会把上次的播放列表清掉，
        // 关掉音乐再打开就「列表没了」。水合完成前只同步内存，不落盘。
        if (!isKvHydrated() && queue.length === 0) return;
        persistQueue(queue, scopeRef.current);
    }, [queue]);

    // 记住当前曲目：关掉音乐再打开，小窗默认还是这首
    useEffect(() => {
        currentTrackRef.current = currentTrack;
        currentTrackIdRef.current = currentTrack?.id ?? null;
        persistCurrentTrack(currentTrack, scopeRef.current);
    }, [currentTrack]);

    // 自动补全网易云当前歌曲的歌词与译文（解决从外部/一起听选歌播放时无歌词问题）
    useEffect(() => {
        const track = currentTrack;
        if (!track || !track.id.startsWith("netease_")) return;
        if (track.lyrics !== undefined && track.tlyrics !== undefined) return;
        const nid = parseInt(track.id.replace("netease_", ""), 10);
        if (!nid) return;
        let cancelled = false;
        getNeteaseLyricData(nid).then(data => {
            if (cancelled) return;
            setCurrentTrack(prev => {
                if (!prev || prev.id !== track.id) return prev;
                if (prev.lyrics === data.lyrics && prev.tlyrics === data.tlyrics) return prev;
                return {
                    ...prev,
                    lyrics: prev.lyrics || data.lyrics,
                    tlyrics: prev.tlyrics || data.tlyrics,
                };
            });
        }).catch(() => {});
        return () => { cancelled = true; };
    }, [currentTrack?.id]);

    /** Wrapped setQueue with max size enforcement */
    const setQueue = useCallback((tracks: MusicTrack[]) => {
        // 音乐通道不接受 ASMR 曲目：防止从其它入口（关联作品、一起听等）混进来
        const list = scopeRef.current === "music" ? tracks.filter(track => !isAsmrTrack(track)) : tracks;
        setQueueRaw(list.slice(0, QUEUE_MAX_SIZE));
    }, []);

    // Initialize audio element once
    useEffect(() => {
        const audio = new Audio();
        audio.volume = volumeRef.current;
        audioRef.current = audio;

        audio.addEventListener("timeupdate", () => {
            setCurrentTime(audio.currentTime);
            // 进度节流落盘：关掉音乐再打开能从原位置续播
            const trackId = currentTrackIdRef.current;
            if (!trackId) return;
            const now = Date.now();
            if (now - lastPositionSaveRef.current < POSITION_PERSIST_INTERVAL_MS) return;
            lastPositionSaveRef.current = now;
            persistPosition(trackId, audio.currentTime, scopeRef.current);
        });
        audio.addEventListener("loadedmetadata", () => {
            setDuration(audio.duration || 0);
            const pending = pendingResumeRef.current;
            if (!pending) return;
            // 换成了别的歌：丢弃这份恢复进度
            if (pending.id !== currentTrackIdRef.current) { pendingResumeRef.current = null; return; }
            if (pending.time <= 0) { pendingResumeRef.current = null; return; }
            pendingResumeRef.current = null;
            // 音源就绪后再 seek 回上次位置（末尾几秒则从头开始，避免一进来就结束）
            const limit = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : pending.time;
            const target = Math.min(pending.time, Math.max(0, limit - 1));
            try {
                audio.currentTime = target;
                setCurrentTime(target);
            } catch { /* 个别音源不允许立刻跳转，忽略 */ }
        });
        audio.addEventListener("ended", () => {
            handleTrackEnd();
        });
        audio.addEventListener("pause", () => {
            setIsPlaying(false);
            const trackId = currentTrackIdRef.current;
            if (trackId) persistPosition(trackId, audio.currentTime, scopeRef.current);
        });
        audio.addEventListener("play", () => setIsPlaying(true));
        audio.addEventListener("error", () => {
            setIsPlaying(false);
            setCurrentTime(0);
            setDuration(0);
            const src = audio.src || "";
            const isAsmr = src.includes("/api/music/asmr/")
                || src.includes("/api/music/asmr18/")
                || src.includes("/api/music/blgo/");
            window.dispatchEvent(new CustomEvent("music-playback-failed", {
                detail: { message: isAsmr ? "音频链接已失效，请回到 ASMR 页面重新点一次" : "音频加载失败，可能是 VIP 歌曲或版权限制" }
            }));
        });

        return () => {
            audio.pause();
            audio.src = "";
            hlsRef.current?.destroy();
            hlsRef.current = null;
            if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleTrackEnd = useCallback(() => {
        setCurrentTrack(prev => {
            setQueueRaw(q => {
                if (q.length === 0) return q;

                // 一起听范围：严格按范围顺序播放，播完最后一首自动结束一起听并停止
                const scope = getListeningPlayScope();
                if (scope) {
                    const scopeIdx = prev ? scope.trackIds.indexOf(prev.id) : -1;
                    if (scopeIdx >= 0) {
                        if (scopeIdx < scope.trackIds.length - 1) {
                            const scopedNext = q.find(t => t.id === scope.trackIds[scopeIdx + 1]) ?? null;
                            if (scopedNext) setTimeout(() => loadAndPlay(scopedNext), 0);
                            return q;
                        }
                        clearListeningPlayScope();
                        endListeningScope(scope);
                        setIsPlaying(false);
                        return q;
                    }
                    // 用户改播了范围外的歌：仅清掉范围，不影响正常播放
                    clearListeningPlayScope();
                }

                // Find current index
                const idx = prev ? q.findIndex(t => t.id === prev.id) : -1;

                let nextTrack: MusicTrack | null = null;
                // Read playMode from DOM to avoid stale closure
                const mode = playModeRef.current;

                if (mode === "repeat-one") {
                    nextTrack = prev;
                } else if (mode === "shuffle") {
                    const randomIdx = Math.floor(Math.random() * q.length);
                    nextTrack = q[randomIdx];
                } else {
                    // 列表循环：播到最后一首回到第一首
                    const nextIdx = (idx + 1) % q.length;
                    nextTrack = q[nextIdx] ?? null;
                }

                if (nextTrack) {
                    // Defer to avoid state conflicts
                    setTimeout(() => loadAndPlay(nextTrack!), 0);
                }
                return q;
            });
            return prev;
        });
    }, []);

    const playModeRef = useRef(playMode);
    useEffect(() => { playModeRef.current = playMode; }, [playMode]);

    const cleanupBlobUrl = useCallback(() => {
        if (blobUrlRef.current) {
            URL.revokeObjectURL(blobUrlRef.current);
            blobUrlRef.current = null;
        }
    }, []);

    /** 销毁当前 HLS 实例（换曲、卸载时都要，避免多个实例抢同一个 audio）。 */
    const destroyHls = useCallback(() => {
        if (hlsRef.current) {
            hlsRef.current.destroy();
            hlsRef.current = null;
        }
    }, []);

    /**
     * 切换播放通道：旧通道落盘 → 卸载音源 → 载入新通道的队列 / 当前曲目 / 进度。
     * 只有一个 <audio>，所以切换时先把它清空，保证同一时刻只有一路在响。
     */
    const activateScope = useCallback((next: MusicScope) => {
        if (next === scopeRef.current) return;
        const previous = scopeRef.current;
        const audio = audioRef.current;

        // 1. 旧通道落盘（队列 / 当前曲目 / 播放进度）
        persistQueue(queueRef.current, previous);
        persistCurrentTrack(currentTrackRef.current, previous);
        const playingId = currentTrackIdRef.current;
        if (playingId && audio) persistPosition(playingId, audio.currentTime, previous);

        // 2. 暂停并卸载音源：销毁 HLS、清 src、复位播放状态
        audio?.pause();
        destroyHls();
        cleanupBlobUrl();
        if (audio) {
            audio.removeAttribute("src");
            audio.load();
        }
        currentTrackIdRef.current = null;
        setIsPlaying(false);
        setDuration(0);

        // 3. 切到新通道，载入该通道自己的音量
        scopeRef.current = next;
        setScope(next);
        const nextVolume = loadPersistedVolume(next);
        volumeRef.current = nextVolume;
        setVolumeState(nextVolume);
        if (audio) audio.volume = nextVolume;

        // 4. 载入新通道的数据；进度必须与当前曲目对得上，作为「待续播」位置
        const nextQueue = loadPersistedQueue(next);
        const nextTrack = loadPersistedCurrentTrack(next);
        const nextPositionRaw = loadPersistedPosition(next);
        const nextPosition = nextTrack && nextPositionRaw && nextPositionRaw.id === nextTrack.id ? nextPositionRaw : null;
        queueRef.current = nextQueue;
        currentTrackRef.current = nextTrack;
        currentTrackIdRef.current = nextTrack?.id ?? null;
        pendingResumeRef.current = nextPosition;
        setQueueRaw(nextQueue);
        setCurrentTrack(nextTrack);
        setCurrentTime(nextPosition?.time ?? 0);
    }, [cleanupBlobUrl, destroyHls]);

    const loadAndPlay = useCallback(async (track: MusicTrack) => {
        const audio = audioRef.current;
        if (!audio) return;
        track = repairFansStreamUrl(track);

        destroyHls();
        cleanupBlobUrl();
        audio.pause();

        /** 一起听范围内遇到不可播放的歌曲：跳到下一首；最后一首则结束一起听 */
        const skipScopedTrack = (trackId: string): boolean => {
            const scope = getListeningPlayScope();
            if (!scope) return false;
            const idx = scope.trackIds.indexOf(trackId);
            if (idx < 0) return false;
            if (idx < scope.trackIds.length - 1) {
                const next = queueRef.current.find(t => t.id === scope.trackIds[idx + 1]);
                if (next) { setTimeout(() => loadAndPlayRef.current?.(next), 0); return true; }
            }
            clearListeningPlayScope();
            endListeningScope(scope);
            setIsPlaying(false);
            return true;
        };

        // Netease tracks: fetch play URL from API
        if (track.id.startsWith("netease_")) {
            const nid = parseInt(track.id.replace("netease_", ""), 10);
            const playUrl = await getNeteasePlayUrl(nid);
            if (!playUrl) { skipScopedTrack(track.id); return; }
            audio.src = playUrl;
        } else if (track.streamUrl) {
            // 在线音源（ASMR.one / Otome）：streamUrl 已经是本地代理地址
            let decoded = track.streamUrl;
            try { decoded = decodeURIComponent(track.streamUrl); } catch { /* 解不开就用原地址判断 */ }
            if (decoded.includes(".m3u8")) {
                // HLS（Otome）：Chrome 不原生支持 m3u8，交给 hls.js；章节靠 startPosition 定位
                const { default: Hls } = await import("hls.js");
                if (Hls.isSupported()) {
                    const hls = new Hls({ startPosition: track.streamStart ?? 0 });
                    hls.loadSource(track.streamUrl);
                    hls.attachMedia(audio);
                    hls.on(Hls.Events.MANIFEST_PARSED, () => {
                        // 清单解析完才有可播媒体，这时再播
                        audio.play().catch(() => {});
                    });
                    hlsRef.current = hls;
                } else {
                    audio.src = track.streamUrl;
                }
            } else {
                audio.src = track.streamUrl;
            }
            // 有字幕就顺手取来当歌词（VTT 转 LRC），取不到不影响播放
            if (track.subtitleUrl && !track.lyrics) {
                const lyrics = await loadAsmrSubtitle(track.subtitleUrl);
                if (lyrics) track = { ...track, lyrics };
            }
        } else {
            // Local tracks: load blob from IndexedDB
            const blob = await getAudioBlob(track.id);
            if (!blob) { skipScopedTrack(track.id); return; }
            const url = URL.createObjectURL(blob);
            blobUrlRef.current = url;
            audio.src = url;
            const playedAt = new Date().toISOString();
            void markTrackPlayed(track.id, playedAt).catch(() => undefined);
            track = { ...track, lastPlayedAt: playedAt };
        }

        setCurrentTrack(track);
        setCurrentTime(0);

        try {
            await audio.play();
        } catch {
            // Autoplay blocked — user interaction needed
        }
    }, [cleanupBlobUrl, destroyHls]);

    const playTrack = useCallback((track: MusicTrack) => {
        setFloatDismissed(false);
        loadAndPlay(track);
    }, [loadAndPlay]);

    useEffect(() => { loadAndPlayRef.current = loadAndPlay; }, [loadAndPlay]);

    /** Play from a direct URL (for online streaming) */
    const playUrl = useCallback((url: string, track: MusicTrack) => {
        const audio = audioRef.current;
        if (!audio) return;
        setFloatDismissed(false);
        destroyHls();
        cleanupBlobUrl();
        audio.pause();
        audio.src = url;
        setCurrentTrack(track);
        setCurrentTime(0);
        audio.play().catch(() => {});
    }, [cleanupBlobUrl, destroyHls]);

    const pause = useCallback(() => {
        audioRef.current?.pause();
    }, []);

    const resume = useCallback(() => {
        const audio = audioRef.current;
        if (!audio) return;
        // 恢复出来的曲目还没有音源：重新加载后再从上次位置续播
        if (!audio.src && !hlsRef.current && currentTrack) { void loadAndPlay(currentTrack); return; }
        audio.play().catch(() => {});
    }, [currentTrack, loadAndPlay]);

    const togglePlay = useCallback(() => {
        const audio = audioRef.current;
        if (!audio) return;
        // 恢复出来的曲目还没有音源：点播放时重新加载，并从上次位置续播
        if (!audio.src && !hlsRef.current && currentTrack) { void loadAndPlay(currentTrack); return; }
        if (audio.paused) audio.play().catch(() => {});
        else audio.pause();
    }, [currentTrack, loadAndPlay]);

    const next = useCallback(() => {
        if (queue.length === 0 || !currentTrack) return;
        const idx = queue.findIndex(t => t.id === currentTrack.id);
        let nextIdx: number;
        if (playMode === "shuffle") {
            nextIdx = Math.floor(Math.random() * queue.length);
        } else {
            nextIdx = (idx + 1) % queue.length;
        }
        loadAndPlay(queue[nextIdx]);
    }, [queue, currentTrack, playMode, loadAndPlay]);

    const prev = useCallback(() => {
        if (queue.length === 0 || !currentTrack) return;
        const audio = audioRef.current;
        // If more than 3s into the song, restart it
        if (audio && audio.currentTime > 3) {
            audio.currentTime = 0;
            return;
        }
        const idx = queue.findIndex(t => t.id === currentTrack.id);
        let prevIdx: number;
        if (playMode === "shuffle") {
            prevIdx = Math.floor(Math.random() * queue.length);
        } else {
            prevIdx = (idx - 1 + queue.length) % queue.length;
        }
        loadAndPlay(queue[prevIdx]);
    }, [queue, currentTrack, playMode, loadAndPlay]);

    const seek = useCallback((time: number) => {
        const audio = audioRef.current;
        const maxDuration = Number.isFinite(audio?.duration) && audio!.duration > 0
            ? audio!.duration
            : duration;
        const clamped = Math.max(0, Math.min(time, maxDuration > 0 ? maxDuration : time));
        setCurrentTime(clamped);
        if (audio) audio.currentTime = clamped;
    }, [duration]);

    const setVolume = useCallback((vol: number) => {
        const clamped = Math.max(0, Math.min(1, vol));
        volumeRef.current = clamped;
        setVolumeState(clamped);
        if (audioRef.current) audioRef.current.volume = clamped;
        persistVolume(scopeRef.current, clamped);
    }, []);

    const stop = useCallback(() => {
        const audio = audioRef.current;
        if (audio) {
            audio.pause();
            audio.currentTime = 0;
        }
        cleanupBlobUrl();
        setCurrentTrack(null);
        setIsPlaying(false);
        setCurrentTime(0);
        setDuration(0);
        setShowFullPlayer(false);
        // 主动停止：清掉当前通道记住的曲目与进度，下次打开不再默认这首
        pendingResumeRef.current = null;
        persistCurrentTrack(null, scopeRef.current);
        clearPersistedPosition(scopeRef.current);
    }, [cleanupBlobUrl]);

    const removeFromQueue = useCallback((trackId: string) => {
        setQueueRaw(prev => {
            const next = prev.filter(t => t.id !== trackId);
            persistQueue(next, scopeRef.current);
            return next;
        });
    }, []);

    const dismissFloat = useCallback(() => {
        audioRef.current?.pause();
        setFloatDismissed(true);
    }, []);

    const openFullPlayer = useCallback(() => { setFloatDismissed(false); setShowFullPlayer(true); }, []);
    const closeFullPlayer = useCallback(() => setShowFullPlayer(false), []);

    const playResolvedTrack = useCallback(async (track: MusicTrack): Promise<{ ok: boolean; message: string; track?: MusicTrack }> => {
        setFloatDismissed(false);
        setQueueRaw(prev => prev.some(item => item.id === track.id) ? prev : [track, ...prev]);

        if (track.id.startsWith("netease_")) {
            const nid = parseInt(track.id.replace("netease_", ""), 10);
            const info = await getNeteasePlayInfo(nid);
            const url = info.url;
            if (!url) return { ok: false, message: info.reason || "没有找到可播放的音乐" };
            const [detail, lyricData] = await Promise.all([
                getNeteaseSongDetail(nid).catch(() => null),
                getNeteaseLyricData(nid).catch(() => ({ lyrics: "", tlyrics: "" })),
            ]);
            const resolvedTrack: MusicTrack = {
                ...track,
                title: detail?.name || track.title,
                artist: detail?.artists || track.artist,
                coverUrl: detail?.coverUrl || track.coverUrl,
                lyrics: lyricData.lyrics || track.lyrics,
                tlyrics: lyricData.tlyrics || track.tlyrics,
            };
            playUrl(url, resolvedTrack);
            return { ok: true, message: `正在播放「${resolvedTrack.title}」`, track: resolvedTrack };
        }

        playTrack(track);
        return { ok: true, message: `正在播放「${track.title}」`, track };
    }, [playTrack, playUrl]);

    const playByQuery = useCallback(async (query: string, artist?: string): Promise<{ ok: boolean; message: string; track?: MusicTrack }> => {
        const found = await findPlayableMatch(query, artist);
        if (!found) return { ok: false, message: "没有找到可播放的音乐" };
        const { result, playUrl: onlineUrl } = found;
        if (result.source === "local" && result.localTrack) {
            return playResolvedTrack(result.localTrack);
        }
        if (result.source === "netease" && result.neteaseResult && onlineUrl) {
            const r = result.neteaseResult;
            const [detail, lyricData] = await Promise.all([
                getNeteaseSongDetail(r.id).catch(() => null),
                getNeteaseLyricData(r.id).catch(() => ({ lyrics: "", tlyrics: "" })),
            ]);
            const track: MusicTrack = {
                id: `netease_${r.id}`,
                title: detail?.name || r.name,
                artist: detail?.artists || r.artists,
                duration: r.duration / 1000,
                coverUrl: detail?.coverUrl || r.coverUrl,
                lyrics: lyricData.lyrics,
                tlyrics: lyricData.tlyrics,
                liked: false,
                addedAt: new Date().toISOString(),
            };
            setFloatDismissed(false);
            setQueueRaw(prev => prev.some(item => item.id === track.id) ? prev : [track, ...prev]);
            playUrl(onlineUrl, track);
            return { ok: true, message: `正在播放「${track.title}」`, track };
        }
        return { ok: false, message: "没有找到可播放的音乐" };
    }, [playResolvedTrack, playUrl]);

    const addToQueue = useCallback(async (
        tracksToAdd: MusicTrack[],
        options?: { replace?: boolean; playFirst?: boolean },
    ): Promise<{ ok: boolean; message: string; queue: MusicTrack[] }> => {
        const cleanTracks = tracksToAdd.filter(track => track.id && track.title);
        if (cleanTracks.length === 0) return { ok: false, message: "没有可加入播放列表的歌曲", queue };

        const base = options?.replace ? [] : queue;
        const seen = new Set(base.map(track => track.id));
        const merged = [...base];
        for (const track of cleanTracks) {
            if (seen.has(track.id)) continue;
            seen.add(track.id);
            merged.push(track);
        }
        const nextQueue = merged.slice(0, QUEUE_MAX_SIZE);
        setQueueRaw(nextQueue);

        if (options?.playFirst) {
            await playResolvedTrack(cleanTracks[0]);
        }

        return {
            ok: true,
            message: options?.replace ? `已替换播放列表，共 ${cleanTracks.length} 首` : `已加入播放列表，共 ${cleanTracks.length} 首`,
            queue: nextQueue.length > 0 ? nextQueue : cleanTracks,
        };
    }, [playResolvedTrack, queue]);

    useEffect(() => {
        registerMusicControlBridge({
            getState: () => ({
                currentTrack,
                isPlaying,
                currentTime,
                duration,
                playMode,
                queue,
                volume,
            }),
            playTrack: playResolvedTrack,
            playByQuery,
            addToQueue,
            pause,
            resume,
            stop,
            next,
            prev,
            setPlayMode,
        });
        return () => registerMusicControlBridge(null);
    }, [
        currentTrack, isPlaying, currentTime, duration, playMode, queue, volume,
        playResolvedTrack, playByQuery, addToQueue, pause, resume, stop, next, prev, setPlayMode,
    ]);

    const controlsValue = useMemo<MusicControlsValue>(() => ({
        scope, currentTrack, isPlaying, duration, playMode, queue, volume, showFullPlayer, floatDismissed,
        activateScope, playTrack, playUrl, pause, resume, togglePlay, next, prev, seek,
        setPlayMode, setQueue, removeFromQueue, setVolume, stop, dismissFloat, openFullPlayer, closeFullPlayer,
    }), [
        scope, currentTrack, isPlaying, duration, playMode, queue, volume, showFullPlayer, floatDismissed,
        activateScope, playTrack, playUrl, pause, resume, togglePlay, next, prev, seek,
        setQueue, removeFromQueue, setVolume, stop, dismissFloat, openFullPlayer, closeFullPlayer,
    ]);

    const value = useMemo<MusicContextValue>(() => ({
        ...controlsValue,
        currentTime,
    }), [controlsValue, currentTime]);

    return (
        <MusicControlsContext.Provider value={controlsValue}>
            <MusicContext.Provider value={value}>
                {children}
            </MusicContext.Provider>
        </MusicControlsContext.Provider>
    );
}
