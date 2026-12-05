"use client";

import { OPEN_FLOATING_TOOL } from "@/lib/roleplay-discussion";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type CSSProperties } from "react";
import { Check, ChevronDown, FlaskConical, Loader2, RefreshCw, Search, SlidersHorizontal, UserRound, X } from "lucide-react";
import { CHAT_APP_SETTINGS_UPDATED_EVENT, loadChatAppSettings } from "@/lib/chat-storage";
import {
    getFloatingDockState,
    subscribeFloatingDockState,
    collapseFloatingDock,
    setFloatingDockAnchor,
    setActiveFloatingTool,
    clampFloatingDockAnchor,
} from "@/lib/floating-dock-store";
import {
    getCharacterBinding,
    loadApiConfigs,
    loadBindingConfig,
    loadWorldBooks,
    saveBindingConfig,
    saveApiConfigs,
    setCharacterBinding,
    loadImageGenerationSettings,
    saveImageGenerationSettings,
} from "@/lib/settings-storage";
import type { ApiConfig, ApiKeyEntry, BindingConfig, BindingSlot, WorldBookConfig, ImageGenerationSettings } from "@/lib/settings-types";
import { applyImageGenerationBinding, getActiveImageGenerationBindingId, getImageGenerationBindingOptions } from "@/lib/image-generation-binding";
import { fetchImageGenerationModels, fetchNovelAiModels, filterLikelyImageModels, generateImageFromConfiguredApi } from "@/lib/image-generation-service";
import { NOVELAI_COMMON_MODELS } from "@/lib/novelai-image-config";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import { determineBaseUrl, simpleLLMCall } from "@/lib/api-helpers";
import { generateEmbedding, isEmbeddingModelName } from "@/lib/memory-embedding";

type QuickScope = "global" | "character";
type FloatingPosition = { left: number; top: number; side?: "left" | "right" };
type PopoverPosition = { left: number; top: number };
type FloatingDragState = {
    pointerId: number;
    startClientX: number;
    startClientY: number;
    left: number;
    top: number;
    maxLeft: number;
    maxTop: number;
    moved: boolean;
};

const EMPTY_BINDING_CONFIG: BindingConfig = { globalDefaults: {}, characterBindings: [] };

function clampFloatingPosition(value: number, max: number): number {
    return Math.min(Math.max(12, value), max);
}

function itemName<T extends { id: string; name?: string }>(items: T[], id?: string): string {
    if (!id) return "";
    return items.find(item => item.id === id)?.name || "已删除的配置";
}

const MAX_QUICK_SAVED_MODELS = 3;

/** 快捷操作里展示的已保存模型：最多 3 个，当前模型始终包含在内 */
function normalizeQuickSavedModels(activeModel: string, models?: string[]): string[] {
    const list = [...new Set((models || []).map(item => item.trim()).filter(Boolean))];
    const active = (activeModel || "").trim();
    if (active) {
        const index = list.indexOf(active);
        if (index === -1) list.unshift(active);
        else if (index >= MAX_QUICK_SAVED_MODELS) {
            list.splice(index, 1);
            list.unshift(active);
        }
    }
    return list.slice(0, MAX_QUICK_SAVED_MODELS);
}

const MAX_QUICK_API_KEYS = 5;

/** 快捷操作里展示的已保存 Key：最多 5 个，按添加顺序，当前 Key 始终包含在内 */
function normalizeQuickApiKeys(target: { apiKey: string; apiKeys?: ApiKeyEntry[] } | null | undefined): ApiKeyEntry[] {
    if (!target) return [];
    const list = (target.apiKeys || [])
        .map(entry => ({ name: (entry.name || "").trim(), key: (entry.key || "").trim() }))
        .filter(entry => entry.key);
    const unique: ApiKeyEntry[] = [];
    for (const entry of list) {
        if (unique.some(item => item.key === entry.key)) continue;
        unique.push({ name: entry.name || `Key ${unique.length + 1}`, key: entry.key });
    }
    const active = (target.apiKey || "").trim();
    if (active && !unique.some(entry => entry.key === active)) {
        unique.push({ name: "默认", key: active });
    }
    return unique.slice(0, MAX_QUICK_API_KEYS);
}

function getStatusSafeTop(element: HTMLElement): number {
    const raw = window.getComputedStyle(element).getPropertyValue("--safe-area-top");
    const safeAreaTop = Number.parseFloat(raw);
    return Math.max(72, (Number.isFinite(safeAreaTop) ? safeAreaTop : 48) + 18);
}

const QUICK_ACTION_SECTIONS_KEY = "ai_phone_quick_action_sections_v1";
/** 悬浮键自己的贴边坐标：不开「悬浮停靠」时也要记住位置，重启浏览器后回到原位 */
const QUICK_ACTION_POSITION_KEY = "ai_phone_quick_action_position_v1";

function loadQuickActionPosition(): FloatingPosition | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = window.localStorage.getItem(QUICK_ACTION_POSITION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { left?: unknown; top?: unknown; side?: unknown };
        if (typeof parsed?.left === "number" && typeof parsed?.top === "number") {
            return {
                left: parsed.left,
                top: parsed.top,
                side: parsed.side === "left" || parsed.side === "right" ? parsed.side : undefined,
            };
        }
    } catch {
        // 忽略读取失败
    }
    return null;
}

type QuickSectionId = "textApi" | "imageApi" | "worldBook";
type QuickSectionState = Record<QuickSectionId, boolean>;

function loadQuickSectionState(): QuickSectionState {
    const fallback: QuickSectionState = { textApi: false, imageApi: false, worldBook: false };
    if (typeof window === "undefined") return fallback;
    try {
        const raw = window.localStorage.getItem(QUICK_ACTION_SECTIONS_KEY);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw) as Partial<QuickSectionState>;
        return {
            textApi: !!parsed.textApi,
            imageApi: !!parsed.imageApi,
            worldBook: !!parsed.worldBook,
        };
    } catch {
        return fallback;
    }
}

