// Artists -> scene nodes, plus what loc='best' needs to avoid. Plan/apply:
// one typed-array transform pass; everything after is bounded by pixels.
import type { Frame } from './frame.ts';
import { tx, ty, tyText } from './frame.ts';
import type { Box } from './legend-index.ts';
import { dashFor, lineStroke, markersNode, snapsAuto } from './marks.ts';
import type { XY } from './path.ts';
import { cleanupStroke, decimateMinMax, isRectilinear } from './path.ts';
import { inkOf, pathNode, rectNode, snapIf, snapOffset } from './scene.ts';
import { MARKERS } from './data/markers.ts';
import type { ArrowPiece } from './arrow.ts';
import { arrowExtents, styledArrowPaths, yaArrowPath } from './arrow.ts';
import { lookup } from './std.ts';
import { forward, forwardAll, inverse } from './scale.ts';
import { applyNorm, autoscaleNorm, getColormap, logNorm, mapBytes, normalize, requireColormapRgba } from './colormap.ts';
import {
  type Aff, interpolationStage, resampleAffineFloat, resampleAffineRgba,
  resolveInterp, UnsupportedInterpolationError,
} from './image-resample.ts';
import { CLOSEPOLY, CURVE4, LINETO, MOVETO, wedgePath } from './pie.ts';
import { flatten } from '../render/agg/stroke.ts';
import type { WedgeArtist } from './types.ts';
import type { Artist, AxLineArtist, MarkerName, ScatterCollection, BarArtist, PolygonArtist, SegmentsArtist, Clip, FillArtist, Handle, ImageArtist, LineArtist, Node, Option, PathNode, Seg, Stroke, TextArtist, Theme, ScatterArtist, SpanArtist, AnnotationArtist, AnnotationCoords, AnnotationCoordPair, Paint } from './types.ts';
import { labelNodes } from './draw-axis.ts';
import { measure, placeLayout, pxPerPt, strokePx, windowExtent } from './text.ts';
import type { Face } from './fonts.ts';
import { resolveFace } from './fonts.ts';
import { assertNever, none, some } from './types.ts';
import { stepped } from './steps.ts';
import type { SpanHandle } from '../trace.ts';

/** What an artist draws, plus what loc='best' avoids: line vertices and paths, patch boxes, and collection offsets
 *  (points, display y up; they count when strictly inside but, unlike a line, do not intersect). */
export type Drawn = {
  readonly nodes: readonly Node[]; readonly lines: readonly XY[]; readonly boxes: readonly Box[]; readonly points: readonly XY[];
  /** a curved Patch path for loc='best': its flattened polyline (display, y up) only intersects; its own vertices
   *  (control points included) are counted through `points` */
  readonly paths: readonly XY[];
  readonly handle: Option<Handle>;
};

/** The artist's legend handle. It depends on the artist alone (not the frame), so a layout that only measures
 *  (tight_layout's first pass) can build legend entries without drawing. Every draw* returns this. */
export function handleOf(a: Artist): Option<Handle> {
  switch (a.kind) {
    case 'line': return some({ kind: 'line', stroke: a.stroke, markers: a.markers });
    case 'axline': return some({ kind: 'line', stroke: a.stroke, markers: { kind: 'none' } });
    case 'segments': return some({ kind: 'collection', color: a.colors[0], widthPt: a.widthPt, style: a.styles[0] });
    case 'span': return some({ kind: 'patch', face: a.face, edge: a.edge, edgeStyle: a.edgeStyle.kind === 'some' ? a.edgeStyle.value : 'solid' });
    case 'fill': return some({ kind: 'patch', face: a.face, edge: a.edge, edgeStyle: a.legendEdgeStyle });
    case 'bar': case 'polygon': case 'wedge': return some({ kind: 'patch', face: a.face, edge: a.edge, edgeStyle: 'solid' });
    case 'scatter': return some({ kind: 'scatter', shape: a.shape, collection: a.collection, edgeWidthPt: a.edgeWidthPt });
    case 'errorbar': return some({ kind: 'errorbar', errorbar: a.handle });
    case 'image': return none;
    case 'text': case 'annotation': return none;
    case 'sticky': return none;
    default: return assertNever(a);
  }
}

/** Scale transform (one pass per axis; identity for linear), then the affine map to device px. An axes-fraction
 *  coordinate (axhline's x, axvline's y) goes through transAxes instead: v·w + x0 (the blended transform's row). */
const DATA_COORDS: LineArtist['coords'] = { x: 'data', y: 'data' };
function transform(x: Float64Array, y: Float64Array, coords: LineArtist['coords'], f: Frame): { readonly xs: Float64Array; readonly ys: Float64Array; readonly ysUp: Float64Array } {
  const n = Math.min(x.length, y.length);
  const xs = new Float64Array(n), ys = new Float64Array(n), ysUp = new Float64Array(n);
  const dataX = coords.x === 'data', dataY = coords.y === 'data';
  const dx = dataX ? forwardAll(f.xscale, x) : x, dy = dataY ? forwardAll(f.yscale, y) : y;
  // Agg folds the y flip into the affine (trans_affine::multiply): y_dev = y·(−ay) + (Hg − cy), Hg its int height.
  const ax = dataX ? f.ax : f.box.w, cx = dataX ? f.cx : f.box.x0;
  const ay = dataY ? f.ay : f.box.h, cy = dataY ? f.cy : f.box.b;
  const nay = -ay, tyDev = f.Hg - cy;
  for (let i = 0; i < n; i++) {
    xs[i] = dx[i] * ax + cx; ys[i] = dy[i] * nay + tyDev; ysUp[i] = dy[i] * ay + cy;
  }
  return { xs, ys, ysUp };
}

/** A Line2D stroke (already in device px), cleaned up as RendererAgg::draw_path does: NaN breaks, the canvas
 *  clip, SNAP_AUTO snapping and path.simplify (src/core/path.ts). */
function strokeNodes(xs: Float64Array, ys: Float64Array, stroke: Stroke, theme: Theme, f: Frame, span: SpanHandle): readonly Node[] {
  if (xs.length === 0 || stroke.color.alpha <= 0) return [];
  const p = cleanupStroke(xs, ys, f.clipW, f.clipH, stroke.width, theme.simplify, f.snap);
  if (p.xs.length !== xs.length) span.setAttribute('simplified', p.xs.length);
  if (p.xs.length === 0) return [];   // nothing finite on the canvas (matplotlib writes a path without d)
  return [{ kind: 'polyline', xs: p.xs, ys: p.ys, moves: p.moves, stroke }];
}

const clip01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const byteTrunc01 = (x: number): number => (clip01(x) * 255) | 0;

/** The finite vertices in order: legend 'best' tests a line through PathNanRemover and ignores its MOVETOs
 *  (_path.path_intersects_rectangle), so a NaN gap counts as one segment joining its two sides. */
function finitePairs(xs: Float64Array, ys: Float64Array): XY {
  let bad = 0;
  for (let i = 0; i < xs.length; i++) if (!(xs[i] - xs[i] === 0 && ys[i] - ys[i] === 0)) bad++;
  if (bad === 0) return { xs, ys };
  const ox = new Float64Array(xs.length - bad), oy = new Float64Array(xs.length - bad);
  let m = 0;
  for (let i = 0; i < xs.length; i++) if (xs[i] - xs[i] === 0 && ys[i] - ys[i] === 0) { ox[m] = xs[i]; oy[m] = ys[i]; m++; }
  return { xs: ox, ys: oy };
}

