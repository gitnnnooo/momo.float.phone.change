"use client";

// 日记簿：用户随笔（含角色偷看互动）与「我的」设置页。

import { useEffect, useMemo, useState, type RefObject } from "react";
import { ChevronRight, Eye, Smile } from "lucide-react";

import { loadCharacters } from "@/lib/character-storage";
import { DEFAULT_JOURNAL_BILINGUAL_PROMPT } from "@/lib/bilingual-prompt-defaults";
import { getBilingualOriginal } from "@/lib/bilingual-text";
import { loadUserIdentities } from "@/lib/settings-storage";
import { resolveChatScopeUserIdentity } from "@/lib/chat-scope-storage";
import {
  loadMailboxSettings,
  saveMailboxSettings,
  type MailboxSettings,
} from "@/lib/mailbox-storage";
import { MAILBOX_SETTINGS_UPDATED_EVENT } from "@/lib/mailbox-timer-service";
import {
  type JournalEntry,
  type JournalPeekReaction,
  type JournalSettings,
  type JournalTimerSettings,
} from "@/lib/journal-storage";

import { clockLabel, dayStampLabel, monthGroupLabel, previewText } from "./journal-utils";

export function TimelineRow({ entry, onOpen, unread }: { entry: JournalEntry; onOpen: () => void; unread?: boolean }) {
  // 自己的随笔：标题上方显示发表身份名，与角色日记的角色名同款样式
  const selfName = entry.author === "self"
    ? loadUserIdentities().find(item => item.id === entry.userIdentityId)?.name ?? resolveChatScopeUserIdentity()?.name
    : undefined;
  return (
    <button type="button" className="jb-row" onClick={onOpen} data-unread={unread ? "" : undefined}>
      <span className="jb-row-stamp" aria-hidden="true">
        <b>{dayStampLabel(entry.createdAt)}</b>
        <i>{clockLabel(entry.createdAt)}</i>
      </span>
      <span className="jb-row-dot" aria-hidden="true" />
      <span className="jb-card">
        {entry.author === "character" && entry.characterName ? (
          <span className="jb-card-name">{entry.characterName}</span>
        ) : selfName ? (
          <span className="jb-card-name">{selfName}</span>
        ) : null}
        <strong>{getBilingualOriginal(entry.title) || "无题"}</strong>
        <span className="jb-card-text">{previewText(entry.body)}</span>
        <span className="jb-card-foot">
          {entry.mood ? (
            <span className="jb-card-mood">
              <Smile size={10} strokeWidth={1.8} aria-hidden="true" />
              心情：{entry.mood}
            </span>
          ) : null}
        </span>
      </span>
    </button>
  );
}

