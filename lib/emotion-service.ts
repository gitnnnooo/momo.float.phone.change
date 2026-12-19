// lib/emotion-service.ts
// 情绪系统的业务胶水层：惰性结算、注入文本、回复标签校准、异步判定排队。

import { loadCharacters } from "./character-storage";
import { loadChatMessages, loadChatSessions } from "./chat-storage";
import {
    applyEmotionEvent,
    applyEmotionTag,
    createInitialEmotionState,
    explicitMakeup,
    hasReconciliationThisEpisode,
    moodLabelFromAxes,
    moodTrendText,
    tickEmotionState,
    topDrives,
} from "./emotion-engine";
import { classifyEmotionExchange, calibrateEmotionFromDialogue } from "./emotion-classifier";
import { parseEmotionTag } from "./emotion-tag-parser";
import {
    DEFAULT_EMOTION_TEMPERAMENT,
    DRIVE_IDS,
    DRIVE_LABELS,
    DRIVE_RULES,
    EMOTION_EVENT_LABELS,
    EMOTION_SNAPSHOT_LIMIT,
    EMPATHY_DAILY_CAP,
    type DriveId,
    type DriveState,
    type EmpathyTarget,
    type EmotionConfig,
    type EmotionEventType,
    type EmotionSnapshot,
    type EmotionState,
    type EmotionTemperament,
} from "./emotion-types";
import {
    deleteEmotionState,
    loadEmotionConfig,
    loadEmotionState,
    saveEmotionConfig,
    saveEmotionState,
} from "./emotion-storage";
import type { MemoryEmotionBias } from "./memory-service";
import { loadRelationshipState } from "./relationship-storage";
import { resolveAuxiliaryApiConfig } from "./settings-storage";

/** 单聊的情绪状态与具体会话无关：同一角色共用一份。 */
export const SOLO_EMOTION_SCOPE = "solo";
let classifying = false;

/**
 * 关系联动：关系底色给情绪的静息位置一个几点的偏移。
 * 张力高 → 底子更沉、更容易烦躁；亲密/好感高 → 底子更暖。
 * 幅度刻意压小，只让「长久的关系」轻轻渗进「此刻」，不抢情绪系统自己的判定。
 */
function relationshipBaselineOffset(characterId: string): { valence: number; arousal: number } | undefined {
    const config = loadEmotionConfig();
    if (config.relationshipLink === false) return undefined;
    const state = loadRelationshipState(characterId);
    if (!state) return undefined;
    // 底色是「这个角色和你」共用的那一份，与关系条数无关。
    const { goodwill, trust, intimacy, tension } = state.values;
    const valence = (goodwill - 50) * 0.06 + (trust - 50) * 0.04 + (intimacy - 50) * 0.05 - tension * 0.12;
    const arousal = tension * 0.07 + Math.max(0, intimacy - 60) * 0.05;
    return {
        valence: Math.max(-9, Math.min(9, Math.round(valence * 10) / 10)),
        arousal: Math.max(0, Math.min(8, Math.round(arousal * 10) / 10)),
    };
}

/** 统一入口：带关系偏置的情绪推进（没有关系档案时等价于原逻辑）。 */
function tickEmotionWithRelationship(state: EmotionState, now = Date.now()): EmotionState {
    return tickEmotionState(state, now, relationshipBaselineOffset(state.characterId));
}

function characterNameOf(characterId: string): string {
    const found = loadCharacters().find(item => item.id === characterId);
    return found?.name || "角色";
}

/** 去掉回滚点自身，避免快照里嵌套快照。 */
function withoutUndo(state: EmotionState): Omit<EmotionState, "undo"> {
    const { undo, ...rest } = state;
    void undo;
    return rest;
}

