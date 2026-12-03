<script lang="ts" setup>
/**
 * Settings added in this fork (not in upstream TruckNav): voice guidance,
 * spoken alerts, sleep / fuel stops, Gelex Rest Anywhere sync and map
 * auto-recenter. Kept on their own screen so it is clear where they come from.
 */
import {
    setKeepAwake,
    speak,
    stopSpeaking,
    unlockAudio,
} from "~/composables/VoiceGuidance";

const { settings, updateGlobal } = useSettings();
const { t } = useTranslations();

const hasVoiceGuidance = computed(() => settings.value.voiceGuidance === true);

function toggleVoiceGuidance() {
    const next = !hasVoiceGuidance.value;
    updateGlobal("voiceGuidance", next);
    // This tap also unlocks speech on mobile browsers.
    if (next) {
        unlockAudio(settings.value.keepHeadphonesAwake !== false);
        speak("Voice guidance on");
    } else {
        stopSpeaking();
        setKeepAwake(false);
    }
}

const hasVoiceDebug = computed(() => settings.value.voiceDebug === true);
const hasKeepAwake = computed(
    () => settings.value.keepHeadphonesAwake !== false,
);

function toggleKeepAwake() {
    const next = !hasKeepAwake.value;
    updateGlobal("keepHeadphonesAwake", next);
    setKeepAwake(next && hasVoiceGuidance.value);
}

const hasVoiceTolls = computed(() => settings.value.voiceTolls === true);
const hasVoiceBorders = computed(() => settings.value.voiceBorders === true);

function toggleVoiceTolls() {
    updateGlobal("voiceTolls", !hasVoiceTolls.value);
}

function toggleVoiceBorders() {
    updateGlobal("voiceBorders", !hasVoiceBorders.value);
}

function toggleVoiceDebug() {
    updateGlobal("voiceDebug", !hasVoiceDebug.value);
}

const hasAutoSleepStops = computed(() => settings.value.autoSleepStops === true);
const hasAutoFuelStops = computed(() => settings.value.autoFuelStops === true);

function toggleAutoSleepStops() {
    updateGlobal("autoSleepStops", !hasAutoSleepStops.value);
}

function toggleAutoFuelStops() {
    updateGlobal("autoFuelStops", !hasAutoFuelStops.value);
}

const hasSkipGarages = computed(
    () => settings.value.skipGarageStations !== false,
);

function toggleSkipGarages() {
    updateGlobal("skipGarageStations", !hasSkipGarages.value);
}

const hasGelexSync = computed(() => settings.value.gelexSync === true);
const { restAnywhere } = useGelexMods();

function toggleGelexSync() {
    updateGlobal("gelexSync", !hasGelexSync.value);
}
</script>

