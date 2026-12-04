// Spoken notices (tolls, stops added, arrival time) wait their turn, are
// said once, and never pile up. (Broke once: a phone that never reported
// "finished speaking" held every later notice back; no toll warning.)
import { test, mock } from "node:test";
import assert from "node:assert/strict";

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_700_000_000_000 });

class FakeUtterance {
    onend: (() => void) | null = null;
    onstart: (() => void) | null = null;
    voice: unknown = null;
    lang = "";
    constructor(public text: string) {}
}
const said: string[] = [];
let current: FakeUtterance | null = null;
const synth = {
    speaking: false,
    pending: false,
    speak(u: FakeUtterance) {
        said.push(u.text);
        current = u;
        this.speaking = true;
    },
    cancel() {
        this.speaking = false;
        current = null;
    },
    getVoices: () => [],
};
class FakeAudio {
    paused = true;
    currentTime = 0;
    volume = 1;
    muted = false;
    loop = false;
    preload = "";
    play() {
        this.paused = false;
        return Promise.resolve();
    }
    pause() {
        this.paused = true;
    }
}
Object.assign(globalThis, {
    window: globalThis,
    speechSynthesis: synth,
    SpeechSynthesisUtterance: FakeUtterance,
    Audio: FakeAudio,
});
// performance.now follows the fake clock.
Object.defineProperty(globalThis, "performance", {
    value: { now: () => Date.now() },
    configurable: true,
});

const voice = await import("~/composables/VoiceGuidance");

/** The current line finishes (the engine reports it). */
function finish() {
    const u = current;
    synth.speaking = false;
    current = null;
    u?.onend?.();
}
function wait(ms: number) {
    mock.timers.tick(ms);
}
function reset() {
    voice.stopSpeaking();
    synth.speaking = false;
    said.length = 0;
    wait(1000);
}

test("a notice during another line waits, then is said once", () => {
    reset();
    voice.speakNotice("Toll ahead");
    wait(600);
    voice.speakNotice("Sleep stop added");
    voice.speakNotice("Sleep stop added");
    assert.deepEqual(said, ["Toll ahead"]);
    finish();
    wait(600);
    finish();
    wait(600);
    assert.deepEqual(said, ["Toll ahead", "Sleep stop added"]);
});

test("a notice older than a minute is dropped, not said late", () => {
    reset();
    voice.speakNotice("First");
    wait(600);
    voice.speakNotice("Old toll warning");
    wait(70_000);
    finish();
    wait(600);
    assert.deepEqual(said, ["First"]);
});

test("engine never reports 'finished': later notices still get said", () => {
    reset();
    voice.speakNotice("Stuck line");
    wait(600);
    // The engine goes quiet without an end event.
    synth.speaking = false;
    wait(20_000);
    voice.speakNotice("Toll ahead");
    wait(600);
    assert.deepEqual(said, ["Stuck line", "Toll ahead"]);
});

test("a short pause in the engine doesn't cut a line short", () => {
    reset();
    voice.speakNotice("Long line");
    wait(600);
    synth.speaking = false; // misreported for a moment
    wait(2_000);
    voice.speakNotice("Next");
    wait(600);
    assert.deepEqual(said, ["Long line"]);
});

test("a direction interrupts a notice; the notice is said again after", () => {
    reset();
    voice.speakNotice("Arrival 14:20");
    wait(600);
    voice.speak("In 300 metres, turn left");
    wait(600);
    assert.deepEqual(said, ["Arrival 14:20", "In 300 metres, turn left"]);
    finish();
    wait(600);
    assert.equal(said.at(-1), "Arrival 14:20");
});

test("the same notice asked for three times while busy: said once", () => {
    reset();
    voice.speakNotice("Busy");
    wait(600);
    for (let i = 0; i < 3; i++) voice.speakNotice("You will arrive at 14:20");
    finish();
    wait(600);
    finish();
    wait(600);
    finish();
    wait(600);
    assert.equal(said.filter((s) => s.includes("14:20")).length, 1);
});
