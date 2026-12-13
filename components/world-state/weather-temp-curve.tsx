"use client";

import type { WorldWeather } from "@/lib/world-state-types";

export type TempCurveDay = {
    key: string;
    weather: WorldWeather | null;
};

type Point = { x: number; y: number };

const WIDTH = 340;
const HEIGHT = 84;
const PAD_X = 12;
const PAD_Y = 14;
const HIGH_COLOR = "#d96a4a";
const LOW_COLOR = "#4a7bd0";

function buildGeometry(days: TempCurveDay[]) {
    const highs = days.map(day => day.weather?.tempHigh ?? null);
    const lows = days.map(day => day.weather?.tempLow ?? null);
    const values = [...highs, ...lows].filter((value): value is number => value !== null);
    if (values.length === 0) return null;
    const max = Math.max(...values);
    const min = Math.min(...values);
    const range = Math.max(1, max - min);
    const step = days.length > 1 ? (WIDTH - PAD_X * 2) / (days.length - 1) : 0;
    const x = (index: number) => PAD_X + index * step;
    const y = (value: number) => HEIGHT - PAD_Y - ((value - min) / range) * (HEIGHT - PAD_Y * 2);
    return { highs, lows, max, min, x, y };
}

function splitSeries(series: Array<number | null>): Array<Array<{ index: number; value: number }>> {
    const segments: Array<Array<{ index: number; value: number }>> = [];
    let current: Array<{ index: number; value: number }> = [];
    series.forEach((value, index) => {
        if (value === null) {
            if (current.length > 0) segments.push(current);
            current = [];
            return;
        }
        current.push({ index, value });
    });
    if (current.length > 0) segments.push(current);
    return segments;
}

function round(value: number): number {
    return Math.round(value * 10) / 10;
}

/** 用 Catmull-Rom 转三次贝塞尔，把折线变成平滑曲线；遇到缺失数据自动断段。 */
function buildCurvePath(
    series: Array<number | null>,
    x: (index: number) => number,
    y: (value: number) => number,
): string {
    const paths: string[] = [];
    for (const segment of splitSeries(series)) {
        if (segment.length < 2) continue;
        const points = segment.map(item => ({ x: x(item.index), y: y(item.value) }));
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
        paths.push(path);
    }
    return paths.join(" ");
}

function collectPoints(series: Array<number | null>, x: (index: number) => number, y: (value: number) => number): Point[] {
    return series
        .map((value, index) => (value === null ? null : { x: x(index), y: y(value) }))
        .filter((point): point is Point => point !== null);
}

export function WeatherTempCurve({ days }: { days: TempCurveDay[] }) {
    const geometry = buildGeometry(days);
    if (!geometry) {
        return <p className="ws-hint">还没有足够的数据绘制温度曲线。</p>;
    }
    const { highs, lows, x, y } = geometry;
    const highPath = buildCurvePath(highs, x, y);
    const lowPath = buildCurvePath(lows, x, y);
    const highPoints = collectPoints(highs, x, y);
    const lowPoints = collectPoints(lows, x, y);

    return (
        <svg
            className="ws-temp-curve-svg"
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            role="img"
            aria-label="未来七天最高与最低温度曲线"
        >
            <line x1={PAD_X} y1={HEIGHT - PAD_Y} x2={WIDTH - PAD_X} y2={HEIGHT - PAD_Y} stroke="rgba(0,0,0,0.12)" strokeWidth="1" strokeDasharray="3 4" />
            {highPath && (
                <path d={highPath} fill="none" stroke={HIGH_COLOR} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            )}
            {lowPath && (
                <path d={lowPath} fill="none" stroke={LOW_COLOR} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            )}
            {highPoints.map((point, index) => (
                <circle key={`high-${index}`} cx={point.x} cy={point.y} r="2.6" fill={HIGH_COLOR} />
            ))}
            {lowPoints.map((point, index) => (
                <circle key={`low-${index}`} cx={point.x} cy={point.y} r="2.6" fill={LOW_COLOR} />
            ))}
        </svg>
    );
}
