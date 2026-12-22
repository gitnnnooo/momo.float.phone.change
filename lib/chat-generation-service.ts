/**
 * 单聊回复生成的常驻状态服务。
 *
 * 背景：角色回复的生成逻辑跑在聊天室组件里，用户切回桌面 / 打开其它 APP 时
 * 聊天室整块被卸载，流式预览的 setState 全部作废；回来时只能看到「生成中」，
 * 直到旧组件闭包跑完才靠一次兜底事件把消息补上，中间看起来就像被打断了。
 *
 * 这里把「是否生成中」和「流式预览文案」放回模块内存：
 * - 组件卸载只是退订，生成本身继续跑完并落库；
 * - 重新进入聊天室时先从本服务取回运行状态与预览，再继续接收增量，
 *   让流式回复在重新进入后无缝续上；
 * - 收尾时统一广播一次完成事件，订阅者据此从存储补齐落库内容。
 */

/** 流式预览：单聊为按空行分段的气泡文本，群聊为分角色段落（结构对齐聊天室） */
export type ChatGenerationPreview = {
    texts?: string[];
    parts?: { characterId: string; characterName: string; texts: string[] }[];
};

export type ChatGenerationSnapshot = {
    /** 该会话当前是否正在生成回复 */
    running: boolean;
    /** 生成中的流式预览，聊天室卸载后仍保留，回来直接续上 */
    preview: ChatGenerationPreview | null;
};

/** 一轮生成收尾的广播事件（订阅者也可直接订阅，不依赖事件） */
export const CHAT_GENERATION_COMPLETE_EVENT = "chat-generation-complete";

const IDLE_SNAPSHOT: ChatGenerationSnapshot = { running: false, preview: null };

const snapshots = new Map<string, ChatGenerationSnapshot>();
const listeners = new Map<string, Set<(snapshot: ChatGenerationSnapshot) => void>>();

function publish(sessionId: string): void {
    const set = listeners.get(sessionId);
    if (!set || set.size === 0) return;
    const snapshot = getChatGenerationSnapshot(sessionId);
    for (const listener of [...set]) {
        try {
            listener(snapshot);
        } catch (error) {
            console.warn("[ChatGeneration] listener error:", error);
        }
    }
}

export function getChatGenerationSnapshot(sessionId: string): ChatGenerationSnapshot {
    return snapshots.get(sessionId) ?? IDLE_SNAPSHOT;
}

export function isChatGenerationRunning(sessionId: string): boolean {
    return getChatGenerationSnapshot(sessionId).running;
}

export function subscribeChatGeneration(
    sessionId: string,
    listener: (snapshot: ChatGenerationSnapshot) => void,
): () => void {
    let set = listeners.get(sessionId);
    if (!set) {
        set = new Set();
        listeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
        const current = listeners.get(sessionId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) listeners.delete(sessionId);
    };
}

/** 开始一轮生成：进入「生成中」并清掉上一轮残留的预览 */
export function beginChatGeneration(sessionId: string): void {
    snapshots.set(sessionId, { running: true, preview: null });
    publish(sessionId);
}

/** 流式增量刷新：聊天室里按帧调用，写入模块内存并推给当前挂载的聊天室 */
export function updateChatGenerationPreview(sessionId: string, preview: ChatGenerationPreview): void {
    const snapshot = getChatGenerationSnapshot(sessionId);
    if (!snapshot.running) return;
    snapshots.set(sessionId, { running: true, preview });
    publish(sessionId);
}

/** 当前这段回复已经定稿（onTextPart）：清空预览，等下一段重新累积 */
export function clearChatGenerationPreview(sessionId: string): void {
    const snapshot = getChatGenerationSnapshot(sessionId);
    if (!snapshot.running || !snapshot.preview) return;
    snapshots.set(sessionId, { running: true, preview: null });
    publish(sessionId);
}

/** 一轮生成收尾：退出「生成中」，广播完成事件，订阅者据此从存储补齐消息 */
export function finishChatGeneration(sessionId: string): void {
    const snapshot = getChatGenerationSnapshot(sessionId);
    if (!snapshot.running && !snapshot.preview) return;
    snapshots.set(sessionId, IDLE_SNAPSHOT);
    publish(sessionId);
    if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(CHAT_GENERATION_COMPLETE_EVENT, { detail: { sessionId } }));
    }
}
