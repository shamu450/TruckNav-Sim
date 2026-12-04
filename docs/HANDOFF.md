# Handoff: voice guidance, sleep/fuel/service stops, map fixes

Written 2026-12-02 at the end of a cloud Claude Code session, for a new
(local) session to continue. Read this first, then `git log 3d8f05c..HEAD`.

## Where things are

- Repo: `shamu450/TruckNav-Sim-w-Voice` (a fork of `Rares-Muntean/TruckNav-Sim`).
- Branch: `claude/truck-sim-tablet-gps-a5w9bf`. Draft PR #1 into the fork's `master`.
- Base: upstream commit `3d8f05c`. All work is in 27 commits on top.
- Last tested build: **#15 from `c781e11`**. Reported "seems ok" in a short test.
- Owner's setup: ETS2 on Windows, TruckNav desktop app on the PC, map opened
  in **Firefox on an Android phone** over Wi-Fi, bone-conduction Bluetooth headphones.

### Building

GitHub Actions → "Build Dev (Manual - Windows & Android)" → Run workflow →
choose the branch. Leave "Also build the Android app" unticked (it is not
used). Download the `TruckNav-Windows-Dev` artifact, install it over the
previous build, reload the page on the phone, toggle Voice Guidance off and
on once (that tap unlocks audio in Firefox).

Locally: `npm install`, then `npx nuxi generate` (build) and
`npx tsc --noEmit -p .` (type check). Both pass at `c781e11`.

One Windows build failed once because electron-builder could not download
NSIS from GitHub (status 618); a re-run passed. Not a code problem.

## Features added (and where)

### Voice guidance (browser text-to-speech on the phone)
- `app/composables/VoiceGuidance.ts`: chime, speech, notice queue, watcher, debug data.
- `app/assets/utils/routing/voicePrompts.ts`: what to say and when (pure functions).
- `app/assets/utils/routing/turnProgress.ts`: interpolated distance to the next turns.
- `app/components/navigation/voiceDebug.vue`: on-screen debug readout.
- Settings → Navigation: Voice Guidance, Keep Headphones Awake, Voice Debug Info,
  Voice Timing (early warning default 20 s, "turn" line default 7 s before the turn).
- Timing is in real seconds = world metres ÷ speed. Spoken distances are world metres.
- Lines: "In 500 metres, take the exit on the right" then "Take the exit on the right".
  No "now" (owner asked). Destination: "In 200 metres, you will reach your destination",
  then "Your destination is just ahead" (or at 80 m when arriving slowly).
- Chime (generated WAV, `<audio>`) plays 0.5 s before speech to wake Bluetooth headphones.
  Keep Headphones Awake loops a quiet 30 Hz hum (~-48 dB; was -55 dB white noise, heard as a hiss)
  so the link never sleeps.
- Notices ("Fuel stop added") queue; turn instructions interrupt and the cut notice repeats after.

### Route instruction fixes (in the route worker)
- `app/assets/utils/routing/routeExecution.ts`:
  - `sequenceHasChoice`: instruction is silent if the road does not branch at that node or
    the two before it (map data has "exit"/"turn" labels on plain bends).
  - "exit" where the route takes the leftmost branch → "keep left";
    rightmost → `sequenceExitSide` = right ("take the exit on the right").
    Uses bearings from the split to where each branch ends (node coords).
  - `pinnedWaypoints` in the multi-route payload: stops added by the app are never dropped
    by TruckNav's illegal-U-turn rule.
- `app/assets/utils/routing/directions.ts`: `hasChoice`, `side`, and the destination step now
  has `cumulativeKm` (so its distance is tracked).

### Sleep / fuel / service stops
- `app/composables/StopPlanner.ts`, `app/assets/utils/routing/stopPlanner.ts`,
  `app/assets/utils/routing/stopSnapping.ts`, `app/assets/utils/map/facilityPois.ts`.
- Map buttons (bed, fuel, wrench) whenever the game is connected:
  - route active → add a stop on the route (sleep: latest parking before the sleep timer
    minus buffer; fuel: before fuel drops to the reserve; service: first one ahead);
  - no route (free roam) → route to the nearest one and start navigation.
- Settings → Navigation → Sleep & Fuel Stops: auto-add on new jobs, sleep buffer (60 min),
  fuel reserve (25 %).
