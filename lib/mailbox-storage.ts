// 信箱（独立 App）的本地存储：角色寄来的信、信箱设置。
// 全部走 kv（IndexedDB），与日记簿的日记/随笔数据互不影响。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import { deleteManualShortMemoriesByIds } from "./short-term-memory-records";

export const MAILBOX_LETTERS_KEY = "ai_phone_mailbox_letters_v1";
export const MAILBOX_SETTINGS_KEY = "ai_phone_mailbox_settings_v1";

export const MAILBOX_UPDATED_EVENT = "mailbox-updated";

registerKvMigration(MAILBOX_LETTERS_KEY);
registerKvMigration(MAILBOX_SETTINGS_KEY);

/** 夜里允许结算的小时区间：22:00 – 次日 03:00 */
export const MAILBOX_NIGHT_START_HOUR = 22;
export const MAILBOX_NIGHT_END_HOUR = 3;

export function isMailboxNightHour(hour: number): boolean {
  return hour >= MAILBOX_NIGHT_START_HOUR || hour < MAILBOX_NIGHT_END_HOUR;
}

export type MailboxLetterTrigger = "night" | "manual";

export type MailboxLetter = {
  id: string;
  characterId: string;
  characterName: string;
  title: string;
  /** 称呼，如「给亲爱的你：」 */
  salutation: string;
  /** 正文，段落之间用 \n\n 分隔 */
  body: string;
  /** 落款 */
  signature: string;
  /** 落款日期/寄出时间（ISO） */
  createdAt: string;
  readAt?: string;
  /** night=夜里自动结算写出；manual=用户手动让角色写 */
  trigger: MailboxLetterTrigger;
};

export type MailboxPhotoCrop = {
  /** 裁切焦点横坐标（object-position，0–100） */
  x: number;
  /** 裁切焦点纵坐标（0–100） */
  y: number;
  /** 放大倍率（1–2.2） */
  zoom: number;
};

export const DEFAULT_MAILBOX_PHOTO_CROP: MailboxPhotoCrop = { x: 50, y: 50, zoom: 1 };

export type MailboxSettings = {
  enabled: boolean;
  /** 每隔多少天的夜里结算一次（1–60） */
  intervalDays: number;
  /** 每个角色每月最多自动写几封（1–10） */
  monthlyLimit: number;
  /** 可参与夜间自动写信的角色 id；空数组表示未选择任何角色 */
  characterIds: string[];
  /** 信集封面 / 侧边照片；留空时使用默认图 */
  bookCoverUrl?: string;
  bookSideUrl?: string;
  /** 信集照片的裁切焦点与缩放 */
  bookCoverCrop?: MailboxPhotoCrop;
  bookSideCrop?: MailboxPhotoCrop;
  /** 上一次完成夜间结算的时间（ISO） */
  lastSettlementAt?: string;
};

export const DEFAULT_MAILBOX_SETTINGS: MailboxSettings = {
  enabled: true,
  intervalDays: 7,
  monthlyLimit: 2,
  characterIds: [],
};

function sanitizeImageUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const url = raw.trim();
  return /^(https?:\/\/|data:image\/|\/)/i.test(url) ? url : undefined;
}

function sanitizePhotoCrop(raw: unknown): MailboxPhotoCrop | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const item = raw as Partial<MailboxPhotoCrop>;
  const x = Number(item.x);
  const y = Number(item.y);
  const zoom = Number(item.zoom);
  if (!Number.isFinite(x) && !Number.isFinite(y) && !Number.isFinite(zoom)) return undefined;
  return {
    x: Math.min(100, Math.max(0, Number.isFinite(x) ? x : 50)),
    y: Math.min(100, Math.max(0, Number.isFinite(y) ? y : 50)),
    zoom: Math.min(2.2, Math.max(1, Number.isFinite(zoom) ? zoom : 1)),
  };
}

function sanitizeCharacterIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(
    raw
      .map(id => (typeof id === "string" ? id.trim() : ""))
      .filter(Boolean),
  ));
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = kvGet(key);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    kvSet(key, JSON.stringify(value));
  } catch {
    // 存不下时静默失败，界面仍可用
  }
}

