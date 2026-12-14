import { useEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import maplibregl from 'maplibre-gl';
import { toast } from 'sonner';
import { API_BASE } from '../../../lib/api';
import { useAuthStore } from '../../../store/authStore';
import { useCommandStore } from '../../../store/useCommandStore';
import { useDesignStore } from '../../../store/useDesignStore';
import type { DesignStoreEdge } from '../../../store/useDesignStore';
import { readGeoJsonSourceData, markEditDirty } from '../utils/editModeGeometry';
import {
  equipmentMoveFeatures,
  haversineMeters,
  isManualCableProperties,
  lineEndTouching,
  odpDropColor,
  reattachBranchEnd,
  reconcileMovedLine,
  retargetLineEnd,
  roadAccessPoint,
} from '../utils/ftthGeometry';
import { reconcilePlannedPoles } from '../utils/polePlacement';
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

type PointItem = { coordinates: LngLat; properties: Record<string, unknown> };
type LineItem = { coordinates: LngLat[]; properties: Record<string, unknown> };

function readPoints(data: unknown): PointItem[] {
  const record = data as {
    type?: string;
    geometry?: { type?: string; coordinates?: number[] };
    properties?: Record<string, unknown>;
    features?: Array<{ geometry?: { type?: string; coordinates?: number[] }; properties?: Record<string, unknown> }>;
  } | null;
  if (!record) return [];
  if (record.type === 'Feature' && record.geometry?.type === 'Point' && Array.isArray(record.geometry.coordinates)) {
    return [{
      coordinates: [Number(record.geometry.coordinates[0]), Number(record.geometry.coordinates[1])],
      properties: record.properties ?? {},
    }];
  }
  return (record.features ?? []).flatMap((feature) => {
    if (feature.geometry?.type !== 'Point' || !Array.isArray(feature.geometry.coordinates)) return [];
    return [{
      coordinates: [Number(feature.geometry.coordinates[0]), Number(feature.geometry.coordinates[1])] as LngLat,
      properties: feature.properties ?? {},
    }];
  });
}

function readLines(data: unknown): LineItem[] {
  const record = data as {
    type?: string;
    geometry?: { type?: string; coordinates?: unknown };
    properties?: Record<string, unknown>;
    features?: Array<{ geometry?: { type?: string; coordinates?: unknown }; properties?: Record<string, unknown> }>;
  } | null;
  if (!record) return [];
  if (record.type === 'Feature') {
    const line = asLine(record);
    return line ? [{ coordinates: line, properties: record.properties ?? {} }] : [];
  }
  return (record.features ?? []).flatMap((feature) => {
    const line = asLine(feature);
    return line ? [{ coordinates: line, properties: feature.properties ?? {} }] : [];
  });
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
  const equipmentMarkersRef = useRef<maplibregl.Marker[]>([]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !editMode) return;

    const clearVertexMarkers = () => {
      markersRef.current.forEach((marker) => marker.remove());
      markersRef.current = [];
    };

    const noteEdit = () => {
      markEditDirty();
      setCalcStale(true);
    };

    const HIDE_EQUIPMENT_LAYERS = [
      'topo-backbone-circle',
      'topo-backbone-label',
      'topo-odc-circle',
      'topo-odc-label',
      'topo-odp-circle',
      'topo-odp-label',
      'topo-closure-circle',
      'topo-closure-label',
      'topo-tiang-circle',
      'topo-tiang-label',
    ];
    HIDE_EQUIPMENT_LAYERS.forEach((layerId) => {
      if (!map.getLayer(layerId)) return;
      map.setLayoutProperty(layerId, 'visibility', 'none');
    });

    const footRoute = async (from: LngLat, to: LngLat): Promise<{ coordinates: LngLat[]; fallback: boolean }> => {
      const straight = { coordinates: [from, to] as LngLat[], fallback: true };
      try {
        const token = useAuthStore.getState().accessToken
          || (typeof document !== 'undefined' ? document.cookie.match(/token=([^;]+)/)?.[1] : '')
          || '';
        const res = await fetch(`${API_BASE}/map/route`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            fromLng: from[0],
            fromLat: from[1],
            toLng: to[0],
            toLat: to[1],
            profile: 'foot',
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (!res.ok) return straight;
        const result = await res.json() as { coordinates?: number[][]; source?: string };
        const coordinates = Array.isArray(result.coordinates)
          ? result.coordinates
            .filter((point) => Array.isArray(point) && point.length >= 2)
            .map((point) => [Number(point[0]), Number(point[1])] as LngLat)
          : [];
        if (coordinates.length < 2) return straight;
        return { coordinates, fallback: result.source === 'straight' || coordinates.length <= 2 };
      } catch {
        return straight;
      }
    };

    const moveSketchEndpoints = (from: LngLat, to: LngLat, cableTypes: string[]) => {
      const store = useDesignStore.getState();
      const features = store.sketchTopology?.features ?? [];
      let changed = false;
      const next = features.map((feature: { geometry?: { type?: string; coordinates?: LngLat[] }; properties?: { cableType?: unknown } }) => {
        const cableType = String(feature.properties?.cableType ?? '');
        if (!cableTypes.includes(cableType) || feature.geometry?.type !== 'LineString') return feature;
        const moved = retargetLineEnd(feature.geometry.coordinates ?? [], from, to, 80);
        if (!moved) return feature;
        changed = true;
        return { ...feature, geometry: { ...feature.geometry, coordinates: moved } };
      });
      if (changed) store.setSketchTopology({ type: 'FeatureCollection', features: next });
    };

    const nearestNodeIds = (at: LngLat, nodeType: 'OLT' | 'ODC' | 'ODP') => {
      const nodes = Object.entries(useDesignStore.getState().nodes).filter(([, node]) => node.type === nodeType);
      const near = nodes.filter(([, node]) => haversineMeters(node.coordinates[1], node.coordinates[0], at[1], at[0]) <= 80);
      if (near.length > 0) return near.map(([refId]) => refId);
      if (nodeType !== 'OLT' && nodeType !== 'ODC' && nodes.length !== 1) return [];
      const closest = nodes.sort(([, a], [, b]) =>
        haversineMeters(a.coordinates[1], a.coordinates[0], at[1], at[0])
        - haversineMeters(b.coordinates[1], b.coordinates[0], at[1], at[0]),
      )[0];
      return closest ? [closest[0]] : [];
    };

    const moveDesignNode = (from: LngLat, to: LngLat, nodeType: 'OLT' | 'ODC' | 'ODP') => {
      const state = useDesignStore.getState();
      const ids = new Set(nearestNodeIds(from, nodeType));
      if (ids.size === 0) return;
      const nodes = { ...state.nodes };
      ids.forEach((refId) => {
        nodes[refId] = { ...nodes[refId], coordinates: [to[0], to[1]] };
      });
      useDesignStore.setState({ nodes });
    };

    const removeDesignNode = (at: LngLat, nodeType: 'OLT' | 'ODC' | 'ODP') => {
      const state = useDesignStore.getState();
      const ids = new Set(nearestNodeIds(at, nodeType));
      if (ids.size === 0) return;
      const nodes = { ...state.nodes };
      ids.forEach((refId) => { delete nodes[refId]; });
      useDesignStore.setState({ nodes });
    };

    const syncDesignEdges = async (
      from: LngLat,
      to: LngLat,
      cableTypes: Array<DesignStoreEdge['type']>,
      nodeType: 'OLT' | 'ODC' | 'ODP',
    ) => {
      const state = useDesignStore.getState();
      const linked = new Set(
        Object.values(state.nodes)
          .filter((node) => node.type === nodeType && haversineMeters(node.coordinates[1], node.coordinates[0], to[1], to[0]) <= 5)
          .map((node) => node.refId),
      );
      const edges = { ...state.edges };
      let changed = false;
      let fallback = false;
      for (const [refId, edge] of Object.entries(edges)) {
        if (!cableTypes.includes(edge.type)) continue;
        const byNode = linked.has(edge.fromRef) || linked.has(edge.toRef);
        const reach = byNode ? Number.POSITIVE_INFINITY : 80;
        if (!lineEndTouching(edge.coordinates, from, reach)) continue;
        const manual = edge.type === 'DROP' || edge.origin === 'MANUAL' || isManualCableProperties(edge.properties);
        if (manual) {
          const moved = retargetLineEnd(edge.coordinates, from, to, reach);
          if (!moved) continue;
          edges[refId] = { ...edge, coordinates: moved };
          changed = true;
          continue;
        }
        const touch = lineEndTouching(edge.coordinates, from, reach);
        const far = touch === 'start' ? edge.coordinates[edge.coordinates.length - 1] : edge.coordinates[0];
        const routed = await footRoute(to, far);
        const reconciled = reconcileMovedLine(edge.coordinates, from, to, routed.coordinates, { fallback: routed.fallback, maxMeters: reach });
        if (!reconciled) continue;
        edges[refId] = { ...edge, coordinates: reconciled.coordinates };
        changed = true;
        fallback = fallback || reconciled.fallback;
      }
      if (changed) useDesignStore.setState({ edges });
      return fallback;
    };

    const removeDesignEdges = (
      at: LngLat,
      cableTypes: Array<DesignStoreEdge['type']>,
      nodeType?: 'OLT' | 'ODC' | 'ODP',
    ) => {
      const state = useDesignStore.getState();
      const removedNodes = new Set(nodeType ? nearestNodeIds(at, nodeType) : []);
      const edges = { ...state.edges };
      let changed = false;
      for (const [refId, edge] of Object.entries(edges)) {
        if (!cableTypes.includes(edge.type)) continue;
        const linked = removedNodes.has(edge.fromRef) || removedNodes.has(edge.toRef);
        if (!linked && !lineEndTouching(edge.coordinates, at, 80)) continue;
        delete edges[refId];
        changed = true;
      }
      if (changed) useDesignStore.setState({ edges });
    };

    const removeSketchTouching = (at: LngLat, cableType: string) => {
      const store = useDesignStore.getState();
      const features = store.sketchTopology?.features ?? [];
      const kept = features.filter((feature: { geometry?: { type?: string; coordinates?: LngLat[] }; properties?: { cableType?: unknown } }) => {
        if (String(feature.properties?.cableType ?? '') !== cableType || feature.geometry?.type !== 'LineString') return true;
        return retargetLineEnd(feature.geometry.coordinates ?? [], at, at, 80) == null;
      });
      if (kept.length === features.length) return;
      store.setSketchTopology({ type: 'FeatureCollection', features: kept });
    };

    const writeFeeder = (coordinates: LngLat[]) => {
      const source = map.getSource('topo-feeder') as maplibregl.GeoJSONSource | undefined;
      source?.setData(lineFeature(coordinates));
      patchRenderedGeometry({ feederCoords: coordinates });
      noteEdit();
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
      noteEdit();
    };

    const feederCoordinates = () => {
      const lines = readLines(readGeoJsonSourceData(map.getSource('topo-feeder')));
      return (lines.find((line) => line.properties.isStraight !== true) ?? lines[0])?.coordinates ?? null;
    };

    const showVertices = (kind: 'feeder' | 'distribution', index: number) => {
      clearVertexMarkers();
      const feeder = feederCoordinates();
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
            ? feederCoordinates()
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
              ? feederCoordinates()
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

    let selectionPopup: maplibregl.Popup | null = null;
    const showCableSelection = (coordinates: LngLat[], label: string) => {
      if (!map.getSource('topo-cable-highlight')) {
        map.addSource('topo-cable-highlight', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'topo-cable-highlight-line',
          type: 'line',
          source: 'topo-cable-highlight',
          paint: { 'line-color': '#FACC15', 'line-width': 8, 'line-opacity': 0.9 },
        });
      }
      const source = map.getSource('topo-cable-highlight') as maplibregl.GeoJSONSource;
      source.setData({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates },
        properties: { label },
      });
      selectionPopup?.remove();
      const mid = coordinates[Math.floor(coordinates.length / 2)] ?? coordinates[0];
      selectionPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12 })
        .setLngLat(mid)
        .setHTML(`<div style="font-size:12px;font-weight:700">Kabel ${label}</div>`)
        .addTo(map);
    };
    const clearCableSelection = () => {
      selectionPopup?.remove();
      selectionPopup = null;
      const source = map.getSource('topo-cable-highlight') as maplibregl.GeoJSONSource | undefined;
      source?.setData({ type: 'FeatureCollection', features: [] });
    };

    const onLineClick = (event: maplibregl.MapLayerMouseEvent) => {
      if (useDesignStore.getState().sketchMode) return;
      const tool = useDesignStore.getState().activeTool;
      const feature = event.features?.[0];
      const layer = feature?.layer?.id;
      const geometry = feature?.geometry;
      if (!layer || geometry?.type !== 'LineString') return;
      const toolName = tool ?? '';
      if (toolName.startsWith('add-')) return;
      const coordinates = geometry.coordinates as LngLat[];
      const role = String(feature?.properties?.role ?? '');
      const label = layer === 'topo-feeder-line' || layer === 'topo-feeder-line-straight' || feature?.properties?.cableType === 'FEEDER'
        ? 'Feeder'
        : layer.includes('dist') || feature?.properties?.cableType === 'DISTRIBUTION'
          ? 'Distribusi'
          : role === 'branch' || feature?.properties?.cableType === 'DROP'
            ? 'Drop cabang homepass'
            : role === 'corridor'
              ? 'Drop di jalan'
              : 'Drop';
      event.preventDefault();
      showCableSelection(coordinates, label);
      if ((layer === 'topo-feeder-line' || layer === 'topo-feeder-line-straight') && tool !== 'delete') showVertices('feeder', 0);
      if ((layer === 'topo-dist-line' || layer === 'topo-dist-line-straight') && tool !== 'delete') {
        const segment = Number(feature?.properties?.segmentIndex ?? 1) - 1;
        showVertices('distribution', Math.max(0, segment));
      }
      if (tool !== 'delete') return;
      if (!window.confirm(`Hapus jalur ${label} yang disorot? Tiang rencana yang hanya melayani jalur ini ikut terhapus. Homepass dan peralatan lain tetap ada.`)) return;
      if (layer === 'topo-feeder-line' || layer === 'topo-feeder-line-straight') {
        const removedFeeder = readLines(readGeoJsonSourceData(map.getSource('topo-feeder'))).map((line) => line.coordinates);
        writeLineSource('topo-feeder', [], true);
        patchRenderedGeometry({ feederCoords: [] });
        dropObsoletePoles(removedFeeder.length > 0 ? removedFeeder : [coordinates]);
      } else if (layer === 'topo-dist-line' || layer === 'topo-dist-line-straight') {
        const segment = Number(feature?.properties?.segmentIndex);
        const kept = readLines(readGeoJsonSourceData(map.getSource('topo-distribution')))
          .filter((line) => Number(line.properties.segmentIndex) !== segment);
        writeLineSource('topo-distribution', kept, false);
        patchRenderedGeometry({ distRoutes: kept.map((line) => line.coordinates) });
        dropObsoletePoles([coordinates]);
      } else if (layer === 'sketch-static-line') {
        const store = useDesignStore.getState();
        const features = store.sketchTopology?.features ?? [];
        const cableId = feature?.id == null ? '' : String(feature.id);
        const clickedLine = JSON.stringify(coordinates);
        const kept = features.filter((item: { id?: string | number; geometry?: { coordinates?: unknown } }) => {
          if (cableId && String(item.id ?? '') === cableId) return false;
          return JSON.stringify(item.geometry?.coordinates ?? []) !== clickedLine;
        });
        store.setSketchTopology({ type: 'FeatureCollection', features: kept });
        dropObsoletePoles([coordinates]);
      } else if (layer.startsWith('topo-drop')) {
        const cableId = feature?.properties?.cableId == null ? '' : String(feature.properties.cableId);
        const clickedLine = JSON.stringify(coordinates);
        const kept = readLines(readGeoJsonSourceData(map.getSource('topo-drop')))
          .filter((line) => {
            if (cableId && String(line.properties.cableId ?? '') === cableId) return false;
            return JSON.stringify(line.coordinates) !== clickedLine;
          });
        writeLineSource('topo-drop', kept, false);
        patchRenderedGeometry({
          dropCorridor: kept.filter((line) => line.properties.role === 'corridor').map((line) => line.coordinates),
          dropBranches: kept.filter((line) => line.properties.role === 'branch').map((line) => line.coordinates),
        });
        dropObsoletePoles([coordinates]);
        const focus = map.getSource('topo-drop-focus') as maplibregl.GeoJSONSource | undefined;
        focus?.setData({ type: 'FeatureCollection', features: [] });
      }
      clearCableSelection();
      clearVertexMarkers();
      noteEdit();
    };

    const onMapBackgroundClick = (event: maplibregl.MapMouseEvent) => {
      if (useDesignStore.getState().sketchMode) return;
      const present = ['topo-feeder-line', 'topo-feeder-line-straight', 'topo-dist-line', 'topo-dist-line-straight', 'topo-drop-line', 'topo-drop-fallback', 'topo-drop-branch', 'topo-drop-focus-road', 'topo-drop-focus-branch', 'sketch-static-line']
        .filter((layerId) => map.getLayer(layerId));
      if (present.length === 0) return;
      const hits = map.queryRenderedFeatures(event.point, { layers: present });
      if (hits.length > 0) return;
      clearCableSelection();
      clearVertexMarkers();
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
      let oltAt: LngLat = [Number(oltCoords[0]), Number(oltCoords[1])];
      let oltMove = Promise.resolve();
      marker.on('dragend', () => {
        const at = marker.getLngLat();
        const to: LngLat = [at.lng, at.lat];
        const from = oltAt;
        oltAt = to;
        const source = map.getSource('topo-backbone') as maplibregl.GeoJSONSource | undefined;
        source?.setData(pointFeature(to));
        patchRenderedGeometry({ oltCoords: to });
        setBackbonePoint(to);
        moveDesignNode(from, to, 'OLT');
        oltMove = oltMove.then(async () => {
          await moveConnectedLines(from, to, ['topo-feeder'], { forceFeeder: true });
          await syncDesignEdges(from, to, ['FEEDER'], 'OLT');
          moveSketchEndpoints(from, to, ['FEEDER']);
        });
      });
      el.addEventListener('click', (event) => {
        event.stopPropagation();
        if (useDesignStore.getState().activeTool !== 'delete') return;
        if (!window.confirm('Hapus OLT dan feeder yang terhubung? ODC tidak dihapus.')) return;
        const at = marker.getLngLat();
        const where: LngLat = [at.lng, at.lat];
        removeDesignEdges(where, ['FEEDER'], 'OLT');
        removeDesignNode(where, 'OLT');
        const removedFeeder = readLines(readGeoJsonSourceData(map.getSource('topo-feeder'))).map((line) => line.coordinates);
        writeLineSource('topo-feeder', [], true);
        const backboneSource = map.getSource('topo-backbone') as maplibregl.GeoJSONSource | undefined;
        backboneSource?.setData({ type: 'FeatureCollection', features: [] });
        removeSketchTouching(where, 'FEEDER');
        patchRenderedGeometry({ feederCoords: [], oltCoords: null });
        dropObsoletePoles(removedFeeder);
        marker.remove();
        noteEdit();
      });
    }

    const writePointSource = (sourceId: string, points: PointItem[], single: boolean) => {
      const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
      if (!source) return;
      if (single) {
        const point = points[0];
        source.setData(point
          ? { type: 'Feature', geometry: { type: 'Point', coordinates: point.coordinates }, properties: point.properties }
          : { type: 'FeatureCollection', features: [] });
        return;
      }
      source.setData({
        type: 'FeatureCollection',
        features: points.map((point) => ({
          type: 'Feature' as const,
          geometry: { type: 'Point' as const, coordinates: point.coordinates },
          properties: point.properties,
        })),
      });
    };

    const writeLineSource = (sourceId: string, lines: LineItem[], single: boolean) => {
      const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
      if (!source) return;
      if (single) {
        const line = lines[0];
        source.setData(line
          ? { type: 'Feature', geometry: { type: 'LineString', coordinates: line.coordinates }, properties: line.properties }
          : { type: 'FeatureCollection', features: [] });
        return;
      }
      source.setData({
        type: 'FeatureCollection',
        features: lines.map((line) => ({
          type: 'Feature' as const,
          geometry: { type: 'LineString' as const, coordinates: line.coordinates },
          properties: line.properties,
        })),
      });
    };

    const retainedCableLines = (): LngLat[][] => {
      const sketch = (useDesignStore.getState().sketchTopology?.features ?? []) as Array<{
        geometry?: { type?: string; coordinates?: LngLat[] };
      }>;
      return [
        ...readLines(readGeoJsonSourceData(map.getSource('topo-feeder'))).map((line) => line.coordinates),
        ...readLines(readGeoJsonSourceData(map.getSource('topo-distribution'))).map((line) => line.coordinates),
        ...readLines(readGeoJsonSourceData(map.getSource('topo-drop'))).map((line) => line.coordinates),
        ...sketch.flatMap((feature) => (
          feature.geometry?.type === 'LineString' && Array.isArray(feature.geometry.coordinates)
            ? [feature.geometry.coordinates]
            : []
        )),
      ];
    };

    const dropObsoletePoles = (deletedLines: LngLat[][]) => {
      if (deletedLines.length === 0) return;
      const retained = retainedCableLines();
      const current = readPoints(readGeoJsonSourceData(map.getSource('topo-tiang')));
      const keptCoordinates = reconcilePlannedPoles(
        current.map((point) => point.coordinates),
        deletedLines,
        retained,
      );
      const kept = current.filter((point) => keptCoordinates.some(
        (keptPoint) => haversineMeters(point.coordinates[1], point.coordinates[0], keptPoint[1], keptPoint[0]) < 1,
      ));
      if (kept.length !== current.length) writePointSource('topo-tiang', kept, false);
      equipmentMarkersRef.current = equipmentMarkersRef.current.filter((marker) => {
        if (marker.getElement().dataset.plannedPole !== '1') return true;
        const at = marker.getLngLat();
        const remains = keptCoordinates.some(
          (point) => haversineMeters(at.lat, at.lng, point[1], point[0]) < 1,
        );
        if (!remains) marker.remove();
        return remains;
      });
      const nodes = useDesignStore.getState().nodes;
      for (const node of Object.values(nodes)) {
        if (node.type !== 'POLE' || (node.origin !== 'AUTO' && !node.properties.autoPoleFor)) continue;
        const stillNeeded = reconcilePlannedPoles([node.coordinates], deletedLines, retained);
        if (stillNeeded.length > 0) continue;
        const connected = Object.values(useDesignStore.getState().edges).filter(
          (edge) => edge.fromRef === node.refId || edge.toRef === node.refId,
        );
        useCommandStore.getState().dispatch({
          type: 'DeleteNode',
          refId: node.refId,
          removedNode: node,
          removedEdges: connected,
        });
      }
      noteEdit();
    };

    const moveConnectedLines = async (
      from: LngLat,
      to: LngLat,
      sourceIds: string[],
      options?: { forceFeeder?: boolean; forceFirstDistribution?: boolean },
    ) => {
      let fallback = false;
      for (const sourceId of sourceIds) {
        const lines = readLines(readGeoJsonSourceData(map.getSource(sourceId)));
        let changed = false;
        const next: LineItem[] = [];
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index];
          const role = String(line.properties.role ?? '');
          const forced = (options?.forceFeeder === true && sourceId === 'topo-feeder' && lines.length === 1)
            || (options?.forceFirstDistribution === true && sourceId === 'topo-distribution' && (index === 0 || Number(line.properties.segmentIndex) === 1));
          const touch = lineEndTouching(line.coordinates, from, forced ? Number.POSITIVE_INFINITY : 80);
          if (!touch || role === 'branch' || role === 'peer') {
            next.push(line);
            continue;
          }
          const manual = isManualCableProperties(line.properties);
          const reach = forced ? Number.POSITIVE_INFINITY : 80;
          const far = touch === 'start' ? line.coordinates[line.coordinates.length - 1] : line.coordinates[0];
          const routed = manual ? null : await footRoute(to, far);
          const parts = equipmentMoveFeatures(line.coordinates, from, to, routed?.coordinates ?? null, {
            manual,
            fallback: routed?.fallback === true,
            maxMeters: reach,
          });
          if (!parts) {
            next.push(line);
            continue;
          }
          changed = true;
          fallback = fallback || parts.some((part) => part.straight);
          parts.forEach((part) => {
            next.push({
              ...line,
              coordinates: part.coordinates,
              properties: {
                ...line.properties,
                isStraight: part.straight,
                fallback: part.straight ? 1 : 0,
              },
            });
          });
        }
        if (sourceId === 'topo-drop') {
          const corridors = next.filter((line) => line.properties.role === 'corridor');
          for (let index = 0; index < next.length; index += 1) {
            const line = next[index];
            if (line.properties.role !== 'branch') continue;
            const homepassEnd = lineEndTouching(line.coordinates, from, 80) === 'start'
              ? line.coordinates[line.coordinates.length - 1]
              : line.coordinates[0];
            if (!lineEndTouching(line.coordinates, from, 80)) continue;
            const corridor = corridors.find((item) => String(item.properties.odpIndex ?? '') === String(line.properties.odpIndex ?? ''))
              ?? corridors[0];
            const access = corridor ? roadAccessPoint(corridor.coordinates, homepassEnd) : to;
            const moved = reattachBranchEnd(line.coordinates, from, access, 80);
            if (!moved) continue;
            next[index] = { ...line, coordinates: moved };
            changed = true;
          }
        }
        if (!changed) continue;
        writeLineSource(sourceId, next, false);
        if (sourceId === 'topo-feeder') patchRenderedGeometry({ feederCoords: next[0]?.coordinates ?? [] });
        if (sourceId === 'topo-distribution') patchRenderedGeometry({ distRoutes: next.map((line) => line.coordinates) });
        if (sourceId === 'topo-drop') {
          patchRenderedGeometry({
            dropCorridor: next.filter((line) => line.properties.role === 'corridor').map((line) => line.coordinates),
            dropBranches: next.filter((line) => line.properties.role === 'branch').map((line) => line.coordinates),
          });
        }
      }
      if (fallback) {
        toast.warning('Jalur peralatan belum tervalidasi ke jalan. Garis putus-putus itu bukan rute jalan.');
      }
      noteEdit();
    };

    const removeTouchingLines = (at: LngLat, sourceIds: string[]) => {
      sourceIds.forEach((sourceId) => {
        const lines = readLines(readGeoJsonSourceData(map.getSource(sourceId)));
        const kept = lines.filter((line) => retargetLineEnd(line.coordinates, at, at, 80) == null);
        writeLineSource(sourceId, kept, sourceId === 'topo-feeder');
        if (sourceId === 'topo-feeder') patchRenderedGeometry({ feederCoords: kept[0]?.coordinates ?? [] });
        if (sourceId === 'topo-distribution') patchRenderedGeometry({ distRoutes: kept.map((line) => line.coordinates) });
        if (sourceId === 'topo-drop') {
          patchRenderedGeometry({
            dropCorridor: kept.filter((line) => line.properties.role === 'corridor').map((line) => line.coordinates),
            dropBranches: kept.filter((line) => line.properties.role === 'branch').map((line) => line.coordinates),
          });
        }
      });
      noteEdit();
    };

    const addEquipmentMarkers = (
      sourceId: string,
      label: string,
      single: boolean,
      color: (index: number) => string,
      onMove: (from: LngLat, to: LngLat) => Promise<void> | void,
      onDelete: (at: LngLat) => boolean,
    ) => {
      readPoints(readGeoJsonSourceData(map.getSource(sourceId))).forEach((point, index) => {
        const el = document.createElement('div');
        el.title = label;
        const size = label === 'Tiang' ? 8 : 16;
        el.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;background:${color(index)};border:2px solid #fff;box-shadow:0 1px 6px rgba(0,0,0,.35);cursor:grab;`;
        if (label === 'Tiang') el.dataset.plannedPole = '1';
        const marker = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(point.coordinates).addTo(map);
        let origin: LngLat = [point.coordinates[0], point.coordinates[1]];
        let moveChain = Promise.resolve();
        marker.on('dragend', () => {
          const at = marker.getLngLat();
          const to: LngLat = [at.lng, at.lat];
          const from = origin;
          origin = to;
          const points = readPoints(readGeoJsonSourceData(map.getSource(sourceId)));
          if (points[index]) {
            points[index] = { ...points[index], coordinates: to };
            writePointSource(sourceId, points, single);
          } else if (single) {
            writePointSource(sourceId, [{ coordinates: to, properties: { label } }], true);
          }
          if (sourceId === 'topo-odc') {
            patchRenderedGeometry({ odcCoords: to });
            moveDesignNode(from, to, 'ODC');
          }
          if (sourceId === 'topo-odp') {
            const positions = readPoints(readGeoJsonSourceData(map.getSource(sourceId))).map((item) => item.coordinates);
            if (positions.length === 0) positions.push(to);
            patchRenderedGeometry({ odpPositions: positions });
            moveDesignNode(from, to, 'ODP');
          }
          moveChain = moveChain.then(() => onMove(from, to));
        });
        el.addEventListener('click', (event) => {
          event.stopPropagation();
          if (useDesignStore.getState().activeTool !== 'delete') return;
          const at = marker.getLngLat();
          const removed = onDelete([at.lng, at.lat]);
          if (!removed) return;
          const points = readPoints(readGeoJsonSourceData(map.getSource(sourceId))).filter((_, pointIndex) => pointIndex !== index);
          writePointSource(sourceId, points, single);
          marker.remove();
          noteEdit();
        });
        equipmentMarkersRef.current.push(marker);
      });
    };

    addEquipmentMarkers(
      'topo-odc',
      'ODC',
      true,
      () => '#7C3AED',
      async (from, to) => {
        await moveConnectedLines(from, to, ['topo-feeder', 'topo-distribution'], { forceFeeder: true, forceFirstDistribution: true });
        await syncDesignEdges(from, to, ['FEEDER', 'DISTRIBUTION'], 'ODC');
        moveSketchEndpoints(from, to, ['FEEDER', 'DISTRIBUTION']);
      },
      (at) => {
        if (!window.confirm('Hapus ODC beserta feeder dan distribusi yang terhubung?')) return false;
        removeDesignEdges(at, ['FEEDER', 'DISTRIBUTION'], 'ODC');
        removeDesignNode(at, 'ODC');
        const removedCables = [
          ...readLines(readGeoJsonSourceData(map.getSource('topo-feeder'))).map((line) => line.coordinates),
          ...readLines(readGeoJsonSourceData(map.getSource('topo-distribution'))).map((line) => line.coordinates),
        ];
        writeLineSource('topo-feeder', [], true);
        writeLineSource('topo-distribution', [], false);
        patchRenderedGeometry({ feederCoords: [], distRoutes: [], odcCoords: null });
        dropObsoletePoles(removedCables);
        removeSketchTouching(at, 'FEEDER');
        removeSketchTouching(at, 'DISTRIBUTION');
        return true;
      },
    );
    addEquipmentMarkers(
      'topo-odp',
      'ODP',
      false,
      (index) => odpDropColor(index + 1),
      async (from, to) => {
        await moveConnectedLines(from, to, ['topo-distribution', 'topo-drop']);
        await syncDesignEdges(from, to, ['DISTRIBUTION', 'DROP'], 'ODP');
        moveSketchEndpoints(from, to, ['DISTRIBUTION', 'DROP']);
      },
      (at) => {
        if (!window.confirm('Hapus ODP beserta distribusi dan drop yang terhubung? Homepass tetap ada.')) return false;
        removeDesignEdges(at, ['DISTRIBUTION', 'DROP'], 'ODP');
        removeDesignNode(at, 'ODP');
        removeTouchingLines(at, ['topo-distribution', 'topo-drop']);
        removeSketchTouching(at, 'DISTRIBUTION');
        removeSketchTouching(at, 'DROP');
        return true;
      },
    );
    addEquipmentMarkers(
      'topo-tiang',
      'Tiang',
      false,
      () => '#9CA3AF',
      () => undefined,
      () => {
        if (!window.confirm('Hapus tiang ini? Kabel tidak dihapus.')) return false;
        return true;
      },
    );
    addEquipmentMarkers(
      'topo-closure',
      'Closure',
      false,
      () => '#F59E0B',
      () => undefined,
      () => {
        if (!window.confirm('Hapus closure ini? Kabel tidak dihapus.')) return false;
        return true;
      },
    );

    const cableLayers = ['topo-feeder-line', 'topo-feeder-line-straight', 'topo-dist-line', 'topo-dist-line-straight', 'topo-drop-line', 'topo-drop-fallback', 'topo-drop-branch', 'topo-drop-focus-road', 'topo-drop-focus-branch', 'topo-drop-focus-fallback', 'sketch-static-line'];
    const bindCableClicks = () => {
      for (const layerId of cableLayers) {
        if (!map.getLayer(layerId)) continue;
        map.off('click', layerId, onLineClick);
        map.on('click', layerId, onLineClick);
      }
    };
    bindCableClicks();
    map.on('idle', bindCableClicks);
    map.on('click', onMapBackgroundClick);

    return () => {
      clearVertexMarkers();
      clearCableSelection();
      oltMarkerRef.current?.remove();
      oltMarkerRef.current = null;
      equipmentMarkersRef.current.forEach((marker) => marker.remove());
      equipmentMarkersRef.current = [];
      map.off('idle', bindCableClicks);
      map.off('click', onMapBackgroundClick);
      for (const layerId of cableLayers) {
        if (map.getLayer(layerId)) map.off('click', layerId, onLineClick);
      }
    };
  }, [editMode, mapRef, patchRenderedGeometry, setBackbonePoint, setCalcStale, topologyRendered]);
}
