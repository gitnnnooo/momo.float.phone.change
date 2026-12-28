"use client";

// 日记簿：正文阅读页与写作页。

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Camera, CheckCheck, ChevronDown, ChevronLeft, Heart, HeartPulse, ImagePlus, Loader2, MoonStar, Sparkles, Sprout, SquarePen, Sun, Trash2, UserRound, X } from "lucide-react";

import { generateImageForJournal, isJournalImageGenerationEnabled } from "@/lib/journal-engine";
import { loadUserIdentities } from "@/lib/settings-storage";
import { resolveChatScopeUserIdentity } from "@/lib/chat-scope-storage";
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
import { compressImageFile } from "@/lib/journal-image";
import { CachedImage, useCachedImageUrl } from "@/lib/use-cached-image";
import { loadManualShortMemories } from "@/lib/short-term-memory-records";
import { DEFAULT_PAPER_BG_URL, JOURNAL_MOOD_PRESETS, JOURNAL_QUOTE_TEXT, loadJournalEntries, upsertJournalEntry, type JournalEntry, type JournalPeekReaction, type JournalSettings } from "@/lib/journal-storage";
import { getBilingualOriginal } from "@/lib/bilingual-text";

import { JournalWeatherEffects } from "./journal-weather-effects";
import { JournalBilingualText } from "./journal-bilingual-text";
import {
  clockLabel,
  dateLineLabel,
  seasonDayIndex,
  seasonLabel,
  timeOfDayLabel,
} from "./journal-utils";

export type JournalDraft = {
  title: string;
  subtitle?: string;
  body: string;
  mood?: string;
  /** 随笔里的小词：第一个放圆环，其余排进随笔（最多 4 个） */
  moods?: string[];
  weather?: string;
  temperature?: string;
  image?: string;
  imageCaption?: string;
  /** 没上传图片时写的画面描述：保存后调用默认生图模型生成配图 */
  imagePrompt?: string;
  /** 配图来源：ai=模型生成，upload=自己上传 */
  imageSource?: "ai" | "upload";
  quote?: string;
  /** 以哪个 user 身份发表（随笔用） */
  userIdentityId?: string;
  /** 共鸣（角色可看）/ 沉淀（只留给自己） */
  visibility?: "resonate" | "settled";
  /** 点了「共鸣」按钮：无论开关如何都立即触发一次共鸣 */
  resonate?: boolean;
  createdAt?: string;
};

type JournalWorldWeather = {
  text: string;
  temp: number;
  worldName: string;
  city: string;
};

