<script lang="ts" setup>
import { generateTruckIcon } from "~/assets/utils/map/markers";
import { anim } from "~/assets/utils/animations/anim";
import {
    setKeepAwake,
    speak,
    stopSpeaking,
    unlockAudio,
} from "~/composables/VoiceGuidance";
import type { RouteMode, RouteTimeMode } from "~/composables/Settings";

const {
    settings,
    activeSettings,
    updateGlobal,
    updateProfile,
    DEFAULT_SETTINGS,
} = useSettings();

const { t } = useTranslations();

const hasGuidedNavigation = computed(
    () => activeSettings.value.hasTurnNavigation === true,
);
const hasVoiceNavigation = computed(
    () => activeSettings.value.hasVoiceNavigation === true,
);
const hasDrawTurnNavigation = computed(
    () => activeSettings.value.drawTurnNavigation === true,
);

const routeTimeOptions = computed(() => [
    { label: t("settings.gameTime"), value: "game" as RouteTimeMode },
    { label: t("settings.realTime"), value: "real" as RouteTimeMode },
]);

const routeModeOptions = computed(() => [
    { label: "Best", value: "best" as RouteMode },
    { label: "Shortest", value: "shortest" as RouteMode },
    { label: "Scenic", value: "scenic" as RouteMode },
]);

const truckImgSrc = ref("");

const isDriveInfoOpened = ref(false);

const activeTab = inject<Ref<"drive" | "trip" | "settings">>("activeTab");
if (activeTab) {
    watch(activeTab, (newV) => {
        if (newV !== "settings") {
            isDriveInfoOpened.value = false;
        }
    });
}

function toggleGuidedNavigation() {
    updateProfile("hasTurnNavigation", !hasGuidedNavigation.value);
}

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

const hasGelexSync = computed(() => settings.value.gelexSync === true);
const { restAnywhere } = useGelexMods();

function toggleGelexSync() {
    updateGlobal("gelexSync", !hasGelexSync.value);
}

function toggleDrawTurnNavigation() {
    updateProfile("drawTurnNavigation", !hasDrawTurnNavigation.value);
}

function cycleRouteTimeMode() {
    const options = routeTimeOptions.value;
    const currentIndex = options.findIndex(
        (o) => o.value === settings.value.routeTimeMode,
    );

    const nextOption = options[(currentIndex + 1) % options.length]!;
    updateGlobal("routeTimeMode", nextOption.value);
}

function toggleDriveInfoPanel() {
    isDriveInfoOpened.value = !isDriveInfoOpened.value;
}

async function updatePreviewIcon() {
    const img = await generateTruckIcon(
        activeSettings.value.arrowColor,
        activeSettings.value.discColor,
        activeSettings.value.discEnabled,
    );
    truckImgSrc.value = img.src;
}

watch(
    [
        () => activeSettings.value.arrowColor,
        () => activeSettings.value.discColor,
        () => activeSettings.value.rimColor,
        () => activeSettings.value.outerRimEnabled,
        () => activeSettings.value.discEnabled,
    ],
    updatePreviewIcon,
    {
        immediate: true,
    },
);

function handlePanelEnter(el: Element, done: () => void, query: string) {
    anim.panelEnter(el, done);

    const list = el.querySelector(`.${query}`) as HTMLElement;
    if (list) {
        anim.staggerListX(list, 0.04);
    }
}
</script>

