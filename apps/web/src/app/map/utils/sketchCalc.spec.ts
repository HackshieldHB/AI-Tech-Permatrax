import { planSketchCalculation } from './sketchCalc';

describe('planSketchCalculation', () => {
  const olt = { type: 'OLT', coordinates: [106.8, -6.2] as [number, number] };
  const odc = { type: 'ODC', coordinates: [106.801, -6.2] as [number, number] };

  it('uses the drawn OLT and does not require a polygon', () => {
    const result = planSketchCalculation({
      nodes: [olt, odc],
      edges: [],
      sketchLines: [],
      areaRadiusM: 300,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.backbone).toEqual(olt.coordinates);
    expect(result.plan.target).toEqual(odc.coordinates);
    expect(result.plan.radiusM).toBeGreaterThanOrEqual(300);
  });

  it('refuses to start when the manual design has no OLT', () => {
    const result = planSketchCalculation({
      nodes: [odc],
      edges: [],
      sketchLines: [],
      areaRadiusM: 300,
    });
    expect(result.ok).toBe(false);
  });

  it('keeps a sketched cable as the feeder input', () => {
    const line: [number, number][] = [
      [106.8, -6.2],
      [106.802, -6.2],
    ];
    const result = planSketchCalculation({
      nodes: [olt, odc],
      edges: [],
      sketchLines: [line],
      areaRadiusM: 300,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.routes.feeders).toEqual([line]);
  });
});