export function JournalReadView({ entry, settings, index, total, resonance, onBack, onDelete, onEdit, onToggleVisibility }: {
  entry: JournalEntry;
  settings: JournalSettings;
  /** 这是第几篇（1 起），用来显示「第 N 页 · 共 M 页」 */
  index: number;
  total: number;
  /** 这篇随笔收到的角色共鸣心声（便签显示在随笔下方） */
  resonance?: JournalPeekReaction[];
  onBack: () => void;
  onDelete: () => void;
  /** 自己的随笔可编辑；角色日记不传 */
  onEdit?: () => void;
  /** 自己的随笔可切换 共鸣/沉淀；角色日记不传 */
  onToggleVisibility?: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [confirmingSettle, setConfirmingSettle] = useState(false);
  const [confirmingResonate, setConfirmingResonate] = useState(false);
  const [currentImage, setCurrentImage] = useState<string | undefined>(entry.image);
  // 网络图片走本地缓存：第一次下载后就不再重复请求
  const paperBgSrc = useCachedImageUrl(settings.paperBgUrl?.trim() || DEFAULT_PAPER_BG_URL);
  const displayImage = useCachedImageUrl(currentImage);
  const [generatingImg, setGeneratingImg] = useState(false);
  const [imgError, setImgError] = useState("");
  const [showPrompt, setShowPrompt] = useState(false);

  // 保存后异步生成的配图写回条目时，同步到当前展示的图片
  useEffect(() => {
    setCurrentImage(entry.image);
  }, [entry.image]);

  const paragraphs = entry.body.split(/\n+/).map(line => line.trim()).filter(Boolean);
  const bilingualEnabled = settings.bilingualTranslationEnabled === true;
  const bilingualDefaultExpanded = settings.collapseBilingualTranslation === false;
  // 角色日记按结构块渲染（涂改块保留划掉的原句）；图片块由下方配图区展示；角色日记不显示待办块
  const bodyBlocks = (entry.blocks ?? []).filter(block =>
    block.type !== "image" && !(entry.author === "character" && block.type === "todo"));
  const created = new Date(entry.createdAt);
  const stampDay = Number.isNaN(created.getTime())
    ? "--.--"
    : `${String(created.getMonth() + 1).padStart(2, "0")}.${String(created.getDate()).padStart(2, "0")}`;
  const weekday = Number.isNaN(created.getTime()) ? "" : dateLineLabel(entry.createdAt).split(" ")[1] ?? "";
  const clock = clockLabel(entry.createdAt);
  const period = timeOfDayLabel(entry.createdAt);
  const season = seasonLabel(Number.isNaN(created.getTime()) ? new Date() : created);
  // 天气与温度只读条目里写下那一刻的快照，不跟随当前设置/世界天气变化
  const temperature = entry.temperature;
  const weather = entry.weather;

  // 检查系统生图是否就绪，且日记簿「生图」开关已打开
  const canGenerateImage = settings.enableImageGen && isJournalImageGenerationEnabled(entry.characterId);
  const originalTitle = getBilingualOriginal(entry.title || "").trim();
  const originalCaption = getBilingualOriginal(entry.imageCaption || "").trim();
  const promptText = entry.imagePrompt || originalCaption || (originalTitle ? `与「${originalTitle}」相关的生活画面静物` : "窗台上的小雏菊，冬日晨光漫照下的静物");

  const handleGenerateImageNow = async () => {
    if (generatingImg) return;
    setGeneratingImg(true);
    setImgError("");
    try {
      const generated = await generateImageForJournal({
        description: promptText,
        characterId: entry.characterId,
      });
      if (generated) {
        setCurrentImage(generated);
        upsertJournalEntry({
          ...entry,
          image: generated,
          imageSource: "ai",
          imagePrompt: promptText,
        });
      } else {
        setImgError("未成功生成图片，请检查生图模型配置");
      }
    } catch (err) {
      setImgError(err instanceof Error ? err.message : "生图失败");
    } finally {
      setGeneratingImg(false);
    }
  };

  // 心情小词：圆环里的 mood 排第一，其余随正文生成；所有标签一律最多 4 个字
  const defaultMoods = ["安静", "温暖", "有点困", "想早点睡"];
  const trimMoodWord = (word: string) => Array.from(word.trim()).slice(0, 4).join("");
  const moodWord = entry.mood ? trimMoodWord(entry.mood) : "";
  const generatedMoods = (entry.moods ?? []).map(item => trimMoodWord(item)).filter(Boolean).slice(0, 5);
  const selfMoods = Array.from(new Set([...JOURNAL_MOOD_PRESETS, ...settings.moods]));
  const ownMoods = (entry.moods ?? []).map(item => trimMoodWord(item)).filter(Boolean);
  const baseMoods = entry.author === "self"
    ? (entry.moods !== undefined ? ownMoods : selfMoods)
    : (generatedMoods.length > 0 ? generatedMoods : defaultMoods);
  const rawMoods = moodWord
    ? [moodWord, ...baseMoods.filter(item => item !== moodWord)]
    : baseMoods;
  const moodList = Array.from(new Set(rawMoods.map(trimMoodWord).filter(Boolean))).slice(0, 5);

  const quoteText = JOURNAL_QUOTE_TEXT;

  // 自己的随笔：页脚展示发表身份名
  const selfIdentityName = entry.author === "self"
    ? loadUserIdentities().find(item => item.id === entry.userIdentityId)?.name ?? resolveChatScopeUserIdentity()?.name
    : undefined;

  // 共鸣便签按时间正序：旧的在上面，新生成的在下面
  const resonanceNotes = useMemo(
    () => [...(resonance ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [resonance],
  );

  return (
    <section
      className="jb-app jb-read-app"
      data-paper-bg={settings.usePaperBg ? "" : undefined}
      style={paperBgSrc ? { "--jb-paper-bg-url": `url("${encodeURI(paperBgSrc)}")` } as CSSProperties : undefined}
    >
      <header className="jb-header jb-read-header">
        <button type="button" className="jb-icon-btn" onClick={onBack} aria-label="返回">
          <ChevronLeft size={20} />
        </button>
        <span className="jb-read-title">My Diary</span>
        <span className="jb-read-actions">
          {entry.author === "self" && onToggleVisibility ? (
            <button
              type="button"
              className="jb-read-toggle"
              onClick={() => {
                if (entry.visibility === "resonate") setConfirmingSettle(true);
                else setConfirmingResonate(true);
              }}
              title={entry.visibility === "resonate" ? "收回为沉淀，只留给自己" : "公开给同世界的角色共鸣"}
            >
              {entry.visibility === "resonate" ? (
                <MoonStar size={16} strokeWidth={1.8} aria-hidden="true" />
              ) : (
                <HeartPulse size={16} strokeWidth={1.8} aria-hidden="true" />
              )}
            </button>
          ) : null}
          {entry.author === "self" && onEdit ? (
            <button
              type="button"
              className="jb-icon-btn"
              aria-label="编辑这篇随笔"
              title="编辑这篇随笔"
              onClick={onEdit}
            >
              <SquarePen size={16} strokeWidth={1.8} />
            </button>
          ) : null}
          <button
            type="button"
            className="jb-icon-btn"
            aria-label="删除这篇日记"
            title="删除这篇日记"
            onClick={() => setConfirming(true)}
          >
            <Trash2 size={17} strokeWidth={1.8} />
          </button>
        </span>
      </header>

      <div className="jb-scroll jb-read-scroll">
        <article className="jb-page">
          {/* 左侧手账虚线裁切装订线与间隔圆点 */}
          <div className="jb-page-stitch-line" aria-hidden="true" />
          <div className="jb-page-stitch-dots" aria-hidden="true">
            <span /><span /><span /><span /><span /><span /><span />
          </div>

          <div className="jb-page-head">
            <div className="jb-page-date">
              <b>{stampDay}</b>
              <span className="jb-page-week">
                <strong>{weekday}</strong>
                <em>{clock}{period ? ` · ${period}` : ""}</em>
              </span>
            </div>
            <span className="jb-page-season">
              <Sun size={12} strokeWidth={1.9} aria-hidden="true" />
              {season}{temperature ? ` · ${temperature}` : weather ? ` · ${weather}` : ""}
            </span>
          </div>

          <div className="jb-page-title-wrap">
            <h1 className="jb-page-title">
              <JournalBilingualText
                text={entry.title || "安静的夜晚"}
                enabled={bilingualEnabled}
                defaultExpanded={bilingualDefaultExpanded}
              />
              <Sprout size={15} strokeWidth={1.8} className="jb-page-sprout" aria-hidden="true" />
            </h1>
            {entry.subtitle ? (
              <div className="jb-page-subtitle">{entry.subtitle}</div>
            ) : (
              <div className="jb-page-subtitle">a quiet night</div>
            )}
          </div>

          <div className="jb-page-body">
            {bodyBlocks.length > 0 ? bodyBlocks.map((block, index2) => {
              if (block.type === "correction") {
                return (
                  <p key={`${index2}-${block.text.slice(0, 6)}`} className="jb-page-correction">
                    <del>
                      <JournalBilingualText text={block.text} enabled={bilingualEnabled} defaultExpanded={bilingualDefaultExpanded} />
                    </del>
                    {block.replacement ? (
                      <ins>
                        <JournalBilingualText text={block.replacement} enabled={bilingualEnabled} defaultExpanded={bilingualDefaultExpanded} />
                      </ins>
                    ) : null}
                  </p>
                );
              }
              if (block.type === "quote") {
                return (
                  <blockquote key={`${index2}-${block.text.slice(0, 6)}`} className="jb-page-quote-line">
                    <JournalBilingualText text={block.text} enabled={bilingualEnabled} defaultExpanded={bilingualDefaultExpanded} />
                  </blockquote>
                );
              }
              if (block.type === "todo") {
                return (
                  <div key={`${index2}-${block.title ?? ""}`} className="jb-page-todo">
                    {block.title ? (
                      <p className="jb-page-todo-title">
                        <JournalBilingualText text={block.title} enabled={bilingualEnabled} defaultExpanded={bilingualDefaultExpanded} />
                      </p>
                    ) : null}
                    <ul>
                      {block.items.map((item, itemIndex) => (
                        <li key={`${itemIndex}-${item.text.slice(0, 6)}`} data-done={item.done ? "true" : "false"}>
                          <span aria-hidden="true" />
                          <p>
                            <JournalBilingualText text={item.text} enabled={bilingualEnabled} defaultExpanded={bilingualDefaultExpanded} />
                          </p>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              }
              if (block.type !== "paragraph") return null;
              return (
                <p key={`${index2}-${block.text.slice(0, 6)}`}>
                  <JournalBilingualText text={block.text} enabled={bilingualEnabled} defaultExpanded={bilingualDefaultExpanded} />
                </p>
              );
            }) : paragraphs.length > 0
              ? paragraphs.map((line, index2) => (
                <p key={`${index2}-${line.slice(0, 6)}`}>
                  <JournalBilingualText text={line} enabled={bilingualEnabled} defaultExpanded={bilingualDefaultExpanded} />
                </p>
              ))
              : <p className="jb-page-empty">这一篇还没有内容。</p>}
          </div>

          {currentImage ? (
            <>
              <figure className="jb-page-photo">
                <div className="jb-page-photo-frame">
                  <img src={displayImage} alt="" />
                  {/* 角色日记配图：查看提示词 / 重新生成 叠在图片底部 */}
                  {entry.author === "character" ? (
                    <div className="jb-photo-tools jb-photo-tools--on-photo">
                      <button
                        type="button"
                        className="jb-page-scene-btn"
                        onClick={() => setShowPrompt(true)}
                      >
                        <SquarePen size={11} strokeWidth={1.8} aria-hidden="true" />
                        <span>查看提示词</span>
                      </button>
                      {canGenerateImage ? (
                        <button
                          type="button"
                          className="jb-page-scene-btn"
                          disabled={generatingImg}
                          onClick={handleGenerateImageNow}
                        >
                          {generatingImg ? (
                            <>
                              <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                              <span>显影中…</span>
                            </>
                          ) : (
                            <>
                              <Sparkles size={11} aria-hidden="true" />
                              <span>重新生成</span>
                            </>
                          )}
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {entry.author === "character" ? (
                  entry.imageCaption ? (
                    <figcaption className="jb-page-photo-caption">
                      <JournalBilingualText
                        text={entry.imageCaption}
                        enabled={bilingualEnabled}
                        defaultExpanded={bilingualDefaultExpanded}
                      />
                    </figcaption>
                  ) : (
                    <figcaption className="jb-page-photo-caption">窗台上的小雏菊，还开着</figcaption>
                  )
                ) : null}
              </figure>
              {entry.author === "character" && imgError ? (
                <p className="jb-photo-error">{imgError}</p>
              ) : null}
            </>
          ) : entry.author === "character" ? (
            <div className="jb-page-scene-card">
              <div className="jb-page-scene-head">
                <span className="jb-page-scene-tag">
                  <Camera size={11} strokeWidth={1.8} aria-hidden="true" />
                  画面留白
                </span>
                {canGenerateImage ? (
                  <button
                    type="button"
                    className="jb-page-scene-btn"
                    disabled={generatingImg}
                    onClick={handleGenerateImageNow}
                  >
                    {generatingImg ? (
                      <>
                        <Loader2 size={11} className="animate-spin" aria-hidden="true" />
                        <span>显影中…</span>
                      </>
                    ) : (
                      <>
                        <Sparkles size={11} aria-hidden="true" />
                        <span>将画面印成照片</span>
                      </>
                    )}
                  </button>
                ) : null}
              </div>
              <p className="jb-page-scene-desc">
                {promptText}
              </p>
              {imgError ? <div className="jb-page-scene-err">{imgError}</div> : null}
            </div>
          ) : null}

          <div className="jb-page-moods">
            {moodWord ? (
              <span className="jb-page-mood-ring">
                <b>{moodWord}</b>
                <i>心情</i>
              </span>
            ) : null}
            <div className="jb-page-mood-chips">
              {moodList.map(mood => (
                <span key={mood} className="jb-page-chip" data-active={moodWord === mood ? "" : undefined}>
                  {mood}
                </span>
              ))}
            </div>
          </div>

          <div className="jb-page-divider" aria-hidden="true" />

          <div className="jb-page-foot">
            <span>{index}/{total}</span>
            {quoteText ? <p className="jb-page-foot-quote">「{quoteText}」</p> : null}
            <span className="jb-page-foot-right">
              <Heart size={10} fill="currentColor" strokeWidth={0} className="jb-page-heart" aria-hidden="true" />
              {entry.author === "character" && entry.characterName
                ? `${entry.characterName} · `
                : selfIdentityName
                  ? `${selfIdentityName} · `
                  : ""}
              第 {seasonDayIndex(entry.createdAt)} 天
            </span>
          </div>
        </article>

        {resonanceNotes.length > 0 ? (
          <section className="jb-resonance-notes" aria-label="角色的共鸣心声">
            <div className="jb-resonance-notes-title">
              <HeartPulse size={11} strokeWidth={1.8} aria-hidden="true" />
              <span>同世界的共鸣</span>
              <em>{resonanceNotes.length}</em>
            </div>
            <div className="jb-resonance-note-grid">
              {resonanceNotes.map(item => {
                // 这条心声是否已写入该角色的短期记忆（写入时用 journal_peek_<reactionId> 作记忆 id）
                const remembered = Boolean(item.characterId) && loadManualShortMemories(item.characterId)
                  .some(memory => memory.id === `journal_peek_${item.id}`);
                return (
                  <figure key={item.id} className="jb-resonance-note">
                    <span className="jb-resonance-tape" aria-hidden="true" />
                    <figcaption>
                      <strong>{item.characterName}</strong>
                      <time>{clockLabel(item.createdAt)}</time>
                    </figcaption>
                    <blockquote>
                      <JournalBilingualText
                        text={item.text}
                        enabled={bilingualEnabled}
                        defaultExpanded={bilingualDefaultExpanded}
                      />
                    </blockquote>
                    {remembered ? (
                      <span className="jb-resonance-remembered" title="已写入角色记忆" aria-label="已写入角色记忆">
                        <CheckCheck size={13} strokeWidth={2} aria-hidden="true" />
                      </span>
                    ) : null}
                  </figure>
                );
              })}
            </div>
          </section>
        ) : null}
      </div>

      {confirmingResonate ? (
        <div className="jb-modal-backdrop" role="dialog" aria-modal="true" aria-label="让它共鸣" onClick={() => setConfirmingResonate(false)}>
          <div className="jb-modal" onClick={event => event.stopPropagation()}>
            <div className="jb-modal-icon"><HeartPulse size={22} strokeWidth={1.8} /></div>
            <h2>让它共鸣</h2>
            <p>公开后，同一世界的角色会随机前来留下心声；如果开启了「心声写入角色记忆」，还会记进他们的短期记忆。</p>
            <div className="jb-modal-actions">
              <button type="button" onClick={() => setConfirmingResonate(false)}>取消</button>
              <button
                type="button"
                className="jb-danger"
                onClick={() => {
                  setConfirmingResonate(false);
                  onToggleVisibility?.();
                }}
              >
                确定共鸣
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirmingSettle ? (
        <div className="jb-modal-backdrop" role="dialog" aria-modal="true" aria-label="收回沉淀" onClick={() => setConfirmingSettle(false)}>
          <div className="jb-modal" onClick={event => event.stopPropagation()}>
            <div className="jb-modal-icon"><MoonStar size={22} strokeWidth={1.8} /></div>
            <h2>收回沉淀</h2>
            <p>这篇随笔会重新只留给自己，相关角色短期记忆里关于它的共鸣心声也会一并删除。</p>
            <div className="jb-modal-actions">
              <button type="button" onClick={() => setConfirmingSettle(false)}>取消</button>
              <button
                type="button"
                className="jb-danger"
                onClick={() => {
                  setConfirmingSettle(false);
                  onToggleVisibility?.();
                }}
              >
                确定沉淀
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirming ? (
        <div className="jb-modal-backdrop" role="dialog" aria-modal="true" aria-label="删除日记" onClick={() => setConfirming(false)}>
          <div className="jb-modal" onClick={event => event.stopPropagation()}>
            <div className="jb-modal-icon"><Trash2 size={22} strokeWidth={1.8} /></div>
            <h2>删除这篇日记</h2>
            <div className="jb-modal-actions">
              <button type="button" onClick={() => setConfirming(false)}>取消</button>
              <button type="button" className="jb-danger" onClick={onDelete}>删除</button>
            </div>
          </div>
        </div>
      ) : null}

      {showPrompt ? (
        <div
          className="jb-modal-backdrop jb-photo-prompt-layer"
          role="dialog"
          aria-modal="true"
          aria-label="生图提示词"
          onClick={() => setShowPrompt(false)}
        >
          <div className="jb-photo-prompt-card" onClick={event => event.stopPropagation()}>
            <div className="jb-photo-prompt-head">
              <span>
                <Sparkles size={13} strokeWidth={1.8} aria-hidden="true" />
                生图提示词
              </span>
              <button
                type="button"
                className="jb-photo-prompt-close"
                aria-label="关闭"
                onClick={() => setShowPrompt(false)}
              >
                <X size={15} strokeWidth={1.9} />
              </button>
            </div>
            <p className="jb-photo-prompt-text">{promptText}</p>
          </div>
        </div>
      ) : null}

      <JournalWeatherEffects weather={weather} enabled={settings.weatherEffects !== false} />
    </section>
  );
}

export function JournalWriteView({ entry, settings, onCancel, onSave, onAddMood }: {
  entry: JournalEntry | null;
  settings: JournalSettings;
  onCancel: () => void;
  onSave: (draft: JournalDraft) => void;
  onAddMood?: (mood: string) => void;
}) {
  const [title, setTitle] = useState(entry?.title ?? "");
  const [body, setBody] = useState(entry?.body ?? "");
  // 多选心情：第一个放圆环，其余排进随笔，最多 5 个
  const [selectedMoods, setSelectedMoods] = useState<string[]>(() => {
    const words = [entry?.mood ?? "", ...(entry?.moods ?? [])]
      .map(item => item.trim().slice(0, 4))
      .filter(Boolean);
    return Array.from(new Set(words)).slice(0, 5);
  });
  const [customMoodOpen, setCustomMoodOpen] = useState(false);
  const [customMood, setCustomMood] = useState("");
  const [image, setImage] = useState(entry?.image ?? "");
  // 网络图片走本地缓存：第一次下载后就不再重复请求
  const paperBgSrc = useCachedImageUrl(settings.paperBgUrl?.trim() || DEFAULT_PAPER_BG_URL);
  const displayImage = useCachedImageUrl(image);
  const [imageSource, setImageSource] = useState<"ai" | "upload" | undefined>(entry?.imageSource);
  const [imagePrompt, setImagePrompt] = useState(entry?.imagePrompt ?? "");
  // 点「文字生图」后把照片位变成画面描述编辑框
  const [promptMode, setPromptMode] = useState(() => Boolean(entry?.imagePrompt && !entry?.image));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmingSettle, setConfirmingSettle] = useState(false);
  const [confirmingResonate, setConfirmingResonate] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const canSave = body.trim().length > 0;
  const mood = selectedMoods[0] ?? "";
  // 编辑已有随笔时改成沉淀/共鸣，需要先确认（会删记忆 / 触发角色来访）
  const wasResonate = entry !== null && (entry.visibility ?? "resonate") === "resonate";
  const wasSettled = entry !== null && entry.visibility === "settled";

  const toggleMood = (item: string) => {
    setSelectedMoods(current => {
      if (current.includes(item)) return current.filter(word => word !== item);
      if (current.length >= 5) return current;
      return [...current, item];
    });
  };

  // 固定常用心情 + 自己添加过的自定义心情 + 当前已选的自定义词
  const customSavedMoods = settings.moods.filter(item => !JOURNAL_MOOD_PRESETS.includes(item));
  const moodOptions = Array.from(new Set([
    ...selectedMoods.filter(item => !JOURNAL_MOOD_PRESETS.includes(item) && !customSavedMoods.includes(item)),
    ...JOURNAL_MOOD_PRESETS,
    ...customSavedMoods,
  ]));
  const addCustomMood = () => {
    const word = customMood.trim().slice(0, 4);
    if (!word) {
      setCustomMoodOpen(false);
      return;
    }
    onAddMood?.(word);
    setSelectedMoods(current => (current.includes(word) || current.length >= 5 ? current : [...current, word]));
    setCustomMood("");
    setCustomMoodOpen(false);
  };

  // 发表身份：默认跟随当前聊天身份，可选切换
  const [identityId, setIdentityId] = useState(() =>
    entry?.userIdentityId ?? resolveChatScopeUserIdentity()?.id ?? loadUserIdentities()[0]?.id ?? ""
  );
  const [identityOpen, setIdentityOpen] = useState(false);
  const identityAnchorRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!identityOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!identityAnchorRef.current?.contains(event.target as Node)) setIdentityOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [identityOpen]);
  const identities = loadUserIdentities();
  const activeIdentity = identities.find(item => item.id === identityId) ?? resolveChatScopeUserIdentity();

  // 天气跟随所选身份的世界：多世界时取最新有日记动态的世界，无数据回落日记簿设置
  const weatherWorldId = useMemo(() => {
    const worldIds = activeIdentity?.worldIds?.length ? activeIdentity.worldIds : null;
    if (!worldIds) return null;
    for (const item of loadJournalEntries()) {
      if (item.author !== "character" || !item.characterId) continue;
      const worldId = getCharacterWorldGroupId(item.characterId);
      if (worldId && worldIds.includes(worldId)) return worldId;
    }
    return worldIds[0];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identityId]);
  const [worldWeather, setWorldWeather] = useState<JournalWorldWeather | null>(null);
  useEffect(() => {
    let cancelled = false;
    const findGroup = () => (weatherWorldId
      ? loadCharacterWorldGroups().find(item => item.id === weatherWorldId) ?? null
      : null);
    const read = (): JournalWorldWeather | null => {
      const group = findGroup();
      const weather = resolveWorldModuleWeather(group);
      if (!weather) return null;
      return {
        text: weather.text,
        temp: weather.temp,
        city: weather.city,
        worldName: group?.name || "",
      };
    };
    const apply = () => {
      if (!cancelled) setWorldWeather(read());
    };
    apply();
    const city = resolveWorldWeatherCity(findGroup());
    if (city) void refreshRealCityWeather(city).catch(() => {});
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

  const handlePickImage = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      setImage(await compressImageFile(file));
      setImageSource("upload");
    } catch (err) {
      setError(err instanceof Error ? err.message : "图片处理失败");
    } finally {
      setBusy(false);
    }
  };

  const handleSave = (visibility: "resonate" | "settled", resonate = false) => {
    if (!canSave) return;
    onSave({
      title,
      subtitle: entry?.subtitle,
      body,
      mood: selectedMoods[0] || undefined,
      moods: selectedMoods.slice(1),
      weather: weather || undefined,
      temperature: temperature || undefined,
      image,
      imageSource: image ? imageSource : undefined,
      imageCaption: entry?.imageCaption,
      imagePrompt: image ? (entry?.imagePrompt ?? undefined) : (imagePrompt.trim() || undefined),
      userIdentityId: identityId || undefined,
      visibility,
      resonate,
      createdAt: entry?.createdAt,
    });
  };

  const created = new Date(entry?.createdAt ?? new Date().toISOString());
  const stampDay = Number.isNaN(created.getTime())
    ? "--.--"
    : `${String(created.getMonth() + 1).padStart(2, "0")}.${String(created.getDate()).padStart(2, "0")}`;
  const weekday = Number.isNaN(created.getTime()) ? "" : dateLineLabel(entry?.createdAt ?? new Date().toISOString()).split(" ")[1] ?? "";
  const clock = clockLabel(entry?.createdAt ?? new Date().toISOString());
  const period = timeOfDayLabel(entry?.createdAt ?? new Date().toISOString());
  const season = seasonLabel(Number.isNaN(created.getTime()) ? new Date() : created);
  // 编辑已有随笔时沿用写下那一刻保存的天气；新随笔才取当前世界天气
  const weather = entry?.weather ?? worldWeather?.text ?? settings.weather;
  const temperature = entry?.temperature ?? (worldWeather ? `${worldWeather.temp}°` : settings.temperature);

  return (
    <section
      className="jb-app jb-write-app"
      data-paper-bg={settings.usePaperBg ? "" : undefined}
      style={paperBgSrc ? { "--jb-paper-bg-url": `url("${encodeURI(paperBgSrc)}")` } as CSSProperties : undefined}
    >
      <header className="jb-header jb-read-header">
        <button type="button" className="jb-icon-btn" onClick={onCancel} aria-label="返回">
          <ChevronLeft size={20} />
        </button>
        <span className="jb-read-title">{entry ? "编辑随笔" : "写随笔"}</span>
        {/* 占位：和左侧返回键同宽，让标题保持居中 */}
        <span className="jb-header-spacer" aria-hidden="true" />
      </header>

      <div className="jb-scroll jb-read-scroll">
        <article className={`jb-page jb-write-page${image ? " jb-write-page--has-image" : ""}`}>
          {/* 左侧手账虚线裁切装订线与间隔圆点 */}
          <div className="jb-page-stitch-line" aria-hidden="true" />
          <div className="jb-page-stitch-dots" aria-hidden="true">
            <span /><span /><span /><span /><span /><span /><span />
          </div>

          <div className="jb-page-head">
            <div className="jb-page-date">
              <b>{stampDay}</b>
              <span className="jb-page-week">
                <strong>{weekday}</strong>
                <em>{clock}{period ? ` · ${period}` : ""}</em>
              </span>
            </div>
            <span
              className="jb-page-season"
              title={worldWeather ? `${worldWeather.city}${worldWeather.worldName ? ` · ${worldWeather.worldName}` : ""} · ${worldWeather.text} ${worldWeather.temp}°` : undefined}
            >
              <Sun size={12} strokeWidth={1.9} aria-hidden="true" />
              {season}{temperature ? ` · ${temperature}` : weather ? ` · ${weather}` : ""}
            </span>
          </div>

          <div className="jb-page-title-wrap">
            <input
              className="jb-page-title jb-write-title"
              value={title}
              placeholder="给今天起个标题"
              onChange={event => setTitle(event.target.value)}
              maxLength={40}
            />
            <div className="jb-page-subtitle">a quiet note</div>
          </div>

          <textarea
            className="jb-write-body"
            value={body}
            placeholder="写下此刻的心情，和今天的小事…"
            onChange={event => setBody(event.target.value)}
          />

          {image ? (
            <figure className="jb-page-photo jb-write-photo">
              <div className="jb-page-photo-frame">
                <img src={displayImage} alt="" />
              </div>
              <button
                type="button"
                className="jb-write-photo-remove"
                aria-label="移除插图"
                onClick={() => {
                  setImage("");
                  setImageSource(undefined);
                }}
              >
                <Trash2 size={13} strokeWidth={1.8} />
              </button>
            </figure>
          ) : promptMode ? (
            <div className="jb-write-photo-add jb-write-photo-promptbox">
              <textarea
                className="jb-write-image-prompt"
                value={imagePrompt}
                placeholder="写一段画面描述，保存后自动生成配图…"
                onChange={event => setImagePrompt(event.target.value)}
                maxLength={120}
                rows={3}
                disabled={busy}
                autoFocus
              />
              <button
                type="button"
                className="jb-write-photo-cancel"
                onClick={() => {
                  setImagePrompt("");
                  setPromptMode(false);
                }}
              >
                取消
              </button>
            </div>
          ) : (
            <div className="jb-write-photo-add jb-write-photo-pick">
              <button
                type="button"
                className="jb-write-photo-btn"
                onClick={() => fileRef.current?.click()}
                disabled={busy}
              >
                <ImagePlus size={14} strokeWidth={1.8} aria-hidden="true" />
                <span>{busy ? "处理中…" : "上传图片"}</span>
              </button>
              <span className="jb-write-photo-divider" aria-hidden="true" />
              <button
                type="button"
                className="jb-write-photo-btn"
                onClick={() => setPromptMode(true)}
              >
                <Sparkles size={14} strokeWidth={1.8} aria-hidden="true" />
                <span>文字生图</span>
              </button>
            </div>
          )}

          <div className="jb-page-moods">
            {mood ? (
              <span className="jb-page-mood-ring">
                <b>{mood}</b>
                <i>心情</i>
              </span>
            ) : null}
            <div className="jb-page-mood-chips" title="最先选中的放进圆环，其余排进随笔">
              {moodOptions.map(item => (
                <button
                  key={item}
                  type="button"
                  className="jb-page-chip"
                  data-active={selectedMoods.includes(item) ? "" : undefined}
                  onClick={() => toggleMood(item)}
                >
                  {item}
                </button>
              ))}
              {customMoodOpen ? (
                <input
                  className="jb-mood-custom-input"
                  value={customMood}
                  placeholder="自定义"
                  maxLength={4}
                  autoFocus
                  onChange={event => setCustomMood(event.target.value)}
                  onBlur={addCustomMood}
                  onKeyDown={event => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addCustomMood();
                    } else if (event.key === "Escape") {
                      setCustomMood("");
                      setCustomMoodOpen(false);
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="jb-page-chip jb-page-chip--add"
                  onClick={() => setCustomMoodOpen(true)}
                >
                  ＋ 自定义
                </button>
              )}
            </div>
          </div>

          <div className="jb-page-divider" aria-hidden="true" />

          <div className="jb-page-quote">
            <p>「{JOURNAL_QUOTE_TEXT}」</p>
          </div>

          <div className="jb-page-foot">
            <span>{entry ? "编辑这篇随笔" : "随笔 · 新的一篇"}</span>
            <span ref={identityAnchorRef} className="jb-page-foot-right jb-write-identity-anchor">
              {identityOpen ? (
                <span className="jb-identity-pop" role="dialog" aria-label="选择发表身份">
                  {identities.length === 0 ? (
                    <span className="jb-identity-empty">暂无可选身份</span>
                  ) : identities.map(identity => (
                    <button
                      key={identity.id}
                      type="button"
                      data-active={identity.id === identityId ? "" : undefined}
                      onClick={() => {
                        setIdentityId(identity.id);
                        setIdentityOpen(false);
                      }}
                    >
                      {identity.avatarUrl ? (
                        <CachedImage src={identity.avatarUrl} alt="" />
                      ) : (
                        <span className="jb-identity-avatar"><UserRound size={12} aria-hidden="true" /></span>
                      )}
                      <span className="jb-identity-name">{identity.name || "未命名身份"}</span>
                    </button>
                  ))}
                </span>
              ) : null}
              <button
                type="button"
                className="jb-write-identity"
                onClick={() => setIdentityOpen(open => !open)}
                aria-expanded={identityOpen}
                aria-label="选择发表身份"
                title="选择发表身份"
              >
                <Heart size={10} fill="currentColor" strokeWidth={0} className="jb-page-heart" aria-hidden="true" />
                {activeIdentity?.name || "选择身份"}
                <ChevronDown size={10} strokeWidth={1.8} className="jb-write-identity-caret" aria-hidden="true" />
              </button>
              {" · "}
              第 {seasonDayIndex(entry?.createdAt ?? new Date().toISOString())} 天
            </span>
          </div>
        </article>
      </div>

      <div className="jb-write-actions">
        <button
          type="button"
          className="jb-write-resonate"
          disabled={!canSave || busy}
          onClick={() => (wasSettled ? setConfirmingResonate(true) : handleSave("resonate", true))}
        >
          <HeartPulse size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>共鸣</span>
        </button>
        <button
          type="button"
          disabled={!canSave || busy}
          onClick={() => (wasResonate ? setConfirmingSettle(true) : handleSave("settled"))}
        >
          <MoonStar size={14} strokeWidth={1.8} aria-hidden="true" />
          <span>沉淀</span>
        </button>
      </div>

      {error ? <p className="jb-write-error">{error}</p> : null}

      {confirmingResonate ? (
        <div className="jb-modal-backdrop" role="dialog" aria-modal="true" aria-label="让它共鸣" onClick={() => setConfirmingResonate(false)}>
          <div className="jb-modal" onClick={event => event.stopPropagation()}>
            <div className="jb-modal-icon"><HeartPulse size={22} strokeWidth={1.8} /></div>
            <h2>让它共鸣</h2>
            <p>公开后，同一世界的角色会随机前来留下心声；如果开启了「心声写入角色记忆」，还会记进他们的短期记忆。</p>
            <div className="jb-modal-actions">
              <button type="button" onClick={() => setConfirmingResonate(false)}>取消</button>
              <button
                type="button"
                className="jb-danger"
                onClick={() => {
                  setConfirmingResonate(false);
                  handleSave("resonate", true);
                }}
              >
                确定共鸣
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {confirmingSettle ? (
        <div className="jb-modal-backdrop" role="dialog" aria-modal="true" aria-label="沉淀随笔" onClick={() => setConfirmingSettle(false)}>
          <div className="jb-modal" onClick={event => event.stopPropagation()}>
            <div className="jb-modal-icon"><MoonStar size={22} strokeWidth={1.8} /></div>
            <h2>沉淀为只留给自己</h2>
            <p>改成沉淀后，相关角色短期记忆里关于这篇随笔的共鸣心声会被删除。</p>
            <div className="jb-modal-actions">
              <button type="button" onClick={() => setConfirmingSettle(false)}>取消</button>
              <button
                type="button"
                className="jb-danger"
                onClick={() => {
                  setConfirmingSettle(false);
                  handleSave("settled");
                }}
              >
                确定沉淀
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={event => {
          void handlePickImage(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <JournalWeatherEffects weather={weather} enabled={settings.weatherEffects !== false} />
    </section>
  );
}
