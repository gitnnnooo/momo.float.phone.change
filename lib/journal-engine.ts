// 日记簿 · 角色写日记：复用「手记」已有的生成能力，产出日记簿条目。
// 绑定优先解析「日记簿」，未单独设置时回退到「手记」。

import { loadCharacters } from "./character-storage";
import { loadMailboxLetters } from "./mailbox-storage";
import { getCharacterWorldGroupId } from "./character-world-storage";
import { generateDiaryEntryForCharacter } from "./diary-entry-engine";
import type { DiaryEntry, DiaryEntryBlock } from "./diary-entry-types";
import { loadWorldState } from "./world-state-storage";
import { formatWorldDateKey, resolveWorldNow } from "./world-state-clock";
import { resolveHourlyWeather } from "./world-state-weather";
import { resolveCharacterMappedWeather } from "./weather-resource-store";
import {
  generateImageFromConfiguredApi,
  resolveConfiguredImageGenerationSettings,
} from "./image-generation-service";
import {
  createJournalEntry,
  deleteJournalPeekReactionsForEntry,
  journalDayKey,
  loadJournalEntries,
  loadJournalPeekReactions,
  recordCharacterJournalWritten,
  upsertJournalEntry,
  JOURNAL_QUOTE_TEXT,
  type JournalEntry,
  type JournalSettings,
} from "./journal-storage";
import { deleteManualShortMemoriesByIds, importShortMemories, loadManualShortMemories, persistShortMemoryChanges, SHORT_MEMORY_CHANGED } from "./short-term-memory-records";
import { looksLikeLLMRefusal } from "./llm-refusal";
import { getBilingualOriginal } from "./bilingual-text";

export type GeneratedJournalDraft = {
  title: string;
  body: string;
  blocks?: DiaryEntryBlock[];
  mood: string;
  characterId: string;
  characterName: string;
  imagePrompt?: string;
  imageCaption?: string;
  quote?: string;
  moods?: string[];
  subtitle?: string;
};

/** 检查生图模型是否开启并且可用 */
export function isJournalImageGenerationEnabled(characterId?: string): boolean {
  try {
    const settings = resolveConfiguredImageGenerationSettings(characterId, "journal", "diary");
    return Boolean(settings.enabled);
  } catch {
    return false;
  }
}

/** 为日记尝试生成配图，若生成失败或未开启则返回 null */
export async function generateImageForJournal(params: {
  description: string;
  characterId?: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  const desc = params.description.trim();
  if (!desc) return null;
  try {
    const prompt = `${desc}, warm cozy lighting, aesthetic polaroid photography, soft daylight, nostalgic atmosphere, high quality, film grain`;
    const res = await generateImageFromConfiguredApi({
      description: prompt,
      characterId: params.characterId,
      appId: "journal",
      fallbackAppId: "diary",
      useReferenceImage: false,
      signal: params.signal,
    });
    return res?.dataUrl || res?.mediaRef || null;
  } catch (err) {
    console.warn("日记配图生成跳过或失败:", err);
    return null;
  }
}

/** 从设置的心情标签里取一个（模型没给心情时兜底） */
function pickMood(settings: JournalSettings, seed: string): string {
  const moods = settings.moods.filter(Boolean);
  if (moods.length === 0) return "";
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) % 100000;
  return moods[hash % moods.length];
}

/**
 * 兜底配图 A：模型没给 image 块时，从正文里挑一件最具体的物件，
 * 拼成能直接生图的静物画面描述（只写看得见的东西）。
 */
