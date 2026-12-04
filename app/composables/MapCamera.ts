import { ref, onUnmounted } from "vue";
import type { Ref } from "vue";
import type { Map } from "maplibre-gl";

export const useMapCamera = (map: Ref<Map | null>) => {
    const { settings } = useSettings();
    const isCameraLocked = ref(false);
    const isNavigating = ref(false);

    const isHeadingActive = ref(false);
    const isNorthActive = ref(false);

    let targetCoords: [number, number] | null = null;
    let targetHeading: number = 0;

    let lastFrameTime = 0;

    let currentTruckCoords: [number, number] | null = null;
    let currentTruckHeading: number = 0;

    let animationFrameId: number | null = null;
    let easeTimeout: ReturnType<typeof setTimeout> | null = null;

    let easingUntil = 0;
    let autoLockTimer: ReturnType<typeof setTimeout> | null = null;

    let markerEl: HTMLDivElement | null = null;

    const initMarker = (imgSrc: string, size: number) => {
        if (!map.value) return;
        if (!markerEl) {
            markerEl = document.createElement("div");
            markerEl.style.position = "absolute";
            markerEl.className = "truck-nav-marker";
            markerEl.style.top = "0";
            markerEl.style.left = "0";
            markerEl.style.borderRadius = "50%";

            markerEl.style.width = `${size}px`;
            markerEl.style.height = `${size}px`;

            markerEl.style.backgroundImage = `url("${imgSrc}")`;
            markerEl.style.backgroundSize = "contain";
            markerEl.style.backgroundRepeat = "no-repeat";
            markerEl.style.backgroundPosition = "center";
            markerEl.style.pointerEvents = "none";
            markerEl.style.zIndex = "10";
            markerEl.style.willChange = "transform";

            markerEl.style.display = "none";

            map.value.getContainer().appendChild(markerEl);
        }
    };

    const updateMarkerSize = (size: number) => {
        if (markerEl) {
            markerEl.style.width = `${size}px`;
            markerEl.style.height = `${size}px`;
        }
    };

    const updateMarkerImage = (imgSrc: string) => {
        if (markerEl) {
            markerEl.style.backgroundImage = `url("${imgSrc}")`;
        }
    };

    let cachedPadding = { top: 0, bottom: 0, left: 0, right: 0 };
    const updateCachedPadding = () => {
        if (!map.value) return;
        const container = map.value.getContainer();
        const height = container.clientHeight;
        const width = container.clientWidth;
        const isLandscape = width > height;
        const topRatio = isLandscape ? 0.3 : 0.4;

        cachedPadding = {
            top: Math.round(height * topRatio),
            bottom: 0,
            left: 0,
            right: 0,
        };
    };

    const getPadding = () => {
        if (!isNavigating.value) {
            return { top: 0, bottom: 0, left: 0, right: 0 };
        }
        return cachedPadding;
    };

    const updateMarkerTransform = () => {
        if (!markerEl || !currentTruckCoords || !map.value) return;

        const isTargetAtOrigin =
            targetCoords && targetCoords[0] === 0 && targetCoords[1] === 0;

        if (isTargetAtOrigin) {
            if (markerEl.style.display !== "none")
                markerEl.style.display = "none";
            return;
        }

        if (markerEl.style.display !== "block") {
            markerEl.style.display = "block";
        }

        const pos = map.value.project(currentTruckCoords);
        const pitch = map.value.getPitch();
        const bearing = map.value.getBearing();

        const screenRot = currentTruckHeading - bearing;
        const effectivePitch = pitch * 0.83;

        markerEl.style.transform = `translate(-50%, -50%) translate(${pos.x}px, ${pos.y}px) rotateX(${effectivePitch}deg) rotateZ(${screenRot}deg)`;
    };

    /** True while the user is pinch/scroll zooming: pause following. */
    let isUserZooming = false;
    /**
     * True while a finger / mouse button is down on the map. Following must
     * pause then: re-centring every frame (jumpTo) cancels MapLibre's drag
     * before it starts, so the map could not be moved at all (checked in
     * headless Chromium: with jumpTo per frame, no dragstart and no movement).
     */
    let isUserTouching = false;
    /**
     * Time of the last user zoom event. Following resumes 0.6 s after it even
     * if "zoomend" never arrives (an interrupted gesture must not leave the
     * map un-followed for good).
     */
    let lastUserZoomAt = 0;
    /** A user zoom happened in the current gesture and is not settled yet. */
    let userZoomPending = false;
    /** Whether the map was following the truck when the gesture began. */
    let gestureStartedLocked = false;
    /** A zoom that leaves the truck this far off its spot stops following. */
    const ZOOM_UNLOCK_DRIFT_PX = 80;

    let lastJumpLng = NaN;
    let lastJumpLat = NaN;
    let lastJumpBearing = NaN;
    let lastJumpNavigating = false;

    const renderLoop = () => {
        const now = performance.now();
        const dt = lastFrameTime ? (now - lastFrameTime) / 1000 : 0.016;
        lastFrameTime = now;

        if (isUserZooming && now - lastUserZoomAt > 600) isUserZooming = false;

        if (map.value && targetCoords && currentTruckCoords) {
            const dLng = targetCoords[0] - currentTruckCoords[0];
            const dLat = targetCoords[1] - currentTruckCoords[1];
            const dHeading = targetHeading - currentTruckHeading;

            const isClose =
                Math.abs(dLng) < 1e-7 &&
                Math.abs(dLat) < 1e-7 &&
                Math.abs(dHeading) < 0.05;

            if (dt > 0.25 || isClose) {
                currentTruckCoords[0] = targetCoords[0];
                currentTruckCoords[1] = targetCoords[1];
                currentTruckHeading = targetHeading;
            } else {
                const progress = 1 - Math.exp(-15 * Math.max(dt, 0.001));
                currentTruckCoords[0] += dLng * progress;
                currentTruckCoords[1] += dLat * progress;
                currentTruckHeading += dHeading * progress;
            }

            const isTargetAtOrigin =
                targetCoords[0] === 0 && targetCoords[1] === 0;
            const isCurrentlyEasing = now < easingUntil;

            if (
                isCameraLocked.value &&
                !isUserZooming &&
                !isUserTouching &&
                !isCurrentlyEasing &&
                !isTargetAtOrigin
            ) {
                const nextBearing = isHeadingActive.value
                    ? currentTruckHeading
                    : 0;
                const changed =
                    currentTruckCoords[0] !== lastJumpLng ||
                    currentTruckCoords[1] !== lastJumpLat ||
                    nextBearing !== lastJumpBearing ||
                    isNavigating.value !== lastJumpNavigating;

                if (changed) {
                    lastJumpLng = currentTruckCoords[0];
                    lastJumpLat = currentTruckCoords[1];
                    lastJumpBearing = nextBearing;
                    lastJumpNavigating = isNavigating.value;

                    map.value.jumpTo({
                        center: [currentTruckCoords[0], currentTruckCoords[1]],
                        bearing: nextBearing,
                        padding: getPadding(),
                    });
                }
            }
        }

        updateMarkerTransform();
        animationFrameId = requestAnimationFrame(renderLoop);
    };

    const startRenderLoop = () => {
        lastFrameTime = 0;

        if (!animationFrameId) {
            animationFrameId = requestAnimationFrame(renderLoop);
        }
    };

    const stopRenderLoop = () => {
        if (animationFrameId) {
            cancelAnimationFrame(animationFrameId);
            animationFrameId = null;
        }
    };

    const resetTruck = () => {
        targetCoords = null;
        lastFrameTime = 0;
        currentTruckCoords = null;
        lastJumpLng = NaN;
        if (markerEl) {
            markerEl.style.display = "none";
        }
    };

    const initCameraListeners = () => {
        if (!map.value) return;
        startRenderLoop();
        updateCachedPadding();

        map.value.on("resize", updateCachedPadding);

        map.value.on("move", updateMarkerTransform);

        const onUserInteractionStart = (e: any) => {
            if (!e.originalEvent) return;

            isCameraLocked.value = false;
            lastJumpLng = NaN;
            easingUntil = 0;

            if (autoLockTimer) {
                clearTimeout(autoLockTimer);
                autoLockTimer = null;
            }
        };

        /**
         * Screen pixels between where the truck is drawn and where following
         * would put it. A pinch zooms around the fingers, so pinching
         * anywhere but on the truck moves it off that spot.
         */
        const truckDriftPx = () => {
            if (!map.value || !currentTruckCoords) return 0;
            const p = map.value.project(currentTruckCoords);
            const pad = getPadding();
            const c = map.value.getContainer();
            const fx = (pad.left + c.clientWidth - pad.right) / 2;
            const fy = (pad.top + c.clientHeight - pad.bottom) / 2;
            return Math.hypot(p.x - fx, p.y - fy);
        };

        /**
         * After a user zoom (pinch or wheel): if it moved the view away from
         * the truck, the user is looking somewhere else, so stop following
         * (like a drag). Zooming around the truck itself keeps following.
         * Before this, following always resumed and the map snapped back as
         * soon as the fingers lifted.
         */
        const settleAfterZoom = () => {
            if (truckDriftPx() > ZOOM_UNLOCK_DRIFT_PX) {
                if (isCameraLocked.value) {
                    isCameraLocked.value = false;
                    easingUntil = 0;
                }
                onUserInteractionEnd();
            } else if (!isCameraLocked.value && gestureStartedLocked) {
                // Following was on and only an incidental pan (pinch tail)
                // turned it off: keep following.
                resumeCameraLock();
            }
            userZoomPending = false;
            gestureStartedLocked = false;
        };

        const onUserInteractionEnd = () => {
            if (autoLockTimer) clearTimeout(autoLockTimer);

            // Snap back to the truck only if the user asked for that
            // (Settings > Navigation > Auto-recenter after; 0 = never).
            const delaySec = settings.value.autoRecenterSeconds ?? 0;
            if (delaySec > 0 && (isHeadingActive.value || isNorthActive.value)) {
                autoLockTimer = setTimeout(() => {
                    autoLockTimer = null;
                    resumeCameraLock();
                }, delaySec * 1000);
            }
        };

        // Only panning the map away stops following the truck. Zooming (pinch
        // or wheel) just pauses following while the gesture runs, so zooming
        // out to see more road keeps the truck in view.
        map.value.on("dragstart", onUserInteractionStart);
        const onUserZoom = (e: any) => {
            if (!e.originalEvent) return;
            if (!userZoomPending && !isUserTouching)
                gestureStartedLocked = isCameraLocked.value; // wheel zoom
            isUserZooming = true;
            userZoomPending = true;
            lastUserZoomAt = performance.now();
        };
        map.value.on("zoomstart", onUserZoom);
        map.value.on("zoom", onUserZoom);
        map.value.on("zoomend", () => {
            isUserZooming = false;
            // Wheel zoom ends here; a pinch is settled when the fingers lift.
            if (userZoomPending && !isUserTouching) settleAfterZoom();
        });

        map.value.on("mouseup", onUserInteractionEnd);
        map.value.on("touchend", onUserInteractionEnd);
        // Only an incidental drag keeps following: a tiny one, or the tail of
        // a pinch (one finger lifts first, the rest becomes a drag). Any real
        // drag to look around stays where the user leaves the map.
        const onPress = (e: any) => {
            if (!e.originalEvent) return;
            if (!isUserTouching) gestureStartedLocked = isCameraLocked.value;
            isUserTouching = true;
        };
        const onRelease = (e: any) => {
            const touches = e.originalEvent?.touches;
            if (!touches || touches.length === 0) {
                isUserTouching = false;
                if (userZoomPending) settleAfterZoom();
            }
        };
        map.value.on("mousedown", onPress);
        map.value.on("touchstart", onPress);
        map.value.on("mouseup", onRelease);
        map.value.on("touchend", onRelease);
        map.value.on("touchcancel", onRelease);

        let dragStartCenter: { lng: number; lat: number } | null = null;
        map.value.on("dragstart", () => {
            dragStartCenter = map.value?.getCenter() ?? null;
        });
        map.value.on("dragend", () => {
            if (!map.value || !dragStartCenter) return onUserInteractionEnd();
            const a = map.value.project(dragStartCenter);
            const b = map.value.project(map.value.getCenter());
            const movedPx = Math.hypot(a.x - b.x, a.y - b.y);
            const afterZoom = performance.now() - lastUserZoomAt < 500;
            dragStartCenter = null;
            if (afterZoom || userZoomPending) settleAfterZoom();
            // A tap that wiggled a few pixels: keep following if it was
            // following. If the map had been moved away, leave it there
            // (it used to snap back to the truck on such taps).
            else if (movedPx < 30 && gestureStartedLocked) resumeCameraLock();
            else onUserInteractionEnd();
        });
    };

    const easeCameraTo = (options: any) => {
        if (!map.value) return;

        const duration = options.duration ?? 800;

        easingUntil = performance.now() + duration;
        lastJumpLng = NaN;

        map.value.easeTo({
            ...options,
            duration,
            essential: true,
            easing: (t: number) =>
                t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2,
        });
    };

    const toggleNorthFollow = () => {
        if (!map.value) return;
        const centerPos = currentTruckCoords || targetCoords;

        if (autoLockTimer) clearTimeout(autoLockTimer);

        if (!isNorthActive.value) {
            isNorthActive.value = true;
            isHeadingActive.value = false;
            isCameraLocked.value = true;

            easeCameraTo({
                center: centerPos,
                bearing: 0,
                pitch: map.value.getPitch(),
                zoom: map.value.getZoom(),
                padding: getPadding(),
            });
        } else if (!isCameraLocked.value) {
            // Map was moved away: bring it back to the truck.
            resumeCameraLock();
        } else {
            isNorthActive.value = false;
            isCameraLocked.value = false;
        }
    };

    const toggleHeadingFollow = () => {
        if (!map.value) return;
        const centerPos = currentTruckCoords || targetCoords;

        if (autoLockTimer) clearTimeout(autoLockTimer);

        if (!isHeadingActive.value) {
            isHeadingActive.value = true;
            isNorthActive.value = false;
            isCameraLocked.value = true;

            easeCameraTo({
                center: centerPos,
                bearing: currentTruckHeading,
                pitch: map.value.getPitch(),
                zoom: map.value.getZoom(),
                duration: 700,
                padding: getPadding(),
            });
        } else if (!isCameraLocked.value) {
            // Map was moved away: bring it back to the truck.
            resumeCameraLock();
        } else {
            isHeadingActive.value = false;
            isCameraLocked.value = false;
        }
    };

    const resumeCameraLock = (isFollowButtonEnabled?: boolean) => {
        if (!map.value || !currentTruckCoords) return;
        const centerPos = currentTruckCoords || targetCoords;
        if (!centerPos) return;

        if (!isHeadingActive.value && !isNorthActive.value) {
            isHeadingActive.value = true;
        }

        const currentPitch = map.value.getPitch();
        const currentZoom = map.value.getZoom();
        isCameraLocked.value = true;

        if (isHeadingActive.value) {
            easeCameraTo({
                center: centerPos,
                bearing: currentTruckHeading,
                pitch: currentPitch,
                zoom: currentZoom,
                duration: 700,
                padding: getPadding(),
            });
        } else if (isNorthActive.value) {
            easeCameraTo({
                center: centerPos,
                bearing: 0,
                pitch: currentPitch,
                zoom: currentZoom,
                duration: 700,
                padding: getPadding(),
            });
        }
    };

    const focusTruckInitial = (coords: [number, number], heading: number) => {
        if (!map.value) return;

        if (!currentTruckCoords) {
            currentTruckCoords = [...coords] as [number, number];
            currentTruckHeading = heading;
            targetCoords = [...coords] as [number, number];
            targetHeading = heading;
        }

        isHeadingActive.value = true;
        isNorthActive.value = false;
        isCameraLocked.value = true;

        easeCameraTo({
            center: coords,
            bearing: heading,
            zoom: 9,
            pitch: 30,
            duration: 1200,
            padding: getPadding(),
        });
    };

    const followTruck = (coords: [number, number], heading: number) => {
        if (!map.value) return;

        if (!currentTruckCoords) {
            currentTruckCoords = [...coords] as [number, number];
            currentTruckHeading = heading;
        }

        targetCoords = [...coords] as [number, number];

        let hDiff = (heading - currentTruckHeading) % 360;
        if (hDiff < -180) hDiff += 360;
        if (hDiff > 180) hDiff -= 360;

        targetHeading = currentTruckHeading + hDiff;
    };

    const lockCamera = () => {
        if (!map.value) return;
        isCameraLocked.value = true;
        lastJumpLng = NaN;
    };

    const startNavigationMode = (coords: [number, number], heading: number) => {
        if (!map.value) return;
        isNavigating.value = true;
        isCameraLocked.value = true;
        isHeadingActive.value = true;
        isNorthActive.value = false;

        targetCoords = [...coords] as [number, number];
        targetHeading = heading;

        easeCameraTo({
            center: coords,
            bearing: heading,
            zoom: 11,
            pitch: 50,
            padding: getPadding(),
        });
    };

    const stopNavigationMode = () => {
        if (!map.value || !currentTruckCoords) return;
        const centerPos = currentTruckCoords || targetCoords;
        if (!isNavigating.value) return;

        isNavigating.value = false;
        isNorthActive.value = true;
        isHeadingActive.value = false;
        isCameraLocked.value = true;

        easeCameraTo({
            center: centerPos,
            pitch: 0,
            bearing: 0,
            padding: { top: 0, bottom: 0, left: 0, right: 0 },
        });
    };

    onUnmounted(() => {
        stopRenderLoop();
        if (easeTimeout) clearTimeout(easeTimeout);
        if (autoLockTimer) clearTimeout(autoLockTimer);

        if (map.value) {
            map.value.off("resize", updateCachedPadding);
            map.value.off("move", updateMarkerTransform);
        }

        if (markerEl) {
            markerEl.remove();
            markerEl = null;
        }
    });

    return {
        isCameraLocked,
        isNavigating,
        isHeadingActive,
        isNorthActive,
        toggleHeadingFollow,
        toggleNorthFollow,
        initMarker,
        updateMarkerSize,
        updateMarkerImage,
        initCameraListeners,
        followTruck,
        stopNavigationMode,
        resumeCameraLock,
        lockCamera,
        startNavigationMode,
        resetTruck,
        focusTruckInitial,
    };
};
