// components/music/music-float.tsx — Floating music control widget (draggable vinyl)
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMusicControlsOptional, useMusicPlayerOptional } from "@/lib/music-context";
import { parseTimedLyrics, type TimedLyric } from "@/lib/music-listening";
import { kvGet, kvSet, registerKvMigration } from "@/lib/kv-db";
import { useListeningPresence, ListeningPlanets } from "./listening-presence";

const DRAG_START_THRESHOLD = 6;
const SWIPE_DISMISS_EDGE_X = 4;
const SWIPE_DISMISS_SPEED = 1.5; // px/ms
const SWIPE_DISMISS_ARMING_X = 88;
const SWIPE_INERTIA_MS = 140;
const SWIPE_VELOCITY_RECENT_MS = 180;

const FLOAT_STORAGE_KEY = "ai_phone_music_float_state_v1";
registerKvMigration(FLOAT_STORAGE_KEY);

type PersistedFloatState = {
    x: number;
    y: number;
    mini?: boolean;
    lyricsOn?: boolean;
};

function loadPersistedFloatState(): PersistedFloatState | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = kvGet(FLOAT_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as PersistedFloatState | null;
        if (!parsed || typeof parsed !== "object") return null;
        return {
            x: Number(parsed.x) || 310,
            y: Number(parsed.y) || 680,
            mini: Boolean(parsed.mini),
            lyricsOn: Boolean(parsed.lyricsOn),
        };
    } catch {
        return null;
    }
}

function persistFloatState(state: PersistedFloatState): void {
    try {
        kvSet(FLOAT_STORAGE_KEY, JSON.stringify(state));
    } catch {
        // ignore
    }
}

/** 收成音符后往上飘的几个小符号：错开延迟、左右摇摆，各飘各的 */
const NOTE_BURST = [
    { symbol: "♪", dx: -13, rot: -18 },
    { symbol: "♫", dx: 9, rot: 14 },
    { symbol: "♩", dx: -5, rot: -10 },
    { symbol: "♪", dx: 15, rot: 22 },
    { symbol: "♬", dx: 1, rot: 6 },
];

