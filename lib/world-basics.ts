// lib/world-basics.ts
// 功能圈的一键基础设施：类别与数量由模板固定，商业类交给模型起名，
// 交通、药店、ATM 等必需设施保留通用名；模型不可用时全部回退通用名。

import { simpleLLMCall } from "./api-helpers";
import { parseJsonWithRepair } from "./checkphone-json-repair";
import { loadCharacterWorldGroups } from "./character-world-storage";
import { loadApiConfigs, loadBindingConfig, resolveBinding } from "./settings-storage";
import type { ApiConfig } from "./settings-types";
import { normalizePlaceName, type WorldMapDistrictKind } from "./world-map-types";
import type { WorldDirectoryCategoryId } from "./world-state-types";

export type BasicFacilitySlot = {
    key: string;
    label: string;
    category: WorldDirectoryCategoryId;
    /** 期望的步行分钟数，用于挑选街道位置 */
    minutes: number;
    /** 是否交给模型按世界观起名；为 false 时直接用通用名 */
    aiName?: boolean;
    hint?: string;
};

export type BasicFacilityDetail = {
    area?: string;
    address?: string;
    hours?: string;
    price?: string;
    note?: string;
};

export type BasicFacilityDraft = {
    name: string;
    category: WorldDirectoryCategoryId;
    minutes: number;
    detail?: BasicFacilityDetail;
};

/** 每个圈子类型的最低配设施清单。 */
const KITS: Record<WorldMapDistrictKind, BasicFacilitySlot[]> = {
    campus: [
        { key: "canteen", label: "食堂", category: "dining", minutes: 5, aiName: true, hint: "学生食堂或小餐馆" },
        { key: "market", label: "超市", category: "shops", minutes: 5, aiName: true, hint: "校园超市或便利店" },
        { key: "print", label: "打印店", category: "services", minutes: 6, aiName: true },
        { key: "parcel", label: "快递驿站", category: "services", minutes: 6 },
        { key: "pharmacy", label: "药店", category: "services", minutes: 9 },
        { key: "metro", label: "地铁站", category: "transit", minutes: 12 },
        { key: "cafe", label: "咖啡馆", category: "dining", minutes: 8, aiName: true },
    ],
    business: [
        { key: "mall", label: "商场", category: "malls", minutes: 9, aiName: true },
        { key: "restaurant", label: "餐馆", category: "dining", minutes: 6, aiName: true },
        { key: "store", label: "便利店", category: "shops", minutes: 5, aiName: true },
        { key: "metro", label: "地铁站", category: "transit", minutes: 10 },
        { key: "atm", label: "ATM", category: "services", minutes: 7 },
        { key: "cinema", label: "影院", category: "venues", minutes: 10, aiName: true },
    ],
    sports: [
        { key: "gym", label: "体育馆", category: "venues", minutes: 8 },
        { key: "store", label: "便利店", category: "shops", minutes: 5, aiName: true },
        { key: "restaurant", label: "餐馆", category: "dining", minutes: 8, aiName: true },
        { key: "bus", label: "公交站", category: "transit", minutes: 10 },
        { key: "pharmacy", label: "药店", category: "services", minutes: 9 },
    ],
    station: [
        { key: "store", label: "候车便利店", category: "shops", minutes: 2, aiName: true },
        { key: "locker", label: "行李寄存", category: "services", minutes: 3 },
        { key: "fastfood", label: "快餐", category: "dining", minutes: 4, aiName: true },
        { key: "metro", label: "地铁站", category: "transit", minutes: 6 },
        { key: "pharmacy", label: "药店", category: "services", minutes: 8 },
        { key: "atm", label: "ATM", category: "services", minutes: 6 },
    ],
    airport: [
        { key: "store", label: "便利店", category: "shops", minutes: 3, aiName: true },
        { key: "fastfood", label: "快餐", category: "dining", minutes: 4, aiName: true },
        { key: "atm", label: "ATM", category: "services", minutes: 5 },
        { key: "shuttle", label: "机场巴士", category: "transit", minutes: 6 },
        { key: "pharmacy", label: "药店", category: "services", minutes: 8 },
    ],
    office: [
        { key: "store", label: "便利店", category: "shops", minutes: 4, aiName: true },
        { key: "cafe", label: "咖啡馆", category: "dining", minutes: 5, aiName: true },
        { key: "lunch", label: "简餐", category: "dining", minutes: 6, aiName: true },
        { key: "bank", label: "银行", category: "services", minutes: 8 },
        { key: "metro", label: "地铁站", category: "transit", minutes: 10 },
        { key: "print", label: "打印店", category: "services", minutes: 5, aiName: true },
    ],
    amusement: [
        { key: "center", label: "游客中心", category: "services", minutes: 3 },
        { key: "store", label: "便利店", category: "shops", minutes: 4, aiName: true },
        { key: "restaurant", label: "餐馆", category: "dining", minutes: 6, aiName: true },
        { key: "bus", label: "公交站", category: "transit", minutes: 10 },
        { key: "atm", label: "ATM", category: "services", minutes: 5 },
        { key: "pharmacy", label: "药店", category: "services", minutes: 12 },
    ],
    scenic: [
        { key: "center", label: "游客中心", category: "services", minutes: 3 },
        { key: "store", label: "便利店", category: "shops", minutes: 5, aiName: true },
        { key: "restaurant", label: "餐馆", category: "dining", minutes: 7, aiName: true },
        { key: "bus", label: "公交站", category: "transit", minutes: 12 },
        { key: "pharmacy", label: "药店", category: "services", minutes: 12 },
    ],
    nightlife: [
        { key: "snack1", label: "小吃摊", category: "dining", minutes: 4, aiName: true },
        { key: "snack2", label: "烧烤摊", category: "dining", minutes: 5, aiName: true },
        { key: "store", label: "便利店", category: "shops", minutes: 3, aiName: true },
        { key: "atm", label: "ATM", category: "services", minutes: 6 },
        { key: "bus", label: "公交站", category: "transit", minutes: 10 },
    ],
    hospital: [
        { key: "clinic", label: "门诊大厅", category: "services", minutes: 1 },
        { key: "pharmacy", label: "24 小时药房", category: "services", minutes: 2 },
        { key: "canteen", label: "陪护餐厅", category: "dining", minutes: 4, aiName: true },
        { key: "store", label: "便利店", category: "shops", minutes: 3, aiName: true },
        { key: "bus", label: "公交站", category: "transit", minutes: 10 },
    ],
    other: [
        { key: "restaurant", label: "餐馆", category: "dining", minutes: 5, aiName: true },
        { key: "market", label: "超市", category: "shops", minutes: 5, aiName: true },
        { key: "pharmacy", label: "药店", category: "services", minutes: 8 },
        { key: "bus", label: "公交站", category: "transit", minutes: 10 },
        { key: "atm", label: "ATM", category: "services", minutes: 6 },
    ],
};

