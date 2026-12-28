// 日记簿（独立 App）的本地存储：日记条目、今日小记、界面设置。
// 全部走 kv（IndexedDB），与旧「手记」的角色日记数据互不影响。

import { kvGet, kvSet, registerKvMigration } from "./kv-db";
import type { DiaryEntryBlock } from "./diary-entry-types";
import { normalizeBlocks } from "./diary-entry-utils";

export const JOURNAL_ENTRIES_KEY = "ai_phone_journal_entries_v1";
export const JOURNAL_SETTINGS_KEY = "ai_phone_journal_settings_v1";
export const JOURNAL_DAILY_KEY = "ai_phone_journal_daily_v1";
/** 角色偷看用户随笔的心声与互动记录 */
export const JOURNAL_PEEK_KEY = "ai_phone_journal_peek_v1";
/** 角色定时写日记的设置（与旧手记的定时器完全独立） */
export const JOURNAL_TIMER_KEY = "ai_phone_journal_timer_v1";
/** 已写好但还没在日记簿里查看过的角色日记 id */
export const JOURNAL_UNREAD_KEY = "ai_phone_journal_unread_v1";

export const JOURNAL_PEEK_UPDATED_EVENT = "journal-peek-updated";

registerKvMigration(JOURNAL_ENTRIES_KEY);
registerKvMigration(JOURNAL_SETTINGS_KEY);
registerKvMigration(JOURNAL_DAILY_KEY);
registerKvMigration(JOURNAL_PEEK_KEY);
registerKvMigration(JOURNAL_TIMER_KEY);
registerKvMigration(JOURNAL_UNREAD_KEY);

/** 自己写的，还是角色写的 */
export type JournalAuthor = "self" | "character";

export type JournalEntry = {
  id: string;
  title: string;
  body: string;
  /** ISO 时间字符串 */
  createdAt: string;
  updatedAt: string;
  /** 心情标签，对应设置里的 moods */
  mood?: string;
  /** 随正文生成的心情小词（角色日记用，每个不超过 4 字） */
  moods?: string[];
  /** 天气与温度（手动填写，不接外部接口） */
  weather?: string;
  temperature?: string;
  /** 角色日记的页面结构块（段落 / 引用 / 涂改 / 待办等），旧条目可能没有 */
  blocks?: DiaryEntryBlock[];
  /** 插图：data URL 或 /journal/xxx */
  image?: string;
  /** 标题下的英文小标题，如 a quiet night */
  subtitle?: string;
  /** 插图说明 */
  imageCaption?: string;
  /** 画面描述词（用于未生图时展示或后续重新生图） */
  imagePrompt?: string;
  /** 配图来源：ai=模型生成，upload=自己上传（旧数据未标记时按作者/描述推断） */
  imageSource?: "ai" | "upload";
  /** 页脚一句 */
  quote?: string;
  author: JournalAuthor;
  /** 自己（user）写随笔时所选的发表身份 */
  userIdentityId?: string;
  /** 随笔可见性：resonate=允许同世界角色共鸣；settled=只留给自己。旧数据未标记时视为 resonate。 */
  visibility?: "resonate" | "settled";
  characterId?: string;
  characterName?: string;
};

export const DEFAULT_MOODS = ["平静", "愉悦", "温暖", "安然"];

/** 写随笔页固定的常用心情标签（开心、伤心都有），自定义的另存进 settings.moods */
export const JOURNAL_MOOD_PRESETS = ["开心", "平静", "愉悦", "温暖", "安然", "难过", "失落", "委屈", "烦躁", "疲惫"];

export const WEATHER_OPTIONS = ["晴", "多云", "阴", "小雨", "雪"];

/** 今日随笔照片与背景的默认网络图片（可在界面里替换/恢复默认） */
export const DEFAULT_DAILY_PHOTO_URL = "https://i.ibb.co/bMNj2JBM/QQ-20261226080932.jpg";
export const DEFAULT_PAPER_BG_URL = "https://i.ibb.co/ZpsdCtFS/QQ-20261226080936.jpg";

/** 照片裁切：焦点位置（object-position 百分比）+ 缩放倍率 */
export type JournalPhotoCrop = {
  /** 裁切焦点横坐标（object-position，0–100） */
  x: number;
  /** 裁切焦点纵坐标（0–100） */
  y: number;
  /** 放大倍率（1–2.2） */
  zoom: number;
};

