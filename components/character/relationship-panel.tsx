"use client";

// 角色档案页的「关系更新」标签页。
// 关系只有一条描述：AI 把你们之间同时存在的关系写进同一句（师生 + 恋人不用拆开），
// 关系底色（好感/信任/亲密/张力）也只有一份，属于「这个角色和你」；
// 再由「描述 + 底色 + 原人设」总结出行为描述，注入在「性格」之后。

import { useEffect, useMemo, useState } from "react";
import {
    RELATIONSHIP_VALUE_META,
    describeRelationship,
    describeValues,
    type RelationshipConfig,
    type RelationshipSettleRecord,
    type RelationshipState,
    type RelationshipValues,
} from "@/lib/relationship-types";
import {
    deleteRelationshipState,
    loadRelationshipConfig,
    loadRelationshipState,
    saveRelationshipConfig,
} from "@/lib/relationship-storage";
import {
    ensureRelationshipState,
    isRelationshipPatchStale,
    judgeRelationship,
    regeneratePatchByTemplate,
    relationshipScore,
    resetRelationship,
    rollbackRelationshipPatch,
    setRelationshipLabel,
    setRelationshipLabelLocked,
    setRelationshipPatchLocked,
    setRelationshipPatchText,
    setRelationshipValues,
} from "@/lib/relationship-service";

const PATCH_PLACEHOLDER = "点「AI 判读关系」或「模板重写」生成行为描述，也可以自己写。\n可以用 {{user}} 指代对方。";
const LABEL_PLACEHOLDER = "例：师生（他是你的历史系教授），同时是恋人（刚在一起，没公开）";

