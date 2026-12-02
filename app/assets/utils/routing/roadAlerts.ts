import type { BorderRing, Facility } from "~/assets/utils/map/facilityPois";

/**
 * Toll booths, border checkpoints and country borders along a route, for
 * optional spoken warnings. Pure functions: the composable feeds them the
 * route and the map data.
 */

export type LngLat = [number, number];
export type ToWorld = (p: LngLat) => [number, number];

export type RoadAlertKind = "toll" | "border" | "country";

export interface RoadAlert {
    kind: RoadAlertKind;
    /** Path index the alert sits at (or just before). */
    index: number;
    /** Stable across route recalculations, so nothing is said twice. */
    key: string;
    /** "country" only: the country code entered. */
    country?: string;
}

/** World metres from the start of the path to each path point. */
export function cumulativeMetres(
    path: readonly LngLat[],
    toWorld: ToWorld,
): Float64Array {
    const out = new Float64Array(path.length);
    let [px, pz] = toWorld(path[0]!);
    for (let i = 1; i < path.length; i++) {
        const [x, z] = toWorld(path[i]!);
        out[i] = out[i - 1]! + Math.hypot(x - px, z - pz);
        px = x;
        pz = z;
    }
    return out;
}

function pointSegmentDistSq(
    px: number,
    pz: number,
    ax: number,
    az: number,
    bx: number,
    bz: number,
): number {
    const dx = bx - ax;
    const dz = bz - az;
    const len = dx * dx + dz * dz;
    let t = len > 0 ? ((px - ax) * dx + (pz - az) * dz) / len : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = ax + t * dx - px;
    const cz = az + t * dz - pz;
    return cx * cx + cz * cz;
}

/**
 * Map icons (toll booths, border checkpoints) the route drives through:
 * within `maxOffMetres` of the path. Icons of a toll plaza sit close
 * together; ones within `mergeMetres` along the route count once.
 */
export function poiAlerts(
    path: readonly LngLat[],
    cum: Float64Array,
    pois: Facility[],
    kind: "toll" | "border",
    toWorld: ToWorld,
    maxOffMetres = 60,
    mergeMetres = 500,
): RoadAlert[] {
    if (path.length < 2 || !pois.length) return [];
    const world = path.map(toWorld);
    const maxSq = maxOffMetres * maxOffMetres;

    const hits: { index: number; coords: LngLat }[] = [];
    for (const poi of pois) {
        const [fx, fz] = toWorld(poi.coords);
        let best = -1;
        let bestSq = Infinity;
        for (let i = 0; i < world.length - 1; i++) {
            const [ax, az] = world[i]!;
            const [bx, bz] = world[i + 1]!;
            // Cheap reject before the exact test.
            if (
                Math.min(ax, bx) - maxOffMetres > fx ||
                Math.max(ax, bx) + maxOffMetres < fx ||
                Math.min(az, bz) - maxOffMetres > fz ||
                Math.max(az, bz) + maxOffMetres < fz
            )
                continue;
            const dSq = pointSegmentDistSq(fx, fz, ax, az, bx, bz);
            if (dSq < bestSq) {
                bestSq = dSq;
                best = i;
            }
        }
        if (best >= 0 && bestSq <= maxSq)
            hits.push({ index: best, coords: poi.coords });
    }

    hits.sort((a, b) => a.index - b.index);
    const out: RoadAlert[] = [];
    let lastAt = -Infinity;
    for (const h of hits) {
        if (cum[h.index]! - lastAt < mergeMetres) continue;
        lastAt = cum[h.index]!;
        out.push({
            kind,
            index: h.index,
            key: `${kind}:${h.coords[0].toFixed(4)},${h.coords[1].toFixed(4)}`,
        });
    }
    return out;
}

