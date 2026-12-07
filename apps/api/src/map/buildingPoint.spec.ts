import { interiorBuildingPoint, ringContains } from './buildingPoint';

describe('interior building point', () => {
  const ell: [number, number][] = [
    [0, 0],
    [2, 0],
    [2, 1],
    [1, 1],
    [1, 2],
    [0, 2],
  ];

  it('rejects a courtyard or road point and returns a point inside the footprint', () => {
    expect(ringContains(ell, 1.5, 1.5)).toBe(false);
    const point = interiorBuildingPoint(ell, [1.5, 1.5]);
    expect(point).not.toBeNull();
    expect(ringContains(ell, point![0], point![1])).toBe(true);
    expect(point).not.toEqual([1.5, 1.5]);
  });

  it('keeps the roof center of a rectangle', () => {
    const rectangle: [number, number][] = [[0, 0], [2, 0], [2, 1], [0, 1]];
    expect(interiorBuildingPoint(rectangle, [1, 0.5])).toEqual([1, 0.5]);
  });

  it('uses the middle of an L-shaped roof when that middle is on the roof', () => {
    const point = interiorBuildingPoint(ell, [1.5, 1.5]);
    expect(point![0]).toBeCloseTo(0.833333, 4);
    expect(point![1]).toBeCloseTo(0.833333, 4);
  });

  it('places a detailed outline in the roof, not on the wall', () => {
    const rectangle: [number, number][] = [];
    const edge = [[0, 0], [2, 0], [2, 1], [0, 1]] as [number, number][];
    for (let i = 0; i < edge.length; i++) {
      const a = edge[i];
      const b = edge[(i + 1) % edge.length];
      rectangle.push(a);
      rectangle.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    }
    const point = interiorBuildingPoint(rectangle);
    expect(point).not.toBeNull();
    expect(point![0]).toBeGreaterThan(0.7);
    expect(point![0]).toBeLessThan(1.3);
    expect(point![1]).toBeGreaterThan(0.3);
    expect(point![1]).toBeLessThan(0.7);
  });

  it('rejects a point inside a courtyard hole', () => {
    const outer: [number, number][] = [[0, 0], [4, 0], [4, 4], [0, 4]];
    const hole: [number, number][] = [[1, 1], [3, 1], [3, 3], [1, 3]];
    const point = interiorBuildingPoint(outer, [2, 2], [hole]);
    expect(point).not.toBeNull();
    expect(ringContains(outer, point![0], point![1])).toBe(true);
    expect(ringContains(hole, point![0], point![1])).toBe(false);
  });
});
