import type {
    CalcMultiRoutePayload,
    NodeIndexItem,
    RoadEdge,
    TripSegment,
    YardPolygonItem,
} from "~/types";
import {
    getBearing,
    getRadianAngleDiff,
    getSqDistToSegment,
    getSquaredDist,
    radianToCompassDegrees,
} from "../map/maths";
import type { TypedNodeCoordsMap } from "./TypedNodeCoordsMap";
import { calculateRoute } from "./algorithm";
import {
    buildRouteStatsCache,
    simplifyPath,
    smoothPath,
    type WorkerCityArea,
} from "./routeStats";
import type { RouteMode } from "~/composables/Settings";
import type RBush from "rbush";

const MAX_ALLOWED_TURN_ANGLE_RAD = 2.4;

export function getRoadBetweenNodes(
    adjacency: Map<number, RoadEdge[]>,
    fromNodeId: number,
    toNodeId: number,
): RoadEdge | undefined {
    const upcomingRoads = adjacency.get(fromNodeId);
    return upcomingRoads?.find((r) => r.to === toNodeId);
}

/**
 * Checks for illegal U-turns by calculating the angle difference between the
 * current road edge and the upcoming edges along the path.
 *
 * @param adjacency - Road network graph mapping node IDs to their outgoing edges.
 * @param incomingHeadingRad - Initial heading angle in radians entering this segment.
 * @param nodeSequence - Ordered list of node IDs that forms the route segment.
 * @returns True if any turn exeeds the maximum turn thershold, false otherwise
 */
export function routeHasIllegalUTurn(
    adjacency: Map<number, RoadEdge[]>,
    incomingHeadingRad: number | undefined,
    nodeSequence: number[],
): boolean {
    let currentHeading = incomingHeadingRad;

    for (let i = 0; i < nodeSequence.length - 1; i++) {
        const fromNode = nodeSequence[i]!;
        const toNode = nodeSequence[i + 1]!;
        const road = getRoadBetweenNodes(adjacency, fromNode, toNode);

        if (!road) continue;

        if (
            currentHeading !== undefined &&
            road.hOut !== undefined &&
            getRadianAngleDiff(currentHeading, road.hOut) >
                MAX_ALLOWED_TURN_ANGLE_RAD
        ) {
            return true;
        }

        currentHeading = road.hIn;
    }

    return false;
}

function isPointInRing(
    pt: [number, number],
    ring: [number, number][],
): boolean {
    let inside = false;
    const [x, y] = pt;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]!;
        const [xj, yj] = ring[j]!;
        const intersect =
            yi > y !== yj > y &&
            x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
        if (intersect) inside = !inside;
    }
    return inside;
}

export function isCoordInYard(
    coord: [number, number],
    yardTree: RBush<YardPolygonItem> | null,
): boolean {
    if (!yardTree) return false;
    const hits = yardTree.search({
        minX: coord[0],
        minY: coord[1],
        maxX: coord[0],
        maxY: coord[1],
    });
    return hits.some((item) => isPointInRing(coord, item.ring));
}

export function buildDisplayCoordinatesForNodes(
    adjacency: Map<number, RoadEdge[]>,
    geometryF32: Float32Array | null,
    nodeSequence: number[],
    fallbackPath: [number, number][],
): [number, number][] {
    if (!geometryF32) return fallbackPath;

    const visualCoordinates: [number, number][] = [];

    for (let i = 0; i < nodeSequence.length - 1; i++) {
        const fromNode = nodeSequence[i]!;
        const toNode = nodeSequence[i + 1]!;
        const road = getRoadBetweenNodes(adjacency, fromNode, toNode);

        if (road && road.startIndex !== undefined) {
            for (let p = 0; p < road.pointCount; p++) {
                const lng = geometryF32[road.startIndex + p * 2]!;
                const lat = geometryF32[road.startIndex + p * 2 + 1]!;

                const lastPoint =
                    visualCoordinates[visualCoordinates.length - 1];
                if (lastPoint && lastPoint[0] === lng && lastPoint[1] === lat) {
                    continue;
                }

                visualCoordinates.push([lng, lat]);
            }
        } else if (fallbackPath[i]) {
            visualCoordinates.push(fallbackPath[i]!);
        }
    }

    return visualCoordinates;
}

