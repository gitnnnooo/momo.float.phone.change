"use client";

// ASMR18（asmr18.fans）音源页：搜索作品 → 直接播放。
// 每部作品只有一条音频（HLS），CDN 允许跨域，浏览器直连播放，不需要服务器中转。

import { useEffect, useState } from "react";
import { Loader2, Mic2, Play, Search } from "lucide-react";
import {
    ASMR18_CATEGORIES,
    asmr18DateLabel,
    asmr18SectionLabel,
    getAsmr18CvNames,
    listAsmr18ByPath,
    listAsmr18Works,
    searchAsmr18Works,
    toAsmr18Detail,
    type Asmr18Category,
    type Asmr18Work,
} from "@/lib/asmr18-service";
import type { Asmr18BrowseRequest } from "@/lib/asmr-navigation";
import type { MusicTrack } from "@/lib/music-storage";
import { hydrateKvDb, kvGet, kvSet } from "@/lib/kv-db";

const LAST_SEARCH_KEY = "asmr18_last_search_v1";
/** 作品 slug → 声优名：缓存到本机，重进列表立刻有字，不用再等接口 */
const CV_CACHE_KEY = "asmr18_cv_names_v1";
/** 上游列表页每页条数，用来判断还能不能翻页。 */
const PAGE_SIZE = 24;

type BrowseTag = { name: string; href: string };

type StoredSearch = { query: string; category: Asmr18Category; browse?: BrowseTag | null; works: Asmr18Work[]; page: number; hasMore: boolean };

/** 分类 id 必须是我们支持的六个之一，防止旧数据/脏数据把请求打到别的路径。 */
function normalizeCategory(raw: unknown): Asmr18Category {
    const value = typeof raw === "string" ? raw : "";
    return (ASMR18_CATEGORIES.some(item => item.id === value) ? value : "girls") as Asmr18Category;
}

/** 上次的搜索结果整份留着，重新进来不用再搜一次。 */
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
            works: parsed.works.filter((item): item is Asmr18Work => !!item && typeof item.slug === "string"),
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

