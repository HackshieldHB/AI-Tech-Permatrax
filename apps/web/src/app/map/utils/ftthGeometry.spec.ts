import {
  joinRouteToEndpoints,
  pointInsideBuildingExtent,
  reconcileEngineering,
  restoreLockedPrefix,
  undoDrawingAction,
} from './ftthGeometry';

describe('FTTH route endpoints', () => {
  const start: [number, number] = [106.8, -6.2];
  const end: [number, number] = [106.81, -6.21];
  const mid: [number, number] = [106.805, -6.205];

  it('attaches a near endpoint and keeps the intermediate vertex', () => {
    const joined = joinRouteToEndpoints([[106.80005, -6.20004], mid, [106.80995, -6.20996]], start, end, 80);
    expect(joined.startConnected).toBe(true);
    expect(joined.endConnected).toBe(true);
    expect(joined.coordinates[0]).toEqual(start);
    expect(joined.coordinates[1]).toEqual(mid);
    expect(joined.coordinates[2]).toEqual(end);
  });

  it('does not hide a gap that is farther than the allowed connection distance', () => {
    const far: [number, number] = [106.9, -6.3];
    const joined = joinRouteToEndpoints([start, mid, far], start, end, 80);
    expect(joined.endConnected).toBe(false);
    expect(joined.coordinates[2]).toEqual(far);
    expect(joined.coordinates[1]).toEqual(mid);
  });
});

describe('building extent', () => {
  const house = { minLng: 106.8, minLat: -6.201, maxLng: 106.801, maxLat: -6.2 };

  it('rejects a candidate inside the building extent and accepts one outside it', () => {
    expect(pointInsideBuildingExtent(106.8005, -6.2005, house)).toBe(true);
    expect(pointInsideBuildingExtent(106.802, -6.2005, house)).toBe(false);
  });
});

describe('locked imported ODP coordinates', () => {
  it('puts the original imported coordinates back in front of generated ODPs', () => {
    const locked: [number, number][] = [[106.83, -6.19], [106.8306, -6.1903]];
    const moved: [number, number][] = [[106.9, -6.3], [106.91, -6.31], [107, -6.4]];
    expect(restoreLockedPrefix(moved, locked)).toEqual([
      [106.83, -6.19],
      [106.8306, -6.1903],
      [107, -6.4],
    ]);
  });
});

describe('drawing undo', () => {
  it('removes only the latest vertex and then the start, before any saved command', () => {
    expect(undoDrawingAction([[1, 2], [3, 4]], 'olt')).toEqual({ kind: 'vertex', coords: [[1, 2]] });
    expect(undoDrawingAction([], 'olt')).toEqual({ kind: 'cancel-start' });
    expect(undoDrawingAction([], null)).toEqual({ kind: 'command' });
  });
});

describe('recalculate from edited geometry', () => {
  const previous = {
    summary: { backboneDistanceM: 400 },
    cable: { totalM: 345, breakdown: { feederM: 115, distributionM: 115, dropM: 115, bufferPercent: 15 } },
    route: { totalM: 230, feederM: 115, distributionM: 115 },
    equipment: {
      odc: { count: 1 },
      odp: { count: 4, capacity: 8 },
      closure: { inline: 1, total: 2 },
      pole: { total: 6, existing: 5, newBuild: 1, spacingM: 50, note: 'old' },
      splice: { total: 18 },
      hdpeConduit: { meters: 0 },
    },
    homepass: { estimated: 20 },
    costEstimation: {
      breakdown: [
        { item: 'Kabel Feeder', qty: '115m', idr: 1150000 },
        { item: 'Kabel Distribusi', qty: '115m', idr: 977500 },
        { item: 'Kabel Drop', qty: '115m', idr: 460000 },
        { item: 'ODP 8P', qty: '4 unit', idr: 8000000 },
        { item: 'Closure', qty: '2 unit', idr: 1300000 },
        { item: 'Jasa Instalasi', qty: '230m', idr: 8050000 },
      ],
      totalMaterial: 1,
      totalInstall: 8050000,
      totalProject: 1,
      costPerHomepass: 1,
    },
    roi: { totalMonthlyRevenue: 1000000, overallBepMonths: 1, overallBepYears: 0.1 },
    powerBudget: {
      totalLossDB: 12,
      linkMarginDB: 16,
      isOk: true,
      breakdown: { seratFeederDB: 0.04, seratDistDB: 0.03 },
    },
  };

  it('updates cable length and cost from the new geometry and keeps the ODP count', () => {
    const reconciled = reconcileEngineering(previous, { feederActualM: 200, distributionActualM: 100 });
    expect(reconciled.ok).toBe(true);
    if (!reconciled.ok) return;
    expect(reconciled.result.cable.breakdown.feederM).toBe(230);
    expect(reconciled.result.cable.breakdown.distributionM).toBe(115);
    expect(reconciled.result.cable.breakdown.dropM).toBe(115);
    expect(reconciled.result.equipment.odp.count).toBe(4);
    expect(reconciled.result.equipment.odp.capacity).toBe(8);
    expect(reconciled.result.homepass.estimated).toBe(20);
    expect(reconciled.result.summary.backboneDistanceM).toBe(400);
    expect(previous.cable.breakdown.feederM).toBe(115);
    expect(reconciled.result.costEstimation.totalProject).toBeGreaterThan(0);
  });

  it('rejects an empty geometry without requiring the previous object to change', () => {
    const reconciled = reconcileEngineering(previous, { feederActualM: 0, distributionActualM: 0 });
    expect(reconciled).toEqual({ ok: false, error: 'Geometri kabel tidak cukup untuk dihitung ulang.' });
    expect(previous.cable.breakdown.feederM).toBe(115);
  });
});
