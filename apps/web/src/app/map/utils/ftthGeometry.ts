export type LngLat = [number, number];

export type BuildingExtent = {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
};

const EARTH_M = 6371000;

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return EARTH_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function measureCableGeometry(args: {
  feeder: LngLat[] | null;
  distribution: LngLat[][];
  designFeeders: LngLat[][];
  designDistribution: LngLat[][];
  sketchFeeders?: LngLat[][];
  sketchDistribution?: LngLat[][];
  dropLines?: LngLat[][];
}): { feederActualM: number; distributionActualM: number; dropActualM?: number } {
  const topoFeeder = args.feeder && args.feeder.length >= 2 ? polylineLengthM(args.feeder) : 0;
  const feederActualM = topoFeeder
    + args.designFeeders.reduce((sum, line) => sum + polylineLengthM(line), 0)
    + (args.sketchFeeders ?? []).reduce((sum, line) => sum + polylineLengthM(line), 0);
  const mapped = args.distribution.filter((line) => line.length >= 2);
  const distributionActualM = (mapped.length > 0
    ? mapped.reduce((sum, line) => sum + polylineLengthM(line), 0)
    : args.designDistribution.reduce((sum, line) => sum + polylineLengthM(line), 0))
    + (args.sketchDistribution ?? []).reduce((sum, line) => sum + polylineLengthM(line), 0);
  const dropActualM = args.dropLines?.reduce((sum, line) => sum + polylineLengthM(line), 0);
  return { feederActualM, distributionActualM, dropActualM };
}

/** Manual sketch lines kept beside the AI sources. cableType is stamped when the edge tool is active. */
export function sketchLinesOfType(
  features: Array<{ geometry?: { type?: string; coordinates?: unknown }; properties?: Record<string, unknown> | null }>,
  cableType: string,
): LngLat[][] {
  return features.flatMap((feature) => {
    if (feature.geometry?.type !== 'LineString' || String(feature.properties?.cableType ?? '') !== cableType) return [];
    if (!Array.isArray(feature.geometry.coordinates)) return [];
    const line = feature.geometry.coordinates.flatMap((point) => {
      if (!Array.isArray(point) || point.length < 2) return [];
      const lng = Number(point[0]);
      const lat = Number(point[1]);
      return Number.isFinite(lng) && Number.isFinite(lat) ? [[lng, lat] as LngLat] : [];
    });
    return line.length >= 2 ? [line] : [];
  });
}

export function polylineLengthM(line: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) {
    total += haversineMeters(line[i - 1][1], line[i - 1][0], line[i][1], line[i][0]);
  }
  return total;
}

function gapM(a: LngLat, b: LngLat): number {
  return haversineMeters(a[1], a[0], b[1], b[0]);
}

/**
 * Point the line at `start` and attach each end to its equipment when the gap is
 * within maxGapM. Intermediate vertices stay on the coordinates the route already had.
 * A larger gap stays visible and is reported as not connected.
 */
export function joinRouteToEndpoints(
  line: LngLat[],
  start: LngLat,
  end: LngLat,
  maxGapM = 80,
): { coordinates: LngLat[]; startConnected: boolean; endConnected: boolean } {
  if (line.length < 2) {
    return { coordinates: line.map((point) => [point[0], point[1]]), startConnected: false, endConnected: false };
  }
  const forward = gapM(line[0], start) + gapM(line[line.length - 1], end);
  const backward = gapM(line[line.length - 1], start) + gapM(line[0], end);
  const oriented = (backward + 0.5 < forward ? [...line].reverse() : line).map(
    (point) => [point[0], point[1]] as LngLat,
  );
  const startGap = gapM(oriented[0], start);
  const endGap = gapM(oriented[oriented.length - 1], end);
  const startConnected = startGap <= maxGapM;
  const endConnected = endGap <= maxGapM;
  // A near end replaces the road vertex. A farther end keeps that vertex and adds
  // the equipment coordinate, so the cable still meets the symbol.
  if (startConnected) oriented[0] = [start[0], start[1]];
  else oriented.unshift([start[0], start[1]]);
  if (endConnected) oriented[oriented.length - 1] = [end[0], end[1]];
  else oriented.push([end[0], end[1]]);
  return { coordinates: oriented, startConnected, endConnected };
}

