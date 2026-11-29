import type { Ref } from "vue";
import type { DirectionStep } from "~/assets/utils/routing/directions";
import {
    nextAnnouncement,
    STAGE_NONE,
} from "~/assets/utils/routing/voicePrompts";

/**
 * Speaks turn-by-turn directions on the device showing the map
 * (phone / tablet browser), using the browser's built-in text-to-speech.
 */

function speechAvailable(): boolean {
    return (
        typeof window !== "undefined" &&
        "speechSynthesis" in window &&
        typeof SpeechSynthesisUtterance !== "undefined"
    );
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

export function speak(text: string) {
    if (!speechAvailable()) return;
    const synth = window.speechSynthesis;
    // Newer instructions replace older ones; never queue stale directions.
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = pickVoice();
    if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
    } else {
        utterance.lang = navigator.language || "en";
    }
    utterance.rate = 1;
    synth.speak(utterance);
}

export const useVoiceGuidance = (
    directions: Ref<DirectionStep[]>,
    distanceToNextTurn: Ref<number>,
    isNavigating: Ref<boolean>,
) => {
    const { settings, activeSettings } = useSettings();

    const enabled = computed(
        () =>
            settings.value.voiceGuidance === true &&
            activeSettings.value.hasTurnNavigation === true,
    );

    // Highest stage already spoken, per turn id. Turn ids are road node ids,
    // so they stay the same when the route is recalculated: no repeats.
    const spoken = new Map<number, number>();

    watch(
        [
            () => directions.value[1]?.id,
            distanceToNextTurn,
            isNavigating,
            enabled,
        ],
        () => {
            if (!isNavigating.value) {
                spoken.clear();
                return;
            }
            if (!enabled.value) return;

            const step = directions.value[1];
            // Steps without a known position on the route (e.g. the final
            // destination marker) have no reliable distance; stay quiet.
            if (!step || step.cumulativeKm === undefined) return;

            const already = spoken.get(step.id) ?? STAGE_NONE;
            const announcement = nextAnnouncement(
                step,
                directions.value[2],
                distanceToNextTurn.value,
                already,
                activeSettings.value.units,
            );
            if (!announcement) return;

            spoken.set(step.id, announcement.stage);
            speak(announcement.text);
        },
    );

    // Mobile browsers only allow speech after the user has touched the page.
    // Say a short confirmation on the first touch so later directions play.
    if (typeof window !== "undefined") {
        const unlock = () => {
            window.removeEventListener("pointerdown", unlock);
            if (settings.value.voiceGuidance) speak("Voice guidance ready");
        };
        window.addEventListener("pointerdown", unlock);
        onBeforeUnmount(() =>
            window.removeEventListener("pointerdown", unlock),
        );
    }

    return { enabled };
};
