/**
 * Moves a stop (parking / fuel / service icon position) onto a road point
 * the route can both reach and leave.
 *
 * Field test: fuel stops failed with "No Route Available". Reproduced on the
 * ETS2 graph: a station's icon can snap to a dead-end road point (end of a
 * pump lane or parking bay, no outgoing road), so the leg after the stop has
 * no route and TruckNav fails the whole route. With this snapping, 60/60
 * test inserts routed (some still dropped by TruckNav's U-turn rule, which
 * the planner handles by trying the next candidate).
 */

type LngLat = [number, number];
type Edge = { to: number };

/** Node ids of the largest strongly connected part of the road graph. */
export function mainRoadNetwork(
    adjacency: Map<number, Edge[]>,
    nodeIds: Iterable<number>,
): Set<number> {
    const reverse = new Map<number, number[]>();
    for (const [u, edges] of adjacency) {
        for (const e of edges) {
            let list = reverse.get(e.to);
            if (!list) reverse.set(e.to, (list = []));
            list.push(u);
        }
    }

    // Kosaraju, iterative (the graph is far too large for recursion).
    const nodes = [...nodeIds];
    const seen = new Set<number>();
    const order: number[] = [];
    for (const s of nodes) {
        if (seen.has(s)) continue;
        seen.add(s);
        const stack: [number, number][] = [[s, 0]];
        while (stack.length) {
            const top = stack[stack.length - 1]!;
            const edges = adjacency.get(top[0]) ?? [];
            if (top[1] < edges.length) {
                const next = edges[top[1]++]!.to;
                if (!seen.has(next)) {
                    seen.add(next);
                    stack.push([next, 0]);
                }
            } else {
                order.push(top[0]);
                stack.pop();
            }
        }
    }

    const component = new Map<number, number>();
    const sizes: number[] = [];
    for (let k = order.length - 1; k >= 0; k--) {
        const s = order[k]!;
        if (component.has(s)) continue;
        const id = sizes.length;
        let size = 0;
        const stack = [s];
        component.set(s, id);
        while (stack.length) {
            const x = stack.pop()!;
            size++;
            for (const y of reverse.get(x) ?? []) {
                if (!component.has(y)) {
                    component.set(y, id);
                    stack.push(y);
                }
            }
        }
        sizes.push(size);
    }

    // A loop, not Math.max(...sizes): newer map data has so many separate
    // road pieces that spreading them overflowed the call stack.
    let biggest = 0;
    for (let i = 1; i < sizes.length; i++)
        if (sizes[i]! > sizes[biggest]!) biggest = i;
    const main = new Set<number>();
    for (const [n, c] of component) if (c === biggest) main.add(n);
    return main;
}

/** Same widening search RouteController uses to snap a waypoint. */
const ROUTE_SNAP_RADII = [0.001, 0.003, 0.015, 0.05, 0.1];

/** Compass degrees from a RoadEdge heading in radians (east = 0, CCW). */
const toCompass = (rad: number) =>
    ((((90 - (rad * 180) / Math.PI) % 360) + 360) % 360);

export function snapStopToRoad(
    stop: LngLat,
    getClosestNodes: (p: LngLat, limit: number, radiusDeg: number) => number[],
    nodeCoords: { get(id: number): LngLat | undefined },
    main: Set<number>,
    /**
     * Compass bearing of the route where the stop is. When given, only road
     * points with a road leaving in roughly that direction are used, so a
     * stop beside a motorway is not put on the opposite carriageway.
     */
    routeBearing?: number,
    adjacency?: Map<number, { to: number; hOut?: number }[]>,
): LngLat | null {
    const aligned = (n: number) => {
        if (routeBearing === undefined || !adjacency) return true;
        return (adjacency.get(n) ?? []).some((e) => {
            if (e.hOut === undefined) return false;
            let d = Math.abs(toCompass(e.hOut) - routeBearing);
            if (d > 180) d = 360 - d;
            return d < 90;
        });
    };

    // What TruckNav would snap a waypoint at `p` to.
    const routeSnap = (p: LngLat) => {
        for (const r of ROUTE_SNAP_RADII) {
            const c = getClosestNodes(p, 5, r);
            if (c.length) return c;
        }
        return [];
    };

    for (const radius of [0.003, 0.015, 0.05]) {
        const candidates = getClosestNodes(stop, 60, radius);
        for (const n of candidates) {
            if (!main.has(n) || !aligned(n)) continue;
            const pos = nodeCoords.get(n);
            if (!pos) continue;
            // Every road point the route might end on there must be drivable.
            if (routeSnap(pos).every((m) => main.has(m) && aligned(m)))
                return pos;
        }
    }
    return null;
}
