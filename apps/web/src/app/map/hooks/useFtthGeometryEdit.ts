import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import maplibregl from 'maplibre-gl';
import { useDesignStore } from '../../../store/useDesignStore';
import { readGeoJsonSourceData } from '../utils/editModeGeometry';
import { haversineMeters } from '../utils/ftthGeometry';
import type { LastRenderedGeometry } from './useTopologyRender';

type LngLat = [number, number];

function asLine(data: unknown): LngLat[] | null {
  const feature = data as { geometry?: { type?: string; coordinates?: unknown } } | null;
  if (feature?.geometry?.type !== 'LineString' || !Array.isArray(feature.geometry.coordinates)) return null;
  const line = feature.geometry.coordinates.filter(
    (point): point is LngLat => Array.isArray(point) && point.length >= 2,
  );
  return line.length >= 2 ? line.map((point) => [Number(point[0]), Number(point[1])]) : null;
}

function asLines(data: unknown): LngLat[][] {
  const collection = data as { features?: Array<{ geometry?: { type?: string; coordinates?: unknown } }> } | null;
  const features = collection?.features ?? [];
  return features.flatMap((feature) => {
    if (feature.geometry?.type !== 'LineString' || !Array.isArray(feature.geometry.coordinates)) return [];
    const line = feature.geometry.coordinates.filter(
      (point): point is LngLat => Array.isArray(point) && point.length >= 2,
    );
    return line.length >= 2 ? [line.map((point) => [Number(point[0]), Number(point[1])] as LngLat)] : [];
  });
}

function pointFeature(coordinates: LngLat) {
  return {
    type: 'Feature' as const,
    geometry: { type: 'Point' as const, coordinates },
    properties: { label: 'OLT' },
  };
}

function lineFeature(coordinates: LngLat[]) {
  return {
    type: 'Feature' as const,
    geometry: { type: 'LineString' as const, coordinates },
    properties: {},
  };
}

/**
 * Edit the rendered OLT and the feeder or distribution vertex the user selects.
 * A move updates that object and the feeder endpoint that already belongs to the OLT.
 */