function segmentsCross(
    a: LngLat,
    b: LngLat,
    c: LngLat,
    d: LngLat,
): boolean {
    const o = (p: LngLat, q: LngLat, r: LngLat) =>
        (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = o(c, d, a);
    const d2 = o(c, d, b);
    const d3 = o(a, b, c);
    const d4 = o(a, b, d);
    return d1 * d2 < 0 && d3 * d4 < 0;
}

/**
 * Path indexes where the route crosses a border strip outline. A strip has
 * two edges and tile cuts add more, so hits within `groupMetres` along the
 * route are one crossing (the first index is kept).
 */
export function borderCrossings(
    path: readonly LngLat[],
    cum: Float64Array,
    rings: BorderRing[],
    groupMetres = 1500,
): number[] {
    const boxes = rings.map((r) => {
        let minX = Infinity,
            minY = Infinity,
            maxX = -Infinity,
            maxY = -Infinity;
        for (const [x, y] of r) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
        return [minX, minY, maxX, maxY] as const;
    });

    const hits: number[] = [];
    for (let i = 0; i < path.length - 1; i++) {
        const a = path[i]!;
        const b = path[i + 1]!;
        const sMinX = Math.min(a[0], b[0]);
        const sMaxX = Math.max(a[0], b[0]);
        const sMinY = Math.min(a[1], b[1]);
        const sMaxY = Math.max(a[1], b[1]);
        let crossed = false;
        for (let r = 0; r < rings.length && !crossed; r++) {
            const box = boxes[r]!;
            if (
                box[0] > sMaxX ||
                box[2] < sMinX ||
                box[1] > sMaxY ||
                box[3] < sMinY
            )
                continue;
            const ring = rings[r]!;
            for (let k = 0; k < ring.length - 1; k++) {
                if (segmentsCross(a, b, ring[k]!, ring[k + 1]!)) {
                    crossed = true;
                    break;
                }
            }
        }
        if (crossed) hits.push(i);
    }

    const out: number[] = [];
    for (const i of hits) {
        const last = out[out.length - 1];
        if (last !== undefined && cum[i]! - cum[last]! < groupMetres) continue;
        out.push(i);
    }
    return out;
}

/** The path point `metres` along the route (clamped to its ends). */
export function pointAtMetres(
    path: readonly LngLat[],
    cum: Float64Array,
    metres: number,
): LngLat {
    if (metres <= 0) return path[0]!;
    const end = cum[cum.length - 1]!;
    if (metres >= end) return path[path.length - 1]!;
    let lo = 0;
    let hi = cum.length - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid]! <= metres) lo = mid;
        else hi = mid;
    }
    const span = cum[hi]! - cum[lo]!;
    const t = span > 0 ? (metres - cum[lo]!) / span : 0;
    const a = path[lo]!;
    const b = path[hi]!;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export interface Place {
    x: number;
    z: number;
    country: string;
}

/** Country of the nearest named place (city or village). */
export function nearestCountry(places: Place[], x: number, z: number) {
    let best: string | null = null;
    let bestSq = Infinity;
    for (const p of places) {
        const dSq = (p.x - x) ** 2 + (p.z - z) ** 2;
        if (dSq < bestSq) {
            bestSq = dSq;
            best = p.country;
        }
    }
    return best;
}

function majority(values: (string | null)[]): string | null {
    const counts = new Map<string, number>();
    for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
    let best: string | null = null;
    let bestN = 0;
    for (const [v, n] of counts)
        if (n > bestN) {
            best = v;
            bestN = n;
        }
    return best;
}

/**
 * "Entering <country>" alerts. The route between two border crossings lies
 * in one country; which one is judged from the nearest town to points every
 * `stepMetres` along that whole stretch (majority vote, skipping
 * `edgeMetres` next to each crossing, where the nearest town is often
 * across the border). A crossing whose two sides vote the same (route
 * running along a border, or unsure) stays silent.
 */
