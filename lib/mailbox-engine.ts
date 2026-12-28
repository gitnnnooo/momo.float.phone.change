// 信箱 · 角色来信：夜里结算一次，由角色自己决定是否给 user 写一封长信。
// 触发依据是最近真实发生的互动与记忆（文字事件），不依赖情绪数值系统。

import { throwIfAborted } from "./abort-utils";
import { MAILBOX_LETTER_INSTRUCTION } from "./builtin-preset";
import type { PresetConfig } from "./settings-types";
import type { Character } from "./character-types";
import { loadCharacters } from "./character-storage";
import {
  getChatMessagePreview,
  loadChatMessages,
  loadChatSessions,
  type ChatSession,
} from "./chat-storage";
import { loadChatOfflineTurns } from "./chat-offline-storage";
import { sendLLMRequest } from "./chat-engine";
import { loadJournalEntries, loadJournalSettings } from "./journal-storage";
import { DEFAULT_JOURNAL_BILINGUAL_PROMPT, resolveBilingualPrompt } from "./bilingual-prompt-defaults";
import { getBilingualOriginal } from "./bilingual-text";
import { loadAnchors, loadMemoryEntriesByType } from "./memory-storage";
import { resolveMemoryStatus } from "./memory-types";
import {
  loadApiConfigs,
  loadBindingConfig,
  loadPresets,
  loadUserIdentities,
  resolveBindingWithFallback,
} from "./settings-storage";
import { cleanStreamText } from "./stream-preview";
import { looksLikeLLMRefusal } from "./llm-refusal";
import { buildGroupCharacterAppLanguageInstruction, resolveCharacterForeignLanguage } from "./character-language";
import { deleteManualShortMemoriesByIds, importShortMemories, loadManualShortMemories, persistShortMemoryChanges, SHORT_MEMORY_CHANGED } from "./short-term-memory-records";
import {
  addMailboxLetter,
  countNightLettersInMonth,
  createMailboxLetterId,
  loadMailboxLetters,
  loadMailboxSettings,
  type MailboxLetter,
} from "./mailbox-storage";

/** 一次夜间结算最多同时让多少位近期活跃的角色参与判断 */
const MAX_NIGHT_CHARACTERS = 6;
/** 夜间结算时回看的事件窗口上限（天），避免很久没打开时塞进过长记录 */
const MAX_EVENT_LOOKBACK_DAYS = 30;
/** 手动让角色写信时回看的事件窗口（天） */
const MANUAL_EVENT_LOOKBACK_DAYS = 14;
/** 每个角色最多带入多少字的最近互动 */
const MAX_EVENTS_CHARS = 1700;
const DAY_MS = 24 * 60 * 60 * 1000;

type MailboxPromptProfile = {
  characterId: string;
  角色名: string;
  人设: string;
  性格: string;
  核心记忆: string;
  手写锚点: string;
  最近互动: string;
  最近写过的日记: string;
  /** 非中文角色的设定语言（中文角色不输出此字段） */
  语言?: string;
};

type GeneratedMailboxLetter = {
  characterId: string;
  characterName: string;
  title: string;
  salutation: string;
  body: string;
  signature: string;
};

type EventCollection = {
  lines: string[];
  latestAt: number;
};

function formatEventStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function squashText(text: string): string {
  return text.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, " / ").trim();
}