/** 把当前值补一个潮汐采样；dedupeMs 内重复调用会替换掉最后一个点（手动记点传 0 表示总是新增）。 */
export function captureEmotionSnapshot(state: EmotionState, now = Date.now(), dedupeMs = 5 * 60_000): EmotionState {
    const drives: Partial<Record<DriveId, number>> = {};
    for (const id of DRIVE_IDS) drives[id] = Math.round(state.drives[id]?.value ?? 0);
    const snapshot: EmotionSnapshot = {
        at: now,
        mood: state.mood.label,
        valence: Math.round(state.mood.valence),
        arousal: Math.round(state.mood.arousal),
        drives,
    };
    const list = state.snapshots ?? [];
    const last = list[list.length - 1];
    const nextList = dedupeMs > 0 && last && now - last.at < dedupeMs
        ? [...list.slice(0, -1), snapshot]
        : [...list, snapshot];
    return {
        ...state,
        snapshots: nextList.slice(-EMOTION_SNAPSHOT_LIMIT),
        lastSnapshotAt: now,
        updatedAt: now,
    };
}

/** 读取角色的情绪体质；没设过按普通。 */
export function getEmotionTemperament(characterId: string): EmotionTemperament {
    const config = loadEmotionConfig();
    return config.temperaments?.[characterId] ?? DEFAULT_EMOTION_TEMPERAMENT;
}

/** 保存角色的情绪体质，已有档案立刻按新体质结算。 */
export function saveEmotionTemperament(
    scopeId: string,
    characterId: string,
    next: EmotionTemperament,
): void {
    if (!characterId) return;
    const config = loadEmotionConfig();
    saveEmotionConfig({
        ...config,
        temperaments: { ...(config.temperaments ?? {}), [characterId]: next },
    });
    const existing = loadEmotionState(scopeId || SOLO_EMOTION_SCOPE, characterId);
    if (existing) saveEmotionState({ ...existing, temperament: next, updatedAt: Date.now() });
}

/** 读取状态；不存在时按需创建（只有真正用到情绪系统时才建档，避免无数据也注入）。 */
export function ensureEmotionState(scopeId: string, characterId: string, now = Date.now()): EmotionState {
    const existing = loadEmotionState(scopeId, characterId);
    const temperament = getEmotionTemperament(characterId);
    let state = tickEmotionWithRelationship(
        { ...(existing ?? createInitialEmotionState(scopeId, characterId, now)), temperament },
        now,
    );
    // 打开页面/建档时顺手补一个采样点：超过半小时才追加，半小时内只更新最后一个点。
    state = captureEmotionSnapshot(state, now, 30 * 60_000);
    saveEmotionState(state);
    return state;
}

/** 只推进时间并落盘，返回最新状态；没有档案时返回 null。 */
export function tickEmotionStateIfExists(scopeId: string, characterId: string, now = Date.now()): EmotionState | null {
    const existing = loadEmotionState(scopeId, characterId);
    if (!existing) return null;
    const state = tickEmotionWithRelationship({ ...existing, temperament: getEmotionTemperament(characterId) }, now);
    saveEmotionState(state);
    return state;
}

export function drivesBrief(state: EmotionState): string {
    return topDrives(state, 4)
        .map(({ id, drive }) => `${DRIVE_LABELS[id]} ${Math.round(drive.value)}`)
        .join("、");
}

/** 驱力档位词：让模型不用猜数字刻度。 */
function driveLevelText(value: number): string {
    if (value >= 80) return "很强";
    if (value >= 60) return "明显";
    if (value >= 40) return "中等";
    if (value >= 20) return "有点";
    return "很淡";
}

/** 两小时内涨落超过 8 点才标箭头。 */
function driveArrow(drive: DriveState): string {
    const delta = drive.delta2h ?? 0;
    return delta >= 8 ? "↑" : delta <= -8 ? "↓" : "";
}

