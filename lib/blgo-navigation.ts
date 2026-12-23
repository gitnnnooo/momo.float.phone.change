// 播放页（全屏播放器）点 BLGO 作品标签时，跳到 ASMR 应用的 Blgo 页并按该标签筛选。
// 跨组件、跨挂载时机：请求先暂存，等 AsmrApp 挂载或已挂载的实例来消费。

export const BLGO_BROWSE_EVENT = "blgo-browse-requested";

export type BlgoBrowseRequest = {
    /** 标签文字，用来在列表上方显示「标签：xxx」 */
    name: string;
    /** 站点归档路径，如 /tag/xxx/ 、/cv/名字/ 、/series/xxx/ */
    href: string;
    nonce: number;
};

let pending: BlgoBrowseRequest | null = null;
let seq = 0;

/** 请求「打开 ASMR 应用，并在 Blgo 页按这个标签筛选」 */
export function requestBlgoBrowse(tag: { name: string; href: string }): void {
    if (!tag.name || !tag.href) return;
    pending = { name: tag.name, href: tag.href, nonce: ++seq };
    window.dispatchEvent(new CustomEvent("open-app", { detail: { appId: "asmr" } }));
    window.dispatchEvent(new CustomEvent(BLGO_BROWSE_EVENT, { detail: pending }));
}

/** 取走待处理的 Blgo 标签筛选请求（取到即清空）。 */
export function consumeBlgoBrowseRequest(): BlgoBrowseRequest | null {
    if (!pending) return null;
    const value = pending;
    pending = null;
    return value;
}
