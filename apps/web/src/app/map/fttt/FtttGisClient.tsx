'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { toast } from 'sonner';
import { apiDelete, apiGet, apiPatch, apiPost } from '../../../lib/api';
import { kmlTextFromFile, polylinesFromKmz } from './ftttKmz';
import { classifyTowerImport, parseTowerCsv, parseTowerKml } from './ftttTowerImport';
import {
  appendDrawVertex,
  commitManualLink,
  previewDrawLine,
  undoDrawVertex,
  type DrawVertex,
} from './ftttLinkDraw';
import {
  createEquipmentElement,
  equipmentDetailLines,
  equipmentMarkersForRoute,
  SPLICE_MAP_NOTE,
} from './ftttEquipmentMarkers';

type TowerType = 'SST' | 'MONOPOLE' | 'MCV';
type WorkStatus = 'EXISTING' | 'ON_PROGRESS' | 'PLANNING';
type AreaMethod = 'RADIUS' | 'POLYGON';
type MapMode = 'idle' | 'center' | 'polygon' | 'tower' | 'link';
type WorkflowStage = 'towers' | 'links' | 'area' | 'params' | 'topology' | 'review';
type LngLat = [number, number];
type CalcStatus = 'current' | 'stale' | 'failed';

type Tower = {
  id: string;
  name: string;
  code: string | null;
  latitude: number;
  longitude: number;
  towerType: TowerType | null;
  notes: string | null;
};

type FiberLink = {
  id: string;
  startTowerId: string;
  endTowerId: string;
  startTower: { id: string; name: string; code: string | null };
  endTower: { id: string; name: string; code: string | null };
  coordinates: LngLat[];
  workStatus: WorkStatus;
  geometrySource: 'MANUAL' | 'KMZ' | 'ENGINE' | 'USER_EDIT';
  notes: string | null;
};

type FtttRoute = {
  routeId: string;
  routeName: string;
  routeType: string;
  color: string;
  crossesWater: boolean;
  coordinates: LngLat[];
  labelAt: LngLat;
  distanceM: number;
  foCableM: number;
  manholeCount: number;
  manholes: LngLat[];
  handholeCount: number;
  handholes: LngLat[];
  poleCount: number;
  poles: LngLat[];
  spliceCount: number;
  supportingWork: string[];
  estimatedCostIdr: number;
  advantages: string[];
  considerations: string[];
  calcStatus?: CalcStatus;
  failureMessage?: string;
};

type StarBranch = {
  status: 'ok' | 'failed';
  message?: string;
  destinationTower: { id: string; name: string };
  routes: FtttRoute[];
};

type CalcResponse = {
  startTower: { id: string; name: string };
  branches: StarBranch[];
  existingReferences: Array<{ id: string; name: string; distanceToStartM: number }>;
  decisionSupport: string;
  classificationNote: string;
  waterAssessment: { dataAvailable: boolean; note: string; setbackMeters: number | null };
  parameterNote: string;
  roiNote?: string;
};

const WORK_META: Record<WorkStatus, { label: string; color: string }> = {
  EXISTING: { label: 'Existing', color: '#2563EB' },
  ON_PROGRESS: { label: 'On Progress', color: '#DC2626' },
  PLANNING: { label: 'Planning', color: '#16A34A' },
};

const TOWER_TYPES: TowerType[] = ['SST', 'MONOPOLE', 'MCV'];

const ROUTE_TYPE_LABEL: Record<string, string> = {
  MAIN_ROAD: 'Main Road',
  LOCAL_ROAD: 'Local Road',
  ALTERNATIVE: 'Alternative Route',
  ALTERNATIVE_CROSSING: 'Alternative Crossing',
};

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const PARAMS_KEY = 'permatrax-gis-fttt-params';

const BASEMAP_STYLE = {
  version: 8 as const,
  sources: {
    osm: {
      type: 'raster' as const,
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      attribution: '© OpenStreetMap',
    },
    satellite: {
      type: 'raster' as const,
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      attribution: '© Esri',
    },
  },
  layers: [
    { id: 'basemap-osm', type: 'raster' as const, source: 'osm', layout: { visibility: 'visible' as const } },
    { id: 'basemap-satellite', type: 'raster' as const, source: 'satellite', layout: { visibility: 'none' as const } },
  ],
};

