"use client";

// ASMR 应用「主页」：仿网易云音乐主页——顶部个人卡片，下面「歌单」列表里放「我喜欢的音乐」与收藏夹。
// 数据全部来自本地：「喜欢」取 music-favorites 的 asmr 通道，收藏夹存 lib/asmr-collections。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, Folder, FolderPlus, Heart, ListChecks, ListMusic, MoreVertical, Pause, Play, Plus, Trash2, User } from "lucide-react";
import {
    ASMR_COLLECTIONS_EVENT,
    createCollection,
    deleteCollection,
    loadCollections,
    moveTrackInCollection,
    removeTrackFromCollection,
    type AsmrCollection,
} from "@/lib/asmr-collections";
import { MUSIC_FAVORITES_EVENT, loadFavorites, moveFavorite, removeFavorite } from "@/lib/music-favorites";
import { useAsmrBackground } from "@/lib/asmr-background-context";
import type { MusicTrack } from "@/lib/music-storage";
import { AsmrCollectionPicker } from "./asmr-collection-picker";
import styles from "./asmr-home.module.css";

/** 正在查看的详情页：喜欢 / 背景音乐 / 某张收藏夹；null 表示主页概览 */
type HomeView = { kind: "favorites" } | { kind: "background" } | { kind: "collection"; id: string } | null;