const JOURNAL_IMAGE_KEYWORD_SCENES: Array<{ keywords: string[]; description: string; caption: string }> = [
  { keywords: ["热红酒", "红酒", "果酒", "酒"], description: "窗边木桌上的一杯热红酒，旁边散着肉桂与橙片，暖黄灯光落在桌面", caption: "一杯热红酒" },
  { keywords: ["咖啡"], description: "书桌一角的一杯热咖啡，白色瓷杯冒着热气，晨光落在桌面", caption: "一杯热咖啡" },
  { keywords: ["茶"], description: "窗台上的一只茶杯，热气袅袅，旁边放着翻开的书页", caption: "窗边的茶" },
  { keywords: ["苹果派", "蛋糕", "甜点", "面包", "饼干", "烤", "派"], description: "厨房木桌上刚出炉的烘焙甜点，旁边放着一杯热牛奶", caption: "刚出炉的甜点" },
  { keywords: ["花", "雏菊", "玫瑰", "百合"], description: "窗台上的一瓶小雏菊，花瓣被晨光照亮，背景是浅色窗帘", caption: "窗台的小雏菊" },
  { keywords: ["信纸", "信件", "写信", "手账", "日记", "笔记", "钢笔", "书", "页"], description: "书桌一角摊开的手账与一支钢笔，旁边压着几张信纸", caption: "摊开的手账" },
  { keywords: ["手机", "屏幕", "消息"], description: "床头亮着微光的手机与柔软的被子一角，夜晚暖光", caption: "夜晚的手机屏" },
  { keywords: ["雨", "潮湿", "水痕"], description: "挂着雨痕的玻璃窗，窗台上放着一杯热饮，窗外是灰蓝的雨天", caption: "雨天的窗" },
  { keywords: ["雪", "初雪", "飘雪"], description: "落了一层薄雪的窗沿，屋里透出暖黄的灯光", caption: "落雪的窗沿" },
  { keywords: ["月亮", "月光", "星", "深夜", "夜晚"], description: "窗边的书桌与一盏亮着的台灯，窗外是深蓝的夜色和月光", caption: "窗边的夜色" },
  { keywords: ["台灯", "灯", "烛"], description: "桌角一盏亮着的小台灯，暖光落在一本合上的书上", caption: "桌角的灯" },
  { keywords: ["猫", "狗", "宠物"], description: "蜷在沙发一角打盹的猫，身旁搭着柔软的毛毯", caption: "打盹的小猫" },
  { keywords: ["围巾", "毛衣", "外套", "冬", "冷"], description: "椅背上搭着的围巾与一杯热饮，冬日午后的阳光", caption: "冬日午后" },
  { keywords: ["窗", "阳光", "晴", "晨", "午后"], description: "阳光洒在窗台与书桌一角，玻璃杯折射出明亮的光斑", caption: "窗边的阳光" },
];

/** 兜底配图 B：正文里找不到具体物件时，按 日期+角色 轮换的安全静物场景 */
const JOURNAL_IMAGE_DEFAULT_SCENES: Array<{ description: string; caption: string }> = [
  { description: "窗台上的小雏菊与半杯热茶，冬日晨光漫照", caption: "窗台的小雏菊" },
  { description: "书桌一角摊开的手账与钢笔，台灯洒下暖黄光晕", caption: "书桌的一角" },
  { description: "雨天的玻璃窗与一盏台灯，窗上挂着细细的水痕", caption: "雨天的窗边" },
  { description: "床头叠好的毛毯与一只毛绒玩偶，傍晚的暖光", caption: "床头的一角" },
  { description: "木桌上的一杯热牛奶与翻开的书，清晨的柔光", caption: "清晨的桌面" },
];

function pickJournalFallbackImage(body: string, seed: string): { description: string; caption: string } {
  const text = body ?? "";
  const matched = JOURNAL_IMAGE_KEYWORD_SCENES.find(item => item.keywords.some(word => text.includes(word)));
  if (matched) return { description: matched.description, caption: matched.caption };
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) % 100000;
  const scene = JOURNAL_IMAGE_DEFAULT_SCENES[hash % JOURNAL_IMAGE_DEFAULT_SCENES.length];
  return { description: scene.description, caption: scene.caption };
}

