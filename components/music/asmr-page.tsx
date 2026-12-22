"use client";

// ASMR.one 音源页：搜索作品 → 展开曲目 → 直接播放。
// 音频通过 /api/music/asmr/media 代理播放，不需要登录。

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, Mic2, Play, Search } from "lucide-react";
import {
    asmrCoverUrl,
    asmrMediaUrl,
    listAsmrTags,
    listAsmrTracks,
    searchAsmrWorks,
    type AsmrTag,
    type AsmrTrack,
    type AsmrWork,
} from "@/lib/asmr-service";
import { requestListenTogether } from "@/lib/listening-play-scope";
import type { MusicTrack } from "@/lib/music-storage";
import { kvGet, kvSet } from "@/lib/kv-db";

const ACTIVE_TAG_KEY = "asmr_one_active_tag_v1";
/** 点过的标签按时间倒序保留：最后点的排最前，之前的依次往后 */
const TAG_HISTORY_KEY = "asmr_one_tag_history_v1";
const TAG_HISTORY_MAX = 8;
/** 顶部标签条最多显示几个（超出可横向滑动） */
const TAG_CHIP_COUNT = 6;
const LAST_SEARCH_KEY = "asmr_one_last_search_v1";
const PAGE_SIZE = 20;

function loadActiveTag(): string {
    try {
        return kvGet(ACTIVE_TAG_KEY) || "";
    } catch {
        return "";
    }
}

function persistActiveTag(tag: string): void {
    try {
        kvSet(ACTIVE_TAG_KEY, tag);
    } catch { /* 存不了就只影响下次打开的顺序 */ }
}

function loadTagHistory(): string[] {
    try {
        const raw = kvGet(TAG_HISTORY_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, TAG_HISTORY_MAX);
    } catch {
        return [];
    }
}

function persistTagHistory(list: string[]): void {
    try {
        kvSet(TAG_HISTORY_KEY, JSON.stringify(list.slice(0, TAG_HISTORY_MAX)));
    } catch { /* 存储失败不影响当前展示 */ }
}

type StoredSearch = { query: string; works: AsmrWork[]; page: number; hasMore: boolean };

