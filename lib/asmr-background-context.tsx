// lib/asmr-background-context.tsx — ASMR 背景播放层（独立于主播放器的第二个 <audio> + Hls 实例）
"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getAudioBlob, isAsmrTrack, markTrackPlayed, type MusicTrack } from "./music-storage";
import { isKvHydrated, kvGet, kvRemove, kvSet, registerKvMigration } from "./kv-db";
import { repairFansStreamUrl, useMusicPlayer } from "./music-context";

/** 背景默认音量：用户设定 80%，与主列表音量完全独立 */
export const DEFAULT_ASMR_BG_VOLUME = 0.8;
const QUEUE_MAX_SIZE = 200;
const POSITION_PERSIST_INTERVAL_MS = 3000;

const BG_KEYS = {
    queue: "ai_phone_asmr_bg_queue_v1",
    current: "ai_phone_asmr_bg_current_v1",
    position: "ai_phone_asmr_bg_position_v1",
    volume: "ai_phone_asmr_bg_volume_v1",
    loop: "ai_phone_asmr_bg_loop_v1",
};
Object.values(BG_KEYS).forEach(key => registerKvMigration(key));

type PersistedPosition = { id: string; time: number };

function loadQueue(): MusicTrack[] {
    if (typeof window === "undefined") return [];
    try {
        const raw = kvGet(BG_KEYS.queue);
        if (!raw) return [];
        const arr = JSON.parse(raw);
        if (!Array.isArray(arr)) return [];
        return (arr as MusicTrack[]).filter(isAsmrTrack).slice(0, QUEUE_MAX_SIZE).map(repairFansStreamUrl);
    } catch { return []; }
}

function loadCurrentTrack(): MusicTrack | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = kvGet(BG_KEYS.current);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as MusicTrack | null;
        if (!parsed || typeof parsed.id !== "string" || !isAsmrTrack(parsed)) return null;
        return repairFansStreamUrl(parsed);
    } catch { return null; }
}

function loadPosition(): PersistedPosition | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = kvGet(BG_KEYS.position);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<PersistedPosition> | null;
        if (!parsed || typeof parsed.id !== "string") return null;
        const time = Number(parsed.time);
        return Number.isFinite(time) && time > 0 ? { id: parsed.id, time } : null;
    } catch { return null; }
}

function loadVolume(): number {
    if (typeof window === "undefined") return DEFAULT_ASMR_BG_VOLUME;
    try {
        const raw = kvGet(BG_KEYS.volume);
        if (!raw) return DEFAULT_ASMR_BG_VOLUME;
        const value = Number(raw);
        return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : DEFAULT_ASMR_BG_VOLUME;
    } catch { return DEFAULT_ASMR_BG_VOLUME; }
}

function loadLoop(): boolean {
    if (typeof window === "undefined") return true;
    try {
        const raw = kvGet(BG_KEYS.loop);
        return raw === null ? true : raw === "1";
    } catch { return true; }
}

/** 音频是否已经停在曲目末尾：ended 事件可能还没发（甚至不发），靠 ended 属性和剩余时长兜底判断。 */
function isAtTrackEnd(audio: HTMLAudioElement): boolean {
    if (audio.ended) return true;
    const d = audio.duration;
    return Number.isFinite(d) && d > 0 && audio.currentTime > 0 && d - audio.currentTime <= 0.05;
}

export type AsmrBackgroundState = {
    queue: MusicTrack[];
    currentTrack: MusicTrack | null;
    isPlaying: boolean;
    currentTime: number;
    duration: number;
    /** 背景当前音量，同时也是下次打开背景时的默认音量 */
    volume: number;
    /** 背景列表循环（播完最后一首回到第一首），默认开启 */
    loop: boolean;
};

export type AsmrBackgroundActions = {
    playTrack: (track: MusicTrack) => void;
    togglePlay: () => void;
    pause: () => void;
    resume: () => void;
    next: () => void;
    prev: () => void;
    seek: (time: number) => void;
    setVolume: (vol: number) => void;
    /** 恢复背景默认音量 80% */
    resetVolume: () => void;
    setLoop: (loop: boolean) => void;
    setQueue: (tracks: MusicTrack[]) => void;
    /** 批量加入背景列表，返回实际新增数量 */
    addTracks: (tracks: MusicTrack[]) => number;
    removeFromQueue: (trackId: string) => void;
    clearQueue: () => void;
    stop: () => void;
};

