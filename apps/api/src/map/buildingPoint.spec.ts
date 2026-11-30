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

  it('keeps a center that is already inside the footprint', () => {
    const rectangle: [number, number][] = [[0, 0], [2, 0], [2, 1], [0, 1]];
    expect(interiorBuildingPoint(rectangle, [1, 0.5])).toEqual([1, 0.5]);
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
