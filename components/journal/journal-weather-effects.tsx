"use client";

// 日记簿：随天气变化的轻量动态背景（晴 / 雨 / 雪），纯 CSS 动画，不拦截点击。

import { useMemo, type CSSProperties } from "react";

export type JournalWeatherKind = "snow" | "rain" | "sunny" | "none";

/** 只给 晴 / 雨 / 雪 做动态，其他天气（多云、阴、雾等）不显示动态 */
export function resolveJournalWeatherKind(text?: string): JournalWeatherKind {
  const value = (text ?? "").trim();
  if (!value) return "none";
  if (/\u96ea/.test(value)) return "snow";
  if (/\u96e8|\u96f7/.test(value)) return "rain";
  if (/\u6674|\u9633/.test(value)) return "sunny";
  return "none";
}

/** 固定种子的伪随机，保证服务端与客户端渲染一致，避免水合不一致 */
function makeRng(seed: number): () => number {
  let value = seed % 2147483647;
  if (value <= 0) value += 2147483646;
  return () => {
    value = (value * 16807) % 2147483647;
    return (value - 1) / 2147483646;
  };
}

type Particle = {
  className: string;
  style: CSSProperties;
};

function buildParticles(kind: JournalWeatherKind): Particle[] {
  if (kind === "none") return [];
  const rng = makeRng(kind.length * 977 + kind.charCodeAt(0) * 131 + 17);
  const round = (value: number, digits = 2) => Number(value.toFixed(digits));

  if (kind === "snow") {
    return Array.from({ length: 24 }, () => {
      const size = round(3 + rng() * 5, 1);
      return {
        className: "jb-wfx-particle jb-wfx-snow",
        style: {
          left: `${round(rng() * 100, 1)}%`,
          width: `${size}px`,
          height: `${size}px`,
          opacity: round(0.45 + rng() * 0.45),
          animationDuration: `${round(9 + rng() * 9, 1)}s`,
          animationDelay: `-${round(rng() * 16, 1)}s`,
          "--jb-wfx-sway": `${round(14 + rng() * 28, 1)}px`,
        } as CSSProperties,
      };
    });
  }

  if (kind === "rain") {
    return Array.from({ length: 22 }, () => ({
      className: "jb-wfx-particle jb-wfx-drop",
      style: {
        left: `${round(rng() * 104 - 2, 1)}%`,
        height: `${round(10 + rng() * 10, 1)}px`,
        opacity: round(0.4 + rng() * 0.35),
        animationDuration: `${round(2.2 + rng() * 1.6, 2)}s`,
        animationDelay: `-${round(rng() * 3, 2)}s`,
      } as CSSProperties,
    }));
  }

  // sunny
  return Array.from({ length: 9 }, () => {
    const size = round(7 + rng() * 13, 1);
    return {
      className: "jb-wfx-particle jb-wfx-mote",
      style: {
        left: `${round(rng() * 92 + 4, 1)}%`,
        top: `${round(rng() * 78 + 8, 1)}%`,
        width: `${size}px`,
        height: `${size}px`,
        animationDuration: `${round(5 + rng() * 6, 1)}s`,
        animationDelay: `-${round(rng() * 9, 1)}s`,
        "--jb-wfx-dx": `${round((rng() - 0.5) * 56, 1)}px`,
        "--jb-wfx-dy": `${round(-(12 + rng() * 30), 1)}px`,
      } as CSSProperties,
    };
  });
}

export function JournalWeatherEffects({ weather, enabled = true }: {
  /** 天气文案，如「小雪」「小雨」「晴」；也接受 entry.weather 等任意文本 */
  weather?: string;
  enabled?: boolean;
}) {
  const kind = resolveJournalWeatherKind(weather);
  const particles = useMemo(() => buildParticles(kind), [kind]);
  if (!enabled || kind === "none" || particles.length === 0) return null;
  return (
    <div key={kind} className={`jb-wfx jb-wfx--${kind}`} aria-hidden="true">
      {particles.map((particle, index) => (
        <span key={`${kind}-${index}`} className={particle.className} style={particle.style} />
      ))}
    </div>
  );
}
