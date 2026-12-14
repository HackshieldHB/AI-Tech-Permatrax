import {
  distinctLngLats,
  equipmentMoveFeatures,
  dropFocusParts,
  isContinuousRouteChain,
  joinRouteToEndpoints,
  pointInsideBuildingExtent,
  reattachBranchEnd,
  reconcileEngineering,
  reconcileMovedLine,
  retargetLineEnd,
  restoreLockedPrefix,
  roadAccessPoint,
  sharedHomepassRouteFeatures,
  measureCableGeometry,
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

  it('reaches the equipment and keeps a far road end as its own vertex', () => {
    const far: [number, number] = [106.9, -6.3];
    const joined = joinRouteToEndpoints([start, mid, far], start, end, 80);
    expect(joined.endConnected).toBe(false);
    expect(joined.coordinates[1]).toEqual(mid);
    expect(joined.coordinates[2]).toEqual(far);
    expect(joined.coordinates[3]).toEqual(end);
  });
});

describe('shared homepass road routes', () => {
  it('keeps one shared road segment and a branch that ends on each homepass', () => {
    const odp: [number, number] = [106.8, -6.2];
    const mid: [number, number] = [106.801, -6.2];
    const accessA: [number, number] = [106.801, -6.2004];
    const accessB: [number, number] = [106.8015, -6.2];
    const houseA: [number, number] = [106.801, -6.2008];
    const houseB: [number, number] = [106.8019, -6.2];
    const drawn = sharedHomepassRouteFeatures([
      { homepass: houseA, road: [odp, mid, accessA], fallback: false },
      { homepass: houseB, road: [odp, mid, accessB], fallback: false },
    ]);
    const shared = drawn.corridor.filter((segment) => segment.coordinates[0][0] === odp[0] && segment.coordinates[1][0] === mid[0]);
    expect(shared).toHaveLength(1);
    expect(drawn.corridor).toHaveLength(3);
    expect(drawn.branches).toEqual([[accessA, houseA], [accessB, houseB]]);
    expect(drawn.branches[0][1]).toEqual(houseA);
    expect(drawn.corridor[0].odpIndex).toBe(1);
  });

  it('keeps the ODP color on the first shared road segment', () => {
    const drawn = sharedHomepassRouteFeatures([
      { homepass: [106.802, -6.201], road: [[106.8, -6.2], [106.801, -6.2]], fallback: false, odpIndex: 2 },
      { homepass: [106.802, -6.202], road: [[106.8, -6.2], [106.801, -6.2]], fallback: false, odpIndex: 3 },
    ]);
    expect(drawn.corridor).toHaveLength(1);
    expect(drawn.corridor[0].odpIndex).toBe(2);
  });
});

describe('drop focus', () => {
  it('draws the road and a short branch, and skips the branch when the route already ends on the house', () => {
    const house: [number, number] = [106.802, -6.201];
    const access: [number, number] = [106.801, -6.2005];
    const focused = dropFocusParts({ homepass: house, road: [[106.8, -6.2], access], fallback: false, odpIndex: 1 });
    expect(focused.branch).toEqual([access, house]);
    const straight = dropFocusParts({ homepass: house, road: [[106.8, -6.2], house], fallback: true });
    expect(straight.branch).toBeNull();
  });
});

describe('equipment cable ends', () => {
  it('moves only the endpoint that already belongs to the equipment', () => {
    const line: [number, number][] = [[106.8, -6.2], [106.801, -6.201], [106.802, -6.202]];
    const moved = retargetLineEnd(line, [106.8, -6.2], [106.803, -6.203]);
    expect(moved?.[0]).toEqual([106.803, -6.203]);
    expect(moved?.[2]).toEqual([106.802, -6.202]);
    expect(retargetLineEnd(line, [107, -7], [106.9, -6.9])).toBeNull();
  });
});

describe('road access point', () => {
  it('uses the route end next to the homepass when the route is stored in reverse', () => {
    const odp: [number, number] = [106.8, -6.2];
    const house: [number, number] = [106.802, -6.201];
    const access = roadAccessPoint([house, [106.801, -6.2005], odp], house);
    expect(access).toEqual(house);
  });
});

