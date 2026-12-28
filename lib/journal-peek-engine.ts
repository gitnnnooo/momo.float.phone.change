// 日记簿 · 角色共鸣心声：生成无主语内心独白，并可写入角色短期记忆。

import { throwIfAborted } from "./abort-utils";
import type { Character } from "./character-types";
import { loadCharacters } from "./character-storage";
import { sendLLMRequest } from "./chat-engine";
import {
  deleteJournalPeekReactionsForEntry,
  loadJournalEntries,
  loadJournalSettings,
  upsertJournalPeekReaction,
  type JournalEntry,
  type JournalPeekReaction,
} from "./journal-storage";
import { DEFAULT_JOURNAL_BILINGUAL_PROMPT, resolveBilingualPrompt } from "./bilingual-prompt-defaults";
import { getBilingualOriginal } from "./bilingual-text";
import { loadMemoryEntriesByType } from "./memory-storage";
import { resolveMemoryStatus } from "./memory-types";
import {
  loadApiConfigs,
  loadBindingConfig,
  loadPresets,
  loadUserIdentities,
  resolveBindingWithFallback,
} from "./settings-storage";
import { deleteManualShortMemoriesByIds, importShortMemories, loadManualShortMemories, persistShortMemoryChanges, SHORT_MEMORY_CHANGED } from "./short-term-memory-records";
import { cleanStreamText } from "./stream-preview";
import { looksLikeLLMRefusal } from "./llm-refusal";
import { buildGroupCharacterAppLanguageInstruction } from "./character-language";

/** 共鸣：同世界的角色读到 user 公开共鸣的随笔，留下短短的一两句心声 */
export const JOURNAL_RESONANCE_PREMISE = "同一个世界里，读到了随笔作者写下并允许共鸣的随笔，心里有了触动，想留下一两句短短的心声。";

/** 一次批量生成多位角色的无主语独白心声；心声是角色自己在心里想，不是对作者说话 */
const RESONANCE_VOICES_INSTRUCTION = [
    "你要以多位虚构角色各自的第一人称，分别为他们写下读完同一篇随笔后在心里冒出的短短心声。",
    "每个角色独立按自己的人设、性格和核心记忆来想，不要把角色之间的人设或记忆混在一起，也不要写成角色之间的对话。",
    "- 每条心声都是角色自己心里的独白，像合上随笔后小声嘀咕，不是对作者说话，也不是评论或私聊。",
    "- 禁止出现第二人称「你」「您」「你们」；默认省略主语，只写心里冒出的念头，尽量不要用「她」「他」指代作者。",
    "- 每条只写心声本身：用该角色设定的语言书写（未设置时用中文）、口语化、真诚具体，一两句话；可以带该角色自己的口癖、态度、一点嘴硬或温柔。",
    "- 不写称呼与落款，不输出 Markdown、代码块、标签、状态栏或任何解释。",
    "",
    "无主语独白示例（示例为中文，只学口吻，不要照抄内容）：",
    "- 一杯热红酒写这么乖，连小鹿都搬出来了，倒真会讨人喜欢。",
    "- 嘴硬写得像没事人，字里行间全是舍不得。看完心里有点不是滋味。",
    "",
    "只输出 JSON 对象，格式：{\"voices\":[{\"characterId\":\"角色列表里的 characterId 原样照抄\",\"text\":\"该角色的心声\"}]}",
    "角色列表里每个角色各输出一条，不要漏掉，也不要输出列表之外的角色。",
].join("\n");

export function journalPeekEntryTitle(entry: JournalEntry): string {
  return entry.title.trim() || entry.body.trim().split("\n")[0].slice(0, 30) || "未命名随笔";
}

export function formatJournalEntryForPeek(entry: JournalEntry): string {
  const date = entry.createdAt.slice(0, 10);
  return [`【随笔】${journalPeekEntryTitle(entry)}（${date}）`, entry.body].filter(Boolean).join("\n");
}

export type JournalResonanceVoice = {
  characterId: string;
  characterName: string;
  text: string;
};