export function countryAlerts(
    path: readonly LngLat[],
    cum: Float64Array,
    crossings: number[],
    places: Place[],
    toWorld: ToWorld,
    edgeMetres = 100,
    stepMetres = 100,
): RoadAlert[] {
    if (!places.length || !crossings.length) return [];
    const end = cum[cum.length - 1]!;
    const bounds = [0, ...crossings.map((i) => cum[i]!), end];

    const stretch: (string | null)[] = [];
    for (let k = 0; k < bounds.length - 1; k++) {
        const from = bounds[k]! + (k > 0 ? edgeMetres : 0);
        const to = bounds[k + 1]! - (k < bounds.length - 2 ? edgeMetres : 0);
        const votes: (string | null)[] = [];
        if (to > from) {
            const n = Math.max(1, Math.round((to - from) / stepMetres));
            for (let j = 0; j <= n; j++) {
                const [x, z] = toWorld(
                    pointAtMetres(path, cum, from + ((to - from) * j) / n),
                );
                votes.push(nearestCountry(places, x, z));
            }
        }
        stretch.push(majority(votes));
    }

    const out: RoadAlert[] = [];
    let current = stretch[0] ?? null;
    crossings.forEach((idx, n) => {
        const next = stretch[n + 1] ?? null;
        if (!next || next === current) return;
        current = next;
        const p = path[idx]!;
        out.push({
            kind: "country",
            index: idx,
            key: `country:${next}:${p[0].toFixed(3)},${p[1].toFixed(3)}`,
            country: next,
        });
    });
    return out;
}

/** ETS2 city country tokens → the ISO codes villages use. */
export const ETS2_COUNTRY_CODES: Record<string, string> = {
    uk: "GB",
    netherlands: "NL",
    belgium: "BE",
    germany: "DE",
    switzerland: "CH",
    slovakia: "SK",
    czech: "CZ",
    france: "FR",
    austria: "AT",
    luxembourg: "LU",
    italy: "IT",
    poland: "PL",
    romania: "RO",
    bulgaria: "BG",
    turkey: "TR",
    bosnia: "BA",
    serbia: "RS",
    montenegro: "ME",
    macedonia: "MK",
    albania: "AL",
    slovenia: "SI",
    croatia: "HR",
    kosovo: "XK",
    latvia: "LV",
    finland: "FI",
    russia: "RU",
    lithuania: "LT",
    estonia: "EE",
    hungary: "HU",
    greece: "GR",
    spain: "ES",
    portugal: "PT",
    iceland: "IS",
    denmark: "DK",
    norway: "NO",
    sweden: "SE",
};

const COUNTRY_NAMES: Record<string, string> = {
    GB: "the United Kingdom",
    NL: "the Netherlands",
    BE: "Belgium",
    DE: "Germany",
    CH: "Switzerland",
    SK: "Slovakia",
    CZ: "Czechia",
    FR: "France",
    AT: "Austria",
    LU: "Luxembourg",
    IT: "Italy",
    PL: "Poland",
    RO: "Romania",
    BG: "Bulgaria",
    TR: "Turkey",
    BA: "Bosnia and Herzegovina",
    RS: "Serbia",
    ME: "Montenegro",
    MK: "North Macedonia",
    AL: "Albania",
    SI: "Slovenia",
    HR: "Croatia",
    XK: "Kosovo",
    LV: "Latvia",
    FI: "Finland",
    RU: "Russia",
    LT: "Lithuania",
    EE: "Estonia",
    HU: "Hungary",
    GR: "Greece",
    ES: "Spain",
    PT: "Portugal",
    IS: "Iceland",
    DK: "Denmark",
    NO: "Norway",
    SE: "Sweden",
};

/** Spoken name: ISO code (ETS2) or a state token like "new_mexico" (ATS). */
export function countryName(code: string): string {
    return (
        COUNTRY_NAMES[code] ??
        code
            .split("_")
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(" ")
    );
}

export function alertText(alert: RoadAlert): string {
    if (alert.kind === "toll") return "Toll booth ahead";
    if (alert.kind === "border") return "Border checkpoint ahead";
    return `Entering ${countryName(alert.country ?? "")}`;
}
