import { importedPointType, kmzPointPopupHtml, storedPointCoordinate } from './kmzPointPopup';

describe('imported KMZ point inspection', () => {
  it('shows the stored point, not the click offset, with latitude and longitude labeled', () => {
    const html = kmzPointPopupHtml({
      properties: { name: 'OLT / Backbone', description: 'Optical Line Terminal' },
      geometry: { type: 'Point', coordinates: [106.8297, -6.1894] },
      layerName: 'permatrax-ftth-URBAN.kmz',
      click: { lng: 106.9, lat: -6.2 },
    });
    expect(html).toContain('Latitude');
    expect(html).toContain('-6.189400');
    expect(html).toContain('Longitude');
    expect(html).toContain('106.829700');
    expect(html).not.toContain('106.900000');
    expect(html).toContain('Optical Line Terminal');
    expect(html).toContain('permatrax-ftth-URBAN.kmz');
  });

  it('classifies reimported equipment from the exported names', () => {
    expect(importedPointType({ name: 'ODC' })?.label).toBe('Optical Distribution Cabinet');
    expect(importedPointType({ name: 'ODP-2' })?.code).toBe('ODP');
    expect(importedPointType({ name: 'Tiang 4' })?.label).toBe('Pole / Tiang');
    expect(importedPointType({ name: 'HP-1' })?.code).toBe('Homepass');
    expect(importedPointType({ name: 'Closure 1' })?.code).toBe('Closure');
  });

  it('does not invent coordinates when the source point is missing', () => {
    const html = kmzPointPopupHtml({
      properties: { name: 'ODP-UAT-01' },
      geometry: { type: 'Point', coordinates: ['bad', 'data'] },
      layerName: 'uat.kml',
      click: { lng: 106.83, lat: -6.19 },
    });
    expect(html).toContain('Tidak tersedia');
    expect(html).not.toContain('-6.190000');
    expect(storedPointCoordinate({ type: 'Point', coordinates: [106.8303, -6.19] })).toEqual({
      lng: 106.8303,
      lat: -6.19,
    });
  });

  it('picks the MultiPoint vertex nearest the click', () => {
    expect(storedPointCoordinate(
      { type: 'MultiPoint', coordinates: [[106.83, -6.19], [106.84, -6.2]] },
      { lng: 106.839, lat: -6.199 },
    )).toEqual({ lng: 106.84, lat: -6.2 });
  });
});
