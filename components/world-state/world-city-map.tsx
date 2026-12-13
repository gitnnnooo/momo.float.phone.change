"use client";

// components/world-state/world-city-map.tsx
// 城市级示意图：街道网格 + 圈子气泡，点开进入细图。

import type { MouseEvent } from "react";
import type { WorldMapDistrict, WorldMapPoint, WorldMapState } from "@/lib/world-map-types";

const CANVAS_WIDTH = 100;
const CANVAS_HEIGHT = 70;
const COLUMN_STEP = 15.2;
const ROW_STEP = 15;
const ORIGIN_X = 12;
const ORIGIN_Y = 12;
const MAX_COLUMN = 5;
const MAX_ROW = 3;

function toX(value: number): number {
    return ORIGIN_X + value * COLUMN_STEP;
}

function toY(value: number): number {
    return ORIGIN_Y + value * ROW_STEP;
}

function districtIcon(kind: WorldMapDistrict["kind"]): string {
    switch (kind) {
        case "campus": return "学";
        case "business": return "商";
        case "sports": return "体";
        case "station": return "站";
        case "airport": return "机";
        case "office": return "办";
        case "amusement": return "乐";
        case "scenic": return "景";
        case "nightlife": return "夜";
        case "hospital": return "医";
        default: return "圈";
    }
}

/** 相对大学城的方位，y 轴向下为南。 */
function directionLabel(from: WorldMapDistrict | undefined, target: WorldMapDistrict): string {
    if (!from || from.id === target.id) return "中心";
    const dx = target.grid.x - from.grid.x;
    const dy = target.grid.y - from.grid.y;
    if (dx === 0 && dy === 0) return "中心";
    const vertical = dy < 0 ? "北" : dy > 0 ? "南" : "";
    const horizontal = dx < 0 ? "西" : dx > 0 ? "东" : "";
    return `${vertical}${horizontal}` || "中心";
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

/** 从点击的格子向外找最近的一个空格；整张图都满了则返回 null。 */
function findFreeCell(target: WorldMapPoint, occupied: Set<string>): WorldMapPoint | null {
    const keyOf = (cell: WorldMapPoint) => `${cell.x},${cell.y}`;
    if (!occupied.has(keyOf(target))) return target;
    for (let radius = 1; radius <= MAX_COLUMN + MAX_ROW; radius += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
            const rest = radius - Math.abs(dx);
            for (const dy of rest === 0 ? [0] : [-rest, rest]) {
                const next = { x: target.x + dx, y: target.y + dy };
                if (next.x < 0 || next.x > MAX_COLUMN || next.y < 0 || next.y > MAX_ROW) continue;
                if (!occupied.has(keyOf(next))) return next;
            }
        }
    }
    return null;
}

function districtGlyph(district: WorldMapDistrict): string {
    if (district.custom) return district.name.slice(0, 1) || "圈";
    return districtIcon(district.kind);
}

