import {
  appendDrawVertex,
  commitManualLink,
  previewDrawLine,
  undoDrawVertex,
  type DrawVertex,
  type LngLat,
} from './ftttLinkDraw';

const start = { id: 'start', coordinates: [106.8, -6.2] as LngLat };
const end = { id: 'end', coordinates: [106.9, -6.3] as LngLat };
const other = { id: 'other', coordinates: [106.802, -6.2] as LngLat };

function project(point: LngLat) {
  return { x: point[0] * 100_000, y: point[1] * 100_000 };
}

function meters(a: LngLat, b: LngLat) {
  const dx = (a[0] - b[0]) * 111_320;
  const dy = (a[1] - b[1]) * 110_540;
  return Math.hypot(dx, dy);
}

describe('manual fiber endpoint snap', () => {
  it('snaps the first click to the selected start tower and leaves a nearby other tower alone', () => {
    const nearStart: LngLat = [106.80012, -6.20004];
    const line = appendDrawVertex([], nearStart, start, end, project, meters);
    expect(line[0].snappedTowerId).toBe('start');
    expect(line[0].raw).toEqual(nearStart);
    const onOther = appendDrawVertex([], other.coordinates, start, end, project, meters);
    expect(onOther[0].snappedTowerId).toBeNull();
  });

  it('snaps only the latest vertex to the selected end tower and keeps intermediate clicks', () => {
    const mid: LngLat = [106.85, -6.25];
    const nearEnd: LngLat = [106.9002, -6.3001];
    let line = appendDrawVertex([], start.coordinates, start, end, project, meters);
    line = appendDrawVertex(line, mid, start, end, project, meters);
    line = appendDrawVertex(line, nearEnd, start, end, project, meters);
    expect(line.map((vertex) => vertex.snappedTowerId)).toEqual(['start', null, 'end']);
    const continued = appendDrawVertex(line, [106.86, -6.26], start, end, project, meters);
    expect(continued[2].snappedTowerId).toBeNull();
    expect(continued[2].raw).toEqual(nearEnd);
    expect(continued[1].raw).toEqual(mid);
  });

  it('saves tower coordinates on the endpoints and the original intermediate vertex', () => {
    const mid: LngLat = [106.85, -6.25];
    let line = appendDrawVertex([], [106.8001, -6.2001], start, end, project, meters);
    line = appendDrawVertex(line, mid, start, end, project, meters);
    line = appendDrawVertex(line, [106.9001, -6.3001], start, end, project, meters);
    const saved = commitManualLink(line, start, end, project, meters);
    expect(saved).toEqual({
      ok: true,
      coordinates: [start.coordinates, mid, end.coordinates],
    });
    const preview = previewDrawLine(line, start.id, end.id, (id) => (id === 'start' ? start.coordinates : end.coordinates));
    expect(preview[0]).toEqual(start.coordinates);
    expect(preview[1]).toEqual(mid);
    expect(preview[2]).toEqual(end.coordinates);
  });

  it('does not save a line whose endpoint is outside the snap distance', () => {
    const line: DrawVertex[] = [
      { raw: start.coordinates, snappedTowerId: 'start' },
      { raw: [107.2, -6.8], snappedTowerId: null },
    ];
    expect(commitManualLink(line, start, end, project, meters)).toEqual({ ok: false, reason: 'end' });
  });
});

describe('manual fiber undo', () => {
  it('removes only the latest vertex and can continue from the vertex that remains', () => {
    let line = appendDrawVertex([], start.coordinates, start, end, project, meters);
    line = appendDrawVertex(line, [106.84, -6.24], start, end, project, meters);
    line = appendDrawVertex(line, [106.86, -6.26], start, end, project, meters);
    const undone = undoDrawVertex(line);
    expect(undone).toHaveLength(2);
    expect(undone[1].raw).toEqual([106.84, -6.24]);
    const replaced = appendDrawVertex(undone, [106.87, -6.27], start, end, project, meters);
    expect(replaced.map((vertex) => vertex.raw)).toEqual([start.coordinates, [106.84, -6.24], [106.87, -6.27]]);
    expect(undoDrawVertex([])).toEqual([]);
  });

  it('drops the end-tower association when that vertex is undone', () => {
    let line = appendDrawVertex([], start.coordinates, start, end, project, meters);
    line = appendDrawVertex(line, [106.9001, -6.3001], start, end, project, meters);
    const undone = undoDrawVertex(line);
    expect(undone.some((vertex) => vertex.snappedTowerId === 'end')).toBe(false);
  });
});