/** numpy searchsorted on an ascending, NaN-free array: the first i with v[i] >= x ('left') or v[i] > x ('right'). */
function searchsorted(v: Float64Array, x: number, side: 'left' | 'right'): number {
  let lo = 0, hi = v.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (side === 'left' ? v[mid] < x : v[mid] <= x) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * Line2D._subslice (recache + draw): a line on transData with more than 1000 points whose x is sorted (NaNs ignored,
 * _path.is_sorted_and_has_non_nan) on a linear x scale, clipped to the axes, draws only the samples around the view,
 * [max(i0 − 1, 0), i1 + 1) with i0, i1 = searchsorted(x_filled, xbound, 'left' / 'right'). x_filled is x with NaNs
 * filled by np.interp over the index. This changes where path.simplify starts, so it decides vertices, not just cost.
 */
function subslice(a: LineArtist, f: Frame): readonly [number, number] {
  const x = a.x, n = Math.min(a.x.length, a.y.length);
  const full = [0, n] as const;
  if (n <= 1000 || !a.clip || a.coords.x !== 'data' || a.coords.y !== 'data' || f.xscale.kind !== 'linear') return full;
  let last = -Infinity, nonNan = false, nans = false;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (v === v) { nonNan = true; if (v < last) return full; last = v; } else nans = true;
  }
  if (!nonNan) return full;
  let xf = x;
  if (nans) {   // np.interp(indices[nan], indices[~nan], x[~nan]): ends take the nearest value
    xf = Float64Array.from(x);
    let prev = -1;
    for (let i = 0; i <= x.length; i++) {
      if (i < x.length && x[i] !== x[i]) continue;
      for (let j = prev + 1; j < i; j++) {
        if (prev < 0) xf[j] = x[i];
        else if (i === x.length) xf[j] = x[prev];
        else { const slope = (x[i] - x[prev]) / (i - prev); xf[j] = slope * (j - prev) + x[prev]; }
      }
      prev = i;
    }
  }
  const lo = Math.min(f.xlim[0], f.xlim[1]), hi = Math.max(f.xlim[0], f.xlim[1]);   // get_xbound
  const i0 = searchsorted(xf, lo, 'left'), i1 = searchsorted(xf, hi, 'right');
  return [Math.max(i0 - 1, 0), Math.min(i1 + 1, n)];
}

export function drawLine(a: LineArtist, f: Frame, theme: Theme, k: number, clip: Clip, span: SpanHandle): Drawn {
  // the stroke follows the drawstyle's step vertices; markers sit on the data points (Line2D.draw)
  const path = stepped(a.x, a.y, a.drawstyle);
  const line = transform(path.x, path.y, a.coords, f);
  // what is drawn: the subslice around the view (Line2D._subslice); legend placement still sees the whole path
  const [s0, s1] = subslice(a, f);
  const whole = s0 === 0 && s1 >= Math.min(a.x.length, a.y.length);
  const ax = whole ? a.x : a.x.subarray(s0, s1), ay = whole ? a.y : a.y.subarray(s0, s1);
  if (!whole) span.setAttribute('subslice', s1 - s0);
  const drawn = whole ? line : (() => { const p = stepped(ax, ay, a.drawstyle); return transform(p.x, p.y, a.coords, f); })();
  const pts = a.drawstyle === 'default' ? drawn : transform(ax, ay, a.coords, f);
  const nodes: Node[] = [];
  if (a.stroke.kind === 'on') {
    const d = a.decimate.kind === 'minmax' ? decimateMinMax(drawn.xs, drawn.ys, a.decimate.perPx) : drawn;
    if (d.xs.length !== drawn.xs.length) span.setAttribute('decimated', d.xs.length);
    nodes.push(...strokeNodes(d.xs, d.ys, lineStroke(theme, a.stroke.color, a.stroke.widthPt, a.stroke.style, k, a.cap), theme, f, span));
  }
  if (a.markers.kind === 'on') {
    const m = markersNode(a.markers, pts.xs, pts.ys, k, false, f.snap);
    if (m.kind === 'some') { nodes.push(m.value); span.setAttribute('markerCount', m.value.kind === 'markers' ? m.value.xs.length : 0); }
  }
  return {
    nodes: nodes.length > 0 ? [{ kind: 'group', clip, nodes, tag: '' }] : [],
    lines: [finitePairs(line.xs, line.ysUp)], boxes: [], points: [], paths: [],
    handle: handleOf(a),
  };
}

/**
 * axline (lines.AxLine.get_transform): in scaled coordinates, intersect the line with the four view-limit
 * edges, sort the points and keep the middle two; Line2D's unit path [(0, 0), (1, 1)] maps onto them.
 */
export function drawAxLine(a: AxLineArtist, f: Frame, theme: Theme, k: number, clip: Clip, span: SpanHandle): Drawn {
  const handle = handleOf(a);
  const x1 = forward(f.xscale, a.x1), y1 = forward(f.yscale, a.y1);
  let slope: number;
  if (a.through.kind === 'point') {
    const dx = forward(f.xscale, a.through.x2) - x1, dy = forward(f.yscale, a.through.y2) - y1;
    slope = dx === 0 ? Infinity : dy / dx;   // identical points are rejected by axline()
  } else slope = a.through.slope;
  const vxlo = forward(f.xscale, f.xlim[0]), vxhi = forward(f.xscale, f.xlim[1]);
  const vylo = forward(f.yscale, f.ylim[0]), vyhi = forward(f.yscale, f.ylim[1]);
  let start: readonly [number, number], stop: readonly [number, number];
  if (slope === 0) { start = [vxlo, y1]; stop = [vxhi, y1]; }
  else if (!Number.isFinite(slope)) { start = [x1, vylo]; stop = [x1, vyhi]; }
  else {
    const pts: (readonly [number, number])[] = [
      [vxlo, y1 + (vxlo - x1) * slope], [vxhi, y1 + (vxhi - x1) * slope],
      [x1 + (vylo - y1) / slope, vylo], [x1 + (vyhi - y1) / slope, vyhi],
    ];
    pts.sort((p, q) => (p[0] !== q[0] ? p[0] - q[0] : p[1] - q[1]));   // Python tuple order
    start = pts[1]; stop = pts[2];
  }
  const xs = Float64Array.of(start[0] * f.ax + f.cx, stop[0] * f.ax + f.cx);
  const ys = Float64Array.of(start[1] * -f.ay + (f.Hg - f.cy), stop[1] * -f.ay + (f.Hg - f.cy));
  const up = Float64Array.of(start[1] * f.ay + f.cy, stop[1] * f.ay + f.cy);
  const nodes = a.stroke.kind === 'on' ? strokeNodes(xs, ys, lineStroke(theme, a.stroke.color, a.stroke.widthPt, a.stroke.style, k, none), theme, f, span) : [];
  return { nodes: nodes.length > 0 ? [{ kind: 'group', clip, nodes, tag: '' }] : [], lines: [{ xs, ys: up }], boxes: [], points: [], paths: [], handle };
}

/**
 * A LineCollection (Collection.draw). One solid segment takes the single-path optimization, draw_markers
 * with the segment as the marker at display (0, 0), i.e. pixel (0, H); otherwise draw_path_collection
 * strokes each segment with its own colour and dashes, in order. Either way Agg's PathSnapper snaps
 * an axis-aligned segment to floor(v + 0.5) + (odd width ? 0.5 : 0). GC defaults: butt caps, round joins.
 */
