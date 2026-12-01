"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

const VIEW_WIDTH = 240;
const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), max);
}

export function AvatarCropDialog({
    src,
    title = "调整头像",
    aspectRatio = 1,
    shape = "circle",
    outputSize = 320,
    showCirclePreview = false,
    onCancel,
    onConfirm,
}: {
    src: string;
    title?: string;
    /** 裁剪框宽高比，默认 1（正方形） */
    aspectRatio?: number;
    shape?: "circle" | "rect";
    /** 输出图宽度（像素） */
    outputSize?: number;
    /** 在裁剪框旁边展示聊天列表使用的圆形头像效果 */
    showCirclePreview?: boolean;
    onCancel: () => void;
    onConfirm: (dataUrl: string) => void;
}) {
    const [image, setImage] = useState<HTMLImageElement | null>(null);
    const [zoom, setZoom] = useState(1);
    const [focus, setFocus] = useState({ x: 0, y: 0 });
    const dragRef = useRef<{ startX: number; startY: number; focusX: number; focusY: number } | null>(null);

    const viewW = showCirclePreview ? 180 : VIEW_WIDTH;
    const viewH = Math.round(viewW / aspectRatio);

    useEffect(() => {
        const img = new Image();
        img.onload = () => {
            setImage(img);
            setZoom(1);
            setFocus({ x: img.width / 2, y: img.height / 2 });
        };
        img.src = src;
        return () => {
            img.onload = null;
        };
    }, [src]);

    const clampFocus = (x: number, y: number, img: HTMLImageElement, scale: number) => {
        const halfW = viewW / (2 * scale);
        const halfH = viewH / (2 * scale);
        return {
            x: clamp(x, halfW, Math.max(halfW, img.width - halfW)),
            y: clamp(y, halfH, Math.max(halfH, img.height - halfH)),
        };
    };

    const baseScale = image ? Math.max(viewW / image.width, viewH / image.height) : 1;
    const scale = baseScale * zoom;
    const offsetX = viewW / 2 - focus.x * scale;
    const offsetY = viewH / 2 - focus.y * scale;

    // 聊天列表圆形头像展示的是裁剪区域中间的正方形部分
    const previewSize = 72;
    const previewScale = previewSize / viewW;
    const previewImgWidth = image ? image.width * scale * previewScale : 0;
    const previewImgHeight = image ? image.height * scale * previewScale : 0;
    const previewOffsetX = offsetX * previewScale;
    const previewOffsetY = (offsetY - (viewH - viewW) / 2) * previewScale;

    const updateZoom = (nextZoom: number) => {
        if (!image) return;
        setZoom(nextZoom);
        setFocus((prev) => clampFocus(prev.x, prev.y, image, baseScale * nextZoom));
    };

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (!image) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = { startX: event.clientX, startY: event.clientY, focusX: focus.x, focusY: focus.y };
    };

    const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const drag = dragRef.current;
        if (!image || !drag) return;
        setFocus(
            clampFocus(
                drag.focusX - (event.clientX - drag.startX) / scale,
                drag.focusY - (event.clientY - drag.startY) / scale,
                image,
                scale,
            ),
        );
    };

    const handlePointerUp = () => {
        dragRef.current = null;
    };

    const handleConfirm = () => {
        if (!image) return;
        const outW = Math.round(outputSize);
        const outH = Math.round(outputSize / aspectRatio);
        const canvas = document.createElement("canvas");
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        const sourceW = viewW / scale;
        const sourceH = viewH / scale;
        ctx.drawImage(
            image,
            focus.x - sourceW / 2,
            focus.y - sourceH / 2,
            sourceW,
            sourceH,
            0,
            0,
            outW,
            outH,
        );
        onConfirm(canvas.toDataURL("image/webp", 0.85));
    };

    return (
        <div className="modal-overlay" onClick={onCancel}>
            <div
                className="modal-dialog"
                style={showCirclePreview ? { width: "auto", maxWidth: "94%", padding: 16 } : undefined}
                onClick={(event) => event.stopPropagation()}
            >
                <div className="flex w-full items-center justify-between">
                    <span className="modal-header-title">{title}</span>
                    <button type="button" onClick={onCancel} className="ui-link-btn" aria-label="关闭">
                        <X size={16} />
                    </button>
                </div>

                <div className="flex items-center gap-3">
                    <div
                        className={`relative shrink-0 touch-none overflow-hidden bg-black/50 ${shape === "circle" ? "rounded-full" : "rounded-[12px]"}`}
                        style={{ width: viewW, height: viewH, cursor: image ? "grab" : "default" }}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerUp}
                    >
                        {image && (
                            <img
                                src={src}
                                alt=""
                                draggable={false}
                                className="pointer-events-none max-w-none select-none"
                                style={{
                                    width: image.width * scale,
                                    height: image.height * scale,
                                    transform: `translate(${offsetX}px, ${offsetY}px)`,
                                }}
                            />
                        )}
                        <div
                            className={`pointer-events-none absolute inset-0 ring-2 ring-inset ring-white/60 ${shape === "circle" ? "rounded-full" : "rounded-[12px]"}`}
                        />
                    </div>

                    {showCirclePreview && (
                        <div className="flex shrink-0 flex-col items-center gap-1">
                            <div
                                className="relative overflow-hidden rounded-full border border-[var(--c-panel-border)] bg-black/50"
                                style={{ width: previewSize, height: previewSize }}
                            >
                                {image && (
                                    <img
                                        src={src}
                                        alt=""
                                        draggable={false}
                                        className="pointer-events-none max-w-none select-none"
                                        style={{
                                            width: previewImgWidth,
                                            height: previewImgHeight,
                                            transform: `translate(${previewOffsetX}px, ${previewOffsetY}px)`,
                                        }}
                                    />
                                )}
                            </div>
                            <span className="ts-8 leading-tight text-[var(--c-text)] opacity-60">聊天头像</span>
                        </div>
                    )}
                </div>

                <div className="flex w-full flex-col gap-1">
                    <input
                        type="range"
                        min={MIN_ZOOM}
                        max={MAX_ZOOM}
                        step={0.01}
                        value={zoom}
                        disabled={!image}
                        onChange={(event) => updateZoom(Number(event.target.value))}
                        className="w-full accent-[var(--c-icon-active)]"
                        aria-label="缩放"
                    />
                    <p className="menu-desc m-0 text-center">拖动图片调整位置，滑动缩放</p>
                </div>

                <div className="flex w-full gap-3">
                    <button type="button" onClick={onCancel} className="ui-btn flex-1">
                        取消
                    </button>
                    <button type="button" onClick={handleConfirm} className="ui-btn ui-btn-primary flex-1">
                        确定
                    </button>
                </div>
            </div>
        </div>
    );
}
