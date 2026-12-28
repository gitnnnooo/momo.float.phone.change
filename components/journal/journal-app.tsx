"use client";

// 日记簿：独立的手账风日记 App（首页时间轴 / 角色日记 / 我的随笔 / 设置 + 正文与写作页）。

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import {
  BookOpen,
  CalendarDays,
  ChevronLeft,
  CloudSun,
  Flower,
  Heart,
  House,
  ImagePlus,
  Mail,
  Moon,
  PenLine,
  Plus,
  RotateCcw,
  Settings,
  Smile,
  Sprout,
  Sun,
  Trash2,
  UserRound,
} from "lucide-react";
import { ThermometerSimple } from "@phosphor-icons/react";

import { ChatScopeSwitcher } from "@/components/chat/chat-scope-switcher";
import { loadCharacters } from "@/lib/character-storage";
import { useDiaryGenerating } from "@/lib/diary-generating-tracker";
import { beginManualJournalWrite, endManualJournalWrite, forgetJournalEntryMemories, forgetJournalResonanceMemories, generateImageForJournal, isJournalImageGenerationEnabled, pruneOrphanJournalMemories, writeCharacterJournal } from "@/lib/journal-engine";
import {
  JOURNAL_RESONANCE_PREMISE,
  generateJournalResonanceVoices,
  journalPeekEntryTitle,
  saveJournalPeekReaction,
} from "@/lib/journal-peek-engine";
import { compressImageFile } from "@/lib/journal-image";
import { DEFAULT_JOURNAL_BILINGUAL_PROMPT } from "@/lib/bilingual-prompt-defaults";
import { CachedImage, useCachedImageUrl } from "@/lib/use-cached-image";
import {
  DEFAULT_DAILY_PHOTO_URL,
  DEFAULT_JOURNAL_PHOTO_CROP,
  DEFAULT_PAPER_BG_URL,
  DEFAULT_DAILY_NOTE,
  JOURNAL_MOOD_PRESETS,
  JOURNAL_PEEK_UPDATED_EVENT,
  createJournalEntry,
  createJournalPeekReactionId,
  deleteJournalEntry,
  deleteJournalPeekReactionsForEntry,
  journalDayKey,
  loadJournalDaily,
  loadJournalEntries,
  loadJournalPeekReactions,
  loadJournalSettings,
  loadJournalTimer,
  loadJournalUnreadIds,
  markJournalEntryPeekRead,
  markJournalEntryRead,
  saveJournalDaily,
  saveJournalSettings,
  saveJournalTimer,
  upsertJournalEntry,
  type JournalEntry,
  type JournalPeekReaction,
  type JournalPhotoCrop,
  type JournalSettings,
  type JournalTimerSettings,
} from "@/lib/journal-storage";
import { computeJournalTimerBaseline, JOURNAL_ENTRIES_UPDATED_EVENT, JOURNAL_TIMER_UPDATED_EVENT } from "@/lib/journal-timer-service";
import {
  DEFAULT_CHAT_SCOPE,
  characterMatchesChatScope,
  normalizeChatScope,
  resolveChatScopeCharacterIds,
  resolveChatScopeUserIdentity,
  type ChatScopeState,
} from "@/lib/chat-scope-storage";
import { loadUserIdentities } from "@/lib/settings-storage";
import { getCharacterWorldGroupId, loadCharacterWorldGroups } from "@/lib/character-world-storage";
import { refreshRealCityWeather } from "@/lib/world-state-weather";
import { CITY_WEATHER_UPDATED_EVENT } from "@/lib/world-weather-city-store";
import {
  WEATHER_BOOKMARKS_UPDATED_EVENT,
  WEATHER_CHARACTER_MAP_UPDATED_EVENT,
  WEATHER_WORLD_MAP_UPDATED_EVENT,
  resolveWorldModuleWeather,
  resolveWorldWeatherCity,
} from "@/lib/weather-resource-store";

import { JournalReadView, JournalWriteView, type JournalDraft } from "./journal-entry-view";
import { MailboxApp, type MailboxAppHandle, type MailboxReaderState } from "@/components/mailbox/mailbox-app";
import { loadMailboxLetters, MAILBOX_UPDATED_EVENT } from "@/lib/mailbox-storage";
import { JournalWeatherEffects } from "./journal-weather-effects";
import { JournalEssaysView, JournalMineView, TimelineRow } from "./journal-side-pages";
import { JournalImageManager } from "./journal-image-manager";
import {
  dateLineLabel,
  monthEnglish,
  monthGroupLabel,
  seasonCapsuleLabel,
  seasonLabel,
} from "./journal-utils";

type JournalTab = "home" | "list" | "essays" | "mailbox" | "mine";

type JournalView =
  | { type: "read"; id: string }
  | { type: "write"; id?: string }
  | null;

/** 照片裁切展示：焦点位置 + 缩放倍率 */
function photoCropStyle(crop: JournalPhotoCrop): CSSProperties {
  return {
    objectPosition: `${crop.x}% ${crop.y}%`,
    transform: `scale(${crop.zoom})`,
  };
}

/** user 随笔按聊天身份/世界过滤：选了身份只看该身份发表的；旧随笔没标记身份的照常显示 */
function selfEntryMatchesChatScope(entry: JournalEntry, scope: ChatScopeState): boolean {
  if (!scope.userIdentityId && !scope.worldId) return true;
  if (scope.userIdentityId) {
    return !entry.userIdentityId || entry.userIdentityId === scope.userIdentityId;
  }
  if (!entry.userIdentityId) return true;
  const identity = loadUserIdentities().find(item => item.id === entry.userIdentityId);
  if (!identity?.worldIds?.length) return true;
  return Boolean(scope.worldId && identity.worldIds.includes(scope.worldId));
}

type JournalWeatherInfo = {
  text: string;
  temp: number;
  worldName: string;
  city: string;
};

/** 日记簿天气统一取自资源库「天气」：角色映射城市优先，其次收藏/已缓存城市。 */
function readJournalWeather(worldId: string | null): JournalWeatherInfo | null {
  const group = worldId ? loadCharacterWorldGroups().find(item => item.id === worldId) ?? null : null;
  const weather = resolveWorldModuleWeather(group);
  if (!weather) return null;
  return {
    text: weather.text,
    temp: weather.temp,
    city: weather.city,
    worldName: group?.name || "",
  };
}

/** 触发行情城市天气刷新（缓存 1 小时内不会重复请求），结果通过城市天气事件回流。 */
function refreshJournalWeather(worldId: string | null): void {
  const group = worldId ? loadCharacterWorldGroups().find(item => item.id === worldId) ?? null : null;
  const city = resolveWorldWeatherCity(group);
  if (city) void refreshRealCityWeather(city).catch(() => {});
}

/** 天气跟随的世界：选身份 → 该身份最新有日记动态的世界；选世界 → 直接用；全部 → 最新角色日记的世界 */
function resolveWeatherWorldId(entries: JournalEntry[], scope: ChatScopeState): string | null {
  if (scope.userIdentityId) {
    const identity = loadUserIdentities().find(item => item.id === scope.userIdentityId);
    const worldIds = identity?.worldIds?.length ? identity.worldIds : null;
    if (!worldIds) return null;
    for (const entry of entries) {
      if (entry.author !== "character" || !entry.characterId) continue;
      const worldId = getCharacterWorldGroupId(entry.characterId);
      if (worldId && worldIds.includes(worldId)) return worldId;
    }
    return worldIds[0];
  }
  if (scope.worldId) return scope.worldId;
  const latest = entries.find(entry => entry.author === "character" && entry.characterId);
  return latest?.characterId ? getCharacterWorldGroupId(latest.characterId) : null;
}