/** 用当前默认模型一次批量生成所有被选中角色的共鸣心声 */
export async function generateJournalResonanceVoices(params: {
  entry: JournalEntry;
  characterIds: string[];
  userName?: string;
  signal?: AbortSignal;
}): Promise<JournalResonanceVoice[]> {
  const allCharacters = loadCharacters();
  const seen = new Set<string>();
  const characters: Character[] = [];
  for (const id of params.characterIds) {
    if (seen.has(id)) continue;
    const character = allCharacters.find(item => item.id === id);
    if (!character) continue;
    seen.add(id);
    characters.push(character);
  }
  if (characters.length === 0) throw new Error("找不到要来共鸣的角色。");

  // 批量生成统一走当前默认模型（全局 / 日记簿默认绑定，最后兜底第一个 API 配置）
  const config = loadBindingConfig();
  const slot = resolveBindingWithFallback(config, undefined, "journal", "diary");
  const apiConfigs = loadApiConfigs();
  const api = apiConfigs.find(item => item.id === slot.apiConfigId)
    ?? apiConfigs.find(item => item.id === config.globalDefaults.apiConfigId)
    ?? apiConfigs[0];
  if (!api) throw new Error("还没有可用的文本 API，无法生成共鸣心声。");

  const presets = loadPresets();
  const preset = (slot.presetId ? presets.find(item => item.id === slot.presetId) : null)
    ?? presets.find(item => item.builtIn)
    ?? presets[0]
    ?? null;
  const userName = params.userName?.trim() || loadUserIdentities()[0]?.name || "用户";

  const profiles: Array<{
    characterId: string;
    角色: string;
    人设: string;
    性格: string;
    核心记忆: string;
  }> = [];
  for (const character of characters) {
    const coreMemories = (await loadMemoryEntriesByType(character.id, "core").catch(() => []))
      .filter(item => resolveMemoryStatus(item) === "active")
      .sort((a, b) => String(b.updatedAt ?? b.createdAt).localeCompare(String(a.updatedAt ?? a.createdAt)))
      .slice(0, 1);
    throwIfAborted(params.signal);
    profiles.push({
      characterId: character.id,
      角色: character.name,
      人设: (character.persona || "").slice(0, 2400),
      性格: (character.personality || "").slice(0, 800),
      核心记忆: coreMemories.map(item => item.content).join("\n").slice(0, 1500),
    });
  }

  const stripXmlTags = ["think", "thinking", "analysis", "reasoning"];
  const languageInstruction = buildGroupCharacterAppLanguageInstruction(
    characters.map(character => ({ name: character.name, language: character.language })),
  );
  const journalSettings = loadJournalSettings();
  const bilingualInstruction = resolveBilingualPrompt(
    journalSettings.bilingualTranslationEnabled === true,
    journalSettings.bilingualTranslationPrompt,
    DEFAULT_JOURNAL_BILINGUAL_PROMPT,
  );
  const bilingualSection = bilingualInstruction
    ? ["<journal_bilingual_instruction>", bilingualInstruction, "</journal_bilingual_instruction>"].join("\n")
    : "";
  const result = await sendLLMRequest(
    api,
    preset,
    [
      {
        role: "system",
        content: [RESONANCE_VOICES_INSTRUCTION, languageInstruction, bilingualSection].filter(Boolean).join("\n\n"),
      },
      {
        role: "user",
        content: JSON.stringify({
          随笔作者: userName,
          心境: JOURNAL_RESONANCE_PREMISE,
          随笔: formatJournalEntryForPeek(params.entry),
          角色列表: profiles,
        }),
      },
    ],
    [],
    { characterName: profiles.map(item => item.角色).join("、"), userName },
    { signal: params.signal, appId: "journal", appTags: ["journal", "resonance"] },
  );
  const raw = cleanStreamText(result, { stripXmlTags })
    .replace(/^```(?:json)?\s*|\s*```$/gi, "")
    .trim();
  if (!raw) throw new Error("这一轮没有生成可展示的心声，请重试。");
  if (looksLikeLLMRefusal(raw)) throw new Error("模型拒绝了这次内容或返回了异常文本");

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (match) {
      try { parsed = JSON.parse(match[0]); } catch { parsed = null; }
    }
  }
  const rawVoices: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { voices?: unknown }).voices)
      ? (parsed as { voices: unknown[] }).voices
      : [];

  const byId = new Map(profiles.map(item => [item.characterId, item]));
  const byName = new Map(profiles.map(item => [item.角色, item]));
  const picked = new Map<string, string>();
  for (const item of rawVoices) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.characterId === "string" ? record.characterId.trim()
      : typeof record.id === "string" ? record.id.trim() : "";
    const name = typeof record.characterName === "string" ? record.characterName.trim()
      : typeof record.name === "string" ? record.name.trim()
        : typeof record.角色 === "string" ? record.角色.trim() : "";
    const profile = (id ? byId.get(id) : undefined) ?? (name ? byName.get(name) : undefined);
    const text = typeof record.text === "string" ? record.text.trim()
      : typeof record.voice === "string" ? record.voice.trim() : "";
    if (!profile || !text || picked.has(profile.characterId)) continue;
    picked.set(profile.characterId, text);
  }
  const voices = profiles.flatMap(profile => {
    const text = picked.get(profile.characterId);
    return text ? [{ characterId: profile.characterId, characterName: profile.角色, text }] : [];
  });
  if (voices.length === 0) throw new Error("模型没有按格式返回角色的心声，请重试");
  return voices;
}

export async function saveJournalPeekReaction(
  reaction: JournalPeekReaction,
  remember = true,
  options?: { entryBody?: string; identityName?: string },
): Promise<void> {
  // 生成期间随笔可能已被删除：随笔不在了就不再写入共鸣记录与角色记忆
  if (!loadJournalEntries().some(entry => entry.id === reaction.entryId)) return;
  upsertJournalPeekReaction(reaction);
  if (!remember) return;
  const memoryId = `journal_peek_${reaction.id}`;
  if (!loadManualShortMemories(reaction.characterId).some(item => item.id === memoryId)) {
    const owner = options?.identityName?.trim() || "user";
    const diaryBody = getBilingualOriginal(options?.entryBody ?? "").trim();
    const entryTitle = getBilingualOriginal(reaction.entryTitle || "未命名随笔");
    const voiceText = getBilingualOriginal(reaction.text);
    importShortMemories(reaction.characterId, [{
      id: memoryId,
      sourceApp: "diary",
      sourceDetail: "personal_note_reaction",
      authorType: "character",
      memoryScope: "short",
      timestamp: reaction.createdAt,
      content: `我偷看了${owner}的日记：《${entryTitle}》${diaryBody ? `\n日记内容：${diaryBody}` : ""}\n我此刻的心声是：${voiceText}`,
    }]);
  }
  await persistShortMemoryChanges(reaction.characterId);
  // 写入记忆期间随笔被删除：回滚刚写入的共鸣记录与记忆
  if (!loadJournalEntries().some(entry => entry.id === reaction.entryId)) {
    deleteJournalPeekReactionsForEntry(reaction.entryId);
    deleteManualShortMemoriesByIds(reaction.characterId, [memoryId]);
    return;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SHORT_MEMORY_CHANGED, { detail: { characterId: reaction.characterId } }));
  }
}
