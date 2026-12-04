// A stop comes off the route only once it has been used, never just for
// passing near it. (Broke once: a stop vanished driving past a toll booth.)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    stepStopVisit,
    STOP_NEAR_METRES,
    STOP_PARKED_MS,
    type StopVisit,
    type StopVisitInput,
} from "~/assets/utils/routing/stopVisit";

const T0 = 1_700_000_000_000;
const base: StopVisitInput = {
    key: "A",
    metres: 100,
    speedKph: 60,
    fuel: 300,
    restMinutes: 400,
    dueMinutes: 200,
    paused: false,
    now: T0,
};

/** Feeds checks every 2 s, like the map does; true if the stop was used. */
function drive(steps: Partial<StopVisitInput>[]): boolean {
    let visit: StopVisit | null = null;
    let now = T0;
    for (const s of steps) {
        now += 2000;
        const r = stepStopVisit(visit, { ...base, now, ...s });
        if (r.used) return true;
        visit = r.visit;
    }
    return false;
}
const repeat = (n: number, s: Partial<StopVisitInput>) => Array(n).fill(s);

test("driving past the stop at speed: kept", () => {
    assert.equal(drive(repeat(60, { speedKph: 80 })), false);
});

test("stopping at a toll booth next to the stop (30 s): kept", () => {
    assert.equal(
        drive([...repeat(15, { speedKph: 0 }), ...repeat(20, { speedKph: 50 })]),
        false,
    );
});

test("crawling in a queue beside the stop: kept", () => {
    assert.equal(drive(repeat(120, { speedKph: 5 })), false);
});

test("parked at the stop long enough: used", () => {
    const n = STOP_PARKED_MS / 2000 + 2;
    assert.equal(drive(repeat(n, { speedKph: 0 })), true);
});

test("parked, but the game was paused the whole time: kept", () => {
    assert.equal(drive(repeat(100, { speedKph: 0, paused: true })), false);
});

test("refuelled at the stop: used right away", () => {
    assert.equal(drive([{ speedKph: 0 }, { speedKph: 0, fuel: 500 }]), true);
});

test("a few litres of fuel jitter: kept", () => {
    assert.equal(drive([{ speedKph: 30 }, { speedKph: 30, fuel: 305 }]), false);
});

test("slept at the stop (rest timer reset): used", () => {
    assert.equal(drive([{ speedKph: 0 }, { speedKph: 0, restMinutes: 900 }]), true);
});

test("took a Rest Anywhere break (due time went up): used", () => {
    assert.equal(drive([{ speedKph: 0 }, { speedKph: 0, dueMinutes: 270 }]), true);
});

test("refuelling somewhere else (out of range): kept", () => {
    assert.equal(
        drive([
            { metres: STOP_NEAR_METRES + 500 },
            { metres: STOP_NEAR_METRES + 500, fuel: 600 },
        ]),
        false,
    );
});

test("parked, drove off, came back: the wait starts over", () => {
    const half = Math.floor(STOP_PARKED_MS / 2000 / 2);
    assert.equal(
        drive([
            ...repeat(half, { speedKph: 0 }),
            { metres: STOP_NEAR_METRES + 100 },
            ...repeat(half, { speedKph: 0 }),
        ]),
        false,
    );
});

test("next stop changed while parked: the wait starts over", () => {
    const half = Math.floor(STOP_PARKED_MS / 2000 / 2) + 2;
    assert.equal(
        drive([...repeat(half, { speedKph: 0 }), ...repeat(half, { speedKph: 0, key: "B" })]),
        false,
    );
});
