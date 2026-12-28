"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Brain, CloudSun, Filter, HeartPulse, Map, MoreHorizontal, Sparkles, Trash2 } from "lucide-react";
import { MemoryBankPage } from "./memory/memory-bank-page";
import { VnAssetPage } from "./vn/vn-asset-page";
import { WeatherResourcePage } from "./weather/weather-resource-page";
import { loadCharacters } from "@/lib/character-storage";
import { PageShell } from "./ui/page-shell";
import { FeaturedCard, type FeaturedCardItem } from "./ui/card-grid";
import { BINDING_ACCENTS, CONTENT_APP_ACCENTS } from "@/lib/ui-accent-colors";

export type ResourceSubPage = "main" | "memory" | "vn_assets" | "weather";
type MemoryView = "list" | "detail" | "settings";
/** 资源库里的条目：前两项是独立 App（交给桌面壳打开），其余是本应用内的子页。 */
type ResourceTarget = "world_state" | "emotion" | "weather" | "memory" | "vn_assets";

const RESOURCE_MENU: (Omit<FeaturedCardItem, "onClick"> & { target: ResourceTarget })[] = [
    {
        id: "world_state",
        icon: Map,
        label: "世界动态",
        desc: "天气、时间线与世界状态",
        iconColor: "var(--c-icon-blue)",
        glassIcon: "world-state",
        target: "world_state",
    },
    {
        id: "weather",
        icon: CloudSun,
        label: "天气",
        desc: "现实城市天气与角色绑定",
        iconColor: "var(--c-icon-amber)",
        target: "weather",
    },
    {
        id: "emotion",
        icon: HeartPulse,
        label: "情绪系统",
        desc: "此刻的情绪与驱力",
        iconColor: "var(--c-icon-teal)",
        glassIcon: "emotion",
        target: "emotion",
    },
    {
        id: "memory",
        icon: Brain,
        label: "记忆库",
        desc: "角色记忆档案",
        iconColor: BINDING_ACCENTS.memory,
        glassIcon: "memory",
        target: "memory",
    },
    {
        id: "vn_assets",
        icon: Sparkles,
        label: "漫卷资源",
        desc: "场景与角色立绘",
        iconColor: CONTENT_APP_ACCENTS.vn,
        glassIcon: "vn-assets",
        target: "vn_assets",
    },
];

