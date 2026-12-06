"use client";

import { useState, useEffect, useLayoutEffect, useCallback, useRef, createContext, type CSSProperties, type ReactNode } from "react";
import { Activity, Check, ChevronDown, ChevronRight, Clock, Database, FileText, Fingerprint, Globe, HardDrive, Image, Info, KeyRound, Laptop, Layers, Link2, Loader2, LogOut, MessageSquare, Mic, SlidersHorizontal, UserCircle, Wrench, X, CloudUpload } from "lucide-react";
import { ConfirmDialog } from "./ui/modal";
import { useAccount } from "@/lib/account-context";
import { isSelfHostedModeEnabled } from "@/lib/self-hosting";
import { changeAccountPassword } from "@/lib/account-client";
import { ApiSettings } from "./settings/api-settings";
import { VoiceSettings } from "./settings/voice-settings";
import { ImageGenerationSettings } from "./settings/image-generation-settings";
import { PresetManager } from "./settings/preset-manager";
import { WorldBookManager } from "./settings/worldbook-manager";
import { RegexManager } from "./settings/regex-manager";
import { DataManagement } from "./settings/data-management";
import { UserIdentitySettings } from "./settings/user-identity";
import { AboutDeclaration } from "./settings/about-declaration";
import { BindingManager } from "./settings/binding-manager";
import { WeixinSettings } from "./settings/weixin-settings";
import { CloudServicesPage } from "./settings/cloud-services-setup";
import { ToolboxSettings } from "./settings/toolbox-settings";
import { FloatingSidebarAppsDialog, DEFAULT_SIDEBAR_APP_IDS } from "@/components/floating-sidebar";
import { ModerationCenter } from "./settings/moderation-center";
import { AgentComputerSettings } from "./settings/agent-computer-settings";
import { fetchIsAdmin } from "@/lib/moderation-client";
import { PageShell } from "./ui/page-shell";
import { CardGrid, FeaturedCard, type CardItem, type FeaturedCardItem } from "./ui/card-grid";
import { GlassIcon } from "./ui/glass-icon";
import { Toggle } from "./ui/form";
import { loadChatAppSettings, saveChatAppSettings } from "@/lib/chat-storage";
import { loadKeepAlive, saveKeepAlive } from "@/lib/weixin-storage";
import { BINDING_ACCENTS, CONTENT_APP_ACCENTS } from "@/lib/ui-accent-colors";

export const SettingsContext = createContext<{
    setSubpageTitle: (title: string | null) => void;
    setOverrideBack: (action: (() => void) | null) => void;
    setSubpageRightAction: (page: string, action: ReactNode | null) => void;
}>({ setSubpageTitle: () => { }, setOverrideBack: () => { }, setSubpageRightAction: () => { } });

type SettingsPageProps = {
    onClose: () => void;
    onNotice: (msg: string) => void;
};

type SubPage =
    | "main"
    | "api"
    | "voice"
    | "imageGeneration"
    | "presets"
    | "worldbook"
    | "regex"
    | "data"
    | "binding"
    | "identity"
    | "cloud"
    | "weixin"
    | "toolbox"
    | "agentComputer"
    | "moderation"
    | "about";

const SETTINGS_MENU = [
    { id: "api", icon: HardDrive, label: "API 设置", desc: "大模型接口", iconColor: BINDING_ACCENTS.api , glass: "api" },
    { id: "voice", icon: Mic, label: "语音 API", desc: "语音合成", iconColor: BINDING_ACCENTS.voice , glass: "voice" },
    { id: "imageGeneration", icon: Image, label: "图像生成 API", desc: "模型、参考图与提示词", iconColor: CONTENT_APP_ACCENTS.moments , glass: "image-generation" },
    { id: "presets", icon: Fingerprint, label: "预设", desc: "角色预设", iconColor: BINDING_ACCENTS.preset , glass: "presets" },
    { id: "worldbook", icon: Globe, label: "世界书", desc: "世界观设定", iconColor: BINDING_ACCENTS.worldBook , glass: "worldbook" },
    { id: "regex", icon: Database, label: "正则规则", desc: "文本替换", iconColor: BINDING_ACCENTS.regex , glass: "regex" },
    { id: "data", icon: Layers, label: "数据管理", desc: "导入导出", iconColor: BINDING_ACCENTS.api , glass: "data" },
    { id: "binding", icon: Link2, label: "配置绑定", desc: "管理全局默认、角色与应用的配置绑定关系", iconColor: BINDING_ACCENTS.identity , glass: "binding" },
    { id: "cloud", icon: CloudUpload, label: "云服务部署", desc: "备份 / 微信 / 推送一站配置", iconColor: BINDING_ACCENTS.api , glass: "" },
    { id: "weixin", icon: MessageSquare, label: "微信接入", desc: "iLink Bot", iconColor: CONTENT_APP_ACCENTS.chat , glass: "weixin" },
    { id: "toolbox", icon: Wrench, label: "聊天工具箱", desc: "外部工具调用", iconColor: BINDING_ACCENTS.voice , glass: "toolbox" },
    { id: "agentComputer", icon: Laptop, label: "角色电脑", desc: "云端小电脑（自部署）", iconColor: BINDING_ACCENTS.memory , glass: "agent-computer" },
    { id: "identity", icon: UserCircle, label: "用户身份", desc: "个人信息", iconColor: BINDING_ACCENTS.identity , glass: "identity" },
    { id: "about", icon: Info, label: "关于与声明", desc: "版本与协议", iconColor: BINDING_ACCENTS.memory , glass: "about" },
] as const;