function haversine(a: LngLat, b: LngLat): number {
  const R = 6371000;
  const dLat = ((b[1] - a[1]) * Math.PI) / 180;
  const dLon = ((b[0] - a[0]) * Math.PI) / 180;
  const lat1 = (a[1] * Math.PI) / 180;
  const lat2 = (b[1] * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function pointInPolygon(point: LngLat, ring: LngLat[]): boolean {
  if (ring.length < 3) return false;
  const x = point[0];
  const y = point[1];
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function circleRing(center: LngLat, radiusM: number): LngLat[] {
  const lat = (center[1] * Math.PI) / 180;
  const mx = 111320 * Math.cos(lat);
  const my = 110540;
  const ring: LngLat[] = [];
  for (let i = 0; i <= 64; i++) {
    const ang = (i / 64) * Math.PI * 2;
    ring.push([center[0] + (Math.cos(ang) * radiusM) / mx, center[1] + (Math.sin(ang) * radiusM) / my]);
  }
  return ring;
}

function formatMeters(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(2)} km`;
  return `${Math.round(m)} m`;
}

function formatIdr(n: number): string {
  return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(n);
}

function num(value: string): number | undefined {
  if (value.trim() === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

export function FtttGisClient() {
  const mapRef = useRef<maplibregl.Map | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef<MapMode>('idle');
  const linkVerticesRef = useRef<DrawVertex[]>([]);
  const drawContextRef = useRef({ towers: [] as Tower[], linkStartId: '', linkEndId: '' });
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const labelMarkersRef = useRef<maplibregl.Marker[]>([]);
  const editMarkersRef = useRef<maplibregl.Marker[]>([]);
  const infraMarkersRef = useRef<maplibregl.Marker[]>([]);
  const equipmentPopupRef = useRef<maplibregl.Popup | null>(null);

  const [mapReady, setMapReady] = useState(false);
  const [stage, setStage] = useState<WorkflowStage>('towers');
  const [planningOpen, setPlanningOpen] = useState(false);
  const [basemap, setBasemap] = useState<'osm' | 'satellite'>('osm');
  const [mode, setMode] = useState<MapMode>('idle');
  const [towers, setTowers] = useState<Tower[]>([]);
  const [fiberLinks, setFiberLinks] = useState<FiberLink[]>([]);
  const [areaMethod, setAreaMethod] = useState<AreaMethod>('RADIUS');
  const [radiusText, setRadiusText] = useState('');
  const [center, setCenter] = useState<LngLat | null>(null);
  const [polygon, setPolygon] = useState<LngLat[]>([]);
  const [poleSpacing, setPoleSpacing] = useState('');
  const [slack, setSlack] = useState('');
  const [manholeSpacing, setManholeSpacing] = useState('');
  const [handholeSpacing, setHandholeSpacing] = useState('');
  const [splicesPerManhole, setSplicesPerManhole] = useState('');
  const [splicesPerTower, setSplicesPerTower] = useState('');
  const [costCable, setCostCable] = useState('');
  const [costManhole, setCostManhole] = useState('');
  const [costHandhole, setCostHandhole] = useState('');
  const [costSplice, setCostSplice] = useState('');
  const [costPole, setCostPole] = useState('');
  const [waterSurcharge, setWaterSurcharge] = useState('');
  const [waterSetback, setWaterSetback] = useState('');
  const [startId, setStartId] = useState('');
  const [destIds, setDestIds] = useState<string[]>([]);
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftPoint, setDraftPoint] = useState<LngLat | null>(null);
  const [draftLat, setDraftLat] = useState('');
  const [draftLng, setDraftLng] = useState('');
  const [importingTowers, setImportingTowers] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [draftCode, setDraftCode] = useState('');
  const [draftType, setDraftType] = useState<TowerType | ''>('');
  const [draftNotes, setDraftNotes] = useState('');
  const [linkStartId, setLinkStartId] = useState('');
  const [linkEndId, setLinkEndId] = useState('');
  const [linkStatus, setLinkStatus] = useState<WorkStatus>('EXISTING');
  const [linkVertices, setLinkVertices] = useState<DrawVertex[]>([]);
  const [kmzLines, setKmzLines] = useState<LngLat[][]>([]);
  const [kmzIndex, setKmzIndex] = useState(0);
  const [savingLink, setSavingLink] = useState(false);
  const [discoveryNote, setDiscoveryNote] = useState<string | null>(null);
  const [discoveredTowerIds, setDiscoveredTowerIds] = useState<string[] | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftId, setDraftId] = useState<string | null>(null);
  const [savedDrafts, setSavedDrafts] = useState<Array<{ id: string; name: string; updatedAt: string }>>([]);
  const [recalculating, setRecalculating] = useState(false);
  const [savingTower, setSavingTower] = useState(false);
  const [calculating, setCalculating] = useState(false);
  const [result, setResult] = useState<CalcResponse | null>(null);
  const [activeRouteId, setActiveRouteId] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    linkVerticesRef.current = linkVertices;
  }, [linkVertices]);

  useEffect(() => {
    if (mode === 'link') return;
    setLinkVertices((prev) => (prev.length === 0 ? prev : []));
  }, [mode]);

  drawContextRef.current = { towers, linkStartId, linkEndId };

  const undoLinkVertex = useCallback(() => {
    setLinkVertices((prev) => undoDrawVertex(prev));
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (modeRef.current !== 'link') return;
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== 'z') return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (linkVerticesRef.current.length === 0) return;
      event.preventDefault();
      undoLinkVertex();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undoLinkVertex]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(PARAMS_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as Record<string, string>;
      if (saved.radiusText) setRadiusText(saved.radiusText);
      if (saved.poleSpacing) setPoleSpacing(saved.poleSpacing);
      if (saved.slack) setSlack(saved.slack);
      if (saved.manholeSpacing) setManholeSpacing(saved.manholeSpacing);
      if (saved.handholeSpacing) setHandholeSpacing(saved.handholeSpacing);
      if (saved.splicesPerManhole) setSplicesPerManhole(saved.splicesPerManhole);
      if (saved.splicesPerTower) setSplicesPerTower(saved.splicesPerTower);
      if (saved.costCable) setCostCable(saved.costCable);
      if (saved.costManhole) setCostManhole(saved.costManhole);
      if (saved.costHandhole) setCostHandhole(saved.costHandhole);
      if (saved.costSplice) setCostSplice(saved.costSplice);
      if (saved.costPole) setCostPole(saved.costPole);
      if (saved.waterSurcharge) setWaterSurcharge(saved.waterSurcharge);
      if (saved.waterSetback) setWaterSetback(saved.waterSetback);
    } catch {
      /* ignore broken local draft */
    }
  }, []);

  const loadTowers = useCallback(async () => {
    const [rows, links, drafts] = await Promise.all([
      apiGet<Tower[]>('/map/fttt/towers'),
      apiGet<FiberLink[]>('/map/fttt/fiber-links'),
      apiGet<Array<{ id: string; name: string; updatedAt: string }>>('/map/fttt/drafts'),
    ]);
    setFiberLinks(links);
    setSavedDrafts(drafts);
    setTowers(rows);
  }, []);

  useEffect(() => {
    void loadTowers().catch((err: Error) => toast.error(err.message || 'Gagal memuat tower'));
  }, [loadTowers]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: BASEMAP_STYLE,
      center: [106.8456, -6.2088],
      zoom: 11,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('load', () => {
      map.addSource('fttt-area', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({ id: 'fttt-area-fill', type: 'fill', source: 'fttt-area', paint: { 'fill-color': '#2563EB', 'fill-opacity': 0.12 } });
      map.addLayer({ id: 'fttt-area-line', type: 'line', source: 'fttt-area', paint: { 'line-color': '#1D4ED8', 'line-width': 2, 'line-dasharray': [1.2, 1.2] } });
      map.addSource('fttt-routes', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'fttt-route-casing',
        type: 'line',
        source: 'fttt-routes',
        filter: ['==', ['get', 'active'], true],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#111827', 'line-width': 10, 'line-opacity': 0.85 },
      });
      map.addLayer({
        id: 'fttt-route-line',
        type: 'line',
        source: 'fttt-routes',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['case', ['==', ['get', 'active'], true], 6, 4],
          'line-opacity': ['case', ['==', ['get', 'dimmed'], true], 0.28, 0.95],
        },
      });
      map.addSource('fttt-links', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'fttt-links',
        type: 'line',
        source: 'fttt-links',
        paint: { 'line-color': ['get', 'color'], 'line-width': 3, 'line-opacity': 0.85 },
      });
      map.addSource('fttt-infra', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'fttt-infra',
        type: 'circle',
        source: 'fttt-infra',
        paint: {
          'circle-radius': 4,
          'circle-color': ['match', ['get', 'kind'], 'pole', '#6B7280', 'manhole', '#7C3AED', 'handhole', '#0891B2', '#6B7280'],
          'circle-stroke-width': 1,
          'circle-stroke-color': '#ffffff',
        },
      });
      map.on('click', 'fttt-route-line', (event) => {
        if (modeRef.current !== 'idle') return;
        const routeId = event.features?.[0]?.properties?.routeId;
        if (typeof routeId === 'string') setActiveRouteId(routeId);
      });
      map.on('mouseenter', 'fttt-route-line', () => {
        if (modeRef.current === 'idle') map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'fttt-route-line', () => {
        map.getCanvas().style.cursor = '';
      });
      setMapReady(true);
    });
    map.on('click', (event) => {
      const ll: LngLat = [event.lngLat.lng, event.lngLat.lat];
      const current = modeRef.current;
      if (current === 'center') {
        setCenter(ll);
        setMode('idle');
        return;
      }
      if (current === 'polygon') {
        setPolygon((prev) => [...prev, ll]);
        return;
      }
      if (current === 'tower') {
        setDraftPoint(ll);
        setDraftLat(String(ll[1]));
        setDraftLng(String(ll[0]));
        setMode('idle');
        return;
      }
      if (current === 'link') {
        const ctx = drawContextRef.current;
        const startTower = ctx.towers.find((tower) => tower.id === ctx.linkStartId);
        const endTower = ctx.towers.find((tower) => tower.id === ctx.linkEndId);
        const project = (point: LngLat) => {
          const projected = map.project(point);
          return { x: projected.x, y: projected.y };
        };
        const next = appendDrawVertex(
          linkVerticesRef.current,
          ll,
          startTower ? { id: startTower.id, coordinates: [startTower.longitude, startTower.latitude] } : null,
          endTower ? { id: endTower.id, coordinates: [endTower.longitude, endTower.latitude] } : null,
          project,
          haversine,
        );
        linkVerticesRef.current = next;
        setLinkVertices(next);
        const added = next[next.length - 1];
        if (added?.snappedTowerId && added.snappedTowerId === startTower?.id) {
          toast.message(`Terhubung ke starting tower ${startTower?.name ?? ''}.`);
        } else if (added?.snappedTowerId && added.snappedTowerId === endTower?.id) {
          toast.message(`Terhubung ke ending tower ${endTower?.name ?? ''}.`);
        }
      }
    });
    mapRef.current = map;
    return () => {
      markersRef.current.forEach((marker) => marker.remove());
      labelMarkersRef.current.forEach((marker) => marker.remove());
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    map.setLayoutProperty('basemap-osm', 'visibility', basemap === 'osm' ? 'visible' : 'none');
    map.setLayoutProperty('basemap-satellite', 'visibility', basemap === 'satellite' ? 'visible' : 'none');
  }, [basemap, mapReady]);

  const radiusM = num(radiusText);
  const areaRing = useMemo(() => {
    if (areaMethod === 'RADIUS' && center && radiusM && radiusM > 0) return circleRing(center, radiusM);
    if (areaMethod === 'POLYGON' && polygon.length >= 3) return [...polygon, polygon[0]];
    return null;
  }, [areaMethod, center, radiusM, polygon]);

  const towerInArea = useCallback(
    (tower: Tower) => {
      const point: LngLat = [tower.longitude, tower.latitude];
      if (areaMethod === 'RADIUS') {
        if (!center || !radiusM || radiusM <= 0) return false;
        return haversine(point, center) <= radiusM + 0.5;
      }
      if (polygon.length < 3) return false;
      return pointInPolygon(point, polygon);
    },
    [areaMethod, center, radiusM, polygon],
  );

  const selectable = useMemo(() => towers.filter(towerInArea), [towers, towerInArea]);

  const linkLine = useMemo(
    () => previewDrawLine(linkVertices, linkStartId, linkEndId, (id) => {
      const tower = towers.find((item) => item.id === id);
      return tower ? [tower.longitude, tower.latitude] : null;
    }),
    [linkVertices, linkStartId, linkEndId, towers],
  );

  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    const source = map.getSource('fttt-area') as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    if (!areaRing) {
      source.setData(EMPTY_FC);
      return;
    }
    source.setData({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: { type: 'Polygon', coordinates: [areaRing] },
        },
      ],
    });
  }, [areaRing, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    const active = activeRouteId;
    const branch = result?.branches.find((item) => item.destinationTower.id === activeBranchId) ?? result?.branches.find((item) => item.status === 'ok');
    const routes = branch?.routes ?? [];
    const routeSource = map.getSource('fttt-routes') as maplibregl.GeoJSONSource | undefined;
    const infraSource = map.getSource('fttt-infra') as maplibregl.GeoJSONSource | undefined;
    if (!routeSource || !infraSource) return;
    routeSource.setData({
      type: 'FeatureCollection',
      features: routes.map((route) => ({
        type: 'Feature',
        properties: {
          routeId: route.routeId,
          color: active && route.routeId !== active ? '#9CA3AF' : route.color,
          active: route.routeId === active,
          dimmed: Boolean(active && route.routeId !== active),
        },
        geometry: { type: 'LineString', coordinates: route.coordinates },
      })),
    });
    labelMarkersRef.current.forEach((marker) => marker.remove());
    labelMarkersRef.current = routes.map((route) => {
      const el = document.createElement('div');
      el.textContent = route.routeId;
      el.style.background = route.routeId === active ? route.color : active ? '#9CA3AF' : route.color;
      el.style.color = '#111827';
      el.style.fontWeight = '800';
      el.style.fontSize = '12px';
      el.style.padding = '2px 6px';
      el.style.borderRadius = '6px';
      el.style.border = '1px solid white';
      el.style.boxShadow = '0 1px 4px rgba(0,0,0,0.25)';
      return new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(route.labelAt).addTo(map);
    });
    const selected = routes.find((route) => route.routeId === active);
    infraSource.setData(EMPTY_FC);
    infraMarkersRef.current.forEach((marker) => marker.remove());
    infraMarkersRef.current = [];
    equipmentPopupRef.current?.remove();
    equipmentPopupRef.current = null;
    const equipment = equipmentMarkersForRoute(selected);
    infraMarkersRef.current = equipment.map((item) => {
      const el = createEquipmentElement(item);
      el.addEventListener('click', (event) => {
        event.stopPropagation();
        const root = document.createElement('div');
        root.style.fontSize = '12px';
        root.style.lineHeight = '1.45';
        root.style.color = '#0F172A';
        for (const line of equipmentDetailLines(item)) {
          const row = document.createElement('div');
          row.textContent = line;
          root.appendChild(row);
        }
        equipmentPopupRef.current?.remove();
        equipmentPopupRef.current = new maplibregl.Popup({ closeButton: true, closeOnClick: true, maxWidth: '260px', offset: 14 })
          .setLngLat(item.coordinates)
          .setDOMContent(root)
          .addTo(map);
      });
      return new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(item.coordinates).addTo(map);
    });
    return () => {
      infraMarkersRef.current.forEach((marker) => marker.remove());
      infraMarkersRef.current = [];
      equipmentPopupRef.current?.remove();
      equipmentPopupRef.current = null;
    };
  }, [result, activeRouteId, activeBranchId, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = towers.map((tower) => {
      const el = document.createElement('div');
      el.textContent = 'T';
      el.style.width = '18px';
      el.style.height = '18px';
      el.style.borderRadius = '50%';
      el.style.background = '#0F766E';
      el.style.color = '#ffffff';
      el.style.fontSize = '10px';
      el.style.fontWeight = '800';
      el.style.display = 'flex';
      el.style.alignItems = 'center';
      el.style.justifyContent = 'center';
      el.style.border = tower.id === startId || destIds.includes(tower.id) ? '3px solid #111827' : '2px solid white';
      el.style.boxShadow = '0 1px 4px rgba(0,0,0,0.35)';
      el.title = `Tower — ${tower.name}${tower.towerType ? ` · ${tower.towerType}` : ''}`;
      const marker = new maplibregl.Marker({ element: el }).setLngLat([tower.longitude, tower.latitude]).addTo(map);
      return marker;
    });
  }, [towers, mapReady, startId, destIds]);

  useEffect(() => {
    const map = mapRef.current;
    if (!mapReady || !map) return;
    const source = map.getSource('fttt-links') as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const preview = kmzLines[kmzIndex] ?? (linkLine.length >= 2 ? linkLine : null);
    const features: GeoJSON.Feature[] = fiberLinks.map((link) => ({
      type: 'Feature',
      properties: { color: WORK_META[link.workStatus].color },
      geometry: { type: 'LineString', coordinates: link.coordinates },
    }));
    if (preview) {
      features.push({
        type: 'Feature',
        properties: { color: '#111827' },
        geometry: { type: 'LineString', coordinates: preview },
      });
    }
    source.setData({ type: 'FeatureCollection', features });
  }, [fiberLinks, mapReady, kmzLines, kmzIndex, linkLine]);

  function rememberParams() {
    const payload = {
      radiusText, poleSpacing, slack, manholeSpacing, handholeSpacing,
      splicesPerManhole, splicesPerTower, costCable, costManhole, costHandhole,
      costSplice, costPole, waterSurcharge, waterSetback,
    };
    localStorage.setItem(PARAMS_KEY, JSON.stringify(payload));
  }

  function fillExampleParams() {
    setPoleSpacing('50');
    setSlack('0.05');
    setManholeSpacing('200');
    setHandholeSpacing('100');
    setSplicesPerManhole('1');
    setSplicesPerTower('2');
    setCostCable('15000');
    setCostManhole('2500000');
    setCostHandhole('750000');
    setCostSplice('150000');
    setCostPole('350000');
    toast.message('Contoh parameter diisi. Angka ini bukan standar harga JIP — ubah sesuai project.');
  }

  function typedTowerPoint(): LngLat | null {
    const latitude = Number(draftLat);
    const longitude = Number(draftLng);
    if (Number.isFinite(latitude) && Number.isFinite(longitude) && latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180) {
      return [longitude, latitude];
    }
    return draftPoint;
  }

  async function saveTower() {
    const point = typedTowerPoint();
    if (!point || !draftName.trim()) {
      toast.error('Isi nama, latitude, dan longitude. Koordinat bisa diketik atau diambil dari klik peta.');
      return;
    }
    setSavingTower(true);
    try {
      await apiPost('/map/fttt/towers', {
        name: draftName.trim(),
        code: draftCode.trim() || undefined,
        latitude: point[1],
        longitude: point[0],
        towerType: draftType || undefined,
        notes: draftNotes.trim() || undefined,
      });
      setDraftName('');
      setDraftCode('');
      setDraftType('');
      setDraftNotes('');
      setDraftPoint(null);
      setDraftLat('');
      setDraftLng('');
      await loadTowers();
      toast.success('Tower disimpan.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menyimpan tower');
    } finally {
      setSavingTower(false);
    }
  }

  async function importTowerFile(file: File) {
    setImportingTowers(true);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.csv')) {
        const parsed = parseTowerCsv(await file.text());
        if (parsed.rows.length === 0) {
          toast.error(parsed.errors[0] ?? 'Tidak ada tower yang bisa didaftarkan.');
          return;
        }
        const failures = [...parsed.errors];
        let saved = 0;
        for (const row of parsed.rows) {
          try {
            await apiPost('/map/fttt/towers', row);
            saved += 1;
          } catch (err) {
            failures.push(`${row.name}: ${err instanceof Error ? err.message : 'gagal disimpan'}`);
          }
        }
        await loadTowers();
        if (saved === 0) {
          toast.error(failures[0] ?? 'Import gagal. Tidak ada tower yang disimpan.');
          return;
        }
        if (failures.length > 0) {
          toast.warning(`${saved} tower tersimpan. ${failures.length} baris ditolak.`);
          return;
        }
        toast.success(`${saved} tower diimpor.`);
        return;
      }
      if (!lower.endsWith('.kml') && !lower.endsWith('.kmz')) {
        toast.error('Format tidak didukung. Gunakan CSV, KMZ, atau KML.');
        return;
      }
      const parsed = parseTowerKml(await kmlTextFromFile(file));
      const classified = classifyTowerImport(parsed.rows, towers);
      const failures = [...parsed.errors, ...classified.errors];
      let created = 0;
      let updated = 0;
      for (const job of classified.jobs) {
        const body: Record<string, unknown> = {
          name: job.row.name,
          code: job.row.code,
          latitude: job.row.latitude,
          longitude: job.row.longitude,
        };
        if (job.row.towerType) body.towerType = job.row.towerType;
        if (job.row.notes) body.notes = job.row.notes;
        try {
          if (job.kind === 'update' && job.id) {
            await apiPatch(`/map/fttt/towers/${job.id}`, body);
            updated += 1;
          } else {
            await apiPost('/map/fttt/towers', body);
            created += 1;
          }
        } catch (err) {
          failures.push(`${job.row.code ?? job.row.name}: ${err instanceof Error ? err.message : 'gagal disimpan'}`);
        }
      }
      await loadTowers();
      const saved = created + updated;
      if (saved === 0) {
        toast.error(failures[0] ?? 'Import gagal. Tidak ada tower yang disimpan.');
        return;
      }
      const summary = `${created} tower baru, ${updated} tower diperbarui.`;
      if (failures.length > 0) {
        toast.warning(`${summary} ${failures.length} entri ditolak.`);
        return;
      }
      toast.success(summary);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'File tower tidak bisa dibaca.');
    } finally {
      setImportingTowers(false);
    }
  }

  function openPlanning() {
    setPlanningOpen(true);
    setStage('area');
  }

  async function removeTower(tower: Tower) {
    if (!window.confirm(`Hapus tower ${tower.name}?`)) return;
    try {
      await apiDelete(`/map/fttt/towers/${tower.id}`);
      if (startId === tower.id) setStartId('');
      setDestIds((prev) => prev.filter((id) => id !== tower.id));
      setTowers((prev) => prev.filter((row) => row.id !== tower.id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menghapus tower');
    }
  }

  async function runSearch() {
    if (!search.trim()) return;
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(search)}`);
      const rows = (await res.json()) as Array<{ lon: string; lat: string }>;
      if (!rows[0] || !mapRef.current) {
        toast.error('Lokasi tidak ditemukan.');
        return;
      }
      mapRef.current.flyTo({ center: [Number(rows[0].lon), Number(rows[0].lat)], zoom: 14 });
    } catch {
      toast.error('Pencarian lokasi gagal.');
    }
  }

  async function calculate() {
    const pole = num(poleSpacing);
    const slackRatio = num(slack);
    const manhole = num(manholeSpacing);
    const handhole = num(handholeSpacing);
    const spliceManhole = num(splicesPerManhole);
    const spliceTower = num(splicesPerTower);
    const cable = num(costCable);
    const manholeCost = num(costManhole);
    const handholeCost = num(costHandhole);
    const spliceCost = num(costSplice);
    const poleCost = num(costPole);
    if (!startId || destIds.length === 0 || destIds.includes(startId)) {
      toast.error('Pilih starting tower dan minimal satu destination tower yang berbeda.');
      return;
    }
    if (areaMethod === 'RADIUS' && (!center || !radiusM || radiusM <= 0)) {
      toast.error('Isi radius (meter) dan tentukan pusat area. Radius tidak diisi otomatis.');
      return;
    }
    if (areaMethod === 'POLYGON' && polygon.length < 3) {
      toast.error('Gambar polygon minimal 3 titik.');
      return;
    }
    if (
      pole == null || slackRatio == null || manhole == null || handhole == null ||
      spliceManhole == null || spliceTower == null || cable == null || manholeCost == null ||
      handholeCost == null || spliceCost == null || poleCost == null
    ) {
      toast.error('Lengkapi parameter planning. Harga boleh 0, tetapi kolomnya harus diisi.');
      return;
    }
    rememberParams();
    setCalculating(true);
    setActiveRouteId(null);
    setEditing(false);
    try {
      const rates: Record<string, number> = {
        poleSpacingMeters: pole,
        cableSlackRatio: slackRatio,
        manholeSpacingMeters: manhole,
        handholeSpacingMeters: handhole,
        splicesPerManhole: spliceManhole,
        splicesPerTowerEnd: spliceTower,
        costPerMeterCableIdr: cable,
        costPerManholeIdr: manholeCost,
        costPerHandholeIdr: handholeCost,
        costPerSpliceIdr: spliceCost,
        costPerPoleIdr: poleCost,
      };
      const surcharge = num(waterSurcharge);
      const setback = num(waterSetback);
      if (surcharge != null && surcharge > 0) rates.waterCrossingSurchargeIdr = surcharge;
      if (setback != null && setback > 0) rates.waterSetbackMeters = setback;
      const body: Record<string, unknown> = {
        areaMethod,
        startTowerId: startId,
        destTowerIds: destIds,
        rates,
      };
      if (areaMethod === 'RADIUS') {
        body.radiusMeters = radiusM;
        body.centerLat = center![1];
        body.centerLon = center![0];
      } else {
        body.polygon = polygon;
      }
      const data = await apiPost<CalcResponse>('/map/fttt/calculate', body);
      setResult(data);
      setPlanningOpen(true);
      setStage('review');
      const firstOk = data.branches.find((branch) => branch.status === 'ok');
      setActiveBranchId(firstOk?.destinationTower.id ?? data.branches[0]?.destinationTower.id ?? null);
      const map = mapRef.current;
      if (map && firstOk?.routes[0]) {
        const bounds = new maplibregl.LngLatBounds();
        firstOk.routes.forEach((route) => route.coordinates.forEach((coord) => bounds.extend(coord)));
        if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 80, maxZoom: 16 });
      }
      const failed = data.branches.filter((branch) => branch.status === 'failed');
      if (failed.length > 0) {
        toast.message(`${failed.length} cabang gagal. Cabang yang berhasil tetap ditampilkan.`);
      }
      if (firstOk && firstOk.routes.length < 3) {
        toast.message(`${firstOk.destinationTower.name}: ${firstOk.routes.length} jalur. Sistem tidak menambah alternatif palsu.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Kalkulasi gagal');
    } finally {
      setCalculating(false);
    }
  }

  function currentRates(): Record<string, number> | null {
    const pole = num(poleSpacing);
    const slackRatio = num(slack);
    const manhole = num(manholeSpacing);
    const handhole = num(handholeSpacing);
    const spliceManhole = num(splicesPerManhole);
    const spliceTower = num(splicesPerTower);
    const cable = num(costCable);
    const manholeCost = num(costManhole);
    const handholeCost = num(costHandhole);
    const spliceCost = num(costSplice);
    const poleCost = num(costPole);
    if (
      pole == null || slackRatio == null || manhole == null || handhole == null ||
      spliceManhole == null || spliceTower == null || cable == null || manholeCost == null ||
      handholeCost == null || spliceCost == null || poleCost == null
    ) return null;
    const rates: Record<string, number> = {
      poleSpacingMeters: pole,
      cableSlackRatio: slackRatio,
      manholeSpacingMeters: manhole,
      handholeSpacingMeters: handhole,
      splicesPerManhole: spliceManhole,
      splicesPerTowerEnd: spliceTower,
      costPerMeterCableIdr: cable,
      costPerManholeIdr: manholeCost,
      costPerHandholeIdr: handholeCost,
      costPerSpliceIdr: spliceCost,
      costPerPoleIdr: poleCost,
    };
    const surcharge = num(waterSurcharge);
    const setback = num(waterSetback);
    if (surcharge != null && surcharge > 0) rates.waterCrossingSurchargeIdr = surcharge;
    if (setback != null && setback > 0) rates.waterSetbackMeters = setback;
    return rates;
  }

  function areaBody(): Record<string, unknown> | null {
    if (areaMethod === 'RADIUS') {
      if (!center || !radiusM || radiusM <= 0) return null;
      return { areaMethod, radiusMeters: radiusM, centerLat: center[1], centerLon: center[0] };
    }
    if (polygon.length < 3) return null;
    return { areaMethod, polygon };
  }

  async function discover() {
    const body = areaBody();
    if (!body) {
      toast.error(areaMethod === 'RADIUS' ? 'Isi radius dan pusat area dulu.' : 'Gambar polygon minimal 3 titik.');
      return;
    }
    try {
      const data = await apiPost<{
        towers: Tower[];
        fiberLinks: FiberLink[];
        notice: string;
      }>('/map/fttt/discover', body);
      setDiscoveredTowerIds(data.towers.map((tower) => tower.id));
      setDiscoveryNote(data.notice);
      toast.message(`${data.towers.length} tower, ${data.fiberLinks.length} fiber link terdaftar.`);
    } catch (err) {
      setDiscoveredTowerIds(null);
      setDiscoveryNote(null);
      toast.error(err instanceof Error ? err.message : 'Discovery gagal. Hasil kosong tidak ditampilkan.');
    }
  }

  function cancelLinkDraw() {
    linkVerticesRef.current = [];
    setLinkVertices([]);
    setMode('idle');
  }

  async function saveFiberLink(source: 'MANUAL' | 'KMZ', coordinates?: LngLat[]) {
    if (!linkStartId || !linkEndId || linkStartId === linkEndId) {
      toast.error('Pilih starting dan ending tower yang berbeda.');
      return;
    }
    let geometry = coordinates ?? [];
    if (source === 'MANUAL') {
      const startTower = towers.find((tower) => tower.id === linkStartId);
      const endTower = towers.find((tower) => tower.id === linkEndId);
      const map = mapRef.current;
      if (!startTower || !endTower || !map) {
        toast.error('Pilih starting dan ending tower yang berbeda.');
        return;
      }
      const committed = commitManualLink(
        linkVertices,
        { id: startTower.id, coordinates: [startTower.longitude, startTower.latitude] },
        { id: endTower.id, coordinates: [endTower.longitude, endTower.latitude] },
        (point) => {
          const projected = map.project(point);
          return { x: projected.x, y: projected.y };
        },
        haversine,
      );
      if (committed.ok === false) {
        if (committed.reason === 'start') toast.error('Ujung awal belum menempel ke starting tower. Klik lebih dekat ke marker tower itu.');
        else if (committed.reason === 'end') toast.error('Ujung akhir belum menempel ke ending tower. Klik lebih dekat ke marker tower itu.');
        else toast.error('Polyline minimal 2 titik. Geometri tidak diganti garis lurus.');
        return;
      }
      geometry = committed.coordinates;
    }
    if (geometry.length < 2) {
      toast.error('Polyline minimal 2 titik. Geometri tidak diganti garis lurus.');
      return;
    }
    setSavingLink(true);
    try {
      await apiPost('/map/fttt/fiber-links', {
        startTowerId: linkStartId,
        endTowerId: linkEndId,
        coordinates: geometry,
        workStatus: linkStatus,
        geometrySource: source,
      });
      linkVerticesRef.current = [];
      setLinkVertices([]);
      setKmzLines([]);
      setMode('idle');
      await loadTowers();
      toast.success('Fiber link tersimpan. Status tidak diisi otomatis dari cara input.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menyimpan fiber link');
    } finally {
      setSavingLink(false);
    }
  }

  async function readKmz(file: File) {
    try {
      const lines = await polylinesFromKmz(file);
      if (lines.length === 0) {
        toast.error('Tidak ada polyline di file ini. Import tidak disimpan.');
        return;
      }
      setKmzLines(lines);
      setKmzIndex(0);
      linkVerticesRef.current = [];
      setLinkVertices([]);
      toast.message(`${lines.length} polyline. Pilih satu. Yang lain tidak didaftarkan.`);
    } catch (err) {
      setKmzLines([]);
      toast.error(err instanceof Error ? err.message : 'KMZ gagal dibaca');
    }
  }

  async function removeLink(link: FiberLink) {
    if (!window.confirm('Hapus fiber link ini?')) return;
    try {
      await apiDelete(`/map/fttt/fiber-links/${link.id}`);
      setFiberLinks((prev) => prev.filter((row) => row.id !== link.id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menghapus fiber link');
    }
  }

  const activeBranch = result?.branches.find((branch) => branch.destinationTower.id === activeBranchId)
    ?? result?.branches.find((branch) => branch.status === 'ok')
    ?? null;
  const activeRoute = activeBranch?.routes.find((route) => route.routeId === activeRouteId) ?? null;
  const figuresCurrent = !activeRoute?.calcStatus || activeRoute.calcStatus === 'current';

  async function recalculateActive() {
    if (!activeRoute || !activeBranch) return;
    const rates = currentRates();
    if (!rates) {
      toast.error('Lengkapi parameter sebelum hitung ulang.');
      return;
    }
    setRecalculating(true);
    try {
      const next = await apiPost<Partial<FtttRoute> & { calcStatus: CalcStatus }>('/map/fttt/recalculate', {
        coordinates: activeRoute.coordinates,
        rates,
      });
      setResult((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          branches: prev.branches.map((branch) => {
            if (branch.destinationTower.id !== activeBranch.destinationTower.id) return branch;
            return {
              ...branch,
              routes: branch.routes.map((route) => (
                route.routeId === activeRoute.routeId
                  ? { ...route, ...next, coordinates: route.coordinates, calcStatus: 'current', failureMessage: undefined }
                  : route
              )),
            };
          }),
        };
      });
      setEditing(false);
      toast.success('Dihitung ulang dari geometri yang diedit, tanpa membuat jalur baru.');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Hitung ulang gagal. Angka lama tidak berlaku.';
      setResult((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          branches: prev.branches.map((branch) => {
            if (branch.destinationTower.id !== activeBranch.destinationTower.id) return branch;
            return {
              ...branch,
              routes: branch.routes.map((route) => (
                route.routeId === activeRoute.routeId
                  ? { ...route, calcStatus: 'failed', failureMessage: message }
                  : route
              )),
            };
          }),
        };
      });
      toast.error(message);
    } finally {
      setRecalculating(false);
    }
  }

  function draftPayload() {
    return {
      version: 1,
      areaMethod,
      radiusText,
      center,
      polygon,
      startId,
      destIds,
      activeBranchId,
      activeRouteId,
      result,
      parameters: {
        poleSpacing, slack, manholeSpacing, handholeSpacing, splicesPerManhole, splicesPerTower,
        costCable, costManhole, costHandhole, costSplice, costPole, waterSurcharge, waterSetback,
      },
    };
  }

  async function savePlanningDraft() {
    if (!draftTitle.trim()) {
      toast.error('Isi nama draft.');
      return;
    }
    if (!result) {
      toast.error('Belum ada hasil planning untuk disimpan.');
      return;
    }
    try {
      const saved = draftId
        ? await apiPatch<{ id: string }>(`/map/fttt/drafts/${draftId}`, { name: draftTitle.trim(), payload: draftPayload() })
        : await apiPost<{ id: string }>('/map/fttt/drafts', { name: draftTitle.trim(), payload: draftPayload() });
      setDraftId(saved.id);
      await loadTowers();
      toast.success('Draft tersimpan. Existing fiber tidak diubah.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal menyimpan draft');
    }
  }

  async function openDraft(id: string) {
    try {
      const draft = await apiGet<{ id: string; name: string; payload: ReturnType<typeof draftPayload> }>(`/map/fttt/drafts/${id}`);
      const payload = draft.payload;
      setDraftId(draft.id);
      setDraftTitle(draft.name);
      setAreaMethod(payload.areaMethod);
      setRadiusText(payload.radiusText ?? '');
      setCenter(payload.center);
      setPolygon(payload.polygon ?? []);
      setStartId(payload.startId ?? '');
      setDestIds(payload.destIds ?? []);
      setResult(payload.result);
      setActiveBranchId(payload.activeBranchId);
      setActiveRouteId(payload.activeRouteId);
      const params = payload.parameters;
      if (params) {
        setPoleSpacing(params.poleSpacing ?? '');
        setSlack(params.slack ?? '');
        setManholeSpacing(params.manholeSpacing ?? '');
        setHandholeSpacing(params.handholeSpacing ?? '');
        setSplicesPerManhole(params.splicesPerManhole ?? '');
        setSplicesPerTower(params.splicesPerTower ?? '');
        setCostCable(params.costCable ?? '');
        setCostManhole(params.costManhole ?? '');
        setCostHandhole(params.costHandhole ?? '');
        setCostSplice(params.costSplice ?? '');
        setCostPole(params.costPole ?? '');
        setWaterSurcharge(params.waterSurcharge ?? '');
        setWaterSetback(params.waterSetback ?? '');
      }
      setPlanningOpen(true);
      setStage('review');
      toast.success('Draft dibuka tanpa menghitung ulang jalur.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membuka draft');
    }
  }

  const moveRef = useRef(moveEditedVertex);
  moveRef.current = moveEditedVertex;

  useEffect(() => {
    editMarkersRef.current.forEach((marker) => marker.remove());
    editMarkersRef.current = [];
    const map = mapRef.current;
    if (!editing || !activeRoute || !mapReady || !map) return;
    const step = activeRoute.coordinates.length > 80 ? Math.ceil(activeRoute.coordinates.length / 60) : 1;
    activeRoute.coordinates.forEach((coord, index) => {
      if (index === 0 || index === activeRoute.coordinates.length - 1) return;
      if (index % step !== 0) return;
      const el = document.createElement('div');
      el.textContent = 'V';
      el.title = 'Vertex — titik kontrol geometri. Bukan manhole, handhole, atau tiang.';
      el.style.width = '14px';
      el.style.height = '14px';
      el.style.borderRadius = '2px';
      el.style.background = '#ffffff';
      el.style.color = '#111827';
      el.style.border = '2px solid #111827';
      el.style.fontSize = '9px';
      el.style.fontWeight = '800';
      el.style.display = 'flex';
      el.style.alignItems = 'center';
      el.style.justifyContent = 'center';
      el.style.boxSizing = 'border-box';
      el.style.cursor = 'grab';
      const marker = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(coord).addTo(map);
      marker.on('dragstart', () => {
        equipmentPopupRef.current?.remove();
        equipmentPopupRef.current = null;
      });
      marker.on('dragend', () => {
        const ll = marker.getLngLat();
        moveRef.current(index, [ll.lng, ll.lat]);
      });
      editMarkersRef.current.push(marker);
    });
    return () => {
      editMarkersRef.current.forEach((marker) => marker.remove());
      editMarkersRef.current = [];
    };
  }, [editing, activeRouteId, activeBranchId, mapReady]);

  function moveEditedVertex(index: number, next: LngLat) {
    if (!activeRoute || !activeBranch) return;
    const coordinates = activeRoute.coordinates.map((point, pointIndex) => (pointIndex === index ? next : point));
    setResult((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        branches: prev.branches.map((branch) => {
          if (branch.destinationTower.id !== activeBranch.destinationTower.id) return branch;
          return {
            ...branch,
            routes: branch.routes.map((route) => (
              route.routeId === activeRoute.routeId ? { ...route, coordinates, calcStatus: 'stale' } : route
            )),
          };
        }),
      };
    });
  }

  return (
    <div style={{ height: '100vh', display: 'flex', flexDirection: 'column', background: '#F8FAFC', color: '#0F172A' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', background: 'white', borderBottom: '1px solid #E2E8F0' }}>
        <Link href="/home" style={{ color: '#0F766E', fontWeight: 700, textDecoration: 'none' }}>← Menu</Link>
        <div>
          <div style={{ fontWeight: 800 }}>GIS FTTT</div>
          <div style={{ fontSize: 12, color: '#64748B' }}>Perencanaan Tower-to-Tower. Peta GIS FTTH tidak diubah.</div>
        </div>
        <Link href="/map" style={{ marginLeft: 'auto', fontSize: 13, color: '#334155' }}>Buka Peta GIS FTTH</Link>
      </header>
      <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        <aside style={{ width: 380, overflow: 'auto', background: 'white', borderRight: '1px solid #E2E8F0', padding: 14 }}>
          <nav style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
            {([
              ['towers', '01 Tower'],
              ['links', '02 Fiber'],
              ...(planningOpen ? [
                ['area', '03 Area'],
                ['params', '04 Parameter'],
                ['topology', '05 STAR'],
                ['review', '06 Hasil'],
              ] as const : []),
            ] as const).map(([id, label]) => (
              <button key={id} type="button" onClick={() => setStage(id)} style={chip(stage === id)}>{label}</button>
            ))}
          </nav>
          {!planningOpen && (
            <button type="button" onClick={openPlanning} style={primaryBtn}>Mulai planning</button>
          )}
          {savedDrafts.length > 0 && stage !== 'review' && (
            <div style={{ marginTop: 8 }}>
              <p style={hint}>Draft planning tersimpan. Membuka draft tidak menghapus tower atau fiber yang sudah terdaftar.</p>
              {savedDrafts.map((draft) => (
                <button key={draft.id} type="button" onClick={() => void openDraft(draft.id)} style={ghostBtn}>{draft.name}</button>
              ))}
            </div>
          )}

          {stage === 'area' && (
          <Section title="Area & discovery">
            <div style={{ display: 'flex', gap: 6 }}>
              {(['RADIUS', 'POLYGON'] as const).map((method) => (
                <button key={method} type="button" onClick={() => { setAreaMethod(method); setResult(null); setActiveRouteId(null); }} style={chip(areaMethod === method)}>
                  {method === 'RADIUS' ? 'Radius' : 'Polygon'}
                </button>
              ))}
            </div>
            {areaMethod === 'RADIUS' ? (
              <>
                <label style={labelStyle}>Radius (meter)</label>
                <input value={radiusText} onChange={(e) => setRadiusText(e.target.value)} placeholder="Contoh 1000 — isi sendiri" inputMode="decimal" style={inputStyle} />
                <p style={hint}>Nilai radius tidak dikunci di 500 m. Isi sesuai jarak antar tower pada project ini.</p>
                <button type="button" onClick={() => setMode('center')} style={chip(mode === 'center')}>
                  {center ? 'Ubah pusat radius' : 'Klik peta untuk pusat radius'}
                </button>
                {center && <p style={hint}>Pusat: {center[1].toFixed(5)}, {center[0].toFixed(5)}</p>}
              </>
            ) : (
              <>
                <button type="button" onClick={() => setMode('polygon')} style={chip(mode === 'polygon')}>
                  {mode === 'polygon' ? 'Klik peta untuk menambah titik' : 'Gambar polygon'}
                </button>
                <button type="button" onClick={() => { setPolygon([]); setMode('idle'); }} style={ghostBtn}>Reset polygon ({polygon.length} titik)</button>
              </>
            )}
            <button type="button" onClick={() => void discover()} style={primaryBtn}>Discover infrastructure</button>
            {discoveryNote && <p style={hint}>{discoveryNote}</p>}
            {discoveredTowerIds && (
              <p style={hint}>{discoveredTowerIds.length} tower terdaftar di area. Fiber yang belum diregistrasi tidak dianggap tidak ada.</p>
            )}
            <button type="button" onClick={() => setStage('params')} style={ghostBtn}>Lanjut ke parameter</button>
          </Section>
          )}

          {stage === 'params' && (
          <Section title="Parameter planning">
            <p style={hint}>Semua angka di bawah adalah input project. Sistem tidak memakai tarif atau jarak tiang tetap.</p>
            <button type="button" onClick={fillExampleParams} style={ghostBtn}>Isi contoh angka (bukan standar JIP)</button>
            <h3 style={subhead}>Parameter engineering</h3>
            <Field label="Jarak tiang (m)" value={poleSpacing} onChange={setPoleSpacing} placeholder="50" />
            <Field label="Slack kabel (rasio, 0.05 = 5%)" value={slack} onChange={setSlack} placeholder="0.05" />
            <Field label="Jarak manhole (m)" value={manholeSpacing} onChange={setManholeSpacing} placeholder="200" />
            <Field label="Jarak handhole (m)" value={handholeSpacing} onChange={setHandholeSpacing} placeholder="100" />
            <Field label="Splicing per manhole" value={splicesPerManhole} onChange={setSplicesPerManhole} placeholder="1" />
            <Field label="Splicing per ujung tower" value={splicesPerTower} onChange={setSplicesPerTower} placeholder="2" />
            <Field label="Setback badan air (m, kosongkan bila belum ada standar)" value={waterSetback} onChange={setWaterSetback} placeholder="kosong" />
            <h3 style={subhead}>Parameter biaya</h3>
            <Field label="Harga kabel / meter (IDR)" value={costCable} onChange={setCostCable} placeholder="0" />
            <Field label="Harga manhole (IDR)" value={costManhole} onChange={setCostManhole} placeholder="0" />
            <Field label="Harga handhole (IDR)" value={costHandhole} onChange={setCostHandhole} placeholder="0" />
            <Field label="Harga splicing (IDR)" value={costSplice} onChange={setCostSplice} placeholder="0" />
            <Field label="Harga tiang (IDR)" value={costPole} onChange={setCostPole} placeholder="0" />
            <Field label="Surcharge water crossing (IDR, opsional)" value={waterSurcharge} onChange={setWaterSurcharge} placeholder="kosong" />
            <button type="button" onClick={() => setStage('topology')} style={primaryBtn}>Lanjut ke STAR</button>
          </Section>
          )}

          {stage === 'towers' && (
          <Section title="Tower asset">
            <p style={hint}>Daftarkan tower sebelum fiber link. Status pekerjaan ada di fiber link, bukan di tower.</p>
            <label style={{ ...primaryBtn, display: 'block', textAlign: 'center' }}>
              {importingTowers ? 'Mengimpor…' : 'Import tower data'}
              <input
                type="file"
                accept=".csv,.kml,.kmz,text/csv,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz"
                disabled={importingTowers}
                style={{ display: 'none' }}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void importTowerFile(file);
                }}
              />
            </label>
            <p style={hint}>
              CSV: kolom name, latitude, longitude. code dan towerType opsional.
              KMZ/KML: Placemark Point. Koordinat KML adalah longitude, latitude. Nama placemark menjadi nama tower.
              Tower ID wajib di ExtendedData (Tower ID, code, atau kode) supaya tower yang sama diperbarui, bukan digandakan.
              Tipe SST, MONOPOLE, atau MCV opsional. Tower yang tidak ada di file tidak dihapus.
            </p>
            <button type="button" onClick={() => setMode('tower')} style={chip(mode === 'tower')}>Isi koordinat dari klik peta</button>
            <div style={{ marginTop: 8, padding: 8, background: '#F8FAFC', borderRadius: 8 }}>
              <input value={draftName} onChange={(e) => setDraftName(e.target.value)} placeholder="Nama tower" style={inputStyle} />
              <input value={draftCode} onChange={(e) => setDraftCode(e.target.value)} placeholder="Kode / Tower ID (opsional)" style={inputStyle} />
              <input value={draftLat} onChange={(e) => setDraftLat(e.target.value)} placeholder="Latitude" inputMode="decimal" style={inputStyle} />
              <input value={draftLng} onChange={(e) => setDraftLng(e.target.value)} placeholder="Longitude" inputMode="decimal" style={inputStyle} />
              <select value={draftType} onChange={(e) => setDraftType(e.target.value as TowerType | '')} style={inputStyle}>
                <option value="">Tipe tower (opsional)</option>
                {TOWER_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
              <input value={draftNotes} onChange={(e) => setDraftNotes(e.target.value)} placeholder="Catatan" style={inputStyle} />
              <button type="button" disabled={savingTower} onClick={() => void saveTower()} style={primaryBtn}>{savingTower ? 'Menyimpan…' : 'Simpan tower'}</button>
            </div>
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {towers.map((tower) => (
                <div key={tower.id} style={{ border: '1px solid #E2E8F0', borderRadius: 8, padding: 8, opacity: discoveredTowerIds && !discoveredTowerIds.includes(tower.id) ? 0.45 : 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <button type="button" onClick={() => mapRef.current?.flyTo({ center: [tower.longitude, tower.latitude], zoom: 15 })} style={{ background: 'none', border: 'none', padding: 0, fontWeight: 700, cursor: 'pointer', textAlign: 'left' }}>
                      {tower.name}{tower.code ? ` · ${tower.code}` : ''}{tower.towerType ? ` · ${tower.towerType}` : ''}
                    </button>
                    <button type="button" onClick={() => void removeTower(tower)} style={{ border: 'none', background: 'none', color: '#B91C1C', cursor: 'pointer' }}>Hapus</button>
                  </div>
                </div>
              ))}
              {towers.length === 0 && <p style={hint}>Belum ada tower terdaftar.</p>}
            </div>
          </Section>
          )}

          {stage === 'links' && (
          <Section title="Fiber link">
            <p style={hint}>Pilih Existing, On Progress, atau Planning. Registrasi Existing dan On Progress tidak membutuhkan parameter AI.</p>
            {linkStatus === 'PLANNING' ? (
              <button type="button" onClick={openPlanning} style={primaryBtn}>Lanjut ke planning — KMZ tidak wajib untuk jalur baru</button>
            ) : (
              <p style={hint}>Import KMZ atau gambar polyline untuk mendaftarkan link ini. AI route tidak dijalankan hanya untuk registrasi.</p>
            )}
            <label style={labelStyle}>Starting tower</label>
            <select value={linkStartId} onChange={(e) => setLinkStartId(e.target.value)} style={inputStyle}>
              <option value="">Pilih</option>
              {towers.map((tower) => <option key={tower.id} value={tower.id}>{tower.name}</option>)}
            </select>
            <label style={labelStyle}>Ending tower</label>
            <select value={linkEndId} onChange={(e) => setLinkEndId(e.target.value)} style={inputStyle}>
              <option value="">Pilih</option>
              {towers.map((tower) => <option key={tower.id} value={tower.id}>{tower.name}</option>)}
            </select>
            <label style={labelStyle}>Work status</label>
            <select value={linkStatus} onChange={(e) => setLinkStatus(e.target.value as WorkStatus)} style={inputStyle}>
              {(Object.keys(WORK_META) as WorkStatus[]).map((status) => <option key={status} value={status}>{WORK_META[status].label}</option>)}
            </select>
            <button type="button" onClick={() => { setMode('link'); setKmzLines([]); }} style={chip(mode === 'link')}>
              {mode === 'link' ? `Gambar polyline (${linkLine.length} titik)` : 'Manual creation'}
            </button>
            {mode === 'link' && (
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" disabled={linkVertices.length === 0} onClick={undoLinkVertex} style={{ ...ghostBtn, marginTop: 0, opacity: linkVertices.length === 0 ? 0.45 : 1 }}>Undo</button>
                <button type="button" onClick={cancelLinkDraw} style={{ ...ghostBtn, marginTop: 0 }}>Batal</button>
              </div>
            )}
            <p style={hint}>
              Klik dekat starting tower, lalu titik antara, lalu dekat ending tower. Ujung yang menempel menyimpan koordinat tower, bukan koordinat klik.
              Undo menghapus titik terakhir (Ctrl+Z atau Command+Z).
              {linkVertices[0]?.snappedTowerId === linkStartId && linkStartId ? ' Starting tower terhubung.' : ''}
              {linkVertices.length > 1 && linkVertices[linkVertices.length - 1]?.snappedTowerId === linkEndId && linkEndId ? ' Ending tower terhubung.' : ''}
            </p>
            <button type="button" disabled={savingLink || linkVertices.length < 2} onClick={() => void saveFiberLink('MANUAL')} style={ghostBtn}>Simpan gambar manual</button>
            <label style={{ ...ghostBtn, display: 'inline-block' }}>
              KMZ import
              <input type="file" accept=".kmz,.kml" style={{ display: 'none' }} onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void readKmz(file);
              }} />
            </label>
            {kmzLines.length > 0 && (
              <div>
                {kmzLines.map((line, index) => (
                  <label key={`${line.length}-${index}`} style={{ display: 'block', fontSize: 12, marginTop: 4 }}>
                    <input type="radio" checked={kmzIndex === index} onChange={() => setKmzIndex(index)} /> Polyline {index + 1} ({line.length} titik)
                  </label>
                ))}
                <button type="button" disabled={savingLink} onClick={() => void saveFiberLink('KMZ', kmzLines[kmzIndex] ?? [])} style={ghostBtn}>Daftarkan polyline terpilih</button>
              </div>
            )}
            {fiberLinks.map((link) => (
              <div key={link.id} style={{ marginTop: 8, fontSize: 12 }}>
                <b style={{ color: WORK_META[link.workStatus].color }}>{WORK_META[link.workStatus].label}</b>
                {' '}{link.startTower.name} → {link.endTower.name} · {link.geometrySource}
                <button type="button" onClick={() => void removeLink(link)} style={{ marginLeft: 8, border: 'none', background: 'none', color: '#B91C1C', cursor: 'pointer' }}>Hapus</button>
              </div>
            ))}
          </Section>
          )}

          {stage === 'topology' && (
          <Section title="STAR planning">
            <label style={labelStyle}>Starting tower</label>
            <select value={startId} onChange={(e) => { setStartId(e.target.value); setDestIds((prev) => prev.filter((id) => id !== e.target.value)); setResult(null); setActiveRouteId(null); }} style={inputStyle}>
              <option value="">Pilih</option>
              {selectable.map((tower) => <option key={tower.id} value={tower.id}>{tower.name}</option>)}
            </select>
            <p style={hint}>Centang satu atau lebih destination. Setiap tujuan adalah cabang terpisah, bukan daisy-chain.</p>
            {selectable.filter((tower) => tower.id !== startId).map((tower) => (
              <label key={tower.id} style={{ display: 'block', fontSize: 12, marginTop: 4 }}>
                <input
                  type="checkbox"
                  checked={destIds.includes(tower.id)}
                  onChange={(event) => {
                    setDestIds((prev) => event.target.checked ? [...prev, tower.id].slice(0, 8) : prev.filter((id) => id !== tower.id));
                    setResult(null);
                  }}
                /> {tower.name}
              </label>
            ))}
            <button type="button" disabled={calculating} onClick={() => void calculate()} style={primaryBtn}>
              {calculating ? 'Menghitung jalur…' : 'Generate route alternatives'}
            </button>
            <p style={hint}>RING belum diaktifkan. Topologi itu tidak dijalankan sampai JIP mengonfirmasi desainnya.</p>
          </Section>
          )}

          {stage === 'review' && (
            <Section title="Review, edit, dan simpan">
              {!result && <p style={hint}>Belum ada hasil. Generate route alternatives pada langkah STAR.</p>}
              {result && (<>
              <p style={hint}>{result.decisionSupport}</p>
              <p style={hint}>{result.roiNote}</p>
              <p style={hint}>{result.parameterNote}</p>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {result.branches.map((branch) => (
                  <button key={branch.destinationTower.id} type="button" onClick={() => { setActiveBranchId(branch.destinationTower.id); setActiveRouteId(null); setEditing(false); }} style={chip(activeBranch?.destinationTower.id === branch.destinationTower.id)}>
                    {branch.destinationTower.name}{branch.status === 'failed' ? ' · gagal' : ''}
                  </button>
                ))}
              </div>
              {activeBranch?.status === 'failed' && <p style={hint}>{activeBranch.message} Cabang lain tidak dibatalkan.</p>}
              {activeBranch?.status === 'ok' && (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                  <thead>
                    <tr>{['Jalur', 'Jarak', 'FO', 'MH', 'HH', 'Tiang', 'Biaya', 'Status'].map((head) => <th key={head} style={th}>{head}</th>)}</tr>
                  </thead>
                  <tbody>
                    {activeBranch.routes.map((route) => (
                      <tr key={route.routeId} onClick={() => { setActiveRouteId(route.routeId); setEditing(false); }} style={{ cursor: 'pointer', background: route.routeId === activeRouteId ? '#FEF3C7' : 'transparent' }}>
                        <td style={td}><b style={{ color: route.color }}>{route.routeId}</b><div>{ROUTE_TYPE_LABEL[route.routeType] ?? route.routeType}</div></td>
                        <td style={td}>{route.calcStatus === 'current' || !route.calcStatus ? formatMeters(route.distanceM) : '—'}</td>
                        <td style={td}>{route.calcStatus === 'current' || !route.calcStatus ? formatMeters(route.foCableM) : '—'}</td>
                        <td style={td}>{route.calcStatus === 'current' || !route.calcStatus ? route.manholeCount : '—'}</td>
                        <td style={td}>{route.calcStatus === 'current' || !route.calcStatus ? route.handholeCount : '—'}</td>
                        <td style={td}>{route.calcStatus === 'current' || !route.calcStatus ? route.poleCount : '—'}</td>
                        <td style={td}>{route.calcStatus === 'current' || !route.calcStatus ? formatIdr(route.estimatedCostIdr) : '—'}</td>
                        <td style={td}>{route.calcStatus === 'stale' ? 'Usang' : route.calcStatus === 'failed' ? 'Gagal' : 'Berlaku'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              </>)}
              <input value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} placeholder="Nama draft" style={inputStyle} />
              <button type="button" onClick={() => void savePlanningDraft()} style={ghostBtn}>{draftId ? 'Update draft' : 'Save draft'}</button>
              {savedDrafts.map((draft) => (
                <button key={draft.id} type="button" onClick={() => void openDraft(draft.id)} style={ghostBtn}>{draft.name}</button>
              ))}
            </Section>
          )}
        </aside>
        <div style={{ flex: 1, position: 'relative', minWidth: 0 }}>
          <div ref={containerRef} style={{ position: 'absolute', inset: 0 }} />
          <div style={{ position: 'absolute', top: 12, left: 12, zIndex: 2, display: 'flex', gap: 8 }}>
            <div style={{ background: 'white', borderRadius: 10, display: 'flex', padding: 4, boxShadow: '0 2px 10px rgba(0,0,0,0.12)' }}>
              <button type="button" onClick={() => setBasemap('osm')} style={chip(basemap === 'osm')}>Peta</button>
              <button type="button" onClick={() => setBasemap('satellite')} style={chip(basemap === 'satellite')}>Satelit</button>
            </div>
            <form
              onSubmit={(event) => { event.preventDefault(); void runSearch(); }}
              style={{ background: 'white', borderRadius: 10, display: 'flex', boxShadow: '0 2px 10px rgba(0,0,0,0.12)' }}
            >
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Cari lokasi" style={{ border: 'none', padding: '8px 10px', borderRadius: 10, outline: 'none', width: 180 }} />
            </form>
          </div>
          {result && (
            <div style={{ position: 'absolute', left: 12, bottom: 28, zIndex: 2, background: 'white', borderRadius: 10, boxShadow: '0 2px 10px rgba(0,0,0,0.12)', padding: '8px 10px', fontSize: 12, maxWidth: 280, lineHeight: 1.4 }}>
              <div style={{ fontWeight: 800, marginBottom: 6 }}>Legenda</div>
              {(activeBranch?.routes ?? []).map((route) => (
                <div key={route.routeId} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                  <span style={{ width: 18, height: 4, borderRadius: 2, background: route.color, display: 'inline-block' }} />
                  <span>{route.routeId} — {route.routeName.replace(`${route.routeId} — `, '')}</span>
                </div>
              ))}
              <LegendRow swatch={{ background: '#7C3AED', borderRadius: 2, color: '#fff' }} mark="MH" text="Manhole" />
              <LegendRow swatch={{ background: '#0891B2', borderRadius: 99, color: '#fff' }} mark="HH" text="Handhole" />
              <LegendRow swatch={{ background: '#4B5563', clipPath: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)' }} text="Tiang (POL)" />
              <LegendRow swatch={{ background: '#0F766E', borderRadius: 99, color: '#fff' }} mark="T" text="Tower terdaftar" />
              <LegendRow swatch={{ background: '#fff', border: '2px solid #111827', borderRadius: 2, color: '#111827' }} mark="V" text="Vertex edit geometri, bukan peralatan" />
              <p style={{ margin: '6px 0 0', color: '#475569' }}>{SPLICE_MAP_NOTE}</p>
              <p style={{ margin: '4px 0 0', color: '#475569' }}>
                {activeRoute && figuresCurrent
                  ? 'MH, HH, dan POL hanya untuk jalur yang sedang dipilih.'
                  : 'Pilih jalur dengan hitungan yang masih berlaku untuk melihat tanda MH, HH, dan POL.'}
              </p>
            </div>
          )}
          {mode !== 'idle' && (
            <div style={{ position: 'absolute', top: 64, left: 12, zIndex: 2, background: '#111827', color: 'white', borderRadius: 8, padding: '8px 10px', fontSize: 12 }}>
              {mode === 'center' && 'Klik peta untuk pusat radius'}
              {mode === 'polygon' && 'Klik peta untuk titik polygon. Minimal 3 titik.'}
              {mode === 'tower' && 'Klik peta untuk koordinat tower baru'}
              {mode === 'link' && 'Klik dekat starting tower, lalu titik rute, lalu dekat ending tower. Undo tersedia. Garis antara tidak diubah.'}
            </div>
          )}
          {activeRoute && (
            <aside style={{ position: 'absolute', top: 12, right: 52, bottom: 12, width: 320, overflow: 'auto', background: 'white', borderRadius: 12, boxShadow: '0 8px 30px rgba(0,0,0,0.16)', zIndex: 2, padding: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2 style={{ margin: 0, fontSize: 16 }}>{activeRoute.routeName}</h2>
                <button type="button" onClick={() => setActiveRouteId(null)} style={ghostBtn}>Tutup</button>
              </div>
              <Detail label="Route ID" value={activeRoute.routeId} />
              <Detail label="Route type" value={ROUTE_TYPE_LABEL[activeRoute.routeType] ?? activeRoute.routeType} />
              <Detail label="Estimated distance" value={figuresCurrent ? formatMeters(activeRoute.distanceM) : '—'} />
              <Detail label="Estimated FO cable" value={figuresCurrent ? formatMeters(activeRoute.foCableM) : '—'} />
              <Detail label="Manhole" value={figuresCurrent ? `${activeRoute.manholeCount} titik` : '—'} />
              <Detail label="Handhole" value={figuresCurrent ? `${activeRoute.handholeCount} titik` : '—'} />
              <Detail label="Splicing" value={figuresCurrent ? `${activeRoute.spliceCount} sambungan` : '—'} />
              {figuresCurrent && (
                <p style={hint}>
                  {`Penanda peta jalur ini: ${activeRoute.manholes.length} MH, ${activeRoute.handholes.length} HH, ${activeRoute.poles.length} POL. ${SPLICE_MAP_NOTE}`}
                </p>
              )}
              <Detail label="Tiang" value={figuresCurrent ? `${activeRoute.poleCount} titik` : '—'} />
              <Detail label="Calculation" value={activeRoute.calcStatus === 'stale' ? 'Usang — hitung ulang' : activeRoute.calcStatus === 'failed' ? 'Gagal — angka lama tidak berlaku' : 'Berlaku untuk geometri ini'} />
              {figuresCurrent && (
                <Detail label="Estimated construction cost" value={formatIdr(activeRoute.estimatedCostIdr)} />
              )}
              {activeRoute.failureMessage && <p style={hint}>{activeRoute.failureMessage}</p>}
              <button type="button" onClick={() => setEditing((value) => !value)} style={ghostBtn}>{editing ? 'Selesai geser titik' : 'Edit geometri'}</button>
              <button type="button" disabled={recalculating || (!editing && activeRoute.calcStatus !== 'stale' && activeRoute.calcStatus !== 'failed')} onClick={() => void recalculateActive()} style={primaryBtn}>
                {recalculating ? 'Menghitung ulang…' : 'Recalculate'}
              </button>
              {figuresCurrent && (
                <>
                  <h3 style={subhead}>Supporting work</h3>
                  {activeRoute.supportingWork.map((line) => <p key={line} style={hint}>{line}</p>)}
                  <h3 style={subhead}>Keunggulan</h3>
                  {activeRoute.advantages.map((line) => <p key={line} style={hint}>{line}</p>)}
                  <h3 style={subhead}>Pertimbangan</h3>
                  {activeRoute.considerations.map((line) => <p key={line} style={hint}>{line}</p>)}
                  <p style={hint}>Tanda MH, HH, dan POL mengikuti jalur yang dipilih. Tidak ada biaya yang ditulis di atas garis. {SPLICE_MAP_NOTE}</p>
                </>
              )}
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}

function LegendRow({ swatch, mark, text }: { swatch: CSSProperties; mark?: string; text: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
      <span style={{ width: 16, height: 16, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 8, fontWeight: 800, flex: '0 0 auto', boxSizing: 'border-box', ...swatch }}>{mark}</span>
      <span>{text}</span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ marginBottom: 16 }}>
      <h2 style={{ fontSize: 13, margin: '0 0 8px' }}>{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <>
      <label style={labelStyle}>{label}</label>
      <input value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} inputMode="decimal" style={inputStyle} />
    </>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 11, color: '#64748B' }}>{label}</div>
      <div style={{ fontWeight: 700 }}>{value}</div>
    </div>
  );
}

const labelStyle: CSSProperties = { display: 'block', fontSize: 11, color: '#475569', marginTop: 8 };
const inputStyle: CSSProperties = { width: '100%', boxSizing: 'border-box', marginTop: 4, padding: '7px 8px', borderRadius: 8, border: '1px solid #CBD5E1' };
const hint: CSSProperties = { fontSize: 12, color: '#64748B', lineHeight: 1.45, margin: '6px 0' };
const subhead: CSSProperties = { fontSize: 13, margin: '12px 0 4px' };
const th: CSSProperties = { textAlign: 'left', fontSize: 10, color: '#64748B', padding: '4px 2px', borderBottom: '1px solid #E2E8F0' };
const td: CSSProperties = { padding: '6px 2px', verticalAlign: 'top', borderBottom: '1px solid #F1F5F9' };
const primaryBtn: CSSProperties = { marginTop: 10, width: '100%', background: '#0F766E', color: 'white', border: 'none', borderRadius: 8, padding: '10px 12px', fontWeight: 700, cursor: 'pointer' };
const ghostBtn: CSSProperties = { marginTop: 6, background: 'white', border: '1px solid #CBD5E1', borderRadius: 8, padding: '6px 8px', cursor: 'pointer', fontSize: 12 };

function chip(active: boolean): React.CSSProperties {
  return {
    border: 'none',
    borderRadius: 8,
    padding: '7px 10px',
    cursor: 'pointer',
    fontWeight: 700,
    fontSize: 12,
    background: active ? '#0F766E' : '#F1F5F9',
    color: active ? 'white' : '#0F172A',
  };
}