export function AsmrHome({ onPlayTracks, onDetailChange, currentTrackId, isPlaying }: {
    /** 点某首：把整份列表并入播放队列并从该首开始播 */
    onPlayTracks: (tracks: MusicTrack[], index: number) => void;
    /** 进入/退出详情页：详情页有自己的标题栏，外层「主页」标题要隐藏 */
    onDetailChange: (open: boolean) => void;
    /** 当前播放曲目 id：用来高亮正在播的那一行 */
    currentTrackId?: string;
    isPlaying: boolean;
}) {
    const bg = useAsmrBackground();
    const [favorites, setFavorites] = useState<MusicTrack[]>(() => loadFavorites("asmr"));
    const [collections, setCollections] = useState<AsmrCollection[]>(() => loadCollections());
    const [view, setView] = useState<HomeView>(null);
    /** 新建收藏夹：展开输入框 */
    const [creating, setCreating] = useState(false);
    const [nameInput, setNameInput] = useState("");
    const [createError, setCreateError] = useState("");
    /** 展开「⋮」菜单的收藏夹 id */
    const [menuId, setMenuId] = useState<string | null>(null);
    /** 多选模式：底部出现「收藏到歌单 / 删除」批量操作 */
    const [selecting, setSelecting] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
    /** 多选后要收进歌单的曲目（弹窗开时非空） */
    const [pickerTracks, setPickerTracks] = useState<MusicTrack[] | null>(null);

    const refresh = useCallback(() => {
        setFavorites(loadFavorites("asmr"));
        setCollections(loadCollections());
    }, []);

    // 收藏夹变动（主页内新建/删除、播放页「加入收藏夹」）和喜欢变动都同步过来
    useEffect(() => {
        window.addEventListener(ASMR_COLLECTIONS_EVENT, refresh);
        window.addEventListener(MUSIC_FAVORITES_EVENT, refresh);
        return () => {
            window.removeEventListener(ASMR_COLLECTIONS_EVENT, refresh);
            window.removeEventListener(MUSIC_FAVORITES_EVENT, refresh);
        };
    }, [refresh]);

    const openedCollection = useMemo(
        () => (view?.kind === "collection" ? collections.find(item => item.id === view.id) ?? null : null),
        [collections, view],
    );

    // 详情页有自己的标题栏：通知外层隐藏「主页」标题（卸载时恢复）
    useEffect(() => {
        onDetailChange(view !== null);
        return () => onDetailChange(false);
    }, [view, onDetailChange]);

    // 换一个歌单/退回主页时，退出多选，避免选中状态串到下个列表
    useEffect(() => {
        setSelecting(false);
        setSelectedIds(new Set());
        setPickerTracks(null);
    }, [view]);

    const handleCreate = () => {
        const created = createCollection(nameInput);
        if (!created) {
            setCreateError(nameInput.trim() ? "收藏夹名重复了" : "先给收藏夹起个名字");
            return;
        }
        setNameInput("");
        setCreateError("");
        setCreating(false);
        refresh();
        // 建完直接进到新收藏夹，方便往里加曲目
        setView({ kind: "collection", id: created.id });
    };

    // ── 歌单内长按拖动排序 ──
    /** 长按多久进入拖动（ms）：太短会和滚动/点击打架 */
    const LONG_PRESS_MS = 360;

    const trackListRef = useRef<HTMLDivElement | null>(null);
    /** 正在拖动的那一行（index = 原下标，dy = 相对原位的位移） */
    const [dragView, setDragView] = useState<{ index: number; dy: number } | null>(null);
    const dragRef = useRef<{
        pointerId: number;
        index: number;
        startY: number;
        dy: number;
        timer: number | null;
        active: boolean;
    } | null>(null);
    /** 拖动刚结束时吞掉紧随其后的点击，避免顺手把这首播了 */
    const justDraggedRef = useRef(false);
    const stopScrollRef = useRef<((event: TouchEvent) => void) | null>(null);

    /** 松手时按指针落点找目标行：越过某行中线就插到它那一格 */
    const resolveDropIndex = (clientY: number): number | null => {
        const rows = Array.from(trackListRef.current?.querySelectorAll<HTMLElement>(`.${styles.trackRow}`) ?? []);
        if (rows.length === 0) return null;
        for (let index = 0; index < rows.length; index += 1) {
            const rect = rows[index].getBoundingClientRect();
            if (clientY < rect.top + rect.height / 2) return index;
        }
        return rows.length - 1;
    };

    const endDrag = (commit: boolean, clientY?: number) => {
        const state = dragRef.current;
        if (!state) return;
        if (state.timer) window.clearTimeout(state.timer);
        dragRef.current = null;
        if (stopScrollRef.current) {
            window.removeEventListener("touchmove", stopScrollRef.current);
            stopScrollRef.current = null;
        }
        setDragView(null);
        if (!state.active) return;
        justDraggedRef.current = true;
        window.setTimeout(() => { justDraggedRef.current = false; }, 320);
        if (!commit || clientY === undefined) return;
        const to = resolveDropIndex(clientY);
        if (to === null || to === state.index) return;
        if (view?.kind === "collection") moveTrackInCollection(view.id, state.index, to);
        else if (view?.kind === "favorites") moveFavorite(state.index, to, "asmr");
        else if (view?.kind === "background") {
            const next = [...bg.queue];
            const [moved] = next.splice(state.index, 1);
            next.splice(to, 0, moved);
            bg.setQueue(next);
        }
        refresh();
    };

    const handleRowPointerDown = (event: React.PointerEvent<HTMLDivElement>, index: number) => {
        if (selecting) return;
        if (event.pointerType === "mouse" && event.button !== 0) return;
        // 行尾的移除按钮自己有点击语义，别把它的按下算成拖动手势
        if ((event.target as HTMLElement).closest("button")) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const timer = window.setTimeout(() => {
            const state = dragRef.current;
            if (!state) return;
            state.active = true;
            setDragView({ index, dy: 0 });
            // 手指继续移动时浏览器会抢着滚列表，这里把 touchmove 拦下来
            const stop = (e: TouchEvent) => { if (e.cancelable) e.preventDefault(); };
            stopScrollRef.current = stop;
            window.addEventListener("touchmove", stop, { passive: false });
        }, LONG_PRESS_MS);
        dragRef.current = { pointerId: event.pointerId, index, startY: event.clientY, dy: 0, timer, active: false };
    };

    const handleRowPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const state = dragRef.current;
        if (!state || state.pointerId !== event.pointerId) return;
        const dy = event.clientY - state.startY;
        if (!state.active) {
            // 还没到长按时长就滑走了：当成滑动列表，放弃这次长按
            if (Math.abs(dy) > 8) {
                if (state.timer) window.clearTimeout(state.timer);
                dragRef.current = null;
            }
            return;
        }
        state.dy = dy;
        setDragView({ index: state.index, dy });
    };

    const handleRowPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
        const state = dragRef.current;
        if (!state || state.pointerId !== event.pointerId) return;
        if (state.active) endDrag(true, event.clientY);
        else {
            if (state.timer) window.clearTimeout(state.timer);
            dragRef.current = null;
        }
    };

    // 卸载时清掉可能残留的定时器与监听
    useEffect(() => () => {
        const state = dragRef.current;
        if (state?.timer) window.clearTimeout(state.timer);
        if (stopScrollRef.current) window.removeEventListener("touchmove", stopScrollRef.current);
    }, []);

    // ── 详情页：喜欢 / 背景音乐 / 单张收藏夹（仿网易云歌单页：大封面 + 操作按钮 + 曲目面板） ──
    if (view) {
        const isFavorites = view.kind === "favorites";
        const isBackground = view.kind === "background";
        const list = isBackground ? bg.queue : isFavorites ? favorites : openedCollection?.tracks ?? [];
        const title = isBackground ? "背景音乐" : isFavorites ? "我喜欢的音乐" : openedCollection?.name ?? "收藏夹";
        const detailCurrentId = isBackground ? bg.currentTrack?.id : currentTrackId;
        const detailPlaying = isBackground ? bg.isPlaying : isPlaying;
        const cover = list[0]?.coverUrl;
        return (
            <div className={`${styles.page} ${styles.pageDetail}`}>
                <div className={styles.detailBar}>
                    <button type="button" className={styles.backButton} onClick={() => setView(null)} aria-label="返回主页">
                        <ChevronLeft size={22} strokeWidth={1.6} />
                    </button>
                </div>

                <div className={styles.hero}>
                    <div className={styles.heroCover}>
                        {cover
                            ? <img src={cover} alt="" />
                            : isFavorites
                                ? <Heart size={26} strokeWidth={1.6} fill="currentColor" />
                                : isBackground
                                    ? <ListMusic size={26} strokeWidth={1.6} />
                                    : <Folder size={26} strokeWidth={1.6} />}
                        {isFavorites && <span className={styles.heroCoverBadge}><Heart size={13} strokeWidth={2} fill="currentColor" /></span>}
                        {isBackground && <span className={styles.heroCoverBadge}><ListMusic size={13} strokeWidth={2} /></span>}
                    </div>
                    <div className={styles.heroInfo}>
                        <div className={styles.heroTitle}>{title}</div>
                        <div className={styles.heroMeta}>
                            <span className={styles.heroOwner}><User size={11} strokeWidth={2} />我</span>
                            <span>·</span>
                            <span>{list.length} 首</span>
                        </div>
                    </div>
                </div>

                <div className={styles.pills}>
                    <button
                        type="button"
                        className={styles.pill}
                        disabled={list.length === 0}
                        onClick={() => {
                            if (isBackground) { if (list[0]) bg.playTrack(list[0]); return; }
                            onPlayTracks(list, 0);
                        }}
                    >
                        <Play size={13} strokeWidth={2} fill="currentColor" />
                        播放全部
                    </button>
                    <button
                        type="button"
                        className={styles.selectToggle}
                        {...(selecting ? { "data-active": "" } : {})}
                        disabled={list.length === 0}
                        aria-label={selecting ? "退出多选" : "多选"}
                        onClick={() => {
                            setSelecting(value => !value);
                            setSelectedIds(new Set());
                        }}
                    >
                        <ListChecks size={19} strokeWidth={1.7} />
                    </button>
                </div>

                <div className={styles.trackPanel}>
                    {/* 多选工具栏：全选 / 完成（参考网易云的多选面板） */}
                    {selecting && list.length > 0 && (
                        <div className={styles.selectBar}>
                            <button
                                type="button"
                                className={styles.selectAll}
                                onClick={() => setSelectedIds(
                                    selectedIds.size === list.length ? new Set() : new Set(list.map(track => track.id)),
                                )}
                            >
                                <span
                                    className={styles.checkCircle}
                                    {...(selectedIds.size === list.length ? { "data-on": "" } : {})}
                                >
                                    {selectedIds.size === list.length && <Check size={12} strokeWidth={2.6} />}
                                </span>
                                全选
                            </button>
                            <button
                                type="button"
                                className={styles.selectDone}
                                onClick={() => { setSelecting(false); setSelectedIds(new Set()); }}
                            >
                                完成
                            </button>
                        </div>
                    )}

                    {list.length === 0 ? (
                        <div className={styles.emptyList}>
                            {isBackground
                                ? "背景音乐还是空的：在播放列表点 ⊕ 把作品加入背景"
                                : isFavorites
                                    ? "还没有喜欢的作品，播放时点播放页的心形就会出现在这里"
                                    : "收藏夹还是空的：在播放页把作品加进这张收藏夹"}
                        </div>
                    ) : (
                        <div className={styles.trackList} ref={trackListRef}>
                            {list.map((track, index) => {
                                const isCurrent = track.id === detailCurrentId;
                                const checked = selectedIds.has(track.id);
                                const dragging = dragView?.index === index;
                                return (
                                    <div
                                        key={track.id}
                                        className={styles.trackRow}
                                        role="button"
                                        tabIndex={0}
                                        {...(isCurrent ? { "data-current": "" } : {})}
                                        {...(dragging ? { "data-dragging": "" } : {})}
                                        style={dragging ? { transform: `translateY(${dragView?.dy ?? 0}px)` } : undefined}
                                        onPointerDown={event => handleRowPointerDown(event, index)}
                                        onPointerMove={handleRowPointerMove}
                                        onPointerUp={handleRowPointerUp}
                                        onPointerCancel={() => endDrag(false)}
                                        onClick={() => {
                                            if (justDraggedRef.current) return;
                                            if (!selecting) {
                                                if (isBackground) bg.playTrack(track);
                                                else onPlayTracks(list, index);
                                                return;
                                            }
                                            setSelectedIds(prev => {
                                                const next = new Set(prev);
                                                if (next.has(track.id)) next.delete(track.id);
                                                else next.add(track.id);
                                                return next;
                                            });
                                        }}
                                        onKeyDown={event => {
                                            if (event.key === "Enter" || event.key === " ") {
                                                event.preventDefault();
                                                if (!selecting) {
                                                    if (isBackground) bg.playTrack(track);
                                                    else onPlayTracks(list, index);
                                                }
                                            }
                                        }}
                                    >
                                        {selecting ? (
                                            <span className={styles.checkCircle} {...(checked ? { "data-on": "" } : {})}>
                                                {checked && <Check size={12} strokeWidth={2.6} />}
                                            </span>
                                        ) : (
                                            /* 序号：多选时让位给勾选圈 */
                                            <span className={styles.trackIndex}>{index + 1}</span>
                                        )}
                                        <div className={styles.trackCover}>
                                            {track.coverUrl
                                                ? <img src={track.coverUrl} alt="" loading="lazy" />
                                                : <span>{track.title.slice(0, 1)}</span>}
                                        </div>
                                        <div className={styles.trackInfo}>
                                            <div className={styles.trackTitle}>{track.title}</div>
                                            <div className={styles.trackArtist}>{track.artist || "未知"}</div>
                                        </div>
                                        {!selecting && isCurrent && detailPlaying && <Pause size={13} strokeWidth={1.8} />}
                                        {!selecting && (
                                            <button
                                                type="button"
                                                className={styles.trackRemove}
                                                aria-label={isBackground ? "从背景音乐移除" : isFavorites ? "取消喜欢" : "从收藏夹移除"}
                                                onClick={event => {
                                                    event.stopPropagation();
                                                    if (isBackground) bg.removeFromQueue(track.id);
                                                    else if (isFavorites) removeFavorite(track.id, "asmr");
                                                    else if (openedCollection) removeTrackFromCollection(openedCollection.id, track.id);
                                                    refresh();
                                                }}
                                            >
                                                {isFavorites ? <Heart size={14} strokeWidth={1.7} fill="currentColor" /> : <Trash2 size={14} strokeWidth={1.7} />}
                                            </button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* 多选后的批量操作：收藏到歌单 / 删除 */}
                {selecting && (
                    <div className={styles.actionBar}>
                        <button
                            type="button"
                            className={styles.actionItem}
                            disabled={selectedIds.size === 0}
                            onClick={() => setPickerTracks(list.filter(track => selectedIds.has(track.id)))}
                        >
                            <FolderPlus size={19} strokeWidth={1.7} />
                            <span>收藏到歌单</span>
                        </button>
                        <button
                            type="button"
                            className={styles.actionItem}
                            disabled={selectedIds.size === 0}
                            onClick={() => {
                                selectedIds.forEach(id => {
                                    if (isBackground) bg.removeFromQueue(id);
                                    else if (isFavorites) removeFavorite(id, "asmr");
                                    else if (openedCollection) removeTrackFromCollection(openedCollection.id, id);
                                });
                                setSelectedIds(new Set());
                                setSelecting(false);
                                refresh();
                            }}
                        >
                            <Trash2 size={19} strokeWidth={1.7} />
                            <span>删除</span>
                        </button>
                    </div>
                )}

                {pickerTracks && (
                    <AsmrCollectionPicker
                        tracks={pickerTracks}
                        onClose={() => { setPickerTracks(null); refresh(); }}
                    />
                )}
            </div>
        );
    }

    // ── 概览页：个人卡片 + 歌单列表（喜欢 / 收藏夹） ──
    return (
        <div className={styles.page}>
            <section className={styles.profile}>
                <div className={styles.avatar}><User size={22} strokeWidth={1.7} /></div>
                <div className={styles.profileInfo}>
                    <div className={styles.nickname}>我</div>
                </div>
            </section>

            <div className={styles.listHead}>
                <span className={styles.listHeading}>歌单</span>
                <button
                    type="button"
                    className={styles.createToggle}
                    onClick={() => { setCreating(true); setCreateError(""); }}
                >
                    创建<sup className={styles.createCount}>{collections.length}</sup>
                </button>
            </div>

            {/* 新建收藏夹：悬浮弹框 */}
            {creating && (
                <div className={styles.createOverlay} onClick={() => { setCreating(false); setCreateError(""); setNameInput(""); }}>
                    <div className={styles.createModal} onClick={event => event.stopPropagation()}>
                        <div className={styles.createModalTitle}>新建收藏夹</div>
                        <input
                            className={styles.createInput}
                            value={nameInput}
                            maxLength={20}
                            autoFocus
                            placeholder="收藏夹名称"
                            onChange={event => { setNameInput(event.target.value); setCreateError(""); }}
                            onKeyDown={event => {
                                if (event.key === "Enter") handleCreate();
                                if (event.key === "Escape") { setCreating(false); setNameInput(""); }
                            }}
                        />
                        {createError && <div className={styles.createError}>{createError}</div>}
                        <div className={styles.createActions}>
                            <button
                                type="button"
                                className={styles.createCancel}
                                onClick={() => { setCreating(false); setCreateError(""); setNameInput(""); }}
                            >
                                取消
                            </button>
                            <button type="button" className={styles.createConfirm} onClick={handleCreate}>创建</button>
                        </div>
                    </div>
                </div>
            )}

            <div className={styles.rows}>
                {/* 我喜欢的音乐：与收藏夹同一套列表样式，封面角上叠一个心形 */}
                <div
                    className={styles.row}
                    role="button"
                    tabIndex={0}
                    onClick={() => setView({ kind: "favorites" })}
                    onKeyDown={event => {
                        if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setView({ kind: "favorites" });
                        }
                    }}
                >
                    <div className={styles.rowCover}>
                        {favorites[0]?.coverUrl
                            ? <img src={favorites[0].coverUrl} alt="" loading="lazy" />
                            : <Heart size={18} strokeWidth={1.7} fill="currentColor" />}
                        <span className={styles.rowCoverBadge}><Heart size={13} strokeWidth={2} fill="currentColor" /></span>
                    </div>
                        <div className={styles.rowInfo}>
                            <div className={styles.rowTitle}>我喜欢的音乐</div>
                            <div className={styles.rowMeta}>{favorites.length} 首</div>
                        </div>
                    </div>

                {/* 背景音乐：与背景播放层同一份列表 */}
                <div
                    className={styles.row}
                    role="button"
                    tabIndex={0}
                    onClick={() => setView({ kind: "background" })}
                    onKeyDown={event => {
                        if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setView({ kind: "background" });
                        }
                    }}
                >
                    <div className={styles.rowCover}>
                        {bg.queue[0]?.coverUrl
                            ? <img src={bg.queue[0].coverUrl} alt="" loading="lazy" />
                            : <ListMusic size={18} strokeWidth={1.7} />}
                        <span className={styles.rowCoverBadge}><ListMusic size={13} strokeWidth={2} /></span>
                    </div>
                    <div className={styles.rowInfo}>
                        <div className={styles.rowTitle}>背景音乐</div>
                        <div className={styles.rowMeta}>{bg.queue.length} 首</div>
                    </div>
                </div>

                {collections.map(item => (
                    <div
                        key={item.id}
                        className={styles.row}
                        role="button"
                        tabIndex={0}
                        onClick={() => setView({ kind: "collection", id: item.id })}
                        onKeyDown={event => {
                            if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                setView({ kind: "collection", id: item.id });
                            }
                        }}
                    >
                        <div className={styles.rowCover}>
                            {item.tracks[0]?.coverUrl
                                ? <img src={item.tracks[0].coverUrl} alt="" loading="lazy" />
                                : <Folder size={18} strokeWidth={1.7} />}
                        </div>
                        <div className={styles.rowInfo}>
                            <div className={styles.rowTitle}>{item.name}</div>
                            <div className={styles.rowMeta}>收藏夹 · {item.tracks.length} 首</div>
                        </div>
                        <button
                            type="button"
                            className={styles.rowMore}
                            aria-label="更多操作"
                            onClick={event => { event.stopPropagation(); setMenuId(item.id); }}
                        >
                            <MoreVertical size={17} strokeWidth={1.8} />
                        </button>
                    </div>
                ))}

            </div>

            {/* 收藏夹「⋮」菜单：目前只有删除 */}
            {menuId && (
                <div className={styles.menuOverlay} onClick={() => setMenuId(null)}>
                    <div className={styles.menu} onClick={event => event.stopPropagation()}>
                        <button
                            type="button"
                            className={styles.menuItem}
                            onClick={() => {
                                deleteCollection(menuId);
                                setMenuId(null);
                                refresh();
                            }}
                        >
                            <Trash2 size={15} strokeWidth={1.7} />
                            删除收藏夹
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
