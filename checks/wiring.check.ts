// How the map screen behaves: things that broke before because one code path
// was fixed and another was missed. These read the source, so a change that
// quietly undoes one of them fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8");
const mapVue = read("app/components/map/map.vue");
const route = read("app/composables/RouteController.ts");
const settings = read("app/composables/Settings.ts");

/** The body of `function name(...) { ... }` (brace-matched). */
function body(src: string, name: string): string {
    const i = src.search(new RegExp(`function ${name}\\s*\\(`));
    assert.ok(i >= 0, `function ${name} not found`);
    let depth = 0;
    for (let j = src.indexOf("{", src.indexOf(")", i)); j < src.length; j++) {
        if (src[j] === "{") depth++;
        else if (src[j] === "}" && --depth === 0) return src.slice(i, j + 1);
    }
    throw new Error(`function ${name} not closed`);
}

// ---- Tapping (turned itself back on several times) -------------------------

test("tapping is a saved setting, on by default", () => {
    assert.match(settings, /mapTapping:\s*boolean/);
    assert.match(settings, /mapTapping:\s*true/);
    assert.match(mapVue, /get:\s*\(\)\s*=>\s*settings\.value\.mapTapping\s*!==\s*false/);
    assert.match(mapVue, /set:\s*\(on: boolean\)\s*=>\s*updateGlobal\("mapTapping", on\)/);
});

test("nothing turns tapping on by itself (reload, job end, Add stop)", () => {
    // Only the tapping button may change it.
    const button = body(mapVue, "toggleEnableClicking");
    const outside = mapVue.replace(button, "");
    for (const [file, src] of [
        ["map.vue", outside],
        ["RouteController.ts", route],
    ] as const) {
        assert.doesNotMatch(src, /isClickingEnabled\.value\s*=[^=]/, file);
        assert.doesNotMatch(src, /mapTapping["']?\s*,\s*true/, file);
        assert.doesNotMatch(src, /mapTapping\s*=[^=]/, file);
    }
    assert.match(button, /isClickingEnabled\.value = !isClickingEnabled\.value;/);
    assert.doesNotMatch(body(mapVue, "endAddStopMode"), /isClickingEnabled/);
});

test("with tapping off, a map tap does nothing (except in Add stop)", () => {
    assert.match(
        mapVue,
        /if \(!isClickingEnabled\.value && !isAddingStopMode\.value\) return;/,
    );
});

test("with tapping off, tapping a stop marker doesn't delete it", () => {
    assert.match(route, /if \(settings\.value\.mapTapping === false\) return;/);
});

// ---- Stops coming off the route --------------------------------------------

test("a stop comes off only once used (not just by passing it)", () => {
    assert.match(mapVue, /stepStopVisit\(stopVisit,/);
    assert.match(mapVue, /if \(!step\.used\) return;/);
    assert.doesNotMatch(route, /checkStopReached/);
});

test("a delivered job's stop doesn't come back after the delivery", () => {
    // Only a free-drive route (saved with no job) is restored when no job runs.
    assert.match(mapVue, /!saved\?\.key &&\s*\n?\s*savedRoute &&/);
});

// ---- Destination and stops on the way --------------------------------------

test("a plain tap sets the destination; Add / job taps go before it", () => {
    // Map tap: best placement only for stops on the way (isInsertMode).
    assert.match(
        mapVue,
        /isInsertMode,\s*\n\s*false,[\s\S]{0,300}?isInsertMode,\s*\n\s*\);/,
    );
    // Best placement always keeps the last stop (destination / delivery) last.
    const click = body(route, "handleRouteClick");
    assert.match(click, /bestOrderWithStop\([\s\S]*?avgSpeed,\s*\n\s*true,\s*\n\s*\)/);
    const best = body(route, "bestOrderWithStop");
    assert.match(best, /const lastPos = keepLast \? stops\.length - 1 : stops\.length;/);
    // Existing stops keep their order: only the new one is spliced in.
    assert.match(best, /order\.splice\(pos, 0, stop\)/);
});

// ---- Garages and company yards ---------------------------------------------

test("fuel and sleep stops skip stations at garages (setting, on by default)", () => {
    assert.match(settings, /skipGarageStations:\s*true/);
    const planner = read("app/composables/StopPlanner.ts");
    const uses = planner.match(/settings\.value\.skipGarageStations !== false/g) ?? [];
    assert.ok(uses.length >= 2, "both stop searches must pass the setting");
});

test("directions stay quiet while in a company yard", () => {
    assert.match(mapVue, /isHeld:\s*isInCompanyYard/);
});
