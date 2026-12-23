"use client";

// 独立的「ASMR」应用：把音乐 APP 里的 ASMR / 乙女 两个音源页搬出来单独成应用。
// 外壳复用音乐 APP 的样式与主题变量；播放仍走全局播放器，队列与音乐 APP 共用。

import { useEffect, useState } from "react";
import { ChevronLeft, Mic2 } from "lucide-react";
import { useMusicControls } from "@/lib/music-context";
import { appBgStyle, loadMusicBg } from "@/lib/music-bg";
import { MUSIC_THEME_EVENT, loadMusicThemeMode, resolveMusicTheme, type ResolvedMusicTheme } from "@/lib/music-theme";
import type { MusicTrack } from "@/lib/music-storage";
import { AsmrHome } from "@/components/asmr/asmr-home";
import { AsmrPage } from "@/components/music/asmr-page";
import { Asmr18Page } from "@/components/music/asmr18-page";
import { BlgoPage } from "@/components/music/blgo-page";
import { BLGO_BROWSE_EVENT, consumeBlgoBrowseRequest, type BlgoBrowseRequest } from "@/lib/blgo-navigation";
import { ASMR18_BROWSE_EVENT, ASMR_SEARCH_EVENT, consumeAsmr18BrowseRequest, consumeAsmrSearchRequest, type Asmr18BrowseRequest, type AsmrSearchRequest } from "@/lib/asmr-navigation";
import musicStyles from "@/components/music/music-private.module.css";
import styles from "./asmr-app.module.css";

type AsmrTab = "home" | "asmr" | "otome" | "blgo";

