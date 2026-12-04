export const MUSIC_HOME_EVENT = "music-home-requested";

// Keep a request until MusicApp mounts, or let an already-mounted instance consume it.
let homePending = false;

export function requestMusicHome(): void {
    homePending = true;
    window.dispatchEvent(new CustomEvent("open-app", { detail: { appId: "music" } }));
    window.dispatchEvent(new Event(MUSIC_HOME_EVENT));
}

export function consumeMusicHomeRequest(): boolean {
    if (!homePending) return false;
    homePending = false;
    return true;
}

/** 打开全屏播放器的「播放列表」抽屉（跨组件/跨挂载时机） */
export const MUSIC_QUEUE_EVENT = "music-queue-requested";
let queuePending = false;

export function requestMusicQueue(): void {
    queuePending = true;
    window.dispatchEvent(new Event(MUSIC_QUEUE_EVENT));
}

export function consumeMusicQueueRequest(): boolean {
    if (!queuePending) return false;
    queuePending = false;
    return true;
}
