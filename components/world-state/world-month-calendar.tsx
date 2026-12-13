"use client";

// components/world-state/world-month-calendar.tsx
// 世界动态里的月历：与「假日日程」同一份节令数据（法定假期、调休、公历/农历节日、自定义节日），
// 不涉及角色日程。每格显示日期、农历或节日名，休息日/补班日单独打标。

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { getHolidayDay, getLunarDayLabel, loadCustomHolidays, type HolidayDay } from "@/lib/holiday-calendar";
import { formatWorldDateKey } from "@/lib/world-state-clock";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const MONTH_LABELS = ["一月", "二月", "三月", "四月", "五月", "六月", "七月", "八月", "九月", "十月", "十一月", "十二月"];
const CELL_COUNT = 42;

type CalendarCell = {
    dateKey: string;
    dayNumber: number;
    inMonth: boolean;
    isToday: boolean;
    /** 节日名优先，其次假期名，最后农历 */
    label: string;
    holiday: HolidayDay;
};

function parseMonthKey(value: string): { year: number; month: number } {
    const [year, month] = value.split("-").map(Number);
    return { year, month };
}

function buildCells(monthKey: string, todayKey: string): CalendarCell[] {
    const { year, month } = parseMonthKey(monthKey);
    const firstDay = new Date(year, month - 1, 1);
    // 周一为一周起点
    const offset = (firstDay.getDay() + 6) % 7;
    const start = new Date(year, month - 1, 1 - offset);
    const customHolidays = loadCustomHolidays();

    return Array.from({ length: CELL_COUNT }, (_, index) => {
        const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
        const dateKey = formatWorldDateKey(date);
        const holiday = getHolidayDay(dateKey, customHolidays);
        const lunar = getLunarDayLabel(dateKey);
        const label = holiday.festivals.length > 0
            ? holiday.festivals.join("/")
            : holiday.isRest && holiday.restName
                ? holiday.restName
                : lunar;
        return {
            dateKey,
            dayNumber: date.getDate(),
            inMonth: date.getMonth() === month - 1,
            isToday: dateKey === todayKey,
            label,
            holiday,
        };
    });
}

export function WorldMonthCalendar({ todayKey }: { todayKey: string }) {
    const [monthKey, setMonthKey] = useState(() => todayKey.slice(0, 7));

    const cells = useMemo(() => buildCells(monthKey, todayKey), [monthKey, todayKey]);
    const { year, month } = parseMonthKey(monthKey);
    const todayMonthKey = todayKey.slice(0, 7);

    const shiftMonth = (delta: number) => {
        const next = new Date(year, month - 1 + delta, 1);
        setMonthKey(formatWorldDateKey(next).slice(0, 7));
    };

    return (
        <div className="ws-section ws-cal">
            <div className="ws-cal-head">
                <button type="button" className="ws-cal-nav" onClick={() => shiftMonth(-1)} aria-label="上个月">
                    <ChevronLeft size={14} />
                </button>
                <span className="ws-cal-title">
                    {MONTH_LABELS[month - 1]} <em>{year}</em>
                </span>
                <button type="button" className="ws-cal-nav" onClick={() => shiftMonth(1)} aria-label="下个月">
                    <ChevronRight size={14} />
                </button>
                <button
                    type="button"
                    className="ws-cal-today-btn"
                    onClick={() => setMonthKey(todayMonthKey)}
                    disabled={monthKey === todayMonthKey}
                >
                    今
                </button>
            </div>

            <div className="ws-cal-grid">
                {WEEKDAYS.map(weekday => (
                    <span key={weekday} className="ws-cal-weekday">{weekday}</span>
                ))}
                {cells.map(cell => {
                    const classNames = ["ws-cal-cell"];
                    if (!cell.inMonth) classNames.push("is-out");
                    if (cell.isToday) classNames.push("is-today");
                    if (cell.holiday.isRest) classNames.push("is-rest");
                    if (cell.holiday.isWeekend && cell.inMonth) classNames.push("is-weekend");
                    return (
                        <div key={cell.dateKey} className={classNames.join(" ")}>
                            <span className="ws-cal-num">{cell.dayNumber}</span>
                            {cell.label ? <span className="ws-cal-label">{cell.label}</span> : null}
                            <span className="ws-cal-badges">
                                {cell.holiday.isRest ? <span className="ws-cal-badge is-rest">休</span> : null}
                                {cell.holiday.isMakeupWork ? <span className="ws-cal-badge is-work">班</span> : null}
                            </span>
                        </div>
                    );
                })}
            </div>

            <div className="ws-cal-legend">
                <span><i className="is-rest" />法定假期</span>
                <span><i className="is-work" />调休补班</span>
                <span><i className="is-fest" />节日</span>
                <span><i className="is-today-mark" />今天</span>
            </div>
        </div>
    );
}