export function WorldCityMap(props: {
    map: WorldMapState | null;
    onOpen: (districtId: string) => void;
    /** 点地图空白处，在最近的空格新增功能圈 */
    onAddDistrict?: (grid: WorldMapPoint) => void;
}) {
    const { map, onOpen, onAddDistrict } = props;
    const districts = map?.districts ?? [];
    const campus = districts.find(district => district.id === "campus");
    const counts = new Map<string, number>();
    for (const place of map?.places ?? []) {
        const id = place.districtId ?? "campus";
        counts.set(id, (counts.get(id) ?? 0) + 1);
    }

    const columns = Array.from(new Set(districts.map(district => district.grid.x))).sort((a, b) => a - b);
    const rows = Array.from(new Set(districts.map(district => district.grid.y))).sort((a, b) => a - b);

    const handleCanvasClick = (event: MouseEvent<SVGSVGElement>) => {
        if (!onAddDistrict) return;
        const svg = event.currentTarget;
        const ctm = svg.getScreenCTM();
        if (!ctm) return;
        const point = svg.createSVGPoint();
        point.x = event.clientX;
        point.y = event.clientY;
        const local = point.matrixTransform(ctm.inverse());
        const column = clamp(Math.round((local.x - ORIGIN_X) / COLUMN_STEP), 0, MAX_COLUMN);
        const row = clamp(Math.round((local.y - ORIGIN_Y) / ROW_STEP), 0, MAX_ROW);
        const occupied = new Set(districts.map(district =>
            `${Math.round(district.grid.x)},${Math.round(district.grid.y)}`));
        const free = findFreeCell({ x: column, y: row }, occupied);
        if (!free) return;
        onAddDistrict(free);
    };

    return (
        <div className="ws-card">
            <div className="ws-card-head">
                <span className="ws-card-title">城市地图</span>
            </div>
            <p className="ws-hint">
                按方位排布的城市圈子 · 点开查看里面的地点
                {onAddDistrict ? " · 点空白处新增功能圈" : ""}
            </p>

            <div className="ws-map ws-city-map">
                <svg
                    viewBox={`0 0 ${CANVAS_WIDTH} ${CANVAS_HEIGHT}`}
                    role="img"
                    aria-label="城市圈子示意图"
                    onClick={handleCanvasClick}
                    style={onAddDistrict ? { cursor: "crosshair" } : undefined}
                >
                    <rect x="0" y="0" width={CANVAS_WIDTH} height={CANVAS_HEIGHT} rx="6" className="ws-map-bg" />

                    {columns.map(column => (
                        <line
                            key={`col-${column}`}
                            x1={toX(column)}
                            y1={6}
                            x2={toX(column)}
                            y2={CANVAS_HEIGHT - 6}
                            className={campus && campus.grid.x === column ? "ws-map-street is-main" : "ws-map-street"}
                        />
                    ))}
                    {rows.map(row => (
                        <line
                            key={`row-${row}`}
                            x1={6}
                            y1={toY(row)}
                            x2={CANVAS_WIDTH - 6}
                            y2={toY(row)}
                            className={campus && campus.grid.y === row ? "ws-map-street is-main" : "ws-map-street"}
                        />
                    ))}

                    <text x={CANVAS_WIDTH / 2} y={5} textAnchor="middle" className="ws-city-compass">北</text>
                    <text x={CANVAS_WIDTH / 2} y={CANVAS_HEIGHT - 1.5} textAnchor="middle" className="ws-city-compass">南</text>
                    <text x={2.6} y={CANVAS_HEIGHT / 2} textAnchor="middle" className="ws-city-compass">西</text>
                    <text x={CANVAS_WIDTH - 2.6} y={CANVAS_HEIGHT / 2} textAnchor="middle" className="ws-city-compass">东</text>

                    {districts.map(district => {
                        const cx = toX(district.grid.x);
                        const cy = toY(district.grid.y);
                        return (
                            <g
                                key={district.id}
                                className="ws-city-bubble"
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onOpen(district.id);
                                }}
                            >
                                <circle cx={cx} cy={cy} r={7.2} className={`ws-city-circle is-${district.kind}`} />
                                <text x={cx} y={cy - 2} textAnchor="middle" className="ws-city-glyph">
                                    {districtGlyph(district)}
                                </text>
                                <text x={cx} y={cy + 1.6} textAnchor="middle" className="ws-city-name">
                                    {district.name}
                                </text>
                                <text x={cx} y={cy + 4.8} textAnchor="middle" className="ws-city-count">
                                    {counts.get(district.id) ?? 0} 处
                                </text>
                            </g>
                        );
                    })}
                </svg>
            </div>

            <div className="ws-map-list">
                {districts.map(district => (
                    <button
                        key={district.id}
                        type="button"
                        className="ws-map-row"
                        onClick={() => onOpen(district.id)}
                    >
                        <i className={`ws-city-row-dot is-${district.kind}`} />
                        <span className="ws-map-row-name">{district.name}</span>
                        <span className="ws-map-row-meta">
                            {counts.get(district.id) ?? 0} 处
                            {district.travelMinutes ? ` · 车程 ${district.travelMinutes} 分` : " · 日常圈"}
                            {district.id === "campus" ? "" : ` · ${directionLabel(campus, district)}`}
                        </span>
                    </button>
                ))}
                {districts.length === 0 && (
                    <p className="ws-hint">还没有圈子。先在首页刷新分类目录。</p>
                )}
            </div>
        </div>
    );
}