/** 让指定角色写一篇日记，返回可直接落库的草稿。 */
export async function generateJournalDraft(characterId: string): Promise<GeneratedJournalDraft> {
  const character = loadCharacters().find(item => item.id === characterId);
  if (!character) throw new Error("没有找到这个角色");
  // 传空历史：日记簿与旧手记的历史不互通，避免把两套条目混进同一个 prompt
  const history: DiaryEntry[] = [];
  const parsed = await generateDiaryEntryForCharacter(characterId, history, "manual", { bindingAppId: "journal" });
  // 模型拒答 / 安全过滤 / 异常兜底文本：不写入日记，直接视为失败
  if (looksLikeLLMRefusal(`${parsed.title}\n${parsed.body}`)) {
    throw new Error("生成失败：模型拒绝了这次内容或返回了异常文本，日记未保存");
  }

  // 从 blocks 中寻找 image 块作为画面描述
  const imageBlock = parsed.blocks.find(b => b.type === "image") as { type: "image"; caption?: string; description: string } | undefined;

  // 心情小词：随正文生成，每个不超过 4 个字；圆环 mood 也限制在 4 字以内，超长时用第一个心情小词兜底
  const moods = (parsed.tags ?? [])
    .map(tag => tag.trim())
    .filter(tag => Boolean(tag) && [...tag].length <= 4)
    .slice(0, 5);
  const rawMood = (parsed.mood ?? "").trim();
  const moodWord = rawMood && [...rawMood].length <= 4 ? rawMood : (moods[0] ?? "");

  // 模型没给 image 块 / 只给了不完整描述时的兜底画面：先抓正文里的具体物件，再退回固定安全场景轮换
  const fallbackImage = pickJournalFallbackImage(parsed.body || "", `${characterId}:${journalDayKey()}`);

  const imagePrompt = imageBlock?.description?.trim() || fallbackImage.description;
  const imageCaption = imageBlock?.caption?.trim() || fallbackImage.caption;

  return {
    title: parsed.title || "无题",
    body: parsed.body || "",
    blocks: parsed.blocks,
    mood: moodWord,
    moods,
    characterId,
    characterName: character.name,
    imagePrompt,
    imageCaption,
    quote: JOURNAL_QUOTE_TEXT,
    subtitle: "a quiet night",
  };
}

/** 写下那一刻的天气快照：优先取角色映射的真实城市，其次角色所在世界当天的天气，没有则回落到日记簿设置 */
function snapshotCharacterWeather(characterId: string, settings: JournalSettings): { weather?: string; temperature?: string } {
  try {
    const worldId = getCharacterWorldGroupId(characterId);
    const state = worldId ? loadWorldState(worldId) : null;
    const worldNow = state ? resolveWorldNow(state) : new Date();
    const todayKey = formatWorldDateKey(new Date(worldNow.getFullYear(), worldNow.getMonth(), worldNow.getDate()));
    const mapped = resolveCharacterMappedWeather(characterId, todayKey);
    const day = mapped?.day ?? state?.weather[todayKey];
    if (day) {
      const hours = resolveHourlyWeather(day);
      const hour = mapped ? mapped.current.hour : worldNow.getHours();
      const current = hours.find(item => item.hour === hour) ?? hours[hours.length - 1];
      const temp = current?.temp ?? mapped?.current.temp ?? day.tempHigh;
      return {
        weather: day.text || settings.weather || undefined,
        temperature: Number.isFinite(temp) ? `${temp}°` : settings.temperature || undefined,
      };
    }
  } catch {
    // 世界天气不可用时回落到设置
  }
  return { weather: settings.weather || undefined, temperature: settings.temperature || undefined };
}

/** 定时写日记被手动写作让位时抛出的错误：不落库、不标记失败，下次检查再试 */
export class JournalWritePreemptedError extends Error {
  constructor() {
    super("手动写作进行中，定时日记已让位");
    this.name = "JournalWritePreemptedError";
  }
}

export type JournalWriteOrigin = "manual" | "timer";

/** 「记录今天」正在手动生成的手动写作计数 */
let manualJournalWriteDepth = 0;
/** 每次手动生成开始时自增，用来识别「生成途中用户手动写了日记」 */
let manualJournalWriteEpoch = 0;

export function beginManualJournalWrite(): void {
  manualJournalWriteDepth += 1;
  manualJournalWriteEpoch += 1;
}

