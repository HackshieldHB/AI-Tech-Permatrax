import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import * as turf from '@turf/turf';
import { apiGet, apiPost } from '../../../lib/api';
import { useDesignStore } from '../../../store/useDesignStore';
import { useCommandStore } from '../../../store/useCommandStore';
import { mergeCalculationWithHomepasses } from '../../../utils/topologyUtils';
import { toast } from 'sonner';
import type { FtthCalcApiResponse, OsmElement } from './types';
import {
  extractPointsFromSketch,
  isPointInPolygonRing,
  snapToNearest,
} from '../utils/existingInfra';
import { collectManualRoutes, planSketchCalculation } from '../utils/sketchCalc';
import { measureCableGeometry, reconcileEngineering, sketchLinesOfType } from '../utils/ftthGeometry';
import { readGeoJsonSourceData } from '../utils/editModeGeometry';
import type { ManualRoutes } from '../utils/sketchCalc';

function sketchLinesFromStore(): [number, number][][] {
  const features = useDesignStore.getState().sketchTopology?.features ?? [];
  const lines: [number, number][][] = [];
  for (const feature of features) {
    const geometry = feature?.geometry;
    if (geometry?.type !== 'LineString') continue;
    const coords = (geometry.coordinates ?? [])
      .filter((coord: unknown) => Array.isArray(coord) && (coord as unknown[]).length >= 2)
      .map((coord: number[]) => [Number(coord[0]), Number(coord[1])] as [number, number]);
    if (coords.length >= 2) lines.push(coords);
  }
  return lines;
}

function manualRoutesFromDesign(): ManualRoutes {
  const state = useDesignStore.getState();
  return collectManualRoutes({
    nodes: Object.values(state.nodes).map((node) => ({
      type: node.type,
      coordinates: node.coordinates,
    })),
    edges: Object.values(state.edges).map((edge) => ({
      type: edge.type,
      coordinates: edge.coordinates,
    })),
    sketchLines: sketchLinesFromStore(),
  });
}

/** Modes to restore if the user cancels backbone/target picking. */
let suspendedUi: { edit: boolean; sketch: boolean } | null = null;

/** Exit edit/sketch so calc map-clicks are not swallowed (JLM Issue 1/2). */
function prepareMapForCalcPick() {
  const store = useDesignStore.getState();
  if (!suspendedUi) {
    suspendedUi = { edit: store.editMode, sketch: store.sketchMode };
  }
  if (store.sketchMode) {
    store.setSketchMode(false);
    toast.info('Mode sketch dinonaktifkan sementara agar titik bisa ditandai');
  }
  if (store.editMode) {
    store.setEditMode(false);
    store.setActiveTool(null);
    toast.info('Mode edit dinonaktifkan sementara agar titik bisa ditandai');
  }
}

function restoreSuspendedUi() {
  const snap = suspendedUi;
  suspendedUi = null;
  if (!snap) return;
  const store = useDesignStore.getState();
  if (snap.sketch) store.setSketchMode(true);
  if (snap.edit) store.setEditMode(true);
}

function collectSnapCandidates(prefer: 'backbone' | 'target'): [number, number][] {
  const store = useDesignStore.getState();
  const sketchPts = extractPointsFromSketch(store.sketchTopology);
  const nodes = Object.values(store.nodes);
  const preferred: [number, number][] = [];
  const others: [number, number][] = [];
  for (const n of nodes) {
    const t = String(n.type || '').toUpperCase();
    const coord = n.coordinates as [number, number];
    if (prefer === 'backbone' && t === 'OLT') preferred.push(coord);
    else if (prefer === 'target' && t === 'ODC') preferred.push(coord);
    else if (t === 'ODP' || t === 'OLT' || t === 'ODC' || t === 'POLE') others.push(coord);
  }
  return [...preferred, ...sketchPts, ...others];
}

// FIX: calculate polygon area using Shoelace formula
function polygonAreaFromCoords(coords: [number, number][]): number {
  // FIX: use turf if available, else Shoelace
  try {
    const poly = turf.polygon([[...coords, coords[0]]]); // FIX
    return turf.area(poly); // FIX: returns m²
  } catch {
    // FIX: fallback Shoelace formula (approximate)
    const R = 6371000; // FIX
    let area = 0; // FIX
    const n = coords.length; // FIX
    for (let i = 0; i < n; i++) {
      const [lng1, lat1] = coords[i]; // FIX
      const [lng2, lat2] = coords[(i + 1) % n]; // FIX
      area +=
        ((lng2 - lng1) * Math.PI) / 180 * (2 + Math.sin((lat1 * Math.PI) / 180) + Math.sin((lat2 * Math.PI) / 180)); // FIX
    } // FIX
    return Math.abs((area * R * R) / 2); // FIX
  } // FIX
} // FIX

