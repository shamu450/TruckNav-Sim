import type { Ref } from "vue";
import type { DirectionStep } from "~/assets/utils/routing/directions";
import {
    actionPhrase,
    nextAnnouncement,
    secondsFor,
    STAGE_NONE,
    STAGE_WARN,
} from "~/assets/utils/routing/voicePrompts";

/**
 * Speaks turn-by-turn directions on the device showing the map
 * (phone / tablet browser), using the browser's built-in text-to-speech.
 */

/**
 * Bluetooth headphones put the audio link to sleep between sounds and lose
 * the first syllable while it wakes up. Two defences:
 *  - a short chime goes first and speech starts SPEECH_LEAD_MS later, so the
 *    chime takes the hit instead of the first word;
 *  - optional "keep headphones awake": a looping, practically inaudible
 *    sound so the link never sleeps at all.
 * Both use plain <audio> elements (like a music player) rather than Web
 * Audio, which Firefox can leave suspended (silently skipping the chime).
 */
const SPEECH_LEAD_MS = 500;

let chimeEl: HTMLAudioElement | null = null;
let keepAwakeEl: HTMLAudioElement | null = null;
let pendingSpeech: ReturnType<typeof setTimeout> | null = null;
let currentUtterance: SpeechSynthesisUtterance | null = null;
/** Text of the notice being spoken, so a direction cutting in can requeue it. */
let currentNotice: string | null = null;
/** Informational lines waiting for the voice to be free. */
const noticeQueue: string[] = [];
/** When the current line was handed to the speech engine. */
let currentStartedAt = 0;
/** No spoken line takes this long; past it, a missing "finished" is lost. */
const STUCK_AFTER_MS = 15_000;
/** When each queued line was first queued; stale ones are dropped. */
const queuedAt = new Map<string, number>();
/** A toll warning or arrival time a minute late is wrong, not helpful. */
const NOTICE_MAX_AGE_MS = 60_000;

function nextFreshNotice(): string | undefined {
    const now = Date.now();
    let next: string | undefined;
    while ((next = noticeQueue.shift()) !== undefined) {
        const at = queuedAt.get(next) ?? now;
        queuedAt.delete(next);
        if (now - at <= NOTICE_MAX_AGE_MS) return next;
    }
    return undefined;
}

/** Last known audio state, shown in the voice debug readout. */
export const audioStatus = reactive({
    chime: "not played yet",
    keepAwake: "off",
});

function speechAvailable(): boolean {
    return (
        typeof window !== "undefined" &&
        "speechSynthesis" in window &&
        typeof SpeechSynthesisUtterance !== "undefined"
    );
}

/** 16-bit mono WAV as an object URL. */
function wavUrl(samples: Float32Array, rate: number): string {
    const buf = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buf);
    const str = (o: number, t: string) =>
        [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, "RIFF");
    v.setUint32(4, 36 + samples.length * 2, true);
    str(8, "WAVE");
    str(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, rate, true);
    v.setUint32(28, rate * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    str(36, "data");
    v.setUint32(40, samples.length * 2, true);
    samples.forEach((x, i) =>
        v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 0x7fff, true),
    );
    return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

function chimeSamples(rate: number): Float32Array {
    const out = new Float32Array(Math.round(rate * 0.32));
    [
        { freq: 660, at: 0 },
        { freq: 880, at: 0.14 },
    ].forEach(({ freq, at }) => {
        const start = Math.round(at * rate);
        const len = Math.round(0.16 * rate);
        for (let i = 0; i < len && start + i < out.length; i++) {
            const t = i / rate;
            const env = Math.min(1, t / 0.02) * Math.exp(-t * 25);
            out[start + i]! += 0.35 * env * Math.sin(2 * Math.PI * freq * t);
        }
    });
    return out;
}

/**
 * Keeps the Bluetooth link busy so the headphones never sleep. A very low
 * 30 Hz hum (~ -48 dB): the ear is far less sensitive that low, and small
 * speakers and headphones barely reproduce it. (White noise at -55 dB was
 * used before; it was heard as a hiss.) 2 s holds exactly 60 cycles, so the
 * loop has no click.
 */
