"use client";

// BLGO18（blgo18.fans）音源页：BL 配音作品列表 → 直接播放。
// 每部作品一般只有一个音频文件（HLS），CDN 允许跨域，浏览器直连播放。

import { useEffect, useState } from "react";
import { Loader2, Mic2, Play, Search } from "lucide-react";
import {
    BLGO_CATEGORIES,
    blgoSectionLabel,
    blgoStreamUrl,
    blgoTrackId,
    getBlgoDetail,
    listBlgoByPath,
    listBlgoWorks,
    searchBlgoWorks,
    type BlgoCategory,
    type BlgoWork,
} from "@/lib/blgo-service";
import type { BlgoBrowseRequest } from "@/lib/blgo-navigation";
import type { MusicTrack } from "@/lib/music-storage";
import { kvGet, kvSet } from "@/lib/kv-db";

const LAST_SEARCH_KEY = "blgo_last_search_v1";

type BrowseTag = { name: string; href: string };

type StoredSearch = { query: string; category: BlgoCategory; browse?: BrowseTag | null; works: BlgoWork[]; page: number; hasMore: boolean };

function normalizeCategory(raw: unknown): BlgoCategory {
    const value = typeof raw === "string" ? raw : "";
    return (BLGO_CATEGORIES.some(item => item.id === value) ? value : "asmr") as BlgoCategory;
}

