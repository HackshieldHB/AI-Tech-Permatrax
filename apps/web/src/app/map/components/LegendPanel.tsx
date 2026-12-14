'use client';

import { useMemo } from 'react';
import type { MutableRefObject } from 'react';
import maplibregl from 'maplibre-gl';

import { useDesignStore } from '../../../store/useDesignStore';
import type { ClusterPin, GisLayer, TopoExportData } from '../hooks/types';
import { distinctLngLats } from '../utils/ftthGeometry';
import {
  classifyNetworkObject,
  NETWORK_OBJECT_COLORS,
  type NetworkObjType,
} from '../utils/geojsonMapper';

export type LegendCategoryConfig = Record<
  string,
  { label: string; color: string; bg: string; desc: string }
>;

export type LegendPanelProps = {
  clusters: ClusterPin[];
  layers: GisLayer[];
  topologyRendered: boolean;
  topoExportData?: TopoExportData | null;
  categoryConfig: LegendCategoryConfig;
  clearTopology: () => void;
  mapRef: MutableRefObject<maplibregl.Map | null>;
};

type ObjType = NetworkObjType;

export function LegendPanel(props: LegendPanelProps) {
  const {
    clusters,
    layers,
    topologyRendered,
    topoExportData,
    categoryConfig,
    clearTopology,
    mapRef,
  } = props;
  void mapRef;

  // JLM Issue 5: object counts for ACTIVE (visible) layers + rendered topology only
  const designNodes = useDesignStore((state) => state.nodes);
  const objectCounts = useMemo(() => {
    const counts: Record<ObjType, number> = { OLT: 0, ODC: 0, ODP: 0, Closure: 0, Homepass: 0, Kabel: 0 };
    const equipment: Record<'OLT' | 'ODC' | 'ODP', Array<[number, number]>> = { OLT: [], ODC: [], ODP: [] };
    layers
      .filter((l) => l.isVisible && l.geoJson?.features)
      .forEach((l) => {
        l.geoJson.features.forEach((f) => {
          const geometry = f.geometry as { type?: string; coordinates?: number[] } | null;
          const t = classifyNetworkObject(
            f.properties as Record<string, unknown> | null,
            geometry?.type,
          );
          if (!t) return;
          if ((t === 'OLT' || t === 'ODC' || t === 'ODP') && geometry?.type === 'Point' && Array.isArray(geometry.coordinates)) {
            if (!topologyRendered) {
              equipment[t].push([Number(geometry.coordinates[0]), Number(geometry.coordinates[1])]);
            }
            return;
          }
          counts[t] += 1;
        });
      });
    if (topologyRendered && topoExportData) {
      if (topoExportData.backbone) equipment.OLT.unshift(topoExportData.backbone);
      if (topoExportData.odcPoint) equipment.ODC.unshift(topoExportData.odcPoint);
      for (const point of topoExportData.odpPositions ?? []) equipment.ODP.push(point);
      counts.Homepass += topoExportData.homepassPoints?.length ?? 0;
      counts.Closure += topoExportData.closurePoints?.length ?? 0;
      if (topoExportData.feederCoords?.length) counts.Kabel += 1;
      counts.Kabel += topoExportData.distRoutes?.length ?? 0;
    }
    for (const node of Object.values(designNodes)) {
      if (topologyRendered && (node.type === 'OLT' || node.type === 'ODC' || node.type === 'ODP')) continue;
      if (node.type === 'OLT' || node.type === 'ODC' || node.type === 'ODP') {
        equipment[node.type].push(node.coordinates);
      }
    }
    counts.OLT += distinctLngLats(equipment.OLT).length;
    counts.ODC += distinctLngLats(equipment.ODC).length;
    counts.ODP += distinctLngLats(equipment.ODP).length;
    return counts;
  }, [designNodes, layers, topologyRendered, topoExportData]);

  const poleCount = topologyRendered ? (topoExportData?.polePoints?.length ?? 0) : 0;
  const hasObjects = Object.values(objectCounts).some((n) => n > 0) || poleCount > 0;
  const OBJ_COLORS: Record<ObjType, string> = NETWORK_OBJECT_COLORS;

  return (
              <div style={{ padding: 16 }}>
                <div style={{ marginBottom: 16 }}>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: '#6B7280',
                      marginBottom: 8,
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                    }}
                  >
                    Kategori Area
                  </div>
                  {Object.entries(categoryConfig).map(([key, cfg]) => (
                    <div
                      key={key}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: 8,
                        background: cfg.bg,
                        marginBottom: 4,
                      }}
                    >
                      <div
                        style={{
                          width: 18,
                          height: 18,
                          borderRadius: '50%',
                          background: cfg.color,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 10,
                          fontWeight: 700,
                          color: 'white',
                        }}
                      >
                        {key}
                      </div>
                      <div>
                        <div
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            color: cfg.color,
                          }}
                        >
                          {cfg.label}
                        </div>
                        <div style={{ fontSize: 10, color: '#9CA3AF' }}>
                          {cfg.desc}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div style={{ marginBottom: 16 }}>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: '#6B7280',
                      marginBottom: 8,
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                    }}
                  >
                    Status Fase
                  </div>
                  {[
                    { color: '#3B82F6', label: 'Survey / Input' },
                    { color: '#8B5CF6', label: 'SIP Request' },
                    { color: '#F59E0B', label: 'HLD / LLD' },
                    { color: '#EF4444', label: 'PR/BR / SKOM' },
                    { color: '#22C55E', label: 'Permit Done (ISP Approved)' },
                  ].map((item) => (
                    <div
                      key={item.label}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        marginBottom: 5,
                      }}
                    >
                      <div
                        style={{
                          width: 14,
                          height: 14,
                          borderRadius: '50%',
                          background: item.color,
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ fontSize: 12, color: '#374151' }}>
                        {item.label}
                      </span>
                    </div>
                  ))}
                </div>

                {/* JLM Issue 5: object counts by active (visible) layer/project */}
                <div style={{ marginBottom: 16 }}>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: '#6B7280',
                      marginBottom: 8,
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                    }}
                  >
                    Objek (Layer Aktif)
                  </div>
                  {!hasObjects && (
                    <div style={{ fontSize: 11, color: '#9CA3AF', padding: '4px 0' }}>
                      Aktifkan layer/project atau jalankan kalkulasi untuk melihat jumlah objek.
                    </div>
                  )}
                  {hasObjects &&
                    (['OLT', 'ODC', 'ODP', 'Closure', 'Homepass', 'Kabel'] as const)
                      .filter((k) => objectCounts[k] > 0)
                      .map((k) => (
                        <div
                          key={k}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '4px 8px',
                            borderRadius: 6,
                            marginBottom: 3,
                            background: '#F9FAFB',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div
                              style={{
                                width: 12,
                                height: 12,
                                borderRadius: '50%',
                                background: OBJ_COLORS[k],
                                flexShrink: 0,
                              }}
                            />
                            <span style={{ fontSize: 12, color: '#374151' }}>
                              {k === 'Homepass' &&
                              topoExportData?.coverageReport &&
                              objectCounts.Homepass !== topoExportData.coverageReport.totalHomepass
                                ? 'Homepass peta'
                                : k}
                            </span>
                          </div>
                          <span style={{ fontSize: 12, fontWeight: 800, color: '#111' }}>
                            {objectCounts[k]}
                          </span>
                        </div>
                      ))}
                  {poleCount > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '4px 8px',
                        borderRadius: 6,
                        marginBottom: 3,
                        background: '#F9FAFB',
                      }}
                    >
                      <span style={{ fontSize: 12, color: '#374151' }}>Tiang</span>
                      <span style={{ fontSize: 12, fontWeight: 800, color: '#111' }}>{poleCount}</span>
                    </div>
                  )}
                  {topologyRendered && topoExportData?.coverageReport && (
                    <div style={{ fontSize: 10, color: '#6B7280', lineHeight: 1.4, marginTop: 4 }}>
                      Homepass terhitung {topoExportData.coverageReport.totalHomepass}. Homepass peta menghitung titik yang tampil, termasuk layer impor.
                    </div>
                  )}
                </div>

                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: '#F0FDF4',
                    border: '1px solid #BBF7D0',
                  }}
                >
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: '#16A34A',
                      marginBottom: 8,
                    }}
                  >
                    📊 Statistik
                  </div>
                  <div
                    style={{
                      fontSize: 12,
                      color: '#374151',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div>
                      Total cluster: <strong>{clusters.length}</strong>
                    </div>
                    <div>
                      Punya koordinat:{' '}
                      <strong>
                        {
                          clusters.filter(
                            (c) => c.latitude != null && c.longitude != null,
                          ).length
                        }
                      </strong>
                    </div>
                    <div>
                      Permit Done:{' '}
                      <strong>{clusters.filter((c) => c.isDone).length}</strong>{' '}
                      (green pin)
                    </div>
                    <div>
                      Layer KMZ: <strong>{layers.length}</strong>
                    </div>
                  </div>
                </div>

                {/* FIX: Topology legend (shown after calculation) */}
                {topologyRendered && (
                  <div style={{ marginTop: 12 }}>
                    <div
                      style={{
                        fontSize: 11, // FIX
                        fontWeight: 700, // FIX
                        color: '#6B7280', // FIX
                        marginBottom: 8, // FIX
                        textTransform: 'uppercase' as const, // FIX
                        letterSpacing: '0.05em', // FIX
                      }}
                    >
                      Topologi FTTH
                    </div>
                    {[
                      { color: '#1D4ED8', size: 13, label: 'OLT / Backbone', type: 'circle' as const }, // FIX
                      { color: '#2563EB', size: 3, label: 'Kabel Feeder', type: 'line' as const }, // FIX
                      { color: '#7C3AED', size: 11, label: 'ODC (Kabinet)', type: 'circle' as const }, // FIX
                      { color: '#00D4B4', size: 2, label: 'Kabel Distribusi', type: 'line' as const }, // FIX
                      { color: '#0F766E', size: 8, label: 'ODP (warna sama dengan kabel drop)', type: 'circle' as const },
                      { color: '#0F766E', size: 4, label: 'Kabel drop di jalan (warna per ODP)', type: 'line' as const },
                      { color: '#16A34A', size: 2, label: 'Cabang ke rumah (saat homepass diklik)', type: 'line' as const },
                      { color: '#F59E0B', size: 2, label: 'Drop tanpa rute jalan', type: 'line' as const },
                      { color: '#22C55E', size: 5, label: 'Homepass', type: 'circle' as const }, // FIX
                      { color: '#F59E0B', size: 5, label: 'Closure', type: 'circle' as const }, // FIX
                      { color: '#9CA3AF', size: 3, label: 'Tiang', type: 'circle' as const }, // FIX
                    ].map((item) => (
                      <div
                        key={item.label}
                        style={{
                          display: 'flex', // FIX
                          alignItems: 'center', // FIX
                          gap: 8, // FIX
                          marginBottom: 5, // FIX
                        }}
                      >
                        {item.type === 'circle' ? (
                          <div
                            style={{
                              width: item.size * 1.5, // FIX
                              height: item.size * 1.5, // FIX
                              borderRadius: '50%', // FIX
                              background: item.color, // FIX
                              flexShrink: 0, // FIX
                              border: '1.5px solid white', // FIX
                              boxShadow: '0 1px 3px rgba(0,0,0,0.2)', // FIX
                            }}
                          />
                        ) : (
                          <div
                            style={{
                              width: 20, // FIX
                              height: Math.max(2, item.size), // FIX
                              borderRadius: 1, // FIX
                              background: item.color, // FIX
                              flexShrink: 0, // FIX
                            }}
                          />
                        )}
                        <span style={{ fontSize: 11, color: '#374151' }}>{item.label}</span>
                      </div>
                    ))}
                    <button
                      type="button"
                      onClick={() => clearTopology()}
                      style={{
                        marginTop: 8, // FIX
                        width: '100%', // FIX
                        padding: '5px', // FIX
                        borderRadius: 6, // FIX
                        border: '1px solid #E5E7EB', // FIX
                        background: 'white', // FIX
                        cursor: 'pointer', // FIX
                        fontSize: 11, // FIX
                        color: '#6B7280', // FIX
                      }}
                    >
                      🗑️ Hapus Topologi
                    </button>
                  </div>
                )}
              </div>
  );
}
