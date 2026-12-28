"use client";

// 日记簿 · 信箱：角色在夜里写给 user 的长信，嵌在日记簿的「信箱」标签页里。

import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import {
  ImagePlus,
  Mail,
  Plus,
  RotateCcw,
  X,
} from "lucide-react";

import { loadCharacters, CHARACTERS_UPDATED_EVENT } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import {
  resolveChatScopeCharacterIds,
  type ChatScopeState,
} from "@/lib/chat-scope-storage";
import { compressImageFile } from "@/lib/journal-image";
import { getBilingualOriginal } from "@/lib/bilingual-text";
import { JournalBilingualText } from "@/components/journal/journal-bilingual-text";
import {
  clockLabel,
  dateLineLabel,
  dayStampLabel,
  seasonLabel,
  timeOfDayLabel,
} from "@/components/journal/journal-utils";
import { writeMailboxLetterNow } from "@/lib/mailbox-engine";
import {
  MAILBOX_UPDATED_EVENT,
  deleteMailboxLetter,
  loadMailboxLetters,
  loadMailboxSettings,
  markMailboxLetterRead,
  saveMailboxSettings,
  DEFAULT_MAILBOX_PHOTO_CROP,
  type MailboxLetter,
  type MailboxPhotoCrop,
} from "@/lib/mailbox-storage";

export type MailboxReaderState = { open: boolean; characterName?: string };

export type MailboxAppHandle = {
  /** 从阅读页回到信件列表 */
  backToList: () => void;
  /** 打开当前信件的删除确认弹窗（顶栏删除按钮调用） */
  requestDeleteActive: () => void;
};

type MailboxAppProps = {
  /** 日记簿首页当前的身份/世界筛选：选 user 面具时信箱仅保留该身份绑定世界里的角色 */
  scope?: ChatScopeState;
  /** 日记簿设置里的双语翻译开关：开启后信件逐段显示原文与可折叠中文译文 */
  bilingualTranslationEnabled?: boolean;
  /** 折叠中文译文：默认收起，点「中文」展开 */
  collapseBilingualTranslation?: boolean;
  onNotice?: (message: string) => void;
  onReaderChange?: (state: MailboxReaderState) => void;
};

const LETTER_MONTHS = ["Jan.", "Feb.", "Mar.", "Apr.", "May", "Jun.", "Jul.", "Aug.", "Sep.", "Oct.", "Nov.", "Dec."];

function ordinalDay(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
  switch (day % 10) {
    case 1: return `${day}st`;
    case 2: return `${day}nd`;
    case 3: return `${day}rd`;
    default: return `${day}th`;
  }
}

function letterTimeWord(hour: number): string {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  if (hour >= 18 && hour < 22) return "evening";
  return "night";
}

