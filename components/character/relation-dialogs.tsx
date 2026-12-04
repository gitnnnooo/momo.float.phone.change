"use client";

// 画布拉线的两个纸片风弹窗：
// RelationLinkDialog —— 点照片A→照片B后输入关系标签
// RelationPairSheet —— 点线上标签，逐条查看/删除两人之间的关系

import { useState } from "react";
import type { CharacterWorldRelation } from "@/lib/character-world-storage";

export function RelationLinkDialog({
  fromName,
  toName,
  onConfirm,
  onCancel,
}: {
  fromName: string;
  toName: string;
  onConfirm: (label: string) => void;
  onCancel: () => void;
}) {
  const [label, setLabel] = useState("");
  const submit = () => {
    if (!label.trim()) return;
    onConfirm(label.trim());
  };
  return (
    <div className="wt-modal" onClick={onCancel}>
      <div className="wt-paper" onClick={e => e.stopPropagation()}>
        <div className="wt-paper-tape" aria-hidden />
        <div className="wt-paper-kicker">RED STRING</div>
        <div className="wt-relation-row">
          <strong>{fromName}</strong>
          <span className="wt-relation-dash">是</span>
          <strong>{toName}</strong>
          <span className="wt-relation-dash">的…</span>
        </div>
        <input
          className="wt-paper-input"
          value={label}
          onChange={e => setLabel(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") submit(); }}
          placeholder="如：哥哥 / 宿敌 / 上司"
        />
        <div className="wt-paper-actions">
          <button type="button" className="wt-btn" onClick={onCancel}>取消</button>
          <span className="wt-paper-spacer" />
          <button type="button" className="wt-btn wt-btn-primary" disabled={!label.trim()} onClick={submit}>牵线</button>
        </div>
      </div>
    </div>
  );
}

/** 列表视图里手动新增关系：选两个节点（角色或用户身份）+ 输入标签 */
export function RelationCreateDialog({
  options,
  relations = [],
  nameById,
  onCreate,
  onCancel,
}: {
  options: { id: string; name: string }[];
  /** 当前卷宗的全部关系，用于在同一对角色下展示已有关系 */
  relations?: CharacterWorldRelation[];
  nameById?: Map<string, string>;
  onCreate: (fromId: string, toId: string, label: string) => void;
  onCancel: () => void;
}) {
  const [fromId, setFromId] = useState("");
  const [toId, setToId] = useState("");
  const [label, setLabel] = useState("");
  const canSubmit = Boolean(fromId && toId && fromId !== toId && label.trim());

  // 已选的两人之间已有的关系（两个方向都算）
  const existingRelations = fromId && toId && fromId !== toId
    ? relations.filter(relation =>
      (relation.fromCharacterId === fromId && relation.toCharacterId === toId)
      || (relation.fromCharacterId === toId && relation.toCharacterId === fromId)
    )
    : [];

  const submit = () => {
    if (!canSubmit) return;
    onCreate(fromId, toId, label.trim());
  };

  return (
    <div className="wt-modal" onClick={onCancel}>
      <div className="wt-paper" onClick={e => e.stopPropagation()}>
        <div className="wt-paper-tape" aria-hidden />
        <div className="wt-paper-kicker">NEW RELATION</div>
        <div className="wt-relation-row">
          <select
            className="wt-paper-input wt-relation-select"
            value={fromId}
            onChange={e => setFromId(e.target.value)}
            aria-label="选择第一个角色"
          >
            <option value="">选择角色</option>
            {options.map(option => (
              <option key={option.id} value={option.id}>{option.name}</option>
            ))}
          </select>
          <span className="wt-relation-dash">是</span>
          <select
            className="wt-paper-input wt-relation-select"
            value={toId}
            onChange={e => setToId(e.target.value)}
            aria-label="选择第二个角色"
          >
            <option value="">选择角色</option>
            {options.filter(option => option.id !== fromId).map(option => (
              <option key={option.id} value={option.id}>{option.name}</option>
            ))}
          </select>
          <span className="wt-relation-dash">的…</span>
        </div>
        <input
          className="wt-paper-input"
          value={label}
          onChange={e => setLabel(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") submit(); }}
          placeholder="如：哥哥 / 宿敌 / 上司"
        />
        {existingRelations.length > 0 && (
          <div className="wt-existing-relations">
            <div className="wt-existing-title">已有关系</div>
            {existingRelations.map(relation => (
              <div key={relation.id} className="wt-existing-item">
                <span>
                  {nameById?.get(relation.fromCharacterId) ?? "?"}
                  是{nameById?.get(relation.toCharacterId) ?? "?"}的
                </span>
                <span className="wt-existing-label">「{relation.label}」</span>
              </div>
            ))}
          </div>
        )}
        <div className="wt-paper-actions">
          <button type="button" className="wt-btn" onClick={onCancel}>取消</button>
          <span className="wt-paper-spacer" />
          <button type="button" className="wt-btn wt-btn-primary" disabled={!canSubmit} onClick={submit}>牵线</button>
        </div>
      </div>
    </div>
  );
}

export function RelationPairSheet({
  relations,
  nameById,
  onDelete,
  onUpdateLabel,
  onClose,
}: {
  /** 这对角色之间的全部关系（两个方向都算） */
  relations: CharacterWorldRelation[];
  nameById: Map<string, string>;
  onDelete: (relationId: string) => void;
  /** 点击关系标签直接改名 */
  onUpdateLabel?: (relationId: string, label: string) => void;
  onClose: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  function startEdit(relation: CharacterWorldRelation) {
    setEditingId(relation.id);
    setDraft(relation.label);
  }

  function commitEdit(relationId: string) {
    const next = draft.trim();
    setEditingId(null);
    if (next) onUpdateLabel?.(relationId, next);
  }

  return (
    <div className="wt-modal" onClick={onClose}>
      <div className="wt-paper" onClick={e => e.stopPropagation()}>
        <div className="wt-paper-tape" aria-hidden />
        <div className="wt-paper-kicker">RELATIONS</div>
        {relations.length === 0 ? (
          <p className="wt-paper-hint">这两人之间已经没有关系线了。</p>
        ) : (
          <ul className="wt-relation-list">
            {relations.map(relation => (
              <li key={relation.id} className="wt-relation-item">
                <span className="wt-relation-text">
                  {nameById.get(relation.fromCharacterId) ?? "?"}
                  是{nameById.get(relation.toCharacterId) ?? "?"}的
                </span>
                {editingId === relation.id ? (
                  <input
                    className="wt-relation-label-input"
                    value={draft}
                    autoFocus
                    aria-label="编辑关系标签"
                    onChange={e => setDraft(e.target.value)}
                    onBlur={() => commitEdit(relation.id)}
                    onKeyDown={e => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitEdit(relation.id);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setEditingId(null);
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="wt-relation-label-btn"
                    onClick={() => startEdit(relation)}
                    title="点击编辑关系"
                  >
                    「{relation.label}」
                  </button>
                )}
                <button
                  type="button"
                  className="wt-btn wt-btn-danger wt-btn-small"
                  onClick={() => onDelete(relation.id)}
                  aria-label="删除这条关系"
                >
                  剪断
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="wt-paper-actions">
          <span className="wt-paper-spacer" />
          <button type="button" className="wt-btn wt-btn-primary" onClick={onClose}>完成</button>
        </div>
      </div>
    </div>
  );
}
