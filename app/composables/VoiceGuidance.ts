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
 * the first syllable while it wakes up. A short chime goes first, and the
 * speech starts this long after it, so the chime takes the hit instead.
 */
const SPEECH_LEAD_MS = 500;

let audioCtx: AudioContext | null = null;
let pendingSpeech: ReturnType<typeof setTimeout> | null = null;

function speechAvailable(): boolean {
    return (
        typeof window !== "undefined" &&
        "speechSynthesis" in window &&
        typeof SpeechSynthesisUtterance !== "undefined"
    );
}

/** Must be called from a user gesture (tap) so the browser allows audio. */
export function unlockAudio() {
    if (typeof window === "undefined") return;
    try {
        const Ctx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext })
                .webkitAudioContext;
        if (!Ctx) return;
        if (!audioCtx) audioCtx = new Ctx();
        if (audioCtx.state === "suspended") void audioCtx.resume();
    } catch {
        audioCtx = null;
    }
}

/** Two soft rising tones, ~0.3 s. Best effort: silently skipped if unavailable. */
function playChime() {
    const ctx = audioCtx;
    if (!ctx) return;
    try {
        if (ctx.state === "suspended") void ctx.resume();
        const start = ctx.currentTime + 0.02;
        [
            { freq: 660, at: 0 },
            { freq: 880, at: 0.14 },
        ].forEach(({ freq, at }) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "sine";
            osc.frequency.value = freq;
            const t0 = start + at;
            gain.gain.setValueAtTime(0, t0);
            gain.gain.linearRampToValueAtTime(0.07, t0 + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.16);
            osc.connect(gain).connect(ctx.destination);
            osc.start(t0);
            osc.stop(t0 + 0.18);
        });
    } catch {
        /* chime is optional */
    }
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
        synth.speak(utterance);
    }, SPEECH_LEAD_MS);
}

export function stopSpeaking() {
    if (pendingSpeech) clearTimeout(pendingSpeech);
    pendingSpeech = null;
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
        ],
        () => {
            if (!opts.isNavigating.value) {
                spoken.clear();
                return;
            }
            if (!enabled.value) return;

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
    // Say a short confirmation on the first touch so later directions play.
    if (typeof window !== "undefined") {
        const unlock = () => {
            window.removeEventListener("pointerdown", unlock);
            unlockAudio();
            if (settings.value.voiceGuidance) speak("Voice guidance ready");
        };
        window.addEventListener("pointerdown", unlock);
        onBeforeUnmount(() =>
            window.removeEventListener("pointerdown", unlock),
        );
    }

    return { enabled, debug };
};
