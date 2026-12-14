import { haversineMeters } from './existingInfra';

const ALLOWED_SPACING_M = new Set([40, 50, 60]);

export type PolePlacementResult = {
  poles: [number, number][];
  error?: string;
};

/**
 * Place poles along a completed cable. The cable coordinates are not changed.
 * A new pole is skipped when an existing pole is already within 8 m, so a
 * second pass does not stack a duplicate on a pole the user already placed.
 */
export function polesAlongLine(
  coordinates: [number, number][],
  spacingM: number,
  existingPoles: [number, number][] = [],
): PolePlacementResult {
  if (!ALLOWED_SPACING_M.has(spacingM)) {
    return { poles: [], error: 'Jarak tiang harus 40, 50, atau 60 meter.' };
  }
  if (coordinates.length < 2) {
    return { poles: [], error: 'Jalur kabel belum cukup untuk menaruh tiang.' };
  }

  const placed: [number, number][] = [];
  const blocked = existingPoles.map((point) => [point[0], point[1]] as [number, number]);
  let traveled = 0;
  let nextAt = spacingM;

  for (let index = 1; index < coordinates.length; index += 1) {
    const [lng1, lat1] = coordinates[index - 1];
    const [lng2, lat2] = coordinates[index];
    const segmentM = haversineMeters(lat1, lng1, lat2, lng2);
    if (segmentM <= 0) continue;
    while (traveled + segmentM + 0.01 >= nextAt) {
      const ratio = (nextAt - traveled) / segmentM;
      if (ratio > 0 && ratio < 1) {
        const point: [number, number] = [
          lng1 + (lng2 - lng1) * ratio,
          lat1 + (lat2 - lat1) * ratio,
        ];
        const duplicate = blocked.some(
          (pole) => haversineMeters(point[1], point[0], pole[1], pole[0]) < 8,
        );
        if (!duplicate) {
          placed.push(point);
          blocked.push(point);
        }
      }
      nextAt += spacingM;
      if (placed.length > 5000) {
        return { poles: [], error: 'Tiang otomatis dihentikan karena jalur terlalu panjang.' };
      }
    }
    traveled += segmentM;
  }

  return { poles: placed };
}

function distanceToSegmentMeters(
  point: [number, number],
  start: [number, number],
  end: [number, number],
): number {
  const lat0 = (point[1] * Math.PI) / 180;
  const mx = (lng: number) => lng * Math.cos(lat0) * 111320;
  const my = (lat: number) => lat * 110540;
  const px = mx(point[0]);
  const py = my(point[1]);
  const ax = mx(start[0]);
  const ay = my(start[1]);
  const bx = mx(end[0]);
  const by = my(end[1]);
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

export function distanceToLineMeters(point: [number, number], line: [number, number][]): number {
  if (line.length === 0) return Number.POSITIVE_INFINITY;
  if (line.length === 1) return haversineMeters(point[1], point[0], line[0][1], line[0][0]);
  let nearest = Number.POSITIVE_INFINITY;
  for (let index = 1; index < line.length; index += 1) {
    nearest = Math.min(nearest, distanceToSegmentMeters(point, line[index - 1], line[index]));
  }
  return nearest;
}

/** Drop planned poles that only served a deleted cable. Poles near a retained cable stay. */
export function reconcilePlannedPoles(
  poles: [number, number][],
  deletedLines: [number, number][][],
  retainedLines: [number, number][][],
  nearMeters = 20,
): [number, number][] {
  return poles.filter((pole) => {
    const servedDeleted = deletedLines.some((line) => distanceToLineMeters(pole, line) <= nearMeters);
    if (!servedDeleted) return true;
    return retainedLines.some((line) => distanceToLineMeters(pole, line) <= nearMeters);
  });
}
