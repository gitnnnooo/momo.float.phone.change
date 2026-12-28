// 信箱 · 夜间自动结算：每隔 N 天在夜里（22:00–03:00）结算一次，
// 由角色自己判断是否给 user 写信。只在应用打开 / 切回前台 / 定时器醒来时判定。

import { bgSetInterval } from "./bg-timer";
import { runMailboxNightSettlement } from "./mailbox-engine";
import {
  isMailboxNightHour,
  loadMailboxSettings,
  saveMailboxSettings,
} from "./mailbox-storage";

const CHECK_INTERVAL_MS = 60_000;

export const MAILBOX_SETTINGS_UPDATED_EVENT = "mailbox-settings-updated";

let stopInterval: (() => void) | null = null;
let running = false;

function dispatchGlobalNotice(message: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("global-notice", { detail: message }));
}

export async function runMailboxTimerCheck(): Promise<void> {
  if (typeof window === "undefined" || running) return;

  const settings = loadMailboxSettings();
  if (!settings.enabled) return;
  // 没有选择参与角色时不结算，也不推进上次结算时间
  if (settings.characterIds.length === 0) return;

  const now = new Date();
  if (!isMailboxNightHour(now.getHours())) return;

  if (settings.lastSettlementAt) {
    const last = new Date(settings.lastSettlementAt).getTime();
    if (Number.isFinite(last) && now.getTime() - last < settings.intervalDays * 24 * 60 * 60 * 1000) return;
  }

  running = true;
  try {
    const created = await runMailboxNightSettlement({ now });
    saveMailboxSettings({ lastSettlementAt: new Date().toISOString() });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(MAILBOX_SETTINGS_UPDATED_EVENT));
    }
    if (created.length === 1) {
      dispatchGlobalNotice(`${created[0].characterName} 往你的信箱里投了一封信。`);
    } else if (created.length > 1) {
      dispatchGlobalNotice(`信箱里多了 ${created.length} 封新信。`);
    }
  } catch (error) {
    // 失败也记一次结算时间，避免每分钟反复请求接口；用户可以在信箱里手动让角色写信
    saveMailboxSettings({ lastSettlementAt: new Date().toISOString() });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(MAILBOX_SETTINGS_UPDATED_EVENT));
    }
    console.warn("[MailboxTimer] 夜间写信失败:", error);
  } finally {
    running = false;
  }
}

function handleVisibilityChange(): void {
  if (typeof document === "undefined" || document.visibilityState !== "visible") return;
  void runMailboxTimerCheck();
}

function handleSettingsUpdated(): void {
  void runMailboxTimerCheck();
}

export function startMailboxTimerService(): void {
  if (typeof window === "undefined" || stopInterval) return;
  stopInterval = bgSetInterval(() => { void runMailboxTimerCheck(); }, CHECK_INTERVAL_MS);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener(MAILBOX_SETTINGS_UPDATED_EVENT, handleSettingsUpdated);
  void runMailboxTimerCheck();
}

export function stopMailboxTimerService(): void {
  if (stopInterval) {
    stopInterval();
    stopInterval = null;
  }
  if (typeof window === "undefined") return;
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  window.removeEventListener(MAILBOX_SETTINGS_UPDATED_EVENT, handleSettingsUpdated);
}
