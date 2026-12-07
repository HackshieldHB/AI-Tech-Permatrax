export type LngLat = [number, number];

/** Ray cast. Points on an edge are treated as inside the footprint. */
export function ringContains(ring: LngLat[], lng: number, lat: number): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi === lat && yj === lat && lng >= Math.min(xi, xj) && lng <= Math.max(xi, xj)) return true;
    const crosses = (yi > lat) !== (yj > lat);
    if (!crosses) continue;
    const x = ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (lng === x) return true;
    if (lng < x) inside = !inside;
  }
  return inside;
}

function openRing(ring: LngLat[]): LngLat[] {
  if (ring.length < 2) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) return ring.slice(0, -1);
  return ring;
}

function inFootprint(outer: LngLat[], holes: LngLat[][], lng: number, lat: number): boolean {
  if (!ringContains(outer, lng, lat)) return false;
  return !holes.some((hole) => ringContains(hole, lng, lat));
}

function distanceToSegment(lng: number, lat: number, a: LngLat, b: LngLat): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(lng - a[0], lat - a[1]);
  const t = Math.max(0, Math.min(1, ((lng - a[0]) * dx + (lat - a[1]) * dy) / len2));
  return Math.hypot(lng - (a[0] + t * dx), lat - (a[1] + t * dy));
}

function distanceToRing(ring: LngLat[], lng: number, lat: number): number {
  let min = Infinity;
  for (let i = 0; i < ring.length; i++) {
    min = Math.min(min, distanceToSegment(lng, lat, ring[i], ring[(i + 1) % ring.length]));
  }
  return min;
}

function areaCentroid(ring: LngLat[]): LngLat | null {
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    const cross = x1 * y2 - x2 * y1;
    twiceArea += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  if (Math.abs(twiceArea) < 1e-18) return null;
  return [cx / (3 * twiceArea), cy / (3 * twiceArea)];
}

/**
 * The middle of the roof. The area center is used when it lies on the roof.
 * A courtyard center is rejected, and the deepest roof point is used instead.
 */
export function interiorBuildingPoint(ring: LngLat[], hint?: LngLat, holes: LngLat[][] = []): LngLat | null {
  const open = openRing(ring).filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]));
  const openHoles = holes
    .map((hole) => openRing(hole).filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1])))
    .filter((hole) => hole.length >= 3);
  if (open.length < 3) return null;
  const contains = (lng: number, lat: number) => inFootprint(open, openHoles, lng, lat);
  const centroid = areaCentroid(open);
  if (centroid && contains(centroid[0], centroid[1])) return centroid;

  const clearance = (lng: number, lat: number) => {
    if (!contains(lng, lat)) return -1;
    let min = distanceToRing(open, lng, lat);
    for (const hole of openHoles) min = Math.min(min, distanceToRing(hole, lng, lat));
    return min;
  };
  let best: LngLat | null = null;
  let bestClear = 0;
  const consider = (point: LngLat | undefined) => {
    if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) return;
    const score = clearance(point[0], point[1]);
    if (score > bestClear) {
      bestClear = score;
      best = [point[0], point[1]];
    }
  };
  consider(hint);
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of open) {
    minLng = Math.min(minLng, lng);
    minLat = Math.min(minLat, lat);
    maxLng = Math.max(maxLng, lng);
    maxLat = Math.max(maxLat, lat);
  }
  const steps = 12;
  for (let x = 0; x <= steps; x++) {
    for (let y = 0; y <= steps; y++) {
      consider([
        minLng + ((maxLng - minLng) * x) / steps,
        minLat + ((maxLat - minLat) * y) / steps,
      ]);
    }
  }
  return best;
}
