"use client";

import { Component, useState, useEffect, useCallback, useMemo, useRef, useDeferredValue, type CSSProperties, type ReactNode } from "react";
import { Trash2, Zap, Clock, Users, Archive, AlertCircle, Search, Brain, FileText, MoreHorizontal, Plus, Edit3, X, Check, ChevronRight, ChevronLeft, Filter, Heart, ListChecks, BookOpen, CalendarDays, MessageCircle, Pin, type LucideIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/modal";
import { getMemoryEventSourceTag, MEMORY_SOURCE_TAG_ORDER, MemoryTimeline } from "./memory-timeline";
import { Toggle } from "@/components/ui/form";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import type { AnchorEntry, MemoryCategory, MemoryEntry, MemoryConfig } from "@/lib/memory-types";
import {
    DEFAULT_CORE_MEMORY_PROMPT,
    DEFAULT_SUMMARIZATION_PROMPT,
    MEMORY_CATEGORY_LABELS,
    resolveMemoryCategory,
    resolveMemoryStatus,
} from "@/lib/memory-types";
import {
    loadMemoryConfig,
    saveMemoryConfig,
    loadMemoryEntriesByType,
    saveMemoryEntry,
    deleteMemoryEntry,
    deleteCharacterMemoriesByType,
    getMemoryCountByType,
    getLastCoreSummarizedTimestamp,
    setLastCoreSummarizedTimestamp,
    loadAnchors,
    saveAnchor,
    deleteAnchor,
    deleteAutoAnchors,
    deleteCharacterAnchors,
} from "@/lib/memory-storage";
import { hydrateChatStorage } from "@/lib/chat-storage";
import { getNativeTimelineEntryKey, hideNativeTimelineEntries, loadNativeTimelineAsync, filterTimelineByAllowedSources, type NativeTimelineEntry } from "@/lib/short-term-assembler";
import { SHORT_MEMORY_CHANGED } from "@/lib/short-term-memory-records";
import { runChunkedSummarization } from "@/lib/memory-summarizer";
import { getMemoryScoreBreakdown } from "@/lib/memory-service";
import { runIncrementalCoreRebuild } from "@/lib/core-memory-builder";
import { formatMemoryTimestamp } from "@/lib/memory-injector";
import { resolveAuxiliaryApiConfig, resolveUserIdentity } from "@/lib/settings-storage";
import { generateEmbedding, resolveEmbeddingModel } from "@/lib/memory-embedding";
import { BINDING_ACCENTS } from "@/lib/ui-accent-colors";
import { MemoryRepairDialog } from "./memory-repair-dialog";
import { entriesForMemoryTab } from "@/lib/short-term-memory-repair";

type MemoryView = "list" | "detail" | "settings";
type MemoryTab = "short" | "shared" | "long";
type MemoryBudgetKey = "shortTermTokenBudget" | "coreMemoryTokenBudget" | "longTermTokenBudget";

const MEMORY_TOKEN_BUDGET_MAX = 100000;
const MEMORY_TOKEN_BUDGET_MIN: Record<MemoryBudgetKey, number> = {
    shortTermTokenBudget: 1000,
    coreMemoryTokenBudget: 100,
    longTermTokenBudget: 200,
};
const MEMORY_TOKEN_BUDGET_STEP: Record<MemoryBudgetKey, number> = {
    shortTermTokenBudget: 5000,
    coreMemoryTokenBudget: 1000,
    longTermTokenBudget: 1000,
};
const MANUAL_MEMORY_CONTENT_LIMIT = 3000;
const ANCHOR_CONTENT_LIMIT = 500;
// 详情页时间线最多解析渲染的条数：全量历史可能有几万条，
// 一次性解析+渲染会把 iOS Safari 的单页内存顶爆（灰屏杀页）
const MEMORY_TIMELINE_ENTRY_CAP = 2000;

/** 详情页兜底：时间线渲染抛错时显示提示，而不是整页白屏 */
class MemoryDetailBoundary extends Component<{ children?: ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() {
        if (this.state.failed) {
            return <p className="text-center ts-14 mt-10 text-secondary">这一页加载出错了，返回上一页再试一次。</p>;
        }
        return this.props.children;
    }
}

type MemorySourceKey = keyof NonNullable<MemoryConfig["shortTermAllowedSources"]>;

/** 记忆来源开关：同时作用于短期上下文与长期总结 */
const MEMORY_SOURCE_OPTIONS: Array<{ key: MemorySourceKey; label: string }> = [
    { key: "chat", label: "私聊上下文" },
    { key: "group_chat", label: "群聊上下文" },
    { key: "moments", label: "朋友圈" },
    { key: "checkphone", label: "查手机" },
    { key: "diary", label: "日记簿" },
    { key: "xiaohongshu", label: "小红书" },
    { key: "interview_magazine", label: "在场访谈" },
    { key: "cocreate", label: "共创" },
    { key: "game", label: "内置小游戏" },
    { key: "story", label: "剧情小剧场" },
    { key: "vn", label: "漫卷" },
    { key: "adventure", label: "地图冒险" },
    { key: "custom_app", label: "自定义应用" },
    { key: "facing", label: "面对面" },
];

type MemoryEditorState = {
    type: MemoryEntry["type"];
    entry?: MemoryEntry;
    content: string;
    category: MemoryCategory;
    valence?: number;
    arousal?: number;
    /** 用户是否动过情绪滑杆：没动过的事件卡不写入默认情绪值。 */
    emotionTouched?: boolean;
    /** datetime-local 输入值（本地时区），保存时转换成 ISO 写入事件时间。 */
    eventAt: string;
};

type AnchorEditorState = {
    entry?: AnchorEntry;
    content: string;
    category?: MemoryCategory;
    /** datetime-local 输入值（本地时区），保存时转换成 ISO 写入 eventAt。 */
    eventAt: string;
};

/** 记忆设置页「记忆进度」的统计数据。 */
type MemoryProgress = {
    summaryCount: number;
    summarizedStart: string | null;
    summarizedEnd: string | null;
    pendingCount: number;
    pendingStart: string | null;
    pendingEnd: string | null;
    hasCore: boolean;
    coveredFrom: number | null;
    coveredTo: number | null;
    coveredUntil: string | null;
    uncoveredFrom: number | null;
    uncoveredTo: number | null;
    uncoveredStart: string | null;
    uncoveredEnd: string | null;
};

/** 分类详情页可进入的视图：情绪并入事件、待办与线索合并为「未闭环」，首页入口 8 → 6。 */
type MemoryCategoryView = MemoryCategory | "core" | "anchor" | "open";

/** 首页分类入口的图标与副标题（核心档案、锚点在前面单独渲染）。 */
const MEMORY_GRID_ITEMS: Array<{ key: MemoryCategoryView; label: string; subtitle: string; icon: LucideIcon }> = [
    { key: "relationship", label: "关系", subtitle: "关系变化与身份事件", icon: Heart },
    { key: "fact", label: "事实", subtitle: "用户的稳定信息与偏好", icon: BookOpen },
    { key: "event", label: "事件", subtitle: "日常互动与当时的情绪", icon: CalendarDays },
    { key: "open", label: "未闭环", subtitle: "未完成的约定与未收尾话题", icon: ListChecks },
];

/** 视图包含的记忆类别：事件入口连带展示情绪卡，未闭环 = 待办 + 线索。 */
const MEMORY_VIEW_CATEGORIES: Record<MemoryCategoryView, MemoryCategory[]> = {
    core: [],
    anchor: [],
    relationship: ["relationship"],
    emotion: ["emotion"],
    todo: ["todo"],
    fact: ["fact"],
    event: ["event", "emotion"],
    thread: ["thread"],
    open: ["todo", "thread"],
};

/** 视图标题：未闭环是待办与线索合并后的名字。 */
function memoryViewLabel(view: MemoryCategoryView): string {
    if (view === "core") return "核心档案";
    if (view === "anchor") return "锚点";
    if (view === "open") return "未闭环";
    return MEMORY_CATEGORY_LABELS[view];
}

/** 新增/编辑记忆的类别选项：情绪并入事件，待办与线索合并为「未闭环」。 */
const MEMORY_EDITOR_CATEGORY_OPTIONS: Array<{ key: "relationship" | "fact" | "event" | "open"; label: string }> = [
    { key: "relationship", label: "关系" },
    { key: "fact", label: "事实" },
    { key: "event", label: "事件" },
    { key: "open", label: "未闭环" },
];

/** 「未闭环」再分待办与线索，数据仍按两类保存。 */
const MEMORY_EDITOR_OPEN_OPTIONS: Array<{ key: MemoryCategory; label: string }> = [
    { key: "todo", label: "待办" },
    { key: "thread", label: "线索" },
];

const memorySettingsIconStyle = (color: string): CSSProperties => ({
    "--icon-color": color,
} as CSSProperties);

/** 情绪值展示：带正负号，保留一位小数。 */
function formatValence(value: number | undefined): string {
    const safe = typeof value === "number" && Number.isFinite(value) ? value : 0;
    return `${safe >= 0 ? "+" : ""}${safe.toFixed(1)}`;
}

/** 记忆的事件时间（ISO）；核心档案显示它覆盖到的最新记忆事件时间，缺失时回退记录/创建时间。 */
function memoryEventTime(entry: MemoryEntry): string {
    if (entry.type === "core") {
        return entry.eventEndAt || entry.eventStartAt || entry.recordedAt || entry.createdAt;
    }
    return entry.eventStartAt || entry.recordedAt || entry.createdAt;
}

/** 卡片头部的日期展示：优先事件时间，无法解析时回退相对时间。 */
function memoryEventTimeLabel(entry: MemoryEntry): string {
    return formatMemoryTimestamp(memoryEventTime(entry)) ?? relativeTime(entry.createdAt);
}

/** 锚点的时间展示：自动锚点取来源记忆的事件时间，手写锚点回退创建时间。 */
function anchorTimeLabel(anchor: AnchorEntry): string {
    return formatMemoryTimestamp(anchor.eventAt || anchor.createdAt) ?? relativeTime(anchor.createdAt);
}

/** ISO 时间转 datetime-local 输入值（本地时区）。 */
function toDateTimeLocal(iso?: string): string {
    const date = iso ? new Date(iso) : new Date();
    if (Number.isNaN(date.getTime())) return "";
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 记忆进度里的起止区间：起止都缺失时显示占位符。 */
function formatProgressRange(start?: string | null, end?: string | null): string {
    const from = formatMemoryTimestamp(start ?? null);
    const to = formatMemoryTimestamp(end ?? null);
    if (!from && !to) return "—";
    if (!from || !to || from === to) return from ?? to ?? "—";
    return `${from} ~ ${to}`;
}

/** 把记忆总结批次的起止序号格式化成「第 X 次」或「第 X–Y 次」。 */
function formatSummaryOrdinal(from?: number | null, to?: number | null): string {
    if (!from || !to) return "无";
    return from === to ? `第 ${from} 次` : `第 ${from}–${to} 次`;
}

/** 手写或手动改写的记忆，不计入自动总结次数。 */
function isManualMemoryRecord(entry: MemoryEntry): boolean {
    const origin = String(entry.metadata?.origin ?? "");
    return origin === "user_manual" || origin === "user_edited" || entry.id.includes("_manual_");
}

/** 情绪值（valence）的文字档位。 */
function describeValence(value: number | undefined): string {
    const safe = typeof value === "number" && Number.isFinite(value) ? value : 0;
    if (safe <= -0.6) return "强烈负面";
    if (safe <= -0.2) return "负面";
    if (safe < 0.2) return "平静";
    if (safe < 0.6) return "正面";
    return "强烈正面";
}

/** 情绪强度（arousal）的文字档位。 */
function describeArousal(value: number | undefined): string {
    const safe = typeof value === "number" && Number.isFinite(value) ? value : 0;
    if (safe <= 0.25) return "轻微";
    if (safe <= 0.5) return "中等";
    if (safe <= 0.75) return "较强";
    return "强烈";
}

/** 短期/共享事件首屏只取最新的 N 条，避免一次性渲染过多卡片。 */
function takeNewestTimeline(entries: NativeTimelineEntry[], count: number): NativeTimelineEntry[] {
    return entries.length > count ? entries.slice(entries.length - count) : entries;
}

function MemorySettingsIcon({ icon: Icon, color }: { icon: LucideIcon; color: string }) {
    return (
        <span className="card-icon" style={memorySettingsIconStyle(color)}>
            <Icon size={22} strokeWidth={1.75} />
        </span>
    );
}

function MemorySettingsNumberItem({
    icon,
    color,
    label,
    desc,
    value,
    min,
    max,
    step,
    onChange,
}: {
    icon: LucideIcon;
    color: string;
    label: string;
    desc: string;
    value: number;
    min: number;
    max: number;
    step: number;
    onChange: (value: number) => void;
}) {
    const [draft, setDraft] = useState(String(value));
    useEffect(() => { setDraft(String(value)); }, [value]);

    const commit = () => {
        const parsed = Number(draft);
        if (!Number.isFinite(parsed)) {
            setDraft(String(value));
            return;
        }
        const clamped = Math.min(max, Math.max(min, Math.round(parsed)));
        setDraft(String(clamped));
        if (clamped !== value) onChange(clamped);
    };

    return (
        <div className="menu-item memory-slider-item">
            <div className="memory-slider-header">
                <MemorySettingsIcon icon={icon} color={color} />
                <div className="menu-label-group">
                    <span className="menu-label">{label}</span>
                    <span className="menu-desc">{desc}</span>
                </div>
                <input
                    type="number"
                    inputMode="numeric"
                    className="ui-input memory-settings-input"
                    value={draft}
                    min={min}
                    max={max}
                    step={step}
                    onChange={e => setDraft(e.target.value)}
                    onBlur={commit}
                    onKeyDown={e => {
                        if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    aria-label={label}
                />
            </div>
        </div>
    );
}

function relativeTime(isoStr: string): string {
    const diff = Date.now() - new Date(isoStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "刚刚";
    if (mins < 60) return `${mins}分钟前`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}小时前`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}天前`;
    const weeks = Math.floor(days / 7);
    if (weeks < 4) return `${weeks}周前`;
    return `${Math.floor(days / 30)}个月前`;
}

type CharacterMemoryInfo = {
    character: Character;
    longTermCount: number;
    coreCount: number;
    shortTermCount: number;
};

type Props = {
    view: MemoryView;
    selectedCharId?: string;
    onSelectChar: (charId: string) => void;
    onNotice?: (msg: string) => void;
    filterOpen?: boolean;
    onFilterOpenChange?: (open: boolean) => void;
    onFilterStateChange?: (state: { visible: boolean; activeCount: number; bulkDeleteVisible: boolean; bulkSelecting: boolean }) => void;
    bulkDeleteRequest?: number;
    /** 注册页面内部的返回拦截：先关闭类别详情等子视图，再交给外层返回。 */
    onBackInterceptor?: (handler: (() => boolean) | null) => void;
    /** 通知外层当前是否处于类别详情等内部子视图。 */
    onSubViewChange?: (open: boolean) => void;
};

/** 保证至少有一份当前核心档案：最新一份被删除时，自动启用剩下最新的一份。 */
async function ensureActiveCore(characterId: string, entries: MemoryEntry[]): Promise<MemoryEntry[]> {
    if (!characterId || entries.length === 0 || entries.some(entry => resolveMemoryStatus(entry) === "active")) {
        return entries;
    }
    const newest = [...entries].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
    const revived: MemoryEntry = {
        ...newest,
        status: "active",
        updatedAt: new Date().toISOString(),
        metadata: { ...(newest.metadata ?? {}), supersededBy: undefined },
    };
    try {
        await saveMemoryEntry(revived);
        // 水位线跟随重新启用的档案，避免进度和下次总结跳过它未覆盖的记忆。
        setLastCoreSummarizedTimestamp(characterId, revived.eventEndAt ?? revived.eventStartAt ?? revived.createdAt);
        return entries.map(entry => entry.id === newest.id ? revived : entry);
    } catch (error) {
        console.warn("[MemoryBank] Failed to revive previous core archive:", error);
        return entries;
    }
}

export function MemoryBankPage({
    view,
    selectedCharId,
    onSelectChar,
    onNotice,
    filterOpen = false,
    onFilterOpenChange,
    onFilterStateChange,
    bulkDeleteRequest = 0,
    onBackInterceptor,
    onSubViewChange,
}: Props) {
    const [config, setConfig] = useState<MemoryConfig>(loadMemoryConfig);
    const [characters, setCharacters] = useState<CharacterMemoryInfo[]>([]);
    const [activeTab, setActiveTab] = useState<MemoryTab>("long");
    const [coreEntries, setCoreEntries] = useState<MemoryEntry[]>([]);
    const [longTermEntries, setLongTermEntries] = useState<MemoryEntry[]>([]);
    const [shortTermEvents, setShortTermEvents] = useState<NativeTimelineEntry[]>([]);
    const [sharedEvents, setSharedEvents] = useState<NativeTimelineEntry[]>([]);
    const [shortVisibleCount, setShortVisibleCount] = useState(20);
    const [sharedVisibleCount, setSharedVisibleCount] = useState(20);
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [summarizing, setSummarizing] = useState(false);
    const [summaryProgress, setSummaryProgress] = useState<{ done: number; total: number } | null>(null);
    const [rebuildingCore, setRebuildingCore] = useState(false);
    const [coreRebuildProgress, setCoreRebuildProgress] = useState<{ done: number; total: number } | null>(null);
    const [editingPrompt, setEditingPrompt] = useState<string | null>(null);
    const [editingCorePrompt, setEditingCorePrompt] = useState<string | null>(null);
    const [confirmDeleteEntryId, setConfirmDeleteEntryId] = useState<string | null>(null);
    const [confirmClearAll, setConfirmClearAll] = useState(false);
    const [pickedCharId, setPickedCharId] = useState<string | null>(null);
    const [entryMenuId, setEntryMenuId] = useState<string | null>(null);
    const [memoryEditor, setMemoryEditor] = useState<MemoryEditorState | null>(null);
    const [savingMemory, setSavingMemory] = useState(false);
    const [anchors, setAnchors] = useState<AnchorEntry[]>([]);
    const [memoryProgress, setMemoryProgress] = useState<MemoryProgress | null>(null);
    const [anchorEditor, setAnchorEditor] = useState<AnchorEditorState | null>(null);
    const [anchorMenuId, setAnchorMenuId] = useState<string | null>(null);
    const [savingAnchor, setSavingAnchor] = useState(false);
    const [confirmDeleteAnchorId, setConfirmDeleteAnchorId] = useState<string | null>(null);
    const [confirmClearCategory, setConfirmClearCategory] = useState<null | "core" | "anchor">(null);
    const [categoryView, setCategoryView] = useState<MemoryCategoryView | null>(null);
    const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
    const [offlinePickerOpen, setOfflinePickerOpen] = useState(false);
    const [activeTimelineTags, setActiveTimelineTags] = useState<Set<string>>(new Set());
    const [bulkSelectMode, setBulkSelectMode] = useState(false);
    const [selectedTimelineIds, setSelectedTimelineIds] = useState<Set<string>>(new Set());
    const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
    const [search, setSearch] = useState("");
    const [repairOpen, setRepairOpen] = useState(false);
    useEffect(() => { setRepairOpen(false); }, [view, selectedCharId, activeTab]);
    // 类别详情/锚点详情是页面内部子视图：返回时先退回类别卡片页，而不是直接回角色列表。
    useEffect(() => {
        if (!onBackInterceptor) return;
        onBackInterceptor(() => {
            if (view !== "detail" || !categoryView) return false;
            setCategoryView(null);
            setExpandedId(null);
            setEntryMenuId(null);
            setAnchorMenuId(null);
            return true;
        });
        return () => onBackInterceptor(null);
    }, [view, categoryView, onBackInterceptor]);
    // 类别详情/锚点详情打开时，外层标题栏让位给子视图自己的头部。
    useEffect(() => {
        onSubViewChange?.(view === "detail" && Boolean(categoryView));
        return () => onSubViewChange?.(false);
    }, [view, categoryView, onSubViewChange]);
    const query = useDeferredValue(search.trim().toLocaleLowerCase());
    const detailRequest = useRef(0);
    const progressRequest = useRef(0);
    const matchesSearch = (text: string) => !query || text.toLocaleLowerCase().includes(query);
    const searchEvents = (events: NativeTimelineEntry[]) => events.filter(event => matchesSearch([
        event.content, getMemoryEventSourceTag(event), event.groupName, event.userNickname,
        event.customAppName, selectedChar?.name,
    ].filter(Boolean).join(" "))).slice(-MEMORY_TIMELINE_ENTRY_CAP);

    const disabledSourceCount = MEMORY_SOURCE_OPTIONS
        .filter(source => (config.shortTermAllowedSources ?? {})[source.key] === false).length;

    // Resolve selected character object from ID
    const selectedChar = useMemo(() => selectedCharId
        ? characters.find(item => item.character.id === selectedCharId)?.character ?? null
        : null, [characters, selectedCharId]);

    // 长期记忆的来源事件：从已加载的短期/共享事件里按 id 查找。
    const timelineEventMap = useMemo(() => {
        const map = new Map<string, NativeTimelineEntry>();
        for (const event of shortTermEvents) map.set(event.id, event);
        for (const event of sharedEvents) map.set(event.id, event);
        return map;
    }, [shortTermEvents, sharedEvents]);

    const filterEvents = activeTab === "shared" ? sharedEvents : shortTermEvents;
    const timelineTagCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const event of filterEvents) {
            const tag = getMemoryEventSourceTag(event);
            counts.set(tag, (counts.get(tag) || 0) + 1);
        }
        return Array.from(counts.entries()).sort((a, b) =>
            MEMORY_SOURCE_TAG_ORDER.indexOf(a[0]) - MEMORY_SOURCE_TAG_ORDER.indexOf(b[0]));
    }, [filterEvents]);

    const timelineFilterVisible = view === "detail" && (activeTab === "short" || activeTab === "shared");

    useEffect(() => {
        onFilterStateChange?.({
            visible: timelineFilterVisible,
            activeCount: activeTimelineTags.size,
            bulkDeleteVisible: timelineFilterVisible && filterEvents.length > 0,
            bulkSelecting: bulkSelectMode,
        });
    }, [activeTimelineTags.size, bulkSelectMode, filterEvents.length, onFilterStateChange, timelineFilterVisible]);

    useEffect(() => {
        if (!bulkDeleteRequest || !timelineFilterVisible || filterEvents.length === 0) return;
        setBulkSelectMode(true);
        setSelectedTimelineIds(new Set());
        onFilterOpenChange?.(false);
    }, [bulkDeleteRequest, filterEvents.length, onFilterOpenChange, timelineFilterVisible]);

    useEffect(() => {
        setActiveTimelineTags(new Set());
        setBulkSelectMode(false);
        setSelectedTimelineIds(new Set());
        setConfirmBulkDelete(false);
        onFilterOpenChange?.(false);
    }, [activeTab, onFilterOpenChange, selectedCharId]);

    const loadCharacterList = useCallback(async (isCancelled?: () => boolean) => {
        const allChars = loadCharacters();
        setCharacters(previous => {
            const byId = new Map(previous.map(item => [item.character.id, item]));
            return allChars.map(character => ({ ...(byId.get(character.id)
                || { longTermCount: 0, coreCount: 0, shortTermCount: 0 }), character }));
        });
        // 列表先绘制；后台仅查询计数，不为所有角色组装完整聊天时间线。
        await new Promise(resolve => setTimeout(resolve, 0));
        for (const char of allChars) {
            if (isCancelled?.()) return;
            try {
                const [longTermCount, coreCount] = await Promise.all([
                    getMemoryCountByType(char.id, "long_term"),
                    getMemoryCountByType(char.id, "core"),
                ]);
                if (isCancelled?.()) return;
                setCharacters(previous => previous.map(item => item.character.id === char.id
                    ? { ...item, longTermCount, coreCount } : item));
            } catch { /* 数据库失败不阻止打开角色 */ }
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        void loadCharacterList(() => cancelled);
        return () => { cancelled = true; };
    }, [loadCharacterList]);

    // Load detail data when entering detail view
    const loadDetailData = useCallback(async (charId: string) => {
        const request = ++detailRequest.current;
        setLoading(true);
        setShortTermEvents([]);
        setSharedEvents([]);
        setShortVisibleCount(20);
        setSharedVisibleCount(20);
        try {
            await new Promise(resolve => setTimeout(resolve, 0));
            await hydrateChatStorage();
            const [core, lt, anchorList] = await Promise.all([
                loadMemoryEntriesByType(charId, "core"),
                loadMemoryEntriesByType(charId, "long_term"),
                loadAnchors(charId),
            ]);
            if (request !== detailRequest.current) return;
            setCoreEntries(await ensureActiveCore(charId, core));
            setLongTermEntries(lt);
            // 旧自动锚点可能没存事件时间，按来源记忆Id回填，避免显示成生成时间。
            setAnchors(anchorList.map(anchor => {
                if (anchor.eventAt || anchor.source !== "auto" || !anchor.sourceMemoryId) return anchor;
                const source = lt.find(entry => entry.id === anchor.sourceMemoryId);
                if (!source) return anchor;
                return { ...anchor, eventAt: source.eventStartAt ?? source.recordedAt ?? source.createdAt };
            }));
        } catch {
            if (request !== detailRequest.current) return;
            setCoreEntries([]);
            setLongTermEntries([]);
            setAnchors([]);
        }
        const allTimeline = await loadNativeTimelineAsync(charId).catch(error => {
            console.error("[MemoryBank] Timeline load failed:", error);
            return [];
        });
        if (request !== detailRequest.current) return;
        // 搜索覆盖完整记录，仅在渲染匹配结果时限制卡片数。
        const timeline = allTimeline;
        setCharacters(previous => previous.map(item => item.character.id === charId
            ? { ...item, shortTermCount: allTimeline.length } : item));
        setShortTermEvents(entriesForMemoryTab(timeline, "short"));
        setSharedEvents(entriesForMemoryTab(timeline, "shared"));
        setLoading(false);
    }, []);

    // Reload detail data when view changes to detail
    useEffect(() => {
        if (view === "detail" && selectedCharId) {
            setActiveTab("long");
            setExpandedId(null);
            setCategoryView(null);
            loadDetailData(selectedCharId);
        }
        return () => { detailRequest.current++; };
    }, [view, selectedCharId, loadDetailData]);

    // 外部写入短期记忆（如日记簿共鸣写入）后自动重载当前详情
    useEffect(() => {
        const onChanged = (event: Event) => {
            const characterId = (event as CustomEvent<{ characterId?: string }>).detail?.characterId;
            if (view === "detail" && selectedCharId && (!characterId || characterId === selectedCharId)) {
                loadDetailData(selectedCharId);
            }
        };
        window.addEventListener(SHORT_MEMORY_CHANGED, onChanged);
        return () => window.removeEventListener(SHORT_MEMORY_CHANGED, onChanged);
    }, [view, selectedCharId, loadDetailData]);

    const loadMemoryProgress = useCallback(async (charId: string) => {
        const request = ++progressRequest.current;
        try {
            await hydrateChatStorage();
            const [core, longTerm] = await Promise.all([
                loadMemoryEntriesByType(charId, "core"),
                loadMemoryEntriesByType(charId, "long_term"),
            ]);
            const timeline = filterTimelineByAllowedSources(
                await loadNativeTimelineAsync(charId).catch(() => []),
                loadMemoryConfig().shortTermAllowedSources,
            );
            if (request !== progressRequest.current) return;
            // 若当前核心档案被删除，先按保留记录恢复最新一份再统计。
            const normalizedCore = await ensureActiveCore(charId, core);
            // 与记忆页默认展示保持一致：只统计 active 记忆和已解决的待办。
            const entries = longTerm.filter(entry => {
                const status = resolveMemoryStatus(entry);
                return status === "active" || (status === "resolved" && resolveMemoryCategory(entry) === "todo");
            });
            const startOf = (entry: MemoryEntry) => entry.eventStartAt ?? entry.recordedAt ?? entry.createdAt;
            const endOf = (entry: MemoryEntry) => entry.eventEndAt ?? startOf(entry);
            // 现有总结实际覆盖到的最新事件时间。
            const summarizedEnd = entries
                .map(endOf)
                .sort()
                .pop() ?? null;
            const summarizedStart = entries
                .map(startOf)
                .sort()[0] ?? null;
            const summaryEndMs = summarizedEnd ? Date.parse(summarizedEnd) : NaN;
            const pending = timeline
                .filter(event => !Number.isFinite(summaryEndMs) || Date.parse(event.timestamp) > summaryEndMs)
                .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
            const activeCore = normalizedCore
                .filter(entry => resolveMemoryStatus(entry) === "active")
                .sort((a, b) => String(b.updatedAt ?? b.createdAt).localeCompare(String(a.updatedAt ?? a.createdAt)))[0];
            const coreUntil = getLastCoreSummarizedTimestamp(charId) ?? activeCore?.eventEndAt ?? null;
            const coreLimitMs = coreUntil ? Date.parse(coreUntil) : NaN;
            // 核心档案与锚点按「记忆总结批次」统计：同一批自动总结的 createdAt 相同。
            const autoLongTerm = longTerm.filter(entry => !isManualMemoryRecord(entry));
            const batchMap = new Map<string, MemoryEntry[]>();
            for (const entry of autoLongTerm) {
                const list = batchMap.get(entry.createdAt);
                if (list) list.push(entry);
                else batchMap.set(entry.createdAt, [entry]);
            }
            const batches = [...batchMap.entries()]
                .sort((a, b) => a[0].localeCompare(b[0]))
                .map(([, list]) => ({
                    start: list.map(startOf).sort()[0] ?? null,
                    end: list.map(endOf).sort().pop() ?? null,
                }));
            const coveredOrdinals: number[] = [];
            const uncoveredOrdinals: number[] = [];
            const uncoveredStarts: string[] = [];
            const uncoveredEnds: string[] = [];
            batches.forEach((batch, index) => {
                const endMs = batch.end ? Date.parse(batch.end) : NaN;
                if (Number.isFinite(coreLimitMs) && Number.isFinite(endMs) && endMs <= coreLimitMs) {
                    coveredOrdinals.push(index + 1);
                    return;
                }
                uncoveredOrdinals.push(index + 1);
                if (batch.start) uncoveredStarts.push(batch.start);
                if (batch.end) uncoveredEnds.push(batch.end);
            });
            if (request !== progressRequest.current) return;
            setMemoryProgress({
                summaryCount: batchMap.size,
                summarizedStart,
                summarizedEnd,
                pendingCount: pending.length,
                pendingStart: pending[0]?.timestamp ?? null,
                pendingEnd: pending[pending.length - 1]?.timestamp ?? null,
                hasCore: Boolean(activeCore),
                coveredFrom: coveredOrdinals[0] ?? null,
                coveredTo: coveredOrdinals[coveredOrdinals.length - 1] ?? null,
                coveredUntil: coreUntil,
                uncoveredFrom: uncoveredOrdinals[0] ?? null,
                uncoveredTo: uncoveredOrdinals[uncoveredOrdinals.length - 1] ?? null,
                uncoveredStart: uncoveredStarts.sort()[0] ?? null,
                uncoveredEnd: uncoveredEnds.sort().pop() ?? null,
            });
        } catch (error) {
            console.warn("[MemoryBank] Load memory progress failed:", error);
            if (request === progressRequest.current) setMemoryProgress(null);
        }
    }, []);

    // Load progress statistics when entering the settings page.
    useEffect(() => {
        if (view !== "settings" || !selectedCharId) {
            progressRequest.current++;
            setMemoryProgress(null);
            return;
        }
        void loadMemoryProgress(selectedCharId);
    }, [view, selectedCharId, loadMemoryProgress]);

    // Reset editing prompt when leaving settings
    useEffect(() => {
        if (view !== "settings") {
            setEditingPrompt(null);
            setEditingCorePrompt(null);
        }
    }, [view]);

    const handleSelectChar = (char: Character) => {
        onSelectChar(char.id);
    };

    const handleDeleteEntry = async (id: string) => {
        const wasCore = coreEntries.some(entry => entry.id === id);
        await deleteMemoryEntry(id);
        if (selectedCharId) {
            await deleteAutoAnchors(selectedCharId, [id]);
            setAnchors(prev => prev.filter(anchor => !(anchor.source === "auto" && anchor.sourceMemoryId === id)));
        }
        let nextCoreEntries = coreEntries.filter(entry => entry.id !== id);
        if (wasCore && selectedCharId) {
            nextCoreEntries = await ensureActiveCore(selectedCharId, nextCoreEntries);
        }
        setCoreEntries(nextCoreEntries);
        setLongTermEntries(prev => prev.filter(e => e.id !== id));
        setEntryMenuId(null);
        loadCharacterList();
    };

    const handleClearEntries = async (type: "core" | "long_term") => {
        if (!selectedCharId) return;
        await deleteCharacterMemoriesByType(selectedCharId, type);
        if (type === "core") {
            setCoreEntries([]);
            // 清空核心档案后重置水位线，下次总结会从最旧的记忆重新建立。
            setLastCoreSummarizedTimestamp(selectedCharId, "");
        } else {
            setLongTermEntries([]);
            // 清空长期记忆后，自动锚点也一并消失；手写锚点保留。
            setAnchors(prev => prev.filter(anchor => anchor.source !== "auto"));
        }
        loadCharacterList();
    };

    const handleClearAnchors = async () => {
        if (!selectedCharId) return;
        await deleteCharacterAnchors(selectedCharId);
        setAnchors([]);
    };

    const toggleTimelineCluster = useCallback((eventIds: string[]) => {
        setSelectedTimelineIds(previous => {
            const next = new Set(previous);
            const allSelected = eventIds.every(id => next.has(id));
            for (const id of eventIds) {
                if (allSelected) next.delete(id);
                else next.add(id);
            }
            return next;
        });
    }, []);

    const cancelBulkSelect = useCallback(() => {
        setBulkSelectMode(false);
        setSelectedTimelineIds(new Set());
        setConfirmBulkDelete(false);
    }, []);

    const handleBulkDeleteTimeline = useCallback(() => {
        if (!selectedCharId || selectedTimelineIds.size === 0) return;
        const selectedEntries = filterEvents.filter(event => selectedTimelineIds.has(getNativeTimelineEntryKey(event)));
        const removed = hideNativeTimelineEntries(selectedCharId, selectedEntries);
        cancelBulkSelect();
        loadDetailData(selectedCharId);
        onNotice?.(removed > 0 ? `已从短期记忆中删除 ${removed} 条记录` : "所选记录已不在短期记忆中");
    }, [cancelBulkSelect, filterEvents, loadDetailData, onNotice, selectedCharId, selectedTimelineIds]);

    const showNotice = (msg: string) => {
        onNotice?.(msg);
    };

    /** 现有总结实际覆盖到的最新事件时间；没有记忆时返回 undefined（视为全部未总结）。 */
    const getSummarizedThrough = async (characterId: string): Promise<string | undefined> => {
        const entries = await loadMemoryEntriesByType(characterId, "long_term");
        const times = entries
            .map(entry => entry.eventEndAt ?? entry.eventStartAt ?? entry.recordedAt ?? entry.createdAt)
            .filter((value): value is string => Boolean(value))
            .sort();
        return times[times.length - 1];
    };

    const runManualSummary = async (sinceTimestamp: string | undefined) => {
        if (!selectedCharId || summarizing) return;
        setSummarizing(true);
        setSummaryProgress(null);
        try {
            const result = await runChunkedSummarization(selectedCharId, selectedChar?.name ?? "", {
                sinceTimestamp,
                onProgress: (done, total) => setSummaryProgress({ done, total }),
            });
            if (result.success) {
                const detail = result.batches ? `（${result.batches} 批，写入 ${result.savedCount ?? 0} 条）` : "";
                showNotice(result.error ? `${result.error}${detail}` : `总结完成${detail}`);
                loadDetailData(selectedCharId);
                loadCharacterList();
                if (view === "settings") void loadMemoryProgress(selectedCharId);
            } else {
                showNotice(result.error || "总结失败");
            }
        } catch (err) {
            console.error("[MemoryBank] Manual summarize failed:", err);
            showNotice("总结失败: " + String(err));
        } finally {
            setSummarizing(false);
            setSummaryProgress(null);
        }
    };

    /** 手动总结：按记忆总结间隔与每日结束时间点，从最旧开始总结尚未总结的记忆。 */
    const handleManualSummarize = async () => {
        if (!selectedCharId || summarizing) return;
        // 以记忆库实际覆盖到的时间为准（清空记忆后 watermark 可能仍停留在旧位置）。
        const sinceTimestamp = await getSummarizedThrough(selectedCharId);
        void runManualSummary(sinceTimestamp);
    };

    const handleManualRebuildCore = async () => {
        if (!selectedCharId || rebuildingCore) return;
        setRebuildingCore(true);
        setCoreRebuildProgress(null);
        try {
            const result = await runIncrementalCoreRebuild(selectedCharId, selectedChar?.name ?? "", (done, total) => {
                setCoreRebuildProgress({ done, total });
            });
            if (result.success) {
                const versionText = result.versions ? `，更新 ${result.versions} 个版本` : "";
                const anchorText = result.anchorCount !== undefined ? `，锚点 ${result.anchorCount} 条` : "";
                const anchorError = result.anchorError ? `（锚点生成失败：${result.anchorError}）` : "";
                const warning = result.error ? `（${result.error}）` : "";
                showNotice(`核心档案已更新${versionText}${anchorText}${anchorError}${warning}`);
                loadDetailData(selectedCharId);
                loadCharacterList();
                if (view === "settings") void loadMemoryProgress(selectedCharId);
            } else {
                showNotice(result.error || "核心档案重建失败");
            }
        } catch (err) {
            console.error("[MemoryBank] Manual core rebuild failed:", err);
            showNotice("核心档案重建失败: " + String(err));
        } finally {
            setRebuildingCore(false);
            setCoreRebuildProgress(null);
        }
    };

    const saveBudget = (key: MemoryBudgetKey, value: number) => {
        if (!Number.isFinite(value)) return;
        const min = MEMORY_TOKEN_BUDGET_MIN[key];
        const nextValue = Math.min(MEMORY_TOKEN_BUDGET_MAX, Math.max(min, Math.round(value)));
        const next = { ...config, [key]: nextValue };
        setConfig(next);
        saveMemoryConfig(next);
    };

    const saveInterval = (value: number) => {
        if (!Number.isFinite(value)) return;
        const nextValue = Math.min(30, Math.max(1, Math.round(value)));
        const next = { ...config, summarizationIntervalDays: nextValue };
        setConfig(next);
        saveMemoryConfig(next);
    };

    const saveCutoffHour = (value: number) => {
        if (!Number.isFinite(value)) return;
        const nextValue = Math.min(23, Math.max(0, Math.round(value)));
        const next = { ...config, summarizationDayCutoffHour: nextValue };
        setConfig(next);
        saveMemoryConfig(next);
    };

    const saveCoreInterval = (value: number) => {
        if (!Number.isFinite(value)) return;
        const nextValue = Math.min(20, Math.max(1, Math.round(value)));
        const next = { ...config, coreSummarizationInterval: nextValue };
        setConfig(next);
        saveMemoryConfig(next);
    };

    // ── Prompt editing ──
    const handleSavePrompt = () => {
        if (editingPrompt === null) return;
        const next = { ...config, summarizationPrompt: editingPrompt };
        setConfig(next);
        saveMemoryConfig(next);
        showNotice("提示词已保存");
    };

    const handleResetPrompt = () => {
        setEditingPrompt(DEFAULT_SUMMARIZATION_PROMPT);
        const next = { ...config, summarizationPrompt: DEFAULT_SUMMARIZATION_PROMPT };
        setConfig(next);
        saveMemoryConfig(next);
        showNotice("已恢复默认提示词");
    };

    const handleSaveCorePrompt = () => {
        if (editingCorePrompt === null) return;
        const next = { ...config, coreMemoryPrompt: editingCorePrompt };
        setConfig(next);
        saveMemoryConfig(next);
        showNotice("核心档案提示词已保存");
    };

    const handleResetCorePrompt = () => {
        setEditingCorePrompt(DEFAULT_CORE_MEMORY_PROMPT);
        const next = { ...config, coreMemoryPrompt: DEFAULT_CORE_MEMORY_PROMPT };
        setConfig(next);
        saveMemoryConfig(next);
        showNotice("核心档案提示词已恢复默认");
    };

    const createManualMemoryId = (type: MemoryEntry["type"]) => (
        `mem_${type === "core" ? "core" : "lt"}_manual_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    );

    const isManualMemoryEntry = (entry: MemoryEntry) => {
        const origin = String(entry.metadata?.origin ?? "");
        return origin === "user_manual" || origin === "user_edited" || entry.id.includes("_manual_");
    };

    const maybeBuildManualMemoryEmbedding = async (type: MemoryEntry["type"], content: string): Promise<number[] | undefined> => {
        if (type !== "long_term" || !config.vectorRecallEnabled) return undefined;
        const embeddingApiConfig = resolveAuxiliaryApiConfig("embeddingApiConfigId");
        if (!embeddingApiConfig || !resolveEmbeddingModel(embeddingApiConfig)) return undefined;
        try {
            return await generateEmbedding(content, embeddingApiConfig) ?? undefined;
        } catch {
            return undefined;
        }
    };

    const openCreateMemoryEditor = (type: MemoryEntry["type"], category?: MemoryCategory) => {
        setEntryMenuId(null);
        setMemoryEditor({
            type,
            content: "",
            category: type === "core" ? "relationship" : (category ?? "event"),
            valence: 0,
            arousal: 0.5,
            eventAt: toDateTimeLocal(),
        });
    };

    const openEditMemoryEditor = (entry: MemoryEntry) => {
        setEntryMenuId(null);
        setMemoryEditor({
            type: entry.type,
            entry,
            content: entry.content,
            category: resolveMemoryCategory(entry),
            valence: entry.valence ?? 0,
            arousal: entry.arousal ?? 0.5,
            eventAt: toDateTimeLocal(entry.eventStartAt ?? entry.recordedAt ?? entry.createdAt),
        });
    };

    /** 待办「已解决 / 未解决」互相切换。 */
    const handleToggleResolved = async (entry: MemoryEntry) => {
        const nextStatus = resolveMemoryStatus(entry) === "resolved" ? "active" : "resolved";
        const next: MemoryEntry = { ...entry, status: nextStatus, updatedAt: new Date().toISOString() };
        try {
            await saveMemoryEntry(next);
            setLongTermEntries(prev => prev.map(item => item.id === entry.id ? next : item));
            setEntryMenuId(null);
        } catch (error) {
            showNotice("操作失败: " + String(error));
        }
    };

    const handleSaveAnchor = async () => {
        if (!selectedCharId || !anchorEditor || savingAnchor) return;
        const content = anchorEditor.content.trim();
        if (!content) {
            showNotice("锚点内容不能为空");
            return;
        }
        if (content.length > ANCHOR_CONTENT_LIMIT) {
            showNotice(`锚点内容请控制在 ${ANCHOR_CONTENT_LIMIT} 字以内`);
            return;
        }
        setSavingAnchor(true);
        try {
            const now = new Date().toISOString();
            const source = anchorEditor.entry;
            const parsedEventAt = anchorEditor.eventAt ? new Date(anchorEditor.eventAt) : null;
            const eventAt = parsedEventAt && !Number.isNaN(parsedEventAt.getTime())
                ? parsedEventAt.toISOString()
                : source?.eventAt;
            const anchor: AnchorEntry = source
                ? {
                    ...source,
                    content,
                    category: anchorEditor.category,
                    ...(eventAt ? { eventAt } : {}),
                    updatedAt: now,
                }
                : {
                    id: `mem_anchor_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                    characterId: selectedCharId,
                    content,
                    category: anchorEditor.category,
                    ...(eventAt ? { eventAt } : {}),
                    createdAt: now,
                    updatedAt: now,
                    order: anchors.length,
                };
            await saveAnchor(anchor);
            setAnchors(prev => source ? prev.map(item => item.id === anchor.id ? anchor : item) : [...prev, anchor]);
            setAnchorEditor(null);
            showNotice("锚点已保存");
        } catch (error) {
            showNotice("锚点保存失败: " + String(error instanceof Error ? error.message : error));
        } finally {
            setSavingAnchor(false);
        }
    };

    const handleDeleteAnchor = async (id: string) => {
        try {
            await deleteAnchor(id);
            setAnchors(prev => prev.filter(item => item.id !== id));
        } catch (error) {
            showNotice("锚点删除失败: " + String(error));
        }
    };

    const handleSaveManualMemory = async () => {
        if (!selectedCharId || !memoryEditor || savingMemory) return;
        const content = memoryEditor.content.trim();
        if (!content) {
            showNotice("记忆内容不能为空");
            return;
        }
        if (content.length > MANUAL_MEMORY_CONTENT_LIMIT) {
            showNotice(`记忆内容过长，请控制在 ${MANUAL_MEMORY_CONTENT_LIMIT} 字以内`);
            return;
        }

        setSavingMemory(true);
        try {
            const now = new Date().toISOString();
            const type = memoryEditor.type;
            const source = memoryEditor.entry;
            const category = type === "core" ? "relationship" : memoryEditor.category;
            // 情绪值挂在事件卡上：只有动过滑杆或原本就带情绪时才写入。
            const withEmotion = category === "emotion"
                || (category === "event" && (memoryEditor.emotionTouched || memoryEditor.entry?.valence !== undefined));
            const emotionFields = withEmotion
                ? {
                    valence: Math.min(1, Math.max(-1, memoryEditor.valence ?? 0)),
                    arousal: Math.min(1, Math.max(0, memoryEditor.arousal ?? 0.5)),
                }
                // 从事件改成其它类别时清掉过期的情绪值。
                : { valence: undefined, arousal: undefined };
            const contentChanged = !source || source.content.trim() !== content;
            const parsedEventAt = memoryEditor.eventAt ? new Date(memoryEditor.eventAt) : null;
            const eventAt = parsedEventAt && !Number.isNaN(parsedEventAt.getTime()) ? parsedEventAt.toISOString() : undefined;
            const embedding = type === "long_term"
                ? (contentChanged ? await maybeBuildManualMemoryEmbedding(type, content) : source?.embedding)
                : undefined;
            const entry: MemoryEntry = source
                ? {
                    ...source,
                    content,
                    embedding,
                    category,
                    ...emotionFields,
                    ...(type === "long_term" && eventAt ? { eventStartAt: eventAt } : {}),
                    updatedAt: now,
                    metadata: {
                        ...(source.metadata ?? {}),
                        origin: isManualMemoryEntry(source) ? "user_manual" : "user_edited",
                        editedByUser: true,
                    },
                }
                : {
                    id: createManualMemoryId(type),
                    characterId: selectedCharId,
                    sourceApp: "chat",
                    type,
                    content,
                    embedding,
                    category,
                    status: "active",
                    recordedAt: now,
                    eventStartAt: type === "long_term" && eventAt ? eventAt : now,
                    ...emotionFields,
                    importance: type === "core" ? 0.95 : 0.8,
                    createdAt: now,
                    updatedAt: now,
                    metadata: {
                        origin: "user_manual",
                    },
                };

            await saveMemoryEntry(entry);
            if (type === "core") {
                setCoreEntries(prev => source ? prev.map(item => item.id === entry.id ? entry : item) : [...prev, entry]);
            } else {
                setLongTermEntries(prev => source ? prev.map(item => item.id === entry.id ? entry : item) : [...prev, entry]);
            }
            setMemoryEditor(null);
            setExpandedId(entry.id);
            loadCharacterList();
            showNotice(type === "core" ? "核心档案已保存" : "长期记忆已保存");
        } catch (error) {
            console.error("[MemoryBank] Save manual memory failed:", error);
            showNotice("记忆保存失败: " + String(error));
        } finally {
            setSavingMemory(false);
        }
    };

    const renderAnchorRows = () => {
        // 最新的排在最上面：与卡片上显示的时间保持一致（优先事件时间）。
        const sortedAnchors = [...anchors].sort((a, b) => {
            const aTime = a.eventAt || a.createdAt;
            const bTime = b.eventAt || b.createdAt;
            return bTime.localeCompare(aTime);
        });
        return (
        <div className="mem-anchor-list">
            {sortedAnchors.map(anchor => (
                <div key={anchor.id} className="g-card memory-report-card mem-anchor-card">
                    <div className="mem-report-head">
                        <div className="mem-report-meta">
                            <span className="mem-report-date">{anchorTimeLabel(anchor)}</span>
                        </div>
                        <div className="mem-report-actions">
                            {anchor.category && (
                                <span className={`mem-category-badge cat-${anchor.category}`}>
                                    {MEMORY_CATEGORY_LABELS[anchor.category]}
                                </span>
                            )}
                            <span className={`mem-origin-badge${anchor.source === "auto" ? "" : " is-manual"}`}>
                                {anchor.source === "auto" ? "AUTO" : "MANUAL"}
                            </span>
                            <div className="mem-entry-menu-wrap">
                                <button
                                    className="mem-entry-menu-btn"
                                    title="更多"
                                    onClick={() => setAnchorMenuId(prev => prev === anchor.id ? null : anchor.id)}
                                >
                                    <MoreHorizontal size={18} />
                                </button>
                                {anchorMenuId === anchor.id && (
                                    <div className="mem-entry-menu" onClick={event => event.stopPropagation()}>
                                        <button
                                            onClick={() => {
                                                setAnchorMenuId(null);
                                                setAnchorEditor({
                                                    entry: anchor,
                                                    content: anchor.content,
                                                    category: anchor.category,
                                                    eventAt: toDateTimeLocal(anchor.eventAt || anchor.createdAt),
                                                });
                                            }}
                                        >
                                            <Edit3 size={13} />
                                            <span>编辑</span>
                                        </button>
                                        <button
                                            className="is-danger"
                                            onClick={() => {
                                                setAnchorMenuId(null);
                                                setConfirmDeleteAnchorId(anchor.id);
                                            }}
                                        >
                                            <Trash2 size={13} />
                                            <span>删除</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                    <p className="mem-anchor-card-content">{anchor.content}</p>
                </div>
            ))}
        </div>
        );
    };

    const renderMemoryEntries = (type: MemoryEntry["type"], entries: MemoryEntry[], emptyText: string) => {
        // 手写锚点详情：锚点不是 MemoryEntry，单独渲染。
        if (type === "long_term" && categoryView === "anchor") {
            return (
                <>
                    <div className="mem-filter-bar">
                        <span className="mem-anchor-sub">始终注入 · 不衰减 · 手写与核心档案自动提取</span>
                    </div>
                    {anchorMenuId && (
                        <button className="mem-entry-menu-backdrop" aria-label="关闭菜单" onClick={() => setAnchorMenuId(null)} />
                    )}
                    {anchors.length === 0 ? (
                        <p className="mem-anchor-empty">还没有锚点。点击右上角「新增」写一条必须始终记住的设定；关系里程碑会在重建核心档案时自动加入。</p>
                    ) : renderAnchorRows()}
                    <div className="mem-list-bottom-spacer" aria-hidden />
                </>
            );
        }
        // 核心档案已并入长期记忆页：categoryView === "core" 时展示核心档案列表。
        const isCoreView = type === "long_term" && categoryView === "core";
        if (isCoreView) entries = coreEntries;
        const categoryLabel = (entry: MemoryEntry) => MEMORY_CATEGORY_LABELS[resolveMemoryCategory(entry)];
        const statusLabel = (entry: MemoryEntry) => {
            switch (resolveMemoryStatus(entry)) {
                case "archived": return "";
                case "resolved": return "已解决";
                case "superseded": return "已取代";
                default: return "";
            }
        };
        entries = entries.filter(entry => matchesSearch([
            entry.content,
            selectedChar?.name || "",
            isCoreView ? "核心档案" : "长期记忆",
            categoryLabel(entry),
            statusLabel(entry),
            (entry.descriptors ?? []).join(" "),
        ].join(" ")));
        if (!isCoreView) {
            entries = entries.filter(entry => {
                const status = resolveMemoryStatus(entry);
                if (status === "active") return true;
                // 未闭环（待办与线索）始终显示已解决项，方便在「已解决 / 未解决」之间来回切换。
                const itemCategory = resolveMemoryCategory(entry);
                return status === "resolved" && (itemCategory === "todo" || itemCategory === "thread");
            });
        }
        const label = isCoreView ? "核心档案" : "长期记忆";
        const filteredEmpty = type === "long_term"
            ? Boolean(categoryView)
            : coreEntries.length > 0;

        // 长期记忆按事件时间倒序；类别卡片里的条目也沿用这个顺序。
        // 待办页把未解决的排在最前，解决与否不改动各自组内的时间顺序。
        if (type === "long_term") {
            const isTodoView = !isCoreView && (categoryView === "todo" || categoryView === "open");
            entries = [...entries].sort((a, b) => {
                if (isTodoView) {
                    const aResolved = resolveMemoryStatus(a) === "resolved";
                    const bResolved = resolveMemoryStatus(b) === "resolved";
                    if (aResolved !== bResolved) return aResolved ? 1 : -1;
                }
                return memoryEventTime(b).localeCompare(memoryEventTime(a));
            });
        }

        const renderEntryCard = (entry: MemoryEntry) => {
            const category = resolveMemoryCategory(entry);
            const status = statusLabel(entry);
            return (
                <div
                    key={entry.id}
                    className={`g-card memory-report-card${entryMenuId === entry.id ? " is-menu-open" : ""}`}
                    onClick={() => {
                        if (entryMenuId) {
                            setEntryMenuId(null);
                            return;
                        }
                        setExpandedId(expandedId === entry.id ? null : entry.id);
                    }}
                >
                    <div className="mem-report-head">
                        <div className="mem-report-meta">
                            <span className="mem-report-date">{memoryEventTimeLabel(entry)}</span>
                            {entry.descriptors?.length ? (
                                <span className="mem-report-tags" title={entry.descriptors.join("、")}>
                                    {entry.descriptors.join("、")}
                                </span>
                            ) : null}
                        </div>
                        <div className="mem-report-actions">
                            <span className={`mem-category-badge cat-${category}`}>
                                {MEMORY_CATEGORY_LABELS[category]}
                            </span>
                            {(category === "todo" || category === "thread") && (status === "" || status === "已解决") ? (
                                <button
                                    className={`mem-todo-status${status === "已解决" ? " is-resolved" : ""}`}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        handleToggleResolved(entry);
                                    }}
                                    title={status === "已解决" ? "点击改为未解决" : "点击改为已解决"}
                                >
                                    {status === "已解决" ? <Check size={12} /> : <AlertCircle size={12} />}
                                    <span>{status === "已解决" ? "已解决" : "未解决"}</span>
                                </button>
                            ) : (
                                status && <span className="mem-status-badge">{status}</span>
                            )}
                            <span className={`mem-origin-badge ${isManualMemoryEntry(entry) ? "is-manual" : ""}`}>
                                {isManualMemoryEntry(entry) ? "MANUAL" : "AUTO"}
                            </span>
                            <div className="mem-entry-menu-wrap">
                                <button
                                    className="mem-entry-menu-btn"
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        setEntryMenuId(prev => prev === entry.id ? null : entry.id);
                                    }}
                                    title="更多"
                                >
                                    <MoreHorizontal size={18} />
                                </button>
                                {entryMenuId === entry.id && (
                                    <div className="mem-entry-menu" onClick={event => event.stopPropagation()}>
                                        <button onClick={() => openEditMemoryEditor(entry)}>
                                            <Edit3 size={13} />
                                            <span>编辑</span>
                                        </button>
                                        <button
                                            className="is-danger"
                                            onClick={() => {
                                                setEntryMenuId(null);
                                                setConfirmDeleteEntryId(entry.id);
                                            }}
                                        >
                                            <Trash2 size={13} />
                                            <span>删除</span>
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                    <div className="ts-12 leading-[1.7] mem-entry-content">
                        {expandedId === entry.id
                            ? entry.content
                            : entry.content.length > 100
                                ? entry.content.slice(0, 100) + "..."
                                : entry.content
                        }
                    </div>
                    {expandedId === entry.id && (category === "emotion"
                        || (category === "event" && (entry.valence !== undefined || entry.arousal !== undefined))) && (
                        <div className="mem-emotion-meta">
                            情绪 {describeValence(entry.valence)}（{formatValence(entry.valence)}） ｜ 强度 {describeArousal(entry.arousal)}（{(entry.arousal ?? 0).toFixed(1)}）
                        </div>
                    )}
                    {expandedId === entry.id && (() => {
                        const breakdown = getMemoryScoreBreakdown(entry);
                        const sourceIds = entry.sourceMessageIds ?? [];
                        const sourceEvents = sourceIds
                            .map(id => timelineEventMap.get(id))
                            .filter((event): event is NativeTimelineEntry => Boolean(event))
                            .slice(0, 5);
                        return (
                            <>
                                <div className="mem-retrieval-meta">
                                    检索权重：重要度 {breakdown.importance.toFixed(2)}
                                    {breakdown.emotion > 0 ? ` ｜ 情绪强度 ${breakdown.emotion.toFixed(2)}` : ""}
                                    {" ｜ "}新鲜度 {breakdown.freshness.toFixed(2)}
                                    {breakdown.unresolved ? " ｜ 不衰减" : ` ｜ 衰减分 ${breakdown.decay.toFixed(2)}`}
                                </div>
                                {sourceIds.length > 0 && (
                                    <div className="mem-source-block">
                                        <div className="mem-source-head">来源事件 {sourceIds.length} 条</div>
                                        {sourceEvents.length > 0 ? sourceEvents.map(event => (
                                            <div key={event.id} className="mem-source-item">
                                                <span className="mem-source-time">{formatMemoryTimestamp(event.timestamp) ?? ""}</span>
                                                <span className="mem-source-text">{event.content}</span>
                                            </div>
                                        )) : (
                                            <div className="mem-source-item is-muted">来源事件已不在当前时间线中</div>
                                        )}
                                    </div>
                                )}
                            </>
                        );
                    })()}
                </div>
            );
        };

        // 长期记忆首页：六大类别卡片，点击进入查看该类内容。
        if (type === "long_term" && !categoryView) {
            // 最近一次自动总结产出的全部条目（同一批 createdAt 相同），按事件时间倒序，新的在最上面。
            const autoLongTermEntries = longTermEntries.filter(entry => !isManualMemoryEntry(entry));
            const latestSummaryAt = autoLongTermEntries.reduce(
                (latest, entry) => entry.createdAt > latest ? entry.createdAt : latest,
                "",
            );
            const latestSummaryEntries = latestSummaryAt
                ? autoLongTermEntries
                    .filter(entry => entry.createdAt === latestSummaryAt)
                    .sort((a, b) => memoryEventTime(b).localeCompare(memoryEventTime(a)))
                : [];
            // 展示这批记忆里最新的事件时间，而不是总结写入时间。
            const latestSummaryEventAt = latestSummaryEntries.reduce(
                (latest, entry) => memoryEventTime(entry) > latest ? memoryEventTime(entry) : latest,
                "",
            );
            return (
                <>
                    <div className="mem-grid-toolbar">
                        <span className="mem-anchor-sub">
                            {`长期记忆 ${entries.length} 条`}
                        </span>
                    </div>
                    <div className="mem-category-grid">
                        <button
                            className="mem-category-card"
                            onClick={() => {
                                setCategoryView("core");
                                setExpandedId(null);
                                setEntryMenuId(null);
                            }}
                        >
                            <span className="mem-category-icon">
                                <Brain size={22} strokeWidth={1.7} />
                            </span>
                            <span className="mem-category-name">
                                核心档案
                            </span>
                            <span className="mem-category-desc">关系基调与稳定事实 · 滚动合并</span>
                            <span className="mem-category-count">
                                {coreEntries.length}<em> 份</em>
                            </span>
                        </button>
                        <button
                            className="mem-category-card"
                            onClick={() => {
                                setCategoryView("anchor");
                                setExpandedId(null);
                                setEntryMenuId(null);
                            }}
                        >
                            <span className="mem-category-icon">
                                <Pin size={22} strokeWidth={1.7} />
                            </span>
                            <span className="mem-category-name">
                                锚点
                            </span>
                            <span className="mem-category-desc">始终注入 · 不衰减 · 手写 + 核心档案提取</span>
                            <span className="mem-category-count">
                                {anchors.length}<em> 条</em>
                            </span>
                        </button>
                        {MEMORY_GRID_ITEMS.map(item => {
                            const Icon = item.icon;
                            // 该入口包含的类别条数之和；未闭环只算仍未解决的部分，为 0 时弱化卡片。
                            const viewEntries = entries.filter(entry => MEMORY_VIEW_CATEGORIES[item.key].includes(resolveMemoryCategory(entry)));
                            const count = item.key === "open"
                                ? viewEntries.filter(entry => resolveMemoryStatus(entry) === "active").length
                                : viewEntries.length;
                            return (
                                <button
                                    key={item.key}
                                    className={`mem-category-card cat-${item.key}`}
                                    data-empty={count === 0 ? "" : undefined}
                                    onClick={() => {
                                        setCategoryView(item.key);
                                        setExpandedId(null);
                                        setEntryMenuId(null);
                                    }}
                                >
                                    <span className="mem-category-icon">
                                        <Icon size={22} strokeWidth={1.7} />
                                    </span>
                                    <span className="mem-category-name">
                                        {item.label}
                                    </span>
                                    <span className="mem-category-desc">{item.subtitle}</span>
                                    <span className="mem-category-count">
                                        {count}<em> 条</em>
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                    {latestSummaryEntries.length > 0 && (
                        <div className="g-card mem-latest-summary">
                            <div className="mem-latest-head">
                                <span className="mem-latest-title">最近记忆总结时间</span>
                                <span className="mem-anchor-sub">
                                    {formatMemoryTimestamp(latestSummaryEventAt) ?? relativeTime(latestSummaryEventAt || latestSummaryAt)}
                                </span>
                                <span className="mem-group-count">{latestSummaryEntries.length}</span>
                            </div>
                            <div className="mem-latest-list">
                                {latestSummaryEntries.map(entry => {
                                    const category = resolveMemoryCategory(entry);
                                    return (
                                        <div key={entry.id} className="mem-latest-row">
                                            <div className="mem-latest-meta">
                                                <span className="mem-report-date">
                                                    {formatMemoryTimestamp(memoryEventTime(entry)) ?? relativeTime(entry.createdAt)}
                                                </span>
                                                <span className={`mem-category-badge cat-${category}`}>
                                                    {MEMORY_CATEGORY_LABELS[category]}
                                                </span>
                                            </div>
                                            <div className="mem-latest-content">{entry.content}</div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                    <div className="mem-list-bottom-spacer" aria-hidden />
                </>
            );
        }

        // 视图对应的类别集合：「事件」连带情绪卡，「未闭环」= 待办 + 线索。
        const viewCategories = categoryView && categoryView !== "core" && categoryView !== "anchor"
            ? MEMORY_VIEW_CATEGORIES[categoryView]
            : null;
        const visibleEntries = type === "long_term" && viewCategories
            ? entries.filter(entry => viewCategories.includes(resolveMemoryCategory(entry)))
            : entries;
        const detailTitle = categoryView === "anchor"
            ? "手写锚点"
            : categoryView
                ? memoryViewLabel(categoryView)
                : label;
        return (
            <>
                <div className="mem-filter-bar">
                    <span className="mem-anchor-sub">
                        {isCoreView
                            ? "保留最近 5 份，仅最新一份注入上下文"
                            : categoryView === "todo" || categoryView === "open"
                                ? "未解决优先，按事件时间从新到旧"
                                : categoryView === "event"
                                    ? "事件与情绪节点，按事件时间从新到旧"
                                    : "按事件时间从新到旧"}
                    </span>
                </div>
                {entryMenuId && (
                    <button
                        className="mem-entry-menu-backdrop"
                        aria-label="关闭菜单"
                        onClick={() => setEntryMenuId(null)}
                    />
                )}
                {visibleEntries.length === 0 ? (
                    filteredEmpty ? (
                        <p className="mem-anchor-empty">没有符合筛选条件的记忆。</p>
                    ) : (
                        <div className="mem-empty-card">
                            <p>{emptyText}</p>
                            <button className="mem-empty-add-btn" onClick={() => openCreateMemoryEditor(isCoreView ? "core" : type, categoryView && categoryView !== "core" && categoryView !== "anchor" ? (categoryView === "open" ? "todo" : categoryView) : undefined)}>
                                <Plus size={14} />
                                <span>新增{detailTitle}</span>
                            </button>
                        </div>
                    )
                ) : (
                    visibleEntries.map(renderEntryCard)
                )}
                <div className="mem-list-bottom-spacer" aria-hidden />
            </>
        );
    };


    // ── Detail View ──
    if (view === "detail" && selectedChar) {
        const shortMemoryMatches = searchEvents(shortTermEvents);
        const sharedMemoryMatches = searchEvents(sharedEvents);
        const isSearchingMemory = search.trim().length > 0;
        const visibleShortMemories = isSearchingMemory
            ? shortMemoryMatches
            : takeNewestTimeline(shortMemoryMatches, shortVisibleCount);
        const visibleSharedMemories = isSearchingMemory
            ? sharedMemoryMatches
            : takeNewestTimeline(sharedMemoryMatches, sharedVisibleCount);
        return (
            <div className="flex flex-col absolute inset-0 overflow-hidden" style={{ padding: "0 16px" }}>
                {/* 类别详情：标题栏放在最上方，搜索与列表在下方 */}
                {activeTab === "long" && categoryView && (() => {
                    const isCore = categoryView === "core";
                    const isAnchor = categoryView === "anchor";
                    const title = isCore ? "核心档案" : isAnchor ? "锚点" : memoryViewLabel(categoryView);
                    const catClass = isCore ? "cat-core" : isAnchor ? "cat-anchor" : `cat-${categoryView}`;
                    const headerCategories = isCore || isAnchor ? null : MEMORY_VIEW_CATEGORIES[categoryView];
                    // 未闭环里的待办与线索都保留已解决项，方便来回切换。
                    const headerEntries = headerCategories
                        ? longTermEntries.filter(entry => headerCategories.includes(resolveMemoryCategory(entry))
                            && (resolveMemoryStatus(entry) === "active"
                                || (resolveMemoryStatus(entry) === "resolved"
                                    && (categoryView === "todo" || categoryView === "thread" || categoryView === "open"))))
                        : [];
                    const count = isAnchor
                        ? anchors.length
                        : (isCore ? coreEntries : headerEntries)
                            .filter(entry => matchesSearch([
                                entry.content,
                                isCore ? "核心档案" : "长期记忆",
                                MEMORY_CATEGORY_LABELS[resolveMemoryCategory(entry)],
                                (entry.descriptors ?? []).join(" "),
                            ].join(" ")))
                            .length;
                    return (
                        <div className="mem-detail-head mem-detail-head-top">
                            <button
                                className="mem-back-btn"
                                title="返回全部类别"
                                aria-label="返回全部类别"
                                onClick={() => {
                                    setCategoryView(null);
                                    setExpandedId(null);
                                    setEntryMenuId(null);
                                    setAnchorMenuId(null);
                                }}
                            >
                                <ChevronLeft size={20} />
                            </button>
                            <span className={`mem-detail-title ${catClass}`}>{title}</span>
                            <span className="mem-group-count">{count}</span>
                        </div>
                    );
                })()}
                <div className="memory-search-actions"><input className="ui-input" type="search" aria-label="搜索记忆" placeholder="搜索标签、内容、昵称…" value={search} onChange={event => setSearch(event.target.value)} />
                    {activeTab === "long" && (
                        <div className="mem-top-actions">
                            <button
                                type="button"
                                className="mem-top-action"
                                title={categoryView === "anchor"
                                    ? "新增锚点"
                                    : `新增${categoryView === "core" ? "核心档案" : categoryView ? memoryViewLabel(categoryView) : "长期记忆"}`}
                                onClick={() => {
                                    if (categoryView === "anchor") {
                                        setAnchorEditor({ content: "", eventAt: toDateTimeLocal() });
                                        return;
                                    }
                                    openCreateMemoryEditor(
                                        categoryView === "core" ? "core" : "long_term",
                                        categoryView === "open"
                                            ? "todo"
                                            : categoryView && categoryView !== "core" ? categoryView : undefined,
                                    );
                                }}
                            >
                                <Plus size={14} strokeWidth={2} />
                                <span>新增</span>
                            </button>
                            {(categoryView === "core" || categoryView === "anchor") && (
                                <button
                                    type="button"
                                    className="mem-top-action is-danger"
                                    title={categoryView === "core" ? "清除全部核心档案" : "清除全部锚点"}
                                    onClick={() => setConfirmClearCategory(categoryView)}
                                >
                                    <Trash2 size={14} strokeWidth={1.8} />
                                    <span>清除</span>
                                </button>
                            )}
                            {!categoryView && (
                                <button
                                    type="button"
                                    className="mem-top-action is-danger"
                                    title="清除全部记忆总结"
                                    onClick={() => setConfirmClearAll(true)}
                                >
                                    <Trash2 size={14} strokeWidth={1.8} />
                                    <span>清除</span>
                                </button>
                            )}
                            {categoryView && categoryView !== "core" && categoryView !== "anchor" && (
                                <button
                                    type="button"
                                    className="mem-top-action is-danger"
                                    title="清除该角色所有长期记忆"
                                    onClick={() => setConfirmClearAll(true)}
                                >
                                    <Trash2 size={14} strokeWidth={1.8} />
                                    <span>清除</span>
                                </button>
                            )}
                        </div>
                    )}
                    {(activeTab === "short" || activeTab === "shared") && <button type="button" onClick={() => setRepairOpen(true)}>扫描遗漏／误删记忆</button>}</div>
                {repairOpen && (activeTab === "short" || activeTab === "shared") && <MemoryRepairDialog key={`${selectedChar.id}:${activeTab}`} characterId={selectedChar.id} characterName={selectedChar.name} scope={activeTab} current={filterEvents}
                    onClose={() => setRepairOpen(false)} onImported={() => { void loadDetailData(selectedChar.id); showNotice("所选记忆已按原时间恢复或导入"); }} />}
                {/* Content */}
                <div className="memory-detail-scroll flex-1 overflow-y-auto flex flex-col gap-2 min-h-0">
                    <MemoryDetailBoundary>
                    {loading ? (
                        <p className="text-center ts-14 mt-10 text-secondary">
                            加载中...
                        </p>
                    ) : activeTab === "short" ? (
                        /* ── Short-term: card view ── */
                        <>
                            <MemoryTimeline
                                events={visibleShortMemories}
                                userName={resolveUserIdentity(selectedCharId!)?.name || "用户"}
                                activeTags={activeTimelineTags}
                                selectionMode={bulkSelectMode}
                                selectedEventIds={selectedTimelineIds}
                                onToggleCluster={toggleTimelineCluster}
                            />
                            {!isSearchingMemory && shortMemoryMatches.length > shortVisibleCount && (
                                <button
                                    type="button"
                                    className="mem-load-more"
                                    onClick={() => setShortVisibleCount(count => count + 20)}
                                >
                                    加载更多（还有 {shortMemoryMatches.length - shortVisibleCount} 条）
                                </button>
                            )}
                        </>
                    ) : activeTab === "shared" ? (
                        /* ── Shared events: card view ── */
                        sharedEvents.length === 0 ? (
                            <p className="text-center ts-14 mt-10 text-secondary">
                                暂无共享事件。用户发朋友圈或参与群聊后会自动显示。
                            </p>
                        ) : (
                            <>
                                <MemoryTimeline
                                    events={visibleSharedMemories}
                                    userName={resolveUserIdentity(selectedCharId!)?.name || "用户"}
                                    activeTags={activeTimelineTags}
                                    selectionMode={bulkSelectMode}
                                    selectedEventIds={selectedTimelineIds}
                                    onToggleCluster={toggleTimelineCluster}
                                />
                                {!isSearchingMemory && sharedMemoryMatches.length > sharedVisibleCount && (
                                    <button
                                        type="button"
                                        className="mem-load-more"
                                        onClick={() => setSharedVisibleCount(count => count + 20)}
                                    >
                                        加载更多（还有 {sharedMemoryMatches.length - sharedVisibleCount} 条）
                                    </button>
                                )}
                            </>
                        )
                    ) : (
                        /* ── Long-term: 核心档案 + 六类分类入口 ── */
                        renderMemoryEntries("long_term", longTermEntries, "暂无长期记忆。点击设置页的手动总结，或直接新增一条记忆。")
                    )}
                    </MemoryDetailBoundary>
                </div>

                {bulkSelectMode ? (
                    <div className="memory-bulk-delete-bar" role="toolbar" aria-label="批量删除短期记忆">
                        <button type="button" className="memory-bulk-delete-cancel" onClick={cancelBulkSelect}>取消</button>
                        <span>已选择 {selectedTimelineIds.size} 条</span>
                        <button
                            type="button"
                            className="memory-bulk-delete-confirm"
                            disabled={selectedTimelineIds.size === 0}
                            onClick={() => setConfirmBulkDelete(true)}
                        >
                            删除
                        </button>
                    </div>
                ) : null}

                {/* Bottom tab bar — floating above bottom */}
                <div className="chat-tab-bar" style={{ position: "absolute", bottom: 40, left: 40, right: 40, width: "auto", maxWidth: "none", transform: "none", zIndex: 10, borderRadius: 28, borderTop: "none", padding: "10px 0" }}>
                    {([
                        { key: "short" as const, icon: Clock, label: "短期记忆" },
                        { key: "shared" as const, icon: Users, label: "共享事件" },
                        { key: "long" as const, icon: Archive, label: "记忆总结" },
                    ]).map(tab => (
                        <button
                            key={tab.key}
                            className={`chat-tab${activeTab === tab.key ? " chat-tab-active" : ""}`}
                            onClick={() => {
                                setActiveTab(tab.key);
                                setCategoryView(null);
                                setEntryMenuId(null);
                            }}
                        >
                            <tab.icon size={18} />
                            <span>{tab.label}</span>
                        </button>
                    ))}
                </div>

                {filterOpen && timelineFilterVisible ? (
                    <div className="modal-overlay modal-overlay-bottom" data-ui="modal" onClick={() => onFilterOpenChange?.(false)}>
                        <div className="modal-sheet memory-timeline-filter-sheet" data-ui="modal-sheet" onClick={event => event.stopPropagation()}>
                            <div className="modal-header" data-ui="modal-header">
                                <span style={{ width: 28 }} />
                                <h3 className="modal-title">筛选记忆来源</h3>
                                <button className="modal-header-btn modal-header-btn-muted" onClick={() => onFilterOpenChange?.(false)} aria-label="关闭筛选">
                                    <X size={18} />
                                </button>
                            </div>
                            <div className="modal-body modal-body-tight" data-ui="modal-body">
                                <div className="memory-timeline-filter-list">
                                    <button
                                        type="button"
                                        className="memory-timeline-filter-option"
                                        data-selected={activeTimelineTags.size === 0 ? "" : undefined}
                                        onClick={() => setActiveTimelineTags(new Set())}
                                    >
                                        <span>全部</span>
                                        <span className="memory-timeline-filter-option-meta">
                                            {filterEvents.length}
                                            {activeTimelineTags.size === 0 ? <Check size={17} /> : null}
                                        </span>
                                    </button>
                                    {timelineTagCounts.map(([tag, count]) => {
                                        const selected = activeTimelineTags.has(tag);
                                        return (
                                            <button
                                                key={tag}
                                                type="button"
                                                className="memory-timeline-filter-option"
                                                data-selected={selected ? "" : undefined}
                                                aria-pressed={selected}
                                                onClick={() => setActiveTimelineTags(prev => {
                                                    const next = new Set(prev);
                                                    if (next.has(tag)) next.delete(tag);
                                                    else next.add(tag);
                                                    return next;
                                                })}
                                            >
                                                <span>{tag}</span>
                                                <span className="memory-timeline-filter-option-meta">
                                                    {count}
                                                    {selected ? <Check size={17} /> : null}
                                                </span>
                                            </button>
                                        );
                                    })}
                                    {timelineTagCounts.length === 0 ? (
                                        <p className="memory-timeline-filter-empty">当前页面暂无可筛选的记忆事件</p>
                                    ) : null}
                                </div>
                            </div>
                        </div>
                    </div>
                ) : null}

                {/* Manual memory editor */}
                {memoryEditor && (() => {
                    const isCore = memoryEditor.type === "core";
                    const isEdit = Boolean(memoryEditor.entry);
                    const title = `${isEdit ? "编辑" : "新增"}${isCore ? "核心档案" : "长期记忆"}`;
                    const placeholder = isCore
                        ? "记录稳定、长期影响角色判断的事实，例如关系身份、重大约定、长期设定。"
                        : "记录一次重要事件、承诺、偏好、关系变化，后续对话会参考。";
                    const contentLength = memoryEditor.content.trim().length;
                    const overLimit = contentLength > MANUAL_MEMORY_CONTENT_LIMIT;
                    return (
                        <div className="modal-overlay modal-overlay-bottom" data-ui="modal" onClick={() => savingMemory ? undefined : setMemoryEditor(null)}>
                            <div className="modal-sheet mem-edit-sheet" data-ui="modal-sheet" onClick={event => event.stopPropagation()}>
                                <div className="modal-header" data-ui="modal-header">
                                    <button
                                        className="modal-header-btn modal-header-btn-muted"
                                        onClick={() => setMemoryEditor(null)}
                                        disabled={savingMemory}
                                    >
                                        <X size={18} />
                                    </button>
                                    <h3 className="modal-title">{title}</h3>
                                    <button
                                        className="modal-header-btn modal-header-btn-action"
                                        onClick={handleSaveManualMemory}
                                        disabled={savingMemory || !contentLength || overLimit}
                                    >
                                        <Check size={18} />
                                    </button>
                                </div>
                                <div className="modal-body mem-edit-body" data-ui="modal-body">
                                    {!isCore && (
                                        <label className="mem-anchor-time">
                                            <span>事件时间</span>
                                            <input
                                                type="datetime-local"
                                                className="ui-input"
                                                value={memoryEditor.eventAt}
                                                disabled={savingMemory}
                                                onChange={event => setMemoryEditor(prev => prev ? { ...prev, eventAt: event.target.value } : prev)}
                                            />
                                        </label>
                                    )}
                                    <textarea
                                        className="ui-textarea mem-edit-textarea"
                                        value={memoryEditor.content}
                                        placeholder={placeholder}
                                        disabled={savingMemory}
                                        onChange={event => setMemoryEditor(prev => prev ? { ...prev, content: event.target.value } : prev)}
                                    />
                                    {!isCore && (
                                        <div className="mem-category-picker" role="group" aria-label="记忆类别">
                                            {MEMORY_EDITOR_CATEGORY_OPTIONS.map(option => {
                                                // 旧的情绪卡归在「事件」下展示，这里也按事件高亮。
                                                const active = option.key === "open"
                                                    ? memoryEditor.category === "todo" || memoryEditor.category === "thread"
                                                    : option.key === "event"
                                                        ? memoryEditor.category === "event" || memoryEditor.category === "emotion"
                                                        : memoryEditor.category === option.key;
                                                return (
                                                    <button
                                                        key={option.key}
                                                        type="button"
                                                        className="mem-filter-chip"
                                                        data-active={active ? "" : undefined}
                                                        onClick={() => setMemoryEditor(prev => {
                                                            if (!prev) return prev;
                                                            if (option.key !== "open") return { ...prev, category: option.key };
                                                            // 未闭环在待办与线索之间保留原来的选择。
                                                            return { ...prev, category: prev.category === "thread" ? "thread" : "todo" };
                                                        })}
                                                    >
                                                        {option.label}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    )}
                                    {!isCore && (memoryEditor.category === "todo" || memoryEditor.category === "thread") && (
                                        <div className="mem-category-picker is-sub" role="group" aria-label="未闭环类型">
                                            {MEMORY_EDITOR_OPEN_OPTIONS.map(option => (
                                                <button
                                                    key={option.key}
                                                    type="button"
                                                    className="mem-filter-chip"
                                                    data-active={memoryEditor.category === option.key ? "" : undefined}
                                                    onClick={() => setMemoryEditor(prev => prev ? { ...prev, category: option.key } : prev)}
                                                >
                                                    {option.label}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                    {(memoryEditor.category === "event" || memoryEditor.category === "emotion") && (
                                        <div className="mem-emotion-editor">
                                            <label>
                                                <span>情绪值 {formatValence(memoryEditor.valence)}</span>
                                                <input
                                                    type="range"
                                                    min={-1}
                                                    max={1}
                                                    step={0.1}
                                                    value={memoryEditor.valence ?? 0}
                                                    onChange={event => setMemoryEditor(prev => prev ? { ...prev, valence: Number(event.target.value), emotionTouched: true } : prev)}
                                                />
                                            </label>
                                            <label>
                                                <span>情绪强度 {(memoryEditor.arousal ?? 0.5).toFixed(1)}</span>
                                                <input
                                                    type="range"
                                                    min={0}
                                                    max={1}
                                                    step={0.1}
                                                    value={memoryEditor.arousal ?? 0.5}
                                                    onChange={event => setMemoryEditor(prev => prev ? { ...prev, arousal: Number(event.target.value), emotionTouched: true } : prev)}
                                                />
                                            </label>
                                        </div>
                                    )}
                                    <div className={`mem-edit-footer ${overLimit ? "is-over-limit" : ""}`}>
                                        <span>{isCore ? "CORE" : "LONG TERM"}</span>
                                        <span>{contentLength}/{MANUAL_MEMORY_CONTENT_LIMIT}</span>
                                    </div>
                                    <button
                                        className="ui-btn ui-btn-primary mem-edit-save-btn"
                                        onClick={handleSaveManualMemory}
                                        disabled={savingMemory || !contentLength || overLimit}
                                    >
                                        {savingMemory ? "保存中..." : "保存记忆"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                })()}

                {/* Anchor editor（手写锚点） */}
                {anchorEditor && (() => {
                    const isEdit = Boolean(anchorEditor.entry);
                    const contentLength = anchorEditor.content.trim().length;
                    const overLimit = contentLength > ANCHOR_CONTENT_LIMIT;
                    return (
                        <div className="modal-overlay modal-overlay-bottom" data-ui="modal" onClick={() => savingAnchor ? undefined : setAnchorEditor(null)}>
                            <div className="modal-sheet mem-edit-sheet" data-ui="modal-sheet" onClick={event => event.stopPropagation()}>
                                <div className="modal-header" data-ui="modal-header">
                                    <button
                                        className="modal-header-btn modal-header-btn-muted"
                                        onClick={() => setAnchorEditor(null)}
                                        disabled={savingAnchor}
                                    >
                                        <X size={18} />
                                    </button>
                                    <h3 className="modal-title">{isEdit ? "编辑锚点" : "新增锚点"}</h3>
                                    <button
                                        className="modal-header-btn modal-header-btn-action"
                                        onClick={handleSaveAnchor}
                                        disabled={savingAnchor || !contentLength || overLimit}
                                    >
                                        <Check size={18} />
                                    </button>
                                </div>
                                <div className="modal-body mem-edit-body" data-ui="modal-body">
                                    <label className="mem-anchor-time">
                                        <span>事件时间</span>
                                        <input
                                            type="datetime-local"
                                            className="ui-input"
                                            value={anchorEditor.eventAt}
                                            disabled={savingAnchor}
                                            onChange={event => setAnchorEditor(prev => prev ? { ...prev, eventAt: event.target.value } : prev)}
                                        />
                                    </label>
                                    <textarea
                                        className="ui-textarea mem-edit-textarea"
                                        value={anchorEditor.content}
                                        placeholder="始终注入、不衰减、AI 不可改写。写一条必须始终记住的设定，例如：用户的生日是 5 月 20 日，最喜欢的季节是冬天。"
                                        disabled={savingAnchor}
                                        onChange={event => setAnchorEditor(prev => prev ? { ...prev, content: event.target.value } : prev)}
                                    />
                                    <div className={`mem-edit-footer ${overLimit ? "is-over-limit" : ""}`}>
                                        <span>PINNED</span>
                                        <span>{contentLength}/{ANCHOR_CONTENT_LIMIT}</span>
                                    </div>
                                    <button
                                        className="ui-btn ui-btn-primary mem-edit-save-btn"
                                        onClick={handleSaveAnchor}
                                        disabled={savingAnchor || !contentLength || overLimit}
                                    >
                                        {savingAnchor ? "保存中..." : "保存锚点"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                })()}

                {/* Confirm delete single entry */}
                {confirmDeleteEntryId && (
                    <ConfirmDialog
                        title="确认删除？"
                        message="删除记忆条目后无法恢复。是否继续？"
                        icon={AlertCircle}
                        variant="danger"
                        confirmLabel="确认删除"
                        onConfirm={() => {
                            handleDeleteEntry(confirmDeleteEntryId);
                            setConfirmDeleteEntryId(null);
                        }}
                        onCancel={() => setConfirmDeleteEntryId(null)}
                    />
                )}

                {confirmDeleteAnchorId && (
                    <ConfirmDialog
                        title="删除锚点？"
                        message="锚点删除后无法恢复，也不会再注入提示词。是否继续？"
                        icon={AlertCircle}
                        variant="danger"
                        confirmLabel="确认删除"
                        onConfirm={() => {
                            void handleDeleteAnchor(confirmDeleteAnchorId);
                            setConfirmDeleteAnchorId(null);
                        }}
                        onCancel={() => setConfirmDeleteAnchorId(null)}
                    />
                )}

                {confirmBulkDelete && (
                    <ConfirmDialog
                        title="删除短期记忆？"
                        message={`将删除所选 ${selectedTimelineIds.size} 条短期记忆。删除后可能会导致角色记忆缺失，是否继续？`}
                        icon={AlertCircle}
                        variant="danger"
                        confirmLabel="继续删除"
                        onConfirm={() => {
                            setConfirmBulkDelete(false);
                            handleBulkDeleteTimeline();
                        }}
                        onCancel={() => setConfirmBulkDelete(false)}
                    />
                )}

                {/* Confirm clear core archives or anchors */}
                {confirmClearCategory && (
                    <ConfirmDialog
                        title={confirmClearCategory === "core" ? "清除全部核心档案？" : "清除全部锚点？"}
                        message={confirmClearCategory === "core"
                            ? "将删除该角色保存的全部核心档案版本；下次核心总结会从最旧的记忆重新建立。此操作无法恢复。"
                            : "将删除该角色的全部锚点，包括手写锚点和自动提取的锚点，并停止注入。此操作无法恢复。"}
                        icon={AlertCircle}
                        variant="danger"
                        confirmLabel="确认清除"
                        onConfirm={async () => {
                            if (confirmClearCategory === "core") await handleClearEntries("core");
                            else await handleClearAnchors();
                            setConfirmClearCategory(null);
                        }}
                        onCancel={() => setConfirmClearCategory(null)}
                    />
                )}

                {/* Confirm clear all long-term entries */}
                {confirmClearAll && (
                    <ConfirmDialog
                        title="确认清除？"
                        message="将清除该角色全部记忆总结（长期记忆与核心档案），锚点不受影响。此操作无法恢复。"
                        icon={AlertCircle}
                        variant="danger"
                        confirmLabel="确认清除"
                        onConfirm={async () => {
                            await handleClearEntries("long_term");
                            await handleClearEntries("core");
                            setConfirmClearAll(false);
                        }}
                        onCancel={() => setConfirmClearAll(false)}
                    />
                )}
            </div>
        );
    }

    // ── Settings View ──
    if (view === "settings") {
        const currentPrompt = editingPrompt ?? config.summarizationPrompt ?? DEFAULT_SUMMARIZATION_PROMPT;
        const currentCorePrompt = editingCorePrompt ?? config.coreMemoryPrompt ?? DEFAULT_CORE_MEMORY_PROMPT;
        const isModified = currentPrompt !== (config.summarizationPrompt ?? DEFAULT_SUMMARIZATION_PROMPT);
        const isDefault = (config.summarizationPrompt ?? DEFAULT_SUMMARIZATION_PROMPT) === DEFAULT_SUMMARIZATION_PROMPT;
        const isCoreModified = currentCorePrompt !== (config.coreMemoryPrompt ?? DEFAULT_CORE_MEMORY_PROMPT);
        const isCoreDefault = (config.coreMemoryPrompt ?? DEFAULT_CORE_MEMORY_PROMPT) === DEFAULT_CORE_MEMORY_PROMPT;

        return (
            <div className="page-menu memory-settings-menu">
                {/* 记忆进度：两级总结的覆盖情况 */}
                {selectedCharId && (
                    <>
                        <p className="menu-group-desc mx-2">记忆进度</p>
                        <div className="menu-group">
                            <div className="menu-item mem-progress-item">
                                <MemorySettingsIcon icon={FileText} color={BINDING_ACCENTS.memory} />
                                <div className="menu-label-group">
                                    <span className="menu-label">记忆总结</span>
                                    <span className="menu-desc">{memoryProgress ? `共 ${memoryProgress.summaryCount} 次` : "统计中..."}</span>
                                </div>
                            </div>
                            <div className="menu-item mem-progress-item">
                                <MemorySettingsIcon icon={Zap} color={BINDING_ACCENTS.api} />
                                <div className="menu-label-group">
                                    <span className="menu-label">事件总结</span>
                                    {memoryProgress ? (
                                        <>
                                            <span className="menu-desc">已总结：{formatProgressRange(memoryProgress.summarizedStart, memoryProgress.summarizedEnd)}</span>
                                            <span className="menu-desc">
                                                未总结：{memoryProgress.pendingCount > 0
                                                    ? `${formatProgressRange(memoryProgress.pendingStart, memoryProgress.pendingEnd)}（${memoryProgress.pendingCount} 条）`
                                                    : "无（已全部总结）"}
                                            </span>
                                        </>
                                    ) : (
                                        <span className="menu-desc">统计中...</span>
                                    )}
                                </div>
                            </div>
                            <div className="menu-item mem-progress-item">
                                <MemorySettingsIcon icon={Brain} color={BINDING_ACCENTS.embedding} />
                                <div className="menu-label-group">
                                    <span className="menu-label">核心档案与锚点</span>
                                    {memoryProgress ? (
                                        memoryProgress.hasCore ? (
                                            <>
                                                <span className="menu-desc">
                                                    已总结：{formatSummaryOrdinal(memoryProgress.coveredFrom, memoryProgress.coveredTo)}（截至 {formatMemoryTimestamp(memoryProgress.coveredUntil) ?? "—"}）
                                                </span>
                                                <span className="menu-desc">
                                                    未总结：{memoryProgress.uncoveredFrom
                                                        ? `${formatSummaryOrdinal(memoryProgress.uncoveredFrom, memoryProgress.uncoveredTo)}（${formatProgressRange(memoryProgress.uncoveredStart, memoryProgress.uncoveredEnd)}）`
                                                        : "无（已全部总结）"}
                                                </span>
                                            </>
                                        ) : (
                                            <span className="menu-desc">尚未生成核心档案</span>
                                        )
                                    ) : (
                                        <span className="menu-desc">统计中...</span>
                                    )}
                                </div>
                            </div>
                        </div>
                    </>
                )}
                {/* Manual summarize */}
                {selectedCharId && (
                    <>
                        <p className="menu-group-desc mx-2">手动操作</p>
                        <div className="menu-group">
                            <div className="menu-item">
                                <MemorySettingsIcon icon={Zap} color={BINDING_ACCENTS.memory} />
                                <div className="menu-label-group">
                                    <span className="menu-label">记忆手动总结</span>
                                    <span className="menu-desc">将新产生的事件整理为记忆</span>
                                </div>
                                <div className="menu-right">
                                    <button
                                        className="ui-btn ui-btn-outline py-1 px-3 ts-12"
                                        onClick={handleManualSummarize}
                                        disabled={summarizing}
                                    >
                                        <Zap size={12} className="mr-1" />
                                        {summarizing
                                            ? (summaryProgress ? `总结 ${summaryProgress.done}/${summaryProgress.total}` : "处理中...")
                                            : "总结"}
                                    </button>
                                </div>
                            </div>
                            <div className="menu-item">
                                <MemorySettingsIcon icon={Brain} color={BINDING_ACCENTS.embedding} />
                                <div className="menu-label-group">
                                    <span className="menu-label">核心档案与锚点手动总结</span>
                                    <span className="menu-desc">将记忆整理为核心档案与锚点</span>
                                </div>
                                <div className="menu-right">
                                    <button
                                        className="ui-btn ui-btn-outline py-1 px-3 ts-12"
                                        onClick={handleManualRebuildCore}
                                        disabled={rebuildingCore}
                                    >
                                        <Archive size={12} className="mr-1" />
                                        {rebuildingCore
                                            ? (coreRebuildProgress ? `更新 ${coreRebuildProgress.done}/${coreRebuildProgress.total}` : "处理中...")
                                            : "总结"}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </>
                )}

                {/* Memory source filter — one entry row, full picker lives in a bottom sheet */}
                <p className="menu-group-desc mx-2">记忆来源</p>
                <div className="menu-group">
                    <button type="button" className="menu-item" onClick={() => setSourcePickerOpen(true)}>
                        <MemorySettingsIcon icon={Filter} color={BINDING_ACCENTS.memory} />
                        <div className="menu-label-group">
                            <span className="menu-label">记忆来源</span>
                            <span className="menu-desc">选择哪些内容参与记忆</span>
                        </div>
                        <div className="menu-right">
                            <span className="menu-desc mr-1">{disabledSourceCount === 0 ? "全部开启" : `已关闭 ${disabledSourceCount} 项`}</span>
                            <ChevronRight size={16} />
                        </div>
                    </button>
                    <button type="button" className="menu-item" onClick={() => setOfflinePickerOpen(true)}>
                        <MemorySettingsIcon icon={MessageCircle} color={BINDING_ACCENTS.memory} />
                        <div className="menu-label-group">
                            <span className="menu-label">线下记忆</span>
                            <span className="menu-desc">线下内容以总结或原文进入上下文</span>
                        </div>
                        <div className="menu-right">
                            <span className="menu-desc mr-1">
                                {(config.offlineMemoryMode ?? "summary") === "raw"
                                    ? `原文（最近 ${config.offlineMemoryRawTurns ?? 5} 轮）`
                                    : "总结"}
                            </span>
                            <ChevronRight size={16} />
                        </div>
                    </button>
                </div>

                {offlinePickerOpen ? (
                    <div className="modal-overlay modal-overlay-bottom" data-ui="modal" onClick={() => setOfflinePickerOpen(false)}>
                        <div className="modal-sheet memory-source-sheet" data-ui="modal-sheet" onClick={event => event.stopPropagation()}>
                            <div className="modal-header" data-ui="modal-header">
                                <span style={{ width: 28 }} />
                                <h3 className="modal-title">线下记忆</h3>
                                <button className="modal-header-btn modal-header-btn-muted" onClick={() => setOfflinePickerOpen(false)}><X size={18} /></button>
                            </div>
                            <div className="modal-body modal-body-tight" data-ui="modal-body">
                                <div className="memory-source-chips" style={{ "--chip-accent": BINDING_ACCENTS.memory } as CSSProperties}>
                                    {(["summary", "raw"] as const).map(mode => {
                                        const active = (config.offlineMemoryMode ?? "summary") === mode;
                                        return (
                                            <button
                                                key={mode}
                                                type="button"
                                                className="memory-source-chip"
                                                data-off={active ? undefined : ""}
                                                aria-pressed={active}
                                                onClick={() => {
                                                    const next = { ...config, offlineMemoryMode: mode };
                                                    setConfig(next);
                                                    saveMemoryConfig(next);
                                                }}
                                            >
                                                {mode === "summary" ? "总结" : "原文"}
                                            </button>
                                        );
                                    })}
                                </div>
                                <p className="menu-desc mx-2" style={{ marginTop: 10 }}>
                                    总结更省注入量；原文保留完整细节，但占用更多上下文。
                                </p>
                                {(config.offlineMemoryMode ?? "summary") === "raw" ? (
                                    <MemorySettingsNumberItem
                                        icon={MessageCircle}
                                        color={BINDING_ACCENTS.memory}
                                        label="原文轮数"
                                        desc="最近 N 轮使用原文，更早的仍用总结"
                                        value={config.offlineMemoryRawTurns ?? 5}
                                        min={1}
                                        max={50}
                                        step={1}
                                        onChange={value => {
                                            const next = { ...config, offlineMemoryRawTurns: value };
                                            setConfig(next);
                                            saveMemoryConfig(next);
                                        }}
                                    />
                                ) : null}
                            </div>
                        </div>
                    </div>
                ) : null}

                {sourcePickerOpen ? (
                    <div className="modal-overlay modal-overlay-bottom" data-ui="modal" onClick={() => setSourcePickerOpen(false)}>
                        <div className="modal-sheet memory-source-sheet" data-ui="modal-sheet" onClick={event => event.stopPropagation()}>
                            <div className="modal-header" data-ui="modal-header">
                                <span style={{ width: 28 }} />
                                <h3 className="modal-title">记忆来源</h3>
                                <button className="modal-header-btn modal-header-btn-muted" onClick={() => setSourcePickerOpen(false)}><X size={18} /></button>
                            </div>
                            <div className="modal-body modal-body-tight" data-ui="modal-body">
                                <div className="memory-source-chips" style={{ "--chip-accent": BINDING_ACCENTS.memory } as CSSProperties}>
                                    {MEMORY_SOURCE_OPTIONS.map(source => {
                                        const allowed = config.shortTermAllowedSources ?? {};
                                        const isChecked = allowed[source.key] !== false;
                                        return (
                                            <button
                                                key={source.key}
                                                type="button"
                                                className="memory-source-chip"
                                                data-off={isChecked ? undefined : ""}
                                                aria-pressed={isChecked}
                                                onClick={() => {
                                                    const next = {
                                                        ...config,
                                                        shortTermAllowedSources: { ...allowed, [source.key]: !isChecked },
                                                    };
                                                    setConfig(next);
                                                    saveMemoryConfig(next);
                                                }}
                                            >
                                                {source.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                    </div>
                ) : null}

                {/* Feature toggles */}
                <p className="menu-group-desc mx-2">自动化</p>
                <div className="menu-group">
                    <div className="menu-item">
                        <MemorySettingsIcon icon={Clock} color={BINDING_ACCENTS.memory} />
                        <div className="menu-label-group">
                            <span className="menu-label">记忆自动总结</span>
                            <span className="menu-desc">每隔一定条数自动将新事件整理为记忆</span>
                        </div>
                        <div className="menu-right">
                            <Toggle checked={config.autoSummarizeEnabled ?? true} onChange={(v) => {
                                const next = { ...config, autoSummarizeEnabled: v };
                                setConfig(next);
                                saveMemoryConfig(next);
                            }} />
                        </div>
                    </div>
                    <MemorySettingsNumberItem
                        icon={Clock}
                        color={BINDING_ACCENTS.api}
                        label="记忆总结间隔"
                        desc="每 N 天自动总结一次"
                        value={config.summarizationIntervalDays ?? 1}
                        min={1}
                        max={30}
                        step={1}
                        onChange={saveInterval}
                    />
                    <MemorySettingsNumberItem
                        icon={Clock}
                        color={BINDING_ACCENTS.api}
                        label="每日结束时间点"
                        desc="该时间点前的事件算入前一天，跨过该时间才算新的一天"
                        value={config.summarizationDayCutoffHour ?? 5}
                        min={0}
                        max={23}
                        step={1}
                        onChange={saveCutoffHour}
                    />
                    <div className="menu-item">
                        <MemorySettingsIcon icon={Brain} color={BINDING_ACCENTS.embedding} />
                        <div className="menu-label-group">
                            <span className="menu-label">核心档案与锚点自动总结</span>
                            <span className="menu-desc">每隔一定条数记忆，自动整理为核心档案与锚点</span>
                        </div>
                        <div className="menu-right">
                            <Toggle checked={config.autoBuildCoreEnabled ?? true} onChange={(v) => {
                                const next = { ...config, autoBuildCoreEnabled: v };
                                setConfig(next);
                                saveMemoryConfig(next);
                            }} />
                        </div>
                    </div>
                    <MemorySettingsNumberItem
                        icon={Brain}
                        color={BINDING_ACCENTS.embedding}
                        label="核心档案与锚点总结间隔"
                        desc="每累积 N 次记忆总结，更新一次核心档案与锚点；未满的次数留到下次累计"
                        value={config.coreSummarizationInterval ?? 5}
                        min={1}
                        max={20}
                        step={1}
                        onChange={saveCoreInterval}
                    />
                    <div className="menu-item">
                        <MemorySettingsIcon icon={Search} color={BINDING_ACCENTS.embedding} />
                        <div className="menu-label-group">
                            <span className="menu-label">向量召回</span>
                            <span className="menu-desc">记忆超出预算时，通过 embedding 按相关性检索</span>
                        </div>
                        <div className="menu-right">
                            <Toggle checked={config.vectorRecallEnabled ?? true} onChange={(v) => {
                                const next = { ...config, vectorRecallEnabled: v };
                                setConfig(next);
                                saveMemoryConfig(next);
                            }} />
                        </div>
                    </div>
                </div>

                {/* Token budget inputs */}
                <p className="menu-group-desc mx-2">控制截断量</p>
                <div className="menu-group">
                    <MemorySettingsNumberItem
                        icon={Users}
                        color={BINDING_ACCENTS.voice}
                        label="短期记忆+最近上下文"
                        desc="聊天历史、朋友圈、群聊与跨应用近期事件截断量"
                        value={config.shortTermTokenBudget}
                        min={MEMORY_TOKEN_BUDGET_MIN.shortTermTokenBudget}
                        max={MEMORY_TOKEN_BUDGET_MAX}
                        step={MEMORY_TOKEN_BUDGET_STEP.shortTermTokenBudget}
                        onChange={value => saveBudget("shortTermTokenBudget", value)}
                    />
                    <MemorySettingsNumberItem
                        icon={Archive}
                        color={BINDING_ACCENTS.memory}
                        label="记忆"
                        desc="总结记忆注入量"
                        value={config.longTermTokenBudget}
                        min={MEMORY_TOKEN_BUDGET_MIN.longTermTokenBudget}
                        max={MEMORY_TOKEN_BUDGET_MAX}
                        step={MEMORY_TOKEN_BUDGET_STEP.longTermTokenBudget}
                        onChange={value => saveBudget("longTermTokenBudget", value)}
                    />
                    <MemorySettingsNumberItem
                        icon={Brain}
                        color={BINDING_ACCENTS.embedding}
                        label="核心档案与锚点"
                        desc="核心档案优先注入，剩余额度给锚点"
                        value={config.coreMemoryTokenBudget}
                        min={MEMORY_TOKEN_BUDGET_MIN.coreMemoryTokenBudget}
                        max={MEMORY_TOKEN_BUDGET_MAX}
                        step={MEMORY_TOKEN_BUDGET_STEP.coreMemoryTokenBudget}
                        onChange={value => saveBudget("coreMemoryTokenBudget", value)}
                    />
                </div>

                {/* Summarization Prompt Editor */}
                <p className="menu-group-desc mx-2">记忆提示词</p>
                <div className="menu-group">
                    <div className="menu-item">
                        <MemorySettingsIcon icon={FileText} color={BINDING_ACCENTS.preset} />
                        <div className="menu-label-group">
                            <span className="menu-label">记忆总结提示词</span>
                            <span className="menu-desc">
                                变量：{"{{char}}"} 角色、{"{{userName}}"} 用户称呼、{"{{earliest}}"} 起始时间、{"{{latest}}"} 结束时间、{"{{events}}"} 记录集合、{"{{existing}}"} 已有记忆候选
                            </span>
                        </div>
                        {!isDefault && (
                            <div className="menu-right">
                                <button onClick={handleResetPrompt} className="menu-label menu-label-danger ts-12 underline">
                                    恢复默认
                                </button>
                            </div>
                        )}
                    </div>
                    <div className="px-4 pb-4 flex flex-col gap-3">
                        <textarea
                            value={currentPrompt}
                            onChange={e => setEditingPrompt(e.target.value)}
                            className="ui-textarea w-full min-h-[200px] ts-14 leading-relaxed resize-y"
                        />
                        {isModified && (
                            <button
                                onClick={handleSavePrompt}
                                className="ui-btn ui-btn-primary p-2.5 w-full"
                            >
                                <Zap size={14} className="mr-1.5" /> 保存提词配置
                            </button>
                        )}
                    </div>
                </div>

                <p className="menu-group-desc mx-2">核心档案提示词</p>
                <div className="menu-group">
                    <div className="menu-item">
                        <MemorySettingsIcon icon={FileText} color={BINDING_ACCENTS.embedding} />
                        <div className="menu-label-group">
                            <span className="menu-label">核心档案总结提示词</span>
                            <span className="menu-desc">
                                变量：{"{{char}}"} 角色、{"{{userName}}"} 用户称呼、{"{{charProfile}}"} 角色人设、{"{{earliest}}"} 起始时间、{"{{latest}}"} 结束时间、{"{{currentCore}}"} 当前核心档案、{"{{events}}"} 新增记忆；锚点由程序从关系记忆自动提取，不使用此提示词
                            </span>
                        </div>
                        {!isCoreDefault && (
                            <div className="menu-right">
                                <button onClick={handleResetCorePrompt} className="menu-label menu-label-danger ts-12 underline">
                                    恢复默认
                                </button>
                            </div>
                        )}
                    </div>
                    <div className="px-4 pb-4 flex flex-col gap-3">
                        <textarea
                            value={currentCorePrompt}
                            onChange={e => setEditingCorePrompt(e.target.value)}
                            className="ui-textarea w-full min-h-[200px] ts-14 leading-relaxed resize-y"
                        />
                        {isCoreModified && (
                            <button
                                onClick={handleSaveCorePrompt}
                                className="ui-btn ui-btn-primary p-2.5 w-full"
                            >
                                <Archive size={14} className="mr-1.5" /> 保存核心档案提示词配置
                            </button>
                        )}
                    </div>
                </div>
            </div>
        );
    }

    // ── Character List View ──
    return (
        <div className="mem-picker">
            <div className="mem-picker-card">
                <p className="mem-picker-cover-title">Every moment we shared becomes a timeless memory</p>
                <div className="mem-picker-divider"><span>✦</span></div>
                <div className="mem-picker-cover-wrap">
                    {"MEMORY".split("").map((ch, i) => (
                        <span key={i} className={`mem-picker-cover-letter mem-picker-letter-${i}`}>{ch}</span>
                    ))}
                    <div className="mem-picker-cover-clip">
                        {(() => {
                            const coverSrc = pickedCharId
                                ? (characters.find(c => c.character.id === pickedCharId)?.character.avatar || "")
                                : (resolveUserIdentity()?.avatarUrl || "");
                            return coverSrc ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                    src={coverSrc}
                                    alt=""
                                    className="mem-picker-cover"
                                    draggable={false}
                                />
                            ) : null;
                        })()}
                    </div>
                </div>

                <div className="mem-picker-body">
                    <p className="mem-picker-prompt">
                        你想查看谁的记忆呢？<br />
                        <span className="mem-picker-hint">点击TA的卡片查看吧</span>
                    </p>

                    <div className="mem-picker-chips">
                        {characters.map(({ character }) => (
                            <button
                                key={character.id}
                                className="ui-chip"
                                {...(pickedCharId === character.id ? { "data-selected": "" } : {})}
                                onClick={() => setPickedCharId(pickedCharId === character.id ? null : character.id)}
                            >
                                {character.name}
                            </button>
                        ))}
                    </div>

                    <div className="mem-picker-tear">
                        <div className="mem-picker-tear-line"><span>✦</span></div>
                    </div>

                    <div className="mem-picker-action">
                        <button
                            className="ui-chip ui-chip-lg"
                            {...(pickedCharId ? { "data-selected": "" } : {})}
                            onClick={() => pickedCharId && handleSelectChar(loadCharacters().find(c => c.id === pickedCharId)!)}
                        >
                            查看TA的记忆
                        </button>
                    </div>

                    <div className="mem-picker-footer">
                        <span>OBSERVER · 记忆观察员</span>
                        <span>{characters.length} PROFILES</span>
                        <span>{new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" })}</span>
                    </div>
                </div>
            </div>
        </div>
    );
}
