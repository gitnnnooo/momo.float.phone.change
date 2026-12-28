// lib/character-bundle.ts
// 角色批量导入导出：一次打包多个角色，可选是否带上角色之间的关系。
// 与单角色 JSON（ai_phone_character）区分，使用独立 schema，旧文件仍按原逻辑导入。

import { createCharacter, loadCharacters, saveCharacters } from "./character-storage";
import {
    CHARACTER_WORLD_USER_NODE_ID,
    CHARACTER_WORLD_USER_NODE_PREFIX,
    createCharacterWorldGroup,
    loadCharacterWorldGroups,
    saveCharacterWorldGroups,
} from "./character-world-storage";
import { downloadFile } from "./download-utils";
import type { Character } from "./character-types";

export const CHARACTER_BUNDLE_SCHEMA = "ai_phone_character_bundle";
export const CHARACTER_BUNDLE_VERSION = "1.0";

export type BundleCharacter = {
    /** 包内引用键，关系用它指向角色 */
    key: string;
    name: string;
    persona: string;
    avatar: string | null;
    personality?: string;
    tags?: string[];
    wechatID?: string;
    timeZone?: string;
    location?: string;
    language?: string;
    polaroidStyle?: number;
    polaroidSize?: "random" | "small" | "medium" | "large";
    polaroidImageX?: number;
    polaroidImageY?: number;
    polaroidImageZoom?: number;
    /** 导出时角色所在世界，仅作说明，导入时以用户选择的世界为准 */
    worldName?: string;
};

export type BundleRelation = {
    fromKey: string;
    toKey: string;
    label: string;
};

export type CharacterBundle = {
    schema: string;
    schema_version: string;
    exportedAt: string;
    characters: BundleCharacter[];
    relations: BundleRelation[];
};

export type BundleImportOptions = {
    includeRelations: boolean;
    /** 目标世界 id，或固定值 "__new__" 表示新建世界 */
    targetGroupId: string;
    newWorldName?: string;
};

export type BundleImportResult = {
    created: number;
    relations: number;
    groupId: string;
    groupName: string;
    error?: string;
};

function isValidAvatar(value: string | null | undefined): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed === "none") return null;
    if (trimmed.startsWith("data:") || trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
    return null;
}

function isUserNodeId(id: string): boolean {
    return id === CHARACTER_WORLD_USER_NODE_ID || id.startsWith(CHARACTER_WORLD_USER_NODE_PREFIX);
}

function toBundleCharacter(character: Character, key: string, worldName: string): BundleCharacter {
    return {
        key,
        name: character.name,
        persona: character.persona ?? "",
        avatar: character.avatar ?? null,
        personality: character.personality || undefined,
        tags: character.tags ?? [],
        wechatID: character.wechatID || undefined,
        timeZone: character.timeZone || undefined,
        location: character.location || undefined,
        language: character.language || undefined,
        polaroidStyle: character.polaroidStyle,
        polaroidSize: character.polaroidSize,
        polaroidImageX: character.polaroidImageX,
        polaroidImageY: character.polaroidImageY,
        polaroidImageZoom: character.polaroidImageZoom,
        worldName,
    };
}

/** 统计某个范围（null = 全部）里可导出的关系数量，用于导出前提示。 */
export function countBundleRelations(groupId: string | null): number {
    const groups = loadCharacterWorldGroups().filter(group => !groupId || group.id === groupId);
    let count = 0;
    for (const group of groups) {
        const memberSet = new Set(group.memberIds);
        count += group.relations.filter(relation =>
            !isUserNodeId(relation.fromCharacterId)
            && !isUserNodeId(relation.toCharacterId)
            && memberSet.has(relation.fromCharacterId)
            && memberSet.has(relation.toCharacterId)).length;
    }
    return count;
}

