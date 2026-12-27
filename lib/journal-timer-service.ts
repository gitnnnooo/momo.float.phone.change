// 日记簿 · 角色定时写日记。
// 纯前端应用：只在「应用打开 / 切回前台 / 定时器醒来」时做一次到点判定。
// 设置与数据完全独立于旧「手记」的定时器。

import { bgSetInterval } from "./bg-timer";
import { loadCharacters } from "./character-storage";
import {
  hasCharacterWrittenToday,
  isManualJournalWriteInProgress,
  JournalWritePreemptedError,
  writeCharacterJournal,
} from "./journal-engine";
import {
  journalDayKey,
  loadJournalEntries,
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
  latestEntryAt: number,
): number | null {
  if (settings.mode === "interval") {
    // 间隔模式：从该角色最新一篇日记（手动或定时）重新计时；多人同时到点时由排队表错峰
    const last = settings.lastRunAtByCharacter[characterId];
    const stampedAt = last ? new Date(last).getTime() : 0;
    const lastTime = Math.max(Number.isFinite(stampedAt) ? stampedAt : 0, latestEntryAt);
    if (lastTime <= 0) return 0;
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

/**
 * 用户刚开启或修改定时设置时的基线：
 * 如果按新设置今天的时间已经过了，就把角色记成「今天已处理」，
 * 从下一次排期开始，不会因为刚设好时间就立刻补写一篇。
 */
export function computeJournalTimerBaseline(
  next: JournalTimerSettings,
  now: Date = new Date(),
): Partial<JournalTimerSettings> {
  if (!next.enabled) return {};
  const targetIds = resolveTargets(next);
  if (targetIds.length === 0) return {};
  const today = journalDayKey(now);
  const nowTime = now.getTime();
  const nowIso = now.toISOString();
  const latestEntryAt = new Map<string, number>();
  for (const entry of loadJournalEntries()) {
    if (entry.author !== "character" || !entry.characterId) continue;
    const time = new Date(entry.createdAt).getTime();
    if (!Number.isFinite(time)) continue;
    if (time > (latestEntryAt.get(entry.characterId) ?? 0)) latestEntryAt.set(entry.characterId, time);
  }

  if (next.mode === "interval") {
    const intervalMs = Math.max(1, next.intervalHours) * 60 * 60 * 1000;
    const lastRun = { ...next.lastRunAtByCharacter };
    let changed = false;
    for (const id of targetIds) {
      const stamped = lastRun[id] ? new Date(lastRun[id]).getTime() : 0;
      const last = Math.max(Number.isFinite(stamped) ? stamped : 0, latestEntryAt.get(id) ?? 0);
      if (last <= 0 || nowTime - last >= intervalMs) {
        lastRun[id] = nowIso;
        changed = true;
      }
    }
    return changed
      ? { lastRunAtByCharacter: lastRun, pendingRunAtByCharacter: {} }
      : {};
  }

  const lastDay = { ...next.lastDayByCharacter };
  const previousDayKey = journalDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  let changed = false;
  for (const id of targetIds) {
    if (lastDay[id] === today) continue;
    if (lastDay[id] === undefined || lastDay[id] === previousDayKey) {
      // 刚开启/改时间：今天时刻已过就记为今天已处理（从明天开始），
      // 还没到点则只标记「已初始化」，等今天到点（或之后补写）时照常写
      lastDay[id] = nowTime >= todayScheduledAt(next, id, now) ? today : previousDayKey;
      changed = true;
    }
  }
  return changed
    ? { lastDayByCharacter: lastDay, pendingRunAtByCharacter: {} }
    : {};
}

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
  // 用户正在手动「记录今天」：定时先让位，避免同一时间多写一篇；下一次检查再判定
  if (isManualJournalWriteInProgress()) return;

  const now = new Date();
  const nowTime = now.getTime();
  const today = journalDayKey(now);
  const targets = resolveTargets(settings);
  const latestEntryAtById = new Map<string, number>();
  for (const entry of loadJournalEntries()) {
    if (entry.author !== "character" || !entry.characterId) continue;
    const time = new Date(entry.createdAt).getTime();
    if (!Number.isFinite(time)) continue;
    if (time > (latestEntryAtById.get(entry.characterId) ?? 0)) {
      latestEntryAtById.set(entry.characterId, time);
    }
  }

  // 到点的角色：daily 含错峰与补写窗口；interval 以最新日记时间重新计时
  const candidates: DueCandidate[] = [];
  const firstTimeSkips: string[] = [];
  for (const characterId of targets) {
    if (settings.mode === "daily") {
      if (hasCharacterWrittenToday(characterId)) continue;
      // 从没参与过定时（没有上次记录也没有日记）：今天时刻已过也不算「错过」，从下一次排期开始
      const neverScheduledBefore = settings.lastDayByCharacter[characterId] === undefined
        && (latestEntryAtById.get(characterId) ?? 0) === 0;
      if (neverScheduledBefore && nowTime >= todayScheduledAt(settings, characterId, now)) {
        firstTimeSkips.push(characterId);
        continue;
      }
    }
    const dueAt = dueAtFor(settings, characterId, now, today, latestEntryAtById.get(characterId) ?? 0);
    if (dueAt !== null) candidates.push({ characterId, dueAt });
  }

  // 首次到点的角色记为今天已处理，避免刚开启定时就立刻补写
  if (firstTimeSkips.length > 0) {
    const latestTimer = loadJournalTimer();
    const nextLastDay = { ...latestTimer.lastDayByCharacter };
    const nextPending = { ...(latestTimer.pendingRunAtByCharacter ?? {}) };
    for (const id of firstTimeSkips) {
      nextLastDay[id] = today;
      delete nextPending[id];
    }
    saveJournalTimer({ lastDayByCharacter: nextLastDay, pendingRunAtByCharacter: nextPending });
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
  let preempted = false;
  try {
    const journalSettings = loadJournalSettings();
    try {
      const entry = await writeCharacterJournal(chosen, journalSettings, { origin: "timer" });
      createdName = entry.characterName || "角色";
    } catch (error) {
      if (error instanceof JournalWritePreemptedError) {
        // 生成期间用户手动写了日记：这次不落库、不算失败、不标记已写，留给下一次检查
        preempted = true;
      } else {
        failed = true;
        console.warn("[JournalTimer] 生成失败:", chosen, error);
      }
    }
    // 无论成功或失败都标记已尝试，避免失败后反复重试；被手动写作让位时不算已写过
    if (!preempted) stampCharacters([chosen], new Date());
  } finally {
    running = false;
  }

  if (preempted) return;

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
    const targets = new Set(resolveTargets(settings));
    let latest = 0;
    for (const characterId of targets) {
      const stamp = settings.lastRunAtByCharacter[characterId];
      const time = stamp ? new Date(stamp).getTime() : 0;
      if (Number.isFinite(time) && time > latest) latest = time;
    }
    for (const entry of loadJournalEntries()) {
      if (entry.author !== "character" || !entry.characterId || !targets.has(entry.characterId)) continue;
      const time = new Date(entry.createdAt).getTime();
      if (Number.isFinite(time) && time > latest) latest = time;
    }
    if (latest <= 0) return "很快就写";
    const next = new Date(latest + Math.max(1, settings.intervalHours) * 3600_000);
    return `约 ${next.getMonth() + 1}月${next.getDate()}日 ${String(next.getHours()).padStart(2, "0")}:${String(next.getMinutes()).padStart(2, "0")}`;
  }
  return `每天 ${settings.dailyTime} 前后`;
}