export function PhoneResourcesApp({
    onClose,
    onNotice,
    initialPage,
    onOpenApp,
}: {
    onClose: () => void;
    onNotice?: (msg: string) => void;
    initialPage?: ResourceSubPage;
    /** 打开其它独立 App（世界动态 / 情绪系统）；由桌面壳注入。 */
    onOpenApp?: (app: "world_state" | "emotion") => void;
}) {
    const [currentPage, setCurrentPage] = useState<ResourceSubPage>(initialPage ?? "main");
    const [memoryView, setMemoryView] = useState<MemoryView>("list");
    const [prevMemoryView, setPrevMemoryView] = useState<MemoryView>("list");
    const [memoryCharId, setMemoryCharId] = useState<string>("");
    const [memoryCharName, setMemoryCharName] = useState<string>("");
    const [memoryFilterOpen, setMemoryFilterOpen] = useState(false);
    const [memoryFilterState, setMemoryFilterState] = useState({ visible: false, activeCount: 0, bulkDeleteVisible: false, bulkSelecting: false });
    const [memoryBulkDeleteRequest, setMemoryBulkDeleteRequest] = useState(0);
    /** 记忆页内部的子视图返回拦截（如类别详情返回类别卡片页）。 */
    const memoryBackInterceptor = useRef<(() => boolean) | null>(null);
    const registerMemoryBackInterceptor = useCallback((handler: (() => boolean) | null) => {
        memoryBackInterceptor.current = handler;
    }, []);
    /** 记忆页是否处于类别详情等内部子视图：是则隐藏外层标题栏。 */
    const [memorySubViewOpen, setMemorySubViewOpen] = useState(false);

    const handleMemoryFilterOpenChange = useCallback((open: boolean) => {
        setMemoryFilterOpen(open);
    }, []);

    const handleMemoryFilterStateChange = useCallback((state: { visible: boolean; activeCount: number; bulkDeleteVisible: boolean; bulkSelecting: boolean }) => {
        setMemoryFilterState(state);
    }, []);

    useEffect(() => {
        if (initialPage) setCurrentPage(initialPage);
    }, [initialPage]);

    const handleBack = () => {
        setMemoryFilterOpen(false);
        // 记忆页内部的类别详情先自行返回上一级，避免侧滑/返回键直接跳回角色选择页。
        if (currentPage === "memory" && memoryBackInterceptor.current?.()) return;
        if (currentPage === "memory") {
            if (memoryView === "settings") {
                setMemoryView(prevMemoryView);
            } else if (memoryView === "detail") {
                setMemoryView("list");
            } else {
                setCurrentPage("main");
                setMemoryView("list");
                setMemoryCharId("");
                setMemoryCharName("");
            }
        } else if (currentPage === "vn_assets") {
            setCurrentPage("main");
        } else if (currentPage !== "main") {
            setCurrentPage("main");
        } else {
            onClose();
        }
    };

    const handleSelectChar = (charId: string) => {
        const chars = loadCharacters();
        const char = chars.find(c => c.id === charId);
        setMemoryCharId(charId);
        setMemoryCharName(char?.name ?? "");
        setMemoryView("detail");
    };

    const title = currentPage === "main" ? "资源库"
        : currentPage === "memory"
            ? (memoryView === "settings" ? "记忆设置"
                : memoryView === "detail" ? (memoryCharName || "记忆详情")
                    : "记忆库")
            : currentPage === "vn_assets" ? "漫卷资源"
                : currentPage === "weather" ? "天气"
                    : "资源库";

    const showSettingsIcon = currentPage === "memory" && memoryView !== "settings";
    const showMemoryFilterIcon = currentPage === "memory" && memoryView === "detail" && memoryFilterState.visible && !memoryFilterState.bulkSelecting;

    return (
        <PageShell
            title={title}
            onBack={handleBack}
            className={currentPage === "memory" && memoryView === "detail" ? "mem-detail" : undefined}
            hideHeader={currentPage === "memory" && memoryView === "detail" && memorySubViewOpen}
            rightAction={showSettingsIcon ? (
                <div className="memory-header-actions">
                    {showMemoryFilterIcon ? (
                        <button
                            onClick={() => setMemoryFilterOpen(true)}
                            className="page-back-btn memory-header-filter-btn"
                            type="button"
                            aria-label="筛选记忆来源"
                            title="筛选记忆来源"
                        >
                            <Filter size={20} strokeWidth={1.6} />
                            {memoryFilterState.activeCount > 0 ? (
                                <span className="memory-header-filter-badge">{memoryFilterState.activeCount}</span>
                            ) : null}
                        </button>
                    ) : null}
                    {memoryFilterState.bulkDeleteVisible && !memoryFilterState.bulkSelecting ? (
                        <button
                            onClick={() => {
                                setMemoryFilterOpen(false);
                                setMemoryBulkDeleteRequest(value => value + 1);
                            }}
                            className="page-back-btn memory-header-delete-btn"
                            type="button"
                            aria-label="批量删除短期记忆"
                            title="批量删除短期记忆"
                        >
                            <Trash2 size={19} strokeWidth={1.6} />
                        </button>
                    ) : null}
                    <button
                        onClick={() => { setMemoryFilterOpen(false); setPrevMemoryView(memoryView); setMemoryView("settings"); }}
                        className="page-back-btn"
                        type="button"
                        aria-label="更多"
                    >
                        <MoreHorizontal size={22} strokeWidth={1.5} />
                    </button>
                </div>
            ) : undefined}
        >
            <div
                className="flex-1 relative"
                style={{
                    overflowY: currentPage === "memory" && memoryView === "detail" ? "hidden" : "auto"
                }}
            >
                {currentPage === "main" && (
                    <div className="page-menu">
                        <div>
                            <h3 className="settings-menu-section-title">Resources</h3>
                            <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 12 }}>
                                {RESOURCE_MENU.map(({ target, ...item }) => (
                                    <FeaturedCard
                                        key={item.id}
                                        item={{
                                            ...item,
                                            onClick: () => {
                                                if (target === "world_state" || target === "emotion") {
                                                    onOpenApp?.(target);
                                                    return;
                                                }
                                                setCurrentPage(target);
                                            },
                                        }}
                                    />
                                ))}
                            </div>
                        </div>
                    </div>
                )}

                {currentPage === "vn_assets" && (
                    <VnAssetPage onNotice={onNotice} />
                )}

                {currentPage === "weather" && (
                    <WeatherResourcePage onNotice={onNotice} />
                )}

                {currentPage === "memory" && (
                    <MemoryBankPage
                        view={memoryView}
                        selectedCharId={memoryCharId}
                        onSelectChar={handleSelectChar}
                        onNotice={onNotice}
                        filterOpen={memoryFilterOpen}
                        onFilterOpenChange={handleMemoryFilterOpenChange}
                        onFilterStateChange={handleMemoryFilterStateChange}
                        bulkDeleteRequest={memoryBulkDeleteRequest}
                        onBackInterceptor={registerMemoryBackInterceptor}
                        onSubViewChange={setMemorySubViewOpen}
                    />
                )}
            </div>
        </PageShell>
    );
}