<template>
    <div>
        <div class="menu-list">
            <div class="category-wrapper">
                <p class="category-title small">
                    {{ t("settings.voice") }}
                </p>

                <div class="items-wrapper-stacked">
                    <div
                        class="option setting stacked"
                        @click="toggleVoiceGuidance"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:volume-2" class="icon" />
                            </div>

                            <p>{{ t("settings.voiceGuidance") }}</p>
                        </div>

                        <Switch :is-active="hasVoiceGuidance" />
                    </div>

                    <div class="small-separator"></div>

                    <div
                        class="option setting stacked"
                        @click="toggleKeepAwake"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:headphones" class="icon" />
                            </div>

                            <p>{{ t("settings.keepHeadphonesAwake") }}</p>
                        </div>

                        <Switch :is-active="hasKeepAwake" />
                    </div>

                    <div class="small-separator"></div>

                    <div
                        class="option setting stacked"
                        @click="toggleVoiceTolls"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:coins" class="icon" />
                            </div>

                            <p>{{ t("settings.voiceTolls") }}</p>
                        </div>

                        <Switch :is-active="hasVoiceTolls" />
                    </div>

                    <div class="small-separator"></div>

                    <div
                        class="option setting stacked"
                        @click="toggleVoiceBorders"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:flag" class="icon" />
                            </div>

                            <p>{{ t("settings.voiceBorders") }}</p>
                        </div>

                        <Switch :is-active="hasVoiceBorders" />
                    </div>

                    <div class="small-separator"></div>

                    <div
                        class="option setting stacked"
                        @click="toggleVoiceDebug"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:bug" class="icon" />
                            </div>

                            <p>{{ t("settings.voiceDebug") }}</p>
                        </div>

                        <Switch :is-active="hasVoiceDebug" />
                    </div>
                </div>
            </div>

            <div class="category-wrapper" v-if="hasVoiceGuidance">
                <p class="category-title small">
                    {{ t("settings.voiceTiming") }}
                </p>

                <div class="items-wrapper">
                    <div class="items-wrapper-stacked">
                        <div class="preview-increase">
                            <IncreaseOption
                                :option-title="t('settings.voiceWarnSeconds')"
                                setting-name="voiceWarnSeconds"
                                :max-value="45"
                                :min-value="8"
                                :amount="1"
                                unit="s"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:bell-ring"
                                            class="icon"
                                        />
                                    </div>
                                </template>
                            </IncreaseOption>
                        </div>
                    </div>

                    <div class="items-wrapper-stacked">
                        <div class="preview-increase">
                            <IncreaseOption
                                :option-title="t('settings.voiceNowSeconds')"
                                setting-name="voiceNowSeconds"
                                :max-value="15"
                                :min-value="2"
                                :amount="0.5"
                                unit="s"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:corner-up-right"
                                            class="icon"
                                        />
                                    </div>
                                </template>
                            </IncreaseOption>
                        </div>
                    </div>
                </div>
            </div>

            <div class="category-wrapper">
                <p class="category-title small">
                    {{ t("settings.stops") }}
                </p>

                <div class="items-wrapper-stacked">
                    <div
                        class="option setting stacked"
                        @click="toggleAutoSleepStops"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:bed" class="icon" />
                            </div>

                            <p>{{ t("settings.autoSleepStops") }}</p>
                        </div>

                        <Switch :is-active="hasAutoSleepStops" />
                    </div>

                    <div class="small-separator"></div>

                    <div
                        class="option setting stacked"
                        @click="toggleAutoFuelStops"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:fuel" class="icon" />
                            </div>

                            <p>{{ t("settings.autoFuelStops") }}</p>
                        </div>

                        <Switch :is-active="hasAutoFuelStops" />
                    </div>

                    <div class="small-separator"></div>

                    <div
                        class="option setting stacked"
                        @click="toggleSkipGarages"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:warehouse" class="icon" />
                            </div>

                            <p>{{ t("settings.skipGarageStations") }}</p>
                        </div>

                        <Switch :is-active="hasSkipGarages" />
                    </div>

                    <div class="small-separator"></div>

                    <div
                        class="option setting stacked"
                        @click="toggleGelexSync"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:timer" class="icon" />
                            </div>

                            <p>
                                {{ t("settings.gelexSync") }}
                                <span v-if="hasGelexSync" style="opacity: 0.6">
                                    ·
                                    {{
                                        restAnywhere
                                            ? t("settings.gelexFound")
                                            : t("settings.gelexNotFound")
                                    }}
                                </span>
                            </p>
                        </div>

                        <Switch :is-active="hasGelexSync" />
                    </div>
                </div>

                <div class="items-wrapper">
                    <div class="items-wrapper-stacked">
                        <div class="preview-increase">
                            <IncreaseOption
                                :option-title="t('settings.sleepBufferMinutes')"
                                setting-name="sleepBufferMinutes"
                                :max-value="240"
                                :min-value="15"
                                :amount="15"
                                unit="min"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:alarm-clock"
                                            class="icon"
                                        />
                                    </div>
                                </template>
                            </IncreaseOption>
                        </div>
                    </div>

                    <div
                        v-if="hasGelexSync"
                        class="items-wrapper-stacked"
                    >
                        <div class="preview-increase">
                            <IncreaseOption
                                :option-title="t('settings.breakBufferMinutes')"
                                setting-name="breakBufferMinutes"
                                :max-value="60"
                                :min-value="0"
                                :amount="5"
                                unit="min"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:coffee"
                                            class="icon"
                                        />
                                    </div>
                                </template>
                            </IncreaseOption>
                        </div>
                    </div>

                    <div class="items-wrapper-stacked">
                        <div class="preview-increase">
                            <IncreaseOption
                                :option-title="t('settings.fuelReservePercent')"
                                setting-name="fuelReservePercent"
                                :max-value="50"
                                :min-value="5"
                                :amount="5"
                                unit="%"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:gauge"
                                            class="icon"
                                        />
                                    </div>
                                </template>
                            </IncreaseOption>
                        </div>
                    </div>
                </div>
            </div>

            <div class="category-wrapper">
                <p class="category-title small">
                    {{ t("settings.mapFollowing") }}
                </p>

                <div class="items-wrapper">
                    <div class="items-wrapper-stacked">
                        <div class="preview-increase">
                            <IncreaseOption
                                :option-title="t('settings.autoRecenterSeconds')"
                                setting-name="autoRecenterSeconds"
                                :max-value="60"
                                :min-value="0"
                                :amount="5"
                                unit="s"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:locate-fixed"
                                            class="icon"
                                        />
                                    </div>
                                </template>
                            </IncreaseOption>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>
