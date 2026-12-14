/** AI topology sources that Edit Mode may hide, but must not rewrite. */
export const EDIT_MODE_PRESERVED_SOURCES = [
  'topo-feeder',
  'topo-distribution',
  'topo-drop',
  'topo-homepass',
  'topo-closure',
  'topo-odc',
  'topo-odp',
  'topo-backbone',
  'topo-tiang',
] as const;

/** Sources edited while Edit Mode is on. Turning Edit Mode off must keep these. */
export const EDIT_IN_PLACE_SOURCES = new Set<string>([
  'topo-feeder',
  'topo-distribution',
  'topo-backbone',
  'topo-odc',
  'topo-odp',
  'topo-drop',
  'topo-drop-focus',
  'topo-tiang',
  'topo-closure',
]);

export function shouldRestoreOnEditExit(sourceId: string): boolean {
  return !EDIT_IN_PLACE_SOURCES.has(sourceId);
}

let editDirty = false;
let editBaseline: Array<[string, unknown]> = [];

export function markEditDirty(): void {
  editDirty = true;
}

export function hasUnsavedEdits(): boolean {
  return editDirty;
}

export function clearEditDirty(): void {
  editDirty = false;
}

export function rememberEditBaseline(entries: Array<[string, unknown]>): void {
  editBaseline = entries.map(([id, data]) => [id, JSON.parse(JSON.stringify(data)) as unknown]);
  editDirty = false;
}

export function restoreRememberedBaseline(write: (id: string, data: unknown) => void): void {
  editBaseline.forEach(([id, data]) => {
    write(id, JSON.parse(JSON.stringify(data)) as unknown);
  });
  editDirty = false;
}

type WorkingDesignBaseline = {
  designId: string | null;
  nodes: Record<string, unknown>;
  edges: Record<string, unknown>;
  sketchTopology: unknown;
};

let workingDesignBaseline: WorkingDesignBaseline | null = null;

export function rememberWorkingDesign(snapshot: WorkingDesignBaseline): void {
  workingDesignBaseline = JSON.parse(JSON.stringify(snapshot)) as WorkingDesignBaseline;
}

export function readWorkingDesignBaseline(): WorkingDesignBaseline | null {
  return workingDesignBaseline
    ? JSON.parse(JSON.stringify(workingDesignBaseline)) as WorkingDesignBaseline
    : null;
}

export type SourceSnapshot = Record<string, unknown>;

export function captureSourceData(read: (id: string) => unknown | null): SourceSnapshot {
  const snapshot: SourceSnapshot = {};
  for (const id of EDIT_MODE_PRESERVED_SOURCES) {
    const data = read(id);
    if (data == null || typeof data === 'string') continue;
    snapshot[id] = JSON.parse(JSON.stringify(data)) as unknown;
  }
  return snapshot;
}

export function restoreSourceData(
  snapshot: SourceSnapshot,
  write: (id: string, data: unknown) => void,
): void {
  for (const [id, data] of Object.entries(snapshot)) {
    write(id, JSON.parse(JSON.stringify(data)) as unknown);
  }
}

/** Restore only when the same source object is still on the map. A new calculation replaces the source. */
export function shouldRestoreSource(snapshotSource: object, currentSource: object | null | undefined): boolean {
  return currentSource != null && currentSource === snapshotSource;
}

/** MapLibre GeoJSONSource may expose data via serialize() or the internal _data field. */
export function readGeoJsonSourceData(source: {
  type?: string;
  serialize?: () => { data?: unknown };
  _data?: unknown;
} | null | undefined): unknown | null {
  if (!source || source.type !== 'geojson') return null;
  const serialized = source.serialize?.();
  const data = serialized && typeof serialized === 'object' && 'data' in serialized
    ? serialized.data
    : source._data;
  if (data == null || typeof data === 'string') return source._data ?? null;
  return data;
}