export function drawSegments(a: SegmentsArtist, f: Frame, theme: Theme, k: number, clip: Clip): Drawn {
  const n = Math.min(a.x0.length, a.y0.length, a.x1.length, a.y1.length);
  const style0 = a.styles[0];
  const handle = handleOf(a);
  const strokeOf = (i: number): Stroke => {
    const st = lineStroke(theme, a.colors[i % a.colors.length], a.widthPt, a.styles[i % a.styles.length], k);
    return { ...st, cap: 'butt', join: 'round' };
  };
  const X0 = forwardAll(f.xscale, a.x0), X1 = forwardAll(f.xscale, a.x1), Y0 = forwardAll(f.yscale, a.y0), Y1 = forwardAll(f.yscale, a.y1);
  const single = n === 1 && a.colors.length === 1 && a.styles.length === 1 && style0 === 'solid';
  const nodes: Node[] = [];
  for (let i = 0; i < n; i++) {
    const stroke = strokeOf(i);
    if (stroke.color.alpha <= 0 || stroke.width <= 0) continue;
    const tyDev = single ? -f.cy : f.Hg - f.cy;
    const xs = Float64Array.of(X0[i] * f.ax + f.cx, X1[i] * f.ax + f.cx);
    const ys = Float64Array.of(Y0[i] * -f.ay + tyDev, Y1[i] * -f.ay + tyDev);
    if (!xs.every(Number.isFinite) || !ys.every(Number.isFinite)) continue;
    const off = snapOffset(stroke.width);
    const fix = (v: number): number => (!f.snap ? v : isRectilinear(xs, ys) ? Math.floor(v + 0.5) + off : single ? v + 0.5 : v);
    const segs: Seg[] = [['M', fix(xs[0]), fix(ys[0])], ['L', fix(xs[1]), fix(ys[1])]];
    nodes.push(single
      ? { kind: 'markers', shape: segs, xs: Float64Array.of(0), ys: Float64Array.of(f.Hg), ink: { kind: 'stroke', stroke } }
      : pathNode(segs, { kind: 'stroke', stroke }));
  }
  return { nodes: nodes.length > 0 ? [{ kind: 'group', clip, nodes, tag: '' }] : [], lines: [], boxes: [], points: [], paths: [], handle };
}

/** A Polygon patch: filled and/or stroked (miter joins, butt caps), snapped when rectilinear. */
export function drawPolygon(a: PolygonArtist, f: Frame, k: number, clip: Clip): Drawn {
  const handle = handleOf(a);
  const stroke: Option<Stroke> = a.edge.kind === 'on' && a.edge.widthPt > 0
    ? some({ color: a.edge.color, width: strokePx(a.edge.widthPt, k), cap: 'butt', join: 'miter', dash: { kind: 'solid' } }) : none;
  const n = Math.min(a.x.length, a.y.length);
  const X = forwardAll(f.xscale, a.x), Y = forwardAll(f.yscale, a.y);
  const xs = new Float64Array(n), ys = new Float64Array(n), up = new Float64Array(n);
  for (let i = 0; i < n; i++) { xs[i] = X[i] * f.ax + f.cx; ys[i] = Y[i] * -f.ay + (f.Hg - f.cy); up[i] = Y[i] * f.ay + f.cy; }
  const lines = [{ xs, ys: up }];
  // an unfilled, open outline fills nothing (Patch fill=False)
  const ink = inkOf(a.closed ? a.face : { kind: 'none' }, stroke);
  if (n === 0 || ink.kind === 'none') return { nodes: [], lines, boxes: [], points: [], paths: [], handle };
  // Polygon(closed=True) appends the first vertex, which becomes the CLOSEPOLY
  const cx = a.closed ? Float64Array.of(...xs, xs[0]) : xs, cy = a.closed ? Float64Array.of(...ys, ys[0]) : ys;
  const off = stroke.kind === 'some' ? snapOffset(stroke.value.width) : 0;
  const rect = f.snap && isRectilinear(cx, cy);
  const fix = (v: number): number => (rect ? Math.floor(v + 0.5) + off : v);
  const segs: Seg[] = Array.from(xs, (x, i): Seg => [i === 0 ? 'M' : 'L', fix(x), fix(ys[i])]);
  if (a.closed) segs.push(['Z']);
  return { nodes: [{ kind: 'group', clip, nodes: [pathNode(segs, ink.value, a.antialiased)], tag: '' }], lines, boxes: [], points: [], paths: [], handle };
}

type Pending = { readonly x: number; readonly w: number; y: number; h: number; readonly i: number };

export function drawBar(a: BarArtist, f: Frame, k: number, clip: Clip, span: SpanHandle): Drawn {
  const stroke: Option<Stroke> = a.edge.kind === 'on'
    ? some({ color: a.edge.color, width: strokePx(a.edge.widthPt, k), cap: 'butt', join: 'miter', dash: { kind: 'solid' } })
    : none;
  const lw = stroke.kind === 'some' ? stroke.value.width : 0;
  // Exact culling for opaque, unstroked bars of one colour: zero-area rects draw nothing; a rect
  // nested inside another in the same snapped column is fully covered.
  const f0 = a.face;
  const uniform = a.faces.every((p) => p.kind === f0.kind && (p.kind !== 'solid' || (f0.kind === 'solid' && p.color.hex === f0.color.hex && p.color.alpha === f0.color.alpha)));
  const cullable = stroke.kind === 'none' && uniform && f0.kind === 'solid' && f0.color.alpha === 1;
  const columns = new Map<number, Pending[]>();
  const kept: Pending[] = [];
  const boxes: Box[] = [];
  for (let i = 0; i < a.x.length; i++) {
    const xa = tx(f, a.x[i]), xb = tx(f, a.x[i] + a.w[i]), ya = ty(f, a.y[i]), yb = ty(f, a.y[i] + a.h[i]);
    boxes.push({ x0: Math.min(xa, xb), x1: Math.max(xa, xb), y0: f.Hg - Math.max(ya, yb), y1: f.Hg - Math.min(ya, yb) });
    const x0 = snapIf(f.snap, Math.min(xa, xb), lw), x1 = snapIf(f.snap, Math.max(xa, xb), lw);
    const y0 = snapIf(f.snap, Math.min(ya, yb), lw), y1 = snapIf(f.snap, Math.max(ya, yb), lw);
    const r: Pending = { x: x0, w: x1 - x0, y: y0, h: y1 - y0, i };
    if (cullable) {
      if (r.w <= 0 || r.h <= 0) continue;
      const key = x0 * 1048576 + x1;
      const found = lookup(columns, key);
      const col: Pending[] = found.kind === 'some' ? found.value : [];
      if (found.kind === 'none') columns.set(key, col);
      if (col.findIndex((c) => c.y <= y0 && c.y + c.h >= y1) >= 0) continue;          // covered by an earlier bar
      const inner = col.findIndex((c) => y0 <= c.y && y1 >= c.y + c.h);
      if (inner >= 0) { col[inner].y = y0; col[inner].h = y1 - y0; continue; }       // covers an earlier bar: grow it in place
      col.push(r);
    }
    kept.push(r);
  }
  span.setAttribute('emitted', kept.length);
  const rects = kept.flatMap((r) => { const ink = inkOf(a.faces[r.i], stroke); return ink.kind === 'some' ? [rectNode(r.x, r.y, r.w, r.h, ink.value)] : []; });
  const nodes: readonly Node[] = rects.length > 0 ? [{ kind: 'group', clip, nodes: rects, tag: '' }] : [];   // patches clip to the axes, as lines do
  return { nodes, lines: [], boxes, points: [], paths: [], handle: handleOf(a) };
}

