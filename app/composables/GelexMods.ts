import { Capacitor } from "@capacitor/core";
import {
    computeDriverHours,
    type DriverHours,
    type RestAnywhereSnapshot,
} from "~/assets/utils/mods/driverHours";
import { speakNotice } from "~/composables/VoiceGuidance";
import {
    matchMultidrop,
    prettifyId,
    stopAnnouncement,
    type MultidropProgress,
    type MultidropTrip,
} from "~/assets/utils/mods/multidrop";

/**
 * Optional sync with Gelex's Rest Anywhere and Multidrop plugins.
 *
 * The desktop app reads the plugins' files and serves them at /api/mods
 * (see electron/src/gelexMods.ts). This composable polls that endpoint only
 * while Settings > Navigation > "Rest Anywhere sync" is on. If the setting
 * is off, the endpoint is missing (older desktop app) or a plugin is not
 * installed, its state stays null / empty and nothing else changes.
 */

export interface RestAnywhereJob {
    destination: string;
    consignee: string;
    /** Missing from older desktop apps. */
    consigneeId?: string | null;
    deadline: number | null;
    plannedKm: number | null;
    income: number | null;
    windowOpen: string | null;
    windowClose: string | null;
}

export interface RestAnywhereState extends RestAnywhereSnapshot {
    version: number;
    profileCode: string;
    profileName: string;
    updatedAt: number;
    cargoSecuring: number | null;
    cargoCheckDue: boolean;
    job: RestAnywhereJob | null;
}

const POLL_MS = 5000;
/** Game-minute steps larger than this are time skips (rest), not driving. */
const MAX_DRIVING_STEP_MINUTES = 5;
const MOVING_SPEED = 3;
const WARN_MINUTES = [30, 15, 0];
const CARGO_LOW_PERCENT = 80;

const restAnywhere = shallowRef<RestAnywhereState | null>(null);
const multidropTrips = shallowRef<MultidropTrip[]>([]);
/** Only announce a trip's first stop if the trip was accepted this recently. */
const NEW_TRIP_MS = 10 * 60 * 1000;
let lastStopKey: string | null = null;
/** Minutes driven since the plugin last wrote its state. */
const extraDriven = ref(0);

let pollTimer: ReturnType<typeof setInterval> | null = null;
let started = false;
let lastGameMinutes: number | null = null;
let announced = new Set<number>();
let lastAnnouncedKind: string | null = null;
let lastCargoLow = false;
let lastCheckDue = false;
/** The first state read after start is the baseline: nothing is announced. */
let cargoBaselineSet = false;

async function baseUrl(savedIP: string | null): Promise<string> {
    const api = (window as any).electronAPI;
    if (api?.getLocalPort) {
        const port = await api.getLocalPort();
        return `http://127.0.0.1:${port}`;
    }
    if (Capacitor.isNativePlatform()) return savedIP ? `http://${savedIP}:8628` : "";
    if (import.meta.dev) return "http://localhost:8628";
    // Served by the desktop app (phone browser): same origin.
    return "";
}