export function roadAccessPoint(route: LngLat[], homepass: LngLat): LngLat {
  if (route.length === 0) return homepass;
  const ends = [route[0], route[route.length - 1]];
  return ends.reduce((closest, point) =>
    haversineMeters(point[1], point[0], homepass[1], homepass[0])
      < haversineMeters(closest[1], closest[0], homepass[1], homepass[0])
      ? point
      : closest,
  );
}

export type RoadDropRoute = {
  homepass: LngLat;
  road: LngLat[];
  fallback: boolean;
  odpIndex?: number;
};

export const ODP_DROP_COLORS = ['#0F766E', '#DB2777', '#0369A1', '#A16207', '#0E7490', '#9D174D', '#155E75', '#9A3412'];

/** The line end that already sits on `at`, when that gap is within maxMeters. */
export function lineEndTouching(line: LngLat[], at: LngLat, maxMeters = 80): 'start' | 'end' | null {
  if (line.length < 2) return null;
  const startGap = haversineMeters(line[0][1], line[0][0], at[1], at[0]);
  const endGap = haversineMeters(line[line.length - 1][1], line[line.length - 1][0], at[1], at[0]);
  if (startGap <= endGap && startGap <= maxMeters) return 'start';
  if (endGap <= maxMeters) return 'end';
  return null;
}

/** A sketched or hand-drawn cable keeps its intermediate vertices. */
export function isManualCableProperties(properties: Record<string, unknown> | null | undefined): boolean {
  const origin = String(properties?.origin ?? '').toUpperCase();
  const route = String(properties?.route_source ?? properties?.routeSource ?? '').toLowerCase();
  return origin === 'MANUAL' || route === 'manual';
}

/**
 * Move one connected cable with the equipment.
 * Automatic routes take the road path from the new point to the unchanged far end.
 * A straight fallback is marked so it is not drawn as a validated road route.
 * Manual cables only move the connected endpoint.
 */
export function reconcileMovedLine(
  line: LngLat[],
  from: LngLat,
  to: LngLat,
  routed: LngLat[] | null,
  options?: { manual?: boolean; fallback?: boolean; maxMeters?: number },
): { coordinates: LngLat[]; fallback: boolean } | null {
  const maxMeters = options?.maxMeters ?? 80;
  if (!lineEndTouching(line, from, maxMeters)) return null;
  if (options?.manual || !routed || routed.length < 2) {
    const moved = retargetLineEnd(line, from, to, maxMeters);
    return moved ? { coordinates: moved, fallback: false } : null;
  }
  const touch = lineEndTouching(line, from, maxMeters);
  const far = touch === 'start' ? line[line.length - 1] : line[0];
  const joined = joinRouteToEndpoints(routed, to, far);
  return { coordinates: joined.coordinates, fallback: options?.fallback === true || routed.length <= 2 };
}

/**
 * Move a connected cable without drawing the old road as a new shortcut.
 * A failed road route keeps the existing line and adds a dashed hop to the equipment.
 * A successful route that still needs a long join keeps that join dashed too.
 */