export const DEFAULT_JOURNAL_PHOTO_CROP: JournalPhotoCrop = { x: 50, y: 50, zoom: 1 };

export type JournalSettings = {
  moods: string[];
  weather: string;
  temperature: string;
  /** 是否铺水彩纸背景图 */
  usePaperBg: boolean;
  /** 是否显示随天气变化的动态效果（下雪飘雪、下雨落雨滴等） */
  weatherEffects?: boolean;
  /** 今日随笔照片：自定义图片（data URL 或网络 URL），未设置用默认图 */
  dailyPhotoUrl?: string;
  /** 今日随笔照片的裁切区域 */
  dailyPhotoCrop?: JournalPhotoCrop;
  /** 日记簿背景图：自定义图片（data URL 或网络 URL），未设置用默认图 */
  paperBgUrl?: string;
  /** 日记簿背景图的裁切区域 */
  paperBgCrop?: JournalPhotoCrop;
  /** 是否开启角色写日记自动生图 */
  enableImageGen: boolean;
  /** 可以来共鸣的角色池（characterId 列表） */
  resonancePool?: string[];
  /** 每次共鸣随机来访的角色数量 */
  resonanceCount?: number;
  /** 共鸣心声是否写入角色记忆 */
  resonanceRemember?: boolean;
  /** 外语角色写日记、写信时自动附中文译文 */
  bilingualTranslationEnabled?: boolean;
  /** 折叠中文译文：默认收起，点「中文」展开 */
  collapseBilingualTranslation?: boolean;
  /** 自定义双语提示词（留空使用默认逐段翻译提示词） */
  bilingualTranslationPrompt?: string;
};

/** 页脚金句：固定的收尾句，不随日记内容生成 */
export const JOURNAL_QUOTE_TEXT = "把今天收好，明天再出发。";

export const DEFAULT_JOURNAL_SETTINGS: JournalSettings = {
  moods: DEFAULT_MOODS,
  weather: "晴",
  temperature: "",
  usePaperBg: true,
  weatherEffects: true,
    enableImageGen: false,
    resonancePool: [],
    resonanceCount: 2,
    resonanceRemember: false,
    bilingualTranslationEnabled: true,
    collapseBilingualTranslation: true,
    bilingualTranslationPrompt: "",
};

/** 角色偷看用户随笔后的心声与互动 */
export type JournalPeekReaction = {
  id: string;
  entryId: string;
  entryTitle: string;
  characterId: string;
  characterName: string;
  premise: string;
  /** 角色第一人称观后感心声 */
  text: string;
  createdAt: string;
  /** 是否还没被 user 在某篇随笔的阅读页里看过 */
  unread?: boolean;
};

export type JournalDailyNote = { date: string; text: string };

/** 日期键：YYYY-MM-DD（按本地时区） */
export function journalDayKey(value: Date | string = new Date()): string {
  const date = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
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

function sanitizeEntry(raw: unknown): JournalEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<JournalEntry>;
  if (typeof item.id !== "string" || !item.id) return null;
  return {
    id: item.id,
    title: typeof item.title === "string" ? item.title : "",
    body: typeof item.body === "string" ? item.body : "",
    createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date().toISOString(),
    updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : new Date().toISOString(),
    mood: typeof item.mood === "string" ? item.mood.trim().slice(0, 4) : undefined,
    moods: Array.isArray(item.moods)
      ? item.moods
        .filter((word): word is string => typeof word === "string" && Boolean(word.trim()))
        .map(word => word.trim().slice(0, 4))
        .slice(0, 5)
      : undefined,
    weather: typeof item.weather === "string" ? item.weather : undefined,
    temperature: typeof item.temperature === "string" ? item.temperature : undefined,
    blocks: Array.isArray(item.blocks) && item.blocks.length > 0
      ? normalizeBlocks(item.blocks, typeof item.body === "string" ? item.body : "")
      : undefined,
    image: typeof item.image === "string" && item.image ? item.image : undefined,
    subtitle: typeof item.subtitle === "string" ? item.subtitle : undefined,
    imageCaption: typeof item.imageCaption === "string" ? item.imageCaption : undefined,
    imagePrompt: typeof item.imagePrompt === "string" ? item.imagePrompt : undefined,
    imageSource: item.imageSource === "ai" || item.imageSource === "upload" ? item.imageSource : undefined,
    quote: typeof item.quote === "string" ? item.quote : undefined,
    author: item.author === "character" ? "character" : "self",
    userIdentityId: typeof item.userIdentityId === "string" && item.userIdentityId ? item.userIdentityId : undefined,
    visibility: item.visibility === "settled" ? "settled" : item.visibility === "resonate" ? "resonate" : undefined,
    characterId: typeof item.characterId === "string" ? item.characterId : undefined,
    characterName: typeof item.characterName === "string" ? item.characterName : undefined,
  };
}

