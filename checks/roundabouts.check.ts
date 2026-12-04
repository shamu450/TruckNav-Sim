// Roundabout exit numbers count every arm, including ones a truck can't
// use. (Broke once: "take the first exit" when the first usable exit was
// the third.) Runs on the downloaded ETS2 road network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { countMissingRoundaboutArms } from "~/assets/utils/routing/routeExecution";
import type { RoadEdge } from "~/types";

const graphPath = join(
    process.env.APPDATA ?? "",
    "TruckNav/maps/ets2/roadnetwork/graph.bin",
);
const skip = existsSync(graphPath) ? false : "ETS2 map data not downloaded";

/** Same reading as the route worker (INIT_GRAPH). */
function loadAdjacency(): Map<number, RoadEdge[]> {
    const buf = readFileSync(graphPath);
    const g = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    const isV2 = g[0] === -2;
    const stride = isV2 ? g[2]! : 12;
    const adjacency = new Map<number, RoadEdge[]>();
    for (let i = isV2 ? 4 : 0; i < g.length; i += stride) {
        const u = g[i]!;
        if (!adjacency.has(u)) adjacency.set(u, []);
        adjacency.get(u)!.push({
            to: g[i + 1]!,
            weight: g[i + 2]!,
            hIn: g[i + 3]!,
            hOut: g[i + 4]!,
            isFerry: g[i + 5] === 1,
            requiredDlc: g[i + 6],
            vPrefabId: g[i + 7],
            startIndex: g[i + 8]!,
            pointCount: g[i + 9]!,
            maneuverType: g[i + 10]!,
            exitNumber: g[i + 11]!,
            roadTier: isV2 ? g[i + 12] ?? 0 : 0,
        } as RoadEdge);
    }
    return adjacency;
}

/** prefab -> entry node -> roundabout edges leaving it. */
function roundabouts(adj: Map<number, RoadEdge[]>) {
    const byPrefab = new Map<number, Map<number, RoadEdge[]>>();
    for (const [u, edges] of adj)
        for (const e of edges) {
            if (e.maneuverType !== 3 || !(e.exitNumber > 0)) continue;
            const pf = e.vPrefabId ?? 0;
            if (!byPrefab.has(pf)) byPrefab.set(pf, new Map());
            const m = byPrefab.get(pf)!;
            if (!m.has(u)) m.set(u, []);
            m.get(u)!.push(e);
        }
    return byPrefab;
}

test("roundabouts with arms a truck can't use get full exit counts", { skip }, () => {
    const adj = loadAdjacency();
    const before = new Map<RoadEdge, number>();
    for (const edges of adj.values())
        for (const e of edges) if (e.maneuverType === 3) before.set(e, e.exitNumber);

    countMissingRoundaboutArms(adj);

    let changedRoundabouts = 0;
    for (const entries of roundabouts(adj).values()) {
        const all = [...entries.values()].flat();
        if (!all.some((e) => before.get(e) !== e.exitNumber)) continue;
        changedRoundabouts++;
        for (const [u, list] of entries) {
            const nums = list.map((e) => e.exitNumber);
            // Never two exits with the same number from one entry.
            assert.equal(new Set(nums).size, nums.length, `prefab entry ${u}: ${nums}`);
            // Going all the way round (U-turn) is the last exit.
            const loop = list.find((e) => e.to === u)!;
            assert.equal(loop.exitNumber, Math.max(...nums));
            // Farther round the ring means a higher number.
            const byDistance = [...list].sort((a, b) => a.weight - b.weight);
            for (let i = 1; i < byDistance.length; i++)
                assert.ok(byDistance[i]!.exitNumber > byDistance[i - 1]!.exitNumber);
            // The numbers only ever go up (an arm was missing), never down.
            for (const e of list) assert.ok(e.exitNumber >= before.get(e)!);
        }
    }
    // ETS2 had 186 when this was written; map updates may move it a bit.
    assert.ok(changedRoundabouts > 100, `only ${changedRoundabouts} corrected`);
});

test("the route worker applies the roundabout fix when loading the map", () => {
    const src = readFileSync("app/workers/route.worker.ts", "utf8");
    assert.match(src, /countMissingRoundaboutArms\(adjacency\)/);
});
