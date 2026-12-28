"use client";

import { useState, useEffect, useRef, useContext, useCallback, useMemo } from "react";
import { Plus, Upload, Download, Trash2, RotateCcw, ChevronLeft, ChevronDown, GripVertical, MessageSquare, AlertCircle, Maximize2, Copy, Replace, CheckSquare, Check, Combine, FileOutput, MoreHorizontal, FolderPlus, ArrowUp, ArrowDown } from "lucide-react";
import {
    loadPresets,
    savePresets,
    createPreset,
    parsePresetFromJson,
    resetBuiltinPreset,
    UNSUPPORTED_IMPORT_FORMAT,
} from "@/lib/settings-storage";
import type { CompositePresetSegment, GenerationParameterKey, PresetConfig, PresetPromptGroup, Prompt, PromptOrderEntry } from "@/lib/settings-types";
import {
    GENERATION_PARAMETER_KEYS,
    resolveEnabledGenerationParameters,
} from "@/lib/generation-parameters";
import {
    areTagsEqual,
    CONTENT_SCOPE_TAG_GROUPS,
    getPromptScopeTagSets,
    getPromptTags as getScopedPromptTags,
    getTagsLabel,
    isPromptScopeExplicitNone,
    resolveContentTagLabel,
    type TagGroupProfile,
} from "@/lib/content-tag-utils";
import { buildCustomAppTagGroups, findTagGroupForTags, flattenTagGroups } from "@/lib/custom-app-tag-profiles";
import { CUSTOM_APPS_UPDATED_EVENT, loadInstalledCustomApps } from "@/lib/custom-app-storage";
import type { InstalledCustomApp } from "@/lib/custom-app-types";
import { SettingsContext } from "../phone-settings-app";
import { BottomSheet, ConfirmDialog, TextExpandModal } from "@/components/ui/modal";
import { Alert } from "@/components/ui/feedback";
import { isCompositePreset, resolveCompositePresets } from "@/lib/composite-preset";
import { PresetComposer } from "./preset-composer";
import { SwipeActionRow, useSwipeActions } from "@/components/ui/swipe-actions";
import { notifyMascotPageContext } from "@/lib/mascot-events";
import { useTouchSort } from "@/lib/use-touch-sort";

// ── Tag helpers for backward compat (tags[] > featureTag + followUpOnly) ──
function getPromptTags(p: Prompt): string[] {
    return getScopedPromptTags(p);
}

/** 条目是否命中选中的 App 大类集合（多选；空集合视为未筛选，全部命中）。 */
function matchesSelectedAppTags(p: Prompt, tags: Set<string>): boolean {
    if (!tags || tags.size === 0) return true;
    if (isPromptScopeExplicitNone(p)) return false;
    const scopeSets = getPromptScopeTagSets(p);
    // 通用条目（未设置范围）在任何 App 筛选下都显示
    if (scopeSets.length === 0) return true;
    return scopeSets.some(set => set.some(tag => tags.has(tag)));
}

function getPromptTagsInlineLabel(p: Prompt): string {
    const tags = getPromptTags(p);
    return tags.length > 0 ? tags.map(resolveContentTagLabel).join(" · ") : "通用";
}

// ── Marker 名称自动识别（手动编辑与桌宠填表共用） ──
// marker 条目靠 identifier 注入内容，条目名称命中下表时自动补齐 identifier + marker。
const MARKER_NAMES: Record<string, string> = {
    "◇ 用户人设": "personaDescription", "◇ 世界书（角色前）": "worldInfoBefore",
    "◇ 角色描述": "charDescription", "◇ 角色性格": "charPersonality",
    "◇ 角色关系": "characterRelations",
    "◇ 世界书（角色后）": "worldInfoAfter",
    "◇ 日程": "calendarSchedule",
    "◇ 核心记忆": "memoryCore", "◇ 长期记忆": "memoryLongTerm",
    "◇ [短期记忆]": "shortTermMemory",
};

// 宽松匹配：忽略 ◇ 前缀、空白和方括号，"用户人设" / "◇ 用户人设" 都能命中
function normalizeMarkerName(name: string): string {
    return name.replace(/[◇\s\[\]]/g, "");
}

const MARKER_NAMES_NORMALIZED: Record<string, string> = Object.fromEntries(
    Object.entries(MARKER_NAMES).map(([name, id]) => [normalizeMarkerName(name), id])
);

function matchMarkerByName(name: string): string | null {
    return MARKER_NAMES_NORMALIZED[normalizeMarkerName(name)] ?? null;
}

// 构建「有序 + 孤儿」的条目列表，并按 identifier 去重。
// 若 prompt_order 含重复 entry 或 prompts 含重复 identifier，会导致同一条目渲染多次、
// reorder 索引错位、touch 拖拽拖到错误的条目；这里统一保首个出现，保证渲染与重排视图唯一。
function buildDisplayedPrompts(preset: PresetConfig): Prompt[] {
    const seen = new Set<string>();
    const out: Prompt[] = [];
    const push = (p?: Prompt) => {
        if (p && !seen.has(p.identifier)) {
            seen.add(p.identifier);
            out.push(p);
        }
    };
    if (preset.prompt_order && preset.prompt_order.length > 0) {
        for (const e of preset.prompt_order) {
            push(preset.prompts.find(x => x.identifier === e.identifier));
        }
    }
    for (const p of preset.prompts || []) push(p);
    return out;
}

type AppFilterMode = "highlight" | "only-show" | "collapse" | "group-collapse";

/** 按 App 筛选的操作模式中文名，折叠时显示在标题右侧。 */
const APP_FILTER_MODE_LABELS: Record<AppFilterMode, string> = {
    highlight: "高亮",
    "only-show": "仅显示",
    collapse: "仅折叠",
    "group-collapse": "同类折叠",
};

const GENERATION_PARAMETER_OPTIONS: Array<{ key: GenerationParameterKey; label: string; title: string }> = [
    { key: "temperature", label: "Temperature", title: "Temperature" },
    { key: "top_p", label: "Top P", title: "Top P" },
    { key: "top_k", label: "Top K", title: "Top K" },
    { key: "min_p", label: "Min P", title: "Min P" },
    { key: "top_a", label: "Top A", title: "Top A" },
    { key: "repetition_penalty", label: "重复惩罚", title: "Repetition Penalty" },
    { key: "frequency_penalty", label: "频率惩罚", title: "Frequency Penalty" },
    { key: "presence_penalty", label: "存在惩罚", title: "Presence Penalty" },
    { key: "max_tokens", label: "Max Tokens", title: "Max Tokens" },
];

type PromptRenderItem =
    | { type: "item"; prompt: Prompt }
    | { type: "collapsed"; prompts: Prompt[]; groupKey: string; label: string }
    | { type: "collapse-header"; groupKey: string; label: string; count: number }
    | { type: "prompt-group-header"; groupKey: string; label: string; count: number; prompts: Prompt[] };

/**
 * 拖拽落点是「折叠行」或「展开组标题」时，换算成完整顺序里的目标下标。
 * 这两种行不是条目本身：折叠行代表一整组条目，组标题下方紧跟的 count 行才是组内条目。
 * 往下拖越过折叠行 → 落在这组之后；往上拖，或落在组标题上 → 落在这组第一条之前。
 * 返回值沿用条目拖拽的约定：目标在拖动条目之后表示落在它后面，在之前表示落在它前面。
 * 组内没有可作为落点的条目时返回 -1。
 */
function resolveGroupRowDropIndex(
    renderItems: PromptRenderItem[],
    fromRenderIndex: number,
    toRenderIndex: number,
    displayed: Prompt[],
    fromIndex: number,
    isMoving: (prompt: Prompt) => boolean,
): number {
    const target = renderItems[toRenderIndex];
    if (!target || target.type === "item") return -1;
    const members = target.type === "collapsed" || target.type === "prompt-group-header"
        ? target.prompts
        : renderItems
            .slice(toRenderIndex + 1, toRenderIndex + 1 + target.count)
            .flatMap(item => (item.type === "item" ? [item.prompt] : []));
    const memberIndices = members
        .filter(prompt => !isMoving(prompt))
        .map(prompt => displayed.findIndex(entry => entry.identifier === prompt.identifier))
        .filter(index => index >= 0);
    if (memberIndices.length === 0) return -1;
    if ((target.type === "collapsed" || target.type === "prompt-group-header") && toRenderIndex > fromRenderIndex) {
        const last = Math.max(...memberIndices);
        return last > fromIndex ? last : last + 1;
    }
    const first = Math.min(...memberIndices);
    return first < fromIndex ? first : first - 1;
}

function buildPromptRenderItems(
    preset: PresetConfig,
    tagGroups: TagGroupProfile[],
    filterMode: AppFilterMode,
    filterTags: Set<string>,
    expandedGroups: Set<string>,
): PromptRenderItem[] {
    const allPrompts = buildDisplayedPrompts(preset);
    const matchesFilter = (prompt: Prompt) => matchesSelectedAppTags(prompt, filterTags);
    const hasFilter = filterTags.size > 0;

    if (filterMode === "only-show" && hasFilter) {
        return allPrompts.filter(matchesFilter).map(prompt => ({ type: "item", prompt }));
    }

    const getGroupKey = (prompt: Prompt): string => {
        const promptTags = getPromptTags(prompt);
        if (promptTags.length === 0) return "__universal__";
        const group = findTagGroupForTags(tagGroups, promptTags);
        return group?.tags[0] || promptTags[0];
    };
    const getGroupLabel = (tag: string): string => {
        if (tag === "__universal__") return "通用";
        return tagGroups.find(group => group.tags[0] === tag)?.label || tag;
    };

    if (filterMode !== "collapse" && filterMode !== "group-collapse") {
        return allPrompts.map(prompt => ({ type: "item", prompt }));
    }

    const makeCollapsedOrExpanded = (prompts: Prompt[], key: string, label: string): PromptRenderItem[] => {
        if (expandedGroups.has(key)) {
            return [
                { type: "collapse-header", groupKey: key, label, count: prompts.length },
                ...prompts.map(prompt => ({ type: "item" as const, prompt })),
            ];
        }
        return [{ type: "collapsed", prompts, groupKey: key, label }];
    };
    const participates = (prompt: Prompt): boolean => !hasFilter || matchesFilter(prompt);

    if (filterMode === "group-collapse") {
        const byGroup = new Map<string, Prompt[]>();
        for (const prompt of allPrompts) {
            if (!participates(prompt)) continue;
            const groupKey = getGroupKey(prompt);
            const group = byGroup.get(groupKey) || [];
            group.push(prompt);
            byGroup.set(groupKey, group);
        }

        const result: PromptRenderItem[] = [];
        const seenGroups = new Set<string>();
        for (const prompt of allPrompts) {
            if (!participates(prompt)) {
                result.push({ type: "item", prompt });
                continue;
            }
            const groupKey = getGroupKey(prompt);
            if (seenGroups.has(groupKey)) continue;
            seenGroups.add(groupKey);
            const group = byGroup.get(groupKey) || [];
            if (group.length >= 2) {
                result.push(...makeCollapsedOrExpanded(group, `g-${groupKey}`, getGroupLabel(groupKey)));
            } else {
                result.push({ type: "item", prompt });
            }
        }
        return result;
    }

    const result: PromptRenderItem[] = [];
    let index = 0;
    let segmentIndex = 0;
    while (index < allPrompts.length) {
        const prompt = allPrompts[index];
        const groupKey = getGroupKey(prompt);
        if (!participates(prompt)) {
            result.push({ type: "item", prompt });
            index += 1;
            continue;
        }

        const group: Prompt[] = [];
        let nextIndex = index;
        while (
            nextIndex < allPrompts.length
            && participates(allPrompts[nextIndex])
            && getGroupKey(allPrompts[nextIndex]) === groupKey
        ) {
            group.push(allPrompts[nextIndex]);
            nextIndex += 1;
        }
        if (group.length >= 2) {
            result.push(...makeCollapsedOrExpanded(
                group,
                `g-${groupKey}-seg${segmentIndex++}`,
                getGroupLabel(groupKey),
            ));
        } else {
            result.push({ type: "item", prompt });
        }
        index = nextIndex;
    }
    return result;
}

/**
 * 按预设自定义分组展示：保持条目原有顺序，连续且同组的条目收在一个组标题下。
 * 分组默认折叠，展开状态由 expandedGroupIds 控制；未分组的条目原样展示。
 * showEmptyGroups 为真时，没有任何条目的分组也显示组标题（按 promptGroups 顺序落在相邻非空分组之间）。
 */
function applyPromptGroups(
    preset: PresetConfig,
    items: PromptRenderItem[],
    expandedGroupIds: Set<string>,
    showEmptyGroups: boolean = false,
): PromptRenderItem[] {
    const groups = preset.promptGroups;
    const mapping = preset.promptGroupMap;
    if (!groups?.length || !mapping) return items;
    const groupById = new Map(groups.map(group => [group.id, group]));
    const out: PromptRenderItem[] = [];
    let runGroupId: string | null = null;
    let runPrompts: Prompt[] = [];

    const flushRun = () => {
        if (!runGroupId || runPrompts.length === 0) return;
        const group = groupById.get(runGroupId);
        if (!group) {
            runPrompts.forEach(prompt => out.push({ type: "item", prompt }));
        } else {
            out.push({ type: "prompt-group-header", groupKey: runGroupId, label: group.name, count: runPrompts.length, prompts: runPrompts });
            if (expandedGroupIds.has(runGroupId)) {
                runPrompts.forEach(prompt => out.push({ type: "item", prompt }));
            }
        }
        runGroupId = null;
        runPrompts = [];
    };

    for (const item of items) {
        if (item.type !== "item") {
            flushRun();
            out.push(item);
            continue;
        }
        const groupId = mapping[item.prompt.identifier];
        if (!groupId || !groupById.has(groupId)) {
            flushRun();
            out.push(item);
            continue;
        }
        if (groupId !== runGroupId) {
            flushRun();
            runGroupId = groupId;
        }
        runPrompts.push(item.prompt);
    }
    flushRun();

    if (showEmptyGroups) {
        const nonEmptyGroupIds = new Set(
            (preset.prompts ?? [])
                .map(prompt => mapping[prompt.identifier])
                .filter((groupId): groupId is string => Boolean(groupId)),
        );
        const emptyGroups = groups.filter(group => !nonEmptyGroupIds.has(group.id));
        if (emptyGroups.length > 0) {
            const headerIndexByGroup = new Map<string, number>();
            out.forEach((item, index) => {
                if (item.type === "prompt-group-header" && !headerIndexByGroup.has(item.groupKey)) {
                    headerIndexByGroup.set(item.groupKey, index);
                }
            });
            for (const group of emptyGroups) {
                const groupIndex = groups.findIndex(entry => entry.id === group.id);
                let insertAt = -1;
                // 优先落在后一个已渲染的非空分组之前
                for (let i = groupIndex + 1; i < groups.length; i += 1) {
                    const nextHeader = headerIndexByGroup.get(groups[i].id);
                    if (nextHeader !== undefined) {
                        insertAt = nextHeader;
                        break;
                    }
                }
                // 后面没有非空分组时，落在前一个非空分组整块之后
                if (insertAt < 0) {
                    for (let i = groupIndex - 1; i >= 0; i -= 1) {
                        const prevHeader = headerIndexByGroup.get(groups[i].id);
                        if (prevHeader === undefined) continue;
                        let end = prevHeader + 1;
                        while (end < out.length) {
                            const next = out[end];
                            if (next.type === "item" && mapping[next.prompt.identifier] === groups[i].id) end += 1;
                            else break;
                        }
                        insertAt = end;
                        break;
                    }
                }
                if (insertAt < 0) insertAt = out.length;
                out.splice(insertAt, 0, {
                    type: "prompt-group-header",
                    groupKey: group.id,
                    label: group.name,
                    count: 0,
                    prompts: [],
                });
                for (const [key, value] of headerIndexByGroup) {
                    if (value >= insertAt) headerIndexByGroup.set(key, value + 1);
                }
                headerIndexByGroup.set(group.id, insertAt);
            }
        }
    }
    return out;
}

const MASCOT_PRESET_STORAGE_TOOL_NAMES = new Set([
    "创建剧情预设",
    "克隆内置预设",
    "复制预设",
    "添加预设条目",
    "更新预设条目",
    "更新预设信息",
]);

const AutoResizeTextarea = ({ value, onChange, placeholder, style, rows = 1, className }: { value: string, onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void, placeholder?: string, style?: React.CSSProperties, rows?: number, className?: string }) => {
    const textareaRef = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        if (textareaRef.current) {
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
        }
    }, [value]);

    return (
        <textarea
            ref={textareaRef}
            value={value}
            onChange={onChange}
            placeholder={placeholder}
            rows={rows}
            className={`resize-none overflow-hidden ${className || ""}`}
            style={style}
        />
    );
};