/** 单角色注入文本。【情绪系统·此刻】……，控制在 promptMaxChars 字以内。 */
export function buildEmotionSection(state: EmotionState, maxChars: number): string {
    const drives = topDrives(state, 3)
        .map(({ id, drive }) => `${DRIVE_LABELS[id]} ${Math.round(drive.value)}（${driveLevelText(drive.value)}${driveArrow(drive)}）`)
        .join("、");
    const mood = state.mood;
    const moodParts = [`情绪 ${mood.label}，强度 ${Math.round(mood.intensity)}/100`];
    if (mood.cause?.trim()) moodParts.push(`来由：${mood.cause.trim()}`);
    moodParts.push(moodTrendText(state));
    const body = [
        "【情绪系统·此刻｜参考，不要报数或复述本段】",
        drives ? `驱力（0-100，越高越强）：${drives}。` : "",
        `${moodParts.join("，")}。`,
    ].filter(Boolean).join("\n");
    const tail = "只作体感参考，不要报数，也不要复述本段。";
    let text = `${body}\n${tail}`;
    if (text.length > maxChars) {
        text = text.slice(0, Math.max(0, maxChars - tail.length - 1));
        text = `${text.replace(/[\n、，。；]$/, "")}\n${tail}`;
    }
    return text;
}

/** 这个角色是否参与情绪系统（没配名单时视为全部参与，兼容旧设置）。 */
export function isEmotionEnabledForCharacter(
    characterId: string,
    config: EmotionConfig = loadEmotionConfig(),
): boolean {
    if (!config.enabled || !characterId) return false;
    const ids = config.enabledCharacterIds;
    if (!ids) return true;
    return ids.includes(characterId);
}

/** 记忆联动：同一条记忆六小时内只推一次牵挂。 */
const MEMORY_BUMP_COOLDOWN_MS = 6 * 60 * 60_000;
/** 记忆联动每天最多推 6 分，避免刷。 */
const MEMORY_BUMP_DAILY_CAP = 6;
const MEMORY_BUMP_LOG_LIMIT = 40;

/** 生成给记忆检索用的情绪偏置；关闭联动、角色未开启或没有档案时返回 undefined。 */
export function buildMemoryEmotionBias(scopeId: string, characterId: string): MemoryEmotionBias | undefined {
    const config = loadEmotionConfig();
    if (config.memoryLink === "off" || !isEmotionEnabledForCharacter(characterId, config)) return undefined;
    const state = tickEmotionStateIfExists(scopeId || SOLO_EMOTION_SCOPE, characterId);
    if (!state) return undefined;
    return {
        valence: state.mood.valence - 50,
        arousal: state.mood.arousal,
        longing: Math.max(state.drives.missing.value, state.drives.concern.value),
        weight: config.memoryLink === "medium" ? 0.2 : 0.1,
    };
}

/**
 * 记忆真的被注入提示词之后，轻轻推一点牵挂/想念。
 * 只改数值，不写事件、不留浮标；同一条记忆六小时冷却，每天封顶。
 */
export function noteMemoriesSurfaced(scopeId: string, characterId: string, memoryIds: string[]): void {
    const config = loadEmotionConfig();
    if (config.memoryLink === "off" || !isEmotionEnabledForCharacter(characterId, config)) return;
    const unique = Array.from(new Set(memoryIds.filter(Boolean)));
    if (unique.length === 0) return;
    const state = tickEmotionStateIfExists(scopeId || SOLO_EMOTION_SCOPE, characterId);
    if (!state) return;
    const now = Date.now();
    const recent = (state.memoryBumps ?? []).filter(item => now - item.at < MEMORY_BUMP_COOLDOWN_MS);
    const fresh = unique.filter(id => !recent.some(item => item.id === id));
    if (fresh.length === 0) return;
    const dayStart = new Date(now).setHours(0, 0, 0, 0);
    const spentToday = (state.memoryBumps ?? [])
        .filter(item => item.at >= dayStart)
        .reduce((sum, item) => sum + (item.amount ?? 0), 0);
    const per = config.memoryLink === "medium" ? 3 : 2;
    const count = Math.min(fresh.length, Math.floor(Math.max(0, MEMORY_BUMP_DAILY_CAP - spentToday) / per));
    if (count <= 0) return;
    const concern = state.drives.concern;
    const missing = state.drives.missing;
    const concernPoints = per * count;
    const missingPoints = Math.max(1, Math.round(count / 2));
    saveEmotionState({
        ...state,
        drives: {
            ...state.drives,
            concern: {
                ...concern,
                value: Math.min(100, concern.value + concernPoints),
                delta2h: (concern.delta2h ?? 0) + concernPoints,
                lastChangeAt: now,
            },
            missing: {
                ...missing,
                value: Math.min(100, missing.value + missingPoints),
                delta2h: (missing.delta2h ?? 0) + missingPoints,
                lastChangeAt: now,
            },
        },
        memoryBumps: [
            ...recent,
            ...fresh.slice(0, count).map(id => ({ id, at: now, amount: per })),
        ].slice(-MEMORY_BUMP_LOG_LIMIT),
        updatedAt: now,
    });
}

