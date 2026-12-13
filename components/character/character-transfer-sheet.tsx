"use client";

// components/character/character-transfer-sheet.tsx
// 角色批量导入导出：可选范围（全部 / 某个世界）、是否带关系、导入到哪个世界。

import { useMemo, useState } from "react";
import {
    buildCharacterBundle,
    countBundleRelations,
    downloadCharacterBundle,
    importCharacterBundle,
    parseCharacterBundle,
    type CharacterBundle,
} from "@/lib/character-bundle";
import type { CharacterWorldGroup } from "@/lib/character-world-storage";

const NEW_WORLD_VALUE = "__new__";

export function CharacterTransferSheet({
    groups,
    currentWorldId,
    initialBundle,
    onClose,
    onFinished,
}: {
    groups: CharacterWorldGroup[];
    currentWorldId: string;
    /** 已解析好的待导入包（从文件选择进入时传入） */
    initialBundle?: CharacterBundle | null;
    onClose: () => void;
    /** 导入或导出完成后通知外层刷新并提示；导入时带上目标世界 id */
    onFinished: (message: string, targetGroupId?: string) => void;
}) {
    const [tab, setTab] = useState<"export" | "import">(initialBundle ? "import" : "export");

    // ── 导出 ──
    const [exportScope, setExportScope] = useState<"all" | "world">(initialBundle ? "all" : "world");
    const [exportGroupId, setExportGroupId] = useState(currentWorldId);
    const [exportRelations, setExportRelations] = useState(true);
    const [exportBusy, setExportBusy] = useState(false);
    const [exportError, setExportError] = useState("");

    const exportGroup = groups.find(group => group.id === exportGroupId) ?? groups[0];
    const exportCount = exportScope === "all"
        ? groups.reduce((total, group) => total + group.memberIds.length, 0)
        : exportGroup?.memberIds.length ?? 0;
    const exportRelationCount = useMemo(() => {
        try {
            return countBundleRelations(exportScope === "all" ? null : exportGroupId);
        } catch {
            return 0;
        }
    }, [exportScope, exportGroupId]);

    // ── 导入 ──
    const [bundle, setBundle] = useState<CharacterBundle | null>(initialBundle ?? null);
    const [fileName, setFileName] = useState(initialBundle ? "已选择文件" : "");
    const [importRelations, setImportRelations] = useState(true);
    const [targetGroupId, setTargetGroupId] = useState(currentWorldId);
    const [newWorldName, setNewWorldName] = useState("");
    const [importBusy, setImportBusy] = useState(false);
    const [importError, setImportError] = useState("");

    const handlePickFile = async (file: File | undefined) => {
        if (!file) return;
        setImportError("");
        try {
            const text = await file.text();
            const parsed = parseCharacterBundle(text);
            if (!parsed) {
                setBundle(null);
                setFileName(file.name);
                setImportError("这个文件不是角色打包格式，请用「导出」生成的 JSON 文件。");
                return;
            }
            setBundle(parsed);
            setFileName(file.name);
            setImportRelations(parsed.relations.length > 0);
        } catch {
            setImportError("读取文件失败，请重试。");
        }
    };

    const handleExport = async () => {
        if (exportBusy || exportCount === 0) return;
        setExportBusy(true);
        setExportError("");
        try {
            const built = buildCharacterBundle({
                groupId: exportScope === "all" ? null : exportGroupId,
                includeRelations: exportRelations,
            });
            if (built.characters.length === 0) {
                setExportError("这个范围里没有角色可导出。");
                return;
            }
            const scopeName = exportScope === "all" ? "全部角色" : exportGroup?.name ?? "角色";
            await downloadCharacterBundle(built, scopeName);
            onFinished(`已导出 ${built.characters.length} 个角色${built.relations.length > 0 ? `、${built.relations.length} 条关系` : ""}`);
        } catch {
            setExportError("导出失败，请重试。");
        } finally {
            setExportBusy(false);
        }
    };

    const handleImport = () => {
        if (!bundle || importBusy) return;
        if (targetGroupId === NEW_WORLD_VALUE && !newWorldName.trim()) {
            setImportError("给新世界起个名字。");
            return;
        }
        setImportBusy(true);
        setImportError("");
        try {
            const result = importCharacterBundle(bundle, {
                includeRelations: importRelations,
                targetGroupId,
                newWorldName,
            });
            if (result.error) {
                setImportError(result.error);
                return;
            }
            onFinished(`已导入 ${result.created} 个角色到「${result.groupName}」${result.relations > 0 ? `，含 ${result.relations} 条关系` : ""}`, result.groupId);
        } catch {
            setImportError("导入失败，请重试。");
        } finally {
            setImportBusy(false);
        }
    };

    return (
        <div className="wt-modal" onClick={onClose}>
            <div className="wt-paper" onClick={event => event.stopPropagation()}>
                <div className="wt-paper-tape" aria-hidden />
                <div className="wt-paper-kicker">ARCHIVE TRANSFER</div>

                <div className="wt-transfer-tabs">
                    <button
                        type="button"
                        className={`wt-transfer-tab ${tab === "export" ? "is-active" : ""}`}
                        onClick={() => setTab("export")}
                    >
                        导出
                    </button>
                    <button
                        type="button"
                        className={`wt-transfer-tab ${tab === "import" ? "is-active" : ""}`}
                        onClick={() => setTab("import")}
                    >
                        导入
                    </button>
                </div>

                {tab === "export" ? (
                    <>
                        <label className="wt-paper-label">导出范围</label>
                        <div className="wt-transfer-tabs">
                            <button
                                type="button"
                                className={`wt-transfer-tab ${exportScope === "all" ? "is-active" : ""}`}
                                onClick={() => setExportScope("all")}
                            >
                                全部角色
                            </button>
                            <button
                                type="button"
                                className={`wt-transfer-tab ${exportScope === "world" ? "is-active" : ""}`}
                                onClick={() => setExportScope("world")}
                            >
                                指定世界
                            </button>
                        </div>
                        {exportScope === "world" && (
                            <select
                                className="wt-paper-input"
                                value={exportGroupId}
                                onChange={event => setExportGroupId(event.target.value)}
                            >
                                {groups.map(group => (
                                    <option key={group.id} value={group.id}>
                                        {group.name}（{group.memberIds.length}）
                                    </option>
                                ))}
                            </select>
                        )}
                        <p className="wt-paper-hint">
                            将导出 {exportCount} 个角色{exportScope === "world" && exportGroup ? `，来自「${exportGroup.name}」` : "，覆盖所有世界"}。
                        </p>

                        <label className="wt-check-row">
                            <input
                                type="checkbox"
                                checked={exportRelations && exportRelationCount > 0}
                                disabled={exportRelationCount === 0}
                                onChange={event => setExportRelations(event.target.checked)}
                            />
                            <span>同时导出角色关系（{exportRelationCount} 条）</span>
                        </label>
                        {exportRelationCount === 0 && (
                            <p className="wt-paper-hint">这个范围里还没有角色关系。与用户身份相连的关系不会导出。</p>
                        )}
                        {exportError && <p className="wt-transfer-error">{exportError}</p>}

                        <div className="wt-paper-actions">
                            <button type="button" className="wt-btn" onClick={onClose}>关闭</button>
                            <span className="wt-paper-spacer" />
                            <button
                                type="button"
                                className="wt-btn wt-btn-primary"
                                disabled={exportBusy || exportCount === 0}
                                onClick={() => { void handleExport(); }}
                            >
                                {exportBusy ? "导出中…" : "导出 JSON"}
                            </button>
                        </div>
                    </>
                ) : (
                    <>
                        <label className="wt-paper-label">选择打包文件</label>
                        <label className="wt-btn wt-transfer-pick">
                            <input
                                type="file"
                                accept=".json,application/json"
                                hidden
                                onChange={event => {
                                    void handlePickFile(event.target.files?.[0]);
                                    event.target.value = "";
                                }}
                            />
                            {bundle ? "重新选择文件" : "选择 JSON 文件"}
                        </label>
                        {fileName && <p className="wt-paper-hint">{fileName}</p>}
                        {!bundle && !importError && (
                            <p className="wt-paper-hint">
                                请选择由「导出」生成的 JSON 打包文件（可含多个角色与关系）。
                            </p>
                        )}

                        {bundle && (
                            <>
                                <p className="wt-transfer-preview">
                                    包含 {bundle.characters.length} 个角色、{bundle.relations.length} 条关系
                                </p>
                                <label className="wt-check-row">
                                    <input
                                        type="checkbox"
                                        checked={importRelations && bundle.relations.length > 0}
                                        disabled={bundle.relations.length === 0}
                                        onChange={event => setImportRelations(event.target.checked)}
                                    />
                                    <span>同时导入角色关系</span>
                                </label>

                                <label className="wt-paper-label">导入到</label>
                                <select
                                    className="wt-paper-input"
                                    value={targetGroupId}
                                    onChange={event => setTargetGroupId(event.target.value)}
                                >
                                    {groups.map(group => (
                                        <option key={group.id} value={group.id}>
                                            {group.name}（{group.memberIds.length}）
                                        </option>
                                    ))}
                                    <option value={NEW_WORLD_VALUE}>＋ 新建世界…</option>
                                </select>
                                {targetGroupId === NEW_WORLD_VALUE && (
                                    <input
                                        className="wt-paper-input wt-transfer-new-world"
                                        value={newWorldName}
                                        placeholder="新世界名称，例如：旧码头"
                                        onChange={event => setNewWorldName(event.target.value)}
                                    />
                                )}
                            </>
                        )}
                        {importError && <p className="wt-transfer-error">{importError}</p>}

                        <div className="wt-paper-actions">
                            <button type="button" className="wt-btn" onClick={onClose}>取消</button>
                            <span className="wt-paper-spacer" />
                            <button
                                type="button"
                                className="wt-btn wt-btn-primary"
                                disabled={!bundle || importBusy}
                                onClick={handleImport}
                            >
                                {importBusy ? "导入中…" : "开始导入"}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
