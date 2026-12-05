"use client";

import { useState, useEffect, useCallback, useContext, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { Plus, RefreshCw, Rss, AlertCircle, Trash2, Copy, X, Check, Download, Upload, Search, ChevronDown } from "lucide-react";
import { SettingsContext } from "../phone-settings-app";
import type { ApiConfig, ApiKeyEntry } from "@/lib/settings-types";
import { loadApiConfigs, removeApiConfigReferences, saveApiConfigs } from "@/lib/settings-storage";
import { generateEmbedding, isEmbeddingModelName } from "@/lib/memory-embedding";
import { ConfirmDialog } from "@/components/ui/modal";
import { Toggle, Input } from "@/components/ui/form";
import { Alert } from "@/components/ui/feedback";
import { determineBaseUrl, simpleLLMCall } from "@/lib/api-helpers";

const DEFAULT_CONFIGS: ApiConfig[] = [
    {
        id: "default-openai",
        name: "OpenAI 官方",
        provider: "OpenAI",
        apiKey: "",
        defaultModel: "gpt-4o",
        enableNativeTools: true,
        enableImageRecognition: true,
        enableImageGeneration: true,
        preventEmptyGenerateRambling: true,
    }
];

const MAX_API_KEYS = 5;

/** 整理配置里保存的 Key：去重、补默认名、当前 key 必须包含在内 */
function normalizeApiKeys(config: ApiConfig): ApiKeyEntry[] {
    const list = (config.apiKeys || [])
        .map(entry => ({ name: (entry.name || "").trim(), key: (entry.key || "").trim() }))
        .filter(entry => entry.key);
    const unique: ApiKeyEntry[] = [];
    for (const entry of list) {
        if (unique.some(item => item.key === entry.key)) continue;
        unique.push({ name: entry.name || `Key ${unique.length + 1}`, key: entry.key });
    }
    const active = (config.apiKey || "").trim();
    if (active && !unique.some(entry => entry.key === active)) {
        unique.push({ name: "默认", key: active });
    }
    return unique.slice(0, MAX_API_KEYS);
}

function getNativeToolProtocolLabel(config: ApiConfig): string {
    if (config.provider === "Anthropic" && !config.baseUrl) return "Anthropic";
    if (config.provider === "Google") return "Gemini";
    return "OpenAI-compatible";
}

const MAX_SAVED_MODELS = 3;

/** 整理配置里保存的模型：最多 3 个，当前使用的 defaultModel 必须包含在内 */
function normalizeSavedModels(config: Pick<ApiConfig, "defaultModel" | "models">): string[] {
    const list = [...new Set((config.models || []).map(item => item.trim()).filter(Boolean))];
    const active = (config.defaultModel || "").trim();
    if (active) {
        const index = list.indexOf(active);
        if (index === -1) list.unshift(active);
        else if (index >= MAX_SAVED_MODELS) {
            list.splice(index, 1);
            list.unshift(active);
        }
    }
    return list.slice(0, MAX_SAVED_MODELS);
}

export function ApiSettings() {
    const { setSubpageRightAction } = useContext(SettingsContext);
    const [configs, setConfigs] = useState<ApiConfig[]>([]);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [isNewConfig, setIsNewConfig] = useState(false);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
    const [isLoaded, setIsLoaded] = useState(false);
    const [ioNotice, setIoNotice] = useState<{ type: "success" | "danger"; message: string } | null>(null);
    const [pendingImport, setPendingImport] = useState<ApiConfig[] | null>(null);
    const [importChecked, setImportChecked] = useState<boolean[]>([]);
    const importInputRef = useRef<HTMLInputElement>(null);

    // Testing and Fetching states
    const [isFetching, setIsFetching] = useState<Record<string, boolean>>({});
    const [fetchedModels, setFetchedModels] = useState<Record<string, string[]>>({});
    const [isTesting, setIsTesting] = useState<Record<string, boolean>>({});
    const [testResult, setTestResult] = useState<Record<string, { success: boolean; message: string }>>({});
    const [modelDraft, setModelDraft] = useState("");
    const [modelSearch, setModelSearch] = useState("");
    const [modelPickerOpen, setModelPickerOpen] = useState(false);
    const [apiKeyDraft, setApiKeyDraft] = useState("");
    const [apiKeyNameDraft, setApiKeyNameDraft] = useState("");

    useEffect(() => {
        setModelDraft("");
        setModelSearch("");
        setModelPickerOpen(false);
        setApiKeyDraft("");
        setApiKeyNameDraft("");
    }, [editingId]);

    // Load from localStorage on mount
    useEffect(() => {
        const loaded = loadApiConfigs();
        if (loaded.length > 0) {
            setConfigs(loaded);
        } else {
            setConfigs(DEFAULT_CONFIGS);
            saveApiConfigs(DEFAULT_CONFIGS);
        }
        setIsLoaded(true);
    }, []);

    useEffect(() => {
        if (!ioNotice) return;
        const timer = window.setTimeout(() => setIoNotice(null), 3500);
        return () => window.clearTimeout(timer);
    }, [ioNotice]);

    const persist = useCallback((newConfigs: ApiConfig[]) => {
        setConfigs(newConfigs);
        saveApiConfigs(newConfigs);
    }, []);

    const addConfig = useCallback(() => {
        const newConfig: ApiConfig = {
            id: `config-${Date.now()}`,
            name: "新配置",
            provider: "Custom",
            apiKey: "",
            defaultModel: "",
            enableNativeTools: true,
            enableImageRecognition: false,
            enableImageGeneration: false,
            preventEmptyGenerateRambling: true,
        };
        persist([...configs, newConfig]);
        setIsNewConfig(true);
        setEditingId(newConfig.id);
    }, [configs, persist]);

    useEffect(() => {
        setSubpageRightAction("api",
            <button
                onClick={addConfig}
                className="inline-flex h-10 items-center justify-center gap-1.5 whitespace-nowrap rounded-[20px] bg-black px-4 text-xs font-bold text-white shadow-sm transition-all hover:bg-gray-800 hover:shadow-md active:scale-95 focus:outline-none"
            >
                <Plus size={15} strokeWidth={1.8} />
                <span>新增API方案</span>
            </button>
        );
        return () => setSubpageRightAction("api", null);
    }, [addConfig, setSubpageRightAction]);

    const updateConfig = (id: string, updates: Partial<ApiConfig>) => {
        persist(configs.map(c => {
            if (c.id !== id) return c;
            const next = { ...c, ...updates };
            return { ...next, models: normalizeSavedModels(next), apiKeys: normalizeApiKeys(next) };
        }));
    };

    /** 添加并切换到新模型；超出 3 个时由 normalizeSavedModels 收口 */
    const addSavedModel = (config: ApiConfig, value: string) => {
        const model = value.trim();
        if (!model) return;
        updateConfig(config.id, {
            models: [...normalizeSavedModels(config), model],
            defaultModel: model,
        });
        setModelDraft("");
    };

    const removeSavedModel = (config: ApiConfig, model: string) => {
        const remaining = normalizeSavedModels(config).filter(item => item !== model);
        updateConfig(config.id, {
            models: remaining,
            defaultModel: config.defaultModel === model ? (remaining[0] || "") : config.defaultModel,
        });
    };

    /** 点击胶囊：切换为该 Key，并把名字和值回填到输入框，方便直接修改覆盖 */
    const selectApiKey = (config: ApiConfig, entry: ApiKeyEntry) => {
        updateConfig(config.id, { apiKey: entry.key });
        setApiKeyNameDraft(entry.name);
        setApiKeyDraft(entry.key);
    };

    const addApiKey = (config: ApiConfig) => {
        const key = apiKeyDraft.trim();
        if (!key) return;
        const existing = normalizeApiKeys(config);
        const name = apiKeyNameDraft.trim() || `Key ${existing.length + 1}`;
        const isOverwrite = existing.some(entry => entry.key === key);
        const next = isOverwrite
            ? existing.map(entry => entry.key === key ? { name, key } : entry)
            : [...existing, { name, key }].slice(0, MAX_API_KEYS);
        updateConfig(config.id, { apiKeys: next, apiKey: key });
        setApiKeyNameDraft("");
        setApiKeyDraft("");
    };

    const removeApiKey = (config: ApiConfig, key: string) => {
        const remaining = normalizeApiKeys(config).filter(entry => entry.key !== key);
        updateConfig(config.id, {
            apiKeys: remaining,
            apiKey: config.apiKey.trim() === key ? (remaining[0]?.key || "") : config.apiKey,
        });
    };

    // ── 长按拖动排序 ──
    const [draggingId, setDraggingId] = useState<string | null>(null);
    const configsRef = useRef<ApiConfig[]>([]);
    const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pressOrigin = useRef<{ x: number; y: number } | null>(null);
    const draggingRef = useRef<string | null>(null);
    const suppressClickRef = useRef(false);

    useEffect(() => {
        configsRef.current = configs;
    }, [configs]);

    const clearLongPress = useCallback(() => {
        if (longPressTimer.current) {
            clearTimeout(longPressTimer.current);
            longPressTimer.current = null;
        }
        pressOrigin.current = null;
    }, []);

    useEffect(() => clearLongPress, [clearLongPress]);

    const handleCardPointerDown = (event: ReactPointerEvent<HTMLDivElement>, id: string) => {
        // 图标按钮上的按压不触发拖动，否则点编辑/删除也会被长按拦截
        if ((event.target as HTMLElement).closest("button")) return;
        if (event.pointerType === "mouse" && event.button !== 0) return;
        clearLongPress();
        suppressClickRef.current = false;
        pressOrigin.current = { x: event.clientX, y: event.clientY };
        longPressTimer.current = setTimeout(() => {
            longPressTimer.current = null;
            draggingRef.current = id;
            setDraggingId(id);
            suppressClickRef.current = true;
            if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate?.(10);
        }, 400);
    };

    const handleCardPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (draggingRef.current || !pressOrigin.current) return;
        const dx = event.clientX - pressOrigin.current.x;
        const dy = event.clientY - pressOrigin.current.y;
        // 长按激活前移动超过 8px 视为滚动/滑动，取消长按
        if (dx * dx + dy * dy > 64) clearLongPress();
    };

    // 拖动期间：跟随指针把被拖卡片插到目标卡片的原位置
    useEffect(() => {
        if (!draggingId) return;

        const moveTo = (clientX: number, clientY: number) => {
            const target = document.elementFromPoint(clientX, clientY)?.closest("[data-config-id]");
            const overId = target?.getAttribute("data-config-id");
            const fromId = draggingRef.current;
            if (!overId || !fromId || overId === fromId) return;
            setConfigs(prev => {
                const from = prev.findIndex(c => c.id === fromId);
                const to = prev.findIndex(c => c.id === overId);
                if (from < 0 || to < 0 || from === to) return prev;
                const next = [...prev];
                const [moved] = next.splice(from, 1);
                next.splice(to, 0, moved);
                configsRef.current = next;
                return next;
            });
        };

        const onPointerMove = (event: PointerEvent) => moveTo(event.clientX, event.clientY);
        const onTouchMove = (event: TouchEvent) => {
            // 拖动时阻止页面滚动，否则手指一动列表就跟着滚走
            if (event.cancelable) event.preventDefault();
            const touch = event.touches[0];
            if (touch) moveTo(touch.clientX, touch.clientY);
        };
        const finish = () => {
            if (!draggingRef.current) return;
            saveApiConfigs(configsRef.current);
            draggingRef.current = null;
            setDraggingId(null);
            // 松手后紧跟的 click 不能当成"打开编辑"
            window.setTimeout(() => { suppressClickRef.current = false; }, 300);
        };

        window.addEventListener("pointermove", onPointerMove);
        window.addEventListener("pointerup", finish);
        window.addEventListener("pointercancel", finish);
        document.addEventListener("touchmove", onTouchMove, { passive: false });
        return () => {
            window.removeEventListener("pointermove", onPointerMove);
            window.removeEventListener("pointerup", finish);
            window.removeEventListener("pointercancel", finish);
            document.removeEventListener("touchmove", onTouchMove);
        };
    }, [draggingId]);

    // 在当前卡片的下一位插入一份完全相同的配置
    const duplicateConfig = (id: string) => {
        const index = configs.findIndex(c => c.id === id);
        if (index < 0) return;
        const copy: ApiConfig = { ...configs[index], id: `config-${Date.now()}` };
        const next = [...configs];
        next.splice(index + 1, 0, copy);
        persist(next);
    };

    // ── 配置导入 / 导出 ──
    const exportConfigs = () => {
        if (configs.length === 0) {
            setIoNotice({ type: "danger", message: "没有可导出的 API 配置" });
            return;
        }
        const payload = {
            type: "momo-api-configs",
            version: 1,
            exportedAt: new Date().toISOString(),
            configs,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `api-configs-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        URL.revokeObjectURL(url);
        setIoNotice({ type: "success", message: `已导出 ${configs.length} 个 API 配置` });
    };

    const importConfigs = async (file: File) => {
        try {
            const parsed = JSON.parse(await file.text());
            const rawList = Array.isArray(parsed) ? parsed : parsed?.configs;
            if (!Array.isArray(rawList)) throw new Error("文件格式不正确，缺少配置列表");
            const stamp = Date.now();
            const valid = rawList
                .filter((item: unknown): item is Partial<ApiConfig> => Boolean(item) && typeof item === "object")
                .filter((item: Partial<ApiConfig>) => item.name || item.provider || item.apiKey || item.defaultModel || item.models?.length || item.apiKeys?.length)
                .map((item: Partial<ApiConfig>, index: number): ApiConfig => ({
                    id: `config-${stamp}-${index}`,
                    name: item.name || "导入配置",
                    provider: item.provider || "Custom",
                    baseUrl: item.baseUrl,
                    apiKey: item.apiKey || item.apiKeys?.[0]?.key || "",
                    apiKeys: item.apiKeys,
                    defaultModel: item.defaultModel || "",
                    models: normalizeSavedModels({ defaultModel: item.defaultModel || "", models: item.models }),
                    enableNativeTools: item.enableNativeTools ?? true,
                    enableImageRecognition: item.enableImageRecognition ?? false,
                    enableImageGeneration: item.enableImageGeneration ?? false,
                    preventEmptyGenerateRambling: item.preventEmptyGenerateRambling ?? true,
                }));
            if (valid.length === 0) throw new Error("未找到有效的 API 配置");
            setPendingImport(valid);
            setImportChecked(valid.map(() => true));
            setIoNotice(null);
        } catch (error) {
            setIoNotice({ type: "danger", message: error instanceof Error ? error.message : "导入失败，请检查文件" });
        }
    };

    const confirmImport = () => {
        if (!pendingImport) return;
        const selected = pendingImport.filter((_, index) => importChecked[index]);
        if (selected.length === 0) return;
        persist([...configs, ...selected]);
        setIoNotice({ type: "success", message: `已导入 ${selected.length} 个 API 配置` });
        setPendingImport(null);
        setImportChecked([]);
    };

    const removeConfig = (id: string) => {
        persist(configs.filter(c => c.id !== id));
        removeApiConfigReferences(id);
        const newFetchedModels = { ...fetchedModels };
        delete newFetchedModels[id];
        setFetchedModels(newFetchedModels);

        const newTestResults = { ...testResult };
        delete newTestResults[id];
        setTestResult(newTestResults);
    };

    // Use unified determineBaseUrl from api-helpers

    const fetchModels = async (config: ApiConfig) => {
        setIsFetching(prev => ({ ...prev, [config.id]: true }));
        setTestResult(prev => ({ ...prev, [config.id]: { success: false, message: "" } }));

        try {
            const baseUrl = determineBaseUrl(config);
            if (!baseUrl) throw new Error("缺少 Base URL");
            if (!config.apiKey) throw new Error("缺少 API Key");

            // Gemini 原生协议（/v1beta）：URL 用 ?key= 鉴权，响应是 { models: [{ name }] }
            // OpenAI 兼容（/v1）：Authorization: Bearer + 响应是 { data: [{ id }] }
            const isGoogleNative = config.provider === "Google";
            // 用户常把完整端点填进 Base URL（如 .../v1/embeddings、.../v1/chat/completions），
            // 拼 /models 前剥掉这类端点后缀；已以 /models 结尾则原样使用。
            const modelsBase = baseUrl
                .replace(/\/$/, "")
                .replace(/\/(chat\/completions|completions|embeddings|messages)$/i, "");
            const modelsUrl = /\/models$/i.test(modelsBase) ? modelsBase : `${modelsBase}/models`;
            const url = isGoogleNative
                ? `${modelsUrl}?key=${encodeURIComponent(config.apiKey)}`
                : modelsUrl;
            const headers: Record<string, string> = { "Content-Type": "application/json" };
            if (!isGoogleNative) headers["Authorization"] = `Bearer ${config.apiKey}`;

            const response = await fetch(url, { method: "GET", headers });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.error?.message || `HTTP error! status: ${response.status}`);
            }

            const data = await response.json();
            let modelNames: string[] = [];
            if (isGoogleNative && Array.isArray(data?.models)) {
                // Gemini 原生：name 可能是 "models/gemini-2.5-pro" 或纯名字
                modelNames = data.models.map((m: { name: string }) => (m.name || "").replace(/^models\//, ""));
            } else if (Array.isArray(data?.data)) {
                modelNames = data.data.map((m: { id: string }) => m.id);
            } else {
                throw new Error("返回数据格式不符合预期");
            }
            setFetchedModels(prev => ({ ...prev, [config.id]: modelNames }));
            setTestResult(prev => ({ ...prev, [config.id]: { success: true, message: `成功获取 ${modelNames.length} 个模型` } }));
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            setTestResult(prev => ({ ...prev, [config.id]: { success: false, message: `拉取失败: ${msg}` } }));
            setFetchedModels(prev => ({ ...prev, [config.id]: [] }));
        } finally {
            setIsFetching(prev => ({ ...prev, [config.id]: false }));
        }
    };

    const testConnection = async (config: ApiConfig) => {
        if (!config.defaultModel) {
            setTestResult(prev => ({ ...prev, [config.id]: { success: false, message: "请先添加或选择一个模型" } }));
            return;
        }

        setIsTesting(prev => ({ ...prev, [config.id]: true }));
        setTestResult(prev => ({ ...prev, [config.id]: { success: false, message: "" } }));

        try {
            // 向量模型配置：测 /embeddings 端点。原来一律测 /chat/completions，
            // 导致 embedding 配置永远 404「测试失败」。
            if (isEmbeddingModelName(config.defaultModel)) {
                const embedding = await generateEmbedding("你好", config, { throwOnError: true });
                if (!embedding) throw new Error("接口未返回向量数据");
                setTestResult(prev => ({
                    ...prev,
                    [config.id]: { success: true, message: `测试成功! 向量模型可用，维度 ${embedding.length}` },
                }));
                return;
            }
            const result = await simpleLLMCall(
                config,
                [{ role: "user", content: "你好" }],
                // Cap (not spend): reasoning models (deepseek-reasoner / gemini-pro 等) burn
                // tokens on hidden reasoning first, so a tiny cap leaves the visible
                // content empty and the test falsely fails (finishReason=length).
                // 4096 covers heavy thinkers; a "你好" reply still stops well before it.
                { temperature: 0.2, max_tokens: 4096 },
            );
            if (result.error || !result.content) {
                throw new Error(result.error || "模型返回了空内容");
            }
            const reply = result.content.replace(/\s+/g, " ").trim();
            const preview = reply.length > 80 ? `${reply.slice(0, 80)}...` : reply;
            setTestResult(prev => ({
                ...prev,
                [config.id]: { success: true, message: `测试成功! 模型回复: ${preview}` },
            }));
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            setTestResult(prev => ({ ...prev, [config.id]: { success: false, message: `测试失败: ${msg}` } }));
        } finally {
            setIsTesting(prev => ({ ...prev, [config.id]: false }));
        }
    };

    if (!isLoaded) return null;

    return (
        <div className="flex flex-col gap-6">
            <div className="flex items-center justify-between">
                <h2 className="m-0 mx-2 ts-28 font-bold italic leading-none text-black">API Settings</h2>
                <div className="flex items-center gap-4 pr-1 shrink-0">
                    <button type="button" className="ui-link-btn" onClick={exportConfigs} title="导出全部 API 配置为 JSON">
                        <Download size={14} />
                        <span>导出</span>
                    </button>
                    <button type="button" className="ui-link-btn" onClick={() => importInputRef.current?.click()} title="从 JSON 文件导入 API 配置">
                        <Upload size={14} />
                        <span>导入</span>
                    </button>
                    <input
                        ref={importInputRef}
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        onChange={async (event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";
                            if (file) await importConfigs(file);
                        }}
                    />
                </div>
            </div>

            {ioNotice && (
                <Alert variant={ioNotice.type}>
                    <AlertCircle size={16} className="mt-[2px] shrink-0" />
                    <span>{ioNotice.message}</span>
                </Alert>
            )}

            {configs.length === 0 ? (
                <div className="ui-empty">
                    <div className="ui-icon-circle">
                        <AlertCircle size={24} />
                    </div>
                    <span className="menu-label font-semibold">没有 API 配置</span>
                    <span className="menu-desc max-w-[240px]">
                        配置 API 密钥和模型以连接到 AI 服务。
                    </span>
                    <button onClick={addConfig} className="ui-btn ui-btn-primary rounded-[20px] mt-2">
                        <Plus size={16} /> 添加配置
                    </button>
                </div>
            ) : (
                <div className="grid grid-cols-2 gap-3">
                    {configs.map(config => (
                        <div
                            key={config.id}
                            data-config-id={config.id}
                            className="ui-config-card min-w-0 cursor-pointer select-none"
                            style={{
                                aspectRatio: "3 / 1", padding: "8px 10px", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8,
                                WebkitTouchCallout: "none",
                                transition: "transform 0.12s ease, opacity 0.12s ease",
                                ...(draggingId === config.id ? { opacity: 0.55, transform: "scale(0.95)", boxShadow: "0 0 0 1.5px var(--c-icon-active)" } : null),
                            }}
                            role="button"
                            tabIndex={0}
                            aria-label={`编辑 ${config.name || config.provider}`}
                            onPointerDown={(event) => handleCardPointerDown(event, config.id)}
                            onPointerMove={handleCardPointerMove}
                            onPointerUp={clearLongPress}
                            onPointerCancel={clearLongPress}
                            onPointerLeave={clearLongPress}
                            onContextMenu={(event) => event.preventDefault()}
                            onClick={() => { if (suppressClickRef.current) return; setEditingId(config.id); }}
                            onKeyDown={(event) => {
                                if (event.target !== event.currentTarget) return;
                                if (event.key === "Enter" || event.key === " ") {
                                    event.preventDefault();
                                    setEditingId(config.id);
                                }
                            }}
                        >
                            <div className="min-w-0 flex flex-col gap-1">
                                <span className="truncate text-[calc(14.4px*var(--app-text-scale,1))] font-bold leading-tight text-[var(--c-text-title)]">{config.name || config.provider}</span>
                                <span className="menu-desc truncate">{config.defaultModel || config.provider || "未设置模型"}</span>
                            </div>
                            <div className="flex gap-2 shrink-0 items-center justify-end">
                                <button
                                    type="button"
                                    aria-label={`复制 ${config.name || config.provider}`}
                                    title="复制"
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        duplicateConfig(config.id);
                                    }}
                                    className="ui-link-btn"
                                >
                                    <Copy size={13} />
                                </button>
                                <button
                                    type="button"
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        setConfirmDeleteId(config.id);
                                    }}
                                    className="ui-link-btn"
                                    data-variant="danger"
                                >
                                    <Trash2 size={13} />
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {editingId && (
                <div className="modal-overlay modal-overlay-bottom">
                    <div className="modal-sheet" data-ui="modal-sheet">
                        <div className="modal-header" data-ui="modal-header">
                            <button onClick={() => { if (isNewConfig && editingId) removeConfig(editingId); setIsNewConfig(false); setEditingId(null); }} className="modal-header-btn modal-header-btn-muted"><X size={18} /></button>
                            <span className="modal-header-title">{isNewConfig ? "添加配置" : "编辑配置"}</span>
                            <button onClick={() => { setIsNewConfig(false); setEditingId(null); }} className="modal-header-btn modal-header-btn-action"><Check size={18} /></button>
                        </div>

                        <div className="modal-body hide-scrollbar flex flex-col gap-4 pb-10" data-ui="modal-body">
                            {(() => {
                                const config = configs.find(c => c.id === editingId);
                                if (!config) return null;
                                const fetched = fetchedModels[config.id] || [];
                                const query = modelSearch.trim().toLowerCase();
                                const filteredModels = query ? fetched.filter(m => m.toLowerCase().includes(query)) : fetched;
                                return (
                                    <>
                                        <div className="flex flex-col gap-1">
                                            <label className="menu-desc ml-1">配置名称 (Name)</label>
                                            <Input
                                                type="text"
                                                value={config.name || ""}
                                                onChange={(e) => updateConfig(config.id, { name: e.target.value })}
                                                placeholder="例如: 我的 OpenAI"
                                            />
                                        </div>
                                        <div className="flex flex-col gap-1">
                                            <label className="menu-desc ml-1">服务商 (Provider)</label>
                                            <select
                                                value={config.provider}
                                                onChange={(e) => updateConfig(config.id, { provider: e.target.value })}
                                                className="ui-select"
                                            >
                                                <option value="OpenAI">OpenAI</option>
                                                <option value="Anthropic">Anthropic</option>
                                                <option value="Google">Google Gemini</option>
                                                <option value="DeepSeek">DeepSeek</option>
                                                <option value="Groq">Groq</option>
                                                <option value="OpenRouter">OpenRouter</option>
                                                <option value="Moonshot">Kimi (Moonshot)</option>
                                                <option value="Zhipu">Zhipu (GLM)</option>
                                                <option value="SiliconFlow">SiliconFlow</option>
                                                <option value="TogetherAI">Together AI</option>
                                                <option value="Custom">自定义 (Custom)</option>
                                            </select>
                                        </div>

                                        {/* Custom 必填 Base URL；其他 provider 可选填中转站地址 */}
                                        <div className="flex flex-col gap-1">
                                            <label className="menu-desc ml-1">
                                                Base URL {config.provider === "Custom" ? "（必填）" : "（可选，留空用官方端点）"}
                                                {config.provider === "Google" && (
                                                    <span style={{ color: "#888", marginLeft: 6, fontSize: "0.85em" }}>
                                                        中转站填 https://xxx/v1beta 走原生协议
                                                    </span>
                                                )}
                                            </label>
                                            <Input
                                                type="url"
                                                value={config.baseUrl || ""}
                                                onChange={(e) => updateConfig(config.id, { baseUrl: e.target.value })}
                                                placeholder={
                                                    config.provider === "Custom"
                                                        ? "https://api.example.com/v1"
                                                        : config.provider === "Google"
                                                            ? "https://your-proxy.example.com/v1beta"
                                                            : "默认用官方端点，留空即可"
                                                }
                                            />
                                        </div>

                                        <div className="flex flex-col gap-2">
                                            <label className="menu-desc ml-1">API</label>
                                            <div className="flex flex-wrap gap-2">
                                                {normalizeApiKeys(config).map(entry => {
                                                    const active = entry.key === config.apiKey.trim();
                                                    return (
                                                        <div
                                                            key={entry.key}
                                                            className={`inline-flex items-center gap-1 rounded-full border py-1 pl-3 pr-2 text-xs ${active ? "border-slate-500 bg-slate-500 text-white" : "border-gray-200 bg-white text-gray-700"}`}
                                                        >
                                                            <button
                                                                type="button"
                                                                onClick={() => selectApiKey(config, entry)}
                                                                className="max-w-[160px] truncate"
                                                                title={entry.name}
                                                            >
                                                                {entry.name}
                                                            </button>
                                                            {active && <Check size={12} />}
                                                            <button
                                                                type="button"
                                                                onClick={() => removeApiKey(config, entry.key)}
                                                                aria-label={`删除 Key ${entry.name}`}
                                                                className={active ? "text-white/70 hover:text-white" : "text-gray-400 hover:text-gray-700"}
                                                            >
                                                                <X size={12} />
                                                            </button>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                            <div className="flex flex-col gap-2">
                                                <input
                                                    type="text"
                                                    value={apiKeyNameDraft}
                                                    onChange={(e) => setApiKeyNameDraft(e.target.value)}
                                                    placeholder="备注名，例如：主账号"
                                                    className="ui-input"
                                                />
                                                <div className="flex gap-2">
                                                    <input
                                                        type="text"
                                                        value={apiKeyDraft}
                                                        onChange={(e) => setApiKeyDraft(e.target.value)}
                                                        onKeyDown={(e) => {
                                                            if (e.key !== "Enter") return;
                                                            e.preventDefault();
                                                            addApiKey(config);
                                                        }}
                                                        placeholder="sk-..."
                                                        autoComplete="off"
                                                        className="ui-input flex-1"
                                                    />
                                                    <button
                                                        type="button"
                                                        onClick={() => addApiKey(config)}
                                                        disabled={
                                                            !apiKeyDraft.trim()
                                                            || (
                                                                normalizeApiKeys(config).length >= MAX_API_KEYS
                                                                && !normalizeApiKeys(config).some(entry => entry.key === apiKeyDraft.trim())
                                                            )
                                                        }
                                                        className="ui-btn ui-btn-soft-action px-4"
                                                    >
                                                        {normalizeApiKeys(config).some(entry => entry.key === apiKeyDraft.trim()) ? "保存" : "添加"}
                                                    </button>
                                                </div>
                                                {normalizeApiKeys(config).length >= MAX_API_KEYS && (
                                                    <span className="menu-desc ml-1">已保存 5 个 Key：点击上方 Key 修改或覆盖，删除一个后可新增。</span>
                                                )}
                                            </div>
                                        </div>

                                        <div className="flex flex-col gap-2">
                                            <label className="menu-desc ml-1">模型（最多保存 3 个，点击切换当前使用）</label>
                                            <div className="flex flex-wrap gap-2">
                                                {normalizeSavedModels(config).map(model => {
                                                    const active = model === config.defaultModel;
                                                    return (
                                                        <div
                                                            key={model}
                                                            className={`inline-flex items-center gap-1 rounded-full border py-1 pl-3 pr-2 text-xs ${active ? "border-slate-500 bg-slate-500 text-white" : "border-gray-200 bg-white text-gray-700"}`}
                                                        >
                                                            <button
                                                                type="button"
                                                                onClick={() => updateConfig(config.id, { defaultModel: model })}
                                                                className="max-w-[180px] truncate"
                                                                title={model}
                                                            >
                                                                {model}
                                                            </button>
                                                            {active && <Check size={12} />}
                                                            <button
                                                                type="button"
                                                                onClick={() => removeSavedModel(config, model)}
                                                                aria-label={`删除模型 ${model}`}
                                                                className={active ? "text-white/70 hover:text-white" : "text-gray-400 hover:text-gray-700"}
                                                            >
                                                                <X size={12} />
                                                            </button>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                            {fetched.length > 0 && (
                                                <div className="flex flex-col gap-2">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            if (modelPickerOpen) setModelSearch("");
                                                            setModelPickerOpen(open => !open);
                                                        }}
                                                        className="ui-select flex items-center justify-between gap-2 text-left"
                                                        aria-expanded={modelPickerOpen}
                                                    >
                                                        <span className="truncate">从拉取列表中选择并保存...</span>
                                                        <span className="flex shrink-0 items-center gap-2">
                                                            <span className="text-xs opacity-60">{filteredModels.length}/{fetched.length}</span>
                                                            <ChevronDown size={16} className={`transition-transform${modelPickerOpen ? " rotate-180" : ""}`} />
                                                        </span>
                                                    </button>
                                                    {modelPickerOpen && (
                                                        <div className="overflow-hidden rounded-xl border border-[var(--c-card-border)] bg-[var(--c-card)]">
                                                            <div className="relative border-b border-[var(--c-card-border)] p-2">
                                                                <Search size={15} className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 text-[var(--c-text)] opacity-50" />
                                                                <input
                                                                    type="search"
                                                                    value={modelSearch}
                                                                    onChange={(e) => setModelSearch(e.target.value)}
                                                                    placeholder={`搜索模型（共 ${fetched.length} 个）`}
                                                                    className="ui-input w-full pl-9"
                                                                />
                                                            </div>
                                                            <div className="max-h-[240px] overflow-y-auto py-1">
                                                                {filteredModels.map(m => (
                                                                    <button
                                                                        type="button"
                                                                        key={m}
                                                                        onClick={() => {
                                                                            addSavedModel(config, m);
                                                                            setModelPickerOpen(false);
                                                                            setModelSearch("");
                                                                        }}
                                                                        className="block w-full truncate px-3 py-2 text-left text-[13px] text-[var(--c-text)] hover:bg-[var(--c-input)]"
                                                                    >
                                                                        {m}
                                                                    </button>
                                                                ))}
                                                                {filteredModels.length === 0 && (
                                                                    <div className="px-3 py-2 text-[13px] text-[var(--c-text)] opacity-50">没有匹配的模型</div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                            {normalizeSavedModels(config).length < MAX_SAVED_MODELS ? (
                                                <div className="flex gap-2">
                                                    <input
                                                        type="text"
                                                        value={modelDraft}
                                                        onChange={(e) => setModelDraft(e.target.value)}
                                                        onKeyDown={(e) => {
                                                            if (e.key !== "Enter") return;
                                                            e.preventDefault();
                                                            addSavedModel(config, modelDraft);
                                                        }}
                                                        placeholder="输入模型名后回车保存"
                                                        className="ui-input flex-1"
                                                    />
                                                    <button
                                                        type="button"
                                                        onClick={() => addSavedModel(config, modelDraft)}
                                                        disabled={!modelDraft.trim()}
                                                        className="ui-btn ui-btn-soft-action px-4"
                                                    >
                                                        添加
                                                    </button>
                                                </div>
                                            ) : (
                                                <span className="menu-desc ml-1">已保存 3 个模型，删除一个后可再添加。</span>
                                            )}
                                        </div>

                                        <div className="flex gap-3 mt-1">
                                            <button
                                                onClick={() => fetchModels(config)}
                                                disabled={isFetching[config.id]}
                                                className="ui-btn ui-btn ui-btn-soft-action flex-1"
                                            >
                                                <RefreshCw size={16} className={isFetching[config.id] ? "animate-spin" : ""} />
                                                {isFetching[config.id] ? "拉取中..." : "拉取模型列表"}
                                            </button>

                                            <button
                                                onClick={() => testConnection(config)}
                                                disabled={isTesting[config.id]}
                                                className="ui-btn ui-btn ui-btn-success flex-1"
                                            >
                                                <Rss size={16} className={isTesting[config.id] ? "animate-spin" : ""} />
                                                {isTesting[config.id] ? "测试中..." : "测试连接"}
                                            </button>
                                        </div>

                                        {testResult[config.id] && testResult[config.id].message && (
                                            <Alert variant={testResult[config.id].success ? "success" : "danger"}>
                                                <AlertCircle size={16} className="mt-[2px] shrink-0" />
                                                <span className="break-all leading-[1.5]">{testResult[config.id].message}</span>
                                            </Alert>
                                        )}

                                        <div
                                            className="ui-toggle-row mt-2 overflow-visible"
                                            style={{ display: "block", position: "relative", height: "auto", flexShrink: 0, padding: "14px 76px 14px 16px" }}
                                        >
                                            <span className="menu-label font-medium">启用原生工具调用</span>
                                            <span className="menu-desc whitespace-normal break-words leading-[1.45]">
                                                开启后自动选择该服务商可用的原生工具格式（当前：{getNativeToolProtocolLabel(config)}）；关闭后使用文本动作协议。
                                            </span>
                                            <span style={{ position: "absolute", top: 0, bottom: 0, right: 16, display: "flex", alignItems: "center" }}>
                                                <Toggle
                                                    checked={config.enableNativeTools !== false}
                                                    onChange={(v) => updateConfig(config.id, { enableNativeTools: v })}
                                                />
                                            </span>
                                        </div>

                                        <div className="ui-toggle-row mt-2">
                                            <span className="menu-label font-medium">启用图像识别</span>
                                            <Toggle checked={config.enableImageRecognition} onChange={(v) => updateConfig(config.id, { enableImageRecognition: v })} />
                                        </div>

                                        <div className="ui-toggle-row mt-2">
                                            <span className="flex min-w-0 flex-col">
                                                <span className="menu-label font-medium">防胡言乱语</span>
                                                <span className="menu-desc">防止没有用户输入时胡言乱语</span>
                                            </span>
                                            <Toggle
                                                checked={config.preventEmptyGenerateRambling === true}
                                                onChange={(v) => updateConfig(config.id, { preventEmptyGenerateRambling: v })}
                                            />
                                        </div>

                                    </>
                                )
                            })()}
                        </div>
                    </div>
                </div>
            )}

            {pendingImport && (
                <div className="modal-overlay" onClick={() => setPendingImport(null)}>
                    <div
                        className="modal-dialog"
                        style={{ width: "86%", maxWidth: 340, padding: 18, gap: 12 }}
                        onClick={(event) => event.stopPropagation()}
                    >
                        <span className="modal-header-title">选择要导入的配置</span>
                        <div className="flex w-full items-center justify-between ts-12 text-[var(--c-text)]">
                            <span>已选 {importChecked.filter(Boolean).length} / {pendingImport.length}</span>
                            <button
                                type="button"
                                className="ui-link-btn"
                                onClick={() => {
                                    const all = importChecked.length > 0 && importChecked.every(Boolean);
                                    setImportChecked(pendingImport.map(() => !all));
                                }}
                            >
                                {importChecked.length > 0 && importChecked.every(Boolean) ? "取消全选" : "全选"}
                            </button>
                        </div>
                        <div className="flex w-full max-h-[46vh] flex-col gap-2 overflow-y-auto">
                            {pendingImport.map((item, index) => (
                                <label
                                    key={item.id}
                                    className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] p-[8px_10px]"
                                    style={{ background: "var(--c-input)", border: "1px solid var(--c-input-border)" }}
                                >
                                    <input
                                        type="checkbox"
                                        checked={Boolean(importChecked[index])}
                                        onChange={(event) => {
                                            const next = [...importChecked];
                                            next[index] = event.target.checked;
                                            setImportChecked(next);
                                        }}
                                        className="shrink-0 accent-[var(--c-icon-active)]"
                                    />
                                    <div className="min-w-0 flex flex-1 flex-col">
                                        <span className="truncate ts-13 font-medium text-[var(--c-text-title)]">{item.name}</span>
                                        <span className="menu-desc truncate">{item.defaultModel || item.provider || "未设置模型"}</span>
                                    </div>
                                </label>
                            ))}
                        </div>
                        <div className="flex w-full gap-3">
                            <button type="button" className="ui-btn flex-1" onClick={() => setPendingImport(null)}>取消</button>
                            <button
                                type="button"
                                className="ui-btn ui-btn-primary flex-1"
                                onClick={confirmImport}
                                disabled={!importChecked.some(Boolean)}
                            >导入</button>
                        </div>
                    </div>
                </div>
            )}

            {confirmDeleteId && (
                <ConfirmDialog
                    title="确认删除？"
                    message="删除配置后无法恢复。是否继续？"
                    icon={AlertCircle}
                    variant="danger"
                    confirmLabel="确认删除"
                    cancelLabel="取消"
                    onConfirm={() => {
                        removeConfig(confirmDeleteId);
                        setConfirmDeleteId(null);
                    }}
                    onCancel={() => setConfirmDeleteId(null)}
                />
            )}
        </div>
    );
}