/** 信纸落款日期：Dec. 26th, night */
function formatLetterDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${LETTER_MONTHS[date.getMonth()]} ${ordinalDay(date.getDate())}, ${letterTimeWord(date.getHours())}`;
}

function letterParagraphs(body: string): string[] {
  return body
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map(line => line.trim())
    .filter(Boolean);
}

/** 信集配图：后续直接填入图片 URL；留空时保留空白相框占位 */
function cropStyle(crop: MailboxPhotoCrop): CSSProperties {
  return {
    objectPosition: `${crop.x}% ${crop.y}%`,
    transform: `scale(${crop.zoom})`,
  };
}

const BOOK_COVER_IMAGE_URL = "https://i.ibb.co/7JWF7prm/l2.jpg";
const BOOK_SIDE_IMAGE_URL = "https://i.ibb.co/bMNj2JBM/QQ-20261226080932.jpg";

const BOOK_QUOTE_TEXT = "写信的时候，人是慢下来的。一句话落在纸上，比说出口的字，更沉一点。";
const BOOK_CHINESE_NUMBERS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

/** 中文月份：1→一，12→十二 */
function chineseMonth(month: number): string {
  if (month >= 1 && month <= 10) return BOOK_CHINESE_NUMBERS[month] ?? "";
  if (month === 11) return "十一";
  if (month === 12) return "十二";
  return "";
}

/** 中文日期：1→一，27→二十七，31→三十一 */
function chineseDay(day: number): string {
  if (day >= 1 && day <= 10) return BOOK_CHINESE_NUMBERS[day] ?? "";
  if (day <= 19) return `十${BOOK_CHINESE_NUMBERS[day - 10] ?? ""}`;
  const tens = day >= 30 ? "三十" : "二十";
  const ones = day % 10;
  return `${tens}${ones > 0 ? BOOK_CHINESE_NUMBERS[ones] ?? "" : ""}`;
}

/** 逐字加空格，用于信集里的散排小字 */
function spacedChinese(text: string): string {
  return text.split("").join(" ");
}

function letterOrdinal(value: number): string {
  if (value >= 1 && value <= 10) return `第${BOOK_CHINESE_NUMBERS[value]}封`;
  return `第 ${value} 封`;
}

function letterExcerpt(body: string, maxLength = 84): string {
  const text = getBilingualOriginal(body).replace(/\r\n/g, "\n").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= maxLength) return text;
  const head = text.slice(0, maxLength);
  const cut = Math.max(head.lastIndexOf("。"), head.lastIndexOf("！"), head.lastIndexOf("？"));
  return `${cut >= 24 ? head.slice(0, cut + 1) : head}……`;
}

function letterWeekday(iso: string): string {
  return dateLineLabel(iso).split(" ")[1] ?? "";
}

export const MailboxApp = forwardRef<MailboxAppHandle, MailboxAppProps>(function MailboxApp(
  { scope, onNotice, onReaderChange, bilingualTranslationEnabled = false, collapseBilingualTranslation = true },
  ref,
) {
  const bilingualEnabled = bilingualTranslationEnabled === true;
  const bilingualDefaultExpanded = collapseBilingualTranslation === false;
  const [letters, setLetters] = useState<MailboxLetter[]>(() => loadMailboxLetters());
  const [characters, setCharacters] = useState<Character[]>(() => loadCharacters());
  /** 按日记簿首页的身份/世界 scope 过滤：选择 user 面具时只保留其绑定世界中的角色 */
  const scopeCharacterIds = useMemo(
    () => (scope ? resolveChatScopeCharacterIds(scope) : null),
    [scope],
  );
  const scopedLetters = useMemo(
    () => (scopeCharacterIds
      ? letters.filter(letter => scopeCharacterIds.has(letter.characterId))
      : letters),
    [letters, scopeCharacterIds],
  );
  const scopedCharacters = useMemo(
    () => (scopeCharacterIds
      ? characters.filter(character => scopeCharacterIds.has(character.id))
      : characters),
    [characters, scopeCharacterIds],
  );
  const [openLetterId, setOpenLetterId] = useState<string | null>(null);
  const [filterId, setFilterId] = useState<string | null>(null);
  /** 信集首页当前展示的信件；点击目录只切换展示，不进入正文 */
  const [featuredLetterId, setFeaturedLetterId] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [manualBusyId, setManualBusyId] = useState<string | null>(null);
  const [manualBusyName, setManualBusyName] = useState("");
  const [manualError, setManualError] = useState("");
  /** 信集照片：封面 / 侧边可点击更换 */
  const [bookPhotos, setBookPhotos] = useState(() => {
    const settings = loadMailboxSettings();
    return { cover: settings.bookCoverUrl, side: settings.bookSideUrl };
  });
  const [bookCrops, setBookCrops] = useState(() => {
    const settings = loadMailboxSettings();
    return {
      cover: settings.bookCoverCrop ?? DEFAULT_MAILBOX_PHOTO_CROP,
      side: settings.bookSideCrop ?? DEFAULT_MAILBOX_PHOTO_CROP,
    };
  });
  const [photoSlot, setPhotoSlot] = useState<"cover" | "side" | null>(null);
  const [photoCrop, setPhotoCrop] = useState<MailboxPhotoCrop>(DEFAULT_MAILBOX_PHOTO_CROP);
  const [photoUrlInput, setPhotoUrlInput] = useState("");
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const photoFileRef = useRef<HTMLInputElement>(null);
  const photoDragRef = useRef<{ x: number; y: number; startCrop: MailboxPhotoCrop } | null>(null);

  useImperativeHandle(ref, () => ({
    backToList: () => setOpenLetterId(null),
    requestDeleteActive: () => {
      if (openLetterId) setDeleteTargetId(openLetterId);
    },
  }), [openLetterId]);

  useEffect(() => {
    const refreshLetters = () => setLetters(loadMailboxLetters());
    const refreshCharacters = () => setCharacters(loadCharacters());
    refreshLetters();
    refreshCharacters();
    window.addEventListener(MAILBOX_UPDATED_EVENT, refreshLetters);
    window.addEventListener(CHARACTERS_UPDATED_EVENT, refreshCharacters);
    return () => {
      window.removeEventListener(MAILBOX_UPDATED_EVENT, refreshLetters);
      window.removeEventListener(CHARACTERS_UPDATED_EVENT, refreshCharacters);
    };
  }, []);

  const activeLetter = useMemo(
    () => (openLetterId ? scopedLetters.find(letter => letter.id === openLetterId) ?? null : null),
    [scopedLetters, openLetterId],
  );

  // 切身份/世界后，当前筛选与已打开的信件若不在范围内则回退
  useEffect(() => {
    if (filterId && !scopedLetters.some(letter => (letter.characterId || `name:${letter.characterName}`) === filterId)) {
      setFilterId(null);
    }
  }, [filterId, scopedLetters]);

  useEffect(() => {
    if (openLetterId && !scopedLetters.some(letter => letter.id === openLetterId)) {
      setOpenLetterId(null);
    }
  }, [openLetterId, scopedLetters]);

  // 通知外层（日记簿）当前是否在阅读信件，用于顶栏返回按钮与标题
  useEffect(() => {
    onReaderChange?.({ open: Boolean(activeLetter), characterName: activeLetter?.characterName });
  }, [activeLetter, onReaderChange]);

  useEffect(() => () => {
    onReaderChange?.({ open: false });
  }, [onReaderChange]);

  // 与日记页一致：只列出写过信的角色，不带数量
  const characterFilters = useMemo(() => {
    const map = new Map<string, string>();
    for (const letter of scopedLetters) {
      const key = letter.characterId || `name:${letter.characterName}`;
      if (!map.has(key)) map.set(key, letter.characterName || "角色");
    }
    return Array.from(map.entries());
  }, [scopedLetters]);

  const visibleLetters = useMemo(
    () => (filterId
      ? scopedLetters.filter(letter => (letter.characterId || `name:${letter.characterName}`) === filterId)
      : scopedLetters),
    [scopedLetters, filterId],
  );

  /** 序号按当前筛选下的信件数统计；不在筛选内时回退到全部信件 */
  const ordinalInView = useCallback((id: string) => {
    const index = visibleLetters.findIndex(letter => letter.id === id);
    return Math.max(1, (index >= 0 ? index : scopedLetters.findIndex(letter => letter.id === id)) + 1);
  }, [visibleLetters, scopedLetters]);

  useEffect(() => {
    if (featuredLetterId && !visibleLetters.some(letter => letter.id === featuredLetterId)) {
      setFeaturedLetterId(null);
    }
  }, [featuredLetterId, visibleLetters]);

  const activeLetterNumber = activeLetter ? ordinalInView(activeLetter.id) : 1;

  const openLetter = useCallback((id: string) => {
    const target = loadMailboxLetters().find(letter => letter.id === id);
    setOpenLetterId(id);
    if (target && !target.readAt) {
      const next = markMailboxLetterRead(id);
      setLetters(next);
    }
  }, []);

  const handleComposeMany = useCallback(async (characterIds: string[]) => {
    if (manualBusyId || characterIds.length === 0) return;
    const targets = characterIds
      .map(id => scopedCharacters.find(character => character.id === id))
      .filter((character): character is Character => Boolean(character));
    if (targets.length === 0) return;

    setPickerOpen(false);
    setManualError("");
    setManualBusyId(targets[0].id);
    setManualBusyName(targets.length === 1 ? targets[0].name : `${targets[0].name} 等 ${targets.length} 位角色`);
    const created: MailboxLetter[] = [];
    let firstError = "";
    try {
      for (const target of targets) {
        try {
          const letter = await writeMailboxLetterNow(target.id);
          created.push(letter);
        } catch (error) {
          if (!firstError) firstError = error instanceof Error ? error.message : `${target.name} 写信失败`;
        }
      }
      if (created.length > 0) {
        // 新信件保持未读，不直接打开正文；由底栏角标与「启封」提示查看
        setLetters(loadMailboxLetters());
        onNotice?.(created.length === 1
          ? `${created[0].characterName} 给你写了一封信`
          : `${created.length} 位角色给你写了信`);
        if (firstError) setManualError(firstError);
      } else {
        const message = firstError || "写信失败，请稍后再试";
        setManualError(message);
        onNotice?.(message);
      }
    } finally {
      setManualBusyId(null);
      setManualBusyName("");
    }
  }, [scopedCharacters, manualBusyId, onNotice]);

  const confirmDelete = useCallback(() => {
    const id = deleteTargetId;
    if (!id) return;
    deleteMailboxLetter(id);
    setLetters(loadMailboxLetters());
    setDeleteTargetId(null);
    if (openLetterId === id) setOpenLetterId(null);
    onNotice?.("这封信已删除");
  }, [deleteTargetId, openLetterId, onNotice]);

  const openPhotoEditor = useCallback((slot: "cover" | "side") => {
    setPhotoSlot(slot);
    setPhotoCrop(slot === "cover" ? bookCrops.cover : bookCrops.side);
    setPhotoUrlInput("");
    setPhotoError("");
  }, [bookCrops]);

  const applyBookPhoto = useCallback((url?: string, crop: MailboxPhotoCrop = DEFAULT_MAILBOX_PHOTO_CROP, close = true) => {
    if (!photoSlot) return;
    const patch = photoSlot === "cover"
      ? { bookCoverUrl: url, bookCoverCrop: crop }
      : { bookSideUrl: url, bookSideCrop: crop };
    const next = saveMailboxSettings(patch);
    setBookPhotos({ cover: next.bookCoverUrl, side: next.bookSideUrl });
    setBookCrops({
      cover: next.bookCoverCrop ?? DEFAULT_MAILBOX_PHOTO_CROP,
      side: next.bookSideCrop ?? DEFAULT_MAILBOX_PHOTO_CROP,
    });
    if (close) setPhotoSlot(null);
  }, [photoSlot]);

  const applyBookPhotoUrl = useCallback(() => {
    const url = photoUrlInput.trim();
    if (!url) return;
    if (!/^(https?:\/\/|data:image\/|\/)/i.test(url)) {
      setPhotoError("请输入以 http:// 或 https:// 开头的图片链接");
      return;
    }
    setPhotoError("");
    applyBookPhoto(url, photoCrop, true);
  }, [photoUrlInput, photoCrop, applyBookPhoto]);

  const savePhotoCrop = useCallback(() => {
    if (!photoSlot) return;
    const patch = photoSlot === "cover" ? { bookCoverCrop: photoCrop } : { bookSideCrop: photoCrop };
    const next = saveMailboxSettings(patch);
    setBookCrops({
      cover: next.bookCoverCrop ?? DEFAULT_MAILBOX_PHOTO_CROP,
      side: next.bookSideCrop ?? DEFAULT_MAILBOX_PHOTO_CROP,
    });
    setPhotoSlot(null);
  }, [photoSlot, photoCrop]);

  const handleCropPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    photoDragRef.current = { x: event.clientX, y: event.clientY, startCrop: photoCrop };
  }, [photoCrop]);

  const handleCropPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = photoDragRef.current;
    if (!drag) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const nextX = Math.min(100, Math.max(0, drag.startCrop.x - (dx / Math.max(1, rect.width)) * 100));
    const nextY = Math.min(100, Math.max(0, drag.startCrop.y - (dy / Math.max(1, rect.height)) * 100));
    setPhotoCrop({ ...drag.startCrop, x: nextX, y: nextY });
  }, []);

  const handleCropPointerUp = useCallback(() => {
    photoDragRef.current = null;
  }, []);

  const currentPhotoUrl = photoSlot === "cover"
    ? bookPhotos.cover || BOOK_COVER_IMAGE_URL
    : bookPhotos.side || BOOK_SIDE_IMAGE_URL;

  const composeCharacters = useMemo(
    () => [...scopedCharacters].sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
    [scopedCharacters],
  );
  const pickerAllPicked = composeCharacters.length > 0 && picked.length === composeCharacters.length;

  // 信集：默认以最新一封（当前筛选下）作为封面与正文摘录，点击目录可切换到指定信件
  const bookFeatured = (featuredLetterId
    ? visibleLetters.find(letter => letter.id === featuredLetterId)
    : undefined) ?? visibleLetters[0] ?? null;
  const bookFeaturedNumber = bookFeatured ? ordinalInView(bookFeatured.id) : 1;
  const bookFeaturedExcerpt = bookFeatured ? letterExcerpt(bookFeatured.body) : "";
  const bookNow = new Date();
  const bookSeason = bookFeatured ? seasonLabel(new Date(bookFeatured.createdAt)) : seasonLabel(bookNow);
  const postboxTitle = `${bookSeason.split("").join(" ")} 邮 筒`;
  const bookFeaturedPeriod = bookFeatured ? timeOfDayLabel(bookFeatured.createdAt) : timeOfDayLabel(bookNow);

  return (
    <div className="mb-embed">
      {manualBusyId || manualError ? (
        <div className={`mb-status${manualError ? " mb-status--error" : ""}`} role="status">
          {manualBusyId ? (
            <>
              <span className="mb-spinner" aria-hidden="true" />
              <span>{manualBusyName} 正在提笔写信…</span>
            </>
          ) : (
            <>
              <span className="mb-status-text">{manualError}</span>
              <button type="button" className="mb-status-dismiss" onClick={() => setManualError("")}>知道了</button>
            </>
          )}
        </div>
      ) : null}

      {activeLetter ? (
        <div className="mb-reader-view">
          <div className="mb-reader-scroll" key={activeLetter.id}>
            <article className="mb-paper" aria-label={`来自${activeLetter.characterName}的信`}>
              <span className="mb-paper-binding" aria-hidden="true" />
              <header className="mb-paper-head">
                <p className="mb-paper-eyebrow">
                  <span aria-hidden="true" />
                  a letter for you
                  <span aria-hidden="true" />
                </p>
                <h2 className="mb-paper-title">
                  <JournalBilingualText
                    text={activeLetter.title || "一封写给你的信"}
                    enabled={bilingualEnabled}
                    defaultExpanded={bilingualDefaultExpanded}
                  />
                </h2>
                <span className="mb-paper-rule" aria-hidden="true" />
              </header>
              <div className="mb-paper-body">
                {activeLetter.salutation ? (
                  <p className="mb-paper-salutation">
                    <JournalBilingualText
                      text={activeLetter.salutation}
                      enabled={bilingualEnabled}
                      defaultExpanded={bilingualDefaultExpanded}
                    />
                  </p>
                ) : null}
                {letterParagraphs(activeLetter.body).map((paragraph, index) => (
                  <p key={index}>
                    <JournalBilingualText
                      text={paragraph}
                      enabled={bilingualEnabled}
                      defaultExpanded={bilingualDefaultExpanded}
                    />
                  </p>
                ))}
              </div>
              <footer className="mb-paper-foot">
                <span className="mb-paper-foot-dot" aria-hidden="true" />
                <p className="mb-paper-sign-name">
                  <JournalBilingualText
                    text={activeLetter.signature}
                    enabled={bilingualEnabled}
                    defaultExpanded={bilingualDefaultExpanded}
                  />
                </p>
                <p className="mb-paper-sign-date">{formatLetterDate(activeLetter.createdAt)}</p>
                <p className="mb-paper-page" aria-hidden="true">— {activeLetterNumber} —</p>
              </footer>
            </article>
          </div>
        </div>
      ) : (
        <div className="mb-list-view">
          <div className="mb-postbox" aria-hidden="true">
            <div className="mb-pb-scene">
              <div className="mb-pb-dust">
                <i style={{ left: "60px", top: "300px", animationDuration: "7s", animationDelay: "0s" }} />
                <i style={{ left: "120px", top: "330px", animationDuration: "9s", animationDelay: "1.2s" }} />
                <i style={{ left: "300px", top: "290px", animationDuration: "8s", animationDelay: "0.6s" }} />
                <i style={{ left: "350px", top: "340px", animationDuration: "10s", animationDelay: "2s" }} />
                <i style={{ left: "200px", top: "260px", animationDuration: "8.5s", animationDelay: "3s" }} />
              </div>
              <div className="mb-pb-stack">
                <span className="mb-pb-env e1" />
                <span className="mb-pb-env e2" />
                <span className="mb-pb-env e3" />
              </div>
              <span className="mb-pb-letter l1"><span className="mb-pb-seal" /></span>
              <span className="mb-pb-letter l2"><span className="mb-pb-seal" /></span>
              <span className="mb-pb-letter l3"><span className="mb-pb-seal" /></span>
              <div className="mb-pb-glow" />
              <div className="mb-pb-box">
                <span className="mb-pb-rib" />
                <span className="mb-pb-rib mb-pb-rib2" />
                <span className="mb-pb-slot"><span className="mb-pb-lip" /></span>
                <div className="mb-pb-plate">
                  <span className="mb-pb-pd">投 信 口</span>
                  <span className="mb-pb-big">{postboxTitle}</span>
                  <span className="mb-pb-time">夜里 22:00 开箱</span>
                  <span className="mb-pb-bar" />
                </div>
                <span className="mb-pb-foot" />
                <span className="mb-pb-leg l" />
                <span className="mb-pb-leg r" />
              </div>
              <div className="mb-pb-counter">
                已收 <b key={scopedLetters.length}>{scopedLetters.length}</b> 封
              </div>
            </div>
          </div>

          {characterFilters.length > 0 ? (
            <div className="mb-filter-fixed">
              <div className="jb-filter" role="group" aria-label="按角色筛选">
                <button
                  type="button"
                  data-active={filterId === null ? "" : undefined}
                  onClick={() => setFilterId(null)}
                >
                  全部
                </button>
                {characterFilters.map(([id, name]) => (
                  <button
                    key={id}
                    type="button"
                    data-active={filterId === id ? "" : undefined}
                    onClick={() => setFilterId(id)}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="mb-scroll mb-book-scroll">
            {scopedLetters.length === 0 ? (
              <div className="mb-empty">
                <span className="mb-empty-icon" aria-hidden="true">
                  <Mail size={38} strokeWidth={1.1} />
                </span>
                <p className="mb-empty-title">{letters.length === 0 ? "信箱里还没有信" : "这里还没有信"}</p>
                <p className="mb-empty-text">
                  {letters.length === 0
                    ? "夜里安静下来的时候，角色也许会想起你们之间的事，写一封长信给你。"
                    : "当前绑定的世界里，还没有角色给你写过信。"}
                </p>
              </div>
            ) : visibleLetters.length === 0 || !bookFeatured ? (
              <div className="mb-empty">
                <p className="mb-empty-text">这个角色还没有给你写过信。</p>
              </div>
            ) : (
              <article className="mb-book" aria-label="信集">
                <header className="mb-book-brand">
                  <h1>{bookSeason}信集</h1>
                  <p className="mb-book-dl" aria-hidden="true">
                    <i />
                    <span>my letters</span>
                    <i />
                  </p>
                </header>

                <section className="mb-book-row mb-book-cover-row">
                  <div className="mb-book-cover">
                    <div className="mb-book-cover-date">
                      <span className="mb-book-date">{dayStampLabel(bookFeatured.createdAt)}</span>
                      <span className="mb-book-date-side">
                        <span className="mb-book-week">{letterWeekday(bookFeatured.createdAt)}</span>
                        <span className="mb-book-clock">
                          {clockLabel(bookFeatured.createdAt)} · {timeOfDayLabel(bookFeatured.createdAt)}
                        </span>
                      </span>
                    </div>
                    <h2 className="mb-book-title">
                      {bookFeatured.readAt ? (getBilingualOriginal(bookFeatured.title) || "一封写给你的信") : "未启封信件"}
                    </h2>
                    <p className="mb-book-sub" aria-hidden="true">a letter for you</p>
                    <p className="mb-book-lede">
                      把想说的话折好，<br />
                      封进这封信里。<br />
                      等安静下来的时候，再拆开看。
                    </p>
                  </div>
                  <figure className="mb-book-photo">
                    <button
                      type="button"
                      className="mb-book-photo-card mb-book-photo-trigger"
                      onClick={() => openPhotoEditor("cover")}
                      aria-label="更换信集封面照片"
                      title="点击更换照片"
                    >
                      <img
                        src={bookPhotos.cover || BOOK_COVER_IMAGE_URL}
                        alt=""
                        style={cropStyle(bookCrops.cover)}
                        onError={event => {
                          if (event.currentTarget.src !== BOOK_COVER_IMAGE_URL) {
                            event.currentTarget.src = BOOK_COVER_IMAGE_URL;
                          }
                        }}
                      />
                    </button>
                    <span className="mb-book-tape" aria-hidden="true" />
                  </figure>
                </section>

                <section className="mb-book-row mb-book-mid-row">
                  <div className="mb-book-quote mb-book-card">
                    <span className="mb-book-quote-mark" aria-hidden="true">”</span>
                    <p className="mb-book-quote-lab">今 日 的 一 句</p>
                    <p className="mb-book-quote-text">{BOOK_QUOTE_TEXT}</p>
                    <p className="mb-book-quote-by">
                      —— {bookNow.getMonth() + 1}月{bookNow.getDate()}日，{timeOfDayLabel(bookNow)}
                    </p>
                    <p className="mb-book-sender">{bookFeatured.characterName}</p>
                  </div>

                  <div className="mb-book-toc" aria-label="信集目录">
                    <header className="mb-book-toc-head">
                      <b>目 录</b>
                      <span>CONTENTS</span>
                    </header>
                    <div className="mb-book-toc-list">
                      {visibleLetters.map((letter, index) => (
                        <button
                          key={letter.id}
                          type="button"
                          className="mb-book-toc-row"
                          data-unread={!letter.readAt ? "" : undefined}
                          data-active={bookFeatured?.id === letter.id ? "" : undefined}
                          onClick={() => setFeaturedLetterId(letter.id)}
                        >
                          <span className="mb-book-toc-no">{String(index + 1).padStart(2, "0")}</span>
                          <span className="mb-book-toc-title">
                            {!letter.readAt ? "未启封信件" : getBilingualOriginal(letter.title) || "一封写给你的信"}
                          </span>
                          {!letter.readAt ? <span className="mb-book-toc-dot" aria-label="未读" /> : null}
                          <span className="mb-book-toc-dots" aria-hidden="true" />
                          <span className="mb-book-toc-date">{dayStampLabel(letter.createdAt)}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>

                <section className="mb-book-row mb-book-bottom-row">
                  <button
                    type="button"
                    className="mb-book-body"
                    onClick={() => openLetter(bookFeatured.id)}
                    aria-label={bookFeatured.readAt ? `拆开${getBilingualOriginal(bookFeatured.title) || "一封写给你的信"}` : "启封查看信件正文"}
                  >
                    <header className="mb-book-body-head">
                      <b>
                        {letterOrdinal(bookFeaturedNumber)} · {bookFeatured.readAt ? (getBilingualOriginal(bookFeatured.title) || "一封写给你的信") : "未启封信件"}
                      </b>
                    </header>
                    <span className="mb-book-rule" aria-hidden="true" />
                    {bookFeatured.readAt ? (
                      <div className="mb-book-text">
                        <p>
                          <span className="mb-book-dc" aria-hidden="true">{bookFeaturedExcerpt.slice(0, 1)}</span>
                          {bookFeaturedExcerpt.slice(1)}
                        </p>
                      </div>
                    ) : (
                      <div className="mb-book-seal">启 封</div>
                    )}
                  </button>

                  <div className="mb-book-side-wrap">
                    <figure className="mb-book-side">
                      <button
                        type="button"
                        className="mb-book-photo-card mb-book-photo-trigger"
                        onClick={() => openPhotoEditor("side")}
                        aria-label="更换信集侧边照片"
                        title="点击更换照片"
                      >
                        <img
                          src={bookPhotos.side || BOOK_SIDE_IMAGE_URL}
                          alt=""
                          style={cropStyle(bookCrops.side)}
                          onError={event => {
                            if (event.currentTarget.src !== BOOK_SIDE_IMAGE_URL) {
                              event.currentTarget.src = BOOK_SIDE_IMAGE_URL;
                            }
                          }}
                        />
                      </button>
                      <figcaption>窗 边 · {spacedChinese(chineseMonth(bookNow.getMonth() + 1))} 月 的 早 晨</figcaption>
                    </figure>
                  </div>
                  <p className="mb-book-sign">
                    写 于 {spacedChinese(chineseMonth(new Date(bookFeatured.createdAt).getMonth() + 1))} 月 {spacedChinese(chineseDay(new Date(bookFeatured.createdAt).getDate()))} 日  ·  {bookFeaturedPeriod}  ·  灯 还 亮 着
                  </p>
                </section>
              </article>
            )}
          </div>

          <button
            type="button"
            className="mb-compose"
            onClick={() => { setManualError(""); setPicked([]); setPickerOpen(true); }}
            disabled={Boolean(manualBusyId)}
            aria-label="让角色写一封信"
            title="让角色写一封信"
          >
            <Plus size={16} strokeWidth={2} aria-hidden="true" />
            <span>{manualBusyId ? "正在写信…" : "让 TA 写信"}</span>
          </button>
        </div>
      )}

      {photoSlot ? (
        <div
          className="jb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={photoSlot === "cover" ? "更换信集封面照片" : "更换信集侧边照片"}
          onClick={() => setPhotoSlot(null)}
        >
          <div className="jb-modal jb-photo-editor" onClick={event => event.stopPropagation()}>
            <h2>{photoSlot === "cover" ? "信集封面照片" : "信集侧边照片"}</h2>
            <div
              className="jb-photo-editor-preview mb-photo-crop"
              onPointerDown={handleCropPointerDown}
              onPointerMove={handleCropPointerMove}
              onPointerUp={handleCropPointerUp}
              onPointerCancel={handleCropPointerUp}
              title="拖动图片选择展示区域"
            >
              <img src={currentPhotoUrl} alt="" draggable={false} style={cropStyle(photoCrop)} />
            </div>
            <p className="mb-photo-editor-hint">拖动图片选择裁切区域</p>
            <div className="mb-photo-editor-zoom">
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
                onClick={() => applyBookPhoto(undefined)}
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
                    applyBookPhotoUrl();
                  }
                }}
              />
              <button type="button" disabled={!photoUrlInput.trim() || photoBusy} onClick={applyBookPhotoUrl}>
                使用链接
              </button>
            </div>
            {photoError ? <p className="jb-photo-editor-error">{photoError}</p> : null}
            <div className="jb-modal-actions">
              <button type="button" onClick={() => setPhotoSlot(null)}>关闭</button>
              <button type="button" className="mb-photo-save" onClick={savePhotoCrop}>保存裁切</button>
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
                    applyBookPhoto(dataUrl, DEFAULT_MAILBOX_PHOTO_CROP, false);
                    setPhotoCrop(DEFAULT_MAILBOX_PHOTO_CROP);
                  })
                  .catch(error => setPhotoError(error instanceof Error ? error.message : "图片处理失败"))
                  .finally(() => setPhotoBusy(false));
              }}
            />
          </div>
        </div>
      ) : null}

      {pickerOpen ? (
        <div className="mb-overlay" data-ui="modal" onClick={() => setPickerOpen(false)}>
          <div
            className="jb-modal jb-picker"
            role="dialog"
            aria-modal="true"
            aria-label="让角色写信"
            onClick={event => event.stopPropagation()}
          >
            <h2>让 TA 写信</h2>
            <p>选一个或多个角色，让 TA 立刻给你写一封长信。</p>
            {composeCharacters.length === 0 ? (
              <p className="jb-stat-empty">还没有角色。</p>
            ) : (
              <>
                <div className="jb-char-picker jb-picker-list">
                  {composeCharacters.map(character => (
                    <button
                      key={character.id}
                      type="button"
                      data-active={picked.includes(character.id) ? "" : undefined}
                      onClick={() => setPicked(current => (
                        current.includes(character.id)
                          ? current.filter(id => id !== character.id)
                          : [...current, character.id]
                      ))}
                    >
                      {character.name}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="jb-picker-all"
                  onClick={() => setPicked(pickerAllPicked ? [] : composeCharacters.map(character => character.id))}
                >
                  {pickerAllPicked ? "取消全选" : "全选"}
                </button>
              </>
            )}
            <div className="jb-modal-actions">
              <button type="button" onClick={() => setPickerOpen(false)}>取消</button>
              <button
                type="button"
                className="jb-picker-go"
                disabled={picked.length === 0 || Boolean(manualBusyId)}
                onClick={() => { void handleComposeMany(picked); }}
              >
                {picked.length > 0 ? `让 ${picked.length} 位角色写` : "开始写"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteTargetId ? (
        <div className="mb-overlay" onClick={() => setDeleteTargetId(null)}>
          <div
            className="mb-modal mb-modal--confirm"
            data-ui="modal"
            role="dialog"
            aria-modal="true"
            aria-label="删除信件"
            onClick={event => event.stopPropagation()}
          >
            <header className="mb-modal-head">
              <h2>删除这封信？</h2>
              <button type="button" className="mb-modal-close" onClick={() => setDeleteTargetId(null)} aria-label="关闭">
                <X size={18} strokeWidth={1.8} />
              </button>
            </header>
            <p className="mb-modal-text">这封信会从信箱里移除。</p>
            <div className="mb-modal-actions">
              <button type="button" className="mb-btn-ghost" onClick={() => setDeleteTargetId(null)}>取消</button>
              <button type="button" className="mb-btn-danger" onClick={confirmDelete}>删除</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});