export function JournalApp({ onClose, onNotice }: { onClose: () => void; onNotice?: (message: string) => void }) {
  const [tab, setTab] = useState<JournalTab>("home");
  const [entries, setEntries] = useState<JournalEntry[]>(() => loadJournalEntries());
  /** 已写好但还没点开阅读的角色日记 id */
  const [unreadJournalIds, setUnreadJournalIds] = useState<string[]>(() => loadJournalUnreadIds());
  const [settings, setSettings] = useState<JournalSettings>(() => loadJournalSettings());
  // 网络图片第一次取回后缓存在本地，之后进入应用直接读本地副本，不再重复下载
  const paperBgSrc = useCachedImageUrl(settings.paperBgUrl?.trim() || DEFAULT_PAPER_BG_URL);
  const dailyPhotoSrc = useCachedImageUrl(settings.dailyPhotoUrl?.trim() || DEFAULT_DAILY_PHOTO_URL);
  const [timer, setTimer] = useState<JournalTimerSettings>(() => loadJournalTimer());
  /** 设置页「图片管理」子页 */
  const [imageManagerOpen, setImageManagerOpen] = useState(false);
  /** 日记簿有独立的筛选状态：每次进入首页默认「全部」，不继承聊天室当前面具 */
  const [scope, setScope] = useState<ChatScopeState>(DEFAULT_CHAT_SCOPE);
  const [view, setView] = useState<JournalView>(null);
  /** 信箱标签页：当前是否在阅读某封信（顶栏返回与标题跟随） */
  const [mailboxReader, setMailboxReader] = useState<MailboxReaderState>({ open: false });
  const mailboxRef = useRef<MailboxAppHandle | null>(null);
  const handleMailboxReaderChange = useCallback((state: MailboxReaderState) => {
    setMailboxReader(prev => (prev.open === state.open && prev.characterName === state.characterName ? prev : state));
  }, []);
  /** 底栏「信箱」未读信件角标：跟随日记簿首页的身份/世界筛选 */
  const countMailboxUnread = useCallback((currentScope: ChatScopeState) => {
    const allowed = resolveChatScopeCharacterIds(currentScope);
    return loadMailboxLetters().filter(letter => (
      !letter.readAt && (!allowed || allowed.has(letter.characterId))
    )).length;
  }, []);
  const [mailboxUnreadCount, setMailboxUnreadCount] = useState(() => countMailboxUnread(DEFAULT_CHAT_SCOPE));
  useEffect(() => {
    const refresh = () => setMailboxUnreadCount(countMailboxUnread(scope));
    refresh();
    window.addEventListener(MAILBOX_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(MAILBOX_UPDATED_EVENT, refresh);
  }, [countMailboxUnread, scope]);
  const [daily, setDaily] = useState<string>(() => loadJournalDaily(journalDayKey()) || DEFAULT_DAILY_NOTE);
  const [generating, setGenerating] = useState(false);
  const trackedGeneratingIds = useDiaryGenerating();
  const writerBusy = generating || trackedGeneratingIds.length > 0;
  // 「日记」页按角色筛选：null 表示全部
  const [authorFilter, setAuthorFilter] = useState<string | null>(null);
  const [reactions, setReactions] = useState<JournalPeekReaction[]>(() => loadJournalPeekReactions());
  /** 「日记」页的记录今天：角色多选弹窗 */
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  /** 今日随笔照片：点击更换（上传 / URL / 恢复默认 / 裁切） */
  const [photoEditorOpen, setPhotoEditorOpen] = useState(false);
  const [photoUrlInput, setPhotoUrlInput] = useState("");
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const [photoCrop, setPhotoCrop] = useState<JournalPhotoCrop>(DEFAULT_JOURNAL_PHOTO_CROP);
  const photoFileRef = useRef<HTMLInputElement>(null);
  /** 背景图片：点击「背景」打开更换弹窗 */
  const [bgEditorOpen, setBgEditorOpen] = useState(false);
  const [bgUrlInput, setBgUrlInput] = useState("");
  const [bgBusy, setBgBusy] = useState(false);
  const [bgError, setBgError] = useState("");
  const [bgCrop, setBgCrop] = useState<JournalPhotoCrop>(DEFAULT_JOURNAL_PHOTO_CROP);
  const [bgPreviewRatio, setBgPreviewRatio] = useState(390 / 844);
  /** 双语提示词编辑弹窗 */
  const [bilingualPromptOpen, setBilingualPromptOpen] = useState(false);
  const [bilingualPromptDraft, setBilingualPromptDraft] = useState(DEFAULT_JOURNAL_BILINGUAL_PROMPT);
  const bgFileRef = useRef<HTMLInputElement>(null);
  const appRef = useRef<HTMLElement>(null);
  /** 拖动预览图选择裁切焦点：照片与背景共用 */
  const cropDragRef = useRef<{
    x: number;
    y: number;
    startCrop: JournalPhotoCrop;
    setCrop: (crop: JournalPhotoCrop) => void;
  } | null>(null);
  const handleCropPointerDown = useCallback((
    event: ReactPointerEvent<HTMLDivElement>,
    current: JournalPhotoCrop,
    setCrop: (crop: JournalPhotoCrop) => void,
  ) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    cropDragRef.current = { x: event.clientX, y: event.clientY, startCrop: current, setCrop };
  }, []);
  const handleCropPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = cropDragRef.current;
    if (!drag) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const img = event.currentTarget.querySelector("img");
    const naturalW = img?.naturalWidth ?? 0;
    const naturalH = img?.naturalHeight ?? 0;
    // 按 cover 后的实际溢出量换算拖动距离，让预览里拖动与画面移动 1:1
    const hasNaturalSize = naturalW > 0 && naturalH > 0;
    const coverScale = hasNaturalSize
      ? Math.max(rect.width / naturalW, rect.height / naturalH)
      : 1;
    const overflowX = (hasNaturalSize
      ? Math.max(1, naturalW * coverScale - rect.width)
      : rect.width) * drag.startCrop.zoom;
    const overflowY = (hasNaturalSize
      ? Math.max(1, naturalH * coverScale - rect.height)
      : rect.height) * drag.startCrop.zoom;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const nextX = Math.min(100, Math.max(0, drag.startCrop.x - (dx / overflowX) * 100));
    const nextY = Math.min(100, Math.max(0, drag.startCrop.y - (dy / overflowY) * 100));
    drag.setCrop({ ...drag.startCrop, x: nextX, y: nextY });
  }, []);
  const handleCropPointerUp = useCallback(() => {
    cropDragRef.current = null;
  }, []);
  /** 定时器写完后刷新列表（本组件的 state 不会自动跟着变） */
  const noticeRef = useRef(onNotice);
  noticeRef.current = onNotice;

  const readingEntry = view?.type === "read" ? entries.find(item => item.id === view.id) ?? null : null;
  const editingEntry = view?.type === "write" && view.id ? entries.find(item => item.id === view.id) ?? null : null;

  // 进入阅读/写作视图前记住列表滚动位置，返回后恢复，避免跳回顶部
  const scrollRef = useRef<HTMLDivElement>(null);
  const savedScrollRef = useRef(0);
  const openView = useCallback((next: NonNullable<JournalView>) => {
    savedScrollRef.current = scrollRef.current?.scrollTop ?? 0;
    // 点开阅读即视为已查看这篇日记
    if (next.type === "read") markJournalEntryRead(next.id);
    setView(next);
  }, []);

  useEffect(() => {
    if (view !== null || savedScrollRef.current <= 0 || !scrollRef.current) return;
    const el = scrollRef.current;
    const top = savedScrollRef.current;
    savedScrollRef.current = 0;
    // 等列表渲染完成（两帧）再恢复，图片加载导致的高度变化可接受
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.scrollTop = Math.min(top, Math.max(0, el.scrollHeight - el.clientHeight));
    }));
  }, [view]);

  // 定时器（或别处）写了新日记 → 刷新列表与未读角标
  useEffect(() => {
    const refresh = () => {
      setEntries(loadJournalEntries());
      setUnreadJournalIds(loadJournalUnreadIds());
    };
    const refreshUnread = () => setUnreadJournalIds(loadJournalUnreadIds());
    window.addEventListener(JOURNAL_ENTRIES_UPDATED_EVENT, refresh);
    window.addEventListener("journal-entries-changed", refresh);
    window.addEventListener("journal-unread-changed", refreshUnread);
    return () => {
      window.removeEventListener(JOURNAL_ENTRIES_UPDATED_EVENT, refresh);
      window.removeEventListener("journal-entries-changed", refresh);
      window.removeEventListener("journal-unread-changed", refreshUnread);
    };
  }, []);

  // 偷看心声变化 → 刷新记录
  useEffect(() => {
    const refresh = () => setReactions(loadJournalPeekReactions());
    window.addEventListener(JOURNAL_PEEK_UPDATED_EVENT, refresh);
    return () => window.removeEventListener(JOURNAL_PEEK_UPDATED_EVENT, refresh);
  }, []);

  // 正在阅读自己的随笔时，把这篇随笔下的共鸣心声都视为已查看
  const readingSelfEntryId = view?.type === "read" ? view.id : null;
  useEffect(() => {
    if (!readingSelfEntryId) return;
    const entry = entries.find(item => item.id === readingSelfEntryId);
    if (entry?.author !== "self") return;
    markJournalEntryPeekRead(readingSelfEntryId);
  }, [readingSelfEntryId, entries, reactions]);

  // 启动时清理孤儿记忆：日记/随笔、共鸣记录已删除但短期记忆还残留的
  useEffect(() => {
    pruneOrphanJournalMemories();
  }, []);

  // 主界面天气动态：跟随当前身份/世界对应的资源库天气城市，天气缓存或映射更新时刷新
  const [weatherTick, setWeatherTick] = useState(0);
  useEffect(() => {
    const bump = () => setWeatherTick(value => value + 1);
    window.addEventListener(CITY_WEATHER_UPDATED_EVENT, bump);
    window.addEventListener(WEATHER_CHARACTER_MAP_UPDATED_EVENT, bump);
    window.addEventListener(WEATHER_WORLD_MAP_UPDATED_EVENT, bump);
    window.addEventListener(WEATHER_BOOKMARKS_UPDATED_EVENT, bump);
    return () => {
      window.removeEventListener(CITY_WEATHER_UPDATED_EVENT, bump);
      window.removeEventListener(WEATHER_CHARACTER_MAP_UPDATED_EVENT, bump);
      window.removeEventListener(WEATHER_WORLD_MAP_UPDATED_EVENT, bump);
      window.removeEventListener(WEATHER_BOOKMARKS_UPDATED_EVENT, bump);
    };
  }, []);
  const scopeWeatherText = useMemo(() => {
    const worldId = resolveWeatherWorldId(entries, scope);
    const info = readJournalWeather(worldId);
    return info?.text ?? settings.weather;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, scope, settings.weather, weatherTick]);

  // 用户身份 / 世界观变动 → 校正日记簿筛选状态（不跟随聊天室 scope 变化）
  useEffect(() => {
    const sync = () => setScope(current => normalizeChatScope(current));
    window.addEventListener("character-worlds-updated", sync);
    window.addEventListener("user-identities-updated", sync);
    return () => {
      window.removeEventListener("character-worlds-updated", sync);
      window.removeEventListener("user-identities-updated", sync);
    };
  }, []);

  /** 定时设置变化：落库并通知服务立即判定一次 */
  const handleTimerChange = useCallback((patch: Partial<JournalTimerSettings>) => {
    // 刚开启/调整时间时写基线：如果按新设置今天的时间已经过了，从下一次排期开始，不立刻补写
    const baseline = computeJournalTimerBaseline({ ...loadJournalTimer(), ...patch });
    const next = saveJournalTimer({ ...patch, ...baseline });
    setTimer(next);
    window.dispatchEvent(new CustomEvent(JOURNAL_TIMER_UPDATED_EVENT));
    return next;
  }, []);

  const handleDailyChange = useCallback((text: string) => {
    setDaily(text);
    saveJournalDaily(journalDayKey(), text);
  }, []);

  const handleSettingsChange = useCallback((patch: Partial<JournalSettings>) => {
    setSettings(saveJournalSettings(patch));
  }, []);

  /** 今日随笔照片：应用粘贴的图片链接（连同当前裁切） */
  const applyPhotoUrl = useCallback(() => {
    const url = photoUrlInput.trim();
    if (!url) return;
    if (!/^(https?:\/\/|data:image\/|\/)/i.test(url)) {
      setPhotoError("请输入以 http:// 或 https:// 开头的图片链接");
      return;
    }
    setPhotoError("");
    handleSettingsChange({ dailyPhotoUrl: url, dailyPhotoCrop: photoCrop });
    setPhotoEditorOpen(false);
  }, [photoUrlInput, photoCrop, handleSettingsChange]);

  /** 背景图片：应用粘贴的图片链接（连同当前裁切） */
  const applyBgUrl = useCallback(() => {
    const url = bgUrlInput.trim();
    if (!url) return;
    if (!/^(https?:\/\/|data:image\/|\/)/i.test(url)) {
      setBgError("请输入以 http:// 或 https:// 开头的图片链接");
      return;
    }
    setBgError("");
    handleSettingsChange({ paperBgUrl: url, paperBgCrop: bgCrop });
    setBgEditorOpen(false);
  }, [bgUrlInput, bgCrop, handleSettingsChange]);

  const savePhotoCrop = useCallback(() => {
    handleSettingsChange({ dailyPhotoCrop: photoCrop });
    setPhotoEditorOpen(false);
  }, [photoCrop, handleSettingsChange]);

  const saveBgCrop = useCallback(() => {
    handleSettingsChange({ paperBgCrop: bgCrop });
    setBgEditorOpen(false);
  }, [bgCrop, handleSettingsChange]);

  /** 共鸣：从共鸣池 ∩ 随笔身份所在世界 里随机挑 N 位，各留一句心声（不进私聊） */
  const runResonance = useCallback(async (entry: JournalEntry, currentSettings: JournalSettings) => {
    // 随笔身份绑定的世界；没绑定任何世界则不会有角色来共鸣
    const worldIds = new Set<string>();
    if (entry.userIdentityId) {
      const identity = loadUserIdentities().find(item => item.id === entry.userIdentityId);
      for (const worldId of identity?.worldIds ?? []) worldIds.add(worldId);
    }
    if (worldIds.size === 0) {
      noticeRef.current?.("这个身份还没有绑定世界，没有角色能来共鸣");
      return;
    }
    const pool = currentSettings.resonancePool ?? [];
    if (pool.length === 0) {
      noticeRef.current?.("还没有能来共鸣的角色，先去设置里挑几个共鸣角色");
      return;
    }
    const candidates = loadCharacters().filter(character => {
      if (!pool.includes(character.id)) return false;
      const worldId = getCharacterWorldGroupId(character.id);
      return Boolean(worldId && worldIds.has(worldId));
    });
    if (candidates.length === 0) {
      noticeRef.current?.("还没有能来共鸣的角色，先去设置里挑几个共鸣角色");
      return;
    }
    const count = Math.min(currentSettings.resonanceCount ?? 2, candidates.length);
    // Fisher–Yates 洗牌，避免 sort 随机比较器偏向靠前元素
    const shuffled = [...candidates];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const picked = shuffled.slice(0, count);
    const identityName = entry.userIdentityId
      ? loadUserIdentities().find(item => item.id === entry.userIdentityId)?.name
      : resolveChatScopeUserIdentity()?.name;
    const names: string[] = [];
    try {
      // 用当前默认模型一次批量生成所有被选中角色的心声
      const voices = await generateJournalResonanceVoices({
        entry,
        characterIds: picked.map(character => character.id),
        userName: identityName,
      });
      // 生成期间随笔被删了：丢弃这次心声，不写共鸣也不写记忆
      const entryStillExists = () => loadJournalEntries().some(item => item.id === entry.id);
      if (!entryStillExists()) return;
      for (const voice of voices) {
        await saveJournalPeekReaction({
          id: createJournalPeekReactionId(),
          entryId: entry.id,
          entryTitle: journalPeekEntryTitle(entry),
          characterId: voice.characterId,
          characterName: voice.characterName,
          premise: JOURNAL_RESONANCE_PREMISE,
          text: voice.text,
          createdAt: new Date().toISOString(),
        }, currentSettings.resonanceRemember, { entryBody: entry.body, identityName });
        if (!entryStillExists()) return;
        names.push(voice.characterName);
      }
    } catch (error) {
      noticeRef.current?.(error instanceof Error ? error.message : "角色这次没能留下心声，请稍后重试");
      return;
    }
    if (names.length > 0) {
      setReactions(loadJournalPeekReactions());
      noticeRef.current?.(`${names.join("、")} 留下了心声`);
    } else {
      noticeRef.current?.("角色这次没能留下心声，请稍后重试");
    }
  }, []);

  const handleSave = useCallback((draft: JournalDraft, id?: string) => {
    const existing = id ? entries.find(item => item.id === id) ?? null : null;
    const base = existing ?? createJournalEntry({
      author: "self",
      title: "",
      body: "",
    });
    const saved: JournalEntry = {
      ...base,
      author: existing?.author ?? "self",
      characterId: existing?.characterId,
      characterName: existing?.characterName,
      title: draft.title.trim(),
      subtitle: draft.subtitle,
      body: draft.body,
      mood: draft.mood || undefined,
      moods: draft.moods,
      weather: draft.weather || undefined,
      temperature: draft.temperature || undefined,
      image: draft.image || undefined,
      imageSource: draft.image ? draft.imageSource : undefined,
      imageCaption: draft.imageCaption,
      imagePrompt: draft.imagePrompt,
      quote: draft.quote,
      userIdentityId: draft.userIdentityId,
      visibility: draft.visibility ?? existing?.visibility ?? "settled",
      createdAt: draft.createdAt || base.createdAt,
    };
    upsertJournalEntry(saved);
    setEntries(loadJournalEntries());
    // 编辑时把已共鸣的随笔改成沉淀：同样从相关角色短期记忆里删掉它的共鸣心声
    if (saved.visibility === "settled" && (existing?.visibility ?? "resonate") === "resonate") {
      forgetJournalResonanceMemories(saved.id);
    }
    // 编辑已有随笔：保存后回到阅读页直接看新内容；新写：回列表
    setView(existing ? { type: "read", id: saved.id } : null);
    onNotice?.(existing ? "日记已更新" : "已经记进日记簿了");
    // 没上传图片但写了画面描述：保存后调用默认生图模型生成配图，生成完写回随笔
    const autoPrompt = saved.author === "self" && !saved.image ? draft.imagePrompt?.trim() ?? "" : "";
    if (autoPrompt && isJournalImageGenerationEnabled()) {
      noticeRef.current?.("正在按描述生成配图…");
      void generateImageForJournal({ description: autoPrompt })
        .then(generated => {
          if (!generated) return;
          const latest = loadJournalEntries().find(item => item.id === saved.id);
          if (!latest || latest.image) return;
          upsertJournalEntry({ ...latest, image: generated, imageSource: "ai", imagePrompt: autoPrompt });
          setEntries(loadJournalEntries());
          noticeRef.current?.("配图已经生成好了");
        })
        .catch(() => {});
    }
    if (saved.author === "self") {
      // 点了「共鸣」按钮立即触发
      if (draft.resonate) {
        void runResonance(saved, settings);
      }
    }
  }, [entries, onNotice, runResonance, settings]);

  /** 阅读页切换 共鸣/沉淀：改成共鸣时立即触发一次 */
  const handleToggleResonate = useCallback((entry: JournalEntry) => {
    const next: JournalEntry = {
      ...entry,
      visibility: entry.visibility === "resonate" ? "settled" : "resonate",
    };
    upsertJournalEntry(next);
    setEntries(loadJournalEntries());
    onNotice?.(next.visibility === "resonate" ? "这篇随笔已公开共鸣" : "这篇随笔已沉淀，只留给自己");
    if (next.visibility === "resonate") {
      void runResonance(next, settings);
    } else {
      // 收回沉淀：从相关角色的短期记忆里删掉这篇随笔的共鸣心声
      forgetJournalResonanceMemories(next.id);
    }
  }, [onNotice, runResonance, settings]);

  const handleDelete = useCallback((id: string) => {
    const target = entries.find(item => item.id === id);
    forgetJournalEntryMemories(id, target?.characterId);
    deleteJournalPeekReactionsForEntry(id);
    deleteJournalEntry(id);
    setEntries(loadJournalEntries());
    setReactions(loadJournalPeekReactions());
    setView(null);
    onNotice?.("这篇日记已删除");
  }, [entries, onNotice]);

  /** 「日记」页的记录今天：选一个或多个角色，串行各写一篇 */
  const handleGenerateMany = useCallback(async (characterIds: string[]) => {
    const ids = Array.from(new Set(characterIds.filter(Boolean)));
    if (ids.length === 0) return;
    setGenerating(true);
    // 标记为手动写作：定时写日记在此期间让位，不会同一时间再冒出另一篇
    beginManualJournalWrite();
    const names: string[] = [];
    let failed = 0;
    let firstError = "";
    try {
      for (const characterId of ids) {
        try {
          const entry = await writeCharacterJournal(characterId, settings);
          names.push(entry.characterName || "角色");
          // 每写完一篇就刷新，用户能边写边看到
          setEntries(loadJournalEntries());
        } catch (error) {
          failed += 1;
          if (!firstError) firstError = error instanceof Error ? error.message : "";
        }
      }
      if (names.length === 1 && failed === 0) {
        onNotice?.(`${names[0]} 写好了一篇日记`);
      } else if (names.length > 0) {
        onNotice?.(`日记簿新增 ${names.length} 篇日记${failed ? `，${failed} 个失败` : ""}`);
      } else {
        onNotice?.(firstError || "生成失败，请稍后再试");
      }
    } finally {
      endManualJournalWrite();
      setGenerating(false);
    }
  }, [onNotice, settings]);

  if (imageManagerOpen) {
    return (
      <JournalImageManager
        entries={entries}
        settings={settings}
        onBack={() => setImageManagerOpen(false)}
        onRefresh={() => setEntries(loadJournalEntries())}
      />
    );
  }

  if (readingEntry) {
    // 页数只统计同一作者的数据：角色日记按角色分别计数，自己的随笔按自己计数
    const pageScopeKey = (item: JournalEntry) => item.author === "character"
      ? `character:${item.characterId ?? item.characterName ?? ""}`
      : item.author;
    const readingScopeKey = pageScopeKey(readingEntry);
    const sameAuthor = entries.filter(item => pageScopeKey(item) === readingScopeKey);
    const readIndex = sameAuthor.findIndex(item => item.id === readingEntry.id);
    return (
      <JournalReadView
        entry={readingEntry}
        settings={settings}
        index={readIndex >= 0 ? readIndex + 1 : 1}
        total={sameAuthor.length}
        resonance={reactions.filter(item => item.entryId === readingEntry.id)}
        onBack={() => setView(null)}
        onDelete={() => handleDelete(readingEntry.id)}
        onEdit={readingEntry.author === "self" ? () => openView({ type: "write", id: readingEntry.id }) : undefined}
        onToggleVisibility={readingEntry.author === "self" ? () => handleToggleResonate(readingEntry) : undefined}
      />
    );
  }

  if (view?.type === "write") {
    return (
      <JournalWriteView
        entry={editingEntry}
        settings={settings}
        onCancel={() => setView(null)}
        onSave={draft => handleSave(draft, editingEntry?.id)}
        onAddMood={word => {
          const next = Array.from(new Set([...(settings.moods ?? []), word])).slice(0, 24);
          handleSettingsChange({ moods: next });
        }}
      />
    );
  }

  const activeIdentity = scope.userIdentityId
    ? loadUserIdentities().find(item => item.id === scope.userIdentityId) ?? null
    : null;
  // 「全部」状态：未选择任何身份/世界，头像显示小花
  const showAllScope = !scope.userIdentityId && !scope.worldId;

  // 「日记」列表（按当前身份/世界过滤）与未读角标
  const listEntries = entries.filter(item =>
    item.author === "character" &&
    (!(scope.userIdentityId || scope.worldId) ||
      (Boolean(item.characterId) && characterMatchesChatScope(item.characterId!, scope))));
  const unreadJournalSet = new Set(unreadJournalIds);
  const unreadJournalCount = listEntries.reduce(
    (count, entry) => count + (unreadJournalSet.has(entry.id) ? 1 : 0),
    0,
  );
  // 自己随笔收到的未读共鸣数（跟随当前身份/世界筛选）
  const unreadResonanceCount = (() => {
    if (reactions.length === 0) return 0;
    const selfEntryIds = new Set(
      entries
        .filter(item => item.author === "self" && selfEntryMatchesChatScope(item, scope))
        .map(item => item.id),
    );
    return reactions.reduce(
      (count, reaction) => count + (reaction.unread === true && selfEntryIds.has(reaction.entryId) ? 1 : 0),
      0,
    );
  })();

  return (
    <section
      ref={appRef}
      className="jb-app"
      data-paper-bg={settings.usePaperBg ? "" : undefined}
      style={{
        ...(paperBgSrc ? { "--jb-paper-bg-url": `url("${encodeURI(paperBgSrc)}")` } : {}),
        "--jb-paper-bg-position": `${(settings.paperBgCrop ?? DEFAULT_JOURNAL_PHOTO_CROP).x}% ${(settings.paperBgCrop ?? DEFAULT_JOURNAL_PHOTO_CROP).y}%`,
        "--jb-paper-bg-scale": settings.paperBgCrop?.zoom ?? 1,
      } as CSSProperties}
    >
      <header className="jb-header">
        <button
          type="button"
          className="jb-icon-btn"
          onClick={() => {
            if (tab === "mailbox" && mailboxReader.open) {
              mailboxRef.current?.backToList();
              return;
            }
            onClose();
          }}
          aria-label={tab === "mailbox" && mailboxReader.open ? "返回" : "返回桌面"}
        >
          <ChevronLeft size={20} />
        </button>
        {tab === "home" ? (
          <div className="jb-avatar-wrap">
            <ChatScopeSwitcher showAllOption scope={scope} onScopeChange={setScope}>
              <span className="jb-avatar" title={showAllScope ? "查看全部身份 · 切换身份" : activeIdentity ? `${activeIdentity.name} · 切换身份` : "切换用户身份"}>
                {showAllScope ? (
                  <Flower size={22} strokeWidth={1.5} aria-hidden="true" />
                ) : activeIdentity?.avatarUrl ? (
                  <CachedImage src={activeIdentity.avatarUrl} alt="" />
                ) : (
                  <UserRound size={18} strokeWidth={1.7} aria-hidden="true" />
                )}
              </span>
            </ChatScopeSwitcher>
          </div>
        ) : (
          <h1 className="jb-header-title">
            {tab === "list" ? "日记" : tab === "essays" ? "随笔" : tab === "mailbox" ? (mailboxReader.open ? `来自${mailboxReader.characterName || "角色"}` : "信箱") : "设置"}
          </h1>
        )}
        {tab === "mailbox" && mailboxReader.open ? (
          <span className="jb-read-actions">
            <button
              type="button"
              className="jb-icon-btn"
              aria-label="删除这封信"
              title="删除这封信"
              onClick={() => mailboxRef.current?.requestDeleteActive()}
            >
              <Trash2 size={17} strokeWidth={1.8} />
            </button>
          </span>
        ) : null}
      </header>

      {tab === "list" ? (
        <ListView
          scrollRef={scrollRef}
          entries={listEntries}
          authorFilter={authorFilter}
          onFilterChange={setAuthorFilter}
          onOpenEntry={id => openView({ type: "read", id })}
          unreadIds={unreadJournalSet}
        />
      ) : tab === "essays" ? (
        <JournalEssaysView
          entries={entries.filter(item => item.author === "self" && selfEntryMatchesChatScope(item, scope))}
          reactions={reactions}
          onOpenEntry={id => openView({ type: "read", id })}
          scrollRef={scrollRef}
        />
      ) : tab === "mailbox" ? (
        <MailboxApp
          ref={mailboxRef}
          scope={scope}
          bilingualTranslationEnabled={settings.bilingualTranslationEnabled === true}
          collapseBilingualTranslation={settings.collapseBilingualTranslation !== false}
          onNotice={onNotice}
          onReaderChange={handleMailboxReaderChange}
        />
      ) : (
        <div ref={scrollRef} className={tab === "home" ? "jb-scroll jb-scroll--home" : "jb-scroll"}>
          {tab === "home" ? (
            <HomeView
              entries={entries}
              scope={scope}
              settings={settings}
              daily={daily}
              onDailyChange={handleDailyChange}
              unreadIds={unreadJournalSet}
              onEditPhoto={() => {
                setPhotoUrlInput("");
                setPhotoError("");
                setPhotoCrop(settings.dailyPhotoCrop ?? DEFAULT_JOURNAL_PHOTO_CROP);
                setPhotoEditorOpen(true);
              }}
              onOpenEntry={id => openView({ type: "read", id })}
            />
          ) : (
            <JournalMineView
              entries={entries}
              settings={settings}
              timer={timer}
              onChange={handleSettingsChange}
              onTimerChange={handleTimerChange}
              onOpenImageManager={() => setImageManagerOpen(true)}
              onEditBilingualPrompt={() => {
                const saved = (settings.bilingualTranslationPrompt ?? "").trim();
                setBilingualPromptDraft(saved || DEFAULT_JOURNAL_BILINGUAL_PROMPT);
                setBilingualPromptOpen(true);
              }}
              onEditBackground={() => {
                const rect = appRef.current?.getBoundingClientRect();
                if (rect && rect.height > 0) setBgPreviewRatio(rect.width / rect.height);
                setBgUrlInput("");
                setBgError("");
                setBgCrop(settings.paperBgCrop ?? DEFAULT_JOURNAL_PHOTO_CROP);
                setBgEditorOpen(true);
              }}
            />
          )}
        </div>
      )}

      {tab === "list" ? (
        <button
          type="button"
          className="jb-compose"
          onClick={() => { setPicked([]); setPickerOpen(true); }}
          disabled={writerBusy}
        >
          <Plus size={16} strokeWidth={2} aria-hidden="true" />
          <span>{writerBusy ? "正在写…" : "记录今天"}</span>
        </button>
      ) : tab === "essays" ? (
        <button
          type="button"
          className="jb-compose"
          onClick={() => openView({ type: "write" })}
        >
          <Plus size={16} strokeWidth={2} aria-hidden="true" />
          <span>写一篇随笔</span>
        </button>
      ) : null}

      {pickerOpen ? (
        <CharacterPicker
          busyIds={trackedGeneratingIds}
          onClose={() => setPickerOpen(false)}
          picked={picked}
          onToggle={id => setPicked(current => (
            current.includes(id) ? current.filter(item => item !== id) : [...current, id]
          ))}
          onConfirm={() => {
            const ids = picked.filter(id => !trackedGeneratingIds.includes(id));
            setPickerOpen(false);
            if (ids.length === 0) {
              onNotice?.("选中的角色正在写日记，等 TA 写完再试");
              return;
            }
            void handleGenerateMany(ids);
          }}
        />
      ) : null}

      {photoEditorOpen ? (
        <div
          className="jb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="更换今日随笔照片"
          onClick={() => setPhotoEditorOpen(false)}
        >
          <div className="jb-modal jb-photo-editor" onClick={event => event.stopPropagation()}>
            <h2>今日随笔照片</h2>
            <div
              className="jb-photo-editor-preview jb-photo-crop"
              onPointerDown={event => handleCropPointerDown(event, photoCrop, setPhotoCrop)}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              title="拖动图片选择展示区域"
            >
              <img
                src={dailyPhotoSrc}
                alt=""
                draggable={false}
                style={photoCropStyle(photoCrop)}
              />
            </div>
            <p className="jb-photo-editor-hint">拖动图片选择裁切区域</p>
            <div className="jb-photo-editor-zoom">
              <span>缩放</span>
              <input
                type="range"
                min={1}
                max={2.2}
                step={0.05}
                value={photoCrop.zoom}
                onChange={event => setPhotoCrop(current => ({ ...current, zoom: Number(event.target.value) }))}
              />
              <span>{photoCrop.zoom.toFixed(1)}×</span>
            </div>
            <div className="jb-photo-editor-row">
              <button
                type="button"
                className="jb-photo-editor-btn"
                disabled={photoBusy}
                onClick={() => photoFileRef.current?.click()}
              >
                <ImagePlus size={13} strokeWidth={1.8} aria-hidden="true" />
                <span>{photoBusy ? "处理中…" : "上传图片"}</span>
              </button>
              <button
                type="button"
                className="jb-photo-editor-btn"
                disabled={photoBusy}
                onClick={() => {
                  handleSettingsChange({ dailyPhotoUrl: undefined, dailyPhotoCrop: DEFAULT_JOURNAL_PHOTO_CROP });
                  setPhotoCrop(DEFAULT_JOURNAL_PHOTO_CROP);
                  setPhotoEditorOpen(false);
                }}
              >
                <RotateCcw size={13} strokeWidth={1.8} aria-hidden="true" />
                <span>恢复默认</span>
              </button>
            </div>
            <div className="jb-photo-editor-url">
              <input
                value={photoUrlInput}
                placeholder="粘贴图片 URL…"
                onChange={event => setPhotoUrlInput(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    applyPhotoUrl();
                  }
                }}
              />
              <button type="button" disabled={!photoUrlInput.trim() || photoBusy} onClick={applyPhotoUrl}>
                使用链接
              </button>
            </div>
            {photoError ? <p className="jb-photo-editor-error">{photoError}</p> : null}
            <div className="jb-modal-actions">
              <button type="button" onClick={() => setPhotoEditorOpen(false)}>关闭</button>
              <button type="button" className="jb-photo-save" onClick={savePhotoCrop}>保存裁切</button>
            </div>
            <input
              ref={photoFileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                setPhotoBusy(true);
                setPhotoError("");
                void compressImageFile(file, 1000)
                  .then(dataUrl => {
                    handleSettingsChange({ dailyPhotoUrl: dataUrl, dailyPhotoCrop: DEFAULT_JOURNAL_PHOTO_CROP });
                    setPhotoCrop(DEFAULT_JOURNAL_PHOTO_CROP);
                  })
                  .catch(error => setPhotoError(error instanceof Error ? error.message : "图片处理失败"))
                  .finally(() => setPhotoBusy(false));
              }}
            />
          </div>
        </div>
      ) : null}

      {bgEditorOpen ? (
        <div
          className="jb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="更换背景图片"
          onClick={() => setBgEditorOpen(false)}
        >
          <div className="jb-modal jb-photo-editor" onClick={event => event.stopPropagation()}>
            <h2>背景图片</h2>
            <div
              className="jb-photo-editor-preview jb-photo-crop jb-bg-photo-preview"
              style={{ "--jb-bg-preview-ratio": bgPreviewRatio } as CSSProperties}
              onPointerDown={event => handleCropPointerDown(event, bgCrop, setBgCrop)}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              title="拖动图片选择展示区域"
            >
              <img
                src={paperBgSrc}
                alt=""
                draggable={false}
                style={photoCropStyle(bgCrop)}
              />
            </div>
            <p className="jb-photo-editor-hint">拖动图片选择裁切区域</p>
            <div className="jb-photo-editor-zoom">
              <span>缩放</span>
              <input
                type="range"
                min={1}
                max={2.2}
                step={0.05}
                value={bgCrop.zoom}
                onChange={event => setBgCrop(current => ({ ...current, zoom: Number(event.target.value) }))}
              />
              <span>{bgCrop.zoom.toFixed(1)}×</span>
            </div>
            <div className="jb-photo-editor-row">
              <button
                type="button"
                className="jb-photo-editor-btn"
                disabled={bgBusy}
                onClick={() => bgFileRef.current?.click()}
              >
                <ImagePlus size={13} strokeWidth={1.8} aria-hidden="true" />
                <span>{bgBusy ? "处理中…" : "上传图片"}</span>
              </button>
              <button
                type="button"
                className="jb-photo-editor-btn"
                disabled={bgBusy}
                onClick={() => {
                  handleSettingsChange({ paperBgUrl: undefined, paperBgCrop: DEFAULT_JOURNAL_PHOTO_CROP });
                  setBgCrop(DEFAULT_JOURNAL_PHOTO_CROP);
                  setBgEditorOpen(false);
                }}
              >
                <RotateCcw size={13} strokeWidth={1.8} aria-hidden="true" />
                <span>恢复默认</span>
              </button>
            </div>
            <div className="jb-photo-editor-url">
              <input
                value={bgUrlInput}
                placeholder="粘贴图片 URL…"
                onChange={event => setBgUrlInput(event.target.value)}
                onKeyDown={event => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    applyBgUrl();
                  }
                }}
              />
              <button type="button" disabled={!bgUrlInput.trim() || bgBusy} onClick={applyBgUrl}>
                使用链接
              </button>
            </div>
            {bgError ? <p className="jb-photo-editor-error">{bgError}</p> : null}
            <div className="jb-modal-actions">
              <button type="button" onClick={() => setBgEditorOpen(false)}>关闭</button>
              <button type="button" className="jb-photo-save" onClick={saveBgCrop}>保存裁切</button>
            </div>
            <input
              ref={bgFileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                setBgBusy(true);
                setBgError("");
                void compressImageFile(file, 1400)
                  .then(dataUrl => {
                    handleSettingsChange({ paperBgUrl: dataUrl, paperBgCrop: DEFAULT_JOURNAL_PHOTO_CROP });
                    setBgCrop(DEFAULT_JOURNAL_PHOTO_CROP);
                  })
                  .catch(error => setBgError(error instanceof Error ? error.message : "图片处理失败"))
                  .finally(() => setBgBusy(false));
              }}
            />
          </div>
        </div>
      ) : null}

      {bilingualPromptOpen ? (
        <div
          className="jb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="编辑双语提示词"
          onClick={() => setBilingualPromptOpen(false)}
        >
          <div className="jb-modal jb-bilingual-prompt-modal" onClick={event => event.stopPropagation()}>
            <h2>双语提示词</h2>
            <p>角色写日记、写信、留心声时使用，逐段输出“原文|简体中文译文”。</p>
            <textarea
              className="jb-bilingual-prompt-textarea"
              value={bilingualPromptDraft}
              onChange={event => setBilingualPromptDraft(event.target.value)}
            />
            <div className="jb-modal-actions">
              <button
                type="button"
                onClick={() => setBilingualPromptDraft(DEFAULT_JOURNAL_BILINGUAL_PROMPT)}
              >
                恢复默认
              </button>
              <button type="button" onClick={() => setBilingualPromptOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="jb-save"
                onClick={() => {
                  const trimmed = bilingualPromptDraft.trim();
                  handleSettingsChange({
                    bilingualTranslationPrompt: !trimmed || trimmed === DEFAULT_JOURNAL_BILINGUAL_PROMPT ? "" : trimmed,
                  });
                  setBilingualPromptOpen(false);
                }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <nav className="jb-tabs" aria-label="日记导航">
        <button type="button" data-active={tab === "home" ? "" : undefined} onClick={() => setTab("home")}>
          <House size={20} strokeWidth={1.7} aria-hidden="true" />
          <span>首页</span>
        </button>
        <button type="button" data-active={tab === "list" ? "" : undefined} onClick={() => setTab("list")}>
          <span className="jb-tab-icon">
            <BookOpen size={20} strokeWidth={1.7} aria-hidden="true" />
            {unreadJournalCount > 0 ? (
              <span className="jb-tab-badge" aria-label={`${unreadJournalCount} 篇未读日记`}>
                {unreadJournalCount > 9 ? "9+" : unreadJournalCount}
              </span>
            ) : null}
          </span>
          <span>日记</span>
        </button>
        <button type="button" data-active={tab === "essays" ? "" : undefined} onClick={() => setTab("essays")}>
          <span className="jb-tab-icon">
            <PenLine size={20} strokeWidth={1.7} aria-hidden="true" />
            {unreadResonanceCount > 0 ? (
              <span className="jb-tab-badge" aria-label={`${unreadResonanceCount} 条未读共鸣`}>
                {unreadResonanceCount > 9 ? "9+" : unreadResonanceCount}
              </span>
            ) : null}
          </span>
          <span>随笔</span>
        </button>
        <button type="button" data-active={tab === "mailbox" ? "" : undefined} onClick={() => setTab("mailbox")}>
          <span className="jb-tab-icon">
            <Mail size={20} strokeWidth={1.7} aria-hidden="true" />
            {mailboxUnreadCount > 0 ? (
              <span className="jb-tab-badge" aria-label={`${mailboxUnreadCount} 封未读信件`}>
                {mailboxUnreadCount > 9 ? "9+" : mailboxUnreadCount}
              </span>
            ) : null}
          </span>
          <span>信箱</span>
        </button>
        <button type="button" data-active={tab === "mine" ? "" : undefined} onClick={() => setTab("mine")}>
          <Settings size={20} strokeWidth={1.7} aria-hidden="true" />
          <span>设置</span>
        </button>
        </nav>

        <JournalWeatherEffects weather={scopeWeatherText} enabled={settings.weatherEffects !== false} />
      </section>
  );
}

/* ── 首页：标题、季节天气条、今日小记、时间轴 ───────────────────────── */

function HomeView({ entries, scope, settings, daily, onDailyChange, onEditPhoto, onOpenEntry, unreadIds }: {
  entries: JournalEntry[];
  scope: ChatScopeState;
  settings: JournalSettings;
  daily: string;
  onDailyChange: (text: string) => void;
  /** 点击今日随笔照片：打开更换照片弹窗 */
  onEditPhoto: () => void;
  onOpenEntry: (id: string) => void;
  unreadIds?: Set<string>;
}) {
  const today = useMemo(() => new Date(), []);
  const dailyPhotoSrc = useCachedImageUrl(settings.dailyPhotoUrl?.trim() || DEFAULT_DAILY_PHOTO_URL);
  // 今日随笔卡片：只看当前身份/世界下 user 最新一篇随笔（entries 已按创建时间倒序），否则展示默认小记
  const latestSelfEntry = useMemo(
    () => entries.find(entry => entry.author === "self" && selfEntryMatchesChatScope(entry, scope)),
    [entries, scope],
  );
  const dailyValue = latestSelfEntry?.body || daily;
  // 首页今日随笔标签：跟随最新一篇自己随笔的心情（圆环词在前），没有随笔时回落设置里的常用标签
  const dailyMoods = useMemo(() => {
    const trimMood = (word: string) => Array.from(word.trim()).slice(0, 4).join("");
    if (!latestSelfEntry) return settings.moods.slice(0, 4);
    const moodWord = latestSelfEntry.mood ? trimMood(latestSelfEntry.mood) : "";
    const base = latestSelfEntry.moods !== undefined
      ? latestSelfEntry.moods.map(trimMood).filter(Boolean)
      : Array.from(new Set([...JOURNAL_MOOD_PRESETS, ...settings.moods]));
    const raw = moodWord ? [moodWord, ...base.filter(item => item !== moodWord)] : base;
    return Array.from(new Set(raw.filter(Boolean))).slice(0, 5);
  }, [latestSelfEntry, settings.moods]);
  // 首页按当前用户身份 / 世界筛选角色，每个角色只展示最新一篇（entries 已按创建时间倒序）
  const todayEntries = useMemo(() => {
    const seen = new Set<string>();
    return entries.filter(entry => {
      if (entry.author !== "character") return false;
      if ((scope.userIdentityId || scope.worldId) && (!entry.characterId || !characterMatchesChatScope(entry.characterId, scope))) return false;
      const key = entry.characterId || entry.characterName || entry.id;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [entries, scope]);
  // 正在写的角色（手动或定时都在这个全局追踪里）
  const generatingIds = useDiaryGenerating();
  const generatingNames = useMemo(() => {
    if (generatingIds.length === 0) return [];
    const characters = loadCharacters();
    return generatingIds.map(id => characters.find(item => item.id === id)?.name ?? "角色");
  }, [generatingIds]);

  // 天气跟随世界：从资源库「天气」读取映射/收藏城市的当前天气，缺缓存时后台静默刷新一次
  const weatherWorldId = useMemo(() => resolveWeatherWorldId(entries, scope), [entries, scope]);
  const [weatherInfo, setWeatherInfo] = useState<JournalWeatherInfo | null>(null);
  useEffect(() => {
    let cancelled = false;
    const apply = () => {
      if (!cancelled) setWeatherInfo(readJournalWeather(weatherWorldId));
    };
    apply();
    refreshJournalWeather(weatherWorldId);
    window.addEventListener(CITY_WEATHER_UPDATED_EVENT, apply);
    window.addEventListener(WEATHER_CHARACTER_MAP_UPDATED_EVENT, apply);
    window.addEventListener(WEATHER_WORLD_MAP_UPDATED_EVENT, apply);
    window.addEventListener(WEATHER_BOOKMARKS_UPDATED_EVENT, apply);
    return () => {
      cancelled = true;
      window.removeEventListener(CITY_WEATHER_UPDATED_EVENT, apply);
      window.removeEventListener(WEATHER_CHARACTER_MAP_UPDATED_EVENT, apply);
      window.removeEventListener(WEATHER_WORLD_MAP_UPDATED_EVENT, apply);
      window.removeEventListener(WEATHER_BOOKMARKS_UPDATED_EVENT, apply);
    };
  }, [weatherWorldId]);

  // 首页今日随笔天气：优先显示最新随笔写下时的天气快照，没有随笔时跟随资源库天气
  const dailyWeatherLabel = latestSelfEntry?.temperature?.trim()
    || latestSelfEntry?.weather?.trim()
    || (weatherInfo ? `${weatherInfo.temp}°` : "");
  const dailyWeatherTitle = latestSelfEntry && (latestSelfEntry.temperature || latestSelfEntry.weather)
    ? `随笔《${latestSelfEntry.title || "无题"}》写下时的天气`
    : weatherInfo ? `跟随「${weatherInfo.city}」的天气${weatherInfo.worldName ? `（${weatherInfo.worldName}）` : ""}` : undefined;

  return (
    <div className="jb-home">
      {/* 顶部固定：标题 + 季节条 */}
      <div className="jb-home-top">
        <div className="jb-cover">
          <h1 className="jb-cover-title">
            日记簿
            <Flower size={13} strokeWidth={1.6} className="jb-cover-ornament" aria-hidden="true" />
          </h1>
          <p className="jb-cover-sub">MY DIARY</p>
        </div>

        {generatingNames.length > 0 ? (
          <p className="jb-writing" role="status">
            <span className="jb-writing-dot" aria-hidden="true" />
            {generatingNames.join("、")} 正在写日记…
          </p>
        ) : null}

        <div className="jb-season">
          <span className="jb-season-month" aria-hidden="true">{monthEnglish()}</span>
          <div className="jb-season-row">
            <span className="jb-season-word">{seasonLabel(today)}</span>
            <span className="jb-season-pill">
              <CalendarDays size={11} strokeWidth={1.8} aria-hidden="true" />
              {seasonCapsuleLabel(today)}
            </span>
            <span
              className="jb-season-weather"
              role="status"
              title={weatherInfo ? `跟随「${weatherInfo.city}」的天气${weatherInfo.worldName ? `（${weatherInfo.worldName}）` : ""}` : undefined}
            >
              <Sun size={12} strokeWidth={1.9} aria-hidden="true" />
              {weatherInfo?.text ?? "晴"}
              <span className="jb-season-temp">
                <ThermometerSimple size={13} weight="light" aria-hidden="true" />
                {weatherInfo ? `${weatherInfo.temp}°` : "21°"}
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* 中间只滚动今天的日记 */}
      <div className="jb-home-scroll">
        {todayEntries.length === 0 ? (
          <div className="jb-empty">
            <p>今天还没有角色写日记。</p>
            <p>点下面的「记录今天」，让 TA 写一篇。</p>
          </div>
        ) : (
          <div className="jb-timeline">
            {todayEntries.map(entry => (
              <TimelineRow key={entry.id} entry={entry} unread={unreadIds?.has(entry.id)} onOpen={() => onOpenEntry(entry.id)} />
            ))}
          </div>
        )}
      </div>

      {/* 底部固定：今日小记 + 记录今天 */}
      <div className="jb-home-bottom">
        <section className="jb-daily">
          <header className="jb-daily-head">
            <h2>
              今日随笔
              <Sprout size={13} strokeWidth={1.7} aria-hidden="true" />
            </h2>
            {dailyWeatherLabel ? (
              <span className="jb-daily-temp" title={dailyWeatherTitle}>
                <CloudSun size={10} strokeWidth={1.8} aria-hidden="true" />
                {dailyWeatherLabel}
              </span>
            ) : null}
          </header>
          <p className="jb-daily-date">
            <CalendarDays size={11} strokeWidth={1.7} aria-hidden="true" />
            {dateLineLabel(latestSelfEntry?.createdAt ?? today)}
          </p>
          <div className="jb-daily-body">
            <textarea
              className="jb-daily-input"
              rows={3}
              value={dailyValue}
              placeholder="今天的光、今天的风，随便写两句。"
              readOnly={Boolean(latestSelfEntry)}
              title={latestSelfEntry ? `展示随笔《${latestSelfEntry.title || "无题"}》` : undefined}
              onChange={event => onDailyChange(event.target.value)}
            />
            <button
              type="button"
              className="jb-daily-photo-btn"
              aria-label="更换今日随笔照片"
              title="点击更换照片"
              onClick={onEditPhoto}
            >
              <span className="jb-daily-photo-frame">
                <img
                  className="jb-daily-photo"
                  src={dailyPhotoSrc}
                  alt=""
                  style={photoCropStyle(settings.dailyPhotoCrop ?? DEFAULT_JOURNAL_PHOTO_CROP)}
                />
              </span>
            </button>
          </div>
          <div className="jb-daily-moods">
            {dailyMoods.map(mood => {
              const isWarm = mood.includes("温暖");
              const isCalm = mood.includes("安然") || mood.includes("静");
              return (
                <span key={mood} className={`jb-mood-chip${isWarm ? " jb-mood-chip--warm" : ""}`}>
                  {isWarm ? <Heart size={10} strokeWidth={1.8} fill="currentColor" aria-hidden="true" />
                    : isCalm ? <Moon size={10} strokeWidth={1.8} aria-hidden="true" />
                    : <Smile size={10} strokeWidth={1.8} aria-hidden="true" />}
                  {mood}
                </span>
              );
            })}
          </div>
          <p className="jb-daily-tip">
            记录生活，也在找回自己
            <Heart size={11} strokeWidth={0} fill="currentColor" aria-hidden="true" />
            {latestSelfEntry ? (
              <span className="jb-daily-author">
                {loadUserIdentities().find(item => item.id === latestSelfEntry.userIdentityId)?.name
                  || resolveChatScopeUserIdentity()?.name
                  || ""}
              </span>
            ) : null}
          </p>
        </section>
      </div>
    </div>
  );
}

/* ── 日记页：按月分组的完整列表 ─────────────────────────────────── */

/** 角色日记列表：筛选条与统计固定，仅日记卡片滚动 */
function ListView({ entries, authorFilter, onFilterChange, onOpenEntry, scrollRef, unreadIds }: {
  entries: JournalEntry[];
  authorFilter: string | null;
  onFilterChange: (value: string | null) => void;
  onOpenEntry: (id: string) => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  unreadIds?: Set<string>;
}) {
  // 筛选条：全部 / 每个写过日记的角色
  const authors = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of entries) {
      if (entry.characterId) map.set(entry.characterId, entry.characterName || "角色");
    }
    return Array.from(map.entries());
  }, [entries]);

  const visible = useMemo(
    () => (authorFilter ? entries.filter(entry => entry.characterId === authorFilter) : entries),
    [entries, authorFilter],
  );

  const groups = useMemo(() => {
    const map = new Map<string, JournalEntry[]>();
    for (const entry of visible) {
      const key = monthGroupLabel(entry.createdAt);
      const list = map.get(key);
      if (list) list.push(entry);
      else map.set(key, [entry]);
    }
    return Array.from(map.entries());
  }, [visible]);

  return (
    <div className="jb-list-page">
      <div className="jb-list-fixed">
        {authors.length > 0 ? (
          <div className="jb-filter" role="group" aria-label="按角色筛选">
            <button type="button" data-active={authorFilter === null ? "" : undefined} onClick={() => onFilterChange(null)}>全部</button>
            {authors.map(([id, name]) => (
              <button key={id} type="button" data-active={authorFilter === id ? "" : undefined} onClick={() => onFilterChange(id)}>
                {name}
              </button>
            ))}
          </div>
        ) : null}
        {visible.length === 0 ? (
          <div className="jb-empty">
            <p>{entries.length === 0 ? "还没有角色日记。" : "这个角色还没有写过日记。"}</p>
            <p>{entries.length === 0 ? "点下方「记录今天」，让 TA 写一篇。" : "换一个角色看看，或者让 TA 写一篇。"}</p>
          </div>
        ) : null}
      </div>
      {visible.length > 0 ? (
        <div ref={scrollRef} className="jb-list-scroll">
          {groups.map(([label, list]) => (
            <section key={label} className="jb-group">
              <h2 className="jb-group-title">{label}</h2>
              <div className="jb-timeline">
                {list.map(entry => (
                  <TimelineRow key={entry.id} entry={entry} unread={unreadIds?.has(entry.id)} onOpen={() => onOpenEntry(entry.id)} />
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* ── 「日记」页记录今天：选角色（可多选）立即写 ─────────────────── */

function CharacterPicker({ picked, busyIds, onToggle, onConfirm, onClose }: {
  picked: string[];
  busyIds: string[];
  onToggle: (id: string) => void;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const characters = useMemo(() => loadCharacters(), []);
  const busySet = useMemo(() => new Set(busyIds), [busyIds]);
  const selectable = characters.filter(character => !busySet.has(character.id));
  const allPicked = selectable.length > 0 && selectable.every(character => picked.includes(character.id));

  return (
    <div
      className="jb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="选择角色写日记"
      onClick={onClose}
    >
      <div className="jb-modal jb-picker" onClick={event => event.stopPropagation()}>
        <h2>记录今天</h2>
        <p>选一个或多个角色，让 TA 立刻写一篇日记。</p>
        {characters.length === 0 ? (
          <p className="jb-stat-empty">还没有角色。</p>
        ) : (
          <>
            <div className="jb-char-picker jb-picker-list">
              {characters.map(character => {
                const busy = busySet.has(character.id);
                return (
                  <button
                    key={character.id}
                    type="button"
                    disabled={busy}
                    data-active={picked.includes(character.id) ? "" : undefined}
                    onClick={() => onToggle(character.id)}
                  >
                    {character.name}{busy ? " · 正在写" : ""}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="jb-picker-all"
              onClick={() => {
                // 全选 / 全不选（正在写的角色不可选）
                if (allPicked) {
                  selectable.forEach(character => { if (picked.includes(character.id)) onToggle(character.id); });
                } else {
                  selectable.forEach(character => { if (!picked.includes(character.id)) onToggle(character.id); });
                }
              }}
            >
              {allPicked ? "取消全选" : "全选"}
            </button>
          </>
        )}
        <div className="jb-modal-actions">
          <button type="button" onClick={onClose}>取消</button>
          <button
            type="button"
            className="jb-picker-go"
            disabled={picked.filter(id => !busySet.has(id)).length === 0}
            onClick={onConfirm}
          >
            {(() => {
              const count = picked.filter(id => !busySet.has(id)).length;
              return count > 0 ? `让 ${count} 个角色写` : "开始写";
            })()}
          </button>
        </div>
      </div>
    </div>
  );
}
