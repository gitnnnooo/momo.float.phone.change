// lib/world-presence.ts
// 角色当前活动层：把日程转成「此刻在哪、在做什么」的公开投影。
// 只包含地点与活动，不包含和谁在一起，避免把私聊内容带进别人的上下文。

import { getCurrentCalendarScheduleForPrompt } from "./calendar-storage";
import { loadCharacters } from "./character-storage";
import { loadWorldMap } from "./world-map-storage";
import type { WorldMapPlace, WorldMapState } from "./world-map-types";

export type WorldPresence = {
    characterId: string;
    characterName: string;
    /** 原始日程内容 */
    activity: string;
    districtId: string;
    placeId?: string;
    placeName?: string;
    /** 没匹配到具体地点时，落在哪个锚点 */
    anchorKind?: "home" | "school" | "other";
    updatedAt: string;
};

function matchPlace(map: WorldMapState, activity: string): WorldMapPlace | null {
    let best: WorldMapPlace | null = null;
    for (const place of map.places) {
        if (!place.name) continue;
        if (!activity.includes(place.name)) continue;
        if (!best || place.name.length > best.name.length) best = place;
    }
    return best;
}

function resolveAnchor(activity: string): "home" | "school" | "other" {
    if (/(上课|教室|实验|自习|讲座|考试|图书馆|下课)/.test(activity)) return "school";
    if (/(睡觉|起床|在家|宿舍|洗澡|做饭|午休)/.test(activity)) return "home";
    return "other";
}

/** 解析一个角色此刻的活动；没有日程时返回 null。 */
export function resolveCharacterPresence(
    characterId: string,
    groupId: string,
    now = new Date(),
): WorldPresence | null {
    const activity = (getCurrentCalendarScheduleForPrompt("character", characterId, now) ?? "").trim();
    if (!activity || activity === "无") return null;
    const map = loadWorldMap(groupId);
    const characterName = loadCharacters().find(item => item.id === characterId)?.name ?? "角色";
    const place = matchPlace(map, activity);
    return {
        characterId,
        characterName,
        activity,
        districtId: place?.districtId ?? "campus",
        placeId: place?.id,
        placeName: place?.name,
        anchorKind: place ? undefined : resolveAnchor(activity),
        updatedAt: now.toISOString(),
    };
}

export function resolveCharacterPresences(
    characterIds: string[],
    groupId: string,
    now = new Date(),
): WorldPresence[] {
    const result: WorldPresence[] = [];
    for (const characterId of characterIds) {
        const presence = resolveCharacterPresence(characterId, groupId, now);
        if (presence) result.push(presence);
    }
    return result;
}
