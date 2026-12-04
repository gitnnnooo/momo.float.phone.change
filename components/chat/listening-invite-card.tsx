"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Headphones, ListMusic, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import type { ChatMessage } from "@/lib/chat-storage";
import { loadChatMessages, pushChatMessage } from "@/lib/chat-storage";
import { getListeningRoom, subscribeListeningRoom, respondToListeningInvitation, requestListeningReply, leaveListeningRoom, joinGroupListeningAsUser, OPEN_LISTENING_MUSIC_EVENT } from "@/lib/listen-together";
import { useMusicPlayerOptional } from "@/lib/music-context";
import { requestMusicQueue } from "@/lib/music-navigation";

const serverSnapshot = () => null;
const formatDuration = (value: number) => {
    if (!value || !isFinite(value)) return "0:00";
    const minutes = Math.floor(value / 60);
    const seconds = Math.floor(value % 60);
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
};

export function ListeningInviteCard({ msg, readOnly = false }: { msg: ChatMessage; readOnly?: boolean }) {
    const room = useSyncExternalStore(subscribeListeningRoom, getListeningRoom, serverSnapshot);
    const music = useMusicPlayerOptional();
    const invite = msg.mediaData?.listeningInvite;
    const [failedCover, setFailedCover] = useState<string>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const status = room?.id === invite?.roomId && room?.sessionId === msg.sessionId ? room?.status : undefined;
    const label = status === "joined" ? "一起听中"
        : status === "declined" || invite?.response === "declined" ? "已婉拒"
        : status === "invited" ? "等待回应"
        : invite?.response === "accepted" ? "一起听已结束"
        : invite?.initiator === "character" ? "邀请已失效"
        : "邀请已发送";
    const actionable = !readOnly && status === "invited" && invite?.initiator === "character";
    const joined = !readOnly && status === "joined";
    const awaitingUserReply = !readOnly && invite?.initiator === "user" && status === "invited";
    const showStatusOnly = !joined && !actionable && !awaitingUserReply;
    const inviteCover = invite?.coverUrl && failedCover !== invite.coverUrl ? invite.coverUrl : undefined;
    const playingTrack = joined ? music?.currentTrack ?? null : null;
    const title = playingTrack?.title || invite?.title || "一起听";
    const artist = playingTrack?.artist || (playingTrack ? "" : invite?.artist) || "";
    const cover = playingTrack?.coverUrl || inviteCover;
    const total = playingTrack ? (music?.duration || playingTrack.duration || 0) : 0;
    const progress = playingTrack && total > 0 ? Math.min(100, ((music?.currentTime || 0) / total) * 100) : 0;

    // 一起听结束后，在对话里补一条结束提示（已有结束提示则不重复添加）
    useEffect(() => {
        if (status || invite?.response !== "accepted") return;
        const history = loadChatMessages(msg.sessionId);
        const cardTime = Date.parse(msg.createdAt) || 0;
        const latestInvite = [...history].reverse().find(item => item.mediaData?.listeningInvite);
        if (latestInvite?.id !== msg.id) return;
        const hasEndNotice = history.some(item =>
            item.role === "system"
            && (Date.parse(item.createdAt) || 0) >= cardTime
            && /结束了一起听|一起听已结束|退出了一起听/.test(item.content || "")
        );
        if (hasEndNotice) return;
        pushChatMessage({ sessionId: msg.sessionId, role: "system", content: "一起听已结束。" });
        window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId: msg.sessionId } }));
    }, [status, invite?.response, msg.id, msg.sessionId, msg.createdAt]);

    const respond = async (accept: boolean) => {
        if (!actionable || busy || !invite) return;
        setBusy(true); setError("");
        try { await respondToListeningInvitation(invite.roomId, msg.sessionId, accept); }
        catch (failure) { setError(failure instanceof Error ? failure.message : "操作失败，请重试"); }
        finally { setBusy(false); }
    };
    /** 在卡片上直接结束这次一起听 */
    const endListening = () => {
        const current = getListeningRoom();
        if (!current || current.id !== invite?.roomId) return;
        if (current.isGroup && current.userJoined === false) {
            joinGroupListeningAsUser(msg.sessionId);
            return;
        }
        leaveListeningRoom(msg.sessionId);
        pushChatMessage({
            sessionId: msg.sessionId,
            role: "system",
            content: current.status === "invited" ? "用户取消了一起听邀请。" : current.isGroup ? "用户退出了一起听。" : "用户结束了一起听。",
        });
        window.dispatchEvent(new CustomEvent("chat-messages-updated", { detail: { sessionId: msg.sessionId } }));
    };
    /** 一起听进行中：点击封面/歌曲信息进入一起听界面 */
    const openListeningRoom = () => {
        window.dispatchEvent(new CustomEvent(OPEN_LISTENING_MUSIC_EVENT, { detail: { sessionId: msg.sessionId } }));
    };

    return <div className="listening-music-card" data-status={status || invite?.response} role="group"
        aria-label={["一起听", title, artist, label].filter(Boolean).join("，")}>
        <div
            className="listening-music-main"
            {...(joined ? { role: "button", tabIndex: 0 } : {})}
            aria-label={joined ? "点击进入一起听" : undefined}
            onClick={e => { if (joined) { e.stopPropagation(); openListeningRoom(); } }}
            onKeyDown={e => { if (joined && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); e.stopPropagation(); openListeningRoom(); } }}
            style={joined ? { cursor: "pointer" } : undefined}
        >
            <div className="listening-music-cover" {...(joined && music?.isPlaying ? { "data-spinning": "" } : {})}>
                {cover
                    ? <img src={cover} alt="" draggable={false} onError={() => cover === inviteCover && setFailedCover(cover)} />
                    : <Headphones size={30} strokeWidth={1.2} />}
            </div>
            <div className="listening-music-info">
                <div className="listening-music-title">{title}</div>
                {artist && <div className="listening-music-artist">{artist}</div>}
                {joined && (
                    <>
                        <div className="listening-music-progress"><i style={{ width: `${progress}%` }} /></div>
                        <div className="listening-music-times">
                            <span>{formatDuration(music?.currentTime || 0)}</span>
                            <span>{formatDuration(total)}</span>
                        </div>
                        <div className="listening-music-controls listening-music-controls-inline">
                            <button type="button" onClick={e => { e.stopPropagation(); music?.prev(); }} aria-label="上一首" disabled={!music}>
                                <SkipBack size={12} strokeWidth={1.9} />
                            </button>
                            <button type="button" className="listening-music-play" onClick={e => { e.stopPropagation(); music?.togglePlay(); }} aria-label={music?.isPlaying ? "暂停" : "播放"} disabled={!music}>
                                {music?.isPlaying ? <Pause size={9} fill="currentColor" strokeWidth={0} /> : <Play size={9} fill="currentColor" strokeWidth={0} />}
                            </button>
                            <button type="button" onClick={e => { e.stopPropagation(); music?.next(); }} aria-label="下一首" disabled={!music}>
                                <SkipForward size={12} strokeWidth={1.9} />
                            </button>
                            <button type="button" onClick={e => { e.stopPropagation(); music?.openFullPlayer(); requestMusicQueue(); }} aria-label="播放列表" title="播放列表" disabled={!music || music.queue.length === 0}>
                                <ListMusic size={13} strokeWidth={1.9} />
                            </button>
                            <button type="button" className="listening-music-end" onClick={e => { e.stopPropagation(); endListening(); }}>结束</button>
                        </div>
                    </>
                )}
                {showStatusOnly && (
                    <div className="listening-music-controls listening-music-controls-inline">
                        <span className="listening-music-state">{label}</span>
                    </div>
                )}
            </div>
        </div>
        {!joined && (actionable || awaitingUserReply) && (
            <div className="listening-music-controls">
                {actionable ? (
                    <>
                        <button type="button" className="listening-music-decline" onClick={e => { e.stopPropagation(); void respond(false); }} disabled={busy}>婉拒</button>
                        <button type="button" className="listening-music-accept" onClick={e => { e.stopPropagation(); void respond(true); }} disabled={busy}>{busy ? "正在连接…" : "接受一起听"}</button>
                    </>
                ) : (
                    <>
                        <button type="button" className="listening-music-remind" onClick={e => { e.stopPropagation(); requestListeningReply(msg.sessionId); }}>提醒TA听</button>
                        <button type="button" className="listening-music-end" onClick={e => { e.stopPropagation(); endListening(); }}>取消</button>
                    </>
                )}
            </div>
        )}
        {error && <div className="listening-music-error" role="status">{error}</div>}
    </div>;
}