<template>
    <div>
        <div class="menu-list">
            <div class="category-wrapper">
                <p class="category-title small">
                    {{ t("settings.guidanceTime") }}
                </p>

                <div class="items-wrapper-stacked">
                    <div
                        class="option setting stacked"
                        @click="toggleGuidedNavigation"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:navigation-2" class="icon" />
                            </div>

                            <p>{{ t("settings.guidedNavigation") }}</p>
                        </div>

                        <Switch :is-active="hasGuidedNavigation" />
                    </div>

                    <div class="small-separator"></div>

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

                    <div class="small-separator"></div>

                    <div
                        class="option setting stacked"
                        @click="cycleRouteTimeMode"
                    >
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon name="lucide:clock-3" class="icon" />
                            </div>

                            <p>{{ t("settings.estimatedTime") }}</p>
                        </div>

                        <SegmentedControl
                            size="normal"
                            :options="routeTimeOptions"
                            :model-value="settings.routeTimeMode"
                            @update:model-value="
                                updateGlobal('routeTimeMode', $event)
                            "
                        />
                    </div>

                    <div class="small-separator"></div>

                    <div class="option setting stacked vertical">
                        <div class="option-title">
                            <div class="icon-wrapper">
                                <Icon
                                    name="lucide:route-arrow-right"
                                    class="icon"
                                />
                            </div>

                            <p>{{ t("settings.routeMode") }}</p>
                        </div>

                        <SegmentedControl
                            size="normal"
                            :options="routeModeOptions"
                            :model-value="activeSettings.routeMode"
                            @update:model-value="
                                updateProfile('routeMode', $event)
                            "
                        />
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
                    {{ t("settings.hudSizing") }}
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

                    <div class="items-wrapper-stacked">
                        <div class="preview-increase">
                            <IncreaseOption
                                option-title="App Sizing"
                                setting-name="uiScale"
                                :max-value="125"
                                :min-value="80"
                                :amount="1"
                                unit="%"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:copy-plus"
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
                                :option-title="t('settings.hudButtonSize')"
                                setting-name="hudBtnSize"
                                :max-value="40"
                                :min-value="20"
                                :amount="1"
                                unit="px"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:square-plus"
                                            class="icon"
                                        />
                                    </div>
                                </template>
                            </IncreaseOption>

                            <PreviewSetting :height="40">
                                <HudButton v-on:click="null">
                                    <Icon name="lucide:star" class="icon" />
                                </HudButton>
                            </PreviewSetting>
                        </div>
                    </div>

                    <div class="items-wrapper-stacked">
                        <div class="preview-increase">
                            <IncreaseOption
                                :option-title="t('settings.truckMarkerSize')"
                                setting-name="truckMarkerSize"
                                :max-value="70"
                                :min-value="25"
                                :amount="1"
                                unit="px"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:map-pin-plus"
                                            class="icon"
                                        />
                                    </div>
                                </template>
                            </IncreaseOption>

                            <PreviewSetting :height="40">
                                <div
                                    class="actual-truck-preview truck-nav-marker"
                                    :style="{
                                        width: settings.truckMarkerSize + 'px',
                                        height: settings.truckMarkerSize + 'px',
                                        backgroundImage: `url('${truckImgSrc}')`,
                                    }"
                                ></div>
                            </PreviewSetting>
                        </div>
                    </div>

                    <div class="items-wrapper-stacked">
                        <div class="preview-increase">
                            <IncreaseOption
                                :option-title="t('settings.compactTripSize')"
                                setting-name="compactTripFontSize"
                                :max-value="2.5"
                                :min-value="1.2"
                                :amount="0.1"
                                unit="x"
                            >
                                <template #icon>
                                    <div class="icon-wrapper">
                                        <Icon
                                            name="lucide:circle-plus"
                                            class="icon"
                                        />
                                    </div>
                                </template>
                            </IncreaseOption>

                            <PreviewSetting :height="70">
                                <CompactTrip
                                    class="compact-trip-progress preview"
                                    :route-distance-converted="999"
                                    distance-unit="mi"
                                    route-eta-hours="9"
                                    route-eta-minutes="59"
                                />
                            </PreviewSetting>
                        </div>
                    </div>

                    <div class="items-wrapper-stacked">
                        <div
                            class="option setting stacked"
                            @click="toggleDrawTurnNavigation"
                        >
                            <div class="option-title">
                                <div class="icon-wrapper">
                                    <Icon
                                        name="lucide:corner-up-right"
                                        class="icon"
                                    />
                                </div>

                                <p>{{ t("settings.turnArrows") }}</p>
                            </div>

                            <Switch :is-active="hasDrawTurnNavigation" />
                        </div>

                        <div
                            class="option setting"
                            @click.prevent="toggleDriveInfoPanel"
                        >
                            <div class="option-title">
                                <div class="icon-wrapper">
                                    <Icon name="lucide:info" class="icon" />
                                </div>

                                <p>{{ t("settings.drivingInfo") }}</p>
                            </div>

                            <div class="option-action">
                                <div class="owned-dlcs">
                                    <span class="setting-button-text">
                                        {{ settings.activeUiComponents.length }}
                                        /
                                        {{
                                            DEFAULT_SETTINGS.activeUiComponents
                                                .length
                                        }}
                                    </span>
                                </div>

                                <Icon
                                    name="lucide:chevron-right"
                                    class="chevron"
                                />
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <Transition
            mode="out-in"
            @enter="
                (el, done) =>
                    handlePanelEnter(el, done, 'manage-drive-info-wrapper')
            "
            @leave="anim.panelLeave"
        >
            <Teleport to=".ui-safe-container">
                <PopupPanel
                    v-if="isDriveInfoOpened"
                    @close="toggleDriveInfoPanel"
                >
                    <template #category-title>{{
                        t("settings.drivingHud")
                    }}</template>
                    <template #category-description>{{
                        t("settings.drivingHudDescription")
                    }}</template>

                    <ManageDriveInfoPanel />
                </PopupPanel>
            </Teleport>
        </Transition>
    </div>
</template>
