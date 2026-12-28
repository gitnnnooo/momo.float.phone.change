"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Plus, X } from "lucide-react";
import type { PresetConfig, PresetPromptGroup, Prompt } from "@/lib/settings-types";
import { isCompositePreset, type CompositeSegment } from "@/lib/composite-preset";

/** 「加入分组」下拉里代表新建分组的选项值 */
const NEW_GROUP_OPTION = "__new__";

/** 按 prompt_order 展开条目，保证与预设管理器里看到的顺序一致 */
function getOrderedPrompts(preset: PresetConfig): Prompt[] {
    const result: Prompt[] = [];
    const seen = new Set<string>();
    const push = (prompt?: Prompt) => {
        if (!prompt || seen.has(prompt.identifier)) return;
        seen.add(prompt.identifier);
        result.push(prompt);
    };
    preset.prompt_order?.forEach((entry) => push(preset.prompts.find((prompt) => prompt.identifier === entry.identifier)));
    preset.prompts?.forEach(push);
    return result;
}

type ComposerRow =
    | { type: "item"; prompt: Prompt }
    | { type: "group"; groupId: string; name: string; prompts: Prompt[] };

type PresetComposerProps = {
    presets: PresetConfig[];
    /** 编辑已有缝合预设时传入当前定义 */
    initial?: {
        name: string;
        segments: CompositeSegment[];
        parameterPresetId: string;
        promptGroups?: PresetPromptGroup[];
        promptGroupMap?: Record<string, string>;
    };
    onClose: () => void;
    /** 拼接内容变化时自动保存（加入条目后立即生成/更新）；分组信息随缝合预设自身保存 */
    onAutoSave?: (
        name: string,
        segments: CompositeSegment[],
        parameterPresetId: string,
        promptGroups: PresetPromptGroup[],
        promptGroupMap: Record<string, string>,
    ) => void;
};

