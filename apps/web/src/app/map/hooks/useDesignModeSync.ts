import { useEffect } from 'react';
import type { MutableRefObject } from 'react';
import maplibregl from 'maplibre-gl';
import { useCommandStore } from '../../../store/useCommandStore';
import { useDesignStore } from '../../../store/useDesignStore';
import {
  EDIT_MODE_PRESERVED_SOURCES,
  readGeoJsonSourceData,
  rememberEditBaseline,
  rememberWorkingDesign,
  shouldRestoreOnEditExit,
  shouldRestoreSource,
} from '../utils/editModeGeometry';

type SourceSnapshot = {
  source: maplibregl.GeoJSONSource;
  data: unknown;
};

/**
 * Edit Mode previously copied design-store edges onto the AI feeder and
 * distribution sources. Those sources stayed replaced after Edit Mode was
 * turned off, so the original cables did not come back. Manual cables are
 * drawn on draft-edges-layer and are not written here.
 * On exit, the original source data is written back only if that same source
 * is still on the map. A new calculation removes and recreates the source.
 */
export function useDesignModeSync(params: {
  mapRef: MutableRefObject<maplibregl.Map | null>;
  editMode: boolean;
}): void {
  const { mapRef, editMode } = params;

  useEffect(() => {
    if (!editMode) return;
    const map = mapRef.current;
    if (!map) return;

    const snapshot = new Map<string, SourceSnapshot>();
    const entries: Array<[string, unknown]> = [];
    for (const id of EDIT_MODE_PRESERVED_SOURCES) {
      const source = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
      const data = readGeoJsonSourceData(source);
      if (!source || data == null) continue;
      snapshot.set(id, { source, data: JSON.parse(JSON.stringify(data)) as unknown });
      entries.push([id, data]);
    }
    rememberEditBaseline(entries);
    const design = useDesignStore.getState();
    rememberWorkingDesign({
      designId: design.designId,
      nodes: design.nodes,
      edges: design.edges,
      sketchTopology: design.sketchTopology,
    });
    useCommandStore.getState().noteSessionDesign(design.designId);

    return () => {
      const activeMap = mapRef.current;
      if (!activeMap) return;
      snapshot.forEach((saved, id) => {
        if (!shouldRestoreOnEditExit(id)) return;
        const current = activeMap.getSource(id) as maplibregl.GeoJSONSource | undefined;
        if (!shouldRestoreSource(saved.source, current) || !current) return;
        current.setData(saved.data as Parameters<maplibregl.GeoJSONSource['setData']>[0]);
      });
    };
  }, [editMode, mapRef]);
}
