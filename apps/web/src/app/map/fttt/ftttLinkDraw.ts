export type LngLat = [number, number];

/** Screen distance that counts as "near" a selected tower, without pixel-perfect clicks. */
export const SNAP_PIXELS = 36;
/** Rejects a snap that would jump the line across a large ground distance at low zoom. */
export const SNAP_MAX_METERS = 150;

export type DrawVertex = {
  raw: LngLat;
  /** Tower the vertex attached to. Only the first vertex may attach to the start, and only the last to the end. */
  snappedTowerId: string | null;
};

type TowerPoint = { id: string; coordinates: LngLat };
type Project = (point: LngLat) => { x: number; y: number };
type Meters = (a: LngLat, b: LngLat) => number;

export function withinEndpointSnap(
  click: LngLat,
  tower: LngLat,
  project: Project,
  meters: Meters,
): boolean {
  const from = project(click);
  const to = project(tower);
  const pixels = Math.hypot(from.x - to.x, from.y - to.y);
  return pixels <= SNAP_PIXELS && meters(click, tower) <= SNAP_MAX_METERS;
}

/**
 * Append one manual-draw vertex.
 * The first vertex snaps only to the selected start tower.
 * A later vertex snaps only to the selected end tower.
 * A previous end snap is released when drawing continues, so an intermediate vertex keeps the click coordinate.
 */
export function appendDrawVertex(
  vertices: DrawVertex[],
  click: LngLat,
  start: TowerPoint | null,
  end: TowerPoint | null,
  project: Project,
  meters: Meters,
): DrawVertex[] {
  const released = vertices.map((vertex) => (
    end && vertex.snappedTowerId === end.id
      ? { raw: vertex.raw, snappedTowerId: null }
      : vertex
  ));
  let snappedTowerId: string | null = null;
  if (released.length === 0 && start && withinEndpointSnap(click, start.coordinates, project, meters)) {
    snappedTowerId = start.id;
  } else if (released.length > 0 && end && withinEndpointSnap(click, end.coordinates, project, meters)) {
    snappedTowerId = end.id;
  }
  return [...released, { raw: [click[0], click[1]], snappedTowerId }];
}

export function undoDrawVertex(vertices: DrawVertex[]): DrawVertex[] {
  if (vertices.length === 0) return vertices;
  return vertices.slice(0, -1);
}

export function previewDrawLine(
  vertices: DrawVertex[],
  startId: string,
  endId: string,
  coordinateOf: (id: string) => LngLat | null,
): LngLat[] {
  return vertices.map((vertex, index) => {
    const attachedStart = index === 0 && vertex.snappedTowerId === startId && startId;
    const attachedEnd = index > 0 && index === vertices.length - 1 && vertex.snappedTowerId === endId && endId;
    if (!attachedStart && !attachedEnd) return vertex.raw;
    const tower = vertex.snappedTowerId ? coordinateOf(vertex.snappedTowerId) : null;
    return tower ? [tower[0], tower[1]] : vertex.raw;
  });
}

export type ManualCommit =
  | { ok: true; coordinates: LngLat[] }
  | { ok: false; reason: 'short' | 'start' | 'end' };

/**
 * Persist tower coordinates on the endpoints the user actually attached.
 * Intermediate vertices stay on the clicked coordinates.
 */
export function commitManualLink(
  vertices: DrawVertex[],
  start: TowerPoint,
  end: TowerPoint,
  project: Project,
  meters: Meters,
): ManualCommit {
  if (start.id === end.id) return { ok: false, reason: 'short' };
  if (vertices.length < 2) return { ok: false, reason: 'short' };
  const first = vertices[0];
  const last = vertices[vertices.length - 1];
  const startAttached = first.snappedTowerId === start.id
    || withinEndpointSnap(first.raw, start.coordinates, project, meters);
  const endAttached = last.snappedTowerId === end.id
    || withinEndpointSnap(last.raw, end.coordinates, project, meters);
  if (!startAttached) return { ok: false, reason: 'start' };
  if (!endAttached) return { ok: false, reason: 'end' };
  const coordinates = vertices.map((vertex, index) => {
    if (index === 0) return [start.coordinates[0], start.coordinates[1]] as LngLat;
    if (index === vertices.length - 1) return [end.coordinates[0], end.coordinates[1]] as LngLat;
    return [vertex.raw[0], vertex.raw[1]] as LngLat;
  });
  return { ok: true, coordinates };
}
