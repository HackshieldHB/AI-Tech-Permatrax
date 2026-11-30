import JSZip from 'jszip';
import toGeoJSON from 'togeojson';

type LngLat = [number, number];

export async function kmlTextFromFile(file: File): Promise<string> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.kml')) return file.text();
  if (name.endsWith('.kmz')) return kmlFromKmz(file);
  throw new Error('Format file tidak didukung. Gunakan KMZ atau KML.');
}

export async function polylinesFromKmz(file: File): Promise<LngLat[][]> {
  const kmlText = await kmlTextFromFile(file);
  const dom = new DOMParser().parseFromString(kmlText, 'text/xml');
  if (dom.getElementsByTagName('parsererror').length > 0) {
    throw new Error('File KMZ/KML tidak bisa dibaca.');
  }
  const geo = toGeoJSON.kml(dom) as { features?: Array<{ geometry?: { type?: string; coordinates?: unknown } }> };
  const lines: LngLat[][] = [];
  for (const feature of geo.features ?? []) {
    collectLines(feature.geometry, lines);
  }
  return lines.filter((line) => line.length >= 2);
}

async function kmlFromKmz(file: File): Promise<string> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const kml = Object.values(zip.files).find((entry) => entry.name.toLowerCase().endsWith('.kml') && !entry.dir);
  if (!kml) throw new Error('KMZ tidak berisi file KML.');
  return kml.async('text');
}

function collectLines(geometry: { type?: string; coordinates?: unknown } | undefined, into: LngLat[][]) {
  if (!geometry?.type) return;
  if (geometry.type === 'LineString') {
    const line = asLine(geometry.coordinates);
    if (line.length >= 2) into.push(line);
    return;
  }
  if (geometry.type === 'MultiLineString' && Array.isArray(geometry.coordinates)) {
    for (const part of geometry.coordinates) {
      const line = asLine(part);
      if (line.length >= 2) into.push(line);
    }
  }
}

function asLine(value: unknown): LngLat[] {
  if (!Array.isArray(value)) return [];
  const line: LngLat[] = [];
  for (const point of value) {
    if (!Array.isArray(point) || point.length < 2) continue;
    const lng = Number(point[0]);
    const lat = Number(point[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    line.push([lng, lat]);
  }
  return line;
}
