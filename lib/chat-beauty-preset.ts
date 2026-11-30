import type { ChatSession } from "./chat-storage";

export type ChatBeautyPreset = "classic" | "glass";
/** 当前版本仅保留经典气泡。 */
export function resolveChatBeautyPreset(_session?: Pick<ChatSession, "beautyPreset" | "glassBubblesEnabled"> | null): ChatBeautyPreset {
    return "classic";
}

export type ChatUiStyle = "classic" | "imessage" | "qingjiao";
/** 当前版本仅保留青椒界面风格。 */
export function resolveChatUiStyle(_session?: Pick<ChatSession, "chatUiStyle"> | null): ChatUiStyle {
    return "qingjiao";
}
