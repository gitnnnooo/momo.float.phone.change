"use client";
// components/emotion/emotion-app.tsx
// 独立应用「情绪系统」：此刻 / 驱力 / 设置 三页，全部读写本地情绪档案。

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Droplets, Gauge, Heart, Settings2, Upload, Waves } from "lucide-react";
import { PageShell } from "@/components/ui/page-shell";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import {
    DRIVE_IDS,
    DRIVE_LABELS,
    DRIVE_RULES,
    EMOTION_EVENT_LABELS,
    EMOTION_EVENT_TYPES,
    EMOTION_TEMPERAMENT_FACTOR,
    EMOTION_TEMPERAMENT_LABELS,
    type DriveId,
    type EmotionConfig,
    type EmotionEventType,
    type EmotionState,
    type EmotionTemperament,
    type EmotionTemperamentTier,
} from "@/lib/emotion-types";
import { driveTier, formatDriveDeltas, moodTrendText, topDrives } from "@/lib/emotion-engine";
import { applyManualEmotionEvent, calibrateEmotionFromRecentChat, ensureEmotionState, getEmotionTemperament, resetEmotionState, saveEmotionTemperament, SOLO_EMOTION_SCOPE, undoLastManualEmotionEvent } from "@/lib/emotion-service";
import { inferEmotionTemperament } from "@/lib/emotion-classifier";
import { exportEmotionData, importEmotionData, loadEmotionConfig, saveEmotionConfig } from "@/lib/emotion-storage";

type Tab = "now" | "drives" | "tide" | "settings";

const TABS: { id: Tab; label: string; icon: typeof Heart }[] = [
    { id: "now", label: "此刻", icon: Heart },
    { id: "drives", label: "驱力", icon: Gauge },
    { id: "tide", label: "潮汐", icon: Waves },
    { id: "settings", label: "设置", icon: Settings2 },
];

/** 手动事件可选类型：排除「平常」。 */
// 「哄」由系统按原话降级得出，不提供手动入口。
const MANUAL_EVENT_TYPES = EMOTION_EVENT_TYPES.filter(type => type !== "none" && type !== "soothe");

/** 情绪体质的三维：顺序即面板顺序。 */
const TEMPERAMENT_FIELDS: { key: keyof EmotionTemperament; label: string }[] = [
    { key: "sensitivity", label: "敏感度" },
    { key: "expressiveness", label: "外放度" },
    { key: "recovery", label: "恢复力" },
];

const TEMPERAMENT_TIERS: EmotionTemperamentTier[] = ["low", "normal", "high"];

function formatTime(ts: number): string {
    const date = new Date(ts);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function satietyText(satietyUntil?: number): string {
    if (!satietyUntil || satietyUntil <= Date.now()) return "";
    const minutes = Math.ceil((satietyUntil - Date.now()) / 60_000);
    return `饱足 ${minutes} 分`;
}

/** 把采样点连成柔和的水面曲线（Catmull-Rom 转三次贝塞尔），不是硬折线。 */
function smoothPath(points: { x: number; y: number }[]): string {
    if (points.length < 2) return "";
    const clampY = (value: number) => Math.min(85, Math.max(5, value));
    let path = `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
    for (let index = 0; index < points.length - 1; index += 1) {
        const prev = points[index - 1] ?? points[index];
        const current = points[index];
        const next = points[index + 1];
        const after = points[index + 2] ?? next;
        const c1x = current.x + (next.x - prev.x) / 6;
        const c1y = clampY(current.y + (next.y - prev.y) / 6);
        const c2x = next.x - (after.x - current.x) / 6;
        const c2y = clampY(next.y - (after.y - current.y) / 6);
        path += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${next.x.toFixed(1)},${next.y.toFixed(1)}`;
    }
    return path;
}