// ── 设置首页分组折叠：默认全部展开，用户手动折叠后写入 localStorage 并继续记忆 ──
type HomeSectionKey = "apiConfig" | "dataRules" | "imageGeneration" | "connections" | "runtime" | "moderation" | "tools" | "user";

// v2：默认从"全部折叠"改为"全部展开"，旧键作废一次，之后继续按用户操作记忆
const HOME_SECTIONS_STORAGE_KEY = "ai_phone_settings_home_sections_collapsed_v2";
const DEFAULT_HOME_SECTIONS: Record<HomeSectionKey, boolean> = {
    apiConfig: false,
    dataRules: false,
    imageGeneration: false,
    connections: false,
    runtime: false,
    moderation: false,
    tools: false,
    user: false,
};

function loadHomeSections(): Record<HomeSectionKey, boolean> {
    if (typeof window === "undefined") return DEFAULT_HOME_SECTIONS;
    try {
        const raw = window.localStorage.getItem(HOME_SECTIONS_STORAGE_KEY);
        if (!raw) return DEFAULT_HOME_SECTIONS;
        return { ...DEFAULT_HOME_SECTIONS, ...(JSON.parse(raw) as Partial<Record<HomeSectionKey, boolean>>) };
    } catch {
        return DEFAULT_HOME_SECTIONS;
    }
}

function CollapsibleHomeSection({
    title,
    collapsed,
    onToggle,
    className,
    extra,
    children,
}: {
    title: string;
    collapsed: boolean;
    onToggle: () => void;
    className?: string;
    extra?: ReactNode;
    children: ReactNode;
}) {
    return (
        <div className={`settings-home-section${className ? ` ${className}` : ""}`}>
            <div
                className="flex w-full cursor-pointer items-center gap-2"
                role="button"
                tabIndex={0}
                aria-expanded={!collapsed}
                onClick={onToggle}
                onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onToggle();
                    }
                }}
            >
                <h3 className="settings-menu-section-title min-w-0">{title}</h3>
                {extra ? <span onClick={(event) => event.stopPropagation()}>{extra}</span> : null}
                <ChevronDown size={16} className={`ml-auto shrink-0 ${collapsed ? "-rotate-90" : ""}`} />
            </div>
            {!collapsed && children}
        </div>
    );
}

const realtimeIconStyle = {
    "--icon-color": CONTENT_APP_ACCENTS.calendar,
} as CSSProperties;

const keepAliveIconStyle = {
    "--icon-color": CONTENT_APP_ACCENTS.chat,
} as CSSProperties;

const promptViewerIconStyle = {
    "--icon-color": BINDING_ACCENTS.preset,
} as CSSProperties;

const quickActionIconStyle = {
    "--icon-color": BINDING_ACCENTS.worldBook,
} as CSSProperties;

const accountIconStyle = {
    "--icon-color": BINDING_ACCENTS.identity,
} as CSSProperties;

const passwordIconStyle = {
    "--icon-color": BINDING_ACCENTS.api,
} as CSSProperties;

const logoutIconStyle = {
    "--icon-color": "var(--c-danger)",
} as CSSProperties;