export function equipmentMoveFeatures(
  line: LngLat[],
  from: LngLat,
  to: LngLat,
  routed: LngLat[] | null,
  options?: { fallback?: boolean; manual?: boolean; maxMeters?: number },
): Array<{ coordinates: LngLat[]; straight: boolean }> | null {
  const maxMeters = options?.maxMeters ?? 80;
  if (!lineEndTouching(line, from, maxMeters)) return null;
  if (options?.manual || !routed || routed.length < 2) {
    const moved = retargetLineEnd(line, from, to, maxMeters);
    return moved ? [{ coordinates: moved, straight: false }] : null;
  }
  if (options.fallback) {
    const touch = lineEndTouching(line, from, maxMeters);
    const oldEnd = touch === 'start' ? line[0] : line[line.length - 1];
    const kept = line.map((point) => [point[0], point[1]] as LngLat);
    if (gapM(oldEnd, to) <= 1) return [{ coordinates: kept, straight: false }];
    return [
      { coordinates: kept, straight: false },
      { coordinates: [[to[0], to[1]], [oldEnd[0], oldEnd[1]]], straight: true },
    ];
  }
  const reconciled = reconcileMovedLine(line, from, to, routed, { fallback: false, maxMeters });
  if (!reconciled) return null;
  const coords = reconciled.coordinates;
  if (coords.length >= 3 && gapM(coords[0], to) <= 1 && gapM(coords[0], coords[1]) > maxMeters) {
    return [
      { coordinates: coords.slice(1), straight: false },
      { coordinates: [coords[0], coords[1]], straight: true },
    ];
  }
  const last = coords.length - 1;
  if (coords.length >= 3 && gapM(coords[last], to) <= 1 && gapM(coords[last], coords[last - 1]) > maxMeters) {
    return [
      { coordinates: coords.slice(0, last), straight: false },
      { coordinates: [coords[last - 1], coords[last]], straight: true },
    ];
  }
  return [{ coordinates: coords, straight: false }];
}

/** Keep the homepass coordinate. Move only the end that was on the old equipment or road access. */
export function reattachBranchEnd(branch: LngLat[], from: LngLat, access: LngLat, maxMeters = 80): LngLat[] | null {
  const touch = lineEndTouching(branch, from, maxMeters);
  if (!touch) return null;
  const next = branch.map((point) => [point[0], point[1]] as LngLat);
  if (touch === 'start') next[0] = [access[0], access[1]];
  else next[next.length - 1] = [access[0], access[1]];
  return next;
}

/** Points already represented within radiusM count once. */
export function distinctLngLats(points: LngLat[], radiusM = 25): LngLat[] {
  const kept: LngLat[] = [];
  for (const point of points) {
    const seen = kept.some(
      (existing) => haversineMeters(existing[1], existing[0], point[1], point[0]) <= radiusM,
    );
    if (!seen) kept.push(point);
  }
  return kept;
}

/** Move the line end that already sits on the equipment. The other end stays put. */
export function retargetLineEnd(line: LngLat[], from: LngLat, to: LngLat, maxMeters = 25): LngLat[] | null {
  if (line.length < 2) return null;
  const startGap = haversineMeters(line[0][1], line[0][0], from[1], from[0]);
  const endGap = haversineMeters(line[line.length - 1][1], line[line.length - 1][0], from[1], from[0]);
  const next = line.map((point) => [point[0], point[1]] as LngLat);
  if (startGap <= endGap && startGap <= maxMeters) {
    next[0] = [to[0], to[1]];
    return next;
  }
  if (endGap <= maxMeters) {
    next[next.length - 1] = [to[0], to[1]];
    return next;
  }
  return null;
}

export function odpDropColor(odpIndex: number): string {
  const slot = (Math.max(1, odpIndex) - 1) % ODP_DROP_COLORS.length;
  return ODP_DROP_COLORS[slot];
}

function routeKey(point: LngLat): string {
  return `${Math.round(point[0] * 1e5)},${Math.round(point[1] * 1e5)}`;
}

/** Road line for one homepass, plus the short hop from the road to the building. */
export function dropFocusParts(route: RoadDropRoute): { road: LngLat[]; branch: LngLat[] | null } {
  const road = route.road.filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]));
  const access = road[road.length - 1];
  if (!access || routeKey(access) === routeKey(route.homepass)) return { road, branch: null };
  return {
    road,
    branch: [[access[0], access[1]], [route.homepass[0], route.homepass[1]]],
  };
}

