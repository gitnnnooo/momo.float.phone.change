import { loadCharacters } from "./character-storage";
import type { Character } from "./character-types";
import { previewMessagesForApi, sendLLMRequest, ChatEngineError } from "./chat-engine";
import { assemblePromptPayload, type LLMMessage } from "./llm-prompt-assembler";
import { loadBindingConfig, loadApiConfigs, loadPresets, loadWorldBooks, loadRegexes, loadUserIdentities, resolveBindingWithFallback } from "./settings-storage";
import type { ApiConfig, PresetConfig, RegexConfig, WorldBookConfig } from "./settings-types";
import { loadMemoryConfig } from "./memory-storage";
import { retrieveCoreMemoriesForPrompt, retrieveMemoriesForPrompt } from "./memory-service";
import { formatCoreMemories, formatLongTermMemories } from "./memory-injector";
import { prepareShortTermContext } from "./short-term-assembler";
import { formatDiaryEntryContext, parseDiaryEntryContent, type ParsedDiaryEntry } from "./diary-entry-utils";
import type { DiaryEntry, DiaryEntryTrigger } from "./diary-entry-types";
import { beginDiaryGeneration, endDiaryGeneration } from "./diary-generating-tracker";
import { loadJournalSettings } from "./journal-storage";
import { DEFAULT_JOURNAL_BILINGUAL_PROMPT, resolveBilingualPrompt } from "./bilingual-prompt-defaults";

type ResolvedDiaryEntryGeneration = {
  character: Character;
  apiConfig: ApiConfig;
  preset: PresetConfig | null;
  regexes: RegexConfig[];
  messages: LLMMessage[];
  userName: string;
  appId: string;
  promptTags: string[];
};

export type DiaryEntryBindingOptions = {
  /** 绑定解析用的 APP ID；「日记簿」传 "journal"，未单独配置时自动回退到 "diary"。 */
  bindingAppId?: "diary" | "journal";
};

/** 把日记簿的双语规则插进日记生成指令末尾；找不到该指令区块时追加一条 system 消息 */
function attachJournalBilingualInstruction(messages: LLMMessage[], instruction: string): LLMMessage[] {
  if (!instruction) return messages;
  const block = [
    "<journal_bilingual_instruction>",
    instruction,
    "</journal_bilingual_instruction>",
  ].join("\n");
  const targetIndex = messages.findIndex(
    message => message.role === "system" && typeof message.content === "string" && message.content.includes("</journal_entry_instruction>"),
  );
  if (targetIndex >= 0) {
    return messages.map((message, index) => (
      index === targetIndex && typeof message.content === "string"
        ? { ...message, content: message.content.replace("</journal_entry_instruction>", `${block}\n</journal_entry_instruction>`) }
        : message
    ));
  }
  // 预设里没有日记指令区块时，挂到最后一条 system 消息末尾，避免把 system 插到对话消息之后
  let lastSystemIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "system" && typeof messages[index].content === "string") {
      lastSystemIndex = index;
      break;
    }
  }
  if (lastSystemIndex >= 0) {
    return messages.map((message, index) => (
      index === lastSystemIndex && typeof message.content === "string"
        ? { ...message, content: `${message.content}\n\n${block}` }
        : message
    ));
  }
  return [{ role: "system", content: block }, ...messages];
}

function resolveJournalBilingualInstruction(): string {
  const settings = loadJournalSettings();
  return resolveBilingualPrompt(
    settings.bilingualTranslationEnabled === true,
    settings.bilingualTranslationPrompt,
    DEFAULT_JOURNAL_BILINGUAL_PROMPT,
  );
}