/** 上次的搜索结果留着，重新进来不用再搜一次。 */
function loadLastSearch(): StoredSearch | null {
    try {
        const raw = kvGet(LAST_SEARCH_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<StoredSearch> | null;
        if (!parsed || !Array.isArray(parsed.works)) return null;
        return {
            query: typeof parsed.query === "string" ? parsed.query : "",
            category: normalizeCategory(parsed.category),
            browse: parsed.browse && typeof parsed.browse.href === "string" && typeof parsed.browse.name === "string"
                ? { name: parsed.browse.name, href: parsed.browse.href }
                : null,
            works: parsed.works.filter((item): item is BlgoWork => !!item && typeof item.slug === "string"),
            page: Number.isFinite(Number(parsed.page)) ? Number(parsed.page) : 1,
            hasMore: parsed.hasMore === true,
        };
    } catch {
        return null;
    }
}

function persistLastSearch(data: StoredSearch): void {
    try {
        kvSet(LAST_SEARCH_KEY, JSON.stringify({ ...data, works: data.works.slice(0, 200) }));
    } catch { /* 存储失败不影响当前结果 */ }
}

export function BlgoPage({ onPlayWork, browseRequest }: {
    /** 点作品把（取到的）音频文件交给播放器 */
    onPlayWork: (queue: MusicTrack[], index: number) => void;
    /** 来自播放页的标签点击：按该标签（站点归档页）筛列表 */
    browseRequest?: BlgoBrowseRequest | null;
}) {
    const [query, setQuery] = useState("");
    const [searching, setSearching] = useState(false);
    const [works, setWorks] = useState<BlgoWork[]>([]);
    const [error, setError] = useState("");
    const [category, setCategory] = useState<BlgoCategory>("asmr");
    /** 当前筛选的标签（声优 / 系列 / 标签）：有值时列表来自站点的标签归档页 */
    const [browseTag, setBrowseTag] = useState<BrowseTag | null>(null);
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    /** 正在取作品页（拿音频编号）的作品，避免重复点击 */
    const [openingSlug, setOpeningSlug] = useState<string | null>(null);

    // 恢复上次结果；没有记录就直接拉站点最新作品
    useEffect(() => {
        const stored = loadLastSearch();
        if (stored && stored.works.length > 0) {
            setQuery(stored.query);
            setCategory(stored.category);
            if (stored.browse) setBrowseTag(stored.browse);
            setWorks(stored.works);
            setPage(stored.page);
            setHasMore(stored.hasMore);
            return;
        }
        void loadFirstPage("", "asmr");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 播放页点了作品标签：清空关键词，按该标签的归档页重新取列表
    const browseNonce = browseRequest?.nonce ?? 0;
    useEffect(() => {
        if (!browseRequest) return;
        const tag = { name: browseRequest.name, href: browseRequest.href };
        setQuery("");
        void loadFirstPage("", category, tag);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [browseNonce]);

    /** 有关键词就搜索，有标签就按标签归档页，否则取该分类。 */
    const fetchPage = (keyword: string, targetPage: number, targetCategory: BlgoCategory, targetBrowse: BrowseTag | null) => {
        if (keyword) return searchBlgoWorks(keyword, targetPage);
        if (targetBrowse) return listBlgoByPath(targetBrowse.href, targetPage);
        return listBlgoWorks(targetCategory, targetPage);
    };

    const loadFirstPage = async (keyword: string, targetCategory: BlgoCategory, targetBrowse: BrowseTag | null = null) => {
        if (searching) return;
        setSearching(true);
        setError("");
        setCategory(targetCategory);
        setBrowseTag(targetBrowse);
        const result = await fetchPage(keyword, 1, targetCategory, targetBrowse);
        setWorks(result.works);
        setPage(1);
        setHasMore(result.hasMore);
        if (result.error) {
            setError(result.error);
        } else if (result.works.length === 0) {
            setError(keyword ? "没有搜到作品，换个关键词试试" : "暂时没有取到作品");
        }
        persistLastSearch({ query: keyword, category: targetCategory, browse: targetBrowse, works: result.works, page: 1, hasMore: result.hasMore });
        setSearching(false);
    };

    const handleSearch = async () => {
        void loadFirstPage(query.trim(), category);
    };

    const clearBrowseTag = () => {
        setQuery("");
        void loadFirstPage("", category);
    };

    const handleLoadMore = async () => {
        const keyword = query.trim();
        if (loadingMore || searching || !hasMore) return;
        setLoadingMore(true);
        setError("");
        const nextPage = page + 1;
        const result = await fetchPage(keyword, nextPage, category, browseTag);
        setLoadingMore(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        const seen = new Set(works.map(work => work.slug));
        const merged = [...works];
        for (const work of result.works) {
            if (seen.has(work.slug)) continue;
            seen.add(work.slug);
            merged.push(work);
        }
        setWorks(merged);
        setPage(nextPage);
        setHasMore(result.hasMore);
        persistLastSearch({ query: keyword, category, browse: browseTag, works: merged, page: nextPage, hasMore: result.hasMore });
        if (result.works.length === 0) setError("没有更多了");
    };

    /** 作品 → 曲目：编号藏在作品页的播放器页签里，所以要现取一次详情。 */
    const toTracks = (work: BlgoWork, codes: string[]): MusicTrack[] => codes.map(code => ({
        id: blgoTrackId(work.slug, code),
        title: work.title.slice(0, 120),
        artist: work.cvs?.length ? work.cvs.join(" / ") : blgoSectionLabel(work.section),
        duration: 0,
        coverUrl: work.coverUrl,
        liked: false,
        addedAt: new Date().toISOString(),
        streamUrl: blgoStreamUrl(code),
        workSection: work.section,
        workSlug: work.slug,
    }));

    /** 点作品：先取作品详情拿音频编号，再交给播放器。 */
    const handlePlay = async (work: BlgoWork) => {
        if (openingSlug) return;
        setOpeningSlug(work.slug);
        try {
            const detail = await getBlgoDetail(work.slug, work.section);
            if (detail.codes.length === 0) {
                setError("这部作品暂时取不到音频");
                return;
            }
            onPlayWork(toTracks(work, detail.codes), 0);
        } finally {
            setOpeningSlug(null);
        }
    };

    return (
        <div className="music-search-tab asmr-page">
            <div className="music-search-bar">
                <Search size={17} strokeWidth={1.8} className="text-[var(--c-music-text-dim)]" />
                <input
                    className="music-search-input"
                    placeholder="搜索标题 / 声优，留空看最新"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter") void handleSearch(); }}
                />
                <button className="music-search-btn" disabled={searching} onClick={() => void handleSearch()}>
                    {searching ? <Loader2 size={16} className="animate-spin" /> : "搜索"}
                </button>
            </div>

            {/* 分类条：与站点头部导航一致 */}
            {/* 站点只有 BL配音 分区带音频，其他分区不放出来，固定展示 BL配音 */}
            {browseTag && (
                <div className="asmr-browse-row">
                    <span className="asmr-browse-label">标签：{browseTag.name}</span>
                    <button type="button" className="asmr-browse-clear" onClick={clearBrowseTag}>清除</button>
                </div>
            )}

            {error && <div className="asmr-error">{error}</div>}

            <div
                className="music-list asmr-list"
                onScroll={e => {
                    const el = e.currentTarget;
                    if (el.scrollHeight - el.scrollTop - el.clientHeight < 140) void handleLoadMore();
                }}
            >
                {works.map(work => (
                    <div
                        key={work.slug}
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
                                {[work.cvs?.join(" / "), work.date].filter(Boolean).join(" · ")}
                            </div>
                        </div>
                        <div className="asmr-work-expand">
                            <button
                                type="button"
                                className="asmr-work-play"
                                aria-label={`播放 ${work.title}`}
                                onClick={e => { e.stopPropagation(); void handlePlay(work); }}
                            >
                                {openingSlug === work.slug
                                    ? <Loader2 size={13} className="animate-spin" />
                                    : <Play size={13} fill="currentColor" />}
                            </button>
                        </div>
                    </div>
                ))}
                {searching && works.length === 0 && (
                    <div className="asmr-empty">正在取站点作品…</div>
                )}
                {!searching && works.length === 0 && !error && (
                    <div className="asmr-empty">暂时没有取到作品，点「搜索」再试。</div>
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