const KEEP_AWAKE_HZ = 30;
function keepAwakeSamples(rate: number): Float32Array {
    const out = new Float32Array(rate * 2);
    for (let i = 0; i < out.length; i++)
        out[i] = 0.004 * Math.sin((2 * Math.PI * KEEP_AWAKE_HZ * i) / rate);
    return out;
}

function ensureElements() {
    if (typeof window === "undefined" || typeof Audio === "undefined") return;
    const rate = 22050;
    if (!chimeEl) {
        chimeEl = new Audio(wavUrl(chimeSamples(rate), rate));
        chimeEl.preload = "auto";
        chimeEl.volume = 0.5;
    }
    if (!keepAwakeEl) {
        keepAwakeEl = new Audio(wavUrl(keepAwakeSamples(rate), rate));
        keepAwakeEl.loop = true;
    }
}

/**
 * Must be called from a user gesture (tap) so the browser allows audio.
 * Also starts or stops the keep-awake sound.
 */
export function unlockAudio(keepAwake: boolean) {
    ensureElements();
    if (chimeEl) {
        // A muted play inside the tap marks the element as allowed.
        chimeEl.muted = true;
        chimeEl
            .play()
            .then(() => {
                chimeEl!.pause();
                chimeEl!.currentTime = 0;
                chimeEl!.muted = false;
            })
            .catch((e: Error) => {
                chimeEl!.muted = false;
                audioStatus.chime = `blocked (${e.name})`;
            });
    }
    setKeepAwake(keepAwake);
}

export function setKeepAwake(on: boolean) {
    ensureElements();
    if (!keepAwakeEl) return;
    if (on) {
        keepAwakeEl
            .play()
            .then(() => (audioStatus.keepAwake = "playing"))
            .catch((e: Error) => (audioStatus.keepAwake = `blocked (${e.name})`));
    } else {
        keepAwakeEl.pause();
        audioStatus.keepAwake = "off";
    }
}

/** Short two-tone chime. Best effort: speech still follows if blocked. */
function playChime() {
    ensureElements();
    if (!chimeEl) return;
    // Restart the keep-awake loop too if the browser paused it.
    if (keepAwakeEl && audioStatus.keepAwake === "playing" && keepAwakeEl.paused)
        void keepAwakeEl.play().catch(() => {});
    chimeEl.currentTime = 0;
    chimeEl
        .play()
        .then(() => (audioStatus.chime = `played ${new Date().toLocaleTimeString()}`))
        .catch((e: Error) => (audioStatus.chime = `blocked (${e.name})`));
}

function pickVoice(): SpeechSynthesisVoice | null {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;
    const preferred = (navigator.language || "en").toLowerCase();
    return (
        voices.find((v) => v.lang.toLowerCase() === preferred) ||
        voices.find((v) => v.lang.toLowerCase().startsWith("en") && v.default) ||
        voices.find((v) => v.lang.toLowerCase().startsWith("en")) ||
        null
    );
}

/**
 * @param onStarted called with the milliseconds between this call and the
 *   moment speech actually started (chime lead + timer + speech engine).
 */