const BAD_NAME_PATTERN = /[\n\r。！？!?；;，,、]/;

export function basicKitFor(kind: WorldMapDistrictKind): BasicFacilitySlot[] {
    return KITS[kind] ?? KITS.other;
}

export function basicKitSize(kind: WorldMapDistrictKind): number {
    return basicKitFor(kind).length;
}

function resolveApiConfig(): ApiConfig | null {
    const configs = loadApiConfigs();
    if (configs.length === 0) return null;
    const bindingConfig = loadBindingConfig();
    const binding = resolveBinding(bindingConfig);
    // 世界动态专用 API 优先，没配就回退到全局文本 API
    return configs.find(config => config.id === (bindingConfig.worldStateApiConfigId || binding.apiConfigId)) ?? configs[0] ?? null;
}

function isUsableName(name: string): boolean {
    const trimmed = name.trim();
    return trimmed.length >= 2 && trimmed.length <= 14 && !BAD_NAME_PATTERN.test(trimmed);
}

function pickText(record: Record<string, unknown>, field: string, max: number): string | undefined {
    const value = typeof record[field] === "string" ? (record[field] as string).trim() : "";
    return value ? value.slice(0, max) : undefined;
}

/** 让模型给商业类设施起名并补资料；失败返回空表，由通用名兜底。 */
async function requestFacilityNames(
    apiConfig: ApiConfig,
    input: {
        worldName: string;
        description: string;
        city: string;
        districtName: string;
        slots: BasicFacilitySlot[];
        existing: string[];
    },
): Promise<Map<string, { name: string; detail?: BasicFacilityDetail }>> {
    const result = new Map<string, { name: string; detail?: BasicFacilityDetail }>();
    const prompt = [
        "你在为虚拟手机应用「世界动态」的城市地图配置基础设施。",
        `世界：${input.worldName}`,
        input.description ? `世界设定：${input.description}` : "世界设定：现代都市日常",
        input.city ? `城市：${input.city}` : "城市：未指定（按世界观合理设定）",
        `所在圈子：${input.districtName}`,
        input.existing.length > 0 ? `已有地点（不要重名）：${input.existing.join("、")}` : "已有地点：暂无",
        "",
        "请为下面每个设施起一个具体的名字，并补全资料：",
        ...input.slots.map(slot => `- key: ${slot.key}｜类别：${slot.category}｜期望：${slot.hint ?? slot.label}`),
        "",
        "要求：",
        "1. name 2–12 字，像真实存在的店或场所，不要抽象词、不要编号、不要出现现实品牌。",
        "2. 同一个圈子内不能重名，也不要和已有地点重名。",
        "3. area（片区）、address（位置）、hours（营业时间）、price（人均，不收费写「免费」）、note（一句话特色）尽量简短。",
        "4. 只输出 JSON，不要任何解释：",
        '{"items":[{"key":"canteen","name":"二食堂小炒","area":"东门","address":"学院路 12 号","hours":"10:30-20:00","price":"人均 12 元","note":"分量很足的家常菜"}]}',
    ].filter(Boolean).join("\n");

    const response = await simpleLLMCall(apiConfig, [{ role: "user", content: prompt }], {
        temperature: 0.9,
        max_tokens: 1200,
        label: "配置基础设施",
    });
    if (!response.content) return result;

    const parsed = parseJsonWithRepair(response.content, {
        textFieldKeys: ["key", "name", "area", "address", "hours", "price", "note"],
    });
    const raw = parsed.parsed;
    const list = Array.isArray(raw)
        ? raw
        : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).items)
            ? (raw as Record<string, unknown>).items as unknown[]
            : [];

    const allowedKeys = new Set(input.slots.map(slot => slot.key));
    for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const record = item as Record<string, unknown>;
        const key = typeof record.key === "string" ? record.key.trim() : "";
        const name = typeof record.name === "string" ? record.name.trim() : "";
        if (!allowedKeys.has(key) || result.has(key) || !isUsableName(name)) continue;
        result.set(key, {
            name,
            detail: {
                area: pickText(record, "area", 20),
                address: pickText(record, "address", 40),
                hours: pickText(record, "hours", 30),
                price: pickText(record, "price", 20),
                note: pickText(record, "note", 60),
            },
        });
    }
    return result;
}

