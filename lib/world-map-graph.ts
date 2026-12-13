// lib/world-map-graph.ts
// 街区网格的路网构建与步行距离计算。
// 距离一律走街道，不用直线距离，保证「地图上近」与「实际要走多久」一致。

import type { WorldStreet } from "./world-map-types";

/** 网格范围 0..8（9×9）。 */
export const WORLD_MAP_GRID = 8;
/** 每格约 3 分钟步行。 */
export const WORLD_MAP_CELL_MINUTES = 3;

export type GridPoint = { x: number; y: number };
export type WalkGraph = Map<string, string[]>;

function pointKey(point: GridPoint): string {
    return `${Math.round(point.x)},${Math.round(point.y)}`;
}

/** 街道上 offset(0-1) 处的连续坐标。 */
export function streetPoint(street: WorldStreet, offset: number): GridPoint {
    const t = Math.min(1, Math.max(0, offset));
    return {
        x: street.from.x + (street.to.x - street.from.x) * t,
        y: street.from.y + (street.to.y - street.from.y) * t,
    };
}

/** 把街道按单位格采样成格点序列，交点的格点天然重合。 */
function streetSamples(street: WorldStreet): GridPoint[] {
    const steps = Math.max(
        Math.abs(street.to.x - street.from.x),
        Math.abs(street.to.y - street.from.y),
    );
    const points: GridPoint[] = [];
    for (let i = 0; i <= steps; i += 1) {
        const t = steps === 0 ? 0 : i / steps;
        points.push({
            x: Math.round(street.from.x + (street.to.x - street.from.x) * t),
            y: Math.round(street.from.y + (street.to.y - street.from.y) * t),
        });
    }
    return points;
}

/** 由街道构成可步行路网。 */
export function buildWalkGraph(streets: WorldStreet[]): WalkGraph {
    const edges = new Map<string, Set<string>>();
    const ensure = (key: string) => {
        if (!edges.has(key)) edges.set(key, new Set());
        return edges.get(key)!;
    };
    for (const street of streets) {
        const samples = streetSamples(street);
        for (const sample of samples) ensure(pointKey(sample));
        for (let i = 0; i < samples.length - 1; i += 1) {
            const a = pointKey(samples[i]);
            const b = pointKey(samples[i + 1]);
            if (a === b) continue;
            ensure(a).add(b);
            ensure(b).add(a);
        }
    }
    const graph: WalkGraph = new Map();
    for (const [key, value] of edges) graph.set(key, [...value]);
    return graph;
}

/** 找到路网上离给定点最近的节点。 */
export function nearestNodeKey(graph: WalkGraph, point: GridPoint): string | null {
    let bestKey: string | null = null;
    let bestDistance = Infinity;
    for (const key of graph.keys()) {
        const [x, y] = key.split(",").map(Number);
        const distance = Math.abs(x - point.x) + Math.abs(y - point.y);
        if (distance < bestDistance) {
            bestDistance = distance;
            bestKey = key;
        }
    }
    return bestKey;
}

/** 路网两节点之间的最短格数；不可达返回 null。 */
export function walkCellsBetween(graph: WalkGraph, fromKey: string | null, toKey: string | null): number | null {
    if (!fromKey || !toKey) return null;
    if (fromKey === toKey) return 0;
    const visited = new Set<string>([fromKey]);
    let frontier: string[] = [fromKey];
    let depth = 0;
    while (frontier.length > 0) {
        depth += 1;
        const next: string[] = [];
        for (const key of frontier) {
            for (const neighbor of graph.get(key) ?? []) {
                if (visited.has(neighbor)) continue;
                if (neighbor === toKey) return depth;
                visited.add(neighbor);
                next.push(neighbor);
            }
        }
        frontier = next;
    }
    return null;
}

export function cellsToMinutes(cells: number): number {
    return Math.max(0, Math.round(cells * WORLD_MAP_CELL_MINUTES));
}

export type StreetHit = {
    street: WorldStreet;
    /** 投影在线段上的位置 0-1 */
    offset: number;
    point: GridPoint;
    /** 点击点到街道的直线距离（格） */
    distance: number;
};

/** 把任意一个点投到最近的街道上，用于「点地图加点」。 */
export function nearestStreetPoint(streets: WorldStreet[], point: GridPoint): StreetHit | null {
    let best: StreetHit | null = null;
    for (const street of streets) {
        const dx = street.to.x - street.from.x;
        const dy = street.to.y - street.from.y;
        const lengthSq = dx * dx + dy * dy;
        const t = lengthSq === 0
            ? 0
            : Math.min(1, Math.max(0, ((point.x - street.from.x) * dx + (point.y - street.from.y) * dy) / lengthSq));
        const hitPoint = streetPoint(street, t);
        const distance = Math.hypot(point.x - hitPoint.x, point.y - hitPoint.y);
        if (!best || distance < best.distance) {
            best = { street, offset: t, point: hitPoint, distance };
        }
    }
    return best;
}

/** 从圈子主锚点沿街道走到某点的分钟数。 */
export function walkMinutesFromAnchor(
    anchors: Array<{ grid: GridPoint }>,
    streets: WorldStreet[],
    point: GridPoint,
): number {
    if (streets.length === 0) return 0;
    const graph = buildWalkGraph(streets);
    const anchor = anchors[0];
    const cells = anchor
        ? walkCellsBetween(graph, nearestNodeKey(graph, anchor.grid), nearestNodeKey(graph, point))
        : null;
    return cells === null ? 3 : cellsToMinutes(cells);
}
