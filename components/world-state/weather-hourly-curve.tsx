"use client";

// 今天的逐小时温度曲线：横向一条平滑曲线，标出当前小时的位置。
// 风格与「温度曲线（未来七天）」保持一致，只是把横轴换成 0–23 点。

import type { WorldWeatherHour } from "@/lib/world-state-types";

const WIDTH = 340;
const HEIGHT = 108;
const PAD_X = 14;
const PAD_TOP = 20;
const PAD_BOTTOM = 24;

function round(value: number): number {
    return Math.round(value * 10) / 10;
}

/** Catmull-Rom 转三次贝塞尔，得到平滑曲线。 */
function buildCurve(points: Array<{ x: number; y: number }>): string {
    if (points.length === 0) return "";
    let path = `M${round(points[0].x)},${round(points[0].y)}`;
    for (let index = 0; index < points.length - 1; index += 1) {
        const p0 = points[index - 1] ?? points[index];
        const p1 = points[index];
        const p2 = points[index + 1];
        const p3 = points[index + 2] ?? p2;
        const cp1x = p1.x + (p2.x - p0.x) / 6;
        const cp1y = p1.y + (p2.y - p0.y) / 6;
        const cp2x = p2.x - (p3.x - p1.x) / 6;
        const cp2y = p2.y - (p3.y - p1.y) / 6;
        path += ` C${round(cp1x)},${round(cp1y)} ${round(cp2x)},${round(cp2y)} ${round(p2.x)},${round(p2.y)}`;
    }
    return path;
}

export function WeatherHourlyCurve({
    hours,
    currentHour,
}: {
    hours: WorldWeatherHour[];
    currentHour: number;
}) {
    if (hours.length === 0) {
        return <p className="ws-hint">还没有逐小时温度数据。</p>;
    }

    const temps = hours.map(item => item.temp);
    const max = Math.max(...temps);
    const min = Math.min(...temps);
    const range = Math.max(1, max - min);
    const step = hours.length > 1 ? (WIDTH - PAD_X * 2) / (hours.length - 1) : 0;
    const innerHeight = HEIGHT - PAD_TOP - PAD_BOTTOM;
    const x = (index: number) => PAD_X + index * step;
    const y = (value: number) => PAD_TOP + (1 - (value - min) / range) * innerHeight;

    const points = hours.map((item, index) => ({ x: x(index), y: y(item.temp) }));
    const curve = buildCurve(points);
    const area = `${curve} L${round(points[points.length - 1].x)},${HEIGHT - PAD_BOTTOM} L${round(points[0].x)},${HEIGHT - PAD_BOTTOM} Z`;

    const nowIndex = hours.findIndex(item => item.hour === currentHour);
    const nowPoint = nowIndex >= 0 ? points[nowIndex] : null;
    const nowTemp = nowIndex >= 0 ? hours[nowIndex].temp : null;

    // 横轴刻度：0/6/12/18/23 点
    const ticks = [0, 6, 12, 18, 23]
        .map(hour => ({ hour, index: hours.findIndex(item => item.hour === hour) }))
        .filter(tick => tick.index >= 0);

    return (
        <svg
            className="ws-hourly-curve-svg"
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            width="100%"
            role="img"
            aria-label="今天逐小时温度曲线"
        >
            <defs>
                <linearGradient id="ws-hourly-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" style={{ stopColor: "var(--ws-accent)", stopOpacity: 0.22 }} />
                    <stop offset="100%" style={{ stopColor: "var(--ws-accent)", stopOpacity: 0 }} />
                </linearGradient>
            </defs>
            <line
                x1={PAD_X}
                y1={HEIGHT - PAD_BOTTOM}
                x2={WIDTH - PAD_X}
                y2={HEIGHT - PAD_BOTTOM}
                stroke="rgba(0,0,0,0.12)"
                strokeWidth="1"
                strokeDasharray="3 4"
            />
            <path d={area} fill="url(#ws-hourly-fill)" stroke="none" />
            <path
                d={curve}
                fill="none"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{ stroke: "var(--ws-accent)" }}
            />
            {points.map((point, index) => (
                <circle
                    key={hours[index].hour}
                    cx={point.x}
                    cy={point.y}
                    r="1.8"
                    opacity="0.55"
                    style={{ fill: "var(--ws-accent)" }}
                />
            ))}
            {nowPoint && (
                <>
                    <line
                        x1={nowPoint.x}
                        y1={PAD_TOP - 6}
                        x2={nowPoint.x}
                        y2={HEIGHT - PAD_BOTTOM}
                        strokeWidth="1"
                        strokeDasharray="3 3"
                        opacity="0.6"
                        style={{ stroke: "var(--ws-accent)" }}
                    />
                    <circle cx={nowPoint.x} cy={nowPoint.y} r="3.4" style={{ fill: "var(--ws-accent)" }} />
                    {nowTemp !== null && (
                        <text
                            x={nowPoint.x}
                            y={Math.max(9, nowPoint.y - 8)}
                            textAnchor="middle"
                            fontSize="9.5"
                            fontWeight="600"
                            style={{ fill: "var(--ws-accent)" }}
                        >
                            {nowTemp}°
                        </text>
                    )}
                </>
            )}
            {ticks.map(tick => (
                <text
                    key={tick.hour}
                    x={x(tick.index)}
                    y={HEIGHT - 6}
                    textAnchor="middle"
                    fontSize="9"
                    style={{ fill: "var(--c-text-secondary)" }}
                >
                    {String(tick.hour).padStart(2, "0")}
                </text>
            ))}
        </svg>
    );
}