describe('distribution chains', () => {
  const odc: [number, number] = [106.8, -6.2];
  const odpA: [number, number] = [106.801, -6.201];
  const odpB: [number, number] = [106.802, -6.202];

  it('accepts one cascade and rejects a second branch that restarts at the ODC', () => {
    expect(isContinuousRouteChain([[odc, odpA], [odpA, odpB]])).toBe(true);
    expect(isContinuousRouteChain([[odc, odpA], [odc, odpB]])).toBe(false);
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

  it('counts a manual feeder when the AI feeder is gone and keeps that length in the narrative', () => {
    const measured = measureCableGeometry({
      feeder: [],
      distribution: [[[106.8, -6.2], [106.81, -6.21]]],
      designFeeders: [],
      designDistribution: [],
      sketchFeeders: [[[106.8, -6.2], [106.802, -6.201]]],
    });
    expect(measured.feederActualM).toBeGreaterThan(0);
    const reconciled = reconcileEngineering({
      ...previous,
      topology: { segments: [{ name: '2. OLT → ODC (Feeder)', distance: '115m (inc. buffer 15%)' }] },
      recommendations: [{ title: 'Kabel: Feeder', detail: 'Feeder 115m (tipe). Distribusi 115m (tipe). Drop 115m (tipe). Total dengan buffer 15%: 0.35 km.' }],
      installation: { sequence: [{ tasks: ['Jarak: 115m', 'Tarik kabel distribusi 115m'] }] },
    }, measured);
    expect(reconciled.ok).toBe(true);
    if (!reconciled.ok) return;
    expect(reconciled.result.cable.breakdown.feederM).toBe(Math.round(measured.feederActualM * 1.15));
    expect(reconciled.result.topology.segments[0].distance).toContain(String(reconciled.result.cable.breakdown.feederM));
    expect(reconciled.result.recommendations[0].detail).toContain(`Feeder ${reconciled.result.cable.breakdown.feederM}m`);
    expect(reconciled.result.installation.sequence[0].tasks[0]).toBe(`Jarak: ${reconciled.result.cable.breakdown.feederM}m`);
  });
});

describe('equipment movement keeps one object and the far end', () => {
  const olt: [number, number] = [106.8, -6.2];
  const moved: [number, number] = [106.801, -6.201];
  const odc: [number, number] = [106.81, -6.21];
  const road: [number, number] = [106.805, -6.205];
  const house: [number, number] = [106.812, -6.212];

  it('replaces the connected end with the road route and leaves the far end in place', () => {
    const movedLine = reconcileMovedLine([olt, road, odc], olt, moved, [moved, [106.803, -6.203], odc], { fallback: false });
    expect(movedLine?.fallback).toBe(false);
    expect(movedLine?.coordinates[0]).toEqual(moved);
    expect(movedLine?.coordinates[movedLine.coordinates.length - 1]).toEqual(odc);
    expect(movedLine?.coordinates).not.toEqual([moved, road, odc]);
  });

  it('does not turn a straight fallback into a validated road route', () => {
    const movedLine = reconcileMovedLine([olt, odc], olt, moved, [moved, odc], { fallback: true });
    expect(movedLine?.fallback).toBe(true);
    expect(movedLine?.coordinates[0]).toEqual(moved);
    expect(movedLine?.coordinates[movedLine.coordinates.length - 1]).toEqual(odc);
  });

  it('keeps manual intermediate vertices and ignores an unrelated cable', () => {
    const manual = reconcileMovedLine([olt, road, odc], olt, moved, null, { manual: true });
    expect(manual?.coordinates).toEqual([moved, road, odc]);
    expect(reconcileMovedLine([road, odc], olt, moved, [moved, odc])).toBeNull();
  });

  it('moves the branch end onto the new road access and keeps the homepass coordinate', () => {
    const branch = reattachBranchEnd([olt, house], olt, road);
    expect(branch?.[0]).toEqual(road);
    expect(branch?.[1]).toEqual(house);
  });

  it('keeps the road when routing falls back and marks only the new hop as unvalidated', () => {
    const parts = equipmentMoveFeatures([olt, road, odc], olt, moved, [moved, odc], { fallback: true });
    expect(parts?.some((part) => part.straight)).toBe(true);
    expect(parts?.find((part) => !part.straight)?.coordinates).toEqual([olt, road, odc]);
  });

  it('counts the moved equipment once when the old pin is updated to the same place', () => {
    expect(distinctLngLats([moved, moved]).length).toBe(1);
    expect(distinctLngLats([olt, moved]).length).toBe(2);
  });
});