export function speak(text: string, onStarted?: (delayMs: number) => void) {
    if (!speechAvailable()) return;
    const synth = window.speechSynthesis;
    const calledAt = performance.now();

    // A newer instruction replaces an older one that hasn't finished.
    if (pendingSpeech) clearTimeout(pendingSpeech);
    pendingSpeech = null;
    // A notice being cut off by a direction is said again afterwards.
    if (currentNotice && currentNotice !== text && !queuedAt.has(currentNotice)) {
        noticeQueue.unshift(currentNotice);
        queuedAt.set(currentNotice, Date.now());
    }
    currentNotice = null;
    // Forget the line being cut off first, so its end event (which some
    // browsers fire right away on cancel) doesn't start a queued notice.
    currentUtterance = null;
    if (synth.speaking || synth.pending) synth.cancel();

    playChime();
    pendingSpeech = setTimeout(() => {
        pendingSpeech = null;
        const utterance = new SpeechSynthesisUtterance(text);
        const voice = pickVoice();
        if (voice) {
            utterance.voice = voice;
            utterance.lang = voice.lang;
        } else {
            utterance.lang = navigator.language || "en";
        }
        if (onStarted)
            utterance.onstart = () => onStarted(performance.now() - calledAt);
        // When this line finishes (not when it is cut off by a newer one),
        // say the next queued notice.
        utterance.onend = () => {
            if (utterance !== currentUtterance || pendingSpeech) return;
            currentUtterance = null;
            currentNotice = null;
            const next = nextFreshNotice();
            if (next) startNotice(next);
        };
        currentUtterance = utterance;
        currentStartedAt = performance.now();
        synth.speak(utterance);
    }, SPEECH_LEAD_MS);
}

/**
 * Informational lines ("Sleep stop added"): never cut off what is being
 * said; wait in line instead. Directions still interrupt (speak()).
 */
export function speakNotice(text: string) {
    if (!speechAvailable()) return;
    const synth = window.speechSynthesis;
    // Some phone speech engines never report that a line finished; then
    // everything after it waited in the queue and came out in a burst at
    // the next direction. Nothing is actually playing: the voice is free.
    // Only trusted once the line has had far longer than any line needs, so
    // a browser misreporting "not speaking" can't cut a direction short.
    if (
        currentUtterance &&
        !pendingSpeech &&
        !synth.speaking &&
        !synth.pending &&
        performance.now() - currentStartedAt > STUCK_AFTER_MS
    ) {
        currentUtterance = null;
        currentNotice = null;
    }
    if (pendingSpeech || currentUtterance || synth.speaking || synth.pending) {
        if (!queuedAt.has(text)) {
            noticeQueue.push(text);
            queuedAt.set(text, Date.now());
        }
        return;
    }
    startNotice(text);
}

function startNotice(text: string) {
    speak(text);
    currentNotice = text;
}

export function stopSpeaking() {
    if (pendingSpeech) clearTimeout(pendingSpeech);
    pendingSpeech = null;
    noticeQueue.length = 0;
    queuedAt.clear();
    currentUtterance = null;
    currentNotice = null;
    if (speechAvailable()) window.speechSynthesis.cancel();
}