export function useGelexMods() {
    const { settings } = useSettings();
    const {
        gameMinutes,
        truckSpeed,
        gameConnected,
        hasActiveJob,
        destinationCity,
        destinationCompany,
        destinationCityName,
        destinationCompanyName,
    } = useEtsTelemetry();
    const { scsCitiesData } = useCityData();

    /** The Multidrop trip being driven, matched by the game's job destination. */
    const multidrop = computed<MultidropProgress | null>(() => {
        if (!settings.value.gelexSync || !hasActiveJob.value) return null;
        return matchMultidrop(
            multidropTrips.value,
            destinationCity.value,
            destinationCompany.value,
        );
    });

    function cityName(id: string) {
        return (
            scsCitiesData.value?.find((c) => c.token === id)?.name ?? prettifyId(id)
        );
    }

    /** Display names for a stop; the current one uses the game's own names. */
    function stopNames(p: MultidropProgress, i: number) {
        const s = p.trip.stops[i]!;
        if (i === p.currentIndex)
            return {
                company: destinationCompanyName.value || prettifyId(s.company),
                city: destinationCityName.value || cityName(s.city),
            };
        return { company: prettifyId(s.company), city: cityName(s.city) };
    }

    const isActive = computed(
        () => settings.value.gelexSync && restAnywhere.value !== null,
    );

    const driverHours = computed<DriverHours | null>(() => {
        if (!settings.value.gelexSync || !restAnywhere.value) return null;
        return computeDriverHours(restAnywhere.value, extraDriven.value);
    });

    async function poll() {
        if (!settings.value.gelexSync) return;
        try {
            const base = await baseUrl(settings.value.savedIP);
            const game = settings.value.selectedGame === "ats" ? "ats" : "ets2";
            const res = await fetch(`${base}/api/mods?game=${game}`, {
                cache: "no-store",
            });
            if (!res.ok) {
                restAnywhere.value = null;
                multidropTrips.value = [];
                return;
            }
            const body = await res.json();
            const trips = Array.isArray(body?.multidrop) ? body.multidrop : [];
            if (JSON.stringify(trips) !== JSON.stringify(multidropTrips.value))
                multidropTrips.value = trips as MultidropTrip[];
            const next = (body?.restAnywhere ?? null) as RestAnywhereState | null;
            const prev = restAnywhere.value;
            if (!next || !prev || next.updatedAt !== prev.updatedAt)
                extraDriven.value = 0;
            restAnywhere.value = next;
        } catch {
            // Endpoint missing or app not reachable: behave as if no mod.
            restAnywhere.value = null;
            multidropTrips.value = [];
        }
    }

    function startPolling() {
        if (pollTimer) return;
        poll();
        pollTimer = setInterval(poll, POLL_MS);
    }

    function stopPolling() {
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = null;
        restAnywhere.value = null;
        multidropTrips.value = [];
        extraDriven.value = 0;
        cargoBaselineSet = false;
    }

    function announce(text: string) {
        if (settings.value.voiceGuidance) speakNotice(text);
    }

    /** Call once (from the map page) to run polling, extrapolation and voice. */
    function start() {
        if (started) return;
        started = true;

        watch(
            () => settings.value.gelexSync,
            (on) => (on ? startPolling() : stopPolling()),
            { immediate: true },
        );

        // The plugin writes its state on events, not every minute: count
        // driving time ourselves in between. Big clock jumps are rests.
        watch(gameMinutes, (now) => {
            const prev = lastGameMinutes;
            lastGameMinutes = now;
            if (!isActive.value || prev === null || !gameConnected.value) return;
            const step = now - prev;
            if (step > 0 && step <= MAX_DRIVING_STEP_MINUTES && truckSpeed.value > MOVING_SPEED)
                extraDriven.value += step;
        });

        watch(driverHours, (h) => {
            if (!h) return;
            const kindLabel = h.kind === "daily" ? "Daily rest" : "Break";
            if (lastAnnouncedKind !== h.kind || h.dueInMinutes > WARN_MINUTES[0]! + 5) {
                announced = new Set();
                lastAnnouncedKind = h.kind;
            }
            // Speak once per threshold crossed (30, 15, now). If several are
            // crossed at once (e.g. sync just turned on), say the actual time.
            const crossed = WARN_MINUTES.filter(
                (w) => h.dueInMinutes <= w && !announced.has(w),
            );
            if (!crossed.length) return;
            crossed.forEach((w) => announced.add(w));
            const mins = Math.round(h.dueInMinutes);
            announce(
                mins <= 0
                    ? `${kindLabel} due now`
                    : `${kindLabel} due in ${mins} minutes`,
            );
        });

        // "Stop 2 of 2: RT Log, Bern" when a new Multidrop leg starts. Not on
        // page load (only for a trip accepted in the last few minutes).
        watch(multidrop, (p) => {
            const key = p ? `${p.trip.manifestId}:${p.currentIndex}` : null;
            const prev = lastStopKey;
            lastStopKey = key;
            if (!p || key === prev) return;
            const sameTrip = prev?.startsWith(`${p.trip.manifestId}:`) ?? false;
            const newTrip = Date.now() - p.trip.updatedAt < NEW_TRIP_MS;
            if (!sameTrip && !newTrip) return;
            const n = stopNames(p, p.currentIndex);
            announce(stopAnnouncement(p, n.company, n.city));
        });

        watch(restAnywhere, (ra) => {
            if (!ra || !settings.value.gelexSync) return;
            const low = ra.cargoSecuring !== null && ra.cargoSecuring < CARGO_LOW_PERCENT;
            // Only changes are news: opening the map must not repeat an old
            // "check cargo" or a low value from before the page was loaded.
            if (!cargoBaselineSet) {
                cargoBaselineSet = true;
                lastCargoLow = low;
                lastCheckDue = ra.cargoCheckDue;
                return;
            }
            if (low && !lastCargoLow)
                announce(`Cargo securing at ${Math.round(ra.cargoSecuring!)} percent`);
            else if (ra.cargoCheckDue && !lastCheckDue)
                announce("Check cargo at next stop");
            lastCargoLow = low;
            lastCheckDue = ra.cargoCheckDue;
        });
    }

    return {
        restAnywhere,
        driverHours,
        isActive,
        multidrop,
        stopNames,
        start,
    };
}
