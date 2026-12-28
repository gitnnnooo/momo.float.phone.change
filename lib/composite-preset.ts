// lib/composite-preset.ts
// 缝合预设：D 由 A/B/C 等源预设的指定条目拼成，条目内容与生成参数实时同步来源。
// D 本身不存储可编辑的副本，每次读取时按定义重新解析。

import type { CompositePresetSegment, PresetConfig, Prompt, PromptOrderEntry } from "./settings-types";

export type CompositeSegment = CompositePresetSegment;

/** 是否为缝合预设 */
export function isCompositePreset(preset: PresetConfig | null | undefined): boolean {
    return Boolean(preset?.composedFrom && preset.composedFrom.segments.length > 0);
}

/** 派生字段：解析时这些字段保留 D 自身的值，其余生成参数取自参数来源预设 */
const OWN_FIELDS = [
    "id",
    "name",
    "description",
    "createdAt",
    "updatedAt",
    "builtIn",
    "builtInVersion",
    "prompts",
    "prompt_order",
    "promptGroups",
    "promptGroupMap",
    "promptChoiceGroups",
    "composedFrom",
] as const;

function clonePrompt(prompt: Prompt): Prompt {
    return JSON.parse(JSON.stringify(prompt)) as Prompt;
}

function resolveOne(preset: PresetConfig, byId: Map<string, PresetConfig>, seen: Set<string>): PresetConfig {
    const definition = preset.composedFrom;
    if (!definition || definition.segments.length === 0) return preset;
    // 循环引用保护：遇到环直接保留当前数据
    if (seen.has(preset.id)) return preset;
    const nextSeen = new Set(seen).add(preset.id);

    const prompts: Prompt[] = [];
    const promptOrder: PromptOrderEntry[] = [];
    const usedIdentifiers = new Set<string>();

    for (const segment of definition.segments) {
        const rawSource = byId.get(segment.presetId);
        if (!rawSource) continue; // 源预设已被删除
        const source = isCompositePreset(rawSource) ? resolveOne(rawSource, byId, nextSeen) : rawSource;
        for (const identifier of segment.identifiers) {
            if (usedIdentifiers.has(identifier)) continue; // 跨源重名只保留第一个
            const prompt = source.prompts.find((item) => item.identifier === identifier);
            if (!prompt) continue; // 源条目已被删除
            usedIdentifiers.add(identifier);
            prompts.push(clonePrompt(prompt));
            promptOrder.push({
                identifier,
                enabled: segment.disabledIdentifiers?.includes(identifier)
                    ? false
                    : (source.prompt_order?.find((entry) => entry.identifier === identifier)?.enabled ?? prompt.enabled),
            });
        }
    }

    // 保留在缝合预设里手动拖出的顺序：已保存的 prompt_order 优先，新出现的条目按段顺序追加
    if (preset.prompt_order?.length) {
        const savedOrder = new Map<string, number>();
        preset.prompt_order.forEach((entry, index) => {
            if (!savedOrder.has(entry.identifier)) savedOrder.set(entry.identifier, index);
        });
        const ordered = prompts.map((prompt, index) => ({ prompt, entry: promptOrder[index], index }));
        ordered.sort((a, b) => {
            const ai = savedOrder.get(a.prompt.identifier);
            const bi = savedOrder.get(b.prompt.identifier);
            if (ai !== undefined && bi !== undefined) return ai - bi;
            if (ai !== undefined) return -1;
            if (bi !== undefined) return 1;
            return a.index - b.index;
        });
        prompts.length = 0;
        promptOrder.length = 0;
        ordered.forEach(({ prompt, entry }) => {
            prompts.push(prompt);
            promptOrder.push(entry);
        });
    }

    // 生成参数跟随指定源预设（找不到时退回第一个源预设）
    const parameterSourceRaw = byId.get(definition.parameterPresetId)
        ?? byId.get(definition.segments[0]?.presetId ?? "");
    let params: Partial<PresetConfig> = {};
    if (parameterSourceRaw) {
        const parameterSource = isCompositePreset(parameterSourceRaw)
            ? resolveOne(parameterSourceRaw, byId, nextSeen)
            : parameterSourceRaw;
        const copy = JSON.parse(JSON.stringify(parameterSource)) as Record<string, unknown>;
        for (const key of OWN_FIELDS) delete copy[key];
        params = copy as Partial<PresetConfig>;
    }

    return { ...preset, ...params, prompts, prompt_order: promptOrder };
}

/** 批量解析：把所有缝合预设展开成普通预设数据 */
export function resolveCompositePresets(presets: PresetConfig[]): PresetConfig[] {
    if (!presets.some(isCompositePreset)) return presets;
    const byId = new Map(presets.map((preset) => [preset.id, preset]));
    return presets.map((preset) => (isCompositePreset(preset) ? resolveOne(preset, byId, new Set()) : preset));
}