export function loadJournalEntries(): JournalEntry[] {
  const raw = readJson<unknown[]>(JOURNAL_ENTRIES_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map(sanitizeEntry)
    .filter((item): item is JournalEntry => Boolean(item))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function saveJournalEntries(entries: JournalEntry[]): void {
  writeJson(JOURNAL_ENTRIES_KEY, entries);
}

export function createJournalEntry(input: Omit<JournalEntry, "id" | "createdAt" | "updatedAt"> & { createdAt?: string }): JournalEntry {
  const now = new Date().toISOString();
  return {
    ...input,
    id: `journal_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
    createdAt: input.createdAt ?? now,
    updatedAt: now,
  };
}

/** 新增或按 id 覆盖 */
export function upsertJournalEntry(entry: JournalEntry): void {
  const entries = loadJournalEntries();
  const exists = entries.some(item => item.id === entry.id);
  const next = exists
    ? entries.map(item => (item.id === entry.id ? { ...entry, updatedAt: new Date().toISOString() } : item))
    : [entry, ...entries];
  saveJournalEntries(next);
  // 新写好的角色日记默认未读，直到用户点开阅读
  if (!exists && entry.author === "character") markJournalEntryUnread(entry.id);
  if (typeof window !== "undefined") window.dispatchEvent(new Event("journal-entries-changed"));
}

export function deleteJournalEntry(id: string): void {
  saveJournalEntries(loadJournalEntries().filter(item => item.id !== id));
  markJournalEntryRead(id);
}

/** 未读角色日记 id 列表 */
export function loadJournalUnreadIds(): string[] {
  const raw = readJson<unknown[]>(JOURNAL_UNREAD_KEY, []);
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(
    raw.filter((id): id is string => typeof id === "string" && Boolean(id)),
  ));
}

function saveJournalUnreadIds(ids: string[]): void {
  writeJson(JOURNAL_UNREAD_KEY, Array.from(new Set(ids)));
  if (typeof window !== "undefined") window.dispatchEvent(new Event("journal-unread-changed"));
}

export function markJournalEntryUnread(id: string): void {
  if (!id) return;
  const ids = loadJournalUnreadIds();
  if (ids.includes(id)) return;
  saveJournalUnreadIds([id, ...ids]);
}

export function markJournalEntryRead(id: string): void {
  if (!id) return;
  const ids = loadJournalUnreadIds();
  if (!ids.includes(id)) return;
  saveJournalUnreadIds(ids.filter(item => item !== id));
}

function sanitizeJournalPhotoCrop(raw: unknown): JournalPhotoCrop | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const item = raw as Partial<JournalPhotoCrop>;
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

export function loadJournalSettings(): JournalSettings {
  const raw = readJson<Partial<JournalSettings>>(JOURNAL_SETTINGS_KEY, {});
  const moods = Array.isArray(raw.moods)
    ? Array.from(new Set(raw.moods
      .filter((mood): mood is string => typeof mood === "string" && Boolean(mood.trim()))
      .map(mood => mood.trim().slice(0, 4))))
      .slice(0, 24)
    : DEFAULT_MOODS;
  return {
    moods: moods.length > 0 ? moods : DEFAULT_MOODS,
    weather: typeof raw.weather === "string" && raw.weather ? raw.weather : DEFAULT_JOURNAL_SETTINGS.weather,
    temperature: typeof raw.temperature === "string" ? raw.temperature : DEFAULT_JOURNAL_SETTINGS.temperature,
    usePaperBg: raw.usePaperBg !== false,
    weatherEffects: raw.weatherEffects !== false,
    dailyPhotoUrl: typeof raw.dailyPhotoUrl === "string" && raw.dailyPhotoUrl.trim() ? raw.dailyPhotoUrl.trim() : undefined,
    dailyPhotoCrop: sanitizeJournalPhotoCrop(raw.dailyPhotoCrop),
    paperBgUrl: typeof raw.paperBgUrl === "string" && raw.paperBgUrl.trim() ? raw.paperBgUrl.trim() : undefined,
    paperBgCrop: sanitizeJournalPhotoCrop(raw.paperBgCrop),
    enableImageGen: raw.enableImageGen === true,
    resonancePool: Array.isArray(raw.resonancePool)
      ? raw.resonancePool.filter((id): id is string => typeof id === "string" && Boolean(id))
      : [],
    resonanceCount: typeof raw.resonanceCount === "number" && Number.isFinite(raw.resonanceCount)
      ? Math.min(99, Math.max(1, Math.round(raw.resonanceCount)))
      : 2,
    resonanceRemember: raw.resonanceRemember === true,
    bilingualTranslationEnabled: raw.bilingualTranslationEnabled !== false,
    collapseBilingualTranslation: raw.collapseBilingualTranslation !== false,
    bilingualTranslationPrompt: typeof raw.bilingualTranslationPrompt === "string" ? raw.bilingualTranslationPrompt : "",
  };
}

export function saveJournalSettings(patch: Partial<JournalSettings>): JournalSettings {
  const next = { ...loadJournalSettings(), ...patch };
  writeJson(JOURNAL_SETTINGS_KEY, next);
  return loadJournalSettings();
}

function sanitizePeekReaction(raw: unknown): JournalPeekReaction | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<JournalPeekReaction>;
  if (typeof item.id !== "string" || !item.id || typeof item.entryId !== "string" || !item.entryId) return null;
  return {
    id: item.id,
    entryId: item.entryId,
    entryTitle: typeof item.entryTitle === "string" ? item.entryTitle : "未命名随笔",
    characterId: typeof item.characterId === "string" ? item.characterId : "",
    characterName: typeof item.characterName === "string" ? item.characterName : "角色",
    premise: typeof item.premise === "string" ? item.premise : "",
    text: typeof item.text === "string" ? item.text : "",
    createdAt: typeof item.createdAt === "string" ? item.createdAt : new Date().toISOString(),
    unread: item.unread === true,
  };
}

export function createJournalPeekReactionId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `journal_peek_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function loadJournalPeekReactions(): JournalPeekReaction[] {
  const raw = readJson<unknown[]>(JOURNAL_PEEK_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map(sanitizePeekReaction)
    .filter((item): item is JournalPeekReaction => Boolean(item))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function upsertJournalPeekReaction(reaction: JournalPeekReaction): JournalPeekReaction[] {
  const list = loadJournalPeekReactions();
  const existing = list.find(item => item.id === reaction.id);
  // 新收到的共鸣默认未读；同一 id 重复保存时保留原来的已读状态
  const nextReaction: JournalPeekReaction = {
    ...reaction,
    unread: reaction.unread ?? existing?.unread ?? true,
  };
  const next = existing
    ? list.map(item => (item.id === reaction.id ? nextReaction : item))
    : [nextReaction, ...list];
  writeJson(JOURNAL_PEEK_KEY, next);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(JOURNAL_PEEK_UPDATED_EVENT));
  return next;
}

/** 打开某篇随笔阅读页后，把这篇随笔下所有共鸣心声标为已读 */
export function markJournalEntryPeekRead(entryId: string): void {
  if (!entryId) return;
  const list = loadJournalPeekReactions();
  if (!list.some(item => item.entryId === entryId && item.unread)) return;
  const next = list.map(item => (
    item.entryId === entryId && item.unread ? { ...item, unread: false } : item
  ));
  writeJson(JOURNAL_PEEK_KEY, next);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(JOURNAL_PEEK_UPDATED_EVENT));
}

export function deleteJournalPeekReactionsForEntry(entryId: string): void {
  writeJson(JOURNAL_PEEK_KEY, loadJournalPeekReactions().filter(item => item.entryId !== entryId));
  if (typeof window !== "undefined") window.dispatchEvent(new Event(JOURNAL_PEEK_UPDATED_EVENT));
}

/** 今日小记默认正文（首次打开时展示，可直接编辑） */
export const DEFAULT_DAILY_NOTE = "今天的阳光很温柔，照在身上暖暖的。\n做了很多小事，却依然觉得很满足。\n生活大概就是这样，平凡而闪闪发光。";

/** 今日小记：按日期存一段随手记 */
export function loadJournalDaily(dateKey: string): string {
  const map = readJson<Record<string, string>>(JOURNAL_DAILY_KEY, {});
  const value = map && typeof map === "object" ? map[dateKey] : "";
  return typeof value === "string" && value ? value : DEFAULT_DAILY_NOTE;
}

export function saveJournalDaily(dateKey: string, text: string): void {
  const map = readJson<Record<string, string>>(JOURNAL_DAILY_KEY, {});
  const next: Record<string, string> = map && typeof map === "object" ? { ...map } : {};
  if (text.trim()) next[dateKey] = text;
  else delete next[dateKey];
  writeJson(JOURNAL_DAILY_KEY, next);
}

/* ── 角色定时写日记 ─────────────────────────────────────────── */

/** interval：每隔 N 小时；daily：每天固定时刻 */
export type JournalTimerMode = "interval" | "daily";

export type JournalTimerSettings = {
  enabled: boolean;
  /** 参与定时的角色；空数组表示未选择任何角色 */
  characterIds: string[];
  mode: JournalTimerMode;
  /** interval 模式：间隔小时数（1–24） */
  intervalHours: number;
  /** daily 模式：HH:MM */
  dailyTime: string;
  /** 错过时间点后补写一次 */
  backfill: boolean;
  /** 每个角色上次生成的时间（ISO） */
  lastRunAtByCharacter: Record<string, string>;
  /** 每个角色上次生成的日期键（YYYY-MM-DD），用于「每天最多一篇」 */
  lastDayByCharacter: Record<string, string>;
  /** 多人同时到点时的错峰排队时间（ISO）；到点后按间隔逐个生成 */
  pendingRunAtByCharacter: Record<string, string>;
};

export const DEFAULT_JOURNAL_TIMER: JournalTimerSettings = {
  enabled: false,
  characterIds: [],
  mode: "daily",
  intervalHours: 24,
  dailyTime: "21:00",
  backfill: true,
  lastRunAtByCharacter: {},
  lastDayByCharacter: {},
  pendingRunAtByCharacter: {},
};

export function loadJournalTimer(): JournalTimerSettings {
  const raw = readJson<Partial<JournalTimerSettings>>(JOURNAL_TIMER_KEY, {});
  const mode: JournalTimerMode = raw.mode === "interval" ? "interval" : "daily";
  const hours = Number(raw.intervalHours);
  const dailyTime = typeof raw.dailyTime === "string" && /^\d{1,2}:\d{2}$/.test(raw.dailyTime)
    ? raw.dailyTime
    : DEFAULT_JOURNAL_TIMER.dailyTime;
  return {
    enabled: raw.enabled === true,
    characterIds: Array.isArray(raw.characterIds)
      ? raw.characterIds.filter((id): id is string => typeof id === "string" && Boolean(id))
      : [],
    mode,
    intervalHours: Number.isFinite(hours) ? Math.min(24, Math.max(1, Math.round(hours))) : DEFAULT_JOURNAL_TIMER.intervalHours,
    dailyTime,
    backfill: raw.backfill !== false,
    lastRunAtByCharacter: raw.lastRunAtByCharacter && typeof raw.lastRunAtByCharacter === "object"
      ? { ...raw.lastRunAtByCharacter }
      : {},
    lastDayByCharacter: raw.lastDayByCharacter && typeof raw.lastDayByCharacter === "object"
      ? { ...raw.lastDayByCharacter }
      : {},
    pendingRunAtByCharacter: raw.pendingRunAtByCharacter && typeof raw.pendingRunAtByCharacter === "object"
      ? { ...raw.pendingRunAtByCharacter }
      : {},
  };
}

export function saveJournalTimer(patch: Partial<JournalTimerSettings>): JournalTimerSettings {
  const next = { ...loadJournalTimer(), ...patch };
  writeJson(JOURNAL_TIMER_KEY, next);
  return next;
}

/** 角色写完一篇日记后更新定时记录：间隔模式以这篇的时间重新计时，并清掉该角色旧的待写排队 */
export function recordCharacterJournalWritten(characterId: string, at: string | Date): JournalTimerSettings {
  const when = typeof at === "string" ? new Date(at) : at;
  const stamp = Number.isNaN(when.getTime()) ? new Date().toISOString() : when.toISOString();
  const day = journalDayKey(stamp);
  const latest = loadJournalTimer();
  const pending = { ...(latest.pendingRunAtByCharacter ?? {}) };
  delete pending[characterId];
  return saveJournalTimer({
    ...latest,
    lastRunAtByCharacter: {
      ...latest.lastRunAtByCharacter,
      [characterId]: stamp,
    },
    lastDayByCharacter: {
      ...latest.lastDayByCharacter,
      [characterId]: day,
    },
    pendingRunAtByCharacter: pending,
  });
}