export function PresetComposer({ presets, initial, onClose, onAutoSave }: PresetComposerProps) {
    // 缝合预设不能再作为源，避免嵌套引用难以理解
    const candidates = useMemo(() => presets.filter((preset) => !isCompositePreset(preset)), [presets]);
    const [name, setName] = useState(initial?.name ?? "缝合预设");
    const [segments, setSegments] = useState<CompositeSegment[]>(initial?.segments ?? []);
    const [paramPresetId, setParamPresetId] = useState(initial?.parameterPresetId ?? candidates[0]?.id ?? "");
    const [paramPickerOpen, setParamPickerOpen] = useState(false);
    const paramPickerRef = useRef<HTMLDivElement | null>(null);
    // 单选的当前源预设 + 本次勾选的条目
    const [selectedPresetId, setSelectedPresetId] = useState(candidates[0]?.id ?? "");
    const [sourcePickerOpen, setSourcePickerOpen] = useState(false);
    const sourcePickerRef = useRef<HTMLDivElement | null>(null);
    const [draft, setDraft] = useState<Set<string>>(new Set());
    // 源预设自带的分组：默认全部折叠
    const [expandedSourceGroups, setExpandedSourceGroups] = useState<Set<string>>(new Set());
    // 新条目插入到哪个已拼接条目之后："end" 表示最后面
    const [insertAfter, setInsertAfter] = useState("end");
    const [placementOpen, setPlacementOpen] = useState(false);
    const placementRef = useRef<HTMLDivElement | null>(null);
    // 缝合预设自身的分组：加入条目时可直接放进已有分组，或新建分组放进去
    const [promptGroups, setPromptGroups] = useState<PresetPromptGroup[]>(initial?.promptGroups ?? []);
    const [promptGroupMap, setPromptGroupMap] = useState<Record<string, string>>(initial?.promptGroupMap ?? {});
    const [targetGroupId, setTargetGroupId] = useState("");
    const [newGroupName, setNewGroupName] = useState("");
    const [groupPickerOpen, setGroupPickerOpen] = useState(false);
    const groupPickerRef = useRef<HTMLDivElement | null>(null);
    /** 当前选中的分组显示文案（未选/已有分组/新建分组） */
    const selectedGroupLabel = targetGroupId === NEW_GROUP_OPTION
        ? "＋ 新建分组…"
        : targetGroupId
            ? (promptGroups.find((group) => group.id === targetGroupId)?.name ?? "不分组（默认）")
            : "不分组（默认）";

    // 分组悬浮框：点击外部区域或按 ESC 关闭
    useEffect(() => {
        if (!groupPickerOpen) return;
        const handlePointerDown = (event: PointerEvent) => {
            if (!groupPickerRef.current?.contains(event.target as Node)) setGroupPickerOpen(false);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setGroupPickerOpen(false);
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("pointerdown", handlePointerDown, true);
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [groupPickerOpen]);

    // 放置位置悬浮框：点击外部区域或按 ESC 关闭
    useEffect(() => {
        if (!placementOpen) return;
        const handlePointerDown = (event: PointerEvent) => {
            if (!placementRef.current?.contains(event.target as Node)) setPlacementOpen(false);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") setPlacementOpen(false);
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("pointerdown", handlePointerDown, true);
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [placementOpen]);

    // 生成参数来源 / 选择源预设悬浮框：点击外部区域或按 ESC 关闭
    useEffect(() => {
        if (!paramPickerOpen && !sourcePickerOpen) return;
        const handlePointerDown = (event: PointerEvent) => {
            const target = event.target as Node;
            if (paramPickerOpen && !paramPickerRef.current?.contains(target)) setParamPickerOpen(false);
            if (sourcePickerOpen && !sourcePickerRef.current?.contains(target)) setSourcePickerOpen(false);
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                setParamPickerOpen(false);
                setSourcePickerOpen(false);
            }
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        document.addEventListener("keydown", handleKeyDown);
        return () => {
            document.removeEventListener("pointerdown", handlePointerDown, true);
            document.removeEventListener("keydown", handleKeyDown);
        };
    }, [paramPickerOpen, sourcePickerOpen]);

    // 当前缝合内容的扁平列表，供「放置位置」下拉选择
    const placedEntries = segments.flatMap((segment, segmentIndex) => {
        const source = presets.find((preset) => preset.id === segment.presetId);
        return segment.identifiers.map((identifier, identifierIndex) => ({
            segmentIndex,
            identifierIndex,
            identifier,
            presetName: source?.name ?? "已删除的预设",
            promptName: source?.prompts.find((prompt) => prompt.identifier === identifier)?.name || identifier,
        }));
    });

    const selectedPreset = candidates.find((preset) => preset.id === selectedPresetId);
    const selectedPrompts = selectedPreset ? getOrderedPrompts(selectedPreset) : [];
    // 该预设中已经拼进缝合预设的条目：再次打开时置灰、不可重复选择
    const alreadyAdded = new Set(
        segments.filter((segment) => segment.presetId === selectedPresetId).flatMap((segment) => segment.identifiers),
    );

    // 源预设分组：连续且同组的条目收在一个组标题下；没有分组的预设按普通条目展示
    const sourceRows: ComposerRow[] = (() => {
        const groups = selectedPreset?.promptGroups;
        const mapping = selectedPreset?.promptGroupMap;
        if (!groups?.length || !mapping) return selectedPrompts.map((prompt) => ({ type: "item", prompt }));
        const groupById = new Map(groups.map((group) => [group.id, group]));
        const rows: ComposerRow[] = [];
        let runId: string | null = null;
        let runPrompts: Prompt[] = [];
        const flush = () => {
            if (!runId || runPrompts.length === 0) return;
            const group = groupById.get(runId);
            if (group) rows.push({ type: "group", groupId: runId, name: group.name, prompts: runPrompts });
            else runPrompts.forEach((prompt) => rows.push({ type: "item", prompt }));
            runId = null;
            runPrompts = [];
        };
        for (const prompt of selectedPrompts) {
            const groupId = mapping[prompt.identifier];
            if (!groupId || !groupById.has(groupId)) {
                flush();
                rows.push({ type: "item", prompt });
                continue;
            }
            if (groupId !== runId) {
                flush();
                runId = groupId;
            }
            runPrompts.push(prompt);
        }
        flush();
        return rows;
    })();

    /** 一键把组内所有未加入的条目选进本次待加入列表 */
    const selectGroupDraft = (prompts: Prompt[]) => {
        setDraft((prev) => {
            const next = new Set(prev);
            prompts.forEach((prompt) => {
                if (!alreadyAdded.has(prompt.identifier)) next.add(prompt.identifier);
            });
            return next;
        });
    };

    /** 清空该组在本次待加入列表中的勾选 */
    const clearGroupDraft = (prompts: Prompt[]) => {
        setDraft((prev) => {
            const next = new Set(prev);
            prompts.forEach((prompt) => next.delete(prompt.identifier));
            return next;
        });
    };

    const toggleSourceGroup = (groupId: string) => {
        setExpandedSourceGroups((prev) => {
            const next = new Set(prev);
            if (next.has(groupId)) next.delete(groupId);
            else next.add(groupId);
            return next;
        });
    };

    const renderPromptOption = (prompt: Prompt) => {
        const added = alreadyAdded.has(prompt.identifier);
        return (
            <label
                key={prompt.identifier}
                className={`flex items-start gap-2 rounded-lg px-2 py-1.5 ${added ? "cursor-not-allowed opacity-40" : "cursor-pointer hover:bg-black/[0.03]"}`}
                title={added ? "已加入缝合预设" : undefined}
            >
                <input
                    className="mt-0.5 accent-black"
                    type="checkbox"
                    checked={added || draft.has(prompt.identifier)}
                    disabled={added}
                    onChange={() => toggleDraft(prompt.identifier)}
                />
                <span className={`min-w-0 flex-1 truncate text-xs ${added ? "text-gray-500" : "text-gray-800"}`}>{prompt.name || prompt.identifier}</span>
            </label>
        );
    };

    const changeSelectedPreset = (presetId: string) => {
        setSelectedPresetId(presetId);
        setDraft(new Set());
        setExpandedSourceGroups(new Set());
    };

    /** 勾选/取消单条目：draft 始终保持源顺序 */
    const toggleDraft = (identifier: string) => {
        if (alreadyAdded.has(identifier)) return;
        setDraft((prev) => {
            const next = new Set(prev);
            if (next.has(identifier)) next.delete(identifier);
            else next.add(identifier);
            return next;
        });
    };

    const setDraftAll = (all: boolean) => {
        setDraft(all
            ? new Set(selectedPrompts.map((prompt) => prompt.identifier).filter((identifier) => !alreadyAdded.has(identifier)))
            : new Set());
    };

    /** 把本次勾选的条目追加为新的一段；选了放置位置时插到该条目后面，否则放最后。加入后立即保存并关闭窗口 */
    const addDraftToSegments = () => {
        if (!selectedPreset || draft.size === 0) return;
        const ordered = selectedPrompts.map((prompt) => prompt.identifier).filter((identifier) => draft.has(identifier));
        const newSegment: CompositeSegment = { presetId: selectedPreset.id, identifiers: ordered };

        // 分组：不分组保持原样；选已有分组则把新条目归入该组；选新建则建组后再归入
        let nextGroups = promptGroups;
        let nextGroupMap = promptGroupMap;
        if (targetGroupId === NEW_GROUP_OPTION) {
            const finalGroupName = newGroupName.trim() || `分组 ${promptGroups.length + 1}`;
            const groupId = `prompt-group-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            nextGroups = [...promptGroups, { id: groupId, name: finalGroupName }];
            nextGroupMap = { ...promptGroupMap };
            ordered.forEach((identifier) => { nextGroupMap[identifier] = groupId; });
            setPromptGroups(nextGroups);
            setPromptGroupMap(nextGroupMap);
        } else if (targetGroupId) {
            nextGroupMap = { ...promptGroupMap };
            ordered.forEach((identifier) => { nextGroupMap[identifier] = targetGroupId; });
            setPromptGroupMap(nextGroupMap);
        }

        const anchor = insertAfter === "end" ? null : placedEntries[Number(insertAfter)];
        const source = anchor ? segments[anchor.segmentIndex] : undefined;
        let nextSegments: CompositeSegment[];
        if (!anchor || !source) {
            nextSegments = [...segments, newSegment];
        } else {
            // 在锚点条目处把原段拆成前后两段，新段插在中间，保证条目顺序
            const cut = anchor.identifierIndex + 1;
            const headIdentifiers = source.identifiers.slice(0, cut);
            const tailIdentifiers = source.identifiers.slice(cut);
            const replacement: CompositeSegment[] = [
                {
                    presetId: source.presetId,
                    identifiers: headIdentifiers,
                    disabledIdentifiers: source.disabledIdentifiers?.filter((identifier) => headIdentifiers.includes(identifier)),
                },
                newSegment,
            ];
            if (tailIdentifiers.length > 0) {
                replacement.push({
                    presetId: source.presetId,
                    identifiers: tailIdentifiers,
                    disabledIdentifiers: source.disabledIdentifiers?.filter((identifier) => tailIdentifiers.includes(identifier)),
                });
            }
            nextSegments = [...segments];
            nextSegments.splice(anchor.segmentIndex, 1, ...replacement);
        }
        setSegments(nextSegments);
        // 窗口会立即关闭，直接同步保存，避免依赖 segments 变化后的 effect
        onAutoSave?.(name.trim() || "缝合预设", nextSegments, resolvedParamPresetId, nextGroups, nextGroupMap);
        setDraft(new Set());
        setInsertAfter("end");
        setPlacementOpen(false);
        setTargetGroupId("");
        setNewGroupName("");
        onClose();
    };

    // 拼接内容变化即自动保存：加入条目后直接生成/更新缝合预设
    const resolvedParamPresetId = paramPresetId || segments[0]?.presetId || "";
    useEffect(() => {
        if (segments.length === 0) return;
        onAutoSave?.(name.trim() || "缝合预设", segments, resolvedParamPresetId, promptGroups, promptGroupMap);
        // 名称输入时不逐字保存，名称在失焦时单独触发
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [segments]);

    return (
        <div className="modal-overlay" data-ui="modal" onClick={onClose}>
            <div
                className="modal-dialog"
                data-ui="modal-dialog"
                style={{ width: "min(92%, 400px)", maxWidth: 400, maxHeight: "82vh", padding: 0, display: "flex", flexDirection: "column" }}
                onClick={(event) => event.stopPropagation()}
            >
                <div
                    className="modal-header"
                    data-ui="modal-header"
                    style={{ flexDirection: "row", justifyContent: "space-between", padding: "14px 16px", borderBottom: "0.5px solid var(--c-panel-border)" }}
                >
                    <button type="button" className="modal-header-btn modal-header-btn-muted" onClick={onClose} aria-label="关闭">
                        <X size={18} />
                    </button>
                    <h3 className="modal-title">{initial ? "编辑缝合预设" : "缝合预设"}</h3>
                    <span style={{ width: 28 }} />
                </div>
                <div
                    className="modal-body"
                    data-ui="modal-body"
                    style={{ display: "flex", flexDirection: "column", gap: 16, padding: "16px", textAlign: "left" }}
                >
                <label className="flex items-center gap-2">
                    <span className="menu-label ts-12 w-[84px] shrink-0 whitespace-nowrap">预设名称</span>
                    <input
                        className="ui-input min-w-0 flex-1"
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                        onBlur={() => {
                            if (segments.length === 0) return;
                            onAutoSave?.(name.trim() || "缝合预设", segments, resolvedParamPresetId, promptGroups, promptGroupMap);
                        }}
                        placeholder="缝合预设名称..."
                    />
                </label>

                <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                        <span className="menu-label ts-12 w-[84px] shrink-0 whitespace-nowrap">生成参数来源</span>
                        <div ref={paramPickerRef} className="relative min-w-0 flex-1">
                            <button
                                type="button"
                                className="ui-input flex w-full items-center gap-2 text-left"
                                onClick={() => setParamPickerOpen((open) => !open)}
                                aria-expanded={paramPickerOpen}
                            >
                                <span className="min-w-0 flex-1 truncate">
                                    {candidates.find((preset) => preset.id === paramPresetId)?.name ?? "跟随第一个条目"}
                                </span>
                                <ChevronDown size={14} className={`shrink-0 text-gray-400 transition-transform ${paramPickerOpen ? "rotate-180" : ""}`} />
                            </button>
                            {paramPickerOpen && (
                                <div className="absolute left-0 right-0 top-full z-30 mt-1 flex max-h-56 flex-col overflow-y-auto rounded-xl border border-black/10 bg-white p-1 shadow-lg">
                                    {candidates.map((preset) => (
                                        <button
                                            key={preset.id}
                                            type="button"
                                            className={`flex items-center whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs ${paramPresetId === preset.id ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                            onClick={() => { setParamPresetId(preset.id); setParamPickerOpen(false); }}
                                        >
                                            <span className="min-w-0 flex-1 truncate">{preset.name}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                    <span className="menu-desc !mt-0">温度、上下文长度等参数跟随该预设。</span>
                </div>

                {/* ── 放置位置：新条目插到指定条目后面，默认放最后 ── */}
                <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                        <span className="menu-label ts-12 w-[84px] shrink-0 whitespace-nowrap">放置位置</span>
                        <div ref={placementRef} className="relative min-w-0 flex-1">
                            <button
                                type="button"
                                className="ui-input flex w-full items-center gap-2 text-left"
                                onClick={() => setPlacementOpen((open) => !open)}
                                disabled={placedEntries.length === 0}
                                aria-expanded={placementOpen}
                            >
                                <span className="min-w-0 flex-1 truncate">
                                    {insertAfter !== "end" && placedEntries[Number(insertAfter)]
                                        ? `${Number(insertAfter) + 1}. ${placedEntries[Number(insertAfter)].promptName}`
                                        : "最后面（默认）"}
                                </span>
                                <ChevronDown size={14} className={`shrink-0 text-gray-400 transition-transform ${placementOpen ? "rotate-180" : ""}`} />
                            </button>
                            {placementOpen && placedEntries.length > 0 && (
                                <div className="absolute left-0 right-0 top-full z-30 mt-1 flex max-h-56 flex-col overflow-y-auto rounded-xl border border-black/10 bg-white p-1 shadow-lg">
                                    <button
                                        type="button"
                                        className={`flex items-center whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs ${insertAfter === "end" ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                        onClick={() => { setInsertAfter("end"); setPlacementOpen(false); }}
                                    >
                                        最后面（默认）
                                    </button>
                                    {placedEntries.map((entry, index) => (
                                        <button
                                            key={`${entry.segmentIndex}-${entry.identifier}-${index}`}
                                            type="button"
                                            className={`flex items-center gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs ${insertAfter === String(index) ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                            onClick={() => { setInsertAfter(String(index)); setPlacementOpen(false); }}
                                        >
                                            <span className="min-w-0 flex-1 truncate whitespace-nowrap">{index + 1}. {entry.promptName}</span>
                                            <span className="shrink-0 whitespace-nowrap text-[11px] font-normal text-gray-400">{entry.presetName}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {/* ── 第一步：单选一个预设，勾选要的条目，加入拼接列表 ── */}
                <div className="flex items-center gap-2">
                    <span className="menu-label ts-12 w-[84px] shrink-0 whitespace-nowrap">选择源预设</span>
                    <div ref={sourcePickerRef} className="relative min-w-0 flex-1">
                        <button
                            type="button"
                            className="ui-input flex w-full items-center gap-2 text-left"
                            onClick={() => setSourcePickerOpen((open) => !open)}
                            aria-expanded={sourcePickerOpen}
                        >
                            <span className="min-w-0 flex-1 truncate">
                                {selectedPreset ? `${selectedPreset.name}（${selectedPreset.prompts.length} 条）` : "未选择"}
                            </span>
                            <ChevronDown size={14} className={`shrink-0 text-gray-400 transition-transform ${sourcePickerOpen ? "rotate-180" : ""}`} />
                        </button>
                        {sourcePickerOpen && (
                            <div className="absolute left-0 right-0 top-full z-30 mt-1 flex max-h-56 flex-col overflow-y-auto rounded-xl border border-black/10 bg-white p-1 shadow-lg">
                                {candidates.map((preset) => (
                                    <button
                                        key={preset.id}
                                        type="button"
                                        className={`flex items-center whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs ${selectedPresetId === preset.id ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                        onClick={() => { changeSelectedPreset(preset.id); setSourcePickerOpen(false); }}
                                    >
                                        <span className="min-w-0 flex-1 truncate">{preset.name}（{preset.prompts.length} 条）</span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                </div>

                {selectedPreset && (
                    <div className="flex flex-col gap-2 rounded-xl border border-black/10 bg-white p-2">
                        <div className="flex items-center gap-3 text-[11px] font-bold text-gray-600">
                            <span className="min-w-0 flex-1 truncate">{selectedPreset.name} 的条目 · 已选 {draft.size}/{selectedPrompts.length}</span>
                            <button type="button" onClick={() => setDraftAll(true)}>全选</button>
                            <button type="button" className="text-gray-400" onClick={() => setDraftAll(false)}>清空</button>
                        </div>
                        <div className="flex max-h-56 flex-col overflow-y-auto">
                            {sourceRows.map((row, rowIndex) => {
                                if (row.type === "item") return renderPromptOption(row.prompt);
                                const expanded = expandedSourceGroups.has(row.groupId);
                                return (
                                    <div key={`group-${row.groupId}-${rowIndex}`} className="flex flex-col">
                                        <div className="flex items-center gap-2 rounded-lg bg-black/[0.04] px-2 py-1.5">
                                            <button
                                                type="button"
                                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                                onClick={() => toggleSourceGroup(row.groupId)}
                                            >
                                                <ChevronDown size={13} className={`shrink-0 text-gray-500 transition-transform ${expanded ? "" : "-rotate-90"}`} />
                                                <span className="min-w-0 flex-1 truncate text-[11px] font-bold text-gray-700">{row.name}</span>
                                                <span className="shrink-0 text-[11px] font-normal text-gray-400">{row.prompts.length} 条</span>
                                            </button>
                                            <button
                                                type="button"
                                                className="shrink-0 text-[11px] font-bold text-gray-600 active:opacity-60"
                                                onClick={() => selectGroupDraft(row.prompts)}
                                            >
                                                全选
                                            </button>
                                            <button
                                                type="button"
                                                className="shrink-0 text-[11px] text-gray-400 active:opacity-60"
                                                onClick={() => clearGroupDraft(row.prompts)}
                                            >
                                                清空
                                            </button>
                                        </div>
                                        {expanded && <div className="flex flex-col pl-2">{row.prompts.map(renderPromptOption)}</div>}
                                    </div>
                                );
                            })}
                        </div>
                        {/* 选择分组（触发器默认只显示文字，点击后在下方弹出按内容自适应宽度的悬浮框）+ 加入按钮同一行 */}
                        <div className="flex items-center gap-2">
                            <div ref={groupPickerRef} className="relative min-w-0 shrink-0">
                                <button
                                    type="button"
                                    className="ui-btn ui-btn-outline max-w-full shrink-0 whitespace-nowrap"
                                    onClick={() => setGroupPickerOpen((open) => !open)}
                                    aria-expanded={groupPickerOpen}
                                    aria-haspopup="listbox"
                                >
                                    <span className="min-w-0 truncate">选择分组</span>
                                    {targetGroupId && (
                                        <span className="min-w-0 truncate font-normal opacity-60">· {selectedGroupLabel}</span>
                                    )}
                                    <ChevronDown size={14} className={`shrink-0 transition-transform ${groupPickerOpen ? "rotate-180" : ""}`} />
                                </button>
                                {groupPickerOpen && (
                                    <div
                                        role="listbox"
                                        aria-label="选择分组"
                                        className="absolute bottom-full left-0 z-30 mb-1 flex w-max max-w-[240px] flex-col rounded-xl border border-black/10 bg-white p-1 shadow-lg"
                                    >
                                        <button
                                            type="button"
                                            role="option"
                                            aria-selected={targetGroupId === ""}
                                            className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs ${targetGroupId === "" ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                            onClick={() => { setTargetGroupId(""); setGroupPickerOpen(false); }}
                                        >
                                            <span>不分组（默认）</span>
                                            {targetGroupId === "" && <Check size={14} className="ml-auto shrink-0" />}
                                        </button>
                                        {promptGroups.map((group) => (
                                            <button
                                                key={group.id}
                                                type="button"
                                                role="option"
                                                aria-selected={targetGroupId === group.id}
                                                className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs ${targetGroupId === group.id ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                                onClick={() => { setTargetGroupId(group.id); setGroupPickerOpen(false); }}
                                            >
                                                <span>{group.name}</span>
                                                {targetGroupId === group.id && <Check size={14} className="ml-auto shrink-0" />}
                                            </button>
                                        ))}
                                        <button
                                            type="button"
                                            role="option"
                                            aria-selected={targetGroupId === NEW_GROUP_OPTION}
                                            className={`flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-xs ${targetGroupId === NEW_GROUP_OPTION ? "bg-black/[0.04] font-bold text-gray-900" : "text-gray-700"}`}
                                            onClick={() => { setTargetGroupId(NEW_GROUP_OPTION); setGroupPickerOpen(false); }}
                                        >
                                            <span>＋ 新建分组…</span>
                                            {targetGroupId === NEW_GROUP_OPTION && <Check size={14} className="ml-auto shrink-0" />}
                                        </button>
                                    </div>
                                )}
                            </div>
                            <button
                                type="button"
                                className="ui-btn ui-btn-primary shrink-0 whitespace-nowrap"
                                disabled={draft.size === 0}
                                onClick={addDraftToSegments}
                            >
                                <Plus size={15} /> 加入条目
                            </button>
                        </div>
                        {targetGroupId === NEW_GROUP_OPTION && (
                            <input
                                className="ui-input"
                                value={newGroupName}
                                onChange={(event) => setNewGroupName(event.target.value)}
                                placeholder={`新分组名称（默认：分组 ${promptGroups.length + 1}）`}
                                aria-label="新分组名称"
                            />
                        )}
                    </div>
                )}
                </div>
            </div>
        </div>
    );
}
