import type { Feature, FeatureCollection } from 'geojson';
import { haversineMeters } from './existingInfra';

type PersistNode = {
  refId: string;
  type: string;
  origin?: string;
  coordinates: [number, number];
  properties?: Record<string, unknown>;
};

type PersistEdge = {
  refId: string;
  fromRef: string;
  toRef: string;
  type: string;
  origin?: string;
  coordinates: [number, number][];
  properties?: Record<string, unknown>;
};

function near(a: [number, number], b: [number, number], meters: number): boolean {
  return haversineMeters(a[1], a[0], b[1], b[0]) <= meters;
}

function sameEnds(a: [number, number][], b: [number, number][]): boolean {
  if (a.length < 2 || b.length < 2) return false;
  const a0 = a[0];
  const a1 = a[a.length - 1];
  const b0 = b[0];
  const b1 = b[b.length - 1];
  return (near(a0, b0, 8) && near(a1, b1, 8)) || (near(a0, b1, 8) && near(a1, b0, 8));
}

/** Keep manual poles and cables that the calculated geometry does not already contain. */
export function appendManualDesignFeatures(
  geometry: FeatureCollection,
  nodes: Record<string, PersistNode>,
  edges: Record<string, PersistEdge>,
): FeatureCollection {
  const features = [...geometry.features];
  const nodePoints = features.filter(
    (feature) => feature.geometry?.type === 'Point' && feature.properties?.kind === 'node',
  );
  const edgeLines = features.filter(
    (feature) => feature.geometry?.type === 'LineString' && feature.properties?.kind === 'edge',
  );

  for (const node of Object.values(nodes)) {
    const coords = node.coordinates;
    const already = nodePoints.some((feature) => {
      const existing = (feature.geometry as { coordinates?: [number, number] }).coordinates;
      const sameType = String(feature.properties?.type || '').toUpperCase() === node.type.toUpperCase();
      return Boolean(existing && sameType && near(existing, coords, 1));
    });
    if (already) continue;
    const feature: Feature = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: coords },
      properties: {
        ...(node.properties ?? {}),
        kind: 'node',
        type: node.type,
        refId: node.refId,
        origin: node.origin ?? 'MANUAL',
      },
    };
    features.push(feature);
    nodePoints.push(feature);
  }

  for (const edge of Object.values(edges)) {
    if (edge.coordinates.length < 2) continue;
    const already = edgeLines.some((feature) => {
      const existing = (feature.geometry as { coordinates?: [number, number][] }).coordinates ?? [];
      const sameType = String(feature.properties?.type || '').toUpperCase() === edge.type.toUpperCase();
      return sameType && sameEnds(existing, edge.coordinates);
    });
    if (already) continue;
    const feature: Feature = {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: edge.coordinates },
      properties: {
        ...(edge.properties ?? {}),
        kind: 'edge',
        type: edge.type,
        refId: edge.refId,
        fromRef: edge.fromRef,
        toRef: edge.toRef,
        origin: edge.origin ?? 'MANUAL',
      },
    };
    features.push(feature);
    edgeLines.push(feature);
  }

  return { type: 'FeatureCollection', features };
}
