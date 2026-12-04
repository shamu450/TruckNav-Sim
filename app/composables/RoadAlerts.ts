import type { Ref, ShallowRef } from "vue";
import {
    borderStripsInBox,
    facilitiesInBox,
    facilitySourceVersion,
} from "~/assets/utils/map/facilityPois";
import { convertGeoToAts, convertGeoToEts2 } from "~/assets/utils/map/converters";
import {
    alertText,
    borderCrossings,
    countryAlerts,
    cumulativeMetres,
    ETS2_COUNTRY_CODES,
    poiAlerts,
    type LngLat,
    type Place,
    type RoadAlert,
} from "~/assets/utils/routing/roadAlerts";
import { pathBox } from "~/assets/utils/routing/stopPlanner";
import { speakNotice } from "~/composables/VoiceGuidance";

/** Seconds of warning before a toll booth / border checkpoint. */
const POI_LEAD_SECONDS = 30;
/** "Entering <country>" is said just before the line. */
const COUNTRY_LEAD_SECONDS = 8;
/** Slowest speed used for timing (queueing at a booth still warns early). */
const MIN_SPEED_MS = 8;
/** Padding around the route when loading map data, in degrees. */
const BOX_PAD = 0.01;

/**
 * Optional spoken warnings for toll booths, border checkpoints and country
 * borders on the active route (Settings → Navigation). Uses only the map
 * data; works without any mod.
 */
export const useRoadAlerts = (opts: {
    currentRoutePath: ShallowRef<[number, number][] | null>;
    currentRouteIndex: Ref<number>;
    truckCoords: Ref<[number, number] | null | undefined>;
    speedKph: Ref<number>;
    isNavigating: Ref<boolean>;
}) => {
    const { settings } = useSettings();
    const { scsCitiesData, villageData } = useCityData();

    const wantsTolls = computed(
        () => settings.value.voiceGuidance === true && settings.value.voiceTolls === true,
    );
    const wantsBorders = computed(
        () => settings.value.voiceGuidance === true && settings.value.voiceBorders === true,
    );

    const isAts = () => settings.value.selectedGame === "ats";
    const toWorld = (p: LngLat) =>
        isAts() ? convertGeoToAts(p[0], p[1]) : convertGeoToEts2(p[0], p[1]);

    const alerts = shallowRef<RoadAlert[]>([]);
    let cum: Float64Array | null = null;
    let generation = 0;
    const spoken = new Set<string>();

    function places(): Place[] {
        const out: Place[] = [];
        for (const c of scsCitiesData.value ?? []) {
            out.push({
                x: c.x,
                z: c.y,
                country: isAts()
                    ? c.countryToken
                    : (ETS2_COUNTRY_CODES[c.countryToken] ?? c.countryToken),
            });
        }
        // Villages carry ISO codes (ETS2 only; ATS cities already use states).
        if (!isAts()) {
            for (const f of villageData.value?.features ?? []) {
                const state = (f.properties as { state?: string }).state;
                if (!state) continue;
                const [lng, lat] = f.geometry.coordinates as [number, number];
                const [x, z] = toWorld([lng, lat]);
                out.push({ x, z, country: state });
            }
        }
        return out;
    }

    async function rebuild() {
        const gen = ++generation;
        const path = opts.currentRoutePath.value;
        if (!path || path.length < 2 || (!wantsTolls.value && !wantsBorders.value)) {
            alerts.value = [];
            cum = null;
            return;
        }
        const c = cumulativeMetres(path, toWorld);
        const [minLng, minLat, maxLng, maxLat] = pathBox(
            path,
            0,
            path.length - 1,
            BOX_PAD,
            BOX_PAD,
        );
        const found: RoadAlert[] = [];
        try {
            if (wantsTolls.value) {
                const tolls = await facilitiesInBox("toll", minLng, minLat, maxLng, maxLat);
                found.push(...poiAlerts(path, c, tolls, "toll", toWorld, 40));
            }
            if (wantsBorders.value) {
                const checkpoints = await facilitiesInBox("border", minLng, minLat, maxLng, maxLat);
                found.push(...poiAlerts(path, c, checkpoints, "border", toWorld, 70));
                const rings = await borderStripsInBox(minLng, minLat, maxLng, maxLat);
                const crossings = borderCrossings(path, c, rings, 150);
                found.push(...countryAlerts(path, c, crossings, places(), toWorld));
            }
        } catch {
            // Map data not ready: stay quiet rather than guess.
        }
        if (gen !== generation) return;
        cum = c;
        alerts.value = found.sort((a, b) => a.index - b.index);
    }

    watch(
        [
            opts.currentRoutePath,
            wantsTolls,
            wantsBorders,
            scsCitiesData,
            // A route restored at start-up can come before the map data.
            facilitySourceVersion,
        ],
        () => void rebuild(),
        { immediate: true },
    );

    watch(opts.isNavigating, (on) => {
        if (!on) spoken.clear();
    });

    watch([opts.currentRouteIndex, opts.truckCoords], () => {
        if (!opts.isNavigating.value || !alerts.value.length || !cum) return;
        const path = opts.currentRoutePath.value;
        const truck = opts.truckCoords.value;
        if (!path || !truck || cum.length !== path.length) return;

        const idx = Math.min(opts.currentRouteIndex.value, path.length - 1);
        const [tx, tz] = toWorld(truck);
        const [px, pz] = toWorld(path[idx]!);
        const truckAt = cum[idx]! + Math.hypot(tx - px, tz - pz);
        const speed = Math.max(opts.speedKph.value / 3.6, MIN_SPEED_MS);

        for (const alert of alerts.value) {
            if (spoken.has(alert.key)) continue;
            const ahead = cum[alert.index]! - truckAt;
            if (ahead < -30) continue; // already passed
            const lead =
                alert.kind === "country" ? COUNTRY_LEAD_SECONDS : POI_LEAD_SECONDS;
            if (ahead / speed > lead) continue;
            spoken.add(alert.key);
            speakNotice(alertText(alert));
        }
    });

    return { alerts };
};
