"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { mdiChatProcessingOutline } from "@mdi/js";
import {
    CHAT_APP_SETTINGS_UPDATED_EVENT,
    CHAT_MESSAGE_PUSHED_EVENT,
    hydrateChatStorage,
    loadChatAppSettings,
    loadChatSessions,
} from "@/lib/chat-storage";
import { CHAT_OFFLINE_UNREAD_UPDATED_EVENT, getChatOfflineUnread } from "@/lib/chat-offline-unread";
import { hydrateKvDb, kvGet, kvSet } from "@/lib/kv-db";

/** 是否有任意聊天室存在未读（线上未读 + 线下未读） */
function hasAnyUnreadSession(): boolean {
    return loadChatSessions().some(session =>
        Math.max(0, Number(session.unreadCount) || 0) + getChatOfflineUnread(session.id) > 0
    );
}

/** 小手机悬浮键纵向位置（0~1 比例） */
const POSITION_Y_KEY = "ai_phone_mini_phone_ball_y_v1";
/** 小手机悬浮键横向位置（0~1 比例；0 = 贴左，1 = 贴右） */
const POSITION_X_KEY = "ai_phone_mini_phone_ball_x_v1";

/** 图标尺寸，需与 CSS 中的 .mini-phone-launcher 保持一致 */
const BTN_W = 36;
const BTN_H = 64;
/** 完整显示时距离屏幕边缘的留白 */
const EDGE_GAP = 8;
/** 靠近左右边缘多少比例内松手时自动贴边（只露出一半） */
const SNAP_EDGE = 0.1;

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function loadNumber(key: string): number | null {
    const raw = kvGet(key);
    if (raw === null || raw === "") return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
}

/** 纵向始终保持完整可见 */
function clampY(value: number, height: number): number {
    const margin = Math.min(0.5, (BTN_H / 2 + EDGE_GAP) / Math.max(1, height));
    return clamp(value, margin, 1 - margin);
}

/** 横向：靠近左右边缘则吸附为 0/1（只露一半），否则保持完整可见 */
function resolveX(value: number, width: number): number {
    if (value <= SNAP_EDGE) return 0;
    if (value >= 1 - SNAP_EDGE) return 1;
    const margin = Math.min(0.5, (BTN_W / 2 + EDGE_GAP) / Math.max(1, width));
    return clamp(value, margin, 1 - margin);
}

function loadY(): number {
    const saved = loadNumber(POSITION_Y_KEY);
    return saved === null ? 0.58 : clamp(saved, 0, 1);
}

