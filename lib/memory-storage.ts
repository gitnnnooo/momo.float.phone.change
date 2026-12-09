// lib/memory-storage.ts
// IndexedDB persistence for long-term memory entries + short-term events + localStorage config.

import type { AttachmentStyle, MemoryEntry, MemoryConfig, AnchorEntry } from "./memory-types";
import {
    DEFAULT_CORE_MEMORY_PROMPT,
    DEFAULT_MEMORY_CONFIG,
    DEFAULT_SUMMARIZATION_PROMPT,
    LEGACY_DEFAULT_CORE_MEMORY_PROMPT,
    LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V2,
    LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V3,
    LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V4,
    LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V5,
    LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V6,
    LEGACY_DEFAULT_SUMMARIZATION_PROMPT,
    LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V2,
    LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V3,
    LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V4,
    LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V5,
    LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V6,
    LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V7,
    LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V8,
    LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V9,
    resolveMemoryCategory,
    resolveMemoryStatus,
} from "./memory-types";
import { kvGet, kvSet, registerKvMigration, registerDynamicPrefix } from "./kv-db";
import { openIndexedDbAtLeast } from "./idb-open";
import { deletedSourceMemoryIds, rememberDeletedDerivedMemories } from "./memory-source-deletions";

// ── Long-term memory DB (unchanged from v1) ──

const DB_NAME = "ai_phone_memory_db_v1";
const DB_VERSION = 4;
const STORE_NAME = "memories";
const ANCHOR_STORE_NAME = "anchors";

const CONFIG_KEY = "ai_phone_memory_config_v1";
const CATEGORY_MIGRATION_PREFIX = "ai_phone_mem_category_migrated_";
const CORE_ARCHIVE_COLLAPSE_PREFIX = "ai_phone_mem_core_collapse_";

function hasBrowserApi(): boolean {
    return typeof window !== "undefined" && typeof indexedDB !== "undefined";
}

function ensureMemoryIndexes(store: IDBObjectStore): void {
    if (!store.indexNames.contains("by_character")) {
        store.createIndex("by_character", "characterId", { unique: false });
    }
    if (!store.indexNames.contains("by_character_type")) {
        store.createIndex("by_character_type", ["characterId", "type"], { unique: false });
    }
    if (!store.indexNames.contains("by_character_created")) {
        store.createIndex("by_character_created", ["characterId", "createdAt"], { unique: false });
    }
}

function ensureAnchorIndexes(store: IDBObjectStore): void {
    if (!store.indexNames.contains("by_character")) {
        store.createIndex("by_character", "characterId", { unique: false });
    }
}

async function openDb(): Promise<IDBDatabase | null> {
    if (!hasBrowserApi()) return null;
    // Open at >= DB_VERSION: a backup restore may have bumped the stored version
    // higher, and opening at a fixed lower version would throw a VersionError.
    return openIndexedDbAtLeast(DB_NAME, DB_VERSION, (db, _oldVersion, tx) => {
        let store: IDBObjectStore;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
            store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        } else {
            store = tx!.objectStore(STORE_NAME);
        }
        ensureMemoryIndexes(store);

        let anchorStore: IDBObjectStore;
        if (!db.objectStoreNames.contains(ANCHOR_STORE_NAME)) {
            anchorStore = db.createObjectStore(ANCHOR_STORE_NAME, { keyPath: "id" });
        } else {
            anchorStore = tx!.objectStore(ANCHOR_STORE_NAME);
        }
        ensureAnchorIndexes(anchorStore);
    }).catch(() => null);
}

function runRequest<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

/**
 * 锚点库是新增 store，恢复旧备份后数据库版本可能已高于 DB_VERSION 且缺这个 store。
 * 这里检测缺失后按现有版本 +1 补建一次，避免锚点功能（以及核心记忆召回）整体失败。
 */
async function openAnchorDb(): Promise<IDBDatabase | null> {
    const db = await openDb();
    if (!db) return null;
    if (db.objectStoreNames.contains(ANCHOR_STORE_NAME)) return db;
    const nextVersion = db.version + 1;
    db.close();
    try {
        return await new Promise<IDBDatabase>((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, nextVersion);
            req.onupgradeneeded = () => {
                const store = req.result.objectStoreNames.contains(ANCHOR_STORE_NAME)
                    ? req.transaction!.objectStore(ANCHOR_STORE_NAME)
                    : req.result.createObjectStore(ANCHOR_STORE_NAME, { keyPath: "id" });
                ensureAnchorIndexes(store);
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
            req.onblocked = () => reject(req.error);
        });
    } catch {
        return null;
    }
}

