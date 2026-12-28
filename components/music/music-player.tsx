// components/music/music-player.tsx — Full-screen immersive music player
// Apple Music-inspired cover layout and synchronized lyrics.
// A vinyl mode is kept as a switchable style for nostalgia.
"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Heart, MessageCircle, X, Send } from "lucide-react";
import { MUSIC_QUEUE_EVENT, consumeMusicQueueRequest } from "@/lib/music-navigation";
import { requestAsmr18Browse, requestAsmrSearch } from "@/lib/asmr-navigation";
import { asmrCoverUrl, asmrMediaUrl, getAsmrWorkBrief, getAsmrWorkVas, listAsmrRelatedWorks, listAsmrTracks, type AsmrRelatedWork, type AsmrTrack } from "@/lib/asmr-service";
import { getAsmr18RelatedWorks, getAsmr18WorkTags, toAsmr18Detail, asmr18SectionLabel, type Asmr18Tag, type Asmr18Work } from "@/lib/asmr18-service";
import { blgoSectionLabel, blgoSlugOf, blgoStreamUrl, blgoTrackId, getBlgoDetail, type BlgoDetail, type BlgoWork } from "@/lib/blgo-service";
import { requestBlgoBrowse } from "@/lib/blgo-navigation";
import privateStyles from "./music-private.module.css";
import { useMusicPlayer, type PlayMode } from "@/lib/music-context";
import { useAsmrBackground } from "@/lib/asmr-background-context";
import { createMusicListeningContext, parseTimedLyrics, lyricTimestamp, type MusicListeningContext, type TimedLyric } from "@/lib/music-listening";
import { getMusicControlBridge } from "@/lib/music-control-bridge";
import { activeLyricIndex, lyricRange } from "@/lib/lyric-selection";
import { LyricShareCard } from "./lyric-share-card";
import { kvGet, kvSet } from "@/lib/kv-db";
import { extractCoverPalette, DEFAULT_COVER_PALETTE, type CoverPalette } from "@/lib/cover-color";
import {
    getUserPlaylists, addTracksToPlaylist, removeTracksFromPlaylist, getNeteasePlayInfo,
    isNeteaseConfigured, recordTrackPlaylist, removeTrackPlaylistRecord, getTrackPlaylistId,
    getSongCommentPage, getNeteaseSongDetail,
    type NeteasePlaylist,
} from "@/lib/music-service";
import { loadListeningLibrary, editListeningPlaylist, songForListeningLibrary, LISTENING_LIBRARY_EVENT } from "@/lib/listening-library";
import { getListeningRoom } from "@/lib/listen-together";
import { ListeningPlayerPresence, useListeningPresence } from "./listening-presence";
import MusicCommentsPage from "./music-comments";
import MusicArtistPage from "./music-artist";
import { loadMusicBg, playerBgStyle, MUSIC_BG_EVENT, type MusicBgConfig } from "@/lib/music-bg";
import { loadFavorites, toggleFavorite } from "@/lib/music-favorites";
import { AsmrCollectionPicker } from "@/components/asmr/asmr-collection-picker";
import type { MusicTrack } from "@/lib/music-storage";
import { isAsmrTrack } from "@/lib/music-storage";
import {
    loadMusicThemeMode, resolveMusicTheme, MUSIC_THEME_EVENT, type ResolvedMusicTheme,
} from "@/lib/music-theme";

const PLAY_MODE_ICONS: Record<PlayMode, { svg: string; label: string }> = {
    sequence: {
        // 列表循环：方形回路 + 左右箭头（参考图的方矩形观感），播到最后一首回到第一首
        svg: `<path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z" fill="currentColor"/>`,
        label: "列表循环",
    },
    shuffle: {
        svg: `<path d="M18 4l3 3-3 3M18 14l3 3-3 3M3 7h3a5 5 0 0 1 5 5 5 5 0 0 0 5 5h5M21 7h-5a5 5 0 0 0-3.16 1.13M3 17h3a5 5 0 0 0 3.16-1.13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
        label: "随机播放",
    },
    "repeat-one": {
        svg: `<path d="M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><text x="12" y="15" text-anchor="middle" fill="currentColor" font-size="8" font-weight="bold">1</text>`,
        label: "单曲循环",
    },
};

function formatCount(value: number): string {
    if (!Number.isFinite(value) || value <= 0) return "";
    if (value >= 100000000) return `${Math.round(value / 10000000) / 10}亿`;
    if (value >= 10000) return `${Math.round(value / 1000) / 10}万`;
    return String(value);
}

type PlayerStyle = "modern" | "vinyl";
type BodyView = "cover" | "lyrics";

function TrackMarquee({ text }: { text: string }) {
    const viewport = useRef<HTMLSpanElement>(null);
    const content = useRef<HTMLSpanElement>(null);
    const [overflow, setOverflow] = useState(0);
    useEffect(() => {
        const measure = () => setOverflow(Math.max(0, (content.current?.scrollWidth ?? 0) - (viewport.current?.clientWidth ?? 0)));
        const observer = new ResizeObserver(measure);
        if (viewport.current) observer.observe(viewport.current);
        if (content.current) observer.observe(content.current);
        measure();
        return () => observer.disconnect();
    }, [text]);
    return <span ref={viewport} className={privateStyles.marquee} title={text}>
        <span ref={content} key={text} className={overflow > 1 ? privateStyles.marqueeMoving : undefined}
            style={{ "--track-overflow": `${-overflow}px`, "--track-duration": `${Math.max(6, overflow / 24 + 3)}s` } as React.CSSProperties}>{text}</span>
    </span>;
}