/**
 * Calculates a single segment of a multi-stop trip between two waypoints,
 * resolving both the node path and the visual road coordinates.
 *
 * @param adjacency - Road network graph mapping node IDs to their outgoing edges.
 * @param nodeCoordsMapInstance - Fast lookup wrapper for node [lng, lat] coordinates along the path.
 * @param geometryF32 - Raw binary buffer holding curved road geometry points for visuals.
 * @param fromNodeId - Graph node ID where this segment starts.
 * @param fromHeading - Starting heading angle of the truck.
 * @param fromType  - Starting position ("road" or "yard").
 * @param candidateEndNodes - List of potential graph node IDs near the target waypoint.
 * @param targetCoords - Geographic [lng, lat] coordinates of the target waypoint.
 * @param ownedDlcs - Array of owned DLC IDs allowed for routing.
 * @returns A `TripSegment` object with path data and arrival headings, or `null` if unreachable
 */
export function calculateSingleTripSegment(
    adjacency: Map<number, RoadEdge[]>,
    nodeCoordsMapInstance: TypedNodeCoordsMap,
    geometryF32: Float32Array | null,
    fromNodeId: number,
    fromHeading: number,
    fromType: "road" | "yard",
    candidateEndNodes: number[],
    targetCoords: [number, number],
    ownedDlcs: number[],
    routeMode?: RouteMode,
): TripSegment | null {
    const result = calculateRoute(
        fromNodeId,
        new Set<number>(candidateEndNodes),
        fromHeading,
        adjacency,
        nodeCoordsMapInstance as any,
        fromType,
        ownedDlcs,
        targetCoords,
        routeMode,
    );

    if (!result) return null;

    const totalNodes = result.nodeSequence.length;
    const lastRoad =
        totalNodes >= 2
            ? getRoadBetweenNodes(
                  adjacency,
                  result.nodeSequence[totalNodes - 2]!,
                  result.nodeSequence[totalNodes - 1]!,
              )
            : undefined;

    return {
        startNodeId: fromNodeId,
        startHeading: fromHeading,
        startType: fromType,
        nodeSequence: result.nodeSequence,
        displayCoordinates: buildDisplayCoordinatesForNodes(
            adjacency,
            geometryF32,
            result.nodeSequence,
            result.path as [number, number][],
        ),
        endNodeId: result.endId,
        arrivalHeadingRad: lastRoad?.hIn,
        arrivalCompassDegrees: lastRoad
            ? radianToCompassDegrees(lastRoad.hIn)
            : 0,
    };
}

function projectPointToSegment(
    p: [number, number],
    v: [number, number],
    w: [number, number],
): [number, number] {
    const l2 = getSquaredDist(v, w);
    if (l2 === 0) return [v[0], v[1]];
    let t =
        ((p[0] - v[0]) * (w[0] - v[0]) + (p[1] - v[1]) * (w[1] - v[1])) / l2;
    t = Math.max(0, Math.min(1, t));
    return [v[0] + t * (w[0] - v[0]), v[1] + t * (w[1] - v[1])];
}

export function getClosestNodes(
    target: [number, number],
    limit = 5,
    radiusDeg = 0.02,
    nodeTree: RBush<NodeIndexItem>,
): number[] {
    const candidates = nodeTree.search({
        minX: target[0] - radiusDeg,
        minY: target[1] - radiusDeg,
        maxX: target[0] + radiusDeg,
        maxY: target[1] + radiusDeg,
    });

    if (candidates.length === 0) return [];

    return candidates
        .map((item) => ({
            id: item.id,
            dist: getSquaredDist(target, item.coord),
        }))
        .sort((a, b) => a.dist - b.dist)
        .slice(0, limit)
        .map((c) => c.id);
}

/**
 * Snaps the truck onto the most suitable road edge based on position and heading direction.
 *
 * @param truckCoords - Geographic [lng, lat] coordinates of the truck.
 * @param truckHeading - Compass heading (0 - 360) to match the road's one way direction.
 * @param searchLimit - Maximum number of nearby nodes to look for (default: 50).
 * @returns The matched road segment or yard configuration, or null if off-road.
 */