export function endManualJournalWrite(): void {
  manualJournalWriteDepth = Math.max(0, manualJournalWriteDepth - 1);
}

export function isManualJournalWriteInProgress(): boolean {
  return manualJournalWriteDepth > 0;
}

/** 同一角色正在写的日记：定时与手动同时触发时复用同一次生成，避免一次写出多篇 */
const inFlightJournalWrites = new Map<string, Promise<JournalEntry>>();

/** 生成并直接写进日记簿，返回落库的条目。 */
export function writeCharacterJournal(
  characterId: string,
  settings: JournalSettings,
  options?: { origin?: JournalWriteOrigin },
): Promise<JournalEntry> {
  const origin = options?.origin ?? "manual";
  const existing = inFlightJournalWrites.get(characterId);
  if (existing) {
    // 手动「记录今天」优先：若正在进行的定时写作被手动写作打断取消，就补写一篇
    if (origin === "manual") {
      return existing.catch(error => {
        if (error instanceof JournalWritePreemptedError) {
          return writeCharacterJournal(characterId, settings, options);
        }
        throw error;
      });
    }
    return existing;
  }
  const task = performWriteCharacterJournal(characterId, settings, origin).finally(() => {
    if (inFlightJournalWrites.get(characterId) === task) {
      inFlightJournalWrites.delete(characterId);
    }
  });
  inFlightJournalWrites.set(characterId, task);
  return task;
}

async function performWriteCharacterJournal(
  characterId: string,
  settings: JournalSettings,
  origin: JournalWriteOrigin,
): Promise<JournalEntry> {
  const epochAtStart = manualJournalWriteEpoch;
  const ensureStillWanted = () => {
    if (origin !== "timer") return;
    // 定时生成期间用户手动「记录今天」：让位，不写入这篇日记
    if (manualJournalWriteDepth > 0 || manualJournalWriteEpoch !== epochAtStart) {
      throw new JournalWritePreemptedError();
    }
  };
  const draft = await generateJournalDraft(characterId);
  ensureStillWanted();

  // 尝试连接生图模型（只有当日记簿设置开启了生图，且系统生图接口启用时才触发）
  let imageUrl: string | undefined = undefined;
  const imageEnabled = settings.enableImageGen && isJournalImageGenerationEnabled(characterId);

  if (imageEnabled && draft.imagePrompt) {
    try {
      const generated = await generateImageForJournal({
        description: draft.imagePrompt,
        characterId,
      });
      if (generated) {
        imageUrl = generated;
      }
    } catch {
      // 失败则不填 image，后续展示文字卡
    }
  }

  const snapshot = snapshotCharacterWeather(characterId, settings);
  ensureStillWanted();
  const entry = createJournalEntry({
    author: "character",
    title: draft.title,
    body: draft.body,
    blocks: draft.blocks,
    image: imageUrl,
    imageSource: imageUrl ? "ai" : undefined,
    imageCaption: draft.imageCaption,
    imagePrompt: draft.imagePrompt,
    subtitle: draft.subtitle || "a quiet night",
    quote: JOURNAL_QUOTE_TEXT,
    moods: draft.moods,
    // 模型没给心情时用设置里的标签兜底，保证时间轴上都有心情
    mood: draft.mood || pickMood(settings, `${characterId}:${journalDayKey()}`),
    weather: snapshot.weather,
    temperature: snapshot.temperature,
    characterId: draft.characterId,
    characterName: draft.characterName,
  });
  upsertJournalEntry(entry);
  // 手动或定时写完都算一次最新日记：间隔模式从这篇的 createdAt 重新计时
  recordCharacterJournalWritten(characterId, entry.createdAt);
  await writeJournalDiaryMemory(entry);
  return entry;
}

