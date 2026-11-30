export type EquipmentKind = 'manhole' | 'handhole' | 'pole';

export type EquipmentMarker = {
  kind: EquipmentKind;
  label: 'MH' | 'HH' | 'POL';
  title: string;
  index: number;
  total: number;
  coordinates: [number, number];
  routeId: string;
};

const META: Record<EquipmentKind, { label: EquipmentMarker['label']; title: string; color: string; radius: string }> = {
  manhole: { label: 'MH', title: 'MH — Manhole', color: '#7C3AED', radius: '3px' },
  handhole: { label: 'HH', title: 'HH — Handhole', color: '#0891B2', radius: '999px' },
  pole: { label: 'POL', title: 'POL — Tiang', color: '#4B5563', radius: '2px' },
};

export const SPLICE_MAP_NOTE =
  'Splicing tidak punya koordinat sendiri. Jumlah sambungan dihitung dari manhole dan kedua ujung tower, jadi tidak digambar sebagai titik di peta.';

type RouteEquipment = {
  routeId: string;
  calcStatus?: string;
  manholes?: [number, number][];
  handholes?: [number, number][];
  poles?: [number, number][];
  spliceCount?: number;
};

/** Markers for one selected route. Splice counts are never turned into coordinates. */
export function equipmentMarkersForRoute(route: RouteEquipment | null | undefined): EquipmentMarker[] {
  if (!route) return [];
  if (route.calcStatus === 'stale' || route.calcStatus === 'failed') return [];
  const groups: Array<[EquipmentKind, [number, number][] | undefined]> = [
    ['manhole', route.manholes],
    ['handhole', route.handholes],
    ['pole', route.poles],
  ];
  const markers: EquipmentMarker[] = [];
  for (const [kind, points] of groups) {
    const list = points ?? [];
    list.forEach((coordinates, index) => {
      if (!Array.isArray(coordinates) || coordinates.length < 2) return;
      if (!Number.isFinite(coordinates[0]) || !Number.isFinite(coordinates[1])) return;
      markers.push({
        kind,
        label: META[kind].label,
        title: META[kind].title,
        index: index + 1,
        total: list.length,
        coordinates: [coordinates[0], coordinates[1]],
        routeId: route.routeId,
      });
    });
  }
  return markers;
}

export function equipmentDetailLines(marker: EquipmentMarker): string[] {
  const lines = [
    marker.title,
    `Urutan ${marker.index} dari ${marker.total} pada ${marker.routeId}`,
    `Koordinat ${marker.coordinates[0].toFixed(6)}, ${marker.coordinates[1].toFixed(6)}`,
    'Posisi mengikuti jarak parameter pada geometri jalur ini, bukan survei lapangan.',
  ];
  if (marker.kind === 'manhole') {
    lines.push('Splicing dihitung per manhole dan tidak digambar sebagai titik terpisah.');
  }
  return lines;
}

export function createEquipmentElement(marker: EquipmentMarker): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.title = marker.title;
  el.setAttribute('aria-label', `${marker.title}, ${marker.index} dari ${marker.total}, jalur ${marker.routeId}`);
  el.style.border = '2px solid #ffffff';
  el.style.background = META[marker.kind].color;
  el.style.color = '#ffffff';
  el.style.fontWeight = '800';
  el.style.fontFamily = 'inherit';
  el.style.lineHeight = '1';
  el.style.padding = '0';
  el.style.boxShadow = '0 1px 2px rgba(0,0,0,0.35)';
  el.style.cursor = 'pointer';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  if (marker.kind === 'pole') {
    el.textContent = '';
    el.style.width = '12px';
    el.style.height = '12px';
    el.style.borderRadius = '1px';
    el.style.clipPath = 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)';
    el.style.border = '0';
  } else {
    el.textContent = marker.label;
    el.style.fontSize = '9px';
    el.style.minWidth = '22px';
    el.style.height = '18px';
    el.style.padding = '0 3px';
    el.style.borderRadius = META[marker.kind].radius;
  }
  return el;
}