/** 上次的搜索结果整份留着，重新进来不用再搜一次。 */
function loadLastSearch(): StoredSearch | null {
    try {
        const raw = kvGet(LAST_SEARCH_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<StoredSearch> | null;
        if (!parsed || !Array.isArray(parsed.works)) return null;
        return {
            query: typeof parsed.query === "string" ? parsed.query : "",
            works: parsed.works.filter((item): item is AsmrWork => !!item && typeof item.id === "number"),
            page: Number.isFinite(Number(parsed.page)) ? Number(parsed.page) : 1,
            hasMore: parsed.hasMore !== false,
        };
    } catch {
        return null;
    }
}

function persistLastSearch(data: StoredSearch): void {
    try {
        // 只留最近 200 条，避免无限增长
        kvSet(LAST_SEARCH_KEY, JSON.stringify({ ...data, works: data.works.slice(0, 200) }));
    } catch { /* 存储失败不影响当前结果 */ }
}

function formatDuration(seconds?: number): string {
    if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
    const total = Math.round(seconds);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
}

export function AsmrPage({ onPlayWork }: {
    /** 点击曲目时把整张作品加入播放队列，并从点中的那首开始播。 */
    onPlayWork: (queue: MusicTrack[], index: number) => void;
}) {
    const [query, setQuery] = useState("");
    const [searching, setSearching] = useState(false);
    const [works, setWorks] = useState<AsmrWork[]>([]);
    const [error, setError] = useState("");
    const [expandedId, setExpandedId] = useState<number | null>(null);
    const [tracksByWork, setTracksByWork] = useState<Record<number, AsmrTrack[]>>({});
    const [loadingWorkId, setLoadingWorkId] = useState<number | null>(null);
    const [tags, setTags] = useState<AsmrTag[]>([]);
    const [tagPanelOpen, setTagPanelOpen] = useState(false);
    /** 当前用来搜索的标签：始终排在标签列表最前面（记住上次用过的）。 */
    const [activeTag, setActiveTag] = useState(loadActiveTag);
    /** 点过的标签记录（倒序）：点 X 显示 X，再点 Y 显示 Y、X */
    const [tagHistory, setTagHistory] = useState<string[]>(loadTagHistory);
    /** 当前结果页：配合「加载更多」翻页。 */
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);

    // 恢复上次的搜索结果，重新进来不用再搜一次
    useEffect(() => {
        const stored = loadLastSearch();
        if (!stored) return;
        setQuery(stored.query);
        setWorks(stored.works);
        setPage(stored.page);
        setHasMore(stored.hasMore);
    }, []);

    // 标签列表公开可取：先用它做「热门标签」快捷入口
    useEffect(() => {
        let alive = true;
        void listAsmrTags().then(result => {
            if (alive) setTags([...result.tags].sort((a, b) => b.count - a.count));
        });
        return () => { alive = false; };
    }, []);

    // 点过的标签按「最后点的在前」排好，其余标签按作品数接在后面
    const orderedTags = (() => {
        if (tagHistory.length === 0) {
            return activeTag
                ? [...tags].sort((a, b) => (a.name === activeTag ? -1 : b.name === activeTag ? 1 : 0))
                : tags;
        }
        const byName = new Map(tags.map(tag => [tag.name, tag] as const));
        const history: AsmrTag[] = [];
        tagHistory.forEach(name => {
            const hit = byName.get(name);
            if (hit) history.push(hit);
        });
        const rest = tags.filter(tag => !tagHistory.includes(tag.name));
        return [...history, ...rest];
    })();

    /** 把刚点的标签记到最前面（已有的去重后再放最前） */
    const pushTagHistory = (name: string) => {
        if (!name) return;
        setTagHistory(prev => {
            const next = [name, ...prev.filter(item => item !== name)].slice(0, TAG_HISTORY_MAX);
            persistTagHistory(next);
            return next;
        });
    };

    const handleSearch = async (keywordOverride?: string, tagName?: string) => {
        const keyword = (keywordOverride ?? query).trim();
        if (!keyword || searching) return;
        if (keywordOverride !== undefined) setQuery(keywordOverride);
        // 手动输入的关键词如果正好是某个标签名，也当作标签搜索，把它提到最前
        const matchedTag = tagName ?? (tags.some(tag => tag.name === keyword) ? keyword : "");
        setActiveTag(matchedTag);
        persistActiveTag(matchedTag);
        pushTagHistory(matchedTag);
        setSearching(true);
        setError("");
        setExpandedId(null);
        const result = await searchAsmrWorks(keyword, 1);
        const nextHasMore = result.works.length >= PAGE_SIZE;
        setWorks(result.works);
        setPage(1);
        setHasMore(nextHasMore);
        if (result.error) {
            setError(result.error);
            if (result.error.includes("token")) setError("这个操作需要 asmr.one 登录后的访问权限");
        } else if (result.works.length === 0) {
            setError("没有搜到作品，换个关键词试试");
        }
        persistLastSearch({ query: keyword, works: result.works, page: 1, hasMore: nextHasMore });
        setSearching(false);
    };

    /** 列表底部「加载更多」：追加下一页并去重。 */
    const handleLoadMore = async () => {
        const keyword = query.trim();
        if (!keyword || loadingMore || searching || !hasMore) return;
        setLoadingMore(true);
        setError("");
        const nextPage = page + 1;
        const result = await searchAsmrWorks(keyword, nextPage);
        setLoadingMore(false);
        if (result.error) {
            setError(result.error);
            if (result.error.includes("token")) setError("这个操作需要 asmr.one 登录后的访问权限");
            return;
        }
        const seen = new Set(works.map(work => work.id));
        const merged = [...works];
        for (const work of result.works) {
            if (seen.has(work.id)) continue;
            seen.add(work.id);
            merged.push(work);
        }
        const nextHasMore = result.works.length >= PAGE_SIZE;
        setWorks(merged);
        setPage(nextPage);
        setHasMore(nextHasMore);
        persistLastSearch({ query: keyword, works: merged, page: nextPage, hasMore: nextHasMore });
        if (result.works.length === 0) setError("没有更多了");
    };

    const handleToggleWork = async (work: AsmrWork) => {
        if (expandedId === work.id) {
            setExpandedId(null);
            return;
        }
        setExpandedId(work.id);
        if (tracksByWork[work.id]) return;
        setLoadingWorkId(work.id);
        setError("");
        const result = await listAsmrTracks(work.id);
        setLoadingWorkId(null);
        if (result.error) {
            setError(result.error);
            if (result.error.includes("token")) setError("这个操作需要 asmr.one 登录后的访问权限");
            return;
        }
        setTracksByWork(prev => ({ ...prev, [work.id]: result.tracks }));
    };

    const handlePlay = (work: AsmrWork, track: AsmrTrack) => {
        // 点中一首时，把整部作品的曲目一起排进播放列表
        const list = tracksByWork[work.id]?.length ? tracksByWork[work.id] : [track];
        playFromTracks(work, list, track);
    };

    /** 曲目 → 播放器用的 MusicTrack（带代理直链与字幕地址）。 */
    const toMusicTrack = (work: AsmrWork, item: AsmrTrack): MusicTrack => ({
        id: item.id,
        // 播放器里显示曲目自己的名字，和列表里点的那一行保持一致
        title: item.title.slice(0, 120),
        artist: work.circle || work.vas.join(" / ") || "ASMR.one",
        duration: item.duration ?? 0,
        coverUrl: asmrCoverUrl(work.id, "main"),
        liked: false,
        addedAt: new Date().toISOString(),
        streamUrl: asmrMediaUrl(item.url),
        subtitleUrl: item.subtitleUrl,
    });

    /** 用给定曲目列表入队，并从 track 开始播。 */
    const playFromTracks = (work: AsmrWork, list: AsmrTrack[], track: AsmrTrack) => {
        const queue: MusicTrack[] = list.map(item => toMusicTrack(work, item));
        const index = Math.max(0, list.findIndex(item => item.id === track.id));
        onPlayWork(queue, index);
    };

    /** 把这一首作为「一起听」曲目：选完聊天对象后按这首开始。 */
    const handleListenTogether = (work: AsmrWork, track: AsmrTrack) => {
        requestListenTogether([toMusicTrack(work, track)]);
    };

    /** 作品行「播放全部」：没展开过就先拉曲目。 */
    const handlePlayAll = async (work: AsmrWork) => {
        let list = tracksByWork[work.id];
        if (!list || list.length === 0) {
            setLoadingWorkId(work.id);
            setError("");
            const result = await listAsmrTracks(work.id);
            setLoadingWorkId(null);
            if (result.error) {
                setError(result.error);
                if (result.error.includes("token")) setError("这个操作需要 asmr.one 登录后的访问权限");
                return;
            }
            if (result.tracks.length === 0) {
                setError("这部作品没有可播放的音频");
                return;
            }
            list = result.tracks;
            setTracksByWork(prev => ({ ...prev, [work.id]: result.tracks }));
        }
        playFromTracks(work, list, list[0]);
    };

    return (
        <div className="music-search-tab asmr-page">
            <div className="music-search-bar">
                <Search size={17} strokeWidth={1.8} className="text-[var(--c-music-text-dim)]" />
                <input
                    className="music-search-input"
                    placeholder="搜索标题 / 标签 / 社团 / 声优"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") void handleSearch(); }}
                />
                <button className="music-search-btn" disabled={searching || !query.trim()} onClick={() => void handleSearch()}>
                    {searching ? <Loader2 size={16} className="animate-spin" /> : "搜索"}
                </button>
            </div>

            <div className="asmr-tag-bar">
                <span className="asmr-tag-label">标签</span>
                <div className="asmr-tag-scroll">
                    {orderedTags.slice(0, TAG_CHIP_COUNT).map(tag => (
                        <button
                            key={tag.id}
                            type="button"
                            className="asmr-tag-chip"
                            {...(tag.name === activeTag ? { "data-active": "" } : {})}
                            onClick={() => void handleSearch(tag.name, tag.name)}
                        >
                            {tag.name}
                        </button>
                    ))}
                </div>
                {orderedTags.length > 0 && (
                    <button type="button" className="asmr-tag-more" onClick={() => setTagPanelOpen(open => !open)}>
                        {tagPanelOpen ? "收起 ▴" : "全部标签 ▾"}
                    </button>
                )}
            </div>

            {tagPanelOpen && (
                <div className="asmr-tag-panel">
                    {orderedTags.map(tag => (
                        <button
                            key={tag.id}
                            type="button"
                            className="asmr-tag-chip"
                            {...(tag.name === activeTag ? { "data-active": "" } : {})}
                            onClick={() => { setTagPanelOpen(false); void handleSearch(tag.name, tag.name); }}
                        >
                            {tag.name}
                            <span className="asmr-tag-count">{tag.count}</span>
                        </button>
                    ))}
                </div>
            )}

            {error && <div className="asmr-error">{error}</div>}

            <div
                className="music-list asmr-list"
                onScroll={e => {
                    const el = e.currentTarget;
                    // 快到底时自动加载下一页
                    if (el.scrollHeight - el.scrollTop - el.clientHeight < 140) void handleLoadMore();
                }}
            >
                {works.map(work => {
                    const expanded = expandedId === work.id;
                    const tracks = tracksByWork[work.id];
                    return (
                        <div key={work.id} className="asmr-work">
                            <div className="music-song asmr-work-row" onClick={() => void handleToggleWork(work)}>
                                <div className="music-song-cover">
                                    {work.coverUrl ? (
                                        <img src={work.coverUrl} alt="" loading="lazy" />
                                    ) : (
                                        <div className="music-song-cover-placeholder">
                                            <Mic2 size={20} strokeWidth={1.5} />
                                        </div>
                                    )}
                                </div>
                                <div className="music-song-info">
                                    <div className="music-song-title">{work.title}</div>
                                    <div className="music-song-artist">
                                        {[work.circle, work.vas.join(" / "), work.hasSubtitle ? "带字幕" : ""].filter(Boolean).join(" · ") || "ASMR.one"}
                                    </div>
                                </div>
                                <div className="asmr-work-expand">
                                    {loadingWorkId === work.id
                                        ? <Loader2 size={16} className="animate-spin" />
                                        : (
                                            <button
                                                type="button"
                                                className="asmr-work-play"
                                                aria-label={`播放全部 ${work.title}`}
                                                onClick={e => { e.stopPropagation(); void handlePlayAll(work); }}
                                            >
                                                <Play size={13} fill="currentColor" />
                                            </button>
                                        )}
                                    {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                                </div>
                            </div>
                            {expanded && (
                                <div className="asmr-track-list">
                                    {loadingWorkId === work.id && (
                                        <div className="asmr-track-empty">正在读取曲目…</div>
                                    )}
                                    {tracks && tracks.length === 0 && (
                                        <div className="asmr-track-empty">这部作品没有可播放的音频</div>
                                    )}
                                    {(tracks ?? []).map(track => (
                                        <div
                                            key={track.id}
                                            role="button"
                                            tabIndex={0}
                                            className="asmr-track-row"
                                            onClick={() => handlePlay(work, track)}
                                            onKeyDown={e => {
                                                if (e.key === "Enter" || e.key === " ") {
                                                    e.preventDefault();
                                                    handlePlay(work, track);
                                                }
                                            }}
                                        >
                                            <span className="asmr-track-play"><Play size={13} fill="currentColor" /></span>
                                            <span className="asmr-track-title">{track.title}</span>
                                            {formatDuration(track.duration) && (
                                                <span className="asmr-track-duration">{formatDuration(track.duration)}</span>
                                            )}
                                            <button
                                                type="button"
                                                className="asmr-track-listen"
                                                onClick={e => { e.stopPropagation(); handleListenTogether(work, track); }}
                                            >
                                                一起听
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    );
                })}
                {!searching && works.length === 0 && !error && (
                    <div className="asmr-empty">
                        输入关键词搜索，或直接搜社团名 / 声优名。
                    </div>
                )}
                {works.length > 0 && (hasMore ? (
                    <button
                        type="button"
                        className="asmr-load-more"
                        disabled={loadingMore}
                        onClick={() => void handleLoadMore()}
                    >
                        {loadingMore ? <Loader2 size={15} className="animate-spin" /> : "加载更多"}
                    </button>
                ) : (
                    <div className="asmr-load-end">没有更多了</div>
                ))}
            </div>
        </div>
    );
}
