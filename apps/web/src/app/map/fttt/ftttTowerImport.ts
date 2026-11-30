const TOWER_TYPES = new Set(['SST', 'MONOPOLE', 'MCV']);

export type TowerImportRow = {
  name: string;
  latitude: number;
  longitude: number;
  code?: string;
  towerType?: 'SST' | 'MONOPOLE' | 'MCV';
  notes?: string;
};

export type TowerImportJob = {
  kind: 'create' | 'update';
  id?: string;
  row: TowerImportRow;
};

export type TowerImportParse = {
  rows: TowerImportRow[];
  errors: string[];
};

function splitCsv(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (const char of line) {
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === ',' && !quoted) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function headerKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, '');
}

/** CSV columns: name, latitude, longitude. code and towerType are optional. */
export function parseTowerCsv(text: string): TowerImportParse {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) {
    return { rows: [], errors: ['File tidak berisi baris data. Kolom wajib: name, latitude, longitude.'] };
  }
  const header = splitCsv(lines[0]).map(headerKey);
  const find = (...names: string[]) => header.findIndex((cell) => names.includes(cell));
  const nameIndex = find('name', 'nama', 'towername');
  const latIndex = find('latitude', 'lat');
  const lngIndex = find('longitude', 'lng', 'lon', 'long');
  const codeIndex = find('code', 'kode', 'towerid', 'towercode');
  const typeIndex = find('towertype', 'type', 'tipe');
  if (nameIndex < 0 || latIndex < 0 || lngIndex < 0) {
    return { rows: [], errors: ['Kolom wajib: name, latitude, longitude.'] };
  }

  const rows: TowerImportRow[] = [];
  const errors: string[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    const cells = splitCsv(lines[index]);
    const name = cells[nameIndex] ?? '';
    const latitude = Number(cells[latIndex] ?? '');
    const longitude = Number(cells[lngIndex] ?? '');
    const code = codeIndex >= 0 ? (cells[codeIndex] ?? '') : '';
    const towerType = typeIndex >= 0 ? (cells[typeIndex] ?? '').toUpperCase() : '';
    const problems: string[] = [];
    if (!name) problems.push('nama kosong');
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) problems.push('latitude tidak valid');
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) problems.push('longitude tidak valid');
    if (towerType && !TOWER_TYPES.has(towerType)) problems.push('tipe tower tidak dikenal');
    if (problems.length > 0) {
      errors.push(`Baris ${index + 1}: ${problems.join(', ')}`);
      continue;
    }
    rows.push({
      name,
      latitude,
      longitude,
      ...(code ? { code } : {}),
      ...(towerType ? { towerType: towerType as TowerImportRow['towerType'] } : {}),
    });
  }
  if (rows.length === 0 && errors.length === 0) {
    errors.push('Tidak ada baris tower yang bisa dibaca.');
  }
  return { rows, errors };
}

const CODE_KEYS = ['towerid', 'towercode', 'towerkode', 'siteid', 'kode', 'code', 'id'];
const NAME_KEYS = ['towername', 'nama', 'name'];
const TYPE_KEYS = ['towertype', 'type', 'tipe'];
const NOTE_KEYS = ['notes', 'note', 'catatan', 'keterangan'];

function decodeXml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, digits: string) => String.fromCharCode(Number(digits)))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function eachMatch(text: string, pattern: RegExp, visit: (match: RegExpExecArray) => void) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
  const expression = new RegExp(pattern.source, flags);
  let match: RegExpExecArray | null = expression.exec(text);
  while (match) {
    visit(match);
    match = expression.exec(text);
  }
}

function pick(fields: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const value = fields[key];
    if (value) return value;
  }
  return '';
}

function extendedFields(placemark: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const patterns = [
    /<(?:[\w-]+:)?Data\b[^>]*\bname="([^"]+)"[^>]*>[\s\S]*?<(?:[\w-]+:)?value>([\s\S]*?)<\/(?:[\w-]+:)?value>/gi,
    /<(?:[\w-]+:)?SimpleData\b[^>]*\bname="([^"]+)"[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?SimpleData>/gi,
  ];
  for (const pattern of patterns) {
    eachMatch(placemark, pattern, (match) => {
      const key = headerKey(decodeXml(match[1]));
      const value = decodeXml(match[2]);
      if (key && value && !fields[key]) fields[key] = value;
    });
  }
  const description = placemark.match(/<(?:[\w-]+:)?description\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?description>/i);
  if (!description) return fields;
  const html = description[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const rowPattern = /<tr\b[^>]*>[\s\S]*?<td\b[^>]*>([\s\S]*?)<\/td>[\s\S]*?<td\b[^>]*>([\s\S]*?)<\/td>/gi;
  eachMatch(html, rowPattern, (match) => {
    const key = headerKey(decodeXml(match[1]));
    const value = decodeXml(match[2]);
    if (key && value && !fields[key]) fields[key] = value;
  });
  const text = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '');
  for (const line of text.split(/\r?\n/)) {
    const pair = line.match(/^\s*([^:]{2,40}):\s*(.+?)\s*$/);
    if (!pair) continue;
    const key = headerKey(pair[1]);
    const value = decodeXml(pair[2]);
    if (key && value && !fields[key]) fields[key] = value;
  }
  return fields;
}

