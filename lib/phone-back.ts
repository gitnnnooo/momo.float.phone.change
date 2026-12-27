/**
 * 手机外壳的「左右侧边滑动返回」工具。
 *
 * 各应用内部导航都是私有的 useState，没有统一返回栈；但全项目普遍渲染了可见的
 * 返回控件（aria-label="返回"、.calendar-back-btn 等）。因此这里的返回解析顺序是：
 * 可见弹层 → 当前可见的返回控件 → 由调用方退回桌面。
 */

/** 边缘触发区宽度（px） */
const EDGE_PX = 24;
/** 触发返回所需的最小横向位移（px） */
const MIN_TRAVEL = 60;
/** 横向位移需大于纵向位移的倍数，避免纵向滚动误触 */
const DIRECTION_RATIO = 1.2;
/** 手势结束后抑制幽灵点击的时长（ms） */
const GHOST_CLICK_MS = 350;
/** 纵向位移超过该值且占优时，判定为滚动并放弃手势 */
const VERTICAL_ABORT_PX = 14;

const BACK_CONTROL_SELECTOR = [
  // 前缀匹配：各应用的返回键命名不一（「返回」「返回上一页」「返回主页」
  // 「返回播放器」），只认精确的「返回」会让播放页里滑动手势空转、直接退出应用
  '[aria-label^="返回"]',
  ".mp-dismiss",
  '[aria-label="取消搜索"]',
  '[aria-label="缩小通话"]',
  '[aria-label="关闭"]',
  ".calendar-back-btn",
  ".call-back-btn",
  ".facing-back",
  ".reading-shelf-back",
  ".reading-header-back",
  ".qj-header-back",
  ".mem-back-btn",
].join(",");

const MODAL_SELECTOR = '[data-ui="modal"]';
const MODAL_CLOSE_SELECTOR = '[aria-label="关闭"], [aria-label="返回"], .modal-header-btn-muted';

/** 悬浮侧边栏贴在屏幕边缘，拖动它时系统会先把手势识别成边缘返回。
 *  记录最近一次侧边栏触摸，供历史哨兵把这类「假返回」排除掉。 */
const SIDEBAR_TOUCH_IGNORE_MS = 1500;
let lastSidebarTouchAt = 0;

export function markSidebarTouchActivity() {
  lastSidebarTouchAt = Date.now();
}

export function isRecentSidebarTouch(): boolean {
  return Date.now() - lastSidebarTouchAt <= SIDEBAR_TOUCH_IGNORE_MS;
}

/** 沙箱应用（iframe）内部的返回处理。宿主 DOM 看不到 iframe 里的返回按钮，
 *  所以应用打开时先问一次它能否自行返回上一级。 */
type AppBackRequester = () => Promise<boolean>;
let appBackRequester: AppBackRequester | null = null;

export function registerAppBackRequester(requester: AppBackRequester | null) {
  appBackRequester = requester;
}

/** @returns true 表示应用已自行消费（返回上一级），false 表示需要宿主退回桌面 */
export async function requestAppBack(): Promise<boolean> {
  if (!appBackRequester) return false;
  try {
    return (await appBackRequester()) === true;
  } catch {
    return false;
  }
}

/** 元素当前是否真正可见（display:none 的常驻隐藏页面会被排除） */
function isVisible(element: HTMLElement): boolean {
  if (element.hasAttribute("disabled")) return false;
  if (element.getAttribute("aria-hidden") === "true") return false;
  if (!element.getClientRects().length) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (rect.right <= 0 || rect.left >= window.innerWidth) return false;
  if (rect.bottom <= 0 || rect.top >= window.innerHeight) return false;
  const style = window.getComputedStyle(element);
  if (style.visibility === "hidden" || style.pointerEvents === "none") return false;
  return true;
}

/** 取 DOM 顺序中最后一个可见的匹配元素 */
function findLastVisible(scope: ParentNode, selector: string): HTMLElement | null {
  const list = scope.querySelectorAll<HTMLElement>(selector);
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (isVisible(list[index])) return list[index];
  }
  return null;
}

/** 关闭当前可见弹层；返回是否消费了本次返回 */
function dismissVisibleModal(): boolean {
  const overlay = findLastVisible(document, MODAL_SELECTOR);
  if (!overlay) return false;
  const closeControl = findLastVisible(overlay, MODAL_CLOSE_SELECTOR);
  (closeControl ?? overlay).click();
  return true;
}

/**
 * 全屏播放器盖在应用/桌面之上，但 DOM 顺序排在应用面板之前，
 * 若直接按整页 DOM 找返回控件会误点到下面应用自己的返回键（应用退回桌面、播放器却还开着）。
 * 因此先只在播放器内部找它自己的返回控件（含评论/收藏夹等子页的「返回播放器」）。
 * @returns true 表示已点击播放器内的返回控件（播放器已消费本次返回）
 */
