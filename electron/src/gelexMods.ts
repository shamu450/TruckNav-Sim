/**
 * Read-only bridge to Gelex's "Rest Anywhere" ETS2/ATS plugin.
 *
 * Rest Anywhere replaces the game's own driving-hours rules (players turn
 * the game's mandatory rest off), so the SDK rest timer TruckNav normally
 * shows is not the real one. The plugin keeps its state in plain files in
 * the game's plugins folder; this module reads them and nothing else.
 *
 * Every function here returns null when the plugin is not installed or a
 * file is missing or unreadable, so callers can treat "null" as "no mod".
 * Nothing is ever written to the game or plugin folders.
 *
 * Files (verified against Rest Anywhere 2.2.6p, ETS2 1.62):
 *   plugins/anywhere.dll                     plugin present
 *   plugins/profiles/<hex name>/driver.ini   live driver state, rewritten on events
 *   plugins/rest_anywhere.log                event log ("driver clock:", "job:" lines)
 */
import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from "fs";
import path from "path";

export type GelexGame = "ets2" | "ats";

export interface RestAnywhereJob {
    destination: string;
    consignee: string;
    /** Company id, e.g. "lisette_log" (same as telemetry's destination company). */
    consigneeId: string | null;
    /** Absolute game minutes. */
    deadline: number | null;
    plannedKm: number | null;
    income: number | null;
    /** Receiver opening hours, "HH:MM". */
    windowOpen: string | null;
    windowClose: string | null;
}

export interface RestAnywhereState {
    /** Bumped if this shape changes incompatibly. */
    version: 1;
    profileCode: string;
    profileName: string;
    /** driver.ini modification time (ms since epoch). Changes whenever the plugin writes. */
    updatedAt: number;
    /** "EU" (ETS2 rules) or "US" (ATS rules), from the log; null if not seen yet. */
    mode: "EU" | "US" | null;
    /** EU: minutes driven since the last qualifying break. */
    continuousMinutes: number | null;
    /** EU: minutes driven today (since the last daily rest). */
    dailyMinutes: number | null;
    /** EU: the first 15 minutes of a split 15 + 30 break are done. */
    breakFirstPart: boolean;
    /** US: driving minutes in the current shift / since the last 30-min break / on-duty minutes. */
    usDrivingMinutes: number | null;
    usSinceBreakMinutes: number | null;
    dutyElapsedMinutes: number | null;
    dutyStarted: boolean;
    /** Cargo securing 0-100, and whether the plugin asks for a check. */
    cargoSecuring: number | null;
    cargoCheckDue: boolean;
    job: RestAnywhereJob | null;
}

const LOG_TAIL_BYTES = 96 * 1024;

/** Steam library roots from the Steam install path and libraryfolders.vdf. */
export function getSteamLibraries(steamRoot: string): string[] {
    const libraries = [steamRoot];
    const vdfLocations = [
        path.join(steamRoot, "config", "libraryfolders.vdf"),
        path.join(steamRoot, "steamapps", "libraryfolders.vdf"),
    ];
    for (const vdfPath of vdfLocations) {
        if (!existsSync(vdfPath)) continue;
        try {
            const content = readFileSync(vdfPath, "utf8");
            const re = /"path"\s+"([^"]+)"/g;
            let m: RegExpExecArray | null;
            while ((m = re.exec(content))) {
                const clean = m[1]!.replace(/\\\\/g, "\\");
                if (!libraries.some((l) => l.toLowerCase() === clean.toLowerCase()))
                    libraries.push(clean);
            }
        } catch {
            // Unreadable vdf: keep what we have.
        }
    }
    return libraries;
}

const GAME_FOLDERS: Record<GelexGame, string> = {
    ets2: "Euro Truck Simulator 2",
    ats: "American Truck Simulator",
};

