import { polesAlongLine, reconcilePlannedPoles } from './polePlacement';

describe('polesAlongLine', () => {
  it('places poles every 50 m along a straight northbound line and keeps the cable vertices', () => {
    const start: [number, number] = [106.8, -6.2];
    const end: [number, number] = [106.8, -6.2 + (160 / 6371000) * (180 / Math.PI)];
    const line = [start, end];
    const result = polesAlongLine(line, 50, []);
    expect(result.error).toBeUndefined();
    expect(result.poles.length).toBe(3);
    expect(line[0]).toEqual(start);
    expect(line[1]).toEqual(end);
  });

  it('does not add a pole on top of an existing pole', () => {
    const start: [number, number] = [106.8, -6.2];
    const midLat = -6.2 + (50 / 6371000) * (180 / Math.PI);
    const end: [number, number] = [106.8, -6.2 + (150 / 6371000) * (180 / Math.PI)];
    const result = polesAlongLine([start, end], 50, [[106.8, midLat]]);
    expect(result.poles.length).toBe(1);
  });

  it('rejects a spacing outside 40, 50, and 60 meters', () => {
    const result = polesAlongLine(
      [
        [106.8, -6.2],
        [106.81, -6.2],
      ],
      45,
    );
    expect(result.poles).toEqual([]);
    expect(result.error).toMatch(/40, 50, atau 60/);
  });
});

describe('reconcilePlannedPoles', () => {
  const feeder: [number, number][] = [[106.8, -6.2], [106.81, -6.2]];
  const distribution: [number, number][] = [[107.2, -6.5], [107.21, -6.5]];

  it('removes a pole that only served the deleted cable and keeps a shared or unrelated pole', () => {
    const kept = reconcilePlannedPoles(
      [[106.805, -6.2], [107.205, -6.5], [108, -7]],
      [feeder],
      [distribution],
    );
    expect(kept).toEqual([[107.205, -6.5], [108, -7]]);
  });
});
