import type { Ref, ShallowRef } from "vue";
import {
    checkWindow,
    clockText,
    estimateArrival,
    parseHm,
    windowWarning,
    type ArrivalEstimate,
    type WindowCheck,
} from "~/assets/utils/mods/deliveryWindow";
import { speakNotice } from "~/composables/VoiceGuidance";

/**
 * Receiver opening hours from Gelex's Rest Anywhere (its "delivery
 * windows"), checked against when TruckNav expects the truck to arrive:
 * route driving time plus the breaks / daily rest the plugin will require.
 * Needs Settings > Navigation > "Rest Anywhere sync (Gelex)"; otherwise
 * `deliveryWindow` stays null and nothing is said.
 */

export interface DeliveryWindowInfo {
    company: string;
    openText: string;
    closeText: string;
    /** Null when there is no route to estimate from. */
    estimate: ArrivalEstimate | null;
    check: WindowCheck | null;
    /** Job deadline (absolute game minutes), when the plugin logged it. */
    deadline: number | null;
}

/** Only announce a change once the estimate is this far past a boundary. */
const ANNOUNCE_MARGIN_MINUTES = 10;
/** A changed estimate must hold this long (real time) before it is said. */
const SETTLE_MS = 45_000;
/** At most one opening-hours message this often. */
const MIN_GAP_MS = 5 * 60_000;

const routeRefs = shallowRef<{
    routeStatsCache: ShallowRef<Float32Array | null>;
    currentRoutePath: ShallowRef<[number, number][] | null>;
    currentRouteIndex: Ref<number>;
    isRouteActive: Ref<boolean>;
} | null>(null);

let started = false;
/** Last announced: `${jobKey}|open` or `${jobKey}|closed`. */
let lastAnnounced: string | null = null;

export function useDeliveryWindow() {
    const { settings } = useSettings();
    const { restAnywhere, driverHours } = useGelexMods();
    const {
        gameMinutes,
        hasActiveJob,
        destinationCompany,
        destinationCompanyName,
        destinationCity,
    } = useEtsTelemetry();

    /** The plugin's job line, if it is about the job being driven. */
    const job = computed(() => {
        const j = restAnywhere.value?.job;
        if (!settings.value.gelexSync || !j || !hasActiveJob.value) return null;
        if (j.consigneeId) {
            if (j.consigneeId !== destinationCompany.value) return null;
        } else if (
            j.consignee &&
            destinationCompanyName.value &&
            j.consignee.toLowerCase() !== destinationCompanyName.value.toLowerCase()
        ) {
            return null;
        }
        return j;
    });

    /** Game minutes of driving left on the active route. */
    const driveMinutesLeft = computed<number | null>(() => {
        const r = routeRefs.value;
        if (!r || !r.isRouteActive.value) return null;
        const cache = r.routeStatsCache.value;
        const path = r.currentRoutePath.value;
        if (!cache || !path || path.length < 2) return null;
        const last = (path.length - 1) * 3;
        const idx = Math.min(r.currentRouteIndex.value, path.length - 1) * 3;
        const hours = (cache[last + 1] ?? 0) - (cache[idx + 1] ?? 0);
        return Number.isFinite(hours) && hours >= 0 ? hours * 60 : null;
    });

    const deliveryWindow = computed<DeliveryWindowInfo | null>(() => {
        const j = job.value;
        if (!j) return null;
        const open = parseHm(j.windowOpen);
        const close = parseHm(j.windowClose);
        if (open === null || close === null) return null;

        let estimate: ArrivalEstimate | null = null;
        let check: WindowCheck | null = null;
        const drive = driveMinutesLeft.value;
        if (drive !== null && gameMinutes.value > 0) {
            estimate = estimateArrival(
                gameMinutes.value,
                drive,
                driverHours.value,
                restAnywhere.value?.mode ?? null,
            );
            check = checkWindow(estimate.arrival, open, close);
        }
        return {
            company: destinationCompanyName.value || j.consignee,
            openText: j.windowOpen!,
            closeText: j.windowClose!,
            estimate,
            check,
            deadline: j.deadline,
        };
    });

    /** Call once from the map page with the route state. */
    function start(opts: {
        routeStatsCache: ShallowRef<Float32Array | null>;
        currentRoutePath: ShallowRef<[number, number][] | null>;
        currentRouteIndex: Ref<number>;
        isRouteActive: Ref<boolean>;
    }) {
        routeRefs.value = opts;
        if (started) return;
        started = true;

        // Warn when the expected arrival falls outside the opening hours,
        // and once more if a later estimate gets back inside them. Changes
        // right on a boundary (estimate jitter) are not announced, and a
        // change must hold for a while: during a rest the game clock jumps,
        // the required stops reset and the route is recalculated, and the
        // estimate swung back and forth, saying it three or four times.
        const keyOf = (w: DeliveryWindowInfo) =>
            `${destinationCity.value}|${destinationCompany.value}|${w.openText}-${w.closeText}|${w.check!.open ? "open" : "closed"}`;
        let pendingTimer: ReturnType<typeof setTimeout> | null = null;
        let pendingKey: string | null = null;
        let lastAnnouncedAt = 0;
        watch(deliveryWindow, (w) => {
            if (!w?.estimate || !w.check || !settings.value.voiceGuidance) return;
            const key = keyOf(w);
            // The estimate updates every tick; only a new open/closed
            // answer restarts the wait.
            if (pendingTimer && key === pendingKey) return;
            if (pendingTimer) clearTimeout(pendingTimer);
            pendingTimer = null;
            pendingKey = null;
            if (key === lastAnnounced) return;
            if (w.check.marginMinutes < ANNOUNCE_MARGIN_MINUTES) return;
            pendingKey = key;
            const fire = () => {
                pendingTimer = null;
                const now = deliveryWindow.value;
                if (!now?.estimate || !now.check || keyOf(now) !== key) return;
                if (now.check.marginMinutes < ANNOUNCE_MARGIN_MINUTES) return;
                const wait = lastAnnouncedAt + MIN_GAP_MS - Date.now();
                if (wait > 0) {
                    pendingTimer = setTimeout(fire, wait);
                    return;
                }
                announce(now, key);
            };
            pendingTimer = setTimeout(fire, SETTLE_MS);
        });

        function announce(w: DeliveryWindowInfo, key: string) {
            if (!w.estimate || !w.check) return;
            const jobKey = key.slice(0, key.lastIndexOf("|"));
            const sameJob = lastAnnounced?.startsWith(`${jobKey}|`) ?? false;
            // Only something actually said starts the gap; a silent "on
            // time" must not hold back a real "you'll be late".
            if (w.check.open) {
                // Only worth saying if we warned about this job before.
                if (sameJob) {
                    lastAnnouncedAt = Date.now();
                    speakNotice(
                        `You will now arrive at ${clockText(w.estimate.arrival)}, while ${w.company} is open.`,
                    );
                }
            } else {
                lastAnnouncedAt = Date.now();
                const text = windowWarning(
                    w.company,
                    w.estimate.arrival,
                    w.check,
                    w.openText,
                    w.closeText,
                );
                if (text) speakNotice(text);
            }
            lastAnnounced = key;
        }
    }

    return { deliveryWindow, start };
}
