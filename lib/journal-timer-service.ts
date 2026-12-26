// 日记簿 · 角色定时写日记。
// 纯前端应用：只在「应用打开 / 切回前台 / 定时器醒来」时做一次到点判定。
// 设置与数据完全独立于旧「手记」的定时器。

import { bgSetInterval } from "./bg-timer";
import { loadCharacters } from "./character-storage";
import { hasCharacterWrittenToday, writeCharacterJournal } from "./journal-engine";
import {
  journalDayKey,
  loadJournalSettings,
  loadJournalTimer,
  saveJournalTimer,
  type JournalTimerSettings,
} from "./journal-storage";

const CHECK_INTERVAL_MS = 60_000;
/** 不补写时，允许的触发窗口（分钟）：只在设定时刻之后这段时间内写 */
const ON_TIME_WINDOW_MIN = 60;
/** 多人同时到点（补写 / 间隔模式）时，相邻两次生成间隔（分钟） */
const SPREAD_GAP_MIN = 5;
const SPREAD_GAP_MS = SPREAD_GAP_MIN * 60_000;

export const JOURNAL_ENTRIES_UPDATED_EVENT = "journal-entries-updated";
export const JOURNAL_TIMER_UPDATED_EVENT = "journal-timer-updated";

let stopInterval: (() => void) | null = null;
let running = false;

function dispatchGlobalNotice(message: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("global-notice", { detail: message }));
}

function dispatchEntriesUpdated(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(JOURNAL_ENTRIES_UPDATED_EVENT, { detail: { source: "timer" } }));
}

/** 每个角色固定的错峰分钟（0–40），避免多人同一分钟一起写 */
function staggerMinutes(characterId: string): number {
  let hash = 0;
  for (let i = 0; i < characterId.length; i += 1) hash = (hash * 31 + characterId.charCodeAt(i)) % 100000;
  return hash % 41;
}

/** 今天的设定时刻（含错峰），返回时间戳 */
function todayScheduledAt(settings: JournalTimerSettings, characterId: string, now: Date): number {
  const [hourRaw, minuteRaw] = settings.dailyTime.split(":");
  const hour = Math.min(23, Math.max(0, Number(hourRaw) || 0));
  const minute = Math.min(59, Math.max(0, Number(minuteRaw) || 0));
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  target.setMinutes(target.getMinutes() + staggerMinutes(characterId));
  return target.getTime();
}

/** 判定某个角色此刻是否该写的基准时间；null 表示还没到点或今天已写过 */
function dueAtFor(
  settings: JournalTimerSettings,
  characterId: string,
  now: Date,
  today: string,
): number | null {
  if (settings.mode === "interval") {
    // 间隔模式：只看上次生成时间，一天可以写多篇；多人同时到点时由排队表错峰
    const last = settings.lastRunAtByCharacter[characterId];
    if (!last) return 0;
    const lastTime = new Date(last).getTime();
    if (!Number.isFinite(lastTime)) return 0;
    const intervalMs = Math.max(1, settings.intervalHours) * 60 * 60 * 1000;
    const dueAt = lastTime + intervalMs;
    return dueAt <= now.getTime() ? dueAt : null;
  }

  // daily：每天最多一篇
  if (settings.lastDayByCharacter[characterId] === today) return null;

  // daily：今天设定时刻已过才算到点
  const scheduledAt = todayScheduledAt(settings, characterId, now);
  const nowTime = now.getTime();
  if (nowTime < scheduledAt) return null;
  if (settings.backfill) return scheduledAt;
  // 不补写：只允许在设定时刻之后的窗口内触发
  return nowTime - scheduledAt <= ON_TIME_WINDOW_MIN * 60 * 1000 ? scheduledAt : null;
}

function resolveTargets(settings: JournalTimerSettings): string[] {
  const characters = loadCharacters();
  const ids = settings.characterIds.length > 0
    ? settings.characterIds
    : characters.map(character => character.id);
  const valid = new Set(characters.map(character => character.id));
  return Array.from(new Set(ids.filter(id => valid.has(id))));
}

function stampCharacters(characterIds: string[], when: Date): void {
  if (characterIds.length === 0) return;
  const latest = loadJournalTimer();
  const stamp = when.toISOString();
  const day = journalDayKey(when);
  const pending = { ...(latest.pendingRunAtByCharacter ?? {}) };
  for (const id of characterIds) delete pending[id];
  saveJournalTimer({
    ...latest,
    lastRunAtByCharacter: {
      ...latest.lastRunAtByCharacter,
      ...Object.fromEntries(characterIds.map(id => [id, stamp])),
    },
    lastDayByCharacter: {
      ...latest.lastDayByCharacter,
      ...Object.fromEntries(characterIds.map(id => [id, day])),
    },
    pendingRunAtByCharacter: pending,
  });
}

type DueCandidate = { characterId: string; dueAt: number };

