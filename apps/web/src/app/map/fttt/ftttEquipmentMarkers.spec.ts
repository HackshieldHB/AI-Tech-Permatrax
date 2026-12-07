import { equipmentDetailLines, equipmentMarkersForRoute, SPLICE_MAP_NOTE } from './ftttEquipmentMarkers';

describe('FTTT equipment markers', () => {
  const route = {
    routeId: 'R1',
    calcStatus: 'current' as const,
    manholes: [[106.8, -6.2], [106.81, -6.21]] as [number, number][],
    handholes: [[106.82, -6.22], [106.83, -6.23]] as [number, number][],
    poles: [[106.84, -6.24]] as [number, number][],
    spliceCount: 6,
  };

  it('labels stored manhole, handhole, and pole coordinates without inventing splice points', () => {
    const markers = equipmentMarkersForRoute(route);
    expect(markers.map((marker) => marker.label)).toEqual(['MH', 'MH', 'HH', 'HH', 'POL']);
    expect(markers.some((marker) => marker.title.toLowerCase().includes('splic'))).toBe(false);
    expect(markers).toHaveLength(route.manholes.length + route.handholes.length + route.poles.length);
    expect(SPLICE_MAP_NOTE).toMatch(/tidak digambar/i);
  });

  it('keeps manholes and handholes distinct when their counts match', () => {
    const markers = equipmentMarkersForRoute(route);
    const manholes = markers.filter((marker) => marker.kind === 'manhole');
    const handholes = markers.filter((marker) => marker.kind === 'handhole');
    expect(manholes).toHaveLength(handholes.length);
    expect(new Set(manholes.map((marker) => marker.label))).not.toEqual(new Set(handholes.map((marker) => marker.label)));
    expect(equipmentDetailLines(manholes[0])[0]).toMatch(/Manhole/);
    expect(equipmentDetailLines(handholes[0])[0]).toMatch(/Handhole/);
  });

  it('hides equipment markers when the selected route calculation is not current', () => {
    expect(equipmentMarkersForRoute({ ...route, calcStatus: 'stale' })).toEqual([]);
    expect(equipmentMarkersForRoute({ ...route, calcStatus: 'failed' })).toEqual([]);
  });

  it('ties each marker to the selected route and its own sequence', () => {
    const [first] = equipmentMarkersForRoute(route);
    expect(first.routeId).toBe('R1');
    expect(first.index).toBe(1);
    expect(first.total).toBe(2);
    expect(equipmentDetailLines(first).join(' ')).toContain('R1');
    expect(equipmentDetailLines(first).join(' ')).not.toContain('R2');
  });
});
