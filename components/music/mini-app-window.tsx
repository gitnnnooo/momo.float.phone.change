// components/music/mini-app-window.tsx — Draggable & resizable mini floating window
"use client";

import { useRef, useState, useCallback, useEffect, type ReactNode, type CSSProperties } from "react";

// Original phone screen dimensions — content renders at this size then scales down
const PHONE_W = 390;
const PHONE_H = 844;
/** 手机金属边框宽度 */
const BEZEL = 6;
/** 顶部状态条高度（展开/关闭按钮） */
const STATUS_H = 20;

interface MiniAppWindowProps {
    children: ReactNode;
    onExpand?: () => void;
    title?: string;
    defaultWidth?: number;
    defaultHeight?: number;
    minWidth?: number;
    minHeight?: number;
    visible?: boolean;
}

export default function MiniAppWindow({
    children, onExpand, title,
    defaultWidth = 200,
    defaultHeight = 360,
    minWidth = 140,
    minHeight = 160,
    visible = true,
}: MiniAppWindowProps) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState({ x: 20, y: 60 });
    const [size, setSize] = useState({ w: defaultWidth, h: defaultHeight });
    const [keyboardInset, setKeyboardInset] = useState(0);
    const [boundsH, setBoundsH] = useState(0);
    const [dragArmed, setDragArmed] = useState(false);
    const dragState = useRef<{ startX: number; startY: number; startPosX: number; startPosY: number } | null>(null);
    // 拖动过程中用 transform 位移，松手才提交到 left/top：
    // 直接改 left/top 会让整个缩放后的聊天界面每帧重新布局/重绘，手机上会闪烁。
    const dragOffsetRef = useRef({ x: 0, y: 0 });
    const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
    const pendingDrag = useRef<{ pointerId: number; startX: number; startY: number; lastX: number; lastY: number; startPosX: number; startPosY: number } | null>(null);
    const longPressTimer = useRef<number | null>(null);
    const resizeState = useRef<{ startX: number; startY: number; startW: number; startH: number } | null>(null);

    // 小窗内打字时，键盘会覆盖屏幕底部；把窗口抬到键盘上方，避免输入框被挡住
    useEffect(() => {
        const viewport = window.visualViewport;
        if (!viewport) return;
        const sync = () => setKeyboardInset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop));
        sync();
        viewport.addEventListener("resize", sync);
        viewport.addEventListener("scroll", sync);
        return () => {
            viewport.removeEventListener("resize", sync);
            viewport.removeEventListener("scroll", sync);
        };
    }, []);

    useEffect(() => {
        const bounds = (containerRef.current?.closest("[data-ui='phone-screen']") || containerRef.current?.parentElement) as HTMLElement | null;
        if (!bounds) return;
        const sync = () => setBoundsH(bounds.clientHeight);
        sync();
        const observer = new ResizeObserver(sync);
        observer.observe(bounds);
        return () => observer.disconnect();
    }, []);

    // 屏幕宽度去掉左右金属边框后再按 390 基准缩放
    const screenW = Math.max(1, size.w - BEZEL * 2);
    const scale = screenW / PHONE_W;
    const screenH = boundsH || PHONE_H;
    const visibleH = Math.max(minHeight, screenH - keyboardInset - 8);
    const displayH = Math.max(BEZEL * 2 + STATUS_H + 40, Math.min(size.h, visibleH));
    const displayY = Math.max(0, Math.min(pos.y, screenH - displayH - keyboardInset));
    const contentH = displayH - BEZEL * 2 - STATUS_H;

    // Clamp position within the phone screen
    const clamp = useCallback((x: number, y: number, w: number, h: number) => {
        const bounds = (containerRef.current?.closest("[data-ui='phone-screen']") || containerRef.current?.parentElement) as HTMLElement | null;
        if (!bounds) return { x, y };
        const pw = bounds.clientWidth;
        const ph = bounds.clientHeight;
        return {
            x: Math.max(0, Math.min(x, pw - w)),
            y: Math.max(0, Math.min(y, ph - h)),
        };
    }, []);

    // ── 长按底部拖动条再拖动窗口 ──
    const clearLongPress = useCallback(() => {
        if (longPressTimer.current !== null) {
            window.clearTimeout(longPressTimer.current);
            longPressTimer.current = null;
        }
    }, []);

    useEffect(() => clearLongPress, [clearLongPress]);

    const onDragStart = useCallback((e: React.PointerEvent) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        pendingDrag.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            startPosX: pos.x,
            startPosY: pos.y,
        };
        clearLongPress();
        longPressTimer.current = window.setTimeout(() => {
            longPressTimer.current = null;
            const pending = pendingDrag.current;
            if (!pending) return;
            dragState.current = {
                startX: pending.lastX,
                startY: pending.lastY,
                startPosX: pending.startPosX,
                startPosY: pending.startPosY,
            };
            setDragArmed(true);
        }, 320);
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
    }, [pos, clearLongPress]);

    const onDragMove = useCallback((e: React.PointerEvent) => {
        const pending = pendingDrag.current;
        if (!pending || pending.pointerId !== e.pointerId) return;
        pending.lastX = e.clientX;
        pending.lastY = e.clientY;
        if (!dragState.current) {
            // 长按还没生效时移动过多，取消本次长按
            if (Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY) > 8) {
                clearLongPress();
                pendingDrag.current = null;
            }
            return;
        }
        const dx = e.clientX - dragState.current.startX;
        const dy = e.clientY - dragState.current.startY;
        const clamped = clamp(dragState.current.startPosX + dx, dragState.current.startPosY + dy, size.w, size.h);
        const offset = {
            x: clamped.x - dragState.current.startPosX,
            y: clamped.y - dragState.current.startPosY,
        };
        dragOffsetRef.current = offset;
        setDragOffset(offset);
    }, [size, clamp, clearLongPress]);

    const onDragEnd = useCallback(() => {
        clearLongPress();
        pendingDrag.current = null;
        if (dragState.current) {
            dragState.current = null;
            setDragArmed(false);
        }
        const offset = dragOffsetRef.current;
        if (offset.x || offset.y) {
            dragOffsetRef.current = { x: 0, y: 0 };
            setDragOffset({ x: 0, y: 0 });
            setPos(prev => clamp(prev.x + offset.x, prev.y + offset.y, size.w, size.h));
        }
    }, [clearLongPress, clamp, size]);

    // ── Resize (bottom-right corner, free aspect ratio) ──
    const onResizeStart = useCallback((e: React.PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        resizeState.current = { startX: e.clientX, startY: e.clientY, startW: size.w, startH: size.h };
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
    }, [size]);

    const onResizeMove = useCallback((e: React.PointerEvent) => {
        if (!resizeState.current) return;
        const dx = e.clientX - resizeState.current.startX;
        const dy = e.clientY - resizeState.current.startY;
        const newW = Math.max(minWidth, resizeState.current.startW + dx);
        // 高度上限：屏幕内容保持不超过手机原始宽高比
        const maxH = Math.max(1, newW - BEZEL * 2) * (PHONE_H / PHONE_W) + STATUS_H + BEZEL * 2;
        const newH = Math.min(maxH, Math.max(minHeight, resizeState.current.startH + dy));
        setSize({ w: newW, h: newH });
        const clamped = clamp(pos.x, pos.y, newW, newH);
        setPos(clamped);
    }, [pos, minWidth, minHeight, clamp]);

    const onResizeEnd = useCallback(() => { resizeState.current = null; }, []);

    // Initial clamp
    useEffect(() => {
        const clamped = clamp(pos.x, pos.y, size.w, size.h);
        if (clamped.x !== pos.x || clamped.y !== pos.y) setPos(clamped);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    return (
        <div
            ref={containerRef}
            className="mini-app-window"
            aria-label={title}
            style={{
                left: pos.x,
                top: displayY,
                width: size.w,
                height: displayH,
                display: visible ? undefined : "none",
                transform: dragOffset.x || dragOffset.y ? `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)` : undefined,
                willChange: dragOffset.x || dragOffset.y ? "transform" : undefined,
            }}
        >
            {/* 金属边框 + 白色屏幕，整体做成一部悬浮的小手机 */}
            <div className="mini-phone-frame">
                <div className="mini-phone-screen">
                    {/* Content — render at full phone width, scale by width, internal scroll */}
                    <div className="mini-app-content">
                        <div
                            className="mini-app-inner"
                            style={{
                                width: PHONE_W,
                                height: contentH / scale,
                                transform: `scale(${scale})`,
                                transformOrigin: "top left",
                                // 在缩放层自身也做一圈圆角：部分浏览器（Edge/Safari）裁切
                                // 合成层时不可靠，方形边角会冒出白色屏幕的圆弧。
                                "--mini-radius": `${24 / scale}px`,
                            } as CSSProperties}
                        >
                            {children}
                        </div>
                    </div>

                    {/* 底部拖动条 —— 长按后可拖动窗口，右上角展开 */}
                    <div
                        className="mini-phone-dragbar"
                        data-dragging={dragArmed ? "true" : undefined}
                        onPointerDown={onDragStart}
                        onPointerMove={onDragMove}
                        onPointerUp={onDragEnd}
                        onPointerCancel={onDragEnd}
                    >
                        <div className="mini-phone-actions">
                            {onExpand && (
                                <button
                                    className="mini-phone-btn"
                                    onPointerDown={e => e.stopPropagation()}
                                    onClick={onExpand}
                                    title="展开"
                                >
                                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                                        <polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" />
                                        <line x1="21" y1="3" x2="14" y2="10" /><line x1="3" y1="21" x2="10" y2="14" />
                                    </svg>
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* Resize handle */}
            <div
                className="mini-app-resize"
                onPointerDown={onResizeStart}
                onPointerMove={onResizeMove}
                onPointerUp={onResizeEnd}
                onPointerCancel={onResizeEnd}
            />
        </div>
    );
}