export function createMailboxLetterId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `mailbox_letter_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function sanitizeLetter(raw: unknown): MailboxLetter | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<MailboxLetter>;
  if (typeof item.id !== "string" || !item.id) return null;
  if (typeof item.body !== "string" || !item.body.trim()) return null;
  return {
    id: item.id,
    characterId: typeof item.characterId === "string" ? item.characterId : "",
    characterName: typeof item.characterName === "string" && item.characterName.trim() ? item.characterName.trim() : "角色",
    title: typeof item.title === "string" ? item.title.trim().slice(0, 80) : "",
    salutation: typeof item.salutation === "string" ? item.salutation.trim().slice(0, 80) : "",
    body: item.body.replace(/\r\n/g, "\n").trim(),
    signature: typeof item.signature === "string" ? item.signature.trim().slice(0, 80) : "",
    createdAt: typeof item.createdAt === "string" && item.createdAt ? item.createdAt : new Date().toISOString(),
    readAt: typeof item.readAt === "string" && item.readAt ? item.readAt : undefined,
    trigger: item.trigger === "manual" ? "manual" : "night",
  };
}

export function loadMailboxLetters(): MailboxLetter[] {
  const raw = readJson<unknown[]>(MAILBOX_LETTERS_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map(sanitizeLetter)
    .filter((item): item is MailboxLetter => Boolean(item))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function saveMailboxLetters(letters: MailboxLetter[]): void {
  writeJson(MAILBOX_LETTERS_KEY, letters);
}

function notifyLettersUpdated(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(MAILBOX_UPDATED_EVENT));
}

export function addMailboxLetter(letter: MailboxLetter): MailboxLetter[] {
  const next = [letter, ...loadMailboxLetters()];
  saveMailboxLetters(next);
  notifyLettersUpdated();
  return next;
}

export function updateMailboxLetter(id: string, patch: Partial<MailboxLetter>): MailboxLetter[] {
  const next = loadMailboxLetters().map(item => (item.id === id ? { ...item, ...patch, id } : item));
  saveMailboxLetters(next);
  notifyLettersUpdated();
  return next;
}

export function deleteMailboxLetter(id: string): MailboxLetter[] {
  const letters = loadMailboxLetters();
  const target = letters.find(item => item.id === id);
  const next = letters.filter(item => item.id !== id);
  saveMailboxLetters(next);
  notifyLettersUpdated();
  // 信件删除后，同时清掉角色短期记忆里为这封信写入的内容
  if (target?.characterId) deleteManualShortMemoriesByIds(target.characterId, [`mailbox_letter_${id}`]);
  return next;
}

export function markMailboxLetterRead(id: string): MailboxLetter[] {
  const target = loadMailboxLetters().find(item => item.id === id);
  if (!target || target.readAt) return loadMailboxLetters();
  return updateMailboxLetter(id, { readAt: new Date().toISOString() });
}

/** 某角色在指定月份（本地时区）已收到几封「夜间自动」写信 */
export function countNightLettersInMonth(characterId: string, now: Date, letters = loadMailboxLetters()): number {
  const year = now.getFullYear();
  const month = now.getMonth();
  return letters.filter(letter => {
    if (letter.characterId !== characterId || letter.trigger !== "night") return false;
    const date = new Date(letter.createdAt);
    return !Number.isNaN(date.getTime()) && date.getFullYear() === year && date.getMonth() === month;
  }).length;
}

export function loadMailboxSettings(): MailboxSettings {
  const raw = readJson<Partial<MailboxSettings>>(MAILBOX_SETTINGS_KEY, {});
  const interval = Number(raw.intervalDays);
  const limit = Number(raw.monthlyLimit);
  return {
    enabled: raw.enabled !== false,
    intervalDays: Number.isFinite(interval) ? Math.min(60, Math.max(1, Math.round(interval))) : DEFAULT_MAILBOX_SETTINGS.intervalDays,
    monthlyLimit: Number.isFinite(limit) ? Math.min(10, Math.max(1, Math.round(limit))) : DEFAULT_MAILBOX_SETTINGS.monthlyLimit,
    characterIds: sanitizeCharacterIds(raw.characterIds),
    bookCoverUrl: sanitizeImageUrl(raw.bookCoverUrl),
    bookSideUrl: sanitizeImageUrl(raw.bookSideUrl),
    bookCoverCrop: sanitizePhotoCrop(raw.bookCoverCrop),
    bookSideCrop: sanitizePhotoCrop(raw.bookSideCrop),
    lastSettlementAt: typeof raw.lastSettlementAt === "string" && raw.lastSettlementAt ? raw.lastSettlementAt : undefined,
  };
}

export function saveMailboxSettings(patch: Partial<MailboxSettings>): MailboxSettings {
  const merged = { ...loadMailboxSettings(), ...patch };
  const interval = Number(merged.intervalDays);
  const limit = Number(merged.monthlyLimit);
  const next: MailboxSettings = {
    enabled: merged.enabled !== false,
    intervalDays: Number.isFinite(interval) ? Math.min(60, Math.max(1, Math.round(interval))) : DEFAULT_MAILBOX_SETTINGS.intervalDays,
    monthlyLimit: Number.isFinite(limit) ? Math.min(10, Math.max(1, Math.round(limit))) : DEFAULT_MAILBOX_SETTINGS.monthlyLimit,
    characterIds: sanitizeCharacterIds(merged.characterIds),
    bookCoverUrl: sanitizeImageUrl(merged.bookCoverUrl),
    bookSideUrl: sanitizeImageUrl(merged.bookSideUrl),
    bookCoverCrop: sanitizePhotoCrop(merged.bookCoverCrop),
    bookSideCrop: sanitizePhotoCrop(merged.bookSideCrop),
    lastSettlementAt: typeof merged.lastSettlementAt === "string" && merged.lastSettlementAt ? merged.lastSettlementAt : undefined,
  };
  writeJson(MAILBOX_SETTINGS_KEY, next);
  return next;
}