export function useFtthGeometryEdit(params: {
  mapRef: MutableRefObject<maplibregl.Map | null>;
  editMode: boolean;
  topologyRendered: boolean;
  patchRenderedGeometry: (patch: Partial<NonNullable<LastRenderedGeometry>>) => void;
  setCalcStale: (stale: boolean) => void;
  setBackbonePoint: (point: LngLat) => void;
}): void {
  const { mapRef, editMode, topologyRendered, patchRenderedGeometry, setCalcStale, setBackbonePoint } = params;
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const oltMarkerRef = useRef<maplibregl.Marker | null>(null);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !editMode) return;

    const clearVertexMarkers = () => {
      markersRef.current.forEach((marker) => marker.remove());
      markersRef.current = [];
    };

    const writeFeeder = (coordinates: LngLat[]) => {
      const source = map.getSource('topo-feeder') as maplibregl.GeoJSONSource | undefined;
      source?.setData(lineFeature(coordinates));
      patchRenderedGeometry({ feederCoords: coordinates });
      setCalcStale(true);
    };

    const writeDistribution = (lines: LngLat[][], index: number, coordinates: LngLat[]) => {
      const next = lines.map((line, lineIndex) => (lineIndex === index ? coordinates : line));
      const source = map.getSource('topo-distribution') as maplibregl.GeoJSONSource | undefined;
      source?.setData({
        type: 'FeatureCollection',
        features: next.map((line, lineIndex) => ({
          type: 'Feature' as const,
          geometry: { type: 'LineString' as const, coordinates: line },
          properties: { segmentIndex: lineIndex + 1, isCascade: true },
        })),
      });
      patchRenderedGeometry({ distRoutes: next });
      setCalcStale(true);
    };

    const showVertices = (kind: 'feeder' | 'distribution', index: number) => {
      clearVertexMarkers();
      const feeder = asLine(readGeoJsonSourceData(map.getSource('topo-feeder')));
      const distribution = asLines(readGeoJsonSourceData(map.getSource('topo-distribution')));
      const line = kind === 'feeder' ? feeder : distribution[index];
      if (!line) return;
      markersRef.current = line.map((coordinates, vertexIndex) => {
        const el = document.createElement('div');
        el.textContent = 'V';
        el.title = 'Vertex edit geometri, bukan peralatan';
        el.style.cssText = 'width:16px;height:16px;border-radius:3px;background:#fff;color:#111827;border:2px solid #111827;font-size:10px;font-weight:800;display:flex;align-items:center;justify-content:center;cursor:grab;';
        const marker = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(coordinates).addTo(map);
        marker.on('dragend', () => {
          const latest = kind === 'feeder'
            ? asLine(readGeoJsonSourceData(map.getSource('topo-feeder')))
            : asLines(readGeoJsonSourceData(map.getSource('topo-distribution')))[index];
          if (!latest) return;
          const ll = marker.getLngLat();
          const updated = latest.map((point, pointIndex) => pointIndex === vertexIndex ? [ll.lng, ll.lat] as LngLat : point);
          if (kind === 'feeder') writeFeeder(updated);
          else writeDistribution(asLines(readGeoJsonSourceData(map.getSource('topo-distribution'))), index, updated);
        });
        el.addEventListener('click', (event) => {
          event.stopPropagation();
          const onKey = (keyEvent: KeyboardEvent) => {
            if (keyEvent.key !== 'Delete' && keyEvent.key !== 'Backspace') return;
            const target = keyEvent.target as HTMLElement | null;
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
            const latest = kind === 'feeder'
              ? asLine(readGeoJsonSourceData(map.getSource('topo-feeder')))
              : asLines(readGeoJsonSourceData(map.getSource('topo-distribution')))[index];
            if (!latest || latest.length <= 2) return;
            keyEvent.preventDefault();
            const updated = latest.filter((_, pointIndex) => pointIndex !== vertexIndex);
            if (kind === 'feeder') writeFeeder(updated);
            else writeDistribution(asLines(readGeoJsonSourceData(map.getSource('topo-distribution'))), index, updated);
            showVertices(kind, index);
            window.removeEventListener('keydown', onKey);
          };
          window.addEventListener('keydown', onKey, { once: true });
        });
        return marker;
      });
    };

    const onLineClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (useDesignStore.getState().activeTool) return;
      const layer = event.features?.[0]?.layer?.id;
      if (layer === 'topo-feeder-line') {
        event.preventDefault();
        showVertices('feeder', 0);
        return;
      }
      if (layer === 'topo-dist-line' || layer === 'topo-dist-line-straight') {
        event.preventDefault();
        const segment = Number(event.features?.[0]?.properties?.segmentIndex ?? 1) - 1;
        showVertices('distribution', Math.max(0, segment));
      }
    };

    const olt = readGeoJsonSourceData(map.getSource('topo-backbone')) as { geometry?: { coordinates?: number[] } } | null;
    const oltCoords = olt?.geometry?.coordinates;
    if (Array.isArray(oltCoords) && oltCoords.length >= 2) {
      const el = document.createElement('div');
      el.title = 'OLT';
      el.style.cssText = 'width:18px;height:18px;border-radius:50%;background:#1D4ED8;border:3px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.35);cursor:grab;';
      const marker = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([oltCoords[0], oltCoords[1]])
        .addTo(map);
      oltMarkerRef.current = marker;
      let attachedEnd: 'start' | 'end' | null = null;
      marker.on('dragstart', () => {
        const at = marker.getLngLat();
        const feeder = asLine(readGeoJsonSourceData(map.getSource('topo-feeder')));
        if (!feeder) {
          attachedEnd = null;
          return;
        }
        const startGap = haversineMeters(feeder[0][1], feeder[0][0], at.lat, at.lng);
        const endGap = haversineMeters(feeder[feeder.length - 1][1], feeder[feeder.length - 1][0], at.lat, at.lng);
        if (startGap <= endGap && startGap <= 80) attachedEnd = 'start';
        else if (endGap <= 80) attachedEnd = 'end';
        else attachedEnd = null;
      });
      marker.on('dragend', () => {
        const at = marker.getLngLat();
        const to: LngLat = [at.lng, at.lat];
        const source = map.getSource('topo-backbone') as maplibregl.GeoJSONSource | undefined;
        source?.setData(pointFeature(to));
        const feeder = asLine(readGeoJsonSourceData(map.getSource('topo-feeder')));
        if (feeder && attachedEnd) {
          const updated = feeder.map((point) => [point[0], point[1]] as LngLat);
          if (attachedEnd === 'start') updated[0] = to;
          else updated[updated.length - 1] = to;
          writeFeeder(updated);
        }
        patchRenderedGeometry({ oltCoords: to });
        setBackbonePoint(to);
        setCalcStale(true);
      });
    }

    for (const layerId of ['topo-feeder-line', 'topo-dist-line', 'topo-dist-line-straight']) {
      if (map.getLayer(layerId)) map.on('click', layerId, onLineClick);
    }

    return () => {
      clearVertexMarkers();
      oltMarkerRef.current?.remove();
      oltMarkerRef.current = null;
      for (const layerId of ['topo-feeder-line', 'topo-dist-line', 'topo-dist-line-straight']) {
        if (map.getLayer(layerId)) map.off('click', layerId, onLineClick);
      }
    };
  }, [editMode, mapRef, patchRenderedGeometry, setBackbonePoint, setCalcStale, topologyRendered]);
}