/** 读本机存过的声优名（只保留有值的，空值下次仍会重试）。 */
function loadCvCache(): Record<string, string> {
    try {
        const raw = kvGet(CV_CACHE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as Record<string, unknown> | null;
        if (!parsed || typeof parsed !== "object") return {};
        const out: Record<string, string> = {};
        for (const [slug, name] of Object.entries(parsed)) {
            if (typeof name === "string" && name) out[slug] = name;
        }
        return out;
    } catch {
        return {};
    }
}

function saveCvCache(map: Record<string, string>): void {
    try {
        const named: Record<string, string> = {};
        for (const [slug, name] of Object.entries(map)) {
            if (name) named[slug] = name;
        }
        kvSet(CV_CACHE_KEY, JSON.stringify(named));
    } catch { /* 存不下只影响下次开屏的速度 */ }
}

export function Asmr18Page({ onPlayWork, browseRequest }: {
    /** 一部作品只有一条音频：点作品就把这条单曲交给播放器。 */
    onPlayWork: (queue: MusicTrack[], index: number) => void;
    /** 来自播放页的标签点击：按该标签（站点归档页）筛列表 */
    browseRequest?: Asmr18BrowseRequest | null;
}) {
    const [query, setQuery] = useState("");
    const [searching, setSearching] = useState(false);
    const [works, setWorks] = useState<Asmr18Work[]>([]);
    const [error, setError] = useState("");
    /** 当前分类：站点头部导航的六个分类之一，默认乙女向。 */
    const [category, setCategory] = useState<Asmr18Category>("girls");
    /** 当前筛选的标签（声优 / 社团 / 类型）：有值时列表来自站点的标签归档页 */
    const [browseTag, setBrowseTag] = useState<BrowseTag | null>(null);
    /** 当前结果页：配合「加载更多」翻页。 */
    const [page, setPage] = useState(1);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    /** 列表副标题里的声优名：列表卡片没带 CV，靠作品页异步补全（本机有缓存时直接用） */
    const [cvBySlug, setCvBySlug] = useState<Record<string, string>>(() => loadCvCache());

    // kv 要等 IndexedDB 读完才可读，补一次合并（已有值优先）
    useEffect(() => {
        let cancelled = false;
        void hydrateKvDb().then(() => {
            if (cancelled) return;
            const cached = loadCvCache();
            if (Object.keys(cached).length === 0) return;
            setCvBySlug(prev => ({ ...cached, ...prev }));
        });
        return () => { cancelled = true; };
    }, []);

    // 取到的声优名写回本机，下次进来可以直接显示
    useEffect(() => {
        if (Object.keys(cvBySlug).length === 0) return;
        saveCvCache(cvBySlug);
    }, [cvBySlug]);

    // 列表出来后按批补声优名（一次 24 部，后端并发去抓作品页）
    useEffect(() => {
        const pending = works.filter(work => cvBySlug[work.slug] === undefined);
        if (pending.length === 0) return;
        let cancelled = false;
        void getAsmr18CvNames(pending.slice(0, 24).map(work => ({ section: work.section, slug: work.slug })))
            .then(map => {
                if (cancelled) return;
                // 没取到的也记成空串，避免反复请求同一批
                setCvBySlug(prev => {
                    const next = { ...prev };
                    for (const work of pending.slice(0, 24)) next[work.slug] = map[work.slug] ?? "";
                    return next;
                });
            });
        return () => { cancelled = true; };
    }, [works, cvBySlug]);

    // 恢复上次结果；没有记录就直接拉站点最新作品，进来就有内容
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
        void loadFirstPage("", "girls");
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 播放页点了作品标签：把标签名填进搜索框并直接搜索
    const browseNonce = browseRequest?.nonce ?? 0;
    useEffect(() => {
        if (!browseRequest) return;
        const name = browseRequest.name;
        setQuery(name);
        void loadFirstPage(name, category);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [browseNonce]);

    /** 有关键词就搜索，有标签就按标签归档页，否则取该分类的列表。 */
    const fetchPage = (keyword: string, targetPage: number, targetCategory: Asmr18Category, targetBrowse: BrowseTag | null) => {
        if (keyword) return searchAsmr18Works(keyword, targetPage);
        if (targetBrowse) return listAsmr18ByPath(targetBrowse.href, targetPage);
        return listAsmr18Works(targetCategory, targetPage);
    };

    /** 加载第一页（搜索 / 标签 / 分类列表），并整体替换列表。 */
    const loadFirstPage = async (keyword: string, targetCategory: Asmr18Category, targetBrowse: BrowseTag | null = null) => {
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

    /** 切分类：清空关键词与标签筛选，直接取该分类第一页。 */
    const handleCategory = (next: Asmr18Category) => {
        if (next === category && !query.trim() && !browseTag) return;
        setQuery("");
        void loadFirstPage("", next);
    };

    /** 清掉标签筛选，回到当前分类列表 */
    const clearBrowseTag = () => {
        setQuery("");
        void loadFirstPage("", category);
    };

    /** 列表底部「加载更多」：追加下一页并去重。 */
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

    /** 一部作品在站点上只有一条音频，所以作品本身就是一条曲目。 */
    const toWorkTrack = (work: Asmr18Work): MusicTrack => {
        const detail = toAsmr18Detail(work);
        return {
            id: `asmr18_${work.slug}`,
            title: work.title.slice(0, 120),
            artist: asmr18SectionLabel(work.section),
            duration: 0,
            coverUrl: detail.coverUrl,
            liked: false,
            addedAt: new Date().toISOString(),
            streamUrl: detail.streamUrl,
            // 记下分区：播放页要按 /<分区>/<RJ号>/ 去取作品标签
            workSection: work.section,
        };
    };

    /** 点作品即播：队列里只有这一条音频。 */
    const handlePlay = (work: Asmr18Work) => {
        onPlayWork([toWorkTrack(work)], 0);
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
                {/* 有关键词就搜索；留空时按当前分类/标签重新取第一页 */}
                <button className="music-search-btn" disabled={searching} onClick={() => void handleSearch()}>
                    {searching ? <Loader2 size={16} className="animate-spin" /> : "搜索"}
                </button>
            </div>

            {/* 分类条：与站点头部导航一致的六个分类 */}
            <div className="asmr-tag-bar">
                <span className="asmr-tag-label">分类</span>
                <div className="asmr-tag-scroll">
                    {ASMR18_CATEGORIES.map(item => (
                        <button
                            key={item.id}
                            type="button"
                            className="asmr-tag-chip"
                            disabled={searching}
                            {...(category === item.id && !query.trim() && !browseTag ? { "data-active": "" } : {})}
                            onClick={() => handleCategory(item.id)}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* 从播放页点标签过来：显示当前筛选的标签，可一键清除 */}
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
                    // 快到底时自动加载下一页
                    if (el.scrollHeight - el.scrollTop - el.clientHeight < 140) void handleLoadMore();
                }}
            >
                {works.map(work => (
                    <div
                        key={work.slug}
                        role="button"
                        tabIndex={0}
                        className="music-song asmr-work-row"
                        onClick={() => handlePlay(work)}
                        onKeyDown={e => {
                            if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                handlePlay(work);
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
                                {[cvBySlug[work.slug], asmr18SectionLabel(work.section), asmr18DateLabel(work.date)].filter(Boolean).join(" · ")}
                            </div>
                        </div>
                        <div className="asmr-work-expand">
                            <button
                                type="button"
                                className="asmr-work-play"
                                aria-label={`播放 ${work.title}`}
                                onClick={e => { e.stopPropagation(); handlePlay(work); }}
                            >
                                <Play size={13} fill="currentColor" />
                            </button>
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