- Facilities come from the map archive's `spritelocations` layer (zoom 8):
  `parking_ico` 9,875, `gas_ico` 5,165, `service_ico` 332 points (ETS2 map release).
- A stop is moved onto a drivable road point (main strongly connected road network, same
  direction as the route); candidates are tried best first; one that adds > 1.5 km of
  driving (far side of a motorway) is removed and the next tried; fallback = smallest detour.
- Stops are confirmed on the waypoint list after insertion (TruckNav ignores route requests
  while it is already calculating, and drops unreachable waypoints).
- Pinned stop keys are saved with the job (`lastJob.pinnedStops`).

### Map
- `app/composables/MapCamera.ts`:
  - Setting "Auto-recenter after (0 = never)", default 0: the map stays where it is moved.
  - Pressing the active follow button while moved away re-centres.
  - Following pauses while a finger/mouse is down (per-frame `jumpTo` otherwise cancels
    MapLibre's drag; that bug made the map impossible to drag in builds 12-14).
  - A drag re-follows only if tiny (< 30 px) or within 0.5 s of a zoom (pinch tail).
  - Truck marker is updated from the render loop when not following.

### Build workflow
- `.github/workflows/build-dev-win-android.yaml`: Android job optional (`build_android` input, default off).

### Rest Anywhere sync (Gelex), added in a local session on 2026-12-01
- Opt-in: Settings → Navigation → Sleep & Fuel Stops → "Rest Anywhere sync (Gelex)". Off by default.
  When it is off, or the plugin is not installed, nothing changes.
- `electron/src/gelexMods.ts`: finds `anywhere.dll` in the game's `bin/win_x64/plugins` (Steam
  libraries) and reads, read-only, `profiles/<hex profile name>/driver.ini` (`continuous_minutes`,
  `daily_minutes`, `break_first_part`, `cargo_securing`, `cargo_check_due`; rewritten by the plugin
  on events) and the tail of `rest_anywhere.log` (`driver clock: … mode=EU|US us_*` and
  `job: destination '…', … window 05:00-22:00`). Served at `GET /api/mods?game=ets2|ats` on the
  desktop app's web server (port 8628+); returns `{ restAnywhere: null }` when absent.
- `app/composables/GelexMods.ts`: polls that every 5 s while the setting is on, counts driving
  minutes between plugin writes (game-clock steps ≤ 5 min while moving; bigger jumps are rests),
  and speaks "Break due in 30 / 15 minutes", "Break due now", "Daily rest due …",
  "Cargo securing at N percent", "Check cargo at next stop" (owner's wording).
- `app/assets/utils/mods/driverHours.ts`: the plugin's rules (EU 4h30 → 45 min (split 15 + 30),
  9 h/day → 11 h rest; US 8 h → 30 min, 11 h within 14 h → 10 h rest) and `plannedStops`.
- With sync on and data found: the bed button / auto sleep stops place the next required **break**
  or **daily rest** (parking area, "Driving time left at break" buffer, default 15 min) instead of
  using the game's sleep timer; the Rest card shows time to the next break and driving today.
- Why: the plugin requires the game's mandatory rest to be off, so the SDK sleep timer is not real.
- Verified: parser on the owner's real files (D:\SteamLibrary, profile "Shady"), rules on test cases,
  `tsc` (app and electron) and `nuxi generate` pass. **Not yet tested in game or on the phone.**
- Verified in game 2026-12-01 (build from `699a8f8`): "found", Rest card correct, counts down while driving.

### Multidrop (Gelex 0.6.0) stop list, same setting
- Trips are text files `Documents/<game>/multidrop_manifests_v1/<id>.mdm`. Parsed in
  `electron/src/gelexMods.ts` (`parseMultidropManifest`, `readMultidropTrips`), served in the same
  `/api/mods` response as `multidrop: MultidropTrip[]`.
  - Header `MDMANIFEST <ver> <id> "<origin company.volatile.<company>.<city>>" <stopCount> …`.
  - One line per stop in order: `"company.volatile.<company>.<city>" "cargo.<id>" … <leg metres> <leg seconds>`.
  - `OPTIMIZED 1 <total metres> …`; `TIMING …` then per stop `<drive min> <?> <rest before 0|1> <planned arrival> <deadline>`.
    Deadlines verified equal to Rest Anywhere's and to telemetry (now + remainingDeliveryTime).