/**
 * fill_between as FillBetweenPolyCollection builds it: [start, (x, y1)…, end, (x, y2) reversed],
 * closed. Vertices go through the same folded affine as lines; Agg fills with the non-zero rule.
 */
export function drawFill(a: FillArtist, f: Frame, theme: Theme, k: number, clip: Clip): Drawn {
  const handle = handleOf(a);
  // GraphicsContext defaults for collections: butt caps, round joins; dashes scaled by the linewidth (_bcast_lwls)
  const dash = a.edge.kind === 'on' ? dashFor(theme, a.edgeStyle, a.edge.widthPt, k) : { kind: 'solid' as const };
  const stroke: Option<Stroke> = a.edge.kind === 'on' && a.edge.widthPt > 0 ? some({ color: a.edge.color, width: strokePx(a.edge.widthPt, k), cap: 'butt', join: 'round', dash }) : none;
  const ink = inkOf(a.face, stroke);
  if (a.polygons.length === 0 || ink.kind === 'none') return { nodes: [], lines: [], boxes: [], points: [], paths: [], handle };
  // Two code paths in Collection.draw. One path with edges (a single edge color) takes the single-path optimization:
  // draw_markers, one "marker" at offset (0, 0), which Agg places at pixel (0, H), its path shifted by (0.5, 0.5) since a
  // curvy polygon doesn't snap. Without edges (edgecolor 'none' is an empty array), or with several paths (one per run of
  // `where`), it goes through draw_path_collection, i.e. ordinary paths: y = y·(−ay) + (H − cy).
  // (the single-path optimization also needs every linestyle undashed: `ls[1] is None`)
  const asMarker = a.edge.kind === 'on' && a.polygons.length === 1 && dash.kind === 'solid';
  const ty0 = asMarker ? -f.cy : f.Hg - f.cy, nay = -f.ay;
  // PathSnapper, SNAP_AUTO: a path of ≤ 1024 vertices (with the close) whose segments are all axis-aligned within 1e-4 px
  // snaps to floor(v + 0.5) + (odd rounded stroke width ? 0.5 : 0). An edgeless collection snaps as width 0 (fixtures
  // fill_rect_snap at 100 and 150 dpi). An unsnapped path through draw_markers takes the plain +0.5 shift.
  const off = a.edge.kind === 'on' ? snapOffset(strokePx(a.edge.widthPt, k)) : 0;
  const nodes: Node[] = [];
  const lines: { xs: Float64Array; ys: Float64Array }[] = [];
  for (const poly of a.polygons) {
    const X = forwardAll(f.xscale, poly.x), Y = forwardAll(f.yscale, poly.y);
    const m = X.length;
    const ptsX = new Float64Array(m), ptsY = new Float64Array(m);
    for (let i = 0; i < m; i++) { ptsX[i] = X[i] * f.ax + f.cx; ptsY[i] = Y[i] * nay + ty0; }
    const rectilinear = m + 1 <= 1024 && isRectilinear(ptsX, ptsY);
    const fix = (v: number): number => (!f.snap ? v : rectilinear ? Math.floor(v + 0.5) + off : asMarker ? v + 0.5 : v);
    // PathNanRemover: a nonfinite interpolated crossing breaks the path. CLOSEPOLY then draws back
    // to the original start (if finite), not to the start of the last subpath.
    const segs: Seg[] = [];
    let move = true;
    for (let i = 0; i < m; i++) {
      if (!Number.isFinite(ptsX[i]) || !Number.isFinite(ptsY[i])) { move = true; continue; }
      segs.push([move ? 'M' : 'L', fix(ptsX[i]), fix(ptsY[i])]);
      move = false;
    }
    const broken = segs.length !== m;
    if (!broken) segs.push(['Z']);
    else if (Number.isFinite(ptsX[0]) && Number.isFinite(ptsY[0])) segs.push(['L', fix(ptsX[0]), fix(ptsY[0])]);
    nodes.push(asMarker
      ? { kind: 'markers', shape: segs, xs: Float64Array.of(0), ys: Float64Array.of(f.Hg), ink: ink.value }
      : { kind: 'path', segs, ink: ink.value, antialiased: true });
    // the legend's 'best' obstacles: each polygon's path, closed (PolyCollection paths end on their first vertex)
    const xs = new Float64Array(m + 1), up = new Float64Array(m + 1);
    for (let i = 0; i <= m; i++) { const q = i % m; xs[i] = X[q] * f.ax + f.cx; up[i] = Y[q] * f.ay + f.cy; }
    lines.push(broken ? finitePairs(xs, up) : { xs, ys: up });
  }
  return { nodes: [{ kind: 'group', clip, nodes, tag: '' }], lines, boxes: [], points: [], paths: [], handle };
}

/** ax.text: position through transData or transAxes (Python-side, then flipped), laid out like Text. */
export function drawText(a: TextArtist, f: Frame, dpi: number, face: Face): Drawn {
  const k = pxPerPt(dpi);
  const x = a.coords === 'data' ? tx(f, a.x) : a.x * f.box.w + f.box.x0;
  const y = a.coords === 'data' ? tyText(f, a.y) : a.y * -f.box.h + (f.H - f.box.b);
  const layout = measure(a.text, a.sizePt, dpi, face, a.ha);
  const placed = placeLayout(layout, x, y, a.rotation === 0 ? { kind: 'horizontal', ha: a.ha, va: a.va } : { kind: 'angled', deg: a.rotation, ha: a.ha, va: a.va });
  const nodes = a.text === '' ? [] : labelNodes(placed, k, a.color);
  // Legend._auto_legend_data: every Text child's window extent is a loc='best' obstacle (an empty one is a point)
  const yUp = a.coords === 'data' ? forward(f.yscale, a.y) * f.ay + f.cy : a.y * f.box.h + f.box.b;
  const extent = a.text === '' ? { x0: x, y0: yUp, x1: x, y1: yUp }
    : a.rotation === 0 ? windowExtent(layout, x, yUp, a.ha, a.va)
      : { x0: placed.x0, x1: placed.x1, y0: f.H - placed.y1, y1: f.H - placed.y0 };   // the rotated box, flipped as text is
  return { nodes, lines: [], boxes: [extent], points: [], paths: [], handle: none };
}

/**
 * A Wedge (or its Shadow) through Patch.draw: the path's vertices go through the data affine (for a Shadow composed
 * with its translation: c' = a·(o·dpi/72) + c, as np.dot composes the two matrices), flipped as Agg does. A filled
 * path is neither clipped nor snapped (it has curves). loc='best' sees it as a path: Bézier segments flattened in
 * display space (path_intersects_rectangle's conv_curve), every vertex in order, the CLOSEPOLY one included.
 */
