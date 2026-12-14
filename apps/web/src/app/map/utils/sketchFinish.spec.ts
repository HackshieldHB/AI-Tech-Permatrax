import { isDoubleClickFinish } from './sketchFinish';

describe('sketch double-click finish', () => {
  const project = (lng: number, lat: number) => ({ x: lng * 10, y: lat * 10 });

  it('finishes when the next click is on the last vertex', () => {
    expect(isDoubleClickFinish([1, 2], { x: 10, y: 20 }, project)).toBe(true);
    expect(isDoubleClickFinish([1, 2], { x: 14, y: 23 }, project)).toBe(true);
  });

  it('keeps drawing when the click is a new vertex', () => {
    expect(isDoubleClickFinish([1, 2], { x: 30, y: 20 }, project)).toBe(false);
    expect(isDoubleClickFinish(undefined, { x: 10, y: 20 }, project)).toBe(false);
  });
});