import { captureSourceData, readGeoJsonSourceData, restoreSourceData, shouldRestoreOnEditExit, shouldRestoreSource } from './editModeGeometry';

describe('edit mode geometry', () => {
  it('copies AI source data so a later mutation does not change the snapshot', () => {
    const feeder = { type: 'Feature', geometry: { type: 'LineString', coordinates: [[106.8, -6.1], [106.9, -6.2]] }, properties: {} };
    const homepass = {
      type: 'FeatureCollection',
      features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [106.81, -6.11] }, properties: { covered: 1 } }],
    };
    const snapshot = captureSourceData((id) => {
      if (id === 'topo-feeder') return feeder;
      if (id === 'topo-homepass') return homepass;
      return null;
    });

    feeder.geometry.coordinates.push([107, -6.3]);
    homepass.features[0].geometry.coordinates[0] = 0;

    expect(snapshot['topo-feeder']).toEqual({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[106.8, -6.1], [106.9, -6.2]] },
      properties: {},
    });
    expect((snapshot['topo-homepass'] as typeof homepass).features[0].geometry.coordinates).toEqual([106.81, -6.11]);
  });

  it('writes the captured coordinates back and ignores sources that were not present', () => {
    const written: Record<string, unknown> = {};
    restoreSourceData(
      {
        'topo-homepass': { type: 'FeatureCollection', features: [] },
      },
      (id, data) => {
        written[id] = data;
      },
    );
    expect(written['topo-homepass']).toEqual({ type: 'FeatureCollection', features: [] });
    expect(written['topo-feeder']).toBeUndefined();
  });

  it('reads geojson source data and skips URL-backed sources', () => {
    expect(readGeoJsonSourceData({ type: 'geojson', serialize: () => ({ data: { type: 'FeatureCollection', features: [] } }) })).toEqual({
      type: 'FeatureCollection',
      features: [],
    });
    expect(readGeoJsonSourceData({ type: 'geojson', serialize: () => ({ data: 'https://example.com/data.json' }), _data: { type: 'FeatureCollection', features: [1] } })).toEqual({
      type: 'FeatureCollection',
      features: [1],
    });
    expect(readGeoJsonSourceData({ type: 'vector' })).toBeNull();
  });

  it('keeps equipment and drop edits when Edit Mode turns off', () => {
    expect(shouldRestoreOnEditExit('topo-homepass')).toBe(true);
    expect(shouldRestoreOnEditExit('topo-odp')).toBe(false);
    expect(shouldRestoreOnEditExit('topo-drop')).toBe(false);
    expect(shouldRestoreOnEditExit('topo-feeder')).toBe(false);
    expect(shouldRestoreOnEditExit('topo-closure')).toBe(false);
  });

  it('does not restore over a source object created by a later calculation', () => {
    const original = { id: 'original' };
    const replacement = { id: 'replacement' };
    expect(shouldRestoreSource(original, original)).toBe(true);
    expect(shouldRestoreSource(original, replacement)).toBe(false);
    expect(shouldRestoreSource(original, undefined)).toBe(false);
  });
});