export function sharedHomepassRouteFeatures(routes: RoadDropRoute[]): {
  corridor: Array<{ coordinates: LngLat[]; fallback: boolean; odpIndex: number }>;
  branches: LngLat[][];
} {
  const ordered = [...routes].sort((a, b) => Number(a.fallback) - Number(b.fallback));
  const seen = new Set<string>();
  const corridor: Array<{ coordinates: LngLat[]; fallback: boolean; odpIndex: number }> = [];
  const branches: LngLat[][] = [];
  for (const route of ordered) {
    const road = route.road.filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]));
    for (let i = 1; i < road.length; i++) {
      const left = routeKey(road[i - 1]);
      const right = routeKey(road[i]);
      if (left === right) continue;
      const key = left < right ? `${left}|${right}` : `${right}|${left}`;
      if (seen.has(key)) continue;
      seen.add(key);
      corridor.push({
        coordinates: [[road[i - 1][0], road[i - 1][1]], [road[i][0], road[i][1]]],
        fallback: route.fallback,
        odpIndex: route.odpIndex ?? 1,
      });
    }
    const access = road[road.length - 1];
    if (!access || routeKey(access) === routeKey(route.homepass)) continue;
    branches.push([[access[0], access[1]], [route.homepass[0], route.homepass[1]]]);
  }
  return { corridor, branches };
}

/** True when each segment begins at the previous segment's end. Separate ODC branches are not one route. */
export function isContinuousRouteChain(segments: LngLat[][]): boolean {
  return segments.every((segment, index) => {
    if (segment.length < 2) return false;
    if (index === 0) return true;
    const previous = segments[index - 1];
    const end = previous[previous.length - 1];
    const start = segment[0];
    return !!end && !!start && start[0] === end[0] && start[1] === end[1];
  });
}

/** True when the candidate sits in the interior of a known building extent. */
export function pointInsideBuildingExtent(lng: number, lat: number, extent: BuildingExtent): boolean {
  return lng > extent.minLng && lng < extent.maxLng && lat > extent.minLat && lat < extent.maxLat;
}

export function restoreLockedPrefix(positions: LngLat[], locked: LngLat[]): LngLat[] {
  const kept = locked.map((point) => [point[0], point[1]] as LngLat);
  return [...kept, ...positions.slice(locked.length).map((point) => [point[0], point[1]] as LngLat)];
}

export type DrawingUndo =
  | { kind: 'vertex'; coords: LngLat[] }
  | { kind: 'cancel-start' }
  | { kind: 'command' };

/** Undo the latest in-progress drawing vertex before any saved command. */
export function undoDrawingAction(coords: LngLat[], startRef: string | null): DrawingUndo {
  if (coords.length > 0) return { kind: 'vertex', coords: coords.slice(0, -1) };
  if (startRef) return { kind: 'cancel-start' };
  return { kind: 'command' };
}

type CostRow = { item: string; qty: string; idr: number };

type EngineeringResult = {
  summary: { backboneDistanceM: number };
  cable: {
    totalM: number;
    breakdown: { feederM: number; distributionM: number; dropM: number; bufferPercent: number };
  };
  route: { totalM: number; feederM: number; distributionM: number };
  equipment: {
    odc: { count: number };
    odp: { count: number };
    closure: { inline: number; total: number };
    pole: { total: number; existing: number; newBuild: number; spacingM: number; note: string };
    splice: { total: number };
    hdpeConduit: { meters: number };
  };
  homepass: { estimated: number };
  costEstimation: {
    breakdown: CostRow[];
    totalMaterial: number;
    totalInstall: number;
    totalProject: number;
    costPerHomepass: number;
  };
  roi?: { totalMonthlyRevenue: number; overallBepMonths: number; overallBepYears: number };
  powerBudget?: {
    totalLossDB: number;
    linkMarginDB: number;
    isOk: boolean;
    breakdown: { seratFeederDB: number; seratDistDB: number };
  };
};

const CABLE_BUFFER = 1.15;
const EXISTING_POLE_RATIO = 0.75;
const FIBER_LOSS_PER_KM = 0.35;
const GPON_BUDGET_DB = 28;

function scaleMoney(previous: number, oldQty: number, newQty: number): number {
  if (!(oldQty > 0) || !Number.isFinite(previous)) return previous;
  return Math.round(previous * (newQty / oldQty));
}

function replaceQty(row: CostRow, meters: number): CostRow {
  return { ...row, qty: `${meters}m` };
}

/**
 * Recompute length-derived engineering figures from the geometry now on the map.
 * ODP capacity, ODP count, homepass, and area category stay as previously calculated.
 * Returns a new object. The previous result is not modified.
 */