- **The file does not change when a stop is delivered** (checked). The game just switches the job
  destination to the next stop, so TruckNav already routes each leg. The current stop =
  the stop whose company/city ids equal the telemetry destination (`app/assets/utils/mods/multidrop.ts`).
- `MultidropCard.vue` (map → destination panel, under the job card): all stops, done ones ticked,
  deadline (`formatGameMinutes`) and time left, bed icon where the plan expects a rest before it.
- Voice: "Stop 2 of 2: RT Log, Bern" when a leg starts (not on page reload, unless the trip was
  accepted < 10 min ago).
- Telemetry `gameMinutes` is now **absolute** (minutes since 0001-01-01, a Monday), the same unit as
  job deadlines and both Gelex plugins.
- Delivering a Multidrop stop shows **no CMR popup** by design (RA manual p.24): the receipt is
  recorded and the PDF saved; documents open from the walking actions wheel (middle mouse) → Documents.
- Not yet checked: whether the `.mdm` file is deleted when the trip ends (the card only shows while
  the job destination matches a stop, so a stale file is harmless).

### Toll booth and border announcements (added 2026-12-01, not yet tested in game)
- Settings → Navigation: "Announce toll booths", "Announce borders". Both off by default, and only
  speak when Voice Guidance is on. Map data only; no mod needed.
- `app/assets/utils/routing/roadAlerts.ts` (pure) and `app/composables/RoadAlerts.ts` (timing).
- Toll booths / border checkpoints: `toll_ico` (368) and `border_ico` (164) in `spritelocations`
  (zoom 8), now kinds "toll"/"border" in `facilityPois.ts`. Matched within 40 m (tolls) / 70 m
  (checkpoints) of the route; icons sit 1-6 m (tolls, p95) and up to 60 m (checkpoints) from the road.
  Icons within 500 world m along the route count once (toll plazas). Said 30 s ahead (min speed 8 m/s).
- "Entering <country>": the `countries` layer is **not** country areas; it is thin strips along each
  border (unnamed). Route crossing a strip edge = border crossing (hits within 150 world m grouped).
  The country of each stretch between crossings = majority of the nearest city/village every 100 m
  (cities.json countryToken → ISO; villages.geojson has ISO `state`). Same country both sides → silent.
  Said 8 s before the line. Test on 209 city pairs 2-8 km (world) apart in different countries:
  160 right, 0 wrong, 49 silent (sea/ferry crossings, some Balkan borders with no strip).
- World metres are ~1:19 of map km: all distances above are world metres.

### Delivery opening hours (Rest Anywhere delivery windows), added 2026-12-02, not yet tested in game
- Rest Anywhere's `rest_anywhere.ini` `[delivery_windows]` (default 05:00-22:00, per-company exceptions) is
  resolved per job by the plugin and logged on the job line (`window 05:00-22:00`); per-company hours
  therefore need nothing extra here. `consigneeId` is now parsed too (to match telemetry's destination
  company; older desktop apps fall back to the company name).
- `app/assets/utils/mods/deliveryWindow.ts` (pure, tested: overnight and 24 h windows, boundaries),
  `app/composables/DeliveryWindow.ts`, `DeliveryWindowCard.vue` (destination panel).
- Arrival = now (game minutes) + route game hours left + required breaks / daily rests on the way
  (`plannedStops`; a stop due within 5 min of arrival is assumed taken after delivering).
- Voice (with Voice Guidance on): "You will arrive at 23:10, after Huilant closes at 22:00. It opens again
  at 05:00." / "... before Huilant opens at 05:00." and, if it later fits, "You will now arrive at …, while
  … is open". Changes within 10 min of a boundary are not announced. Card also flags arrival after deadline.
- Not done yet (step 2): placing the daily rest / a waiting stop so arrival lands inside the window.

## Facts learned (verified against data or code)

- TruckNav route "km" are **map km** = world metres × 19 on open road, × 3 in cities
  (`routeStats.ts`). The in-game GPS shows the next maneuver in **world metres**.
- Telemetry does not provide the in-game route, the destination of a free-roam route,
  or the trailer drop-off spot. Job data is city/company names only.