export function drawWedge(a: WedgeArtist, f: Frame, k: number, clip: Clip): Drawn {
  const handle = handleOf(a);
  const p = wedgePath(a.cx, a.cy, a.r, a.theta1, a.theta2, a.width);
  const dpi = k * 72;
  const sx = a.shift.kind === 'some' ? (a.shift.value.oxPt * dpi) / 72 : 0, sy = a.shift.kind === 'some' ? (a.shift.value.oyPt * dpi) / 72 : 0;
  const cx = a.shift.kind === 'some' ? f.ax * sx + f.cx : f.cx, cy = a.shift.kind === 'some' ? f.ay * sy + f.cy : f.cy;
  const X = forwardAll(f.xscale, p.xs), Y = forwardAll(f.yscale, p.ys);
  const n = X.length;
  const segs: Seg[] = [], up: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const code = p.codes[i];
    const x = X[i] * f.ax + cx, y = Y[i] * -f.ay + (f.Hg - cy), yu = Y[i] * f.ay + cy;
    if (code === MOVETO) { segs.push(['M', x, y]); up.push(['M', x, yu]); }
    else if (code === LINETO) { segs.push(['L', x, y]); up.push(['L', x, yu]); }
    else if (code === CLOSEPOLY) { segs.push(['Z']); up.push(['L', x, yu]); }
    else if (code === CURVE4) {
      const x2 = X[i + 1] * f.ax + cx, y2 = Y[i + 1] * -f.ay + (f.Hg - cy), x3 = X[i + 2] * f.ax + cx, y3 = Y[i + 2] * -f.ay + (f.Hg - cy);
      segs.push(['C', x, y, x2, y2, x3, y3]);
      up.push(['C', x, yu, x2, Y[i + 1] * f.ay + cy, x3, Y[i + 2] * f.ay + cy]);
      i += 2;
    } else throw new Error(`wedge: unexpected path code ${code}`);
  }
  // _find_best_position: count_contains(path.vertices) (every vertex, control points and CLOSEPOLY's too) plus
  // path.intersects_bbox, which walks the curve-flattened path with its subpaths joined end to end
  const flat = flatten(up, 0, 0);
  const paths: XY[] = [{ xs: Float64Array.from(flat.flatMap((s) => s.xs)), ys: Float64Array.from(flat.flatMap((s) => s.ys)) }];
  const points: XY[] = [{ xs: Float64Array.from(X, (v) => v * f.ax + cx), ys: Float64Array.from(Y, (v) => v * f.ay + cy) }];
  const stroke: Option<Stroke> = a.edge.kind === 'on' && a.edge.widthPt > 0
    ? some({ color: a.edge.color, width: strokePx(a.edge.widthPt, k), cap: 'butt', join: 'miter', dash: { kind: 'solid' } }) : none;
  const ink = inkOf(a.face, stroke);
  if (ink.kind === 'none') return { nodes: [], lines: [], boxes: [], points, paths, handle };
  return { nodes: [{ kind: 'group', clip, nodes: [pathNode(segs, ink.value)], tag: '' }], lines: [], boxes: [], points, paths, handle };
}

/** ax.annotate: Annotation.draw draws its FancyArrowPatch (ArrowStyle.Simple via the YAArrow emulation), then the text. */
export function drawAnnotation(a: AnnotationArtist, f: Frame, W: number, dpi: number, theme: Theme, k: number, clip: Clip): Drawn {
  // _get_xy_transform, in display (y-up) px, one axis at a time (a pair is blended_transform_factory): 'data' is
  // transData; "<ref> <unit>" is Affine2D().scale(unit).translate(*ref.p0), with 'offset' anchored at the annotated point.
  const along = (c: AnnotationCoords, v: number, axis: 0 | 1, offsetFrom: readonly [number, number]): number => {
    if (c.kind === 'data') return axis === 0 ? forward(f.xscale, v) * f.ax + f.cx : forward(f.yscale, v) * f.ay + f.cy;
    const p0 = c.ref === 'figure' ? 0 : c.ref === 'axes' ? (axis === 0 ? f.box.x0 : f.box.b) : offsetFrom[axis];
    const s = c.unit === 'points' ? dpi / 72 : c.unit === 'pixels' ? 1 : c.unit === 'fontsize' ? a.sizePt * dpi / 72
      : c.ref === 'figure' ? (axis === 0 ? W : f.H) : (axis === 0 ? f.box.w : f.box.h);
    return v * s + p0;
  };
  const up0 = (c: AnnotationCoordPair, x: number, y: number, offsetFrom: readonly [number, number]): readonly [number, number] =>
    [along(c.x, x, 0, offsetFrom), along(c.y, y, 1, offsetFrom)];
  const xyUp = up0(a.xycoords, a.x, a.y, [0, 0]);
  const textUp = up0(a.textcoords, a.tx, a.ty, xyUp);
  // Annotation._check_xy (annotation_clip None): with xycoords the string 'data' (not a pair), an annotation draws only
  // while xy is inside the axes (and get_window_extent is then Bbox.unit(), which loc='best' still counts)
  if (!a.xycoords.pair && a.xycoords.x.kind === 'data' && !(xyUp[0] >= f.box.x0 && xyUp[0] <= f.box.x1 && xyUp[1] >= f.box.b && xyUp[1] <= f.box.t)) {
    return { nodes: [], lines: [], boxes: [{ x0: 0, y0: 0, x1: 1, y1: 1 }], points: [], paths: [], handle: none };
  }
  const x1 = textUp[0], y1 = f.H - textUp[1];
  const face = resolveFace(theme.font.families, a.weight);
  const layout = measure(a.text, a.sizePt, dpi, face, a.ha);
  const box = placeLayout(layout, x1, y1, { kind: 'horizontal', ha: a.ha, va: a.va });
  const textNodes = a.text === '' ? [] : labelNodes(box, k, a.color);
  // matplotlib works in y-up display space; Agg flips the arrow path with its int height - y
  const up = (y: number): number => f.Hg - y;
  // Text.get_window_extent in y-up display px, computed as matplotlib does (not flipped from the top-left box)
  const bbox = a.text === '' ? { x0: x1, y0: textUp[1], x1, y1: textUp[1] } : windowExtent(layout, textUp[0], textUp[1], a.ha, a.va);
  const extent: Box[] = [bbox];
  const arrowNodes = ((): readonly Node[] => {
    if (a.arrow.kind === 'none') return [];
    const ar = a.arrow.value;
    const pieces: readonly ArrowPiece[] = ar.kind === 'yaarrow'
      ? [{ segs: yaArrowPath(bbox, xyUp, a.text !== '', { widthPt: ar.widthPt, headWidthPt: ar.headWidthPt, headLengthPt: ar.headLengthPt, shrink: ar.shrink, mutationPt: a.sizePt }, k), fillable: true }]
      : styledArrowPaths(bbox, xyUp, a.text !== '', {
        style: ar.style, rad: ar.rad, relpos: ar.relpos, shrinkAPt: ar.shrinkAPt, shrinkBPt: ar.shrinkBPt,
        mutationPt: ar.mutationPt.kind === 'some' ? ar.mutationPt.value : a.sizePt, linewidthPt: ar.linewidthPt,
      }, k);
    // Annotation.get_window_extent counts the compound path of every piece
    extent.push(arrowExtents(pieces.flatMap((pc) => pc.segs)));
    const width = strokePx(ar.linewidthPt, k);
    // FancyArrowPatch: round join and cap; the face only on a fillable path (and not when transparent)
    const stroke: Option<Stroke> = ar.linewidthPt > 0 && ar.edge.kind === 'solid' ? some({ color: ar.edge.color, width, cap: 'round', join: 'round', dash: { kind: 'solid' } }) : none;
    return pieces.flatMap((pc): readonly Node[] => {
      const flipped = pc.segs.map((sg): Seg => {
        switch (sg.kind) {
          case 'M': return ['M', sg.p[0], up(sg.p[1])];
          case 'L': return ['L', sg.p[0], up(sg.p[1])];
          case 'Q': return ['Q', sg.c[0], up(sg.c[1]), sg.p[0], up(sg.p[1])];
          case 'Z': return ['Z'];
          default: return assertNever(sg);
        }
      });
      // each piece is its own draw_path, snapped by PathSnapper's SNAP_AUTO test (a curve never snaps; an
      // axis-aligned bracket does)
      const segs = f.snap ? snapRectilinear(flipped, snapOffset(width)) : flipped;
      const ink = inkOf(pc.fillable ? ar.face : { kind: 'none' }, stroke);
      return ink.kind === 'some' ? [pathNode(segs, ink.value)] : [];
    });
  })();
  const nodes: readonly Node[] = [{ kind: 'group', clip, nodes: [...arrowNodes, ...textNodes], tag: '' }];
  // Annotation.get_window_extent: Bbox.union of the text's and the arrow patch's, a loc='best' obstacle like any Text
  const union: Box = { x0: Math.min(...extent.map((b) => b.x0)), y0: Math.min(...extent.map((b) => b.y0)), x1: Math.max(...extent.map((b) => b.x1)), y1: Math.max(...extent.map((b) => b.y1)) };
  return { nodes, lines: [], boxes: [union], points: [], paths: [], handle: none };
}