// ── Long-term Entry CRUD ──

export class DeletedMemorySourceError extends Error {
    constructor() { super("记忆来源已删除，已取消保存旧摘要。"); this.name = "DeletedMemorySourceError"; }
}

export async function saveMemoryEntry(entry: MemoryEntry): Promise<void> {
    const db = await openDb();
    if (!db) return;
    try {
        if (deletedSourceMemoryIds(entry.characterId, [entry]).has(entry.id)) throw new DeletedMemorySourceError();
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(entry);
        await new Promise<void>((res, rej) => {
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    } finally {
        db.close();
    }
}

/** 只更新向量，避免后台补向量时用旧快照覆盖并发的状态/合并变更。 */
export async function updateMemoryEmbedding(id: string, embedding: number[]): Promise<void> {
    const db = await openDb();
    if (!db) return;
    try {
        const readTx = db.transaction(STORE_NAME, "readonly");
        const entry: MemoryEntry | undefined = await runRequest(readTx.objectStore(STORE_NAME).get(id));
        if (!entry) return;
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put({ ...entry, embedding, updatedAt: new Date().toISOString() });
        await new Promise<void>((res, rej) => {
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    } finally {
        db.close();
    }
}

export async function loadMemoryEntries(characterId: string): Promise<MemoryEntry[]> {
    const db = await openDb();
    if (!db) return [];
    try {
        let entries: MemoryEntry[];
        try {
            const tx = db.transaction(STORE_NAME, "readonly");
            const store = tx.objectStore(STORE_NAME);
            const idx = store.index("by_character");
            entries = await runRequest(idx.getAll(characterId));
        } catch {
            const tx = db.transaction(STORE_NAME, "readonly");
            const allEntries: MemoryEntry[] = await runRequest(tx.objectStore(STORE_NAME).getAll());
            entries = allEntries.filter(entry => entry.characterId === characterId);
        }
        entries = entries.map(entry => normalizeLegacyEntry(entry) ?? entry);
        await collapseLegacyCoreArchives(db, characterId, entries);
        await persistLegacyCategoryMigration(db, characterId, entries);
        entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const removed = deletedSourceMemoryIds(characterId, entries);
        const discarded = entries.filter(entry => removed.has(entry.id));
        if (discarded.length) {
            // The KV deletion ledger takes effect immediately, even if physical cleanup must retry.
            try {
                await rememberDeletedDerivedMemories(characterId, discarded.map(entry => entry.id));
                await deleteMemoryEntries(discarded.map(entry => entry.id));
            } catch (error) { console.warn("[Memory] Deferred deleted-source cleanup:", error); }
        }
        return entries.filter(entry => !removed.has(entry.id));
    } finally {
        db.close();
    }
}

/** 旧数据补默认字段：long_term → event，core → relationship，状态默认 active。 */
function normalizeLegacyEntry(entry: MemoryEntry): MemoryEntry | null {
    const category = entry.category ?? resolveMemoryCategory(entry);
    const status = entry.status ?? resolveMemoryStatus(entry);
    const recordedAt = entry.recordedAt ?? entry.createdAt;
    const legacyEventDate = typeof entry.metadata?.eventDate === "string" ? entry.metadata.eventDate : undefined;
    const eventStartAt = entry.eventStartAt ?? legacyEventDate;
    if (
        entry.category === category
        && entry.status === status
        && entry.recordedAt === recordedAt
        && entry.eventStartAt === eventStartAt
    ) {
        return null;
    }
    return { ...entry, category, status, recordedAt, ...(eventStartAt ? { eventStartAt } : {}) };
}

/** 每个角色只做一次物理回写，之后靠 normalizeLegacyEntry 兜底。 */
async function persistLegacyCategoryMigration(
    db: IDBDatabase,
    characterId: string,
    entries: MemoryEntry[],
): Promise<void> {
    if (typeof window === "undefined") return;
    if (kvGet(CATEGORY_MIGRATION_PREFIX + characterId) === "1") return;
    try {
        if (entries.length > 0) {
            const tx = db.transaction(STORE_NAME, "readwrite");
            const store = tx.objectStore(STORE_NAME);
            for (const entry of entries) store.put(entry);
            await new Promise<void>((res, rej) => {
                tx.oncomplete = () => res();
                tx.onerror = () => rej(tx.error);
            });
        }
        kvSet(CATEGORY_MIGRATION_PREFIX + characterId, "1");
    } catch (error) {
        console.warn("[Memory] Legacy category migration deferred:", error);
    }
}

/**
 * 旧数据里每次核心总结都会追加一条 active 核心记忆。
 * 迁移为「单份滚动档案」：只保留最新一条自动生成的 active 档案，其余标记为 superseded。
 * 手动新增的核心记忆（id 含 _manual_）不受影响。
 */
async function collapseLegacyCoreArchives(
    db: IDBDatabase,
    characterId: string,
    entries: MemoryEntry[],
): Promise<void> {
    if (typeof window === "undefined") return;
    if (kvGet(CORE_ARCHIVE_COLLAPSE_PREFIX + characterId) === "1") return;
    const autoActiveCores = entries
        .filter(entry => entry.type === "core"
            && entry.status === "active"
            && !entry.id.startsWith("mem_core_manual_"))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (autoActiveCores.length <= 1) {
        kvSet(CORE_ARCHIVE_COLLAPSE_PREFIX + characterId, "1");
        return;
    }
    const [latest, ...stale] = autoActiveCores;
    const now = new Date().toISOString();
    for (const entry of stale) {
        entry.status = "superseded";
        entry.updatedAt = now;
        entry.metadata = { ...(entry.metadata ?? {}), supersededBy: latest.id };
    }
    try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        for (const entry of stale) store.put(entry);
        await new Promise<void>((res, rej) => {
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
        kvSet(CORE_ARCHIVE_COLLAPSE_PREFIX + characterId, "1");
    } catch (error) {
        console.warn("[Memory] Legacy core archive collapse deferred:", error);
    }
}

export async function loadMemoryEntriesByType(
    characterId: string,
    type: MemoryEntry["type"],
): Promise<MemoryEntry[]> {
    const entries = await loadMemoryEntries(characterId);
    return entries.filter(entry => entry.type === type);
}
export async function deleteMemoryEntry(id: string): Promise<void> {
    const db = await openDb();
    if (!db) return;
    try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(id);
        await new Promise<void>((res, rej) => {
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    } finally {
        db.close();
    }
}

export async function deleteMemoryEntries(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const db = await openDb();
    if (!db) return;
    try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        for (const id of ids) {
            store.delete(id);
        }
        await new Promise<void>((res, rej) => {
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    } finally {
        db.close();
    }
}

export async function deleteCharacterMemories(characterId: string): Promise<void> {
    const entries = await loadMemoryEntries(characterId);
    await deleteMemoryEntries(entries.map(e => e.id));
}

export async function deleteCharacterMemoriesByType(
    characterId: string,
    type: MemoryEntry["type"],
): Promise<void> {
    const entries = await loadMemoryEntriesByType(characterId, type);
    await deleteMemoryEntries(entries.map(e => e.id));
    // 长期记忆被整体清空时，由它们生成的自动锚点也一并移除。
    if (type === "long_term") await deleteAutoAnchors(characterId);
}

export async function getAllCharacterIdsWithMemories(): Promise<string[]> {
    const db = await openDb();
    if (!db) return [];
    try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const entries: MemoryEntry[] = await runRequest(tx.objectStore(STORE_NAME).getAll());
        const ids = new Set<string>();
        for (const e of entries) ids.add(e.characterId);
        return Array.from(ids);
    } finally {
        db.close();
    }
}

export async function getMemoryCount(characterId: string): Promise<number> {
    const entries = await loadMemoryEntries(characterId);
    return entries.length;
}

export async function getMemoryCountByType(
    characterId: string,
    type: MemoryEntry["type"],
): Promise<number> {
    const entries = await loadMemoryEntriesByType(characterId, type);
    return entries.length;
}

// ── Handwritten anchors (pinned, never decay, never overwritten by AI) ──

export async function loadAnchors(characterId: string): Promise<AnchorEntry[]> {
    const db = await openAnchorDb();
    if (!db) return [];
    try {
        let anchors: AnchorEntry[];
        try {
            const tx = db.transaction(ANCHOR_STORE_NAME, "readonly");
            anchors = await runRequest(tx.objectStore(ANCHOR_STORE_NAME).index("by_character").getAll(characterId));
        } catch {
            const tx = db.transaction(ANCHOR_STORE_NAME, "readonly");
            const all: AnchorEntry[] = await runRequest(tx.objectStore(ANCHOR_STORE_NAME).getAll());
            anchors = all.filter(anchor => anchor.characterId === characterId);
        }
        anchors.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.createdAt.localeCompare(b.createdAt));
        return anchors;
    } catch (error) {
        console.warn("[Memory] Load anchors failed:", error);
        return [];
    } finally {
        db.close();
    }
}

export async function saveAnchor(anchor: AnchorEntry): Promise<void> {
    const db = await openAnchorDb();
    if (!db) return;
    try {
        const tx = db.transaction(ANCHOR_STORE_NAME, "readwrite");
        tx.objectStore(ANCHOR_STORE_NAME).put(anchor);
        await new Promise<void>((res, rej) => {
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    } finally {
        db.close();
    }
}

export async function deleteAnchor(id: string): Promise<void> {
    const db = await openAnchorDb();
    if (!db) return;
    try {
        const tx = db.transaction(ANCHOR_STORE_NAME, "readwrite");
        tx.objectStore(ANCHOR_STORE_NAME).delete(id);
        await new Promise<void>((res, rej) => {
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    } finally {
        db.close();
    }
}

/**
 * 删除自动锚点；传入 memoryIds 时只删除这些长期记忆对应的锚点，
 * 不传则清空该角色的全部自动锚点。手写锚点始终保留。
 */
export async function deleteAutoAnchors(characterId: string, memoryIds?: string[]): Promise<void> {
    const anchors = await loadAnchors(characterId);
    const targets = anchors.filter(anchor => {
        if (anchor.source !== "auto") return false;
        if (!memoryIds) return true;
        return Boolean(anchor.sourceMemoryId && memoryIds.includes(anchor.sourceMemoryId));
    });
    if (targets.length === 0) return;

    const db = await openAnchorDb();
    if (!db) return;
    try {
        const tx = db.transaction(ANCHOR_STORE_NAME, "readwrite");
        const store = tx.objectStore(ANCHOR_STORE_NAME);
        for (const anchor of targets) store.delete(anchor.id);
        await new Promise<void>((res, rej) => {
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    } finally {
        db.close();
    }
}

export async function deleteCharacterAnchors(characterId: string): Promise<void> {
    const anchors = await loadAnchors(characterId);
    if (anchors.length === 0) return;
    const db = await openAnchorDb();
    if (!db) return;
    try {
        const tx = db.transaction(ANCHOR_STORE_NAME, "readwrite");
        const store = tx.objectStore(ANCHOR_STORE_NAME);
        for (const anchor of anchors) store.delete(anchor.id);
        await new Promise<void>((res, rej) => {
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error);
        });
    } finally {
        db.close();
    }
}

// ── 记忆浮现冷却（对话开头浮现用，localStorage 同步读写） ──

const SURFACED_MAP_PREFIX = "ai_phone_mem_surfaced_";
/** 浮现次数记录前缀：被开头浮现消费过几次，达到阈值后视为「已消化」。 */
const SURFACE_COUNT_PREFIX = "ai_phone_mem_surface_count_";
/** 冷却记录最多保留条数与时长，防止无限增长。 */
const SURFACED_MAP_MAX_ENTRIES = 200;
const SURFACED_MAP_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** 浮现次数达到该值后不再被动浮现，仍可被正常检索召回。 */
export const MEMORY_DIGESTED_SURFACE_COUNT = 3;

function readSurfacedMap(characterId: string): Record<string, number> {
    if (typeof window === "undefined") return {};
    try {
        const raw = kvGet(SURFACED_MAP_PREFIX + characterId);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed as Record<string, number> : {};
    } catch {
        return {};
    }
}

export function isMemoryInCooldown(characterId: string, memoryId: string, cooldownMs: number): boolean {
    const surfacedAt = readSurfacedMap(characterId)[memoryId];
    return typeof surfacedAt === "number" && Date.now() - surfacedAt < cooldownMs;
}

function readSurfaceCountMap(characterId: string): Record<string, number> {
    if (typeof window === "undefined") return {};
    try {
        const raw = kvGet(SURFACE_COUNT_PREFIX + characterId);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed as Record<string, number> : {};
    } catch {
        return {};
    }
}

/** 某条记忆已经被开头浮现消费过几次。 */
export function getMemorySurfaceCount(characterId: string, memoryId: string): number {
    const count = readSurfaceCountMap(characterId)[memoryId];
    return typeof count === "number" && Number.isFinite(count) ? count : 0;
}

export function markMemoriesSurfaced(characterId: string, memoryIds: string[]): void {
    if (typeof window === "undefined" || memoryIds.length === 0) return;
    const map = readSurfacedMap(characterId);
    const counts = readSurfaceCountMap(characterId);
    const now = Date.now();
    for (const id of memoryIds) {
        map[id] = now;
        counts[id] = (counts[id] ?? 0) + 1;
    }
    const cutoff = now - SURFACED_MAP_MAX_AGE_MS;
    const kept = Object.entries(map)
        .filter(([, ts]) => typeof ts === "number" && ts >= cutoff)
        .sort((a, b) => b[1] - a[1])
        .slice(0, SURFACED_MAP_MAX_ENTRIES);
    kvSet(SURFACED_MAP_PREFIX + characterId, JSON.stringify(Object.fromEntries(kept)));
    // 只保留仍在冷却记录里的计数，避免无限增长。
    const keptIds = new Set(kept.map(([id]) => id));
    const keptCounts = Object.entries(counts).filter(([id]) => keptIds.has(id));
    kvSet(SURFACE_COUNT_PREFIX + characterId, JSON.stringify(Object.fromEntries(keptCounts)));
}

// ── Config (localStorage for fast sync access) ──

export function loadMemoryConfig(): MemoryConfig {
    if (typeof window === "undefined") return { ...DEFAULT_MEMORY_CONFIG };
    try {
        const raw = kvGet(CONFIG_KEY);
        if (!raw) return { ...DEFAULT_MEMORY_CONFIG };
        const merged = { ...DEFAULT_MEMORY_CONFIG, ...JSON.parse(raw) } as MemoryConfig;
        // 曾恢复过旧默认 prompt 的配置静默升级；用户自定义内容不动。
        if (merged.summarizationPrompt === LEGACY_DEFAULT_SUMMARIZATION_PROMPT
            || merged.summarizationPrompt === LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V2
            || merged.summarizationPrompt === LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V3
            || merged.summarizationPrompt === LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V4
            || merged.summarizationPrompt === LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V5
            || merged.summarizationPrompt === LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V6
            || merged.summarizationPrompt === LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V7
            || merged.summarizationPrompt === LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V8
            || merged.summarizationPrompt === LEGACY_DEFAULT_SUMMARIZATION_PROMPT_V9) {
            merged.summarizationPrompt = DEFAULT_SUMMARIZATION_PROMPT;
        }
        if (merged.coreMemoryPrompt === LEGACY_DEFAULT_CORE_MEMORY_PROMPT
            || merged.coreMemoryPrompt === LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V2
            || merged.coreMemoryPrompt === LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V3
            || merged.coreMemoryPrompt === LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V4
            || merged.coreMemoryPrompt === LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V5
            || merged.coreMemoryPrompt === LEGACY_DEFAULT_CORE_MEMORY_PROMPT_V6) {
            merged.coreMemoryPrompt = DEFAULT_CORE_MEMORY_PROMPT;
        }
        return merged;
    } catch {
        return { ...DEFAULT_MEMORY_CONFIG };
    }
}

export function saveMemoryConfig(config: MemoryConfig): void {
    if (typeof window === "undefined") return;
    kvSet(CONFIG_KEY, JSON.stringify(config));
}

// ── 每角色依恋倾向（localStorage） ──

const ATTACHMENT_STYLES: AttachmentStyle[] = ["clingy", "normal", "aloof", "off"];

/** 读取角色的依恋倾向；未设置或数据非法时默认关闭，不再注入「此刻」。 */
export function loadAttachmentStyle(characterId: string): AttachmentStyle {
    if (typeof window === "undefined") return "off";
    const value = kvGet(ATTACHMENT_STYLE_PREFIX + characterId);
    return ATTACHMENT_STYLES.includes(value as AttachmentStyle) ? value as AttachmentStyle : "off";
}

export function saveAttachmentStyle(characterId: string, style: AttachmentStyle): void {
    if (typeof window === "undefined") return;
    kvSet(ATTACHMENT_STYLE_PREFIX + characterId, style);
}

// ── Per-character event counter (localStorage) ──

const EVENT_COUNTER_PREFIX = "ai_phone_mem_evt_count_";
const LAST_SUMMARY_TS_PREFIX = "ai_phone_mem_last_sum_";
const LAST_SUMMARY_RUN_PREFIX = "ai_phone_mem_last_run_";
const CORE_COUNTER_PREFIX = "ai_phone_mem_core_count_";
const LAST_CORE_SUMMARY_TS_PREFIX = "ai_phone_mem_last_core_sum_";
const ATTACHMENT_STYLE_PREFIX = "ai_phone_mem_attachment_";
registerKvMigration(CONFIG_KEY);
registerDynamicPrefix(EVENT_COUNTER_PREFIX);
registerDynamicPrefix(LAST_SUMMARY_TS_PREFIX);
registerDynamicPrefix(LAST_SUMMARY_RUN_PREFIX);
registerDynamicPrefix(CORE_COUNTER_PREFIX);
registerDynamicPrefix(LAST_CORE_SUMMARY_TS_PREFIX);
registerDynamicPrefix(ATTACHMENT_STYLE_PREFIX);
registerDynamicPrefix(CATEGORY_MIGRATION_PREFIX);
registerDynamicPrefix(CORE_ARCHIVE_COLLAPSE_PREFIX);
registerDynamicPrefix(SURFACED_MAP_PREFIX);
registerDynamicPrefix(SURFACE_COUNT_PREFIX);

export function getEventCounter(characterId: string): number {
    if (typeof window === "undefined") return 0;
    const val = kvGet(EVENT_COUNTER_PREFIX + characterId);
    return val ? parseInt(val, 10) || 0 : 0;
}

export function incrementEventCounter(characterId: string): number {
    const next = getEventCounter(characterId) + 1;
    if (typeof window !== "undefined") {
        kvSet(EVENT_COUNTER_PREFIX + characterId, String(next));
    }
    return next;
}

export function resetEventCounter(characterId: string): void {
    if (typeof window === "undefined") return;
    kvSet(EVENT_COUNTER_PREFIX + characterId, "0");
}

export function getLastSummarizedTimestamp(characterId: string): string | null {
    if (typeof window === "undefined") return null;
    return kvGet(LAST_SUMMARY_TS_PREFIX + characterId) || null;
}

export function setLastSummarizedTimestamp(characterId: string, ts: string): void {
    if (typeof window === "undefined") return;
    kvSet(LAST_SUMMARY_TS_PREFIX + characterId, ts);
}

/** 上次自动总结的实际执行时间（按天间隔触发用）。 */
export function getLastSummaryRunAt(characterId: string): string | null {
    if (typeof window === "undefined") return null;
    return kvGet(LAST_SUMMARY_RUN_PREFIX + characterId) || null;
}

export function setLastSummaryRunAt(characterId: string, ts: string): void {
    if (typeof window === "undefined") return;
    kvSet(LAST_SUMMARY_RUN_PREFIX + characterId, ts);
}

export function getCoreMemoryCounter(characterId: string): number {
    if (typeof window === "undefined") return 0;
    const val = kvGet(CORE_COUNTER_PREFIX + characterId);
    return val ? parseInt(val, 10) || 0 : 0;
}

export function incrementCoreMemoryCounter(characterId: string): number {
    const next = getCoreMemoryCounter(characterId) + 1;
    if (typeof window !== "undefined") {
        kvSet(CORE_COUNTER_PREFIX + characterId, String(next));
    }
    return next;
}

export function resetCoreMemoryCounter(characterId: string): void {
    if (typeof window === "undefined") return;
    kvSet(CORE_COUNTER_PREFIX + characterId, "0");
}

export function getLastCoreSummarizedTimestamp(characterId: string): string | null {
    if (typeof window === "undefined") return null;
    return kvGet(LAST_CORE_SUMMARY_TS_PREFIX + characterId) || null;
}

export function setLastCoreSummarizedTimestamp(characterId: string, ts: string): void {
    if (typeof window === "undefined") return;
    kvSet(LAST_CORE_SUMMARY_TS_PREFIX + characterId, ts);
}
