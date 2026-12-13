// lib/world-state-clock.ts
// 世界时钟：真实时间感知开 → 真实时间；关 → 世界组内冻结的虚拟时间（不推进）。

import { loadChatAppSettings } from "./chat-storage";
import { updateWorldState } from "./world-state-storage";
import type { WorldState, WorldTimeMode } from "./world-state-types";

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function pad2(value: number): string {
    return value < 10 ? `0${value}` : `${value}`;
}

export function resolveWorldTimeMode(): WorldTimeMode {
    return loadChatAppSettings().timeAware === false ? "virtual" : "real";
}

export function formatWorldDateKey(date: Date): string {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function formatWorldClock(date: Date): string {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatWorldDateLabel(date: Date): string {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAY_LABELS[date.getDay()]}`;
}

/** 世界周起始（周一）YYYY-MM-DD */
export function getWorldWeekStart(date: Date): string {
    const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const diff = (monday.getDay() + 6) % 7;
    monday.setDate(monday.getDate() - diff);
    return formatWorldDateKey(monday);
}

export function addWorldDays(date: Date, days: number): Date {
    const next = new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes());
    next.setDate(next.getDate() + days);
    return next;
}

/** 一天中的时段，用于简报的生活体感。 */
export function resolveWorldDayPart(date: Date): string {
    const hour = date.getHours();
    if (hour < 5) return "凌晨";
    if (hour < 8) return "清晨";
    if (hour < 11) return "上午";
    if (hour < 13) return "中午";
    if (hour < 17) return "下午";
    if (hour < 19) return "傍晚";
    if (hour < 23) return "夜晚";
    return "深夜";
}

/**
 * 解析世界此刻。
 * - 真实模式：直接返回系统时间。
 * - 虚拟模式：返回冻结的 virtualNow；未设置时退回状态更新时间（保证时间不推进）。
 * 该函数只读，不写存储，可安全用于提示词装配。
 */
export function resolveWorldNow(state: WorldState, timeAware?: boolean): Date {
    const virtual = (timeAware ?? loadChatAppSettings().timeAware) === false;
    if (!virtual) return new Date();
    if (state.virtualNow) {
        const frozen = new Date(state.virtualNow);
        if (!Number.isNaN(frozen.getTime())) return frozen;
    }
    const fallback = new Date(state.updatedAt);
    return Number.isNaN(fallback.getTime()) ? new Date(0) : fallback;
}

export function isWorldClockFrozen(state: WorldState, timeAware?: boolean): boolean {
    return (timeAware ?? loadChatAppSettings().timeAware) === false;
}
export function setWorldVirtualNow(groupId: string, iso: string): void {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return;
    updateWorldState(groupId, state => ({
        ...state,
        timeMode: "virtual",
        virtualNow: date.toISOString(),
        needsVirtualTimeInput: false,
    }));
}

/** 直接把虚拟时钟对齐到系统当前时间。 */
export function alignWorldVirtualNowToSystem(groupId: string): void {
    setWorldVirtualNow(groupId, new Date().toISOString());
}

/**
 * 根据「真实时间感知」开关同步世界时间模式。
 * 从真实切到虚拟时，标记 needsVirtualTimeInput，等待用户在「世界动态」里填写。
 */
export function syncWorldTimeMode(groupId: string, state: WorldState): WorldState {
    const desired = resolveWorldTimeMode();
    if (state.timeMode === desired && (desired === "real" || state.virtualNow !== undefined)) {
        // 模式没变时，仍在校验虚拟时钟是否需要填写
        if (desired === "virtual" && !state.virtualNow && !state.needsVirtualTimeInput) {
            return updateWorldState(groupId, current => ({ ...current, needsVirtualTimeInput: true }));
        }
        return state;
    }
    if (desired === "real") {
        if (state.timeMode === "real" && state.virtualNow === null) return state;
        return updateWorldState(groupId, current => ({
            ...current,
            timeMode: "real",
            virtualNow: null,
            needsVirtualTimeInput: false,
        }));
    }
    return updateWorldState(groupId, current => ({
        ...current,
        timeMode: "virtual",
        virtualNow: null,
        needsVirtualTimeInput: true,
    }));
}
