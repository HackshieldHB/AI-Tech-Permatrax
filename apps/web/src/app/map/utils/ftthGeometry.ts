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
}): { feederActualM: number; distributionActualM: number } {
  const feederActualM = args.feeder && args.feeder.length >= 2
    ? polylineLengthM(args.feeder)
    : args.designFeeders.reduce((sum, line) => sum + polylineLengthM(line), 0);
  const mapped = args.distribution.filter((line) => line.length >= 2);
  const distributionActualM = mapped.length > 0
    ? mapped.reduce((sum, line) => sum + polylineLengthM(line), 0)
    : args.designDistribution.reduce((sum, line) => sum + polylineLengthM(line), 0);
  return { feederActualM, distributionActualM };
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
  if (startConnected) oriented[0] = [start[0], start[1]];
  if (endConnected) oriented[oriented.length - 1] = [end[0], end[1]];
  return { coordinates: oriented, startConnected, endConnected };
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
  measured: { feederActualM: number; distributionActualM: number },
): { ok: true; result: T } | { ok: false; error: string } {
  if (!previous?.cable?.breakdown || !previous.equipment || !previous.costEstimation) {
    return { ok: false, error: 'Hasil perhitungan sebelumnya tidak lengkap.' };
  }
  if (!(measured.feederActualM > 0) && !(measured.distributionActualM > 0)) {
    return { ok: false, error: 'Geometri kabel tidak cukup untuk dihitung ulang.' };
  }
  const next = JSON.parse(JSON.stringify(previous)) as T;
  const feederM = Math.round(Math.max(0, measured.feederActualM) * CABLE_BUFFER);
  const distributionM = Math.round(Math.max(0, measured.distributionActualM) * CABLE_BUFFER);
  const dropM = next.cable.breakdown.dropM;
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

  const odcCount = previous.equipment.odc.count;
  const odpCount = previous.equipment.odp.count;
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
  return { ok: true, result: next };
}
