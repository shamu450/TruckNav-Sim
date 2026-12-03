/**
 * Has the driver used the next stop on the route (sleep, fuel, break, a
 * tapped stop)? Just passing near it (a toll booth beside it, the highway
 * going by) doesn't count. Used means, while within STOP_NEAR_METRES: the
 * tank went up (fuelled), the rest timer reset (slept), Rest Anywhere's
 * time to the next required stop went up (break or rest taken), or the
 * truck stood still there for STOP_PARKED_MS.
 */

export const STOP_NEAR_METRES = 250;
export const STOP_PARKED_MS = 90_000;
/** Litres the tank must gain to count as refuelled. */
const FUEL_GAIN_LITRES = 20;
/** Minutes the rest timer must jump up to count as slept. */
const REST_GAIN_MINUTES = 60;
/** Minutes Rest Anywhere's "next stop due" must jump up for a break. */
const DUE_GAIN_MINUTES = 30;

export interface StopVisit {
    key: string;
    fuel: number;
    rest: number;
    due: number | null;
    stillSince: number | null;
}

export interface StopVisitInput {
    /** Identifies the stop (its coordinates). */
    key: string;
    /** World metres from the truck to the stop. */
    metres: number;
    speedKph: number;
    fuel: number;
    restMinutes: number;
    /** Rest Anywhere: driving minutes until the next required stop. */
    dueMinutes: number | null;
    /** Game paused (menu, game map). */
    paused?: boolean;
    now: number;
}

/** One check (every couple of seconds). Returns the new visit and verdict. */
export function stepStopVisit(
    visit: StopVisit | null,
    i: StopVisitInput,
): { visit: StopVisit | null; used: boolean } {
    if (i.metres > STOP_NEAR_METRES) return { visit: null, used: false };

    const v: StopVisit =
        visit && visit.key === i.key
            ? { ...visit }
            : {
                  key: i.key,
                  fuel: i.fuel,
                  rest: i.restMinutes,
                  due: i.dueMinutes,
                  stillSince: null,
              };
    // Paused (Esc menu, game map) isn't parked: start the 90 s over after.
    if (i.paused) v.stillSince = null;
    else if (Math.abs(i.speedKph) < 2) v.stillSince ??= i.now;
    else v.stillSince = null;

    const used =
        i.fuel > v.fuel + FUEL_GAIN_LITRES ||
        i.restMinutes > v.rest + REST_GAIN_MINUTES ||
        (v.due !== null &&
            i.dueMinutes !== null &&
            i.dueMinutes > v.due + DUE_GAIN_MINUTES) ||
        (v.stillSince !== null && i.now - v.stillSince >= STOP_PARKED_MS);

    return { visit: used ? null : v, used };
}