export default function MusicFloat({ hidden }: { hidden?: boolean }) {
    const player = useMusicControlsOptional();
    // 播放进度需要 currentTime（controls 里刻意不含），单独订阅完整上下文
    const playback = useMusicPlayerOptional();
    const floatRef = useRef<HTMLDivElement>(null);

    const [savedState] = useState(() => loadPersistedFloatState());

    const [pos, setPos] = useState(() => ({
        x: savedState?.x ?? 310,
        y: savedState?.y ?? 680,
    }));
    const dragRef = useRef<{
        pointerId: number | null; active: boolean;
        startX: number; startY: number; origX: number; origY: number;
        lastX: number; lastTime: number;
        lastLeftSpeed: number; lastLeftSpeedTime: number;
        moved: boolean; startedOnInfo: boolean; startedOnCover: boolean;
    }>({
        pointerId: null,
        active: false,
        startX: 0,
        startY: 0,
        origX: 0,
        origY: 0,
        lastX: 0,
        lastTime: 0,
        lastLeftSpeed: 0,
        lastLeftSpeedTime: 0,
        moved: false,
        startedOnInfo: false,
        startedOnCover: false,
    });
    const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    /* 只有两种形态：卡片 或 左下角音符。卡片常开，点击封面/标题都进全屏播放页 */
    const [expanded, setExpanded] = useState(() => !(savedState?.mini ?? false));
    /** 卡内单行歌词开关：一句一句显示，不额外占界面 */
    const [lyricsOn, setLyricsOn] = useState(() => savedState?.lyricsOn ?? false);
    /** 播放列表面板是否展开 */
    const [queueOpen, setQueueOpen] = useState(false);
    const [dismissing, setDismissing] = useState(false);
    /* ── 收成音符：卡片缩到屏幕左下角，点音符再展开 ── */
    const [mini, setMini] = useState(() => savedState?.mini ?? false);
    /** 每次收起换一个 key，让飘音符动画重新播一遍 */
    const [miniBurst, setMiniBurst] = useState(0);

    // 记住关闭前/刷新前的位置和状态
    useEffect(() => {
        persistFloatState({
            x: pos.x,
            y: pos.y,
            mini,
            lyricsOn,
        });
    }, [pos.x, pos.y, mini, lyricsOn]);

    const clampPos = useCallback((x: number, y: number) => {
        const el = floatRef.current;
        const parent = el?.closest("[data-ui='phone-screen']") as HTMLElement | null;
        if (!el || !parent) return { x, y };
        const pw = parent.clientWidth;
        const ph = parent.clientHeight;
        const ew = el.offsetWidth;
        const eh = el.offsetHeight;
        return {
            x: Math.max(0, Math.min(x, pw - ew)),
            y: Math.max(0, Math.min(y, ph - eh)),
        };
    }, []);

    const dismissFloat = useCallback(() => {
        if (!player) return;
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
        setDismissing(true);
        dismissTimerRef.current = setTimeout(() => {
            player.dismissFloat();
            setDismissing(false);
            setExpanded(false);
            // 彻底关闭后再打开时回到卡片形态，不要还停在音符上
            setMini(false);
            dismissTimerRef.current = null;
        }, 250);
    }, [player]);

    /* ── 收成音符：卡片缩到屏幕左下角，点音符再展开 ── */
    const collapseGuardCleanupRef = useRef<(() => void) | null>(null);
    const collapseToNote = useCallback(() => {
        // 封面点击收成音符后，同一指点起的 click 会落到下层桌面应用上；在捕获阶段吞掉这次 click
        collapseGuardCleanupRef.current?.();
        const swallowClick = (event: MouseEvent) => {
            event.preventDefault();
            event.stopPropagation();
            collapseGuardCleanupRef.current?.();
        };
        const cleanup = () => {
            window.removeEventListener("click", swallowClick, true);
            if (collapseGuardCleanupRef.current === cleanup) collapseGuardCleanupRef.current = null;
        };
        window.addEventListener("click", swallowClick, true);
        collapseGuardCleanupRef.current = cleanup;
        window.setTimeout(cleanup, 400);
        setExpanded(false);
        setQueueOpen(false);
        setMiniBurst(value => value + 1);
        setMini(true);
    }, []);

    useEffect(() => () => collapseGuardCleanupRef.current?.(), []);

    useEffect(() => () => {
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
    }, []);

    const handlePointerDown = useCallback((e: React.PointerEvent) => {
        const target = e.target as HTMLElement;
        // Let transport buttons / 进度条 / 歌词与播放列表面板 自己处理交互
        if (target.closest("button, .music-float-progress, .music-float-queue, .music-float-lyric-inline")) return;
        e.preventDefault();
        e.stopPropagation();
        floatRef.current?.setPointerCapture?.(e.pointerId);
        const now = performance.now();
        dragRef.current = {
            pointerId: e.pointerId,
            active: true,
            startX: e.clientX, startY: e.clientY,
            origX: pos.x, origY: pos.y,
            lastX: e.clientX,
            lastTime: now,
            lastLeftSpeed: 0,
            lastLeftSpeedTime: 0,
            moved: false,
            startedOnInfo: Boolean(target.closest(".music-float-info")),
            startedOnCover: Boolean(target.closest(".music-float-cover-wrap")),
        };
    }, [pos]);

    const handlePointerMove = useCallback((e: React.PointerEvent) => {
        const d = dragRef.current;
        if (!d.active || d.pointerId !== e.pointerId) return;
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (Math.abs(dx) > DRAG_START_THRESHOLD || Math.abs(dy) > DRAG_START_THRESHOLD) d.moved = true;
        if (d.moved) {
            const nextPos = clampPos(d.origX + dx, d.origY + dy);
            const now = performance.now();
            const dt = Math.max(1, now - d.lastTime);
            const stepDx = e.clientX - d.lastX;
            const leftSpeed = stepDx < 0 ? Math.abs(stepDx) / dt : 0;
            if (leftSpeed > 0) {
                d.lastLeftSpeed = leftSpeed;
                d.lastLeftSpeedTime = now;
            }
            d.lastX = e.clientX;
            d.lastTime = now;
            setPos(nextPos);
        }
    }, [clampPos]);

    const finishPointer = useCallback((e: React.PointerEvent) => {
        const d = dragRef.current;
        if (!d.active || d.pointerId !== e.pointerId) return;
        if (floatRef.current?.hasPointerCapture?.(e.pointerId)) {
            floatRef.current.releasePointerCapture(e.pointerId);
        }
        d.active = false;
        d.pointerId = null;
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        const finalPos = clampPos(d.origX + dx, d.origY + dy);
        const now = performance.now();
        const dt = Math.max(1, now - d.lastTime);
        const stepDx = e.clientX - d.lastX;
        const leftSpeed = stepDx < 0 ? Math.abs(stepDx) / dt : 0;
        const recentMoveSpeed = now - d.lastLeftSpeedTime <= SWIPE_VELOCITY_RECENT_MS ? d.lastLeftSpeed : 0;
        const effectiveLeftSpeed = Math.max(leftSpeed, recentMoveSpeed);
        const inertialX = finalPos.x - effectiveLeftSpeed * SWIPE_INERTIA_MS;
        const shouldDismiss = d.moved
            && finalPos.x <= SWIPE_DISMISS_ARMING_X
            && effectiveLeftSpeed >= SWIPE_DISMISS_SPEED
            && inertialX <= SWIPE_DISMISS_EDGE_X;

        if (shouldDismiss) {
            dismissFloat();
            return;
        }

        if (d.moved) {
            setPos(finalPos);
            return;
        }

        if (!d.moved && player) {
            // 点封面收成音符；点标题/其它空白处进全屏播放页
            if (d.startedOnCover) {
                collapseToNote();
                return;
            }
            player.openFullPlayer();
        }
    }, [player, clampPos, dismissFloat, collapseToNote]);

    const handlePointerUp = useCallback((e: React.PointerEvent) => finishPointer(e), [finishPointer]);
    const handlePointerCancel = useCallback((e: React.PointerEvent) => finishPointer(e), [finishPointer]);

    const presence = useListeningPresence();
    const together = presence.room?.status === "joined";

    // 这些 hook 必须写在提前 return 之前，否则有歌/没歌切换时 hook 顺序会变
    const current = playback?.currentTime ?? 0;
    const lyricTrack = player?.currentTrack;

    // 歌词：优先用带时间戳的 LRC 解析结果；没有时间戳的纯文本就按行显示
    const lyricLines = useMemo(() => {
        const lrc = lyricTrack?.lyrics || "";
        const parsed = parseTimedLyrics(lrc, lyricTrack?.tlyrics || "");
        if (parsed.length > 0) return parsed;
        return lrc
            .split(/\r?\n/)
            .map(text => text.trim())
            .filter(Boolean)
            .map((text): TimedLyric => ({ time: -1, text }));
    }, [lyricTrack?.lyrics, lyricTrack?.tlyrics]);
    const activeLyric = useMemo(() => {
        // 无时间戳（纯文本）时不高亮任何一行
        if (lyricLines.length === 0 || lyricLines[0].time < 0) return -1;
        let idx = -1;
        for (let i = 0; i < lyricLines.length; i++) {
            if (lyricLines[i].time <= current + 0.2) idx = i;
            else break;
        }
        return idx;
    }, [lyricLines, current]);

    if (!player || !player.currentTrack || hidden || player.floatDismissed) return null;

    // 音符形态：只剩左下角一个小气泡，点它回到卡片
    if (mini) {
        return (
            <button
                type="button"
                className="music-float-mini"
                aria-label="展开音乐组件"
                title="展开音乐组件"
                {...(player.isPlaying ? { "data-playing": "" } : {})}
                onClick={() => { setExpanded(true); setMini(false); }}
            >
                {NOTE_BURST.map((note, index) => (
                    <span
                        key={`${miniBurst}_${index}`}
                        className="music-float-mini-note"
                        aria-hidden="true"
                        style={{ "--d": `${index * 0.24}s`, "--dx": `${note.dx}px`, "--rot": `${note.rot}deg` } as React.CSSProperties}
                    >
                        {note.symbol}
                    </span>
                ))}
                {/* 高音谱号：用字形本身，小尺寸下比手绘路径清楚 */}
                <span className="music-float-mini-glyph" aria-hidden="true">&#119070;</span>
            </button>
        );
    }

    const track = player.currentTrack;
    const duration = playback?.duration ?? 0;
    const seekable = Number.isFinite(duration) && duration > 0;
    const progress = seekable ? Math.min(100, Math.max(0, (current / duration) * 100)) : 0;

    /** 点进度条任意位置跳到对应时间 */
    const handleSeek = (e: React.PointerEvent<HTMLDivElement>) => {
        e.stopPropagation();
        if (!seekable) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
        player.seek(ratio * duration);
    };

    /** 展开/收起播放列表；高度变化后重新贴边 */
    const toggleQueue = () => {
        setQueueOpen(prev => {
            requestAnimationFrame(() => setPos(p => clampPos(p.x, p.y)));
            return !prev;
        });
    };

    return (
        <div
            ref={floatRef}
            className="music-float"
            {...(expanded ? { "data-expanded": "" } : {})}
            {...(expanded && lyricsOn ? { "data-lyrics": "" } : {})}
            {...(expanded && queueOpen ? { "data-panel": "queue" } : {})}
            {...(dismissing ? { "data-dismissing": "" } : {})}
            {...(together ? { "data-together": "" } : {})}
            style={{ left: pos.x, top: pos.y }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
        >
            <button
                type="button"
                className="music-float-close"
                aria-label="收起悬浮播放器"
                title="收起悬浮播放器"
                onClick={(e) => { e.stopPropagation(); dismissFloat(); }}
            >
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                    <path d="M6 6l12 12M18 6L6 18" />
                </svg>
            </button>
            {/* 卡内歌词开关：与关闭按钮并排，只在展开态出现 */}
            <button
                type="button"
                className="music-float-lyrics-toggle"
                aria-label="歌词"
                aria-pressed={lyricsOn}
                {...(lyricsOn ? { "data-on": "" } : {})}
                onClick={(e) => { e.stopPropagation(); setLyricsOn(v => !v); }}
            >
                词
            </button>
            <div className="music-float-inner">
                {/* Cover art */}
                <div className="music-float-cover-wrap" {...(player.isPlaying ? { "data-playing": "" } : {})}>
                    {together && <ListeningPlanets presence={presence} playing={player.isPlaying} />}
                    <div className="music-float-vinyl-groove music-float-vinyl-groove-1" />
                    <div className="music-float-vinyl-groove music-float-vinyl-groove-2" />
                    <div className="music-float-vinyl-center">
                        {track.coverUrl ? (
                            <img src={track.coverUrl} alt="" className="music-float-cover-img" draggable={false} />
                        ) : (
                            <div className="music-float-cover-placeholder">
                                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                                    <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
                                </svg>
                            </div>
                        )}
                    </div>
                </div>

                {/* Track Info */}
                <div className="music-float-info">
                    <div className="music-float-title">{track.title}</div>
                    <div className="music-float-artist">{track.artist}</div>
                </div>

                {/* Compact Controls */}
                <div className="music-float-controls">
                    <button className="music-float-btn" onClick={(e) => { e.stopPropagation(); player.prev(); }}>
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                        </svg>
                    </button>
                    <button className="music-float-btn music-float-btn-play" onClick={(e) => { e.stopPropagation(); player.togglePlay(); }}>
                        {player.isPlaying ? (
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M6 4h4v16H6zm8 0h4v16h-4z" />
                            </svg>
                        ) : (
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M8 5v14l11-7z" />
                            </svg>
                        )}
                    </button>
                    <button className="music-float-btn" onClick={(e) => { e.stopPropagation(); player.next(); }}>
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M6 18l8.5-6L6 6v12zm8.5 0h2V6h-2v12z" />
                        </svg>
                    </button>
                    <button
                        className="music-float-btn music-float-btn-queue"
                        aria-label="播放列表"
                        aria-pressed={queueOpen}
                        {...(queueOpen ? { "data-on": "" } : {})}
                        onClick={(e) => { e.stopPropagation(); toggleQueue(); }}
                    >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                            <path d="M4 6h11M4 12h11M4 18h7" />
                            <circle cx="18" cy="16" r="2.4" />
                            <path d="M20.4 16V9.6l-2.4.8" />
                        </svg>
                    </button>
                </div>

                {/* 卡内单行歌词：占住标题下面那条空白，不额外撑开界面 */}
                {lyricsOn && (
                    <div className="music-float-lyric-inline" key={activeLyric} onPointerDown={(e) => e.stopPropagation()}>
                        {lyricLines.length === 0
                            ? "这首歌没有歌词"
                            : activeLyric >= 0
                                ? (lyricLines[activeLyric].text || "…")
                                : "♪"}
                    </div>
                )}

                {/* 播放条：点任意位置跳转 */}
                <div
                    className="music-float-progress"
                    role="slider"
                    aria-label="播放进度"
                    aria-valuemin={0}
                    aria-valuemax={seekable ? Math.round(duration) : 0}
                    aria-valuenow={seekable ? Math.round(current) : 0}
                    onPointerDown={handleSeek}
                >
                    <div className="music-float-progress-fill" style={{ width: `${progress}%` }} />
                </div>
            </div>

            {/* 播放列表：只在展开态显示 */}
            {expanded && queueOpen && (
                <div className="music-float-queue" onPointerDown={(e) => e.stopPropagation()}>
                    {player.queue.length === 0 ? (
                        <div className="music-float-queue-empty">播放列表是空的</div>
                    ) : player.queue.map((item, idx) => (
                        <button
                            key={`${item.id}_${idx}`}
                            type="button"
                            className="music-float-queue-item"
                            {...(item.id === track.id ? { "data-current": "" } : {})}
                            onClick={(e) => { e.stopPropagation(); player.playTrack(item); }}
                        >
                            <span className="music-float-queue-idx">{idx + 1}</span>
                            <span className="music-float-queue-info">
                                <span className="music-float-queue-title">{item.title}</span>
                                <span className="music-float-queue-artist">{item.artist}</span>
                            </span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