/** 打包角色；groupId 为 null 时导出全部世界的角色。 */
export function buildCharacterBundle(options: {
    groupId: string | null;
    includeRelations: boolean;
}): CharacterBundle {
    const characters = loadCharacters();
    const characterById = new Map(characters.map(character => [character.id, character]));
    const groups = loadCharacterWorldGroups();

    const scopedGroups = options.groupId
        ? groups.filter(group => group.id === options.groupId)
        : groups;

    const exportedCharacters: BundleCharacter[] = [];
    const keyById = new Map<string, string>();
    const seen = new Set<string>();
    let index = 0;

    for (const group of scopedGroups) {
        for (const memberId of group.memberIds) {
            if (seen.has(memberId)) continue;
            const character = characterById.get(memberId);
            if (!character) continue;
            seen.add(memberId);
            index += 1;
            const key = `c${index}`;
            keyById.set(memberId, key);
            exportedCharacters.push(toBundleCharacter(character, key, group.name));
        }
    }

    const relations: BundleRelation[] = [];
    if (options.includeRelations) {
        for (const group of scopedGroups) {
            for (const relation of group.relations) {
                if (isUserNodeId(relation.fromCharacterId) || isUserNodeId(relation.toCharacterId)) continue;
                const fromKey = keyById.get(relation.fromCharacterId);
                const toKey = keyById.get(relation.toCharacterId);
                if (!fromKey || !toKey || fromKey === toKey) continue;
                const duplicated = relations.some(item =>
                    item.fromKey === fromKey && item.toKey === toKey && item.label === relation.label);
                if (duplicated) continue;
                relations.push({ fromKey, toKey, label: relation.label });
            }
        }
    }

    return {
        schema: CHARACTER_BUNDLE_SCHEMA,
        schema_version: CHARACTER_BUNDLE_VERSION,
        exportedAt: new Date().toISOString(),
        characters: exportedCharacters,
        relations,
    };
}