export function AsmrApp({ onClose }: { onClose: () => void }) {
    const player = useMusicControls();
    // 进入 ASMR APP：把全局播放器切到「asmr」通道，队列/当前曲目/进度/收藏夹与音乐 APP 分开
    const activateScope = player.activateScope;
    useEffect(() => {
        activateScope("asmr");
    }, [activateScope]);
    /** 从播放页点乙女作品标签跳过来时，待执行的标签筛选 */
    const [browseRequest, setBrowseRequest] = useState<Asmr18BrowseRequest | null>(() => consumeAsmr18BrowseRequest());
    /** 从播放页点 BLGO 作品标签跳过来时，待执行的标签筛选 */
    const [blgoBrowseRequest, setBlgoBrowseRequest] = useState<BlgoBrowseRequest | null>(() => consumeBlgoBrowseRequest());
    const [tab, setTab] = useState<AsmrTab>(() => (blgoBrowseRequest ? "blgo" : browseRequest ? "otome" : "asmr"));
    /** 主页是否进到了喜欢/收藏夹的详情页：详情页自带标题栏，外层不显示「主页」标题 */
    const [homeDetail, setHomeDetail] = useState(false);
    // 切到别的音源时重置，避免详情状态残留把标题栏藏住
    useEffect(() => {
        if (tab !== "home") setHomeDetail(false);
    }, [tab]);
    /** 从播放页点标签跳过来时，待执行的标签搜索 */
    const [searchRequest, setSearchRequest] = useState<AsmrSearchRequest | null>(() => consumeAsmrSearchRequest());

    // 已挂载时收到乙女标签筛选请求：切到乙女页并按标签筛列表
    useEffect(() => {
        const onBrowse = () => {
            const request = consumeAsmr18BrowseRequest();
            if (!request) return;
            setTab("otome");
            setBrowseRequest(request);
        };
        window.addEventListener(ASMR18_BROWSE_EVENT, onBrowse);
        return () => window.removeEventListener(ASMR18_BROWSE_EVENT, onBrowse);
    }, []);

    // 已挂载时收到 BLGO 标签筛选请求：切到 Blgo 页并按标签筛列表
    useEffect(() => {
        const onBrowse = () => {
            const request = consumeBlgoBrowseRequest();
            if (!request) return;
            setTab("blgo");
            setBlgoBrowseRequest(request);
        };
        window.addEventListener(BLGO_BROWSE_EVENT, onBrowse);
        return () => window.removeEventListener(BLGO_BROWSE_EVENT, onBrowse);
    }, []);

    // 已挂载时收到标签搜索请求：切到 Kikoeru 页并按标签搜索
    useEffect(() => {
        const onSearch = () => {
            const request = consumeAsmrSearchRequest();
            if (!request) return;
            setTab("asmr");
            setSearchRequest(request);
        };
        window.addEventListener(ASMR_SEARCH_EVENT, onSearch);
        return () => window.removeEventListener(ASMR_SEARCH_EVENT, onSearch);
    }, []);
    const [bgCfg] = useState(() => loadMusicBg());
    const [resolvedTheme, setResolvedTheme] = useState<ResolvedMusicTheme>(() => resolveMusicTheme(loadMusicThemeMode()));

    // 跟随音乐 APP 里切换的浅色/深色设置
    useEffect(() => {
        const sync = () => setResolvedTheme(resolveMusicTheme(loadMusicThemeMode()));
        window.addEventListener(MUSIC_THEME_EVENT, sync);
        return () => window.removeEventListener(MUSIC_THEME_EVENT, sync);
    }, []);

    /** 点歌：并入播放列表（去重、不替换已有曲目），随后播放点中的那首 */
    const appendTracksToQueue = (tracks: MusicTrack[]) => {
        const incoming = new Map(tracks.map(track => [track.id, track] as const));
        const existingIds = new Set(player.queue.map(track => track.id));
        const missing = tracks.filter(track => !existingIds.has(track.id));
        // 已在列表里的曲目换成新数据（补上标签等元信息），顺序不变
        const merged = player.queue.map(track => incoming.get(track.id) ?? track);
        const changed = missing.length > 0 || merged.some((track, index) => track !== player.queue[index]);
        if (changed) player.setQueue([...merged, ...missing]);
    };

    // 小窗常驻：有当前曲目就显示它，没有则用播放列表第一首兜底
    const nowBarTrack = player.currentTrack ?? player.queue[0] ?? null;

    return (
        <div
            className={`music-app ${musicStyles.app}`}
            data-theme={resolvedTheme}
            data-music-theme={resolvedTheme}
            style={appBgStyle(bgCfg, resolvedTheme)}
        >
            {!(tab === "home" && homeDetail) && (
                <div className="music-header">
                    <div className="music-header-left">
                        <button className="music-header-action" onClick={onClose} title="返回" aria-label="返回">
                            <ChevronLeft size={24} strokeWidth={1.5} />
                        </button>
                    </div>
                    <div className="music-header-title">{tab === "home" ? "Home" : tab === "asmr" ? "Kikoeru" : tab === "otome" ? "Fans" : "Blgo"}</div>
                    <div className="music-header-right" />
                </div>
            )}

            {tab === "home" ? (
                <AsmrHome
                    currentTrackId={player.currentTrack?.id}
                    isPlaying={player.isPlaying}
                    onDetailChange={setHomeDetail}
                    onPlayTracks={(tracks, index) => {
                        const track = tracks[index];
                        if (!track) return;
                        appendTracksToQueue(tracks);
                        // 点的就是当前这首：直接从开头重播，不重复拉流
                        if (player.currentTrack?.id === track.id) {
                            player.seek(0);
                            player.resume();
                            return;
                        }
                        player.playTrack(track);
                    }}
                />
            ) : tab === "asmr" ? (
                <AsmrPage
                    searchRequest={searchRequest}
                    onPlayWork={(queue, index) => {
                        if (queue.length === 0) return;
                        appendTracksToQueue(queue);
                        // 必须走 playTrack：loadAndPlay 里才会顺带取 .vtt 字幕转成歌词
                        player.playTrack(queue[index]);
                    }}
                />
            ) : tab === "otome" ? (
                <Asmr18Page
                    browseRequest={browseRequest}
                    onPlayWork={(queue, index) => {
                        if (queue.length === 0) return;
                        const track = queue[index];
                        appendTracksToQueue(queue);
                        // 一部作品只有一条音频：已在播时再点，直接从开头重播，不重复拉流
                        if (player.currentTrack?.id === track.id) {
                            player.seek(0);
                            player.resume();
                            return;
                        }
                        player.playTrack(track);
                    }}
                />
            ) : (
                <BlgoPage
                    browseRequest={blgoBrowseRequest}
                    onPlayWork={(queue, index) => {
                        if (queue.length === 0) return;
                        const track = queue[index];
                        appendTracksToQueue(queue);
                        // 同一部作品再点：直接从头重播，不重复拉流
                        if (player.currentTrack?.id === track.id) {
                            player.seek(0);
                            player.resume();
                            return;
                        }
                        player.playTrack(track);
                    }}
                />
            )}

            {/* 底部：迷你播放条 + 悬浮 dock（播放条常驻，队列空时显示占位） */}
            <div className={styles.bottomDock}>
                <div
                    className={styles.nowBar}
                    {...(nowBarTrack ? {} : { "data-empty": "" })}
                    onClick={() => {
                        if (!nowBarTrack) return;
                        // 没在播时点整条：从这首开始播；正在播时点整条：打开全屏播放页
                        if (player.currentTrack) player.openFullPlayer();
                        else player.playTrack(nowBarTrack);
                    }}
                >
                    <div className={styles.nowCover} {...(player.isPlaying ? { "data-playing": "" } : {})}>
                        {nowBarTrack?.coverUrl ? (
                            <img src={nowBarTrack.coverUrl} alt="" />
                        ) : (
                            <Mic2 size={18} strokeWidth={1.6} />
                        )}
                    </div>
                    <div className={styles.nowInfo}>
                        <div className={styles.nowTitle}>{nowBarTrack?.title ?? "还没有播放内容"}</div>
                        <div className={styles.nowArtist}>{nowBarTrack?.artist ?? "在下面的列表里选一部作品"}</div>
                    </div>
                    <div className={styles.nowControls}>
                        <button type="button" onClick={event => { event.stopPropagation(); player.prev(); }} aria-label="上一首">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" /></svg>
                        </button>
                        <button
                            type="button"
                            onClick={event => {
                                event.stopPropagation();
                                if (!nowBarTrack) return;
                                if (player.currentTrack) player.togglePlay();
                                else player.playTrack(nowBarTrack);
                            }}
                            aria-label={player.isPlaying ? "暂停" : "播放"}
                        >
                            {player.isPlaying ? (
                                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M6 4h4v16H6zm8 0h4v16h-4z" /></svg>
                            ) : (
                                <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
                            )}
                        </button>
                        <button type="button" onClick={event => { event.stopPropagation(); player.next(); }} aria-label="下一首">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zm8.5 0h2V6h-2v12z" /></svg>
                        </button>
                    </div>
                </div>

                {/* 悬浮 dock：主页 + 三个音源切换（进到歌单详情页时收起） */}
                {!(tab === "home" && homeDetail) && (
                <nav className={styles.dock} aria-label="音源切换">
                    <button
                        type="button"
                        className={styles.dockItem}
                        aria-current={tab === "asmr" ? "page" : undefined}
                        {...(tab === "asmr" ? { "data-active": "" } : {})}
                        onClick={() => setTab("asmr")}
                    >
                        <span>Kikoeru</span>
                    </button>
                    <button
                        type="button"
                        className={styles.dockItem}
                        aria-current={tab === "otome" ? "page" : undefined}
                        {...(tab === "otome" ? { "data-active": "" } : {})}
                        onClick={() => setTab("otome")}
                    >
                        <span>Fans</span>
                    </button>
                    <button
                        type="button"
                        className={styles.dockItem}
                        aria-current={tab === "blgo" ? "page" : undefined}
                        {...(tab === "blgo" ? { "data-active": "" } : {})}
                        onClick={() => setTab("blgo")}
                    >
                        <span>Blgo</span>
                    </button>
                    <button
                        type="button"
                        className={styles.dockItem}
                        aria-current={tab === "home" ? "page" : undefined}
                        {...(tab === "home" ? { "data-active": "" } : {})}
                        onClick={() => setTab("home")}
                    >
                        <span>Home</span>
                    </button>
                </nav>
                )}
            </div>
        </div>
    );
}