/** ax.scatter: markers-only collection with sizes in pt^2. */
export function drawScatter(a: ScatterArtist, f: Frame, _theme: Theme, k: number, clip: Clip): Drawn {
  const n = Math.min(a.x.length, a.y.length);
  const handle = handleOf(a);
  if (n === 0) return { nodes: [], lines: [], boxes: [], points: [], paths: [], handle };
  const xs = new Float64Array(n), ys = new Float64Array(n);
  for (let i = 0; i < n; i++) { xs[i] = tx(f, a.x[i]); ys[i] = ty(f, a.y[i]); }
  const c = a.collection;
  const nodes = collectionNodes(a.shape, xs, ys, c.sizesPt2, c.faces, c.edges, a.edgeWidthPt, k, singlePath(a.shape, c, k, f.W, f.H), f.snap);
  // Legend._auto_legend_data: a Collection's offsets in display space count toward loc='best' (each point inside the box)
  const up = transform(a.x.subarray(0, n), a.y.subarray(0, n), DATA_COORDS, f);
  const out: readonly Node[] = nodes.length > 0 ? [{ kind: 'group', clip, nodes, tag: '' }] : [];
  return { nodes: out, lines: [], boxes: [], points: [{ xs: up.xs, ys: up.ysUp }], paths: [], handle };
}

/** Collection.draw's lengths: a lone 'none' colour is to_rgba_array's empty array. */
export const paintCount = (ps: readonly Paint[]): number => (ps.length === 1 && ps[0].kind === 'none' ? 0 : ps.length);

/**
 * Collection.draw's single-path optimization (renderer.draw_markers): at most one size, exactly one face and one edge
 * colour, and the scaled marker smaller than the figure. The test is on the collection's lists, not on whether the
 * points happen to look alike: s=[60, 60, 60] is three transforms and goes through draw_path_collection.
 */
export function singlePath(shape: MarkerName, c: ScatterCollection, k: number, W: number, H: number): boolean {
  if (c.sizesPt2.length > 1 || paintCount(c.faces) !== 1 || paintCount(c.edges) !== 1) return false;
  const scale = c.sizesPt2.length === 1 ? Math.sqrt(Math.max(0, c.sizesPt2[0])) * k : 1;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const sg of MARKERS[shape].segs) {
    if (sg[0] === 'Z') continue;
    const x = sg[sg.length - 2], y = sg[sg.length - 1];   // on-curve points: every marker's extremes are among them
    if (typeof x === 'number' && typeof y === 'number') { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  return (x1 - x0) * scale < W && (y1 - y0) * scale < H;
}

/**
 * A PathCollection of one marker path at display offsets (top-left px). `single` is Collection.draw's single-path
 * optimization: one path, size, face and edge colour go through renderer.draw_markers (no snapping, the draw_markers
 * pixel offset). Otherwise RendererAgg::_draw_path_collection_generic: point i takes sizes, faces and edges at i modulo
 * their lengths, its path is scaled by sqrt(s) * dpi / 72 and translated to the exact offset, then filled and stroked.
 */
export function collectionNodes(shape: MarkerName, xs: Float64Array, ys: Float64Array, sizesPt2: Float64Array, faces: readonly Paint[], edges: readonly Paint[],
                                edgeWidthPt: number, k: number, single: boolean, snapOn: boolean = true): readonly Node[] {
  const n = xs.length;
  if (n === 0 || sizesPt2.length === 0 || faces.length === 0 || edges.length === 0) return [];
  const strokeOf = (edge: Paint): Option<Stroke> =>
    edge.kind === 'solid' && edgeWidthPt > 0 ? some({ color: edge.color, width: strokePx(edgeWidthPt, k), cap: 'butt', join: 'round', dash: { kind: 'solid' } }) : none;
  if (single) {
    const face = faces[0], edge = edges[0];
    if (inkOf(face, strokeOf(edge)).kind === 'none') return [];
    const m = markersNode({ kind: 'on', shape, sizePt: Math.sqrt(Math.max(0, sizesPt2[0])), edgeWidthPt, face, edge }, xs, ys, k, true, snapOn);
    return m.kind === 'some' ? [m.value] : [];
  }
  const members: PathNode[] = [], mx: number[] = [], my: number[] = [], refs: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!(Number.isFinite(xs[i]) && Number.isFinite(ys[i]))) continue;
    const ink = inkOf(MARKERS[shape].filled ? faces[i % faces.length] : { kind: 'none' }, strokeOf(edges[i % edges.length]));
    if (ink.kind === 'none') continue;
    const sizePx = Math.sqrt(Math.max(0, sizesPt2[i % sizesPt2.length])) * k, x = xs[i], y = ys[i];
    const segs = MARKERS[shape].segs.map((sg): Seg => {
      switch (sg[0]) {
        case 'M': return ['M', x + sg[1] * sizePx, y - sg[2] * sizePx];
        case 'L': return ['L', x + sg[1] * sizePx, y - sg[2] * sizePx];
        case 'Q': return ['Q', x + sg[1] * sizePx, y - sg[2] * sizePx, x + sg[3] * sizePx, y - sg[4] * sizePx];
        case 'C': return ['C', x + sg[1] * sizePx, y - sg[2] * sizePx, x + sg[3] * sizePx, y - sg[4] * sizePx, x + sg[5] * sizePx, y - sg[6] * sizePx];
        case 'Z': return ['Z'];
        default: return assertNever(sg);
      }
    });
    members.push({ kind: 'path', segs: snapOn ? snapRectilinear(segs, snapOffset(strokePx(edgeWidthPt, k))) : segs, ink: ink.value, antialiased: true });
    mx.push(x); my.push(y); refs.push(i % sizesPt2.length);
  }
  if (members.length === 0) return [];
  // draw_path_collection's defs: one path per transform (size), scaled about the offset (y flipped to top-left px)
  const paths = Array.from(sizesPt2, (s2) => {
    const sizePx = Math.sqrt(Math.max(0, s2)) * k;
    return MARKERS[shape].segs.map((sg): Seg => {
      switch (sg[0]) {
        case 'M': return ['M', sg[1] * sizePx, -sg[2] * sizePx];
        case 'L': return ['L', sg[1] * sizePx, -sg[2] * sizePx];
        case 'Q': return ['Q', sg[1] * sizePx, -sg[2] * sizePx, sg[3] * sizePx, -sg[4] * sizePx];
        case 'C': return ['C', sg[1] * sizePx, -sg[2] * sizePx, sg[3] * sizePx, -sg[4] * sizePx, sg[5] * sizePx, -sg[6] * sizePx];
        case 'Z': return ['Z'];
        default: return assertNever(sg);
      }
    });
  });
  // _iter_collection_uses_per_path: N = max(Npath_ids, Noffsets) members cycle over Npath_ids = max(Npaths, Ntransforms)
  const usesPerPath = Math.ceil(Math.max(sizesPt2.length, n) / sizesPt2.length);
  return [{ kind: 'collection', nodes: members, paths, refs: Uint32Array.from(refs), xs: Float64Array.from(mx), ys: Float64Array.from(my), usesPerPath }];
}

