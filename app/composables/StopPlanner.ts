import type { Ref, ShallowRef } from "vue";
import {
    facilitiesInBox,
    hasFacilitySource,
    type FacilityKind,
} from "~/assets/utils/map/facilityPois";
import {
    convertGeoToAts,
    convertGeoToEts2,
} from "~/assets/utils/map/converters";
import {
    chooseStops,
    deadlineWindow,
    indexAfterHours,
    indexAfterKm,
    pathBox,
    PREFERRED_WINDOW_HOURS,
    rankNearest,
    type NearestCandidate,
    REST_INTERVAL_HOURS,
    type StopChoice,
} from "~/assets/utils/routing/stopPlanner";
import { speakNotice } from "~/composables/VoiceGuidance";
import {
    plannedStops,
    type DriverHours,
} from "~/assets/utils/mods/driverHours";
import { getBearing } from "~/assets/utils/map/maths";
import {
    mainRoadNetwork,
    snapStopToRoad,
} from "~/assets/utils/routing/stopSnapping";

type LngLat = [number, number];
export type StopType = "sleep" | "fuel" | "service";

/** World metres per degree of TruckNav's projected lng/lat (MERCATOR_R * pi/180). */
const METRES_PER_DEGREE = (300000 * Math.PI) / 180;
const BOX_PAD_DEG = 400 / METRES_PER_DEGREE;
/** Skip a stop if an existing stop is already this close (world metres). */
// World metres: ETS2 is compressed (x19 open road, x3 city), so 500 m
// world already spans much of a city. 40 m means "the same facility".
const DUPLICATE_METRES = 40;
const MAX_AUTO_STOPS = 6;
/** Service search along a route: map km per chunk of route scanned. */
const SERVICE_CHUNK_KM = 150;
/** Free-roam "nearest" search radii, world metres, widened until found. */
const NEAREST_RADII_METRES = [3000, 8000, 20000, 40000];
/** Candidates to compare by actual route length. */
const NEAREST_ROUTE_TRIES = 3;
/** Accept the first route if it is at most this x straight-line distance. */
const DIRECT_ENOUGH = 2;
/**
 * A stop on your side of the road adds almost nothing; one on the far side
 * means driving on to a junction and back. Measured on the ETS2 graph (300
 * parking stops): 170 added <= 100 world m, 83 added > 2 km, few between.
 */
const MAX_DETOUR_METRES = 1500;
const DETOUR_CANDIDATES = 8;

