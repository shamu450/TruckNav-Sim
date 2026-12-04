import type { DirectionStep } from "./directions";
import type { UnitSystem } from "~/composables/Settings";

/**
 * Pure helpers for spoken turn-by-turn guidance.
 * Kept free of browser APIs so the announcement logic can be tested on its own.
 *
 * Timing is in real seconds to the turn (world metres / truck speed), not in
 * map km: map km are scaled up to x19, so a fixed map distance can pass in
 * under a second at highway speed.
 */

const KM_PER_MILE = 1.609344;

/** Announcement stages for one turn. Higher = closer to the turn. */
export const STAGE_NONE = 0;
export const STAGE_WARN = 1;
export const STAGE_NOW = 2;

/**
 * Default real seconds before the turn for each announcement. Adjustable in
 * Settings > Navigation; "now" includes the chime lead, speech start-up and
 * Bluetooth delay, and the turn point can sit inside the junction.
 */
export const WARN_SECONDS = 20;
export const NOW_SECONDS = 7;
/**
 * Chain "then ..." when the following turn is this close (world metres).
 * Distance rather than time: the truck usually slows down between the two,
 * so the current speed overstates how soon the second turn arrives.
 */
export const THEN_METRES = 60;
/** Destination: say the arrival line at this distance even when slow. */
export const ARRIVAL_METRES = 80;
/** Skip the warning if "now" would follow within this many seconds. */
export const MIN_WARN_GAP_SECONDS = 4;
/** Below this speed (km/h) seconds-to-turn is meaningless; stay quiet. */
export const MIN_SPEED_KPH = 5;

/** "turn right", "take the 2nd exit at the roundabout", ... (lower case, no distance). */
export function actionPhrase(step: DirectionStep): string | null {
    switch (step.type) {
        case "left":
            return "turn left";
        case "right":
            return "turn right";
        case "sharp-left":
            return "turn sharp left";
        case "sharp-right":
            return "turn sharp right";
        case "slight-left":
            return "keep left";
        case "slight-right":
            return "keep right";
        case "exit-highway":
            return step.side
                ? `take the exit on the ${step.side}`
                : "take the exit";
        case "ferry":
            return "board the ferry";
        case "roundabout": {
            const n = step.exitCount ?? 0;
            if (n > 0) return `at the roundabout, take the ${ordinal(n)} exit`;
            return "enter the roundabout";
        }
        case "destination":
            return "you will reach your destination";
        default:
            return null; // "depart" / "straight": nothing worth saying
    }
}

export function ordinal(n: number): string {
    const words = ["first", "second", "third", "fourth", "fifth", "sixth"];
    return words[n - 1] ?? `${n}th`;
}

/**
 * Spoken distance from WORLD metres, which is what the in-game GPS shows for
 * the next maneuver (field test: game "150 m" while TruckNav's map km said
 * 3.5 km, i.e. map km = world x19 on open roads). E.g. "150 metres",
 * "1.5 kilometres", "a quarter mile".
 */
export function distancePhrase(metres: number, units: UnitSystem): string {
    if (units === "imperial") {
        const mi = metres / 1000 / KM_PER_MILE;
        if (mi >= 0.85) {
            const rounded = Math.round(mi * 2) / 2;
            return rounded === 1 ? "1 mile" : `${rounded} miles`;
        }
        if (mi >= 0.4) return "half a mile";
        if (mi >= 0.15) return "a quarter mile";
        const feet = Math.max(100, Math.round((mi * 5280) / 100) * 100);
        return `${feet} feet`;
    }

    if (metres >= 950) {
        const rounded = Math.round(metres / 500) / 2;
        return rounded === 1 ? "1 kilometre" : `${rounded} kilometres`;
    }
    const step = metres < 300 ? 50 : 100;
    const rounded = Math.max(50, Math.round(metres / step) * step);
    return `${rounded} metres`;
}

/** Text spoken when the turn is right ahead. */
export function nowPhrase(step: DirectionStep): string | null {
    if (step.type === "destination") return "Your destination is just ahead";
    const action = actionPhrase(step);
    if (!action) return null;
    return capitalise(action);
}

export interface VoiceInput {
    step: DirectionStep;
    following?: DirectionStep;
    /** Map km to the turn (debug readout only). */
    kmToTurn: number;
    /** World metres to the turn (timing and spoken distance) and to the turn after it. */
    metresToTurn: number;
    metresToFollowing: number;
    speedKph: number;
    /** Highest stage already spoken for this turn. */
    spokenStage: number;
    units: UnitSystem;
    /** Overrides for the default timings (seconds before the turn). */
    warnSeconds?: number;
    nowSeconds?: number;
}

export interface Announcement {
    stage: number;
    text: string;
    /** Set when the following turn was announced too ("then ..."). */
    alsoCoversFollowing?: boolean;
}

export function secondsFor(metres: number, speedKph: number): number {
    if (!isFinite(metres) || speedKph < MIN_SPEED_KPH) return Infinity;
    return metres / (speedKph / 3.6);
}

/** Decide whether to speak for the upcoming turn, and what. */
export function nextAnnouncement(input: VoiceInput): Announcement | null {
    const { step, spokenStage } = input;
    if (!isWorthSaying(step)) return null;
    const action = actionPhrase(step);
    if (!action) return null;

    const secs = secondsFor(input.metresToTurn, input.speedKph);
    const nowSecs = input.nowSeconds ?? NOW_SECONDS;
    const warnSecs = input.warnSeconds ?? WARN_SECONDS;
    // TruckNav ends the route ~37 m from the destination; when arriving
    // slowly, make sure the arrival line comes before that.
    const arrivingSlowly =
        step.type === "destination" && input.metresToTurn <= ARRIVAL_METRES;

    if (secs <= nowSecs || arrivingSlowly) {
        if (spokenStage >= STAGE_NOW) return null;
        let text = nowPhrase(step);
        if (!text) return null;
        const then = thenPhrase(input);
        if (then) text += `, ${then}`;
        return { stage: STAGE_NOW, text, alsoCoversFollowing: !!then };
    }

    // A warning only makes sense with a real gap before "now"; otherwise the
    // two lines land back to back and the warning adds nothing.
    if (secs <= warnSecs && secs > nowSecs + MIN_WARN_GAP_SECONDS) {
        if (spokenStage >= STAGE_WARN) return null;
        return {
            stage: STAGE_WARN,
            text: `In ${distancePhrase(input.metresToTurn, input.units)}, ${action}`,
        };
    }

    return null;
}

/**
 * Instructions where the road only bends (no branch, so no choice) are not
 * spoken. Roundabouts always are: the exit number matters either way.
 */
export function isWorthSaying(step: DirectionStep): boolean {
    if (step.type === "roundabout" || step.type === "destination") return true;
    return step.hasChoice !== false;
}

/** "then turn left" when the next turn comes very soon after this one. */
function thenPhrase(input: VoiceInput): string | null {
    const { step, following } = input;
    if (!following || step.type === "destination") return null;
    if (following.type === "destination") return null;
    const gap = input.metresToFollowing - input.metresToTurn;
    if (!isFinite(gap) || gap > THEN_METRES) return null;
    if (!isWorthSaying(following)) return null;
    const action = actionPhrase(following);
    return action ? `then ${action}` : null;
}

function capitalise(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1);
}