export function QuickActionFloat({ combined = false }: { combined?: boolean } = {}) {
    const [enabled, setEnabled] = useState(false);
    const [open, setOpen] = useState(false);
    const [scope, setScope] = useState<QuickScope>("global");
    const [selectedCharId, setSelectedCharId] = useState("");
    const [config, setConfig] = useState<BindingConfig>(EMPTY_BINDING_CONFIG);
    const [apiConfigs, setApiConfigs] = useState<ApiConfig[]>([]);
    const [worldBooks, setWorldBooks] = useState<WorldBookConfig[]>([]);
    const [characters, setCharacters] = useState<Character[]>([]);
    const [fetchedModels, setFetchedModels] = useState<Record<string, string[]>>({});
    const [modelBusy, setModelBusy] = useState<null | "fetch" | "test">(null);
    const [modelStatus, setModelStatus] = useState<{ success: boolean; message: string } | null>(null);
    const [textModelSearch, setTextModelSearch] = useState("");
    const [imageModelSearch, setImageModelSearch] = useState("");
    const [imageSettings, setImageSettings] = useState<ImageGenerationSettings>(loadImageGenerationSettings);
    const [imageModels, setImageModels] = useState<Record<string, string[]>>({});
    const [imageBusy, setImageBusy] = useState<null | "fetch" | "test">(null);
    const imageBusyRef = useRef(false);
    const [imageStatuses, setImageStatuses] = useState<Record<string, { success: boolean; message: string }>>({});
    const [imagePreview, setImagePreview] = useState<{ key: string; url: string } | null>(null);
    const [floatingPosition, setFloatingPosition] = useState<FloatingPosition | null>(loadQuickActionPosition);
    const [popoverPosition, setPopoverPosition] = useState<PopoverPosition | null>(null);
    const [draggingFloatingButton, setDraggingFloatingButton] = useState(false);
    const [floatingDockEnabled, setFloatingDockEnabled] = useState(false);
    const [promptViewerEnabled, setPromptViewerEnabled] = useState(false);
    /** 自己这一条悬浮键贴的边，与提示词查看器各自独立，互不牵连 */
    const [quickDockSide, setQuickDockSide] = useState<"left" | "right">("right");
    const [sectionOpen, setSectionOpen] = useState<QuickSectionState>(loadQuickSectionState);
    const dockState = useSyncExternalStore(subscribeFloatingDockState, getFloatingDockState, getFloatingDockState);
    const layerRef = useRef<HTMLDivElement | null>(null);
    const floatingButtonRef = useRef<HTMLButtonElement | null>(null);
    const floatingDragRef = useRef<FloatingDragState | null>(null);
    const floatingPositionRef = useRef<FloatingPosition | null>(floatingPosition);
    const suppressFloatingClickRef = useRef(false);

    useLayoutEffect(() => {
        floatingPositionRef.current = floatingPosition;
    }, [floatingPosition]);

    const handleClose = useCallback(() => {
        setOpen(false);
        // 关闭面板后清掉生图测试结果，下次打开不再显示上次的测试图
        setImagePreview(null);
        if (floatingDockEnabled) {
            collapseFloatingDock();
        }
    }, [floatingDockEnabled]);

    /** 记住各区块的折叠/展开状态，关闭面板再打开仍保持一致 */
    const handleSectionToggle = useCallback((id: QuickSectionId, nextOpen: boolean) => {
        setSectionOpen(prev => {
            if (prev[id] === nextOpen) return prev;
            const next = { ...prev, [id]: nextOpen };
            try {
                window.localStorage.setItem(QUICK_ACTION_SECTIONS_KEY, JSON.stringify(next));
            } catch {
                // 忽略存储失败
            }
            return next;
        });
    }, []);

    const reloadData = useCallback(() => {
        const nextCharacters = loadCharacters();
        setConfig(loadBindingConfig());
        setApiConfigs(loadApiConfigs());
        setImageSettings(loadImageGenerationSettings());
        setWorldBooks(loadWorldBooks());
        setCharacters(nextCharacters);
        setSelectedCharId(prev => {
            if (prev && nextCharacters.some(character => character.id === prev)) return prev;
            return nextCharacters[0]?.id || "";
        });
    }, []);

    useEffect(() => {
        const syncEnabled = (event?: Event) => {
            const detail = (event as CustomEvent | undefined)?.detail;
            const settings = loadChatAppSettings();
            const nextEnabled = typeof detail?.quickActionEnabled === "boolean"
                ? detail.quickActionEnabled
                : settings.quickActionEnabled === true;
            setEnabled(nextEnabled);
            setPromptViewerEnabled(typeof detail?.promptViewerEnabled === "boolean" ? detail.promptViewerEnabled : settings.promptViewerEnabled === true);
            setFloatingDockEnabled(typeof detail?.floatingDockEnabled === "boolean" ? detail.floatingDockEnabled : settings.floatingDockEnabled === true);
            if (!nextEnabled) {
                setOpen(false);
                // 关闭快捷操作时一并清掉生图测试结果，避免下次打开还显示旧图
                setImagePreview(null);
            }
        };
        syncEnabled();
        window.addEventListener(CHAT_APP_SETTINGS_UPDATED_EVENT, syncEnabled);
        return () => window.removeEventListener(CHAT_APP_SETTINGS_UPDATED_EVENT, syncEnabled);
    }, []);

    useEffect(() => {
        if (!enabled) return;
        reloadData();
        const handleBindingsUpdated = () => reloadData();
        const handleFocus = () => reloadData();
        window.addEventListener("settings-bindings-updated", handleBindingsUpdated);
        window.addEventListener("settings-image-generation-updated", handleBindingsUpdated);
        window.addEventListener("focus", handleFocus);
        return () => {
            window.removeEventListener("settings-bindings-updated", handleBindingsUpdated);
            window.removeEventListener("settings-image-generation-updated", handleBindingsUpdated);
            window.removeEventListener("focus", handleFocus);
        };
    }, [enabled, reloadData]);

    useEffect(() => {
        if (!open) return;
        const handlePointerDown = (event: PointerEvent) => {
            if (!layerRef.current?.contains(event.target as Node)) {
                handleClose();
            }
        };
        document.addEventListener("pointerdown", handlePointerDown);
        return () => document.removeEventListener("pointerdown", handlePointerDown);
    }, [open, handleClose]);

    useEffect(() => {
        if (!floatingDockEnabled || !dockState.isExpanded || open) return;
        const handleOutside = (e: PointerEvent) => {
            const target = e.target as HTMLElement | null;
            if (!target?.closest(".prompt-viewer-float-button")) {
                collapseFloatingDock();
            }
        };
        const timer = setTimeout(() => {
            document.addEventListener("pointerdown", handleOutside);
        }, 60);
        return () => {
            clearTimeout(timer);
            document.removeEventListener("pointerdown", handleOutside);
        };
    }, [floatingDockEnabled, dockState.isExpanded, open]);

    // 贴边坐标是按像素持久化的，换了视口尺寸要先夹回屏幕内，否则球可能落在屏幕外碰不到
    useLayoutEffect(() => {
        const layer = layerRef.current;
        if (!layer) return;
        const apply = () => {
            const rect = layer.getBoundingClientRect();
            if (!(rect.width > 0 && rect.height > 0)) return;
            if (floatingDockEnabled) {
                // 两个悬浮键都是 15px 宽的贴边条，按长条尺寸重新吸附
                clampFloatingDockAnchor(rect.width, rect.height, { size: 15, edge: 0 });
                return;
            }
            // 未开启停靠：按恢复出来的像素坐标重新贴边、夹回视口
            const pos = floatingPositionRef.current;
            if (!pos) return;
            const barWidth = floatingButtonRef.current?.offsetWidth || 15;
            const barHeight = floatingButtonRef.current?.offsetHeight || 56;
            const left = pos.left + barWidth / 2 < rect.width / 2 ? 0 : Math.max(0, rect.width - barWidth);
            const top = Math.min(Math.max(pos.top, 12), Math.max(12, rect.height - barHeight - 12));
            const side: "left" | "right" = left === 0 ? "left" : "right";
            if (left === pos.left && top === pos.top && side === pos.side) return;
            const next = { left, top, side };
            floatingPositionRef.current = next;
            setFloatingPosition(next);
            try {
                window.localStorage.setItem(QUICK_ACTION_POSITION_KEY, JSON.stringify(next));
            } catch {
                // 忽略存储失败
            }
        };
        apply();
        window.addEventListener("resize", apply);
        return () => window.removeEventListener("resize", apply);
    }, [floatingDockEnabled, enabled]);

    useLayoutEffect(() => {
        const layer = layerRef.current;
        const button = floatingButtonRef.current;
        if (!open || !layer || !button) {
            setPopoverPosition(null);
            return;
        }
        const rect = layer.getBoundingClientRect();
        const buttonRect = button.getBoundingClientRect();
        const posAnchor = (draggingFloatingButton && floatingPosition)
            ? floatingPosition
            : (floatingPosition ?? {
                left: buttonRect.left - rect.left,
                top: buttonRect.top - rect.top,
            });
        const width = Math.min(344, rect.width - 32);
        const statusSafeTop = getStatusSafeTop(layer);
        const estimatedHeight = Math.min(560, Math.max(0, rect.height - statusSafeTop - 12));
        const left = posAnchor.left - width - 8;
        const top = posAnchor.top - estimatedHeight - 8;
        const maxTop = Math.max(statusSafeTop, rect.height - estimatedHeight - 12);
        setPopoverPosition({
            left: Math.min(Math.max(12, left), Math.max(12, rect.width - width - 12)),
            top: Math.min(Math.max(statusSafeTop, top), maxTop),
        });
    }, [open, floatingPosition, draggingFloatingButton]);

    const currentSlot: BindingSlot = useMemo(() => {
        if (scope === "global") return config.globalDefaults || {};
        if (!selectedCharId) return {};
        return getCharacterBinding(config, selectedCharId).defaults;
    }, [config, scope, selectedCharId]);

    const selectedCharacter = useMemo(
        () => characters.find(character => character.id === selectedCharId) || null,
        [characters, selectedCharId]
    );
    const selectedWorldBookIds = currentSlot.worldBookIds || [];
    const selectedWorldBookNames = selectedWorldBookIds.map(id => itemName(worldBooks, id)).filter(Boolean);
    const inheritedApiName = scope === "character" ? itemName(apiConfigs, config.globalDefaults.apiConfigId) : "";
    const inheritedWorldBookNames = scope === "character"
        ? (config.globalDefaults.worldBookIds || []).map(id => itemName(worldBooks, id)).filter(Boolean)
        : [];
    const activeApiConfigId = currentSlot.apiConfigId || (scope === "character" ? config.globalDefaults.apiConfigId : undefined);
    const activeApiConfig = apiConfigs.find(api => api.id === activeApiConfigId) || null;
    const activeFetchedModels = activeApiConfig ? (fetchedModels[activeApiConfig.id] || []) : [];
    const imageOptions = useMemo(() => getImageGenerationBindingOptions(imageSettings), [imageSettings]);
    const activeImageId = currentSlot.imageConfigId
        || (scope === "character" ? config.globalDefaults.imageConfigId : undefined)
        || getActiveImageGenerationBindingId(imageSettings) || "";
    const activeImageSettings = useMemo(() => applyImageGenerationBinding(imageSettings, activeImageId), [imageSettings, activeImageId]);
    const activeNaiPreset = activeImageSettings.novelai?.presets.find(preset => preset.id === activeImageSettings.novelai?.activePresetId);
    const activeImageModel = activeImageSettings.provider === "novelai" ? activeNaiPreset?.model || "" : activeImageSettings.model;
    const activeOpenAiImagePreset = activeImageSettings.provider === "openai"
        ? activeImageSettings.openaiPresets?.find(preset => preset.id === activeImageSettings.activeOpenAiPresetId)
        : undefined;
    const savedApiModels = activeApiConfig
        ? normalizeQuickSavedModels(activeApiConfig.defaultModel, activeApiConfig.models)
        : [];
    const quickApiKeys = normalizeQuickApiKeys(activeApiConfig);
    const activeApiKeyName = quickApiKeys.find(entry => entry.key === activeApiConfig?.apiKey.trim())?.name || "未设置";
    const textModelOptions = [
        ...savedApiModels,
        ...activeFetchedModels.filter(model => !savedApiModels.includes(model)),
    ];
    const savedImageModels = activeImageSettings.provider === "openai"
        ? normalizeQuickSavedModels(activeImageModel, activeOpenAiImagePreset?.models)
        : [];
    const quickImageApiKeys = normalizeQuickApiKeys(activeOpenAiImagePreset);
    const activeImageApiKeyName = quickImageApiKeys.find(entry => entry.key === activeOpenAiImagePreset?.apiKey.trim())?.name || "未设置";
    const imageStatus = imageStatuses[activeImageId];
    const availableImageModels = imageModels[activeImageId] || [];
    const imageModelOptions = [
        ...savedImageModels,
        ...(activeImageModel && !savedImageModels.includes(activeImageModel) ? [activeImageModel] : []),
        ...availableImageModels.filter(model => !savedImageModels.includes(model) && model !== activeImageModel),
    ];
    // 下拉内搜索：已保存和其他模型分开过滤，保持原有分组
    const textModelQuery = textModelSearch.trim().toLowerCase();
    const matchesTextModel = (model: string) => !textModelQuery || model.toLowerCase().includes(textModelQuery);
    const visibleSavedApiModels = savedApiModels.filter(matchesTextModel);
    const visibleOtherApiModels = textModelOptions.filter(model => !savedApiModels.includes(model) && matchesTextModel(model));
    const imageModelQuery = imageModelSearch.trim().toLowerCase();
    const matchesImageModel = (model: string) => !imageModelQuery || model.toLowerCase().includes(imageModelQuery);
    const visibleSavedImageModels = savedImageModels.filter(matchesImageModel);
    const visibleOtherImageModels = imageModelOptions.filter(model => !savedImageModels.includes(model) && matchesImageModel(model));
    const hasImageSelection = imageOptions.some(option => option.id === activeImageId);
    const activeImageName = imageOptions.find(option => option.id === activeImageId)?.name || (activeImageId ? "已删除的预设，请重新选择" : "未设置");

    useEffect(() => () => { if (imagePreview) URL.revokeObjectURL(imagePreview.url); }, [imagePreview]);

    const persistConfig = useCallback((next: BindingConfig) => {
        setConfig(next);
        saveBindingConfig(next);
    }, []);

    const updateApiConfig = useCallback((apiConfigId: string | undefined) => {
        setModelStatus(null);
        if (scope === "global") {
            persistConfig({ ...config, globalDefaults: { ...config.globalDefaults, apiConfigId: apiConfigId || undefined } });
            return;
        }
        if (!selectedCharId) return;
        const binding = getCharacterBinding(config, selectedCharId);
        persistConfig(setCharacterBinding(config, {
            ...binding,
            defaults: { ...binding.defaults, apiConfigId: apiConfigId || undefined },
        }));
    }, [config, persistConfig, scope, selectedCharId]);

    const updateApiModel = useCallback((model: string) => {
        if (!activeApiConfig || !model) return;
        const next = apiConfigs.map(api => api.id === activeApiConfig.id
            ? { ...api, defaultModel: model, models: normalizeQuickSavedModels(model, api.models) }
            : api);
        setApiConfigs(next);
        saveApiConfigs(next);
        setModelStatus({ success: true, message: `已选择模型：${model}` });
    }, [activeApiConfig, apiConfigs]);

    const updateApiKey = useCallback((key: string) => {
        if (!activeApiConfig || !key) return;
        const next = apiConfigs.map(api => api.id === activeApiConfig.id ? { ...api, apiKey: key } : api);
        setApiConfigs(next);
        saveApiConfigs(next);
        setModelStatus({ success: true, message: "已切换 API Key" });
    }, [activeApiConfig, apiConfigs]);

    const updateImageBinding = (imageConfigId?: string) => {
        if (scope === "global") {
            persistConfig({ ...config, globalDefaults: { ...config.globalDefaults, imageConfigId } });
        } else if (selectedCharId) {
            const binding = getCharacterBinding(config, selectedCharId);
            persistConfig(setCharacterBinding(config, { ...binding, defaults: { ...binding.defaults, imageConfigId } }));
        }
    };

    const updateImageModel = (model: string) => {
        if (!hasImageSelection) return;
        const latest = loadImageGenerationSettings();
        const bound = applyImageGenerationBinding(latest, activeImageId);
        const next = bound.provider === "novelai" && latest.novelai
            ? { ...latest, novelai: { ...latest.novelai, presets: latest.novelai.presets.map(preset => `novelai:${preset.id}` === activeImageId ? { ...preset, model } : preset) } }
            : { ...latest, openaiPresets: latest.openaiPresets?.map(preset => `openai:${preset.id}` === activeImageId
                ? { ...preset, model, models: normalizeQuickSavedModels(model, preset.models) }
                : preset) };
        saveImageGenerationSettings(next);
        setImageSettings(loadImageGenerationSettings());
        setImageStatuses(previous => {
            const nextStatuses = { ...previous };
            delete nextStatuses[activeImageId];
            return nextStatuses;
        });
        setImagePreview(previous => previous?.key === activeImageId ? null : previous);
    };

    const updateImageApiKey = (key: string) => {
        if (!hasImageSelection || !key || !activeOpenAiImagePreset) return;
        const latest = loadImageGenerationSettings();
        const next = {
            ...latest,
            openaiPresets: latest.openaiPresets?.map(preset => preset.id === activeOpenAiImagePreset.id
                ? { ...preset, apiKey: key }
                : preset),
        };
        saveImageGenerationSettings(next);
        setImageSettings(loadImageGenerationSettings());
        setImageStatuses(previous => {
            const nextStatuses = { ...previous };
            delete nextStatuses[activeImageId];
            return nextStatuses;
        });
        setImagePreview(previous => previous?.key === activeImageId ? null : previous);
    };

    const runImageAction = async (action: "fetch" | "test") => {
        if (!hasImageSelection || imageBusyRef.current) return;
        const key = activeImageId;
        const status = (success: boolean, message: string) => setImageStatuses(previous => ({ ...previous, [key]: { success, message } }));
        imageBusyRef.current = true;
        setImageBusy(action);
        try {
            if (action === "fetch") {
                const nai = activeImageSettings.novelai;
                const models = activeImageSettings.provider === "novelai"
                    ? nai?.customUrlEnabled ? [...NOVELAI_COMMON_MODELS] : await fetchNovelAiModels(nai?.apiKey || "")
                    : filterLikelyImageModels(await fetchImageGenerationModels(activeImageSettings));
                setImageModels(previous => ({ ...previous, [key]: models }));
                status(true, activeImageSettings.provider === "novelai"
                    ? `已加载 ${models.length} 个常用模型${nai?.customUrlEnabled ? "，请确认中转站支持情况" : ""}`
                    : `已拉取 ${models.length} 个模型`);
            } else {
                const result = await generateImageFromConfiguredApi({
                    description: activeImageSettings.provider === "novelai"
                        ? "white coffee cup on a wooden table, soft window light"
                        : "一张放在木桌上的白色咖啡杯，柔和自然光，真实照片风格",
                    settings: { ...activeImageSettings, enabled: true },
                    useReferenceImage: false, includeUserReferenceImage: false,
                });
                if (!result) throw new Error("生图配置未启用或不完整");
                setImagePreview({ key, url: URL.createObjectURL(result.blob) });
                status(true, "测试生图成功");
            }
        } catch (error) {
            status(false, `${action === "fetch" ? "拉取" : "测试"}失败：${error instanceof Error ? error.message : String(error)}`);
        } finally { imageBusyRef.current = false; setImageBusy(null); }
    };

    const fetchApiModels = useCallback(async () => {
        if (!activeApiConfig || modelBusy) return;
        setModelBusy("fetch");
        setModelStatus(null);
        try {
            const baseUrl = determineBaseUrl(activeApiConfig);
            if (!baseUrl) throw new Error("缺少 Base URL");
            if (!activeApiConfig.apiKey) throw new Error("缺少 API Key");
            const isGoogleNative = activeApiConfig.provider === "Google";
            const modelsBase = baseUrl.replace(/\/$/, "").replace(/\/(chat\/completions|completions|embeddings|messages)$/i, "");
            const modelsUrl = /\/models$/i.test(modelsBase) ? modelsBase : `${modelsBase}/models`;
            const url = isGoogleNative ? `${modelsUrl}?key=${encodeURIComponent(activeApiConfig.apiKey)}` : modelsUrl;
            const headers: Record<string, string> = { "Content-Type": "application/json" };
            if (!isGoogleNative) headers.Authorization = `Bearer ${activeApiConfig.apiKey}`;
            const response = await fetch(url, { method: "GET", headers });
            if (!response.ok) {
                const payload = await response.json().catch(() => ({}));
                throw new Error(payload?.error?.message || `HTTP ${response.status}`);
            }
            const payload = await response.json();
            const models = isGoogleNative && Array.isArray(payload?.models)
                ? payload.models.map((item: { name?: string }) => String(item.name || "").replace(/^models\//, "")).filter(Boolean)
                : Array.isArray(payload?.data)
                    ? payload.data.map((item: { id?: string }) => String(item.id || "")).filter(Boolean)
                    : [];
            if (models.length === 0) throw new Error("接口没有返回可用模型");
            setFetchedModels(previous => ({ ...previous, [activeApiConfig.id]: models }));
            setModelStatus({ success: true, message: `已拉取 ${models.length} 个模型` });
        } catch (error) {
            setModelStatus({ success: false, message: `拉取失败：${error instanceof Error ? error.message : String(error)}` });
        } finally {
            setModelBusy(null);
        }
    }, [activeApiConfig, modelBusy]);

    const testActiveApi = useCallback(async () => {
        if (!activeApiConfig || modelBusy) return;
        if (!activeApiConfig.defaultModel) {
            setModelStatus({ success: false, message: "请先拉取并选择模型" });
            return;
        }
        setModelBusy("test");
        setModelStatus(null);
        try {
            if (isEmbeddingModelName(activeApiConfig.defaultModel)) {
                const embedding = await generateEmbedding("你好", activeApiConfig, { throwOnError: true });
                if (!embedding) throw new Error("接口未返回向量数据");
                setModelStatus({ success: true, message: `测试成功，向量维度 ${embedding.length}` });
            } else {
                const result = await simpleLLMCall(
                    activeApiConfig,
                    [{ role: "user", content: "你好，请只回复：连接成功" }],
                    { temperature: 0.2, max_tokens: 4096 },
                );
                if (result.error || !result.content) throw new Error(result.error || "模型返回为空");
                const reply = result.content.replace(/\s+/g, " ").trim();
                setModelStatus({ success: true, message: `测试成功：${reply.slice(0, 60)}${reply.length > 60 ? "…" : ""}` });
            }
        } catch (error) {
            setModelStatus({ success: false, message: `测试失败：${error instanceof Error ? error.message : String(error)}` });
        } finally {
            setModelBusy(null);
        }
    }, [activeApiConfig, modelBusy]);

    const updateWorldBooks = useCallback((worldBookIds: string[]) => {
        const nextIds = worldBookIds.length > 0 ? worldBookIds : undefined;
        if (scope === "global") {
            persistConfig({ ...config, globalDefaults: { ...config.globalDefaults, worldBookIds: nextIds } });
            return;
        }
        if (!selectedCharId) return;
        const binding = getCharacterBinding(config, selectedCharId);
        persistConfig(setCharacterBinding(config, {
            ...binding,
            defaults: { ...binding.defaults, worldBookIds: nextIds },
        }));
    }, [config, persistConfig, scope, selectedCharId]);

    const toggleWorldBook = useCallback((worldBookId: string) => {
        const next = selectedWorldBookIds.includes(worldBookId)
            ? selectedWorldBookIds.filter(id => id !== worldBookId)
            : [...selectedWorldBookIds, worldBookId];
        updateWorldBooks(next);
    }, [selectedWorldBookIds, updateWorldBooks]);

    function getFloatingButtonBounds(button: HTMLButtonElement, currentPos: FloatingPosition | null) {
        const parent = button.offsetParent instanceof HTMLElement ? button.offsetParent : null;
        const parentRect = parent?.getBoundingClientRect() ?? {
            left: 0,
            top: 0,
            width: window.innerWidth,
            height: window.innerHeight,
        };
        // 始终使用未变换的纯净布局坐标：优先使用 state 中的位置，若初始未拖拽则取 offsetLeft / offsetTop（不受 CSS transform 影响）
        const left = currentPos ? currentPos.left : button.offsetLeft;
        const top = currentPos ? currentPos.top : button.offsetTop;
        // 悬浮键已改成窄长条，边界按真实尺寸计算，贴边时才不会被当成 56px 的圆球
        const width = button.offsetWidth || 56;
        const height = button.offsetHeight || 56;
        return {
            left,
            top,
            maxLeft: Math.max(12, parentRect.width - width - 12),
            maxTop: Math.max(12, parentRect.height - height - 12),
            parentWidth: parentRect.width,
            parentHeight: parentRect.height,
        };
    }

    function handleFloatingPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
        event.stopPropagation();
        const button = event.currentTarget;
        // 未拖拽时按实际渲染坐标起算：归位后横向由 CSS 贴边，像素坐标可能已经不准
        const bounds = getFloatingButtonBounds(button, draggingFloatingButton ? floatingPosition : null);
        floatingDragRef.current = {
            pointerId: event.pointerId,
            startClientX: event.clientX,
            startClientY: event.clientY,
            left: bounds.left,
            top: bounds.top,
            maxLeft: bounds.maxLeft,
            maxTop: bounds.maxTop,
            moved: false,
        };
        // 不在 pointerDown 立即 setDraggingFloatingButton(true)，避免普通点击时瞬间取消 is-docked 产生动画抖动
        button.setPointerCapture(event.pointerId);
    }

    function handleFloatingPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
        const drag = floatingDragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        event.stopPropagation();
        const deltaX = event.clientX - drag.startClientX;
        const deltaY = event.clientY - drag.startClientY;
        if (!drag.moved) {
            // 超过 3px 移动阈值才判定为拖拽，杜绝手指/鼠标微小震颤把贴边位移写入 floatingPosition
            if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) {
                drag.moved = true;
                setDraggingFloatingButton(true);
            } else {
                return;
            }
        }
        const top = clampFloatingPosition(drag.top + deltaY, drag.maxTop);
        // 停靠状态下拖动只沿当前这条边上下滑动，横向始终贴边；松手时才按指针位置决定换边
        const left = floatingDockEnabled
            ? (quickDockSide === "left" ? 0 : drag.maxLeft + 12)
            : clampFloatingPosition(drag.left + deltaX, drag.maxLeft);
        setFloatingPosition({ left, top });
    }

    function handleFloatingPointerEnd(event: ReactPointerEvent<HTMLButtonElement>) {
        const drag = floatingDragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        event.stopPropagation();
        if (drag.moved) {
            suppressFloatingClickRef.current = true;
            // Auto-snap to closest edge (left or right)
            const bounds = getFloatingButtonBounds(event.currentTarget, floatingPosition);
            const midX = bounds.parentWidth / 2;
            const currentX = drag.left + (event.clientX - drag.startClientX);
            const currentTop = drag.top + (event.clientY - drag.startClientY);
            const isLeft = currentX < midX;
            const barWidth = event.currentTarget.offsetWidth || 15;
            const snappedLeft = isLeft ? 0 : Math.max(0, bounds.parentWidth - barWidth);
            const snappedTop = clampFloatingPosition(currentTop, bounds.maxTop);
            const newPos = { left: snappedLeft, top: snappedTop, side: isLeft ? "left" as const : "right" as const };
            setFloatingPosition(newPos);
            setQuickDockSide(isLeft ? "left" : "right");
            // 无论是否开启停靠模式都记住位置，重启浏览器后回到原位
            try {
                window.localStorage.setItem(QUICK_ACTION_POSITION_KEY, JSON.stringify(newPos));
            } catch {
                // 忽略存储失败
            }
            if (floatingDockEnabled) {
                setFloatingDockAnchor({ ...newPos, dockSide: isLeft ? "left" : "right" });
                if (!open) {
                    collapseFloatingDock();
                }
            }
        }

        floatingDragRef.current = null;
        setDraggingFloatingButton(false);
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
        }
    }

    function handleFloatingButtonClick(event: ReactMouseEvent<HTMLButtonElement>) {
        event.stopPropagation();
        if (suppressFloatingClickRef.current) {
            suppressFloatingClickRef.current = false;
            return;
        }

        // If already open, clicking it collapses back to dock
        if (open) {
            handleClose();
            return;
        }

        if (floatingDockEnabled) {
            setActiveFloatingTool("quick-action");
        }

        reloadData();
        setOpen(true);
    }

    useEffect(() => {
        if (!combined || !enabled) return;
        const openTool = (event: Event) => {
            if ((event as CustomEvent).detail !== "quick-action") return;
            reloadData();
            setOpen(true);
        };
        window.addEventListener(OPEN_FLOATING_TOOL, openTool);
        return () => window.removeEventListener(OPEN_FLOATING_TOOL, openTool);
    }, [combined, enabled, reloadData]);

    if (!enabled) return null;

    const characterDisabled = scope === "character" && characters.length === 0;
    const inheritApiLabel = scope === "global"
        ? "未设置"
        : inheritedApiName
            ? `继承全局：${inheritedApiName}`
            : "继承全局";
    const inheritWorldBookLabel = scope === "global"
        ? "未设置"
        : inheritedWorldBookNames.length > 0
            ? `继承全局：${inheritedWorldBookNames.join("、")}`
            : "继承全局";
    const popoverStyle: CSSProperties | undefined = popoverPosition
        ? { left: popoverPosition.left, top: popoverPosition.top }
        : undefined;

    const isPromptViewerActive = floatingDockEnabled && promptViewerEnabled && dockState.activeTool === "prompt-viewer";

    // 快捷操作与提示词查看器各自独立悬浮，不再合并成双条停靠组
    const isDocked = floatingDockEnabled && !open && dockState.isDocked && !draggingFloatingButton;
    const isOpen = open;
    const dockSide = quickDockSide;

    const buttonClass = [
        "prompt-viewer-float-button",
        "quick-action-float-button",
        isDocked ? "is-docked" : "",
        isOpen ? "is-open" : "",
    ].filter(Boolean).join(" ");

    // 归位后的横向位置交给 CSS 贴边（data-dock-side），不再依赖像素 left：
    // 不同浏览器量出的容器宽度/缩放有细微差异，px 坐标会差几像素导致贴不到边。
    const restSide: "left" | "right" | undefined = floatingPosition?.side ?? (floatingDockEnabled ? dockSide : undefined);

    let buttonStyle: CSSProperties | undefined;
    if (floatingPosition) {
        buttonStyle = floatingPosition.side
            ? { top: floatingPosition.top }
            : { left: floatingPosition.left, top: floatingPosition.top };
    } else if (promptViewerEnabled) {
        // 两个悬浮键同时开启时默认上下排布，避免叠在同一个位置
        buttonStyle = { top: "calc(50% + 76px)" };
    }
    if (isPromptViewerActive) {
        buttonStyle = { ...buttonStyle, display: "none" };
    }

    return (
        <div className="quick-action-layer" ref={layerRef}>
            <button
                ref={floatingButtonRef}
                type="button"
                className={buttonClass}
                aria-label="打开快捷操作"
                aria-hidden={combined || undefined}
                tabIndex={combined ? -1 : undefined}
                data-positioned={floatingPosition ? "" : undefined}
                data-dragging={draggingFloatingButton ? "" : undefined}
                data-dock-side={restSide}
                onPointerDown={handleFloatingPointerDown}
                onPointerMove={handleFloatingPointerMove}
                onPointerUp={handleFloatingPointerEnd}
                onPointerCancel={handleFloatingPointerEnd}
                onClick={handleFloatingButtonClick}
                style={combined ? { ...buttonStyle, visibility: "hidden", pointerEvents: "none" } : buttonStyle}
            >
                <SlidersHorizontal size={24} strokeWidth={1.9} />
            </button>

            {open ? (
                <div
                    className="quick-action-popover"
                    data-positioned={popoverPosition ? "" : undefined}
                    style={popoverStyle}
                    role="dialog"
                    aria-label="快捷操作"
                    onClick={event => event.stopPropagation()}
                >
                    <div className="quick-action-header">
                        <div className="quick-action-title">
                            <span className="quick-action-title-icon"><SlidersHorizontal size={18} /></span>
                            <div>
                                <h3>快捷操作</h3>
                                <p>{scope === "global" ? "全局默认" : selectedCharacter?.name || "角色默认"}</p>
                            </div>
                        </div>
                        <button type="button" className="quick-action-icon-btn" onClick={handleClose} aria-label="关闭快捷操作">
                            <X size={18} />
                        </button>
                    </div>

                    <div className="quick-action-body">
                        <div className="quick-action-tabs" role="tablist" aria-label="绑定范围">
                            <button
                                type="button"
                                data-active={scope === "global"}
                                disabled={imageBusy !== null || modelBusy !== null}
                                onClick={() => setScope("global")}
                            >
                                全局
                            </button>
                            <button
                                type="button"
                                data-active={scope === "character"}
                                disabled={imageBusy !== null || modelBusy !== null}
                                onClick={() => setScope("character")}
                            >
                                角色
                            </button>
                        </div>

                        {scope === "character" ? (
                            <label className="quick-action-select-wrap">
                                <span><UserRound size={15} />角色</span>
                                <div className="quick-action-select-shell">
                                    <select
                                        value={selectedCharId}
                                        onChange={event => setSelectedCharId(event.target.value)}
                                        disabled={characters.length === 0 || imageBusy !== null || modelBusy !== null}
                                    >
                                        {characters.length === 0 ? (
                                            <option value="">暂无角色</option>
                                        ) : characters.map(character => (
                                            <option key={character.id} value={character.id}>{character.name}</option>
                                        ))}
                                    </select>
                                    <ChevronDown size={16} />
                                </div>
                            </label>
                        ) : null}

                        <details className="quick-action-section quick-action-collapsible" open={sectionOpen.textApi} onToggle={event => handleSectionToggle("textApi", event.currentTarget.open)} data-disabled={characterDisabled ? "" : undefined}>
                            <summary className="quick-action-section-heading">
                                <span>文字 API</span>
                                {currentSlot.apiConfigId ? <small>{itemName(apiConfigs, currentSlot.apiConfigId)}</small> : <small>{scope === "global" ? "未设置" : "继承"}</small>}
                                <ChevronDown size={15} className="quick-action-collapsible-chevron" />
                            </summary>
                            <div className="quick-action-section-body">
                            <div className="quick-action-config-row">
                                <div className="quick-action-config-cell">
                                    <span className="quick-action-config-label">API</span>
                                    <details>
                                        <summary className="quick-action-option" aria-label="选择文字 API 预设" style={{ cursor: "pointer", listStyle: "none" }}>
                                            <span>{activeApiConfig?.name || activeApiConfig?.defaultModel || inheritApiLabel}</span>
                                            <ChevronDown size={15} />
                                        </summary>
                                        <div className="quick-action-option-list">
                                            <button
                                                type="button"
                                                className="quick-action-option"
                                                data-selected={!currentSlot.apiConfigId}
                                                disabled={characterDisabled || modelBusy !== null}
                                                onClick={event => { updateApiConfig(undefined); event.currentTarget.closest("details")?.removeAttribute("open"); }}
                                            >
                                                <span>{inheritApiLabel}</span>
                                                {!currentSlot.apiConfigId ? <Check size={15} /> : null}
                                            </button>
                                            {apiConfigs.length === 0 ? (
                                                <div className="quick-action-empty">暂无 API 配置</div>
                                            ) : apiConfigs.map(api => (
                                                <button
                                                    type="button"
                                                    key={api.id}
                                                    className="quick-action-option"
                                                    data-selected={currentSlot.apiConfigId === api.id}
                                                    disabled={characterDisabled || modelBusy !== null}
                                                    onClick={event => { updateApiConfig(api.id); event.currentTarget.closest("details")?.removeAttribute("open"); }}
                                                >
                                                    <span>{api.name || api.defaultModel || api.provider}</span>
                                                    {currentSlot.apiConfigId === api.id ? <Check size={15} /> : null}
                                                </button>
                                            ))}
                                        </div>
                                    </details>
                                </div>
                                <div className="quick-action-config-cell">
                                    <span className="quick-action-config-label">模型</span>
                                    <details className="quick-action-model-picker">
                                        <summary className="quick-action-option" aria-label="选择文字模型" style={{ cursor: "pointer", listStyle: "none" }}>
                                            <span>
                                                {!activeApiConfig
                                                    ? "先选择 API"
                                                    : activeApiConfig.defaultModel || "请选择模型"}
                                            </span>
                                            <ChevronDown size={15} />
                                        </summary>
                                        <div className="quick-action-option-list quick-action-model-option-list">
                                            {!activeApiConfig ? (
                                                <div className="quick-action-empty">先选择 API</div>
                                            ) : (
                                                <>
                                                    <div className="quick-action-model-search">
                                                        <Search size={13} className="quick-action-model-search-icon" />
                                                        <input
                                                            type="search"
                                                            value={textModelSearch}
                                                            onChange={event => setTextModelSearch(event.target.value)}
                                                            placeholder="搜索模型"
                                                            className="quick-action-model-search-input"
                                                            aria-label="搜索文字模型"
                                                        />
                                                    </div>
                                                    {visibleSavedApiModels.length > 0 ? (
                                                        <div className="quick-action-option" aria-hidden style={{ pointerEvents: "none", opacity: 0.55, fontSize: 11 }}>已保存</div>
                                                    ) : null}
                                                    {visibleSavedApiModels.map(model => (
                                                        <button
                                                            type="button"
                                                            key={model}
                                                            className="quick-action-option"
                                                            data-selected={activeApiConfig.defaultModel === model}
                                                            disabled={modelBusy !== null}
                                                            onClick={event => { updateApiModel(model); setTextModelSearch(""); event.currentTarget.closest("details")?.removeAttribute("open"); }}
                                                        >
                                                            <span>{model}</span>
                                                            {activeApiConfig.defaultModel === model ? <Check size={15} /> : null}
                                                        </button>
                                                    ))}
                                                    {visibleOtherApiModels.length > 0 ? (
                                                        <div className="quick-action-option" aria-hidden style={{ pointerEvents: "none", opacity: 0.55, fontSize: 11 }}>其他模型</div>
                                                    ) : null}
                                                    {visibleOtherApiModels.map(model => (
                                                        <button
                                                            type="button"
                                                            key={model}
                                                            className="quick-action-option"
                                                            data-selected={activeApiConfig.defaultModel === model}
                                                            disabled={modelBusy !== null}
                                                            onClick={event => { updateApiModel(model); setTextModelSearch(""); event.currentTarget.closest("details")?.removeAttribute("open"); }}
                                                        >
                                                            <span>{model}</span>
                                                            {activeApiConfig.defaultModel === model ? <Check size={15} /> : null}
                                                        </button>
                                                    ))}
                                                    {visibleSavedApiModels.length + visibleOtherApiModels.length === 0 ? (
                                                        <div className="quick-action-empty">{textModelQuery ? "没有匹配的模型" : "暂无模型，请先在 API 设置里保存"}</div>
                                                    ) : null}
                                                </>
                                            )}
                                        </div>
                                    </details>
                                </div>
                                <div className="quick-action-config-cell">
                                    <span className="quick-action-config-label">Key</span>
                                    <details>
                                        <summary className="quick-action-option" aria-label="选择文字 API Key" style={{ cursor: "pointer", listStyle: "none" }}>
                                            <span>{activeApiConfig ? activeApiKeyName : "先选择 API"}</span>
                                            <ChevronDown size={15} />
                                        </summary>
                                        <div className="quick-action-option-list">
                                            {!activeApiConfig ? (
                                                <div className="quick-action-empty">先选择 API</div>
                                            ) : quickApiKeys.length === 0 ? (
                                                <div className="quick-action-empty">暂无 Key，请先在 API 设置中添加</div>
                                            ) : quickApiKeys.map(entry => (
                                                <button
                                                    type="button"
                                                    key={entry.key}
                                                    className="quick-action-option"
                                                    data-selected={activeApiConfig.apiKey.trim() === entry.key}
                                                    disabled={characterDisabled || modelBusy !== null}
                                                    onClick={event => { updateApiKey(entry.key); event.currentTarget.closest("details")?.removeAttribute("open"); }}
                                                >
                                                    <span>{entry.name}</span>
                                                    {activeApiConfig.apiKey.trim() === entry.key ? <Check size={15} /> : null}
                                                </button>
                                            ))}
                                        </div>
                                    </details>
                                </div>
                                <div className="quick-action-config-cell" style={{ alignSelf: "end" }}>
                                    <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                                        <button
                                            type="button"
                                            className="quick-action-option"
                                            aria-label={modelBusy === "fetch" ? "拉取中" : "拉取模型"}
                                            title={modelBusy === "fetch" ? "拉取中" : "拉取模型"}
                                            style={{ width: 40, height: 40, minHeight: 40, padding: 0, justifyContent: "center", flex: "0 0 auto" }}
                                            disabled={!activeApiConfig || modelBusy !== null}
                                            onClick={() => void fetchApiModels()}
                                        >
                                            {modelBusy === "fetch" ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
                                        </button>
                                        <button
                                            type="button"
                                            className="quick-action-option"
                                            aria-label={modelBusy === "test" ? "测试中" : "测试模型"}
                                            title={modelBusy === "test" ? "测试中" : "测试模型"}
                                            style={{ width: 40, height: 40, minHeight: 40, padding: 0, justifyContent: "center", flex: "0 0 auto" }}
                                            disabled={!activeApiConfig || modelBusy !== null}
                                            onClick={() => void testActiveApi()}
                                        >
                                            {modelBusy === "test" ? <Loader2 size={15} className="animate-spin" /> : <FlaskConical size={15} />}
                                        </button>
                                    </div>
                                </div>
                            </div>
                            {modelStatus ? (
                                <p className="quick-action-model-status" data-success={modelStatus.success ? "" : undefined}>{modelStatus.message}</p>
                            ) : null}
                            </div>
                        </details>

                        <details className="quick-action-section quick-action-collapsible" open={sectionOpen.imageApi} onToggle={event => handleSectionToggle("imageApi", event.currentTarget.open)} data-disabled={characterDisabled ? "" : undefined}>
                            <summary className="quick-action-section-heading">
                                <span>生图 API</span>
                                <small>{activeImageName}</small>
                                <ChevronDown size={15} className="quick-action-collapsible-chevron" />
                            </summary>
                            <div className="quick-action-section-body">
                            <div className="quick-action-config-row">
                                <div className="quick-action-config-cell">
                                    <span className="quick-action-config-label">API</span>
                                    <details>
                                        <summary className="quick-action-option" aria-label="选择生图 API 预设" style={{ cursor: "pointer", listStyle: "none" }}>
                                            <span>{activeImageName}</span><ChevronDown size={15} />
                                        </summary>
                                        <div className="quick-action-option-list">
                                            <button type="button" className="quick-action-option" data-selected={!currentSlot.imageConfigId}
                                                disabled={characterDisabled || imageBusy !== null}
                                                onClick={event => { updateImageBinding(); event.currentTarget.closest("details")?.removeAttribute("open"); }}>
                                                <span>{scope === "global" ? "跟随生图设置" : "继承全局"}</span>{!currentSlot.imageConfigId && <Check size={15} />}
                                            </button>
                                            {imageOptions.length === 0 && <div className="quick-action-empty">请先在设置中添加生图 API 预设</div>}
                                            {imageOptions.map(option => (
                                                <button type="button" key={option.id} className="quick-action-option" data-selected={currentSlot.imageConfigId === option.id}
                                                    disabled={characterDisabled || imageBusy !== null}
                                                    onClick={event => { updateImageBinding(option.id); event.currentTarget.closest("details")?.removeAttribute("open"); }}>
                                                    <span>{option.name}</span>{currentSlot.imageConfigId === option.id && <Check size={15} />}
                                                </button>
                                            ))}
                                        </div>
                                    </details>
                                </div>
                                <div className="quick-action-config-cell">
                                    <span className="quick-action-config-label">模型</span>
                                    <details>
                                        <summary className="quick-action-option" aria-label="选择生图模型" style={{ cursor: "pointer", listStyle: "none" }}>
                                            <span>{activeImageModel || "请选择模型"}</span><ChevronDown size={15} />
                                        </summary>
                                        <div className="quick-action-option-list">
                                            {!hasImageSelection ? (
                                                <div className="quick-action-empty">先选择 API</div>
                                            ) : (
                                                <>
                                                    <div className="quick-action-model-search">
                                                        <Search size={13} className="quick-action-model-search-icon" />
                                                        <input
                                                            type="search"
                                                            value={imageModelSearch}
                                                            onChange={event => setImageModelSearch(event.target.value)}
                                                            placeholder="搜索模型"
                                                            className="quick-action-model-search-input"
                                                            aria-label="搜索生图模型"
                                                        />
                                                    </div>
                                                    {visibleSavedImageModels.length > 0 ? (
                                                        <div className="quick-action-option" aria-hidden style={{ pointerEvents: "none", opacity: 0.55, fontSize: 11 }}>已保存</div>
                                                    ) : null}
                                                    {visibleSavedImageModels.map(model => (
                                                        <button type="button" key={model} className="quick-action-option" data-selected={activeImageModel === model}
                                                            disabled={characterDisabled || imageBusy !== null}
                                                            onClick={event => { updateImageModel(model); setImageModelSearch(""); event.currentTarget.closest("details")?.removeAttribute("open"); }}>
                                                            <span>{model}</span>{activeImageModel === model && <Check size={15} />}
                                                        </button>
                                                    ))}
                                                    {visibleOtherImageModels.length > 0 ? (
                                                        <div className="quick-action-option" aria-hidden style={{ pointerEvents: "none", opacity: 0.55, fontSize: 11 }}>其他模型</div>
                                                    ) : null}
                                                    {visibleOtherImageModels.map(model => (
                                                        <button type="button" key={model} className="quick-action-option" data-selected={activeImageModel === model}
                                                            disabled={characterDisabled || imageBusy !== null}
                                                            onClick={event => { updateImageModel(model); setImageModelSearch(""); event.currentTarget.closest("details")?.removeAttribute("open"); }}>
                                                            <span>{model}</span>{activeImageModel === model && <Check size={15} />}
                                                        </button>
                                                    ))}
                                                    {visibleSavedImageModels.length + visibleOtherImageModels.length === 0 ? (
                                                        <div className="quick-action-empty">{imageModelQuery ? "没有匹配的模型" : "暂无模型，请先拉取"}</div>
                                                    ) : null}
                                                </>
                                            )}
                                        </div>
                                    </details>
                                </div>
                                {activeImageSettings.provider === "openai" && activeOpenAiImagePreset && (
                                    <div className="quick-action-config-cell">
                                        <span className="quick-action-config-label">Key</span>
                                        <details>
                                            <summary className="quick-action-option" aria-label="选择生图 API Key" style={{ cursor: "pointer", listStyle: "none" }}>
                                                <span>{activeImageApiKeyName}</span>
                                                <ChevronDown size={15} />
                                            </summary>
                                            <div className="quick-action-option-list">
                                                {quickImageApiKeys.length === 0 ? (
                                                    <div className="quick-action-empty">暂无 Key，请先在生图 API 设置中添加</div>
                                                ) : quickImageApiKeys.map(entry => (
                                                    <button
                                                        type="button"
                                                        key={entry.key}
                                                        className="quick-action-option"
                                                        data-selected={activeOpenAiImagePreset.apiKey.trim() === entry.key}
                                                        disabled={characterDisabled || imageBusy !== null}
                                                        onClick={event => { updateImageApiKey(entry.key); event.currentTarget.closest("details")?.removeAttribute("open"); }}
                                                    >
                                                        <span>{entry.name}</span>
                                                        {activeOpenAiImagePreset.apiKey.trim() === entry.key ? <Check size={15} /> : null}
                                                    </button>
                                                ))}
                                            </div>
                                        </details>
                                    </div>
                                )}
                                <div
                                    className="quick-action-config-cell"
                                    style={{
                                        alignSelf: "end",
                                        gridColumn: activeImageSettings.provider === "openai" && activeOpenAiImagePreset ? undefined : "1 / -1",
                                    }}
                                >
                                    <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                                        <button
                                            type="button"
                                            className="quick-action-option"
                                            aria-label={imageBusy === "fetch" ? "拉取中" : activeImageSettings.provider === "novelai" ? "加载模型" : "拉取模型"}
                                            title={imageBusy === "fetch" ? "拉取中" : activeImageSettings.provider === "novelai" ? "加载模型" : "拉取模型"}
                                            style={{ width: 40, height: 40, minHeight: 40, padding: 0, justifyContent: "center", flex: "0 0 auto" }}
                                            disabled={!hasImageSelection || characterDisabled || imageBusy !== null}
                                            onClick={() => void runImageAction("fetch")}
                                        >
                                            {imageBusy === "fetch" ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
                                        </button>
                                        <button
                                            type="button"
                                            className="quick-action-option"
                                            aria-label={imageBusy === "test" ? "测试中" : "测试生图"}
                                            title={imageBusy === "test" ? "测试中" : "测试生图"}
                                            style={{ width: 40, height: 40, minHeight: 40, padding: 0, justifyContent: "center", flex: "0 0 auto" }}
                                            disabled={!hasImageSelection || !activeImageModel || characterDisabled || imageBusy !== null}
                                            onClick={() => void runImageAction("test")}
                                        >
                                            {imageBusy === "test" ? <Loader2 size={15} className="animate-spin" /> : <FlaskConical size={15} />}
                                        </button>
                                    </div>
                                </div>
                            </div>
                            {imageStatus && <p className="quick-action-model-status" data-success={imageStatus.success ? "" : undefined}>{imageStatus.message}</p>}
                            {imagePreview?.key === activeImageId && <img src={imagePreview.url} alt="生图 API 测试结果" style={{ width: "100%", maxHeight: 180, objectFit: "contain", borderRadius: 12 }} />}
                            </div>
                        </details>

                        <details className="quick-action-section quick-action-collapsible" open={sectionOpen.worldBook} onToggle={event => handleSectionToggle("worldBook", event.currentTarget.open)} data-disabled={characterDisabled ? "" : undefined}>
                            <summary className="quick-action-section-heading">
                                <span>世界书</span>
                                <button
                                    type="button"
                                    className="quick-action-clear-btn"
                                    disabled={characterDisabled || selectedWorldBookIds.length === 0}
                                    onClick={event => { event.preventDefault(); event.stopPropagation(); updateWorldBooks([]); }}
                                >
                                    清空
                                </button>
                                <ChevronDown size={15} className="quick-action-collapsible-chevron" />
                            </summary>
                            <div className="quick-action-section-body">
                            <button
                                type="button"
                                className="quick-action-option quick-action-inherit-option"
                                data-selected={selectedWorldBookIds.length === 0}
                                disabled={characterDisabled}
                                onClick={() => updateWorldBooks([])}
                            >
                                <span>{selectedWorldBookIds.length === 0 ? inheritWorldBookLabel : selectedWorldBookNames.join("、")}</span>
                                {selectedWorldBookIds.length === 0 ? <Check size={15} /> : null}
                            </button>
                            {worldBooks.length === 0 ? (
                                <div className="quick-action-empty">暂无世界书</div>
                            ) : (
                                <div className="quick-action-chip-grid">
                                    {worldBooks.map(book => {
                                        const selected = selectedWorldBookIds.includes(book.id);
                                        return (
                                            <button
                                                type="button"
                                                key={book.id}
                                                className="quick-action-chip"
                                                data-selected={selected}
                                                disabled={characterDisabled}
                                                onClick={() => toggleWorldBook(book.id)}
                                            >
                                                <span>{book.name}</span>
                                                {selected ? <Check size={14} /> : null}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                            </div>
                        </details>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