export default function MusicPlayer() {
    const player = useMusicPlayer();
    const bgPlayer = useAsmrBackground();
    const [view, setView] = useState<BodyView>("cover");
    // 播放页默认用唱片样式（黑胶 + 封面贴纸），用户手动切过才按保存的样式来
    const [playerStyle, setPlayerStyle] = useState<PlayerStyle>(() =>
        (typeof window !== "undefined" && kvGet("music-player-style") === "modern") ? "modern" : "vinyl");
    const [showQueue, setShowQueue] = useState(false);
    /** ASMR 通道下播放列表抽屉的标签页：默认列表 / 背景 */
    const [queueTab, setQueueTab] = useState<"main" | "background">("main");
    /** 顶端切换按钮：切换整个全屏播放器操作「默认」还是「背景」播放层 */
    const [playerLayer, setPlayerLayer] = useState<"default" | "background">("default");
    /** 播放列表滚动容器：定位当前曲目时直接滚它，避免连坐整页 */
    const queueListRef = useRef<HTMLDivElement | null>(null);
    /** ASMR 通道的「加入收藏夹」弹窗 */
    const [showCollectionPicker, setShowCollectionPicker] = useState(false);
    const [showComments, setShowComments] = useState(false);
    /** 本地收藏夹：喜欢过的曲目（按当前播放通道 music / asmr 分开） */
    const [favoriteTracks, setFavoriteTracks] = useState<MusicTrack[]>(() => loadFavorites(player.scope));
    const favoriteIdSet = useMemo(() => new Set(favoriteTracks.map(item => item.id)), [favoriteTracks]);

    const refreshFavorites = useCallback(() => setFavoriteTracks(loadFavorites(player.scope)), [player.scope]);

    /**
     * 播放列表按通道过滤：音乐 App 与 ASMR 共用一个播放队列，
     * ASMR 面板里只列 ASMR 作品、音乐面板里只列音乐，避免互相串台。
     */
    const asmrScope = player.scope === "asmr";
    const bgLayer = asmrScope && playerLayer === "background";
    const bgTrack = bgPlayer.currentTrack ?? bgPlayer.queue[0] ?? null;
    const switchPlayerLayer = useCallback((layer: "default" | "background") => {
        setPlayerLayer(layer);
        setQueueTab(layer === "background" ? "background" : "main");
        if (layer === "background") setView("cover");
    }, []);
    const visibleQueue = useMemo(
        () => player.queue.filter(item => (asmrScope ? isAsmrTrack(item) : !isAsmrTrack(item))),
        [player.queue, asmrScope],
    );

    /** 清除只清本通道的其它曲目：保留当前正在播放的曲目，不停止播放，也别顺手清掉另一边的队列 */
    const clearVisibleQueue = useCallback(() => {
        const currentId = player.currentTrack?.id;
        player.setQueue(player.queue.filter(item => {
            const inScope = asmrScope ? isAsmrTrack(item) : !isAsmrTrack(item);
            if (!inScope) return true;
            return Boolean(currentId) && item.id === currentId;
        }));
    }, [player, asmrScope]);

    // 通道切换后重新读一遍该通道的收藏
    useEffect(() => { refreshFavorites(); }, [refreshFavorites]);

    /** 关联作品：当前 ASMR 作品在库内的其他语言版本 */
    const [relatedWorks, setRelatedWorks] = useState<AsmrRelatedWork[]>([]);
    const relatedLoadingRef = useRef(false);
    const currentWorkId = player.currentTrack?.workId ?? null;
    useEffect(() => {
        if (!currentWorkId) { setRelatedWorks([]); return; }
        let alive = true;
        listAsmrRelatedWorks(currentWorkId)
            .then(list => { if (alive) setRelatedWorks(list); })
            .catch(() => { if (alive) setRelatedWorks([]); });
        return () => { alive = false; };
    }, [currentWorkId]);

    /** ASMR18 作品的标签：曲目里没带标签时，按作品页现取（含声优 / 社团 / 类型） */
    const [remoteTags, setRemoteTags] = useState<Asmr18Tag[]>([]);
    const currentTrackId = player.currentTrack?.id ?? null;
    const currentWorkSection = player.currentTrack?.workSection;
    useEffect(() => {
        if (!currentTrackId || !currentTrackId.startsWith("asmr18_")) {
            setRemoteTags([]);
            return;
        }
        let alive = true;
        getAsmr18WorkTags(currentTrackId.slice("asmr18_".length), currentWorkSection)
            .then(tags => { if (alive) setRemoteTags(tags); })
            .catch(() => { if (alive) setRemoteTags([]); });
        return () => { alive = false; };
    }, [currentTrackId, currentWorkSection]);

    /** ASMR18 作品的关联作品（作品页底部的「関連」） */
    const [relatedAsmr18, setRelatedAsmr18] = useState<Asmr18Work[]>([]);
    useEffect(() => {
        if (!currentTrackId || !currentTrackId.startsWith("asmr18_")) {
            setRelatedAsmr18([]);
            return;
        }
        let alive = true;
        getAsmr18RelatedWorks(currentTrackId.slice("asmr18_".length), currentWorkSection)
            .then(list => { if (alive) setRelatedAsmr18(list); })
            .catch(() => { if (alive) setRelatedAsmr18([]); });
        return () => { alive = false; };
    }, [currentTrackId, currentWorkSection]);

    /** Kikoeru 作品的声优（作品页「CV」一栏）：显示在播放页标签最前面 */
    const [kikoeruVas, setKikoeruVas] = useState<string[]>([]);
    const isKikoeruTrack = !!currentTrackId && !currentTrackId.startsWith("asmr18_") && !currentTrackId.startsWith("blgo_");
    useEffect(() => {
        if (!currentWorkId || !isKikoeruTrack) { setKikoeruVas([]); return; }
        let alive = true;
        getAsmrWorkVas(currentWorkId)
            .then(list => { if (alive) setKikoeruVas(list); })
            .catch(() => { if (alive) setKikoeruVas([]); });
        return () => { alive = false; };
    }, [currentWorkId, isKikoeruTrack]);

    /** 当前 Kikoeru 作品的全部曲目：作品里有多个条目时，播放页可直接切条目 */
    const [workTracks, setWorkTracks] = useState<AsmrTrack[]>([]);
    useEffect(() => {
        if (!currentWorkId || !isKikoeruTrack) { setWorkTracks([]); return; }
        let alive = true;
        listAsmrTracks(currentWorkId)
            .then(result => { if (alive) setWorkTracks(result.tracks); })
            .catch(() => { if (alive) setWorkTracks([]); });
        return () => { alive = false; };
    }, [currentWorkId, isKikoeruTrack]);

    /** 点作品里的其他条目：把整部作品的曲目并进播放列表，再播选中的那条 */
    const playWorkTrack = useCallback((item: AsmrTrack) => {
        if (!currentWorkId) return;
        const current = player.currentTrack;
        const queue: MusicTrack[] = workTracks.map(track => ({
            id: track.id,
            title: track.title.slice(0, 120),
            artist: current?.artist || "ASMR.one",
            duration: track.duration ?? 0,
            coverUrl: asmrCoverUrl(currentWorkId, "main"),
            liked: false,
            addedAt: new Date().toISOString(),
            streamUrl: asmrMediaUrl(track.url),
            subtitleUrl: track.subtitleUrl,
            tags: current?.tags,
            workId: currentWorkId,
        }));
        const existing = new Set(player.queue.map(track => track.id));
        const missing = queue.filter(track => !existing.has(track.id));
        if (missing.length > 0) player.setQueue([...player.queue, ...missing]);
        const target = queue.find(track => track.id === item.id);
        if (target) player.playTrack(target);
    }, [currentWorkId, player, workTracks]);

    /** 点乙女关联作品：并进播放列表并直接播这一部 */
    const playAsmr18Work = useCallback((work: Asmr18Work) => {
        const detail = toAsmr18Detail(work);
        const track: MusicTrack = {
            id: `asmr18_${work.slug}`,
            title: work.title.slice(0, 120),
            artist: asmr18SectionLabel(work.section),
            duration: 0,
            coverUrl: detail.coverUrl,
            liked: false,
            addedAt: new Date().toISOString(),
            streamUrl: detail.streamUrl,
            workSection: work.section,
        };
        const existing = new Set(player.queue.map(item => item.id));
        if (!existing.has(track.id)) player.setQueue([...player.queue, track]);
        player.playTrack(track);
    }, [player]);

    /** BLGO 作品详情（标签 + 关联作品）：一次请求拿全 */
    const [blgoDetail, setBlgoDetail] = useState<BlgoDetail | null>(null);
    const blgoSlug = player.currentTrack?.id.startsWith("blgo_")
        ? (player.currentTrack.workSlug ?? blgoSlugOf(player.currentTrack.id))
        : null;
    useEffect(() => {
        if (!blgoSlug) { setBlgoDetail(null); return; }
        let alive = true;
        getBlgoDetail(blgoSlug, currentWorkSection)
            .then(detail => { if (alive) setBlgoDetail(detail); })
            .catch(() => { if (alive) setBlgoDetail(null); });
        return () => { alive = false; };
    }, [blgoSlug, currentWorkSection]);

    /** 点 BLGO 关联作品：先取音频编号，再并进播放列表并直接播 */
    const playBlgoWork = useCallback(async (work: BlgoWork) => {
        const detail = await getBlgoDetail(work.slug, work.section);
        const code = detail.codes[0];
        if (!code) return;
        const track: MusicTrack = {
            id: blgoTrackId(work.slug, code),
            title: work.title.slice(0, 120),
            artist: work.cvs?.length ? work.cvs.join(" / ") : blgoSectionLabel(work.section),
            duration: 0,
            coverUrl: work.coverUrl,
            liked: false,
            addedAt: new Date().toISOString(),
            streamUrl: blgoStreamUrl(work.slug, work.section, code),
            workSection: work.section,
            workSlug: work.slug,
        };
        const existing = new Set(player.queue.map(item => item.id));
        if (!existing.has(track.id)) player.setQueue([...player.queue, track]);
        player.playTrack(track);
    }, [player]);

    /** 关联作品：ASMR.one 与乙女两种来源合成一排展示 */
    const playRelatedWork = useCallback(async (work: AsmrRelatedWork) => {        if (relatedLoadingRef.current) return;
        relatedLoadingRef.current = true;
        try {
            const [brief, trackResult] = await Promise.all([getAsmrWorkBrief(work.id), listAsmrTracks(work.id)]);
            const tracks = trackResult.tracks;
            if (tracks.length === 0) return;
            const queue: MusicTrack[] = tracks.map(item => ({
                id: item.id,
                title: item.title.slice(0, 120),
                artist: brief?.artist || "ASMR.one",
                duration: item.duration ?? 0,
                coverUrl: asmrCoverUrl(work.id, "main"),
                liked: false,
                addedAt: new Date().toISOString(),
                streamUrl: asmrMediaUrl(item.url),
                subtitleUrl: item.subtitleUrl,
                tags: brief?.tags?.length ? brief.tags : undefined,
                workId: work.id,
            }));
            const existing = new Set(player.queue.map(item => item.id));
            const missing = queue.filter(item => !existing.has(item.id));
            if (missing.length > 0) player.setQueue([...player.queue, ...missing]);
            player.playTrack(queue[0]);
        } finally {
            relatedLoadingRef.current = false;
        }
    }, [player]);

    /** 关联作品一排：ASMR.one、乙女、BLGO 三种来源合并展示（只显示封面） */
    const relatedItems = [
        ...relatedWorks.map(work => ({
            key: `kikoeru-${work.id}`,
            title: work.title,
            coverUrl: work.coverUrl,
            play: () => { void playRelatedWork(work); },
        })),
        ...relatedAsmr18.map(work => ({
            key: `asmr18-${work.slug}`,
            title: work.title,
            coverUrl: work.coverUrl,
            play: () => playAsmr18Work(work),
        })),
        ...(blgoDetail?.related ?? []).map(work => ({
            key: `blgo-${work.slug}`,
            title: work.title,
            coverUrl: work.coverUrl,
            play: () => { void playBlgoWork(work); },
        })),
    ];

    /** 收藏 / 取消收藏；收藏夹与播放列表里的心形共用这一处逻辑 */
    const handleToggleFavorite = useCallback((track: MusicTrack) => {
        toggleFavorite(track, player.scope);
        refreshFavorites();
    }, [player.scope, refreshFavorites]);

    // 外部（聊天里的一起听卡片等）请求打开播放列表
    useEffect(() => {
        const onOpenQueue = () => setShowQueue(true);
        window.addEventListener(MUSIC_QUEUE_EVENT, onOpenQueue);
        if (consumeMusicQueueRequest()) setShowQueue(true);
        return () => window.removeEventListener(MUSIC_QUEUE_EVENT, onOpenQueue);
    }, []);

    const [artistView, setArtistView] = useState<{ id: number; name: string } | null>(null);
    const [palette, setPalette] = useState<CoverPalette>(DEFAULT_COVER_PALETTE);
    const [bgCfg, setBgCfg] = useState<MusicBgConfig>(() => loadMusicBg());
    const [resolvedTheme, setResolvedTheme] = useState<ResolvedMusicTheme>(() => resolveMusicTheme(loadMusicThemeMode()));

    useEffect(() => {
        const updateTheme = () => {
            setResolvedTheme(resolveMusicTheme(loadMusicThemeMode()));
        };
        window.addEventListener(MUSIC_THEME_EVENT, updateTheme);
        return () => window.removeEventListener(MUSIC_THEME_EVENT, updateTheme);
    }, []);
    const [commentTotal, setCommentTotal] = useState(0);

    useEffect(() => {
        const handleBgChange = () => setBgCfg(loadMusicBg());
        window.addEventListener(MUSIC_BG_EVENT, handleBgChange);
        return () => window.removeEventListener(MUSIC_BG_EVENT, handleBgChange);
    }, []);

    const [lyricFontSize, setLyricFontSize] = useState<number>(() => {
        const stored = parseInt((typeof window !== "undefined" && kvGet("music-lyric-font-size")) || "15", 10);
        return Number.isFinite(stored) && stored >= 10 && stored <= 32 ? stored : 15;
    });

    useEffect(() => {
        const handleSizeChange = (e: Event) => {
            const size = (e as CustomEvent<number>).detail;
            if (typeof size === "number" && size >= 10 && size <= 32) {
                setLyricFontSize(size);
            }
        };
        window.addEventListener("music-lyric-size-change", handleSizeChange);
        return () => window.removeEventListener("music-lyric-size-change", handleSizeChange);
    }, []);

    useEffect(() => {
        const timers = [300, 1200, 3000].map(ms => setTimeout(() => {
            const stored = kvGet("music-player-style");
            if (stored === "vinyl" || stored === "modern") {
                setPlayerStyle(prev => (prev === stored ? prev : stored));
            }
            setBgCfg(prev => {
                const fresh = loadMusicBg();
                return JSON.stringify(prev) === JSON.stringify(fresh) ? prev : fresh;
            });
        }, ms));
        return () => timers.forEach(clearTimeout);
    }, []);
    const [musicToast, setMusicToast] = useState<string | null>(null);
    const [pendingPlayTrackId, setPendingPlayTrackId] = useState<string | null>(null);
    const musicToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const musicLoadingFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const currentTime = player.currentTime;
    const progress = player.duration > 0 ? currentTime / player.duration : 0;

    const formatTime = (s: number) => {
        if (!s || !isFinite(s)) return "0:00";
        const m = Math.floor(s / 60);
        const sec = Math.floor(s % 60);
        return `${m}:${sec.toString().padStart(2, "0")}`;
    };

    const clearMusicToast = useCallback(() => {
        if (musicToastTimerRef.current) clearTimeout(musicToastTimerRef.current);
        if (musicLoadingFallbackRef.current) clearTimeout(musicLoadingFallbackRef.current);
        musicToastTimerRef.current = null;
        musicLoadingFallbackRef.current = null;
        setMusicToast(null);
        setPendingPlayTrackId(null);
    }, []);

    const showMusicToast = useCallback((text: string, duration = 2000) => {
        if (musicToastTimerRef.current) clearTimeout(musicToastTimerRef.current);
        if (musicLoadingFallbackRef.current) clearTimeout(musicLoadingFallbackRef.current);
        musicToastTimerRef.current = null;
        musicLoadingFallbackRef.current = null;
        setPendingPlayTrackId(null);
        setMusicToast(text);
        if (duration > 0) {
            musicToastTimerRef.current = setTimeout(() => {
                setMusicToast(null);
                musicToastTimerRef.current = null;
            }, duration);
        }
    }, []);

    /** 从播放列表把某首曲目加入背景列表（不打断主列表播放） */
    const addTrackToBackground = useCallback((track: MusicTrack) => {
        const count = bgPlayer.addTracks([track]);
        showMusicToast(count > 0 ? `已加入背景列表：${track.title}` : "已在背景列表中", 1800);
    }, [bgPlayer, showMusicToast]);

    const beginMusicLoadingToast = useCallback((trackId: string) => {
        if (musicToastTimerRef.current) clearTimeout(musicToastTimerRef.current);
        if (musicLoadingFallbackRef.current) clearTimeout(musicLoadingFallbackRef.current);
        musicToastTimerRef.current = null;
        setPendingPlayTrackId(trackId);
        setMusicToast("加载音乐中...");
        musicLoadingFallbackRef.current = setTimeout(() => {
            setMusicToast(null);
            setPendingPlayTrackId(null);
            musicLoadingFallbackRef.current = null;
        }, 8000);
    }, []);

    useEffect(() => {
        if (!pendingPlayTrackId || player.currentTrack?.id !== pendingPlayTrackId) return;
        clearMusicToast();
    }, [clearMusicToast, pendingPlayTrackId, player.currentTrack?.id]);

    useEffect(() => {
        const handlePlaybackFailed = (e: Event) => {
            const customEvent = e as CustomEvent<{ message?: string }>;
            showMusicToast(customEvent.detail?.message || "音频加载失败", 3000);
        };
        window.addEventListener("music-playback-failed", handlePlaybackFailed);
        return () => window.removeEventListener("music-playback-failed", handlePlaybackFailed);
    }, [showMusicToast]);

    useEffect(() => () => {
        if (musicToastTimerRef.current) clearTimeout(musicToastTimerRef.current);
        if (musicLoadingFallbackRef.current) clearTimeout(musicLoadingFallbackRef.current);
    }, []);

    // ── Ambient palette from cover art ──
    const coverUrl = player.currentTrack?.coverUrl;
    useEffect(() => {
        let cancelled = false;
        extractCoverPalette(coverUrl).then(p => { if (!cancelled) setPalette(p); });
        return () => { cancelled = true; };
    }, [coverUrl]);

    // ── Comment count for current track ──
    const isNeteaseTrack = player.currentTrack?.id?.startsWith("netease_") ?? false;
    const neteaseId = isNeteaseTrack ? parseInt(player.currentTrack!.id.replace("netease_", ""), 10) : 0;

    useEffect(() => {
        setCommentTotal(0);
        setShowComments(false);
        setArtistView(null);
        if (!neteaseId || !isNeteaseConfigured()) return;
        let cancelled = false;
        getSongCommentPage(neteaseId, 0, 1).then(page => {
            if (!cancelled) setCommentTotal(page.total);
        });
        return () => { cancelled = true; };
    }, [neteaseId]);

    const cyclePlayMode = useCallback(() => {
        const modes: PlayMode[] = ["sequence", "shuffle", "repeat-one"];
        const idx = modes.indexOf(player.playMode);
        player.setPlayMode(modes[(idx + 1) % modes.length]);
    }, [player]);

    const togglePlayerStyle = useCallback(() => {
        setPlayerStyle(prev => {
            const next: PlayerStyle = prev === "modern" ? "vinyl" : "modern";
            try { kvSet("music-player-style", next); } catch { /* ignore */ }
            showMusicToast(next === "vinyl" ? "已切换为黑胶唱片样式" : "已切换为现代封面样式");
            return next;
        });
    }, [showMusicToast]);

    // ── Parse LRC lyrics ──
    const parsedLyrics = useMemo(
        () => parseTimedLyrics(player.currentTrack?.lyrics || "", player.currentTrack?.tlyrics || ""),
        [player.currentTrack?.lyrics, player.currentTrack?.tlyrics]
    );
    const [selectedLyric, setSelectedLyric] = useState<MusicListeningContext | null>(null);
    const [pressingLyric, setPressingLyric] = useState<number | null>(null);
    const [activeLyricIdx, setActiveLyricIdx] = useState(-1);
    const [selection, setSelection] = useState<[number, number] | null>(null);
    const [dragSelecting, setDragSelecting] = useState(false);
    const selectionRef = useRef<[number, number] | null>(null);
    const manualScrollUntil = useRef(0);
    const scrollFrame = useRef(0);
    const lyricsContainerRef = useRef<HTMLDivElement>(null);
    const lyricPress = useRef<{ timer?: ReturnType<typeof setTimeout>; x: number; y: number; consumed: boolean; selecting?: boolean; lastY?: number; pointerType?: string }>({ x: 0, y: 0, consumed: false });
    const cancelLyricPress = useCallback(() => {
        clearTimeout(lyricPress.current.timer);
        lyricPress.current.timer = undefined;
        setPressingLyric(null);
    }, []);
    useEffect(() => () => cancelLyricPress(), [cancelLyricPress]);
    useEffect(() => { cancelLyricPress(); }, [view, player.currentTrack?.id, cancelLyricPress]);

    useEffect(() => { setSelectedLyric(null); setSelection(null); selectionRef.current = null; setDragSelecting(false); lyricPress.current.selecting = false; }, [player.currentTrack?.id, view]);

    useEffect(() => {
        if (view !== "lyrics") return;
        let frame = 0;
        let lastIndex = -2;
        const tick = () => {
            const state = getMusicControlBridge()?.getState();
            const time = state && state.currentTrack?.id === player.currentTrack?.id ? state.currentTime : player.currentTime;
            const next = activeLyricIndex(parsedLyrics, time);
            if (lastIndex !== next) { lastIndex = next; setActiveLyricIdx(next); }
            if (player.isPlaying) frame = requestAnimationFrame(tick);
        };
        tick();
        return () => cancelAnimationFrame(frame);
    }, [view, player.currentTrack?.id, player.currentTime, player.isPlaying, parsedLyrics]);

    // Auto-scroll lyrics
    useEffect(() => {
        cancelAnimationFrame(scrollFrame.current);
        const container = lyricsContainerRef.current;
        if (selectedLyric || dragSelecting || lyricPress.current.timer || Date.now() < manualScrollUntil.current || view !== "lyrics" || activeLyricIdx < 0 || !container) return;
        const el = container.children[activeLyricIdx] as HTMLElement;
        if (!el) return;
        const start = container.scrollTop;
        const top = Math.max(0, Math.min(container.scrollHeight - container.clientHeight, start + el.getBoundingClientRect().top - container.getBoundingClientRect().top - (container.clientHeight - el.clientHeight) / 2));
        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { container.scrollTop = top; return; }
        const started = performance.now();
        const move = (now: number) => {
            const progress = Math.min(1, (now - started) / 180);
            container.scrollTop = start + (top - start) * (1 - Math.pow(1 - progress, 3));
            if (progress < 1) scrollFrame.current = requestAnimationFrame(move);
        };
        scrollFrame.current = requestAnimationFrame(move);
        return () => cancelAnimationFrame(scrollFrame.current);
    }, [activeLyricIdx, view, selectedLyric, dragSelecting]);

    const handleLyricClick = useCallback((_idx: number, e: React.MouseEvent) => {
        e.stopPropagation();
        if (lyricPress.current.consumed) { lyricPress.current.consumed = false; return; }
        setSelectedLyric(null);
        setView("cover");
    }, []);

    const selectLyric = (line: TimedLyric) => {
        const index = parsedLyrics.indexOf(line);
        selectionRef.current = [index, index];
        setSelection([index, index]);
        const snapshot = getMusicControlBridge()?.getState();
        const context = createMusicListeningContext(snapshot && snapshot.currentTrack?.id === player.currentTrack?.id ? snapshot : player, null, new Date().toISOString(), line);
        setSelectedLyric(context || null);
    };
    const finishLyricRange = () => {
        const range = selectionRef.current;
        if (!range) return;
        const lines = lyricRange(parsedLyrics, ...range);
        if (!lines.length) return;
        const snapshot = getMusicControlBridge()?.getState();
        const context = createMusicListeningContext(snapshot && snapshot.currentTrack?.id === player.currentTrack?.id ? snapshot : player, null, new Date().toISOString(), lines[0]);
        if (context) setSelectedLyric({ ...context, selectedLines: lines, reference: { time: lines[0].time, text: lines.map(line => line.text).join("\n") } });
    };
    const sendSelectedLyric = () => {
        if (!selectedLyric) return;
        window.dispatchEvent(new CustomEvent("open-mini-chat", { detail: { share: {
            type: "music", title: selectedLyric.title, artist: selectedLyric.artist,
            lyricMode: "share", listeningContext: selectedLyric, coverUrl: player.currentTrack?.coverUrl,
            track: player.currentTrack ?? undefined,
        } } }));
        setSelectedLyric(null);
        setSelection(null);
        selectionRef.current = null;
    };

    const [liked, setLiked] = useState(false);
    /** 当前曲目是否已在本地收藏夹里 */
    const isCurrentFavorite = !!player.currentTrack && favoriteIdSet.has(player.currentTrack.id);
    /** 桃心：收藏到歌单 或 已在收藏夹，都显示成红色实心 */
    const likedNow = liked || isCurrentFavorite;
    const listening = useListeningPresence();
    const [playlistSource, setPlaylistSource] = useState<"shared" | "cloud">("shared");
    const [, refreshLibrary] = useState(0);
    useEffect(()=>{const update=()=>refreshLibrary(n=>n+1);window.addEventListener(LISTENING_LIBRARY_EVENT,update);return()=>window.removeEventListener(LISTENING_LIBRARY_EVENT,update);},[]);
    const sharedRoom = listening.room;
    const sharedPlaylists = sharedRoom ? loadListeningLibrary().playlists.filter(p=>p.sessionId===sharedRoom.sessionId) : [];
    const [showPlaylistPicker, setShowPlaylistPicker] = useState(false);
    const [playlists, setPlaylists] = useState<NeteasePlaylist[]>([]);
    const [loadingPlaylists, setLoadingPlaylists] = useState(false);
    const [addResult, setAddResult] = useState<{ ok: boolean; message: string } | null>(null);

    // Sync liked state with current track
    useEffect(() => {
        setLiked(player.currentTrack?.liked ?? false);
    }, [player.currentTrack?.id, player.currentTrack?.liked]);

    // Clear add result after 2s
    useEffect(() => {
        if (!addResult) return;
        const t = setTimeout(() => setAddResult(null), 2000);
        return () => clearTimeout(t);
    }, [addResult]);

    useEffect(() => {
        if (!showPlaylistPicker || playlistSource !== "cloud") return;
        let cancelled=false; setPlaylists([]);
        if (!isNeteaseTrack || !isNeteaseConfigured()) {setLoadingPlaylists(false);return;}
        setLoadingPlaylists(true);
        getUserPlaylists().then(items=>{if(!cancelled)setPlaylists(items);}).catch(()=>{if(!cancelled)setAddResult({ok:false,message:"云音乐歌单加载失败"});}).finally(()=>{if(!cancelled)setLoadingPlaylists(false);});
        return()=>{cancelled=true;};
    },[showPlaylistPicker,playlistSource,isNeteaseTrack]);
    const openPlaylistPicker = useCallback(() => {
        setPlaylistSource(getListeningRoom() ? "shared" : "cloud");
        setShowPlaylistPicker(true);
    }, []);
    const handleLike = openPlaylistPicker;
    /** 「喜欢 / 已喜欢」：点一下收进本地收藏夹，再点一下从收藏夹移除 */
    const toggleCurrentFavorite = () => {
        const current = player.currentTrack;
        if (!current) return;
        const wasFavorite = favoriteIdSet.has(current.id);
        toggleFavorite(current, player.scope);
        refreshFavorites();
        setShowPlaylistPicker(false);
        setAddResult({ ok: true, message: wasFavorite ? "已从收藏夹移除" : "已加入收藏夹" });
    };
    const saveSharedSong = (playlistId: string) => {
        try {
            const room=getListeningRoom();
            if(!room || room.id!==sharedRoom?.id)throw new Error("一起听会话已变化，请重新选择");
            const list=loadListeningLibrary().playlists.find(p=>p.id===playlistId && p.sessionId===room.sessionId);
            if(!list || !player.currentTrack)throw new Error("歌单或歌曲已不可用");
            editListeningPlaylist(room.sessionId,list.id,"self",{add:songForListeningLibrary(player.currentTrack,"self")});
            setLiked(true);setShowPlaylistPicker(false);setAddResult({ok:true,message:"已收藏到"+list.name});
        }catch(e){setAddResult({ok:false,message:e instanceof Error?e.message:"收藏失败"});}
    };

    const handleAddToPlaylist = useCallback(async (playlist: NeteasePlaylist) => {
        if (!neteaseId) return;
        const result = await addTracksToPlaylist(playlist.id, [neteaseId]);
        if (result.ok) {
            recordTrackPlaylist(neteaseId, playlist.id);
            setLiked(true);
        }
        setAddResult(result);
        setShowPlaylistPicker(false);
    }, [neteaseId]);

    const openShareViaChat = useCallback(() => {
        if (!player.currentTrack) return;
        window.dispatchEvent(new CustomEvent("open-mini-chat", {
            detail: { share: { type: "music", title: player.currentTrack.title, artist: player.currentTrack.artist, coverUrl: player.currentTrack.coverUrl, track: player.currentTrack } },
        }));
    }, [player.currentTrack]);

    const openMiniChat = useCallback(() => {
        window.dispatchEvent(new CustomEvent("open-mini-chat"));
    }, []);

    const openArtistPage = useCallback(async () => {
        if (!player.currentTrack) return;
        if (!isNeteaseTrack || !isNeteaseConfigured()) {
            showMusicToast("本地歌曲暂无歌手主页");
            return;
        }
        const detail = await getNeteaseSongDetail(neteaseId);
        const first = detail?.artistList?.[0];
        if (!first) {
            showMusicToast("没有找到歌手信息");
            return;
        }
        setArtistView(first);
    }, [player.currentTrack, isNeteaseTrack, neteaseId, showMusicToast]);

    const track = player.currentTrack;

    const getAdjacentTrack = (direction: "prev" | "next") => {
        if (player.queue.length === 0 || !player.currentTrack) return null;
        const idx = player.queue.findIndex(t => t.id === player.currentTrack!.id);
        if (idx < 0) return null;
        if (player.playMode === "shuffle") {
            return player.queue[Math.floor(Math.random() * player.queue.length)] ?? null;
        }
        const offset = direction === "next" ? 1 : -1;
        const nextIdx = (idx + offset + player.queue.length) % player.queue.length;
        return player.queue[nextIdx] ?? null;
    };

    const handleSwitchToTrack = useCallback(async (target: typeof player.currentTrack) => {        if (!target) return;
        if (target.id.startsWith("netease_")) {
            beginMusicLoadingToast(target.id);
            const nid = parseInt(target.id.replace("netease_", ""), 10);
            const info = await getNeteasePlayInfo(nid);
            if (!info.url) {
                showMusicToast(info.reason || "加载失败，请稍后重试", 2600);
                return;
            }
            player.playUrl(info.url, target);
            if (info.trial) showMusicToast("VIP 歌曲，当前播放 30 秒试听", 2600);
            return;
        }
        player.playTrack(target);
    }, [beginMusicLoadingToast, player, showMusicToast]);

    /** 播放列表里跳到当前播放的那一首：滚到中间并闪一下，长队列里一眼能找到 */
    const locateCurrentInQueue = useCallback(() => {
        const container = queueListRef.current;
        if (!container) return;
        const row = container.querySelector<HTMLElement>('.music-queue-item[data-current]');
        if (!row) return;
        const cRect = container.getBoundingClientRect();
        const rRect = row.getBoundingClientRect();
        const delta = (rRect.top - cRect.top) - (container.clientHeight - rRect.height) / 2;
        container.scrollTo({ top: Math.max(0, container.scrollTop + delta), behavior: "smooth" });
        row.setAttribute("data-flash", "");
        window.setTimeout(() => row.removeAttribute("data-flash"), 900);
    }, []);

    const handlePrev = useCallback(() => {
        const target = getAdjacentTrack("prev");
        if (target?.id.startsWith("netease_")) {
            void handleSwitchToTrack(target);
            return;
        }
        player.prev();
    }, [handleSwitchToTrack, player]);

    const handleNext = useCallback(() => {
        const target = getAdjacentTrack("next");
        if (target?.id.startsWith("netease_")) {
            void handleSwitchToTrack(target);
            return;
        }
        player.next();
    }, [handleSwitchToTrack, player]);

    if (!track) return null;

    /** 当前曲目的标签：Kikoeru 的声优（CV）排最前，其次曲目自带的标签，最后 ASMR18 / BLGO 现取的站点标签 */
    const baseTags: { name: string; kind?: string; href?: string; source?: "asmr18" | "blgo" }[] = track.tags?.length
        ? track.tags.map(name => ({ name }))
        : remoteTags.length > 0
            ? remoteTags.map(tag => ({ name: tag.name, kind: tag.kind, href: tag.href, source: "asmr18" as const }))
            : (blgoDetail?.tags ?? []).map(tag => ({ name: tag.name, kind: tag.kind, href: tag.href, source: "blgo" as const }));
    const displayTags: { name: string; kind?: string; href?: string; source?: "asmr18" | "blgo" }[] = [
        ...kikoeruVas.map(name => ({ name, kind: "cv" as const })),
        ...baseTags,
    ];
    const hasLyrics = parsedLyrics.length > 0;
    const modeInfo = PLAY_MODE_ICONS[player.playMode];
    const customBg = playerBgStyle(bgCfg, resolvedTheme);
    const ambientVars = {
        "--mp-c1": palette[0],
        "--mp-c2": palette[1],
        "--mp-c3": palette[2],
        "--mp-lyric-font-size": `${lyricFontSize}px`,
        ...(customBg || {}),
    } as React.CSSProperties;

    return (
        <div className={`music-player mp-lumen mp-apple ${privateStyles.player}`} data-theme={resolvedTheme} style={ambientVars} data-view={view}>
            {musicToast && (
                <div className="music-toast-overlay">
                    <div className="music-toast-chip">
                        {musicToast === "加载音乐中..." ? (
                            <span className="ui-loading-toast-content">
                                <span className="ui-loading-spinner" />
                                <span>{musicToast}</span>
                            </span>
                        ) : musicToast}
                    </div>
                </div>
            )}

            {!customBg && track.coverUrl && <div className="mp-album-wash" aria-hidden="true"><img key={track.coverUrl} src={track.coverUrl} alt="" /></div>}

            {/* Ambient flowing background tinted by cover colors (hidden on custom bg) */}
            <div className="mp-ambient" aria-hidden="true">
                {!customBg && (
                    <>
                        <i className="mp-blob mp-blob-1" />
                        <i className="mp-blob mp-blob-2" />
                        <i className="mp-blob mp-blob-3" />
                    </>
                )}
                <span className="mp-grain" />
                <span className="mp-vignette" />
            </div>

            <div className="mp-top">
                <button className="mp-dismiss" onClick={player.closeFullPlayer} aria-label="返回上一页" title="返回上一页"><ChevronLeft size={25} strokeWidth={1.8} aria-hidden="true" /></button>
                {asmrScope && (
                    <div className="mp-layer-switch" role="tablist" aria-label="播放层">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={playerLayer === "default"}
                            {...(playerLayer === "default" ? { "data-active": "" } : {})}
                            onClick={() => switchPlayerLayer("default")}
                        >
                            默认
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={playerLayer === "background"}
                            {...(playerLayer === "background" ? { "data-active": "" } : {})}
                            onClick={() => switchPlayerLayer("background")}
                        >
                            背景
                        </button>
                    </div>
                )}
                <button className="mp-dismiss mp-top-share" aria-label="分享到聊天" title="分享到聊天" onClick={openShareViaChat}>
                    <svg aria-hidden="true" width="23" height="23" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M5.5 20a11 11 0 1 1 17 0M8.2 17.6a7.5 7.5 0 1 1 11.6 0M10.8 15.2a4 4 0 1 1 6.4 0" /><path d="m14 15 7.5 10H6.5z" fill="currentColor" stroke="none" /></svg>
                </button>
            </div>

            <ListeningPlayerPresence />
            {bgLayer ? (
                <>
                    <div className="mp-body">
                        <div className="music-player-vinyl-area">
                            <div className="music-player-vinyl-glow" />
                            <div className="music-player-vinyl" {...(bgPlayer.isPlaying ? { "data-spinning": "" } : {})}>
                                <div className="music-player-vinyl-groove music-player-vinyl-groove-1" />
                                <div className="music-player-vinyl-groove music-player-vinyl-groove-2" />
                                <div className="music-player-vinyl-groove music-player-vinyl-groove-3" />
                                <div className="music-player-vinyl-center">
                                    {bgTrack?.coverUrl ? (
                                        <img src={bgTrack.coverUrl} alt="" className="music-player-vinyl-cover" />
                                    ) : (
                                        <div className="music-player-vinyl-cover-placeholder">
                                            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1">
                                                <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
                                            </svg>
                                        </div>
                                    )}
                                </div>
                                <div className="music-player-vinyl-dot" />
                            </div>
                            <div className="music-player-tonearm" {...(bgPlayer.isPlaying ? { "data-playing": "" } : {})}>
                                <div className="music-player-tonearm-pivot" />
                                <div className="music-player-tonearm-arm" />
                                <div className="music-player-tonearm-joint" />
                                <div className="music-player-tonearm-head" />
                            </div>
                        </div>
                        <AsmrBackgroundExtras track={bgTrack} activeTrackId={bgPlayer.currentTrack?.id} />
                    </div>

                    <div className="mp-track-row">
                        <div className="mp-titles">
                            <div className="mp-song"><TrackMarquee text={bgTrack?.title ?? "还没有背景音频"} /></div>
                            <div className="mp-artist">背景播放 · {bgTrack?.artist || "在播放列表点 ⊕ 加入背景"}</div>
                        </div>
                        <div className="mp-track-actions">
                            <button
                                className="mp-icon-button mp-action-count"
                                aria-label="把当前默认曲目加入背景"
                                title="把当前默认曲目加入背景"
                                disabled={!player.currentTrack}
                                onClick={() => player.currentTrack && addTrackToBackground(player.currentTrack)}
                            >
                                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 8v8M8 12h8" /></svg>
                            </button>
                        </div>
                    </div>

                    <div className="mp-progress-area">
                        <input className="mp-range mp-seek" type="range" min="0" max={bgPlayer.duration || 1} step="0.1"
                            value={Math.min(bgPlayer.currentTime, bgPlayer.duration || 1)} disabled={!bgPlayer.duration}
                            aria-label="背景播放进度" aria-valuetext={formatTime(bgPlayer.currentTime) + " / " + formatTime(bgPlayer.duration)}
                            style={{ "--mp-fill": Math.max(0, Math.min(100, bgPlayer.duration > 0 ? bgPlayer.currentTime / bgPlayer.duration * 100 : 0)) + "%" } as React.CSSProperties}
                            onChange={e => bgPlayer.seek(Number(e.target.value))} />
                        <div className="mp-times">
                            <span>{formatTime(bgPlayer.currentTime)}</span>
                            <span className="mp-time-hint">背景 · {bgPlayer.loop ? "列表循环" : "顺序播放"}</span>
                            <span>−{formatTime(Math.max(0, bgPlayer.duration - bgPlayer.currentTime))}</span>
                        </div>
                    </div>

                    <div className="mp-layer-volume-panel">
                        <label className="asmr-bg-volume-row">
                            <span>音量</span>
                            <input type="range" min={0} max={100} value={Math.round(bgPlayer.volume * 100)}
                                onChange={e => bgPlayer.setVolume(Number(e.target.value) / 100)} />
                            <span className="asmr-bg-volume-val">{Math.round(bgPlayer.volume * 100)}%</span>
                            <button type="button" className="asmr-bg-reset-btn" title="恢复音量 80%"
                                onClick={e => { e.preventDefault(); bgPlayer.resetVolume(); }}>80%</button>
                        </label>
                    </div>

                    <div className="mp-controls">
                        <button
                            className="music-player-ctrl-btn mp-ctrl mp-ctrl-edge"
                            onClick={() => bgPlayer.setLoop(!bgPlayer.loop)}
                            aria-label={bgPlayer.loop ? "关闭背景循环" : "开启背景循环"}
                            title={bgPlayer.loop ? "背景循环：开" : "背景循环：关"}
                            {...(bgPlayer.loop ? { "data-active": "" } : {})}
                        >
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M17 2l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3" />
                            </svg>
                        </button>
                        <button className="music-player-ctrl-btn mp-ctrl" onClick={bgPlayer.prev} aria-label="上一首">
                            <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                            </svg>
                        </button>
                        <button
                            className="music-player-ctrl-btn mp-ctrl-play"
                            onClick={() => {
                                if (bgPlayer.currentTrack) bgPlayer.togglePlay();
                                else if (bgPlayer.queue.length > 0) bgPlayer.playTrack(bgPlayer.queue[0]);
                            }}
                            disabled={!bgPlayer.currentTrack && bgPlayer.queue.length === 0}
                            aria-label={bgPlayer.isPlaying ? "暂停背景" : "播放背景"}
                        >
                            {bgPlayer.isPlaying ? (
                                <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M6 4h4v16H6zm8 0h4v16h-4z" />
                                </svg>
                            ) : (
                                <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M8 5v14l11-7z" />
                                </svg>
                            )}
                        </button>
                        <button className="music-player-ctrl-btn mp-ctrl" onClick={bgPlayer.next} aria-label="下一首">
                            <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M6 18l8.5-6L6 6v12zm8.5 0h2V6h-2v12z" />
                            </svg>
                        </button>
                        <button
                            className="music-player-ctrl-btn mp-ctrl mp-ctrl-edge"
                            onClick={() => { setQueueTab("background"); setShowQueue(true); }}
                            aria-label="背景列表"
                            title="背景列表"
                        >
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M16 6H3M12 12H3M12 18H3" />
                                <path d="M21 15V6" />
                                <circle cx="18.5" cy="15.5" r="2.5" />
                            </svg>
                        </button>
                    </div>
                </>
            ) : (
                <>
            {/* Body — cover / vinyl / glow lyrics */}
            <div className="mp-body">
                {view === "lyrics" ? (
                    <div className="mp-lyrics-wrap" onClick={e => handleLyricClick(-1, e)} onKeyDown={e => {
                        if (e.key === "Escape" && selectedLyric) { e.stopPropagation(); setSelectedLyric(null); setSelection(null); selectionRef.current = null; }
                    }}>
                        {hasLyrics ? (
                            <div className="mp-lyrics" ref={lyricsContainerRef} onWheel={() => { manualScrollUntil.current = Date.now() + 1800; cancelAnimationFrame(scrollFrame.current); }}>
                                {parsedLyrics.map((line, i) => {
                                    const dist = Math.abs(i - activeLyricIdx);
                                    return (
                                        <div
                                            key={i}
                                            className="mp-lyric-line"
                                            data-lyric-index={i}
                                            data-selected={selection && i >= Math.min(...selection) && i <= Math.max(...selection) ? "" : undefined}
                                            {...(i === activeLyricIdx ? { "data-active": "" } : dist === 1 ? { "data-near": "" } : {})}
                                        >
                                            <button type="button" className="mp-lyric-seek"
                                                data-holding={pressingLyric === i ? "" : undefined}
                                                onClick={e => handleLyricClick(i, e)}
                                                aria-label={line.text + "；轻点返回封面，长按或右键分享歌词"}
                                                aria-keyshortcuts="Shift+F10"
                                                aria-pressed={!!(selection && i >= Math.min(...selection) && i <= Math.max(...selection)) || selectedLyric?.reference?.time === line.time}
                                                onPointerDown={e => {
                                                    cancelLyricPress();
                                                    lyricPress.current = { x: e.clientX, y: e.clientY, consumed: false, pointerType: e.pointerType };
                                                    if (e.button !== 0 || !line.text.trim()) return;
                                                    e.currentTarget.setPointerCapture(e.pointerId);
                                                    cancelAnimationFrame(scrollFrame.current);
                                                    setSelectedLyric(null);
                                                    selectionRef.current = null;
                                                    setSelection(null);
                                                    setPressingLyric(i);
                                                    lyricPress.current.timer = setTimeout(() => {
                                                        lyricPress.current.timer = undefined;
                                                        lyricPress.current.consumed = true;
                                                        lyricPress.current.selecting = true;
                                                        selectionRef.current = [i, i];
                                                        setSelection([i, i]);
                                                        setDragSelecting(true);
                                                        setPressingLyric(null);
                                                    }, 500);
                                                }}
                                                onPointerMove={e => {
                                                    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                                                    const press = lyricPress.current;
                                                    const container = lyricsContainerRef.current;
                                                    if (!container) return;
                                                    if (press.selecting && selectionRef.current) {
                                                        const bounds = container.getBoundingClientRect();
                                                        if (e.clientY < bounds.top + 36) container.scrollTop -= 12;
                                                        if (e.clientY > bounds.bottom - 36) container.scrollTop += 12;
                                                        const rows = Array.from(container.children) as HTMLElement[];
                                                        let nearest = selectionRef.current[1], distance = Infinity;
                                                        rows.forEach((row, index) => {
                                                            const rect = row.getBoundingClientRect();
                                                            const delta = Math.abs(e.clientY - (rect.top + rect.bottom) / 2);
                                                            if (delta < distance) { nearest = index; distance = delta; }
                                                        });
                                                        selectionRef.current = [selectionRef.current[0], nearest];
                                                        setSelection([...selectionRef.current]);
                                                    } else if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10 || press.consumed) {
                                                        cancelLyricPress(); press.consumed = true;
                                                        container.scrollTop += (press.lastY ?? press.y) - e.clientY;
                                                        manualScrollUntil.current = Date.now() + 1800;
                                                    }
                                                    press.lastY = e.clientY;
                                                }}
                                                onPointerUp={() => { if (lyricPress.current.selecting) finishLyricRange(); lyricPress.current.selecting = false; setDragSelecting(false); cancelLyricPress(); }}
                                                onPointerCancel={() => { cancelLyricPress(); lyricPress.current.consumed = true; lyricPress.current.selecting = false; setDragSelecting(false); setSelection(null); selectionRef.current = null; }}
                                                onContextMenu={e => { e.preventDefault(); e.stopPropagation(); if (lyricPress.current.selecting || lyricPress.current.pointerType === "touch" || lyricPress.current.pointerType === "pen") return; cancelLyricPress(); lyricPress.current.consumed = true; if (line.text.trim()) selectLyric(line); }}
                                                onKeyDown={e => {
                                                    if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") {
                                                        e.preventDefault(); e.stopPropagation(); if (line.text.trim()) selectLyric(line);
                                                    }
                                                }}
                                            >
                                                <span className="mp-lyric-orig">{line.text || " "}</span>
                                                {line.translation ? (
                                                    <span className="mp-lyric-trans">{line.translation}</span>
                                                ) : null}
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            <div className="mp-lyrics mp-lyrics-empty">
                                <div className="mp-lyric-line" data-active="">暂无歌词</div>
                            </div>
                        )}
                        {!dragSelecting && selectedLyric?.reference && <div className="mp-lyric-actions" onClick={e => e.stopPropagation()} role="group" aria-label="歌词分享">
                            <div className="mp-lyric-sheet-heading"><span>歌词片段 · {lyricTimestamp(selectedLyric.reference.time)}</span><button type="button" className="mp-icon-button" aria-label="关闭歌词分享" onClick={() => { setSelectedLyric(null); setSelection(null); selectionRef.current = null; }}><X size={18} /></button></div>
                            <LyricShareCard title={track.title} artist={track.artist || "未知歌手"} coverUrl={track.coverUrl} text={selectedLyric.reference.text} />
                            <div className="mp-lyric-action-buttons">
                                <button type="button" onClick={sendSelectedLyric}><Send size={18} strokeWidth={1.7} /><span>分享歌词</span></button>
                            </div>
                        </div>}

                    </div>
                ) : playerStyle === "vinyl" ? (
                    <div className="music-player-vinyl-area" onClick={() => setView("lyrics")}>
                        <div className="music-player-vinyl-glow" />
                        <div className="music-player-vinyl" {...(player.isPlaying ? { "data-spinning": "" } : {})}>
                            <div className="music-player-vinyl-groove music-player-vinyl-groove-1" />
                            <div className="music-player-vinyl-groove music-player-vinyl-groove-2" />
                            <div className="music-player-vinyl-groove music-player-vinyl-groove-3" />
                            <div className="music-player-vinyl-center">
                                {track.coverUrl ? (
                                    <img src={track.coverUrl} alt="" className="music-player-vinyl-cover" />
                                ) : (
                                    <div className="music-player-vinyl-cover-placeholder">
                                        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1">
                                            <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
                                        </svg>
                                    </div>
                                )}
                            </div>
                            <div className="music-player-vinyl-dot" />
                        </div>
                        <div className="music-player-tonearm" {...(player.isPlaying ? { "data-playing": "" } : {})}>
                            <div className="music-player-tonearm-pivot" />
                            <div className="music-player-tonearm-arm" />
                            <div className="music-player-tonearm-joint" />
                            <div className="music-player-tonearm-head" />
                        </div>
                    </div>
                ) : (
                    <div className="mp-cover-area" role="button" tabIndex={0} aria-label="查看歌词" onClick={() => setView("lyrics")} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setView("lyrics"); } }}>
                        <div className="mp-cover" {...(player.isPlaying ? {} : { "data-paused": "" })}>
                            {track.coverUrl ? (
                                <img src={track.coverUrl} alt="" />
                            ) : (
                                <div className="mp-cover-placeholder">
                                    <svg width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1">
                                        <path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" />
                                    </svg>
                                </div>
                            )}
                        </div>

                    </div>
                )}

                {/* 关联作品与标签跟封面/唱片放在同一块里，整体居中，不往下方播放信息挤 */}
                {view === "cover" && relatedItems.length > 0 && (
                    <div className="mp-related" aria-label="关联作品">
                        {relatedItems.map(item => (
                            <button
                                key={item.key}
                                type="button"
                                className="mp-related-item"
                                title={item.title}
                                aria-label={`播放关联作品 ${item.title}`}
                                onClick={item.play}
                            >
                                <img src={item.coverUrl} alt="" loading="lazy" />
                            </button>
                        ))}
                    </div>
                )}

                {view === "cover" && displayTags.length > 0 && (
                    <div className="mp-tags" aria-label="曲目标签">
                        {displayTags.map(item => (
                            <button
                                key={`${item.source ?? "local"}-${item.kind ?? "tag"}-${item.name}`}
                                type="button"
                                className="mp-tag"
                                aria-label={item.href ? `按标签 ${item.name} 筛选列表` : `搜索标签 ${item.name}`}
                                onClick={() => {
                                    player.closeFullPlayer();
                                    // 乙女 / BLGO 的标签带归档路径，直接回对应页筛选；Kikoeru 的标签走搜索
                                    if (item.source === "asmr18" && item.href) requestAsmr18Browse({ name: item.name, href: item.href });
                                    else if (item.source === "blgo" && item.href) requestBlgoBrowse({ name: item.name, href: item.href });
                                    else requestAsmrSearch(item.name);
                                }}
                            >
                                {item.kind === "cv"
                                    ? `CV · ${item.name}`
                                    : item.kind === "circle"
                                        ? `社团 · ${item.name}`
                                        : item.kind === "series" ? `系列 · ${item.name}` : item.name}
                            </button>
                        ))}
                    </div>
                )}
                {view === "cover" && isKikoeruTrack && workTracks.length > 1 && (
                    <div className="mp-work-tracks" aria-label="作品曲目">
                        {workTracks.map((item, index) => {
                            const active = item.id === currentTrackId;
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    className="mp-work-track"
                                    {...(active ? { "data-current": "" } : {})}
                                    title={item.title}
                                    onClick={() => playWorkTrack(item)}
                                >
                                    <span className="mp-work-track-idx">{String(index + 1).padStart(2, "0")}</span>
                                    <span className="mp-work-track-title">{item.title}</span>
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>

            <div className="mp-track-row">
                <div className="mp-titles">
                    <div className="mp-song"><TrackMarquee text={track.title} /></div>
                    <button className="mp-artist" onClick={openArtistPage}>
                        <TrackMarquee text={track.artist || "未知歌手"} />
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m9 5 7 7-7 7" /></svg>
                    </button>
                </div>

                <div className="mp-track-actions">
                    <button
                        className="mp-icon-button mp-action-count"
                        aria-label={player.scope === "asmr" ? "收藏到收藏夹" : "收藏到歌单"}
                        aria-pressed={likedNow}
                        onClick={player.scope === "asmr" ? toggleCurrentFavorite : handleLike}
                        style={likedNow ? { color: "var(--c-music-primary)" } : undefined}
                    >
                        <Heart size={22} fill={likedNow ? "currentColor" : "none"} strokeWidth={1.7} />
                        {favoriteTracks.length > 0 && <span className="mp-action-num">{formatCount(favoriteTracks.length)}</span>}
                    </button>
                    <button
                        className="mp-icon-button mp-action-count"
                        aria-label={player.scope === "asmr" ? "收藏到歌单" : "歌曲评论" + (commentTotal ? "，" + formatCount(commentTotal) + "条" : "")}
                        onClick={() => {
                            // ASMR 通道没有评论区：这个位置放「收藏到歌单」，点开选择歌单收进去
                            if (player.scope === "asmr") { setShowCollectionPicker(true); return; }
                            if (!isNeteaseTrack) { showMusicToast("本地歌曲暂无评论区"); return; }
                            setShowComments(true);
                        }}
                    >
                        {player.scope === "asmr" ? (
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M7.5 3.5h9" />
                                <rect x="4" y="7" width="16" height="13" rx="4" />
                                <path d="M12 10.5v6M9 13.5h6" />
                            </svg>
                        ) : (
                            <MessageCircle size={20} strokeWidth={1.7} />
                        )}
                        {player.scope !== "asmr" && commentTotal > 0 && <span className="mp-action-num">{formatCount(commentTotal)}</span>}
                    </button>
                </div>

            </div>
            <div className="mp-progress-area">
                <input className="mp-range mp-seek" type="range" min="0" max={player.duration || 1} step="0.1"
                    value={Math.min(currentTime, player.duration || 1)} disabled={!player.duration}
                    aria-label="播放进度" aria-valuetext={formatTime(currentTime) + " / " + formatTime(player.duration)}
                    style={{ "--mp-fill": Math.max(0, Math.min(100, progress * 100)) + "%" } as React.CSSProperties}
                    onChange={e => player.seek(Number(e.target.value))} />
                <div className="mp-times">
                    <span>{formatTime(currentTime)}</span>
                    <span className="mp-time-hint">{player.scope === "asmr" ? (track.id.startsWith("asmr18_") ? "Fans" : track.id.startsWith("blgo_") ? "Blgo" : "Kikoeru") : "音乐"} · {modeInfo.label}</span>
                    <span>−{formatTime(Math.max(0, player.duration - currentTime))}</span>
                </div>
            </div>

            {asmrScope && (
                <div className="mp-layer-volume-panel">
                    <label className="asmr-bg-volume-row">
                        <span>音量</span>
                        <input type="range" min={0} max={100} value={Math.round(player.volume * 100)}
                            onChange={e => player.setVolume(Number(e.target.value) / 100)} />
                        <span className="asmr-bg-volume-val">{Math.round(player.volume * 100)}%</span>
                    </label>
                </div>
            )}

            {/* Controls：最左播放模式、最右播放列表，中间上一首/播放/下一首 */}
            <div className="mp-controls">

                <button className="music-player-ctrl-btn mp-ctrl mp-ctrl-edge" onClick={cyclePlayMode} aria-label={modeInfo.label} title={modeInfo.label}>
                    <svg width="18" height="18" viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: modeInfo.svg }} />
                </button>
                <button className="music-player-ctrl-btn mp-ctrl" onClick={handlePrev} aria-label="上一首">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                    </svg>
                </button>
                <button className="music-player-ctrl-btn mp-ctrl-play" onClick={player.togglePlay} aria-label={player.isPlaying ? "暂停" : "播放"}>
                    {player.isPlaying ? (
                        <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M6 4h4v16H6zm8 0h4v16h-4z" />
                        </svg>
                    ) : (
                        <svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M8 5v14l11-7z" />
                        </svg>
                    )}
                </button>
                <button className="music-player-ctrl-btn mp-ctrl" onClick={handleNext} aria-label="下一首">
                    <svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M6 18l8.5-6L6 6v12zm8.5 0h2V6h-2v12z" />
                    </svg>
                </button>
                <button
                    className="music-player-ctrl-btn mp-ctrl mp-ctrl-edge"
                    onClick={() => setShowQueue(true)}
                    disabled={player.queue.length === 0 && bgPlayer.queue.length === 0}
                    aria-label="播放列表"
                    title="播放列表"
                >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M16 6H3M12 12H3M12 18H3" />
                        <path d="M21 15V6" />
                        <circle cx="18.5" cy="15.5" r="2.5" />
                    </svg>
                </button>

            </div>
                </>
            )}

            {/* 播放列表：ASMR 通道下分「默认列表 / 背景」两个标签页 */}
            {showQueue && (
                <div className="music-queue-overlay" onClick={() => setShowQueue(false)}>
                    <div className="music-queue-drawer" onClick={e => e.stopPropagation()}>
                        <div className="music-queue-header">
                            <div className="music-queue-heading">
                                <span>{asmrScope && queueTab === "background" ? "背景列表" : "播放列表"}</span>
                                <span className="music-queue-count">
                                    {(asmrScope && queueTab === "background" ? bgPlayer.queue : visibleQueue).length}首
                                </span>
                            </div>
                            {/* 定位按钮与「清除」放同一组，保证始终贴着 */}
                            <div className="music-queue-actions">
                                <button
                                    className="music-queue-locate"
                                    disabled={(asmrScope && queueTab === "background" ? bgPlayer.queue : visibleQueue).length === 0}
                                    aria-label="定位到当前播放"
                                    title="定位到当前播放"
                                    onClick={locateCurrentInQueue}
                                >
                                    {/* 定位符号：中心实心圆点 + 外圈四段弧（缺口在上下左右） */}
                                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" strokeLinecap="round" aria-hidden="true">
                                        <circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" />
                                        <circle
                                            cx="12"
                                            cy="12"
                                            r="8"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                            strokeDasharray="7 5.6"
                                            strokeDashoffset="-2.8"
                                        />
                                    </svg>
                                </button>
                                <button
                                    className="music-queue-clear"
                                    disabled={(asmrScope && queueTab === "background" ? bgPlayer.queue : visibleQueue).length === 0}
                                    onClick={() => {
                                        if (asmrScope && queueTab === "background") bgPlayer.clearQueue();
                                        else clearVisibleQueue();
                                    }}
                                >
                                    清除
                                </button>
                            </div>
                        </div>

                        <div className="music-queue-list" ref={queueListRef}>
                            {asmrScope && queueTab === "background" ? (
                                bgPlayer.queue.map((t, idx) => {
                                    const isCurrent = bgPlayer.currentTrack?.id === t.id;
                                    return (
                                        <div
                                            key={t.id}
                                            className="music-queue-item"
                                            role="button"
                                            tabIndex={0}
                                            {...(isCurrent ? { "data-current": "" } : {})}
                                            onClick={() => bgPlayer.playTrack(t)}
                                        >
                                            <span className="music-queue-item-idx">{idx + 1}</span>
                                            <div className="music-queue-item-info">
                                                <div className="music-queue-item-title">{t.title}</div>
                                                <div className="music-queue-item-artist">{t.artist}</div>
                                            </div>
                                            {isCurrent && bgPlayer.isPlaying && (
                                                <div className="music-wave music-queue-wave">{[0, 1, 2].map(i => <span key={i} className="music-wave-bar" style={{ animationDelay: `${i * 0.15}s` }} />)}</div>
                                            )}
                                            <button
                                                className="music-queue-item-fav"
                                                aria-label={favoriteIdSet.has(t.id) ? "取消收藏" : "收藏"}
                                                onClick={e => { e.stopPropagation(); handleToggleFavorite(t); }}
                                            >
                                                <Heart size={13} fill={favoriteIdSet.has(t.id) ? "currentColor" : "none"} strokeWidth={1.6} />
                                            </button>
                                            <button
                                                className="music-queue-item-del"
                                                aria-label="从背景列表移除"
                                                onClick={e => { e.stopPropagation(); bgPlayer.removeFromQueue(t.id); }}
                                            >
                                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
                                            </button>
                                        </div>
                                    );
                                })
                            ) : visibleQueue.map((t, idx) => {
                                const isCurrent = t.id === track.id;
                                return (
                                    <div
                                        key={t.id}
                                        className="music-queue-item"
                                        role="button"
                                        tabIndex={0}
                                        {...(isCurrent ? { "data-current": "" } : {})}
                                        onClick={() => { void handleSwitchToTrack(t); }}
                                    >
                                        <span className="music-queue-item-idx">{idx + 1}</span>
                                        <div className="music-queue-item-info">
                                            <div className="music-queue-item-title">{t.title}</div>
                                            <div className="music-queue-item-artist">{t.artist}</div>
                                        </div>
                                        {isCurrent && player.isPlaying && (
                                            <div className="music-wave music-queue-wave">{[0, 1, 2].map(i => <span key={i} className="music-wave-bar" style={{ animationDelay: `${i * 0.15}s` }} />)}</div>
                                        )}
                                        <button
                                            className="music-queue-item-fav"
                                            aria-label={favoriteIdSet.has(t.id) ? "取消收藏" : "收藏"}
                                            onClick={e => { e.stopPropagation(); handleToggleFavorite(t); }}
                                        >
                                            <Heart size={13} fill={favoriteIdSet.has(t.id) ? "currentColor" : "none"} strokeWidth={1.6} />
                                        </button>
                                        {asmrScope && (
                                            <button
                                                className="music-queue-item-del music-queue-item-bg"
                                                aria-label="加入背景列表"
                                                title="加入背景列表"
                                                onClick={e => { e.stopPropagation(); addTrackToBackground(t); }}
                                            >
                                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 8v8M8 12h8" /></svg>
                                            </button>
                                        )}
                                        {!isCurrent && (
                                            <button
                                                className="music-queue-item-del"
                                                onClick={e => { e.stopPropagation(); player.removeFromQueue(t.id); }}
                                            >
                                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
                                            </button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                        {asmrScope && (
                            <div className="music-queue-tabs" role="tablist" aria-label="播放列表">
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={queueTab === "main"}
                                    {...(queueTab === "main" ? { "data-active": "" } : {})}
                                    onClick={() => setQueueTab("main")}
                                >
                                    默认
                                </button>
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={queueTab === "background"}
                                    {...(queueTab === "background" ? { "data-active": "" } : {})}
                                    onClick={() => setQueueTab("background")}
                                >
                                    背景 {bgPlayer.isPlaying ? "· 播放中" : ""}
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Playlist picker overlay */}
            {showPlaylistPicker && (
                <div className="music-playlist-picker-overlay" onClick={() => setShowPlaylistPicker(false)}>
                    <div className="music-playlist-picker" onClick={e => e.stopPropagation()}>
                        <div className="music-playlist-picker-header">
                            <span>收藏到歌单</span><div className={privateStyles.playlistSource} role="group" aria-label="歌单来源"><button aria-pressed={playlistSource==="shared"} onClick={()=>setPlaylistSource("shared")}>一起听</button><button aria-pressed={playlistSource==="cloud"} onClick={()=>setPlaylistSource("cloud")}>云音乐</button><button className={privateStyles.likedAction} onClick={toggleCurrentFavorite}>{player.currentTrack && favoriteIdSet.has(player.currentTrack.id) ? "已喜欢" : "喜欢"}</button></div>
                            <button className="music-playlist-picker-close" onClick={() => setShowPlaylistPicker(false)}>
                                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
                            </button>
                        </div>
                        <div className="music-playlist-picker-list">
                            {playlistSource === "shared" ? <>
                                <div className={privateStyles.pickerCaption}>{sharedRoom ? listening.name + " · 共同歌单" : "先选择一起听的对象"}</div>
                                {sharedPlaylists.map(pl=><button key={pl.id} className="music-playlist-picker-item" onClick={()=>saveSharedSong(pl.id)}><span className={privateStyles.sharedCover}>♫</span><span className="music-playlist-picker-info"><span className="music-playlist-picker-name">{pl.name}</span><small className="music-playlist-picker-count">{pl.songs.length} 首</small></span></button>)}
                                {sharedRoom && !sharedPlaylists.length && <div className="music-playlist-picker-loading">在一起听页面创建一张共同歌单吧</div>}
                            </> : !isNeteaseTrack ? <div className="music-playlist-picker-loading">本地歌曲可收藏到一起听歌单</div> : !isNeteaseConfigured() ? <div className="music-playlist-picker-loading">请先在设置中连接云音乐账号</div> : loadingPlaylists ? (
                                <div className="music-playlist-picker-loading">加载歌单...</div>
                            ) : playlists.length === 0 ? (
                                <div className="music-playlist-picker-loading">没有找到歌单</div>
                            ) : playlists.map(pl => (
                                <button key={pl.id} className="music-playlist-picker-item" onClick={() => handleAddToPlaylist(pl)}>
                                    <img src={pl.coverUrl} alt="" className="music-playlist-picker-cover" />
                                    <div className="music-playlist-picker-info">
                                        <div className="music-playlist-picker-name">{pl.name}</div>
                                        <div className="music-playlist-picker-count">{pl.trackCount}首</div>
                                    </div>
                                </button>
                            ))}
                        </div>
                    </div>
                </div>
            )}

            {/* ASMR：加入收藏夹 / 喜欢 */}
            {showCollectionPicker && (
                <AsmrCollectionPicker
                    tracks={player.currentTrack ? [player.currentTrack] : []}
                    onClose={() => { setShowCollectionPicker(false); refreshFavorites(); }}
                />
            )}

            {/* Comments overlay */}
            {showComments && neteaseId > 0 && (
                <MusicCommentsPage
                    songId={neteaseId}
                    title={track.title}
                    artist={track.artist}
                    coverUrl={track.coverUrl}
                    onClose={() => setShowComments(false)}
                />
            )}

            {/* Artist overlay */}
            {artistView && (
                <MusicArtistPage
                    artistId={artistView.id}
                    artistName={artistView.name}
                    onClose={() => setArtistView(null)}
                />
            )}

            {/* Add result toast */}
            {addResult && (
                <div className={`music-toast ${addResult.ok ? "music-toast-ok" : "music-toast-err"}`}>
                    {addResult.ok ? "✓ " : "✗ "}{addResult.message}
                </div>
            )}

        </div>
    );
}

/** 背景播放界面的推荐、标签与作品曲目：与默认播放界面同源，但点击后加入并播放背景列表 */
function AsmrBackgroundExtras({ track, activeTrackId }: { track: MusicTrack | null; activeTrackId?: string | null }) {
    const bg = useAsmrBackground();
    const main = useMusicPlayer();

    const [relatedWorks, setRelatedWorks] = useState<AsmrRelatedWork[]>([]);
    const [relatedAsmr18, setRelatedAsmr18] = useState<Asmr18Work[]>([]);
    const [blgoDetail, setBlgoDetail] = useState<BlgoDetail | null>(null);
    const [remoteTags, setRemoteTags] = useState<Asmr18Tag[]>([]);
    const [kikoeruVas, setKikoeruVas] = useState<string[]>([]);
    const [workTracks, setWorkTracks] = useState<AsmrTrack[]>([]);

    const trackId = track?.id ?? null;
    const workId = track?.workId ?? null;
    const workSection = track?.workSection;
    const isKikoeru = !!trackId && !trackId.startsWith("asmr18_") && !trackId.startsWith("blgo_");
    const asmr18Slug = trackId?.startsWith("asmr18_") ? trackId.slice("asmr18_".length) : null;
    const blgoSlug = trackId?.startsWith("blgo_") ? (track?.workSlug ?? blgoSlugOf(trackId)) : null;

    useEffect(() => {
        if (!workId) { setRelatedWorks([]); return; }
        let alive = true;
        listAsmrRelatedWorks(workId)
            .then(list => { if (alive) setRelatedWorks(list); })
            .catch(() => { if (alive) setRelatedWorks([]); });
        return () => { alive = false; };
    }, [workId]);

    useEffect(() => {
        if (!asmr18Slug) { setRemoteTags([]); setRelatedAsmr18([]); return; }
        let alive = true;
        getAsmr18WorkTags(asmr18Slug, workSection)
            .then(tags => { if (alive) setRemoteTags(tags); })
            .catch(() => { if (alive) setRemoteTags([]); });
        getAsmr18RelatedWorks(asmr18Slug, workSection)
            .then(list => { if (alive) setRelatedAsmr18(list); })
            .catch(() => { if (alive) setRelatedAsmr18([]); });
        return () => { alive = false; };
    }, [asmr18Slug, workSection]);

    useEffect(() => {
        if (!blgoSlug) { setBlgoDetail(null); return; }
        let alive = true;
        getBlgoDetail(blgoSlug, workSection)
            .then(detail => { if (alive) setBlgoDetail(detail); })
            .catch(() => { if (alive) setBlgoDetail(null); });
        return () => { alive = false; };
    }, [blgoSlug, workSection]);

    useEffect(() => {
        if (!workId || !isKikoeru) { setKikoeruVas([]); setWorkTracks([]); return; }
        let alive = true;
        getAsmrWorkVas(workId)
            .then(list => { if (alive) setKikoeruVas(list); })
            .catch(() => { if (alive) setKikoeruVas([]); });
        listAsmrTracks(workId)
            .then(result => { if (alive) setWorkTracks(result.tracks); })
            .catch(() => { if (alive) setWorkTracks([]); });
        return () => { alive = false; };
    }, [workId, isKikoeru]);

    const addAndPlay = useCallback((tracks: MusicTrack[], playId?: string) => {
        if (tracks.length === 0) return;
        bg.addTracks(tracks);
        const target = playId ? tracks.find(item => item.id === playId) : tracks[0];
        if (target) bg.playTrack(target);
    }, [bg]);

    const playWorkTrack = useCallback((item: AsmrTrack) => {
        if (!workId || !track) return;
        const queue: MusicTrack[] = workTracks.map(t => ({
            id: t.id,
            title: t.title.slice(0, 120),
            artist: track.artist || "ASMR.one",
            duration: t.duration ?? 0,
            coverUrl: asmrCoverUrl(workId, "main"),
            liked: false,
            addedAt: new Date().toISOString(),
            streamUrl: asmrMediaUrl(t.url),
            subtitleUrl: t.subtitleUrl,
            tags: track.tags,
            workId,
        }));
        addAndPlay(queue, item.id);
    }, [workId, track, workTracks, addAndPlay]);

    const playRelatedWork = useCallback(async (work: AsmrRelatedWork) => {
        const [brief, trackResult] = await Promise.all([getAsmrWorkBrief(work.id), listAsmrTracks(work.id)]);
        const queue: MusicTrack[] = trackResult.tracks.map(item => ({
            id: item.id,
            title: item.title.slice(0, 120),
            artist: brief?.artist || "ASMR.one",
            duration: item.duration ?? 0,
            coverUrl: asmrCoverUrl(work.id, "main"),
            liked: false,
            addedAt: new Date().toISOString(),
            streamUrl: asmrMediaUrl(item.url),
            subtitleUrl: item.subtitleUrl,
            tags: brief?.tags?.length ? brief.tags : undefined,
            workId: work.id,
        }));
        addAndPlay(queue);
    }, [addAndPlay]);

    const playAsmr18Work = useCallback((work: Asmr18Work) => {
        const detail = toAsmr18Detail(work);
        addAndPlay([{
            id: `asmr18_${work.slug}`,
            title: work.title.slice(0, 120),
            artist: asmr18SectionLabel(work.section),
            duration: 0,
            coverUrl: detail.coverUrl,
            liked: false,
            addedAt: new Date().toISOString(),
            streamUrl: detail.streamUrl,
            workSection: work.section,
        }]);
    }, [addAndPlay]);

    const playBlgoWork = useCallback(async (work: BlgoWork) => {
        const detail = await getBlgoDetail(work.slug, work.section);
        const code = detail.codes[0];
        if (!code) return;
        addAndPlay([{
            id: blgoTrackId(work.slug, code),
            title: work.title.slice(0, 120),
            artist: work.cvs?.length ? work.cvs.join(" / ") : blgoSectionLabel(work.section),
            duration: 0,
            coverUrl: work.coverUrl,
            liked: false,
            addedAt: new Date().toISOString(),
            streamUrl: blgoStreamUrl(work.slug, work.section, code),
            workSection: work.section,
            workSlug: work.slug,
        }]);
    }, [addAndPlay]);

    const relatedItems = [
        ...relatedWorks.map(work => ({
            key: `kikoeru-${work.id}`,
            title: work.title,
            coverUrl: work.coverUrl,
            play: () => { void playRelatedWork(work); },
        })),
        ...relatedAsmr18.map(work => ({
            key: `asmr18-${work.slug}`,
            title: work.title,
            coverUrl: work.coverUrl,
            play: () => playAsmr18Work(work),
        })),
        ...(blgoDetail?.related ?? []).map(work => ({
            key: `blgo-${work.slug}`,
            title: work.title,
            coverUrl: work.coverUrl,
            play: () => { void playBlgoWork(work); },
        })),
    ];

    const displayTags: { name: string; kind?: string; href?: string; source?: "asmr18" | "blgo" }[] = [
        ...kikoeruVas.map(name => ({ name, kind: "cv" as const })),
        ...(track?.tags?.length
            ? track.tags.map(name => ({ name }))
            : remoteTags.length > 0
                ? remoteTags.map(tag => ({ name: tag.name, kind: tag.kind, href: tag.href, source: "asmr18" as const }))
                : (blgoDetail?.tags ?? []).map(tag => ({ name: tag.name, kind: tag.kind, href: tag.href, source: "blgo" as const }))),
    ];

    return (
        <>
            {relatedItems.length > 0 && (
                <div className="mp-related" aria-label="推荐作品">
                    {relatedItems.map(item => (
                        <button
                            key={item.key}
                            type="button"
                            className="mp-related-item"
                            title={item.title}
                            aria-label={`将关联作品加入背景并播放 ${item.title}`}
                            onClick={item.play}
                        >
                            <img src={item.coverUrl} alt="" loading="lazy" />
                        </button>
                    ))}
                </div>
            )}
            {displayTags.length > 0 && (
                <div className="mp-tags" aria-label="曲目标签">
                    {displayTags.map(item => (
                        <button
                            key={`${item.source ?? "local"}-${item.kind ?? "tag"}-${item.name}`}
                            type="button"
                            className="mp-tag"
                            aria-label={item.href ? `按标签 ${item.name} 筛选列表` : `搜索标签 ${item.name}`}
                            onClick={() => {
                                main.closeFullPlayer();
                                if (item.source === "asmr18" && item.href) requestAsmr18Browse({ name: item.name, href: item.href });
                                else if (item.source === "blgo" && item.href) requestBlgoBrowse({ name: item.name, href: item.href });
                                else requestAsmrSearch(item.name);
                            }}
                        >
                            {item.kind === "cv"
                                ? `CV · ${item.name}`
                                : item.kind === "circle"
                                    ? `社团 · ${item.name}`
                                    : item.kind === "series" ? `系列 · ${item.name}` : item.name}
                        </button>
                    ))}
                </div>
            )}
            {isKikoeru && workTracks.length > 1 && (
                <div className="mp-work-tracks" aria-label="作品曲目">
                    {workTracks.map((item, index) => (
                        <button
                            key={item.id}
                            type="button"
                            className="mp-work-track"
                            {...(item.id === activeTrackId ? { "data-current": "" } : {})}
                            title={item.title}
                            onClick={() => playWorkTrack(item)}
                        >
                            <span className="mp-work-track-idx">{String(index + 1).padStart(2, "0")}</span>
                            <span className="mp-work-track-title">{item.title}</span>
                        </button>
                    ))}
                </div>
            )}
        </>
    );
}
