"use client";
// components/emotion/emotion-mini-bar.tsx
// 聊天页的轻量情绪条：只显示情绪词，点开看此刻的三股劲儿；详情在桌面「情绪系统」。

import { useEffect, useState } from "react";
import { Heart } from "lucide-react";
import { DRIVE_LABELS, type EmotionState } from "@/lib/emotion-types";
import { driveTier, topDrives } from "@/lib/emotion-engine";
import { isEmotionEnabledForCharacter, tickEmotionStateIfExists } from "@/lib/emotion-service";

export function EmotionMiniBar({ scopeId, characterId }: { scopeId: string; characterId: string }) {
    const [state, setState] = useState<EmotionState | null>(null);
    const [open, setOpen] = useState(false);

    const reload = () => {
        // 没参与情绪系统的角色不显示这条。
        if (!characterId || !isEmotionEnabledForCharacter(characterId)) {
            setState(null);
            return;
        }
        setState(tickEmotionStateIfExists(scopeId, characterId));
    };

    useEffect(() => {
        reload();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scopeId, characterId]);

    if (!state) return null;

    const drives = topDrives(state, 3);

    return (
        <button
            type="button"
            className="emotion-mini-bar emotion-mini-inline"
            onClick={() => {
                if (!open) reload();
                setOpen(value => !value);
            }}
            onBlur={() => setOpen(false)}
            aria-label="此刻情绪"
        >
            <Heart size={12} strokeWidth={2} />
            <span className="emotion-mini-bar-label">{state.mood.label}</span>
            {open && (
                <span className="emotion-mini-pop">
                    <span style={{ display: "block", fontWeight: 600, marginBottom: 4 }}>
                        {state.mood.label} · 强度 {Math.round(state.mood.intensity)}
                    </span>
                    {state.mood.cause?.trim() && (
                        <span style={{ display: "block", opacity: 0.75 }}>来由：{state.mood.cause.trim()}</span>
                    )}
                    <span style={{ display: "block", marginTop: 6 }}>
                        {drives.length > 0
                            ? drives.map(({ id, drive }) => `${DRIVE_LABELS[id]} ${Math.round(drive.value)}（${driveTier(id, drive)}）`).join("、")
                            : "还没攒起什么劲儿"}
                    </span>
                </span>
            )}
        </button>
    );
}
