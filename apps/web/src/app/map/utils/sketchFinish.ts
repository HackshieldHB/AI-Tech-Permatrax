const FINISH_PIXELS = 8;

/** A second click on the last vertex finishes the line. Exact coordinate equality is not required. */
export function isDoubleClickFinish(
  previous: [number, number] | undefined,
  click: { x: number; y: number },
  project: (lng: number, lat: number) => { x: number; y: number },
  pixels = FINISH_PIXELS,
): boolean {
  if (!previous || previous.length < 2) return false;
  const point = project(previous[0], previous[1]);
  const dx = point.x - click.x;
  const dy = point.y - click.y;
  return dx * dx + dy * dy <= pixels * pixels;
}
