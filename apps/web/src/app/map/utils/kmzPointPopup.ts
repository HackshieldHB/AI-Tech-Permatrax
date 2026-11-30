import { classifyNetworkObject } from './geojsonMapper';

export type LngLat = { lng: number; lat: number };

const TYPE_LABEL: Record<string, string> = {
  OLT: 'Optical Line Terminal',
  ODC: 'Optical Distribution Cabinet',
  ODP: 'Optical Distribution Point',
  Closure: 'Closure',
  Homepass: 'Homepass',
  Pole: 'Pole / Tiang',
};

export function escapePopupText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function asNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function pair(value: unknown): LngLat | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const lng = asNumber(value[0]);
  const lat = asNumber(value[1]);
  if (lng == null || lat == null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lng, lat };
}

/** The equipment coordinate stored on the feature. A click offset is not used. */
export function storedPointCoordinate(
  geometry: { type?: string; coordinates?: unknown } | null | undefined,
  click?: LngLat,
): LngLat | null {
  if (!geometry) return null;
  if (geometry.type === 'Point') return pair(geometry.coordinates);
  if (geometry.type !== 'MultiPoint' || !Array.isArray(geometry.coordinates)) return null;
  const points = geometry.coordinates.map(pair).filter((point): point is LngLat => point != null);
  if (points.length === 0) return null;
  if (!click) return points[0];
  return points.reduce((best, point) => {
    const bestD = (best.lng - click.lng) ** 2 + (best.lat - click.lat) ** 2;
    const nextD = (point.lng - click.lng) ** 2 + (point.lat - click.lat) ** 2;
    return nextD < bestD ? point : best;
  });
}

export function importedPointType(props: Record<string, unknown> | null | undefined): { code: string; label: string } | null {
  const named = classifyNetworkObject(props, 'Point');
  if (named && named !== 'Kabel') return { code: named, label: TYPE_LABEL[named] ?? named };
  const hay = `${props?.name ?? ''} ${props?.Name ?? ''} ${props?.description ?? ''} ${props?.__objType ?? ''}`.toLowerCase();
  if (/\btiang\b|\bpole\b/.test(hay)) return { code: 'Pole', label: TYPE_LABEL.Pole };
  return null;
}

export function kmzPointPopupHtml(args: {
  properties: Record<string, unknown> | null | undefined;
  geometry: { type?: string; coordinates?: unknown } | null | undefined;
  layerName: string;
  click?: LngLat;
}): string {
  const props = args.properties ?? {};
  const name = String(props.name ?? props.Name ?? props.description ?? 'KMZ Point');
  const description = props.description != null ? String(props.description) : '';
  const kind = importedPointType(props);
  const point = storedPointCoordinate(args.geometry, args.click);
  const coordinateRow = point
    ? `<tr><td style="color:#6B7280;padding:2px 8px 2px 0">Latitude</td><td style="font-weight:600">${point.lat.toFixed(6)}</td></tr>
       <tr><td style="color:#6B7280;padding:2px 8px 2px 0">Longitude</td><td style="font-weight:600">${point.lng.toFixed(6)}</td></tr>`
    : `<tr><td style="color:#6B7280;padding:2px 8px 2px 0">Koordinat</td><td style="font-weight:600">Tidak tersedia</td></tr>`;
  return `<div style="font-family:sans-serif;padding:6px;min-width:180px">
    <div style="font-weight:700;font-size:13px;color:#111;margin-bottom:4px">${escapePopupText(name)}</div>
    ${kind ? `<div style="font-size:11px;color:#374151;margin-bottom:4px">${escapePopupText(kind.label)}</div>` : ''}
    ${description && description !== name ? `<div style="font-size:11px;color:#6B7280;margin-bottom:4px">${escapePopupText(description)}</div>` : ''}
    <table style="width:100%;border-collapse:collapse;font-size:11px">${coordinateRow}
      <tr><td style="color:#6B7280;padding:2px 8px 2px 0">Layer</td><td style="font-weight:600">${escapePopupText(args.layerName)}</td></tr>
    </table>
  </div>`;
}
