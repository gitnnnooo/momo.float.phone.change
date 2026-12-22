"use client";

// Otome（otomekoe.moe）音源页：搜索作品 → 直接播放。
// 每个作品页只有一条音频（HLS），站点 CORS 不友好，统一走 /api/music/otome/media 代理后交给 hls.js。

import { useEffect, useState } from "react";
import { Loader2, Mic2, Play, Search } from "lucide-react";
import {
    listLatestOtomeWorks,
    loadOtomeWork,
    otomeStreamUrl,
    searchOtomeWorks,
    type OtomeWork,
    type OtomeWorkDetail,
} from "@/lib/otome-service";
import { requestListenTogether } from "@/lib/listening-play-scope";
import type { MusicTrack } from "@/lib/music-storage";
import { kvGet, kvSet } from "@/lib/kv-db";

const LAST_SEARCH_KEY = "otome_last_search_v1";
/** 上游搜索页每页条数，用来判断还能不能翻页。 */
const PAGE_SIZE = 14;

type StoredSearch = { query: string; works: OtomeWork[]; page: number; hasMore: boolean };

/** 上次的搜索结果整份留着，重新进来不用再搜一次。 */
function loadLastSearch(): StoredSearch | null {
    try {
        const raw = kvGet(LAST_SEARCH_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<StoredSearch> | null;
        if (!parsed || !Array.isArray(parsed.works)) return null;
        return {
            query: typeof parsed.query === "string" ? parsed.query : "",
            works: parsed.works.filter((item): item is OtomeWork => !!item && typeof item.id === "string"),
            page: Number.isFinite(Number(parsed.page)) ? Number(parsed.page) : 1,
            hasMore: parsed.hasMore === true,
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

export function OtomePage({ onPlayWork }: {
    /** 一部作品只有一条音频：点作品就把这条单曲交给播放器。 */
    onPlayWork: (queue: MusicTrack[], index: number) => void;
}) {
    const [query, setQuery] = useState("");
    const [searching, setSearching] = useState(false);
    const [works, setWorks] = useState<OtomeWork[]>([]);
    const [error, setError] = useState("");
    const [detailsByWork, setDetailsByWork] = useState<Record<string, OtomeWorkDetail>>({});
    const [loadingWorkId, setLoadingWorkId] = useState<string | null>(null);
    /** 当前结果页：配合「加载更多」翻页。 */
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);

    // 恢复上次结果；没有记录就直接拉站点最新作品，进来就有内容
    useEffect(() => {
        const stored = loadLastSearch();
        if (stored && stored.works.length > 0) {
            setQuery(stored.query);
            setWorks(stored.works);
            setPage(stored.page);
            setHasMore(stored.hasMore);
            return;
        }
        void loadFirstPage("");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /** 有关键词就搜索，没有就取站点最新作品。 */
    const fetchPage = (keyword: string, targetPage: number) => (
        keyword ? searchOtomeWorks(keyword, targetPage) : listLatestOtomeWorks(targetPage)
    );

    /** 加载第一页（搜索或最新），并整体替换列表。 */
    const loadFirstPage = async (keyword: string) => {
        if (searching) return;
        setSearching(true);
        setError("");
        const result = await fetchPage(keyword, 1);
        setWorks(result.works);
        setPage(1);
        setHasMore(result.hasMore);
        if (result.error) {
            setError(result.error);
        } else if (result.works.length === 0) {
            setError(keyword ? "没有搜到作品，换个关键词试试" : "暂时没有取到作品");
        }
        persistLastSearch({ query: keyword, works: result.works, page: 1, hasMore: result.hasMore });
        setSearching(false);
    };

    const handleSearch = async () => {
        void loadFirstPage(query.trim());
    };

    /** 列表底部「加载更多」：追加下一页并去重。 */
    const handleLoadMore = async () => {
        const keyword = query.trim();
        if (loadingMore || searching || !hasMore) return;
        setLoadingMore(true);
        setError("");
        const nextPage = page + 1;
        const result = await fetchPage(keyword, nextPage);
        setLoadingMore(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        const seen = new Set(works.map(work => work.id));
        const merged = [...works];
        for (const work of result.works) {
            if (seen.has(work.id)) continue;
            seen.add(work.id);
            merged.push(work);
        }
        setWorks(merged);
        setPage(nextPage);
        setHasMore(result.hasMore);
        persistLastSearch({ query: keyword, works: merged, page: nextPage, hasMore: result.hasMore });
        if (result.works.length === 0) setError("没有更多了");
    };

    /** 取详情（含章节目录），已取过的直接复用。 */
    const ensureWorkDetail = async (work: OtomeWork): Promise<OtomeWorkDetail | null> => {
        const cached = detailsByWork[work.id];
        if (cached) return cached;
        setLoadingWorkId(work.id);
        setError("");
        const result = await loadOtomeWork(work.id);
        setLoadingWorkId(null);
        const loaded = result.work;
        if (result.error || !loaded) {
            setError(result.error || "没有找到这部作品的音频");
            return null;
        }
        setDetailsByWork(prev => ({ ...prev, [work.id]: loaded }));
        return loaded;
    };

    /** 一部作品在站点上只有一条音频，所以作品本身就是一条曲目。 */
    const toWorkTrack = (work: OtomeWork, detail: OtomeWorkDetail): MusicTrack => ({
        id: `otome_${work.id}`,
        title: work.title.slice(0, 120),
        artist: work.categories.join(" / ") || "Otome",
        duration: 0,
        coverUrl: detail.coverUrl ?? work.coverUrl,
        liked: false,
        addedAt: new Date().toISOString(),
        streamUrl: otomeStreamUrl(detail.streamUrl),
    });

    /** 点作品即播：队列里只有这一条音频。 */
    const handlePlay = async (work: OtomeWork) => {
        if (loadingWorkId) return;
        const detail = await ensureWorkDetail(work);
        if (!detail) return;
        onPlayWork([toWorkTrack(work, detail)], 0);
    };

    /** 把这部作品作为「一起听」曲目：选完聊天对象后按这首开始。 */
    const handleListenTogether = async (work: OtomeWork) => {
        if (loadingWorkId) return;
        const detail = await ensureWorkDetail(work);
        if (!detail) return;
        requestListenTogether([toWorkTrack(work, detail)]);
    };

    return (
        <div className="music-search-tab asmr-page">
            <div className="music-search-bar">
                <Search size={17} strokeWidth={1.8} className="text-[var(--c-music-text-dim)]" />
                <input
                    className="music-search-input"
                    placeholder="搜索标题 / 社团，留空看最新"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") void handleSearch(); }}
                />
                {/* 关键词为空时按钮回到「最新」，方便从搜索结果退回站点最新列表 */}
                <button className="music-search-btn" disabled={searching} onClick={() => void handleSearch()}>
                    {searching ? <Loader2 size={16} className="animate-spin" /> : (query.trim() ? "搜索" : "最新")}
                </button>
            </div>

            {error && <div className="asmr-error">{error}</div>}

            <div
                className="music-list asmr-list"
                onScroll={e => {
                    const el = e.currentTarget;
                    // 快到底时自动加载下一页
                    if (el.scrollHeight - el.scrollTop - el.clientHeight < 140) void handleLoadMore();
                }}
            >
                {works.map(work => (
                    <div
                        key={work.id}
                        role="button"
                        tabIndex={0}
                        className="music-song asmr-work-row"
                        onClick={() => void handlePlay(work)}
                        onKeyDown={e => {
                            if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                void handlePlay(work);
                            }
                        }}
                    >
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
                                {work.categories.join(" · ") || "Otome"}
                            </div>
                        </div>
                        <div className="asmr-work-expand">
                            {loadingWorkId === work.id ? (
                                <Loader2 size={16} className="animate-spin" />
                            ) : (
                                <>
                                    <button
                                        type="button"
                                        className="asmr-track-listen"
                                        onClick={e => { e.stopPropagation(); void handleListenTogether(work); }}
                                    >
                                        一起听
                                    </button>
                                    <button
                                        type="button"
                                        className="asmr-work-play"
                                        aria-label={`播放 ${work.title}`}
                                        onClick={e => { e.stopPropagation(); void handlePlay(work); }}
                                    >
                                        <Play size={13} fill="currentColor" />
                                    </button>
                                </>
                            )}
                        </div>
                    </div>
                ))}
                {searching && works.length === 0 && (
                    <div className="asmr-empty">正在取站点作品…</div>
                )}
                {!searching && works.length === 0 && !error && (
                    <div className="asmr-empty">
                        暂时没有取到作品，清空关键词后点「最新」再试。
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