export function reconcileEngineering<T extends EngineeringResult>(
  previous: T,
  measured: { feederActualM: number; distributionActualM: number; dropActualM?: number; odpCount?: number; odcCount?: number },
): { ok: true; result: T } | { ok: false; error: string } {
  if (!previous?.cable?.breakdown || !previous.equipment || !previous.costEstimation) {
    return { ok: false, error: 'Hasil perhitungan sebelumnya tidak lengkap.' };
  }
  const hasDrop = typeof measured.dropActualM === 'number';
  if (!(measured.feederActualM > 0) && !(measured.distributionActualM > 0) && !hasDrop) {
    return { ok: false, error: 'Geometri kabel tidak cukup untuk dihitung ulang.' };
  }
  const next = JSON.parse(JSON.stringify(previous)) as T;
  if (typeof measured.odpCount === 'number' && measured.odpCount >= 0) next.equipment.odp.count = measured.odpCount;
  if (typeof measured.odcCount === 'number' && measured.odcCount >= 0) next.equipment.odc.count = measured.odcCount;
  const feederM = Math.round(Math.max(0, measured.feederActualM) * CABLE_BUFFER);
  const distributionM = Math.round(Math.max(0, measured.distributionActualM) * CABLE_BUFFER);
  const dropM = hasDrop ? Math.round(Math.max(0, measured.dropActualM ?? 0) * CABLE_BUFFER) : next.cable.breakdown.dropM;
  const oldFeeder = previous.cable.breakdown.feederM;
  const oldDist = previous.cable.breakdown.distributionM;
  const oldRoute = previous.route.totalM;
  next.cable.breakdown.feederM = feederM;
  next.cable.breakdown.distributionM = distributionM;
  next.cable.breakdown.dropM = dropM;
  next.cable.breakdown.bufferPercent = 15;
  next.cable.totalM = feederM + distributionM + dropM;
  next.route.feederM = feederM;
  next.route.distributionM = distributionM;
  next.route.totalM = feederM + distributionM;

  const odcCount = next.equipment.odc.count;
  const odpCount = next.equipment.odp.count;
  const inline = Math.ceil(next.route.totalM / 500);
  next.equipment.closure.inline = inline;
  next.equipment.closure.total = inline + odcCount;
  next.equipment.splice.total = inline * 4 + odcCount * 6 + odpCount * 2;

  const spacing = Math.max(1, previous.equipment.pole.spacingM || 45);
  const aerial = feederM + distributionM;
  const poles = previous.equipment.pole.total > 0 && aerial > 0 ? Math.ceil(aerial / spacing) : 0;
  const existingPoles = Math.round(poles * EXISTING_POLE_RATIO);
  next.equipment.pole.total = poles;
  next.equipment.pole.existing = existingPoles;
  next.equipment.pole.newBuild = poles - existingPoles;
  next.equipment.pole.note =
    poles > 0
      ? `${poles - existingPoles} tiang baru + ${existingPoles} tiang existing PLN/Telkom`
      : previous.equipment.pole.note;

  next.equipment.hdpeConduit.meters =
    previous.equipment.hdpeConduit.meters > 0 ? Math.round(feederM * 1.05) : 0;

  const oldClosure = previous.equipment.closure.total;
  const oldNewPoles = previous.equipment.pole.newBuild;
  const oldHdpe = previous.equipment.hdpeConduit.meters;
  next.costEstimation.breakdown = previous.costEstimation.breakdown.map((row) => {
    if (row.item.startsWith('Kabel Feeder')) {
      return { ...replaceQty(row, feederM), idr: scaleMoney(row.idr, oldFeeder, feederM) };
    }
    if (row.item.startsWith('Kabel Distribusi')) {
      return { ...replaceQty(row, distributionM), idr: scaleMoney(row.idr, oldDist, distributionM) };
    }
    if (row.item.startsWith('Kabel Drop') && hasDrop) {
      return { ...replaceQty(row, dropM), idr: scaleMoney(row.idr, previous.cable.breakdown.dropM, dropM) };
    }
    if (row.item.startsWith('ODP') && typeof measured.odpCount === 'number') {
      return { ...row, qty: `${next.equipment.odp.count} unit`, idr: scaleMoney(row.idr, previous.equipment.odp.count, next.equipment.odp.count) };
    }
    if (row.item.startsWith('ODC') && typeof measured.odcCount === 'number') {
      return { ...row, qty: `${next.equipment.odc.count} unit`, idr: scaleMoney(row.idr, previous.equipment.odc.count, next.equipment.odc.count) };
    }
    if (row.item.startsWith('Closure')) {
      return { ...row, qty: `${next.equipment.closure.total} unit`, idr: scaleMoney(row.idr, oldClosure, next.equipment.closure.total) };
    }
    if (row.item.startsWith('Tiang')) {
      return { ...row, qty: `${next.equipment.pole.newBuild} unit`, idr: scaleMoney(row.idr, oldNewPoles, next.equipment.pole.newBuild) };
    }
    if (row.item.startsWith('HDPE')) {
      return { ...replaceQty(row, next.equipment.hdpeConduit.meters), idr: scaleMoney(row.idr, oldHdpe, next.equipment.hdpeConduit.meters) };
    }
    if (row.item.startsWith('Jasa Instalasi')) {
      return { ...replaceQty(row, next.route.totalM), idr: scaleMoney(row.idr, oldRoute, next.route.totalM) };
    }
    return { ...row };
  });
  const material = next.costEstimation.breakdown
    .filter((row) => !row.item.startsWith('Jasa Instalasi'))
    .reduce((sum, row) => sum + row.idr, 0);
  const install = next.costEstimation.breakdown
    .filter((row) => row.item.startsWith('Jasa Instalasi'))
    .reduce((sum, row) => sum + row.idr, 0);
  next.costEstimation.totalMaterial = material;
  next.costEstimation.totalInstall = install;
  next.costEstimation.totalProject = material + install;
  const homepass = previous.homepass?.estimated ?? 0;
  next.costEstimation.costPerHomepass = homepass > 0 ? Math.round(next.costEstimation.totalProject / homepass) : previous.costEstimation.costPerHomepass;

  if (next.roi && next.roi.totalMonthlyRevenue > 0) {
    const months = Math.ceil(next.costEstimation.totalProject / next.roi.totalMonthlyRevenue);
    next.roi.overallBepMonths = months;
    next.roi.overallBepYears = Math.round((months / 12) * 10) / 10;
    const costRoi = (next.costEstimation as { roi?: { breakEvenMonths?: number } }).roi;
    if (costRoi) costRoi.breakEvenMonths = months;
  }
  if (next.powerBudget) {
    const feederLoss = (Math.max(0, measured.feederActualM) / 1000) * FIBER_LOSS_PER_KM;
    const distLoss = (distributionM / 1000 / Math.max(1, odpCount)) * FIBER_LOSS_PER_KM;
    const other =
      next.powerBudget.totalLossDB -
      previous.powerBudget!.breakdown.seratFeederDB -
      previous.powerBudget!.breakdown.seratDistDB;
    next.powerBudget.breakdown.seratFeederDB = Number(feederLoss.toFixed(2));
    next.powerBudget.breakdown.seratDistDB = Number(distLoss.toFixed(2));
    const totalLoss = other + feederLoss + distLoss;
    next.powerBudget.totalLossDB = Number(totalLoss.toFixed(2));
    next.powerBudget.linkMarginDB = Number((GPON_BUDGET_DB - totalLoss).toFixed(2));
    next.powerBudget.isOk = next.powerBudget.linkMarginDB >= 3;
  }
  syncEngineeringNarrative(next, { feederM, distributionM, dropM });
  return { ok: true, result: next };
}