export function findBestStartConfiguration(
    adjacency: Map<number, RoadEdge[]>,
    nodeCoords: TypedNodeCoordsMap,
    nodeTree: RBush<NodeIndexItem>,
    yardTree: RBush<YardPolygonItem> | null = null,

    truckCoords: [number, number],
    truckHeading: number,
    searchLimit: number = 50,
) {
    if (adjacency.size === 0 || nodeCoords.size === 0) {
        console.error("CRITICAL: Graph data is empty!");
        return null;
    }

    const nearbyNodes = getClosestNodes(
        truckCoords,
        searchLimit,
        0.1,
        nodeTree,
    );
    if (nearbyNodes.length === 0) return null;

    const yardCandidates = getClosestNodes(truckCoords, 10, 0.3, nodeTree);

    let bestEdge = null;
    let minScore = Infinity;
    let bestEdgeRoadTier = 0;

    for (const fromNodeId of nearbyNodes) {
        const neighbors = adjacency.get(fromNodeId);
        const fromPos = nodeCoords.get(fromNodeId);
        if (!neighbors || !fromPos) continue;

        for (const edge of neighbors) {
            const toPos = nodeCoords.get(edge.to);
            if (!toPos) continue;

            let roadBearing = getBearing(fromPos, toPos);

            let diff = Math.abs(truckHeading - roadBearing);
            if (diff > 180) diff = 360 - diff;

            const isOpposite = diff > 90;
            const trueDiff = isOpposite ? 180 - diff : diff;
            if (trueDiff > 45) continue;

            const visualRoadBearing = isOpposite
                ? (roadBearing + 180) % 360
                : roadBearing;

            const projected = projectPointToSegment(
                truckCoords,
                fromPos,
                toPos,
            );
            const distSq = getSquaredDist(truckCoords, projected);
            const distKm = Math.sqrt(distSq) * 111;

            const headingPenalty = Math.pow(trueDiff / 90, 2) * 0.1;
            const directionPenalty = isOpposite ? 0.5 : 0;

            const score = distKm + headingPenalty + directionPenalty;

            if (score < minScore) {
                minScore = score;
                bestEdgeRoadTier = edge.roadTier;
                bestEdge = {
                    type: "road",
                    fromId: fromNodeId,
                    toId: edge.to,
                    projectedCoords: projected,
                    bearing: visualRoadBearing,
                };
            }
        }
    }

    const isYard = isCoordInYard(truckCoords, yardTree);

    if (
        bestEdge &&
        (!isYard || bestEdgeRoadTier === 1 || bestEdgeRoadTier === 3)
    )
        return bestEdge;

    let closestNodeId: number | null = null;
    let minNodeDist = Infinity;

    for (const nodeId of yardCandidates) {
        const nodePos = nodeCoords.get(nodeId);
        if (!nodePos) continue;

        const distSq = getSquaredDist(truckCoords, nodePos);
        if (distSq < minNodeDist) {
            minNodeDist = distSq;
            closestNodeId = nodeId;
        }
    }

    if (closestNodeId !== null) {
        const nodePos = nodeCoords.get(closestNodeId);
        if (!nodePos) return;

        return {
            type: "yard",
            fromId: closestNodeId,
            toId: closestNodeId,
            projectedCoords: nodePos,
        };
    }

    return null;
}

export function isCoordNearYard(
    coord: [number, number],
    yardTree: RBush<YardPolygonItem> | null,
    padDeg = 0.0003,
): boolean {
    if (!yardTree) return false;
    const hits = yardTree.search({
        minX: coord[0] - padDeg,
        minY: coord[1] - padDeg,
        maxX: coord[0] + padDeg,
        maxY: coord[1] + padDeg,
    });
    const padSq = padDeg * padDeg;
    return hits.some((item) => {
        if (isPointInRing(coord, item.ring)) return true;
        for (let i = 0; i < item.ring.length - 1; i++) {
            if (
                getSqDistToSegment(coord, item.ring[i]!, item.ring[i + 1]!) <=
                padSq
            ) {
                return true;
            }
        }
        return false;
    });
}

