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