/** 从最近的单聊记录里拼出可用的对话段（最多 want 段）。 */
function collectRecentExchanges(characterId: string, want = 12): { userText: string; assistantText: string }[] {
    const session = loadChatSessions()
        .filter(item => !item.isGroup && item.contactId === characterId)
        .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))[0];
    if (!session) return [];
    const messages = loadChatMessages(session.id, want * 4)
        .filter(message => !message.isRetracted && (message.role === "user" || message.role === "assistant"));
    const exchanges: { userText: string; assistantText: string }[] = [];
    let pendingUser = "";
    for (const message of messages) {
        const text = String(message.content ?? "").trim();
        if (!text) continue;
        if (message.role === "user") {
            pendingUser = text;
        } else if (pendingUser) {
            exchanges.push({ userText: pendingUser, assistantText: text });
            pendingUser = "";
        }
    }
    return exchanges.slice(-want);
}

/**
 * 冷启动校准：读最近一段真实对话，让情绪系统 API 估一次驱力与情绪。
 * 用于「已经聊了很久」的角色，避免从全 0 起步显得疏离。
 */
export async function calibrateEmotionFromRecentChat(
    scopeId: string,
    characterId: string,
): Promise<{ ok: boolean; error?: string; brief?: string }> {
    const character = loadCharacters().find(item => item.id === characterId);
    const exchanges = collectRecentExchanges(characterId);
    if (exchanges.length === 0) return { ok: false, error: "最近没有可用的对话，先聊几句再校准" };
    const { result, error } = await calibrateEmotionFromDialogue({
        characterName: character?.name || "角色",
        exchanges,
    });
    if (!result) return { ok: false, error: error || "校准失败" };

    const state = ensureEmotionState(scopeId || SOLO_EMOTION_SCOPE, characterId);
    const now = Date.now();
    const drives = { ...state.drives };
    for (const id of DRIVE_IDS) {
        const value = result.drives[id];
        if (value === undefined) continue;
        drives[id] = {
            ...drives[id],
            value: Math.min(DRIVE_RULES[id].cap, Math.max(0, value)),
            delta2h: 0,
            lastChangeAt: now,
        };
    }
    let next: EmotionState = { ...state, drives, updatedAt: now };
    if (result.mood) next = applyEmotionTag(next, result.mood, now);
    saveEmotionState(next);
    const brief = topDrives(next, 3)
        .map(({ id, drive }) => `${DRIVE_LABELS[id]} ${Math.round(drive.value)}`)
        .join("、");
    return { ok: true, brief };
}

/** 清除当前角色档案并回到初始值（曲线、时间线、浮标一并清空）。 */
export function resetEmotionState(scopeId: string, characterId: string): EmotionState {
    deleteEmotionState(scopeId || SOLO_EMOTION_SCOPE, characterId);
    return ensureEmotionState(scopeId || SOLO_EMOTION_SCOPE, characterId);
}

/** 单聊：按角色取注入文本；没有档案或未开启注入时返回空串。 */export function getEmotionPromptSection(scopeId: string, characterId: string): string {
    const config = loadEmotionConfig();
    if (!config.injectionEnabled || !isEmotionEnabledForCharacter(characterId, config)) return "";
    const state = tickEmotionStateIfExists(scopeId || SOLO_EMOTION_SCOPE, characterId);
    if (!state) return "";
    return buildEmotionSection(state, config.promptMaxChars);
}

/**
 * 群聊：按实际发言成员各取一份（最多 3 个），带角色名。
 * 同一世界/会话共享一份驱力表，但每个成员各自结算。
 */
