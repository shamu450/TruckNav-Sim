/**
 * Precise progress towards upcoming turns, for spoken guidance.
 *
 * Route stats store cumulative *map* km per path point (world metres x the
 * map scale: x19 on open roads, x3 in cities). Two things follow:
 *  - Progress has to be interpolated inside the current segment, otherwise
 *    the distance only drops when the truck passes a path point.
 *  - Timing has to use *world* metres, because the truck covers world metres
 *    at its speedometer speed; map km pass up to 19x faster than that.
 */

export interface TurnProgress {
    /** Map km from the truck to each target (same units as the route stats). */
    kmTo: number[];
    /** World metres from the truck to each target (Infinity if beyond cap). */
    metresTo: number[];
}

/**
 * @param path        route points (geo coords)
 * @param cache       route stats: [km, gameHours, realHours] per path point
 * @param segIndex    index of the path segment the truck is on
 * @param t           0..1 position of the truck along that segment
 * @param targetKms   cumulative map km of the targets, ascending
 * @param toWorld     converts a path point to world x/z metres
 * @param capMetres   stop walking the route after this many world metres
 */
export function measureTurnProgress(
    path: readonly [number, number][],
    cache: ArrayLike<number>,
    segIndex: number,
    t: number,
    targetKms: number[],
    toWorld: (p: [number, number]) => [number, number],
    capMetres = 3000,
): TurnProgress {
    const segKmAt = (k: number) => (cache[(k + 1) * 3] ?? 0) - (cache[k * 3] ?? 0);
    const startKm = (cache[segIndex * 3] ?? 0) + t * segKmAt(segIndex);

    const kmTo = targetKms.map((km) => Math.max(0, km - startKm));
    const metresTo = targetKms.map(() => Infinity);

    let pending = targetKms
        .map((km, idx) => ({ km, idx }))
        .filter(({ km, idx }) => {
            if (km <= startKm) {
                metresTo[idx] = 0;
                return false;
            }
            return true;
        });

    let walked = 0;
    for (
        let k = segIndex;
        k < path.length - 1 && pending.length && walked <= capMetres;
        k++
    ) {
        const [x1, z1] = toWorld(path[k]!);
        const [x2, z2] = toWorld(path[k + 1]!);
        const segMetres = Math.hypot(x2 - x1, z2 - z1);
        const segKm = segKmAt(k);
        const segStartKm = cache[k * 3] ?? 0;
        const fromFrac = k === segIndex ? t : 0;

        pending = pending.filter(({ km, idx }) => {
            if (km > segStartKm + segKm) return true;
            const frac =
                segKm > 0
                    ? Math.min(1, Math.max(fromFrac, (km - segStartKm) / segKm))
                    : 1;
            metresTo[idx] = walked + (frac - fromFrac) * segMetres;
            return false;
        });

        walked += (1 - fromFrac) * segMetres;
    }

    return { kmTo, metresTo };
}

/** 0..1 position of point p along segment v-w (clamped). */
export function segmentFraction(
    p: [number, number],
    v: [number, number],
    w: [number, number],
): number {
    const dx = w[0] - v[0];
    const dy = w[1] - v[1];
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) return 0;
    const t = ((p[0] - v[0]) * dx + (p[1] - v[1]) * dy) / l2;
    return Math.max(0, Math.min(1, t));
}