/**
 * _draw_path_collection_generic runs every member path through PathSnapper (check_snap, SNAP_AUTO): a path that
 * snapsAuto lands on floor(v + 0.5) + off, off = 0.5 for an odd rounded gc linewidth, else 0. Anything else (curves,
 * diagonals) passes through untouched. Fixtures scatter_sizes (square markers, lw 1), scatter_markers_paths ('+').
 */
function snapRectilinear(segs: readonly Seg[], off: number): readonly Seg[] {
  if (!snapsAuto(segs)) return segs;
  const fix = (v: number): number => Math.floor(v + 0.5) + off;
  return segs.map((sg): Seg => (sg[0] === 'M' || sg[0] === 'L' ? [sg[0], fix(sg[1]), fix(sg[2])] : sg));
}

/** axvspan / axhspan: spans in data × axes-fraction coordinates. */
export function drawSpan(a: SpanArtist, f: Frame, theme: Theme, k: number, clip: Clip): Drawn {
  const dash = a.edge.kind === 'on' && a.edgeStyle.kind === 'some' ? dashFor(theme, a.edgeStyle.value, a.edge.widthPt, k) : { kind: 'solid' as const };
  const stroke: Option<Stroke> = a.edge.kind === 'on' && a.edge.widthPt > 0 && a.edgeStyle.kind === 'some' ? some({ color: a.edge.color, width: strokePx(a.edge.widthPt, k), cap: 'butt', join: 'miter', dash }) : none;
  const ink = inkOf(a.face, stroke);
  if (ink.kind === 'none') return { nodes: [], lines: [], boxes: [], points: [], paths: [], handle: handleOf(a) };
  const off = stroke.kind === 'some' ? snapOffset(stroke.value.width) : 0;
  const sn = (v: number): number => (f.snap ? Math.floor(v + 0.5) + off : v);
  if (dash.kind === 'dashed') {
    // A dash pattern runs along the path from its first vertex: Rectangle((a0, f0), a1 - a0, f1 - f0)'s unit-square path,
    // (a0, f0) → (a1, f0) → (a1, f1) → (a0, f1) → close, in the span's own order (a reversed span runs the other way)
    const [X0, X1, Y0, Y1] = a.orientation === 'vertical'
      ? [tx(f, a.a0), tx(f, a.a1), a.f0 * -f.box.h + (f.Hg - f.box.b), a.f1 * -f.box.h + (f.Hg - f.box.b)]
      : [a.f0 * f.box.w + f.box.x0, a.f1 * f.box.w + f.box.x0, ty(f, a.a0), ty(f, a.a1)];
    const segs: readonly Seg[] = [['M', sn(X0), sn(Y0)], ['L', sn(X1), sn(Y0)], ['L', sn(X1), sn(Y1)], ['L', sn(X0), sn(Y1)], ['Z']];
    return { nodes: [{ kind: 'group', clip, nodes: [pathNode(segs, ink.value)], tag: '' }], lines: [], boxes: [], points: [], paths: [], handle: handleOf(a) };
  }
  if (a.orientation === 'vertical') {
    const x0 = tx(f, a.a0), x1 = tx(f, a.a1);
    const y0 = a.f0 * -f.box.h + (f.Hg - f.box.b), y1 = a.f1 * -f.box.h + (f.Hg - f.box.b);
    const X0 = sn(Math.min(x0, x1)), X1 = sn(Math.max(x0, x1));
    const Y0 = sn(Math.min(y0, y1)), Y1 = sn(Math.max(y0, y1));
    const rect = rectNode(X0, Y0, X1 - X0, Y1 - Y0, ink.value);
    return { nodes: [{ kind: 'group', clip, nodes: [rect], tag: '' }], lines: [], boxes: [], points: [], paths: [], handle: handleOf(a) };
  } else {
    const y0 = ty(f, a.a0), y1 = ty(f, a.a1);
    const x0 = a.f0 * f.box.w + f.box.x0, x1 = a.f1 * f.box.w + f.box.x0;
    const X0 = sn(Math.min(x0, x1)), X1 = sn(Math.max(x0, x1));
    const Y0 = sn(Math.min(y0, y1)), Y1 = sn(Math.max(y0, y1));
    const rect = rectNode(X0, Y0, X1 - X0, Y1 - Y0, ink.value);
    return { nodes: [{ kind: 'group', clip, nodes: [rect], tag: '' }], lines: [], boxes: [], points: [], paths: [], handle: handleOf(a) };
  }
}