/**
 * 生成某个圈子的最低配设施清单。
 * 模型只负责商业类名称与资料；任何失败都会回退到模板通用名。
 */
export async function generateBasicFacilities(
    groupId: string,
    input: {
        kind: WorldMapDistrictKind;
        districtName: string;
        existingNames?: string[];
    },
): Promise<BasicFacilityDraft[]> {
    const slots = basicKitFor(input.kind);
    const aiSlots = slots.filter(slot => slot.aiName);
    const group = loadCharacterWorldGroups().find(item => item.id === groupId);
    const existing: string[] = [];
    for (const raw of input.existingNames ?? []) {
        const name = raw.trim();
        if (name && !existing.includes(name)) existing.push(name);
    }

    const aiNames = new Map<string, { name: string; detail?: BasicFacilityDetail }>();
    const apiConfig = resolveApiConfig();
    if (apiConfig && aiSlots.length > 0) {
        try {
            const picked = await requestFacilityNames(apiConfig, {
                worldName: group?.name || "当前世界",
                description: group?.description ?? "",
                city: group?.city?.trim() || "",
                districtName: input.districtName,
                slots: aiSlots,
                existing: existing.slice(0, 12),
            });
            picked.forEach((value, key) => aiNames.set(key, value));
        } catch {
            // 模型异常时静默回退通用名
        }
    }

    const seen = new Set(existing.map(normalizePlaceName));
    const drafts: BasicFacilityDraft[] = [];
    for (const slot of slots) {
        const picked = aiNames.get(slot.key);
        let name = picked?.name.trim() || slot.label;
        if (!isUsableName(name)) name = slot.label;
        let key = normalizePlaceName(name);
        if (seen.has(key)) {
            // AI 名字撞车时退回通用名；通用名也撞车就跳过这一项。
            const fallbackKey = normalizePlaceName(slot.label);
            if (name !== slot.label && !seen.has(fallbackKey)) {
                name = slot.label;
                key = fallbackKey;
            } else {
                continue;
            }
        }
        seen.add(key);
        drafts.push({
            name,
            category: slot.category,
            minutes: slot.minutes,
            detail: picked?.detail,
        });
    }
    return drafts;
}
