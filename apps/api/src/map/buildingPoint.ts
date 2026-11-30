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

/**
 * A coordinate that lies in the footprint. The Overpass center is used only when
 * it is already inside. A center in a courtyard or on the road is not returned.
 */
export function interiorBuildingPoint(ring: LngLat[], hint?: LngLat, holes: LngLat[][] = []): LngLat | null {
  const open = openRing(ring).filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1]));
  const openHoles = holes
    .map((hole) => openRing(hole).filter((point) => Number.isFinite(point[0]) && Number.isFinite(point[1])))
    .filter((hole) => hole.length >= 3);
  if (open.length < 3) return null;
  const contains = (lng: number, lat: number) => inFootprint(open, openHoles, lng, lat);
  if (hint && contains(hint[0], hint[1])) return [hint[0], hint[1]];
  let sx = 0;
  let sy = 0;
  for (const [lng, lat] of open) {
    sx += lng;
    sy += lat;
  }
  const average: LngLat = [sx / open.length, sy / open.length];
  if (contains(average[0], average[1])) return average;
  for (let i = 0; i < open.length; i++) {
    const a = open[i];
    const b = open[(i + 1) % open.length];
    const c = open[(i + 2) % open.length];
    const point: LngLat = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
    if (contains(point[0], point[1])) return point;
  }
  for (let i = 0; i < open.length; i++) {
    const a = open[i];
    const b = open[(i + 1) % open.length];
    const midLng = (a[0] + b[0]) / 2;
    const midLat = (a[1] + b[1]) / 2;
    const point: LngLat = [midLng + (average[0] - midLng) * 0.2, midLat + (average[1] - midLat) * 0.2];
    if (contains(point[0], point[1])) return point;
  }
  return null;
}
