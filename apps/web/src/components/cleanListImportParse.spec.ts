import { parseCount, parseMasterRows, parsePotensialCbnRows } from './cleanListImportParse';

describe('clean list excel parse', () => {
  it('reads thousand separators as full homepass counts', () => {
    expect(parseCount('1.234')).toBe(1234);
    expect(parseCount('1,234')).toBe(1234);
    expect(parseCount('1234')).toBe(1234);
    expect(parseCount('')).toBeUndefined();
    expect(parseCount('0')).toBe(0);
  });

  it('finds a MASTER header that is not on row 3 and keeps kelurahan empty when the column is absent', () => {
    const rows = parseMasterRows([
      ['Judul laporan'],
      [],
      ['Site Name', 'City', 'HP Plan', 'Actual HP'],
      ['Cluster A', 'Jakarta', '1.234', '10'],
    ]);
    expect(rows).toEqual([
      expect.objectContaining({
        siteName: 'Cluster A',
        kotaKabupaten: 'Jakarta',
        kelurahan: undefined,
        homepasCount: 1234,
        actualHP: 10,
        sourceSheet: 'MASTER',
      }),
    ]);
  });

  it('uses a kelurahan column when the sheet has one', () => {
    const rows = parseMasterRows([
      ['Site Name', 'City', 'Kelurahan', 'Kecamatan', 'HP Plan'],
      ['Cluster B', 'Bandung', 'Sukajadi', 'Sukajadi', '20'],
    ]);
    expect(rows[0].kelurahan).toBe('Sukajadi');
    expect(rows[0].kecamatan).toBe('Sukajadi');
  });

  it('rejects a MASTER sheet that has no required columns', () => {
    expect(() => parseMasterRows([['Nama', 'Lokasi'], ['A', 'B']])).toThrow(/Site Name, City, dan HP Plan/);
  });

  it('rejects a MASTER sheet whose header matches but has no data rows', () => {
    expect(() => parseMasterRows([['Site Name', 'City', 'HP Plan']])).toThrow(/Tidak ada baris data/);
  });

  it('reads a POTENSIAL CBN homepass that uses a thousand separator', () => {
    const row = Array(15).fill('');
    row[1] = 'Site C';
    row[4] = 'RW-01';
    row[9] = 'Depok';
    row[11] = 'Beji';
    row[14] = '2.500';
    const rows = parsePotensialCbnRows([['header'], row]);
    expect(rows[0].homepasCount).toBe(2500);
    expect(rows[0].kelurahan).toBe('Beji');
    expect(rows[0].hasExistingFiber).toBe(false);
  });
});
