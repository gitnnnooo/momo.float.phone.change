"use client";
// 选择「和谁一起听」：列出可用的单聊会话
import { useEffect, useState } from "react";
import { X, Headphones } from "lucide-react";
import { loadChatSessions, type ChatSession } from "@/lib/chat-storage";
import { loadCharacters } from "@/lib/character-storage";
import type { Character } from "@/lib/character-types";
import type { MusicTrack } from "@/lib/music-storage";

type Props = {
    tracks: MusicTrack[];
    onClose: () => void;
    onPick: (session: ChatSession, character: Character | undefined) => void;
};

export function ListeningChatPicker({ tracks, onClose, onPick }: Props) {
    const [sessions, setSessions] = useState<ChatSession[]>([]);
    const [characters, setCharacters] = useState<Character[]>([]);

    useEffect(() => {
        setCharacters(loadCharacters());
        setSessions(loadChatSessions().filter(item => !item.isGroup && !(item as any).isSpectator && item.contactId));
    }, []);

    return (
        <div className="music-settings-modal-overlay" style={{ zIndex: 130 }} onClick={onClose}>
            <div
                className="music-settings-modal-dialog"
                style={{ maxHeight: "76vh", display: "flex", flexDirection: "column", padding: "16px 18px" }}
                onClick={e => e.stopPropagation()}
            >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "6px" }}>
                    <div style={{ fontSize: "16px", fontWeight: "600", color: "var(--c-music-text, #1d1d1f)" }}>
                        和谁一起听
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        style={{ border: 0, background: "none", cursor: "pointer", color: "var(--c-music-accent)" }}
                        aria-label="关闭选择一起听对象"
                    >
                        <X size={20} strokeWidth={1.8} />
                    </button>
                </div>
                <div style={{ fontSize: "12px", color: "var(--c-music-accent)", marginBottom: "10px" }}>
                    {tracks.length > 1 ? `将连续播放这 ${tracks.length} 首，播完自动结束一起听` : `将一起听「${tracks[0]?.title || ""}」，播完自动结束`}
                </div>
                <div style={{ flex: 1, minHeight: 0, overflowY: "auto", display: "flex", flexDirection: "column", gap: "6px" }}>
                    {sessions.length === 0 && (
                        <div className="music-empty" style={{ padding: "20px 0" }}>
                            <div className="music-empty-text">还没有可以一起听的聊天</div>
                        </div>
                    )}
                    {sessions.map(session => {
                        const character = characters.find(item => item.id === session.contactId);
                        const avatar = character?.chatAvatar || character?.avatar;
                        const name = (session as any).alias || character?.name || "未命名角色";
                        return (
                            <button
                                key={session.id}
                                type="button"
                                onClick={() => onPick(session, character)}
                                style={{
                                    width: "100%",
                                    display: "flex",
                                    alignItems: "center",
                                    gap: "10px",
                                    padding: "8px 10px",
                                    border: "none",
                                    background: "var(--c-music-surface, rgba(0,0,0,0.03))",
                                    borderRadius: "12px",
                                    cursor: "pointer",
                                    textAlign: "left",
                                }}
                            >
                                <div style={{ width: "38px", height: "38px", borderRadius: "50%", overflow: "hidden", flexShrink: 0, background: "rgba(0,0,0,0.06)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                                    {avatar ? (
                                        <img src={avatar} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                                    ) : (
                                        <Headphones size={18} color="var(--c-music-accent)" />
                                    )}
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ fontSize: "13px", fontWeight: "600", color: "var(--c-music-text)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                        {name}
                                    </div>
                                    <div style={{ fontSize: "11px", color: "var(--c-music-accent)", marginTop: "2px" }}>
                                        单聊
                                    </div>
                                </div>
                                <Headphones size={18} color="var(--c-music-accent)" />
                            </button>
                        );
                    })}
                </div>
            </div>
        </div>
    );
}
