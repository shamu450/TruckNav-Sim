import { ref } from "vue";
import type { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";

/**
 * Parking areas and fuel stations, read straight from the map's PMTiles
 * archive ("spritelocations" layer), so stops can be found anywhere along a
 * route, not only in tiles the map happens to have drawn.
 */

export type FacilityKind =
    | "parking"
    | "fuel"
    | "service"
    | "toll"
    | "border"
    | "garage";

export interface Facility {
    kind: FacilityKind;
    coords: [number, number];
}

const SPRITE_TO_KIND: Record<string, FacilityKind> = {
    parking_ico: "parking",
    gas_ico: "fuel",
    service_ico: "service",
    toll_ico: "toll",
    border_ico: "border",
    garage_large_ico: "garage",
};

/**
 * A company garage's own pump / parking icon sits within 40 m of the garage
 * icon (all 198 garage pumps in ETS2); ordinary stations nearby are further.
 * Only usable at a garage the driver owns, which the game doesn't report.
 */
const GARAGE_RADIUS_DEG = 80 / ((300000 * Math.PI) / 180);

/** Zoom 8 holds every parking/fuel point (checked against zoom 9). */
const POI_ZOOM = 8;

let source: PMTiles | null = null;
const tileCache = new Map<string, Promise<Facility[]>>();
const stripCache = new Map<string, Promise<BorderRing[]>>();

/** Called by the map setup with the archive behind the "all-data" source. */
export function setFacilitySource(pmtiles: PMTiles) {
    source = pmtiles;
    tileCache.clear();
    stripCache.clear();
    facilitySourceVersion.value++;
}

/**
 * Bumped when the archive becomes available, so lists built before it
 * loaded (a job route restored at start-up) can be rebuilt.
 */
export const facilitySourceVersion = ref(0);

export function hasFacilitySource() {
    return source !== null;
}

function lngLatToTile(lng: number, lat: number, z: number): [number, number] {
    const n = 2 ** z;
    const x = Math.floor(((lng + 180) / 360) * n);
    const latRad = (lat * Math.PI) / 180;
    const y = Math.floor(
        ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) /
            2) *
            n,
    );
    return [
        Math.min(n - 1, Math.max(0, x)),
        Math.min(n - 1, Math.max(0, y)),
    ];
}

async function loadTile(x: number, y: number): Promise<Facility[]> {
    if (!source) return [];
    const tile = await source.getZxy(POI_ZOOM, x, y);
    if (!tile) return [];

    const vt = new VectorTile(new Pbf(new Uint8Array(tile.data)));
    const layer = vt.layers["spritelocations"];
    if (!layer) return [];

    const out: Facility[] = [];
    for (let i = 0; i < layer.length; i++) {
        const feature = layer.feature(i);
        const kind = SPRITE_TO_KIND[String(feature.properties.sprite)];
        if (!kind) continue;
        const geom = feature.toGeoJSON(x, y, POI_ZOOM).geometry;
        const points =
            geom.type === "Point"
                ? [geom.coordinates]
                : geom.type === "MultiPoint"
                  ? geom.coordinates
                  : [];
        for (const p of points) {
            out.push({ kind, coords: [p[0]!, p[1]!] });
        }
    }
    return out;
}

function tileFacilities(x: number, y: number): Promise<Facility[]> {
    const key = `${x}/${y}`;
    let cached = tileCache.get(key);
    if (!cached) {
        cached = loadTile(x, y).catch(() => []);
        tileCache.set(key, cached);
    }
    return cached;
}

/**
 * All facilities of the given kind inside a lng/lat bounding box.
 * `skipGarages` leaves out the ones that belong to a company garage.
 */
export async function facilitiesInBox(
    kind: FacilityKind,
    minLng: number,
    minLat: number,
    maxLng: number,
    maxLat: number,
    skipGarages = false,
): Promise<Facility[]> {
    if (!source) return [];
    const found = await facilitiesInBoxRaw(kind, minLng, minLat, maxLng, maxLat);
    if (!skipGarages || kind === "garage" || !found.length) return found;
    const pad = GARAGE_RADIUS_DEG;
    const garages = await facilitiesInBoxRaw(
        "garage",
        minLng - pad,
        minLat - pad,
        maxLng + pad,
        maxLat + pad,
    );
    if (!garages.length) return found;
    return found.filter(
        (f) =>
            !garages.some(
                (g) =>
                    Math.hypot(
                        f.coords[0] - g.coords[0],
                        f.coords[1] - g.coords[1],
                    ) < pad,
            ),
    );
}

async function facilitiesInBoxRaw(
    kind: FacilityKind,
    minLng: number,
    minLat: number,
    maxLng: number,
    maxLat: number,
): Promise<Facility[]> {
    const [x0, y0] = lngLatToTile(minLng, maxLat, POI_ZOOM);
    const [x1, y1] = lngLatToTile(maxLng, minLat, POI_ZOOM);

    const jobs: Promise<Facility[]>[] = [];
    for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) jobs.push(tileFacilities(x, y));

    const seen = new Set<string>();
    const result: Facility[] = [];
    for (const list of await Promise.all(jobs)) {
        for (const f of list) {
            if (f.kind !== kind) continue;
            if (
                f.coords[0] < minLng ||
                f.coords[0] > maxLng ||
                f.coords[1] < minLat ||
                f.coords[1] > maxLat
            )
                continue;
            const k = `${f.coords[0].toFixed(6)},${f.coords[1].toFixed(6)}`;
            if (seen.has(k)) continue;
            seen.add(k);
            result.push(f);
        }
    }
    return result;
}

/**
 * Country borders. The archive's "countries" layer is not country areas: it
 * is thin strips drawn along each border (the map shades them). A route
 * that crosses one of these strips crosses a border.
 */
export type BorderRing = [number, number][];

async function loadStrips(x: number, y: number): Promise<BorderRing[]> {
    if (!source) return [];
    const tile = await source.getZxy(POI_ZOOM, x, y);
    if (!tile) return [];
    const vt = new VectorTile(new Pbf(new Uint8Array(tile.data)));
    const layer = vt.layers["countries"];
    if (!layer) return [];
    const out: BorderRing[] = [];
    for (let i = 0; i < layer.length; i++) {
        const geom = layer.feature(i).toGeoJSON(x, y, POI_ZOOM).geometry;
        const polys =
            geom.type === "Polygon"
                ? [geom.coordinates]
                : geom.type === "MultiPolygon"
                  ? geom.coordinates
                  : [];
        for (const poly of polys)
            for (const ring of poly)
                out.push(ring.map((p) => [p[0]!, p[1]!] as [number, number]));
    }
    return out;
}

/** Border strip outlines in a lng/lat bounding box (whole tiles). */
export async function borderStripsInBox(
    minLng: number,
    minLat: number,
    maxLng: number,
    maxLat: number,
): Promise<BorderRing[]> {
    if (!source) return [];
    const [x0, y0] = lngLatToTile(minLng, maxLat, POI_ZOOM);
    const [x1, y1] = lngLatToTile(maxLng, minLat, POI_ZOOM);
    const jobs: Promise<BorderRing[]>[] = [];
    for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
            const key = `${x}/${y}`;
            let cached = stripCache.get(key);
            if (!cached) {
                cached = loadStrips(x, y).catch(() => []);
                stripCache.set(key, cached);
            }
            jobs.push(cached);
        }
    return (await Promise.all(jobs)).flat();
}