/** ax.imshow: rasterise a ScalarMappable to an image node. */
export function drawImage(a: ImageArtist, f: Frame, clip: Clip): Drawn {
  const handle = handleOf(a);
  const cmapR = getColormap(a.cmapName);
  if (!cmapR.ok) return { nodes: [], lines: [], boxes: [], points: [], paths: [], handle };
  const cmap = cmapR.value;
  const norm0 = a.normKind === 'log' ? logNorm(a.vmin, a.vmax) : normalize(a.vmin, a.vmax);
  const norm = autoscaleNorm(norm0, a.values);
  const [L, R, B, T] = a.extent;
  const xs = [tx(f, L), tx(f, R)], ys = [ty(f, B), ty(f, T)];
  const dx0 = Math.min(xs[0], xs[1]), dx1 = Math.max(xs[0], xs[1]);
  const dy0 = Math.min(ys[0], ys[1]), dy1 = Math.max(ys[0], ys[1]);
  const x0 = Math.floor(dx0 + 0.5), x1 = Math.floor(dx1 + 0.5 + 1e-8);
  const y0 = Math.floor(dy0 + 0.5), y1 = Math.floor(dy1 + 0.5 + 1e-8);
  const outW = Math.max(0, x1 - x0), outH = Math.max(0, y1 - y0);
  if (outW === 0 || outH === 0) return { nodes: [], lines: [], boxes: [], points: [], paths: [], handle };
  const dispW = Math.abs(dx1 - dx0), dispH = Math.abs(dy1 - dy0);
  const mode = resolveInterp(a.interpolation, a.cols, a.rows, dispW, dispH);

  const stage = interpolationStage(a.cols, a.rows, dispW, dispH);
  const mid = new Float64Array(a.values.length);
  applyNorm(norm, a.values, mid);
  const { trunc, N } = cmap;
  const rgba = new Uint8Array(outW * outH * 4);
  const xSpan = R - L, ySpan = T - B;
  if (a.channels !== 1) {
    if (mode !== 'nearest') {
      throw new UnsupportedInterpolationError(mode, `RGB(A) images only support nearest so far (got ${mode})`);
    }
    const ch = a.channels;
    const ixCol = new Int32Array(outW), iyRow = new Int32Array(outH);
    for (let ox = 0; ox < outW; ox++) {
      const xData = inverse(f.xscale, (x0 + ox + 0.5 - f.cx) / f.ax);
      let ix = Math.floor(((xData - L) / xSpan) * a.cols - 1e-9);
      if (ix < 0) ix = 0; else if (ix >= a.cols) ix = a.cols - 1;
      ixCol[ox] = ix;
    }
    for (let oy = 0; oy < outH; oy++) {
      const yData = inverse(f.yscale, (f.Hg - (y0 + oy + 0.5) - f.cy) / f.ay);
      const v = a.origin === 'upper' ? ((T - yData) / ySpan) * a.rows : ((yData - B) / ySpan) * a.rows;
      let iy = Math.floor(v - 1e-9);
      if (iy < 0) iy = 0; else if (iy >= a.rows) iy = a.rows - 1;
      iyRow[oy] = iy;
    }
    for (let oy = 0; oy < outH; oy++) {
      const row = iyRow[oy] * a.cols, oRow = oy * outW * 4;
      for (let ox = 0; ox < outW; ox++) {
        const s = (row + ixCol[ox]) * ch, o = oRow + ox * 4;
        rgba[o] = (clip01(a.values[s]) * 255) | 0;
        rgba[o + 1] = (clip01(a.values[s + 1]) * 255) | 0;
        rgba[o + 2] = (clip01(a.values[s + 2]) * 255) | 0;
        const aa = ch === 4 ? clip01(a.values[s + 3]) * a.alpha : a.alpha;
        rgba[o + 3] = (clip01(aa) * 255) | 0;
      }
    }
    const nodeRgb: Node = { kind: 'image', x: x0, y: y0, w: outW, h: outH, rgba };
    return { nodes: [{ kind: 'group', clip, nodes: [nodeRgb], tag: '' }], lines: [], boxes: [], points: [], paths: [], handle };
  }

  if (mode === 'nearest') {
    // inverse() once per column / row (scales may be log); the inner loop is then a table lookup.
    const ixCol = new Int32Array(outW), iyRow = new Int32Array(outH);
    for (let ox = 0; ox < outW; ox++) {
      const xData = inverse(f.xscale, (x0 + ox + 0.5 - f.cx) / f.ax);
      let ix = Math.floor(((xData - L) / xSpan) * a.cols - 1e-9);
      if (ix < 0) ix = 0; else if (ix >= a.cols) ix = a.cols - 1;
      ixCol[ox] = ix;
    }
    for (let oy = 0; oy < outH; oy++) {
      const yData = inverse(f.yscale, (f.Hg - (y0 + oy + 0.5) - f.cy) / f.ay);
      const v = a.origin === 'upper' ? ((T - yData) / ySpan) * a.rows : ((yData - B) / ySpan) * a.rows;
      let iy = Math.floor(v - 1e-9);
      if (iy < 0) iy = 0; else if (iy >= a.rows) iy = a.rows - 1;
      iyRow[oy] = iy;
    }
    const alpha = a.alpha;
    for (let oy = 0; oy < outH; oy++) {
      const row = iyRow[oy] * a.cols, oRow = oy * outW * 4;
      for (let ox = 0; ox < outW; ox++) {
        const val = mid[row + ixCol[ox]];
        let li: number;
        if (Number.isNaN(val)) li = N + 2;
        else {
          let xa = val * N;
          if (xa === N) xa = N - 1;
          if (xa < 0) li = N; else if (xa >= N) li = N + 1; else li = xa | 0;
        }
        const s = li * 4, o = oRow + ox * 4;
        rgba[o] = trunc[s]; rgba[o + 1] = trunc[s + 1]; rgba[o + 2] = trunc[s + 2];
        rgba[o + 3] = Math.round(trunc[s + 3] * alpha);
      }
    }
  } else if (mode === 'hanning' || mode === 'bilinear') {
    // Affine input(array)→output(buffer): fit from extent + frame (axis-aligned linear axes).
    // array (0,0) and (cols,rows) → display → buffer offset.
    const a0x = tx(f, L), a0y = a.origin === 'upper' ? ty(f, T) : ty(f, B);
    const a1x = tx(f, R), a1y = a.origin === 'upper' ? ty(f, B) : ty(f, T);
    const sx = (a1x - a0x) / a.cols;
    const sy = (a1y - a0y) / a.rows;
    const aff: Aff = { sx, shy: 0, shx: 0, sy, tx: a0x - x0, ty: a0y - y0 };
    if (stage === 'data') {
      // matplotlib: resample raw data, then norm + colormap (not the reverse — float order matters)
      const sampled = new Float64Array(outW * outH);
      resampleAffineFloat(a.values, a.cols, a.rows, sampled, outW, outH, aff, mode);
      const sampledMid = new Float64Array(outW * outH);
      applyNorm(norm, sampled, sampledMid);
      mapBytes(cmap, sampledMid, rgba);
      for (let i = 3; i < rgba.length; i += 4) rgba[i] = Math.round(rgba[i] * a.alpha);
    } else {
      // rgba stage: colormap first, then AGG-resample premultiplied float32 RGBA
      // matplotlib rgba-stage: to_rgba (float LUT), then resample, then bytes=True (trunc)
      const srcRgba = new Float32Array(a.cols * a.rows * 4);
      const fl = requireColormapRgba(cmap);
      for (let i = 0; i < mid.length; i++) {
        const x = mid[i];
        let li: number;
        if (Number.isNaN(x)) li = N + 2;
        else {
          let xa = x * N;
          if (xa === N) xa = N - 1;
          if (xa < 0) li = N; else if (xa >= N) li = N + 1; else li = xa | 0;
        }
        const s = li * 4, o = i * 4;
        const aa = fl[s + 3] * a.alpha;
        srcRgba[o] = fl[s] * aa;
        srcRgba[o + 1] = fl[s + 1] * aa;
        srcRgba[o + 2] = fl[s + 2] * aa;
        srcRgba[o + 3] = aa;
      }
      const outF = new Float32Array(outW * outH * 4);
      resampleAffineRgba(srcRgba, a.cols, a.rows, outF, outW, outH, aff, mode);
      // demultiply + to bytes (matplotlib to_rgba bytes=True, norm=False)
      // matplotlib.colors.to_rgba(…, bytes=True) truncates (astype uint8), does not round
      for (let i = 0; i < outF.length; i += 4) {
        const aa = outF[i + 3];
        const inv = aa !== 0 ? 1 / aa : 1;
        rgba[i] = byteTrunc01(outF[i] * inv);
        rgba[i + 1] = byteTrunc01(outF[i + 1] * inv);
        rgba[i + 2] = byteTrunc01(outF[i + 2] * inv);
        rgba[i + 3] = byteTrunc01(aa);
      }
    }
  } else {
    throw new UnsupportedInterpolationError(String(mode), 'not implemented');
  }
  const node: Node = { kind: 'image', x: x0, y: y0, w: outW, h: outH, rgba };
  return { nodes: [{ kind: 'group', clip, nodes: [node], tag: '' }], lines: [], boxes: [], points: [], paths: [], handle };
}
