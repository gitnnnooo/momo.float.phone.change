"use client";

import { useEffect } from "react";

import { getRuntimePwaDisplayMode, isNonImmersiveLayoutActive, PWA_DISPLAY_MODE_CHANGED_EVENT } from "@/lib/pwa-display-mode";

export function PWAManifestInjector() {
  useEffect(() => {
    const root = document.documentElement;
    const displayModeQueries = ["fullscreen", "standalone", "minimal-ui"].map(mode => (
      window.matchMedia(`(display-mode: ${mode})`)
    ));

    const shellViewportQuery = window.matchMedia("(max-width: 500px) and (hover: none) and (pointer: coarse)");

    const syncRuntimeDisplayMode = () => {
      // 与 phone-shell.css 的非沉浸布局媒体查询保持一致：桌面端虚拟状态栏始终显示，
      // 即使存着「显示系统状态栏」的旧偏好也不能切走，否则应用会按系统状态栏让位。
      if (isNonImmersiveLayoutActive()) {
        root.dataset.pwaDisplayMode = getRuntimePwaDisplayMode();
      } else {
        delete root.dataset.pwaDisplayMode;
      }
    };

    const refreshManifest = () => {
      const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
      if (!link) return;
      const base = (link.getAttribute("href") || "/manifest.webmanifest").split("?")[0];
      link.setAttribute("href", `${base}?v=${Date.now()}`);
    };

    const handleSettingsChanged = () => {
      syncRuntimeDisplayMode();
      refreshManifest();
    };

    syncRuntimeDisplayMode();
    refreshManifest();
    document.addEventListener("fullscreenchange", syncRuntimeDisplayMode);
    window.addEventListener("pageshow", syncRuntimeDisplayMode);
    window.addEventListener(PWA_DISPLAY_MODE_CHANGED_EVENT, handleSettingsChanged);
    displayModeQueries.forEach(query => query.addEventListener("change", syncRuntimeDisplayMode));
    shellViewportQuery.addEventListener("change", syncRuntimeDisplayMode);

    return () => {
      document.removeEventListener("fullscreenchange", syncRuntimeDisplayMode);
      window.removeEventListener("pageshow", syncRuntimeDisplayMode);
      window.removeEventListener(PWA_DISPLAY_MODE_CHANGED_EVENT, handleSettingsChanged);
      displayModeQueries.forEach(query => query.removeEventListener("change", syncRuntimeDisplayMode));
      shellViewportQuery.removeEventListener("change", syncRuntimeDisplayMode);
      delete root.dataset.pwaDisplayMode;
    };
  }, []);

  return null;
}