function isYardTurnaroundNode(
    nodeId: number,
    arrivedFromNodeId: number | undefined,
    adjacency: Map<number, RoadEdge[]>,
): boolean {
    const edges = adjacency.get(nodeId);
    if (!edges || edges.length === 0) return false;
    if (edges.some((e) => e.roadTier === 1 || e.roadTier === 3)) return false;

    if (edges.every((e) => e.roadTier === 0)) return true;

    const uniqueTargets = new Set(edges.map((e) => e.to));
    if (arrivedFromNodeId !== undefined) {
        return [...uniqueTargets].every((t) => t === arrivedFromNodeId);
    }
    return uniqueTargets.size <= 1;
}

/**
 * Executes a multi-stop route across all waypoints, stitching individual
 * segments
 *
 * @param payload - Multi-route parameters containing start position, waypoints, and game settings.
 * @param adjacency - Road network graph mapping node IDs to their outgoing edges.
 * @param nodeCoordsMapInstance - Fast lookup wrapper for node [lng, lat] coordinates along the path.
 * @param geometryF32 - Raw binary buffer holding curved road geometry points for visuals.
 * @returns Combined node sequence, complete visual path coordinates, snapped target coords,
 */
export function executeMultiRoute(
    payload: CalcMultiRoutePayload,
    adjacency: Map<number, RoadEdge[]>,
    nodeCoordsMapInstance: TypedNodeCoordsMap,
    geometryF32: Float32Array | null,
    yardTree: RBush<YardPolygonItem> | null = null,
): {
    combinedNodeSequence: number[];
    combinedPathCoords: [number, number][];
    snappedNodeIds: number[];
} | null {
    const {
        startId,
        waypointsCoords,
        waypointsNodeGroups,
        heading,
        startType,
        ownedDlcs,
        routeMode,
    } = payload;

    const finishedSegments: TripSegment[] = [];
    const waypointIndicesForSegments: number[] = [];

    let currentStartId = startId;
    let currentStartHeading = heading;
    let currentStartType = startType;

    for (let i = 0; i < waypointsNodeGroups.length; i++) {
        let currentSegment = calculateSingleTripSegment(
            adjacency,
            nodeCoordsMapInstance,
            geometryF32,
            currentStartId,
            currentStartHeading,
            currentStartType,
            waypointsNodeGroups[i]!,
            waypointsCoords[i]!,
            ownedDlcs,
            routeMode,
        );

        if (!currentSegment) return null;

        finishedSegments.push(currentSegment);
        waypointIndicesForSegments.push(i);

        const seq = currentSegment.nodeSequence;
        const arrivedFromNodeId =
            seq.length >= 2 ? seq[seq.length - 2] : undefined;

        const endPos = nodeCoordsMapInstance.get(currentSegment.endNodeId);
        const nearYard =
            isCoordNearYard(waypointsCoords[i]!, yardTree) ||
            (endPos ? isCoordNearYard(endPos, yardTree) : false);

        const currentStopInYard =
            nearYard &&
            isYardTurnaroundNode(
                currentSegment.endNodeId,
                arrivedFromNodeId,
                adjacency,
            );

        const endEdges = adjacency.get(currentSegment.endNodeId) || [];

        currentStartId = currentSegment.endNodeId;
        currentStartHeading = currentSegment.arrivalCompassDegrees;
        currentStartType = currentStopInYard ? "yard" : "road";
    }

    const combinedNodeSequence: number[] = [];
    const combinedPathCoords: [number, number][] = [];
    const snappedNodeIds: number[] = [];

    for (const segment of finishedSegments) {
        snappedNodeIds.push(segment.endNodeId);

        if (combinedNodeSequence.length > 0) {
            combinedNodeSequence.pop();
        }

        combinedNodeSequence.push(...segment.nodeSequence);
        combinedPathCoords.push(...segment.displayCoordinates);
    }

    return {
        combinedNodeSequence,
        combinedPathCoords,
        snappedNodeIds,
    };
}

