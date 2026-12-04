"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { loadCalendarWeekPlan } from "@/lib/calendar-storage";
import type { CalendarScheduleItem } from "@/lib/calendar-types";
import { formatIsoDate, getWeekStartIso, timeToMinutes } from "@/lib/calendar-utils";

export type ScheduleMember = { id: string; name?: string };

type ActiveScheduleEntry = {
    /** 角色 id + 日程 id，避免不同角色同 id 冲突 */
    key: string;
    ownerId: string;
    /** 群聊时显示在日程前的角色名 */
    ownerName?: string;
    item: CalendarScheduleItem;
};

function loadActiveScheduleItems(characterId: string, now: Date): CalendarScheduleItem[] {
    const today = formatIsoDate(now);
    const currentMinute = now.getHours() * 60 + now.getMinutes();
    const plan = loadCalendarWeekPlan("character", characterId, getWeekStartIso(now));
    if (!plan) return [];

    return plan.items.filter(item => {
        if (item.date !== today) return false;
        const start = timeToMinutes(item.startTime);
        const end = timeToMinutes(item.endTime);
        return !Number.isNaN(start) && !Number.isNaN(end) && start <= currentMinute && currentMinute < end;
    });
}

/** 汇总多个角色当前进行中的日程（群聊时使用）；内容完全相同的日程合并为一条 */
function loadActiveScheduleEntries(members: ScheduleMember[], now: Date): ActiveScheduleEntry[] {
    const merged = new Map<string, { entry: ActiveScheduleEntry; ownerNames: string[] }>();
    for (const member of members) {
        for (const item of loadActiveScheduleItems(member.id, now)) {
            // 相同的时间、标题、地点视为同一条日程（例如多个角色共同的安排）
            const signature = [item.date, item.startTime, item.endTime, item.title, item.location || "", item.emoji || ""].join("|");
            const existing = merged.get(signature);
            if (existing) {
                if (member.name && !existing.ownerNames.includes(member.name)) existing.ownerNames.push(member.name);
                continue;
            }
            merged.set(signature, {
                entry: { key: signature, ownerId: member.id, item },
                ownerNames: member.name ? [member.name] : [],
            });
        }
    }
    const entries: ActiveScheduleEntry[] = [];
    for (const { entry, ownerNames } of merged.values()) {
        entries.push({
            ...entry,
            ownerName: members.length > 1 && ownerNames.length > 0 ? ownerNames.join("、") : undefined,
        });
    }
    return entries.sort((a, b) => timeToMinutes(a.item.startTime) - timeToMinutes(b.item.startTime));
}

