import type { DirectionStep } from "./directions";
import type { UnitSystem } from "~/composables/Settings";

/**
 * Pure helpers for spoken turn-by-turn guidance.
 * Kept free of browser APIs so the announcement logic can be tested on its own.
 */

const KM_PER_MILE = 1.609344;

/** Announcement stages for one turn. Higher = closer to the turn. */
export const STAGE_NONE = 0;
export const STAGE_FAR = 1;
export const STAGE_NEAR = 2;
export const STAGE_NOW = 3;

export interface VoiceThresholds {
    farKm: number;
    nearKm: number;
    nowKm: number;
}

export function thresholdsFor(units: UnitSystem): VoiceThresholds {
    return units === "imperial"
        ? { farKm: KM_PER_MILE, nearKm: KM_PER_MILE / 4, nowKm: 0.1 }
        : { farKm: 1.0, nearKm: 0.3, nowKm: 0.1 };
}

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
            return "take the exit";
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

/** Spoken distance, e.g. "300 metres", "1 kilometre", "a quarter mile". */
export function distancePhrase(km: number, units: UnitSystem): string {
    if (units === "imperial") {
        const mi = km / KM_PER_MILE;
        if (mi >= 0.85) {
            const rounded = Math.round(mi * 2) / 2;
            return rounded === 1 ? "1 mile" : `${rounded} miles`;
        }
        if (mi >= 0.4) return "half a mile";
        if (mi >= 0.15) return "a quarter mile";
        const feet = Math.max(100, Math.round((mi * 5280) / 100) * 100);
        return `${feet} feet`;
    }

    if (km >= 0.95) {
        const rounded = Math.round(km * 2) / 2;
        return rounded === 1 ? "1 kilometre" : `${rounded} kilometres`;
    }
    const metres = Math.max(100, Math.round((km * 1000) / 100) * 100);
    return `${metres} metres`;
}

/** Text spoken when the turn is right ahead. */
export function nowPhrase(step: DirectionStep): string | null {
    if (step.type === "destination") return "You have reached your destination";
    const action = actionPhrase(step);
    if (!action) return null;
    return capitalise(action) + (step.type === "roundabout" ? "" : " now");
}

export interface Announcement {
    stage: number;
    text: string;
}

/**
 * Decide whether to speak for the upcoming turn.
 * @param step       the upcoming turn (directions[1])
 * @param following  the turn after it (directions[2]), for "then ..." chaining
 * @param distKm     distance to the upcoming turn
 * @param spokenStage highest stage already spoken for this turn
 */
export function nextAnnouncement(
    step: DirectionStep,
    following: DirectionStep | undefined,
    distKm: number,
    spokenStage: number,
    units: UnitSystem,
): Announcement | null {
    const action = actionPhrase(step);
    if (!action) return null;

    const th = thresholdsFor(units);

    if (distKm <= th.nowKm) {
        if (spokenStage >= STAGE_NOW) return null;
        let text = nowPhrase(step);
        if (!text) return null;
        const then = thenPhrase(step, following);
        if (then) text += `, ${then}`;
        return { stage: STAGE_NOW, text };
    }

    if (distKm <= th.nearKm) {
        if (spokenStage >= STAGE_NEAR) return null;
        return {
            stage: STAGE_NEAR,
            text: `In ${distancePhrase(distKm, units)}, ${action}`,
        };
    }

    if (distKm <= th.farKm) {
        if (spokenStage >= STAGE_FAR) return null;
        return {
            stage: STAGE_FAR,
            text: `In ${distancePhrase(distKm, units)}, ${action}`,
        };
    }

    return null;
}

/** "then turn left" when the next turn comes very soon after this one. */
function thenPhrase(
    step: DirectionStep,
    following: DirectionStep | undefined,
): string | null {
    if (!following || step.type === "destination") return null;
    if (step.cumulativeKm === undefined || following.cumulativeKm === undefined)
        return null;
    const gap = following.cumulativeKm - step.cumulativeKm;
    if (gap > 0.25) return null;
    const action = actionPhrase(following);
    if (!action || following.type === "destination") return null;
    return `then ${action}`;
}

function capitalise(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1);
}