/** The game's bin/win_x64/plugins folder that has Rest Anywhere in it, if any. */
export function findRestAnywherePlugins(
    libraries: string[],
    game: GelexGame,
): string | null {
    for (const lib of libraries) {
        const steamapps = lib.toLowerCase().endsWith("steamapps")
            ? lib
            : path.join(lib, "steamapps");
        const plugins = path.join(
            steamapps,
            "common",
            GAME_FOLDERS[game],
            "bin",
            "win_x64",
            "plugins",
        );
        if (existsSync(path.join(plugins, "anywhere.dll"))) return plugins;
    }
    return null;
}

/** "key=value" lines; sections and comments ignored. */
export function parseIni(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith("[") || line.startsWith(";") || line.startsWith("#"))
            continue;
        const eq = line.indexOf("=");
        if (eq <= 0) continue;
        out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    return out;
}

const num = (v: string | undefined): number | null => {
    if (v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

/** Profile folders are the profile name in hex ("5368616479" = "Shady"). */
export function decodeProfileCode(code: string): string {
    if (!/^([0-9a-f]{2})+$/i.test(code)) return code;
    try {
        return Buffer.from(code, "hex").toString("utf8");
    } catch {
        return code;
    }
}

/** Fields of the last matching log lines (each is the latest of its kind). */
export function parseRestAnywhereLog(text: string): {
    mode: "EU" | "US" | null;
    usDrivingMinutes: number | null;
    usSinceBreakMinutes: number | null;
    dutyElapsedMinutes: number | null;
    dutyStarted: boolean;
    job: RestAnywhereJob | null;
    jobCleared: boolean;
} {
    let clock: string | null = null;
    let jobLine: string | null = null;
    let jobLineIndex = -1;
    let clearedIndex = -1;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i]!;
        if (l.includes("driver clock:")) clock = l;
        else if (/\bjob: destination '/.test(l)) {
            jobLine = l;
            jobLineIndex = i;
        } else if (/\bjob (cleared|finished)\b/.test(l)) clearedIndex = i;
    }

    const kv = (line: string | null, key: string) => {
        if (!line) return undefined;
        const m = new RegExp(`\\b${key}=([^\\s]+)`).exec(line);
        return m ? m[1] : undefined;
    };
    const modeRaw = kv(clock, "mode");
    const mode = modeRaw === "EU" || modeRaw === "US" ? modeRaw : null;

    let job: RestAnywhereJob | null = null;
    if (jobLine) {
        // job: destination 'Paris', consignee 'Tradeaux' (tradeaux), deadline 102528,
        //      planned 95 km, income 2529 (26.62/km), window 05:00-22:00
        const dest = /destination '([^']*)'/.exec(jobLine);
        const cons = /consignee '([^']*)'(?: \(([^)]+)\))?/.exec(jobLine);
        const dl = /deadline (-?\d+)/.exec(jobLine);
        const km = /planned (\d+(?:\.\d+)?) km/.exec(jobLine);
        const inc = /income (-?\d+)/.exec(jobLine);
        const win = /window (\d{1,2}:\d{2})-(\d{1,2}:\d{2})/.exec(jobLine);
        job = {
            destination: dest ? dest[1]! : "",
            consignee: cons ? cons[1]! : "",
            consigneeId: cons?.[2] ?? null,
            deadline: dl ? Number(dl[1]) : null,
            plannedKm: km ? Number(km[1]) : null,
            income: inc ? Number(inc[1]) : null,
            windowOpen: win ? win[1]! : null,
            windowClose: win ? win[2]! : null,
        };
    }

    return {
        mode,
        usDrivingMinutes: num(kv(clock, "us_driving")),
        usSinceBreakMinutes: num(kv(clock, "us_since_break")),
        dutyElapsedMinutes: num(kv(clock, "duty_elapsed")),
        dutyStarted: kv(clock, "duty_started") === "1",
        job,
        jobCleared: clearedIndex > jobLineIndex,
    };
}