export function closeOpenMusicPlayer(root: HTMLElement): boolean {
  const player = findLastVisible(root, ".music-player");
  if (!player) return false;
  const dismiss = findLastVisible(player, '[aria-label^="返回"]')
    ?? findLastVisible(player, ".mp-dismiss:not(.mp-top-share)");
  if (!dismiss) return false;
  dismiss.click();
  return true;
}

/**
 * 执行一次「返回上一级」。
 * @param root 手机外壳根节点（.phone-shell）
 * @returns true 表示已消费（弹层已关 / 已触发返回控件）；false 表示需要退回桌面
 */
export function resolveAndTriggerBack(root: HTMLElement): boolean {
  if (typeof document === "undefined") return false;
  if (dismissVisibleModal()) return true;
  // 全屏播放器优先于下面应用的返回键
  if (closeOpenMusicPlayer(root)) return true;
  if (findLastVisible(root, ".music-player")) {
    // 播放器开着但内部没有可点的返回控件时，也不要把返回落到下面被盖住的应用
    return true;
  }

  const control = findLastVisible(root, BACK_CONTROL_SELECTOR);
  if (control) {
    control.click();
    return true;
  }
  return false;
}

type GestureState = {
  pointerId: number;
  startX: number;
  startY: number;
  edge: "left" | "right";
  horizontal: boolean;
};

/**
 * 在手机外壳上安装左右边缘滑动返回手势。
 * @returns 清理函数
 */
export function installEdgeBackGesture(root: HTMLElement, onBack: () => void): () => void {
  let active: GestureState | null = null;
  let suppressTimer = 0;

  /** 手势结束后，拦截紧随其后的点击，避免误触新页面 */
  const swallowClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const suppressNextClick = () => {
    window.addEventListener("click", swallowClick, true);
    window.clearTimeout(suppressTimer);
    suppressTimer = window.setTimeout(() => {
      window.removeEventListener("click", swallowClick, true);
    }, GHOST_CLICK_MS);
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (active || !event.isPrimary) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;

    const target = event.target instanceof Element ? event.target : null;
    // 只有文本类输入才让位；播放器的进度条是 input[type=range]，
    // 全屏播放页从边缘起滑常常落在它上面，一并排除会让手势失效
    if (target?.closest('textarea, select, [contenteditable="true"], [contenteditable=""], input:not([type="range"]):not([type="checkbox"]):not([type="radio"]), [data-no-back-swipe]')) {
      return;
    }

    const rect = root.getBoundingClientRect();
    if (rect.width <= 0) return;
    if (event.clientY < rect.top || event.clientY > rect.bottom) return;

    const localX = event.clientX - rect.left;
    let edge: GestureState["edge"] | null = null;
    if (localX <= EDGE_PX) edge = "left";
    else if (localX >= rect.width - EDGE_PX) edge = "right";
    if (!edge) return;

    active = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      edge,
      horizontal: false,
    };
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.pointerId) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;

    if (!active.horizontal) {
      if (Math.abs(dy) > VERTICAL_ABORT_PX && Math.abs(dy) > Math.abs(dx)) {
        active = null;
        return;
      }
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * DIRECTION_RATIO) {
        active.horizontal = true;
      }
    }
  };

  const handlePointerEnd = (event: PointerEvent, cancelled: boolean) => {
    if (!active || event.pointerId !== active.pointerId) return;
    const state = active;
    active = null;
    if (cancelled) return;

    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    const travel = state.edge === "left" ? dx : -dx;
    if (travel < MIN_TRAVEL) return;
    if (Math.abs(dy) > Math.abs(dx)) return;

    onBack();
    suppressNextClick();
  };

  const handlePointerUp = (event: PointerEvent) => handlePointerEnd(event, false);
  const handlePointerCancel = (event: PointerEvent) => handlePointerEnd(event, true);

  root.addEventListener("pointerdown", handlePointerDown, true);
  window.addEventListener("pointermove", handlePointerMove, true);
  window.addEventListener("pointerup", handlePointerUp, true);
  window.addEventListener("pointercancel", handlePointerCancel, true);

  return () => {
    window.clearTimeout(suppressTimer);
    window.removeEventListener("click", swallowClick, true);
    root.removeEventListener("pointerdown", handlePointerDown, true);
    window.removeEventListener("pointermove", handlePointerMove, true);
    window.removeEventListener("pointerup", handlePointerUp, true);
    window.removeEventListener("pointercancel", handlePointerCancel, true);
  };
}
