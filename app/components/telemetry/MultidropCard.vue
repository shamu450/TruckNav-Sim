<script lang="ts" setup>
import { formatGameMinutes } from "~/assets/utils/telemetry/helpers";
import { formatHm } from "~/assets/utils/mods/driverHours";

// Gelex Multidrop trip: every stop, which one is next, and its deadline.
// Shown only while "Rest Anywhere sync (Gelex)" is on and the current job
// matches a Multidrop trip.
const { multidrop, stopNames } = useGelexMods();
const { gameMinutes } = useEtsTelemetry();

const props = defineProps<{
    variant?: "drive-view";
}>();

const rows = computed(() => {
    const p = multidrop.value;
    if (!p) return [];
    return p.trip.stops.map((s, i) => {
        const names = stopNames(p, i);
        const left =
            s.deadline !== null && gameMinutes.value > 0
                ? s.deadline - gameMinutes.value
                : null;
        return {
            n: i + 1,
            ...names,
            state:
                i < p.currentIndex
                    ? "done"
                    : i === p.currentIndex
                      ? "current"
                      : "next",
            deadline: s.deadline !== null ? formatGameMinutes(s.deadline) : "",
            late: left !== null && left < 0,
            left: left !== null && left >= 0 ? formatHm(left) : "",
            restBefore: s.restBefore,
        };
    });
});
</script>

<template>
    <div v-if="multidrop" class="card multidrop" :class="variant">
        <div class="md-title">
            <Icon name="lucide:list-ordered" class="md-icon" />
            <span>
                Multidrop · stop {{ multidrop.currentIndex + 1 }} of
                {{ multidrop.total }}
            </span>
            <span v-if="multidrop.kmAfterCurrent > 0" class="muted">
                · {{ Math.round(multidrop.kmAfterCurrent) }} km after this
            </span>
        </div>

        <ol class="md-stops">
            <li
                v-for="r in rows"
                :key="r.n"
                class="md-stop"
                :class="r.state"
            >
                <span class="md-n">{{ r.state === "done" ? "✓" : r.n }}</span>
                <span class="md-place">
                    {{ r.company }}<span class="muted">, {{ r.city }}</span>
                </span>
                <span class="md-due" :class="{ late: r.late }">
                    <Icon
                        v-if="r.restBefore && r.state !== 'done'"
                        name="lucide:bed"
                        class="md-bed"
                    />
                    {{ r.deadline }}
                    <span v-if="r.left && r.state !== 'done'" class="muted">
                        ({{ r.left }})
                    </span>
                </span>
            </li>
        </ol>
    </div>
</template>

<style lang="scss" scoped>
.multidrop {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    font-size: 1.4rem;
    font-variant-numeric: tabular-nums;
}

.md-title {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 0.4rem;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    font-size: 1.3rem;
}

.md-icon,
.md-bed {
    width: 1.6rem;
    height: 1.6rem;
    color: var(--theme-color);
    flex-shrink: 0;
}

.md-stops {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.3rem;
}

.md-stop {
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    min-width: 0;

    &.done {
        opacity: 0.45;
    }

    &.current {
        font-weight: 700;
    }
}

.md-n {
    width: 1.6rem;
    flex-shrink: 0;
    text-align: center;
    color: var(--theme-color);
}

.md-place {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.md-due {
    display: flex;
    align-items: center;
    gap: 0.3rem;
    flex-shrink: 0;
    white-space: nowrap;

    &.late {
        color: #e5484d;
    }
}

.muted {
    opacity: 0.6;
    font-weight: 400;
}
</style>
