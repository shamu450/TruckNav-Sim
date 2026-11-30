import type { Facility } from "~/assets/utils/map/facilityPois";
import { getBearing } from "~/assets/utils/map/maths";

/**
 * Picks where to put sleep and fuel stops on a route.
 *
 * Route stats hold, per path point, cumulative [map km, game hours,
 * real hours]. Game hours come from TruckNav's own speed estimate, so stop
 * timing is an estimate too; the buffer settings absorb the error.
 */

/** ETS2/ATS: rest is needed every 11 game hours (trucksimulator wiki). */
export const REST_INTERVAL_HOURS = 11;
/** A stop may be this far (world metres) from the route line. */
export const MAX_OFF_ROUTE_METRES = 250;
/** Prefer stops in the last part of the window before the deadline. */
export const PREFERRED_WINDOW_HOURS = 3;

type LngLat = [number, number];
type ToWorld = (p: LngLat) => [number, number];

const km = (cache: ArrayLike<number>, i: number) => cache[i * 3] ?? 0;
const hours = (cache: ArrayLike<number>, i: number) => cache[i * 3 + 1] ?? 0;

/** First path index at least `ahead` game hours after `from`, or null. */
export function indexAfterHours(
    cache: ArrayLike<number>,
    pointCount: number,
    from: number,
    ahead: number,
): number | null {
    const target = hours(cache, from) + ahead;
    for (let i = from; i < pointCount; i++)
        if (hours(cache, i) >= target) return i;
    return null;
}

/** First path index at least `ahead` map km after `from`, or null. */
export function indexAfterKm(
    cache: ArrayLike<number>,
    pointCount: number,
    from: number,
    ahead: number,
): number | null {
    const target = km(cache, from) + ahead;
    for (let i = from; i < pointCount; i++) if (km(cache, i) >= target) return i;
    return null;
}

export interface StopChoice {
    coords: LngLat;
    /** Path index of the route point nearest the stop. */
    routeIndex: number;
    /** World metres from the route line. */
    offRouteMetres: number;
}

/**
 * Facilities within MAX_OFF_ROUTE_METRES of the route between path indexes
 * [from, to], best first: closest to the deadline ("latest"), or first
 * along the route ("earliest").
 */
export function chooseStops(
    path: readonly LngLat[],
    facilities: Facility[],
    from: number,
    to: number,
    toWorld: ToWorld,
    prefer: "latest" | "earliest" = "latest",
): StopChoice[] {
    if (to <= from || !facilities.length) return [];

    // Sample the route at roughly 50 m world spacing for the proximity test.
    const routeWorld: { i: number; x: number; z: number }[] = [];
    for (let i = from; i <= to; i++) {
        const [x, z] = toWorld(path[i]!);
        const last = routeWorld[routeWorld.length - 1];
        if (!last || Math.hypot(x - last.x, z - last.z) >= 50 || i === to)
            routeWorld.push({ i, x, z });
    }

    const maxSq = MAX_OFF_ROUTE_METRES * MAX_OFF_ROUTE_METRES;
    const found: StopChoice[] = [];
    for (const f of facilities) {
        const [fx, fz] = toWorld(f.coords);
        let nearestI = -1;
        let nearestSq = Infinity;
        for (const r of routeWorld) {
            const dSq = (r.x - fx) ** 2 + (r.z - fz) ** 2;
            if (dSq < nearestSq) {
                nearestSq = dSq;
                nearestI = r.i;
            }
        }
        if (nearestSq > maxSq) continue;
        found.push({
            coords: f.coords,
            routeIndex: nearestI,
            offRouteMetres: Math.sqrt(nearestSq),
        });
    }
    return found.sort((a, b) =>
        prefer === "latest"
            ? b.routeIndex - a.routeIndex
            : a.routeIndex - b.routeIndex,
    );
}

/** The best of chooseStops, or null. */
export function chooseStop(
    path: readonly LngLat[],
    facilities: Facility[],
    from: number,
    to: number,
    toWorld: ToWorld,
    prefer: "latest" | "earliest" = "latest",
): StopChoice | null {
    return chooseStops(path, facilities, from, to, toWorld, prefer)[0] ?? null;
}

/** Bounding box of the path between two indexes, padded by world metres. */
export function pathBox(
    path: readonly LngLat[],
    from: number,
    to: number,
    padLng: number,
    padLat: number,
): [number, number, number, number] {
    let minLng = Infinity,
        minLat = Infinity,
        maxLng = -Infinity,
        maxLat = -Infinity;
    for (let i = from; i <= to; i++) {
        const [lng, lat] = path[i]!;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
    }
    return [minLng - padLng, minLat - padLat, maxLng + padLng, maxLat + padLat];
}

export type DeadlineResult =
    | { kind: "none-needed" }
    | { kind: "deadline"; from: number; to: number };

/**
 * Where the next stop must be reached by: `available` units (game hours or
 * map km) after path index `from`. "none-needed" if the route ends first.
 * A deadline of 0 or less means "as soon as possible": the window becomes
 * the next `soonWindow` units.
 */
export function deadlineWindow(
    cache: ArrayLike<number>,
    pointCount: number,
    from: number,
    available: number,
    unit: "hours" | "km",
    soonWindow: number,
): DeadlineResult {
    const after = unit === "hours" ? indexAfterHours : indexAfterKm;
    const ahead = available > 0 ? available : soonWindow;
    const to = after(cache, pointCount, from, ahead);
    if (to === null) {
        if (available > 0) return { kind: "none-needed" };
        return { kind: "deadline", from, to: pointCount - 1 };
    }
    return { kind: "deadline", from, to };
}

export interface NearestCandidate {
    coords: LngLat;
    /** Straight-line world metres from the truck. */
    straight: number;
    /** Straight-line distance, doubled for places behind the truck. */
    score: number;
}

/** Facilities within `radius` world metres, best first (ahead preferred). */
export function rankNearest(
    truck: LngLat,
    headingDeg: number,
    facilities: Facility[],
    toWorld: ToWorld,
    radius: number,
): NearestCandidate[] {
    const [tx, tz] = toWorld(truck);
    return facilities
        .map((f) => {
            const [fx, fz] = toWorld(f.coords);
            const straight = Math.hypot(fx - tx, fz - tz);
            let diff = Math.abs(getBearing(truck, f.coords) - headingDeg);
            if (diff > 180) diff = 360 - diff;
            const behind = diff > 90 && straight > 150;
            return {
                coords: f.coords,
                straight,
                score: straight * (behind ? 2 : 1),
            };
        })
        .filter((c) => c.straight <= radius)
        .sort((a, b) => a.score - b.score);
}
