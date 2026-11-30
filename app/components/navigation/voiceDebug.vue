<script lang="ts" setup>
/**
 * Temporary on-screen readout for tuning voice guidance timing.
 * Shown when Settings > Navigation > Voice Debug Info is on.
 */
const props = defineProps<{
    debug: {
        next: string;
        kmToTurn: number;
        metresToTurn: number;
        secsToTurn: number;
        speedKph: number;
        updatesPerSec: number;
        log: {
            time: string;
            text: string;
            secs: number;
            km: number;
            metres: number;
            speed: number;
            delayMs?: number;
        }[];
    };
}>();

import { audioStatus } from "~/composables/VoiceGuidance";

const fmt = (n: number, digits = 1) =>
    isFinite(n) ? n.toFixed(digits) : "∞";
</script>

<template>
    <div class="voice-debug">
        <div>
            <b>Next:</b> {{ props.debug.next || "-" }}
        </div>
        <div>
            <b>{{ fmt(props.debug.secsToTurn) }} s</b> ·
            {{ fmt(props.debug.kmToTurn, 2) }} map km ·
            {{ fmt(props.debug.metresToTurn, 0) }} world m
        </div>
        <div>
            {{ props.debug.speedKph }} km/h ·
            {{ props.debug.updatesPerSec }} updates/s
        </div>
        <div>
            chime: {{ audioStatus.chime }} · keep-awake:
            {{ audioStatus.keepAwake }}
        </div>
        <div v-for="(entry, i) in props.debug.log" :key="i" class="log">
            {{ entry.time }} @ {{ fmt(entry.secs) }} s,
            {{ fmt(entry.km, 2) }} km, {{ fmt(entry.metres, 0) }} m,
            {{ entry.speed }} km/h,
            spoke after
            {{
                entry.delayMs === undefined
                    ? "?"
                    : (entry.delayMs / 1000).toFixed(1) + " s"
            }}: "{{ entry.text }}"
        </div>
    </div>
</template>

<style scoped>
.voice-debug {
    position: fixed;
    left: 8px;
    bottom: 8px;
    z-index: 9999;
    max-width: min(95vw, 520px);
    padding: 6px 8px;
    border-radius: 6px;
    background: rgba(0, 0, 0, 0.75);
    color: #fff;
    font: 12px/1.35 monospace;
    pointer-events: none;
}
.log {
    opacity: 0.85;
    border-top: 1px solid rgba(255, 255, 255, 0.15);
    margin-top: 2px;
    padding-top: 2px;
}
</style>
