// lib/emotion-tag-parser.ts
// 解析主模型在正文之外顺手输出的情绪标签：[情绪:标签|强度0-100|≤20字原因]
// 标签行不展示给用户，解析后必须从正文里剥掉。

import { isKnownMoodLabel, type EmotionTag } from "./emotion-types";

const TAG_PATTERN = /[\[【]\s*情绪\s*[:：]\s*([^|\]】\n]{1,12})(?:[|｜]\s*(\d{1,3}))?(?:[|｜]\s*([^\]】\n]{1,30}))?\s*[\]】]/g;

export type ParsedEmotionTag = {
    /** 合法白名单标签才会返回；标签词不认识时这里是 null。 */
    tag: EmotionTag | null;
    /** 剥掉标签行之后的正文。 */
    cleaned: string;
};

function collapseBlankLines(text: string): string {
    return text
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export function parseEmotionTag(rawText: string): ParsedEmotionTag {
    const text = rawText ?? "";
    let found: EmotionTag | null = null;
    let matched = false;
    TAG_PATTERN.lastIndex = 0;
    let cursor = 0;
    let cleaned = "";
    let match: RegExpExecArray | null;
    while ((match = TAG_PATTERN.exec(text)) !== null) {
        matched = true;
        cleaned += text.slice(cursor, match.index);
        cursor = match.index + match[0].length;
        if (!found) {
            const label = (match[1] || "").trim();
            const intensity = Number(match[2]);
            const cause = (match[3] || "").trim();
            if (isKnownMoodLabel(label)) {
                found = {
                    label,
                    intensity: Number.isFinite(intensity) ? Math.min(100, Math.max(0, Math.round(intensity))) : 50,
                    cause: cause ? cause.slice(0, 20) : undefined,
                };
            }
        }
    }
    if (!matched) return { tag: null, cleaned: text };
    cleaned += text.slice(cursor);
    return { tag: found, cleaned: collapseBlankLines(cleaned) };
}

/** 只做剥离，不关心解析结果（给显示层用）。 */
export function stripEmotionTags(text: string): string {
    if (!text || !text.includes("情绪")) return text;
    return parseEmotionTag(text).cleaned;
}
