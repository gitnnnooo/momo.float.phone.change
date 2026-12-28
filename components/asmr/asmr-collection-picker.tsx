"use client";

// 「收藏到歌单」弹窗：播放页点收藏符号打开，把当前曲目收进「我喜欢的音乐」或某个收藏夹，也可现场新建。
// 布局参考网易云的收藏弹窗：新建歌单 / 我喜欢的音乐 / 已有歌单，一行一个。

import { useEffect, useState } from "react";
import { Folder, Heart, ListMusic, Plus, X } from "lucide-react";
import { useAsmrBackground } from "@/lib/asmr-background-context";
import {
    ASMR_COLLECTIONS_EVENT,
    addTracksToCollection,
    createCollection,
    loadCollections,
    type AsmrCollection,
} from "@/lib/asmr-collections";
import { MUSIC_FAVORITES_EVENT, loadFavorites, toggleFavorite } from "@/lib/music-favorites";
import type { MusicTrack } from "@/lib/music-storage";
import styles from "./asmr-collection-picker.module.css";

export function AsmrCollectionPicker({ tracks, onClose }: {
    /** 要收进去的曲目（播放页是一首，主页多选是多首）；为空时弹窗不可操作 */
    tracks: MusicTrack[];
    onClose: () => void;
}) {
    const bg = useAsmrBackground();
    const [collections, setCollections] = useState<AsmrCollection[]>(() => loadCollections());
    const [favorites, setFavorites] = useState<MusicTrack[]>(() => loadFavorites("asmr"));
    const [creating, setCreating] = useState(false);
    const [nameInput, setNameInput] = useState("");
    const [message, setMessage] = useState("");

    // 别处（主页）改动收藏夹 / 喜欢时同步
    useEffect(() => {
        const sync = () => {
            setCollections(loadCollections());
            setFavorites(loadFavorites("asmr"));
        };
        window.addEventListener(ASMR_COLLECTIONS_EVENT, sync);
        window.addEventListener(MUSIC_FAVORITES_EVENT, sync);
        return () => {
            window.removeEventListener(ASMR_COLLECTIONS_EVENT, sync);
            window.removeEventListener(MUSIC_FAVORITES_EVENT, sync);
        };
    }, []);

    // 提示语过两秒自动消失
    useEffect(() => {
        if (!message) return;
        const timer = setTimeout(() => setMessage(""), 2000);
        return () => clearTimeout(timer);
    }, [message]);

    const hasTracks = tracks.length > 0;
    /** 全部已在「喜欢」里：再点就整批移出 */
    const allLiked = hasTracks && tracks.every(track => favorites.some(item => item.id === track.id));
    /** 提示语里的数量：一首就报名字，多首报数量 */
    const countLabel = tracks.length === 1 ? `「${tracks[0].title}」` : `${tracks.length} 首`;

    const handleToggleLike = () => {
        if (!hasTracks) return;
        tracks.forEach(track => {
            const liked = favorites.some(item => item.id === track.id);
            if (allLiked ? liked : !liked) toggleFavorite(track, "asmr");
        });
        setFavorites(loadFavorites("asmr"));
        setMessage(allLiked ? `已将${countLabel}从我喜欢的音乐移除` : `已将${countLabel}加入我喜欢的音乐`);
    };

    const handleAddBackground = () => {
        if (!hasTracks) return;
        const added = bg.addTracks(tracks);
        setMessage(added > 0 ? `已将${countLabel}加入背景音乐` : `${countLabel}已在背景音乐里`);
    };

    const handleAdd = (collection: AsmrCollection) => {
        if (!hasTracks) return;
        addTracksToCollection(collection.id, tracks);
        setCollections(loadCollections());
        setMessage(`已将${countLabel}收藏到「${collection.name}」`);
    };

    const handleCreate = () => {
        const created = createCollection(nameInput);
        if (!created) {
            setMessage(nameInput.trim() ? "收藏夹名重复了" : "先给收藏夹起个名字");
            return;
        }
        setNameInput("");
        setCreating(false);
        setCollections(loadCollections());
        // 新建后直接把选中的曲目放进去
        if (hasTracks) {
            addTracksToCollection(created.id, tracks);
            setCollections(loadCollections());
            setMessage(`已将${countLabel}收藏到「${created.name}」`);
        }
    };

    return (
        <div className={styles.overlay} onClick={onClose}>
            <div className={styles.sheet} onClick={event => event.stopPropagation()}>
                <div className={styles.header}>
                    <span className={styles.heading}>收藏到歌单</span>
                    <button type="button" className={styles.close} onClick={onClose} aria-label="关闭">
                        <X size={18} strokeWidth={1.8} />
                    </button>
                </div>

                <div className={styles.list}>
                    {creating ? (
                        <div className={styles.createRow}>
                            <input
                                className={styles.createInput}
                                value={nameInput}
                                maxLength={20}
                                autoFocus
                                placeholder="收藏夹名称"
                                onChange={event => setNameInput(event.target.value)}
                                onKeyDown={event => { if (event.key === "Enter") handleCreate(); }}
                            />
                            <button type="button" className={styles.createConfirm} onClick={handleCreate}>创建</button>
                        </div>
                    ) : (
                        <button type="button" className={styles.row} onClick={() => setCreating(true)}>
                            <span className={styles.rowCover}><Plus size={22} strokeWidth={1.8} /></span>
                            <span className={styles.rowInfo}>
                                <span className={styles.rowTitle}>新建收藏夹</span>
                            </span>
                        </button>
                    )}

                    {/* 我喜欢的音乐：有喜欢曲目时用第一首封面，角上叠心形；已全部收藏时心形实心 */}
                    <button type="button" className={styles.row} onClick={handleToggleLike} disabled={!hasTracks}>
                        <span className={styles.rowCover}>
                            {favorites[0]?.coverUrl
                                ? <img src={favorites[0].coverUrl} alt="" loading="lazy" />
                                : <Heart size={22} strokeWidth={1.8} fill={allLiked ? "currentColor" : "none"} />}
                            <span className={styles.rowCoverBadge}>
                                <Heart size={12} strokeWidth={2} fill={allLiked ? "currentColor" : "none"} />
                            </span>
                        </span>
                        <span className={styles.rowInfo}>
                            <span className={styles.rowTitle}>我喜欢的音乐</span>
                            <span className={styles.rowMeta}>{favorites.length}首</span>
                        </span>
                    </button>

                    {/* 背景音乐：与 Home 页的背景歌单同一份列表 */}
                    <button type="button" className={styles.row} onClick={handleAddBackground} disabled={!hasTracks}>
                        <span className={styles.rowCover}>
                            {bg.queue[0]?.coverUrl
                                ? <img src={bg.queue[0].coverUrl} alt="" loading="lazy" />
                                : <ListMusic size={22} strokeWidth={1.8} />}
                            <span className={styles.rowCoverBadge}><ListMusic size={12} strokeWidth={2} /></span>
                        </span>
                        <span className={styles.rowInfo}>
                            <span className={styles.rowTitle}>背景音乐</span>
                            <span className={styles.rowMeta}>{bg.queue.length}首</span>
                        </span>
                    </button>

                    {collections.map(item => (
                        <button type="button" key={item.id} className={styles.row} onClick={() => handleAdd(item)} disabled={!hasTracks}>
                            <span className={styles.rowCover}>
                                {item.tracks[0]?.coverUrl
                                    ? <img src={item.tracks[0].coverUrl} alt="" loading="lazy" />
                                    : <Folder size={20} strokeWidth={1.7} />}
                            </span>
                            <span className={styles.rowInfo}>
                                <span className={styles.rowTitle}>{item.name}</span>
                                <span className={styles.rowMeta}>{item.tracks.length}首</span>
                            </span>
                        </button>
                    ))}
                </div>

                <div className={styles.message}>{message}</div>
            </div>
        </div>
    );
}