/** 收集某个角色在 since 之后与收信人的私聊 / 线下剧情事件（只取文字，不做情绪判断） */
function collectCharacterEvents(
  character: Character,
  characterName: string,
  sessions: ChatSession[],
  sinceMs: number,
): EventCollection {
  const items: Array<{ at: number; line: string }> = [];
  const characterSessions = sessions.filter(session => !session.isGroup && session.contactId === character.id);
  for (const session of characterSessions) {
    const messages = loadChatMessages(session.id, 80);
    for (const message of messages) {
      if (message.role !== "user" && message.role !== "assistant") continue;
      const at = new Date(message.createdAt).getTime();
      if (!Number.isFinite(at) || at < sinceMs) continue;
      const preview = squashText(getChatMessagePreview(message));
      if (!preview || preview === "♥") continue;
      const stamp = formatEventStamp(message.createdAt);
      const speaker = message.role === "user" ? "收信人" : characterName;
      items.push({ at, line: `[${stamp}] 聊天 · ${speaker}：${preview.slice(0, 160)}` });
    }
    const turns = loadChatOfflineTurns(session.id).slice(-12);
    for (const turn of turns) {
      const at = new Date(turn.createdAt).getTime();
      if (!Number.isFinite(at) || at < sinceMs) continue;
      const stamp = formatEventStamp(turn.createdAt);
      const userText = squashText(turn.userContent);
      if (userText) items.push({ at, line: `[${stamp}] 线下 · 收信人：${userText.slice(0, 180)}` });
      const assistantText = squashText(turn.assistantContent);
      if (assistantText) items.push({ at, line: `[${stamp}] 线下 · ${characterName}：${assistantText.slice(0, 180)}` });
    }
  }
  if (items.length === 0) return { lines: [], latestAt: 0 };
  items.sort((a, b) => a.at - b.at);
  // 保留最近的事件，按字数上限从后往前取整行
  const picked: string[] = [];
  let used = 0;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const line = items[index].line;
    if (picked.length > 0 && used + line.length > MAX_EVENTS_CHARS) break;
    picked.unshift(line);
    used += line.length + 1;
  }
  return { lines: picked, latestAt: items[items.length - 1].at };
}

async function buildProfile(character: Character, events: EventCollection, userName: string): Promise<MailboxPromptProfile> {
  const [coreEntries, anchors] = await Promise.all([
    loadMemoryEntriesByType(character.id, "core").catch(() => []),
    loadAnchors(character.id).catch(() => []),
  ]);
  const coreText = coreEntries
    .filter(entry => resolveMemoryStatus(entry) === "active")
    .sort((a, b) => String(b.updatedAt ?? b.createdAt).localeCompare(String(a.updatedAt ?? a.createdAt)))
    .slice(0, 2)
    .map(entry => entry.content)
    .join("\n")
    .slice(0, 1400);
  const anchorText = anchors
    .slice()
    .sort((a, b) => String(b.updatedAt ?? b.createdAt).localeCompare(String(a.updatedAt ?? a.createdAt)))
    .slice(0, 5)
    .map(anchor => anchor.content)
    .join("\n")
    .slice(0, 1000);
  const recentDiary = loadJournalEntries()
    .filter(entry => entry.author === "character" && entry.characterId === character.id)
    .slice(0, 2)
    .map(entry => `${getBilingualOriginal(entry.title) || "无题"}：${squashText(getBilingualOriginal(entry.body)).slice(0, 70)}`)
    .join(" / ")
    .slice(0, 320);
  return {
    characterId: character.id,
    角色名: character.name,
    人设: (character.persona || "").slice(0, 2400),
    性格: (character.personality || "").slice(0, 800),
    核心记忆: coreText,
    手写锚点: anchorText,
    最近互动: events.lines.length > 0 ? events.lines.join("\n") : `（最近 ${userName} 没有新的聊天或线下记录）`,
    最近写过的日记: recentDiary,
    语言: resolveCharacterForeignLanguage(character.language),
  };
}

