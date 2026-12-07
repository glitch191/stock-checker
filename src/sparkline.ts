// Mini intraday chart drawn as SVG paths in one pass.

export interface SparkGeometry {
  line: string;
  /** Closed path under the line, for the filled area. */
  area: string;
  referenceY: number | null;
}

/**
 * Builds the path of `points` ([time, price]) in a `width` x `height` box.
 * The vertical range includes the reference price so the dashed baseline is visible.
 * With `evenly`, points are spaced by index instead of time, so nights and
 * weekends do not draw long flat segments on multi-day charts.
 */
export function sparkGeometry(
  points: [number, number][],
  reference: number | null,
  width: number,
  height: number,
  padding = 1.5,
  evenly = false,
): SparkGeometry {
  if (points.length < 2) return { line: "", area: "", referenceY: null };
  const t0 = points[0][0];
  const t1 = points[points.length - 1][0];
  let lo = Infinity;
  let hi = -Infinity;
  for (const [, v] of points) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (reference !== null && Number.isFinite(reference)) {
    lo = Math.min(lo, reference);
    hi = Math.max(hi, reference);
  }
  const span = hi - lo || Math.abs(hi) * 0.01 || 1;
  const tSpan = t1 - t0 || 1;
  const innerH = height - padding * 2;
  const y = (v: number) => padding + innerH - ((v - lo) / span) * innerH;
  const parts: string[] = [];
  for (let i = 0; i < points.length; i++) {
    const [t, v] = points[i];
    const x = evenly ? (i / (points.length - 1)) * width : ((t - t0) / tSpan) * width;
    parts.push(`${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y(v).toFixed(2)}`);
  }
  const line = parts.join("");
  return {
    line,
    area: `${line}L${width.toFixed(2)} ${height}L0 ${height}Z`,
    referenceY: reference !== null && Number.isFinite(reference) ? Number(y(reference).toFixed(2)) : null,
  };
}

const SVG_NS = "http://www.w3.org/2000/svg";
export const SPARK_W = 64;
export const SPARK_H = 24;

export interface SparkView {
  svg: SVGSVGElement;
  path: SVGPathElement;
  area: SVGPathElement;
  base: SVGLineElement;
  lastKey: string;
}

export function createSpark(): SparkView {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${SPARK_W} ${SPARK_H}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "spark");
  svg.setAttribute("aria-hidden", "true");
  const base = document.createElementNS(SVG_NS, "line");
  base.setAttribute("class", "spark-base");
  base.setAttribute("x1", "0");
  base.setAttribute("x2", String(SPARK_W));
  const area = document.createElementNS(SVG_NS, "path");
  area.setAttribute("class", "spark-area");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("class", "spark-line");
  svg.append(area, base, path);
  return { svg, path, area, base, lastKey: "" };
}

export function updateSpark(
  view: SparkView,
  points: [number, number][],
  reference: number | null,
  evenly = false,
): void {
  const first = points[0];
  const last = points[points.length - 1];
  const key = `${points.length}:${first ? first[0] : 0}:${last ? last[0] : 0}:${last ? last[1] : 0}:${reference}:${evenly}`;
  if (key === view.lastKey) return;
  view.lastKey = key;
  const g = sparkGeometry(points, reference, SPARK_W, SPARK_H, 1.5, evenly);
  view.path.setAttribute("d", g.line);
  view.area.setAttribute("d", g.area);
  if (g.referenceY === null) {
    view.base.setAttribute("visibility", "hidden");
  } else {
    view.base.setAttribute("visibility", "visible");
    view.base.setAttribute("y1", String(g.referenceY));
    view.base.setAttribute("y2", String(g.referenceY));
  }
}