export const useStopPlanner = (opts: {
    currentRoutePath: ShallowRef<LngLat[] | null>;
    routeStatsCache: ShallowRef<Float32Array | null>;
    currentRouteIndex: Ref<number>;
    waypointList: Ref<LngLat[]>;
    isRouteActive: Ref<boolean>;
    insertStop: (coords: LngLat) => Promise<void>;
    /** Mark a stop so TruckNav never drops it for a turnaround after it. */
    pinStop: (coords: LngLat) => void;
    /** Remove a stop that was just added (too long a detour). */
    removeStop: (coords: LngLat) => Promise<void>;
    /** TruckNav's road graph, to move stops onto drivable road points. */
    graph: {
        adjacency: Map<number, { to: number; hOut?: number }[]>;
        nodeCoords: Map<number, LngLat>;
        getClosestNodes: (p: LngLat, limit: number, radiusDeg: number) => number[];
    };
    /** True while TruckNav is calculating a route (it ignores new requests then). */
    isCalculating: Ref<boolean>;
    /** Replace any route with one to these coords (free roam). */
    routeTo: (coords: LngLat) => Promise<void>;
    startNavigation: () => void;
    truckCoords: Ref<LngLat | null>;
    truckHeading: Ref<number>;
    routeFound: Ref<boolean | null>;
    restStopMinutes: Ref<number>;
    /**
     * Driving hours from Gelex's Rest Anywhere plugin, when synced. If set,
     * "sleep" stops follow its break / daily-rest rules instead of the
     * game's sleep timer (which the plugin overrides).
     */
    driverHours?: Ref<DriverHours | null>;
    fuel: Ref<number>;
    fuelCapacity: Ref<number>;
    fuelRange: Ref<number>;
}) => {
    const { settings } = useSettings();

    const busy = ref(false);
    const noticeText = ref("");
    const noticePing = ref(0);

    const toWorld = (p: LngLat) =>
        settings.value.selectedGame === "ats"
            ? convertGeoToAts(p[0], p[1])
            : convertGeoToEts2(p[0], p[1]);

    function notify(text: string) {
        noticeText.value = text;
        noticePing.value++;
        if (settings.value.voiceGuidance) speakNotice(text);
    }

    function nearestPathIndex(path: LngLat[], coords: LngLat, from: number) {
        const [cx, cz] = toWorld(coords);
        let best = from;
        let bestSq = Infinity;
        for (let i = from; i < path.length; i++) {
            const [x, z] = toWorld(path[i]!);
            const d = (x - cx) ** 2 + (z - cz) ** 2;
            if (d < bestSq) {
                bestSq = d;
                best = i;
            }
        }
        return best;
    }

    function isDuplicate(coords: LngLat) {
        const [cx, cz] = toWorld(coords);
        return opts.waypointList.value.some((w) => {
            const [x, z] = toWorld(w);
            return Math.hypot(x - cx, z - cz) < DUPLICATE_METRES;
        });
    }

    async function findIn(
        kind: FacilityKind,
        path: LngLat[],
        from: number,
        to: number,
        prefer: "latest" | "earliest" = "latest",
    ): Promise<StopChoice[]> {
        const [a, b, c, d] = pathBox(path, from, to, BOX_PAD_DEG, BOX_PAD_DEG);
        const facilities = await facilitiesInBox(kind, a, b, c, d);
        return chooseStops(path, facilities, from, to, toWorld, prefer);
    }

    const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

    async function waitUntilIdle(timeoutMs = 15000) {
        const start = Date.now();
        while (opts.isCalculating.value && Date.now() - start < timeoutMs)
            await sleepMs(100);
    }

    const onRoute = (coords: LngLat) =>
        opts.waypointList.value.some(
            (w) => w[0] === coords[0] && w[1] === coords[1],
        );

    /**
     * Insert a stop and confirm it stuck. TruckNav ignores a route request
     * while another calculation runs (e.g. its in-yard recalculation), and
     * drops waypoints it cannot reach. Waits for idle, retries once if the
     * request was ignored, and reports whether the stop is on the route.
     */
    async function insertConfirmed(coords: LngLat): Promise<boolean> {
        for (let attempt = 0; attempt < 2; attempt++) {
            await waitUntilIdle();
            const before = opts.currentRoutePath.value;
            await opts.insertStop(coords);
            if (onRoute(coords)) return true;
            // Route unchanged: the request was ignored; try again.
            // Route recalculated without it: unreachable; give up.
            if (opts.currentRoutePath.value !== before) return false;
        }
        return false;
    }

    let mainNetwork: Set<number> | null = null;
    let mainNetworkSize = -1;

    /** Compass bearing of the current route around a path index. */
    function routeBearingAt(i: number): number | undefined {
        const path = opts.currentRoutePath.value;
        if (!path || path.length < 2) return undefined;
        const a = path[Math.max(0, i - 2)]!;
        const b = path[Math.min(path.length - 1, i + 2)]!;
        if (a[0] === b[0] && a[1] === b[1]) return undefined;
        return getBearing(a, b);
    }

    function ensureMainNetwork(): Set<number> {
        const { adjacency, nodeCoords } = opts.graph;
        if (!mainNetwork || mainNetworkSize !== adjacency.size) {
            mainNetwork = mainRoadNetwork(adjacency, nodeCoords.keys());
            mainNetworkSize = adjacency.size;
        }
        return mainNetwork;
    }

    /** A drivable road point near a place (free roam: no route bearing). */
    function drivablePointNear(coords: LngLat): LngLat | null {
        const { nodeCoords, getClosestNodes } = opts.graph;
        return snapStopToRoad(coords, getClosestNodes, nodeCoords, ensureMainNetwork());
    }

    /** Stop position moved onto a road point the route can reach and leave. */
    function toRoadPoint(c: StopChoice): LngLat | null {
        const { adjacency, nodeCoords, getClosestNodes } = opts.graph;
        const main = ensureMainNetwork();
        const bearing = routeBearingAt(c.routeIndex);
        return (
            snapStopToRoad(c.coords, getClosestNodes, nodeCoords, main, bearing, adjacency) ??
            // No same-direction road point: fall back to any drivable one.
            snapStopToRoad(c.coords, getClosestNodes, nodeCoords, main)
        );
    }

    /** Try candidates best first (up to 3); returns the one added, if any. */
    async function insertFirstWorking(
        candidates: StopChoice[],
    ): Promise<StopChoice | null | "duplicate"> {
        // Pass 1: TruckNav's normal rules, and the stop must not add a big
        // detour (i.e. it is on our side of the road). Best candidate first.
        await waitUntilIdle();
        const before = routeWorldMetres();
        const tooFar: { c: StopChoice; road: LngLat; added: number }[] = [];
        const roads: { c: StopChoice; road: LngLat }[] = [];
        for (const c of candidates) {
            if (roads.length >= DETOUR_CANDIDATES) break;
            const road = toRoadPoint(c);
            if (!road) continue;
            if (isDuplicate(road)) return "duplicate";
            roads.push({ c, road });
            if (!(await insertConfirmed(road))) continue;
            const added = routeWorldMetres() - before;
            if (added <= MAX_DETOUR_METRES) return { ...c, coords: road };
            tooFar.push({ c, road, added });
            await waitUntilIdle();
            await opts.removeStop(road);
        }

        // Pass 2: nothing on our side. Take the smallest detour, and keep it
        // even if leaving needs a turnaround (e.g. a garage yard).
        tooFar.sort((a, b) => a.added - b.added);
        const fallback = tooFar[0] ?? roads[0];
        if (!fallback) return null;
        opts.pinStop(fallback.road);
        if (await insertConfirmed(fallback.road))
            return { ...fallback.c, coords: fallback.road };
        return null;
    }

    /** Fuel use in litres per map km, from the dashboard range estimate. */
    function litresPerKm(): number | null {
        const range = opts.fuelRange.value;
        const fuel = opts.fuel.value;
        if (!(range > 0) || !(fuel > 0)) return null;
        return fuel / range;
    }

    /**
     * Plan and insert stops of one type. `auto` keeps going until the
     * destination is in reach (sleep: every 11 h; fuel: every full tank).
     */
    async function addStops(type: StopType, auto = false) {
        if (busy.value) return;
        if (!opts.isRouteActive.value || !opts.currentRoutePath.value) {
            if (!auto) notify("Set a route first");
            return;
        }
        if (!hasFacilitySource()) {
            if (!auto) notify("Map data not loaded yet");
            return;
        }

        const kind: FacilityKind = type === "sleep" ? "parking" : "fuel";
        let label = type === "sleep" ? "Sleep stop" : "Fuel stop";
        const reserve = (settings.value.fuelReservePercent ?? 25) / 100;

        // Rest Anywhere: the required breaks / daily rests, in driving hours
        // from now. Each stop's window is the gap since the previous one.
        const hours = type === "sleep" ? (opts.driverHours?.value ?? null) : null;
        const raStops = hours
            ? plannedStops(hours, auto ? MAX_AUTO_STOPS : 1)
            : null;
        const bufferHours =
            (raStops
                ? (settings.value.breakBufferMinutes ?? 15)
                : (settings.value.sleepBufferMinutes ?? 60)) / 60;
        const raLabel = (n: number) =>
            raStops?.[n]?.kind === "daily" ? "Rest stop" : "Break stop";
        const raWindow = (n: number) =>
            raStops?.[n]
                ? raStops[n]!.atHours -
                  (n > 0 ? raStops[n - 1]!.atHours : 0) -
                  bufferHours
                : 0;

        let available: number;
        let fullInterval: number;
        if (raStops) {
            available = raWindow(0);
            fullInterval = available;
            label = raLabel(0);
        } else if (type === "sleep") {
            available = opts.restStopMinutes.value / 60 - bufferHours;
            fullInterval = REST_INTERVAL_HOURS - bufferHours;
        } else {
            const lpk = litresPerKm();
            if (lpk === null) {
                if (!auto) notify("Fuel data not available yet");
                return;
            }
            available =
                (opts.fuel.value - reserve * opts.fuelCapacity.value) / lpk;
            fullInterval = (opts.fuelCapacity.value * (1 - reserve)) / lpk;
        }

        busy.value = true;
        let added = 0;
        const addedLabels = new Set<string>();
        try {
            let from = opts.currentRouteIndex.value;
            const maxStops = raStops ? raStops.length : auto ? MAX_AUTO_STOPS : 1;
            for (let n = 0; n < maxStops; n++) {
                if (raStops) {
                    available = raWindow(n);
                    label = raLabel(n);
                }
                const path = opts.currentRoutePath.value;
                const cache = opts.routeStatsCache.value;
                if (!path || !cache) break;

                const unit = type === "sleep" ? "hours" : "km";
                const soon = type === "sleep" ? 1 : 30;
                const win = deadlineWindow(
                    cache,
                    path.length,
                    from,
                    available,
                    unit,
                    soon,
                );
                if (win.kind === "none-needed") {
                    if (n === 0 && !auto)
                        notify(
                            raStops
                                ? "No break needed before the destination"
                                : type === "sleep"
                                  ? "No sleep stop needed before the destination"
                                  : "No fuel stop needed before the destination",
                        );
                    break;
                }

                // Prefer the last stretch before the deadline, so the stop
                // uses most of the available time / fuel.
                const preferredFrom =
                    available > 0
                        ? Math.max(
                              from,
                              (type === "sleep"
                                  ? indexAfterHours(
                                        cache,
                                        path.length,
                                        from,
                                        Math.max(
                                            0,
                                            available - PREFERRED_WINDOW_HOURS,
                                        ),
                                    )
                                  : indexAfterKm(
                                        cache,
                                        path.length,
                                        from,
                                        available * 0.6,
                                    )) ?? from,
                          )
                        : from;

                let candidates = await findIn(
                    kind,
                    path,
                    preferredFrom,
                    win.to,
                );
                // Earlier stops come after the preferred ones, so a same-side
                // stop before the preferred stretch still beats a far-side one
                // inside it.
                if (preferredFrom > from) {
                    const seen = new Set(
                        candidates.map((c) => `${c.coords[0]},${c.coords[1]}`),
                    );
                    for (const c of await findIn(kind, path, from, win.to))
                        if (!seen.has(`${c.coords[0]},${c.coords[1]}`))
                            candidates.push(c);
                }

                if (!candidates.length) {
                    notify(
                        type === "sleep"
                            ? "No parking found near the route in time"
                            : `No fuel station near the route in the next ${Math.round(
                                  Math.max(0, available),
                              )} kilometres (fuel range ${Math.round(
                                  opts.fuelRange.value,
                              )})`,
                    );
                    break;
                }

                const result = await insertFirstWorking(candidates);
                if (result === "duplicate") {
                    if (!auto) notify(`${label} is already on the route`);
                    break;
                }
                if (!result) {
                    notify(`Couldn't add a ${label.toLowerCase()}`);
                    break;
                }
                const choice = result;
                added++;
                addedLabels.add(label);

                const newPath = opts.currentRoutePath.value;
                if (!newPath) break;
                from = nearestPathIndex(
                    newPath,
                    choice.coords,
                    opts.currentRouteIndex.value,
                );
                available = fullInterval;
            }
        } finally {
            busy.value = false;
        }

        if (added > 0) {
            const one = addedLabels.size === 1 ? [...addedLabels][0]! : null;
            notify(
                added === 1 && one
                    ? `${one} added`
                    : one
                      ? `${added} ${one.toLowerCase()}s added`
                      : `${added} break and rest stops added`,
            );
        }
    }

    /** World metres along the current route. */
    function routeWorldMetres(): number {
        const path = opts.currentRoutePath.value;
        if (!path) return Infinity;
        let total = 0;
        for (let i = 0; i < path.length - 1; i++) {
            const [x1, z1] = toWorld(path[i]!);
            const [x2, z2] = toWorld(path[i + 1]!);
            total += Math.hypot(x2 - x1, z2 - z1);
        }
        return total;
    }

    /**
     * Free roam: route to the nearest parking area / fuel station. Ranks by
     * straight-line distance (places behind the truck count double), then
     * routes to the best few and keeps the shortest by road.
     */
    async function routeToNearest(type: StopType) {
        if (busy.value) return;
        const truck = opts.truckCoords.value;
        if (!truck) {
            notify("Waiting for the game");
            return;
        }
        if (!hasFacilitySource()) {
            notify("Map data not loaded yet");
            return;
        }

        const kind: FacilityKind =
            type === "sleep" ? "parking" : type === "fuel" ? "fuel" : "service";
        const what =
            type === "sleep"
                ? "parking"
                : type === "fuel"
                  ? "fuel station"
                  : "service station";
        busy.value = true;
        try {
            let ranked: NearestCandidate[] = [];
            for (const radius of NEAREST_RADII_METRES) {
                const pad = radius / METRES_PER_DEGREE;
                const found = await facilitiesInBox(
                    kind,
                    truck[0] - pad,
                    truck[1] - pad,
                    truck[0] + pad,
                    truck[1] + pad,
                );
                ranked = rankNearest(
                    truck,
                    opts.truckHeading.value,
                    found,
                    toWorld,
                    radius,
                );
                // Keep widening until there are a few to try: if the only
                // one nearby has no route, the next-nearest must be tried
                // (it used to stop at the first radius with anything in it).
                if (ranked.length >= NEAREST_ROUTE_TRIES) break;
            }

            if (!ranked.length) {
                notify(`No ${what} found nearby`);
                return;
            }

            let best: { coords: LngLat; metres: number } | null = null;
            for (const cand of ranked.slice(0, NEAREST_ROUTE_TRIES)) {
                // Service icons sit on the garage building, away from the
                // road; the road points nearest to them may not be drivable
                // (no route found). Aim at a drivable road point beside it,
                // as stops on a route do.
                const target = drivablePointNear(cand.coords) ?? cand.coords;
                await waitUntilIdle();
                await opts.routeTo(target);
                if (opts.routeFound.value !== true) continue;
                const metres = routeWorldMetres();
                if (!best || metres < best.metres)
                    best = { coords: target, metres };
                if (metres <= Math.max(1500, cand.straight * DIRECT_ENOUGH))
                    break;
            }

            if (!best) {
                notify(`Couldn't find a route to a ${what}`);
                return;
            }
            // The last route tried may not be the best one.
            const current = opts.currentRoutePath.value;
            const last = current?.[current.length - 1];
            let endsAtBest = false;
            if (last) {
                const [lx, lz] = toWorld(last);
                const [bx, bz] = toWorld(best.coords);
                endsAtBest = Math.hypot(lx - bx, lz - bz) <= 300;
            }
            if (!endsAtBest) {
                await waitUntilIdle();
                await opts.routeTo(best.coords);
            }

            opts.startNavigation();
            notify(`Route to the nearest ${what}`);
        } finally {
            busy.value = false;
        }
    }

    /**
     * On a route: add the first service station along the road ahead
     * (within MAX_OFF_ROUTE_METRES), scanning the route in chunks so only
     * the map tiles that matter are read.
     */
    async function addServiceOnRoute() {
        if (busy.value) return;
        const path = opts.currentRoutePath.value;
        const cache = opts.routeStatsCache.value;
        if (!path || !cache) return;
        if (!hasFacilitySource()) {
            notify("Map data not loaded yet");
            return;
        }
        busy.value = true;
        try {
            let from = opts.currentRouteIndex.value;
            let candidates: StopChoice[] = [];
            while (from < path.length - 1 && !candidates.length) {
                const to =
                    indexAfterKm(cache, path.length, from, SERVICE_CHUNK_KM) ??
                    path.length - 1;
                candidates = await findIn("service", path, from, to, "earliest");
                from = to;
            }
            if (!candidates.length) {
                notify("No service station along the route");
                return;
            }
            const result = await insertFirstWorking(candidates);
            if (result === "duplicate") notify("Service stop is already on the route");
            else if (!result) notify("Couldn't add a service stop");
            else notify("Service stop added");
        } finally {
            busy.value = false;
        }
    }

    /** Map button: on a route, add a stop along it; otherwise go to the nearest. */
    async function onStopButton(type: StopType) {
        if (!opts.isRouteActive.value) await routeToNearest(type);
        else if (type === "service") await addServiceOnRoute();
        else await addStops(type);
    }

    return {
        addStops,
        routeToNearest,
        onStopButton,
        busy,
        noticeText,
        noticePing,
    };
};