export const useVoiceGuidance = (opts: {
    directions: Ref<DirectionStep[]>;
    /** Map km to the next turn (what the screen shows). */
    kmToTurn: Ref<number>;
    /** World metres to the next turn and the one after it. */
    metresToTurn: Ref<number>;
    metresToFollowing: Ref<number>;
    /** Which turn metresToTurn was measured for (may lag a turn change). */
    measuredTurnId: Ref<number | null>;
    speedKph: Ref<number>;
    isNavigating: Ref<boolean>;
    /** True while directions should wait (truck inside a company yard). */
    isHeld?: Ref<boolean>;
}) => {
    const { settings, activeSettings } = useSettings();

    const enabled = computed(
        () =>
            settings.value.voiceGuidance === true &&
            activeSettings.value.hasTurnNavigation === true,
    );

    // Live numbers for the optional on-screen debug readout.
    const debug = reactive({
        next: "",
        kmToTurn: 0,
        metresToTurn: Infinity,
        secsToTurn: Infinity,
        speedKph: 0,
        updatesPerSec: 0,
        log: [] as {
            time: string;
            text: string;
            secs: number;
            km: number;
            metres: number;
            speed: number;
            delayMs?: number;
        }[],
    });
    const updateTimes: number[] = [];
    watch(opts.metresToTurn, () => {
        const now = Date.now();
        updateTimes.push(now);
        while (updateTimes.length && now - updateTimes[0]! > 5000)
            updateTimes.shift();
        debug.updatesPerSec = +(updateTimes.length / 5).toFixed(1);
    });

    // Highest stage already spoken, per turn id. Turn ids are road node ids,
    // so they stay the same when the route is recalculated: no repeats.
    const spoken = new Map<number, number>();

    watch(
        [
            () => opts.directions.value[1]?.id,
            opts.metresToTurn,
            opts.measuredTurnId,
            opts.speedKph,
            opts.isNavigating,
            enabled,
            () => opts.isHeld?.value,
        ],
        () => {
            if (!opts.isNavigating.value) {
                spoken.clear();
                return;
            }
            if (!enabled.value) return;
            // Parking up and loading inside a company yard: no directions
            // until the truck drives out.
            if (opts.isHeld?.value) {
                debug.next = "quiet: in a company yard";
                return;
            }

            const step = opts.directions.value[1];
            // Steps without a known position on the route (e.g. the final
            // destination marker) have no reliable distance; stay quiet.
            if (!step || step.cumulativeKm === undefined) return;
            // Distances still belong to the previous turn until the next
            // position update re-measures them; never mix the two.
            if (opts.measuredTurnId.value !== step.id) return;

            const following = opts.directions.value[2];
            debug.next =
                `${step.type}: ${actionPhrase(step) ?? "-"}` +
                (step.hasChoice === false ? " (road only bends: silent)" : "");
            debug.kmToTurn = opts.kmToTurn.value;
            debug.metresToTurn = opts.metresToTurn.value;
            debug.speedKph = opts.speedKph.value;
            debug.secsToTurn = secondsFor(
                opts.metresToTurn.value,
                opts.speedKph.value,
            );

            const announcement = nextAnnouncement({
                step,
                following,
                kmToTurn: opts.kmToTurn.value,
                metresToTurn: opts.metresToTurn.value,
                metresToFollowing: opts.metresToFollowing.value,
                speedKph: opts.speedKph.value,
                spokenStage: spoken.get(step.id) ?? STAGE_NONE,
                units: activeSettings.value.units,
                warnSeconds: settings.value.voiceWarnSeconds,
                nowSeconds: settings.value.voiceNowSeconds,
            });
            if (!announcement) return;

            spoken.set(step.id, announcement.stage);
            // "..., then turn left" already warned about the following turn.
            if (announcement.alsoCoversFollowing && following) {
                spoken.set(
                    following.id,
                    Math.max(spoken.get(following.id) ?? STAGE_NONE, STAGE_WARN),
                );
            }
            const entry = reactive({
                time: new Date().toLocaleTimeString(),
                text: announcement.text,
                secs: debug.secsToTurn,
                km: debug.kmToTurn,
                metres: debug.metresToTurn,
                speed: debug.speedKph,
                delayMs: undefined as number | undefined,
            });
            debug.log.unshift(entry);
            debug.log.splice(6);
            speak(announcement.text, (ms) => (entry.delayMs = ms));
        },
    );

    // Mobile browsers only allow audio after the user has touched the page.
    // Finger-down does not count as that touch (Firefox and Chrome refuse
    // play() with NotAllowedError); lifting the finger or a click does. Say
    // a short confirmation the first time, and keep trying on later taps
    // until the keep-awake sound is actually playing.
    if (typeof window !== "undefined") {
        const events = ["pointerup", "touchend", "click"] as const;
        let greeted = false;
        const detach = () => {
            for (const ev of events) window.removeEventListener(ev, unlock);
        };
        function unlock() {
            if (!settings.value.voiceGuidance) return;
            const wantAwake = settings.value.keepHeadphonesAwake !== false;
            if (!greeted) {
                greeted = true;
                unlockAudio(wantAwake);
                speak("Voice guidance ready");
            } else if (wantAwake && audioStatus.keepAwake !== "playing") {
                setKeepAwake(true);
            }
            if (audioStatus.keepAwake === "playing" || !wantAwake) detach();
        }
        for (const ev of events) window.addEventListener(ev, unlock);
        onBeforeUnmount(detach);
    }

    return { enabled, debug };
};