export function getGroupEmotionPromptSection(
    scopeId: string,
    members: { characterId: string; name: string }[],
): string {
    const config = loadEmotionConfig();
    if (!config.injectionEnabled) return "";
    const lines: string[] = [];
    for (const member of members) {
        if (lines.length >= 3) break;
        if (!isEmotionEnabledForCharacter(member.characterId, config)) continue;
        const state = tickEmotionStateIfExists(scopeId, member.characterId);
        if (!state) continue;
        const drives = topDrives(state, 2)
            .map(({ id, drive }) => `${DRIVE_LABELS[id]} ${Math.round(drive.value)}（${driveLevelText(drive.value)}${driveArrow(drive)}）`)
            .join("、");
        const mood = state.mood;
        const moodText = `情绪 ${mood.label}，强度 ${Math.round(mood.intensity)}/100${mood.cause?.trim() ? `，来由：${mood.cause.trim()}` : ""}`;
        lines.push(`· ${member.name}：${drives ? `${drives}；` : ""}${moodText}`);
    }
    if (lines.length === 0) return "";
    const tail = "只作体感参考，不要报数，也不要复述本段。";
    let text = `【情绪系统·此刻｜驱力 0-100 越高越强；参考，不要报数或复述本段】\n${lines.join("\n")}\n${tail}`;
    if (text.length > config.promptMaxChars) {
        text = `${text.slice(0, Math.max(0, config.promptMaxChars - tail.length - 1))}\n${tail}`;
    }
    return text;
}

/**
 * 主模型回复落库前调用：
 * 1. 即时解析 [情绪:…] 标签校准情绪；
 * 2. 把这一轮互动排进待判定队列，由判定 API 异步结算（落后一条消息生效）。
 */
export function noteEmotionReply(params: {
    scopeId: string;
    characterId: string;
    userText?: string;
    assistantText: string;
    /** 这一轮的用户消息 id：删消息时用来回滚这条情绪。 */
    messageId?: string;
}): void {
    const { scopeId, characterId } = params;
    if (!characterId) return;
    const config = loadEmotionConfig();
    if (!isEmotionEnabledForCharacter(characterId, config)) return;

    const { tag, cleaned } = parseEmotionTag(params.assistantText || "");
    const hasApi = Boolean(resolveAuxiliaryApiConfig("emotionApiConfigId"));
    const existing = loadEmotionState(scopeId || SOLO_EMOTION_SCOPE, characterId);
    if (!tag && !hasApi && !existing) return;

    const now = Date.now();
    let state = tickEmotionWithRelationship(
        { ...(existing ?? createInitialEmotionState(scopeId || SOLO_EMOTION_SCOPE, characterId, now)), temperament: getEmotionTemperament(characterId) },
        now,
    );
    // 自动互动发生后，之前手动事件的回滚点失效，避免撤销时连带回滚真实互动。
    if (state.undo) state = { ...state, undo: undefined };
    if (tag) state = applyEmotionTag(state, tag, now, cleaned.trim().slice(-40));

    if (hasApi) {
        const userText = (params.userText || "").trim();
        const assistantText = cleaned.trim();
        if (userText || assistantText) {
            state = {
                ...state,
                pending: [
                    ...state.pending,
                    {
                        id: `ex_${now}_${Math.random().toString(36).slice(2, 7)}`,
                        at: now,
                        userText: userText.slice(-400),
                        assistantText: assistantText.slice(-600),
                        messageId: params.messageId,
                    },
                ].slice(-20),
                updatedAt: now,
            };
        }
    }
    saveEmotionState(state);
    if (hasApi) void runPendingClassification(state);
}