export function EmotionApp({ onClose }: { onClose: () => void }) {
    const [characters, setCharacters] = useState<Character[]>([]);
    const [characterId, setCharacterId] = useState("");
    const [tab, setTab] = useState<Tab>("now");
    const [state, setState] = useState<EmotionState | null>(null);
    const [temperament, setTemperament] = useState<EmotionTemperament | null>(null);
    const [inferring, setInferring] = useState(false);
    const [config, setConfig] = useState<EmotionConfig>(() => loadEmotionConfig());
    const [tideMetric, setTideMetric] = useState<"mood" | DriveId>("mood");
    const [notice, setNotice] = useState("");
    const [calibrating, setCalibrating] = useState(false);
    const [resetArmed, setResetArmed] = useState(false);
    const [panelStatus, setPanelStatus] = useState("");
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        setCharacters(loadCharacters());
    }, []);

    // 顶部只列「参与的角色」（默认为空：需要手动勾选）。
    const enabledCharacters = useMemo(() => {
        const ids = config.enabledCharacterIds;
        return ids ? characters.filter(item => ids.includes(item.id)) : characters;
    }, [characters, config.enabledCharacterIds]);

    // 当前查看的角色被取消参与后，自动切到还参与的第一个。
    useEffect(() => {
        if (enabledCharacters.length === 0) {
            if (characterId) setCharacterId("");
            return;
        }
        if (!enabledCharacters.some(item => item.id === characterId)) {
            setCharacterId(enabledCharacters[0].id);
        }
    }, [enabledCharacters, characterId]);

    const reload = () => {
        if (!characterId) {
            setState(null);
            setTemperament(null);
            return;
        }
        setState(ensureEmotionState(SOLO_EMOTION_SCOPE, characterId));
        setTemperament(getEmotionTemperament(characterId));
    };

    useEffect(() => {
        reload();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [characterId]);

    const activeCharacter = useMemo(
        () => characters.find(item => item.id === characterId) || null,
        [characters, characterId],
    );

    const updateConfig = (patch: Partial<EmotionConfig>) => {
        const next = { ...config, ...patch };
        setConfig(next);
        saveEmotionConfig(next);
    };

    /** 切换角色是否参与情绪系统；默认一个都不选，勾上才加入名单。 */
    const toggleCharacterEnabled = (id: string) => {
        const current = config.enabledCharacterIds
            ? new Set(config.enabledCharacterIds)
            : new Set<string>();
        if (current.has(id)) current.delete(id);
        else current.add(id);
        updateConfig({ enabledCharacterIds: [...current] });
    };

    /** 用最近一段对话让判定 API 估一次底色；结果直接写入档案。 */
    const handleCalibrate = async () => {
        if (!characterId || calibrating) return;
        setCalibrating(true);
        setPanelStatus("");
        const result = await calibrateEmotionFromRecentChat(SOLO_EMOTION_SCOPE, characterId);
        setCalibrating(false);
        if (!result.ok) {
            setPanelStatus(result.error || "校准失败");
            return;
        }
        setPanelStatus(`已按最近对话校准：${result.brief || "完成"}`);
        reload();
    };

    /** 改某一维体质：立刻落盘，现有档案按新体质继续结算（已有数值不回改）。 */
    const updateTemperament = (patch: Partial<EmotionTemperament>) => {
        if (!characterId || !temperament) return;
        const next = { ...temperament, ...patch };
        saveEmotionTemperament(SOLO_EMOTION_SCOPE, characterId, next);
        setTemperament(next);
        reload();
    };

    /** 按人设推荐一次体质；结果写回后还能手动改。 */
    const handleInferTemperament = async () => {
        if (!activeCharacter || inferring) return;
        setInferring(true);
        setPanelStatus("");
        const personaText = [activeCharacter.persona, activeCharacter.personality]
            .filter(Boolean)
            .join("\n");
        const result = await inferEmotionTemperament({
            characterName: activeCharacter.name,
            personaText,
        });
        setInferring(false);
        const next = result.result;
        if (!next) {
            setPanelStatus(result.error || "推断失败");
            return;
        }
        saveEmotionTemperament(SOLO_EMOTION_SCOPE, activeCharacter.id, next);
        setTemperament(next);
        setPanelStatus(`已按人设推荐：${TEMPERAMENT_FIELDS
            .map(item => `${item.label}${EMOTION_TEMPERAMENT_LABELS[next[item.key]]}`)
            .join("、")}`);
        reload();
    };

    /** 清除当前角色档案，回到初始值；第一次点击只是进入确认态。 */
    const handleReset = () => {
        if (!characterId) return;
        if (!resetArmed) {
            setResetArmed(true);
            setPanelStatus("再点一次「确认清除」：驱力、情绪、曲线、时间线、浮标都会清空。");
            return;
        }
        resetEmotionState(SOLO_EMOTION_SCOPE, characterId);
        setResetArmed(false);
        setPanelStatus("已清除，回到初始状态。");
        reload();
    };

    // 和注入提示词保持一致：同样取数值最大的 3 股
    const drives = state ? topDrives(state, 3) : [];

    const flash = (text: string) => {
        setNotice(text);
        window.setTimeout(() => setNotice(""), 1800);
    };

    // 回到前台 / 窗口重新获得焦点时结算一次：页面久留也不会停在旧数值上
    useEffect(() => {
        const sync = () => {
            if (document.visibilityState === "hidden") return;
            reload();
        };
        document.addEventListener("visibilitychange", sync);
        window.addEventListener("focus", sync);
        return () => {
            document.removeEventListener("visibilitychange", sync);
            window.removeEventListener("focus", sync);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [characterId]);

    const handleManualEvent = (type: EmotionEventType) => {
        if (!characterId) return;
        const next = applyManualEmotionEvent(SOLO_EMOTION_SCOPE, characterId, type);
        setState(next);
        const latest = next.events[next.events.length - 1];
        const change = formatDriveDeltas(latest?.deltas);
        flash(change
            ? `已记一笔「${EMOTION_EVENT_LABELS[type]}」：${change}`
            : `已记一笔「${EMOTION_EVENT_LABELS[type]}」：这次没有明显变化`);
    };

    const handleExport = () => {
        try {
            const text = exportEmotionData();
            const blob = new Blob([text], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            const date = new Date();
            const pad = (value: number) => String(value).padStart(2, "0");
            link.href = url;
            link.download = `情绪系统-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}.json`;
            link.click();
            URL.revokeObjectURL(url);
            flash("已导出全部情绪档案");
        } catch {
            flash("导出失败");
        }
    };

    const handleImportFile = async (file: File | null) => {
        if (!file) return;
        try {
            const text = await file.text();
            const result = importEmotionData(text);
            if (result.error) {
                flash(`导入失败：${result.error}`);
                return;
            }
            setConfig(loadEmotionConfig());
            reload();
            flash(`已导入 ${result.imported} 份档案`);
        } catch {
            flash("导入失败");
        }
    };

    // 潮汐：照原版固定「最近 24 小时」，右端是现在；曲线是柔和的水面，不画刻度网格
    const chart = useMemo(() => {
        const now = Date.now();
        const points = (state?.snapshots ?? []).filter(item => item.at >= now - 24 * 60 * 60 * 1000);
        if (points.length === 0) return null;
        const valueOf = (item: (typeof points)[number]) => (tideMetric === "mood"
            ? (item.valence + item.arousal) / 2
            : (item.drives?.[tideMetric] ?? 0));
        // 横轴固定 24 小时：左端是此刻往前 24 小时，右端是现在
        const t0 = now - 24 * 60 * 60 * 1000;
        const t1 = now;
        const span = t1 - t0;
        const plotted = points.map(item => {
            const value = Math.round(valueOf(item));
            return {
                at: item.at,
                value,
                x: ((item.at - t0) / span) * 268 + 32,
                y: 85 - (value / 100) * 80,
            };
        });
        const values = plotted.map(item => item.value);
        // 浮标只画在「情绪」曲线上：它记的是那一刻情绪被点亮的强度。
        const marks = tideMetric === "mood"
            ? (state?.markers ?? [])
                .filter(marker => marker.at >= t0 && marker.at <= t1)
                .map(marker => ({
                    at: marker.at,
                    label: marker.label,
                    x: ((marker.at - t0) / span) * 268 + 32,
                    y: 85 - (Math.max(0, Math.min(100, marker.intensity)) / 100) * 80,
                }))
            : [];
        const line = smoothPath(plotted);
        const area = line
            ? `${line} L${plotted[plotted.length - 1].x.toFixed(1)},85 L${plotted[0].x.toFixed(1)},85 Z`
            : "";
        return {
            plotted,
            marks,
            line,
            area,
            min: Math.min(...values),
            max: Math.max(...values),
            last: values[values.length - 1],
            count: plotted.length,
        };
    }, [state, tideMetric]);

    const timeline = useMemo(() => {
        if (!state) return [];
        // 时间线只放互动事件；浮标另有卡片，混进来会同一条记两次。
        return (state.events ?? [])
            .map(event => ({
                id: `ev-${event.id}`,
                at: event.at,
                title: EMOTION_EVENT_LABELS[event.type],
                desc: event.summary || formatDriveDeltas(event.deltas) || "没有明显变化",
            }))
            .slice(-20)
            .reverse();
    }, [state]);

    return (
        <section className="emotion-app">
            <PageShell
                title="情绪系统"
                onBack={onClose}
                footer={(
                    <nav className="emotion-tabbar">
                        {TABS.map(item => {
                            const Icon = item.icon;
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    className={`emotion-tab ${tab === item.id ? "is-active" : ""}`}
                                    onClick={() => { setTab(item.id); if (item.id !== "settings") reload(); }}
                                >
                                    <Icon size={18} strokeWidth={1.8} />
                                    <span>{item.label}</span>
                                </button>
                            );
                        })}
                    </nav>
                )}
            >
                <div className="emotion-body">
                    {notice && (
                        <div className="emotion-banner">
                            {notice}
                        </div>
                    )}
                    {enabledCharacters.length > 1 && (
                        <div className="emotion-char-row">
                            {enabledCharacters.map(item => (
                                <button
                                    key={item.id}
                                    type="button"
                                    className={`emotion-char-chip ${item.id === characterId ? "is-active" : ""}`}
                                    onClick={() => setCharacterId(item.id)}
                                >
                                    {item.name}
                                </button>
                            ))}
                        </div>
                    )}

                    {!activeCharacter && (
                        <div className="emotion-card emotion-empty">
                            {characters.length > 0
                                ? "当前没有参与的角色。去「设置」→「参与的角色」里勾选，勾上才会开启情绪系统。"
                                : "还没有角色。先在「角色」里创建角色，再回到这里查看 TA 的情绪状态。"}
                        </div>
                    )}

                    {activeCharacter && tab === "now" && (
                        <>
                            <div className="emotion-hero">
                                <div className="emotion-hero-label">{state?.mood.label || "平静"}</div>
                                <div className="emotion-hero-meta">
                                    强度 {Math.round(state?.mood.intensity ?? 0)}
                                    {state?.mood.cause?.trim() ? ` · ${state.mood.cause.trim()}` : ""}
                                </div>
                                <div className="emotion-hero-trend">{state ? moodTrendText(state) : ""}</div>
                                <div className="emotion-axes">
                                    <div className="emotion-axis">
                                        <span>愉悦</span>
                                        <i><b style={{ width: `${Math.round(state?.mood.valence ?? 0)}%` }} /></i>
                                    </div>
                                    <div className="emotion-axis">
                                        <span>唤醒</span>
                                        <i><b style={{ width: `${Math.round(state?.mood.arousal ?? 0)}%` }} /></i>
                                    </div>
                                </div>
                            </div>

                            <div className="emotion-card">
                                <div className="emotion-card-title">此刻的劲儿</div>
                                {drives.length === 0 && <div className="emotion-hint">还没攒起什么劲儿。</div>}
                                <div className="emotion-drive-chips">
                                    {drives.map(({ id, drive }) => (
                                        <span key={id} className="emotion-drive-chip">
                                            {DRIVE_LABELS[id]} {Math.round(drive.value)}
                                            <em>{driveTier(id, drive)}</em>
                                        </span>
                                    ))}
                                </div>
                            </div>

                            <div className="emotion-card">
                                <div className="emotion-card-title">
                                    <Droplets size={14} strokeWidth={1.8} /> 最近发生的事
                                </div>
                                {(state?.events ?? []).length === 0 && (
                                    <div className="emotion-hint">还没有互动记录。聊几句、或者等判定跑完就会出现。</div>
                                )}
                                <div className="emotion-event-list">
                                    {[...(state?.events ?? [])].reverse().slice(0, 6).map(event => (
                                        <div key={event.id} className="emotion-event">
                                            <span className="emotion-event-type">{EMOTION_EVENT_LABELS[event.type]}</span>
                                            <span className="emotion-event-summary">{event.summary || "—"}</span>
                                            <span className="emotion-event-time">{formatTime(event.at)}</span>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {state && state.pending.length > 0 && (
                                <div className="emotion-hint">
                                    还有 {state.pending.length} 条互动在排队判定，判定完成后才会体现在驱力上。
                                </div>
                            )}
                        </>
                    )}

                    {activeCharacter && tab === "drives" && (
                        <div className="emotion-card">
                            <div className="emotion-card-title">十一股劲儿</div>
                            <div className="emotion-drive-list">
                                {DRIVE_IDS.map(id => {
                                    const drive = state?.drives[id];
                                    const value = Math.round(drive?.value ?? 0);
                                    const tier = driveTier(id, drive ?? { value: 0 });
                                    const cap = DRIVE_RULES[id].cap;
                                    return (
                                        <div key={id} className="emotion-drive-row">
                                            <div className="emotion-drive-head">
                                                <span className="emotion-drive-name">{DRIVE_LABELS[id]}</span>
                                                <span className="emotion-drive-value">
                                                    {value}
                                                    <em>{tier}</em>
                                                </span>
                                            </div>
                                            <div className="emotion-drive-bar">
                                                <i><b style={{ width: `${Math.min(100, value)}%` }} /></i>
                                                <span className="emotion-drive-cap" style={{ left: `${cap}%` }} />
                                            </div>
                                            <div className="emotion-drive-foot">
                                                <span>{DRIVE_RULES[id].ratePerHour > 0 ? `每小时 +${DRIVE_RULES[id].ratePerHour}` : "只由事件抬起"}</span>
                                                <span>{satietyText(drive?.satietyUntil)}</span>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {activeCharacter && tab === "tide" && (
                        <>
                            <div className="emotion-card">
                                <div className="emotion-card-title">潮汐（最近 24 小时）</div>
                                <div className="emotion-drive-chips">
                                    <button
                                        type="button"
                                        className={`emotion-char-chip ${tideMetric === "mood" ? "is-active" : ""}`}
                                        onClick={() => setTideMetric("mood")}
                                    >
                                        情绪
                                    </button>
                                    {DRIVE_IDS.map(id => (
                                        <button
                                            key={id}
                                            type="button"
                                            className={`emotion-char-chip ${tideMetric === id ? "is-active" : ""}`}
                                            onClick={() => setTideMetric(id)}
                                        >
                                            {DRIVE_LABELS[id]}
                                        </button>
                                    ))}
                                </div>
                                {chart ? (
                                    <>
                                        <svg
                                            viewBox="0 0 300 100"
                                            aria-label="情绪潮汐曲线"
                                            style={{ display: "block", width: "100%", height: "auto", color: "var(--emotion-ink, #2b5b58)" }}
                                        >
                                            <defs>
                                                <linearGradient id="emotionTideFill" x1="0" y1="0" x2="0" y2="1">
                                                    <stop offset="0%" stopColor="var(--emotion-accent, #22b8b4)" stopOpacity={0.22} />
                                                    <stop offset="100%" stopColor="var(--emotion-accent, #22b8b4)" stopOpacity={0.02} />
                                                </linearGradient>
                                            </defs>
                                            {/* 纵轴：0-100 的刻度与参考线 */}
                                            {[0, 25, 50, 75, 100].map(mark => (
                                                <g key={`axis-${mark}`}>
                                                    <line
                                                        x1={32}
                                                        x2={300}
                                                        y1={85 - (mark / 100) * 80}
                                                        y2={85 - (mark / 100) * 80}
                                                        stroke="var(--emotion-line, rgba(34,184,180,.18))"
                                                        strokeWidth={0.4}
                                                        strokeDasharray={mark === 0 || mark === 100 ? undefined : "3 3"}
                                                    />
                                                    <text
                                                        x={0}
                                                        y={88 - (mark / 100) * 80}
                                                        fontSize={7}
                                                        fill="currentColor"
                                                        opacity={0.55}
                                                    >
                                                        {mark}
                                                    </text>
                                                </g>
                                            ))}
                                            {chart.area && <path d={chart.area} fill="url(#emotionTideFill)" stroke="none" />}
                                            {chart.line && (
                                                <path
                                                    d={chart.line}
                                                    fill="none"
                                                    stroke="var(--emotion-accent, #22b8b4)"
                                                    strokeWidth={1.4}
                                                    strokeLinecap="round"
                                                    strokeLinejoin="round"
                                                />
                                            )}
                                            {chart.plotted.length === 1 && (
                                                <circle
                                                    cx={chart.plotted[0].x}
                                                    cy={chart.plotted[0].y}
                                                    r={1.8}
                                                    fill="var(--emotion-accent, #22b8b4)"
                                                />
                                            )}
                                            {chart.marks.map(mark => (
                                                <g key={`mark-${mark.at}`}>
                                                    <line
                                                        x1={mark.x}
                                                        x2={mark.x}
                                                        y1={mark.y}
                                                        y2={85}
                                                        stroke="currentColor"
                                                        strokeWidth={0.4}
                                                        strokeDasharray="2 2"
                                                        opacity={0.35}
                                                    />
                                                    <circle
                                                        cx={mark.x}
                                                        cy={mark.y}
                                                        r={2.2}
                                                        fill="none"
                                                        stroke="currentColor"
                                                        strokeWidth={0.8}
                                                    />
                                                </g>
                                            ))}
                                            <text x={32} y={97} fontSize={7} fill="currentColor" opacity={0.55} textAnchor="start">
                                                24 小时前
                                            </text>
                                            <text x={300} y={97} fontSize={7} fill="currentColor" opacity={0.55} textAnchor="end">
                                                现在
                                            </text>
                                        </svg>
                                        <div className="emotion-hint">
                                            当前 {chart.last} · 区间 {chart.min}~{chart.max} · 共 {chart.count} 个采样点；
                                            纵轴 0-100，横轴左端是 24 小时前、右端是现在，曲线越靠上越强。
                                            {chart.marks.length > 0 ? "空心圈是浮标：那一刻情绪被点亮，下面列表里有来由。" : ""}
                                        </div>
                                        {chart.max - chart.min < 1 && chart.count >= 2 && (
                                            <div className="emotion-hint">
                                                这几次采样几乎一样，所以连成一条直线；等情绪真的变了（或被事件推起来）再记一次，就能看出走势。
                                            </div>
                                        )}
                                    </>
                                ) : (
                                    <div className="emotion-hint">
                                        还没有采样点。打开这个页面会自动补一个，之后每小时自动采样一次。
                                    </div>
                                )}
                            </div>

                            <div className="emotion-card">
                                <div className="emotion-card-title">手动记一件事</div>
                                <div className="emotion-drive-chips">
                                    {MANUAL_EVENT_TYPES.map(type => (
                                        <button
                                            key={type}
                                            type="button"
                                            className="emotion-char-chip"
                                            onClick={() => handleManualEvent(type)}
                                        >
                                            {EMOTION_EVENT_LABELS[type]}
                                        </button>
                                    ))}
                                </div>
                                <div className="emotion-hint">手动事件和自动判定走同一套结算：被满足的驱力松一截，冲突之类的会被抬起来。</div>
                                {state?.undo && Date.now() - state.undo.at < 10 * 60_000 && (
                                    <div className="emotion-drive-chips">
                                        <button
                                            type="button"
                                            className="emotion-char-chip"
                                            onClick={() => {
                                                if (!characterId) return;
                                                const label = state.undo?.label || "手动事件";
                                                const restored = undoLastManualEmotionEvent(SOLO_EMOTION_SCOPE, characterId);
                                                if (!restored) {
                                                    flash("没有可撤销的手动事件");
                                                    return;
                                                }
                                                setState(restored);
                                                flash(`已撤销「${label}」`);
                                            }}
                                        >
                                            撤销上一笔：{state.undo.label}
                                        </button>
                                    </div>
                                )}
                                <div className="emotion-hint">点错了可以撤销上一笔（十分钟内有效）；真实聊天产生的互动不能撤销。</div>
                            </div>

                            <div className="emotion-card">
                                <div className="emotion-card-title">浮标</div>
                                {(state?.markers ?? []).length === 0 && (
                                    <div className="emotion-hint">还没有浮标。情绪被点亮时会在这里留一个，点开能看到起因。</div>
                                )}
                                <div className="emotion-event-list">
                                    {[...(state?.markers ?? [])].reverse().slice(0, 8).map(marker => (
                                        <div key={marker.id} className="emotion-event">
                                            <span className="emotion-event-type">{marker.label} {marker.intensity}</span>
                                            <span className="emotion-event-summary">
                                                {marker.cause || ""}
                                                {marker.snippet
                                                    ? `${marker.cause ? "　" : ""}「${marker.snippet}」`
                                                    : ""}
                                            </span>
                                            <span className="emotion-event-time">{formatTime(marker.at)}</span>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            <div className="emotion-card">
                                <div className="emotion-card-title">时间线</div>
                                {timeline.length === 0 && <div className="emotion-hint">还没有记录。</div>}
                                <div className="emotion-event-list">
                                    {timeline.map(item => (
                                        <div key={item.id} className="emotion-event">
                                            <span className="emotion-event-type">{item.title}</span>
                                            <span className="emotion-event-summary">{item.desc}</span>
                                            <span className="emotion-event-time">{formatTime(item.at)}</span>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </>
                    )}

                    {tab === "settings" && (
                        <>
                            <div className="emotion-card">
                                <div className="emotion-card-title">开关</div>
                                <label className="emotion-switch">
                                    <span>启用情绪系统</span>
                                    <input
                                        type="checkbox"
                                        checked={config.enabled}
                                        onChange={event => updateConfig({ enabled: event.target.checked })}
                                    />
                                </label>
                                <label className="emotion-switch">
                                    <span>向角色注入此刻情绪</span>
                                    <input
                                        type="checkbox"
                                        checked={config.injectionEnabled}
                                        onChange={event => updateConfig({ injectionEnabled: event.target.checked })}
                                    />
                                </label>
                                <div className="emotion-card-title" style={{ marginTop: 14 }}>参与的角色</div>
                                <div className="emotion-drive-chips">
                                    {characters.length === 0 && <div className="emotion-hint">还没有角色。</div>}
                                    {characters.map(item => {
                                        const on = config.enabledCharacterIds
                                            ? config.enabledCharacterIds.includes(item.id)
                                            : true;
                                        return (
                                            <button
                                                key={item.id}
                                                type="button"
                                                className={`emotion-char-chip ${on ? "is-active" : ""}`}
                                                onClick={() => toggleCharacterEnabled(item.id)}
                                            >
                                                {item.name}
                                            </button>
                                        );
                                    })}
                                </div>
                                <div className="emotion-hint">
                                    选中的角色才会计入情绪、注入此刻的情绪；没选中的完全不参与（已有档案保留，重新选中即可继续）。
                                </div>
                                <div className="emotion-card-title" style={{ marginTop: 14 }}>
                                    情绪体质{activeCharacter ? ` · ${activeCharacter.name}` : ""}
                                </div>
                                {activeCharacter ? (
                                    <>
                                        {TEMPERAMENT_FIELDS.map(item => (
                                            <div key={item.key} className="emotion-field">
                                                <span>{item.label}</span>
                                                <select
                                                    aria-label={item.label}
                                                    value={temperament?.[item.key] ?? "normal"}
                                                    onChange={event => updateTemperament({
                                                        [item.key]: event.target.value as EmotionTemperamentTier,
                                                    })}
                                                >
                                                    {TEMPERAMENT_TIERS.map(tier => (
                                                        <option key={tier} value={tier}>
                                                            {EMOTION_TEMPERAMENT_LABELS[tier]}
                                                            {tier === "normal" ? "" : `（×${EMOTION_TEMPERAMENT_FACTOR[tier]}）`}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                        ))}
                                        <div className="emotion-drive-chips" style={{ marginTop: 8 }}>
                                            <button
                                                type="button"
                                                className="emotion-char-chip"
                                                disabled={inferring}
                                                onClick={handleInferTemperament}
                                            >
                                                {inferring ? "推断中…" : "按人设推荐"}
                                            </button>
                                        </div>
                                        <div className="emotion-hint">
                                            敏感度管负面事件抬多高，外放度管正面与外放的幅度，恢复力越高回落越快。只影响之后的新增减，已经攒下的数值不回改。
                                        </div>
                                        {panelStatus && <div className="emotion-hint">{panelStatus}</div>}
                                    </>
                                ) : (
                                    <div className="emotion-hint">先在上面选一个角色，再调 TA 的情绪体质。</div>
                                )}
                                <div className="emotion-card-title" style={{ marginTop: 14 }}>记忆联动</div>
                                <div className="emotion-drive-chips">
                                    {([
                                        { level: "off", label: "关闭" },
                                        { level: "light", label: "轻" },
                                        { level: "medium", label: "中" },
                                    ] as const).map(item => (
                                        <button
                                            key={item.level}
                                            type="button"
                                            className={`emotion-char-chip ${config.memoryLink === item.level ? "is-active" : ""}`}
                                            onClick={() => updateConfig({ memoryLink: item.level })}
                                        >
                                            {item.label}
                                        </button>
                                    ))}
                                </div>
                                <div className="emotion-hint">
                                    开启后，当前情绪会稍微影响她会想起哪些旧记忆（只作用于单聊和群聊）；想念得厉害时，昨天的事也更容易再浮上来。
                                </div>
                                <div className="emotion-card-title" style={{ marginTop: 14 }}>关系联动</div>
                                <label className="emotion-switch">
                                    <span>关系底色轻微影响情绪底子</span>
                                    <input
                                        type="checkbox"
                                        checked={config.relationshipLink !== false}
                                        onChange={event => updateConfig({ relationshipLink: event.target.checked })}
                                    />
                                </label>
                                <div className="emotion-hint">
                                    关系越紧、张力越高，情绪静息位置越沉、也更容易烦躁；亲密越高底子越暖。只调几个点，不改关系档案本身。
                                </div>
                            </div>

                            <div className="emotion-card">
                                <div className="emotion-card-title">判定与注入</div>
                                <label className="emotion-field">
                                    <span>注入文本上限（字）</span>
                                    <input
                                        type="number"
                                        min={60}
                                        max={600}
                                        value={config.promptMaxChars}
                                        onChange={event => updateConfig({ promptMaxChars: Math.max(60, Number(event.target.value) || 200) })}
                                    />
                                </label>
                                <div className="emotion-hint">
                                    每轮回复后都会判定一次，所以每次回复都会多一次「情绪系统 API」调用。
                                </div>
                                <div className="emotion-hint">
                                    判定使用「配置绑定 → 辅助 API → 情绪系统 API」，没单独绑定就继承全局默认 API。
                                </div>
                            </div>

                            <div className="emotion-card">
                                <div className="emotion-card-title">校准与重置</div>
                                <div className="emotion-hint">
                                    聊了很久的角色可以用「按最近对话校准」补一次底色，避免从全 0 起步显得疏离；结果会直接写入当前档案。
                                </div>
                                <div className="emotion-drive-chips" style={{ marginTop: 8 }}>
                                    <button
                                        type="button"
                                        className="emotion-char-chip"
                                        disabled={calibrating || !characterId}
                                        onClick={handleCalibrate}
                                    >
                                        {calibrating ? "校准中…" : "按最近对话校准"}
                                    </button>
                                    <button
                                        type="button"
                                        className="emotion-char-chip"
                                        disabled={!characterId}
                                        style={resetArmed ? { color: "#a15555" } : undefined}
                                        onClick={handleReset}
                                    >
                                        {resetArmed ? "确认清除" : "清除当前角色档案"}
                                    </button>
                                </div>
                                {panelStatus && <div className="emotion-hint" style={{ marginTop: 6 }}>{panelStatus}</div>}
                            </div>

                            <div className="emotion-card">
                                <div className="emotion-card-title">数据</div>
                                <div className="emotion-drive-chips">
                                    <button type="button" className="emotion-char-chip" onClick={handleExport}>
                                        <Download size={14} strokeWidth={1.8} /> 导出
                                    </button>
                                    <button type="button" className="emotion-char-chip" onClick={() => fileInputRef.current?.click()}>
                                        <Upload size={14} strokeWidth={1.8} /> 导入
                                    </button>
                                </div>
                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    accept="application/json,.json"
                                    hidden
                                    onChange={event => {
                                        void handleImportFile(event.target.files?.[0] ?? null);
                                        event.target.value = "";
                                    }}
                                />
                                <div className="emotion-hint">导出包含全部角色的情绪档案与设置；导入会按档案键覆盖同名记录。</div>
                            </div>

                            <div className="emotion-card">
                                <div className="emotion-card-title">说明</div>
                                <div className="emotion-hint">
                                    驱力会随真实时间自己涨落：想念涨得最快，牵挂其次；难过、愤怒、偏爱只在事情发生时才被抬起，然后慢慢回落。
                                    主模型每轮会顺手输出一行情绪标签，用来即时校准；互动类型由判定 API 异步给出，落后一条消息生效。
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </PageShell>
        </section>
    );
}