export function PhoneSettingsApp({ onClose, onNotice }: SettingsPageProps) {
    const [currentPage, setCurrentPage] = useState<SubPage>("main");
    const [subpageTitle, setSubpageTitle] = useState<string | null>(null);
    const [subpageRightActions, setSubpageRightActions] = useState<Record<string, ReactNode>>({});
    const [overrideBack, setOverrideBack] = useState<(() => void) | null>(null);
    const [timeAware, setTimeAware] = useState(true);
    const [promptViewerEnabled, setPromptViewerEnabled] = useState(false);
    const [quickActionEnabled, setQuickActionEnabled] = useState(false);
    const [miniPhoneEnabled, setMiniPhoneEnabled] = useState(false);
    const [roleplayDiscussionEnabled, setRoleplayDiscussionEnabled] = useState(false);
    const [floatingDockEnabled, setFloatingDockEnabled] = useState(false);
    const [floatingDockSheetOpen, setFloatingDockSheetOpen] = useState(false);
    const [floatingSidebarEnabled, setFloatingSidebarEnabled] = useState(false);
    const [floatingSidebarAppIds, setFloatingSidebarAppIds] = useState<string[]>([]);
    const [floatingSidebarPickerOpen, setFloatingSidebarPickerOpen] = useState(false);
    const [keepAlive, setKeepAlive] = useState(false);
    // 设置首页各分组的折叠状态（默认展开，操作后记忆）
    const [homeSections, setHomeSections] = useState<Record<HomeSectionKey, boolean>>(loadHomeSections);
    const toggleHomeSection = (key: HomeSectionKey) => {
        setHomeSections((prev) => {
            const next = { ...prev, [key]: !prev[key] };
            try {
                window.localStorage.setItem(HOME_SECTIONS_STORAGE_KEY, JSON.stringify(next));
            } catch {
                // 存储不可用时仅保留本次会话状态
            }
            return next;
        });
    };
    // 角色电脑：施工中弹窗（返回 / 仍要看看）
    const pageBodyRef = useRef<HTMLDivElement | null>(null);

    // ── 账号：显示当前登录 / 修改密码 / 退出登录 ──
    const selfHostedMode = isSelfHostedModeEnabled();
    const { account, logout } = useAccount();
    const [pwdModalOpen, setPwdModalOpen] = useState(false);
    const [oldPwd, setOldPwd] = useState("");
    const [newPwd, setNewPwd] = useState("");
    const [confirmPwd, setConfirmPwd] = useState("");
    const [pwdBusy, setPwdBusy] = useState(false);
    const [pwdError, setPwdError] = useState("");
    const [confirmLogout, setConfirmLogout] = useState(false);
    const [accountSheetOpen, setAccountSheetOpen] = useState(false);

    // ── 管理中心入口：仅 role=admin 的账号可见 ──
    const [isAdmin, setIsAdmin] = useState(false);
    useEffect(() => {
        if (selfHostedMode || !account) return;
        let cancelled = false;
        void fetchIsAdmin().then(result => { if (!cancelled) setIsAdmin(result); });
        return () => { cancelled = true; };
    }, [selfHostedMode, account]);

    const closePwdModal = () => {
        if (pwdBusy) return;
        setPwdModalOpen(false);
        setOldPwd("");
        setNewPwd("");
        setConfirmPwd("");
        setPwdError("");
    };

    const handleChangePassword = async () => {
        if (pwdBusy) return;
        if (!oldPwd || !newPwd) { setPwdError("请填写当前密码和新密码。"); return; }
        if (newPwd.length < 6) { setPwdError("新密码至少需要 6 位。"); return; }
        if (newPwd !== confirmPwd) { setPwdError("两次输入的新密码不一致。"); return; }
        setPwdBusy(true);
        setPwdError("");
        try {
            const result = await changeAccountPassword({ oldPassword: oldPwd, newPassword: newPwd });
            if (!result.ok) { setPwdError(result.error || "修改失败。"); return; }
            setPwdModalOpen(false);
            setOldPwd("");
            setNewPwd("");
            setConfirmPwd("");
            onNotice("密码已修改");
        } finally {
            setPwdBusy(false);
        }
    };

    const handleCopyUsername = () => {
        if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(account.username).then(() => onNotice("用户名已复制"));
        } else {
            onNotice(`用户名：${account.username}`);
        }
    };

    const defaultTitle = currentPage === "main"
        ? "设置"
        : currentPage === "api" || currentPage === "voice" || currentPage === "imageGeneration" || currentPage === "presets" || currentPage === "worldbook" || currentPage === "regex" || currentPage === "identity"
            ? ""
            : currentPage === "moderation"
                ? "管理中心"
                : SETTINGS_MENU.find(m => m.id === currentPage)?.label || "设置";
    const title = subpageTitle || defaultTitle;

    const setSubpageRightAction = useCallback((page: string, action: ReactNode | null) => {
        setSubpageRightActions(prev => {
            if (action === null) {
                const next = { ...prev };
                delete next[page];
                return next;
            }
            return { ...prev, [page]: action };
        });
    }, []);

    const handleBack = () => {
        if (overrideBack) {
            overrideBack();
        } else if (currentPage !== "main") {
            setCurrentPage("main");
            setSubpageTitle(null);
            setOverrideBack(null);
        } else {
            onClose();
        }
    };

    const makeCardItem = (item: typeof SETTINGS_MENU[number]): CardItem => ({
        id: item.id,
        icon: item.icon,
        label: item.label,
        desc: item.desc,
        iconColor: item.iconColor,
        glassIcon: item.glass,
        onClick: () => {
            // 施工中：角色电脑先弹提示，可选择仍要看看
            setCurrentPage(item.id as SubPage);
        },
    });

    const handleTimeAwareChange = useCallback((next: boolean) => {
        setTimeAware(next);
        saveChatAppSettings({ ...loadChatAppSettings(), timeAware: next });
        onNotice(next ? "已开启全局真实时间感知" : "已关闭全局真实时间感知");
    }, [onNotice]);

    const handlePromptViewerChange = useCallback((next: boolean) => {
        setPromptViewerEnabled(next);
        saveChatAppSettings({ ...loadChatAppSettings(), promptViewerEnabled: next });
        onNotice(next ? "已开启提示词查看器" : "已关闭提示词查看器");
    }, [onNotice]);

    const handleQuickActionChange = useCallback((next: boolean) => {
        setQuickActionEnabled(next);
        saveChatAppSettings({ ...loadChatAppSettings(), quickActionEnabled: next });
        onNotice(next ? "已开启快捷操作" : "已关闭快捷操作");
    }, [onNotice]);

    const handleMiniPhoneChange = useCallback((next: boolean) => {
        setMiniPhoneEnabled(next);
        saveChatAppSettings({ ...loadChatAppSettings(), miniPhoneEnabled: next });
        onNotice(next ? "已开启侧边小手机" : "已关闭侧边小手机");
    }, [onNotice]);

    const handleFloatingDockChange = useCallback((next: boolean) => {
        setFloatingDockEnabled(next);
        saveChatAppSettings({ ...loadChatAppSettings(), floatingDockEnabled: next });
        onNotice(next ? "已开启悬浮球贴边收拢" : "已关闭悬浮球贴边收拢");
    }, [onNotice]);

    const handleFloatingSidebarChange = useCallback((next: boolean) => {
        setFloatingSidebarEnabled(next);
        const current = loadChatAppSettings();
        const appIds = Array.isArray(current.floatingSidebarAppIds) && current.floatingSidebarAppIds.length > 0
            ? current.floatingSidebarAppIds
            : floatingSidebarAppIds.length > 0
                ? floatingSidebarAppIds
                : DEFAULT_SIDEBAR_APP_IDS;
        setFloatingSidebarAppIds(appIds);
        saveChatAppSettings({ ...current, floatingSidebarEnabled: next, floatingSidebarAppIds: appIds });
        onNotice(next ? "已开启悬浮侧边栏" : "已关闭悬浮侧边栏");
    }, [floatingSidebarAppIds, onNotice]);

    const handleFloatingSidebarAppsChange = useCallback((next: string[]) => {
        setFloatingSidebarAppIds(next);
        saveChatAppSettings({ ...loadChatAppSettings(), floatingSidebarAppIds: next });
    }, []);

    const handleKeepAliveChange = useCallback((next: boolean) => {
        setKeepAlive(next);
        saveKeepAlive(next);
        // use-weixin-bridge 监听这个事件来起停保活（与微信 Bot 的启用状态无关）
        window.dispatchEvent(new CustomEvent("weixin-config-changed"));
        onNotice(next ? "已开启后台保活" : "已关闭后台保活");
    }, [onNotice]);

    const imageGenerationItem = SETTINGS_MENU.find(i => i.id === "imageGeneration")!;
    const imageGenerationFeaturedItem: FeaturedCardItem = {
        id: imageGenerationItem.id,
        icon: imageGenerationItem.icon,
        label: imageGenerationItem.label,
        desc: imageGenerationItem.desc,
        iconColor: imageGenerationItem.iconColor,
        glassIcon: imageGenerationItem.glass,
        onClick: () => setCurrentPage("imageGeneration"),
    };

    const cloudItem = SETTINGS_MENU.find(i => i.id === "cloud")!;
    const cloudFeaturedItem: FeaturedCardItem = {
        id: cloudItem.id,
        icon: cloudItem.icon,
        label: cloudItem.label,
        desc: cloudItem.desc,
        iconColor: cloudItem.iconColor,
        onClick: () => setCurrentPage("cloud"),
    };

    const agentComputerItem = SETTINGS_MENU.find(i => i.id === "agentComputer")!;
    const agentComputerFeaturedItem: FeaturedCardItem = {
        id: agentComputerItem.id,
        icon: agentComputerItem.icon,
        label: agentComputerItem.label,
        desc: agentComputerItem.desc,
        iconColor: agentComputerItem.iconColor,
        glassIcon: agentComputerItem.glass,
        onClick: () => setCurrentPage("agentComputer"),
    };

    const bindingItem = SETTINGS_MENU.find(i => i.id === "binding")!;
    const bindingFeaturedItem: FeaturedCardItem = {
        id: bindingItem.id,
        icon: bindingItem.icon,
        label: bindingItem.label,
        desc: bindingItem.desc,
        iconColor: bindingItem.iconColor,
        glassIcon: bindingItem.glass,
        onClick: () => setCurrentPage("binding"),
    };

    const renderSubPage = () => {
        switch (currentPage) {
            case "api":
                return <ApiSettings />;
            case "voice":
                return <VoiceSettings />;
            case "imageGeneration":
                return <ImageGenerationSettings />;
            case "presets":
                return <PresetManager isActive />;
            case "worldbook":
                return <WorldBookManager isActive />;
            case "regex":
                return <RegexManager isActive />;
            case "data":
                return <DataManagement onNotice={onNotice} />;
            case "binding":
                return <BindingManager />;
            case "cloud":
                return <CloudServicesPage />;
            case "weixin":
                return <WeixinSettings onOpenCloudServices={() => setCurrentPage("cloud")} />;
            case "toolbox":
                return <ToolboxSettings />;
            case "agentComputer":
                return <AgentComputerSettings onNotice={onNotice} />;
            case "moderation":
                return <ModerationCenter onNotice={onNotice} />;
            case "identity":
                return <UserIdentitySettings />;
            case "about":
                return <AboutDeclaration />;
            default:
                return null;
        }
    };

    useLayoutEffect(() => {
        pageBodyRef.current?.scrollTo({ top: 0, left: 0, behavior: "auto" });
    }, [currentPage]);

    // Check for pending mascot navigation mode on mount (stored by desktop-shell)
    useEffect(() => {
        const pending = sessionStorage.getItem("mascot-settings-mode");
        if (pending) {
            sessionStorage.removeItem("mascot-settings-mode");
            if (SETTINGS_MENU.some(m => m.id === pending)) {
                setCurrentPage(pending as SubPage);
            }
        }
    }, []);

    useEffect(() => {
        const settings = loadChatAppSettings();
        setTimeAware(settings.timeAware !== false);
        setPromptViewerEnabled(settings.promptViewerEnabled === true);
        setQuickActionEnabled(settings.quickActionEnabled === true);
        setMiniPhoneEnabled(settings.miniPhoneEnabled === true);
        setFloatingDockEnabled(settings.floatingDockEnabled === true);
        setFloatingSidebarEnabled(settings.floatingSidebarEnabled === true);
        setFloatingSidebarAppIds(Array.isArray(settings.floatingSidebarAppIds) ? settings.floatingSidebarAppIds : DEFAULT_SIDEBAR_APP_IDS);
        setRoleplayDiscussionEnabled(settings.roleplayDiscussionEnabled === true);
        setKeepAlive(loadKeepAlive());
    }, []);

    // Listen for mascot navigation mode (e.g. jump to worldbook/regex tab)
    useEffect(() => {
        const onMode = (e: Event) => {
            const { mode } = (e as CustomEvent).detail ?? {};
            if (mode && SETTINGS_MENU.some(m => m.id === mode)) {
                setCurrentPage(mode as SubPage);
            }
        };
        window.addEventListener("mascot-navigate-mode", onMode);
        return () => window.removeEventListener("mascot-navigate-mode", onMode);
    }, []);

    // Listen for internal settings tab navigation (e.g. mascot "修改绑定" button)
    useEffect(() => {
        const onNav = (e: Event) => {
            const { page } = (e as CustomEvent).detail ?? {};
            if (page) setCurrentPage(page as SubPage);
        };
        window.addEventListener("settings-navigate", onNav);
        return () => window.removeEventListener("settings-navigate", onNav);
    }, []);

    return (
        <SettingsContext.Provider value={{ setSubpageTitle, setOverrideBack, setSubpageRightAction }}>
            <PageShell title={title} onBack={handleBack} rightAction={currentPage !== "main" ? subpageRightActions[currentPage] : undefined} bodyRef={pageBodyRef}>
                {currentPage === "main" && (
                    <div className="page-menu settings-main-menu">
                        {!selfHostedMode && (
                            <button type="button" className="settings-account-card" onClick={() => setAccountSheetOpen(true)}>
                                <span className="settings-account-avatar"><GlassIcon name="account" /></span>
                                <span className="settings-account-copy">
                                    <span className="settings-account-name">{account.displayName || account.username}</span>
                                    <span className="settings-account-sub">账号、密码与登录</span>
                                </span>
                                <ChevronRight size={18} className="settings-account-chevron" />
                            </button>
                        )}
                        <CollapsibleHomeSection title="API Config" collapsed={homeSections.apiConfig} onToggle={() => toggleHomeSection("apiConfig")}>
                            <div className="mt-[10px]">
                                <CardGrid items={SETTINGS_MENU.filter(item => ["api", "voice"].includes(item.id)).map(makeCardItem)} />
                            </div>
                        </CollapsibleHomeSection>
                        <CollapsibleHomeSection
                            title="Data & Rules"
                            className="settings-data-rules-section"
                            collapsed={homeSections.dataRules}
                            onToggle={() => toggleHomeSection("dataRules")}
                        >
                            <div className="mt-[10px] flex flex-col gap-3">
                                <CardGrid
                                    items={SETTINGS_MENU.filter(item => ["presets", "worldbook", "regex", "data"].includes(item.id)).map(makeCardItem)}
                                />
                                <FeaturedCard item={bindingFeaturedItem} />
                            </div>
                        </CollapsibleHomeSection>
                        <CollapsibleHomeSection
                            title="Image Generation"
                            className="settings-image-generation-section"
                            collapsed={homeSections.imageGeneration}
                            onToggle={() => toggleHomeSection("imageGeneration")}
                        >
                            <div className="mt-[10px]">
                                <FeaturedCard item={imageGenerationFeaturedItem} />
                            </div>
                        </CollapsibleHomeSection>
                        <CollapsibleHomeSection title="Connections" collapsed={homeSections.connections} onToggle={() => toggleHomeSection("connections")}>
                            <div className="mt-[10px]">
                                <FeaturedCard item={cloudFeaturedItem} />
                            </div>
                            <div className="mt-[10px]">
                                <CardGrid
                                    items={SETTINGS_MENU.filter(item => ["weixin", "toolbox"].includes(item.id)).map(makeCardItem)}
                                />
                            </div>
                            <div className="mt-[10px]">
                                <FeaturedCard item={agentComputerFeaturedItem} />
                            </div>
                        </CollapsibleHomeSection>
                        <CollapsibleHomeSection
                            title="Runtime"
                            className="settings-realtime-section"
                            collapsed={homeSections.runtime}
                            onToggle={() => toggleHomeSection("runtime")}
                        >
                            <div className="app-card card-featured settings-toggle-card">
                                <span className="card-icon card-icon-glass">
                                    <GlassIcon name="time-aware" />
                                </span>
                                <div className="card-featured-body">
                                    <div className="card-featured-label">真实时间感知</div>
                                    <div className="card-featured-desc">控制全局历史事件流中是否注入时间戳</div>
                                </div>
                                <Toggle checked={timeAware} onChange={handleTimeAwareChange} className="settings-toggle-control" />
                            </div>
                            <div className="app-card card-featured settings-toggle-card">
                                <span className="card-icon card-icon-glass">
                                    <GlassIcon name="keep-alive" />
                                </span>
                                <div className="card-featured-body">
                                    <div className="card-featured-label">后台保活</div>
                                    <div className="card-featured-desc">切到后台时尽量保持网页运行，主动消息与轮询不中断</div>
                                </div>
                                <Toggle checked={keepAlive} onChange={handleKeepAliveChange} className="settings-toggle-control" />
                            </div>
                        </CollapsibleHomeSection>
                        {isAdmin ? (
                            <CollapsibleHomeSection
                                title="Moderation"
                                className="settings-moderation-section"
                                collapsed={homeSections.moderation}
                                onToggle={() => toggleHomeSection("moderation")}
                            >
                                <div className="app-card card-featured settings-toggle-card" role="button" tabIndex={0} style={{ cursor: "pointer" }} onClick={() => setCurrentPage("moderation")}>
                                    <span className="card-icon card-icon-glass">
                                        <GlassIcon name="moderation" />
                                    </span>
                                    <div className="card-featured-body">
                                        <div className="card-featured-label">管理中心</div>
                                        <div className="card-featured-desc">举报队列、应用审核与用户封禁</div>
                                    </div>
                                    <ChevronRight size={18} className="settings-account-chevron" />
                                </div>
                            </CollapsibleHomeSection>
                        ) : null}
                        <CollapsibleHomeSection
                            title="Tools"
                            className="settings-tools-section"
                            collapsed={homeSections.tools}
                            onToggle={() => toggleHomeSection("tools")}
                            extra={
                                <button
                                    type="button"
                                    className="settings-tools-info-btn"
                                    onClick={() => setFloatingDockSheetOpen(true)}
                                    aria-label="悬浮球偏好设置"
                                    title="悬浮球偏好设置"
                                >
                                    <span className="settings-tools-info-circle">
                                        <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                            <path d="M15.32 18.27L15.10 19.19Q14.09 19.58 13.49 19.79Q12.89 20 12.10 20Q10.88 20 10.21 19.41Q9.53 18.81 9.53 17.90Q9.53 17.54 9.58 17.17Q9.63 16.80 9.74 16.33L10.58 13.37Q10.69 12.94 10.77 12.56Q10.84 12.18 10.84 11.86Q10.84 11.29 10.61 11.07Q10.37 10.85 9.71 10.85Q9.39 10.85 9.05 10.95Q8.71 11.05 8.46 11.14L8.69 10.23Q9.51 9.89 10.26 9.65Q11.01 9.41 11.69 9.41Q12.89 9.41 13.55 10Q14.20 10.58 14.20 11.52Q14.20 11.71 14.16 12.20Q14.11 12.69 13.99 13.09L13.16 16.05Q13.06 16.40 12.98 16.86Q12.89 17.32 12.89 17.55Q12.89 18.14 13.16 18.35Q13.42 18.57 14.07 18.57Q14.38 18.57 14.76 18.46Q15.15 18.35 15.32 18.27M15.54 5.87Q15.54 6.64 14.95 7.18Q14.37 7.73 13.54 7.73Q12.72 7.73 12.13 7.18Q11.54 6.64 11.54 5.87Q11.54 5.10 12.13 4.55Q12.72 4 13.54 4Q14.37 4 14.95 4.55Q15.54 5.10 15.54 5.87" />
                                        </svg>
                                    </span>
                                </button>
                            }
                        >
                            <div className="menu-group settings-tools-menu">
                                <div className="menu-item settings-tools-menu-item">
                                    <span className="card-icon card-icon-glass">
                                        <GlassIcon name="prompt-viewer" />
                                    </span>
                                    <span className="settings-tools-menu-copy">
                                        <span className="menu-label appearance-menu-item-label">提示词查看器</span>
                                        <span className="menu-desc settings-tools-menu-desc">开启后显示悬浮按钮，可查看当前提示词</span>
                                    </span>
                                    <span className="menu-right settings-tools-menu-toggle">
                                        <Toggle checked={promptViewerEnabled} onChange={handlePromptViewerChange} className="settings-toggle-control" />
                                    </span>
                                </div>
                                <div className="menu-item settings-tools-menu-item">
                                    <span className="card-icon card-icon-glass">
                                        <GlassIcon name="quick-action" />
                                    </span>
                                    <span className="settings-tools-menu-copy">
                                        <span className="menu-label appearance-menu-item-label">快捷操作</span>
                                        <span className="menu-desc settings-tools-menu-desc">快速切换 API 与世界书</span>
                                    </span>
                                    <span className="menu-right settings-tools-menu-toggle">
                                        <Toggle checked={quickActionEnabled} onChange={handleQuickActionChange} className="settings-toggle-control" />
                                    </span>
                                </div>
                                <div className="menu-item settings-tools-menu-item">
                                    <span className="card-icon card-icon-glass">
                                        <GlassIcon name="icons" />
                                    </span>
                                    <span className="settings-tools-menu-copy">
                                        <span className="menu-label appearance-menu-item-label">侧边小手机</span>
                                        <span className="menu-desc settings-tools-menu-desc">开启后显示悬浮按钮，点击打开聊天小窗</span>
                                    </span>
                                    <span className="menu-right settings-tools-menu-toggle">
                                        <Toggle checked={miniPhoneEnabled} onChange={handleMiniPhoneChange} className="settings-toggle-control" />
                                    </span>
                                </div>
                                <div className="menu-item settings-tools-menu-item">
                                    <span className="card-icon card-icon-glass"><GlassIcon name="agent-computer" /></span>
                                    <span className="settings-tools-menu-copy">
                                        <span className="menu-label appearance-menu-item-label">破壁聊天</span>
                                        <span className="menu-desc settings-tools-menu-desc">带着当前场景和模型聊角色扮演</span>
                                    </span>
                                    <span className="menu-right settings-tools-menu-toggle">
                                        <Toggle checked={roleplayDiscussionEnabled} onChange={next => {
                                            setRoleplayDiscussionEnabled(next);
                                            saveChatAppSettings({ ...loadChatAppSettings(), roleplayDiscussionEnabled: next });
                                        }} className="settings-toggle-control" />
                                    </span>
                                </div>
                                <div className="menu-item settings-tools-menu-item">
                                    <span className="card-icon card-icon-glass"><GlassIcon name="icons" /></span>
                                    <span
                                        className="settings-tools-menu-copy"
                                        role="button"
                                        tabIndex={0}
                                        style={{ cursor: "pointer" }}
                                        onClick={() => setFloatingSidebarPickerOpen(true)}
                                        onKeyDown={event => {
                                            if (event.key === "Enter" || event.key === " ") {
                                                event.preventDefault();
                                                setFloatingSidebarPickerOpen(true);
                                            }
                                        }}
                                    >
                                        <span className="menu-label appearance-menu-item-label">应用导航</span>
                                        <span className="menu-desc settings-tools-menu-desc">左侧可收起的快捷栏，点这里选择要放置的应用</span>
                                    </span>
                                    <span className="menu-right settings-tools-menu-toggle" style={{ display: "flex", alignItems: "center", gap: 2 }}>
                                        <button
                                            type="button"
                                            className="settings-tools-info-btn"
                                            onClick={() => setFloatingSidebarPickerOpen(true)}
                                            aria-label="选择侧边栏应用"
                                            title="选择侧边栏应用"
                                        >
                                            <ChevronRight size={17} className="text-[var(--c-icon)]" />
                                        </button>
                                        <Toggle checked={floatingSidebarEnabled} onChange={handleFloatingSidebarChange} className="settings-toggle-control" />
                                    </span>
                                </div>
                            </div>
                        </CollapsibleHomeSection>
                        <FloatingSidebarAppsDialog
                            open={floatingSidebarPickerOpen}
                            value={floatingSidebarAppIds}
                            onChange={handleFloatingSidebarAppsChange}
                            onClose={() => setFloatingSidebarPickerOpen(false)}
                        />
                        <CollapsibleHomeSection title="User" collapsed={homeSections.user} onToggle={() => toggleHomeSection("user")}>
                            <div className="mt-[10px]">
                                <CardGrid items={SETTINGS_MENU.filter(item => ["identity", "about"].includes(item.id)).map(makeCardItem)} />
                            </div>
                        </CollapsibleHomeSection>
                        {floatingDockSheetOpen && (
                            <div className="modal-overlay" data-ui="modal" onClick={() => setFloatingDockSheetOpen(false)}>
                                <div
                                    className="modal-dialog"
                                    data-ui="modal-dialog"
                                    style={{ width: "min(92%, 400px)", maxWidth: 400, maxHeight: "82vh", padding: 0, display: "flex", flexDirection: "column" }}
                                    onClick={(event) => event.stopPropagation()}
                                >
                                    <div
                                        className="modal-header"
                                        data-ui="modal-header"
                                        style={{ flexDirection: "row", justifyContent: "space-between", padding: "14px 16px", borderBottom: "0.5px solid var(--c-panel-border)" }}
                                    >
                                        <button type="button" className="modal-header-btn modal-header-btn-muted" onClick={() => setFloatingDockSheetOpen(false)} aria-label="关闭"><X size={18} /></button>
                                        <h3 className="modal-title">悬浮球设置</h3>
                                        <span style={{ width: 28 }} />
                                    </div>
                                    <div className="modal-body" data-ui="modal-body" style={{ padding: "16px", overflowY: "auto" }}>
                                        <div className="menu-group">
                                            <div className="menu-item settings-tools-menu-item">
                                                <span className="card-icon card-icon-glass">
                                                    <SlidersHorizontal size={20} strokeWidth={1.8} />
                                                </span>
                                                <span className="settings-tools-menu-copy">
                                                    <span className="menu-label appearance-menu-item-label">贴边半透明收拢模式</span>
                                                </span>
                                                <span className="menu-right settings-tools-menu-toggle">
                                                    <Toggle checked={floatingDockEnabled} onChange={handleFloatingDockChange} className="settings-toggle-control" />
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}
                        {accountSheetOpen && (
                            <div className="modal-overlay modal-overlay-bottom" data-ui="modal" onClick={() => setAccountSheetOpen(false)}>
                                <div className="modal-sheet" data-ui="modal-sheet" onClick={event => event.stopPropagation()}>
                                    <div className="modal-header" data-ui="modal-header">
                                        <button className="modal-header-btn modal-header-btn-muted" onClick={() => setAccountSheetOpen(false)}><X size={18} /></button>
                                        <h3 className="modal-title">账号</h3>
                                        <span style={{ width: 44 }} />
                                    </div>
                                    <div className="modal-body modal-body-tight" data-ui="modal-body">
                                        <div className="menu-group">
                                            <div className="menu-item settings-tools-menu-item">
                                                <span className="card-icon" style={accountIconStyle}>
                                                    <UserCircle size={22} strokeWidth={1.75} />
                                                </span>
                                                <span className="settings-tools-menu-copy">
                                                    <span className="menu-label appearance-menu-item-label">当前账号</span>
                                                    <span className="menu-desc settings-tools-menu-desc">@{account.username}</span>
                                                </span>
                                                <span className="menu-right">
                                                    <button className="ui-btn ui-btn-outline py-1 px-3 ts-12" style={{ whiteSpace: "nowrap" }} onClick={handleCopyUsername}>复制</button>
                                                </span>
                                            </div>
                                            <button type="button" className="menu-item settings-tools-menu-item w-full text-left" onClick={() => { setAccountSheetOpen(false); setPwdModalOpen(true); }}>
                                                <span className="card-icon" style={passwordIconStyle}>
                                                    <KeyRound size={22} strokeWidth={1.75} />
                                                </span>
                                                <span className="settings-tools-menu-copy">
                                                    <span className="menu-label appearance-menu-item-label">修改密码</span>
                                                    <span className="menu-desc settings-tools-menu-desc">需验证当前密码</span>
                                                </span>
                                                <span className="menu-right"><ChevronRight size={17} className="settings-account-chevron" /></span>
                                            </button>
                                            <button type="button" className="menu-item settings-tools-menu-item w-full text-left" onClick={() => { setAccountSheetOpen(false); setConfirmLogout(true); }}>
                                                <span className="card-icon" style={logoutIconStyle}>
                                                    <LogOut size={22} strokeWidth={1.75} />
                                                </span>
                                                <span className="settings-tools-menu-copy">
                                                    <span className="menu-label appearance-menu-item-label" style={{ color: "var(--c-danger)" }}>退出登录</span>
                                                    <span className="menu-desc settings-tools-menu-desc">退出后需重新输入用户名和密码</span>
                                                </span>
                                                <span className="menu-right"><ChevronRight size={17} className="settings-account-chevron" /></span>
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}

                        {pwdModalOpen && (
                            <div className="modal-overlay modal-overlay-bottom" data-ui="modal" onClick={closePwdModal}>
                                <div className="modal-sheet" data-ui="modal-sheet" onClick={event => event.stopPropagation()}>
                                    <div className="modal-header" data-ui="modal-header">
                                        <button className="modal-header-btn modal-header-btn-muted" onClick={closePwdModal} disabled={pwdBusy}><X size={18} /></button>
                                        <h3 className="modal-title">修改密码</h3>
                                        <button className="modal-header-btn modal-header-btn-action" onClick={() => void handleChangePassword()} disabled={pwdBusy}>
                                            {pwdBusy ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} />}
                                        </button>
                                    </div>
                                    <div className="modal-body" data-ui="modal-body">
                                        <div className="flex flex-col gap-3 px-1">
                                            <input type="password" className="ui-input" placeholder="当前密码" autoComplete="current-password"
                                                value={oldPwd} onChange={event => setOldPwd(event.target.value)} />
                                            <input type="password" className="ui-input" placeholder="新密码（至少 6 位）" autoComplete="new-password"
                                                value={newPwd} onChange={event => setNewPwd(event.target.value)} />
                                            <input type="password" className="ui-input" placeholder="确认新密码" autoComplete="new-password"
                                                value={confirmPwd} onChange={event => setConfirmPwd(event.target.value)} />
                                            {pwdError ? <p className="ts-12" style={{ color: "var(--c-danger)" }}>{pwdError}</p> : null}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}

                        {confirmLogout && (
                            <ConfirmDialog
                                title="退出登录"
                                message={`当前账号 @${account.username}。退出后需要重新输入用户名和密码才能登录，密码无法找回，请确认已牢记。`}
                                icon={LogOut}
                                variant="danger"
                                confirmLabel="退出登录"
                                onConfirm={() => { setConfirmLogout(false); void logout(); }}
                                onCancel={() => setConfirmLogout(false)}
                            />
                        )}
                    </div>
                )}

                {currentPage !== "main" && (
                    // shrink-0：page-body 是 flex 容器，包裹层默认可压缩——内容超一屏时会被压到
                    // 恰好一屏高、卡片从中溢出，底部 padding 落不到内容末尾，最后一张卡贴死滚动边界
                    //（iOS 底部工具栏/安全区一盖就"没放下又滚不动"）。尾部留白 = 原 pb-8 + 安全区。
                    <div className="block min-h-full shrink-0 p-4 box-border" style={{ paddingBottom: "calc(32px + env(safe-area-inset-bottom, 0px))" }}>
                        {renderSubPage()}
                    </div>
                )}
            </PageShell>
        </SettingsContext.Provider>
    );
}