type AsmrBackgroundValue = AsmrBackgroundState & AsmrBackgroundActions;

const AsmrBackgroundContext = createContext<AsmrBackgroundValue | null>(null);

export function useAsmrBackground(): AsmrBackgroundValue {
    const ctx = useContext(AsmrBackgroundContext);
    if (!ctx) throw new Error("useAsmrBackground must be used within <AsmrBackgroundProvider>");
    return ctx;
}

export function useAsmrBackgroundOptional(): AsmrBackgroundValue | null {
    return useContext(AsmrBackgroundContext);
}

export function AsmrBackgroundProvider({ children }: { children: ReactNode }) {
    const main = useMusicPlayer();

    const audioRef = useRef<HTMLAudioElement | null>(null);
    const hlsRef = useRef<{ destroy: () => void } | null>(null);
    const blobUrlRef = useRef<string | null>(null);
    const queueRef = useRef<MusicTrack[]>([]);
    const currentTrackRef = useRef<MusicTrack | null>(null);
    const lastPositionSaveRef = useRef(0);
    const pendingResumeRef = useRef<PersistedPosition | null>(null);
    const loadAndPlayRef = useRef<((track: MusicTrack) => void) | null>(null);
    /** 背景是否因主列表暂停而被连带暂停（用于主恢复时决定是否自动恢复） */
    const pausedByMainRef = useRef(false);
    /** 已经按「播完续下一首」处理过的曲目 id：pause / timeupdate / ended 可能同时到达，只换一次曲 */
    const endedAdvanceRef = useRef<string | null>(null);
    /** 本次暂停来自主列表联动（不是曲目自然播完），不能在 pause 回调里自动续播 */
    const linkagePausingRef = useRef(false);

    const [queue, setQueueRaw] = useState<MusicTrack[]>(() => loadQueue());
    const [currentTrack, setCurrentTrack] = useState<MusicTrack | null>(() => loadCurrentTrack());
    const [isPlaying, setIsPlaying] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [volume, setVolumeState] = useState(() => loadVolume());
    const [loop, setLoopState] = useState(() => loadLoop());
    const volumeRef = useRef(volume);
    const loopRef = useRef(loop);

    const destroyHls = useCallback(() => {
        if (hlsRef.current) {
            hlsRef.current.destroy();
            hlsRef.current = null;
        }
    }, []);

    const cleanupBlobUrl = useCallback(() => {
        if (blobUrlRef.current) {
            URL.revokeObjectURL(blobUrlRef.current);
            blobUrlRef.current = null;
        }
    }, []);

    const persistQueue = useCallback((list: MusicTrack[]) => {
        try { kvSet(BG_KEYS.queue, JSON.stringify(list.slice(0, QUEUE_MAX_SIZE))); } catch { /* ignore */ }
    }, []);

    const persistCurrentTrack = useCallback((track: MusicTrack | null) => {
        try {
            if (!track) { kvRemove(BG_KEYS.current); return; }
            kvSet(BG_KEYS.current, JSON.stringify(track));
        } catch { /* ignore */ }
    }, []);

    const persistPosition = useCallback((id: string, time: number) => {
        try { kvSet(BG_KEYS.position, JSON.stringify({ id, time })); } catch { /* ignore */ }
    }, []);

    // 水合完成前不回写空队列/空当前曲目，避免清掉上次持久化的背景列表
    useEffect(() => {
        queueRef.current = queue;
        if (!isKvHydrated() && queue.length === 0) return;
        persistQueue(queue);
    }, [queue, persistQueue]);

    useEffect(() => {
        currentTrackRef.current = currentTrack;
        if (!isKvHydrated() && !currentTrack) return;
        persistCurrentTrack(currentTrack);
    }, [currentTrack, persistCurrentTrack]);

    const loadAndPlay = useCallback(async (rawTrack: MusicTrack) => {
        const audio = audioRef.current;
        if (!audio) return;
        const track = repairFansStreamUrl(rawTrack);

        destroyHls();
        cleanupBlobUrl();
        audio.pause();

        if (track.streamUrl) {
            let decoded = track.streamUrl;
            try { decoded = decodeURIComponent(track.streamUrl); } catch { /* 用原地址判断 */ }
            if (decoded.includes(".m3u8")) {
                const { default: Hls } = await import("hls.js");
                if (Hls.isSupported()) {
                    const hls = new Hls({ startPosition: track.streamStart ?? 0 });
                    hls.loadSource(track.streamUrl);
                    hls.attachMedia(audio);
                    hls.on(Hls.Events.MANIFEST_PARSED, () => {
                        audio.play().catch(() => {});
                    });
                    hlsRef.current = hls;
                } else {
                    audio.src = track.streamUrl;
                }
            } else {
                audio.src = track.streamUrl;
            }
        } else {
            const blob = await getAudioBlob(track.id);
            if (!blob) { setIsPlaying(false); return; }
            const url = URL.createObjectURL(blob);
            blobUrlRef.current = url;
            audio.src = url;
            const playedAt = new Date().toISOString();
            void markTrackPlayed(track.id, playedAt).catch(() => undefined);
        }

        // 已经切到新曲目：清掉上一首「已处理播完」的标记，让新曲目播完时还能继续换曲
        endedAdvanceRef.current = null;
        setCurrentTrack(track);
        setCurrentTime(0);
        setDuration(0);
        setQueueRaw(prev => prev.some(item => item.id === track.id) ? prev : [track, ...prev]);

        try { await audio.play(); } catch { /* 需要用户手势 */ }
    }, [cleanupBlobUrl, destroyHls]);

    useEffect(() => { loadAndPlayRef.current = loadAndPlay; }, [loadAndPlay]);

    /**
     * 曲目播完（或停在末尾）时的统一处理：
     * - 列表循环且列表非空：切到下一首（末首回第一首）；
     * - 同一个曲目只处理一次（pause / timeupdate / ended 可能与同一时刻先后到达）。
     * 返回 true 表示已接管续播（含此前已处理过的情况）。
     */
    const advanceFromEnd = useCallback((): boolean => {
        const q = queueRef.current;
        const current = currentTrackRef.current;
        const key = current?.id ?? "";
        if (endedAdvanceRef.current === key) return true;
        if (!loopRef.current || q.length === 0) return false;
        const idx = current ? q.findIndex(t => t.id === current.id) : -1;
        const nextTrack = q[(idx + 1) % q.length];
        if (!nextTrack) return false;
        endedAdvanceRef.current = key;
        void loadAndPlayRef.current?.(nextTrack);
        return true;
    }, []);

    // 初始化独立的 <audio> 实例（绝不与主播放器共用）
    useEffect(() => {
        const audio = new Audio();
        audio.volume = volumeRef.current;
        audioRef.current = audio;

        const savedPosition = loadPosition();
        const savedTrack = currentTrackRef.current;
        pendingResumeRef.current = savedTrack && savedPosition && savedPosition.id === savedTrack.id ? savedPosition : null;

        audio.addEventListener("timeupdate", () => {
            setCurrentTime(audio.currentTime);
            const trackId = currentTrackRef.current?.id;
            if (!trackId) return;
            const now = Date.now();
            if (now - lastPositionSaveRef.current >= POSITION_PERSIST_INTERVAL_MS) {
                lastPositionSaveRef.current = now;
                persistPosition(trackId, audio.currentTime);
            }
            // 兜底：浏览器偶尔不发 ended，媒体已到末尾（ended 置位）时仍按列表循环续下一首；
            // 主列表联动暂停时留给 resume 处理，避免主列表暂停却把背景续播出来
            if (audio.ended && !pausedByMainRef.current) advanceFromEnd();
        });
        audio.addEventListener("loadedmetadata", () => {
            setDuration(audio.duration || 0);
            const pending = pendingResumeRef.current;
            if (!pending) return;
            if (pending.id !== currentTrackRef.current?.id || pending.time <= 0) {
                pendingResumeRef.current = null;
                return;
            }
            pendingResumeRef.current = null;
            const limit = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : pending.time;
            const target = Math.min(pending.time, Math.max(0, limit - 1));
            try {
                audio.currentTime = target;
                setCurrentTime(target);
            } catch { /* 个别音源不允许立刻跳转，忽略 */ }
        });
        audio.addEventListener("ended", () => {
            if (advanceFromEnd()) return;
            setIsPlaying(false);
        });
        audio.addEventListener("pause", () => {
            setIsPlaying(false);
            const trackId = currentTrackRef.current?.id;
            if (trackId) persistPosition(trackId, audio.currentTime);
            const byLinkage = linkagePausingRef.current;
            linkagePausingRef.current = false;
            // Chrome 自然播完时会先发 pause 再发 ended：这里一并兜底，
            // 避免 ended 没到达时播放器停在曲末不再续播；联动暂停不在此处理
            if (!byLinkage && isAtTrackEnd(audio)) advanceFromEnd();
        });
        audio.addEventListener("play", () => setIsPlaying(true));
        audio.addEventListener("error", () => {
            // 背景层失败不弹全局错误提示，避免打断主播放
            setIsPlaying(false);
            setDuration(0);
        });

        return () => {
            audio.pause();
            audio.removeAttribute("src");
            destroyHls();
            cleanupBlobUrl();
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const playTrack = useCallback((track: MusicTrack) => {
        if (!isAsmrTrack(track)) return;
        pausedByMainRef.current = false;
        void loadAndPlay(track);
    }, [loadAndPlay]);

    const pause = useCallback(() => {
        audioRef.current?.pause();
    }, []);

    const resume = useCallback(() => {
        const audio = audioRef.current;
        if (!audio) return;
        const current = currentTrackRef.current;
        if (!audio.src && !hlsRef.current && current) { void loadAndPlay(current); return; }
        // 曲目已经停在末尾（例如主列表联动暂停撞上曲末）：续下一首，而不是原地重播已结束的曲目
        if (isAtTrackEnd(audio) && advanceFromEnd()) return;
        audio.play().catch(() => {});
    }, [advanceFromEnd, loadAndPlay]);

    const togglePlay = useCallback(() => {
        const audio = audioRef.current;
        if (!audio) return;
        const current = currentTrackRef.current;
        if (!audio.src && !hlsRef.current && current) { pausedByMainRef.current = false; void loadAndPlay(current); return; }
        if (audio.paused) {
            pausedByMainRef.current = false;
            if (isAtTrackEnd(audio) && advanceFromEnd()) return;
            audio.play().catch(() => {});
        } else {
            audio.pause();
        }
    }, [advanceFromEnd, loadAndPlay]);

    const next = useCallback(() => {
        const q = queueRef.current;
        const current = currentTrackRef.current;
        if (q.length === 0 || !current) return;
        const idx = q.findIndex(t => t.id === current.id);
        void loadAndPlay(q[(idx + 1) % q.length]);
    }, [loadAndPlay]);

    const prev = useCallback(() => {
        const q = queueRef.current;
        const current = currentTrackRef.current;
        if (q.length === 0 || !current) return;
        const audio = audioRef.current;
        if (audio && audio.currentTime > 3) {
            audio.currentTime = 0;
            return;
        }
        const idx = q.findIndex(t => t.id === current.id);
        void loadAndPlay(q[(idx - 1 + q.length) % q.length]);
    }, [loadAndPlay]);

    const seek = useCallback((time: number) => {
        const audio = audioRef.current;
        const maxDuration = Number.isFinite(audio?.duration) && audio!.duration > 0 ? audio!.duration : duration;
        const clamped = Math.max(0, Math.min(time, maxDuration > 0 ? maxDuration : time));
        setCurrentTime(clamped);
        if (audio) audio.currentTime = clamped;
    }, [duration]);

    const setVolume = useCallback((vol: number) => {
        const clamped = Math.max(0, Math.min(1, vol));
        volumeRef.current = clamped;
        setVolumeState(clamped);
        if (audioRef.current) audioRef.current.volume = clamped;
        try { kvSet(BG_KEYS.volume, String(clamped)); } catch { /* ignore */ }
    }, []);

    const resetVolume = useCallback(() => setVolume(DEFAULT_ASMR_BG_VOLUME), [setVolume]);

    const setLoop = useCallback((enabled: boolean) => {
        loopRef.current = enabled;
        setLoopState(enabled);
        try { kvSet(BG_KEYS.loop, enabled ? "1" : "0"); } catch { /* ignore */ }
    }, []);

    const setQueue = useCallback((tracks: MusicTrack[]) => {
        setQueueRaw(tracks.filter(isAsmrTrack).slice(0, QUEUE_MAX_SIZE));
    }, []);

    const addTracks = useCallback((tracks: MusicTrack[]) => {
        const clean = tracks.filter(track => track.id && track.title && isAsmrTrack(track));
        if (clean.length === 0) return 0;
        const seen = new Set(queueRef.current.map(item => item.id));
        const merged = [...queueRef.current];
        let added = 0;
        for (const track of clean) {
            if (seen.has(track.id)) continue;
            seen.add(track.id);
            merged.push(track);
            added += 1;
        }
        if (added > 0) setQueueRaw(merged.slice(0, QUEUE_MAX_SIZE));
        return added;
    }, []);

    const removeFromQueue = useCallback((trackId: string) => {
        setQueueRaw(prev => prev.filter(item => item.id !== trackId));
    }, []);

    const clearQueue = useCallback(() => {
        const currentId = currentTrackRef.current?.id;
        setQueueRaw(prev => currentId ? prev.filter(item => item.id === currentId) : []);
    }, []);

    const stop = useCallback(() => {
        const audio = audioRef.current;
        if (audio) {
            audio.pause();
            audio.currentTime = 0;
        }
        destroyHls();
        cleanupBlobUrl();
        setCurrentTrack(null);
        setIsPlaying(false);
        setCurrentTime(0);
        setDuration(0);
        pendingResumeRef.current = null;
        try { kvRemove(BG_KEYS.position); } catch { /* ignore */ }
    }, [cleanupBlobUrl, destroyHls]);

    /**
     * 主列表暂停（或离开 ASMR 通道）时连带暂停背景；
     * 主列表恢复时，仅当背景是因为联动而暂停的才自动恢复。
     * 120ms 防抖用于过滤主列表切歌瞬间的 pause→play。
     */
    const backgroundPlayingRef = useRef(false);
    const pauseRef = useRef(pause);
    const resumeRef = useRef(resume);
    useEffect(() => { pauseRef.current = pause; resumeRef.current = resume; }, [pause, resume]);
    useEffect(() => { backgroundPlayingRef.current = isPlaying; }, [isPlaying]);

    const mainActive = main.scope === "asmr" && main.isPlaying;
    const prevMainActiveRef = useRef(mainActive);
    useEffect(() => {
        const timer = window.setTimeout(() => {
            const wasActive = prevMainActiveRef.current;
            if (wasActive === mainActive) return;
            prevMainActiveRef.current = mainActive;
            if (!mainActive) {
                const audio = audioRef.current;
                if (backgroundPlayingRef.current && audio && !audio.paused) {
                    pausedByMainRef.current = true;
                    linkagePausingRef.current = true;
                    pauseRef.current();
                }
            } else if (pausedByMainRef.current) {
                pausedByMainRef.current = false;
                resumeRef.current();
            }
        }, 120);
        return () => window.clearTimeout(timer);
    }, [mainActive]);

    const value = useMemo<AsmrBackgroundValue>(() => ({
        queue, currentTrack, isPlaying, currentTime, duration, volume, loop,
        playTrack, togglePlay, pause, resume, next, prev, seek,
        setVolume, resetVolume, setLoop, setQueue, addTracks, removeFromQueue, clearQueue, stop,
    }), [
        queue, currentTrack, isPlaying, currentTime, duration, volume, loop,
        playTrack, togglePlay, pause, resume, next, prev, seek,
        setVolume, resetVolume, setLoop, setQueue, addTracks, removeFromQueue, clearQueue, stop,
    ]);

    return (
        <AsmrBackgroundContext.Provider value={value}>
            {children}
        </AsmrBackgroundContext.Provider>
    );
}
