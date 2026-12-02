import { EU, US, plannedStops, type DriverHours } from "./driverHours";

/**
 * Delivery opening hours (Gelex Rest Anywhere "delivery windows": default
 * 05:00-22:00, per-company exceptions possible; the plugin logs the window
 * that applies to each job). Pure functions; all times are absolute game
 * minutes (minutes since 0001-01-01, the unit telemetry and the plugin use).
 */

const DAY = 1440;

/** "05:00" → 300. Null if not a valid time. "24:00" is allowed (end of day). */
export function parseHm(text: string | null | undefined): number | null {
    if (!text) return null;
    const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 24 || min > 59 || (h === 24 && min > 0)) return null;
    return h * 60 + min;
}

export interface WindowCheck {
    /** Open when the truck arrives. */
    open: boolean;
    /** Closed because the truck arrives after closing (vs before opening). */
    afterClose: boolean;
    /** When it opens next, if closed on arrival (absolute game minutes). */
    opensAt: number | null;
    /** Minutes to wait from arrival until it opens (0 when open). */
    waitMinutes: number;
    /**
     * How safely inside / outside the window the arrival is, in minutes
     * (distance to the nearest opening or closing time). Used to avoid
     * flip-flopping announcements when the estimate sits on a boundary.
     */
    marginMinutes: number;
}

/**
 * Is the receiver open at `arrival`? Windows may run past midnight
 * (e.g. 22:00-06:00). A window with the same open and close time, or
 * 00:00-24:00, is always open.
 */
export function checkWindow(
    arrival: number,
    openMin: number,
    closeMin: number,
): WindowCheck {
    if (openMin === closeMin || (openMin === 0 && closeMin === DAY)) {
        return { open: true, afterClose: false, opensAt: null, waitMinutes: 0, marginMinutes: Infinity };
    }
    const dayStart = Math.floor(arrival / DAY) * DAY;
    const t = arrival - dayStart;

    if (openMin < closeMin) {
        if (t >= openMin && t < closeMin) {
            return {
                open: true,
                afterClose: false,
                opensAt: null,
                waitMinutes: 0,
                marginMinutes: Math.min(t - openMin, closeMin - t),
            };
        }
        const before = t < openMin;
        const opensAt = dayStart + openMin + (before ? 0 : DAY);
        return {
            open: false,
            afterClose: !before,
            opensAt,
            waitMinutes: opensAt - arrival,
            marginMinutes: before ? openMin - t : t - closeMin,
        };
    }

    // Overnight window, e.g. 22:00-06:00: open from openMin to midnight and
    // from midnight to closeMin.
    if (t >= openMin || t < closeMin) {
        const toClose = t < closeMin ? closeMin - t : DAY - t + closeMin;
        const sinceOpen = t >= openMin ? t - openMin : DAY - openMin + t;
        return {
            open: true,
            afterClose: false,
            opensAt: null,
            waitMinutes: 0,
            marginMinutes: Math.min(toClose, sinceOpen),
        };
    }
    const opensAt = dayStart + openMin;
    return {
        open: false,
        afterClose: true,
        opensAt,
        waitMinutes: opensAt - arrival,
        marginMinutes: Math.min(t - closeMin, openMin - t),
    };
}

export interface ArrivalEstimate {
    /** Absolute game minutes. */
    arrival: number;
    /** Game minutes of required breaks / rests before arriving. */
    restMinutes: number;
    /** How many required stops that is, and whether a daily rest is among them. */
    stops: number;
    includesDailyRest: boolean;
}

/** A required stop due this close to the end is taken after delivering. */
const STOP_AFTER_ARRIVAL_SLACK = 5;

/**
 * When the truck reaches the destination: now + driving time + the breaks
 * and daily rests the driving-hours rules require on the way (Rest Anywhere
 * data). Without driver hours, driving time only.
 */
export function estimateArrival(
    now: number,
    driveMinutes: number,
    hours: DriverHours | null,
    mode: "EU" | "US" | null,
): ArrivalEstimate {
    let restMinutes = 0;
    let stops = 0;
    let includesDailyRest = false;
    if (hours) {
        const rules = mode === "US" ? US : EU;
        plannedStops(hours, 12).forEach((s, i) => {
            if (s.atHours * 60 >= driveMinutes - STOP_AFTER_ARRIVAL_SLACK) return;
            const length =
                i === 0
                    ? hours.stopMinutes
                    : s.kind === "daily"
                      ? rules.dailyRest
                      : rules.break;
            restMinutes += length;
            stops++;
            if (s.kind === "daily") includesDailyRest = true;
        });
    }
    return {
        arrival: Math.round(now + driveMinutes + restMinutes),
        restMinutes,
        stops,
        includesDailyRest,
    };
}

/** "23:10" from absolute game minutes. */
export function clockText(gameMinutes: number): string {
    const t = ((Math.round(gameMinutes) % DAY) + DAY) % DAY;
    return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** Spoken warning, or null when the arrival is inside the window. */
export function windowWarning(
    company: string,
    arrival: number,
    check: WindowCheck,
    openText: string,
    closeText: string,
): string | null {
    if (check.open) return null;
    const who = company || "The receiver";
    return check.afterClose
        ? `You will arrive at ${clockText(arrival)}, after ${who} closes at ${closeText}. It opens again at ${openText}.`
        : `You will arrive at ${clockText(arrival)}, before ${who} opens at ${openText}.`;
}
