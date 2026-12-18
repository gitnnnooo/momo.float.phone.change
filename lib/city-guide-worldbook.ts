// lib/city-guide-worldbook.ts
// 城市指南 → 系统世界书：
// 把指南里已生成的店铺、路线攻略、城市事件整理成一本「{世界名}城市指南世界书」，
// 写进设置里的世界书列表，由系统世界书的绑定与关键词触发决定什么时候注入。

import { loadCharacterWorldGroups } from "./character-world-storage";
import { loadWorldBooks, saveWorldBooks } from "./settings-storage";
import type { WorldBookConfig, WorldBookEntry } from "./settings-types";
import {
    getCityGuideEventKindLabel,
    getCityGuidePlanKindLabel,
    loadAllCityGuideSpots,
    loadCityGuideEvents,
    loadCityGuidePlanDetail,
    loadCityGuidePlans,
    type CityGuideSpot,
} from "./city-guide-storage";

export type CityGuideWorldbookEntryType = "spot" | "plan" | "event";

const TYPE_LABELS: Record<CityGuideWorldbookEntryType, string> = {
    event: "活动",
    plan: "攻略",
    spot: "店铺",
};

/** 世界书 id 前缀：一个世界一本。 */
export function cityGuideWorldbookId(groupId: string): string {
    return `cityguide_${groupId}`;
}

type DraftEntry = {
    uid: string;
    type: CityGuideWorldbookEntryType;
    title: string;
    /** 触发关键词，逗号拼接后写进系统世界书的 key */
    keywords: string[];
    content: string;
    insertionOrder: number;
};

/** 生成时写下的快照：用来判断用户是否手动改过这一条。 */
type EntrySnapshot = { key: string; content: string };

function clip(text: string, max: number): string {
    const chars = Array.from(text.trim());
    return chars.length <= max ? chars.join("") : `${chars.slice(0, max).join("")}…`;
}

function buildSpotEntry(spot: CityGuideSpot): DraftEntry {
    const tags = [
        ...spot.tags.mood,
        ...spot.tags.relation,
        spot.tags.people,
        spot.tags.indoor,
    ].filter(Boolean).slice(0, 4);
    const content = [
        spot.areaLabel,
        spot.priceLabel,
        spot.rating > 0 ? `${spot.rating} 分` : "",
        tags.length > 0 ? `适合${tags.join("/")}` : "",
        spot.reason,
    ].filter(Boolean).join("｜");
    return {
        uid: `cg_spot_${spot.id}`,
        type: "spot",
        title: spot.name,
        keywords: [spot.name, spot.areaLabel, ...tags].filter(Boolean),
        content: clip(content, 120),
        insertionOrder: 0,
    };
}