function parseJsonLoose(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

function pickString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function normalizeLetterBody(body: string): string {
  return body
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(line => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseGeneratedLetters(
  raw: string,
  profiles: MailboxPromptProfile[],
  userName: string,
  force: boolean,
): GeneratedMailboxLetter[] {
  const parsed = parseJsonLoose(raw);
  const recordList: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? (() => {
          const holder = parsed as Record<string, unknown>;
          for (const key of ["letters", "lettersList", "信件", "list"]) {
            if (Array.isArray(holder[key])) return holder[key] as unknown[];
          }
          return [];
        })()
      : [];

  const byId = new Map(profiles.map(profile => [profile.characterId, profile]));
  const byName = new Map(profiles.map(profile => [profile.角色名, profile]));
  const picked = new Map<string, Record<string, unknown>>();
  for (const item of recordList) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = pickString(record, ["characterId", "id", "character_id"]);
    const name = pickString(record, ["characterName", "角色名", "角色", "name"]);
    const profile = (id ? byId.get(id) : undefined) ?? (name ? byName.get(name) : undefined);
    if (!profile || picked.has(profile.characterId)) continue;
    const body = normalizeLetterBody(pickString(record, ["body", "content", "正文", "letter", "text"]));
    if (!body) continue;
    picked.set(profile.characterId, { ...record, body });
  }

  // 只要求写一位角色时，个别模型会漏掉 id：如果只返回了一封信，就归给这位角色
  if (picked.size === 0 && force && profiles.length === 1 && recordList.length > 0) {
    const first = recordList.find(item => item && typeof item === "object") as Record<string, unknown> | undefined;
    if (first) {
      const body = normalizeLetterBody(pickString(first, ["body", "content", "正文", "letter", "text"]));
      if (body) picked.set(profiles[0].characterId, { ...first, body });
    }
  }

  const letters = profiles.flatMap(profile => {
    const record = picked.get(profile.characterId);
    if (!record) return [];
    const body = normalizeLetterBody(pickString(record, ["body", "content", "正文", "letter", "text"]));
    if (!body) return [];
    const title = pickString(record, ["title", "标题"]).slice(0, 60) || "一封写给你的信";
    const salutation = pickString(record, ["salutation", "称呼", "greeting"]).slice(0, 60) || `致${userName}：`;
    const signature = pickString(record, ["signature", "落款", "sign"]).slice(0, 40) || profile.角色名;
    return [{
      characterId: profile.characterId,
      characterName: profile.角色名,
      title,
      salutation,
      body: body.slice(0, 12000),
      signature,
    }];
  });

  if (force && letters.length === 0) {
    throw new Error("模型这次没有写出信来，请重试。");
  }
  return letters;
}

const MAILBOX_LETTER_PROMPT_ID = "mailbox_letter_generation";

/** 从当前预设读取信件提示词；预设里没有该条目时回退到内置提示词 */
function resolveMailboxInstruction(preset: PresetConfig | null): string {
  const prompt = preset?.prompts?.find(item => item.identifier === MAILBOX_LETTER_PROMPT_ID);
  if (!prompt) return MAILBOX_LETTER_INSTRUCTION;
  const orderEntry = preset?.prompt_order?.find(entry => entry.identifier === MAILBOX_LETTER_PROMPT_ID);
  const enabled = orderEntry ? orderEntry.enabled : prompt.enabled;
  if (!enabled) return "";
  return prompt.content?.trim() || MAILBOX_LETTER_INSTRUCTION;
}

async function requestLetters(params: {
  profiles: MailboxPromptProfile[];
  userName: string;
  now: Date;
  force: boolean;
  signal?: AbortSignal;
}): Promise<GeneratedMailboxLetter[]> {
  if (params.profiles.length === 0) return [];

  // 统一走当前默认模型（全局 / 日记簿默认绑定，最后兜底第一个 API 配置）
  const config = loadBindingConfig();
  const slot = resolveBindingWithFallback(config, undefined, "journal", "diary");
  const apiConfigs = loadApiConfigs();
  const api = apiConfigs.find(item => item.id === slot.apiConfigId)
    ?? apiConfigs.find(item => item.id === config.globalDefaults.apiConfigId)
    ?? apiConfigs[0];
  if (!api) throw new Error("还没有可用的文本 API，无法写信。");

  const presets = loadPresets();
  const preset = (slot.presetId ? presets.find(item => item.id === slot.presetId) : null)
    ?? presets.find(item => item.builtIn)
    ?? presets[0]
    ?? null;

  const baseInstruction = resolveMailboxInstruction(preset);
  if (!baseInstruction) {
    throw new Error("预设里的写信提示词已关闭，请在默认预设中开启「日记簿 · 角色写信」。");
  }
  const instruction = params.force
    ? `${baseInstruction}\n- 本次角色已经决定提笔：请为角色列表里的角色写一封信，必须出现在 letters 里，不能省略。`
    : baseInstruction;
  const languageInstruction = buildGroupCharacterAppLanguageInstruction(
    params.profiles.map(profile => ({ name: profile.角色名, language: profile.语言 })),
  );
  const journalSettings = loadJournalSettings();
  const bilingualInstruction = resolveBilingualPrompt(
    journalSettings.bilingualTranslationEnabled === true,
    journalSettings.bilingualTranslationPrompt,
    DEFAULT_JOURNAL_BILINGUAL_PROMPT,
  );
  const bilingualSection = bilingualInstruction
    ? [
        "<journal_bilingual_instruction>",
        bilingualInstruction,
        "</journal_bilingual_instruction>",
      ].join("\n")
    : "";
  const fullInstruction = [instruction, languageInstruction, bilingualSection].filter(Boolean).join("\n\n");
  const stamp = `${params.now.getFullYear()}-${String(params.now.getMonth() + 1).padStart(2, "0")}-${String(params.now.getDate()).padStart(2, "0")} ${String(params.now.getHours()).padStart(2, "0")}:${String(params.now.getMinutes()).padStart(2, "0")}`;
  const stripXmlTags = ["think", "thinking", "analysis", "reasoning"];

  throwIfAborted(params.signal);
  const result = await sendLLMRequest(
    api,
    preset,
    [
      { role: "system", content: fullInstruction },
      {
        role: "user",
        content: JSON.stringify({
          收信人: params.userName,
          现在: stamp,
          说明: params.force
            ? "角色已经决定要写这封信，请直接写出信件。"
            : "请逐个判断这些角色今晚是否会想写信；没有想写的角色不要输出。",
          角色列表: params.profiles,
        }),
      },
    ],
    [],
    { characterName: params.profiles.map(profile => profile.角色名).join("、"), userName: params.userName },
    { signal: params.signal, appId: "journal", appTags: ["journal", "mailbox"] },
  );
  const raw = cleanStreamText(result, { stripXmlTags })
    .replace(/^```(?:json)?\s*|\s*```$/gi, "")
    .trim();
  if (!raw) {
    if (params.force) throw new Error("这一轮没有生成信件，请重试。");
    return [];
  }
  if (looksLikeLLMRefusal(raw)) {
    if (params.force) throw new Error("模型拒绝了这次内容或返回了异常文本");
    return [];
  }
  return parseGeneratedLetters(raw, params.profiles, params.userName, params.force);
}

function createLetterFromGenerated(
  generated: GeneratedMailboxLetter,
  trigger: MailboxLetter["trigger"],
  createdAt: string,
): MailboxLetter {
  return {
    id: createMailboxLetterId(),
    characterId: generated.characterId,
    characterName: generated.characterName,
    title: generated.title,
    salutation: generated.salutation,
    body: generated.body,
    signature: generated.signature,
    createdAt,
    trigger,
  };
}

/** 把角色写出的信写入其短期记忆；信件被删除后由 deleteMailboxLetter / 孤儿清理移除 */
async function writeMailboxLetterMemory(letter: MailboxLetter): Promise<void> {
  const characterId = letter.characterId;
  if (!characterId) return;
  const exists = () => loadMailboxLetters().some(item => item.id === letter.id);
  if (!exists()) return;
  const memoryId = `mailbox_letter_${letter.id}`;
  if (!loadManualShortMemories(characterId).some(item => item.id === memoryId)) {
    const userName = loadUserIdentities()[0]?.name || "用户";
    const title = getBilingualOriginal(letter.title).trim() || "未命名信件";
    const body = getBilingualOriginal(letter.body).trim();
    importShortMemories(characterId, [{
      id: memoryId,
      sourceApp: "diary",
      sourceDetail: "diary_entry",
      authorType: "character",
      memoryScope: "short",
      timestamp: letter.createdAt,
      content: `我给${userName}写了一封信：《${title}》${body ? `\n信件内容：${body}` : ""}`,
    }]);
  }
  await persistShortMemoryChanges(characterId);
  // 写入记忆期间信件被删除：回滚刚写入的记忆
  if (!exists()) {
    deleteManualShortMemoriesByIds(characterId, [memoryId]);
    return;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SHORT_MEMORY_CHANGED, { detail: { characterId } }));
  }
}