/**
 * Exit numbers for roundabouts built from road pieces.
 *
 * Some roundabouts in the map data are one prefab and carry the real exit
 * number (1, 2, 3...). Others are built from several pieces, and each piece
 * only carries a code: -3 entering the ring, -1 staying on it, -2 leaving it.
 * Upstream turned "entering" (-3) into "1st exit", so on those roundabouts the
 * driver was always told "first exit" (field report: told 1st, game said 3rd).
 *
 * Here the exit number is counted instead: one for every exit road the route
 * drives past on the ring (a piece where a "leave" road branches off that the
 * route does not take), plus one for the exit it takes. The number goes on the
 * first roundabout edge, which is the one the directions list reads.
 * Checked on the ETS2 v2 graph (roundabout near -51720, 34150).
 */
/**
 * One-piece roundabouts: an arm trucks can't use is left out of the graph,
 * so its exit wasn't counted ("1st exit" where the game and the signs say
 * 2nd). The arms sit evenly round the ring, so the distance each exit is
 * short of the full loop (U-turn) shows its true position. Rewrites the
 * stored exit numbers in place. Rings with uneven spacing or no U-turn edge
 * are left as they are.
 */
export function countMissingRoundaboutArms(
    adjacency: Map<number, RoadEdge[]>,
) {
    const byPrefab = new Map<number, Map<number, RoadEdge[]>>();
    for (const [u, edges] of adjacency) {
        for (const e of edges) {
            if (e.maneuverType !== 3 || !(e.exitNumber > 0)) continue;
            const pf = e.vPrefabId ?? 0;
            if (!byPrefab.has(pf)) byPrefab.set(pf, new Map());
            const entries = byPrefab.get(pf)!;
            if (!entries.has(u)) entries.set(u, []);
            entries.get(u)!.push(e);
        }
    }

    for (const entries of byPrefab.values()) {
        // Metres each exit is short of the full loop, per entry.
        const back: { e: RoadEdge; d: number }[] = [];
        let complete = true;
        for (const [u, list] of entries) {
            const loop = list.find((e) => e.to === u);
            if (!loop) {
                complete = false;
                break;
            }
            for (const e of list)
                if (e !== loop) back.push({ e, d: loop.weight - e.weight });
        }
        if (!complete || !back.length) continue;

        const spacing = Math.min(...back.map((b) => b.d));
        if (!(spacing > 5)) continue;
        const steps = back.map((b) => b.d / spacing);
        if (steps.some((m) => Math.abs(m - Math.round(m)) > 0.2)) continue;

        const arms = Math.max(...steps.map(Math.round)) + 1;
        if (arms <= entries.size) continue; // nothing missing

        for (const [u, list] of entries)
            for (const e of list) if (e.to === u) e.exitNumber = arms;
        for (const b of back)
            b.e.exitNumber = arms - Math.round(b.d / spacing);
    }
}

export function fixPieceRoundaboutExits(
    nodeSequence: number[],
    sequenceManeuvers: Int8Array,
    sequenceExits: Int8Array,
    adjacency: Map<number, RoadEdge[]>,
) {
    const n = nodeSequence.length - 1;
    let i = 0;
    while (i < n) {
        if (sequenceManeuvers[i] !== 3) {
            i++;
            continue;
        }
        const runStart = i;
        let runEnd = i;
        while (runEnd + 1 < n && sequenceManeuvers[runEnd + 1] === 3) runEnd++;

        const rawCode = (k: number) => {
            const e = adjacency
                .get(nodeSequence[k]!)
                ?.find((r) => r.to === nodeSequence[k + 1]);
            return e ? e.exitNumber || 0 : 0;
        };

        // Only runs built from pieces (all codes negative or zero).
        let isPieces = false;
        let isPrefab = false;
        for (let k = runStart; k <= runEnd; k++) {
            const c = rawCode(k);
            if (c < 0) isPieces = true;
            if (c > 0) isPrefab = true;
        }

        if (isPieces && !isPrefab) {
            let passed = 0;
            let exitNumber = 0;
            for (let k = runStart; k <= runEnd; k++) {
                const c = rawCode(k);
                if (c === -2) {
                    exitNumber = passed + 1;
                    break;
                }
                if (c === -1) {
                    const u = nodeSequence[k]!;
                    const taken = nodeSequence[k + 1];
                    const exitHere = (adjacency.get(u) ?? []).some(
                        (r) => r.to !== taken && r.exitNumber === -2,
                    );
                    if (exitHere) passed++;
                }
            }
            for (let k = runStart; k <= runEnd; k++) sequenceExits[k] = 0;
            // 0 (no exit found, e.g. the route ends on the ring): the
            // directions say "exit at the roundabout" without a number.
            sequenceExits[runStart] = exitNumber;
        }

        i = runEnd + 1;
    }
}