function sanitizeFilename(name: string): string {
    return (name || "角色").replace(/[/\\:*?"<>|]/g, "_").slice(0, 60);
}

export async function downloadCharacterBundle(bundle: CharacterBundle, scopeName: string): Promise<void> {
    const payload = JSON.stringify(bundle, null, 2);
    const blob = new Blob([payload], { type: "application/json" });
    const date = new Date();
    const stamp = `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;
    await downloadFile(blob, `${sanitizeFilename(scopeName)}-角色导出-${stamp}.json`);
}

/** 解析打包文件；不是打包格式时返回 null（交给单角色导入处理）。 */
export function parseCharacterBundle(text: string): CharacterBundle | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    if (record.schema !== CHARACTER_BUNDLE_SCHEMA) return null;
    const list = Array.isArray(record.characters) ? record.characters : [];
    const characters: BundleCharacter[] = [];
    for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Record<string, unknown>;
        const name = typeof entry.name === "string" ? entry.name.trim() : "";
        const key = typeof entry.key === "string" ? entry.key.trim() : "";
        if (!name || !key) continue;
        characters.push({
            key,
            name,
            persona: typeof entry.persona === "string" ? entry.persona : "",
            avatar: isValidAvatar(typeof entry.avatar === "string" ? entry.avatar : null),
            personality: typeof entry.personality === "string" ? entry.personality : undefined,
            tags: Array.isArray(entry.tags) ? entry.tags.map(String) : [],
            wechatID: typeof entry.wechatID === "string" ? entry.wechatID : undefined,
            timeZone: typeof entry.timeZone === "string" ? entry.timeZone : undefined,
            location: typeof entry.location === "string" && entry.location.trim() ? entry.location.trim().slice(0, 60) : undefined,
            language: typeof entry.language === "string" && entry.language.trim() ? entry.language.trim() : undefined,
            polaroidStyle: typeof entry.polaroidStyle === "number" ? entry.polaroidStyle : undefined,
            polaroidSize: entry.polaroidSize === "small" || entry.polaroidSize === "medium" || entry.polaroidSize === "large"
                ? entry.polaroidSize
                : "random",
            polaroidImageX: typeof entry.polaroidImageX === "number" ? entry.polaroidImageX : undefined,
            polaroidImageY: typeof entry.polaroidImageY === "number" ? entry.polaroidImageY : undefined,
            polaroidImageZoom: typeof entry.polaroidImageZoom === "number" ? entry.polaroidImageZoom : undefined,
            worldName: typeof entry.worldName === "string" ? entry.worldName : undefined,
        });
    }
    if (characters.length === 0) return null;

    const relations: BundleRelation[] = [];
    const rawRelations = Array.isArray(record.relations) ? record.relations : [];
    for (const item of rawRelations) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Record<string, unknown>;
        const fromKey = typeof entry.fromKey === "string" ? entry.fromKey.trim() : "";
        const toKey = typeof entry.toKey === "string" ? entry.toKey.trim() : "";
        const label = typeof entry.label === "string" ? entry.label.trim() : "";
        if (!fromKey || !toKey || !label || fromKey === toKey) continue;
        relations.push({ fromKey, toKey, label });
    }

    return {
        schema: CHARACTER_BUNDLE_SCHEMA,
        schema_version: typeof record.schema_version === "string" ? record.schema_version : CHARACTER_BUNDLE_VERSION,
        exportedAt: typeof record.exportedAt === "string" ? record.exportedAt : new Date().toISOString(),
        characters,
        relations,
    };
}

/** 把打包文件写入本地：新建角色 → 放进目标世界 → 可选恢复关系。 */
export function importCharacterBundle(bundle: CharacterBundle, options: BundleImportOptions): BundleImportResult {
    const keyToId = new Map<string, string>();
    const created: Character[] = [];
    for (const item of bundle.characters) {
        const character = createCharacter({
            name: item.name,
            persona: item.persona,
            avatar: item.avatar,
            personality: item.personality,
            tags: item.tags ?? [],
            wechatID: item.wechatID,
            timeZone: item.timeZone,
            location: item.location,
            language: item.language,
            polaroidStyle: item.polaroidStyle,
            polaroidSize: item.polaroidSize,
            polaroidImageX: item.polaroidImageX,
            polaroidImageY: item.polaroidImageY,
            polaroidImageZoom: item.polaroidImageZoom,
        });
        created.push(character);
        keyToId.set(item.key, character.id);
    }
    if (created.length === 0) {
        return { created: 0, relations: 0, groupId: options.targetGroupId, groupName: "", error: "没有可导入的角色" };
    }
    // 先落盘角色，后续世界分组 normalize 才能识别到它们。
    saveCharacters([...loadCharacters(), ...created]);

    let groupId = options.targetGroupId;
    if (groupId === "__new__") {
        const group = createCharacterWorldGroup(options.newWorldName?.trim() || "导入的世界");
        groupId = group.id;
    }

    const groups = loadCharacterWorldGroups();
    const target = groups.find(group => group.id === groupId);
    if (!target) {
        return { created: created.length, relations: 0, groupId, groupName: "", error: "目标世界不存在" };
    }

    const now = new Date().toISOString();
    const createdIds = created.map(character => character.id);
    const createdIdSet = new Set(createdIds);
    const addedRelations: { id: string; fromCharacterId: string; toCharacterId: string; label: string }[] = [];
    if (options.includeRelations) {
        for (const relation of bundle.relations) {
            const fromCharacterId = keyToId.get(relation.fromKey);
            const toCharacterId = keyToId.get(relation.toKey);
            if (!fromCharacterId || !toCharacterId || fromCharacterId === toCharacterId) continue;
            const duplicated = [...target.relations, ...addedRelations].some(item =>
                item.fromCharacterId === fromCharacterId
                && item.toCharacterId === toCharacterId
                && item.label === relation.label);
            if (duplicated) continue;
            addedRelations.push({
                id: `relation_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                fromCharacterId,
                toCharacterId,
                label: relation.label,
            });
        }
    }

    // 新角色刚保存、还没归属时，读取分组会把它们自动塞进默认世界；
    // 这里统一从其它世界摘掉，只留在目标世界里。
    saveCharacterWorldGroups(groups.map(group => {
        const memberIds = group.memberIds.filter(id => !createdIdSet.has(id));
        if (group.id === groupId) {
            return {
                ...group,
                memberIds: [...memberIds, ...createdIds],
                relations: addedRelations.length > 0 ? [...group.relations, ...addedRelations] : group.relations,
                updatedAt: now,
            };
        }
        if (memberIds.length === group.memberIds.length) return group;
        return {
            ...group,
            memberIds,
            relations: group.relations.filter(relation =>
                !createdIdSet.has(relation.fromCharacterId) && !createdIdSet.has(relation.toCharacterId)),
            updatedAt: now,
        };
    }));

    return {
        created: created.length,
        relations: addedRelations.length,
        groupId,
        groupName: target.name,
    };
}