export function CharacterScheduleCarousel({ characterId, members, onHide, visible = true, onAvailabilityChange }: { characterId?: string; members?: ScheduleMember[]; onHide?: () => void; visible?: boolean; onAvailabilityChange?: (hasActive: boolean) => void }) {
    const memberList = useMemo<ScheduleMember[]>(() => {
        if (members && members.length > 0) return members;
        return characterId ? [{ id: characterId }] : [];
    }, [members, characterId]);
    const [items, setItems] = useState<ActiveScheduleEntry[]>([]);
    const [selectedKey, setSelectedKey] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [isTruncated, setIsTruncated] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const copyRef = useRef<HTMLSpanElement>(null);
    const detailsId = useId();

    const refresh = useCallback(() => {
        const nextItems = loadActiveScheduleEntries(memberList, new Date());
        setItems(nextItems);
        setSelectedKey(current => nextItems.some(item => item.key === current) ? current : nextItems[0]?.key ?? null);
        if (nextItems.length === 0) setExpanded(false);
    }, [memberList]);

    useEffect(() => {
        setExpanded(false);
        refresh();

        const handleCalendarUpdated = () => refresh();
        const handleVisibilityChange = () => {
            if (!document.hidden) refresh();
        };
        window.addEventListener("calendar-updated", handleCalendarUpdated);
        document.addEventListener("visibilitychange", handleVisibilityChange);

        let refreshTimer = 0;
        const scheduleNextRefresh = () => {
            const now = new Date();
            const elapsedInMinute = now.getSeconds() * 1000 + now.getMilliseconds();
            refreshTimer = window.setTimeout(() => {
                refresh();
                scheduleNextRefresh();
            }, 60000 - elapsedInMinute + 50);
        };
        scheduleNextRefresh();

        return () => {
            window.clearTimeout(refreshTimer);
            window.removeEventListener("calendar-updated", handleCalendarUpdated);
            document.removeEventListener("visibilitychange", handleVisibilityChange);
        };
    }, [refresh]);

    const selectedIndex = Math.max(0, items.findIndex(item => item.key === selectedKey));
    const currentEntry = items[selectedIndex];
    const currentItem = currentEntry?.item;

    useLayoutEffect(() => {
        const element = copyRef.current;
        if (!element) {
            setIsTruncated(false);
            return;
        }
        const measure = () => setIsTruncated(element.scrollWidth > element.clientWidth + 1);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [currentItem, isTruncated]);

    useEffect(() => {
        if (!expanded) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            setExpanded(false);
            triggerRef.current?.focus();
        };
        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [expanded]);

    const hasItems = items.length > 0;

    // 把「当前是否有进行中的日程」告诉外层：标题栏据此决定是否显示日历图标
    useEffect(() => {
        onAvailabilityChange?.(hasItems);
    }, [hasItems, onAvailabilityChange]);

    useEffect(() => {
        const element = containerRef.current;
        if (!hasItems || !element) return;
        const wrapper = element.closest(".chat-room-wrapper") as HTMLElement | null;
        if (!wrapper) return;
        const applyHeight = () => {
            wrapper.style.setProperty("--chat-schedule-header-height", `${element.offsetHeight}px`);
        };
        applyHeight();
        const observer = new ResizeObserver(applyHeight);
        observer.observe(element);
        return () => {
            observer.disconnect();
            wrapper.style.removeProperty("--chat-schedule-header-height");
        };
    }, [hasItems]);

    if (!currentItem) return null;

    const scheduleStyle = {
        "--chat-schedule-accent": `var(--c-calendar-ev-${currentItem.colorKey}-fg)`,
        "--chat-schedule-soft": `var(--c-calendar-ev-${currentItem.colorKey}-bg)`,
    } as CSSProperties;

    return (
        <div
            ref={containerRef}
            className="chat-schedule-header chat-room-main-pane"
            style={visible ? scheduleStyle : { ...scheduleStyle, display: "none" }}
            data-color={currentItem.colorKey}
        >
            <button
                ref={triggerRef}
                type="button"
                className="chat-schedule-trigger"
                aria-expanded={expanded}
                aria-controls={detailsId}
                aria-label={items.length > 1
                    ? `当前第 ${selectedIndex + 1} 条，共 ${items.length} 条；点击切换下一个日程，右侧箭头展开详情`
                    : `${expanded ? "收起" : "展开"}日程详情：${currentEntry.ownerName ? `${currentEntry.ownerName}的` : ""}${currentItem.title}${currentItem.location ? `，地点 ${currentItem.location}` : ""}`}
                onClick={(event) => {
                    const target = event.target as Element;
                    // 点日历图标：隐藏整个日程条（标题栏会出现日历图标用于恢复）
                    if (onHide && target.closest("[data-schedule-hide]")) {
                        setExpanded(false);
                        onHide();
                        return;
                    }
                    // 点右侧箭头：展开/收起详情
                    if (target.closest("[data-schedule-expand]")) {
                        setExpanded(value => !value);
                        return;
                    }
                    // 多条日程时，点日程条切换下一个（含群聊里不同角色）
                    if (items.length > 1) {
                        setExpanded(false);
                        setSelectedKey(current => {
                            const index = items.findIndex(item => item.key === current);
                            return items[(index + 1 + items.length) % items.length].key;
                        });
                        return;
                    }
                    setExpanded(value => !value);
                }}
            >
                <span className="chat-schedule-hide" data-schedule-hide title="隐藏日程">
                    <CalendarDays className="chat-schedule-icon" size={14} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <span className="chat-schedule-live">进行中</span>
                <span ref={copyRef} key={currentEntry.key} className="chat-schedule-copy">
                    {currentEntry.ownerName && <span className="chat-schedule-owner">{currentEntry.ownerName}</span>}
                    <span className="chat-schedule-time">{currentItem.startTime}–{currentItem.endTime}</span>
                    {currentItem.emoji && <span className="chat-schedule-emoji" aria-hidden="true">{currentItem.emoji}</span>}
                    <span className="chat-schedule-summary">
                        <span className="chat-schedule-title">{currentItem.title}</span>
                        {currentItem.location && (
                            <>
                                <span className="chat-schedule-separator" aria-hidden="true">|</span>
                                <span className="chat-schedule-location">{currentItem.location}</span>
                            </>
                        )}
                    </span>
                </span>
                {isTruncated && (
                    <span className="chat-schedule-ellipsis" aria-hidden="true"><i /><i /><i /></span>
                )}
                {items.length > 1 && <span className="chat-schedule-count" title="点击日程条切换下一条">{selectedIndex + 1}/{items.length}</span>}
                <span
                    className="chat-schedule-expand-hit"
                    data-schedule-expand=""
                    role="button"
                    tabIndex={-1}
                    aria-label={expanded ? "收起日程详情" : "展开日程详情"}
                    title={expanded ? "收起日程详情" : "展开日程详情"}
                >
                    <ChevronDown className="chat-schedule-chevron" size={14} strokeWidth={1.8} aria-hidden="true" data-expanded={expanded || undefined} />
                </span>
            </button>

            {expanded && (
                <section id={detailsId} className="chat-schedule-details" aria-label="当前日程详情">
                    <div className="chat-schedule-details-heading">
                        {currentItem.emoji && <span aria-hidden="true">{currentItem.emoji}</span>}
                        <strong>{currentItem.title}</strong>
                    </div>
                    <dl>
                        {currentEntry.ownerName && <div><dt>角色</dt><dd>{currentEntry.ownerName}</dd></div>}
                        <div><dt>日期</dt><dd>{currentItem.date} {currentItem.weekday}</dd></div>
                        <div><dt>时间</dt><dd>{currentItem.startTime}–{currentItem.endTime}</dd></div>
                        <div><dt>地点</dt><dd>{currentItem.location || "地点未定"}</dd></div>
                    </dl>
                </section>
            )}
        </div>
    );
}