export interface FinalizeRouteParams {
    rawCoordinates: [number, number][];
    nodeSequence: number[];
    snappedNodeIds?: number[];
    cityNodes: WorkerCityArea[] | null;
    selectedGame: "ets2" | "ats";
    sdkScale: number;
    avgSpeed: number;
    routeMode?: RouteMode;
    scaleConfig: MapScaleConfig;
    adjacency: Map<number, RoadEdge[]>;
    nodeCoordsMap: TypedNodeCoordsMap;
    requestId?: number;
}

export interface FinalPayload {
    nodeSequence: number[];
    displayPath: [number, number][];
    stats: Float32Array<ArrayBuffer>;
    nodeKms: Float32Array<ArrayBuffer>;
    sequenceManeuvers: Int8Array<ArrayBuffer>;
    sequenceExits: Int8Array<ArrayBuffer>;
    /** 1 where the driver has another road to take (a real decision). */
    sequenceHasChoice?: Uint8Array<ArrayBuffer>;
    /** Exit side: 1 right, -1 left, 0 unknown. */
    sequenceExitSide?: Int8Array<ArrayBuffer>;
    snappedNodeIds: number[];
    endId: number | undefined;
}

/**
 * Processes the raw route geometry (simplification, smoothing, distance/ETA caching,
 * turn maneuver extraction) and transfers the final binary result to the main thread.
 *
 * @param params - Route parameters containing raw coordinates, node sequence, scale settings,
 * and graph lookup references required for processing.
 */