function placemarkName(placemark: string): string {
  const match = placemark.match(/<(?:[\w-]+:)?name\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?name>/i);
  return match ? decodeXml(match[1]) : '';
}

function placemarkPoint(placemark: string): { lng: number; lat: number } | null {
  const point = placemark.match(/<(?:[\w-]+:)?Point\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?Point>/i);
  if (!point) return null;
  const coordinates = point[1].match(/<(?:[\w-]+:)?coordinates>\s*([^<\s]+)/i);
  if (!coordinates) return { lng: Number.NaN, lat: Number.NaN };
  const [lngRaw, latRaw] = coordinates[1].split(',');
  return { lng: Number(lngRaw), lat: Number(latRaw) };
}

/**
 * KMZ/KML tower points.
 * Tower ID comes from ExtendedData (or a description field) named Tower ID, code, or kode.
 * Placemark name is the tower name. Point coordinates are longitude, latitude.
 * A second row with the same Tower ID is rejected here so the caller can update the first match only.
 */
export function parseTowerKml(text: string): TowerImportParse {
  const source = text.replace(/^\uFEFF/, '');
  if (!/<(?:[\w-]+:)?kml\b|<(?:[\w-]+:)?Placemark\b/i.test(source)) {
    return { rows: [], errors: ['File bukan KMZ/KML tower.'] };
  }
  const placemarks: RegExpExecArray[] = [];
  eachMatch(source, /<(?:[\w-]+:)?Placemark\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?Placemark>/gi, (match) => {
    placemarks.push(match);
  });
  if (placemarks.length === 0) {
    return { rows: [], errors: ['Tidak ada Placemark di file KMZ/KML.'] };
  }

  const rows: TowerImportRow[] = [];
  const errors: string[] = [];
  let pointCount = 0;
  placemarks.forEach((match, index) => {
    const body = match[1];
    const point = placemarkPoint(body);
    if (!point) return;
    pointCount += 1;
    const label = `Placemark ${index + 1}`;
    const fields = extendedFields(body);
    const name = placemarkName(body) || pick(fields, NAME_KEYS);
    const code = pick(fields, CODE_KEYS);
    const towerType = pick(fields, TYPE_KEYS).toUpperCase();
    const notes = pick(fields, NOTE_KEYS);
    const problems: string[] = [];
    if (!name && !code) problems.push('nama dan Tower ID kosong');
    if (!code) problems.push('Tower ID wajib');
    if (!Number.isFinite(point.lat) || point.lat < -90 || point.lat > 90 || !Number.isFinite(point.lng) || point.lng < -180 || point.lng > 180) {
      problems.push('koordinat tidak valid');
    }
    if (towerType && !TOWER_TYPES.has(towerType)) problems.push('tipe tower tidak dikenal');
    if (problems.length > 0) {
      errors.push(`${label}: ${problems.join(', ')}`);
      return;
    }
    rows.push({
      name: name || code,
      latitude: point.lat,
      longitude: point.lng,
      code,
      ...(towerType ? { towerType: towerType as TowerImportRow['towerType'] } : {}),
      ...(notes ? { notes } : {}),
    });
  });
  if (pointCount === 0) {
    errors.push('Tidak ada titik tower (Point) di file KMZ/KML.');
  }
  return { rows, errors };
}

/** Create when Tower ID is new, update when it already exists, and skip a repeated Tower ID in the same file. */
export function classifyTowerImport(
  rows: TowerImportRow[],
  existing: Array<{ id: string; code: string | null }>,
): { jobs: TowerImportJob[]; errors: string[] } {
  const byCode = new Map<string, string>();
  for (const tower of existing) {
    const code = tower.code?.trim();
    if (code && !byCode.has(code)) byCode.set(code, tower.id);
  }
  const seen = new Set<string>();
  const jobs: TowerImportJob[] = [];
  const errors: string[] = [];
  for (const row of rows) {
    const code = row.code?.trim() ?? '';
    if (!code) {
      errors.push(`${row.name}: Tower ID wajib untuk import KMZ/KML.`);
      continue;
    }
    if (seen.has(code)) {
      errors.push(`Tower ID "${code}" muncul lebih dari sekali. Entri berikutnya diabaikan.`);
      continue;
    }
    seen.add(code);
    const id = byCode.get(code);
    if (id) jobs.push({ kind: 'update', id, row: { ...row, code } });
    else jobs.push({ kind: 'create', row: { ...row, code } });
  }
  return { jobs, errors };
}
