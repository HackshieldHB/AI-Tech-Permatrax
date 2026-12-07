import { haversineMeters } from './existingInfra';

export type LngLat = [number, number];

export type SketchNode = { type: string; coordinates: LngLat };
export type SketchEdge = { type: string; coordinates: LngLat[] };

export type ManualRoutes = {
  feeders: LngLat[][];
  distributions: LngLat[][];
  poles: LngLat[];
};

export type SketchPlan = {
  backbone: LngLat;
  target: LngLat;
  radiusM: number;
  capped: boolean;
  oltCount: number;
  routes: ManualRoutes;
};

const BUILDING_QUERY_CAP_M = 2000;

function centroid(points: LngLat[]): LngLat | null {
  if (points.length === 0) return null;
  const lng = points.reduce((sum, point) => sum + point[0], 0) / points.length;
  const lat = points.reduce((sum, point) => sum + point[1], 0) / points.length;
  return [lng, lat];
}

function farthestM(origin: LngLat, points: LngLat[]): number {
  let max = 0;
  for (const point of points) {
    max = Math.max(max, haversineMeters(origin[1], origin[0], point[1], point[0]));
  }
  return max;
}

function sameCorridor(a: LngLat[], b: LngLat[]): boolean {
  if (a.length < 2 || b.length < 2) return false;
  const a0 = a[0];
  const a1 = a[a.length - 1];
  const b0 = b[0];
  const b1 = b[b.length - 1];
  const forward =
    haversineMeters(a0[1], a0[0], b0[1], b0[0]) <= 8 &&
    haversineMeters(a1[1], a1[0], b1[1], b1[0]) <= 8;
  const backward =
    haversineMeters(a0[1], a0[0], b1[1], b1[0]) <= 8 &&
    haversineMeters(a1[1], a1[0], b0[1], b0[0]) <= 8;
  return forward || backward;
}

/** Coverage and fixed inputs for Kalkulasi Sketch. Does not invent a service distance. */
export function planSketchCalculation(args: {
  nodes: SketchNode[];
  edges: SketchEdge[];
  sketchLines: LngLat[][];
  areaRadiusM: number;
}): { ok: true; plan: SketchPlan } | { ok: false; error: string } {
  const olts = args.nodes.filter((node) => node.type.toUpperCase() === 'OLT');
  if (olts.length === 0) {
    return {
      ok: false,
      error: 'Kalkulasi Sketch membutuhkan OLT yang sudah ditempatkan. Desain manual tidak dihapus.',
    };
  }

  const odcs = args.nodes.filter((node) => node.type.toUpperCase() === 'ODC');
  const odps = args.nodes.filter((node) => node.type.toUpperCase() === 'ODP');
  const feeders = args.edges
    .filter((edge) => edge.type.toUpperCase() === 'FEEDER' && edge.coordinates.length >= 2)
    .map((edge) => edge.coordinates);
  const distributions = args.edges
    .filter((edge) => edge.type.toUpperCase() === 'DISTRIBUTION' && edge.coordinates.length >= 2)
    .map((edge) => edge.coordinates);

  const known = [...feeders, ...distributions];
  for (const line of args.sketchLines) {
    if (line.length < 2 || known.some((existing) => sameCorridor(existing, line))) continue;
    if (feeders.length === 0) feeders.push(line);
    else distributions.push(line);
    known.push(line);
  }

  if (odcs.length === 0 && odps.length === 0 && feeders.length === 0 && distributions.length === 0) {
    return {
      ok: false,
      error:
        'Kalkulasi Sketch membutuhkan ODC, ODP, atau kabel yang sudah digambar. Tidak perlu polygon baru.',
    };
  }

  const backbone = olts[0].coordinates;
  const coveragePoints = [
    ...odcs.map((node) => node.coordinates),
    ...odps.map((node) => node.coordinates),
    ...feeders.flat(),
    ...distributions.flat(),
  ];
  const target =
    odcs[0]?.coordinates ??
    centroid(odps.map((node) => node.coordinates)) ??
    centroid(coveragePoints) ??
    backbone;
  const extent = farthestM(target, [...coveragePoints, backbone]);
  const requested = Math.max(args.areaRadiusM, Math.ceil(extent));
  const capped = requested > BUILDING_QUERY_CAP_M;

  return {
    ok: true,
    plan: {
      backbone,
      target,
      radiusM: capped ? BUILDING_QUERY_CAP_M : requested,
      capped,
      oltCount: olts.length,
      routes: {
        feeders,
        distributions,
        poles: args.nodes
          .filter((node) => node.type.toUpperCase() === 'POLE')
          .map((node) => node.coordinates),
      },
    },
  };
}

export function collectManualRoutes(args: {
  nodes: SketchNode[];
  edges: SketchEdge[];
  sketchLines: LngLat[][];
}): ManualRoutes {
  const feeders = args.edges
    .filter((edge) => edge.type.toUpperCase() === 'FEEDER' && edge.coordinates.length >= 2)
    .map((edge) => edge.coordinates);
  const distributions = args.edges
    .filter((edge) => edge.type.toUpperCase() === 'DISTRIBUTION' && edge.coordinates.length >= 2)
    .map((edge) => edge.coordinates);
  const known = [...feeders, ...distributions];
  for (const line of args.sketchLines) {
    if (line.length < 2 || known.some((existing) => sameCorridor(existing, line))) continue;
    if (feeders.length === 0) feeders.push(line);
    else distributions.push(line);
    known.push(line);
  }
  return {
    feeders,
    distributions,
    poles: args.nodes
      .filter((node) => node.type.toUpperCase() === 'POLE')
      .map((node) => node.coordinates),
  };
}