function readTail(file: string, bytes: number): string {
    const size = statSync(file).size;
    const start = Math.max(0, size - bytes);
    const len = size - start;
    const buf = Buffer.alloc(len);
    const fd = openSync(file, "r");
    try {
        readSync(fd, buf, 0, len, start);
    } finally {
        closeSync(fd);
    }
    return buf.toString("utf8");
}

/** The most recently written profile folder that has a driver.ini. */
function latestProfile(pluginsDir: string): { code: string; ini: string; mtime: number } | null {
    const profilesDir = path.join(pluginsDir, "profiles");
    if (!existsSync(profilesDir)) return null;
    let best: { code: string; ini: string; mtime: number } | null = null;
    for (const d of readdirSync(profilesDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const ini = path.join(profilesDir, d.name, "driver.ini");
        if (!existsSync(ini)) continue;
        const mtime = statSync(ini).mtimeMs;
        if (!best || mtime > best.mtime) best = { code: d.name, ini, mtime };
    }
    return best;
}

// ---------------------------------------------------------------------------
// Multidrop (Gelex): one load, several receivers in order.
//
// Each accepted trip is a text file
//   Documents/Euro Truck Simulator 2/multidrop_manifests_v1/<id>.mdm
// The file is the plan; it does not change as stops are delivered (checked
// on a real 2-stop job). The current stop is the job destination the game
// reports, so the app matches that against the stops listed here.
// Field meanings are inferred from real files; unknown fields are ignored.
// ---------------------------------------------------------------------------

export interface MultidropStop {
    /** Company id ("rt_log") and city id ("bern"), as the telemetry reports them. */
    company: string;
    city: string;
    /** Cargo id without the "cargo." prefix ("med_equip"). */
    cargo: string;
    /** Driving distance (km) and time (min) from the previous stop, from the plan. */
    legKm: number | null;
    legMinutes: number | null;
    /** Planned arrival and deadline, absolute game minutes. */
    plannedArrival: number | null;
    deadline: number | null;
    /** The plan expects a daily rest before this stop. */
    restBefore: boolean;
}

export interface MultidropTrip {
    version: 1;
    manifestId: string;
    updatedAt: number;
    origin: { company: string; city: string };
    totalKm: number | null;
    stops: MultidropStop[];
}

/** "company.volatile.rt_log.bern" -> { company: "rt_log", city: "bern" } */
export function splitCompanyToken(token: string): { company: string; city: string } {
    const parts = token.split(".");
    if (parts.length >= 2)
        return {
            company: parts[parts.length - 2]!,
            city: parts[parts.length - 1]!,
        };
    return { company: token, city: "" };
}

/** Quoted strings and bare words of one line. */
function tokens(line: string): string[] {
    const out: string[] = [];
    const re = /"([^"]*)"|(\S+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line))) out.push(m[1] !== undefined ? m[1] : m[2]!);
    return out;
}

