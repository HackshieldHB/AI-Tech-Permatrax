import { classifyTowerImport, parseTowerCsv, parseTowerKml } from './ftttTowerImport';

describe('parseTowerCsv', () => {
  it('reads name, coordinates, code, and tower type', () => {
    const parsed = parseTowerCsv('name,latitude,longitude,code,towerType\nAlpha,-6.2,106.8,T-1,SST\n');
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      { name: 'Alpha', latitude: -6.2, longitude: 106.8, code: 'T-1', towerType: 'SST' },
    ]);
  });

  it('rejects a file without the required columns', () => {
    const parsed = parseTowerCsv('nama_saja\nAlpha\n');
    expect(parsed.rows).toEqual([]);
    expect(parsed.errors[0]).toMatch(/name, latitude, longitude/);
  });

  it('keeps valid rows and reports an invalid coordinate', () => {
    const parsed = parseTowerCsv('name,lat,lng\nBaik,-6.2,106.8\nRusak,999,106.8\n');
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.errors[0]).toMatch(/Baris 3/);
  });
});

const SAMPLE_KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <Placemark>
      <name>Alpha</name>
      <ExtendedData>
        <Data name="Tower ID"><value>T-1</value></Data>
        <Data name="Tower Type"><value>SST</value></Data>
      </ExtendedData>
      <Point><coordinates>106.8,-6.2,0</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>Beta</name>
      <description><![CDATA[Tower ID: T-2]]></description>
      <Point><coordinates>106.81,-6.21,0</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>Bukan titik</name>
      <LineString><coordinates>106.8,-6.2 106.9,-6.3</coordinates></LineString>
    </Placemark>
    <Placemark>
      <name>Rusak</name>
      <ExtendedData><Data name="Tower ID"><value>T-9</value></Data></ExtendedData>
      <Point><coordinates>999,-6.2,0</coordinates></Point>
    </Placemark>
  </Document>
</kml>`;

describe('parseTowerKml', () => {
  it('reads point placemarks with longitude first and ignores lines', () => {
    const parsed = parseTowerKml(SAMPLE_KML);
    expect(parsed.rows.map((row) => row.code)).toEqual(['T-1', 'T-2']);
    expect(parsed.rows[0]).toMatchObject({ name: 'Alpha', latitude: -6.2, longitude: 106.8, towerType: 'SST' });
    expect(parsed.rows[1]).toMatchObject({ name: 'Beta', code: 'T-2', latitude: -6.21, longitude: 106.81 });
    expect(parsed.errors[0]).toMatch(/koordinat tidak valid/);
  });

  it('rejects a file that is not KML', () => {
    expect(parseTowerKml('name,latitude\nA,1').rows).toEqual([]);
  });
});

describe('classifyTowerImport', () => {
  it('updates an existing Tower ID and creates a new one without duplicating a repeated id', () => {
    const rows = parseTowerKml(SAMPLE_KML).rows.concat([
      { name: 'Alpha lagi', latitude: -6.25, longitude: 106.85, code: 'T-1' },
    ]);
    const classified = classifyTowerImport(rows, [{ id: 'db-1', code: 'T-1' }]);
    expect(classified.jobs.map((job) => job.kind)).toEqual(['update', 'create']);
    expect(classified.jobs[0].id).toBe('db-1');
    expect(classified.jobs[1].row.code).toBe('T-2');
    expect(classified.errors[0]).toMatch(/T-1/);
  });
});