function pendingAt(pending: Record<string, string>, characterId: string): number | null {
  const value = pending[characterId];
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

export async function runJournalTimerCheck(): Promise<void> {
  if (typeof window === "undefined" || running) return;

  const settings = loadJournalTimer();
  if (!settings.enabled) return;

  const now = new Date();
  const nowTime = now.getTime();
  const today = journalDayKey(now);
  const targets = resolveTargets(settings);

  // 到点的角色：daily 含错峰与补写窗口；interval 只看到点
  const candidates: DueCandidate[] = [];
  for (const characterId of targets) {
    if (settings.mode === "daily" && hasCharacterWrittenToday(characterId)) continue;
    const dueAt = dueAtFor(settings, characterId, now, today);
    if (dueAt !== null) candidates.push({ characterId, dueAt });
  }

  const currentPending = settings.pendingRunAtByCharacter ?? {};
  const pending: Record<string, string> = {};
  let pendingChanged = false;
  const candidateIds = new Set(candidates.map(item => item.characterId));
  // 清理已不在参与名单或今天已写过的排队项
  for (const [characterId, value] of Object.entries(currentPending)) {
    if (candidateIds.has(characterId)) pending[characterId] = value;
    else pendingChanged = true;
  }

  if (candidates.length === 0) {
    if (pendingChanged) saveJournalTimer({ pendingRunAtByCharacter: {} });
    return;
  }

  // 已到点且没有未来排队时间的角色才可执行
  const ready = candidates.filter(item => {
    const scheduledAt = pendingAt(pending, item.characterId);
    return scheduledAt === null || scheduledAt <= nowTime;
  });

  if (ready.length === 0) {
    if (pendingChanged) saveJournalTimer({ pendingRunAtByCharacter: pending });
    return;
  }

  ready.sort((a, b) => (
    (pendingAt(pending, a.characterId) ?? a.dueAt) - (pendingAt(pending, b.characterId) ?? b.dueAt)
    || staggerMinutes(a.characterId) - staggerMinutes(b.characterId)
    || a.characterId.localeCompare(b.characterId)
  ));
  const chosen = ready[0].characterId;

  // 其余到点或排队中的角色按固定间隔往后排，避免一窝蜂同时生成
  const remaining = candidates
    .filter(item => item.characterId !== chosen)
    .sort((a, b) => (
      (pendingAt(pending, a.characterId) ?? a.dueAt) - (pendingAt(pending, b.characterId) ?? b.dueAt)
      || staggerMinutes(a.characterId) - staggerMinutes(b.characterId)
      || a.characterId.localeCompare(b.characterId)
    ));
  const nextPending: Record<string, string> = {};
  let cursor = nowTime + SPREAD_GAP_MS;
  for (const item of remaining) {
    const existing = pendingAt(pending, item.characterId);
    const slot = Math.max(cursor, existing ?? 0);
    nextPending[item.characterId] = new Date(slot).toISOString();
    cursor = slot + SPREAD_GAP_MS;
  }
  saveJournalTimer({ pendingRunAtByCharacter: nextPending });

  running = true;
  let createdName = "";
  let failed = false;
  try {
    const journalSettings = loadJournalSettings();
    try {
      const entry = await writeCharacterJournal(chosen, journalSettings);
      createdName = entry.characterName || "角色";
    } catch (error) {
      failed = true;
      console.warn("[JournalTimer] 生成失败:", chosen, error);
    }
    // 无论成功或失败都标记已尝试，避免失败后反复重试
    stampCharacters([chosen], new Date());
  } finally {
    running = false;
  }

  if (createdName) {
    dispatchEntriesUpdated();
    dispatchGlobalNotice(`${createdName} 在日记簿写了一篇日记。`);
  } else if (failed) {
    dispatchGlobalNotice("日记簿定时生成失败：1 个角色");
  }
}

function handleVisibilityChange(): void {
  if (typeof document === "undefined" || document.visibilityState !== "visible") return;
  void runJournalTimerCheck();
}

function handleTimerUpdated(): void {
  void runJournalTimerCheck();
}

export function startJournalTimerService(): void {
  if (typeof window === "undefined" || stopInterval) return;
  stopInterval = bgSetInterval(() => { void runJournalTimerCheck(); }, CHECK_INTERVAL_MS);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener(JOURNAL_TIMER_UPDATED_EVENT, handleTimerUpdated);
  void runJournalTimerCheck();
}

export function stopJournalTimerService(): void {
  if (stopInterval) {
    stopInterval();
    stopInterval = null;
  }
  if (typeof window === "undefined") return;
  window.removeEventListener("visibilitychange", handleVisibilityChange);
  window.removeEventListener(JOURNAL_TIMER_UPDATED_EVENT, handleTimerUpdated);
}

/** 预计下次生成时间（只做展示） */
export function nextRunLabel(): string {
  const settings = loadJournalTimer();
  if (!settings.enabled) return "";
  if (settings.mode === "interval") {
    const last = Object.values(settings.lastRunAtByCharacter).sort().pop();
    if (!last) return "很快就写";
    const next = new Date(new Date(last).getTime() + Math.max(1, settings.intervalHours) * 3600_000);
    return `约 ${next.getMonth() + 1}月${next.getDate()}日 ${String(next.getHours()).padStart(2, "0")}:${String(next.getMinutes()).padStart(2, "0")}`;
  }
  return `每天 ${settings.dailyTime} 前后`;
}
