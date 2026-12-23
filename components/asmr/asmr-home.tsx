"use client";

// ASMR 应用「主页」：仿网易云音乐主页——顶部个人卡片，下面「歌单」列表里放「我喜欢的音乐」与收藏夹。
// 数据全部来自本地：「喜欢」取 music-favorites 的 asmr 通道，收藏夹存 lib/asmr-collections。

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronLeft, Folder, FolderPlus, Heart, ListChecks, MoreVertical, Pause, Play, Plus, Trash2, User } from "lucide-react";
import {
    ASMR_COLLECTIONS_EVENT,
    createCollection,
    deleteCollection,
    loadCollections,
    removeTrackFromCollection,
    type AsmrCollection,
} from "@/lib/asmr-collections";
import { MUSIC_FAVORITES_EVENT, loadFavorites, removeFavorite } from "@/lib/music-favorites";
import type { MusicTrack } from "@/lib/music-storage";
import { AsmrCollectionPicker } from "./asmr-collection-picker";
import styles from "./asmr-home.module.css";

/** 正在查看的详情页：喜欢 / 某张收藏夹；null 表示主页概览 */
type HomeView = { kind: "favorites" } | { kind: "collection"; id: string } | null;

export function AsmrHome({ onPlayTracks, onDetailChange, currentTrackId, isPlaying }: {
    /** 点某首：把整份列表并入播放队列并从该首开始播 */
    onPlayTracks: (tracks: MusicTrack[], index: number) => void;
    /** 进入/退出详情页：详情页有自己的标题栏，外层「主页」标题要隐藏 */
    onDetailChange: (open: boolean) => void;
    /** 当前播放曲目 id：用来高亮正在播的那一行 */
    currentTrackId?: string;
    isPlaying: boolean;
}) {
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

    // ── 详情页：喜欢 / 单张收藏夹（仿网易云歌单页：大封面 + 操作按钮 + 曲目面板） ──
    if (view) {
        const isFavorites = view.kind === "favorites";
        const list = isFavorites ? favorites : openedCollection?.tracks ?? [];
        const title = isFavorites ? "我喜欢的音乐" : openedCollection?.name ?? "收藏夹";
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
                                : <Folder size={26} strokeWidth={1.6} />}
                        {isFavorites && <span className={styles.heroCoverBadge}><Heart size={13} strokeWidth={2} fill="currentColor" /></span>}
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
                        onClick={() => onPlayTracks(list, 0)}
                    >
                        <Play size={13} strokeWidth={2} fill="currentColor" />
                        播放全部
                    </button>
                    {!isFavorites && openedCollection && (
                        <button
                            type="button"
                            className={styles.pill}
                            onClick={() => {
                                deleteCollection(openedCollection.id);
                                setView(null);
                                refresh();
                            }}
                        >
                            <Trash2 size={13} strokeWidth={2} />
                            删除歌单
                        </button>
                    )}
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
                            {isFavorites ? "还没有喜欢的作品，播放时点播放页的心形就会出现在这里" : "收藏夹还是空的：在播放页把作品加进这张收藏夹"}
                        </div>
                    ) : (
                        <div className={styles.trackList}>
                            {list.map((track, index) => {
                                const isCurrent = track.id === currentTrackId;
                                const checked = selectedIds.has(track.id);
                                return (
                                    <div
                                        key={track.id}
                                        className={styles.trackRow}
                                        role="button"
                                        tabIndex={0}
                                        {...(isCurrent ? { "data-current": "" } : {})}
                                        onClick={() => {
                                            if (!selecting) { onPlayTracks(list, index); return; }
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
                                                if (!selecting) onPlayTracks(list, index);
                                            }
                                        }}
                                    >
                                        {selecting && (
                                            <span className={styles.checkCircle} {...(checked ? { "data-on": "" } : {})}>
                                                {checked && <Check size={12} strokeWidth={2.6} />}
                                            </span>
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
                                        {!selecting && isCurrent && isPlaying && <Pause size={13} strokeWidth={1.8} />}
                                        {!selecting && (
                                            <button
                                                type="button"
                                                className={styles.trackRemove}
                                                aria-label={isFavorites ? "取消喜欢" : "从收藏夹移除"}
                                                onClick={event => {
                                                    event.stopPropagation();
                                                    if (isFavorites) removeFavorite(track.id, "asmr");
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
                                    if (isFavorites) removeFavorite(id, "asmr");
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