export function PresetManager({ isActive = true }: { isActive?: boolean } = {}) {
    const [presets, setPresets] = useState<PresetConfig[]>([]);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [viewMode, setViewMode] = useState<"list" | "detail">("list");
    const [editingPromptId, setEditingPromptId] = useState<string | null>(null);
    const [confirmExportId, setConfirmExportId] = useState<string | null>(null);
    const [confirmConvertId, setConfirmConvertId] = useState<string | null>(null);
    const [confirmResetId, setConfirmResetId] = useState<string | null>(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [confirmDeleteEntry, setConfirmDeleteEntry] = useState<string | null>(null);
    const [isLoaded, setIsLoaded] = useState(false);
    const [paramsOpen, setParamsOpen] = useState(false);
    const [parameterPickerOpen, setParameterPickerOpen] = useState(false);
    const [expandTarget, setExpandTarget] = useState<{ identifier: string; field: string } | null>(null);
    const [scopePickerPromptId, setScopePickerPromptId] = useState<string | null>(null);
    const [importError, setImportError] = useState<string | null>(null);
    const [customApps, setCustomApps] = useState<InstalledCustomApp[]>([]);
    // ── 多选模式（右滑选中 / 批量操作 / 多选拖拽） ──
    const [selectMode, setSelectMode] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
    const [selectionPresetId, setSelectionPresetId] = useState<string | null>(null);
    const [confirmDeleteSelected, setConfirmDeleteSelected] = useState(false);
    // ── 条目分组（仅展示用） ──
    const [expandedPromptGroups, setExpandedPromptGroups] = useState<Set<string>>(new Set());
    const [promptGroupPickerOpen, setPromptGroupPickerOpen] = useState(false);
    const [stitchOpen, setStitchOpen] = useState(false);
    const [stitchSourcePresetId, setStitchSourcePresetId] = useState("");
    const [stitchSelectedIds, setStitchSelectedIds] = useState<Set<string>>(new Set());
    const [stitchInsertAfter, setStitchInsertAfter] = useState("__end__");
    // 导入条目时放入目标预设的分组
    const [stitchTargetGroupId, setStitchTargetGroupId] = useState("");
    const [stitchNewGroupName, setStitchNewGroupName] = useState("");
    const [stitchGroupPickerOpen, setStitchGroupPickerOpen] = useState(false);
    const stitchGroupPickerRef = useRef<HTMLDivElement | null>(null);

    // ── 按 App 筛选（高亮/仅显示/仅折叠/同类折叠） ──
    const [appFilterMode, setAppFilterMode] = useState<AppFilterMode>("highlight");
    const [appFilterPanelOpen, setAppFilterPanelOpen] = useState(false);
    const [appFilterTags, setAppFilterTags] = useState<Set<string>>(new Set()); // 选中的大类 tag 集合（可多选）
    const [expandedCollapseGroups, setExpandedCollapseGroups] = useState<Set<string>>(new Set()); // 已展开的折叠组 key

    const toggleFilterTag = useCallback((tag: string) => {
        setAppFilterTags(prev => {
            const next = new Set(prev);
            if (next.has(tag)) next.delete(tag);
            else next.add(tag);
            return next;
        });
    }, []);

    const fileInputRef = useRef<HTMLInputElement>(null);

    const { setSubpageTitle, setOverrideBack, setSubpageRightAction } = useContext(SettingsContext);

    // Initial load
    useEffect(() => {
        const loaded = loadPresets();
        if (loaded.length > 0) {
            setPresets(loaded);
        }
        setCustomApps(loadInstalledCustomApps());
        setIsLoaded(true);
    }, []);

    useEffect(() => {
        const refreshCustomApps = () => setCustomApps(loadInstalledCustomApps());
        const refreshPresets = () => setPresets(loadPresets());
        window.addEventListener(CUSTOM_APPS_UPDATED_EVENT, refreshCustomApps);
        window.addEventListener("settings-presets-updated", refreshPresets);
        return () => {
            window.removeEventListener(CUSTOM_APPS_UPDATED_EVENT, refreshCustomApps);
            window.removeEventListener("settings-presets-updated", refreshPresets);
        };
    }, []);

    const tagGroups = useMemo(() => [
        ...CONTENT_SCOPE_TAG_GROUPS,
        ...buildCustomAppTagGroups(customApps, {
            prompts: presets.flatMap(preset => preset.prompts ?? []),
        }),
    ], [customApps, presets]);

    const tagProfiles = useMemo(() => flattenTagGroups(tagGroups), [tagGroups]);
    const describePromptScopes = useCallback((prompt: Prompt): string => {
        if (isPromptScopeExplicitNone(prompt)) return "未选择";
        const sets = getPromptScopeTagSets(prompt);
        if (sets.length === 0) return "通用";
        const hasSet = (set: string[]) => sets.some(item => areTagsEqual(item, set));
        const labels: string[] = [];
        const covered = new Set<string>();
        for (const group of tagGroups) {
            if (group.id === "universal") continue;
            const individual = group.minors.filter(minor => !areTagsEqual(minor.tags, group.tags));
            if (individual.length === 0) {
                if (hasSet(group.tags)) {
                    labels.push(group.label);
                    covered.add(JSON.stringify(group.tags));
                }
                continue;
            }
            // 整组都选中时只显示分类名，避免标签过长
            if (individual.every(minor => hasSet(minor.tags))) {
                labels.push(group.label);
                for (const minor of group.minors) covered.add(JSON.stringify(minor.tags));
            }
        }
        for (const set of sets) {
            if (covered.has(JSON.stringify(set))) continue;
            const group = tagGroups.find(item => item.id !== "universal" && areTagsEqual(item.tags, set));
            labels.push(group ? group.label : getTagsLabel(set, tagProfiles));
        }
        return labels.length > 3 ? `${labels.slice(0, 2).join("、")} 等 ${labels.length} 项` : labels.join("、");
    }, [tagGroups, tagProfiles]);
    const activePreset = useMemo(
        () => presets.find(preset => preset.id === editingId) ?? null,
        [editingId, presets],
    );
    // 应用内筛选后的条目（还没套自定义分组折叠）：用于判断条目是否可选
    const filteredPromptItems = useMemo(() => (
        activePreset
            ? buildPromptRenderItems(activePreset, tagGroups, appFilterMode, appFilterTags, expandedCollapseGroups)
            : []
    ), [activePreset, appFilterMode, appFilterTags, expandedCollapseGroups, tagGroups]);
    const promptRenderItems = useMemo(() => {
        if (!activePreset) return [];
        // 缝合预设也支持自己的分组展示（用的是它自身的 promptGroups，不继承源预设）
        // 空区块只在默认展示模式下插入（折叠/筛选模式下条目会被收敛成组，找不到可靠锚点）
        const showEmptyGroups = appFilterMode === "highlight";
        return applyPromptGroups(activePreset, filteredPromptItems, expandedPromptGroups, showEmptyGroups);
    }, [activePreset, filteredPromptItems, expandedPromptGroups, appFilterMode]);
    // 可选集合：分组折叠只是隐藏条目，不影响它是否已被选中
    const selectablePromptIds = useMemo(
        () => new Set(
            filteredPromptItems
                .filter((item): item is Extract<PromptRenderItem, { type: "item" }> => item.type === "item")
                .map(item => item.prompt.identifier),
        ),
        [filteredPromptItems],
    );
    const actionableSelectedIds = useMemo(() => {
        if (!editingId || selectionPresetId !== editingId) return new Set<string>();
        return new Set([...selectedIds].filter(identifier => selectablePromptIds.has(identifier)));
    }, [editingId, selectedIds, selectionPresetId, selectablePromptIds]);

    useEffect(() => {
        setSelectMode(false);
        setSelectedIds(new Set());
        setSelectionPresetId(null);
        setConfirmDeleteSelected(false);
        setParameterPickerOpen(false);
        setExpandedPromptGroups(new Set());
        setPromptGroupPickerOpen(false);
    }, [editingId, viewMode]);

    useEffect(() => {
        setSelectedIds(previous => {
            const next = new Set([...previous].filter(identifier => selectablePromptIds.has(identifier)));
            if (next.size === previous.size && [...next].every(identifier => previous.has(identifier))) return previous;
            return next;
        });
    }, [selectablePromptIds]);

    const containerRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (viewMode === "detail" && editingId) {
            setOverrideBack(() => () => setViewMode("list"));
            const target = presets.find(p => p.id === editingId);
            setSubpageTitle(target?.name || "预设详情");
        } else {
            setOverrideBack(null);
            setSubpageTitle(null);
        }
    }, [viewMode, editingId, presets, setOverrideBack, setSubpageTitle]);

    useEffect(() => {
        // Reset scroll only when changing view/preset, not on every field edit.
        const scrollParent = containerRef.current?.closest(".page-body");
        if (scrollParent) scrollParent.scrollTop = 0;
    }, [viewMode, editingId]);

    // 预设条目区的「回到顶部/底部」悬浮按钮：滚动时出现，停止滚动后自动隐藏
    const jumpButtonsTimer = useRef<number | null>(null);
    const [jumpButtonsVisible, setJumpButtonsVisible] = useState(false);
    const [jumpButtonsPos, setJumpButtonsPos] = useState({ right: 16, bottom: 96 });

    useEffect(() => {
        if (viewMode !== "detail") {
            setJumpButtonsVisible(false);
            return;
        }
        const pageBody = containerRef.current?.closest(".page-body") as HTMLElement | null;
        if (!pageBody) return;
        const updatePosition = () => {
            const rect = pageBody.getBoundingClientRect();
            setJumpButtonsPos({
                right: Math.max(12, window.innerWidth - rect.right + 14),
                bottom: Math.max(12, window.innerHeight - rect.bottom + 14),
            });
        };
        const scheduleHide = () => {
            if (jumpButtonsTimer.current) window.clearTimeout(jumpButtonsTimer.current);
            jumpButtonsTimer.current = window.setTimeout(() => setJumpButtonsVisible(false), 1200);
        };
        const handleScroll = () => {
            updatePosition();
            setJumpButtonsVisible(true);
            scheduleHide();
        };
        updatePosition();
        pageBody.addEventListener("scroll", handleScroll, { passive: true });
        window.addEventListener("resize", updatePosition);
        return () => {
            pageBody.removeEventListener("scroll", handleScroll);
            window.removeEventListener("resize", updatePosition);
            if (jumpButtonsTimer.current) window.clearTimeout(jumpButtonsTimer.current);
        };
    }, [viewMode]);

    const scrollPageToEdge = useCallback((edge: "top" | "bottom") => {
        const pageBody = containerRef.current?.closest(".page-body") as HTMLElement | null;
        if (!pageBody) return;
        pageBody.scrollTo({ top: edge === "top" ? 0 : pageBody.scrollHeight, behavior: "smooth" });
        setJumpButtonsVisible(true);
        if (jumpButtonsTimer.current) window.clearTimeout(jumpButtonsTimer.current);
        jumpButtonsTimer.current = window.setTimeout(() => setJumpButtonsVisible(false), 1200);
    }, []);

    // Send mascot context when viewing preset detail (only when this tab is active)
    useEffect(() => {
        if (!isActive) return;
        if (viewMode === "detail" && editingId) {
            const preset = presets.find(p => p.id === editingId);
            if (!preset) return;
            const fields: Record<string, string> = {
                presetId: editingId,
                presetName: preset.name,
                presetDescription: preset.description || "",
                promptCount: String(preset.prompts.length),
            };
            // Include current prompt_order
            if (preset.prompt_order && preset.prompt_order.length > 0) {
                fields.current_prompt_order = preset.prompt_order.map(e => `${e.identifier}(${e.enabled ? "on" : "off"})`).join(" → ");
            }
            // Include full prompt data
            for (let i = 0; i < preset.prompts.length; i++) {
                const p = preset.prompts[i];
                const prefix = `prompt_${i}`;
                fields[`${prefix}_identifier`] = p.identifier;
                fields[`${prefix}_name`] = p.name;
                fields[`${prefix}_role`] = p.role;
                fields[`${prefix}_marker`] = p.marker ? "true" : "false";
                if (!p.marker && p.content) {
                    fields[`${prefix}_content`] = p.content;
                }
                if (p.system_prompt) fields[`${prefix}_system_prompt`] = "true";
            }
            notifyMascotPageContext({
                page: "presets",
                mode: "editing",
                label: `预设 · ${preset.name}`,
                fields,
            });
        } else if (viewMode === "list") {
            notifyMascotPageContext({
                page: "presets",
                mode: "viewing",
                label: "预设列表",
                fields: {},
            });
        }
    }, [viewMode, editingId, presets, isActive]);

    // Reset mascot context on unmount
    useEffect(() => {
        return () => {
            notifyMascotPageContext({ page: "desktop", mode: "idle", label: "桌面", fields: {} });
        };
    }, []);

    // Listen for mascot fill events — assembles preset from prompt_N_xxx actions
    const editingIdRef = useRef(editingId);
    editingIdRef.current = editingId;

    useEffect(() => {
        const onFill = (e: Event) => {
            const { field, value } = (e as CustomEvent).detail;
            const presetId = editingIdRef.current;

            if (MASCOT_PRESET_STORAGE_TOOL_NAMES.has(field)) {
                const loaded = loadPresets();
                setPresets(loaded);
                if (presetId && !loaded.some(p => p.id === presetId)) {
                    setEditingId(null);
                    setViewMode("list");
                }
                return;
            }

            if (!presetId) return;

            setPresets(prev => {
                const idx = prev.findIndex(p => p.id === presetId);
                if (idx < 0) return prev;
                const preset = { ...prev[idx] };
                let handled = false;

                if (field === "preset_name") {
                    preset.name = value;
                    handled = true;
                } else if (field === "preset_description") {
                    preset.description = value;
                    handled = true;
                } else if (field === "prompt_order") {
                    try {
                        const parsed = JSON.parse(value);
                        let newOrder: PromptOrderEntry[];
                        if (Array.isArray(parsed) && parsed.length > 0) {
                            newOrder = (parsed[0].order ? parsed[0].order : parsed) as PromptOrderEntry[];
                        } else {
                            newOrder = [];
                        }
                        if (newOrder.length > 0) {
                            preset.prompt_order = newOrder;
                            // Re-sort prompts array to match new order
                            const orderMap = new Map(newOrder.map((e, i) => [e.identifier, i]));
                            preset.prompts = [...preset.prompts].sort((a, b) => {
                                const ia = orderMap.get(a.identifier) ?? 999;
                                const ib = orderMap.get(b.identifier) ?? 999;
                                return ia - ib;
                            });
                        }
                        handled = true;
                    } catch {
                        // Ignore invalid preset order payloads.
                    }
                } else if (field.startsWith("prompt_")) {
                    const match = field.match(/^prompt_(\d+)_(\w+)$/);
                    if (match) {
                        const promptIdx = parseInt(match[1], 10);
                        const subfield = match[2];
                        // Ensure prompts array is large enough
                        const prompts = [...preset.prompts];
                        while (prompts.length <= promptIdx) {
                            prompts.push({
                                identifier: `prompt_${prompts.length}`,
                                name: "",
                                role: "system",
                                content: "",
                                injection_position: 0,
                                injection_depth: 4,
                                enabled: true,
                                marker: false,
                                system_prompt: false,
                                forbid_overrides: false,
                            });
                        }
                        const prompt = { ...prompts[promptIdx] };
                        const previousIdentifier = prompt.identifier;
                        if (subfield === "identifier") {
                            prompt.identifier = value;
                            handled = true;
                        }
                        else if (subfield === "name") {
                            prompt.name = value;
                            handled = true;
                        }
                        else if (subfield === "role") {
                            prompt.role = value as "system" | "user" | "assistant";
                            handled = true;
                        }
                        else if (subfield === "content") {
                            prompt.content = value;
                            handled = true;
                        }
                        else if (subfield === "marker") {
                            prompt.marker = value === "true";
                            if (prompt.marker) {
                                prompt.content = "";
                                prompt.injection_depth = 0;
                            }
                            handled = true;
                        }
                        else if (subfield === "system_prompt") {
                            prompt.system_prompt = value === "true";
                            handled = true;
                        }
                        if (!handled) return prev;
                        // Auto-detect marker by matching fixed names
                        const autoMarkerId = subfield === "name" ? matchMarkerByName(value) : null;
                        if (autoMarkerId && !prompts.some((p, pi) => pi !== promptIdx && p.identifier === autoMarkerId)) {
                            prompt.marker = true;
                            prompt.identifier = autoMarkerId;
                            prompt.content = "";
                            prompt.injection_depth = 0;
                        }
                        // Auto-generate identifier from name if not set or still placeholder
                        if (!prompt.marker && prompt.name && (!prompt.identifier || prompt.identifier.startsWith("_placeholder"))) {
                            prompt.identifier = prompt.name.replace(/[^\w\u4e00-\u9fff]/g, "").slice(0, 30) || `prompt_${promptIdx}`;
                        }
                        prompts[promptIdx] = prompt;
                        preset.prompts = prompts;
                        // Auto-set system_prompt on the first non-marker system prompt
                        const firstSystemIdx = prompts.findIndex(p => !p.marker && p.role === "system" && p.content);
                        for (let pi = 0; pi < prompts.length; pi++) {
                            prompts[pi] = { ...prompts[pi], system_prompt: pi === firstSystemIdx };
                        }
                        // 顺序表保留现有顺序与开关：被改名的条目映射到新 identifier，新条目追加到
                        // 末尾，已不存在或仍是占位符的剔除。不能按数组顺序重建，否则用户拖好的顺序
                        // 会被打回创建顺序，开关状态也会全部变成开启。
                        const validIds = new Set(prompts.filter(p => p.identifier && !p.identifier.startsWith("_placeholder")).map(p => p.identifier));
                        const seenIds = new Set<string>();
                        const nextOrder: PromptOrderEntry[] = [];
                        for (const entry of preset.prompt_order ?? []) {
                            const id = entry.identifier === previousIdentifier ? prompt.identifier : entry.identifier;
                            if (!validIds.has(id) || seenIds.has(id)) continue;
                            seenIds.add(id);
                            nextOrder.push({ identifier: id, enabled: entry.enabled !== false });
                        }
                        for (const p of prompts) {
                            if (!validIds.has(p.identifier) || seenIds.has(p.identifier)) continue;
                            seenIds.add(p.identifier);
                            nextOrder.push({ identifier: p.identifier, enabled: true });
                        }
                        preset.prompt_order = nextOrder;
                    }
                }

                if (!handled) return prev;
                preset.updatedAt = Date.now();
                const next = [...prev];
                next[idx] = preset;
                savePresets(next);
                return next;
            });
        };
        window.addEventListener("mascot-fill-field", onFill);
        return () => window.removeEventListener("mascot-fill-field", onFill);
    }, []);

    const persist = useCallback((newPresets: PresetConfig[]) => {
        // 缝合预设是派生数据：每次保存都按源预设重新解析，保证 D 始终跟随 A/B/C
        const resolved = resolveCompositePresets(newPresets);
        setPresets(resolved);
        savePresets(resolved);
    }, []);

    /** 预设列表拖拽排序：松手后写回数组顺序 */
    const presetDragEndedAtRef = useRef(0);
    const { containerRef: presetListRef, onTouchStart: onPresetTouchStart, onTouchMove: onPresetTouchMove } = useTouchSort(
        (from, to) => {
            presetDragEndedAtRef.current = Date.now();
            if (from === to) return;
            const next = [...presets];
            const [moved] = next.splice(from, 1);
            next.splice(to, 0, moved);
            persist(next);
        },
        400,
    );

    const addPreset = useCallback(() => {
        const newPreset = createPreset("新预设");
        // 新预设默认排在最后
        persist([...presets, newPreset]);
        setEditingId(newPreset.id);
        setViewMode("detail");
    }, [persist, presets]);

    // ── 缝合预设 ──
    const [composeOpen, setComposeOpen] = useState(false);
    const [composeEditingId, setComposeEditingId] = useState<string | null>(null);
    const [infoCollapsed, setInfoCollapsed] = useState(true);

    const autoSaveComposedIdRef = useRef<string | null>(null);

    /** 拼接内容一变就落库：新建时立即生成 D，后续追加/删减/排序直接更新同一条 */
    const autoSaveCompositePreset = useCallback((
        name: string,
        segments: CompositePresetSegment[],
        parameterPresetId: string,
        promptGroups: PresetPromptGroup[] = [],
        promptGroupMap: Record<string, string> = {},
    ) => {
        if (segments.length === 0) return;
        const finalName = name.trim() || "缝合预设";
        const composedFrom = { segments, parameterPresetId };
        if (composeEditingId) {
            persist(presets.map((preset) => (preset.id === composeEditingId
                ? { ...preset, name: finalName, composedFrom, promptGroups, promptGroupMap, updatedAt: Date.now() }
                : preset)));
            return;
        }
        const createdId = autoSaveComposedIdRef.current;
        if (createdId) {
            if (!presets.some((preset) => preset.id === createdId)) return;
            persist(presets.map((preset) => (preset.id === createdId
                ? { ...preset, name: finalName, composedFrom, promptGroups, promptGroupMap, updatedAt: Date.now() }
                : preset)));
            return;
        }
        const base = createPreset(finalName);
        const sourceNames = segments
            .map((segment) => presets.find((preset) => preset.id === segment.presetId)?.name)
            .filter((sourceName): sourceName is string => Boolean(sourceName));
        const composite: PresetConfig = {
            ...base,
            description: `缝合预设：${sourceNames.join(" + ")}`,
            composedFrom,
            promptGroups,
            promptGroupMap,
        };
        autoSaveComposedIdRef.current = composite.id;
        // 新建的缝合预设也默认排在最后
        persist([...presets, composite]);
    }, [composeEditingId, persist, presets]);

    // ── 全部预设导入 / 导出 ──
    const [ioNotice, setIoNotice] = useState<{ success: boolean; message: string } | null>(null);
    const [pendingPresetImport, setPendingPresetImport] = useState<PresetConfig[] | null>(null);
    const [presetImportChecked, setPresetImportChecked] = useState<boolean[]>([]);
    const bulkPresetInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!ioNotice) return;
        const timer = window.setTimeout(() => setIoNotice(null), 3500);
        return () => window.clearTimeout(timer);
    }, [ioNotice]);

    const handleExportAllPresets = async () => {
        if (presets.length === 0) {
            setIoNotice({ success: false, message: "没有可导出的预设" });
            return;
        }
        try {
            const { downloadFile } = await import("@/lib/download-utils");
            const payload = {
                type: "momo-presets",
                version: 1,
                exportedAt: new Date().toISOString(),
                presets,
            };
            const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
            await downloadFile(blob, `presets-${new Date().toISOString().slice(0, 10)}.json`);
            setIoNotice({ success: true, message: `已导出 ${presets.length} 个预设` });
        } catch (error) {
            setIoNotice({ success: false, message: error instanceof Error ? error.message : "导出失败，请重试" });
        }
    };

    const handleBulkPresetImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (bulkPresetInputRef.current) bulkPresetInputRef.current.value = "";
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                const parsed = JSON.parse(String(event.target?.result || ""));
                const rawPresets = Array.isArray(parsed) ? parsed : parsed?.presets;
                if (!Array.isArray(rawPresets)) throw new Error("文件里没有预设列表");
                const imported = rawPresets
                    .map((item: unknown) => {
                        try {
                            return parsePresetFromJson(JSON.stringify(item));
                        } catch {
                            return null;
                        }
                    })
                    .filter((item): item is PresetConfig => !!item);
                if (imported.length === 0) throw new Error("未找到可导入的预设");
                setPendingPresetImport(imported);
                setPresetImportChecked(imported.map(() => true));
            } catch (error) {
                window.alert(error instanceof Error ? error.message : "无法解析预设文件，格式不正确。");
            }
        };
        reader.readAsText(file);
    };

    const confirmBulkPresetImport = () => {
        if (!pendingPresetImport) return;
        const selected = pendingPresetImport.filter((_, index) => presetImportChecked[index]);
        if (selected.length === 0) return;
        // 批量导入的预设同样排到最后
        persist([...presets, ...selected]);
        setIoNotice({ success: true, message: `已导入 ${selected.length} 个预设` });
        setPendingPresetImport(null);
        setPresetImportChecked([]);
    };

    const duplicatePreset = useCallback((preset: PresetConfig) => {
        const now = Date.now();
        const source = JSON.parse(JSON.stringify(preset)) as PresetConfig;
        const copy: PresetConfig = {
            ...source,
            id: `preset_${now}_${Math.random().toString(36).slice(2, 9)}`,
            name: `${source.name || "预设"} 副本`,
            createdAt: now,
            updatedAt: now,
            builtIn: undefined,
            builtInVersion: undefined,
        };
        // 副本紧挨着原预设排在它下面
        const index = presets.findIndex((item) => item.id === preset.id);
        const next = [...presets];
        next.splice(index < 0 ? next.length : index + 1, 0, copy);
        persist(next);
    }, [persist, presets]);

    const openStitching = useCallback((targetPresetId: string) => {
        const source = presets.find((preset) => preset.id !== targetPresetId);
        setStitchSourcePresetId(source?.id || "");
        setStitchSelectedIds(new Set());
        setStitchInsertAfter("__end__");
        setStitchTargetGroupId("");
        setStitchNewGroupName("");
        setStitchGroupPickerOpen(false);
        setStitchOpen(true);
    }, [presets]);

    const toggleStitchPrompt = (promptIdentifier: string) => {
        setStitchSelectedIds((previous) => {
            const next = new Set(previous);
            if (next.has(promptIdentifier)) next.delete(promptIdentifier);
            else next.add(promptIdentifier);
            return next;
        });
    };

    // 缝合弹窗内「选择分组」悬浮框：点击外部或按 ESC 关闭
    useEffect(() => {
        if (!stitchGroupPickerOpen) return;
        const handlePointerDown = (event: PointerEvent) => {
            if (!stitchGroupPickerRef.current?.contains(event.target as Node)) setStitchGroupPickerOpen(false);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setStitchGroupPickerOpen(false);
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("pointerdown", handlePointerDown, true);
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [stitchGroupPickerOpen]);

    const importStitchedPrompts = () => {
        const target = presets.find((preset) => preset.id === editingId);
        const source = presets.find((preset) => preset.id === stitchSourcePresetId);
        if (!target || !source) {
            window.alert("请选择要导入条目的来源预设。");
            return;
        }
        if (!stitchSelectedIds.size) {
            window.alert("请至少选择一个要导入的条目。");
            return;
        }
        const usedIdentifiers = new Set(target.prompts.map((prompt) => prompt.identifier));
        const importedPrompts: Prompt[] = [];
        const importedOrder: PromptOrderEntry[] = [];
        for (const original of buildDisplayedPrompts(source)) {
            if (!stitchSelectedIds.has(original.identifier)) continue;
            const sourceOrder = source.prompt_order?.find((item) => item.identifier === original.identifier);
            if (original.marker && usedIdentifiers.has(original.identifier)) {
                window.alert(`当前预设已经有标记条目“${original.name || original.identifier}”，不能重复导入。`);
                return;
            }
            let identifier = original.identifier;
            if (usedIdentifiers.has(identifier)) {
                const suffix = source.id.replace(/[^a-zA-Z0-9_-]/g, "_");
                identifier = `${identifier}__${suffix}`;
                let counter = 2;
                while (usedIdentifiers.has(identifier)) identifier = `${original.identifier}__${suffix}_${counter++}`;
            }
            usedIdentifiers.add(identifier);
            importedPrompts.push({ ...JSON.parse(JSON.stringify(original)) as Prompt, identifier, system_prompt: false });
            importedOrder.push({ identifier, enabled: sourceOrder?.enabled ?? original.enabled });
        }

        const baseOrder: PromptOrderEntry[] = target.prompt_order?.map((entry) => ({ ...entry }))
            || target.prompts.map((prompt) => ({ identifier: prompt.identifier, enabled: prompt.enabled }));
        for (const prompt of target.prompts) {
            if (!baseOrder.some((entry) => entry.identifier === prompt.identifier)) {
                baseOrder.push({ identifier: prompt.identifier, enabled: prompt.enabled });
            }
        }
        const insertIndex = stitchInsertAfter === "__start__"
            ? 0
            : stitchInsertAfter === "__end__"
                ? baseOrder.length
                : Math.max(0, baseOrder.findIndex((entry) => entry.identifier === stitchInsertAfter) + 1);
        const nextOrder = [...baseOrder];
        nextOrder.splice(insertIndex, 0, ...importedOrder);
        // 按所选分组写入目标预设的分组数据
        const importedIds = importedPrompts.map((prompt) => prompt.identifier);
        const nextGroups = [...(target.promptGroups ?? [])];
        const nextGroupMap = { ...(target.promptGroupMap ?? {}) };
        let groupId = stitchTargetGroupId;
        if (groupId === "__new__") {
            const existingNames = new Set(nextGroups.map((group) => group.name));
            let groupName = stitchNewGroupName.trim() || `分组 ${nextGroups.length + 1}`;
            if (existingNames.has(groupName)) {
                window.alert(`已存在名为“${groupName}”的分组，请换一个名称。`);
                return;
            }
            groupId = `prompt-group-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            nextGroups.push({ id: groupId, name: groupName });
        }
        if (groupId) importedIds.forEach((identifier) => { nextGroupMap[identifier] = groupId; });
        updatePreset(target.id, {
            prompts: [...target.prompts, ...importedPrompts],
            prompt_order: nextOrder,
            ...(groupId ? { promptGroups: nextGroups, promptGroupMap: nextGroupMap } : {}),
        });
        setStitchOpen(false);
    };

    useEffect(() => {
        if (viewMode !== "list") {
            setSubpageRightAction("presets", null);
            return;
        }
        setSubpageRightAction("presets",
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-[20px] border border-black/10 bg-white px-4 text-xs font-bold text-gray-800 shadow-sm transition-all hover:bg-gray-50 hover:shadow-md active:scale-95 focus:outline-none"
                >
                    <Upload size={15} strokeWidth={1.8} />
                    <span>导入预设</span>
                </button>
                <button
                    type="button"
                    onClick={addPreset}
                    className="inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-[20px] bg-black px-4 text-xs font-bold text-white shadow-sm transition-all hover:bg-gray-800 hover:shadow-md active:scale-95 focus:outline-none"
                >
                    <Plus size={15} strokeWidth={1.8} />
                    <span>新建预设</span>
                </button>
            </div>
        );
        return () => setSubpageRightAction("presets", null);
    }, [addPreset, setSubpageRightAction, viewMode]);

    const updatePreset = (id: string, updates: Partial<PresetConfig>) => {
        persist(presets.map(p => p.id === id ? { ...p, ...updates, updatedAt: Date.now() } : p));
    };

    /** 实体转换：把缝合预设当前的解析结果固化成普通预设，之后不再跟随源预设 */
    const convertCompositeToNormal = (preset: PresetConfig) => {
        if (!isCompositePreset(preset)) return;
        updatePreset(preset.id, { composedFrom: undefined });
    };

    const toggleGenerationParameter = (preset: PresetConfig, key: GenerationParameterKey) => {
        const enabled = resolveEnabledGenerationParameters(preset);
        const willEnable = !enabled.has(key);
        if (willEnable) enabled.add(key);
        else enabled.delete(key);

        const updates: Partial<PresetConfig> = {
            enabled_generation_parameters: GENERATION_PARAMETER_KEYS.filter(item => enabled.has(item)),
        };
        // 0 在 Max Tokens 中表示“不发送”。用户主动开启时给一个可用值，
        // 避免胶囊显示已选、请求里却仍然没有该字段。
        if (key === "max_tokens" && willEnable && preset.openai_max_tokens <= 0) {
            updates.openai_max_tokens = 4096;
        }
        updatePreset(preset.id, updates);
    };

    const updatePrompt = (
        preset: PresetConfig,
        promptId: string,
        updater: (prompt: Prompt) => Prompt,
        updates: Partial<PresetConfig> = {},
    ) => {
        const newPrompts = preset.prompts.map(prompt =>
            prompt.identifier === promptId ? updater(prompt) : prompt,
        );
        updatePreset(preset.id, { ...updates, prompts: newPrompts });
    };

    /** 切换条目开关；若条目属于单选组，开启时自动关闭同组其他条目 */
    const togglePromptEnabled = (preset: PresetConfig, promptId: string, enabled: boolean) => {
        const choiceGroup = enabled
            ? (preset.promptChoiceGroups ?? []).find(group => group.identifiers.includes(promptId))
            : undefined;
        const peerIds = new Set((choiceGroup?.identifiers ?? []).filter(id => id !== promptId));
        const newPrompts = preset.prompts.map(prompt => {
            if (prompt.identifier === promptId) return { ...prompt, enabled };
            if (peerIds.has(prompt.identifier) && prompt.enabled) return { ...prompt, enabled: false };
            return prompt;
        });
        const newOrder = preset.prompt_order?.map(entry => {
            if (entry.identifier === promptId) return { ...entry, enabled };
            if (peerIds.has(entry.identifier) && entry.enabled) return { ...entry, enabled: false };
            return entry;
        });
        updatePreset(preset.id, {
            prompts: newPrompts,
            ...(newOrder ? { prompt_order: newOrder } : {}),
        });
    };

    /** 缝合预设：只允许在 D 里开关条目，不改内容；关闭状态记录在分段定义上 */
    const toggleCompositePrompt = (preset: PresetConfig, identifier: string, enabled: boolean) => {
        if (!preset.composedFrom) return;
        const segments = preset.composedFrom.segments.map((segment) => {
            if (!segment.identifiers.includes(identifier)) return segment;
            const disabled = new Set(segment.disabledIdentifiers ?? []);
            if (enabled) disabled.delete(identifier);
            else disabled.add(identifier);
            return {
                ...segment,
                disabledIdentifiers: disabled.size > 0 ? Array.from(disabled) : undefined,
            };
        });
        persist(presets.map((item) => (item.id === preset.id
            ? { ...item, composedFrom: { ...preset.composedFrom!, segments }, updatedAt: Date.now() }
            : item)));
    };

    // ── Prompt reorder (shared by HTML5 drag & touch sort) ──
    // 多选模式下拖动选中的条目 → 整组批量移动；否则单条目移动。
    const handlePromptReorder = useCallback((fromRenderIndex: number, toRenderIndex: number) => {
        if (!editingId) return;
        const preset = presets.find(p => p.id === editingId);
        if (!preset) return;
        const fromRenderItem = promptRenderItems[fromRenderIndex];
        const toRenderItem = promptRenderItems[toRenderIndex];
        if (fromRenderItem?.type !== "item" || !toRenderItem) return;

        // DOM 索引来自当前筛选/折叠视图；先按 identifier 映射回完整顺序，避免拖错条目。
        const displayed = buildDisplayedPrompts(preset);
        const fromIndex = displayed.findIndex(prompt => prompt.identifier === fromRenderItem.prompt.identifier);
        if (fromIndex < 0) return;
        const dragged = displayed[fromIndex];
        const isBulk = selectMode
            && actionableSelectedIds.size > 1
            && actionableSelectedIds.has(dragged.identifier);
        // 落在折叠行 / 展开组标题上时，它们不是条目，要换算成完整顺序里的位置，否则这次拖拽会被丢弃。
        const toIndex = toRenderItem.type === "item"
            ? displayed.findIndex(prompt => prompt.identifier === toRenderItem.prompt.identifier)
            : resolveGroupRowDropIndex(
                promptRenderItems,
                fromRenderIndex,
                toRenderIndex,
                displayed,
                fromIndex,
                prompt => (isBulk ? actionableSelectedIds.has(prompt.identifier) : prompt.identifier === dragged.identifier),
            );
        if (toIndex < 0) return;

        let newDisplayed: Prompt[];
        if (isBulk) {
            // 整组选中条目一起移动（选中集内部相对顺序保持不变）
            const selected = displayed.filter(p => actionableSelectedIds.has(p.identifier));
            if (selected.length === displayed.length) return; // 全选时移动无意义
            const rest = displayed.filter(p => !actionableSelectedIds.has(p.identifier));
            // 锚点：向下拖时插到「原位置 > to 的第一个未选中条目」之前；向上拖同理用 >= to
            const anchor = rest.find(p => {
                const idx = displayed.indexOf(p);
                return toIndex > fromIndex ? idx > toIndex : idx >= toIndex;
            });
            const insertPos = anchor ? rest.indexOf(anchor) : rest.length;
            newDisplayed = [...rest.slice(0, insertPos), ...selected, ...rest.slice(insertPos)];
        } else {
            // 单条目移动（未选中条目 / 单选）
            const [item] = displayed.splice(fromIndex, 1);
            displayed.splice(toIndex, 0, item);
            newDisplayed = displayed;
        }
        const newOrder = newDisplayed.map(p => ({
            identifier: p.identifier,
            enabled: preset.prompt_order
                ? (preset.prompt_order.find(o => o.identifier === p.identifier)?.enabled ?? p.enabled)
                : p.enabled,
        }));
        // 排序只更新 prompt_order；prompts 是原始数据源，不能用去重后的显示投影覆盖。
        updatePreset(preset.id, { prompt_order: newOrder });
    }, [actionableSelectedIds, editingId, presets, promptRenderItems, selectMode]);

    const getPromptDragIndices = useCallback((pressedIndex: number) => {
        const pressedItem = promptRenderItems[pressedIndex];
        if (
            !selectMode
            || pressedItem?.type !== "item"
            || !actionableSelectedIds.has(pressedItem.prompt.identifier)
        ) {
            return [pressedIndex];
        }
        return promptRenderItems.flatMap((item, index) => (
            item.type === "item" && actionableSelectedIds.has(item.prompt.identifier) ? [index] : []
        ));
    }, [actionableSelectedIds, promptRenderItems, selectMode]);

    const { containerRef: promptListRef, onTouchStart: onPromptTouchStart, onTouchMove: onPromptTouchMove, onTouchEnd: onPromptTouchEnd } = useTouchSort(
        handlePromptReorder,
        400,
        getPromptDragIndices,
    );

    // ── 自定义分组：长按组标题 → 整组（组内所有条目）一起拖动排序 ──
    // 拖动结果写回 prompt_order，组的显示位置由组内条目所在位置决定。
    const groupClickGuardRef = useRef(false);
    const getGroupDragIndices = useCallback((pressedIndex: number) => {
        const pressed = promptRenderItems[pressedIndex];
        if (pressed?.type !== "prompt-group-header") return [pressedIndex];
        const editingPreset = presets.find(p => p.id === editingId);
        const mapping = editingPreset?.promptGroupMap ?? {};
        const indices = promptRenderItems.flatMap((item, index) => {
            if (item.type === "prompt-group-header" && item.groupKey === pressed.groupKey) return [index];
            if (item.type === "item") {
                // 组内条目 + 多选模式下额外选中的条目，都跟着一起移动
                if (mapping[item.prompt.identifier] === pressed.groupKey) return [index];
                if (selectMode && actionableSelectedIds.has(item.prompt.identifier)) return [index];
            }
            return [];
        });
        return indices.length > 0 ? indices : [pressedIndex];
    }, [actionableSelectedIds, editingId, presets, promptRenderItems, selectMode]);

    const handleGroupReorder = useCallback((fromRenderIndex: number, toRenderIndex: number) => {
        // 拖完松手可能会触发一次 click，用它挡掉，避免顺手把组展开/收起
        groupClickGuardRef.current = true;
        const editingPreset = presets.find(p => p.id === editingId);
        if (!editingPreset) return;
        const fromItem = promptRenderItems[fromRenderIndex];
        const toItem = promptRenderItems[toRenderIndex];
        if (fromItem?.type !== "prompt-group-header" || !toItem) return;
        const mapping = editingPreset.promptGroupMap ?? {};
        const displayed = buildDisplayedPrompts(editingPreset);
        // 多选模式下若还选中了组外条目，和整组一起移动
        const inBlock = (identifier: string) => mapping[identifier] === fromItem.groupKey
            || (selectMode && actionableSelectedIds.has(identifier));
        const block = displayed.filter(prompt => inBlock(prompt.identifier));
        if (!block.length || block.length === displayed.length) return;
        const rest = displayed.filter(prompt => !inBlock(prompt.identifier));
        // 落点对应的条目：落在条目上取该条目，落在组标题/折叠行上取整段
        const targetIds = toItem.type === "item"
            ? [toItem.prompt.identifier]
            : toItem.type === "prompt-group-header"
                ? toItem.prompts.map(prompt => prompt.identifier)
                : toItem.type === "collapsed"
                    ? toItem.prompts.map(prompt => prompt.identifier)
                    : [];
        if (!targetIds.length) return;
        const positions = targetIds
            .map(identifier => displayed.findIndex(prompt => prompt.identifier === identifier))
            .filter(index => index >= 0);
        if (!positions.length) return;
        const movingDown = fromRenderIndex < toRenderIndex;
        const anchorIdentifier = displayed[movingDown ? Math.max(...positions) : Math.min(...positions)]?.identifier;
        const anchorIndex = rest.findIndex(prompt => prompt.identifier === anchorIdentifier);
        if (!anchorIdentifier || anchorIndex < 0) return;
        const insertAt = movingDown ? anchorIndex + 1 : anchorIndex;
        const newDisplayed = [...rest.slice(0, insertAt), ...block, ...rest.slice(insertAt)];
        const newOrder = newDisplayed.map(prompt => ({
            identifier: prompt.identifier,
            enabled: editingPreset.prompt_order
                ? (editingPreset.prompt_order.find(o => o.identifier === prompt.identifier)?.enabled ?? prompt.enabled)
                : prompt.enabled,
        }));
        updatePreset(editingPreset.id, { prompt_order: newOrder });
    }, [actionableSelectedIds, editingId, presets, promptRenderItems, selectMode, updatePreset]);

    const { containerRef: groupSortContainerRef, onTouchStart: onGroupTouchStart, onTouchMove: onGroupTouchMove, onTouchEnd: onGroupTouchEnd } = useTouchSort(
        handleGroupReorder,
        400,
        getGroupDragIndices,
    );

    // ── 条目左滑操作（微信式：左滑露出「新增/删除」） ──
    const swipe = useSwipeActions();

    // ── 多选模式：右滑选中 / 批量操作 / 多选拖拽 ──
    const enterSelectMode = useCallback(() => {
        if (!editingId) return;
        setSelectMode(true);
        setSelectionPresetId(editingId);
        setSelectedIds(new Set());
        setEditingPromptId(null); // 收起展开的编辑，避免手势冲突
        swipe.close();
    }, [editingId, swipe]);

    const exitSelectMode = useCallback(() => {
        setSelectMode(false);
        setSelectedIds(new Set());
        setSelectionPresetId(null);
        swipe.close();
    }, [swipe]);

    const toggleSelect = useCallback((identifier: string) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(identifier)) next.delete(identifier);
            else next.add(identifier);
            return next;
        });
    }, []);

    // 分组标题前的圆圈：一次选中/取消该组内所有条目（可与单条目选择叠加，一起拖动）
    const toggleGroupSelection = useCallback((groupKey: string) => {
        if (!editingId) return;
        const target = presets.find(p => p.id === editingId);
        if (!target) return;
        const ids = (target.prompts ?? [])
            .filter(prompt => target.promptGroupMap?.[prompt.identifier] === groupKey)
            .map(prompt => prompt.identifier);
        if (!ids.length) return;
        setSelectedIds(prev => {
            const next = selectionPresetId === editingId ? new Set(prev) : new Set<string>();
            const allSelected = ids.every(identifier => next.has(identifier));
            ids.forEach(identifier => {
                if (allSelected) next.delete(identifier);
                else next.add(identifier);
            });
            return next;
        });
        setSelectionPresetId(editingId);
        swipe.close();
    }, [editingId, presets, selectionPresetId, swipe]);

    // 右滑条目 → 选中并进入多选模式；已处于多选模式时追加选中
    const handleSwipeRightSelect = useCallback((identifier: string) => {
        if (!editingId) return;
        setSelectMode(true);
        setEditingPromptId(null);
        setSelectedIds(prev => {
            const next = selectionPresetId === editingId ? new Set(prev) : new Set<string>();
            next.add(identifier);
            return next;
        });
        setSelectionPresetId(editingId);
        swipe.close();
    }, [editingId, selectionPresetId, swipe]);

    const selectAllPrompts = useCallback(() => {
        if (!editingId) return;
        setSelectionPresetId(editingId);
        // 折叠分组里的条目也算「可见」，一并全选
        setSelectedIds(new Set(selectablePromptIds));
    }, [editingId, selectablePromptIds]);

    const bulkSetEnabled = useCallback((enabled: boolean) => {
        const preset = presets.find(p => p.id === editingId);
        if (!preset || actionableSelectedIds.size === 0) return;
        const newPrompts = preset.prompts.map(p =>
            actionableSelectedIds.has(p.identifier) ? { ...p, enabled } : p,
        );
        const newOrder = preset.prompt_order?.map(o =>
            actionableSelectedIds.has(o.identifier) ? { ...o, enabled } : o,
        );
        updatePreset(preset.id, { prompts: newPrompts, ...(newOrder ? { prompt_order: newOrder } : {}) });
    }, [actionableSelectedIds, presets, editingId]);

    const bulkExportSelected = useCallback(async () => {
        const preset = presets.find(p => p.id === editingId);
        if (!preset || actionableSelectedIds.size === 0) return;
        const selected = preset.prompts.filter(p => actionableSelectedIds.has(p.identifier));
        const { downloadFile } = await import("@/lib/download-utils");
        const blob = new Blob([JSON.stringify(selected, null, 2)], { type: "application/json" });
        await downloadFile(blob, `${preset.name || "preset"}-entries.json`);
    }, [actionableSelectedIds, presets, editingId]);

    const deleteSelectedPrompts = useCallback(() => {
        const preset = presets.find(p => p.id === editingId);
        if (!preset || actionableSelectedIds.size === 0) return;
        const newPrompts = preset.prompts.filter(p => !actionableSelectedIds.has(p.identifier));
        const newOrder = (preset.prompt_order || []).filter(o => !actionableSelectedIds.has(o.identifier));
        updatePreset(preset.id, { prompts: newPrompts, prompt_order: newOrder });
        if (editingPromptId && actionableSelectedIds.has(editingPromptId)) setEditingPromptId(null);
        setSelectedIds(new Set());
        setSelectionPresetId(null);
        setConfirmDeleteSelected(false);
        setSelectMode(false);
    }, [actionableSelectedIds, presets, editingId, editingPromptId]);

    // ── 把选中的条目放入指定分组；groupId 为 null 表示移出分组 ──
    const assignSelectedToGroup = useCallback((groupId: string | null) => {
        const preset = presets.find(p => p.id === editingId);
        if (!preset || actionableSelectedIds.size === 0) return;
        const nextMap = { ...(preset.promptGroupMap ?? {}) };
        actionableSelectedIds.forEach(identifier => {
            if (groupId) nextMap[identifier] = groupId;
            else delete nextMap[identifier];
        });
        updatePreset(preset.id, { promptGroupMap: nextMap });
        setPromptGroupPickerOpen(false);
        swipe.close();
    }, [actionableSelectedIds, presets, editingId, swipe]);

    // ── 新建分组并把选中的条目放进去 ──
    const createGroupFromSelection = useCallback(() => {
        const preset = presets.find(p => p.id === editingId);
        if (!preset || actionableSelectedIds.size === 0) return;
        const name = window.prompt("新建条目分组名称", `分组 ${(preset.promptGroups?.length ?? 0) + 1}`)?.trim();
        if (!name) return;
        const groupId = `prompt-group-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const nextMap = { ...(preset.promptGroupMap ?? {}) };
        actionableSelectedIds.forEach(identifier => { nextMap[identifier] = groupId; });
        updatePreset(preset.id, {
            promptGroups: [...(preset.promptGroups ?? []), { id: groupId, name }],
            promptGroupMap: nextMap,
        });
        setPromptGroupPickerOpen(false);
        swipe.close();
    }, [actionableSelectedIds, presets, editingId, swipe]);

    const insertPromptAfter = (preset: PresetConfig, afterIdentifier: string) => {
        const newPrompt = {
            identifier: `prompt-${Date.now()}`,
            name: "新提示词",
            role: "system" as const,
            content: "",
            injection_depth: 0,
            enabled: true,
        };
        // 与渲染一致的显示顺序（去重后的 prompt_order + 孤儿条目）
        const displayed = buildDisplayedPrompts(preset);
        const idx = displayed.findIndex(p => p.identifier === afterIdentifier);
        if (idx >= 0) displayed.splice(idx + 1, 0, newPrompt);
        else displayed.push(newPrompt);
        const newOrder = displayed.map(p => ({
            identifier: p.identifier,
            enabled: p.identifier === newPrompt.identifier
                ? true
                : (preset.prompt_order
                    ? (preset.prompt_order.find(o => o.identifier === p.identifier)?.enabled ?? p.enabled)
                    : p.enabled),
        }));
        const inheritedGroupId = preset.promptGroupMap?.[afterIdentifier];
        const nextGroupMap = inheritedGroupId
            ? { ...(preset.promptGroupMap ?? {}), [newPrompt.identifier]: inheritedGroupId }
            : undefined;
        updatePreset(preset.id, {
            prompts: [...preset.prompts, newPrompt],
            prompt_order: newOrder,
            ...(nextGroupMap ? { promptGroupMap: nextGroupMap } : {}),
        });
        if (inheritedGroupId) {
            setExpandedPromptGroups(prev => new Set(prev).add(inheritedGroupId));
        }
        swipe.close();
        setEditingPromptId(newPrompt.identifier);
        window.setTimeout(() => {
            promptListRef.current
                ?.querySelector(`[data-swipe-id="${newPrompt.identifier}"]`)
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 80);
    };

    // ── 条目级导入/导出（左滑「替换/导出」+ 底部「添加条目」菜单） ──
    const [addEntryMenuOpen, setAddEntryMenuOpen] = useState(false);
    // 添加条目时选择要放入的区块（空字符串表示末尾不分组）
    const [addEntrySectionId, setAddEntrySectionId] = useState("");
    const entryFileInputRef = useRef<HTMLInputElement>(null);
    const entryImportModeRef = useRef<{ mode: "append"; sectionId?: string } | { mode: "replace"; identifier: string } | null>(null);

    const sanitizePromptImport = (raw: unknown, fallbackIdentifier: string): Prompt | null => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
        const obj = raw as Record<string, unknown>;
        if (typeof obj.name !== "string" && typeof obj.content !== "string" && typeof obj.identifier !== "string") return null;
        const role = obj.role === "user" || obj.role === "assistant" || obj.role === "system" ? obj.role : "system";
        const prompt: Prompt = {
            identifier: typeof obj.identifier === "string" && obj.identifier ? obj.identifier : fallbackIdentifier,
            name: typeof obj.name === "string" ? obj.name : "",
            role,
            content: typeof obj.content === "string" ? obj.content : "",
            injection_depth: typeof obj.injection_depth === "number" ? obj.injection_depth : 0,
            injection_position: typeof obj.injection_position === "number" ? obj.injection_position : 0,
            enabled: obj.enabled !== false,
            marker: !!obj.marker,
            system_prompt: !!obj.system_prompt,
            forbid_overrides: !!obj.forbid_overrides,
        };
        if (Array.isArray(obj.tags)) prompt.tags = obj.tags.filter((t): t is string => typeof t === "string");
        if (typeof obj.featureTag === "string") prompt.featureTag = obj.featureTag;
        if (typeof obj.followUpOnly === "boolean") prompt.followUpOnly = obj.followUpOnly;
        return prompt;
    };

    /** 把新条目插入指定区块：放在该区块当前最后一条之后，并写入区块映射；不选区块则放末尾不分组 */
    const insertNewPrompts = (preset: PresetConfig, newPrompts: Prompt[], sectionId: string) => {
        const displayed = buildDisplayedPrompts(preset);
        const baseOrder: PromptOrderEntry[] = displayed.map(p => ({
            identifier: p.identifier,
            enabled: preset.prompt_order
                ? (preset.prompt_order.find(o => o.identifier === p.identifier)?.enabled ?? p.enabled)
                : p.enabled,
        }));
        const isSection = Boolean(sectionId) && (preset.promptGroups ?? []).some(group => group.id === sectionId);
        let insertIndex = baseOrder.length;
        if (isSection) {
            const mapping = preset.promptGroupMap ?? {};
            let sectionLastIndex = -1;
            for (let i = baseOrder.length - 1; i >= 0; i -= 1) {
                if (mapping[baseOrder[i].identifier] === sectionId) {
                    sectionLastIndex = i;
                    break;
                }
            }
            if (sectionLastIndex >= 0) {
                insertIndex = sectionLastIndex + 1;
            } else {
                // 空区块：按 promptGroups 顺序插在前一个非空区块的最后一条之后
                const groups = preset.promptGroups ?? [];
                const groupIndex = groups.findIndex(group => group.id === sectionId);
                const precedingGroupIds = new Set(
                    groups.slice(0, groupIndex < 0 ? 0 : groupIndex).map(group => group.id),
                );
                for (let i = baseOrder.length - 1; i >= 0; i -= 1) {
                    const groupId = mapping[baseOrder[i].identifier];
                    if (groupId && precedingGroupIds.has(groupId)) {
                        insertIndex = i + 1;
                        break;
                    }
                }
            }
        }
        const newOrderEntries: PromptOrderEntry[] = newPrompts.map(p => ({ identifier: p.identifier, enabled: p.enabled }));
        const newOrder = [
            ...baseOrder.slice(0, insertIndex),
            ...newOrderEntries,
            ...baseOrder.slice(insertIndex),
        ];
        const nextPrompts = [...(preset.prompts || []), ...newPrompts];
        const nextMap = isSection
            ? {
                ...(preset.promptGroupMap ?? {}),
                ...Object.fromEntries(newPrompts.map(p => [p.identifier, sectionId])),
            }
            : undefined;
        updatePreset(preset.id, {
            prompts: nextPrompts,
            prompt_order: newOrder,
            ...(nextMap ? { promptGroupMap: nextMap } : {}),
        });
        if (isSection) {
            setExpandedPromptGroups(prev => new Set(prev).add(sectionId));
        }
    };

    const createPromptAtEnd = (preset: PresetConfig, sectionId: string = "") => {
        const newPrompt: Prompt = {
            identifier: `prompt-${Date.now()}`,
            name: "新提示词",
            role: "system",
            content: "",
            injection_depth: 0,
            enabled: true,
        };
        // 顺序表以当前显示顺序为基础追加，不能按 prompts 数组重建：拖动排序只改
        // prompt_order、不动数组，按数组重建会把用户拖好的顺序打回创建顺序。
        insertNewPrompts(preset, [newPrompt], sectionId);
        window.setTimeout(() => {
            promptListRef.current
                ?.querySelector(`[data-swipe-id="${CSS.escape(newPrompt.identifier)}"]`)
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 80);
    };

    const appendImportedPrompts = (preset: PresetConfig, raws: unknown[], sectionId: string = "") => {
        const base = Date.now();
        const sanitized = raws
            .map((raw, i) => sanitizePromptImport(raw, `prompt-${base + i}`))
            .filter((p): p is Prompt => !!p);
        if (sanitized.length === 0) {
            setImportError("JSON 里没有可识别的条目内容。");
            return;
        }
        const used = new Set((preset.prompts || []).map(p => p.identifier));
        const appended = sanitized.map(p => {
            let id = p.identifier;
            let n = 1;
            while (used.has(id)) id = `${p.identifier}_${n++}`;
            used.add(id);
            return { ...p, identifier: id };
        });
        // 同 createPromptAtEnd：以显示顺序为基础插入，保住用户拖好的顺序
        insertNewPrompts(preset, appended, sectionId);
        if (appended.length === 1) setEditingPromptId(appended[0].identifier);
        window.setTimeout(() => {
            promptListRef.current
                ?.querySelector(`[data-swipe-id="${CSS.escape(appended[0].identifier)}"]`)
                ?.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 80);
    };

    const replaceImportedPrompt = (preset: PresetConfig, targetIdentifier: string, raw: unknown) => {
        const sanitized = sanitizePromptImport(raw, targetIdentifier);
        if (!sanitized) {
            setImportError("JSON 里没有可识别的条目内容。");
            return;
        }
        // 导入的 identifier 与其它条目冲突时保留原 identifier，避免顶掉别的条目
        const finalId = sanitized.identifier !== targetIdentifier && preset.prompts.some(p => p.identifier === sanitized.identifier)
            ? targetIdentifier
            : sanitized.identifier;
        const finalPrompt = { ...sanitized, identifier: finalId };
        const newPrompts = preset.prompts.map(p => p.identifier === targetIdentifier ? finalPrompt : p);
        const newOrder = preset.prompt_order?.map(o => o.identifier === targetIdentifier ? { ...o, identifier: finalId } : o);
        updatePreset(preset.id, { prompts: newPrompts, ...(newOrder ? { prompt_order: newOrder } : {}) });
        if (editingPromptId === targetIdentifier) setEditingPromptId(finalId);
    };

    const exportPrompt = async (prompt: Prompt) => {
        const { downloadFile } = await import("@/lib/download-utils");
        const blob = new Blob([JSON.stringify(prompt, null, 2)], { type: "application/json" });
        await downloadFile(blob, `${prompt.name || prompt.identifier || "prompt"}.json`);
    };

    const handleEntryImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        const mode = entryImportModeRef.current;
        entryImportModeRef.current = null;
        if (entryFileInputRef.current) entryFileInputRef.current.value = "";
        if (!file || !mode) return;
        const reader = new FileReader();
        reader.onload = (event) => {
            const preset = presets.find(p => p.id === editingId);
            if (!preset) return;
            try {
                const parsed = JSON.parse(event.target?.result as string);
                const items = Array.isArray(parsed) ? parsed : [parsed];
                if (mode.mode === "replace") replaceImportedPrompt(preset, mode.identifier, items[0]);
                else appendImportedPrompts(preset, items, mode.sectionId ?? "");
            } catch {
                setImportError("无法解析条目文件，格式不正确。");
            }
        };
        reader.readAsText(file);
    };

    const removePreset = (id: string) => {
        const remaining = presets.filter(p => p.id !== id);
        persist(remaining);
        setViewMode("list");
    };

    const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (event) => {
            try {
                const text = event.target?.result as string;
                const fallbackName = file.name.replace(/\.json$/i, '');
                const parsed = parsePresetFromJson(text, fallbackName);
                if (parsed) {
                    // 导入的预设也排到最后
                    persist([...presets, parsed]);
                } else {
                    setImportError("无法解析预设文件，格式不正确。");
                }
            } catch (e) {
                if (e instanceof Error && e.message === UNSUPPORTED_IMPORT_FORMAT) {
                    setImportError("不支持该预设格式");
                } else {
                    setImportError("无法解析预设文件，格式不正确。");
                }
            }
        };
        reader.readAsText(file);
        // Reset file input
        if (fileInputRef.current) {
            fileInputRef.current.value = "";
        }
    };

    const handleExport = async (preset: PresetConfig) => {
        const exportData = { ...preset };
        const { downloadFile } = await import("@/lib/download-utils");
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
        await downloadFile(blob, `${preset.name || "preset"}.json`);
    };

    if (!isLoaded) return null; // loading state

    return (
        <div ref={containerRef} className="flex flex-col gap-[24px] h-full">
            <input type="file" accept=".json" className="hidden" ref={fileInputRef} onChange={handleImport} />
            <input type="file" accept=".json" className="hidden" ref={entryFileInputRef} onChange={handleEntryImportFile} />
            <input type="file" accept=".json" className="hidden" ref={bulkPresetInputRef} onChange={handleBulkPresetImportFile} />
            {ioNotice && (
                <div className={`mx-2 rounded-xl border px-3 py-2 ts-12 ${ioNotice.success ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-red-200 bg-red-50 text-red-600"}`}>
                    {ioNotice.message}
                </div>
            )}
            {viewMode === "list" ? (
                <>
                    <div className="flex items-center">
                        <h2 className="m-0 mx-2 ts-28 font-bold italic leading-none text-black">Presets</h2>
                        <div className="ml-auto flex items-center justify-end gap-3">
                        <button
                            type="button"
                            onClick={() => { setComposeEditingId(null); autoSaveComposedIdRef.current = null; setComposeOpen(true); }}
                            disabled={!presets.some((preset) => !isCompositePreset(preset))}
                            className="inline-flex items-center justify-center gap-1 whitespace-nowrap ts-11 font-bold text-gray-500 transition-opacity active:opacity-60 disabled:cursor-not-allowed disabled:opacity-40"
                        >
                            <Combine size={12} strokeWidth={1.8} />
                            <span>缝合预设</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => void handleExportAllPresets()}
                            className="inline-flex items-center justify-center gap-1 whitespace-nowrap ts-11 font-bold text-gray-500 transition-opacity active:opacity-60"
                        >
                            <Download size={12} strokeWidth={1.8} />
                            <span>导出全部</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => bulkPresetInputRef.current?.click()}
                            className="inline-flex items-center justify-center gap-1 whitespace-nowrap ts-11 font-bold text-gray-500 transition-opacity active:opacity-60"
                        >
                            <Upload size={12} strokeWidth={1.8} />
                            <span>导入全部</span>
                        </button>
                        </div>
                    </div>

                    {presets.length === 0 ? (
                        <div className="ui-empty mt-5">
                            <div className="ui-icon-circle">
                                <MessageSquare size={24} />
                            </div>
                            <span className="menu-label font-semibold">没有预设</span>
                            <span className="menu-desc max-w-[240px]">
                                预设用于定义 AI 的回复风格、行为设定和核心参数。
                            </span>
                            <div className="flex gap-3">
                                <button onClick={addPreset} className="ui-btn ui-btn-primary">
                                    <Plus size={16} /> 新建预设
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex flex-col gap-3" ref={presetListRef}>
                            {presets.map((preset, presetIndex) => (
                                <div
                                    key={preset.id}
                                    className="ui-config-card min-w-0 cursor-pointer"
                                    style={{ minHeight: "84px", padding: "16px", justifyContent: "space-between" }}
                                    role="button"
                                    tabIndex={0}
                                    aria-label={`编辑 ${preset.name || "预设"}`}
                                    onTouchStart={(e) => onPresetTouchStart(presetIndex, e)}
                                    onTouchMove={onPresetTouchMove}
                                    onClick={() => {
                                        // 刚拖动排序完的那一下点击不再打开详情
                                        if (Date.now() - presetDragEndedAtRef.current < 400) return;
                                        setEditingId(preset.id);
                                        setViewMode("detail");
                                    }}
                                    onKeyDown={(event) => {
                                        if (event.target !== event.currentTarget) return;
                                        if (event.key === "Enter" || event.key === " ") {
                                            event.preventDefault();
                                            setEditingId(preset.id);
                                            setViewMode("detail");
                                        }
                                    }}
                                >
                                    <div className="min-w-0 flex items-center justify-between gap-2">
                                        <div className="min-w-0 flex flex-col gap-1.5">
                                            <div className="min-w-0 flex items-center gap-[6px]">
                                                <span className="truncate text-[calc(14.4px*var(--app-text-scale,1))] font-bold leading-tight text-[var(--c-text-title)]">{preset.name}</span>
                                                {preset.builtIn && (
                                                    <span className="ui-badge shrink-0" data-variant="success">内置</span>
                                                )}
                                                {isCompositePreset(preset) && (
                                                    <span className="ui-badge shrink-0" data-variant="action">缝合</span>
                                                )}
                                            </div>
                                            <span className="menu-desc truncate">{preset.description || `包含 ${preset.prompts?.length || 0} 个设定条目`}</span>
                                        </div>
                                        {/* 复制 / 删除：与 API 卡片一致，触摸时不触发整卡拖动 */}
                                        <div className="flex gap-2 shrink-0 items-center justify-end" onTouchStart={(e) => e.stopPropagation()}>
                                            <button
                                                type="button"
                                                aria-label={`复制 ${preset.name || "预设"}`}
                                                title="复制"
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    duplicatePreset(preset);
                                                }}
                                                className="ui-link-btn"
                                            >
                                                <Copy size={13} />
                                            </button>
                                            <button
                                                type="button"
                                                aria-label={`删除 ${preset.name || "预设"}`}
                                                title="删除"
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    setConfirmDeleteId(preset.id);
                                                }}
                                                className="ui-link-btn"
                                                data-variant="danger"
                                            >
                                                <Trash2 size={13} />
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </>
            ) : (
                <>
                    {presets.map(preset => {
                        if (preset.id !== editingId) return null;
                        const enabledGenerationParameters = resolveEnabledGenerationParameters(preset);
                        // 缝合预设：identifier → 来源预设名称，用于条目上标注来源
                        const compositeSourceMap = new Map<string, string>();
                        if (preset.composedFrom) {
                            for (const segment of preset.composedFrom.segments) {
                                const sourceName = presets.find((item) => item.id === segment.presetId)?.name;
                                if (!sourceName) continue;
                                for (const identifier of segment.identifiers) {
                                    if (!compositeSourceMap.has(identifier)) compositeSourceMap.set(identifier, sourceName);
                                }
                            }
                        }
                        return (
                            <div key={preset.id} className="flex flex-col gap-4 pb-[24px]">
                                <div className="flex flex-nowrap justify-center gap-1.5">
                                    {!isCompositePreset(preset) && (
                                        <button
                                            type="button"
                                            onClick={() => openStitching(preset.id)}
                                            disabled={presets.length < 2}
                                            className="inline-flex h-6 flex-1 min-w-0 items-center justify-center gap-1 px-1 text-[11px] font-normal text-gray-600 transition-opacity active:opacity-60 disabled:cursor-not-allowed disabled:opacity-40"
                                        >
                                            <Combine size={12} strokeWidth={1.8} />
                                            <span>缝合预设</span>
                                        </button>
                                    )}
                                    {isCompositePreset(preset) && (
                                        <button
                                            type="button"
                                            onClick={() => setConfirmConvertId(preset.id)}
                                            className="inline-flex h-6 flex-1 min-w-0 items-center justify-center gap-1 px-1 text-[11px] font-normal text-gray-600 transition-opacity active:opacity-60"
                                        >
                                            <FileOutput size={12} strokeWidth={1.8} />
                                            <span>实体转换</span>
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => setConfirmExportId(preset.id)}
                                        className="inline-flex h-6 flex-1 min-w-0 items-center justify-center gap-1 px-1 text-[11px] font-normal text-gray-600 transition-opacity active:opacity-60"
                                    >
                                        <Download size={12} strokeWidth={1.8} />
                                        <span>导出预设</span>
                                    </button>
                                    {preset.builtIn && (
                                        <button
                                            type="button"
                                            onClick={() => setConfirmResetId(preset.id)}
                                            className="inline-flex h-6 flex-1 min-w-0 items-center justify-center gap-1 px-1 text-[11px] font-normal text-gray-600 transition-opacity active:opacity-60"
                                            title="重置为默认"
                                        >
                                            <RotateCcw size={12} strokeWidth={1.8} />
                                            <span>重置默认</span>
                                        </button>
                                    )}
                                </div>
                                {isCompositePreset(preset) && (
                                    <Alert variant="info">
                                        <span>这是缝合预设：条目与生成参数实时跟随源预设。如需增减条目，点下方「添加条目（缝合）」重新选择源预设。</span>
                                    </Alert>
                                )}
                                <div
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => setInfoCollapsed((value) => !value)}
                                    onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setInfoCollapsed((value) => !value); }}
                                    className="mx-2 mb-0 mt-2 flex w-fit cursor-pointer items-center gap-1"
                                >
                                    <h2 className="m-0 ts-20 font-bold leading-none text-black">Preset Info</h2>
                                    <ChevronDown size={16} className={`transition-transform ${infoCollapsed ? "-rotate-90" : ""}`} />
                                </div>
                                {!infoCollapsed && (
                                <div className="ui-entry-card" style={{ cursor: "default" }}>
                                        <div className="flex flex-col gap-2">
                                            <div className="flex justify-between items-center">
                                                <label className="menu-label ts-13 font-semibold ml-1">预设名称</label>
                                            </div>
                                            <input
                                                type="text"
                                                value={preset.name}
                                                onChange={(e) => updatePreset(preset.id, { name: e.target.value })}
                                                placeholder="预设名称..."
                                                className="ui-input font-medium"
                                            />
                                        </div>

                                        <div className="flex flex-col gap-2">
                                            <label className="menu-label ts-13 font-semibold ml-1">简介描述</label>
                                            <textarea
                                                value={preset.description || ""}
                                                onChange={(e) => updatePreset(preset.id, { description: e.target.value })}
                                                placeholder="在这个预设的描述..."
                                                rows={2}
                                                className="ui-textarea resize-none"
                                            />
                                        </div>

                                        {/* Collapsible: 生成参数 */}
                                        <div className="ui-collapsible">
                                            <div
                                                onClick={() => setParamsOpen(!paramsOpen)}
                                                className="ui-collapsible-header flex justify-between items-center select-none"
                                                data-open={paramsOpen}
                                            >
                                                <span className="menu-label ts-13 font-semibold">生成参数</span>
                                                <div className="generation-parameter-header-actions">
                                                    <button
                                                        type="button"
                                                        className="generation-parameter-picker-btn"
                                                        aria-label="选择发送的生成参数"
                                                        title="选择发送的生成参数"
                                                        onClick={(event) => {
                                                            event.stopPropagation();
                                                            setParameterPickerOpen(true);
                                                        }}
                                                    >
                                                        <MoreHorizontal size={18} />
                                                    </button>
                                                    <ChevronDown size={16} className="text-[var(--c-text)]" style={{ transition: "transform 0.2s", transform: paramsOpen ? "rotate(180deg)" : "rotate(0deg)" }} />
                                                </div>
                                            </div>
                                            {paramsOpen && (
                                                <div className="p-[14px]" style={isCompositePreset(preset) ? { pointerEvents: "none", opacity: 0.6 } : undefined}>
                                                    <div className="grid grid-cols-2 gap-3">
                                                        <div className="generation-parameter-control flex flex-col gap-1" data-disabled={enabledGenerationParameters.has("temperature") ? undefined : ""}>
                                                            <div className="flex justify-between">
                                                                <label className="ui-slider-label">Temperature</label>
                                                                <span className="ui-slider-value">{preset.temperature.toFixed(2)}</span>
                                                            </div>
                                                            <input className="ui-slider" type="range" min="0" max="2" step="any" value={preset.temperature} disabled={!enabledGenerationParameters.has("temperature")} onChange={(e) => updatePreset(preset.id, { temperature: Math.round(parseFloat(e.target.value) * 100) / 100 })} />
                                                            <div className="ui-slider-hints">
                                                                <span className="ui-slider-hint">稳定保守</span>
                                                                <span className="ui-slider-hint">发散创造</span>
                                                            </div>
                                                        </div>

                                                        <div className="generation-parameter-control flex flex-col gap-1" data-disabled={enabledGenerationParameters.has("top_p") ? undefined : ""}>
                                                            <div className="flex justify-between">
                                                                <label className="ui-slider-label">Top P</label>
                                                                <span className="ui-slider-value">{preset.top_p.toFixed(2)}</span>
                                                            </div>
                                                            <input className="ui-slider" type="range" min="0" max="1" step="any" value={preset.top_p} disabled={!enabledGenerationParameters.has("top_p")} onChange={(e) => updatePreset(preset.id, { top_p: Math.round(parseFloat(e.target.value) * 100) / 100 })} />
                                                            <div className="ui-slider-hints">
                                                                <span className="ui-slider-hint">用词精准</span>
                                                                <span className="ui-slider-hint">词汇丰富</span>
                                                            </div>
                                                        </div>

                                                        <div className="generation-parameter-control flex flex-col gap-1" data-disabled={enabledGenerationParameters.has("top_k") ? undefined : ""}>
                                                            <div className="flex justify-between">
                                                                <label className="ui-slider-label">Top K</label>
                                                                <span className="ui-slider-value">{preset.top_k}</span>
                                                            </div>
                                                            <input className="ui-slider" type="range" min="0" max="100" step="1" value={preset.top_k} disabled={!enabledGenerationParameters.has("top_k")} onChange={(e) => updatePreset(preset.id, { top_k: parseInt(e.target.value) })} />
                                                            <div className="ui-slider-hints">
                                                                <span className="ui-slider-hint">用词精准</span>
                                                                <span className="ui-slider-hint">词汇丰富</span>
                                                            </div>
                                                        </div>

                                                        <div className="generation-parameter-control flex flex-col gap-1" data-disabled={enabledGenerationParameters.has("min_p") ? undefined : ""}>
                                                            <div className="flex justify-between">
                                                                <label className="ui-slider-label">Min P</label>
                                                                <span className="ui-slider-value">{(preset.min_p || 0).toFixed(2)}</span>
                                                            </div>
                                                            <input className="ui-slider" type="range" min="0" max="1" step="any" value={preset.min_p || 0} disabled={!enabledGenerationParameters.has("min_p")} onChange={(e) => updatePreset(preset.id, { min_p: Math.round(parseFloat(e.target.value) * 100) / 100 })} />
                                                            <div className="ui-slider-hints">
                                                                <span className="ui-slider-hint">发散跳跃</span>
                                                                <span className="ui-slider-hint">逻辑连贯</span>
                                                            </div>
                                                        </div>

                                                        <div className="generation-parameter-control flex flex-col gap-1" data-disabled={enabledGenerationParameters.has("top_a") ? undefined : ""}>
                                                            <div className="flex justify-between">
                                                                <label className="ui-slider-label">Top A</label>
                                                                <span className="ui-slider-value">{(preset.top_a || 0).toFixed(2)}</span>
                                                            </div>
                                                            <input className="ui-slider" type="range" min="0" max="1" step="any" value={preset.top_a || 0} disabled={!enabledGenerationParameters.has("top_a")} onChange={(e) => updatePreset(preset.id, { top_a: Math.round(parseFloat(e.target.value) * 100) / 100 })} />
                                                            <div className="ui-slider-hints">
                                                                <span className="ui-slider-hint">自由发散</span>
                                                                <span className="ui-slider-hint">限制胡言乱语</span>
                                                            </div>
                                                        </div>

                                                        <div className="generation-parameter-control flex flex-col gap-1" data-disabled={enabledGenerationParameters.has("repetition_penalty") ? undefined : ""}>
                                                            <div className="flex justify-between">
                                                                <label className="ui-slider-label">Repetition Penalty</label>
                                                                <span className="ui-slider-value">{preset.repetition_penalty.toFixed(2)}</span>
                                                            </div>
                                                            <input className="ui-slider" type="range" min="1" max="2" step="any" value={preset.repetition_penalty} disabled={!enabledGenerationParameters.has("repetition_penalty")} onChange={(e) => updatePreset(preset.id, { repetition_penalty: Math.round(parseFloat(e.target.value) * 100) / 100 })} />
                                                            <div className="ui-slider-hints">
                                                                <span className="ui-slider-hint">允许重复</span>
                                                                <span className="ui-slider-hint">极力惩罚重复</span>
                                                            </div>
                                                        </div>

                                                        <div className="generation-parameter-control flex flex-col gap-1" data-disabled={enabledGenerationParameters.has("frequency_penalty") ? undefined : ""}>
                                                            <div className="flex justify-between">
                                                                <label className="ui-slider-label">Frequency Penalty</label>
                                                                <span className="ui-slider-value">{preset.frequency_penalty.toFixed(2)}</span>
                                                            </div>
                                                            <input className="ui-slider" type="range" min="0" max="2" step="any" value={preset.frequency_penalty} disabled={!enabledGenerationParameters.has("frequency_penalty")} onChange={(e) => updatePreset(preset.id, { frequency_penalty: Math.round(parseFloat(e.target.value) * 100) / 100 })} />
                                                            <div className="ui-slider-hints">
                                                                <span className="ui-slider-hint">自然口癖</span>
                                                                <span className="ui-slider-hint">杜绝车轱辘话</span>
                                                            </div>
                                                        </div>

                                                        <div className="generation-parameter-control flex flex-col gap-1" data-disabled={enabledGenerationParameters.has("presence_penalty") ? undefined : ""}>
                                                            <div className="flex justify-between">
                                                                <label className="ui-slider-label">Presence Penalty</label>
                                                                <span className="ui-slider-value">{preset.presence_penalty.toFixed(2)}</span>
                                                            </div>
                                                            <input className="ui-slider" type="range" min="0" max="2" step="any" value={preset.presence_penalty} disabled={!enabledGenerationParameters.has("presence_penalty")} onChange={(e) => updatePreset(preset.id, { presence_penalty: Math.round(parseFloat(e.target.value) * 100) / 100 })} />
                                                            <div className="ui-slider-hints">
                                                                <span className="ui-slider-hint">聚焦当前话题</span>
                                                                <span className="ui-slider-hint">积极拓展新话题</span>
                                                            </div>
                                                        </div>

                                                        <div className="generation-parameter-control flex flex-col gap-1 col-span-full" data-disabled={enabledGenerationParameters.has("max_tokens") ? undefined : ""}>
                                                            <div className="flex justify-between">
                                                                <label className="ui-slider-label">Max Tokens</label>
                                                                <span className="ui-slider-value">{preset.openai_max_tokens || "自动"}</span>
                                                            </div>
                                                            <input className="ui-slider" type="range" min="0" max="8192" step="128" value={preset.openai_max_tokens} disabled={!enabledGenerationParameters.has("max_tokens")} onChange={(e) => updatePreset(preset.id, { openai_max_tokens: parseInt(e.target.value) })} />
                                                            <div className="ui-slider-hints">
                                                                <span className="ui-slider-hint">自动 (推荐)</span>
                                                                <span className="ui-slider-hint">限制回复长度</span>
                                                            </div>
                                                        </div>

                                                        <div className="flex items-center justify-between gap-3 col-span-full">
                                                            <div className="flex flex-col gap-1">
                                                                <label className="ui-slider-label">线上思维链解析</label>
                                                                <span className="ui-slider-hint">开启后从线上输出中解析 &lt;thinking&gt; 思维链；关闭走模型原生思维链（官方默认）</span>
                                                            </div>
                                                            <label className="ui-mini-toggle" onClick={(e) => e.stopPropagation()}>
                                                                <input
                                                                    type="checkbox"
                                                                    checked={preset.online_thinking_enabled === true}
                                                                    onChange={(e) => updatePreset(preset.id, { online_thinking_enabled: e.target.checked })}
                                                                />
                                                            </label>
                                                        </div>
                                                        <div className="flex items-center justify-between gap-3 col-span-full">
                                                            <div className="flex flex-col gap-1">
                                                                <label className="ui-slider-label">线下思维链解析</label>
                                                                <span className="ui-slider-hint">开启后从剧情/线下输出中解析 &lt;thinking&gt; 思维链；关闭走模型原生思维链（官方默认）</span>
                                                            </div>
                                                            <label className="ui-mini-toggle" onClick={(e) => e.stopPropagation()}>
                                                                <input
                                                                    type="checkbox"
                                                                    checked={preset.offline_thinking_enabled === true}
                                                                    onChange={(e) => updatePreset(preset.id, { offline_thinking_enabled: e.target.checked })}
                                                                />
                                                            </label>
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                </div>
                                )}

                                {/* 按 App 筛选：常驻功能区，默认折叠，不再用弹窗 */}
                                <div className="mx-2 mb-0 mt-2">
                                    <div
                                        role="button"
                                        tabIndex={0}
                                        onClick={() => setAppFilterPanelOpen(value => !value)}
                                        onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setAppFilterPanelOpen(value => !value); }}
                                        className="flex cursor-pointer items-center justify-between gap-2"
                                    >
                                        <div className="flex items-center gap-1">
                                            <h2 className="m-0 ts-18 font-bold leading-none text-black">按 App 筛选</h2>
                                            <ChevronDown size={16} className={`transition-transform ${appFilterPanelOpen ? "rotate-180" : "-rotate-90"}`} />
                                        </div>
                                        {(appFilterTags.size > 0 || appFilterMode !== "highlight") && (
                                            <span className="menu-desc ts-11">
                                                {appFilterTags.size > 0 ? `已选 ${appFilterTags.size} 个` : ""}
                                                {appFilterTags.size > 0 && appFilterMode !== "highlight" ? " · " : ""}
                                                {appFilterMode !== "highlight" ? APP_FILTER_MODE_LABELS[appFilterMode] : ""}
                                            </span>
                                        )}
                                    </div>
                                    {appFilterPanelOpen && (
                                        <div className="mt-3 flex flex-col gap-3">
                                            <div className="flex flex-wrap gap-2">
                                                {tagGroups.map(g => {
                                                    const tag = g.tags.length > 0 ? g.tags[0] : "__universal__";
                                                    const selected = appFilterTags.has(tag);
                                                    return (
                                                        <button
                                                            key={g.id}
                                                            type="button"
                                                            onClick={() => toggleFilterTag(tag)}
                                                            className={`inline-flex items-center justify-center gap-1 rounded-full border px-3 py-1.5 text-xs font-bold transition-all active:scale-95 ${selected ? "border-[var(--c-icon-active)] bg-[var(--c-icon-active)] text-white" : "border-black/10 bg-white text-gray-800"}`}
                                                        >
                                                            {g.label}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                            <div className="flex flex-col gap-2">
                                                <span className="menu-desc ts-11 ml-1">操作模式</span>
                                                <div className="flex flex-wrap gap-2">
                                                    {([
                                                        { id: "highlight", label: "高亮", desc: "匹配条目高亮，其它变暗" },
                                                        { id: "only-show", label: "仅显示", desc: "只显示匹配条目，隐藏其它" },
                                                        { id: "collapse", label: "仅折叠", desc: "相邻同类条目折叠为摘要，再次点击退出" },
                                                        { id: "group-collapse", label: "同类折叠", desc: "所有同类条目折叠成一组，再次点击退出" },
                                                    ] as const).map(opt => {
                                                        const isActive = appFilterMode === opt.id;
                                                        return (
                                                            <button
                                                                key={opt.id}
                                                                type="button"
                                                                title={opt.desc}
                                                                onClick={() => {
                                                                    if (isActive && (opt.id === "collapse" || opt.id === "group-collapse")) {
                                                                        // 再次点击折叠模式 → 退出折叠（回到高亮，保留 App 选中用于高亮/仅显示）
                                                                        setAppFilterMode("highlight");
                                                                        setExpandedCollapseGroups(new Set());
                                                                    } else {
                                                                        setAppFilterMode(opt.id);
                                                                    }
                                                                }}
                                                                className={`rounded-full border px-3 py-1.5 text-xs font-bold transition-all active:scale-95 ${isActive ? "border-[var(--c-icon-active)] bg-[var(--c-icon-active)]/5 text-[var(--c-icon-active)]" : "border-black/10 bg-white text-gray-800"}`}
                                                            >
                                                                {opt.label}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                            {(appFilterTags.size > 0 || appFilterMode !== "highlight") && (
                                                <button
                                                    type="button"
                                                    onClick={() => { setAppFilterTags(new Set()); setAppFilterMode("highlight"); setExpandedCollapseGroups(new Set()); }}
                                                    className="self-end text-xs font-bold text-[var(--c-icon-active)] transition-opacity active:opacity-60"
                                                >
                                                    清除筛选
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {/* Prompts Section */}
                                <div className="flex flex-col gap-4 mt-3">
                                    <div className="mx-2 mb-0 mt-2 flex items-center justify-between gap-2">
                                        <h2 className="ts-20 font-bold leading-none text-black">Prompt Entries ({preset.prompts?.length || 0})</h2>
                                        <div className="flex shrink-0 items-center gap-3">
                                            {!selectMode && (
                                                <button
                                                    type="button"
                                                    onClick={enterSelectMode}
                                                    className="inline-flex items-center justify-center gap-1 whitespace-nowrap text-xs font-bold text-gray-500 transition-opacity active:opacity-60"
                                                >
                                                    <CheckSquare size={14} strokeWidth={1.8} />
                                                    <span>多选</span>
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    {selectMode && (
                                        <div className="multi-select-float-bar">
                                            <div className="msfb-main">
                                                <span className="msfb-count">已选 {actionableSelectedIds.size} 项</span>
                                                <button type="button" className="msfb-btn" onClick={selectAllPrompts}>
                                                    <CheckSquare size={15} strokeWidth={1.8} />
                                                    <span>全选可见</span>
                                                </button>
                                                <button type="button" className="msfb-btn" onClick={() => setPromptGroupPickerOpen(true)} disabled={actionableSelectedIds.size === 0}>
                                                    <FolderPlus size={15} strokeWidth={1.8} />
                                                    <span>分组</span>
                                                </button>
                                                <button type="button" className="msfb-btn" onClick={() => bulkSetEnabled(true)} disabled={actionableSelectedIds.size === 0}>
                                                    <Check size={15} strokeWidth={2} />
                                                    <span>启用</span>
                                                </button>
                                                <button type="button" className="msfb-btn" onClick={() => bulkSetEnabled(false)} disabled={actionableSelectedIds.size === 0}>
                                                    <RotateCcw size={15} strokeWidth={1.8} />
                                                    <span>禁用</span>
                                                </button>
                                                <button type="button" className="msfb-btn" onClick={() => bulkExportSelected()} disabled={actionableSelectedIds.size === 0}>
                                                    <Download size={15} strokeWidth={1.8} />
                                                    <span>导出</span>
                                                </button>
                                                <button type="button" className="msfb-btn msfb-danger" onClick={() => setConfirmDeleteSelected(true)} disabled={actionableSelectedIds.size === 0}>
                                                    <Trash2 size={15} strokeWidth={1.8} />
                                                    <span>删除</span>
                                                </button>
                                            </div>
                                            <div className="msfb-actions">
                                                <button type="button" className="msfb-btn msfb-done" onClick={exitSelectMode}>
                                                    <Check size={15} strokeWidth={2} />
                                                    <span>完成</span>
                                                </button>
                                            </div>
                                        </div>
                                    )}

                                    <div
                                        ref={(el) => { promptListRef.current = el; groupSortContainerRef.current = el; }}
                                        className="flex flex-col gap-2"
                                        onTouchMove={(e) => { onPromptTouchMove(e); onGroupTouchMove(e); }}
                                        onTouchEnd={() => {
                                            onPromptTouchEnd();
                                            onGroupTouchEnd();
                                            // 等 click 事件处理完再解除保护
                                            window.setTimeout(() => { groupClickGuardRef.current = false; }, 0);
                                        }}
                                        onTouchCancel={() => {
                                            onPromptTouchEnd();
                                            onGroupTouchEnd();
                                            window.setTimeout(() => { groupClickGuardRef.current = false; }, 0);
                                        }}
                                    >
                                        {promptRenderItems.flatMap((renderItem, _flatIndex) => {
                                            const toggleExpand = (gKey: string) => {
                                                setExpandedCollapseGroups(prev => {
                                                    const next = new Set(prev);
                                                    if (next.has(gKey)) next.delete(gKey);
                                                    else next.add(gKey);
                                                    return next;
                                                });
                                            };

                                            if (renderItem.type === "collapse-header") {
                                                return [
                                                    <div key={`collapse-header-${renderItem.groupKey}`} className="ui-entry-card ui-entry-collapsed-group" data-app-match="1" onClick={() => toggleExpand(renderItem.groupKey)}>
                                                        <div className="flex items-center justify-between cursor-pointer">
                                                            <div className="flex items-center gap-2">
                                                                <ChevronDown size={16} />
                                                                <span className="text-xs font-bold text-gray-800">{renderItem.label}</span>
                                                                <span className="menu-desc ts-11">· {renderItem.count} 个条目</span>
                                                            </div>
                                                            <span className="menu-desc ts-11">点击收起</span>
                                                        </div>
                                                    </div>,
                                                ];
                                            }

                                            if (renderItem.type === "collapsed") {
                                                return [
                                                    <div key={`collapsed-${renderItem.groupKey}`} className="ui-entry-card ui-entry-collapsed-group" data-app-match="1" onClick={() => toggleExpand(renderItem.groupKey)}>
                                                        <div className="flex items-center justify-between cursor-pointer">
                                                            <div className="flex items-center gap-2">
                                                                <ChevronDown size={16} style={{ transform: "rotate(-90deg)" }} />
                                                                <span className="text-xs font-bold text-gray-800">{renderItem.label}</span>
                                                                <span className="menu-desc ts-11">· {renderItem.prompts.length} 个条目已折叠</span>
                                                            </div>
                                                            <span className="menu-desc ts-11">点击展开</span>
                                                        </div>
                                                    </div>,
                                                ];
                                            }
                                            if (renderItem.type === "prompt-group-header") {
                                                const groupExpanded = expandedPromptGroups.has(renderItem.groupKey);
                                                // 分组内全部条目（可能分布在多个连续段），用于整组勾选
                                                const groupIds = preset.prompts
                                                    .filter(prompt => preset.promptGroupMap?.[prompt.identifier] === renderItem.groupKey)
                                                    .map(prompt => prompt.identifier);
                                                const groupSelectedCount = groupIds.filter(identifier => actionableSelectedIds.has(identifier)).length;
                                                const groupAllSelected = groupIds.length > 0 && groupSelectedCount === groupIds.length;
                                                const groupPartiallySelected = groupSelectedCount > 0 && !groupAllSelected;
                                                return [
                                                    <div
                                                        key={`prompt-group-${renderItem.groupKey}-${_flatIndex}`}
                                                        className="ui-entry-card ui-entry-collapsed-group"
                                                        data-app-match="1"
                                                        title="长按可整组拖动"
                                                        onTouchStart={(e) => onGroupTouchStart(_flatIndex, e)}
                                                        onClick={() => {
                                                            // 长按拖动松手后会有一次 click，这里忽略掉
                                                            if (groupClickGuardRef.current) {
                                                                groupClickGuardRef.current = false;
                                                                return;
                                                            }
                                                            if (renderItem.count === 0) return;
                                                            setExpandedPromptGroups(prev => {
                                                                const next = new Set(prev);
                                                                if (next.has(renderItem.groupKey)) next.delete(renderItem.groupKey);
                                                                else next.add(renderItem.groupKey);
                                                                return next;
                                                            });
                                                        }}
                                                    >
                                                        <div className="flex items-center justify-between cursor-pointer">
                                                            <div className="flex items-center gap-2">
                                                                {selectMode && renderItem.count > 0 && (
                                                                    <div
                                                                        role="button"
                                                                        aria-label={groupAllSelected ? "取消选择该分组" : "选择该分组全部条目"}
                                                                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2"
                                                                        style={{
                                                                            borderColor: groupAllSelected || groupPartiallySelected ? "var(--c-icon-active)" : "rgba(0,0,0,0.25)",
                                                                            background: groupAllSelected ? "var(--c-icon-active)" : "transparent",
                                                                            color: "#fff",
                                                                        }}
                                                                        onClick={(event) => {
                                                                            event.stopPropagation();
                                                                            toggleGroupSelection(renderItem.groupKey);
                                                                        }}
                                                                    >
                                                                        {groupAllSelected && <Check size={13} strokeWidth={3} />}
                                                                        {groupPartiallySelected && (
                                                                            <span style={{ width: 8, height: 2, borderRadius: 1, background: "var(--c-icon-active)" }} />
                                                                        )}
                                                                    </div>
                                                                )}
                                                                <ChevronDown size={16} style={groupExpanded ? undefined : { transform: "rotate(-90deg)" }} />
                                                                <span className="text-xs font-bold text-gray-800">{renderItem.label}</span>
                                                                <span className="menu-desc ts-11">· {renderItem.count} 个条目</span>
                                                            </div>
                                                            <span className="menu-desc ts-11">{renderItem.count === 0 ? "暂无条目" : groupExpanded ? "点击收起" : "点击展开"}</span>
                                                        </div>
                                                    </div>,
                                                ];
                                            }
                                            const prompt = renderItem.prompt;
                                            const isEditing = editingPromptId === prompt.identifier;
                                            const isPromptSelected = selectionPresetId === editingId && selectedIds.has(prompt.identifier);
                                            // Effective enabled: prompt_order overrides prompt.enabled
                                            const effectiveEnabled = preset.prompt_order
                                                ? (preset.prompt_order.find(e => e.identifier === prompt.identifier)?.enabled ?? prompt.enabled)
                                                : prompt.enabled;
                                            const isGrouped = Boolean(preset.promptGroupMap?.[prompt.identifier]);
                                            const promptTags = getPromptTags(prompt);
                                            const matchedTagGroup = findTagGroupForTags(tagGroups, promptTags);

                                            return (
                                                <SwipeActionRow
                                                    key={prompt.identifier}
                                                    controller={swipe}
                                                    id={prompt.identifier}
                                                    disabled={isEditing}
                                                    leftSwipeDisabled={selectMode || isCompositePreset(preset)}
                                                    rightSwipeEnabled
                                                    onSwipeRight={() => handleSwipeRightSelect(prompt.identifier)}
                                                    onTouchStart={isEditing ? undefined : (e) => onPromptTouchStart(_flatIndex, e)}
                                                    actions={selectMode || isCompositePreset(preset) ? null : (
                                                        <>
                                                            <button
                                                                type="button"
                                                                className="ui-swipe-action"
                                                                data-variant="insert"
                                                                onClick={() => insertPromptAfter(preset, prompt.identifier)}
                                                            >
                                                                <Plus size={18} strokeWidth={2} />
                                                                <span>新增</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="ui-swipe-action"
                                                                data-variant="replace"
                                                                onClick={() => {
                                                                    entryImportModeRef.current = { mode: "replace", identifier: prompt.identifier };
                                                                    entryFileInputRef.current?.click();
                                                                    swipe.close();
                                                                }}
                                                            >
                                                                <Replace size={18} strokeWidth={2} />
                                                                <span>替换</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="ui-swipe-action"
                                                                data-variant="export"
                                                                onClick={() => {
                                                                    exportPrompt(prompt);
                                                                    swipe.close();
                                                                }}
                                                            >
                                                                <Download size={18} strokeWidth={2} />
                                                                <span>导出</span>
                                                            </button>
                                                            <button
                                                                type="button"
                                                                className="ui-swipe-action"
                                                                data-variant="delete"
                                                                onClick={() => {
                                                                    setConfirmDeleteEntry(prompt.identifier);
                                                                    swipe.close();
                                                                }}
                                                            >
                                                                <Trash2 size={18} strokeWidth={2} />
                                                                <span>删除</span>
                                                            </button>
                                                        </>)
                                                    }
                                                >
                                                    <div
                                                    className="ui-entry-card relative"
                                                    data-active={isEditing}
                                                    data-selected={selectMode && isPromptSelected ? "true" : undefined}
                                                    data-disabled={!effectiveEnabled}
                                                    data-prompt-grouped={isGrouped ? "true" : undefined}
                                                    data-app-match={(() => {
                                                        if (appFilterTags.size === 0) return undefined;
                                                        if (appFilterMode === "only-show") return undefined;
                                                        return matchesSelectedAppTags(prompt, appFilterTags) ? "1" : "0";
                                                    })()}
                                                    style={{
                                                        gap: isEditing ? "12px" : "0px",
                                                        userSelect: isEditing ? undefined : "none",
                                                        WebkitUserSelect: isEditing ? undefined : "none",
                                                        // 缝合预设的条目需要给右下角来源标签留出位置，避免和深度标签重叠
                                                        paddingBottom: !isEditing && compositeSourceMap.get(prompt.identifier) ? 32 : undefined,
                                                    }}
                                                >
                                                    {/* Summary Row */}
                                                    <div
                                                        onClick={() => {
                                                            if (swipe.consumeClickSuppression()) return;
                                                            if (swipe.openId || swipe.swipingId) {
                                                                swipe.close();
                                                                return;
                                                            }
                                                            if (selectMode) {
                                                                toggleSelect(prompt.identifier);
                                                                return;
                                                            }
                                                            // 缝合预设的条目是派生数据，不允许展开编辑；长按仍可拖动排序
                                                            if (isCompositePreset(preset)) return;
                                                            setEditingPromptId(isEditing ? null : prompt.identifier);
                                                        }}
                                                        className="flex justify-between items-start gap-2 cursor-pointer"
                                                    >
                                                        <div className="flex gap-3 flex-1 min-w-0 items-start" style={{ cursor: isEditing ? "default" : "grab" }}>
                                                            {selectMode ? (
                                                                <div
                                                                    className="mt-[2px] flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2"
                                                                    style={{
                                                                        borderColor: isPromptSelected ? "var(--c-icon-active)" : "rgba(0,0,0,0.25)",
                                                                        background: isPromptSelected ? "var(--c-icon-active)" : "transparent",
                                                                        color: "#fff",
                                                                    }}
                                                                >
                                                                    {isPromptSelected && <Check size={13} strokeWidth={3} />}
                                                                </div>
                                                            ) : null}
                                                            <div className="flex flex-col gap-1 flex-1">
                                                                <div className="flex items-center gap-[6px]">
                                                                    {/* Drag Handle shown subtly */}
                                                                    <GripVertical size={14} className="text-[var(--c-text)]" style={{ opacity: isEditing ? 0 : 0.5 }} />
                                                                    <span className="menu-label ts-15 font-semibold break-all">
                                                                        {prompt.name || "未命名提示词"}
                                                                    </span>
                                                                </div>
                                                                {!isEditing && (
                                                                    <div className="ts-12 flex items-center gap-[6px] flex-wrap mt-[2px]">
                                                                        {prompt.marker && (
                                                                            <span className="ui-status-tag" data-variant="warning">
                                                                                Marker
                                                                            </span>
                                                                        )}
                                                                        {!prompt.marker && (
                                                                            <>
                                                                                {/* Feature tag badge */}
                                                                                <span className="ui-status-tag" data-variant={getPromptTags(prompt).length > 0 ? "success" : undefined}>
                                                                                    {describePromptScopes(prompt)}
                                                                                </span>
                                                                            </>
                                                                        )}
                                                                        {/* System/User badge — shown for all entries */}
                                                                        <span className="ui-status-tag">
                                                                            {prompt.role === "system" ? "系统 (System)" : prompt.role === "assistant" ? "助手 (Assistant)" : "用户 (User)"}
                                                                        </span>
                                                                        {!prompt.marker && (
                                                                            /* Depth badge — only for non-marker entries */
                                                                            <span className="ui-status-tag" data-variant="action">
                                                                                深度: {prompt.injection_depth}
                                                                            </span>
                                                                        )}
                                                                        {(() => {
                                                                            const choiceGroup = (preset.promptChoiceGroups ?? []).find(group => group.identifiers.includes(prompt.identifier));
                                                                            return choiceGroup ? (
                                                                                <span className="ui-status-tag" data-variant="action">
                                                                                    单选 · {choiceGroup.name}
                                                                                </span>
                                                                            ) : null;
                                                                        })()}
                                                                        {compositeSourceMap.get(prompt.identifier) && (
                                                                            <span
                                                                                className="ui-status-tag"
                                                                                data-variant="action"
                                                                                style={{
                                                                                    position: "absolute",
                                                                                    right: 12,
                                                                                    bottom: 8,
                                                                                    maxWidth: "55%",
                                                                                    overflow: "hidden",
                                                                                    textOverflow: "ellipsis",
                                                                                    whiteSpace: "nowrap",
                                                                                    pointerEvents: "none",
                                                                                }}
                                                                                title={`来源：${compositeSourceMap.get(prompt.identifier)}`}
                                                                            >
                                                                                {compositeSourceMap.get(prompt.identifier)}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <div className="flex items-center gap-3 shrink-0 mt-[2px]" style={isCompositePreset(preset) ? { pointerEvents: "auto" } : undefined}>
                                                            {/* Custom iOS-style Switch */}
                                                            <label
                                                                className="ui-mini-toggle"
                                                                onClick={(e) => e.stopPropagation()}
                                                            >
                                                                <input
                                                                    type="checkbox"
                                                                    checked={effectiveEnabled}
                                                                    onChange={(e) => {
                                                                        const checked = e.target.checked;
                                                                        // 缝合预设：只允许开关，写入分段的 disabledIdentifiers
                                                                        if (isCompositePreset(preset)) {
                                                                            toggleCompositePrompt(preset, prompt.identifier, checked);
                                                                            return;
                                                                        }
                                                                        togglePromptEnabled(preset, prompt.identifier, checked);
                                                                    }}
                                                                    className="ui-mini-toggle-track"
                                                                />
                                                                <span className="ui-mini-toggle-thumb" />
                                                            </label>
                                                        </div>
                                                    </div>

                                                    {/* Detail Expanded Content */}
                                                    {isEditing && (
                                                        <div className="ui-entry-separator flex flex-col gap-3">
                                                            <div className="flex justify-between items-start gap-2">
                                                                <AutoResizeTextarea
                                                                    value={prompt.name}
                                                                    onChange={(e) => {
                                                                        const nextName = e.target.value;
                                                                        // 名称命中 marker 固定名时自动补齐 identifier + marker（与桌宠填表同逻辑）
                                                                        const markerId = matchMarkerByName(nextName);
                                                                        if (
                                                                            markerId
                                                                            && markerId !== prompt.identifier
                                                                            && !preset.prompts.some(p => p.identifier === markerId)
                                                                        ) {
                                                                            const newOrder = preset.prompt_order?.map(entry =>
                                                                                entry.identifier === prompt.identifier
                                                                                    ? { ...entry, identifier: markerId }
                                                                                    : entry
                                                                            );
                                                                            updatePrompt(
                                                                                preset,
                                                                                prompt.identifier,
                                                                                current => ({
                                                                                    ...current,
                                                                                    name: nextName,
                                                                                    identifier: markerId,
                                                                                    marker: true,
                                                                                    content: "",
                                                                                    injection_depth: 0,
                                                                                }),
                                                                                newOrder ? { prompt_order: newOrder } : {},
                                                                            );
                                                                            setEditingPromptId(markerId);
                                                                            return;
                                                                        }
                                                                        updatePrompt(
                                                                            preset,
                                                                            prompt.identifier,
                                                                            current => ({ ...current, name: nextName }),
                                                                        );
                                                                    }}
                                                                    placeholder="提示词名称 (例如: 主力 Prompt)"
                                                                    rows={1}
                                                                    className="border-none bg-transparent ts-16 font-semibold outline-none flex-1 min-w-0 font-[inherit] py-1 px-0 text-[var(--c-text)]"
                                                                />
                                                            </div>
                                                            {!prompt.marker && (
                                                            <div className="relative">
                                                                <textarea
                                                                    value={prompt.content}
                                                                    onChange={(e) => {
                                                                        updatePrompt(
                                                                            preset,
                                                                            prompt.identifier,
                                                                            current => ({ ...current, content: e.target.value }),
                                                                        );
                                                                    }}
                                                                    placeholder="在此输入提示词内容..."
                                                                    rows={6}
                                                                    className="ui-textarea resize-y"
                                                                />
                                                                <button onClick={() => setExpandTarget({ identifier: prompt.identifier, field: "content" })} className="absolute top-2 right-2 bg-none border-none cursor-pointer p-0" style={{ color: "var(--c-icon)" }}><Maximize2 size={14} /></button>
                                                            </div>
                                                            )}
                                                            <div className="flex flex-col gap-3 p-[10px] rounded-lg bg-[var(--c-input)]">
                                                                {prompt.marker && (
                                                                    <div className="menu-desc ts-11">
                                                                        标记条目的位置由排序与「短期记忆」分界决定，Role 固定为 System——以下「注入方式 / Inject Depth / Role」对标记条目不生效
                                                                    </div>
                                                                )}
                                                                <div className="grid grid-cols-2 gap-3">
                                                                    <div className={`flex flex-col gap-1 min-w-0${prompt.marker ? " opacity-40 pointer-events-none" : ""}`}>
                                                                        <label className="menu-desc ts-11">注入方式</label>
                                                                        <select disabled={!!prompt.marker} value={(prompt.injection_position ?? 0) === 0 ? "0" : "1"} onChange={e => {
                                                                            updatePrompt(
                                                                                preset,
                                                                                prompt.identifier,
                                                                                current => ({ ...current, injection_position: parseInt(e.target.value) }),
                                                                            );
                                                                        }} className="ui-select ts-13 px-2 py-[6px] rounded-[6px]">
                                                                            <option value="0">跟随排序</option>
                                                                            <option value="1">插入聊天</option>
                                                                        </select>
                                                                    </div>
                                                                    <div className={`flex flex-col gap-1 min-w-0${prompt.marker ? " opacity-40 pointer-events-none" : ""}`}>
                                                                        <label className="menu-desc ts-11">Inject Depth</label>
                                                                        <input type="number" disabled={!!prompt.marker} value={prompt.injection_depth ?? 0} onChange={e => {
                                                                            updatePrompt(
                                                                                preset,
                                                                                prompt.identifier,
                                                                                current => ({ ...current, injection_depth: parseInt(e.target.value) || 0 }),
                                                                            );
                                                                        }} className="ui-input ts-13 px-2 py-[6px] rounded-[6px]" />
                                                                    </div>
                                                                </div>
                                                                <div className="grid grid-cols-2 gap-3">
                                                                    <div className={`flex flex-col gap-[2px] min-w-0${prompt.marker ? " opacity-40 pointer-events-none" : ""}`}>
                                                                        <label className="menu-desc ts-11 ml-[2px]">Role</label>
                                                                        <select
                                                                            disabled={!!prompt.marker}
                                                                            value={prompt.role}
                                                                            onChange={(e) => {
                                                                                updatePrompt(
                                                                                    preset,
                                                                                    prompt.identifier,
                                                                                    current => ({ ...current, role: e.target.value }),
                                                                                );
                                                                            }}
                                                                            className="ui-select ts-13 px-2 py-[6px] rounded-[6px]"
                                                                        >
                                                                            <option value="system">System</option>
                                                                            <option value="user">User</option>
                                                                            <option value="assistant">Assistant</option>
                                                                        </select>
                                                                    </div>
                                                                    <div className="flex flex-col gap-[2px] min-w-0">
                                                                        <label className="menu-desc ts-11 ml-[2px]">适用范围</label>
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => setScopePickerPromptId(prompt.identifier)}
                                                                            className="ui-select ts-13 px-2 py-[6px] rounded-[6px] text-left truncate"
                                                                            title={describePromptScopes(prompt)}
                                                                        >
                                                                            {describePromptScopes(prompt)}
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                            <div className="flex gap-[10px] pt-1 flex-wrap items-center">
                                                                <label className="ui-checkbox-label whitespace-nowrap">
                                                                    <input type="checkbox" checked={Boolean(prompt.marker)} onChange={e => {
                                                                        updatePrompt(
                                                                            preset,
                                                                            prompt.identifier,
                                                                            current => ({ ...current, marker: e.target.checked }),
                                                                        );
                                                                    }} />
                                                                    Marker
                                                                </label>
                                                                <span className="menu-desc ts-11 whitespace-nowrap">
                                                                    实际标签：{getPromptTagsInlineLabel(prompt)}
                                                                </span>
                                                            </div>
                                                        </div>
                                                    )}
                                                    </div>
                                                </SwipeActionRow>
                                            );
                                        })}
                                        {(!preset.prompts || preset.prompts.length === 0) && (
                                            <div className="menu-desc text-center ts-13 p-3">
                                                空预设不会产生背景设定，请添加提示词条目。
                                            </div>
                                        )}
                                    </div>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (isCompositePreset(preset)) {
                                                // 缝合预设：再次打开缝合面板，继续从其他预设追加条目
                                                autoSaveComposedIdRef.current = null;
                                                setComposeEditingId(preset.id);
                                                setComposeOpen(true);
                                            } else {
                                                setAddEntrySectionId("");
                                                setAddEntryMenuOpen(true);
                                            }
                                        }}
                                        className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-[20px] bg-black px-4 text-xs font-bold text-white shadow-sm transition-all hover:bg-gray-800 hover:shadow-md active:scale-95 focus:outline-none"
                                    >
                                        <Plus size={15} strokeWidth={1.8} />
                                        {isCompositePreset(preset) ? "添加条目（缝合）" : "添加条目"}
                                    </button>
                                </div>
                            </div>
                        )
                    })}
                </>
            )}

            {confirmExportId && (() => {
                const targetPreset = presets.find(preset => preset.id === confirmExportId);
                if (!targetPreset) return null;
                return (
                    <ConfirmDialog
                        title="确认导出预设？"
                        message={`将导出“${targetPreset.name || "当前预设"}”为 JSON 文件。是否继续？`}
                        icon={Download}
                        variant="action"
                        confirmLabel="确认导出"
                        onConfirm={() => {
                            handleExport(targetPreset);
                            setConfirmExportId(null);
                        }}
                        onCancel={() => setConfirmExportId(null)}
                    />
                );
            })()}

            {confirmConvertId && (() => {
                const targetPreset = presets.find(preset => preset.id === confirmConvertId);
                if (!targetPreset) return null;
                return (
                    <ConfirmDialog
                        title="确认实体转换？"
                        message={`将把“${targetPreset.name || "当前预设"}”当前的条目与生成参数保存为独立内容，之后不再跟随源预设更新。是否继续？`}
                        icon={FileOutput}
                        variant="action"
                        confirmLabel="确认转换"
                        onConfirm={() => {
                            convertCompositeToNormal(targetPreset);
                            setConfirmConvertId(null);
                        }}
                        onCancel={() => setConfirmConvertId(null)}
                    />
                );
            })()}

            {confirmResetId && (() => {
                const targetPreset = presets.find(preset => preset.id === confirmResetId);
                if (!targetPreset) return null;
                return (
                    <ConfirmDialog
                        title="确认重置默认？"
                        message={`这会把“${targetPreset.name || "默认预设"}”恢复为出厂内容，当前修改会被覆盖。是否继续？`}
                        icon={RotateCcw}
                        variant="danger"
                        confirmLabel="确认重置"
                        onConfirm={() => {
                            resetBuiltinPreset();
                            setPresets(loadPresets());
                            setConfirmResetId(null);
                        }}
                        onCancel={() => setConfirmResetId(null)}
                    />
                );
            })()}

            {confirmDeleteId && (
                <ConfirmDialog
                    title="确认删除？"
                    message="删除预设后无法恢复。是否继续？"
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="确认删除"
                    onConfirm={() => {
                        removePreset(confirmDeleteId);
                        setConfirmDeleteId(null);
                    }}
                    onCancel={() => setConfirmDeleteId(null)}
                />
            )}
            {/* Confirm delete entry dialog */}
            {confirmDeleteEntry !== null && editingId && (
                <ConfirmDialog
                    title="确认删除？"
                    message="删除条目后无法恢复。是否继续？"
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="确认删除"
                    onConfirm={() => {
                        const p = presets.find(x => x.id === editingId);
                        if (p) {
                            const removedId = confirmDeleteEntry;
                            const newPrompts = p.prompts.filter(prompt => prompt.identifier !== removedId);
                            const newOrder = (p.prompt_order || []).filter(o => o.identifier !== removedId);
                            updatePreset(p.id, { prompts: newPrompts, prompt_order: newOrder });
                            if (editingPromptId === removedId) setEditingPromptId(null);
                        }
                        setConfirmDeleteEntry(null);
                    }}
                    onCancel={() => setConfirmDeleteEntry(null)}
                />
            )}
            {/* Confirm bulk delete selected entries */}
            {confirmDeleteSelected && editingId && (
                <ConfirmDialog
                    title="确认批量删除？"
                    message={`将删除当前可见并已选中的 ${actionableSelectedIds.size} 个条目，删除后无法恢复。是否继续？`}
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="确认删除"
                    onConfirm={() => deleteSelectedPrompts()}
                    onCancel={() => setConfirmDeleteSelected(false)}
                />
            )}

            {importError && (
                <ConfirmDialog
                    title="导入失败"
                    message={importError}
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="知道了"
                    cancelLabel=""
                    onConfirm={() => setImportError(null)}
                    onCancel={() => setImportError(null)}
                />
            )}

            {addEntryMenuOpen && editingId && (() => {
                const preset = presets.find(p => p.id === editingId);
                if (!preset) return null;
                return (
                    <BottomSheet title="添加条目" onClose={() => setAddEntryMenuOpen(false)}>
                        <div className="flex flex-col gap-3">
                            {(preset.promptGroups ?? []).length > 0 && (
                                <div className="flex flex-col gap-1.5">
                                    <span className="menu-label ts-12">放入区块</span>
                                    <div className="flex max-h-[28vh] flex-wrap gap-1.5 overflow-y-auto">
                                        <button
                                            type="button"
                                            className={`rounded-full border px-3 py-1.5 text-xs ${addEntrySectionId === "" ? "border-black bg-black font-bold text-white" : "border-black/10 bg-white text-gray-700"}`}
                                            onClick={() => setAddEntrySectionId("")}
                                        >
                                            末尾（不分组）
                                        </button>
                                        {(preset.promptGroups ?? []).map(group => (
                                            <button
                                                key={group.id}
                                                type="button"
                                                className={`rounded-full border px-3 py-1.5 text-xs ${addEntrySectionId === group.id ? "border-black bg-black font-bold text-white" : "border-black/10 bg-white text-gray-700"}`}
                                                onClick={() => setAddEntrySectionId(group.id)}
                                            >
                                                {group.name}
                                            </button>
                                        ))}
                                    </div>
                                    <span className="menu-desc !mt-0">选中区块后，新条目会插入该区块末尾并自动归入该区块。</span>
                                </div>
                            )}
                            <button
                                type="button"
                                className="ui-btn ui-btn-primary w-full"
                                onClick={() => {
                                    setAddEntryMenuOpen(false);
                                    createPromptAtEnd(preset, addEntrySectionId);
                                }}
                            >
                                <Plus size={16} /> 直接创建
                            </button>
                            <button
                                type="button"
                                className="ui-btn ui-btn-outline w-full"
                                onClick={() => {
                                    setAddEntryMenuOpen(false);
                                    entryImportModeRef.current = { mode: "append", sectionId: addEntrySectionId };
                                    entryFileInputRef.current?.click();
                                }}
                            >
                                <Upload size={16} /> 从 JSON 文件导入
                            </button>
                        </div>
                    </BottomSheet>
                );
            })()}

            {parameterPickerOpen && activePreset && (
                <BottomSheet title="选择发送的参数" onClose={() => setParameterPickerOpen(false)}>
                    <div className="generation-parameter-picker">
                        <p className="menu-desc generation-parameter-picker-desc">
                            高亮参数允许随请求发送；未选择的参数会从请求中移除，并在设置中置灰。接口不适用的参数会自动忽略。
                        </p>
                        <div className="generation-parameter-chips" role="group" aria-label="选择发送的生成参数">
                            {GENERATION_PARAMETER_OPTIONS.map(option => {
                                const selected = resolveEnabledGenerationParameters(activePreset).has(option.key);
                                return (
                                    <button
                                        key={option.key}
                                        type="button"
                                        className="generation-parameter-chip"
                                        data-selected={selected ? "" : undefined}
                                        aria-pressed={selected}
                                        title={option.title}
                                        onClick={() => toggleGenerationParameter(activePreset, option.key)}
                                    >
                                        {option.label}
                                    </button>
                                );
                            })}
                        </div>
                        <p className="ui-slider-hint generation-parameter-picker-note">
                            原生 Anthropic 接口要求 Max Tokens 必须存在；关闭后仍会使用安全默认值，其余接口会正常省略。
                        </p>
                    </div>
                </BottomSheet>
            )}

            {promptGroupPickerOpen && activePreset && (
                <div
                    className="fixed inset-0 z-[80] flex items-center justify-center bg-black/30 px-6"
                    onClick={() => setPromptGroupPickerOpen(false)}
                >
                    <div
                        className="flex w-full max-w-[300px] flex-col gap-2 rounded-2xl bg-white p-4 shadow-xl"
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-center justify-between gap-2">
                            <span className="ts-15 font-bold text-gray-800">放入分组</span>
                            <span className="ts-12 text-gray-400">已选 {actionableSelectedIds.size} 项</span>
                        </div>
                        <div className="flex max-h-[45vh] flex-col gap-1.5 overflow-y-auto">
                            <button
                                type="button"
                                onClick={() => assignSelectedToGroup(null)}
                                className="flex items-center gap-2 rounded-xl border border-black/10 px-3 py-2 text-left"
                            >
                                <span className="min-w-0 flex-1 truncate ts-13 text-gray-700">移出分组</span>
                                <span className="shrink-0 ts-11 text-gray-400">不放入组</span>
                            </button>
                            {(activePreset.promptGroups ?? []).map(group => {
                                const count = activePreset.prompts.filter(prompt => activePreset.promptGroupMap?.[prompt.identifier] === group.id).length;
                                return (
                                    <button
                                        key={group.id}
                                        type="button"
                                        onClick={() => assignSelectedToGroup(group.id)}
                                        className="flex items-center gap-2 rounded-xl border border-black/10 px-3 py-2 text-left"
                                    >
                                        <span className="min-w-0 flex-1 truncate ts-13 text-gray-700">{group.name}</span>
                                        <span className="shrink-0 ts-11 text-gray-400">{count} 条</span>
                                    </button>
                                );
                            })}
                        </div>
                        <div className="mt-1 flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setPromptGroupPickerOpen(false)}
                                className="rounded-lg px-3 py-1.5 ts-13 text-gray-500"
                            >
                                取消
                            </button>
                            <button
                                type="button"
                                onClick={createGroupFromSelection}
                                className="rounded-lg bg-[#8296aa] px-3 py-1.5 ts-13 font-bold text-white"
                            >
                                新建分组
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {pendingPresetImport && (
                <div
                    className="fixed inset-0 z-[80] flex items-center justify-center bg-black/30 px-6"
                    onClick={() => setPendingPresetImport(null)}
                >
                    <div
                        className="flex w-full max-w-[320px] flex-col gap-2 rounded-2xl bg-white p-4 shadow-xl"
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-center justify-between gap-2">
                            <span className="ts-15 font-bold text-gray-800">选择要导入的预设</span>
                            <span className="ts-12 text-gray-400">已选 {presetImportChecked.filter(Boolean).length}/{pendingPresetImport.length}</span>
                        </div>
                        <button
                            type="button"
                            className="self-start ts-12 font-bold text-[#8296aa]"
                            onClick={() => {
                                const allChecked = presetImportChecked.every(Boolean);
                                setPresetImportChecked(pendingPresetImport.map(() => !allChecked));
                            }}
                        >
                            {presetImportChecked.every(Boolean) ? "取消全选" : "全选"}
                        </button>
                        <div className="flex max-h-[45vh] flex-col gap-1.5 overflow-y-auto">
                            {pendingPresetImport.map((item, index) => (
                                <button
                                    key={`${item.id}-${index}`}
                                    type="button"
                                    onClick={() => setPresetImportChecked((prev) => prev.map((value, i) => (i === index ? !value : value)))}
                                    className="flex items-center gap-2 rounded-xl border border-black/10 px-3 py-2 text-left"
                                >
                                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border ${presetImportChecked[index] ? "border-[#8296aa] bg-[#8296aa] text-white" : "border-gray-300 text-transparent"}`}>
                                        <Check size={11} strokeWidth={3} />
                                    </span>
                                    <span className="min-w-0 flex-1 truncate ts-13 text-gray-700">{item.name}</span>
                                    <span className="shrink-0 ts-11 text-gray-400">{item.prompts.length} 条</span>
                                </button>
                            ))}
                        </div>
                        <div className="mt-1 flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setPendingPresetImport(null)}
                                className="rounded-lg px-3 py-1.5 ts-13 text-gray-500"
                            >
                                取消
                            </button>
                            <button
                                type="button"
                                onClick={confirmBulkPresetImport}
                                disabled={!presetImportChecked.some(Boolean)}
                                className="rounded-lg bg-[#8296aa] px-3 py-1.5 ts-13 font-bold text-white disabled:opacity-40"
                            >
                                导入
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {composeOpen && (() => {
                const editing = composeEditingId ? presets.find((preset) => preset.id === composeEditingId) : null;
                const initial = editing?.composedFrom
                    ? {
                        name: editing.name,
                        segments: editing.composedFrom.segments,
                        parameterPresetId: editing.composedFrom.parameterPresetId,
                        promptGroups: editing.promptGroups,
                        promptGroupMap: editing.promptGroupMap,
                    }
                    : undefined;
                return (
                    <PresetComposer
                        presets={presets}
                        initial={initial}
                        onClose={() => { setComposeOpen(false); setComposeEditingId(null); autoSaveComposedIdRef.current = null; }}
                        onAutoSave={autoSaveCompositePreset}
                    />
                );
            })()}

            {stitchOpen && editingId && (() => {
                const target = presets.find((preset) => preset.id === editingId);
                const sourceChoices = presets.filter((preset) => preset.id !== editingId);
                const source = sourceChoices.find((preset) => preset.id === stitchSourcePresetId) || sourceChoices[0];
                if (!target) return null;
                const sourcePrompts = source ? buildDisplayedPrompts(source) : [];
                const targetPrompts = buildDisplayedPrompts(target);
                const stitchGroupLabel = stitchTargetGroupId === "__new__"
                    ? "＋ 新建分组…"
                    : stitchTargetGroupId
                        ? (target.promptGroups?.find((group) => group.id === stitchTargetGroupId)?.name ?? "不分组（默认）")
                        : "不分组（默认）";
                return (
                    <BottomSheet title={`缝合到“${target.name}”`} onClose={() => setStitchOpen(false)}>
                        <div className="flex max-h-[72vh] flex-col gap-4 overflow-y-auto pb-2">
                            <div className="flex items-center gap-2">
                                <span className="menu-label ts-12 w-[84px] shrink-0 whitespace-nowrap">从其他预设导入</span>
                                <select className="ui-select min-w-0 flex-1" value={source?.id || ""} onChange={(event) => {
                                    setStitchSourcePresetId(event.target.value);
                                    setStitchSelectedIds(new Set());
                                }}>
                                    {sourceChoices.map((preset) => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
                                </select>
                            </div>

                            <div className="flex flex-col gap-2">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="menu-label ts-12">选择要导入的条目</span>
                                    <span className="flex gap-2">
                                        <button type="button" className="text-[11px] font-bold text-gray-600" onClick={() => setStitchSelectedIds(new Set(sourcePrompts.map((prompt) => prompt.identifier)))}>全选</button>
                                        <button type="button" className="text-[11px] font-bold text-gray-400" onClick={() => setStitchSelectedIds(new Set())}>清空</button>
                                    </span>
                                </div>
                                <div className="flex max-h-60 flex-col overflow-y-auto rounded-xl border border-black/10 bg-white px-2 py-2">
                                    {sourcePrompts.map((prompt) => {
                                        const checked = stitchSelectedIds.has(prompt.identifier);
                                        const order = source?.prompt_order?.find((item) => item.identifier === prompt.identifier);
                                        const enabled = order?.enabled ?? prompt.enabled;
                                        return (
                                            <label key={prompt.identifier} className="flex cursor-pointer items-start gap-2 rounded-lg px-2 py-2 hover:bg-black/[0.03]">
                                                <input className="mt-0.5 accent-black" type="checkbox" checked={checked} onChange={() => toggleStitchPrompt(prompt.identifier)} />
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate text-xs font-semibold text-gray-800">{prompt.name || prompt.identifier}</span>
                                                    <span className="menu-desc ts-10 !mt-0">{prompt.marker ? "结构标记" : getPromptTagsInlineLabel(prompt)} · {enabled ? "导入后开启" : "导入后关闭"}</span>
                                                </span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </div>

                            <div className="flex flex-col gap-2">
                                <div className="flex items-center gap-2">
                                    <span className="menu-label ts-12 w-[84px] shrink-0 whitespace-nowrap">插入位置</span>
                                    <select className="ui-select min-w-0 flex-1" value={stitchInsertAfter} onChange={(event) => setStitchInsertAfter(event.target.value)}>
                                        <option value="__start__">放在当前预设最前面</option>
                                        {targetPrompts.map((prompt) => <option key={prompt.identifier} value={prompt.identifier}>放在“{prompt.name || prompt.identifier}”后面</option>)}
                                        <option value="__end__">放在当前预设最后面</option>
                                    </select>
                                </div>
                                <span className="menu-desc !mt-0">导入条目会保持它们在来源预设中的原有顺序。</span>
                            </div>

                            <div className="flex items-center gap-2">
                                <div ref={stitchGroupPickerRef} className="relative shrink-0">
                                    <button
                                        type="button"
                                        className="ui-btn ui-btn-outline whitespace-nowrap"
                                        onClick={() => setStitchGroupPickerOpen((open) => !open)}
                                        aria-expanded={stitchGroupPickerOpen}
                                        aria-haspopup="listbox"
                                    >
                                        <span>选择分组</span>
                                        {stitchTargetGroupId && (
                                            <span className="max-w-[96px] truncate font-normal opacity-60">· {stitchGroupLabel}</span>
                                        )}
                                        <ChevronDown size={14} className={`shrink-0 transition-transform ${stitchGroupPickerOpen ? "rotate-180" : ""}`} />
                                    </button>
                                    {stitchGroupPickerOpen && (
                                        <div
                                            role="listbox"
                                            aria-label="选择分组"
                                            className="absolute bottom-full left-0 z-30 mb-1 flex w-max max-w-[240px] flex-col rounded-xl border border-black/10 bg-white p-1 shadow-lg"
                                        >
                                            <button
                                                type="button"
                                                role="option"
                                                aria-selected={stitchTargetGroupId === ""}
                                                className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs ${stitchTargetGroupId === "" ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                                onClick={() => { setStitchTargetGroupId(""); setStitchGroupPickerOpen(false); }}
                                            >
                                                <span>不分组（默认）</span>
                                                {stitchTargetGroupId === "" && <Check size={14} className="ml-auto shrink-0" />}
                                            </button>
                                            {(target.promptGroups ?? []).map((group) => (
                                                <button
                                                    key={group.id}
                                                    type="button"
                                                    role="option"
                                                    aria-selected={stitchTargetGroupId === group.id}
                                                    className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs ${stitchTargetGroupId === group.id ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                                    onClick={() => { setStitchTargetGroupId(group.id); setStitchGroupPickerOpen(false); }}
                                                >
                                                    <span>{group.name}</span>
                                                    {stitchTargetGroupId === group.id && <Check size={14} className="ml-auto shrink-0" />}
                                                </button>
                                            ))}
                                            <button
                                                type="button"
                                                role="option"
                                                aria-selected={stitchTargetGroupId === "__new__"}
                                                className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs ${stitchTargetGroupId === "__new__" ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                                onClick={() => { setStitchTargetGroupId("__new__"); setStitchGroupPickerOpen(false); }}
                                            >
                                                <span>＋ 新建分组…</span>
                                                {stitchTargetGroupId === "__new__" && <Check size={14} className="ml-auto shrink-0" />}
                                            </button>
                                        </div>
                                    )}
                                </div>
                                <button type="button" className="ui-btn ui-btn-primary shrink-0 whitespace-nowrap" onClick={importStitchedPrompts} disabled={!source || stitchSelectedIds.size === 0}>
                                    <Plus size={15} /> 加入条目
                                </button>
                            </div>
                            {stitchTargetGroupId === "__new__" && (
                                <input
                                    className="ui-input"
                                    value={stitchNewGroupName}
                                    onChange={(event) => setStitchNewGroupName(event.target.value)}
                                    placeholder={`新分组名称（默认：分组 ${(target.promptGroups?.length ?? 0) + 1}）`}
                                    aria-label="新分组名称"
                                />
                            )}
                        </div>
                    </BottomSheet>
                );
            })()}

            {expandTarget && editingId && (() => {
                const preset = presets.find(p => p.id === editingId);
                const promptIdx = preset?.prompts.findIndex(p => p.identifier === expandTarget.identifier) ?? -1;
                const prompt = promptIdx >= 0 ? preset?.prompts[promptIdx] : undefined;
                if (!preset || !prompt || promptIdx < 0) return null;
                return (
                    <TextExpandModal
                        title={prompt.name || "编辑提示词"}
                        value={prompt.content}
                        onChange={(v) => {
                            const newPrompts = [...preset.prompts];
                            newPrompts[promptIdx] = { ...prompt, content: v };
                            updatePreset(preset.id, { prompts: newPrompts });
                        }}
                        placeholder="在此输入提示词内容..."
                        onClose={() => setExpandTarget(null)}
                    />
                );
            })()}

            {scopePickerPromptId && editingId && (() => {
                const preset = presets.find(p => p.id === editingId);
                const prompt = preset?.prompts.find(p => p.identifier === scopePickerPromptId);
                if (!preset || !prompt) return null;
                const selectedSets = getPromptScopeTagSets(prompt);
                const pickerGroups = tagGroups.filter(group => group.id !== "universal" && group.minors.some(minor => minor.tags.length > 0));
                const allMinorSets: string[][] = [];
                for (const group of pickerGroups) {
                    for (const minor of group.minors) {
                        if (minor.tags.length === 0) continue;
                        if (!allMinorSets.some(set => areTagsEqual(set, minor.tags))) allMinorSets.push(minor.tags);
                    }
                }
                const isExplicitNone = isPromptScopeExplicitNone(prompt);
                const isUniversal = selectedSets.length === 0 && !isExplicitNone;
                const hasSet = (set: string[]) => selectedSets.some(item => areTagsEqual(item, set));
                const groupIndividualSets = (group: typeof pickerGroups[number]) => group.minors
                    .filter(minor => !areTagsEqual(minor.tags, group.tags))
                    .map(minor => minor.tags);
                const groupFullySelected = (group: typeof pickerGroups[number]) => {
                    if (isUniversal) return true;
                    if (hasSet(group.tags)) return true;
                    const individual = groupIndividualSets(group);
                    return individual.length > 0 && individual.every(set => hasSet(set));
                };
                const allSelected = isUniversal || (!isExplicitNone && pickerGroups.every(group => groupFullySelected(group)));
                const isKnownSet = (set: string[]) => pickerGroups.some(group => (
                    areTagsEqual(group.tags, set) || group.minors.some(minor => areTagsEqual(minor.tags, set))
                ));
                const customSets = isUniversal ? [] : selectedSets.filter(set => !isKnownSet(set));
                const writeSets = (sets: string[][]) => {
                    const next: string[][] = [];
                    for (const set of sets) {
                        if (set.length === 0) continue;
                        if (!next.some(item => areTagsEqual(item, set))) next.push(set);
                    }
                    updatePrompt(preset, prompt.identifier, current => ({
                        ...current,
                        tags: next[0],
                        scopeTags: next.length > 0 ? next : undefined,
                    }));
                };
                const effectiveSets = () => isUniversal ? allMinorSets : selectedSets;
                const toggleGroup = (group: typeof pickerGroups[number]) => {
                    const currentSets = effectiveSets();
                    if (groupFullySelected(group)) {
                        // 已全选 → 取消该分类全部
                        writeSets(currentSets.filter(set => !group.minors.some(minor => areTagsEqual(minor.tags, set))));
                        return;
                    }
                    // 未全选 → 选中该分类的全部子范围
                    const individual = groupIndividualSets(group);
                    const next = currentSets.filter(set => !group.minors.some(minor => areTagsEqual(minor.tags, set)));
                    if (individual.length > 0) next.push(...individual);
                    else next.push(group.tags);
                    writeSets(next);
                };
                const toggleMinor = (group: typeof pickerGroups[number], minor: typeof pickerGroups[number]["minors"][number]) => {
                    const currentSets = effectiveSets();
                    const hasGroupTag = currentSets.some(set => areTagsEqual(set, group.tags));
                    let next: string[][];
                    if (hasGroupTag) {
                        // 分类「通用」代表全选；取消其中一项时展开为组内其它项
                        next = currentSets.filter(set => !areTagsEqual(set, group.tags) && !areTagsEqual(set, minor.tags));
                        for (const item of group.minors) {
                            if (areTagsEqual(item.tags, group.tags) || areTagsEqual(item.tags, minor.tags)) continue;
                            next.push(item.tags);
                        }
                    } else if (currentSets.some(set => areTagsEqual(set, minor.tags))) {
                        next = currentSets.filter(set => !areTagsEqual(set, minor.tags));
                    } else {
                        next = [...currentSets, minor.tags];
                    }
                    writeSets(next);
                };
                return (
                    <BottomSheet
                        title="适用范围"
                        onClose={() => setScopePickerPromptId(null)}
                        onDone={() => setScopePickerPromptId(null)}
                    >
                        <div className="flex flex-col gap-4">
                            <p className="menu-desc ts-11">可多选；分类的「通用」会选中该分类全部范围，最上方的「通用」点一下全选、再点一下全部取消。</p>
                            <button
                                type="button"
                                onClick={() => {
                                    updatePrompt(preset, prompt.identifier, current => ({
                                        ...current,
                                        tags: undefined,
                                        scopeTags: allSelected ? [] : undefined,
                                    }));
                                }}
                                className={`flex items-center justify-between rounded-xl border px-4 py-3 text-left transition-all active:scale-[0.98] ${allSelected ? "border-[var(--c-icon-active)] bg-[var(--c-icon-active)]/5" : "border-black/10 bg-white"}`}
                            >
                                <span className="text-xs font-bold text-gray-800">通用（全部范围）</span>
                                {allSelected && <Check size={16} className="text-[var(--c-icon-active)]" />}
                            </button>
                            {customSets.length > 0 && (
                                <div className="flex flex-col gap-2">
                                    <div className="menu-label ts-12">自定义</div>
                                    {customSets.map(set => (
                                        <div key={set.join("|")} className="flex items-center justify-between rounded-lg border border-black/10 bg-white px-3 py-2">
                                            <span className="ts-12 text-gray-700 truncate">{getTagsLabel(set, tagProfiles)}</span>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (isUniversal) return;
                                                    writeSets(selectedSets.filter(item => !areTagsEqual(item, set)));
                                                }}
                                                className="ts-11 shrink-0 text-[var(--c-icon-active)]"
                                            >
                                                移除
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                            <div className="flex flex-col gap-3">
                                {pickerGroups.map(group => (
                                    <div key={group.id} className="flex flex-col gap-2">
                                        <div className="menu-label ts-12">{group.label}</div>
                                        <div className="grid grid-cols-2 gap-2">
                                            {group.minors.map(minor => {
                                                const isCommon = areTagsEqual(minor.tags, group.tags);
                                                const active = isCommon
                                                    ? groupFullySelected(group)
                                                    : (isUniversal || groupFullySelected(group) || hasSet(minor.tags));
                                                return (
                                                    <button
                                                        key={minor.id}
                                                        type="button"
                                                        onClick={() => {
                                                            if (isCommon) {
                                                                toggleGroup(group);
                                                            } else {
                                                                toggleMinor(group, minor);
                                                            }
                                                        }}
                                                        className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-xs transition-all active:scale-[0.98] ${active ? "border-[var(--c-icon-active)] bg-[var(--c-icon-active)]/5 text-gray-900" : "border-black/10 bg-white text-gray-700"}`}
                                                    >
                                                        <span className="truncate">{minor.label}</span>
                                                        {active && <Check size={14} className="shrink-0 text-[var(--c-icon-active)]" />}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </BottomSheet>
                );
            })()}

            {viewMode === "detail" && (
                <div
                    className={`fixed z-40 flex flex-col gap-2 transition-opacity duration-200 ${jumpButtonsVisible ? "opacity-100" : "pointer-events-none opacity-0"}`}
                    style={{ right: jumpButtonsPos.right, bottom: jumpButtonsPos.bottom }}
                >
                    <button
                        type="button"
                        aria-label="回到顶部"
                        onClick={() => scrollPageToEdge("top")}
                        className="flex h-9 w-9 items-center justify-center rounded-full border border-black/10 bg-white/90 text-gray-700 shadow-md backdrop-blur transition-transform active:scale-95"
                    >
                        <ArrowUp size={16} strokeWidth={2.2} />
                    </button>
                    <button
                        type="button"
                        aria-label="回到底部"
                        onClick={() => scrollPageToEdge("bottom")}
                        className="flex h-9 w-9 items-center justify-center rounded-full border border-black/10 bg-white/90 text-gray-700 shadow-md backdrop-blur transition-transform active:scale-95"
                    >
                        <ArrowDown size={16} strokeWidth={2.2} />
                    </button>
                </div>
            )}

        </div>
    );
}