export function MiniPhoneLauncher({ open, onToggle }: { open: boolean; onToggle: () => void }) {
    const [enabled, setEnabled] = useState(() => loadChatAppSettings().miniPhoneEnabled === true);
    const [hasUnread, setHasUnread] = useState(hasAnyUnreadSession);
    /** x 为 null 表示还没测量过父容器，先按右侧留白渲染 */
    const [x, setX] = useState<number | null>(() => loadNumber(POSITION_X_KEY));
    const [y, setY] = useState(loadY);
    const [dragging, setDragging] = useState(false);
    const anchorRef = useRef<HTMLDivElement | null>(null);
    const xRef = useRef<number | null>(x);
    const yRef = useRef(y);
    xRef.current = x;
    yRef.current = y;
    const dragRef = useRef<{
        id: number;
        startX: number;
        startY: number;
        startPosX: number;
        startPosY: number;
        width: number;
        height: number;
        moved: boolean;
    } | null>(null);
    const suppressClickRef = useRef(false);

    useEffect(() => {
        const sync = () => setEnabled(loadChatAppSettings().miniPhoneEnabled === true);
        window.addEventListener(CHAT_APP_SETTINGS_UPDATED_EVENT, sync);
        return () => window.removeEventListener(CHAT_APP_SETTINGS_UPDATED_EVENT, sync);
    }, []);

    // 未读红点：消息推送/已读/线下未读变化时重新计算
    useEffect(() => {
        const sync = () => setHasUnread(hasAnyUnreadSession());
        sync();
        Promise.all([hydrateChatStorage(), hydrateKvDb()]).then(sync).catch(() => {});
        const events = [
            CHAT_MESSAGE_PUSHED_EVENT,
            "chat-messages-updated",
            CHAT_OFFLINE_UNREAD_UPDATED_EVENT,
            "chat-sessions-updated",
        ];
        events.forEach(event => window.addEventListener(event, sync));
        return () => events.forEach(event => window.removeEventListener(event, sync));
    }, []);

    // 首次显示时测量父容器：没有横向记录就默认停在右侧，并把旧的纵向位置夹回完整可见范围
    useLayoutEffect(() => {
        const parent = anchorRef.current?.offsetParent;
        if (!(parent instanceof HTMLElement)) return;
        const width = parent.clientWidth;
        const height = parent.clientHeight;
        if (xRef.current === null) {
            const nextX = 1 - Math.min(0.5, (BTN_W / 2 + EDGE_GAP) / Math.max(1, width));
            xRef.current = nextX;
            setX(nextX);
        }
        const nextY = clampY(yRef.current, height);
        if (nextY !== yRef.current) {
            yRef.current = nextY;
            setY(nextY);
        }
    }, [enabled, open]);

    const onPointerDown = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        if (!event.isPrimary || event.button !== 0) return;
        const anchor = event.currentTarget.parentElement;
        const parent = anchor?.offsetParent;
        if (!anchor || !(parent instanceof HTMLElement)) return;
        if (event.pointerType === "touch") event.preventDefault();
        event.stopPropagation();
        suppressClickRef.current = false;
        setDragging(true);
        const width = parent.clientWidth;
        dragRef.current = {
            id: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            startPosX: xRef.current ?? 1 - Math.min(0.5, (BTN_W / 2 + EDGE_GAP) / Math.max(1, width)),
            startPosY: yRef.current,
            width,
            height: parent.clientHeight,
            moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
    }, []);

    const onPointerMove = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.id !== event.pointerId) return;
        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) < 5) return;
        drag.moved = true;
        const nextX = clamp(drag.startPosX + dx / Math.max(1, drag.width), 0, 1);
        const nextY = clampY(drag.startPosY + dy / Math.max(1, drag.height), drag.height);
        xRef.current = nextX;
        yRef.current = nextY;
        setX(nextX);
        setY(nextY);
    }, []);

    const endDrag = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
        const drag = dragRef.current;
        if (!drag || drag.id !== event.pointerId) return;
        dragRef.current = null;
        setDragging(false);
        if (drag.moved) {
            suppressClickRef.current = true;
            // 松手时靠近左右边缘则自动贴边，只露出一半
            const nextX = resolveX(xRef.current ?? 0, drag.width);
            const nextY = clampY(yRef.current, drag.height);
            xRef.current = nextX;
            yRef.current = nextY;
            setX(nextX);
            setY(nextY);
            kvSet(POSITION_X_KEY, String(nextX));
            kvSet(POSITION_Y_KEY, String(nextY));
        } else if (event.type === "pointerup" && event.pointerType === "touch") {
            // 触摸在 pointer capture 下可能不会派发原生 click
            event.stopPropagation();
            suppressClickRef.current = true;
            onToggle();
        }
    }, [onToggle]);

    const onClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        if (!suppressClickRef.current || event.detail === 0) onToggle();
        suppressClickRef.current = false;
    }, [onToggle]);

    if (!enabled) return null;

    // 贴左边时图标左半部分在屏幕外，未读点改到右上角，避免被裁掉
    const dockSide = x !== null && x <= 0.001 ? "left" : x !== null && x >= 0.999 ? "right" : undefined;

    return (
        <div
            ref={anchorRef}
            className="mini-phone-launcher"
            data-dragging={dragging ? "true" : undefined}
            data-open={open ? "true" : undefined}
            data-dock-side={dockSide}
            style={x === null
                ? { top: `${y * 100}%`, right: EDGE_GAP, transform: "translateY(-50%)" }
                : { top: `${y * 100}%`, left: `${x * 100}%`, transform: "translate(-50%, -50%)" }}
        >
            <button
                type="button"
                className="mini-phone-launcher-btn"
                aria-label={open ? "收起聊天小手机" : "打开聊天小手机"}
                aria-expanded={open}
                title={open ? "收起小手机" : "小手机"}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onLostPointerCapture={endDrag}
                onClick={onClick}
            >
                <span className="mini-phone-launcher-screen">
                    <svg viewBox="0 0 24 24" width={16} height={16} fill="currentColor" aria-hidden>
                        <path d={mdiChatProcessingOutline} />
                    </svg>
                </span>
                {hasUnread && <span className="mini-phone-launcher-dot" aria-hidden />}
            </button>
        </div>
    );
}