/** 手动记一件事：用户在「情绪系统」里自己补一条互动，走和判定相同的事件结算。 */
export function applyManualEmotionEvent(
    scopeId: string,
    characterId: string,
    type: EmotionEventType,
    summary?: string,
): EmotionState {
    const now = Date.now();
    const state = tickEmotionWithRelationship(ensureEmotionState(scopeId || SOLO_EMOTION_SCOPE, characterId, now), now);
    const next = applyEmotionEvent(state, type, { now, summary: summary?.trim().slice(0, 30) || undefined });
    // 手动事件顺手补一个采样点，让潮汐曲线立刻反映出这次变化。
    const withSnapshot = captureEmotionSnapshot(next, now, 0);
    // 回滚点必须存「事件之前」的状态，否则撤销后时间线里还会留着这一笔。
    const before = withoutUndo(state);
    const result: EmotionState = {
        ...withSnapshot,
        // 留一个回滚点：误点可以直接撤销这一笔。
        undo: { at: now, label: EMOTION_EVENT_LABELS[type], snapshot: before },
    };
    saveEmotionState(result);
    return result;
}

/** 撤销最近一次手动事件（自动互动发生后回滚点会失效）。 */
export function undoLastManualEmotionEvent(scopeId: string, characterId: string): EmotionState | null {
    const state = loadEmotionState(scopeId || SOLO_EMOTION_SCOPE, characterId);
    if (!state?.undo) return null;
    const now = Date.now();
    const restored: EmotionState = {
        ...state.undo.snapshot,
        scopeId: state.scopeId,
        characterId: state.characterId,
        // 期间可能跑过判定：保留队列与判定时间，避免撤销后重复判定
        pending: state.pending,
        lastClassifyAt: state.lastClassifyAt,
        lastTickAt: now,
        undo: undefined,
        updatedAt: now,
    };
    saveEmotionState(restored);
    return restored;
}

/**
 * 删掉某条消息后，把那一轮互动造成的情绪回滚：
 * 扣回驱力增量与情绪两根轴，移除对应的事件、浮标和还没判定的互动。
 * 已经随时间回落掉的部分不再重复扣，所以只按记录下来的改动量做一次近似回退。
 */
export function revertEmotionForMessage(
    scopeId: string,
    characterId: string,
    messageId: string,
): EmotionState | null {
    if (!characterId || !messageId) return null;
    const existing = loadEmotionState(scopeId || SOLO_EMOTION_SCOPE, characterId);
    if (!existing) return null;
    const hitEvents = existing.events.filter(event => event.messageId === messageId);
    const hitPending = existing.pending.some(item => item.messageId === messageId);
    const hitMarkers = (existing.markers ?? []).some(marker => marker.messageId === messageId);
    if (hitEvents.length === 0 && !hitPending && !hitMarkers) return null;

    const now = Date.now();
    const state = tickEmotionWithRelationship(
        { ...existing, temperament: getEmotionTemperament(characterId) },
        now,
    );
    const clampUnit = (value: number) => Math.min(100, Math.max(0, value));

    const drives = {} as Record<DriveId, DriveState>;
    for (const id of DRIVE_IDS) drives[id] = { ...state.drives[id] };
    let valenceDelta = 0;
    let arousalDelta = 0;
    let intensityDelta = 0;
    for (const event of hitEvents) {
        for (const [id, delta] of Object.entries(event.deltas ?? {}) as [DriveId, number][]) {
            const drive = drives[id];
            if (!drive) continue;
            drive.value = clampUnit(drive.value - delta);
            drive.delta2h = (drive.delta2h ?? 0) - delta;
            drive.lastChangeAt = now;
        }
        valenceDelta += event.moodDeltas?.valence ?? 0;
        arousalDelta += event.moodDeltas?.arousal ?? 0;
        intensityDelta += event.moodDeltas?.intensity ?? 0;
    }

    const valence = clampUnit(state.mood.valence - valenceDelta);
    const arousal = clampUnit(state.mood.arousal - arousalDelta);
    const intensity = clampUnit(state.mood.intensity - intensityDelta);
    const next: EmotionState = {
        ...state,
        drives,
        mood: {
            ...state.mood,
            valence,
            arousal,
            intensity,
            // 有起因词时保留原词；否则让底子词跟着回退后的两根轴重新落一次
            label: state.mood.cause?.trim() ? state.mood.label : moodLabelFromAxes(valence, arousal),
            trend: "flat",
            updatedAt: now,
        },
        events: state.events.filter(event => event.messageId !== messageId),
        markers: (state.markers ?? []).filter(marker => marker.messageId !== messageId),
        pending: state.pending.filter(item => item.messageId !== messageId),
        updatedAt: now,
    };
    saveEmotionState(next);
    return next;
}