// FIX: polygon centroid
function polygonCentroidFromCoords(coords: [number, number][]): [number, number] {
  try {
    const poly = turf.polygon([[...coords, coords[0]]]); // FIX
    const c = turf.centroid(poly); // FIX
    return c.geometry.coordinates as [number, number]; // FIX
  } catch {
    const lng = coords.reduce((s, c) => s + c[0], 0) / coords.length; // FIX
    const lat = coords.reduce((s, c) => s + c[1], 0) / coords.length; // FIX
    return [lng, lat]; // FIX
  } // FIX
} // FIX

// FIX: clear polygon from map
export function clearPolygonFromMap(map: maplibregl.Map) {
  ['poly-line', 'poly-fill', 'poly-points'].forEach((id) => {
    if (map.getLayer(id)) map.removeLayer(id); // FIX: layers before sources
  }); // FIX
  ['poly-fill', 'poly-points'].forEach((id) => {
    if (map.getSource(id)) map.removeSource(id); // FIX
  }); // FIX
} // FIX

export function useCalculation(args: {
  mapRef: MutableRefObject<maplibregl.Map | null>;
  clearTopology: () => void;
  renderTopology: (
    result: FtthCalcApiResponse,
    backbone: [number, number],
    target: [number, number],
    drawnPolygon?: [number, number][] | null,
    manualRoutes?: ManualRoutes | null,
  ) => Promise<{ homepassPoints: Array<{ coords: [number, number]; odpIdx: number }> } | void>;
  /** Lifted so useTopologyRender can subscribe before calculation runs (explicit wiring, no globals). */
  inputMode: 'radius' | 'polygon';
  setInputMode: Dispatch<SetStateAction<'radius' | 'polygon'>>;
  polygonPoints: [number, number][];
  setPolygonPoints: Dispatch<SetStateAction<[number, number][]>>;
  isDrawingPolygon: boolean;
  setIsDrawingPolygon: Dispatch<SetStateAction<boolean>>;
  polygonAreaSqM: number | null;
  setPolygonAreaSqM: Dispatch<SetStateAction<number | null>>;
  polygonCentroid: [number, number] | null;
  setPolygonCentroid: Dispatch<SetStateAction<[number, number] | null>>;
}) {
  const {
    mapRef,
    clearTopology,
    renderTopology,
    inputMode,
    setInputMode,
    polygonPoints,
    setPolygonPoints,
    isDrawingPolygon,
    setIsDrawingPolygon,
    polygonAreaSqM,
    setPolygonAreaSqM,
    polygonCentroid,
    setPolygonCentroid,
  } = args;
  const backboneMarkerRef = useRef<maplibregl.Marker | null>(null);
  const targetMarkerRef = useRef<maplibregl.Marker | null>(null);
  const polygonMarkersRef = useRef<maplibregl.Marker[]>([]);

  const [calcMode, setCalcMode] = useState<'idle' | 'backbone' | 'target' | 'result'>('idle');
  const [backbonePoint, setBackbonePoint] = useState<[number, number] | null>(null);
  const [targetPoint, setTargetPoint] = useState<[number, number] | null>(null);
  const [areaType, setAreaType] = useState<'URBAN' | 'SUBURBAN' | 'RURAL'>('URBAN');
  const [areaRadius, setAreaRadius] = useState(300);
  // JLM Issue 3A: ODP port capacity selected before calculation (1:8 / 1:16)
  const [odpPortCapacity, setOdpPortCapacity] = useState<8 | 16>(16);
  // JLM Issue B: pole spacing (meters) selected before calculation
  const [poleSpacing, setPoleSpacing] = useState(50);
  const [calcResult, setCalcResult] = useState<FtthCalcApiResponse | null>(null);
  const [calcStale, setCalcStale] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const [nearestBackbone, setNearestBackbone] = useState<OsmElement | null>(null);

  // ── Calculation mode ────────────────────────────────────
  const clearCalcGraphics = useCallback(() => {
    const map = mapRef.current; // FIX
    backboneMarkerRef.current?.remove(); // FIX
    backboneMarkerRef.current = null; // FIX
    targetMarkerRef.current?.remove(); // FIX
    targetMarkerRef.current = null; // FIX
    if (map) {
      if (map.getLayer('calc-circle-fill')) map.removeLayer('calc-circle-fill'); // FIX
      if (map.getLayer('calc-circle-line')) map.removeLayer('calc-circle-line'); // FIX
      if (map.getSource('calc-circle')) map.removeSource('calc-circle'); // FIX
    }
  }, []);


  const startCalculation = useCallback(() => {
    const map = mapRef.current; // FIX
    if (!map) return; // FIX
    clearCalcGraphics(); // FIX
    // GIS Issue 6: JANGAN clearTopology() di sini — desain yang sudah dirender
    // tetap tampil sampai kalkulasi baru benar-benar menggantikannya.
    prepareMapForCalcPick();
    setCalcMode('backbone'); // FIX
    setBackbonePoint(null); // FIX
    setTargetPoint(null); // FIX
    setCalcResult(null); // FIX
    setNearestBackbone(null); // FIX
    toast.info('Klik pada peta / node desain untuk menandai titik BACKBONE'); // FIX
  }, [clearCalcGraphics]);

  // FIX: polygon mode starts drawing — if polygon already closed, reuse it
  // and only re-pick backbone/target (JLM Phase 2 Issue 3).
  const handleStartCalc = useCallback(() => {
    if (inputMode === 'polygon') {
      if (polygonAreaSqM && polygonAreaSqM > 0 && polygonPoints.length >= 3) {
        startCalculation();
        toast.info('Area polygon dipertahankan — tandai ulang titik Backbone');
        return;
      }
      prepareMapForCalcPick();
      setIsDrawingPolygon(true); // FIX
      setPolygonPoints([]); // FIX
      setPolygonAreaSqM(null); // FIX
      setPolygonCentroid(null); // FIX
      polygonMarkersRef.current.forEach((mk) => mk.remove()); // FIX
      polygonMarkersRef.current = []; // FIX
      const map = mapRef.current; // FIX
      if (map) clearPolygonFromMap(map); // FIX
      setCalcMode('idle'); // FIX: backbone only after polygon closed
      toast.info(
        'Mode polygon: klik titik-titik area. Double-click untuk selesai, lalu klik backbone.',
      );
    } else {
      startCalculation(); // FIX
    } // FIX
  }, [inputMode, polygonAreaSqM, polygonPoints.length, startCalculation]);

  /** Abort AI calc wizard only — preserve Gambar Manual / design store (JLM Issue 3). */
  const abortCalculation = useCallback(() => {
    clearCalcGraphics();
    setCalcMode('idle');
    setBackbonePoint(null);
    setTargetPoint(null);
    setCalcResult(null);
    setNearestBackbone(null);
    const store = useDesignStore.getState();
    if ((store.sketchTopology?.features?.length ?? 0) > 0) {
      store.setSketchMode(true);
    }
    restoreSuspendedUi();
    toast.info('Kalkulasi dibatalkan — desain manual tetap tersimpan');
  }, [clearCalcGraphics]);

  /** Re-pick Backbone only — keep polygon + Target; do NOT wipe sketch. */
  const remapBackbone = useCallback(() => {
    prepareMapForCalcPick();
    // Clear AI topo layers only (sketchTopology preserved — clearTopology no longer wipes store)
    clearTopology();
    backboneMarkerRef.current?.remove();
    backboneMarkerRef.current = null;
    setBackbonePoint(null);
    setNearestBackbone(null);
    setCalcResult(null);
    setCalcMode('backbone');
    toast.info('Klik ulang titik BACKBONE — area & Target tetap dipertahankan');
  }, [clearTopology]);

  /** Re-pick Target only — keep polygon + Backbone; do NOT wipe sketch. */
  const remapTarget = useCallback(() => {
    prepareMapForCalcPick();
    clearTopology();
    targetMarkerRef.current?.remove();
    targetMarkerRef.current = null;
    setTargetPoint(null);
    setCalcResult(null);
    const map = mapRef.current;
    if (map && inputMode === 'radius') {
      if (map.getLayer('calc-circle-fill')) map.removeLayer('calc-circle-fill');
      if (map.getLayer('calc-circle-line')) map.removeLayer('calc-circle-line');
      if (map.getSource('calc-circle')) map.removeSource('calc-circle');
    }
    setCalcMode('target');
    toast.info('Klik ulang area TARGET — area & Backbone tetap dipertahankan');
  }, [clearTopology, inputMode]);

  // FIX: polygon drawing click handler
  useEffect(() => {
    const map = mapRef.current; // FIX
    if (!map || !isDrawingPolygon) return; // FIX

    let lastClickTime = 0; // FIX

    const handlePolyClick = (e: maplibregl.MapMouseEvent) => {
      const now = Date.now(); // FIX
      const { lng, lat } = e.lngLat; // FIX

      if (now - lastClickTime < 300) {
        setPolygonPoints((prev) => {
          if (prev.length >= 3) {
            const area = polygonAreaFromCoords(prev); // FIX
            const centroid = polygonCentroidFromCoords(prev); // FIX
            setPolygonAreaSqM(area); // FIX
            setPolygonCentroid(centroid); // FIX
            setIsDrawingPolygon(false); // FIX
            prepareMapForCalcPick();
            setCalcMode('backbone'); // FIX

            const closedCoords = [...prev, prev[0]]; // FIX
            clearPolygonFromMap(map); // FIX

            map.addSource('poly-fill', {
              type: 'geojson', // FIX
              data: {
                type: 'Feature', // FIX
                geometry: { type: 'Polygon', coordinates: [closedCoords] }, // FIX
                properties: {}, // FIX
              },
            }); // FIX
            map.addLayer({
              id: 'poly-fill', // FIX
              type: 'fill', // FIX
              source: 'poly-fill', // FIX
              paint: { 'fill-color': '#EF4444', 'fill-opacity': 0.15 }, // FIX
            }); // FIX
            map.addLayer({
              id: 'poly-line', // FIX
              type: 'line', // FIX
              source: 'poly-fill', // FIX
              paint: {
                'line-color': '#EF4444', // FIX
                'line-width': 2, // FIX
                'line-dasharray': [3, 3], // FIX
              },
            }); // FIX

            toast.success(
              `✅ Area polygon: ${
                area > 1_000_000
                  ? `${(area / 1_000_000).toFixed(3)} km²`
                  : `${Math.round(area).toLocaleString('id-ID')} m²`
              }`, // FIX
            ); // FIX
            toast.info('📡 Sekarang klik titik BACKBONE di peta'); // FIX
          } else {
            toast.warning('Minimal 3 titik untuk membuat polygon'); // FIX
          } // FIX
          return prev; // FIX
        }); // FIX
        lastClickTime = 0; // FIX: reset so triple-click does not chain
        return; // FIX
      } // FIX

      lastClickTime = now; // FIX

      const el = document.createElement('div'); // FIX
      el.style.cssText = `
      width: 10px; height: 10px; border-radius: 50%;
      background: #EF4444; border: 2px solid white;
      box-shadow: 0 1px 4px rgba(0,0,0,0.3);
    `; // FIX
      const marker = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(map); // FIX
      polygonMarkersRef.current.push(marker); // FIX

      setPolygonPoints((prev) => {
        const newPoints = [...prev, [lng, lat] as [number, number]]; // FIX

        if (newPoints.length >= 2) {
          clearPolygonFromMap(map); // FIX
          const previewCoords = [...newPoints]; // FIX
          map.addSource('poly-fill', {
            type: 'geojson', // FIX
            data: {
              type: 'Feature', // FIX
              geometry: { type: 'LineString', coordinates: previewCoords }, // FIX
              properties: {}, // FIX
            },
          }); // FIX
          map.addLayer({
            id: 'poly-line', // FIX
            type: 'line', // FIX
            source: 'poly-fill', // FIX
            paint: {
              'line-color': '#EF4444', // FIX
              'line-width': 2, // FIX
              'line-dasharray': [3, 3], // FIX
            },
          }); // FIX
        } // FIX
        return newPoints; // FIX
      }); // FIX
    }; // FIX

    map.on('click', handlePolyClick); // FIX
    map.getCanvas().style.cursor = 'crosshair'; // FIX

    return () => {
      map.off('click', handlePolyClick); // FIX
      map.getCanvas().style.cursor = ''; // FIX
    }; // FIX
  }, [isDrawingPolygon]);

  // FIX: Map click handler for calculation
  useEffect(() => {
    const map = mapRef.current; // FIX
    if (!map) return; // FIX

    const handleClick = async (e: maplibregl.MapMouseEvent) => {
      const { editMode, activeTool } = useDesignStore.getState();

      // JLM Issue 1/2: calc pick wins over editMode (defense in depth)
      const pickingCalc = calcMode === 'backbone' || calcMode === 'target';

      if (editMode && !pickingCalc) {
        if (useDesignStore.getState().sketchMode) return;
        if (activeTool && activeTool.startsWith('add-')) {
          if (activeTool.startsWith('add-edge-') && useDesignStore.getState().drawingEdgeStartRef !== null) {
            const state = useDesignStore.getState();
            state.setDrawingEdgeCoords([...state.drawingEdgeCoords, [e.lngLat.lng, e.lngLat.lat]]);
            return;
          }

          if (!activeTool.startsWith('add-edge-')) {
            const nodeType = activeTool.replace('add-', '').toUpperCase();
            const cmd = {
              type: 'AddNode' as const,
              refId: crypto.randomUUID(),
              nodeType: nodeType as import('../../map/commands/types').CommandNodeType,
              coordinates: [e.lngLat.lng, e.lngLat.lat] as [number, number],
            };
            useCommandStore.getState().dispatch(cmd);
            return;
          }
        }

        if (activeTool === null) {
          useDesignStore.getState().setSelectedFeatureRef(null);
        }
        return;
      }

      if (isDrawingPolygon) return; // FIX: polygon drawing takes precedence
      if (calcMode === 'idle') return; // FIX
      let { lng, lat } = e.lngLat; // FIX

      // Snap to nearest sketch / design node (JLM Issue 1/2)
      const snapPrefer = calcMode === 'backbone' ? 'backbone' : 'target';
      const snapped = snapToNearest(lng, lat, collectSnapCandidates(snapPrefer), 20);
      if (snapped) {
        lng = snapped.point[0];
        lat = snapped.point[1];
        toast.info(`Snap ke node terdekat (${snapped.distanceM.toFixed(1)} m)`);
      }

      // Extra B: validate against polygon area when in polygon mode
      if (inputMode === 'polygon' && polygonPoints.length >= 3) {
        if (!isPointInPolygonRing(lng, lat, polygonPoints)) {
          toast.warning(
            calcMode === 'backbone'
              ? 'Titik Backbone di luar area polygon — pilih di dalam area atau dekat node desain'
              : 'Titik Target di luar area polygon — pilih di dalam area layanan',
          );
          // Allow continue (free-click still valid for backbone outside polygon in some workflows)
          // but warn clearly. For target inside-service expectation, still accept with warning.
        }
      }

      if (calcMode === 'backbone') {
        backboneMarkerRef.current?.remove(); // FIX
        setBackbonePoint([lng, lat]); // FIX

        const m = new maplibregl.Marker({ color: '#3B82F6' }) // FIX
          .setLngLat([lng, lat]) // FIX
          .setPopup(new maplibregl.Popup().setText('Titik Backbone')) // FIX
          .addTo(map); // FIX
        backboneMarkerRef.current = m; // FIX

        try {
          const backbone = await apiGet<unknown[]>(
            `/map/fiber-backbone?lat=${lat}&lon=${lng}&radius=3000`,
          ); // FIX
          if (backbone?.length > 0) {
            setNearestBackbone(backbone[0] as OsmElement); // FIX
            toast.success(`Ditemukan ${backbone.length} jalur backbone di OSM`); // FIX
          } else {
            toast.info('Tidak ada backbone di OSM — gunakan titik yang Anda pilih'); // FIX
          }
        } catch {
          // FIX: tetap lanjut tanpa Overpass
        }

        if (targetPoint) {
          setCalcMode('result');
          toast.success('Backbone diperbarui — Target tetap. Klik Hitung Sekarang bila siap.');
        } else {
          setCalcMode('target');
          toast.info('Sekarang klik area TARGET / node ODC yang ingin dipasang FTTH');
        }
      } else if (calcMode === 'target') {
        targetMarkerRef.current?.remove(); // FIX
        setTargetPoint([lng, lat]); // FIX
        setCalcMode('result'); // FIX

        const tm = new maplibregl.Marker({ color: '#EF4444' }) // FIX
          .setLngLat([lng, lat]) // FIX
          .setPopup(new maplibregl.Popup().setText('Area Target')) // FIX
          .addTo(map); // FIX
        targetMarkerRef.current = tm; // FIX

        if (inputMode === 'radius') {
          const circle = turf.circle([lng, lat], areaRadius / 1000, {
            steps: 64, // FIX
            units: 'kilometers', // FIX
          }); // FIX

          const circleSourceId = 'calc-circle'; // FIX
          if (map.getLayer('calc-circle-fill')) map.removeLayer('calc-circle-fill'); // FIX
          if (map.getLayer('calc-circle-line')) map.removeLayer('calc-circle-line'); // FIX
          if (map.getSource(circleSourceId)) map.removeSource(circleSourceId); // FIX

          map.addSource(circleSourceId, { type: 'geojson', data: circle }); // FIX
          map.addLayer({
            id: 'calc-circle-fill', // FIX
            type: 'fill', // FIX
            source: circleSourceId, // FIX
            paint: { 'fill-color': '#EF4444', 'fill-opacity': 0.1 }, // FIX
          }); // FIX
          map.addLayer({
            id: 'calc-circle-line', // FIX
            type: 'line', // FIX
            source: circleSourceId, // FIX
            paint: {
              'line-color': '#EF4444', // FIX
              'line-width': 2, // FIX
              'line-dasharray': [3, 3], // FIX
            },
          }); // FIX
        }
      }
    }; // FIX

    map.on('click', handleClick); // FIX
    return () => {
      map.off('click', handleClick); // FIX
    };
  }, [calcMode, areaRadius, isDrawingPolygon, inputMode, targetPoint, polygonPoints]);

  // ── Run calculation ─────────────────────────────────────
  const runCalculation = useCallback(async () => {
    if (!backbonePoint || !targetPoint) {
      toast.error('Pilih titik backbone dan target terlebih dahulu'); // FIX
      return; // FIX
    } // FIX
    if (inputMode === 'polygon' && (!polygonAreaSqM || polygonAreaSqM <= 0)) {
      toast.error('Gambar polygon area terlebih dahulu'); // FIX
      return; // FIX
    } // FIX
    setCalculating(true); // FIX
    suspendedUi = null;
    try {
      const tags = nearestBackbone?.tags; // FIX
      const result = await apiPost<FtthCalcApiResponse>('/map/calculate', {
        targetLat: targetPoint[1], // FIX
        targetLon: targetPoint[0], // FIX
        backboneLat: backbonePoint[1], // FIX
        backboneLon: backbonePoint[0], // FIX
        areaType, // FIX
        areaRadiusMeters: areaRadius, // FIX
        odpPortCapacity, // JLM Issue 3A
        poleSpacingMeters: poleSpacing, // JLM Issue B
        backboneOwner: tags?.operator || tags?.name || 'OSM Data', // FIX
        polygonAreaSqM: inputMode === 'polygon' ? polygonAreaSqM ?? undefined : undefined, // FIX
        polygonCentroidLat:
          inputMode === 'polygon' && polygonCentroid ? polygonCentroid[1] : undefined, // FIX
        polygonCentroidLon:
          inputMode === 'polygon' && polygonCentroid ? polygonCentroid[0] : undefined, // FIX
      }); // FIX
      const mergedResult = mergeCalculationWithHomepasses(useDesignStore.getState().baseTopology, result); // FIX
      setCalcResult(mergedResult); // FIX
      useDesignStore.getState().setCalcData({
        areaType,
        areaRadiusMeters: areaRadius,
        polygonAreaSqM: inputMode === 'polygon' ? polygonAreaSqM ?? undefined : undefined,
        backbonePoint,
        targetPoint,
        polygonCentroid: inputMode === 'polygon' && polygonCentroid ? polygonCentroid : undefined,
      }, mergedResult);
      toast.success('✅ Kalkulasi selesai!'); // FIX
      if (backbonePoint && targetPoint) {
        const rendered = await renderTopology(
          mergedResult, // FIX
          backbonePoint, // FIX
          targetPoint, // FIX
          inputMode === 'polygon' && polygonPoints.length >= 3 ? polygonPoints : null, // FIX
          manualRoutesFromDesign(),
        ); // FIX
        if (rendered) {
          backboneMarkerRef.current?.remove();
          backboneMarkerRef.current = null;
          targetMarkerRef.current?.remove();
          targetMarkerRef.current = null;
          const withHomepass = { ...mergedResult, homepassPoints: rendered.homepassPoints };
          setCalcResult(withHomepass);
          useDesignStore.getState().setCalcData({
            areaType,
            areaRadiusMeters: areaRadius,
            polygonAreaSqM: inputMode === 'polygon' ? polygonAreaSqM ?? undefined : undefined,
            backbonePoint,
            targetPoint,
            polygonCentroid: inputMode === 'polygon' && polygonCentroid ? polygonCentroid : undefined,
          }, withHomepass);
        }
      } // FIX
      setCalcStale(false);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error'; // FIX
      toast.error(`Kalkulasi gagal: ${msg}`); // FIX
    } finally {
      setCalculating(false); // FIX
    } // FIX
  }, [
    backbonePoint, // FIX
    targetPoint, // FIX
    areaType, // FIX
    areaRadius, // FIX
    odpPortCapacity, // JLM Issue 3A
    poleSpacing, // JLM Issue B
    nearestBackbone, // FIX
    inputMode, // FIX
    polygonAreaSqM, // FIX
    polygonCentroid, // FIX
    polygonPoints, // FIX
    renderTopology, // FIX
  ]);

  useEffect(() => {
    if (!calcResult) {
      setCalcStale(false);
      return;
    }
    let stamp = {
      nodes: useDesignStore.getState().nodes,
      edges: useDesignStore.getState().edges,
    };
    return useDesignStore.subscribe((state) => {
      if (state.nodes === stamp.nodes && state.edges === stamp.edges) return;
      stamp = { nodes: state.nodes, edges: state.edges };
      setCalcStale(true);
    });
  }, [calcResult]);

  const runSketchCalculation = useCallback(async () => {
    const state = useDesignStore.getState();
    const planned = planSketchCalculation({
      nodes: Object.values(state.nodes).map((node) => ({
        type: node.type,
        coordinates: node.coordinates,
      })),
      edges: Object.values(state.edges).map((edge) => ({
        type: edge.type,
        coordinates: edge.coordinates,
      })),
      sketchLines: sketchLinesFromStore(),
      areaRadiusM: areaRadius,
    });
    if (planned.ok === false) {
      toast.error(planned.error);
      return;
    }
    const { plan } = planned;
    const usePolygon =
      inputMode === 'polygon' && polygonPoints.length >= 3 && (polygonAreaSqM ?? 0) > 0;
    const radiusM = usePolygon ? areaRadius : plan.radiusM;
    setBackbonePoint(plan.backbone);
    setTargetPoint(plan.target);
    setCalculating(true);
    suspendedUi = null;
    try {
      const result = await apiPost<FtthCalcApiResponse>('/map/calculate', {
        targetLat: plan.target[1],
        targetLon: plan.target[0],
        backboneLat: plan.backbone[1],
        backboneLon: plan.backbone[0],
        areaType,
        areaRadiusMeters: radiusM,
        odpPortCapacity,
        poleSpacingMeters: poleSpacing,
        backboneOwner: 'Desain manual',
        polygonAreaSqM: usePolygon ? polygonAreaSqM ?? undefined : undefined,
        polygonCentroidLat: usePolygon && polygonCentroid ? polygonCentroid[1] : undefined,
        polygonCentroidLon: usePolygon && polygonCentroid ? polygonCentroid[0] : undefined,
      });
      const mergedResult = mergeCalculationWithHomepasses(
        useDesignStore.getState().baseTopology,
        result,
      );
      if (plan.oltCount > 1) {
        toast.info('Beberapa OLT ada. Kalkulasi memakai OLT pertama. OLT lain tidak dipindahkan.');
      }
      if (plan.capped) {
        toast.warning(
          'Area desain lebih luas dari batas pencarian bangunan 2 km. Homepass di luar batas itu tidak diambil.',
        );
      }
      const rendered = await renderTopology(
        mergedResult,
        plan.backbone,
        plan.target,
        usePolygon ? polygonPoints : null,
        plan.routes,
      );
      if (rendered) {
        backboneMarkerRef.current?.remove();
        backboneMarkerRef.current = null;
        targetMarkerRef.current?.remove();
        targetMarkerRef.current = null;
      }
      const withHomepass = rendered
        ? { ...mergedResult, homepassPoints: rendered.homepassPoints }
        : mergedResult;
      setCalcResult(withHomepass);
      useDesignStore.getState().setCalcData(
        {
          areaType,
          areaRadiusMeters: radiusM,
          polygonAreaSqM: usePolygon ? polygonAreaSqM ?? undefined : undefined,
          backbonePoint: plan.backbone,
          targetPoint: plan.target,
          polygonCentroid: usePolygon && polygonCentroid ? polygonCentroid : undefined,
        },
        withHomepass,
      );
      setCalcMode('result');
      setCalcStale(false);
      if (useDesignStore.getState().editMode) useDesignStore.getState().setEditMode(false);
      toast.success('Kalkulasi Sketch memakai objek manual yang sudah ada.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error';
      toast.error(`Kalkulasi Sketch gagal: ${msg}. Desain manual tetap ada.`);
    } finally {
      setCalculating(false);
    }
  }, [
    areaRadius,
    areaType,
    inputMode,
    odpPortCapacity,
    poleSpacing,
    polygonAreaSqM,
    polygonCentroid,
    polygonPoints,
    renderTopology,
    setCalcMode,
  ]);

  const recalculateEditedGeometry = useCallback(async () => {
    if (!calcResult) {
      toast.error('Belum ada hasil perhitungan.');
      return;
    }
    const map = mapRef.current;
    const feederData = map ? readGeoJsonSourceData(map.getSource('topo-feeder')) : null;
    const distData = map ? readGeoJsonSourceData(map.getSource('topo-distribution')) : null;
    const feederGeom = feederData as { geometry?: { type?: string; coordinates?: number[][] } } | null;
    const feeder = feederGeom?.geometry?.type === 'LineString' && Array.isArray(feederGeom.geometry.coordinates)
      ? feederGeom.geometry.coordinates.filter((point) => point.length >= 2).map((point) => [point[0], point[1]] as [number, number])
      : null;
    const distGeom = distData as { features?: Array<{ geometry?: { type?: string; coordinates?: number[][] } }> } | null;
    const distribution = (distGeom?.features ?? []).flatMap((feature) => {
      if (feature.geometry?.type !== 'LineString' || !Array.isArray(feature.geometry.coordinates)) return [];
      const line = feature.geometry.coordinates.filter((point) => point.length >= 2).map((point) => [point[0], point[1]] as [number, number]);
      return line.length >= 2 ? [line] : [];
    });
    const edges = Object.values(useDesignStore.getState().edges);
    const sketchFeatures = useDesignStore.getState().sketchTopology?.features ?? [];
    const lineOf = (data: unknown): [number, number][][] => {
      const record = data as { features?: Array<{ geometry?: { type?: string; coordinates?: number[][] } }> } | null;
      return (record?.features ?? []).flatMap((feature) => {
        if (feature.geometry?.type !== 'LineString' || !Array.isArray(feature.geometry.coordinates)) return [];
        const line = feature.geometry.coordinates.filter((point) => point.length >= 2).map((point) => [point[0], point[1]] as [number, number]);
        return line.length >= 2 ? [line] : [];
      });
    };
    const dropSource = map ? readGeoJsonSourceData(map.getSource('topo-drop')) : null;
    const sketchDrop = sketchLinesOfType(sketchFeatures, 'DROP');
    const dropLines = dropSource != null || sketchDrop.length > 0
      ? [...lineOf(dropSource), ...sketchDrop]
      : undefined;
    const pointCount = (data: unknown): number | undefined => {
      const record = data as { type?: string; features?: unknown[]; geometry?: { type?: string } } | null;
      if (!record) return undefined;
      if (record.type === 'Feature' && record.geometry?.type === 'Point') return 1;
      return Array.isArray(record.features) ? record.features.length : undefined;
    };
    const measured = measureCableGeometry({
      feeder,
      distribution,
      designFeeders: edges.filter((edge) => edge.type === 'FEEDER').map((edge) => edge.coordinates),
      designDistribution: edges.filter((edge) => edge.type === 'DISTRIBUTION').map((edge) => edge.coordinates),
      sketchFeeders: sketchLinesOfType(sketchFeatures, 'FEEDER'),
      sketchDistribution: sketchLinesOfType(sketchFeatures, 'DISTRIBUTION'),
      dropLines,
    });
    setCalculating(true);
    try {
      const reconciled = reconcileEngineering(calcResult, {
        ...measured,
        odpCount: pointCount(map ? readGeoJsonSourceData(map.getSource('topo-odp')) : null),
        odcCount: pointCount(map ? readGeoJsonSourceData(map.getSource('topo-odc')) : null),
      });
      if (reconciled.ok === false) throw new Error(reconciled.error);
      setCalcResult(reconciled.result);
      setCalcStale(false);
      toast.success('Perhitungan mengikuti geometri terakhir. Desain tidak dibuat ulang.');
    } catch (err: unknown) {
      toast.error(`${err instanceof Error ? err.message : 'Hitung ulang gagal.'} Desain dan angka sebelumnya tidak diubah.`);
    } finally {
      setCalculating(false);
    }
  }, [calcResult, mapRef]);

  return {
    polygonMarkersRef,
    calcMode,
    setCalcMode,
    backbonePoint,
    setBackbonePoint,
    targetPoint,
    setTargetPoint,
    areaType,
    setAreaType,
    areaRadius,
    setAreaRadius,
    odpPortCapacity,
    setOdpPortCapacity,
    poleSpacing,
    setPoleSpacing,
    calcResult,
    calcStale,
    setCalcStale,
    recalculateEditedGeometry,
    setCalcResult,
    calculating,
    nearestBackbone,
    setNearestBackbone,
    runCalculation,
    runSketchCalculation,
    handleStartCalc,
    startCalculation,
    clearCalcGraphics,
    abortCalculation,
    remapBackbone,
    remapTarget,
  };
}
