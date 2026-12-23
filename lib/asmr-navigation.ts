// 播放页（全屏播放器）点「标签」时，跳到 ASMR 应用并按该标签搜索。
// 跨组件、跨挂载时机：请求先暂存，等 AsmrApp 挂载或已挂载的实例来消费。

export const ASMR_SEARCH_EVENT = "asmr-search-requested";

export type AsmrSearchRequest = {
    keyword: string;
    /** 递增序号：同一个标签连点也能再次触发 */
    nonce: number;
};

let pending: AsmrSearchRequest | null = null;
let seq = 0;

/** 请求「打开 ASMR 应用并搜索这个标签」 */
export function requestAsmrSearch(keyword: string): void {
    const tag = keyword.trim();
    if (!tag) return;
    pending = { keyword: tag, nonce: ++seq };
    window.dispatchEvent(new CustomEvent("open-app", { detail: { appId: "asmr" } }));
    window.dispatchEvent(new CustomEvent(ASMR_SEARCH_EVENT, { detail: pending }));
}

/** 取走待处理的请求（取到即清空）。 */
export function consumeAsmrSearchRequest(): AsmrSearchRequest | null {
    if (!pending) return null;
    const value = pending;
    pending = null;
    return value;
}

// ── 乙女（asmr18）作品标签：点标签后回到乙女页，按站点的标签归档页筛选 ──

export const ASMR18_BROWSE_EVENT = "asmr18-browse-requested";

export type Asmr18BrowseRequest = {
    /** 标签文字，用来在列表上方显示「标签：xxx」 */
    name: string;
    /** 站点归档路径，如 /genre/耳舐め/ 、/cv/名字/ 、/circle/社团/ */
    href: string;
    nonce: number;
};

let pendingBrowse: Asmr18BrowseRequest | null = null;

/** 请求「打开 ASMR 应用，并在乙女页按这个标签筛选」 */
export function requestAsmr18Browse(tag: { name: string; href: string }): void {
    if (!tag.name || !tag.href) return;
    pendingBrowse = { name: tag.name, href: tag.href, nonce: ++seq };
    window.dispatchEvent(new CustomEvent("open-app", { detail: { appId: "asmr" } }));
    window.dispatchEvent(new CustomEvent(ASMR18_BROWSE_EVENT, { detail: pendingBrowse }));
}

/** 取走待处理的乙女标签筛选请求（取到即清空）。 */
export function consumeAsmr18BrowseRequest(): Asmr18BrowseRequest | null {
    if (!pendingBrowse) return null;
    const value = pendingBrowse;
    pendingBrowse = null;
    return value;
}