function buildDraftEntries(city: string): DraftEntry[] {
    const entries: DraftEntry[] = [];

    // 店铺：所有情境榜下的地点
    for (const spot of loadAllCityGuideSpots(city)) {
        entries.push(buildSpotEntry(spot));
    }

    // 路线攻略：带上逐环节的时间、地点、玩法与提醒，角色才知道怎么安排
    for (const plan of loadCityGuidePlans(city) ?? []) {
        const detail = loadCityGuidePlanDetail(city, plan.id);
        const stops = detail?.stops ?? [];
        const stopText = stops.map(stop => {
            const head = `${stop.timeLabel ? `${stop.timeLabel} ` : ""}${stop.place || stop.title}${stop.place && stop.title ? `（${stop.title}）` : ""}`;
            const body = [
                stop.description,
                stop.tip ? `提醒：${stop.tip}` : "",
                stop.costLabel,
            ].filter(Boolean).join("，");
            return body ? `${head}：${body}` : head;
        }).join("；");
        const giftText = (detail?.giftTiers ?? [])
            .map(tier => `${tier.budgetLabel}：${tier.items.map(item => `${item.name}（${item.priceLabel}，${item.where}）`).join("、")}`)
            .join("；");
        const content = [
            [plan.durationLabel, plan.budgetLabel].filter(Boolean).join("，"),
            detail?.intro || plan.summary,
            stopText ? `环节：${stopText}` : "",
            giftText ? `礼物：${giftText}` : "",
            detail?.tips?.length ? `贴士：${detail.tips.join("；")}` : "",
            detail?.alternatives?.length
                ? `备选：${detail.alternatives.map(item => `${item.title}（${item.description}）`).join("；")}`
                : "",
        ].filter(Boolean).join("｜");
        entries.push({
            uid: `cg_plan_${plan.id}`,
            type: "plan",
            title: plan.title,
            keywords: [
                plan.title,
                getCityGuidePlanKindLabel(plan.kind),
                ...plan.tags,
                ...stops.map(stop => stop.place).filter(Boolean),
            ].filter(Boolean),
            content: clip(content, 900),
            insertionOrder: 0,
        });
    }

    // 城市事件：过期自动失效
    const board = loadCityGuideEvents(city);
    if (board && Date.parse(board.expiresAt) > Date.now()) {
        for (const event of board.events) {
            entries.push({
                uid: `cg_event_${event.id}`,
                type: "event",
                title: event.title,
                keywords: [event.title, event.place, getCityGuideEventKindLabel(event.kind), ...event.tags]
                    .filter(Boolean),
                content: clip([
                    event.dateLabel,
                    event.timeLabel,
                    event.place,
                    event.priceLabel,
                    event.reason,
                ].filter(Boolean).join("｜"), 120),
                insertionOrder: 0,
            });
        }
    }

    return entries.map((entry, index) => ({ ...entry, insertionOrder: index }));
}

function toEntry(draft: DraftEntry, previous: WorldBookEntry | undefined): WorldBookEntry {
    // 固定过或手改过的条目：原样保留，刷新只更新它在新数据里的顺序
    if (previous?.cgPinned) {
        return { ...previous, insertion_order: draft.insertionOrder };
    }
    const key = draft.keywords.join(",");
    const snapshotForNew: EntrySnapshot = { key, content: draft.content };
    const edited = Boolean(previous?.cgSnapshot)
        && (previous!.key !== previous!.cgSnapshot!.key || previous!.content !== previous!.cgSnapshot!.content);
    return {
        uid: draft.uid,
        key: edited ? previous!.key : key,
        content: edited ? previous!.content : draft.content,
        comment: `城市指南·${TYPE_LABELS[draft.type]}｜${draft.title}`,
        use_regex: false,
        disable: false,
        constant: false,
        position: "after_char",
        insertion_order: draft.insertionOrder,
        // 用户改过的条目保留改动；没改过的下次按新数据刷新
        cgSnapshot: edited ? previous!.cgSnapshot : snapshotForNew,
    };
}

/**
 * 按当前指南数据重建这个世界书：
 * 新条目写入，指南里已经没有的旧条目删除，用户手改过或固定过的条目保留。
 */
export function syncCityGuideWorldbook(groupId: string): WorldBookConfig | null {
    if (!groupId) return null;
    const group = loadCharacterWorldGroups().find(item => item.id === groupId);
    if (!group) return null;
    const city = group.city?.trim() ?? "";
    const books = loadWorldBooks();
    const id = cityGuideWorldbookId(groupId);
    const existing = books.find(book => book.id === id);
    const previousEntries = existing?.entries ?? [];
    const drafts = city ? buildDraftEntries(city) : [];
    const entries = drafts.map(draft => toEntry(
        draft,
        previousEntries.find(entry => entry.uid === draft.uid),
    ));
    // 固定过、但指南里已经没有的条目：照样留着，排在最后
    const pinnedLeftovers = previousEntries
        .filter(entry => entry.cgPinned && !drafts.some(draft => draft.uid === entry.uid))
        .map((entry, index) => ({ ...entry, insertion_order: entries.length + index }));
    const book: WorldBookConfig = {
        id,
        name: `${group.name}城市指南世界书`,
        description: "由城市指南自动生成：店铺、路线攻略与城市事件，按关键词触发。",
        createdAt: existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
        entries: [...entries, ...pinnedLeftovers],
    };
    const next = existing
        ? books.map(item => (item.id === id ? book : item))
        : [...books, book];
    saveWorldBooks(next);
    return book;
}
