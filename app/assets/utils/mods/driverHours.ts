/**
 * Driving-hours rules as enforced by Gelex's Rest Anywhere plugin
 * (manual 2.2.6l). Pure functions so they can be tested without the game.
 *
 * ETS2 (mode "EU"): 45 min break after 4 h 30 min of driving (may be split
 * 15 + 30); 9 h daily driving, then an 11 h (or reduced 9 h) daily rest.
 * ATS (mode "US"): 30 min break after 8 h of driving; 11 h driving within a
 * 14 h duty window, then a 10 h rest.
 */

export interface RestAnywhereSnapshot {
    mode: "EU" | "US" | null;
    continuousMinutes: number | null;
    dailyMinutes: number | null;
    breakFirstPart: boolean;
    usDrivingMinutes: number | null;
    usSinceBreakMinutes: number | null;
    dutyElapsedMinutes: number | null;
    dutyStarted: boolean;
}

export type RequiredStopKind = "break" | "daily";

export interface DriverHours {
    /** Driving minutes left before the next required stop (may be <= 0: overdue). */
    dueInMinutes: number;
    /** What that stop is: a short break or the daily rest. */
    kind: RequiredStopKind;
    /** Length of that stop in minutes. */
    stopMinutes: number;
    /** Driving minutes left today / this shift. */
    dailyLeftMinutes: number;
    /** Minutes driven today (EU) or this shift (US). */
    drivenTodayMinutes: number;
    /** Full driving minutes available after a short break / after a daily rest. */
    afterBreakMinutes: number;
    afterDailyMinutes: number;
}

export const EU = {
    continuous: 270,
    daily: 540,
    break: 45,
    breakSecondPart: 30,
    dailyRest: 660,
} as const;

export const US = {
    sinceBreak: 480,
    driving: 660,
    duty: 840,
    break: 30,
    dailyRest: 600,
} as const;

/**
 * Remaining driving time from a Rest Anywhere snapshot, plus extra minutes
 * driven since the snapshot was written (the plugin writes on events, not
 * continuously). Returns null when the snapshot lacks the needed numbers.
 */
export function computeDriverHours(
    s: RestAnywhereSnapshot,
    extraDrivenMinutes = 0,
): DriverHours | null {
    const extra = Math.max(0, extraDrivenMinutes);

    if (s.mode === "US") {
        if (s.usDrivingMinutes === null || s.usSinceBreakMinutes === null)
            return null;
        const driving = s.usDrivingMinutes + extra;
        const sinceBreak = s.usSinceBreakMinutes + extra;
        const breakIn = US.sinceBreak - sinceBreak;
        let dailyLeft = US.driving - driving;
        if (s.dutyStarted && s.dutyElapsedMinutes !== null)
            dailyLeft = Math.min(dailyLeft, US.duty - (s.dutyElapsedMinutes + extra));
        const daily = dailyLeft <= breakIn;
        return {
            dueInMinutes: daily ? dailyLeft : breakIn,
            kind: daily ? "daily" : "break",
            stopMinutes: daily ? US.dailyRest : US.break,
            dailyLeftMinutes: dailyLeft,
            drivenTodayMinutes: driving,
            afterBreakMinutes: US.sinceBreak,
            afterDailyMinutes: US.driving,
        };
    }

    // EU rules; also the fallback when the mode has not been logged yet.
    if (s.continuousMinutes === null || s.dailyMinutes === null) return null;
    const continuous = s.continuousMinutes + extra;
    const driven = s.dailyMinutes + extra;
    const breakIn = EU.continuous - continuous;
    const dailyLeft = EU.daily - driven;
    const daily = dailyLeft <= breakIn;
    return {
        dueInMinutes: daily ? dailyLeft : breakIn,
        kind: daily ? "daily" : "break",
        stopMinutes: daily
            ? EU.dailyRest
            : s.breakFirstPart
              ? EU.breakSecondPart
              : EU.break,
        dailyLeftMinutes: dailyLeft,
        drivenTodayMinutes: driven,
        afterBreakMinutes: EU.continuous,
        afterDailyMinutes: EU.daily,
    };
}

/**
 * The sequence of required stops along a drive, as driving hours from now:
 * e.g. EU with 97 min driven: break at 2.9 h, then a break 4.5 h later,
 * then the daily rest once 9 h are used. Used to place stops on a route.
 */
export function plannedStops(
    h: DriverHours,
    maxStops: number,
): { atHours: number; kind: RequiredStopKind }[] {
    const out: { atHours: number; kind: RequiredStopKind }[] = [];
    let t = Math.max(0, h.dueInMinutes);
    let kind = h.kind;
    let dailyLeft = h.dailyLeftMinutes - t;
    while (out.length < maxStops) {
        out.push({ atHours: t / 60, kind });
        if (kind === "daily") {
            dailyLeft = h.afterDailyMinutes;
        }
        const next = Math.min(h.afterBreakMinutes, dailyLeft);
        if (next <= 0) break;
        kind = dailyLeft <= h.afterBreakMinutes ? "daily" : "break";
        dailyLeft -= next;
        t += next;
    }
    return out;
}

export function formatHm(minutes: number): string {
    const m = Math.max(0, Math.round(minutes));
    return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}
