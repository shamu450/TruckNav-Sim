<script lang="ts" setup>
import { formatGameMinutes } from "~/assets/utils/telemetry/helpers";
import { formatHm } from "~/assets/utils/mods/driverHours";

// Receiver opening hours (Gelex Rest Anywhere delivery windows) and whether
// the truck is expected to arrive while open. Shown only with "Rest
// Anywhere sync (Gelex)" on and the plugin's job matching the game's job.
const { deliveryWindow } = useDeliveryWindow();

defineProps<{
    variant?: "drive-view";
}>();

const view = computed(() => {
    const w = deliveryWindow.value;
    if (!w) return null;
    const e = w.estimate;
    const c = w.check;
    return {
        hours: `${w.openText}–${w.closeText}`,
        company: w.company,
        arrival: e ? formatGameMinutes(e.arrival) : "",
        rest:
            e && e.restMinutes > 0
                ? `incl. ${formatHm(e.restMinutes)} ${e.includesDailyRest ? "rest" : "break"}`
                : "",
        open: c?.open ?? null,
        status: !c
            ? ""
            : c.open
              ? "Open when you arrive"
              : `${c.afterClose ? "Closed" : "Not open yet"} · opens ${formatGameMinutes(c.opensAt!)} (wait ${formatHm(c.waitMinutes)})`,
        lateForDeadline:
            e && w.deadline !== null && e.arrival > w.deadline
                ? `After the deadline (${formatGameMinutes(w.deadline)})`
                : "",
    };
});
</script>

<template>
    <div v-if="view" class="card delivery-window" :class="variant">
        <div class="dw-title">
            <Icon name="lucide:clock" class="dw-icon" />
            <span>Open {{ view.hours }}</span>
            <span class="muted">· {{ view.company }}</span>
        </div>
        <div v-if="view.arrival" class="dw-line">
            Arrive ~{{ view.arrival }}
            <span v-if="view.rest" class="muted">({{ view.rest }})</span>
        </div>
        <div
            v-if="view.status"
            class="dw-line dw-status"
            :class="{ ok: view.open === true, bad: view.open === false }"
        >
            {{ view.status }}
        </div>
        <div v-if="view.lateForDeadline" class="dw-line dw-status bad">
            {{ view.lateForDeadline }}
        </div>
    </div>
</template>

<style lang="scss" scoped>
.delivery-window {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    font-size: 1.4rem;
    font-variant-numeric: tabular-nums;
}

.dw-title {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4rem;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    font-size: 1.3rem;
}

.dw-icon {
    width: 1.6rem;
    height: 1.6rem;
    color: var(--theme-color);
    flex-shrink: 0;
}

.muted {
    opacity: 0.6;
}

.dw-status.ok {
    color: #4caf50;
}

.dw-status.bad {
    color: #f0a030;
}
</style>