/** 用户随笔：公开「共鸣」让同世界角色留下心声，或「沉淀」只留给自己 */
export function JournalEssaysView({
  entries,
  reactions,
  onOpenEntry,
  scrollRef,
}: {
  entries: JournalEntry[];
  reactions: JournalPeekReaction[];
  onOpenEntry: (id: string) => void;
  scrollRef?: RefObject<HTMLDivElement | null>;
}) {
  // 按发表身份（user 面具）筛选：null 表示全部
  const [identityFilter, setIdentityFilter] = useState<string | null>(null);
  const identities = useMemo(() => {
    const saved = loadUserIdentities();
    const fallbackName = resolveChatScopeUserIdentity()?.name || "我";
    const map = new Map<string, string>();
    for (const entry of entries) {
      const key = entry.userIdentityId || "__self__";
      if (map.has(key)) continue;
      const name = saved.find(item => item.id === entry.userIdentityId)?.name || fallbackName;
      map.set(key, name);
    }
    return Array.from(map.entries());
  }, [entries]);

  const activeFilter = identityFilter && identities.some(([key]) => key === identityFilter)
    ? identityFilter
    : null;

  const visibleEntries = useMemo(
    () => (activeFilter
      ? entries.filter(entry => (entry.userIdentityId || "__self__") === activeFilter)
      : entries),
    [entries, activeFilter],
  );

  const groups = useMemo(() => {
    const map = new Map<string, JournalEntry[]>();
    for (const entry of visibleEntries) {
      const key = monthGroupLabel(entry.createdAt);
      const list = map.get(key);
      if (list) list.push(entry);
      else map.set(key, [entry]);
    }
    return Array.from(map.entries());
  }, [visibleEntries]);

  const countsByEntry = useMemo(() => {
    const map = new Map<string, number>();
    for (const reaction of reactions) map.set(reaction.entryId, (map.get(reaction.entryId) ?? 0) + 1);
    return map;
  }, [reactions]);

  return (
    <div className="jb-essays">
      {identities.length > 0 ? (
        <div className="jb-filter" role="group" aria-label="按发表身份筛选">
          <button
            type="button"
            data-active={activeFilter === null ? "" : undefined}
            onClick={() => setIdentityFilter(null)}
          >
            全部
          </button>
          {identities.map(([key, name]) => (
            <button
              key={key}
              type="button"
              data-active={activeFilter === key ? "" : undefined}
              onClick={() => setIdentityFilter(key)}
            >
              {name}
            </button>
          ))}
        </div>
      ) : null}

      <div ref={scrollRef} className="jb-essays-scroll">
        {entries.length === 0 ? (
          <div className="jb-empty">
            <p>还没有随笔。</p>
            <p>写下今天的心情，用「共鸣」让同世界的角色看到。</p>
          </div>
        ) : (
          groups.map(([label, list]) => (
            <section key={label} className="jb-group">
              <h2 className="jb-group-title">{label}</h2>
              <div className="jb-essay-list">
                {list.map(entry => {
                  const peekCount = countsByEntry.get(entry.id) ?? 0;
                  const settled = entry.visibility === "settled";
                  return (
                    <div key={entry.id} className="jb-essay-item">
                      <TimelineRow entry={entry} onOpen={() => onOpenEntry(entry.id)} />
                      <div className="jb-essay-actions">
                        {settled ? (
                          <span className="jb-essay-badge jb-essay-badge--settled">沉淀</span>
                        ) : null}
                        {peekCount > 0 ? (
                          <span className="jb-essay-badge">
                            共鸣 {peekCount} 次
                          </span>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

export function JournalMineView({ entries, settings, timer, onChange, onTimerChange, onEditBackground, onOpenImageManager, onEditBilingualPrompt }: {
  entries: JournalEntry[];
  settings: JournalSettings;
  timer: JournalTimerSettings;
  onChange: (patch: Partial<JournalSettings>) => void;
  onTimerChange: (patch: Partial<JournalTimerSettings>) => JournalTimerSettings;
  /** 点击「背景」文字：打开更换背景图片的弹窗 */
  onEditBackground: () => void;
  /** 点击「图片管理」：打开日记配图管理页 */
  onOpenImageManager: () => void;
  /** 点击「双语提示词」：打开编辑提示词的弹窗 */
  onEditBilingualPrompt: () => void;
}) {
  const characters = useMemo(() => loadCharacters(), []);
  const imageCount = useMemo(() => entries.filter(entry => Boolean(entry.image)).length, [entries]);
  const maxResonanceCount = Math.max(1, characters.length);
  const resonanceCount = Math.min(maxResonanceCount, Math.max(1, settings.resonanceCount ?? 2));
  const [resonanceDraft, setResonanceDraft] = useState(String(resonanceCount));
  const [mailbox, setMailbox] = useState<MailboxSettings>(() => loadMailboxSettings());

  useEffect(() => {
    setResonanceDraft(String(resonanceCount));
  }, [resonanceCount]);

  const handleResonanceInput = (raw: string) => {
    setResonanceDraft(raw);
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= maxResonanceCount && parsed !== resonanceCount) {
      onChange({ resonanceCount: parsed });
    }
  };

  const commitResonanceDraft = () => {
    const parsed = Number.parseInt(resonanceDraft, 10);
    const next = Number.isFinite(parsed)
      ? Math.min(maxResonanceCount, Math.max(1, parsed))
      : resonanceCount;
    setResonanceDraft(String(next));
    if (next !== resonanceCount) onChange({ resonanceCount: next });
  };

  useEffect(() => {
    const refresh = () => setMailbox(loadMailboxSettings());
    window.addEventListener(MAILBOX_SETTINGS_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(MAILBOX_SETTINGS_UPDATED_EVENT, refresh);
  }, []);

  const updateMailbox = (patch: Partial<MailboxSettings>) => {
    const next = saveMailboxSettings(patch);
    setMailbox(next);
    window.dispatchEvent(new CustomEvent(MAILBOX_SETTINGS_UPDATED_EVENT));
  };

  /** 自动写信参与角色：空数组表示未选择任何角色 */
  const toggleMailboxCharacter = (id: string) => {
    const next = mailbox.characterIds.includes(id)
      ? mailbox.characterIds.filter(item => item !== id)
      : [...mailbox.characterIds, id];
    updateMailbox({ characterIds: next });
  };

  /** 定时参与角色：空数组表示未选择任何角色 */
  const toggleTimerCharacter = (id: string) => {
    const next = timer.characterIds.includes(id)
      ? timer.characterIds.filter(item => item !== id)
      : [...timer.characterIds, id];
    onTimerChange({ characterIds: next });
  };

  /** 可来共鸣的角色池 */
  const resonancePool = settings.resonancePool ?? [];
  const bilingualEnabled = settings.bilingualTranslationEnabled === true;
  const collapseBilingualTranslation = settings.collapseBilingualTranslation !== false;
  const customBilingualPrompt = (settings.bilingualTranslationPrompt ?? "").trim();
  const bilingualPromptCustomized = customBilingualPrompt !== "" && customBilingualPrompt !== DEFAULT_JOURNAL_BILINGUAL_PROMPT;
  const toggleResonanceCharacter = (id: string) => {
    const next = resonancePool.includes(id)
      ? resonancePool.filter(item => item !== id)
      : [...resonancePool, id];
    onChange({ resonancePool: next });
  };

  return (
    <div className="jb-mine">
      <section className="jb-mine-block">
        <h2>外观</h2>
                <div className="jb-switch-row">
          <button
            type="button"
            className="jb-switch-row-label"
            title="点击更换背景图片"
            onClick={onEditBackground}
          >
            背景
          </button>
          <input
            type="checkbox"
            checked={settings.usePaperBg}
            onChange={event => onChange({ usePaperBg: event.target.checked })}
          />
        </div>
        <label className="jb-switch-row">
          <span>天气特效</span>
          <input
            type="checkbox"
            checked={settings.weatherEffects !== false}
            onChange={event => onChange({ weatherEffects: event.target.checked })}
          />
        </label>
      </section>

      <section className="jb-mine-block">
        <h2>图片</h2>
        <label className="jb-switch-row">
          <span>生图</span>
          <input
            type="checkbox"
            checked={settings.enableImageGen}
            onChange={event => onChange({ enableImageGen: event.target.checked })}
          />
        </label>
        <button type="button" className="jb-mine-row-btn" onClick={onOpenImageManager}>
          <span className="jb-mine-row-main">图片管理</span>
          <span className="jb-mine-row-val">
            {imageCount} 张
            <ChevronRight size={15} strokeWidth={1.8} aria-hidden="true" />
          </span>
        </button>
      </section>

      <section className="jb-mine-block">
        <h2>共鸣</h2>
        <p className="jb-mine-hint">勾选可以来共鸣的角色，公开随笔后他们会随机留下心声。</p>
        <p className="jb-field-label">可来共鸣的角色 {resonancePool.length > 0 ? `（${resonancePool.length} 个）` : "（未选择）"}</p>
        <div className="jb-char-picker">
          {characters.map(character => (
            <button
              key={character.id}
              type="button"
              data-active={resonancePool.includes(character.id) ? "" : undefined}
              onClick={() => toggleResonanceCharacter(character.id)}
            >
              {character.name}
            </button>
          ))}
        </div>
        <label className="jb-field">
          <span>每次同世界随机来访</span>
          <input
            className="jb-count-input"
            type="number"
            min={1}
            max={maxResonanceCount}
            value={resonanceDraft}
            onChange={event => handleResonanceInput(event.target.value)}
            onBlur={commitResonanceDraft}
            onKeyDown={event => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
        </label>
        <label className="jb-switch-row">
          <span>心声写入角色记忆</span>
          <input
            type="checkbox"
            checked={settings.resonanceRemember === true}
            onChange={event => onChange({ resonanceRemember: event.target.checked })}
          />
        </label>
      </section>

      <section className="jb-mine-block">
        <h2>双语翻译</h2>
        <label className="jb-switch-row">
          <span>双语翻译</span>
          <input
            type="checkbox"
            checked={bilingualEnabled}
            onChange={event => onChange({ bilingualTranslationEnabled: event.target.checked })}
          />
        </label>
        <p className="jb-mine-hint">外语角色写日记、写信、留心声时自动附上中文译文。</p>
        {bilingualEnabled ? (
          <>
            <label className="jb-switch-row">
              <span>折叠中文译文</span>
              <input
                type="checkbox"
                checked={collapseBilingualTranslation}
                onChange={event => onChange({ collapseBilingualTranslation: event.target.checked })}
              />
            </label>
            <button type="button" className="jb-mine-row-btn" onClick={onEditBilingualPrompt}>
              <span className="jb-mine-row-main">双语提示词</span>
              <span className="jb-mine-row-val">
                {bilingualPromptCustomized ? "已自定义" : "默认"}
                <ChevronRight size={15} strokeWidth={1.8} aria-hidden="true" />
              </span>
            </button>
          </>
        ) : null}
      </section>

      <section className="jb-mine-block">
        <header className="jb-mine-head">
          <h2>日记</h2>
          <label className="jb-switch-inline">
            <input
              type="checkbox"
              checked={timer.enabled}
              onChange={event => onTimerChange({ enabled: event.target.checked })}
            />
          </label>
        </header>
        {/* 未勾选开启时整块置灰且不可操作 */}
        <fieldset
          className="jb-timer-body"
          disabled={!timer.enabled}
          data-off={timer.enabled ? undefined : ""}
        >
          <div className="jb-seg">
            <button
              type="button"
              data-active={timer.mode === "daily" ? "" : undefined}
              onClick={() => onTimerChange({ mode: "daily" })}
            >
              每天固定时刻
            </button>
            <button
              type="button"
              data-active={timer.mode === "interval" ? "" : undefined}
              onClick={() => onTimerChange({ mode: "interval" })}
            >
              每隔几小时
            </button>
          </div>

          {timer.mode === "daily" ? (
            <label className="jb-field">
              <span>每天几点</span>
              <input
                type="time"
                value={timer.dailyTime}
                onChange={event => onTimerChange({ dailyTime: event.target.value || "21:00" })}
              />
            </label>
          ) : (
            <label className="jb-field">
              <span>间隔小时</span>
              <input
                type="number"
                min={1}
                max={24}
                value={timer.intervalHours}
                onChange={event => onTimerChange({ intervalHours: Math.min(24, Math.max(1, Number(event.target.value) || 1)) })}
              />
            </label>
          )}

          <label className="jb-switch-row">
            <span>错过时间点后补写一次</span>
            <input
              type="checkbox"
              checked={timer.backfill}
              onChange={event => onTimerChange({ backfill: event.target.checked })}
            />
          </label>

          <p className="jb-field-label">参与的角色 {timer.characterIds.length > 0 ? `（${timer.characterIds.length} 个）` : "（未选择）"}</p>
          <div className="jb-char-picker">
            {characters.map(character => {
              const checked = timer.characterIds.includes(character.id);
              return (
                <button
                  key={character.id}
                  type="button"
                  data-active={checked ? "" : undefined}
                  onClick={() => toggleTimerCharacter(character.id)}
                >
                  {character.name}
                </button>
              );
            })}
          </div>
        </fieldset>
      </section>

      <section className="jb-mine-block">
        <header className="jb-mine-head">
          <h2>信箱</h2>
          <label className="jb-switch-inline">
            <input
              type="checkbox"
              checked={mailbox.enabled}
              onChange={event => updateMailbox({ enabled: event.target.checked })}
            />
          </label>
        </header>
        <fieldset
          className="jb-timer-body"
          disabled={!mailbox.enabled}
          data-off={mailbox.enabled ? undefined : ""}
        >
          <p className="jb-mine-hint">
            夜里安静下来的时候，角色会回看最近的相处，自己决定要不要给你写一封长信。
          </p>
          <label className="jb-field">
            <span>每隔几天结算（夜）</span>
            <input
              type="number"
              min={1}
              max={60}
              value={mailbox.intervalDays}
              onChange={event => updateMailbox({
                intervalDays: Math.min(60, Math.max(1, Math.round(Number(event.target.value) || 1))),
              })}
            />
          </label>
          <label className="jb-field">
            <span>每角色每月最多（封）</span>
            <input
              type="number"
              min={1}
              max={10}
              value={mailbox.monthlyLimit}
              onChange={event => updateMailbox({
                monthlyLimit: Math.min(10, Math.max(1, Math.round(Number(event.target.value) || 1))),
              })}
            />
          </label>
          <p className="jb-field-label">参与的角色 {mailbox.characterIds.length > 0 ? `（${mailbox.characterIds.length} 个）` : "（未选择）"}</p>
          <div className="jb-char-picker">
            {characters.map(character => {
              const checked = mailbox.characterIds.includes(character.id);
              return (
                <button
                  key={character.id}
                  type="button"
                  data-active={checked ? "" : undefined}
                  onClick={() => toggleMailboxCharacter(character.id)}
                >
                  {character.name}
                </button>
              );
            })}
          </div>
          <p className="jb-mine-hint">只在夜里 22:00–03:00 结算；手动「让 TA 写信」不占每月上限。</p>
        </fieldset>
      </section>
    </div>
  );
}
