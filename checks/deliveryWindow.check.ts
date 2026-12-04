// Opening-hours messages: one message per real change, never a burst.
// (Broke once: three or four arrival-time messages right after a rest,
// while the estimate swung back and forth.)
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { nextTick, shallowRef, ref } from "vue";
import { useDeliveryWindow } from "~/composables/DeliveryWindow";
import { spoken } from "./fakes/voice";
import { fake } from "./fakes/nuxt";

const OPEN_AT_ARRIVAL = 600; // 10:00 now, 1 h drive: 11:00, inside 08-18
const CLOSED_AT_ARRIVAL = 1140; // 19:00 now: arrives 20:00, after close

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });

const route = {
    // km, game hours, real hours for each of two route points: 1 h of driving.
    routeStatsCache: shallowRef<Float32Array | null>(
        new Float32Array([0, 0, 0, 80, 1, 0.05]),
    ),
    currentRoutePath: shallowRef<[number, number][] | null>([
        [0, 0],
        [1, 1],
    ]),
    currentRouteIndex: ref(0),
    isRouteActive: ref(true),
};

let jobNo = 0;
/** A fresh job (its own company), arriving while open. */
async function newJob() {
    jobNo++;
    fake.destinationCompany.value = `co${jobNo}`;
    fake.destinationCompanyName.value = `Company ${jobNo}`;
    fake.restAnywhere.value = {
        mode: "EU",
        job: {
            consigneeId: `co${jobNo}`,
            consignee: `Company ${jobNo}`,
            windowOpen: "08:00",
            windowClose: "18:00",
            deadline: null,
        },
    };
    fake.gameMinutes.value = OPEN_AT_ARRIVAL;
    await settle(60_000);
    // Let any gap from an earlier test run out.
    await settle(10 * 60_000);
    spoken.length = 0;
}

async function at(minutes: number) {
    fake.gameMinutes.value = minutes;
    await nextTick();
}
async function settle(ms: number) {
    await nextTick();
    // Tick in small steps so timers set by timers also fire.
    for (let t = 0; t < ms; t += 1000) {
        mock.timers.tick(1000);
        await nextTick();
    }
}

const { start } = useDeliveryWindow();
start(route);

test("arrival moves past closing and stays there: one warning", async () => {
    await newJob();
    await at(CLOSED_AT_ARRIVAL);
    await settle(60_000);
    assert.equal(spoken.length, 1, spoken.join(" / "));
    // Estimate keeps updating with the same answer: nothing more.
    for (let i = 0; i < 20; i++) {
        await at(CLOSED_AT_ARRIVAL + i);
        await settle(5_000);
    }
    assert.equal(spoken.length, 1, spoken.join(" / "));
});

test("estimate swings closed/open quickly (a rest): nothing said", async () => {
    await newJob();
    for (let i = 0; i < 6; i++) {
        await at(i % 2 ? OPEN_AT_ARRIVAL : CLOSED_AT_ARRIVAL);
        await settle(10_000);
    }
    await at(OPEN_AT_ARRIVAL);
    await settle(120_000);
    assert.deepEqual(spoken, []);
});

test("after a rest the answer flips back and forth for minutes: at most one message per 5 min", async () => {
    await newJob();
    await at(CLOSED_AT_ARRIVAL);
    await settle(60_000); // warning said
    for (let i = 0; i < 8; i++) {
        await at(i % 2 ? CLOSED_AT_ARRIVAL : OPEN_AT_ARRIVAL);
        await settle(50_000); // each holds just past the 45 s settle time
    }
    // 1 warning + at most one more in the ~7 minutes that followed.
    assert.ok(spoken.length <= 2, `${spoken.length}: ${spoken.join(" / ")}`);
});

test("late, then back on time for good: one warning and one all-clear", async () => {
    await newJob();
    await at(CLOSED_AT_ARRIVAL);
    await settle(60_000);
    await at(OPEN_AT_ARRIVAL);
    await settle(6 * 60_000);
    assert.equal(spoken.length, 2, spoken.join(" / "));
    assert.match(spoken[1]!, /open/);
});

test("on time from the start: nothing said", async () => {
    await newJob();
    await settle(120_000);
    assert.deepEqual(spoken, []);
});

test("voice guidance off: nothing said", async () => {
    await newJob();
    fake.settings.value.voiceGuidance = false;
    await at(CLOSED_AT_ARRIVAL);
    await settle(120_000);
    fake.settings.value.voiceGuidance = true;
    assert.deepEqual(spoken, []);
});
