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
    chooseStop,
    deadlineWindow,
    indexAfterHours,
    indexAfterKm,
    pathBox,
    PREFERRED_WINDOW_HOURS,
    REST_INTERVAL_HOURS,
    type StopChoice,
} from "~/assets/utils/routing/stopPlanner";
import { speak } from "~/composables/VoiceGuidance";

type LngLat = [number, number];
export type StopType = "sleep" | "fuel";

/** World metres per degree of TruckNav's projected lng/lat (MERCATOR_R * pi/180). */
const METRES_PER_DEGREE = (300000 * Math.PI) / 180;
const BOX_PAD_DEG = 400 / METRES_PER_DEGREE;
/** Skip a stop if an existing stop is already this close (world metres). */
const DUPLICATE_METRES = 500;
const MAX_AUTO_STOPS = 6;

export const useStopPlanner = (opts: {
    currentRoutePath: ShallowRef<LngLat[] | null>;
    routeStatsCache: ShallowRef<Float32Array | null>;
    currentRouteIndex: Ref<number>;
    waypointList: Ref<LngLat[]>;
    isRouteActive: Ref<boolean>;
    insertStop: (coords: LngLat) => Promise<void>;
    restStopMinutes: Ref<number>;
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
        if (settings.value.voiceGuidance) speak(text);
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
    ): Promise<StopChoice | null> {
        const [a, b, c, d] = pathBox(path, from, to, BOX_PAD_DEG, BOX_PAD_DEG);
        const facilities = await facilitiesInBox(kind, a, b, c, d);
        return chooseStop(path, facilities, from, to, toWorld);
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
        const label = type === "sleep" ? "Sleep stop" : "Fuel stop";
        const bufferHours = (settings.value.sleepBufferMinutes ?? 60) / 60;
        const reserve = (settings.value.fuelReservePercent ?? 25) / 100;

        let available: number;
        let fullInterval: number;
        if (type === "sleep") {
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
        try {
            let from = opts.currentRouteIndex.value;
            for (let n = 0; n < (auto ? MAX_AUTO_STOPS : 1); n++) {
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
                            type === "sleep"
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

                let choice = await findIn(kind, path, preferredFrom, win.to);
                if (!choice && preferredFrom > from)
                    choice = await findIn(kind, path, from, win.to);

                if (!choice) {
                    notify(
                        type === "sleep"
                            ? "No parking found near the route in time"
                            : "No fuel station found near the route in time",
                    );
                    break;
                }
                if (isDuplicate(choice.coords)) {
                    if (!auto) notify(`${label} is already on the route`);
                    break;
                }

                await opts.insertStop(choice.coords);
                added++;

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

        if (added > 0)
            notify(added === 1 ? `${label} added` : `${added} ${label.toLowerCase()}s added`);
    }

    return { addStops, busy, noticeText, noticePing };
};