/** 把角色自己写的日记写入其短期记忆（第一人称，便于之后对话回忆） */
async function writeJournalDiaryMemory(entry: JournalEntry): Promise<void> {
  const characterId = entry.characterId;
  if (!characterId) return;
  const memoryId = `journal_diary_${entry.id}`;
  if (!loadManualShortMemories(characterId).some(item => item.id === memoryId)) {
    const title = getBilingualOriginal(entry.title).trim() || "未命名日记";
    const diaryBody = getBilingualOriginal(entry.body).trim();
    importShortMemories(characterId, [{
      id: memoryId,
      sourceApp: "diary",
      sourceDetail: "diary_entry",
      authorType: "character",
      memoryScope: "short",
      timestamp: entry.createdAt,
      content: `我写下了今天的日记：《${title}》${diaryBody ? `\n日记内容：${diaryBody}` : ""}`,
    }]);
  }
  await persistShortMemoryChanges(characterId);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SHORT_MEMORY_CHANGED, { detail: { characterId } }));
  }
}

/** 指定角色今天是否已经写过（定时定时器防重复用） */
export function hasCharacterWrittenToday(characterId: string): boolean {
  const today = journalDayKey();
  return loadJournalEntries().some(entry =>
    entry.author === "character"
    && entry.characterId === characterId
    && journalDayKey(entry.createdAt) === today);
}


/** Remove short-term memories written for a deleted diary/essay (and its resonance voices). */
export function forgetJournalEntryMemories(entryId: string, characterId?: string): void {
  const byCharacter = new Map<string, string[]>();
  const add = (charId: string | undefined, memoryId: string) => {
    if (!charId) return;
    const list = byCharacter.get(charId) ?? [];
    list.push(memoryId);
    byCharacter.set(charId, list);
  };
  add(characterId, `journal_diary_${entryId}`);
  for (const reaction of loadJournalPeekReactions()) {
    if (reaction.entryId === entryId) add(reaction.characterId, `journal_peek_${reaction.id}`);
  }
  for (const [charId, ids] of byCharacter) deleteManualShortMemoriesByIds(charId, ids);
}

/** Remove short-term memories of resonance voices for an essay (e.g. when it is settled again). */
export function forgetJournalResonanceMemories(entryId: string): void {
  const byCharacter = new Map<string, string[]>();
  for (const reaction of loadJournalPeekReactions()) {
    if (reaction.entryId !== entryId || !reaction.characterId) continue;
    const list = byCharacter.get(reaction.characterId) ?? [];
    list.push(`journal_peek_${reaction.id}`);
    byCharacter.set(reaction.characterId, list);
  }
  for (const [charId, ids] of byCharacter) deleteManualShortMemoriesByIds(charId, ids);
}

/** Remove orphaned journal memories whose diary/essay no longer exists. */
export function pruneOrphanJournalMemories(): void {
  const entryIds = new Set(loadJournalEntries().map(entry => entry.id));
  const letterIds = new Set(loadMailboxLetters().map(letter => letter.id));
  // 随笔已删除但共鸣记录还残留（如生成期间删除）的，先清掉共鸣记录，再按孤儿清理记忆
  for (const entryId of new Set(loadJournalPeekReactions().filter(reaction => !entryIds.has(reaction.entryId)).map(reaction => reaction.entryId))) {
    deleteJournalPeekReactionsForEntry(entryId);
  }
  const reactions = new Map(loadJournalPeekReactions().map(reaction => [reaction.id, reaction]));
  for (const character of loadCharacters()) {
    const toRemove: string[] = [];
    for (const memory of loadManualShortMemories(character.id)) {
      if (memory.id.startsWith("journal_diary_")) {
        if (!entryIds.has(memory.id.slice("journal_diary_".length))) toRemove.push(memory.id);
      } else if (memory.id.startsWith("journal_peek_")) {
        const reaction = reactions.get(memory.id.slice("journal_peek_".length));
        if (!reaction || !entryIds.has(reaction.entryId)) toRemove.push(memory.id);
      } else if (memory.id.startsWith("mailbox_letter_")) {
        if (!letterIds.has(memory.id.slice("mailbox_letter_".length))) toRemove.push(memory.id);
      }
    }
    if (toRemove.length > 0) deleteManualShortMemoriesByIds(character.id, toRemove);
  }
}