/** 异步判定：每轮回复都会触发一次，失败就留在队列里等下一轮。 */
async function runPendingClassification(snapshot: EmotionState): Promise<void> {
    if (classifying) return;
    const config = loadEmotionConfig();
    if (!isEmotionEnabledForCharacter(snapshot.characterId, config) || snapshot.pending.length === 0) return;

    classifying = true;
    let progressed = false;
    try {
        const batch = snapshot.pending.slice(-3);
        const batchIds = new Set(batch.map(item => item.id));
        const response = await classifyEmotionExchange({
            characterName: characterNameOf(snapshot.characterId),
            exchanges: batch.map(item => ({ userText: item.userText, assistantText: item.assistantText })),
            drivesBrief: drivesBrief(snapshot),
        });
        if (!response.result) return;

        const latest = loadEmotionState(snapshot.scopeId, snapshot.characterId) ?? snapshot;
        let next = tickEmotionWithRelationship(latest, Date.now());
        // 和好两道关：她原话里得明确松口，且这一场架还没和好过；否则只算「哄」。
        let eventType = response.result.event;
        const userText = batch[batch.length - 1]?.userText || "";
        if (eventType === "reconciliation") {
            const anger = next.drives.anger?.value ?? 0;
            if (hasReconciliationThisEpisode(next.events, Date.now()) || !explicitMakeup(userText)) {
                eventType = anger > 25 ? "soothe" : "none";
            }
        }
        // 共情：按亲疏档位算每日额度，同一件事六小时内不重复心疼。
        let effectScale = 1;
        let empathyDay = next.empathyDay;
        if (eventType === "empathy") {
            const target = response.result.empathyTarget || "known";
            const summaryText = response.result.summary?.trim() || "";
            const repeated = Boolean(summaryText) && next.events.some(event => (
                event.type === "empathy"
                && event.summary === summaryText
                && Date.now() - event.at < 6 * 60 * 60_000
            ));
            const today = new Date();
            const dateKey = `${today.getFullYear()}-${today.getMonth() + 1}-${today.getDate()}`;
            const day = empathyDay && empathyDay.date === dateKey
                ? empathyDay
                : { date: dateKey, spent: {} as Partial<Record<EmpathyTarget, number>> };
            const remaining = Math.max(0, EMPATHY_DAILY_CAP[target] - (day.spent[target] ?? 0));
            if (repeated || remaining <= 0) {
                eventType = "none";
            } else {
                // 心疼基础增量是难过 12 点，额度不够就按比例缩。
                effectScale = Math.min(1, remaining / 12);
                empathyDay = {
                    date: dateKey,
                    spent: { ...day.spent, [target]: (day.spent[target] ?? 0) + 12 * effectScale },
                };
            }
        }
        next = applyEmotionEvent(next, eventType, {
            now: Date.now(),
            summary: response.result.summary,
            effectScale,
            // 这一批判定对应的是最后那一轮互动，回滚时按它的消息 id 找
            messageId: batch[batch.length - 1]?.messageId,
        });
        if (empathyDay) next = { ...next, empathyDay };
        const mood = response.result.mood;
        if (mood) next = applyEmotionTag(next, mood, Date.now(), undefined, batch[batch.length - 1]?.messageId);
        next = {
            ...next,
            pending: next.pending.filter(item => !batchIds.has(item.id)),
            lastClassifyAt: Date.now(),
            updatedAt: Date.now(),
        };
        saveEmotionState(next);
        progressed = next.pending.length > 0;
    } catch {
        // 判定失败不影响聊天：交换留在队列里，下一轮再试
    } finally {
        classifying = false;
    }
    // 队列里还有积压就接着判，保证每条回复都被判到；失败不重试，避免死循环
    if (progressed) {
        const rest = loadEmotionState(snapshot.scopeId, snapshot.characterId);
        if (rest && rest.pending.length > 0) void runPendingClassification(rest);
    }
}
