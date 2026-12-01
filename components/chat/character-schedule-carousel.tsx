"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { CalendarDays, ChevronDown } from "lucide-react";
import { loadCalendarWeekPlan } from "@/lib/calendar-storage";
import type { CalendarScheduleItem } from "@/lib/calendar-types";
import { formatIsoDate, getWeekStartIso, timeToMinutes } from "@/lib/calendar-utils";

const ROTATE_INTERVAL_MS = 5000;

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

export function CharacterScheduleCarousel({ characterId, onHide, visible = true, onAvailabilityChange }: { characterId: string; onHide?: () => void; visible?: boolean; onAvailabilityChange?: (hasActive: boolean) => void }) {
    const [items, setItems] = useState<CalendarScheduleItem[]>([]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);
    const [reducedMotion, setReducedMotion] = useState(false);
    const [isTruncated, setIsTruncated] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const copyRef = useRef<HTMLSpanElement>(null);
    const detailsId = useId();

    const refresh = useCallback(() => {
        const nextItems = loadActiveScheduleItems(characterId, new Date());
        setItems(nextItems);
        setSelectedId(current => nextItems.some(item => item.id === current) ? current : nextItems[0]?.id ?? null);
        if (nextItems.length === 0) setExpanded(false);
    }, [characterId]);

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

    useEffect(() => {
        const media = window.matchMedia("(prefers-reduced-motion: reduce)");
        const updatePreference = () => setReducedMotion(media.matches);
        updatePreference();
        media.addEventListener("change", updatePreference);
        return () => media.removeEventListener("change", updatePreference);
    }, []);

    const selectedIndex = Math.max(0, items.findIndex(item => item.id === selectedId));
    const currentItem = items[selectedIndex];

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
        if (expanded || reducedMotion || items.length <= 1) return;
        const timer = window.setInterval(() => {
            if (document.hidden) return;
            setSelectedId(current => {
                const index = items.findIndex(item => item.id === current);
                return items[(index + 1 + items.length) % items.length].id;
            });
        }, ROTATE_INTERVAL_MS);
        return () => window.clearInterval(timer);
    }, [expanded, items, reducedMotion]);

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
                aria-label={`${expanded ? "收起" : "展开"}日程详情：${currentItem.title}${currentItem.location ? `，地点 ${currentItem.location}` : ""}`}
                onClick={(event) => {
                    // 点日历图标：隐藏整个日程条（标题栏会出现日历图标用于恢复）
                    if (onHide && (event.target as Element).closest("[data-schedule-hide]")) {
                        setExpanded(false);
                        onHide();
                        return;
                    }
                    setExpanded(value => !value);
                }}
            >
                <span className="chat-schedule-hide" data-schedule-hide title="隐藏日程">
                    <CalendarDays className="chat-schedule-icon" size={14} strokeWidth={1.8} aria-hidden="true" />
                </span>
                <span className="chat-schedule-live">进行中</span>
                <span ref={copyRef} key={currentItem.id} className="chat-schedule-copy">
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
                {items.length > 1 && <span className="chat-schedule-count">{selectedIndex + 1}/{items.length}</span>}
                <ChevronDown className="chat-schedule-chevron" size={14} strokeWidth={1.8} aria-hidden="true" data-expanded={expanded || undefined} />
            </button>

            {expanded && (
                <section id={detailsId} className="chat-schedule-details" aria-label="当前日程详情">
                    <div className="chat-schedule-details-heading">
                        {currentItem.emoji && <span aria-hidden="true">{currentItem.emoji}</span>}
                        <strong>{currentItem.title}</strong>
                    </div>
                    <dl>
                        <div><dt>日期</dt><dd>{currentItem.date} {currentItem.weekday}</dd></div>
                        <div><dt>时间</dt><dd>{currentItem.startTime}–{currentItem.endTime}</dd></div>
                        <div><dt>地点</dt><dd>{currentItem.location || "地点未定"}</dd></div>
                    </dl>
                </section>
            )}
        </div>
    );
}