async function resolveDiaryEntryGeneration(
  characterId: string,
  entries: DiaryEntry[],
  options?: DiaryEntryBindingOptions,
): Promise<ResolvedDiaryEntryGeneration> {
  const character = loadCharacters().find(entry => entry.id === characterId);
  if (!character) throw new ChatEngineError("找不到要写日记的角色。");

  const bindings = loadBindingConfig();
  const appId = options?.bindingAppId ?? "diary";
  const promptTags = appId === "journal" ? ["journal", "entries"] : ["diary", "entries"];
  const slot = resolveBindingWithFallback(bindings, character.id, appId, "diary");
  if (!slot.apiConfigId) {
    throw new ChatEngineError(`未给「日记」绑定 ${character.name} 的 API 配置。`);
  }

  const apiConfig = loadApiConfigs().find(entry => entry.id === slot.apiConfigId);
  if (!apiConfig) throw new ChatEngineError(`找不到 ${character.name} 的 API 配置。`);

  const presets = loadPresets();
  let preset = slot.presetId ? presets.find(entry => entry.id === slot.presetId) ?? null : null;
  if (!preset) preset = presets.find(entry => entry.builtIn) ?? null;

  const allWorldBooks = loadWorldBooks();
  const worldBooks = (slot.worldBookIds || [])
    .map(id => allWorldBooks.find(entry => entry.id === id))
    .filter(Boolean) as WorldBookConfig[];

  const allRegexes = loadRegexes();
  const regexes = (slot.regexIds || [])
    .map(id => allRegexes.find(entry => entry.id === id))
    .filter(Boolean) as RegexConfig[];

  const identities = loadUserIdentities();
  const userIdentity = (slot.userIdentityId ? identities.find(item => item.id === slot.userIdentityId) : null) ?? identities[0] ?? null;
  const userName = userIdentity?.name ?? "用户";
  const memConfig = loadMemoryConfig();
  const prepared = prepareShortTermContext(character.id, "diary", { history: [] });

  const [memories, coreMemories] = await Promise.all([
    retrieveMemoriesForPrompt(character.id, prepared.wbActivationContext, memConfig).catch(() => []),
    retrieveCoreMemoriesForPrompt(character.id, memConfig).catch(() => []),
  ]);

  const assembledMessages = assemblePromptPayload({
    character,
    history: [],
    preset,
    worldBooks,
    regexes,
    userIdentity,
    appId,
    appTags: promptTags,
    longTermMemories: formatLongTermMemories(memories),
    coreMemories: formatCoreMemories(coreMemories),
    worldBookActivationContext: prepared.wbActivationContext,
    recentBlocks: prepared.recentBlocks,
    unifiedRecentItems: prepared.unifiedRecentItems,
    diaryEntryContext: formatDiaryEntryContext(entries),
  });
  // 双语翻译只作用于日记簿（手记不读取日记簿设置）
  const messages = appId === "journal"
    ? attachJournalBilingualInstruction(assembledMessages, resolveJournalBilingualInstruction())
    : assembledMessages;

  return { character, apiConfig, preset, regexes, messages, userName, appId, promptTags };
}

export async function generateDiaryEntryForCharacter(
  characterId: string,
  entries: DiaryEntry[],
  _trigger: DiaryEntryTrigger = "manual",
  options?: DiaryEntryBindingOptions,
): Promise<ParsedDiaryEntry> {
  // Tracked at the engine so every caller (manual + background timer) shows up
  // in the diary app's "generating" indicator, even across app re-entry.
  beginDiaryGeneration(characterId);
  try {
    const resolved = await resolveDiaryEntryGeneration(characterId, entries, options);
    const raw = await sendLLMRequest(
      resolved.apiConfig,
      resolved.preset,
      resolved.messages,
      resolved.regexes,
      { characterName: `日记:${resolved.character.name}`, userName: resolved.userName },
      { appId: resolved.appId, appTags: resolved.promptTags },
    );
    return parseDiaryEntryContent(raw);
  } finally {
    endDiaryGeneration(characterId);
  }
}

export async function previewDiaryEntryPromptPayload(
  characterId: string,
  entries: DiaryEntry[],
  options?: DiaryEntryBindingOptions,
): Promise<{ messages: LLMMessage[]; characterName: string; model: string; presetName: string }> {
  const resolved = await resolveDiaryEntryGeneration(characterId, entries, options);
  return {
    messages: previewMessagesForApi(resolved.apiConfig, resolved.preset, resolved.messages),
    characterName: `${resolved.appId === "journal" ? "日记簿" : "日记"}:${resolved.character.name}`,
    model: resolved.apiConfig.defaultModel,
    presetName: resolved.preset?.name ?? "默认预设",
  };
}