- TruckNav's `handleMultiRouteCalculation` returns immediately while `isCalculating`.
- Fuel planning assumes the dashboard fuel range is in the same map km as the route. Unverified.

## How things were tested (no game available in the cloud)

- Map data: `https://github.com/Rares-Muntean/TruckNav-Maps/releases/download/map-assets/ets2.zip`
  (roadnetwork/graph.bin: Float32 × 12 per edge `[u, v, weight, hIn, hOut, isFerry, requiredDlc,
  vPrefabId, startIndex, pointCount, maneuverType, exitNumber]`; geometry.bin; map-data/tiles/*.mp3
  are PMTiles).
- Node harnesses bundled with esbuild (`--alias:~=./app`) ran TruckNav's real `executeMultiRoute`,
  `finalizeAndSendRouteResult`, `chooseStops`, `snapStopToRoad` on random routes.
- Map interaction was checked with MapLibre in headless Chromium (Playwright).
- Lesson from this session: test map/touch changes in the browser **before** pushing, and batch
  fixes into fewer builds. Several builds were wasted on regressions.

## Not done / open

- Not confirmed in game since build 15: exit side wording, keep-left accuracy, same-side stops,
  dragging/zooming behaviour over a longer drive.
- TruckNav may choose a different road than the in-game GPS; telemetry has no route, so this
  cannot be fully matched.
- Ideas raised, not built: colour visited cities (track entries into city areas from
  `cities.json` and/or tick past visits in settings); zoom in on the destination yard on arrival.
- **Rest Anywhere (2.2.6, Entilock) and Multidrop 0.6.0 (Gelex)**: owner wants optional sync with
  TruckNav that cannot break it if the mods are removed. Not started. Their manuals are PDFs on the
  owner's PC (in the Downloads folder) and were not read; no public documentation was found online.
  Read both manuals first to see what each exposes (files, telemetry, config), then design as an
  opt-in setting that does nothing when the mod is absent. Likely ideas to evaluate: with Rest
  Anywhere, sleep stops need no parking area; with Multidrop, route through each drop.

## Telemetry helper auto-restart (2026-12-01)
- TruckNavTelemetry.exe (prebuilt, upstream) died silently mid-drive; the map stayed "Game Offline".
  `electron/src/index.ts` now restarts it after an unexpected exit (2/5/10/30 s, then 60 s) and logs
  the exit code to `%APPDATA%\TruckNav\telemetry-crash-log.txt`. Cause of the exit still unknown:
  check that log next time it happens.

## Merged upstream TruckNav 0.7.0 (2026-12-02)
- Why: the re-downloaded map uses upstream's v2 road graph; our older code could not read it, so no route worked.
- Upstream moved the road graph into `app/workers/route.worker.ts`. Our stop snapping now runs there too:
  `SNAP_STOP` message -> `snapStopToRoad` (same rules as before, using upstream's yard-aware node search);
  `RouteController.snapStopInWorker()` asks for it; `StopPlanner` takes `snapStop` instead of `graph`.
- Upstream no longer drops waypoints that need a U-turn, so our "pinned stop" guard has nothing to do
  (still sent, harmless).
- MapCamera: upstream's delta-time smoothing render loop, with our gesture pause + zoom-settle handlers kept.
- Upstream's recorded-clip voice (`VoiceNavigation.ts`, Settings > Navigation > Voice Navigation) is kept
  as upstream has it (user: don't remove upstream features). Default off. Ours is Voice & Stops > Voice Guidance;
  both on = both speak.
- `getBusJobState` tolerates telemetry without bus data (older scs-telemetry.dll); it threw on every update.
- Tested live with ETS2 (free roam near Lacq): tap route (Best/Shortest/Scenic shown), service "nearest"
  route (109 km, failed before), tap-to-add during navigation, wheel + pinch zoom on/away from the truck.
- Pre-existing: `nuxi typecheck` reports other locales lacking our English-only settings keys (falls back to English).

## Settings split (2026-12-02)
- All options this fork added live on their own screen, Settings > "Added in this version" > Voice & Stops
  (`app/components/settings/views/extras.vue`). Upstream's screens are left exactly as upstream has them.
- Rule from the user: don't remove or hide upstream features; add ours beside them.
