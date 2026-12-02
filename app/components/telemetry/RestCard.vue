<script lang="ts" setup>
import {
    getPercentage,
    getRestPercentage,
    getStatusLevel,
} from "~/assets/utils/telemetry/helpers";
import { formatHm } from "~/assets/utils/mods/driverHours";

const { restStopMinutes } = useEtsTelemetry();
// With Gelex Rest Anywhere synced, show its break / daily-rest clock instead
// of the game's sleep timer (which the plugin overrides).
const { driverHours } = useGelexMods();

const { settings } = useSettings();
const { t } = useTranslations();

const props = defineProps<{
    variant?: "drive-view";
}>();

const restPercentage = computed(() => {
    const h = driverHours.value;
    if (h) return getPercentage(Math.max(0, h.dueInMinutes), h.afterBreakMinutes);
    return getRestPercentage(
        restStopMinutes.value,
        settings.value.selectedGame,
    );
});

const restStatusColor = computed(() =>
    getStatusLevel("rest", restPercentage.value),
);

const restLabel = computed(() => {
    const h = driverHours.value;
    if (h) {
        const what = h.kind === "daily" ? "Daily rest" : "Break";
        return h.dueInMinutes <= 0
            ? `${what} due now`
            : `${what} due · ${formatHm(h.drivenTodayMinutes)} driven today`;
    }
    return restPercentage.value <= 25 ? t("trip.needRest") : t("trip.rested");
});
</script>

<template>
    <div class="card" :class="variant">
        <div class="card-title-wrapper">
            <p class="card-title">{{ t("trip.rest") }}</p>
            <Icon name="lucide:bed" class="card-icon" />
        </div>

        <div :class="{ 'data-pill': variant === 'drive-view' }">
            <div
                class="data-value-wrapper"
                :class="{ 'data-title': variant === 'drive-view' }"
            >
                <Icon
                    v-if="variant === 'drive-view'"
                    name="lucide:bed"
                    class="icon"
                />

                <div v-if="driverHours" class="unit-group">
                    <p class="card-value-number">
                        {{ formatHm(driverHours.dueInMinutes) }}
                    </p>

                    <p class="card-value-unit">h</p>
                </div>

                <div v-else class="unit-group">
                    <p class="card-value-number">
                        {{ restPercentage }}
                    </p>

                    <p class="card-value-unit">%</p>
                </div>
            </div>
        </div>

        <ProgressBar
            :progress="restPercentage"
            :bar-height="4"
            :color="restStatusColor"
            class="full-width-bar"
        />

        <div class="value-status">
            <div
                class="dot"
                :style="{ backgroundColor: restStatusColor }"
            ></div>
            <span>{{ restLabel }}</span>
        </div>
    </div>
</template>

<style
    lang="scss"
    scoped
    src="~/assets/scss/scoped/telemetry/telemetryTripCards.scss"
></style>