export function finalizeAndSendRouteResult(params: FinalizeRouteParams) {
    const {
        rawCoordinates,
        nodeSequence,
        snappedNodeIds,
        cityNodes,
        selectedGame,
        sdkScale,
        avgSpeed,
        routeMode,
        scaleConfig,
        adjacency,
        nodeCoordsMap,
        requestId,
    } = params;

    const simplified = simplifyPath(rawCoordinates, 0.000001);
    const finalSmoothedPath = smoothPath(simplified, 2);

    const statsCache = buildRouteStatsCache(
        finalSmoothedPath,
        cityNodes,
        selectedGame,
        avgSpeed,
        scaleConfig,
        nodeSequence,
        adjacency,
        routeMode,
    );

    const nodeKms = new Float32Array(nodeSequence.length);
    for (let i = 0; i < nodeSequence.length; i++) {
        const nodePosition = nodeCoordsMap.get(nodeSequence[i]!);
        if (!nodePosition) continue;

        let minDistSq = Infinity;
        let bestIdx = 0;
        for (let j = 0; j < finalSmoothedPath.length; j++) {
            const point = finalSmoothedPath[j]!;
            const distSq =
                Math.pow(point[0] - nodePosition[0], 2) +
                Math.pow(point[1] - nodePosition[1], 2);

            if (distSq < minDistSq) {
                minDistSq = distSq;
                bestIdx = j;
            }
        }
        nodeKms[i] = statsCache[bestIdx * 3]!;
    }

    const sequenceManeuvers = new Int8Array(nodeSequence.length);
    const sequenceExits = new Int8Array(nodeSequence.length);

    for (let i = 0; i < nodeSequence.length - 1; i++) {
        const u = nodeSequence[i]!;
        const v = nodeSequence[i + 1]!;
        const road = adjacency.get(u)?.find((edge) => edge.to === v);

        let maneuverType = road ? road.maneuverType || 0 : 0;
        let exitNum = road ? road.exitNumber || 0 : 0;

        if (maneuverType === 3 && exitNum === -3) exitNum = 1;

        sequenceManeuvers[i] = maneuverType;
        sequenceExits[i] = exitNum;
    }

    fixPieceRoundaboutExits(nodeSequence, sequenceManeuvers, sequenceExits, adjacency);

    // 1 where the road really branches at this node or one of the two route
    // nodes before it (ignoring the way back). Instructions without a branch
    // are where the road only bends, e.g. a "take the exit" on a curve with no
    // other way to go; voice guidance stays quiet for those.
    const branchesAt = (k: number) => {
        const node = nodeSequence[k]!;
        const cameFrom = k > 0 ? nodeSequence[k - 1] : undefined;
        const targets = new Set<number>();
        for (const edge of adjacency.get(node) ?? []) {
            if (edge.to !== cameFrom) targets.add(edge.to);
        }
        return targets.size >= 2;
    };
    // "Take the exit" where the route actually stays on the LEFT branch of a
    // split is really "keep left" (field test: told to take the exit where
    // keeping left was needed to carry on). At the branching node, if every
    // other way out heads to the right of the route's way, say keep left.
    // 1 = exit on the right, -1 = on the left, 0 = unknown (spoken as such).
    const sequenceExitSide = new Int8Array(nodeSequence.length);
    for (let i = 0; i < nodeSequence.length - 1; i++) {
        if (sequenceManeuvers[i] !== 5) continue;
        for (const k of [i, i - 1, i - 2]) {
            if (k < 0) break;
            const node = nodeSequence[k]!;
            const cameFrom = k > 0 ? nodeSequence[k - 1] : undefined;
            const next = nodeSequence[k + 1];
            const outs = (adjacency.get(node) ?? []).filter(
                (e) => e.to !== cameFrom,
            );
            if (new Set(outs.map((e) => e.to)).size < 2) continue;
            const chosen = outs.find((e) => e.to === next);
            const here = nodeCoordsMap.get(node);
            const chosenEnd = nodeCoordsMap.get(next!);
            if (!chosen || !here || !chosenEnd) break;
            // Where each branch ends up, seen from the split. Starting angles
            // of lane splits are often within a few degrees of each other;
            // end points separate clearly. On 40 ETS2 routes: 82% of exit
            // splits had the route's branch rightmost, 15% leftmost (these
            // are "carry on left"); a 3-degree start-angle test caught only
            // 29 of those 96.
            const chosenBearing = getBearing(here, chosenEnd);
            const rel = outs
                .filter((e) => e.to !== next)
                .map((e) => {
                    const end = nodeCoordsMap.get(e.to);
                    if (!end) return NaN;
                    let d = getBearing(here, end) - chosenBearing;
                    while (d <= -180) d += 360;
                    while (d > 180) d -= 360;
                    return d;
                });
            if (rel.length && rel.every((d) => d > 0)) sequenceManeuvers[i] = 6;
            // Every other branch ends to the left of ours: exit on the right.
            else if (rel.length && rel.every((d) => d < 0)) sequenceExitSide[i] = 1;
            break;
        }
    }

    const sequenceHasChoice = new Uint8Array(nodeSequence.length);
    for (let i = 0; i < nodeSequence.length - 1; i++) {
        if (!sequenceManeuvers[i]) continue;
        sequenceHasChoice[i] =
            branchesAt(i) || (i >= 1 && branchesAt(i - 1)) || (i >= 2 && branchesAt(i - 2))
                ? 1
                : 0;
    }

    self.postMessage(
        {
            type: "RESULT",
            requestId,
            payload: {
                nodeSequence,
                displayPath: finalSmoothedPath,
                stats: statsCache,
                nodeKms,
                sequenceManeuvers,
                sequenceExits,
                sequenceHasChoice,
                sequenceExitSide,
                snappedNodeIds: snappedNodeIds || [],
                endId: nodeSequence[nodeSequence.length - 1],
            },
        },
        [
            statsCache.buffer,
            nodeKms.buffer,
            sequenceManeuvers.buffer,
            sequenceExits.buffer,
            sequenceHasChoice.buffer,
            sequenceExitSide.buffer,
        ],
    );
}
