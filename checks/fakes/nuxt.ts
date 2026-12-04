// Nuxt auto-imports, for app code run outside Nuxt. Vue's own reactivity is
// real; the app composables are small fakes a check can set (see `fake`).
import { computed, reactive, ref, shallowRef, watch, nextTick } from "vue";

export { computed, reactive, ref, shallowRef, watch, nextTick };

export const fake = {
    settings: ref<Record<string, any>>({
        gelexSync: true,
        voiceGuidance: true,
        selectedGame: "ets2",
    }),
    restAnywhere: shallowRef<any>(null),
    driverHours: shallowRef<any>(null),
    gameMinutes: ref(0),
    hasActiveJob: ref(true),
    destinationCompany: ref("tradeaux"),
    destinationCompanyName: ref("Tradeaux"),
    destinationCity: ref("berlin"),
};

export function useSettings() {
    return {
        settings: fake.settings,
        activeSettings: fake.settings,
        updateGlobal: (k: string, v: unknown) => (fake.settings.value[k] = v),
    };
}

export function useGelexMods() {
    return {
        restAnywhere: fake.restAnywhere,
        driverHours: fake.driverHours,
    };
}

export function useEtsTelemetry() {
    return {
        gameMinutes: fake.gameMinutes,
        hasActiveJob: fake.hasActiveJob,
        destinationCompany: fake.destinationCompany,
        destinationCompanyName: fake.destinationCompanyName,
        destinationCity: fake.destinationCity,
    };
}