function syncEngineeringNarrative(
  next: EngineeringResult & {
    topology?: { segments?: Array<{ name?: string; distance?: string }> };
    installation?: { sequence?: Array<{ tasks?: string[] }> };
    recommendations?: Array<{ title?: string; detail?: string }>;
  },
  lengths: { feederM: number; distributionM: number; dropM: number },
): void {
  const { feederM, distributionM, dropM } = lengths;
  const totalKm = (next.cable.totalM / 1000).toFixed(2);
  const poles = next.equipment.pole;
  const margin = next.powerBudget?.linkMarginDB;
  const loss = next.powerBudget?.totalLossDB;
  const bep = next.roi?.overallBepMonths;
  const costMillion = (next.costEstimation.totalProject / 1e6).toFixed(0);
  for (const segment of next.topology?.segments ?? []) {
    const name = segment.name ?? '';
    if (name.includes('Backbone')) segment.distance = `${Math.round(feederM / CABLE_BUFFER)}m (est. jalan)`;
    else if (name.includes('Feeder') || name.includes('OLT → ODC')) segment.distance = `${feederM}m (inc. buffer 15%)`;
    else if (name.includes('Distribution') || name.includes('ODC → ODP')) segment.distance = `${distributionM}m total`;
    else if (name.includes('Drop') || name.includes('ODP → ONT')) segment.distance = `${dropM}m total`;
  }
  for (const step of next.installation?.sequence ?? []) {
    step.tasks = (step.tasks ?? []).map((task) => {
      if (task.startsWith('Jarak:')) return `Jarak: ${feederM}m`;
      if (task.startsWith('Tarik kabel distribusi')) return `Tarik kabel distribusi ${distributionM}m`;
      if (task.startsWith('Pengecekan ') && task.includes('tiang')) {
        return `Pengecekan ${poles.existing} tiang existing + ${poles.newBuild} tiang baru (total ${poles.total})`;
      }
      if (task.startsWith('Pemasangan HDPE')) return `Pemasangan HDPE conduit ${next.equipment.hdpeConduit.meters}m`;
      return task;
    });
  }
  for (const item of next.recommendations ?? []) {
    if (typeof item.detail === 'string' && item.title?.startsWith('Kabel:')) {
      item.detail = item.detail
        .replace(/Feeder \d+m/, `Feeder ${feederM}m`)
        .replace(/Distribusi \d+m/, `Distribusi ${distributionM}m`)
        .replace(/Drop \d+m/, `Drop ${dropM}m`)
        .replace(/Total dengan buffer 15%: [\d.]+ km/, `Total dengan buffer 15%: ${totalKm} km`);
    }
    if (item.title?.includes('Tiang Baru') || item.detail?.includes('tiang dibutuhkan')) {
      item.title = `${poles.newBuild} Tiang Baru + ${poles.existing} Existing`;
      if (typeof item.detail === 'string') {
        item.detail = item.detail
          .replace(/Total \d+ tiang/, `Total ${poles.total} tiang`)
          .replace(/Estimasi 75% \(\d+ tiang\)/, `Estimasi 75% (${poles.existing} tiang)`)
          .replace(/Perlu bangun \d+ tiang baru/, `Perlu bangun ${poles.newBuild} tiang baru`);
      }
    }
    if (item.title?.startsWith('Cadangan Daya') && margin != null) {
      item.title = item.title.replace(/\([\d.]+ dB\)/, `(${margin.toFixed(1)} dB)`);
      if (typeof item.detail === 'string') {
        item.detail = item.detail
          .replace(/[Mm]argin [\d.]+ dB/, `margin ${margin.toFixed(1)} dB`)
          .replace(/Total loss [\d.]+ dB/, `Total loss ${(loss ?? 0).toFixed(1)} dB`);
      }
    }
    if (item.title?.startsWith('BEP Overall') && bep != null) {
      item.title = `BEP Overall ~${bep} Bulan (3-tier ARPU stack)`;
      if (typeof item.detail === 'string') {
        item.detail = item.detail
          .replace(/Total investasi Rp \d+M/, `Total investasi Rp ${costMillion}M`)
          .replace(/BEP \d+ bulan \([\d.]+ tahun\)/, `BEP ${bep} bulan (${(bep / 12).toFixed(1)} tahun)`);
      }
    }
    if (typeof item.detail === 'string' && item.detail.includes('tiang existing bisa digunakan')) {
      item.detail = item.detail
        .replace(/sepanjang \d+m rute/, `sepanjang ${feederM + distributionM}m rute`)
        .replace(/Estimasi \d+ tiang existing/, `Estimasi ${poles.existing} tiang existing`)
        .replace(/perlu bangun \d+ tiang baru/, `perlu bangun ${poles.newBuild} tiang baru`);
    }
  }
}
