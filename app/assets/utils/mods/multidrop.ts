/**
 * Gelex Multidrop trips (one load, several receivers in order), as served by
 * the desktop app at /api/mods (see electron/src/gelexMods.ts).
 *
 * The trip file is the plan and does not change between deliveries; the
 * current stop is whichever planned stop the game's job destination is.
 */

export interface MultidropStop {
    company: string;
    city: string;
    cargo: string;
    legKm: number | null;
    legMinutes: number | null;
    plannedArrival: number | null;
    deadline: number | null;
    restBefore: boolean;
}

export interface MultidropTrip {
    version: number;
    manifestId: string;
    updatedAt: number;
    origin: { company: string; city: string };
    totalKm: number | null;
    stops: MultidropStop[];
}

export interface MultidropProgress {
    trip: MultidropTrip;
    /** 0-based index of the stop being driven to. */
    currentIndex: number;
    total: number;
    /** Planned km still to drive after the current stop. */
    kmAfterCurrent: number;
}

/** The trip whose stops include the current job destination, and which stop it is. */
export function matchMultidrop(
    trips: MultidropTrip[],
    destinationCity: string,
    destinationCompany: string,
): MultidropProgress | null {
    if (!destinationCity || !destinationCompany) return null;
    for (const trip of trips) {
        if (trip.stops.length < 2) continue;
        const i = trip.stops.findIndex(
            (s) => s.city === destinationCity && s.company === destinationCompany,
        );
        if (i < 0) continue;
        let after = 0;
        for (let j = i + 1; j < trip.stops.length; j++)
            after += trip.stops[j]!.legKm ?? 0;
        return {
            trip,
            currentIndex: i,
            total: trip.stops.length,
            kmAfterCurrent: after,
        };
    }
    return null;
}

/** "rt_log" -> "RT Log", "lisette_log" -> "Lisette Log". */
export function prettifyId(id: string): string {
    return id
        .split(/[_\s]+/)
        .filter(Boolean)
        .map((w) =>
            w.length <= 2 ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1),
        )
        .join(" ");
}

/** Spoken when a new leg starts: "Stop 2 of 2: RT Log, Bern". */
export function stopAnnouncement(
    p: MultidropProgress,
    companyName: string,
    cityName: string,
): string {
    return `Stop ${p.currentIndex + 1} of ${p.total}: ${companyName}, ${cityName}`;
}