export function parseMultidropManifest(
    text: string,
    manifestId: string,
    updatedAt: number,
): MultidropTrip | null {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const header = tokens(lines[0] || "");
    // MDMANIFEST <version> <id> "<origin company token>" <stopCount> ...
    if (header[0] !== "MDMANIFEST" || header.length < 5) return null;
    const count = Number(header[4]);
    if (!Number.isInteger(count) || count < 1 || count > 20) return null;

    const stops: MultidropStop[] = [];
    for (let i = 0; i < count; i++) {
        const t = tokens(lines[1 + i] || "");
        // "<company token>" "<cargo token>" ... <leg metres> <leg seconds>
        if (t.length < 4 || !t[0]!.startsWith("company.")) return null;
        const { company, city } = splitCompanyToken(t[0]!);
        const legM = Number(t[t.length - 2]);
        const legS = Number(t[t.length - 1]);
        stops.push({
            company,
            city,
            cargo: t[1]!.replace(/^cargo\./, ""),
            legKm: Number.isFinite(legM) && legM > 0 ? legM / 1000 : null,
            legMinutes: Number.isFinite(legS) && legS > 0 ? legS / 60 : null,
            plannedArrival: null,
            deadline: null,
            restBefore: false,
        });
    }

    let totalKm: number | null = null;
    for (let i = 1 + count; i < lines.length; i++) {
        const t = tokens(lines[i]!);
        if (t[0] === "OPTIMIZED" && t.length >= 3) {
            const m = Number(t[2]);
            if (Number.isFinite(m) && m > 0) totalKm = m / 1000;
        }
        // TIMING <?> <stopCount> <start> ... then one line per stop:
        // <drive min> <?> <rest needed 0|1> <planned arrival> <deadline>
        if (t[0] === "TIMING") {
            for (let s = 0; s < count; s++) {
                const r = tokens(lines[i + 1 + s] || "").map(Number);
                if (r.length < 5 || r.some((n) => !Number.isFinite(n))) break;
                stops[s]!.restBefore = r[2] === 1;
                stops[s]!.plannedArrival = r[3]!;
                stops[s]!.deadline = r[4]!;
            }
        }
    }

    return {
        version: 1,
        manifestId,
        updatedAt,
        origin: splitCompanyToken(header[3]!),
        totalKm,
        stops,
    };
}

const MULTIDROP_DIRS: Record<GelexGame, string> = {
    ets2: "Euro Truck Simulator 2",
    ats: "American Truck Simulator",
};

/** All Multidrop trips on disk (newest first); [] when there are none. */
export function readMultidropTrips(documentsDir: string, game: GelexGame): MultidropTrip[] {
    try {
        const dir = path.join(documentsDir, MULTIDROP_DIRS[game], "multidrop_manifests_v1");
        if (!existsSync(dir)) return [];
        const trips: MultidropTrip[] = [];
        for (const f of readdirSync(dir)) {
            if (!f.toLowerCase().endsWith(".mdm")) continue;
            const full = path.join(dir, f);
            try {
                const trip = parseMultidropManifest(
                    readFileSync(full, "utf8"),
                    f.slice(0, -4),
                    statSync(full).mtimeMs,
                );
                if (trip) trips.push(trip);
            } catch {
                // Skip unreadable files.
            }
        }
        return trips.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5);
    } catch {
        return [];
    }
}

/** Current Rest Anywhere state, or null if the plugin or its files are absent. */
export function readRestAnywhere(pluginsDir: string): RestAnywhereState | null {
    try {
        const profile = latestProfile(pluginsDir);
        if (!profile) return null;
        const ini = parseIni(readFileSync(profile.ini, "utf8"));

        const logPath = path.join(pluginsDir, "rest_anywhere.log");
        const log = existsSync(logPath)
            ? parseRestAnywhereLog(readTail(logPath, LOG_TAIL_BYTES))
            : null;

        return {
            version: 1,
            profileCode: profile.code,
            profileName: decodeProfileCode(profile.code),
            updatedAt: profile.mtime,
            mode: log ? log.mode : null,
            continuousMinutes: num(ini.continuous_minutes),
            dailyMinutes: num(ini.daily_minutes),
            breakFirstPart: ini.break_first_part === "1",
            usDrivingMinutes: log ? log.usDrivingMinutes : null,
            usSinceBreakMinutes: log ? log.usSinceBreakMinutes : null,
            dutyElapsedMinutes: log ? log.dutyElapsedMinutes : null,
            dutyStarted: log ? log.dutyStarted : false,
            // An empty securing scope means securing is not tracked for this
            // load (seen on a tanker job: cargo_securing=0, scope empty), not
            // "0 % secured". Older plugin versions have no scope key at all.
            cargoSecuring:
                ini.cargo_securing_scope === ""
                    ? null
                    : num(ini.cargo_securing),
            cargoCheckDue: ini.cargo_check_due === "1",
            job: log && !log.jobCleared ? log.job : null,
        };
    } catch {
        return null;
    }
}
