import type { ParsedExcelRow } from '../types/api.types';

const MASTER_ALIASES: Record<string, string[]> = {
  siteName: ['site name', 'nama site'],
  city: ['city', 'kota', 'kota/kabupaten', 'kota kabupaten'],
  kelurahan: ['kelurahan', 'desa'],
  kecamatan: ['kecamatan'],
  hp: ['hp plan', 'homepass', 'homepas', 'home pass'],
  actualHp: ['actual hp', 'hp aktual', 'hp actual'],
  permit: ['permit status'],
  impl: ['implementation status', 'impl status'],
  pic: ['pic permit'],
  project: ['project type'],
};

function headerName(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function cell(row: unknown[], index: number | undefined): string {
  if (index == null || index < 0) return '';
  const value = row[index];
  if (value == null) return '';
  return String(value).trim();
}

/** Reads 1234, 1.234, and 1,234 as 1234. Blank stays unset. */
export function parseCount(value: unknown): number | undefined {
  if (value == null) return undefined;
  const compact = String(value).trim().replace(/\s/g, '');
  if (!compact) return undefined;
  let normalized = compact;
  if (/^\d{1,3}(\.\d{3})+$/.test(compact)) normalized = compact.replace(/\./g, '');
  else if (/^\d{1,3}(,\d{3})+$/.test(compact)) normalized = compact.replace(/,/g, '');
  else normalized = compact.replace(',', '.');
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.trunc(parsed);
}

function findMasterHeader(raw: unknown[][]): { headerIndex: number; columns: Record<string, number> } {
  const limit = Math.min(raw.length, 15);
  for (let i = 0; i < limit; i++) {
    const row = Array.isArray(raw[i]) ? raw[i] : [];
    const columns: Record<string, number> = {};
    row.forEach((value, col) => {
      const name = headerName(value);
      for (const [key, aliases] of Object.entries(MASTER_ALIASES)) {
        if (aliases.includes(name) && columns[key] == null) columns[key] = col;
      }
    });
    if (columns.siteName != null && columns.city != null && columns.hp != null) {
      return { headerIndex: i, columns };
    }
  }
  throw new Error('Kolom MASTER tidak ditemukan. Wajib ada Site Name, City, dan HP Plan.');
}

export function parseMasterRows(raw: unknown[][]): ParsedExcelRow[] {
  const { headerIndex, columns } = findMasterHeader(raw);
  const rows = raw.slice(headerIndex + 1).flatMap((row) => {
    if (!Array.isArray(row)) return [];
    const siteName = cell(row, columns.siteName);
    const kotaKabupaten = cell(row, columns.city);
    if (!siteName || !kotaKabupaten) return [];
    const kelurahan = cell(row, columns.kelurahan);
    const kecamatan = cell(row, columns.kecamatan);
    const actualHP = parseCount(row[columns.actualHp]);
    return [{
      siteName,
      kotaKabupaten,
      kelurahan: kelurahan || undefined,
      kecamatan: kecamatan || undefined,
      homepasCount: parseCount(row[columns.hp]) ?? 0,
      actualHP,
      permitStatus: cell(row, columns.permit) || undefined,
      implStatus: cell(row, columns.impl) || undefined,
      picPermit: cell(row, columns.pic) || undefined,
      projectType: cell(row, columns.project) || undefined,
      sourceSheet: 'MASTER' as const,
    }];
  });
  if (rows.length === 0) throw new Error('Tidak ada baris data di sheet MASTER.');
  return rows;
}

export function parsePotensialCbnRows(raw: unknown[][]): ParsedExcelRow[] {
  const rows = raw.slice(1).flatMap((row) => {
    if (!Array.isArray(row) || !row[1] || !row[9]) return [];
    return [{
      siteName: String(row[1]).trim(),
      kotaKabupaten: String(row[9]).trim(),
      kecamatan: String(row[10] || '').trim() || undefined,
      kelurahan: String(row[11] || '').trim() || undefined,
      rwCode: String(row[4] || '').trim() || undefined,
      externalCode: String(row[4] || '').trim() || undefined,
      homepasCount: parseCount(row[14]) ?? 0,
      coordinates: String(row[12] || '').trim() || undefined,
      hasExistingFiber: String(row[13] || '').toLowerCase() === 'covered',
      projectType: 'POTENSIAL CBN',
      sourceSheet: 'POTENSIAL_CBN' as const,
    }];
  });
  if (rows.length === 0) throw new Error('Tidak ada baris data di sheet POTENSIAL CBN.');
  return rows;
}