/**
 * 夜间自动结算：挑出近期有互动、且本月还没到上限的角色，一次批量判断并生成信件。
 * 不修改 lastSettlementAt，由定时服务在结算尝试后统一记录。
 */
export async function runMailboxNightSettlement(params?: { now?: Date; signal?: AbortSignal }): Promise<MailboxLetter[]> {
  const now = params?.now ?? new Date();
  const settings = loadMailboxSettings();
  const characters = loadCharacters();
  if (characters.length === 0) return [];
  const selectedIds = new Set(settings.characterIds);
  const eligibleCharacters = characters.filter(character => selectedIds.has(character.id));
  if (eligibleCharacters.length === 0) return [];

  const sessions = loadChatSessions();
  const letters = loadMailboxLetters();
  const lastSettlementAt = settings.lastSettlementAt ? new Date(settings.lastSettlementAt).getTime() : NaN;
  const lookbackDays = Math.min(MAX_EVENT_LOOKBACK_DAYS, Math.max(1, settings.intervalDays));
  const nowMs = now.getTime();
  const sinceMs = Number.isFinite(lastSettlementAt)
    ? Math.max(lastSettlementAt, nowMs - lookbackDays * DAY_MS)
    : nowMs - lookbackDays * DAY_MS;

  const candidates: Array<{ character: Character; events: EventCollection }> = [];
  for (const character of eligibleCharacters) {
    if (countNightLettersInMonth(character.id, now, letters) >= settings.monthlyLimit) continue;
    const events = collectCharacterEvents(character, character.name, sessions, sinceMs);
    if (events.lines.length === 0) continue;
    candidates.push({ character, events });
  }
  if (candidates.length === 0) return [];

  candidates.sort((a, b) => b.events.latestAt - a.events.latestAt);
  const picked = candidates.slice(0, MAX_NIGHT_CHARACTERS);
  const userName = loadUserIdentities()[0]?.name || "用户";
  const profiles: MailboxPromptProfile[] = [];
  for (const candidate of picked) {
    throwIfAborted(params?.signal);
    profiles.push(await buildProfile(candidate.character, candidate.events, userName));
  }

  const generated = await requestLetters({
    profiles,
    userName,
    now,
    force: false,
    signal: params?.signal,
  });
  if (generated.length === 0) return [];
  const createdAt = now.toISOString();
  const saved: MailboxLetter[] = [];
  for (const item of generated) {
    const letter = createLetterFromGenerated(item, "night", createdAt);
    addMailboxLetter(letter);
    await writeMailboxLetterMemory(letter).catch(() => {});
    saved.push(letter);
  }
  return saved;
}

/** 手动让指定角色现在就写一封信（不占用夜间自动写信的每月上限） */
export async function writeMailboxLetterNow(characterId: string): Promise<MailboxLetter> {
  const character = loadCharacters().find(item => item.id === characterId);
  if (!character) throw new Error("找不到这个角色。");
  const now = new Date();
  const sessions = loadChatSessions();
  const sinceMs = now.getTime() - MANUAL_EVENT_LOOKBACK_DAYS * DAY_MS;
  const events = collectCharacterEvents(character, character.name, sessions, sinceMs);
  const userName = loadUserIdentities()[0]?.name || "用户";
  const profile = await buildProfile(character, events, userName);
  const generated = await requestLetters({
    profiles: [profile],
    userName,
    now,
    force: true,
  });
  if (generated.length === 0) throw new Error("模型这次没有写出信来，请重试。");
  const letter = createLetterFromGenerated(generated[0], "manual", now.toISOString());
  addMailboxLetter(letter);
  await writeMailboxLetterMemory(letter).catch(() => {});
  return letter;
}