function formatMoment(at: number): string {
    if (!at) return "";
    const date = new Date(at);
    const pad = (num: number) => String(num).padStart(2, "0");
    return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 一条四值流水写成「好感 42→44（+2）、张力 18→12（-6）」这样。 */
function formatSettleDelta(record: RelationshipSettleRecord): string {
    const parts = RELATIONSHIP_VALUE_META
        .map(meta => {
            const from = Math.round(record.before[meta.id]);
            const to = Math.round(record.after[meta.id]);
            if (from === to) return "";
            const diff = to - from;
            return `${meta.label} ${from}→${to}（${diff > 0 ? "+" : ""}${diff}）`;
        })
        .filter(Boolean);
    return parts.join("、") || "数值没变";
}

export function RelationshipPanel({
    characterId,
    onNotice,
}: {
    characterId: string;
    onNotice?: (text: string) => void;
}) {
    const [state, setState] = useState<RelationshipState | null>(() => loadRelationshipState(characterId));
    const [config, setConfig] = useState<RelationshipConfig>(() => loadRelationshipConfig());
    const [values, setValues] = useState<RelationshipValues | null>(null);
    const [labelDraft, setLabelDraft] = useState("");
    const [patchDraft, setPatchDraft] = useState("");
    const [aiBusy, setAiBusy] = useState(false);
    const [compareOpen, setCompareOpen] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [confirmAction, setConfirmAction] = useState<"reset" | "off" | null>(null);

    // 档案可能在别处（自动结算、后台判读）被改过，切回这个页面时重新读一次。
    useEffect(() => {
        const next = loadRelationshipState(characterId);
        setState(next);
        setValues(next?.values ?? null);
        setLabelDraft(next?.label ?? "");
        setPatchDraft(next?.personaPatch ?? "");
        setCompareOpen(false);
        setConfirmAction(null);
    }, [characterId]);

    // 底色流水与关系描述变化按时间合并，一眼看完「什么时候变了什么」。
    const historyEntries = useMemo(() => {
        if (!state) return [] as { at: number; text: string }[];
        const entries: { at: number; text: string }[] = [];
        for (const record of state.settleHistory) {
            const source = record.source === "manual" ? "手动" : "自动";
            const note = record.note ? `｜${record.note}` : "";
            entries.push({ at: record.at, text: `底色 ${formatSettleDelta(record)}（${source}${note}）` });
        }
        for (const record of state.labelHistory) {
            const source = record.source === "manual" ? "手写" : record.source === "ai" ? "AI 判读" : "迁移";
            entries.push({ at: record.at, text: `关系 ${record.label || "（空）"}（${source}）` });
        }
        return entries.sort((a, b) => b.at - a.at);
    }, [state]);

    function apply(next: RelationshipState | null) {
        if (!next) return;
        setState(next);
        setValues(next.values);
        setLabelDraft(next.label);
        setPatchDraft(next.personaPatch);
    }

    function updateConfig(patch: Partial<RelationshipConfig>) {
        const next = { ...config, ...patch };
        setConfig(next);
        saveRelationshipConfig(next);
    }

    function handleEnable() {
        apply(ensureRelationshipState(characterId));
        onNotice?.("已开启关系更新，聊几句后点「AI 判读关系」即可");
    }

    function handleSaveLabel() {
        apply(setRelationshipLabel(characterId, labelDraft));
        onNotice?.("关系描述已保存；不想被 AI 覆盖可以点「锁定关系描述」");
    }

    function handleValueCommit(id: keyof RelationshipValues, value: number) {
        apply(setRelationshipValues(characterId, { [id]: value }));
    }

    async function handleJudge() {
        if (aiBusy) return;
        setAiBusy(true);
        try {
            apply(await judgeRelationship(characterId));
            onNotice?.("已重新判读关系并重写行为描述");
        } catch (error) {
            onNotice?.(error instanceof Error ? error.message : "判读失败，请重试");
        } finally {
            setAiBusy(false);
        }
    }

    function handleReset() {
        apply(resetRelationship(characterId));
        setCompareOpen(false);
        setConfirmAction(null);
        onNotice?.("已清空关系描述与行为描述，底色保留");
    }

    function handleDisable() {
        deleteRelationshipState(characterId);
        setState(null);
        setValues(null);
        setLabelDraft("");
        setPatchDraft("");
        setCompareOpen(false);
        setConfirmAction(null);
        onNotice?.("已关闭关系更新，这份关系档案已删除");
    }

    if (!state) {
        return (
            <div className="rel-panel">
                <div className="rel-empty">
                    <p className="rel-empty-title">这段关系还没建档</p>
                    <p className="rel-chip-hint">
                        开启后，TA 的人设会随关系一起变：关系由 AI 从对话里判读成一句话（可以同时是师生和恋人），
                        四值沉淀底色，再据此重写 TA 对你的称呼、边界与主动程度。
                    </p>
                    <button type="button" className="rel-btn rel-btn-primary" onClick={handleEnable}>开启关系更新</button>
                </div>
            </div>
        );
    }

    const shownValues = values ?? state.values;

    return (
        <div className="rel-panel">
            {/* 关系描述 */}
            <div>
                <div className="rel-patch-header">
                    <span className="char-log-entry-header">关系描述 / RELATION</span>
                    <span className="rel-chip-hint">
                        {state.labelMeta
                            ? `${state.labelMeta.source === "ai" ? "AI 判读" : state.labelMeta.source === "manual" ? "手写" : "迁移"} · ${formatMoment(state.labelMeta.at)}${state.labelMeta.locked ? " · 已锁定" : ""}`
                            : "还没判读"}
                    </span>
                </div>
                <div className="rel-tag-input-row">
                    <input
                        className="rel-input"
                        value={labelDraft}
                        maxLength={120}
                        onChange={(event) => setLabelDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter") {
                                event.preventDefault();
                                handleSaveLabel();
                            }
                        }}
                        placeholder={LABEL_PLACEHOLDER}
                        aria-label="关系描述"
                    />
                    <button
                        type="button"
                        className="rel-btn rel-btn-primary"
                        onClick={handleSaveLabel}
                        disabled={!labelDraft.trim() || labelDraft.trim() === state.label}
                    >保存</button>
                </div>
                {state.evidence && <p className="rel-chip-hint">判读依据：{state.evidence}</p>}
                <div className="rel-actions">
                    <button type="button" className="rel-btn" disabled={aiBusy} onClick={handleJudge}>
                        {aiBusy ? "判读中…" : "AI 判读关系"}
                    </button>
                    <button
                        type="button"
                        className="rel-btn"
                        onClick={() => apply(setRelationshipLabelLocked(characterId, !state.labelMeta?.locked))}
                    >{state.labelMeta?.locked ? "解锁关系描述" : "锁定关系描述"}</button>
                </div>
                <p className="rel-chip-hint">
                    一句话写清所有关系就够了（例：师生，同时是恋人），不用拆成多条；锁定后 AI 只重写行为，不改这句话。
                </p>
                {isRelationshipPatchStale(state) && (
                    <p className="rel-chip-hint">关系描述或底色档位已经变了，点「AI 判读关系」可以一起更新。</p>
                )}
            </div>

            {/* 关系底色 */}
            <div>
                <span className="char-log-entry-header">关系底色 / VALUES</span>
                {RELATIONSHIP_VALUE_META.map(meta => (
                    <div key={meta.id} className="rel-value-row">
                        <span className="rel-value-label" title={meta.hint}>{meta.label}</span>
                        <input
                            className="rel-range"
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={shownValues[meta.id]}
                            onChange={(event) => {
                                const next = Number(event.target.value);
                                setValues(prev => ({ ...(prev ?? state.values), [meta.id]: next }));
                            }}
                            onPointerUp={() => handleValueCommit(meta.id, shownValues[meta.id])}
                            onKeyUp={() => handleValueCommit(meta.id, shownValues[meta.id])}
                            aria-label={meta.label}
                        />
                        <span className="rel-value-num">{Math.round(shownValues[meta.id])}</span>
                    </div>
                ))}
                <p className="rel-chip-hint">
                    当前底色：{describeValues(shownValues)} · 关系指数 {relationshipScore(shownValues)}。
                    新建档案是初始默认值，点一次「AI 判读关系」会按关系描述校准；之后聊天按互动小幅增长，跨档自动重判。
                    {state.valuesMeta?.source === "manual" ? "（已手动设定，判读只做小幅校准）" : ""}
                </p>
            </div>

            {/* 行为描述 */}
            <div>
                <div className="rel-patch-header">
                    <span className="char-log-entry-header">行为描述 / BEHAVIOR</span>
                    <span className="rel-chip-hint">
                        {state.personaPatchMeta
                            ? `${state.personaPatchMeta.source === "ai" ? "AI" : state.personaPatchMeta.source === "manual" ? "手写" : "模板"} · ${formatMoment(state.personaPatchMeta.generatedAt)}${state.personaPatchMeta.locked ? " · 已锁定" : ""}`
                            : "还没有行为描述"}
                    </span>
                </div>
                <textarea
                    className="rel-textarea"
                    value={patchDraft}
                    onChange={(event) => setPatchDraft(event.target.value)}
                    placeholder={PATCH_PLACEHOLDER}
                    rows={7}
                />
                <div className="rel-actions">
                    <button
                        type="button"
                        className="rel-btn rel-btn-primary"
                        onClick={() => {
                            apply(setRelationshipPatchText(characterId, patchDraft));
                            onNotice?.("行为描述已保存");
                        }}
                        disabled={!patchDraft.trim()}
                    >保存</button>
                    <button type="button" className="rel-btn" disabled={aiBusy} onClick={handleJudge}>
                        {aiBusy ? "判读中…" : "AI 重写"}
                    </button>
                    <button
                        type="button"
                        className="rel-btn"
                        onClick={() => apply(regeneratePatchByTemplate(characterId))}
                    >模板重写</button>
                    <button
                        type="button"
                        className="rel-btn"
                        disabled={state.patchHistory.length === 0}
                        onClick={() => {
                            const next = rollbackRelationshipPatch(characterId);
                            if (next) apply(next);
                            else onNotice?.("没有可回滚的旧版本");
                        }}
                    >回滚上一版</button>
                    <button
                        type="button"
                        className="rel-btn"
                        onClick={() => apply(setRelationshipPatchLocked(characterId, !state.personaPatchMeta?.locked))}
                    >{state.personaPatchMeta?.locked ? "解锁" : "锁定"}</button>
                </div>
                <p className="rel-chip-hint">
                    行为描述由「关系描述 + 底色 + 原人设」总结而来，只调称呼、边界、主动性与情绪表达；不改角色卡原文，注入在「性格」之后。
                </p>
                {state.patchHistory.length > 0 && (
                    <div className="rel-actions">
                        <button
                            type="button"
                            className="rel-btn"
                            onClick={() => setCompareOpen(open => !open)}
                        >{compareOpen ? "收起对比" : "对比上一版"}</button>
                    </div>
                )}
                {compareOpen && state.patchHistory.length > 0 && (() => {
                    const previous = state.patchHistory[state.patchHistory.length - 1];
                    return (
                        <div className="rel-compare">
                            <div className="rel-compare-col">
                                <span className="rel-compare-title">
                                    上一版 · {previous.label || "（未判读）"} · {formatMoment(previous.at)}
                                </span>
                                <pre className="rel-compare-text">{previous.text.trim() || "（空）"}</pre>
                                <button
                                    type="button"
                                    className="rel-btn"
                                    onClick={() => {
                                        apply(setRelationshipPatchText(characterId, previous.text));
                                        setCompareOpen(false);
                                        onNotice?.("已恢复上一版");
                                    }}
                                >恢复这一版</button>
                            </div>
                            <div className="rel-compare-col">
                                <span className="rel-compare-title">当前 · {describeRelationship(state)}</span>
                                <pre className="rel-compare-text">{state.personaPatch.trim() || "（空）"}</pre>
                            </div>
                        </div>
                    );
                })()}
            </div>

            {/* 更新时机 */}
            <div>
                <span className="char-log-entry-header">更新时机 / UPDATE</span>
                <label className="rel-toggle-row">
                    <span>
                        自动更新
                        <span className="rel-toggle-sub">每轮回复后结算一次底色</span>
                    </span>
                    <input
                        type="checkbox"
                        className="rel-check"
                        checked={config.autoUpdate}
                        onChange={(event) => updateConfig({ autoUpdate: event.target.checked })}
                    />
                </label>
                <label className="rel-toggle-row">
                    <span>
                        跨档自动重判
                        <span className="rel-toggle-sub">底色跨档或还没判读过时，自动让 AI 判关系并重写行为；没绑 API 时保持现状</span>
                    </span>
                    <input
                        type="checkbox"
                        className="rel-check"
                        checked={config.autoRewritePatch}
                        onChange={(event) => updateConfig({ autoRewritePatch: event.target.checked })}
                    />
                </label>
                <label className="rel-toggle-row">
                    <span>
                        保护核心项
                        <span className="rel-toggle-sub">身份、价值观、口癖、说话节奏不改，只调对{"{{user}}"}的距离</span>
                    </span>
                    <input
                        type="checkbox"
                        className="rel-check"
                        checked={config.protectCore}
                        onChange={(event) => updateConfig({ protectCore: event.target.checked })}
                    />
                </label>
                <label className="rel-toggle-row">
                    <span>
                        注入提示词
                        <span className="rel-toggle-sub">关系描述 + 行为描述拼进人设区（在「性格」之后）</span>
                    </span>
                    <input
                        type="checkbox"
                        className="rel-check"
                        checked={config.injectionEnabled}
                        onChange={(event) => updateConfig({ injectionEnabled: event.target.checked })}
                    />
                </label>
            </div>

            {/* 关系档案 */}
            <div>
                <span className="char-log-entry-header">关系档案 / ARCHIVE</span>
                <div className="rel-actions">
                    <button
                        type="button"
                        className="rel-btn"
                        onClick={() => setConfirmAction(current => current === "reset" ? null : "reset")}
                    >重置关系描述</button>
                    <button
                        type="button"
                        className="rel-btn rel-btn-danger"
                        onClick={() => setConfirmAction(current => current === "off" ? null : "off")}
                    >关闭关系更新</button>
                </div>
                {confirmAction === "reset" && (
                    <div className="rel-confirm">
                        <span>只清空关系描述与行为描述，底色和流水保留。确定重置？</span>
                        <div className="rel-actions">
                            <button type="button" className="rel-btn rel-btn-danger" onClick={handleReset}>确定重置</button>
                            <button type="button" className="rel-btn" onClick={() => setConfirmAction(null)}>取消</button>
                        </div>
                    </div>
                )}
                {confirmAction === "off" && (
                    <div className="rel-confirm">
                        <span>关闭会删除这个角色的全部关系档案（底色、描述、行为描述、流水），提示词里不再注入关系化人设，自动结算也停止。之后可以重新开档。确定关闭？</span>
                        <div className="rel-actions">
                            <button type="button" className="rel-btn rel-btn-danger" onClick={handleDisable}>确定关闭</button>
                            <button type="button" className="rel-btn" onClick={() => setConfirmAction(null)}>取消</button>
                        </div>
                    </div>
                )}
                <p className="rel-chip-hint">关系档案按角色保存，所有会话共用同一份；关掉后随时可以再开启。</p>
            </div>

            {/* 变化流水 */}
            {(historyEntries.length > 0 || state.interactions > 0) && (
                <div>
                    <span className="char-log-entry-header">最近变化 / HISTORY</span>
                    {(state.interactions > 0 || state.lastInteractionAt > 0) && (
                        <p className="rel-chip-hint">
                            已结算 {state.interactions} 轮
                            {state.lastInteractionAt ? ` · 上次互动 ${formatMoment(state.lastInteractionAt)}` : ""}
                            {state.lastSettleAt ? ` · 上次结算 ${formatMoment(state.lastSettleAt)}` : ""}
                        </p>
                    )}
                    {historyEntries.length > 0 ? (
                        <>
                            <div className="rel-history">
                                {(historyOpen ? historyEntries : historyEntries.slice(0, 8)).map((entry, index) => (
                                    <span key={`${entry.at}-${index}`}>
                                        {formatMoment(entry.at)} · {entry.text}
                                    </span>
                                ))}
                            </div>
                            {historyEntries.length > 8 && (
                                <div className="rel-actions">
                                    <button
                                        type="button"
                                        className="rel-btn"
                                        onClick={() => setHistoryOpen(open => !open)}
                                    >{historyOpen ? "收起流水" : `查看全部 ${historyEntries.length} 条`}</button>
                                </div>
                            )}
                        </>
                    ) : (
                        <p className="rel-chip-hint">还没有留下记录：聊几句就会按互动结算，这里会出现底色和关系描述的变化。</p>
                    )}
                </div>
            )}
        </div>
    );
}
