// The imperative shell: a matplotlib-shaped API. Everything a caller passes is
// `unknown` until parsed here into the typed model (parse, don't validate);
// unknown keyword arguments are errors, as in matplotlib.
import { parsePaint, parseRgb } from './core/colors.ts';
import { parseArrowStyle, parseConnectionStyle } from './core/arrow.ts';
import { colorbarAxesToData, colorbarBands } from './core/colorbar.ts';
import { applyNorm, mapPaints, parseColormap, parseNormKw, requireColormap, resolveNorm } from './core/colormap.ts';
import { date2num, fromEpochMs } from './core/dates.ts';
import { ConciseDateFormatter, DateFormatter, formatterSpecOf, isDateLocator, type MajorFormatter } from './core/date-formatters.ts';
import { MARKERS } from './core/data/markers.ts';
import type { Fmt, FmtShape } from './core/fmt.ts';
import { dataExtents, unionExtent, viewLimits } from './core/autoscale.ts';
import type { Bins, Sample } from './core/histogram.ts';
import { BIN_ESTIMATORS, histTops, npSum } from './core/histogram.ts';
import type { Whis } from './core/boxplot.ts';
import { boxplotStats, parseWhis, reshapeBoxplotData } from './core/boxplot.ts';
import type { FillStep } from './core/fillbetween.ts';
import { fillPolygons } from './core/fillbetween.ts';
import type { PieWedge } from './core/pie.ts';
import { pieLabelPos, pieWedges, pyPercentFormat, pyStrFormat } from './core/pie.ts';
import { nonsingular } from './core/ticker.ts';
import { scaleOf } from './core/ticks.ts';
import { parseFmt, parseLinestyle, parseMarker } from './core/fmt.ts';
import type { AxesAnnot } from './core/layout.ts';
import { layoutFigure, supBoxes, tightBoxes, unionBox } from './core/layout.ts';
import type { Device } from './core/frame.ts';
import type { GridSpec, SubplotParams, SubplotSpec } from './core/gridspec.ts';
import { gridSpec, subgridspec, subplotSpec } from './core/gridspec.ts';
import { cellPosition, validParams } from './core/gridspec.ts';
import { parseWeight, withGlyphDiagnostics } from './core/fonts.ts';
import type { RcLayer, RcValue } from './core/rc.ts';
import { DEFAULTS } from './core/rc.ts';
import { isNullish, isPlainObject, lookup, prop } from './core/std.ts';
import { NO_SNAPSHOT, resnapshot } from './core/snapshot.ts';
import type { StyleSpec } from './core/style.ts';
import { composeStyles } from './core/style.ts';
import { parseFontSize, parseLegendLoc, parseTheme, scatterPointsOf } from './core/theme.ts';
import type {
  AnnotationArrow, AxisLabelStyle,
  Artist, Aspect, AxesMeta, AxesTitle, AxesTitles, DateLocatorSpec, SpinePosition, AxesRole, AxesSpec, AxisSpec, BarArtist, FillArtist, HAlign, TextArtist, TextCoords, VAlign, BarEdge, FigureSpec, AxesGrid, AxisGrid, GridLines, GridWhich, Label, LabelSpec, LegendSpec, Limits,
  AxLineArtist, AxLineThrough, Decimate, DrawStyle, ErrorbarArtist, ErrorbarHandle, LineCoords, PolygonArtist, SegmentsArtist, StickyArtist, WedgeArtist,
  Cap, LineArtist, LineMarkers, LineStroke, LineStyle, MarkerName, Option, Orientation, Paint, Position, TightBox, Result, Rgb, Scale, Scene, RenderDiagnostic, Theme, TickSpec, TickGrid, TickLabelStyle, TickLabelStyles, ScatterArtist, ImageArtist, Mappable, SpanArtist, TickTheme, AnnotationArtist, AnnotationCoords, AnnotationCoordPair,
} from './core/types.ts';
import { assertNever, err, none, ok, some, unwrap } from './core/types.ts';
import { iolistToString } from './render/iolist.ts';
import { DEFAULT_PATH_DATA, leafCount, svgChunks, svgIO, svgStream } from './render/svg.ts';
import type { PathData, SvgAxesAnnot } from './render/svg.ts';
import { sidecarWriter } from './render/sidecar-registry.ts';
import type { Canvas } from './render/agg.ts';
import { renderRGBA, renderRGBAInto, renderScratch } from './render/agg.ts';
import { parseCanvas } from './render/agg/canvas.ts';
import { encodePNG, encodePNGSync, pngStream } from './render/png.ts';
import { tracer } from './trace.ts';

export type Kwargs = Readonly<Record<string, unknown>>;

// ---------------------------------------------------------------- primitive parsers
const num = (what: string) => (v: unknown): Result<number> =>
  (typeof v === 'number' && !Number.isNaN(v) ? ok(v) : err(`${what} must be a number, got ${JSON.stringify(v)}`));
const positive = (what: string) => (v: unknown): Result<number> =>
  (typeof v === 'number' && v > 0 && Number.isFinite(v) ? ok(v) : err(`${what} must be a positive number, got ${JSON.stringify(v)}`));
const bool = (what: string) => (v: unknown): Result<boolean> => (typeof v === 'boolean' ? ok(v) : err(`${what} must be a bool, got ${JSON.stringify(v)}`));
const str = (v: unknown): string => String(v);
const label = (v: unknown): Result<Label> => {
  const s = str(v);
  return ok(s.startsWith('_') ? { kind: 'none' } : { kind: 'text', text: s });   // matplotlib hides '_'-prefixed labels
};

/** Reads keyword arguments by name and aliases, then rejects anything left over. null means "default", as None does. */
class KwReader {
  readonly kw: Kwargs;
  readonly fn: string;
  readonly used = new Set<string>();
  constructor(kw: Kwargs, fn: string) {
    // a JS call's keyword arguments are one trailing plain object; anything else in that slot was meant for something else
    // (bar(x, h, 0.5) means a positional width), and reading keys off it would ignore every one of them
    if (!isPlainObject(kw)) throw new TypeError(`${fn}() keyword arguments must be a plain object, got ${describeArg(kw)}; pass optional arguments by name in one trailing object`);
    this.kw = kw; this.fn = fn;
  }
  get(names: readonly string[]): Option<unknown> {
    let found: Option<unknown> = none;
    for (const n of names) {
      this.used.add(n);
      const v = prop(this.kw, n);
      if (v.kind === 'some' && !isNullish(v.value)) {
        if (found.kind === 'some') throw new TypeError(`${this.fn}() got both ${names.join(' and ')}`);
        found = v;
      }
    }
    return found;
  }
  read<T>(names: readonly string[], parse: (v: unknown) => Result<T>, dflt: () => T): T {
    const v = this.get(names);
    return v.kind === 'some' ? unwrap(parse(v.value)) : dflt();
  }
  done(): void {
    const extra = Object.keys(this.kw).filter((k) => !this.used.has(k));
    if (extra.length > 0) throw new TypeError(`${this.fn}() got an unexpected keyword argument '${extra[0]}'`);
  }
}

/** A value as an error message names it: its type, and the value when it is short. */
const describeArg = (v: unknown): string => {
  if (Array.isArray(v)) return `an array of length ${v.length}`;
  if (isPlainObject(v)) return 'a plain object';
  if (typeof v === 'object' && !isNullish(v)) return `a ${Object.prototype.toString.call(v).slice(8, -1)}`;   // [object Float64Array] → Float64Array
  const j = typeof v === 'string' ? JSON.stringify(v) : String(v);
  return `${typeof v} ${j.length > 40 ? `${j.slice(0, 40)}…` : j}`;
};
const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
/**
 * Python rejects a call with too many positional arguments; JS would drop the extras. `given` is arguments.length,
 * `positional` the parameters before the keyword object, `kwargs` whether one trailing keyword object may follow.
 */
function arity(fn: string, given: number, positional: number, kwargs: boolean): void {
  const max = positional + (kwargs ? 1 : 0);
  if (given <= max) return;
  const takes = kwargs ? `${plural(positional, 'positional argument')} and one keyword object` : plural(positional, 'argument');
  throw new TypeError(`${fn}() takes ${takes}, but ${given} arguments were given${kwargs ? '; pass optional arguments by name in the trailing object' : ''}`);
}
/**
 * matplotlib's optional positionals: bar(x, height, width, bottom, **kwargs) in JS is bar(x, height, ...rest), where `rest`
 * holds up to `names.length` positionals (in `names` order) and then one optional keyword object. The positionals join
 * the keywords under their names. A name given both ways, too many positionals, or a non-object in the keyword slot is a
 * TypeError, as in Python. null/undefined positionals mean "not given", as None does.
 */
/** Text.update(fontdict), then the keywords: a fontdict (positional or keyword) merges under the keyword object, which wins. */
function withFontdict(fn: string, kw: Kwargs): Kwargs {
  const fd = prop(kw, 'fontdict');
  if (fd.kind === 'none' || isNullish(fd.value)) return Object.fromEntries(Object.entries(kw).filter(([k]) => k !== 'fontdict'));
  if (!isPlainObject(fd.value)) throw new TypeError(`${fn}(): fontdict must be an object of text properties, got ${describeArg(fd.value)}`);
  return { ...fd.value, ...Object.fromEntries(Object.entries(kw).filter(([k]) => k !== 'fontdict')) };
}
function bindPositional(fn: string, names: readonly string[], rest: readonly unknown[], objectSlot: string = ''): Kwargs {
  const last = rest.length > 0 ? rest[rest.length - 1] : 0;
  // a trailing object is the keyword object, unless it lands on objectSlot (annotate's arrowprops), a positional that is itself an
  // object: Python binds annotate(text, xy, xytext, xycoords, textcoords, {…}) to arrowprops, so mpl does too
  const hasKw = rest.length > 0 && isPlainObject(last) && !(objectSlot !== '' && names[rest.length - 1] === objectSlot);
  const kw: Kwargs = hasKw && isPlainObject(last) ? last : {};
  const pos = hasKw ? rest.slice(0, -1) : rest;
  if (pos.length > names.length) {
    throw new TypeError(`${fn}() takes at most ${plural(names.length, 'optional positional argument')} (${names.join(', ')}) and one keyword object, but got ${pos.length} positionals; the extra one is ${describeArg(pos[names.length])}`);
  }
  const out: Record<string, unknown> = { ...kw };
  pos.forEach((v, i) => {
    const name = names[i];
    if (isNullish(v)) return;
    if (prop(kw, name).kind === 'some' && !isNullish(kw[name])) throw new TypeError(`${fn}() got multiple values for argument '${name}'`);
    out[name] = v;
  });
  return out;
}

// ---------------------------------------------------------------- data
type Series =
  | { readonly kind: 'numeric'; readonly values: Float64Array }
  | { readonly kind: 'strings'; readonly values: readonly string[] }
  | { readonly kind: 'datetime'; readonly values: Float64Array };   // date numbers (days since 1970-01-01 UTC)

type NumericTypedArray = Float32Array | Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array;
type LayoutCacheEntry = { readonly issues: readonly RenderDiagnostic[]; readonly key: unknown; readonly scene: Scene; readonly meta: readonly AxesMeta[]; readonly annot: readonly AxesAnnot[] };
const isNumericTypedArray = (v: unknown): v is NumericTypedArray =>
  v instanceof Float32Array || v instanceof Int8Array || v instanceof Uint8Array || v instanceof Uint8ClampedArray
  || v instanceof Int16Array || v instanceof Uint16Array || v instanceof Int32Array || v instanceof Uint32Array;

function parseSeries(v: unknown, what: string): Result<Series> {
  if (v instanceof Float64Array) return ok({ kind: 'numeric', values: v });              // zero-copy
  if (isNumericTypedArray(v)) return ok({ kind: 'numeric', values: Float64Array.from(v) });
  if (typeof v === 'number') return ok({ kind: 'numeric', values: Float64Array.of(v) });
  if (!Array.isArray(v)) return err(`${what} must be an array, got ${typeof v}`);
  const a: readonly unknown[] = v;
  if (a.every((x) => typeof x === 'string')) return a.length > 0 ? ok({ kind: 'strings', values: a.map(str) }) : ok({ kind: 'numeric', values: new Float64Array(0) });
  if (a.length > 0 && a.every((x) => x instanceof Date)) {                                // DateConverter
    const out = new Float64Array(a.length);
    for (let i = 0; i < a.length; i++) { const d = a[i]; out[i] = d instanceof Date && !Number.isNaN(d.getTime()) ? date2num(fromEpochMs(d.getTime())) : NaN; }
    return ok({ kind: 'datetime', values: out });
  }
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (typeof x === 'number') out[i] = x;
    else if (isNullish(x)) out[i] = NaN;                                                   // None -> nan
    else return err(`${what}[${i}]: expected a number, got ${JSON.stringify(x)}`);
  }
  return ok({ kind: 'numeric', values: out });
}


/** Joint scatter mask. Keep original indices for aligned marker arrays, without modifying input buffers. */
function scatterOffsets(xs: Float64Array, ys: Float64Array, sizes: Float64Array, colors: Float64Array): { x: Float64Array; y: Float64Array } {
  let x = xs, y = ys;
  for (let i = 0; i < xs.length; i++) {
    if (Number.isFinite(xs[i]) && Number.isFinite(ys[i]) && Number.isFinite(sizes[i % sizes.length])
        && (!colors.length || Number.isFinite(colors[i % colors.length]))) continue;
    if (x === xs) { x = xs.slice(); y = ys.slice(); }
    x[i] = NaN; y[i] = NaN;
    if (colors.length === xs.length) colors[i] = NaN;
  }
  return { x, y };
}

function parseImageGrid(Z: unknown): {
  readonly values: Float64Array; readonly rows: number; readonly cols: number; readonly channels: 1 | 3 | 4;
} {
  // Accept {"$uint8rgb": rows} from fixtures / replay
  if (isPlainObject(Z) && Object.prototype.hasOwnProperty.call(Z, '$uint8rgb')) {
    const rowsArr = Z['$uint8rgb'];
    if (!Array.isArray(rowsArr) || rowsArr.length === 0) throw new TypeError('imshow: $uint8rgb must be a non-empty array');
    return parseImageGrid(rowsArr.map((row: unknown) => {
      if (!Array.isArray(row)) throw new TypeError('imshow: bad $uint8rgb row');
      return row.map((pix: unknown) => {
        if (!Array.isArray(pix)) throw new TypeError('imshow: bad $uint8rgb pixel');
        return pix.map((c: unknown) => (typeof c === 'number' ? c / 255 : c));
      });
    }));
  }
  if (!Array.isArray(Z) || Z.length === 0) throw new TypeError('imshow: Z must be a non-empty 2-D array');
  const rows = Z.length;
  const row0 = Z[0];
  if (!Array.isArray(row0) || row0.length === 0) throw new TypeError('imshow: Z must be a 2-D array');
  const cell0 = row0[0];
  const isRgb = Array.isArray(cell0);
  if (!isRgb) {
    // scalar grid
    const cols = row0.length;
    const values = new Float64Array(rows * cols);
    for (let r = 0; r < rows; r++) {
      const row = Z[r];
      if (!Array.isArray(row) || row.length !== cols) throw new TypeError(`imshow: ragged rows`);
      for (let c = 0; c < cols; c++) {
        const v = row[c];
        if (typeof v !== 'number') throw new TypeError(`imshow: Z[${r}][${c}] must be a number`);
        values[r * cols + c] = v;
      }
    }
    return { values, rows, cols, channels: 1 };
  }
  const ch = cell0.length;
  if (ch !== 3 && ch !== 4) throw new TypeError('imshow: RGB(A) pixels must have 3 or 4 channels');
  const cols = row0.length;
  const values = new Float64Array(rows * cols * ch);
  let maxAbs = 0;
  for (let r = 0; r < rows; r++) {
    const row = Z[r];
    if (!Array.isArray(row) || row.length !== cols) throw new TypeError('imshow: ragged RGB rows');
    for (let c = 0; c < cols; c++) {
      const pix = row[c];
      if (!Array.isArray(pix) || pix.length !== ch) throw new TypeError(`imshow: Z[${r}][${c}] bad RGB pixel`);
      for (let k = 0; k < ch; k++) {
        const v = pix[k];
        if (typeof v !== 'number') throw new TypeError(`imshow: Z[${r}][${c}][${k}] must be a number`);
        values[(r * cols + c) * ch + k] = v;
        if (Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
      }
    }
  }
  // uint8 0..255 → float 0..1 (matplotlib)
  if (maxAbs > 1) {
    for (let i = 0; i < values.length; i++) values[i] = values[i] / 255;
  }
  return { values, rows, cols, channels: ch as 3 | 4 };
}

/** Broadcast a scalar or array kwarg to n values. */
function broadcast(v: unknown, n: number, what: string): Result<Float64Array> {
  const s = parseSeries(v, what);
  if (!s.ok) return s;
  if (s.value.kind === 'strings') return err(`${what} must be numeric`);
  const vals = s.value.values;
  if (vals.length === n) return ok(vals);
  if (vals.length === 1) return ok(new Float64Array(n).fill(vals[0]));
  return err(`${what} has ${vals.length} values, expected 1 or ${n}`);
}

const pt = (v: unknown, what: string): readonly [number, number] => {
  if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') return [v[0], v[1]];
  throw new TypeError(`axline: ${what} must be [x, y] numbers`);
};
const pick = (a: Float64Array, m: Uint8Array): Float64Array => a.filter((_, i) => m[i] === 1);
const and = (a: Uint8Array, b: Uint8Array): Uint8Array => a.map((v, i) => (v === 1 && b[i] === 1 ? 1 : 0));
const edgeOf = (p: Paint, lw: number): BarEdge => (p.kind === 'solid' && p.color.alpha > 0 && lw > 0 ? { kind: 'on', color: p.color, widthPt: lw } : { kind: 'none' });
/** Legend.set_bbox_to_anchor: (x, y) or (x, y, width, height) in axes fractions. Any other shape is a TypeError, as
 *  Bbox.from_bounds(*bbox) raises for the wrong number of values. */
function bboxToAnchor(v: unknown): readonly [number, number, number, number] {
  if (!Array.isArray(v) || (v.length !== 2 && v.length !== 4) || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) {
    throw new TypeError(`legend(): bbox_to_anchor must be [x, y] or [x, y, width, height] of finite numbers, got ${JSON.stringify(v)}`);
  }
  const n: readonly number[] = v.map(Number);
  return n.length === 2 ? [n[0], n[1], 0, 0] : [n[0], n[1], n[2], n[3]];
}
/** fill_between's where: one truth value per t (np.asarray(where, dtype=bool): numbers are true unless 0); another size is matplotlib's ValueError. */
function parseWhere(v: unknown, n: number, fn: string, tDir: 'x' | 'y'): readonly boolean[] {
  if (!Array.isArray(v) || !v.every((b) => typeof b === 'boolean' || (typeof b === 'number' && !Number.isNaN(b)))) {
    throw new TypeError(`${fn}(): where must be an array of booleans, got ${describeArg(v)}`);
  }
  if (v.length !== n) throw new Error(`where size (${v.length}) does not match '${tDir}' size (${n})`);
  return v.map((b) => b === true || (typeof b === 'number' && b !== 0));
}
const isGiven = (o: Option<unknown>): boolean => o.kind === 'some';
/** An Axis' view limits once settled (an autoscaled axis with nothing to scale reads [0, 1]). */
const viewOf = (ax: Axis): readonly [number, number] => (ax.limits.kind === 'auto' ? [0, 1] : [ax.limits.lo, ax.limits.hi]);
/** A new value when given, else the old one (a property set on a Text stays until set again). */
const keepSet = <T>(n: Option<T>, o: Option<T>): Option<T> => (n.kind === 'some' ? n : o);
const NO_LABEL_STYLE: AxisLabelStyle = { sizePt: none, color: none, weight: none, padPt: none, loc: 'center' };
/** A one-argument setter (Spine.set_visible, Text.set_color, …) that rejects a second argument instead of dropping it. */
const oneArg = <T>(name: string, f: (v: T) => void) => (v: T, ...more: readonly unknown[]): void => { arity(name, 1 + more.length, 1, false); f(v); };
/** A point (x, y), as matplotlib's xy tuples. */
export type XY = readonly [number, number];
const DATA_COORDS: LineCoords = { x: 'data', y: 'data' };
const NO_DECIMATE: Decimate = { kind: 'off' };
/** plot's `decimate`: false (default), true (one column per device pixel) or columns per pixel (> 0). */
const parseDecimate = (v: unknown): Result<Decimate> =>
  v === false ? ok(NO_DECIMATE) : v === true ? ok({ kind: 'minmax', perPx: 1 })
    : typeof v === 'number' && Number.isFinite(v) && v > 0 ? ok({ kind: 'minmax', perPx: v })
      : err(`decimate must be false, true or a number of columns per pixel > 0, got ${JSON.stringify(v)}`);
const NO_FMT: Fmt = { color: none, shape: { kind: 'default' } };
const alphaOf = (v: unknown): Result<Option<number>> => (typeof v === 'number' && v >= 0 && v <= 1 ? ok(some(v)) : err('alpha must be in [0, 1]'));
/** set_alpha: replaces the colour's alpha */
const withAlphaOpt = (p: Paint, a: Option<number>): Paint => (p.kind === 'solid' && a.kind === 'some' ? { kind: 'solid', color: { hex: p.color.hex, alpha: a.value } } : p);
/** Python's repr() of a JSON-like value, for error messages that quote the argument as matplotlib does. */
const pyRepr = (v: unknown): string => {
  if (typeof v === 'string') return `'${v}'`;
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (isNullish(v)) return 'None';
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(', ')}]`;
  return typeof v === 'number' ? String(v) : JSON.stringify(v);
};
/** Python `str(float)` / `str(np.float64)`: wholes get '.0'; NaN/±inf as 'nan'/'inf'/'-inf'. */
const pyFloatStr = (v: number): string => {
  if (Number.isNaN(v)) return 'nan';
  if (v === Infinity) return 'inf';
  if (v === -Infinity) return '-inf';
  if (Object.is(v, -0)) return '-0.0';
  if (Number.isInteger(v)) return `${v}.0`;
  return String(v);
};
/**
 * Default boxplot tick label for a position. Matplotlib uses str() on numpy-array elements:
 * all-int → '1','2'; any float → every value as str(float) ('2.0' for wholes).
 * JS cannot distinguish [1.0,2.0] from [1,2], so all-integral float positions render like Python ints.
 */
const boxplotPositionLabel = (positions: ArrayLike<number>, i: number): string => {
  let allIntegral = true;
  for (let j = 0; j < positions.length; j++) {
    if (!Number.isInteger(positions[j])) { allIntegral = false; break; }
  }
  const v = positions[i];
  return allIntegral ? String(v) : pyFloatStr(v);
};
const unwrapErr = <T>(r: Result<T>): string => (r.ok ? '' : r.error);
const mapResult = <T, U>(r: Result<T>, f: (t: T) => U): Result<U> => (r.ok ? ok(f(r.value)) : r);
const parseDrawStyle = (v: unknown): Result<DrawStyle> => {
  if (v === 'default' || v === 'steps-pre' || v === 'steps-mid' || v === 'steps-post') return ok(v);
  if (v === 'steps') return ok('steps-pre');
  return err(`${pyRepr(v)} is not a valid value for drawstyle. Supported values are 'default', 'steps-mid', 'steps-pre', 'steps-post', 'steps'`);
};
/** _api.check_in_list */
const oneOf = <T extends string>(name: string, values: readonly T[]) => (v: unknown): Result<T> => {
  for (const x of values) if (x === v) return ok(x);
  return err(`${pyRepr(v)} is not a valid value for ${name}. Supported values are ${values.map((x) => `'${x}'`).join(', ')}`);
};
/** numpy's dtype class for a hist input: a list of Python ints, or an integer typed array, is integer data. */
const isIntegerData = (v: unknown): boolean => {
  if (v instanceof Int8Array || v instanceof Uint8Array || v instanceof Uint8ClampedArray || v instanceof Int16Array
    || v instanceof Uint16Array || v instanceof Int32Array || v instanceof Uint32Array) return true;
  if (typeof v === 'number') return Number.isInteger(v);
  return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number' && Number.isInteger(x));
};

/** The Line2D properties a line-making call read, before they become a LineArtist. */
type LineProps = {
  readonly stroke: LineStroke; readonly markers: LineMarkers;
  /** the line colour before alpha (errorbar's base colour) */
  readonly color: Paint; readonly alpha: Option<number>;
  /** linewidth / markeredgewidth exactly as passed (errorbar forwards them to its bars and caps) */
  readonly lw: Option<number>; readonly mew: Option<number>;
  readonly drawstyle: DrawStyle; readonly zorder: number; readonly label: Label; readonly clip: boolean;
};

/** An error spec resolved against n points: the lower and upper error of each. */
type ErrPair = { readonly lo: Float64Array; readonly hi: Float64Array };
type ErrDir = {
  readonly dep: 'x' | 'y'; readonly err: Option<ErrPair>; readonly lo: Uint8Array; readonly up: Uint8Array;
  readonly marker: MarkerName; readonly lomarker: MarkerName; readonly himarker: MarkerName;
};
const shapeStr = (v: unknown): string => {
  if (!Array.isArray(v) && !ArrayBuffer.isView(v)) return '()';
  const a: readonly unknown[] = Array.isArray(v) ? v : Array.from(v instanceof Float64Array || isNumericTypedArray(v) ? v : []);
  if (a.length > 0 && a.every((r) => Array.isArray(r) || ArrayBuffer.isView(r))) {
    const inner = new Set(a.map((r) => (Array.isArray(r) ? r.length : r instanceof Float64Array || isNumericTypedArray(r) ? r.length : 0)));
    return inner.size === 1 ? `(${a.length}, ${[...inner][0]})` : `(${a.length},)`;
  }
  return `(${a.length},)`;
};
/** errorbar's np.broadcast_to(err, (2, n)), then the negative-value check. */
function parseErr(v: unknown, n: number, dep: 'x' | 'y'): Result<Option<ErrPair>> {
  const bad = err<Option<ErrPair>>(`'${dep}err' (shape: ${shapeStr(v)}) must be a scalar or a 1D or (2, n) array-like whose shape matches '${dep}' (shape: (${n},))`);
  const row = (r: unknown): Option<Float64Array> => {
    const s = parseSeries(r, `${dep}err`);
    if (!s.ok || s.value.kind === 'strings') return none;
    const vals = s.value.values;
    return vals.length === n ? some(vals) : vals.length === 1 ? some(new Float64Array(n).fill(vals[0])) : none;
  };
  const rows = Array.isArray(v) && v.length === 2 && v.every((r) => Array.isArray(r) || ArrayBuffer.isView(r)) ? v : [v];
  if (rows.length === 1 && Array.isArray(v) && v.some((r) => Array.isArray(r) || ArrayBuffer.isView(r))) return bad;
  const parsed = rows.map(row);
  const lo = parsed[0], hi = parsed[parsed.length - 1];
  if (lo.kind === 'none' || hi.kind === 'none') return bad;
  for (const a of [lo.value, hi.value]) for (const x of a) if (x < -x) return err(`'${dep}err' must not contain negative values`);
  return ok(some({ lo: lo.value, hi: hi.value }));
}
/** lolims= / uplims=: a bool or one bool per point (np.broadcast_to(…, n).astype(bool)). */
function boolMask(v: unknown, n: number, name: string): Result<Uint8Array> {
  if (typeof v === 'boolean') return ok(new Uint8Array(n).fill(v ? 1 : 0));
  if (Array.isArray(v) && (v.length === n || v.length === 1) && v.every((b) => typeof b === 'boolean')) return ok(Uint8Array.from({ length: n }, (_, i) => (v[v.length === 1 ? 0 : i] === true ? 1 : 0)));
  return err(`${name} must be a bool or ${n} bools`);
}
/**
 * Axes._errorevery_to_mask: every n-th point (a number), a (start, step) pair ({ start, step }, Python's tuple),
 * an index list (Python's list: numpy fancy indexing, negatives from the end), or a boolean mask.
 */
function everyMask(v: unknown, n: number): Result<Uint8Array> {
  const slice = (start: number, step: number): Result<Uint8Array> => {
    if (!Number.isInteger(start) || !Number.isInteger(step)) return err(`errorevery=(${start}, ${step}) is a not a tuple of two integers`);
    if (step === 0) return err('slice step cannot be zero');
    if (step < 0) return err('errorevery: a negative step is not supported');
    const m = new Uint8Array(n);
    for (let i = start < 0 ? Math.max(0, n + start) : start; i < n; i += step) m[i] = 1;
    return ok(m);
  };
  if (typeof v === 'number' && Number.isInteger(v)) return slice(0, v);
  if (isPlainObject(v)) {
    const start = prop(v, 'start'), step = prop(v, 'step');
    if (start.kind === 'some' && step.kind === 'some' && typeof start.value === 'number' && typeof step.value === 'number' && Object.keys(v).length === 2) return slice(start.value, step.value);
    return err('errorevery: { start, step } must be two integers');
  }
  if (Array.isArray(v) && v.length === n && v.every((b) => typeof b === 'boolean')) return ok(Uint8Array.from(v, (b) => (b === true ? 1 : 0)));
  if (Array.isArray(v) && v.every((i) => typeof i === 'number' && Number.isInteger(i))) {
    const m = new Uint8Array(n);
    for (const i of v) {
      const j = Number(i) < 0 ? n + Number(i) : Number(i);
      if (j < 0 || j >= n) return err(`errorevery=${pyRepr(v)} is iterable but not a valid NumPy fancy index to match 'xerr'/'yerr'`);
      m[j] = 1;
    }
    return ok(m);
  }
  return err(`errorevery=${pyRepr(v)} is not a recognized value`);
}

/** What hist() returns per dataset: the BarContainer of a bar histogram, or the Polygon of a step one. */
export type HistPatches = { readonly kind: 'bars'; readonly bars: BarArtist } | { readonly kind: 'polygons'; readonly polygons: readonly PolygonArtist[] };
/** hist(x) of one dataset: [n, bins, patches] */
export type HistResult = readonly [Float64Array, Float64Array, HistPatches];
/** hist([x0, x1, …]): one n row and one patches entry per dataset, sharing the bin edges */
export type HistResultMulti = readonly [readonly Float64Array[], Float64Array, readonly HistPatches[]];
export type HistType = 'bar' | 'barstacked' | 'step' | 'stepfilled';
/** Axes.boxplot return: artists per component, as matplotlib's dict. Boxes are LineArtist or PolygonArtist. */
export type BoxplotBox = LineArtist | PolygonArtist;
export type BoxplotResult = {
  readonly boxes: readonly BoxplotBox[];
  readonly medians: readonly LineArtist[];
  readonly whiskers: readonly LineArtist[];
  readonly caps: readonly LineArtist[];
  readonly fliers: readonly LineArtist[];
  readonly means: readonly LineArtist[];
};

/** Axes.pie's PieContainer: the wedges, the label texts (none when labeldistance is null), the autopct texts (none
 *  without autopct), the values as given and the fractions the wedges span. */
export type PieResult = {
  readonly wedges: readonly WedgeArtist[]; readonly texts: readonly TextArtist[]; readonly autotexts: readonly TextArtist[];
  readonly values: Float64Array; readonly fracs: Float64Array;
  /** numpy's dtype of np.asarray(x): a plain array of whole numbers (or an integer typed array) is 'int', so pie_label's {absval}
   * (and {frac} when normalize=false) formats as int64; a Float64Array is always 'float'. */
  readonly dtype: 'int' | 'float'; readonly normalize: boolean;
};
/** pie_label's Text.set(**textprops): the keys mpl supports, each absent unless given. */
type PieTextProps = { readonly size: Option<number>; readonly color: Option<Rgb>; readonly weight: Option<number> };

/** ErrorbarContainer: (data_line, caplines, barlinecols) plus the legend artist. data_line is none for fmt='none'. */
export type ErrorbarContainer = {
  readonly artist: ErrorbarArtist; readonly data_line: Option<LineArtist>; readonly caplines: readonly LineArtist[];
  readonly barlinecols: readonly SegmentsArtist[]; readonly has_xerr: boolean; readonly has_yerr: boolean;
};

type Units = { readonly kind: 'numeric' } | { readonly kind: 'category'; readonly names: readonly string[] } | { readonly kind: 'datetime' };

const propsDict = (name: string) => (v: unknown): Result<Kwargs> => {
  if (!isPlainObject(v)) return err(`${name} must be a dict of artist properties`);
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) out[k] = val;
  return ok(out);
};

type MergedLine = { readonly stroke: LineStroke; readonly face: Option<Paint> };
/** Merge boxplot.*props rc with a caller props dict. patchArtist maps color → edge and allows facecolor. */
function mergeLineProps(rc: { readonly color: Rgb; readonly linewidthPt: number; readonly style: LineStyle }, props: Kwargs, patchArtist: boolean, cycle: readonly Rgb[]): MergedLine {
  const kw = new KwReader(props, 'boxplot props');
  // For patchArtist, color is an alias of edgecolor (matplotlib pops color → edgecolor)
  let edge: Rgb = rc.color;
  if (patchArtist) {
    const c = kw.get(['color']);
    const ec = kw.get(['edgecolor', 'ec']);
    if (c.kind === 'some' && ec.kind === 'some') throw new TypeError('boxplot props got both color and edgecolor');
    const picked = ec.kind === 'some' ? ec : c;
    if (picked.kind === 'some') edge = unwrap(parseRgb(picked.value, cycle));
  } else {
    edge = kw.read(['color', 'c'], (v) => parseRgb(v, cycle), () => rc.color);
  }
  const lw = kw.read(['linewidth', 'lw'], num('linewidth'), () => rc.linewidthPt);
  const style = kw.read(['linestyle', 'ls'], (v) => {
    const r = parseLinestyle(v);
    if (!r.ok) return r;
    return r.value.kind === 'some' ? ok(r.value.value) : err('linestyle none is not supported for box/whisker/cap/median');
  }, () => rc.style);
  const face = patchArtist
    ? kw.read(['facecolor', 'fc'], (v) => mapResult(parsePaint(v, cycle), some), (): Option<Paint> => none)
    : none;
  // refuse marker-related keys on non-marker parts
  for (const k of ['marker', 'markersize', 'ms', 'markerfacecolor', 'mfc', 'markeredgecolor', 'mec', 'markeredgewidth', 'mew'] as const) {
    if (kw.get([k]).kind === 'some') throw new TypeError(`boxplot props does not support '${k}' on this artist`);
  }
  kw.done();
  const stroke: LineStroke = lw > 0 ? { kind: 'on', color: edge, widthPt: lw, style } : { kind: 'none' };
  return { stroke, face };
}

function mergeMeanProps(
  rc: Theme['boxplot']['mean'],
  props: Kwargs,
  meanline: boolean,
  cycle: readonly Rgb[],
): { readonly stroke: LineStroke; readonly markers: LineMarkers } {
  const kw = new KwReader(props, 'meanprops');
  const color = kw.read(['color', 'c'], (v) => parseRgb(v, cycle), () => rc.color);
  const lw = kw.read(['linewidth', 'lw'], num('linewidth'), () => rc.linewidthPt);
  const styleR = kw.get(['linestyle', 'ls']);
  const style: Option<LineStyle> = styleR.kind === 'some'
    ? unwrap(parseLinestyle(styleR.value))
    : (meanline ? some(rc.style) : none);
  // when meanline, default no marker unless explicitly set; when !meanline, default marker and no line
  const markerR = kw.get(['marker']);
  const marker: Option<MarkerName> = markerR.kind === 'some'
    ? unwrap(parseMarker(markerR.value))
    : (meanline ? none : some(rc.marker));
  const sizePt = kw.read(['markersize', 'ms'], num('markersize'), () => rc.markerSizePt);
  const face = kw.read(['markerfacecolor', 'mfc'], (v) => parsePaint(v, cycle), () => ({ kind: 'solid' as const, color: rc.markerFace }));
  const edge = kw.read(['markeredgecolor', 'mec'], (v) => parsePaint(v, cycle), () => ({ kind: 'solid' as const, color: rc.markerEdge }));
  const mew = kw.read(['markeredgewidth', 'mew'], num('markeredgewidth'), () => 1.0);
  kw.done();
  const stroke: LineStroke = style.kind === 'some' && lw > 0
    ? { kind: 'on', color, widthPt: lw, style: style.value } : { kind: 'none' };
  const markers: LineMarkers = marker.kind === 'some'
    ? { kind: 'on', shape: marker.value, sizePt, edgeWidthPt: mew, face, edge } : { kind: 'none' };
  return { stroke, markers };
}

function mergeFlierProps(
  rc: Theme['boxplot']['flier'],
  props: Kwargs,
  cycle: readonly Rgb[],
): { readonly stroke: LineStroke; readonly markers: LineMarkers } {
  const kw = new KwReader(props, 'flierprops');
  const color = kw.read(['color', 'c'], (v) => parseRgb(v, cycle), () => rc.color);
  const lw = kw.read(['linewidth', 'lw'], num('linewidth'), () => rc.linewidthPt);
  const style = kw.read(['linestyle', 'ls'], parseLinestyle, () => rc.style);
  const marker = kw.read(['marker'], parseMarker, () => some(rc.marker));
  const sizePt = kw.read(['markersize', 'ms'], num('markersize'), () => rc.markerSizePt);
  const face = kw.read(['markerfacecolor', 'mfc'], (v) => parsePaint(v, cycle), () => rc.markerFace);
  const edge = kw.read(['markeredgecolor', 'mec'], (v) => parsePaint(v, cycle), () => ({ kind: 'solid' as const, color: rc.markerEdge }));
  const mew = kw.read(['markeredgewidth', 'mew'], num('markeredgewidth'), () => rc.markerEdgeWidthPt);
  kw.done();
  const stroke: LineStroke = style.kind === 'some' && lw > 0
    ? { kind: 'on', color, widthPt: lw, style: style.value } : { kind: 'none' };
  const markers: LineMarkers = marker.kind === 'some'
    ? { kind: 'on', shape: marker.value, sizePt, edgeWidthPt: mew, face, edge } : { kind: 'none' };
  return { stroke, markers };
}


export class Axis {
  units: Units = { kind: 'numeric' };
  scale: Scale = { kind: 'linear' };
  /** matplotlib's viewLim (0, 1) with autoscale on and nothing pending, until data arrives */
  limits: Limits = { kind: 'view', lo: 0, hi: 1 };
  ticks: TickSpec = { kind: 'auto' };
  labels: LabelSpec = { kind: 'auto' };
  /** Major tick formatter; only meaningful for datetime axes (AutoDateFormatter by default). */
  formatter: MajorFormatter = { kind: 'auto' };
  /** Major date locator (AutoDateLocator by default); only a date axis uses it. */
  locator: DateLocatorSpec = { kind: 'auto' };
  /** StrCategoryConverter: strings map to 0..n-1 in first-seen order; the axis becomes categorical. */
  convert(s: Series): Float64Array {
    switch (s.kind) {
      case 'numeric': return s.values;
      case 'datetime': this.units = { kind: 'datetime' }; return s.values;
      case 'strings': {
        const names = this.units.kind === 'category' ? [...this.units.names] : [];
        const index = new Map(names.map((nm, i) => [nm, i]));
        const out = new Float64Array(s.values.length);
        s.values.forEach((nm, i) => {
          if (!index.has(nm)) { index.set(nm, names.length); names.push(nm); }
          out[i] = names.indexOf(nm);
        });
        this.units = { kind: 'category', names };
        return out;
      }
      default: return assertNever(s);
    }
  }
  /**
   * One Text/Annotation coordinate in data space: convert_xunits at draw time. Unlike plot, text and annotate never call
   * update_units, so a Date converts (date2num) without making this a date axis, and a string must be a category of an
   * axis that is already categorical (StrCategoryConverter, which appends a name it has not seen).
   */
  position(v: unknown, what: string): Result<number> {
    if (typeof v === 'number') return ok(v);
    if (isNullish(v)) return ok(NaN);
    if (v instanceof Date) return ok(Number.isNaN(v.getTime()) ? NaN : date2num(fromEpochMs(v.getTime())));
    if (typeof v === 'string') {
      return this.units.kind === 'category'
        ? ok(this.convert({ kind: 'strings', values: [v] })[0])
        : err(`${what}: ${JSON.stringify(v)} is not a number or Date, and the axis is not categorical`);
    }
    return err(`${what} must be a number, a Date, or a category name, got ${typeof v}`);
  }

  /**
   * Axis.set_major_formatter — DateFormatter / ConciseDateFormatter on a date axis.
   * Numeric/category axes only accept the default ScalarFormatter (pass { kind: 'auto' } or omit);
   * anything else throws. Unsupported formatter classes throw a typed TypeError.
   */
  set_major_formatter(fmt: unknown): this {
    arity('Axis.set_major_formatter', arguments.length, 1, false);
    if (isPlainObject(fmt) && Object.prototype.hasOwnProperty.call(fmt, 'kind') && Reflect.get(fmt, 'kind') === 'auto') {
      this.formatter = { kind: 'auto' }; return this;
    }
    if (fmt instanceof DateFormatter || fmt instanceof ConciseDateFormatter) {
      this.formatter = fmt; return this;
    }
    throw new TypeError(
      "set_major_formatter: unsupported formatter; supported: DateFormatter, ConciseDateFormatter, or { kind: 'auto' }",
    );
  }
  /**
   * Axis.set_major_locator — a date locator: AutoDateLocator, YearLocator, MonthLocator, DayLocator, HourLocator,
   * MinuteLocator or SecondLocator. It replaces set_xticks' fixed ticks, and the default AutoDateFormatter picks its
   * format from this locator's unit (Formatter._set_locator). It applies once the axis holds dates. Other locators throw.
   */
  set_major_locator(loc: unknown): this {
    arity('Axis.set_major_locator', arguments.length, 1, false);
    if (!isDateLocator(loc)) {
      throw new TypeError('set_major_locator: unsupported locator; supported: AutoDateLocator, YearLocator, MonthLocator, DayLocator, HourLocator, MinuteLocator, SecondLocator');
    }
    this.locator = loc.spec;
    this.ticks = { kind: 'auto' };
    return this;
  }

  setScale(v: unknown, base: number = 10): void {
    if (v === 'linear') this.scale = { kind: 'linear' };
    else if (v === 'log') this.scale = { kind: 'log', base };
    else throw new TypeError(`unsupported scale ${JSON.stringify(v)}; supported: 'linear', 'log'`);
    this.request();   // _set_axes_scale -> _request_autoscale_view
  }
  /** get_inverted: the view limits run high to low */
  inverted(): boolean { return (this.limits.kind === 'fixed' || this.limits.kind === 'view') && this.limits.lo > this.limits.hi; }
  /** _request_autoscale_view: a no-op once set_*lim turned autoscaling off */
  request(): void { if (this.limits.kind === 'view') this.limits = { kind: 'auto', inverted: this.limits.lo > this.limits.hi }; }
  /** Axis.set_inverted on a settled view interval: _set_lim(*sorted((a, b), reverse=inverted), auto=None), so an
   *  autoscaled axis stays autoscaled (and inverted) and set limits stay set. */
  setInverted(inverted: boolean): void {
    const l = this.limits;
    if (l.kind === 'auto') { this.limits = { kind: 'auto', inverted }; return; }
    const a = Math.min(l.lo, l.hi), b = Math.max(l.lo, l.hi);
    this.limits = { kind: l.kind, lo: inverted ? b : a, hi: inverted ? a : b };
  }
  setLimits(args: readonly unknown[], fn: string): void {
    const pair: readonly unknown[] = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
    if (pair.length !== 2) throw new TypeError(`${fn}() takes (lo, hi) or ([lo, hi])`);
    this.limits = { kind: 'fixed', lo: unwrap(num(`${fn} lo`)(pair[0])), hi: unwrap(num(`${fn} hi`)(pair[1])) };
  }
  spec(): AxisSpec {
    switch (this.units.kind) {
      case 'numeric': return { kind: 'numeric', scale: this.scale, limits: this.limits, ticks: this.ticks, labels: this.labels };
      case 'category': return { kind: 'category', names: this.units.names, limits: this.limits, ticks: this.ticks, labels: this.labels };
      case 'datetime': return { kind: 'datetime', limits: this.limits, ticks: this.ticks, labels: this.labels, formatter: formatterSpecOf(this.formatter), locator: this.locator };
      default: return assertNever(this.units);
    }
  }
}

/** Spine.set_position's argument: 'center' → ('axes', 0.5), 'zero' → ('data', 0), or [type, amount]. */
function parseSpinePosition(p: unknown): Result<SpinePosition> {
  if (p === 'center') return ok({ kind: 'axes', at: 0.5 });
  if (p === 'zero') return ok({ kind: 'data', at: 0 });
  if (!Array.isArray(p) || p.length !== 2) return err(`spine position must be 'center', 'zero' or [type, amount], got ${JSON.stringify(p)}`);
  const [t, v] = p;
  if (typeof v !== 'number' || !Number.isFinite(v)) return err(`spine position amount must be a finite number, got ${JSON.stringify(v)}`);
  switch (t) {
    case 'outward': return ok({ kind: 'outward', pts: v });
    case 'axes': return ok({ kind: 'axes', at: v });
    case 'data': return ok({ kind: 'data', at: v });
    default: return err(`spine position type must be 'outward', 'axes' or 'data', got ${JSON.stringify(t)}`);
  }
}

function shapeDefaults(shape: FmtShape, theme: Theme): { readonly line: Option<LineStyle>; readonly marker: Option<MarkerName> } {
  switch (shape.kind) {
    case 'default': return { line: theme.lines.style, marker: theme.lines.marker };
    case 'line': return { line: some(shape.line), marker: none };
    case 'marker': return { line: none, marker: some(shape.marker) };
    case 'both': return { line: some(shape.line), marker: some(shape.marker) };
    default: return assertNever(shape);
  }
}

// ---------------------------------------------------------------- Axes
/** An Axes' place in the figure (see Axes.placement). */
export type AxesPlacement =
  | { readonly kind: 'cell'; readonly cell: SubplotSpec }
  | { readonly kind: 'moved'; readonly cell: SubplotSpec; readonly pos: Position }
  | { readonly kind: 'free'; readonly pos: Position };
const subplotSpecOf = (p: AxesPlacement): Option<SubplotSpec> => (p.kind === 'free' ? none : some(p.cell));

export class Axes {
  readonly fig: Figure;
  readonly role: AxesRole;
  readonly theme: Theme;
  /** Where this Axes sits: a SubplotSpec (following the figure's subplot parameters), a SubplotSpec Axes that
   *  make_axes moved (_set_position: fixed until subplots_adjust re-places it), or a free rect (fig.add_axes). */
  placement: AxesPlacement;
  readonly artists: Artist[] = [];
  readonly xaxis: Axis;
  readonly yaxis: Axis;
  /** _label_outer_xaxis / _label_outer_yaxis: tick labels (major and minor) and offset text hidden */
  private hiddenLabels = { x: false, y: false };
  /** set_title's three slots (left, center, right) and their shared pad */
  private titles: AxesTitles;
  xlabel = ''; ylabel = '';
  private grid_: AxesGrid;
  legendSpec: LegendSpec = { kind: 'off' };
  private spineOv: {
    left: { visible: boolean; color: Option<Rgb>; widthPt: Option<number>; position: Option<SpinePosition> };
    right: { visible: boolean; color: Option<Rgb>; widthPt: Option<number>; position: Option<SpinePosition> };
    top: { visible: boolean; color: Option<Rgb>; widthPt: Option<number>; position: Option<SpinePosition> };
    bottom: { visible: boolean; color: Option<Rgb>; widthPt: Option<number>; position: Option<SpinePosition> };
  } = {
    left: { visible: true, color: none, widthPt: none, position: none },
    right: { visible: true, color: none, widthPt: none, position: none },
    top: { visible: true, color: none, widthPt: none, position: none },
    bottom: { visible: true, color: none, widthPt: none, position: none },
  };
  private tickXOv: Theme['xtick'];
  private tickYOv: Theme['ytick'];
  // matplotlib keeps separate cyclers for lines (_get_lines) and filled patches (_get_patches_for_fill)
  private lineCycle = 0;
  private patchCycle = 0;
  /** set_aspect: 'auto' | 'equal' | number (adjustable='box'). */
  private aspect: Aspect = { kind: 'auto' };
  /** set_box_aspect: physical H/W of the Axes box; none when unset. */
  private boxAspect: Option<number> = none;
  /** Axes.set_anchor: (x, y) in [0,1] within the original position when box/data aspect shrinks it. */
  private anchorXY: readonly [number, number] = [0.5, 0.5];
  /** axison: set_axis_off() / axis('off') turn the Axis, patch and spines off. */
  private axisOn = true;
  /** set_frame_on: the axes patch and spines draw (pie with frame=False turns it off). */
  private frameOn = true;
  /** Colorbar axes: hide the short-axis ticks and use a custom outline later. */
  /** True when this Axes is a colorbar cax. */
  colorbarMode = false;
  /** Triangular colorbar extends (axes-fraction lengths); none when extend='neither'. */
  colorbarExtend: Option<{ readonly lower: number; readonly upper: number }> = none;

  constructor(fig: Figure, role: AxesRole, placement: AxesPlacement, xaxis: Axis, yaxis: Axis) {
    this.fig = fig; this.role = role; this.theme = fig.theme; this.placement = placement; this.yaxis = yaxis;
    const blank: AxesTitle = { text: '', sizePt: this.theme.axes.titleSizePt, weight: this.theme.font.titleWeight, color: this.theme.axes.titleColor.color, y: 1 };
    this.titles = { left: blank, center: blank, right: blank, padPt: this.theme.axes.titlePadPt };
    this.xaxis = xaxis; this.grid_ = initialGrid(fig.theme);
    this.tickXOv = { ...this.theme.xtick }; this.tickYOv = { ...this.theme.ytick };
    // rc axes.spines.* only sets each spine's initial visibility (Spine.set_visible(False) at creation); set_visible wins
    for (const side of ['left', 'right', 'top', 'bottom'] as const) this.spineOv[side].visible = this.theme.axes.spines[side];
  }
  /** A second Axes sharing this one's x axis, with its y axis on the right. */
  twinx(): Axes {
    arity('twinx', arguments.length, 0, false);
    const host = this.fig.axes.indexOf(this);
    // _make_twin_axes: add_subplot(the host's SubplotSpec) when it has one, else add_axes(its position)
    const ss = subplotSpecOf(this.placement);
    const twin = new Axes(this.fig, { kind: 'twinx', host }, ss.kind === 'some' ? { kind: 'cell', cell: ss.value } : { kind: 'free', pos: this.position }, this.xaxis, new Axis());
    this.fig.axes.push(twin);
    return twin;
  }
  /** The Axes box [left, bottom, right, top] in figure fractions: get_position(original=True). */
  get position(): Position {
    const p = this.placement;
    switch (p.kind) {
      case 'cell': return cellPosition(p.cell, this.fig.subplotpars);
      case 'moved': case 'free': return p.pos;
      default: return assertNever(p);
    }
  }
  /** get_subplotspec(): none for a free Axes. */
  get subplotspec(): Option<SubplotSpec> { return subplotSpecOf(this.placement); }
  /**
   * Axes._label_outer_xaxis / _label_outer_yaxis for a shared grid (subplots(sharex='col'|'all', …)): an
   * Axes off the bottom row loses its x tick labels and offset text, one off the left column its y ones.
   * Tick labels stay on the outer edge only; ticks are kept.
   */
  labelOuter(axis: 'x' | 'y'): void {
    arity('labelOuter', arguments.length, 1, false);
    const ss = this.subplotspec;
    if (ss.kind === 'none') return;
    const { rows, cols, grid } = ss.value;
    if (axis === 'x' && rows[1] !== grid.nrows) { this.xlabel = ''; this.hiddenLabels = { ...this.hiddenLabels, x: true }; }
    if (axis === 'y' && cols[0] !== 0) { this.ylabel = ''; this.hiddenLabels = { ...this.hiddenLabels, y: true }; }
  }
  /** set_xscale('linear' | 'log', { base, nonpositive }) — LogScale(base=10, nonpositive='clip'); subs and nonpositive='mask' throw. */
  set_xscale(s: unknown, kwargs: Kwargs = {}): this { arity('set_xscale', arguments.length, 1, true); this.xaxis.setScale(s, this.scaleKw(s, kwargs, 'set_xscale')); return this; }
  /** set_yscale('linear' | 'log', { base, nonpositive }) — as set_xscale. */
  set_yscale(s: unknown, kwargs: Kwargs = {}): this { arity('set_yscale', arguments.length, 1, true); this.yaxis.setScale(s, this.scaleKw(s, kwargs, 'set_yscale')); return this; }
  /** The scale's own keywords: LinearScale takes none; LogScale base (> 0, ≠ 1) and nonpositive ('clip', mpl's only mode). */
  private scaleKw(s: unknown, kwargs: Kwargs, fn: string): number {
    const kw = new KwReader(kwargs, fn);
    if (s !== 'log') { kw.done(); return 10; }
    const base = kw.read(['base'], (v): Result<number> => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v !== 1 ? ok(v) : err('The log base cannot be <= 0 or == 1')), () => 10);
    kw.read(['nonpositive'], (v): Result<'clip'> => (v === 'clip' ? ok(v) : v === 'mask' ? err("nonpositive='mask' is not supported in mpl yet") : err(`nonpositive must be 'clip' or 'mask', got ${JSON.stringify(v)}`)), () => 'clip' as const);
    kw.done();
    return base;
  }
  /**
   * set_aspect('auto' | 'equal' | number) — data aspect ratio with adjustable='box' (matplotlib default
   * for set_aspect). The Axes box is shrunk and centred to match; 'equal' is ratio 1.
   */
  set_aspect(aspect: unknown): this {
    arity('set_aspect', arguments.length, 1, false);
    if (aspect === 'auto') { this.aspect = { kind: 'auto' }; return this; }
    if (aspect === 'equal') { this.aspect = { kind: 'equal' }; return this; }
    if (typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0) { this.aspect = { kind: 'ratio', value: aspect }; return this; }
    throw new Error(`set_aspect: aspect must be 'auto', 'equal', or a positive number, got ${JSON.stringify(aspect)}`);
  }
  /** set_box_aspect(aspect | null) — physical height/width of the Axes box (colorbar uses 20). */
  set_box_aspect(aspect: unknown): this {
    arity('set_box_aspect', arguments.length, 1, false);
    if (typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0) { this.boxAspect = some(aspect); return this; }
    throw new Error(`set_box_aspect: aspect must be a positive number, got ${JSON.stringify(aspect)}`);
  }
  /** set_anchor(anchor) — 'C' or [x, y] in [0, 1]; where a shrunk box sits in the original position. */
  set_anchor(anchor: unknown): this {
    arity('set_anchor', arguments.length, 1, false);
    if (anchor === 'C' || anchor === 'center') { this.anchorXY = [0.5, 0.5]; return this; }
    if (Array.isArray(anchor) && anchor.length === 2 && typeof anchor[0] === 'number' && typeof anchor[1] === 'number') {
      this.anchorXY = [Number(anchor[0]), Number(anchor[1])]; return this;
    }
    throw new Error(`set_anchor: expected 'C' or [x, y], got ${JSON.stringify(anchor)}`);
  }
  /** Replace this Axes' SubplotSpec and take its position (colorbar make_axes_gridspec). */
  set_subplotspec(ss: SubplotSpec): void { arity('set_subplotspec', arguments.length, 1, false); this.placement = { kind: 'cell', cell: ss }; }
  private next(which: 'line' | 'patch'): Rgb {
    const c = this.theme.axes.cycle;
    return which === 'line' ? c[this.lineCycle++ % c.length] : c[this.patchCycle++ % c.length];
  }
  private paint = (v: unknown): Result<Paint> => parsePaint(v, this.theme.axes.cycle);

  /**
   * plot(y) | plot(x, y) | plot(x, y, fmt), with an optional trailing kwargs object ({ drawstyle | ds, … }).
   * `decimate` is mpl's own, not matplotlib's (default false): true, or N columns per device pixel, keeps the first
   * and last sample of each column, its lowest and highest with their neighbours, and both ends of every step over
   * 2 px, before path cleanup, for dense time series. Antialiased edges then differ slightly from matplotlib; markers
   * and legend placement still use every sample.
   */
  plot(...args: readonly unknown[]): LineArtist { return this.plotArgs('plot', args); }

  /** step(x, y, [fmt], { where: 'pre' | 'post' | 'mid', … }) — plot() with drawstyle 'steps-<where>'. */
  step(...args: readonly unknown[]): LineArtist {
    const rest = [...args];
    const kwRaw = rest.length > 0 && isPlainObject(rest[rest.length - 1]) ? rest.pop() : {};
    const kwObj: Kwargs = isPlainObject(kwRaw) ? kwRaw : {};
    const whereV = prop(kwObj, 'where');
    const where = whereV.kind === 'some' && !isNullish(whereV.value) ? whereV.value : 'pre';
    if (where !== 'pre' && where !== 'post' && where !== 'mid') throw new RangeError(unwrapErr(oneOf('where', ['pre', 'post', 'mid'])(where)));
    const dataArgs = rest.filter((v) => typeof v !== 'string');
    if (dataArgs.length !== 2) throw new TypeError(`step() takes x and y, then an optional fmt; got ${dataArgs.length} data arguments`);
    const others = Object.fromEntries(Object.entries(kwObj).filter(([k]) => k !== 'where'));
    return this.plotArgs('step', [...rest, { ...others, drawstyle: `steps-${where}` }]);
  }

  private plotArgs(fn: string, args: readonly unknown[]): LineArtist {
    const rest = [...args];
    const kwRaw = rest.length > 0 && isPlainObject(rest[rest.length - 1]) ? rest.pop() : {};
    const kw = new KwReader(isPlainObject(kwRaw) ? kwRaw : {}, fn);
    const fmtRaw = rest.length > 0 && typeof rest[rest.length - 1] === 'string' ? rest.pop() : '';
    const fmt = unwrap(parseFmt(str(fmtRaw)));
    if (rest.length !== 1 && rest.length !== 2) throw new TypeError(`${fn}() takes y, or x and y, then an optional fmt; got ${rest.length} data arguments`);
    const ys = unwrap(parseSeries(rest[rest.length - 1], 'y'));
    const xs: Series = rest.length === 2 ? unwrap(parseSeries(rest[0], 'x')) : { kind: 'numeric', values: Float64Array.from({ length: ys.values.length }, (_, i) => i) };
    if (xs.values.length !== ys.values.length) throw new RangeError(`x and y must have the same length, got ${xs.values.length} and ${ys.values.length}`);
    const p = this.lineProps(kw, fmt, () => ({ kind: 'solid', color: this.next('line') }));
    const decimate = kw.read(['decimate'], parseDecimate, () => NO_DECIMATE);
    kw.done();
    const line: LineArtist = { kind: 'line', x: this.xaxis.convert(xs), y: this.yaxis.convert(ys), stroke: p.stroke, markers: p.markers, label: p.label,
                               clip: p.clip, drawstyle: p.drawstyle, coords: DATA_COORDS, decimate, zorder: p.zorder, cap: none };
    this.artists.push(line);
    this.xaxis.request(); this.yaxis.request();
    return line;
  }

  /**
   * The Line2D properties: the fmt string first, then kwargs, which win. `color` gives the colour when
   * neither names one (the line prop cycle for plot(), lines.color for axhline/axline).
   */
  private lineProps(kw: KwReader, fmt: Fmt, color: () => Paint): LineProps {
    const T = this.theme.lines;
    const color0: Paint = kw.read(['color', 'c'], this.paint, () => (fmt.color.kind === 'some' ? unwrap(this.paint(fmt.color.value)) : color()));
    // Line2D.set_alpha replaces the alpha of the line colour and of the marker face and edge
    const alpha = kw.read(['alpha'], alphaOf, (): Option<number> => none);
    const color1 = withAlphaOpt(color0, alpha);
    const dflt = shapeDefaults(fmt.shape, this.theme);
    const style = kw.read(['linestyle', 'ls'], parseLinestyle, () => dflt.line);
    const marker = kw.read(['marker'], parseMarker, () => dflt.marker);
    const lwGiven = kw.read(['linewidth', 'lw'], (v) => (typeof v === 'number' ? ok(some(v)) : err('linewidth must be a number')), (): Option<number> => none);
    const widthPt = lwGiven.kind === 'some' ? lwGiven.value : T.widthPt;
    const sizePt = kw.read(['markersize', 'ms'], num('markersize'), () => T.markerSizePt);
    const mewGiven = kw.read(['markeredgewidth', 'mew'], (v) => (typeof v === 'number' ? ok(some(v)) : err('markeredgewidth must be a number')), (): Option<number> => none);
    const edgeWidthPt = mewGiven.kind === 'some' ? mewGiven.value : T.markerEdgeWidthPt;
    const face = withAlphaOpt(kw.read(['markerfacecolor', 'mfc'], this.paint, () => (T.markerFace.kind === 'some' ? T.markerFace.value : color0)), alpha);
    const edge = withAlphaOpt(kw.read(['markeredgecolor', 'mec'], this.paint, () => (T.markerEdge.kind === 'some' ? T.markerEdge.value : color0)), alpha);
    const drawstyle = kw.read(['drawstyle', 'ds'], parseDrawStyle, (): DrawStyle => 'default');
    const zorder = kw.read(['zorder'], num('zorder'), () => 2);
    const lbl = kw.read(['label'], label, (): Label => ({ kind: 'none' }));
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    const stroke: LineStroke = style.kind === 'some' && color1.kind === 'solid' && widthPt > 0
      ? { kind: 'on', color: color1.color, widthPt, style: style.value } : { kind: 'none' };
    const markers: LineMarkers = marker.kind === 'some' ? { kind: 'on', shape: marker.value, sizePt, edgeWidthPt, face, edge } : { kind: 'none' };
    return { stroke, markers, color: color0, alpha, lw: lwGiven, mew: mewGiven, drawstyle, zorder, label: lbl, clip };
  }

  /** get_ybound / get_xbound: unstale the view limits, as matplotlib does when asked for them. */
  private settle(): void {
    const which: readonly ('x' | 'y')[] = ['x', 'y'];
    for (const w of which) {
      const axis = w === 'x' ? this.xaxis : this.yaxis;
      if (axis.limits.kind !== 'auto') continue;
      const group = this.fig.axes.filter((a) => (w === 'x' ? a.xaxis : a.yaxis) === axis);
      const ext = unionExtent(group.map((a) => dataExtents(a.artists)[w]));
      const spec = axis.spec();
      const [lo, hi] = viewLimits(spec, scaleOf(spec), ext, w === 'x' ? this.theme.axes.xmargin : this.theme.axes.ymargin);
      axis.limits = { kind: 'view', lo, hi };
    }
  }

  /** axhline(y = 0, { xmin = 0, xmax = 1, …Line2D }) — xmin/xmax are axes fractions. Autoscales y only when y is outside the current bounds. */
  axhline(...args: readonly unknown[]): LineArtist {
    const kw = this.refLineKw('axhline', bindPositional('axhline', ['y', 'xmin', 'xmax'], args));
    const y = kw.read(['y'], (v): Result<unknown> => ok(v), (): unknown => 0);
    return this.refLine(kw, 'axhline', y, kw.read(['xmin'], num('xmin'), () => 0), kw.read(['xmax'], num('xmax'), () => 1));
  }
  /** axvline(x = 0, { ymin = 0, ymax = 1, …Line2D }) — ymin/ymax are axes fractions. Autoscales x only when x is outside the current bounds. */
  axvline(...args: readonly unknown[]): LineArtist {
    const kw = this.refLineKw('axvline', bindPositional('axvline', ['x', 'ymin', 'ymax'], args));
    const x = kw.read(['x'], (v): Result<unknown> => ok(v), (): unknown => 0);
    return this.refLine(kw, 'axvline', x, kw.read(['ymin'], num('ymin'), () => 0), kw.read(['ymax'], num('ymax'), () => 1));
  }

  private refLineKw(fn: 'axhline' | 'axvline', kwargs: Kwargs): KwReader {
    if (prop(kwargs, 'transform').kind === 'some') throw new RangeError(`'transform' is not allowed as a keyword argument; ${fn} generates its own transform.`);
    return new KwReader(kwargs, fn);
  }
  /** The span along the line (f0, f1, axes fractions) is read by the caller, so docs/api.md lists each method's own keys. */
  private refLine(kw: KwReader, fn: 'axhline' | 'axvline', vRaw: unknown, f0: number, f1: number): LineArtist {
    const horiz = fn === 'axhline';
    this.settle();
    const axis = horiz ? this.yaxis : this.xaxis;
    const v = axis.convert(unwrap(parseSeries([vRaw], horiz ? 'y' : 'x')))[0];
    const lim = axis.limits;
    const [b0, b1] = lim.kind === 'auto' ? [v, v] : [Math.min(lim.lo, lim.hi), Math.max(lim.lo, lim.hi)];
    const p = this.lineProps(kw, NO_FMT, () => ({ kind: 'solid', color: this.theme.lines.color }));
    kw.done();
    const line: LineArtist = {
      kind: 'line', x: horiz ? Float64Array.of(f0, f1) : Float64Array.of(v, v), y: horiz ? Float64Array.of(v, v) : Float64Array.of(f0, f1),
      stroke: p.stroke, markers: p.markers, label: p.label, clip: p.clip, drawstyle: p.drawstyle,
      coords: horiz ? { x: 'axes', y: 'data' } : { x: 'data', y: 'axes' }, decimate: NO_DECIMATE, zorder: p.zorder, cap: none,
    };
    this.artists.push(line);
    if (v < b0 || v > b1) axis.request();
    return line;
  }

  /** axline(xy1, xy2) or axline(xy1, { slope }) — an infinite line through two points, or one point and a slope (linear scales only). */
  axline(xy1: XY, xy2OrKw: XY | Kwargs = {}, kwargs: Kwargs = {}): AxLineArtist {
    arity('axline', arguments.length, 2, true);
    const xy2: Option<readonly [number, number]> = Array.isArray(xy2OrKw) ? some(pt(xy2OrKw, 'xy2')) : none;
    const kw = new KwReader(Array.isArray(xy2OrKw) ? kwargs : (isPlainObject(xy2OrKw) ? xy2OrKw : {}), 'axline');
    const slope = kw.read(['slope'], (v) => (typeof v === 'number' ? ok(some(v)) : err('slope must be a number')), (): Option<number> => none);
    if (slope.kind === 'some' && (this.xaxis.scale.kind !== 'linear' || this.yaxis.scale.kind !== 'linear')) throw new TypeError("'slope' cannot be used with non-linear scales");
    if ((xy2.kind === 'none') === (slope.kind === 'none')) throw new TypeError("Exactly one of 'xy2' and 'slope' must be given");
    const p1 = pt(xy1, 'xy1');
    const through: AxLineThrough = xy2.kind === 'some' ? { kind: 'point', x2: xy2.value[0], y2: xy2.value[1] } : { kind: 'slope', slope: slope.kind === 'some' ? slope.value : 0 };
    if (through.kind === 'point' && through.x2 === p1[0] && through.y2 === p1[1]) throw new RangeError('Cannot draw a line through two identical points');
    // AxLineArtist is a stroke only: say so rather than drop marker, drawstyle or zorder kwargs
    const unsupported = ['marker', 'markersize', 'ms', 'markeredgewidth', 'mew', 'markerfacecolor', 'mfc', 'markeredgecolor', 'mec', 'drawstyle', 'ds', 'zorder'].filter((k) => prop(kw.kw, k).kind === 'some');
    if (unsupported.length > 0) throw new TypeError(`axline() does not support '${unsupported[0]}' in mpl`);
    const p = this.lineProps(kw, NO_FMT, () => ({ kind: 'solid', color: this.theme.lines.color }));
    kw.done();
    const a: AxLineArtist = { kind: 'axline', x1: p1[0], y1: p1[1], through, stroke: p.stroke, label: p.label, clip: p.clip };
    this.artists.push(a);
    this.xaxis.request(); this.yaxis.request();
    return a;
  }

  /** hlines(y, xmin, xmax, { colors, linestyles, label, linewidth|lw, alpha, zorder, clip_on }) — a LineCollection of horizontal segments. */
  hlines(y: unknown, xmin: unknown, xmax: unknown, ...rest: readonly unknown[]): SegmentsArtist { return this.lines('hlines', y, xmin, xmax, bindPositional('hlines', ['colors', 'linestyles'], rest)); }
  /** vlines(x, ymin, ymax, { colors, linestyles, label, linewidth|lw, alpha, zorder, clip_on }) — a LineCollection of vertical segments. */
  vlines(x: unknown, ymin: unknown, ymax: unknown, ...rest: readonly unknown[]): SegmentsArtist { return this.lines('vlines', x, ymin, ymax, bindPositional('vlines', ['colors', 'linestyles'], rest)); }

  private lines(fn: 'hlines' | 'vlines', posRaw: unknown, loRaw: unknown, hiRaw: unknown, kwargs: Kwargs): SegmentsArtist {
    const kw = new KwReader(kwargs, fn);
    const horiz = fn === 'hlines';
    const posAxis = horiz ? this.yaxis : this.xaxis, spanAxis = horiz ? this.xaxis : this.yaxis;
    const lo0 = spanAxis.convert(unwrap(parseSeries(loRaw, horiz ? 'xmin' : 'ymin')));
    const hi0 = spanAxis.convert(unwrap(parseSeries(hiRaw, horiz ? 'xmax' : 'ymax')));
    const pos = posAxis.convert(unwrap(parseSeries(posRaw, horiz ? 'y' : 'x')));
    const n = pos.length;
    const lo = unwrap(broadcast(lo0, n, horiz ? 'xmin' : 'ymin')), hi = unwrap(broadcast(hi0, n, horiz ? 'xmax' : 'ymax'));
    const rgbs = (v: unknown): Result<readonly Rgb[]> => {
      const one = parseRgb(v, this.theme.axes.cycle);
      if (one.ok) return ok([one.value]);
      if (!Array.isArray(v) || v.length === 0) return one;
      const out: Rgb[] = [];
      for (const c of v) { const r = parseRgb(c, this.theme.axes.cycle); if (!r.ok) return r; out.push(r.value); }
      return ok(out);
    };
    const colors0 = kw.read(['colors', 'color', 'c'], rgbs, (): readonly Rgb[] => [this.theme.lines.color]);
    const styles = kw.read(['linestyles', 'linestyle', 'ls'], (v): Result<readonly LineStyle[]> => {
      const one = parseLinestyle(v);
      if (one.ok) return one.value.kind === 'some' ? ok([one.value.value]) : err('linestyles: none is not supported');
      if (!Array.isArray(v) || v.length === 0) return err('linestyles must be a line style or a list of them');
      const out: LineStyle[] = [];
      for (const s of v) { const r = parseLinestyle(s); if (!r.ok) return r; if (r.value.kind === 'some') out.push(r.value.value); }
      return out.length === v.length ? ok(out) : err('linestyles: none is not supported');
    }, (): readonly LineStyle[] => ['solid']);
    const widthPt = kw.read(['linewidths', 'linewidth', 'lw'], num('linewidth'), () => this.theme.lines.widthPt);
    const alpha = kw.read(['alpha'], alphaOf, (): Option<number> => none);
    const zorder = kw.read(['zorder'], num('zorder'), () => 2);
    const lbl = kw.read(['label'], label, (): Label => ({ kind: 'none' }));
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    kw.done();
    const colors = colors0.map((c) => (alpha.kind === 'some' ? { hex: c.hex, alpha: alpha.value } : c));
    const pos2 = Float64Array.from(pos);
    const a: SegmentsArtist = horiz
      ? { kind: 'segments', x0: lo, y0: pos, x1: hi, y1: pos2, colors, widthPt, styles, label: lbl, clip, zorder }
      : { kind: 'segments', x0: pos, y0: lo, x1: pos2, y1: hi, colors, widthPt, styles, label: lbl, clip, zorder };
    this.artists.push(a);
    if (n > 0) { this.xaxis.request(); this.yaxis.request(); }
    return a;
  }

  /**
   * errorbar(x, y, { yerr, xerr, fmt, ecolor, elinewidth, elinestyle, capsize, capthick, barsabove, lolims, uplims,
   * xlolims, xuplims, errorevery, label, …Line2D }) — errors are a scalar, one value per point, or [lower, upper].
   */
  errorbar(xRaw: unknown, yRaw: unknown, ...rest: readonly unknown[]): ErrorbarContainer {
    const kw = new KwReader(bindPositional('errorbar', ['yerr', 'xerr', 'fmt'], rest), 'errorbar');
    const xs = this.xaxis.convert(unwrap(parseSeries(xRaw, 'x')));
    const ys = this.yaxis.convert(unwrap(parseSeries(yRaw, 'y')));
    if (xs.length !== ys.length) throw new RangeError("'x' and 'y' must have the same size");
    const n = xs.length;
    const yerr = kw.read(['yerr'], (v) => parseErr(v, n, 'y'), (): Option<ErrPair> => none);
    const xerr = kw.read(['xerr'], (v) => parseErr(v, n, 'x'), (): Option<ErrPair> => none);
    const fmtS = kw.read(['fmt'], (v) => (typeof v === 'string' ? ok(v) : err('fmt must be a string')), () => '');
    const fmtNone = fmtS.toLowerCase() === 'none';
    const fmt = fmtNone ? NO_FMT : unwrap(parseFmt(fmtS));
    const ecolorK = kw.read(['ecolor'], (v) => mapResult(parseRgb(v, this.theme.axes.cycle), some), (): Option<Rgb> => none);
    const elw = kw.read(['elinewidth'], (v) => (typeof v === 'number' ? ok(some(v)) : err('elinewidth must be a number')), () => this.theme.errorbar.elinewidthPt);
    const elstyle = kw.read(['elinestyle'], (v) => mapResult(parseLinestyle(v), (s) => s), (): Option<LineStyle> => none);
    const capsize = kw.read(['capsize'], num('capsize'), () => this.theme.errorbar.capsizePt);
    const capthick = kw.read(['capthick'], (v) => (typeof v === 'number' ? ok(some(v)) : err('capthick must be a number')), () => this.theme.errorbar.capthickPt);
    const barsabove = kw.read(['barsabove'], bool('barsabove'), () => false);
    const noLims = (): Uint8Array => new Uint8Array(n);
    const lolims = kw.read(['lolims'], (v) => boolMask(v, n, 'lolims'), noLims), uplims = kw.read(['uplims'], (v) => boolMask(v, n, 'uplims'), noLims);
    const xlolims = kw.read(['xlolims'], (v) => boolMask(v, n, 'xlolims'), noLims), xuplims = kw.read(['xuplims'], (v) => boolMask(v, n, 'xuplims'), noLims);
    const every = kw.read(['errorevery'], (v) => everyMask(v, n), () => unwrap(everyMask(1, n)));
    const lbl = kw.read(['label'], label, (): Label => ({ kind: 'none' }));
    const kwColor = prop(kw.kw, 'color').kind === 'some' || prop(kw.kw, 'c').kind === 'some';
    // fmt='none' parses to colour 'none', so the line prop cycle does not advance
    const lp = this.lineProps(kw, fmt, (): Paint => (fmtNone ? { kind: 'solid', color: this.theme.axes.cycle[0] } : { kind: 'solid', color: this.next('line') }));
    kw.done();
    const zorder = lp.zorder;
    // fmt='none' drops the data line; the colour then comes from color= or 'C0'
    const base: Paint = fmtNone && !kwColor ? { kind: 'solid', color: this.theme.axes.cycle[0] } : lp.color;
    const baseRgb: Rgb = base.kind === 'solid' ? base.color : { hex: '#000000', alpha: 0 };
    const ecolor = ecolorK.kind === 'some' ? ecolorK.value : baseRgb;
    const alphaRgb = (c: Rgb): Rgb => (lp.alpha.kind === 'some' ? { hex: c.hex, alpha: lp.alpha.value } : c);
    const dataLine: Option<LineArtist> = fmtNone ? none : some({
      kind: 'line', x: xs, y: ys, stroke: lp.stroke, markers: lp.markers, label: { kind: 'none' }, clip: lp.clip,
      drawstyle: lp.drawstyle, coords: DATA_COORDS, decimate: NO_DECIMATE, zorder: barsabove ? zorder - 0.1 : zorder + 0.1, cap: none,
    });
    if (dataLine.kind === 'some') this.artists.push(dataLine.value);
    const barWidth = elw.kind === 'some' ? elw.value : lp.lw.kind === 'some' ? lp.lw.value : this.theme.lines.widthPt;
    const barStyle: LineStyle = elstyle.kind === 'some' ? elstyle.value : 'solid';
    const capSizePt = capsize > 0 ? 2 * capsize : this.theme.lines.markerSizePt;
    const capMew = lp.mew.kind === 'some' ? lp.mew.value : capthick.kind === 'some' ? capthick.value : this.theme.lines.markerEdgeWidthPt;
    const capEdge: Paint = { kind: 'solid', color: alphaRgb(ecolor) };
    const capFace: Paint = withAlphaOpt(base, lp.alpha);
    const capLine = (x: Float64Array, y: Float64Array, shape: MarkerName): LineArtist => ({
      kind: 'line', x, y, stroke: { kind: 'none' }, markers: { kind: 'on', shape, sizePt: capSizePt, edgeWidthPt: capMew, face: capFace, edge: capEdge },
      label: { kind: 'none' }, clip: lp.clip, drawstyle: 'default', coords: DATA_COORDS, decimate: NO_DECIMATE, zorder, cap: none,
    });
    const bars: SegmentsArtist[] = [];
    const caps: LineArtist[] = [];
    const dirs: readonly ErrDir[] = [
      { dep: 'x', err: xerr, lo: xlolims, up: xuplims, marker: '|', lomarker: 'caretrightbase', himarker: 'caretleftbase' },
      { dep: 'y', err: yerr, lo: lolims, up: uplims, marker: '_', lomarker: 'caretupbase', himarker: 'caretdownbase' },
    ];
    for (const d of dirs) {
      if (d.err.kind === 'none') continue;
      const e = d.err.value;
      const dep = d.dep === 'x' ? xs : ys, indep = d.dep === 'x' ? ys : xs;
      const low = dep.map((v, i) => v + -(1 - d.lo[i]) * e.lo[i]);
      const high = dep.map((v, i) => v + (1 - d.up[i]) * e.hi[i]);
      const [ii, ll, hh] = [pick(indep, every), pick(low, every), pick(high, every)];
      const seg: SegmentsArtist = d.dep === 'x'
        ? { kind: 'segments', x0: ll, y0: ii, x1: hh, y1: Float64Array.from(ii), colors: [alphaRgb(ecolor)], widthPt: barWidth, styles: [barStyle], label: { kind: 'none' }, clip: lp.clip, zorder }
        : { kind: 'segments', x0: ii, y0: ll, x1: Float64Array.from(ii), y1: hh, colors: [alphaRgb(ecolor)], widthPt: barWidth, styles: [barStyle], label: { kind: 'none' }, clip: lp.clip, zorder };
      bars.push(seg);
      this.artists.push(seg);
      const nolims = d.lo.map((v, i) => (v === 1 || d.up[i] === 1 ? 0 : 1));
      if (nolims.some((v) => v === 1) && capsize > 0) {
        const m = and(nolims, every);
        for (const lh of [pick(low, m), pick(high, m)]) {
          const im = pick(indep, m);
          caps.push(d.dep === 'x' ? capLine(lh, im, d.marker) : capLine(im, lh, d.marker));
        }
      }
      const limsList: readonly (readonly [Uint8Array, Float64Array])[] = [[d.lo, high], [d.up, low]];
      limsList.forEach(([lm, hl], idx) => {
        if (!lm.some((v) => v === 1)) return;
        const axis = d.dep === 'x' ? this.xaxis : this.yaxis;
        this.settle();
        const inv = axis.inverted();
        const shape = (inv ? idx === 0 : idx === 1) ? d.himarker : d.lomarker;
        const m = and(lm, every);
        const xm = pick(xs, m), ym = pick(ys, m), hm = pick(hl, m);
        caps.push(d.dep === 'x' ? capLine(hm, ym, shape) : capLine(xm, hm, shape));
        if (capsize > 0) caps.push(capLine(xm, ym, d.marker));
      });
    }
    for (const c of caps) this.artists.push(c);
    this.xaxis.request(); this.yaxis.request();
    const firstCap: Option<LineArtist> = caps.length > 0 ? some(caps[0]) : none;
    const handle: ErrorbarHandle = {
      line: dataLine.kind === 'some' ? some({ stroke: dataLine.value.stroke, markers: dataLine.value.markers }) : none,
      bar: { color: alphaRgb(ecolor), widthPt: barWidth, style: barStyle },
      caps: firstCap.kind === 'some' && firstCap.value.markers.kind === 'on'
        ? some({ sizePt: firstCap.value.markers.sizePt, edgeWidthPt: firstCap.value.markers.edgeWidthPt, edge: firstCap.value.markers.edge, face: firstCap.value.markers.face })
        : none,
      hasX: xerr.kind === 'some', hasY: yerr.kind === 'some',
    };
    const container: ErrorbarArtist = { kind: 'errorbar', label: lbl, handle, clip: lp.clip };
    this.artists.push(container);
    return { artist: container, data_line: dataLine, caplines: caps, barlinecols: bars, has_xerr: xerr.kind === 'some', has_yerr: yerr.kind === 'some' };
  }

  /**
   * hist(x, { bins, range, density, weights, cumulative, bottom, histtype, align, orientation, rwidth, log, color,
   * label, stacked, facecolor|fc, edgecolor|ec, linewidth|lw, alpha, clip_on }) — one dataset or a list of them.
   * Returns [n, bins, patches] as matplotlib does: per-dataset arrays when x is a list of datasets.
   */
  hist(x: number | readonly number[] | Float64Array | NumericTypedArray | readonly Date[] | readonly string[], ...binsAndKwargs: readonly unknown[]): HistResult;
  hist(x: readonly (readonly number[] | Float64Array | NumericTypedArray)[], ...binsAndKwargs: readonly unknown[]): HistResultMulti;
  hist(x: unknown, ...binsAndKwargs: readonly unknown[]): HistResult | HistResultMulti;
  hist(xRaw: unknown, ...binsAndKwargs: readonly unknown[]): HistResult | HistResultMulti {
    const kw = new KwReader(bindPositional('hist', ['bins'], binsAndKwargs), 'hist');
    const histtype = kw.read(['histtype'], oneOf('histtype', ['bar', 'barstacked', 'step', 'stepfilled']), (): HistType => 'bar');
    const align = kw.read(['align'], oneOf('align', ['left', 'mid', 'right']), (): 'left' | 'mid' | 'right' => 'mid');
    const orientation = kw.read(['orientation'], oneOf('orientation', ['horizontal', 'vertical']), (): Orientation => 'vertical');
    const stacked = kw.read(['stacked'], bool('stacked'), () => false) || histtype === 'barstacked';
    const vertical = orientation === 'vertical';
    const vAxis = vertical ? this.yaxis : this.xaxis, bAxis = vertical ? this.xaxis : this.yaxis;
    // _reshape_2D: a list of arrays is several datasets; anything else is one
    const multi = Array.isArray(xRaw) && xRaw.length > 0 && xRaw.every((el) => Array.isArray(el) || ArrayBuffer.isView(el));
    const raws: readonly unknown[] = multi && Array.isArray(xRaw) ? xRaw : [typeof xRaw === 'number' ? [xRaw] : xRaw];
    const data: readonly Sample[] = raws.map((r, i) => ({ values: bAxis.convert(unwrap(parseSeries(r, `x[${i}]`))), integer: isIntegerData(r) }));
    const nx = data.length;
    const bins: Bins = kw.read(['bins'], (v) => this.parseBins(v, bAxis), (): Bins => {
      const b = this.theme.histBins;
      return b.kind === 'count' ? b : unwrap(this.parseBins(b.name, bAxis));
    });
    const binRange0 = kw.read(['range'], (v): Result<Option<readonly [number, number]>> => {
      if (!Array.isArray(v) || v.length !== 2) return err('range must be [lo, hi]');
      const c = bAxis.convert(unwrap(parseSeries(v, 'range')));
      return ok(some([c[0], c[1]]));
    }, (): Option<readonly [number, number]> => none);
    const density = kw.read(['density'], bool('density'), () => false);
    const weights = kw.read(['weights'], (v): Result<Option<readonly Float64Array[]>> => {
      const wm = Array.isArray(v) && v.length > 0 && v.every((el) => Array.isArray(el) || ArrayBuffer.isView(el));
      const ws: readonly unknown[] = wm && Array.isArray(v) ? v : [v];
      const out: Float64Array[] = [];
      for (const w of ws) { const s = parseSeries(w, 'weights'); if (!s.ok) return s; if (s.value.kind === 'strings') return err('weights must be numeric'); out.push(s.value.values); }
      return ok(some(out));
    }, (): Option<readonly Float64Array[]> => none);
    const cumulative = kw.read(['cumulative'], (v): Result<number> => (typeof v === 'boolean' ? ok(v ? 1 : 0) : typeof v === 'number' ? ok(v) : err('cumulative must be a bool or a number')), () => 0);
    const bottomK = kw.read(['bottom'], (v): Result<Option<Float64Array>> => mapResult(parseSeries(v, 'bottom'), (s) => some(s.kind === 'strings' ? new Float64Array(0) : s.values)), (): Option<Float64Array> => none);
    const rwidth = kw.read(['rwidth'], (v) => (typeof v === 'number' ? ok(some(v)) : err('rwidth must be a number')), (): Option<number> => none);
    const log = kw.read(['log'], bool('log'), () => false);
    const colorK = kw.read(['color'], (v): Result<Option<readonly Paint[]>> => {
      const one = this.paint(v);
      if (one.ok) return ok(some([one.value]));
      if (!Array.isArray(v)) return one;
      const out: Paint[] = [];
      for (const c of v) { const p = this.paint(c); if (!p.ok) return p; out.push(p.value); }
      return ok(some(out));
    }, (): Option<readonly Paint[]> => none);
    const labels = kw.read(['label'], (v): Result<readonly string[]> => (Array.isArray(v) ? ok(v.map(str)) : typeof v === 'string' || typeof v === 'number' ? ok([str(v)]) : err('label must be a string or a list of strings')), (): readonly string[] => []);
    const paints = (v: unknown): Result<readonly Paint[]> => {
      const one = this.paint(v);
      if (one.ok) return ok([one.value]);
      if (!Array.isArray(v) || v.length === 0) return one;
      const out: Paint[] = [];
      for (const c of v) { const p = this.paint(c); if (!p.ok) return p; out.push(p.value); }
      return ok(out);
    };
    const fcK = kw.read(['facecolor', 'fc'], (v) => mapResult(paints(v), some), (): Option<readonly Paint[]> => none);
    const ecK = kw.read(['edgecolor', 'ec'], (v) => mapResult(paints(v), some), (): Option<readonly Paint[]> => none);
    const lwK = kw.read(['linewidth', 'lw'], (v): Result<Option<readonly number[]>> => {
      if (typeof v === 'number') return ok(some([v]));
      return Array.isArray(v) && v.length > 0 && v.every((e) => typeof e === 'number') ? ok(some(v.map(Number))) : err('linewidth must be a number or a list of numbers');
    }, (): Option<readonly number[]> => none);
    const alpha = kw.read(['alpha'], alphaOf, (): Option<number> => none);
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    kw.done();

    // np.histogram_bin_edges refuses estimators for weighted data (a TypeError, before any counting)
    if (weights.kind === 'some' && bins.kind === 'estimator') throw new TypeError('Automated estimation of the number of bins is not supported for weighted data');
    const w = weights.kind === 'some' ? weights.value : [];
    if (weights.kind === 'some' && w.length !== nx) throw new RangeError('weights should have the same shape as x');
    if (weights.kind === 'some' && data.some((d, i) => w[i].length !== d.values.length)) throw new RangeError('weights should have the same shape as x');
    const inputEmpty = data.every((d) => d.values.length === 0);
    const colors: readonly Paint[] = ((): readonly Paint[] => {
      if (colorK.kind === 'none') return data.map((): Paint => ({ kind: 'solid', color: this.next('line') }));
      const cs = colorK.value.length === 1 ? data.map(() => colorK.value[0]) : colorK.value;
      if (cs.length !== nx) throw new RangeError(`The 'color' keyword argument must have one color per dataset, but ${nx} datasets and ${cs.length} colors were provided`);
      return cs;
    })();

    const counts = tracer.span('hist.counts', { datasets: nx, bins: bins.kind }, () => histTops({ data, weights: weights.kind === 'some' ? some(w) : none, bins, range: binRange0, density, cumulative, stacked, inputEmpty }));
    const { tops, edges } = unwrap(counts);
    const nb = edges.length;
    const style = (i: number): { readonly face: Option<Paint>; readonly edge: Option<Paint>; readonly lw: Option<number> } => ({
      face: fcK.kind === 'some' ? some(fcK.value[i % fcK.value.length]) : none,
      edge: ecK.kind === 'some' ? some(ecK.value[i % ecK.value.length]) : none,
      lw: lwK.kind === 'some' ? some(lwK.value[i % lwK.value.length]) : none,
    });
    const forced: Paint = this.theme.patch.forceEdge ? { kind: 'solid', color: this.theme.patch.edge } : { kind: 'none' };
    const lblOf = (i: number): Label => (i < labels.length ? unwrap(label(labels[i])) : { kind: 'none' });
    const bottomAt = (i: number): number => (bottomK.kind === 'none' ? 0 : bottomK.value.length === 1 ? bottomK.value[0] : bottomK.value[i]);
    if (bottomK.kind === 'some' && bottomK.value.length !== 1 && bottomK.value.length !== nb - 1) throw new RangeError(`bottom has ${bottomK.value.length} values, expected 1 or ${nb - 1}`);

    let patches: HistPatches[] = [];
    if (histtype === 'bar' || histtype === 'barstacked') {
      if (log) vAxis.setScale('log');
      const totwidth = edges.slice(1).map((e, i) => e - edges[i]);
      const dr = rwidth.kind === 'some' ? Math.min(1, Math.max(0, rwidth.value)) : nx > 1 && !stacked ? 0.8 : 1.0;
      const sideBySide = histtype === 'bar' && !stacked;
      const width = totwidth.map((t) => (sideBySide ? dr * t / nx : dr * t));
      const dw = sideBySide ? width : new Float64Array(nb - 1);
      let boffset = totwidth.map((t) => (sideBySide ? -0.5 * dr * t * (1 - 1 / nx) : 0.0));
      boffset = boffset.map((b, i) => (align === 'mid' ? b + 0.5 * totwidth[i] : align === 'right' ? b + totwidth[i] : b));
      let bottom = Float64Array.from({ length: nb - 1 }, (_, i) => bottomAt(i));
      tops.forEach((top, k) => {
        const height = stacked ? top.map((t, i) => t - bottom[i]) : top;
        const pos = edges.slice(0, -1).map((e, i) => e + boffset[i]);
        const lo = pos.map((p, i) => p - width[i] / 2);
        const st = style(k);
        const face = withAlphaOpt(st.face.kind === 'some' ? st.face.value : colors[k], alpha);
        const lw = st.lw.kind === 'some' ? st.lw.value : this.theme.patch.linewidthPt;
        const edge = edgeOf(withAlphaOpt(st.edge.kind === 'some' ? st.edge.value : forced, alpha), lw);
        const faces = Array.from({ length: nb - 1 }, () => face);
        const base = Float64Array.from(bottom);
        const bar: BarArtist = vertical
          ? { kind: 'bar', orientation: 'vertical', x: lo, y: base, w: Float64Array.from(width), h: height, face, faces, edge, label: lblOf(k), clip, sticky: k === 0, legend: 'child', zorder: 1 }
          : { kind: 'bar', orientation: 'horizontal', x: base, y: lo, w: height, h: Float64Array.from(width), face, faces, edge, label: lblOf(k), clip, sticky: k === 0, legend: 'child', zorder: 1 };
        this.artists.push(bar);
        patches.push({ kind: 'bars', bars: bar });
        if (stacked) bottom = Float64Array.from(top);
        boffset = boffset.map((b, i) => b + dw[i]);
      });
    } else {
      const L = 4 * nb - 3;
      const X = new Float64Array(L), Y = new Float64Array(L);
      for (let i = 0; i < nb; i++) X[2 * i] = edges[i];
      for (let i = 0; i + 1 < nb; i++) X[2 * i + 1] = edges[i];
      const mirror = (A: Float64Array): void => { for (let k = 0; k < 2 * nb - 2; k++) A[2 * nb - 1 + k] = A[2 * nb - 2 - k]; };
      mirror(X);
      for (let i = 0; i + 1 < nb; i++) { Y[2 * i + 1] = bottomAt(i); Y[2 * i + 2] = bottomAt(i); }
      mirror(Y);
      if (log) vAxis.setScale('log');
      const shift = align === 'left' ? -0.5 * (edges[1] - edges[0]) : align === 'right' ? 0.5 * (edges[1] - edges[0]) : 0;
      if (align !== 'mid') for (let i = 0; i < L; i++) X[i] += shift;
      const fill = histtype === 'stepfilled';
      const outlines = tops.map((top) => {
        if (stacked) mirror(Y);
        for (let i = 0; i + 1 < nb; i++) { const v = top[i] + bottomAt(i); Y[2 * i + 1] = v; Y[2 * i + 2] = v; }
        Y[0] = Y[L - 1];
        return { x: Float64Array.from(X), y: Float64Array.from(Y) };
      });
      const split = fill ? L - 1 : 2 * nb;
      const polys: PolygonArtist[] = [];
      for (let k = nx - 1; k >= 0; k--) {
        this.next('patch');   // each fill() draws from the patch cycler, though facecolor is given
        const o = outlines[k];
        const st = style(k);
        const lw = st.lw.kind === 'some' ? st.lw.value : this.theme.patch.linewidthPt;
        // 'step': edgecolor defaults to the dataset colour and the polygon is not filled
        const edgeP = st.edge.kind === 'some' ? st.edge.value : fill ? forced : colors[k];
        const face: Paint = fill ? withAlphaOpt(st.face.kind === 'some' ? st.face.value : colors[k], alpha) : { kind: 'none' };
        const px = (vertical ? o.x : o.y).slice(0, split), py = (vertical ? o.y : o.x).slice(0, split);
        const poly: PolygonArtist = { kind: 'polygon', x: px, y: py, closed: fill, face, edge: edgeOf(withAlphaOpt(edgeP, alpha), lw), label: lblOf(k), clip, zorder: fill ? 1 : 2, stickyBase: some({ axis: vertical ? 'y' : 'x', value: 0 }), antialiased: true };
        this.artists.push(poly);
        polys.unshift(poly);
      }
      patches = polys.map((p): HistPatches => ({ kind: 'polygons', polygons: [p] }));
    }
    this.xaxis.request(); this.yaxis.request();
    return multi ? [tops, edges, patches] : [tops[0], edges, patches[0]];
  }

  /**
   * boxplot(x, { notch, vert, orientation, whis, positions, widths, patch_artist, showmeans, meanline,
   * showcaps, showbox, showfliers, manage_ticks, autorange, tick_labels|labels, zorder,
   * boxprops, whiskerprops, capprops, flierprops, medianprops, meanprops, clip_on }) —
   * Tukey's box-and-whisker plot. Quartiles match numpy.percentile linear. bootstrap / usermedians /
   * conf_intervals / capwidths / sym are unsupported and throw. Returns { boxes, medians, whiskers,
   * caps, fliers, means } as matplotlib does.
   *
   * Default tick labels (when `tick_labels`/`labels` are omitted): if every `positions` value is
   * integral, labels are `'1'`,`'2'`,…; otherwise each is Python `str(float)` (wholes get `'.0'`,
   * e.g. positions `[0.5, 2, 4.5]` → `'0.5'`,`'2.0'`,`'4.5'`). JS cannot distinguish `[1.0, 2.0]`
   * from `[1, 2]`, so all-integral float positions render like Python ints.
   */
  boxplot(xRaw: unknown, kwargs: Kwargs = {}): BoxplotResult {
    arity('boxplot', arguments.length, 1, true);
    const kw = new KwReader(kwargs, 'boxplot');
    const T = this.theme.boxplot;
    // bootstrap: accepted only as null/undefined/'None' (off); any sample count is refused
    const bootstrap = kw.get(['bootstrap']);
    if (bootstrap.kind === 'some' && bootstrap.value !== 'None' && bootstrap.value !== 'none') {
      throw new TypeError('boxplot() bootstrap is not supported in mpl; omit it for the Gaussian notch CI');
    }
    if (kw.get(['usermedians']).kind === 'some') throw new TypeError("boxplot() does not support 'usermedians' in mpl");
    if (kw.get(['conf_intervals']).kind === 'some') throw new TypeError("boxplot() does not support 'conf_intervals' in mpl");
    if (kw.get(['capwidths']).kind === 'some') throw new TypeError("boxplot() does not support 'capwidths' in mpl");
    if (kw.get(['sym']).kind === 'some') throw new TypeError("boxplot() does not support 'sym' in mpl");
    const whis = kw.read(['whis'], parseWhis, (): Whis => T.whiskers);
    const notch = kw.read(['notch'], bool('notch'), () => T.notch);
    const vertK = kw.get(['vert']);
    const orientation0 = kw.read(['orientation'], oneOf('orientation', ['horizontal', 'vertical']), (): Orientation => 'vertical');
    const orientation: Orientation = vertK.kind === 'some'
      ? (unwrap(bool('vert')(vertK.value)) ? 'vertical' : 'horizontal')
      : orientation0;
    const vertical = orientation === 'vertical';
    const patchArtist = kw.read(['patch_artist'], bool('patch_artist'), () => T.patchArtist);
    const showmeans = kw.read(['showmeans'], bool('showmeans'), () => T.showMeans);
    const meanline = kw.read(['meanline'], bool('meanline'), () => T.meanline);
    const showcaps = kw.read(['showcaps'], bool('showcaps'), () => T.showCaps);
    const showbox = kw.read(['showbox'], bool('showbox'), () => T.showBox);
    const showfliers = kw.read(['showfliers'], bool('showfliers'), () => T.showFliers);
    const manageTicks = kw.read(['manage_ticks'], bool('manage_ticks'), () => true);
    const autorange = kw.read(['autorange'], bool('autorange'), () => false);
    const zorder = kw.read(['zorder'], num('zorder'), () => 2);
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    const tickLabels = kw.read(['tick_labels', 'labels'], (v): Result<Option<readonly Option<string>[]>> => {
      if (!Array.isArray(v)) return err('tick_labels must be a list of strings');
      return ok(some(v.map((x): Option<string> => (typeof x === 'string' || typeof x === 'number' ? some(str(x)) : none))));
    }, (): Option<readonly Option<string>[]> => none);
    const positionsK = kw.read(['positions'], (v): Result<Option<Float64Array>> => {
      const s = parseSeries(v, 'positions');
      if (!s.ok) return s;
      if (s.value.kind === 'strings') return err('positions should be an iterable of numbers');
      return ok(some(s.value.values));
    }, (): Option<Float64Array> => none);
    type Widths = { readonly kind: 'scalar'; readonly value: number } | { readonly kind: 'array'; readonly values: Float64Array };
    const widthsK = kw.read(['widths'], (v): Result<Option<Widths>> => {
      if (typeof v === 'number') return ok(some({ kind: 'scalar', value: v }));
      const s = parseSeries(v, 'widths');
      if (!s.ok) return s;
      if (s.value.kind === 'strings') return err('widths must be a float or array-like');
      return ok(some({ kind: 'array', values: s.value.values }));
    }, (): Option<Widths> => none);
    const boxprops = kw.read(['boxprops'], propsDict('boxprops'), (): Kwargs => ({}));
    const whiskerprops = kw.read(['whiskerprops'], propsDict('whiskerprops'), (): Kwargs => ({}));
    const capprops = kw.read(['capprops'], propsDict('capprops'), (): Kwargs => ({}));
    const flierprops = kw.read(['flierprops'], propsDict('flierprops'), (): Kwargs => ({}));
    const medianprops = kw.read(['medianprops'], propsDict('medianprops'), (): Kwargs => ({}));
    const meanprops = kw.read(['meanprops'], propsDict('meanprops'), (): Kwargs => ({}));
    // legend label: unsupported as a full multi-artist legend wiring; refuse rather than mis-label
    if (kw.get(['label']).kind === 'some') throw new TypeError("boxplot() does not support 'label' in mpl");
    kw.done();

    const datasets = unwrap(reshapeBoxplotData(xRaw));
    const N = datasets.length;
    const stats = unwrap(boxplotStats(datasets, whis, tickLabels, autorange));
    const positions = positionsK.kind === 'some' ? positionsK.value : Float64Array.from({ length: N }, (_, i) => i + 1);
    if (positions.length !== N) throw new Error('List of boxplot statistics and `positions` values must have same the length');
    for (const p of positions) if (typeof p !== 'number' || Number.isNaN(p)) throw new TypeError('positions should be an iterable of numbers');

    const widths: Float64Array = ((): Float64Array => {
      if (widthsK.kind === 'none') {
        let lo = Infinity, hi = -Infinity;
        for (const p of positions) { if (p < lo) lo = p; if (p > hi) hi = p; }
        const span = N === 0 ? 0 : hi - lo;
        const w = Math.min(0.5, Math.max(0.15, 0.15 * span));
        return Float64Array.from({ length: N }, () => w);
      }
      const wspec = widthsK.value;
      if (wspec.kind === 'scalar') {
        const s = wspec.value;
        return Float64Array.from({ length: N }, () => s);
      }
      if (wspec.values.length !== N) throw new Error('List of boxplot statistics and `widths` values must have same the length');
      return wspec.values;
    })();
    const capwidths = Float64Array.from(widths, (w) => 0.5 * w);

    const boxes: BoxplotBox[] = [];
    const medians: LineArtist[] = [];
    const whiskers: LineArtist[] = [];
    const caps: LineArtist[] = [];
    const fliers: LineArtist[] = [];
    const means: LineArtist[] = [];

    const swap = (xs: Float64Array, ys: Float64Array): { x: Float64Array; y: Float64Array } =>
      (vertical ? { x: xs, y: ys } : { x: ys, y: xs });

    const lineAt = (
      xs: Float64Array, ys: Float64Array,
      stroke: LineStroke, markers: LineMarkers, z: number, lbl: Label,
      cap: Option<Cap> = none,
    ): LineArtist => {
      const p = swap(xs, ys);
      const line: LineArtist = {
        kind: 'line', x: p.x, y: p.y, stroke, markers, label: lbl, clip,
        drawstyle: 'default', coords: DATA_COORDS, decimate: NO_DECIMATE, zorder: z, cap,
      };
      this.artists.push(line);
      return line;
    };

    const cycle = this.theme.axes.cycle;
    const boxStroke = mergeLineProps(T.box, boxprops, patchArtist, cycle);
    const whiskerStroke = mergeLineProps(T.whisker, whiskerprops, false, cycle);
    const capStroke = mergeLineProps(T.cap, capprops, false, cycle);
    const medianStroke = mergeLineProps(T.median, medianprops, false, cycle);
    const meanMerged = mergeMeanProps(T.mean, meanprops, meanline, cycle);
    const flierMerged = mergeFlierProps(T.flier, flierprops, cycle);

    for (let i = 0; i < N; i++) {
      const s = stats[i];
      const pos = positions[i];
      const width = widths[i];
      const capwidth = capwidths[i];
      const boxLeft = pos - width * 0.5, boxRight = pos + width * 0.5;
      const capLeft = pos - capwidth * 0.5, capRight = pos + capwidth * 0.5;
      let boxX: Float64Array, boxY: Float64Array, medX: Float64Array;
      if (notch) {
        const notchLeft = pos - width * 0.25, notchRight = pos + width * 0.25;
        boxX = Float64Array.of(boxLeft, boxRight, boxRight, notchRight, boxRight, boxRight, boxLeft, boxLeft, notchLeft, boxLeft, boxLeft);
        boxY = Float64Array.of(s.q1, s.q1, s.cilo, s.med, s.cihi, s.q3, s.q3, s.cihi, s.med, s.cilo, s.q1);
        medX = Float64Array.of(notchLeft, notchRight);
      } else {
        boxX = Float64Array.of(boxLeft, boxRight, boxRight, boxLeft, boxLeft);
        boxY = Float64Array.of(s.q1, s.q1, s.q3, s.q3, s.q1);
        medX = Float64Array.of(boxLeft, boxRight);
      }
      const medY = Float64Array.of(s.med, s.med);

      if (showbox) {
        if (patchArtist) {
          const p = swap(boxX, boxY);
          const face = boxStroke.face.kind === 'some' ? boxStroke.face.value : { kind: 'solid' as const, color: cycle[0] };
          const poly: PolygonArtist = {
            kind: 'polygon', x: p.x, y: p.y, closed: true, face,
            edge: boxStroke.stroke.kind === 'on' ? { kind: 'on', color: boxStroke.stroke.color, widthPt: boxStroke.stroke.widthPt } : { kind: 'none' },
            label: { kind: 'none' }, clip, zorder, stickyBase: none, antialiased: true,
          };
          this.artists.push(poly);
          boxes.push(poly);
        } else {
          boxes.push(lineAt(boxX, boxY, boxStroke.stroke, { kind: 'none' }, zorder, { kind: 'none' }));
        }
      }

      whiskers.push(lineAt(Float64Array.of(pos, pos), Float64Array.of(s.q1, s.whislo), whiskerStroke.stroke, { kind: 'none' }, zorder, { kind: 'none' }));
      whiskers.push(lineAt(Float64Array.of(pos, pos), Float64Array.of(s.q3, s.whishi), whiskerStroke.stroke, { kind: 'none' }, zorder, { kind: 'none' }));

      if (showcaps) {
        caps.push(lineAt(Float64Array.of(capLeft, capRight), Float64Array.of(s.whislo, s.whislo), capStroke.stroke, { kind: 'none' }, zorder, { kind: 'none' }));
        caps.push(lineAt(Float64Array.of(capLeft, capRight), Float64Array.of(s.whishi, s.whishi), capStroke.stroke, { kind: 'none' }, zorder, { kind: 'none' }));
      }

      medians.push(lineAt(medX, medY, medianStroke.stroke, { kind: 'none' }, zorder + 0.1, { kind: 'none' }, some('butt')));

      if (showmeans) {
        if (meanline) {
          means.push(lineAt(Float64Array.of(boxLeft, boxRight), Float64Array.of(s.mean, s.mean), meanMerged.stroke, { kind: 'none' }, zorder + 0.1, { kind: 'none' }, some('butt')));
        } else {
          means.push(lineAt(Float64Array.of(pos), Float64Array.of(s.mean), { kind: 'none' }, meanMerged.markers, zorder + 0.1, { kind: 'none' }));
        }
      }

      if (showfliers) {
        const fx = Float64Array.from(s.fliers, () => pos);
        const fy = s.fliers;
        fliers.push(lineAt(fx, fy, flierMerged.stroke, flierMerged.markers, zorder, { kind: 'none' }));
      }
    }

    if (manageTicks && N > 0) {
      const axis = vertical ? this.xaxis : this.yaxis;
      const sticky: number[] = [];
      for (const pos of positions) { sticky.push(pos - 0.5); sticky.push(pos + 0.5); }
      const art: StickyArtist = vertical
        ? { kind: 'sticky', xs: sticky, ys: [], label: { kind: 'none' }, clip: false }
        : { kind: 'sticky', xs: [], ys: sticky, label: { kind: 'none' }, clip: false };
      this.artists.push(art);
      // FixedLocator + FixedFormatter: positions, labels from tick_labels or the numeric position
      const labels = stats.map((s, i) => (s.label.kind === 'some' ? s.label.value : boxplotPositionLabel(positions, i)));
      axis.ticks = { kind: 'fixed', locs: [...positions] };
      axis.labels = { kind: 'fixed', labels };
    }

    this.xaxis.request(); this.yaxis.request();
    return { boxes, medians, whiskers, caps, fliers, means };
  }


  /**
   * pie(x, { labels, colors, autopct, explode, startangle, counterclock, shadow, radius, labeldistance, pctdistance,
   * wedgeprops, textprops, center, rotatelabels, normalize, frame }) — Axes.pie: one Wedge per value, counterclockwise
   * from the x axis by default, fractions x / sum(x) (normalize=false keeps x and draws a partial pie, sum(x) ≤ 1).
   * labels sit at labeldistance·radius (null: no label texts, the wedges still carry them to legend()), autopct (a
   * printf format such as '%1.1f%%', or a function of the percentage) at pctdistance·radius. explode offsets wedge i by
   * explode[i] along its bisector (data units, unscaled by radius, as in matplotlib); shadow (true, or { ox, oy, shade }) adds a darkened Shadow patch under
   * every wedge; wedgeprops { width, edgecolor|ec, linewidth|lw, facecolor|fc, alpha } style the wedges (width makes a
   * donut); textprops { fontsize|size, color|c, fontweight|weight } every text. Sets the aspect to 'equal', hides the
   * frame and ticks and fixes both limits to center ± 1.25. frame=true and hatch are not supported (they throw).
   * Returns { wedges, texts, autotexts, values, fracs }; texts is empty when labeldistance is null, autotexts when
   * autopct is absent.
   */
  pie(xRaw: unknown, kwargs: Kwargs = {}): PieResult {
    arity('pie', arguments.length, 1, true);
    const kw = new KwReader(kwargs, 'pie');
    const cycle = this.theme.axes.cycle;
    const explodeK = kw.read(['explode'], (v): Result<Option<Float64Array>> => {
      const s = parseSeries(v, 'explode');
      if (!s.ok) return s;
      return s.value.kind === 'strings' ? err('explode must be numeric') : ok(some(s.value.values));
    }, (): Option<Float64Array> => none);
    const labelsK = kw.read(['labels'], (v): Result<Option<readonly string[]>> => (Array.isArray(v)
      ? ok(some(v.map((l: unknown) => (isNullish(l) ? '' : str(l))))) : err('labels must be a list')), (): Option<readonly string[]> => none);
    const colorsK = kw.read(['colors'], (v): Result<Option<readonly Paint[]>> => {
      if (!Array.isArray(v) || v.length === 0) return err('colors must be a non-empty list of colors');
      const out: Paint[] = [];
      for (const c of v) { const p = this.paint(c); if (!p.ok) return p; out.push(p.value); }
      return ok(some(out));
    }, (): Option<readonly Paint[]> => none);
    type Autopct = { readonly kind: 'none' } | { readonly kind: 'format'; readonly fmt: string } | { readonly kind: 'fn'; readonly fn: (pct: number) => unknown };
    const autopct = kw.read(['autopct'], (v): Result<Autopct> => (typeof v === 'string' ? ok({ kind: 'format', fmt: v })
      : typeof v === 'function' ? ok({ kind: 'fn', fn: (pct: number): unknown => Reflect.apply(v, globalThis, [pct]) })
        : err('autopct must be callable or a format string')), (): Autopct => ({ kind: 'none' }));
    const pctdistance = kw.read(['pctdistance'], num('pctdistance'), () => 0.6);
    // labeldistance=None means "no label texts", so an explicit null is told apart before KwReader reads it as absent
    const ldRaw = prop(kwargs, 'labeldistance');
    const ldNone = ldRaw.kind === 'some' && isNullish(ldRaw.value);
    const ldValue = kw.read(['labeldistance'], num('labeldistance'), () => 1.1);
    const labeldistance: Option<number> = ldNone ? none : some(ldValue);
    type Shadow = { readonly kind: 'off' } | { readonly kind: 'on'; readonly ox: number; readonly oy: number; readonly shade: number };
    const shadow = kw.read(['shadow'], (v): Result<Shadow> => {
      if (typeof v === 'boolean') return ok(v ? { kind: 'on', ox: -0.02, oy: -0.02, shade: 0.7 } : { kind: 'off' });
      if (!isPlainObject(v)) return err('shadow must be a bool or a dict of Shadow properties');
      const r = new KwReader(v, 'Shadow');
      const ox = r.read(['ox'], num('ox'), () => -0.02), oy = r.read(['oy'], num('oy'), () => -0.02);
      const shade = r.read(['shade'], num('shade'), () => 0.7);
      r.done();
      return shade >= 0 && shade <= 1 ? ok({ kind: 'on', ox, oy, shade }) : err('shade must be between 0 and 1.');
    }, (): Shadow => ({ kind: 'off' }));
    const startangle = kw.read(['startangle'], num('startangle'), () => 0);
    const radius = kw.read(['radius'], (v): Result<number> => (typeof v === 'number' && Number.isFinite(v) && v > 0
      ? ok(v) : err(`'radius' must be a positive number, not ${pyRepr(v)}`)), () => 1);
    const counterclock = kw.read(['counterclock'], bool('counterclock'), () => true);
    const wedgeprops = kw.read(['wedgeprops'], propsDict('wedgeprops'), (): Kwargs => ({}));
    const textprops = kw.read(['textprops'], propsDict('textprops'), (): Kwargs => ({}));
    const center = kw.read(['center'], (v): Result<readonly [number, number]> => (Array.isArray(v) && v.length === 2 && v.every((c) => typeof c === 'number' && Number.isFinite(c))
      ? ok([Number(v[0]), Number(v[1])]) : err('center must be [x, y]')), (): readonly [number, number] => [0, 0]);
    const frame = kw.read(['frame'], bool('frame'), () => false);
    const rotatelabels = kw.read(['rotatelabels'], bool('rotatelabels'), () => false);
    const normalize = kw.read(['normalize'], bool('normalize'), () => true);
    const hatch = kw.get(['hatch']);
    kw.done();
    if (hatch.kind === 'some') throw new TypeError("pie() does not support 'hatch' in mpl");
    if (frame) throw new TypeError('pie() does not support frame=True in mpl');

    // Wedge.set(**wedgeprops) and Text.set(**textprops), parsed before anything is added
    const wp = new KwReader(wedgeprops, 'Wedge.set');
    const width = wp.read(['width'], (v): Result<Option<number>> => mapResult(num('width')(v), (w): Option<number> => some(w)), (): Option<number> => none);
    const edgeK = wp.read(['edgecolor', 'ec'], (v) => mapResult(this.paint(v), (p): Option<Paint> => some(p)), (): Option<Paint> => none);
    const faceK = wp.read(['facecolor', 'fc'], (v) => mapResult(this.paint(v), (p): Option<Paint> => some(p)), (): Option<Paint> => none);
    const lw = wp.read(['linewidth', 'lw'], num('linewidth'), () => this.theme.patch.linewidthPt);
    const alpha = wp.read(['alpha'], alphaOf, (): Option<number> => none);
    wp.done();
    const tprops = this.pieTextProps(textprops);

    const xs = unwrap(parseSeries(xRaw, 'x'));
    if (xs.kind === 'strings') throw new TypeError('pie: x must be numeric');
    const x = xs.values, n = x.length;
    if (x.some((v) => v < 0)) throw new Error("Wedge sizes 'x' must be non negative values");
    if (!x.every((v) => Number.isFinite(v))) throw new Error('Wedge sizes must be finite numbers');
    const sum = npSum(x, isIntegerData(xRaw));
    if (sum === 0) throw new Error('All wedge sizes are zero');
    if (!normalize && sum > 1) throw new Error('Cannot plot an unnormalized pie with sum(x) > 1');
    const fracs = normalize ? x.map((v) => v / sum) : x;
    const labels = labelsK.kind === 'some' ? labelsK.value : Array.from({ length: n }, () => '');
    const explode = explodeK.kind === 'some' ? explodeK.value : new Float64Array(n);
    if (labels.length !== n) throw new Error(`'labels' must be of length 'x', not ${labels.length}`);
    if (explode.length !== n) throw new Error(`'explode' must be of length 'x', not ${explode.length}`);

    this.set_aspect('equal');
    const forced: Paint = this.theme.patch.forceEdge ? { kind: 'solid', color: this.theme.patch.edge } : { kind: 'none' };
    const geometry = pieWedges(fracs, explode, startangle, counterclock, center, radius);
    const wedges: WedgeArtist[] = [];
    geometry.forEach((g, i) => {
      // Wedge(facecolor=get_next_color()) then set(**wedgeprops): the patch cycle advances even under a wedgeprops facecolor
      const next: Paint = colorsK.kind === 'some' ? colorsK.value[i % colorsK.value.length] : { kind: 'solid', color: this.next('patch') };
      const face = withAlphaOpt(faceK.kind === 'some' ? faceK.value : next, alpha);
      const edge = edgeOf(withAlphaOpt(edgeK.kind === 'some' ? edgeK.value : forced, alpha), lw);
      const lbl: Label = labels[i] === '' ? { kind: 'none' } : unwrap(label(labels[i]));
      const w: WedgeArtist = { kind: 'wedge', cx: g.cx, cy: g.cy, r: g.r, theta1: g.theta1, theta2: g.theta2, width, face, edge, label: lbl, clip: false, zorder: 1, shift: none };
      this.artists.push(w);
      wedges.push(w);
      if (shadow.kind === 'on') {
        // Shadow(w): (1 − shade)·to_rgb(face) for face and edge, alpha 0.5, the wedge's linewidth, zorder nextafter(1, −inf)
        const rgb = face.kind === 'solid' ? [1, 3, 5].map((j) => parseInt(face.color.hex.slice(j, j + 2), 16) / 255) : [0, 0, 0];
        const dark = unwrap(parseRgb(rgb.map((c) => (1 - shadow.shade) * c), cycle));
        const c: Rgb = { hex: dark.hex, alpha: 0.5 };
        this.artists.push({ kind: 'wedge', cx: g.cx, cy: g.cy, r: g.r, theta1: g.theta1, theta2: g.theta2, width, face: { kind: 'solid', color: c },
          edge: edgeOf({ kind: 'solid', color: c }, lw), label: { kind: 'none' }, clip: false, zorder: 1 - 2 ** -53, shift: some({ oxPt: shadow.ox, oyPt: shadow.oy }) });
      }
    });
    // pie_label(pc, labels, distance=labeldistance, alignment='outer', rotate=rotatelabels, textprops={fontsize: xtick.labelsize, **textprops})
    const texts = labeldistance.kind === 'some'
      ? this.pieTexts(wedges, labels, labeldistance.value, 'outer', rotatelabels, tprops, this.theme.xtick.labelSizePt) : [];
    // pie_label(pc, [autopct % (100·frac)], distance=pctdistance, alignment='center', textprops=textprops) at font.size
    const autotexts = autopct.kind === 'none' ? [] : this.pieTexts(wedges, Array.from(fracs, (f) => {
      const pct = 100.0 * f;
      return autopct.kind === 'format' ? unwrap(pyPercentFormat(autopct.fmt, pct)) : str(autopct.fn(pct));
    }), pctdistance, 'center', false, tprops, this.theme.font.sizePt);
    // set(frame_on=False, xticks=[], yticks=[], xlim=center ± 1.25, ylim=…)
    this.frameOn = false;
    this.xaxis.ticks = { kind: 'fixed', locs: [] };
    this.yaxis.ticks = { kind: 'fixed', locs: [] };
    this.set_xlim(-1.25 + center[0], 1.25 + center[0]);
    this.set_ylim(-1.25 + center[1], 1.25 + center[1]);
    return { wedges, texts, autotexts, values: x, fracs, dtype: isIntegerData(xRaw) ? 'int' : 'float', normalize };
  }

  /**
   * pie_label(container, labels, { distance, textprops, rotate, alignment }) — Axes.pie_label (matplotlib 3.11): one Text
   * per wedge of a pie() container, at distance·r along the wedge's bisector (distance > 1 is outside the pie). labels is
   * a list of strings, one per wedge, or a str.format template with {absval} (the value) and {frac} (its fraction)
   * fields, such as '{absval:d} ({frac:.0%})'. alignment 'outer' aligns each text away from the centre, 'center' centres it,
   * 'auto' (the default) is 'outer' when distance > 1; rotate turns each text to its wedge's angle. textprops
   * { fontsize|size, color|c, fontweight|weight } style the new texts only, so labels outside and percentages inside a
   * pie can differ. {absval} formats as numpy would for pie's x: a plain array of whole numbers is int64 ('10', and
   * '{absval:d}' works), because JS has no 10.0 literal; pass x as a Float64Array for float64 ('10.0', and '{absval:d}'
   * throws, as Python does). Returns the new texts. Unlike matplotlib's PieContainer.add_texts, the container's texts
   * and autotexts are unchanged.
   */
  pie_label(container: PieResult, labels: unknown, kwargs: Kwargs = {}): readonly TextArtist[] {
    arity('pie_label', arguments.length, 2, true);
    const kw = new KwReader(kwargs, 'pie_label');
    const distance = kw.read(['distance'], num('distance'), () => 0.6);
    const textprops = kw.read(['textprops'], (v) => (isNullish(v) ? ok({}) : propsDict('textprops')(v)), (): Kwargs => ({}));
    const rotate = kw.read(['rotate'], bool('rotate'), () => false);
    const alignmentK = kw.read(['alignment'], oneOf('alignment', ['center', 'outer', 'auto'] as const), (): 'center' | 'outer' | 'auto' => 'auto');
    kw.done();
    if (!isPlainObject(container) || !Array.isArray(container.wedges) || !(container.values instanceof Float64Array)) {
      throw new TypeError('pie_label: container must be the PieContainer returned by pie()');
    }
    const alignment = alignmentK === 'auto' ? (distance > 1 ? 'outer' : 'center') : alignmentK;
    const tprops = this.pieTextProps(textprops);
    const n = container.wedges.length;
    let strings: readonly string[];
    if (typeof labels === 'string') {
      const fracType = container.normalize ? 'float' : container.dtype;
      strings = Array.from({ length: Math.min(n, container.values.length) }, (_, i) => unwrap(pyStrFormat(labels, {
        absval: { kind: container.dtype, value: container.values[i] },
        frac: { kind: fracType, value: container.fracs[i] },
      })));
    } else if (Array.isArray(labels)) {
      if (labels.length !== n) throw new Error(`The number of labels (${labels.length}) must match the number of wedges (${n})`);
      strings = labels.map((l: unknown) => (isNullish(l) ? '' : str(l)));
    } else {
      throw new TypeError('pie_label: labels must be a list of str or a format string');
    }
    return this.pieTexts(container.wedges, strings, distance, alignment, rotate, tprops, this.theme.font.sizePt);
  }

  /** Text.set(**textprops) for pie and pie_label texts: fontsize|size, color|c, fontweight|weight; other keys throw. */
  private pieTextProps(textprops: Kwargs): PieTextProps {
    const tp = new KwReader(textprops, 'Text.set');
    const size = tp.read(['fontsize', 'size'], (v) => mapResult(parseFontSize(v, this.theme.font.sizePt), (s): Option<number> => some(s)), (): Option<number> => none);
    const color = tp.read(['color', 'c'], (v) => mapResult(parseRgb(v, this.theme.axes.cycle), (c): Option<Rgb> => some(c)), (): Option<Rgb> => none);
    const weight = tp.read(['fontweight', 'weight'], (v) => mapResult(weightOf(v), (w): Option<number> => some(w)), (): Option<number> => none);
    tp.done();
    return { size, color, weight };
  }

  /** pie_label's loop: ax.text(x, y, label, clip_on=False, rotation, ha, va) per wedge at distance·r, then Text.set(**textprops). */
  private pieTexts(wedges: readonly PieWedge[], labels: readonly string[], distance: number, alignment: 'outer' | 'center',
                   rotate: boolean, props: PieTextProps, sizePt: number): TextArtist[] {
    return wedges.slice(0, labels.length).map((w, i) => {
      const at = pieLabelPos(w, distance, alignment, rotate);
      const t: TextArtist = {
        kind: 'text', x: at.x, y: at.y, coords: 'data', text: labels[i],
        sizePt: props.size.kind === 'some' ? props.size.value : sizePt,
        weight: props.weight.kind === 'some' ? props.weight.value : this.theme.font.weight,
        color: props.color.kind === 'some' ? props.color.value : this.theme.text.color,
        ha: at.ha, va: at.va, clip: false, rotation: at.rotation,
      };
      this.artists.push(t);
      return t;
    });
  }

  private parseBins(v: unknown, axis: Axis): Result<Bins> {
    if (typeof v === 'number') return Number.isInteger(v) && v >= 1 ? ok({ kind: 'count', n: v }) : err('`bins` must be positive, when an integer');
    if (typeof v === 'string') {
      for (const e of BIN_ESTIMATORS) if (e === v) return ok({ kind: 'estimator', name: e });
      return err(`'${v}' is not a valid estimator for \`bins\``);
    }
    const s = parseSeries(v, 'bins');
    if (!s.ok) return s;
    return ok({ kind: 'edges', edges: axis.convert(s.value) });
  }

  /**
   * bar(x, height, width?, bottom?, { width, bottom, align, color|facecolor|fc, edgecolor|ec, linewidth|lw, alpha, label, clip_on, zorder })
   * — vertical bars. width and bottom may come positionally, as in matplotlib's bar(x, height, width=0.8, bottom=None); a name
   * given both ways, a third positional, or a non-object where the keyword object goes throws a TypeError.
   */
  bar(x: unknown, height: unknown, ...rest: readonly unknown[]): BarArtist {
    const kw = new KwReader(bindPositional('bar', ['width', 'bottom'], rest), 'bar');
    return this.bars(kw, x, height, 'vertical', kw.get(['width']), kw.get(['bottom']));
  }
  /**
   * barh(y, width, height?, left?, { height, left, align, color|facecolor|fc, edgecolor|ec, linewidth|lw, alpha, label, clip_on, zorder })
   * — horizontal bars; `left` offsets each bar (Gantt and waterfall charts). height and left may come positionally, as in
   * matplotlib's barh(y, width, height=0.8, left=None), with bar()'s TypeErrors.
   */
  barh(y: unknown, width: unknown, ...rest: readonly unknown[]): BarArtist {
    const kw = new KwReader(bindPositional('barh', ['height', 'left'], rest), 'barh');
    return this.bars(kw, y, width, 'horizontal', kw.get(['height']), kw.get(['left']));
  }

  /** thickRaw/baseRaw are bar's width/bottom or barh's height/left, read by the caller so docs/api.md lists each method's own keys. */
  private bars(kw: KwReader, posRaw: unknown, sizeRaw: unknown, o: Orientation, thickRaw: Option<unknown>, baseRaw: Option<unknown>): BarArtist {
    const posAxis = o === 'vertical' ? this.xaxis : this.yaxis;
    const pos = posAxis.convert(unwrap(parseSeries(posRaw, 'x')));
    const n = pos.length;
    const size = unwrap(broadcast(sizeRaw, n, o === 'vertical' ? 'height' : 'width'));
    const thick = thickRaw.kind === 'some' ? unwrap(broadcast(thickRaw.value, n, o === 'vertical' ? 'width' : 'height')) : new Float64Array(n).fill(0.8);
    const base = baseRaw.kind === 'some' ? unwrap(broadcast(baseRaw.value, n, o === 'vertical' ? 'bottom' : 'left')) : new Float64Array(n);
    const align = kw.read(['align'], (v): Result<'center' | 'edge'> => (v === 'center' || v === 'edge' ? ok(v) : err(`align must be 'center' or 'edge'`)), () => 'center');
    // color= is one colour or a list cycled over the bars (bar() chains itertools.cycle over it)
    const paints = (v: unknown): Result<readonly Paint[]> => {
      const one = this.paint(v);
      if (one.ok) return ok([one.value]);
      if (!Array.isArray(v) || v.length === 0) return one;
      const list: Paint[] = [];
      for (const c of v) { const p = this.paint(c); if (!p.ok) return p; list.push(p.value); }
      return ok(list);
    };
    const faceList = kw.read(['color', 'facecolor', 'fc'], paints, (): readonly Paint[] => [{ kind: 'solid', color: this.next('patch') }]);
    const edgePaint0 = kw.read(['edgecolor', 'ec'], this.paint, (): Paint => (this.theme.patch.forceEdge ? { kind: 'solid', color: this.theme.patch.edge } : { kind: 'none' }));
    const lw = kw.read(['linewidth', 'lw'], num('linewidth'), () => this.theme.patch.linewidthPt);
    const alpha = kw.read(['alpha'], (v): Result<Option<number>> => (typeof v === 'number' && v >= 0 && v <= 1 ? ok(some(v)) : err('alpha must be in [0, 1]')), (): Option<number> => none);
    const lbl = kw.read(['label'], label, (): Label => ({ kind: 'none' }));
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    const zorder = kw.read(['zorder'], num('zorder'), () => 1);
    kw.done();
    // Patch.set_alpha replaces the alpha of both face and edge colours
    const withAlpha = (p: Paint): Paint => (p.kind === 'solid' && alpha.kind === 'some' ? { kind: 'solid', color: { hex: p.color.hex, alpha: alpha.value } } : p);
    const faces = Array.from({ length: n }, (_, i) => withAlpha(faceList[i % faceList.length]));
    const face = faces.length > 0 ? faces[0] : withAlpha(faceList[0]);
    const edgePaint = withAlpha(edgePaint0);

    const lo = pos.map((p, i) => (align === 'center' ? p - thick[i] / 2 : p));
    const edge: BarEdge = edgePaint.kind === 'solid' && edgePaint.color.alpha > 0 && lw > 0 ? { kind: 'on', color: edgePaint.color, widthPt: lw } : { kind: 'none' };
    // (x, y) is the corner at the base: vertical bars grow along y from `base`
    const bar: BarArtist = o === 'vertical'
      ? { kind: 'bar', orientation: o, x: lo, y: base, w: thick, h: size, face, faces, edge, label: lbl, clip, sticky: true, legend: 'container', zorder }
      : { kind: 'bar', orientation: o, x: base, y: lo, w: size, h: thick, face, faces, edge, label: lbl, clip, sticky: true, legend: 'container', zorder };
    this.artists.push(bar);
    this.xaxis.request(); this.yaxis.request();
    return bar;
  }

  /**
   * fill_between(x, y1, y2 = 0, where?, interpolate?, step?, { y2, where, interpolate, step, color, facecolor|fc|facecolors,
   * edgecolor|ec|edgecolors, alpha, linewidth|lw|linewidths, linestyle|ls|linestyles|dashes, zorder, label, clip_on }) — a
   * FillBetweenPolyCollection. `where` (booleans, one per x) fills only between x[i] and x[i + 1] where both hold, one polygon
   * per run; `interpolate` ends each run where y1 − y2 crosses 0 rather than at the last x; `step` ('pre' | 'post' | 'mid')
   * fills under a step(…, where=step) line. As on a Collection, `color` sets face and edge, and of color, facecolor and
   * edgecolor the later keyword wins; edgecolor 'face' is the face colour; a linestyle dashes the edge (scaled by the
   * linewidth; 'none' leaves it undashed); zorder defaults to 1. The positionals follow matplotlib's order; one given both
   * ways is a TypeError, a `where` of the wrong length an Error (matplotlib's ValueError).
   */
  fill_between(xRaw: unknown, y1Raw: unknown, ...rest: readonly unknown[]): FillArtist {
    // y2 is optional, so a trailing plain object is the kwargs, as in plot(); y2 may also be a keyword, as in matplotlib
    const kw = new KwReader(bindPositional('fill_between', ['y2', 'where', 'interpolate', 'step'], rest), 'fill_between');
    return this.fillBetween(kw, 'x', xRaw, y1Raw, kw.read(['y2'], (v): Result<unknown> => ok(v), (): unknown => 0));
  }

  /**
   * fill_betweenx(y, x1, x2 = 0, where?, step?, interpolate?, { x2, …fill_between's }) — fill_between across: the area
   * between the curves (x1, y) and (x2, y). Note matplotlib's positional order here: step comes before interpolate.
   */
  fill_betweenx(yRaw: unknown, x1Raw: unknown, ...rest: readonly unknown[]): FillArtist {
    const kw = new KwReader(bindPositional('fill_betweenx', ['x2', 'where', 'step', 'interpolate'], rest), 'fill_betweenx');
    return this.fillBetween(kw, 'y', yRaw, x1Raw, kw.read(['x2'], (v): Result<unknown> => ok(v), (): unknown => 0));
  }

  /** Axes._fill_between_x_or_y: t along `tDir` (x for fill_between), f1 and f2 along the other axis. */
  private fillBetween(kw: KwReader, tDir: 'x' | 'y', tRaw: unknown, f1Raw: unknown, f2Raw: unknown): FillArtist {
    const fn = kw.fn;
    const [tAxis, fAxis] = tDir === 'x' ? [this.xaxis, this.yaxis] : [this.yaxis, this.xaxis];
    const fDir = tDir === 'x' ? 'y' : 'x';
    const whereRaw = kw.get(['where']);
    const interpolate = kw.read(['interpolate'], bool('interpolate'), () => false);
    const step = kw.read(['step'], (v): Result<Option<FillStep>> => (v === 'pre' || v === 'post' || v === 'mid' ? ok(some(v)) : err(`step must be 'pre', 'post' or 'mid', got ${JSON.stringify(v)}`)), (): Option<FillStep> => none);
    const t = tAxis.convert(unwrap(parseSeries(tRaw, tDir)));
    const n = t.length;
    const f1 = typeof f1Raw === 'number' ? new Float64Array(n).fill(f1Raw) : fAxis.convert(unwrap(parseSeries(f1Raw, `${fDir}1`)));
    const f2 = typeof f2Raw === 'number' ? new Float64Array(n).fill(f2Raw) : fAxis.convert(unwrap(parseSeries(f2Raw, `${fDir}2`)));
    if (f1.length !== n || f2.length !== n) throw new RangeError(`${fn}: ${tDir}, ${fDir}1 and ${fDir}2 must have the same length, got ${n}, ${f1.length}, ${f2.length}`);
    // _get_data_mask: np.asarray(where, dtype=bool), the same size as t
    const requested = whereRaw.kind === 'none' ? Array.from({ length: n }, () => true) : parseWhere(whereRaw.value, n, fn, tDir);
    const where = requested.map((on, i) => on && Number.isFinite(t[i]) && Number.isFinite(f1[i]) && Number.isFinite(f2[i]));
    const optPaint = (v: unknown): Result<Option<Paint>> => { const p = this.paint(v); return p.ok ? ok(some(p.value)) : err(p.error); };
    const color = kw.read(['color'], optPaint, (): Option<Paint> => none);
    const facecolor = kw.read(['facecolor', 'fc', 'facecolors'], optPaint, (): Option<Paint> => none);
    const edgecolor = kw.read(['edgecolor', 'ec', 'edgecolors'],
      (v): Result<Option<Paint | 'face'>> => (v === 'face' ? ok(some('face')) : optPaint(v)), (): Option<Paint | 'face'> => none);
    const alpha = kw.read(['alpha'], unitInterval('alpha'), () => -1);
    const lw = kw.read(['linewidth', 'lw', 'linewidths'], num('linewidth'), () => this.theme.patch.linewidthPt);
    // Collection.set_linestyle: 'None', 'none', '' and ' ' are undashed, not invisible (a Patch would hide its edge)
    const edgeStyle = kw.read(['linestyle', 'ls', 'linestyles', 'dashes'], parseLinestyle, (): Option<LineStyle> => some('solid'));
    const zorder = kw.read(['zorder'], num('zorder'), () => 1);
    const lbl = kw.read(['label'], label, (): Label => ({ kind: 'none' }));
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    kw.done();
    // Collection.__init__ applies the keywords in order (Artist._internal_update): set_color sets face and edge, so of color
    // and facecolor (or edgecolor) the one given later wins. Only without color and facecolor does it take the next colour.
    const order = Object.keys(kw.kw).filter((k) => !isNullish(kw.kw[k]));
    const at = (names: readonly string[]): number => Math.max(-1, ...names.map((k) => order.indexOf(k)));
    const iColor = at(['color']), iFace = at(['facecolor', 'fc', 'facecolors']), iEdge = at(['edgecolor', 'ec', 'edgecolors']);
    const face0: Paint = facecolor.kind === 'some' && iFace > iColor ? facecolor.value
      : color.kind === 'some' ? color.value : facecolor.kind === 'some' ? facecolor.value : { kind: 'solid', color: this.next('patch') };
    const withAlpha = (p: Paint): Paint => (p.kind === 'solid' && alpha >= 0 ? { kind: 'solid', color: { hex: p.color.hex, alpha } } : p);
    const face = withAlpha(face0);
    // Collection edgecolor: the later of color= and edgecolor= ('face' is the face colour), else patch.edgecolor when
    // patch.force_edgecolor, else none. An edge with a colour exists even at linewidth 0: it decides Collection.draw's code path.
    const forced: Paint = this.theme.patch.forceEdge ? { kind: 'solid', color: this.theme.patch.edge } : { kind: 'none' };
    const edgeGiven: Option<Paint | 'face'> = edgecolor.kind === 'some' && iEdge > iColor ? edgecolor : color.kind === 'some' ? color : edgecolor;
    const edgeP = edgeGiven.kind === 'none' ? withAlpha(forced) : edgeGiven.value === 'face' ? face : withAlpha(edgeGiven.value);
    const edge: BarEdge = edgeP.kind === 'solid' && edgeP.color.alpha > 0 ? { kind: 'on', color: edgeP.color, widthPt: Math.max(0, lw) } : { kind: 'none' };
    const style: LineStyle = edgeStyle.kind === 'some' ? edgeStyle.value : 'solid';
    const keep = (v: Float64Array): Float64Array => v.filter((_, i) => where[i]);
    // _fix_pts_xy_order: polygons are built along t, then swapped into (x, y) for fill_betweenx
    const polys = fillPolygons(t, f1, f2, where, step, interpolate);
    const fill: FillArtist = {
      kind: 'fill', direction: tDir, t: keep(t), f1: keep(f1), f2: keep(f2),
      polygons: tDir === 'x' ? polys : polys.map((p) => ({ x: p.y, y: p.x })),
      face, edge, edgeStyle: style, legendEdgeStyle: this.collectionDashes(style, Math.max(0, lw)), zorder, label: lbl, clip,
    };
    this.artists.push(fill);
    this.xaxis.request(); this.yaxis.request();
    return fill;
  }

  /**
   * Collection.get_linestyles()[0] as a dash tuple: the pattern already scaled by the linewidth (_bcast_lwls). The
   * legend's Rectangle takes it through Patch.set_linestyle, which scales it by the linewidth once more
   * (HandlerPolyCollection._update_prop), so a legend handle's dashes grow with lw² where the collection's grow with lw.
   */
  private collectionDashes(style: LineStyle, lw: number): LineStyle {
    const scale = this.theme.lines.scaleDashes ? lw : 1;
    const pattern = (seq: readonly number[], offset: number): LineStyle => ({ kind: 'dashes', offset: offset * scale, onoff: some(seq.map((d) => d * scale)) });
    if (typeof style !== 'string') return style.onoff.kind === 'some' ? pattern(style.onoff.value, style.offset) : style;
    switch (style) {
      case 'solid': return 'solid';
      case 'dashed': return pattern(this.theme.lines.patterns.dashed, 0);
      case 'dashdot': return pattern(this.theme.lines.patterns.dashdot, 0);
      case 'dotted': return pattern(this.theme.lines.patterns.dotted, 0);
      default: return assertNever(style);
    }
  }

  /** The transform tokens text() understands, named as in matplotlib. */
  get transData(): TransformRef { return { kind: 'transform', coords: 'data' }; }
  /** Axes-fraction coordinates for text(): (0, 0) bottom left, (1, 1) top right. */
  get transAxes(): TransformRef { return { kind: 'transform', coords: 'axes' }; }

  /** text(x, y, s, { transform, color, fontsize, ha, va }) — data coordinates unless transform: ax.transAxes. */
  text(xRaw: unknown, yRaw: unknown, s: unknown, ...rest: readonly unknown[]): TextArtist {
    const kw = new KwReader(withFontdict('text', bindPositional('text', ['fontdict'], rest)), 'text');
    const coords = kw.read(['transform'], (v): Result<TextCoords> => (isPlainObject(v) && prop(v, 'kind').kind === 'some' && (prop(v, 'coords').kind === 'some')
      ? parseCoords(prop(v, 'coords')) : err('transform must be ax.transData or ax.transAxes')), (): TextCoords => 'data');
    const color = kw.read(['color', 'c'], (v) => parseRgb(v, this.theme.axes.cycle), () => this.theme.text.color);
    const sizePt = kw.read(['fontsize', 'size'], (v) => parseFontSize(v, this.theme.font.sizePt), () => this.theme.font.sizePt);
    const ha = kw.read(['ha', 'horizontalalignment'], parseHAlign, (): HAlign => 'left');
    const va = kw.read(['va', 'verticalalignment'], parseVAlign, (): VAlign => 'baseline');
    const weight = kw.read(['fontweight', 'weight'], weightOf, () => this.theme.font.weight);
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    kw.done();
    // data coordinates go through the axis converter (a Date, a category name); axes coordinates are plain fractions
    const at = (v: unknown, axis: Axis, name: string): number => (coords === 'axes'
      ? (typeof v === 'number' ? v : unwrap(err<number>(`text: ${name} must be a number in axes coordinates`)))
      : unwrap(axis.position(v, `text: ${name}`)));
    const t: TextArtist = { kind: 'text', x: at(xRaw, this.xaxis, 'x'), y: at(yRaw, this.yaxis, 'y'), coords, text: str(s), sizePt, weight, color, ha, va, clip, rotation: 0 };
    this.artists.push(t);
    return t;
  }

  /**
   * Annotation's arrowprops: without 'arrowstyle' the YAArrow keys (width, headwidth, headlength, shrink); with one a
   * FancyArrowPatch's (arrowstyle, connectionstyle, relpos, shrinkA, shrinkB, mutation_scale). Either way the Patch
   * colours: patch.facecolor (C0) and patch.edgecolor, which 'color' overrides and the fc / ec aliases override in
   * turn (Patch.__init__ then Artist.set), with alpha replacing both colours' alpha; linewidth / lw in pt.
   */
  private arrowOf(v: Readonly<Record<string, unknown>>): AnnotationArrow {
    const styled = prop(v, 'arrowstyle').kind === 'some';
    const common = ['color', 'facecolor', 'fc', 'edgecolor', 'ec', 'linewidth', 'lw'];
    const own = styled ? ['arrowstyle', 'connectionstyle', 'relpos', 'shrinkA', 'shrinkB', 'mutation_scale', 'alpha'] : ['width', 'headwidth', 'headlength', 'shrink'];
    const known = new Set([...common, ...own]);
    const extra = Object.keys(v).filter((key) => !known.has(key));
    if (extra.length > 0) {
      throw new TypeError(styled ? `annotate: arrowprops with an arrowstyle does not take '${extra[0]}' (supported: ${[...own, ...common].join(', ')})`
        : `unsupported arrowprops: ${extra.join(', ')}`);
    }
    const numOr = (key: string, d: number): number => { const p = prop(v, key); return p.kind === 'some' ? unwrap(num(key)(p.value)) : d; };
    const paintOpt = (key: string): Option<Paint> => { const p = prop(v, key); return p.kind === 'some' ? some(unwrap(parsePaint(p.value, this.theme.axes.cycle))) : none; };
    const color = paintOpt('color');
    const face0 = firstPaint(paintOpt('fc'), color, paintOpt('facecolor'));
    const edge0 = firstPaint(paintOpt('ec'), color, paintOpt('edgecolor'));
    // to_rgba(c, alpha): alpha replaces a colour's own; 'none' stays transparent
    const alpha = prop(v, 'alpha').kind === 'some' ? some(numOr('alpha', 1)) : none;
    const withAlpha = (c: Paint): Paint => (alpha.kind === 'some' && c.kind === 'solid' ? { kind: 'solid', color: { hex: c.color.hex, alpha: alpha.value } } : c);
    const face = withAlpha(face0.kind === 'some' ? face0.value : { kind: 'solid', color: this.theme.axes.cycle[0] });
    const edge = withAlpha(edge0.kind === 'some' ? edge0.value : { kind: 'solid', color: unwrap(parseRgb('black', this.theme.axes.cycle)) });
    const linewidthPt = numOr(prop(v, 'lw').kind === 'some' ? 'lw' : 'linewidth', 1);
    if (!styled) {
      // Annotation.update_positions: width 4, headwidth 12, headlength 12, shrink 0 (all pt but shrink)
      return { kind: 'yaarrow', face, edge, linewidthPt, widthPt: numOr('width', 4), headLengthPt: numOr('headlength', 12),
               headWidthPt: numOr('headwidth', 12), shrink: numOr('shrink', 0) };
    }
    const strOf = (key: string, d: string): string => {
      const p = prop(v, key);
      if (p.kind === 'none') return d;
      if (typeof p.value !== 'string') throw new TypeError(`annotate: arrowprops.${key} must be a style string such as ${JSON.stringify(d)}`);
      return p.value;
    };
    const relposP = prop(v, 'relpos');
    const relpos = ((): readonly [number, number] => {
      if (relposP.kind === 'none') return [0.5, 0.5];   // Annotation.__init__: arrowprops.pop("relpos", (0.5, 0.5))
      const r = relposP.value;
      if (!Array.isArray(r) || r.length !== 2 || typeof r[0] !== 'number' || typeof r[1] !== 'number') throw new TypeError('annotate: arrowprops.relpos must be [x, y] fractions of the text box');
      return [r[0], r[1]];
    })();
    const ms = prop(v, 'mutation_scale').kind === 'some' ? some(numOr('mutation_scale', 1)) : none;
    return {
      kind: 'styled', face, edge, linewidthPt, style: parseArrowStyle(strOf('arrowstyle', '-')), rad: parseConnectionStyle(strOf('connectionstyle', 'arc3')),
      relpos, shrinkAPt: numOr('shrinkA', 2), shrinkBPt: numOr('shrinkB', 2), mutationPt: ms,
    };
  }

  /** annotate(text, xy, { xytext, xycoords, textcoords, arrowprops, ha, va, color, fontsize, fontweight, clip_on }) — coords are 'data' or '<figure|axes> <fraction|points|pixels|fontsize>', and textcoords may also be 'offset <points|pixels|fontsize>' from xy; either may be an [x, y] pair of systems, one per axis. In 'data' coordinates a value may be a Date or a category name. arrowprops without 'arrowstyle' take width, headwidth, headlength, shrink; with one ('-', '->', '-|>', '<-', '<->', '<|-', '<|-|>', ']-', '-[', ']-[', '|-|', ']->', '<-[', 'simple', 'fancy', 'wedge', each optionally ',key=value,...') they take connectionstyle ('arc3[,rad=r]'), relpos, shrinkA, shrinkB, mutation_scale and alpha; both take color, facecolor/fc, edgecolor/ec, linewidth/lw. */
  annotate(text: unknown, xy: unknown, ...rest: readonly unknown[]): AnnotationArtist {
    // annotate(text, xy, xytext, xycoords, textcoords, arrowprops, annotation_clip): an object in the arrowprops slot is arrowprops
    const kw = new KwReader(bindPositional('annotate', ['xytext', 'xycoords', 'textcoords', 'arrowprops', 'annotation_clip'], rest, 'arrowprops'), 'annotate');
    const xytextV = kw.get(['xytext']);
    const xycoords = kw.read(['xycoords'], (v) => parseAnnotationCoords(v, 'xycoords'), (): AnnotationCoordPair => ({ x: { kind: 'data' }, y: { kind: 'data' }, pair: false }));
    const textcoords = kw.read(['textcoords'], (v) => parseAnnotationCoords(v, 'textcoords'), () => xycoords);
    type Arrow = AnnotationArtist['arrow'];
    const arrow = kw.read(['arrowprops'], (v): Result<Arrow> => (isPlainObject(v) ? ok(some(this.arrowOf(v))) : err('arrowprops must be an object')), (): Arrow => none);
    const color = kw.read(['color', 'c'], (v) => parseRgb(v, this.theme.axes.cycle), () => this.theme.text.color);
    const sizePt = kw.read(['fontsize', 'size'], (v) => parseFontSize(v, this.theme.font.sizePt), () => this.theme.font.sizePt);
    const weight = kw.read(['fontweight', 'weight'], weightOf, () => this.theme.font.weight);
    const ha = kw.read(['ha', 'horizontalalignment'], parseHAlign, (): HAlign => 'left');
    const va = kw.read(['va', 'verticalalignment'], parseVAlign, (): VAlign => 'baseline');
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => false);   // matplotlib default: annotations are not clipped
    kw.done();
    // _AnnotationBase._get_xy: a value in 'data' coordinates goes through its axis' converter (a Date on a date axis,
    // a category name); every other coordinate system takes plain numbers. Each axis follows its own system.
    const point = (v: unknown, c: AnnotationCoordPair, name: 'xy' | 'xytext'): readonly [number, number] => {
      if (!Array.isArray(v) || v.length !== 2) throw new TypeError(`annotate: ${name} must be [x, y]`);
      const [x, y]: readonly unknown[] = v;
      return [annotationValue(x, c.x, this.xaxis, `${name}[0]`), annotationValue(y, c.y, this.yaxis, `${name}[1]`)];
    };
    const xyOk = point(xy, xycoords, 'xy');
    const xytextOk = xytextV.kind === 'some' ? point(xytextV.value, textcoords, 'xytext') : xyOk;
    const a: AnnotationArtist = {
      kind: 'annotation', x: xyOk[0], y: xyOk[1], xycoords,
      tx: xytextOk[0], ty: xytextOk[1], textcoords, text: str(text),
      sizePt, weight, color, ha, va,
      arrow,
      clip,
    };
    this.artists.push(a);
    return a;
  }

  /**
   * imshow(Z, { cmap, norm, vmin, vmax, origin, extent, interpolation, aspect, alpha })
   * — display a 2-D array as an image. Default interpolation is 'auto' (nearest when
   * zoomed in, hanning when downsampling). Sets aspect to 'equal' unless overridden.
   */
  imshow(Z: unknown, ...rest: readonly unknown[]): ImageArtist {
    const kw = new KwReader(bindPositional('imshow', ['cmap', 'norm'], rest), 'imshow');
    const { values, rows, cols, channels } = parseImageGrid(Z);
    const cmap = kw.read(['cmap'], parseColormap, () => unwrap(parseColormap('viridis')));
    const vminO = kw.read(['vmin'], (v): Result<Option<number>> => (typeof v === 'number' && Number.isFinite(v) ? ok(some(v)) : err('vmin must be a number')), (): Option<number> => none);
    const vmaxO = kw.read(['vmax'], (v): Result<Option<number>> => (typeof v === 'number' && Number.isFinite(v) ? ok(some(v)) : err('vmax must be a number')), (): Option<number> => none);
    const normKw = kw.read(['norm'], (v): Result<Option<unknown>> => ok(some(v)), (): Option<unknown> => none);
    const normParsed = unwrap(parseNormKw({ vmin: vminO, vmax: vmaxO, norm: normKw }));
    const norm = resolveNorm(normParsed, values);
    const origin = kw.read(['origin'], (v): Result<'upper' | 'lower'> => (v === 'upper' || v === 'lower' ? ok(v) : err("origin must be 'upper' or 'lower'")), () => 'upper' as const);
    const interp = kw.read(['interpolation'], (v): Result<ImageArtist['interpolation']> => {
      if (v === 'nearest' || v === 'none' || v === 'antialiased' || v === 'auto' || v === 'hanning' || v === 'bilinear') return ok(v);
      return err("interpolation must be 'nearest'|'none'|'antialiased'|'auto'|'hanning'|'bilinear'");
    }, () => 'auto' as const);
    const extent = kw.read(['extent'], (v): Result<readonly [number, number, number, number]> => {
      if (!Array.isArray(v) || v.length !== 4 || !v.every(Number.isFinite)) return err('extent must be [left, right, bottom, top]');
      return ok([Number(v[0]), Number(v[1]), Number(v[2]), Number(v[3])]);
    }, () => (origin === 'upper'
      ? [-0.5, cols - 0.5, rows - 0.5, -0.5] as const
      : [-0.5, cols - 0.5, -0.5, rows - 0.5] as const));
    const alpha = kw.read(['alpha'], (v): Result<number> => (typeof v === 'number' && v >= 0 && v <= 1 ? ok(v) : err('alpha must be in [0, 1]')), () => 1);
    const aspect = kw.read(['aspect'], (v): Result<unknown> => ok(v), (): unknown => 'equal');
    const lbl = kw.read(['label'], label, (): Label => ({ kind: 'none' }));
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    const zorder = kw.read(['zorder'], num('zorder'), () => 0);
    kw.done();
    if (aspect === 'equal' || aspect === 'auto' || (typeof aspect === 'number' && aspect > 0)) this.set_aspect(aspect);
    else this.set_aspect('equal');
    const im: ImageArtist = {
      kind: 'image', values, rows, cols, channels, cmapName: cmap.name, vmin: norm.vmin, vmax: norm.vmax,
      normKind: norm.kind, norm,
      extent, origin, interpolation: interp, alpha, label: lbl, clip, zorder,
    };
    this.artists.push(im);
    this.xaxis.request(); this.yaxis.request();
    this.set_xlim(extent[0], extent[1]);
    this.set_ylim(extent[2], extent[3]);
    return im;
  }

  /**
   * scatter(x, y, { s, c, marker, cmap, norm, vmin, vmax, alpha, edgecolors, linewidths, zorder, clip_on })
   * — PathCollection. A numeric `c` array with `cmap` (default viridis) maps through Normalize(vmin, vmax).
   */
  scatter(xRaw: unknown, yRaw: unknown, ...rest: readonly unknown[]): ScatterArtist {
    const kw = new KwReader(bindPositional('scatter', ['s', 'c'], rest), 'scatter');
    const xs = this.xaxis.convert(unwrap(parseSeries(xRaw, 'x')));
    const ys = this.yaxis.convert(unwrap(parseSeries(yRaw, 'y')));
    if (xs.length !== ys.length) throw new RangeError(`scatter: x and y must have the same length, got ${xs.length} and ${ys.length}`);
    const n = xs.length;
    const sizes = kw.read(['s'], (v): Result<Float64Array> => {
      const p = parseSeries(v, 's');
      if (!p.ok) return p;
      if (p.value.kind !== 'numeric') return err('s must be numeric');
      const vals = p.value.values;
      return vals.length === 1 || vals.length === n ? ok(vals) : err(`s has ${vals.length} values, expected 1 or ${n}`);
    }, () => Float64Array.of(36));
    const marker = kw.read(['marker'], parseMarker, () => unwrap(parseMarker('o')));
    const alpha = kw.read(['alpha'], (v): Result<Option<number>> => (typeof v === 'number' && v >= 0 && v <= 1 ? ok(some(v)) : err('alpha must be in [0, 1]')), (): Option<number> => none);
    const parsePaintOrList = (v: unknown): Result<readonly Paint[]> => {
      const one = this.paint(v);
      if (one.ok) return ok([one.value]);
      if (!Array.isArray(v) || v.length === 0) return one;
      const out: Paint[] = [];
      for (const c of v) { const p = this.paint(c); if (!p.ok) return p; out.push(p.value); }
      return ok(out);
    };
    // c / color: a colour, a list of colours, or a numeric array (ScalarMappable)
    const cRaw = kw.get(['c', 'color']);
    const isScalar = !isGiven(prop(kw.kw, 'color')) || isNullish(kw.kw['color']);
    const cmap = kw.read(['cmap'], parseColormap, () => unwrap(parseColormap('viridis')));
    const vmin = kw.read(['vmin'], (v): Result<Option<number>> => (typeof v === 'number' && Number.isFinite(v) ? ok(some(v)) : err('vmin must be a number')), (): Option<number> => none);
    const vmax = kw.read(['vmax'], (v): Result<Option<number>> => (typeof v === 'number' && Number.isFinite(v) ? ok(some(v)) : err('vmax must be a number')), (): Option<number> => none);
    const normKw = kw.read(['norm'], (v): Result<Option<unknown>> => ok(some(v)), (): Option<unknown> => none);
    let colorList0: readonly Paint[];
    let mappable: ScatterArtist['mappable'] = none;
    // Only c accepts scalar data. A single RGB(A) tuple passed as color always means paint,
    // including when its length matches the point count.
    const raw = cRaw.kind === 'some' ? cRaw.value : [];
    const c = raw instanceof Float64Array || isNumericTypedArray(raw) ? Array.from(raw) : raw;
    const scalar = isScalar && Array.isArray(c) && c.length > 0 && c.every((x) => typeof x === 'number' || isNullish(x))
      && (c.length === n || (c.length !== 3 && c.length !== 4));
    const values = scalar ? Float64Array.from(c, (v) => isNullish(v) ? NaN : Number(v)) : new Float64Array(0);
    if (scalar && values.length !== 1 && values.length !== n) throw new Error(`c has ${values.length} values, expected 1 or ${n}`);
    const coords = scatterOffsets(xs, ys, sizes, values);
    if (scalar) {
      const norm = resolveNorm(unwrap(parseNormKw({ vmin, vmax, norm: normKw })), values);
      colorList0 = mapPaints(cmap, applyNorm(norm, values, new Float64Array(values.length)));
      const remap = norm.kind === 'linear' && norm.vmin === norm.vmax ? some({ values, alpha }) : none;
      mappable = some({ cmapName: cmap.name, vmin: norm.vmin, vmax: norm.vmax, normKind: norm.kind, norm, remap });
    } else if (cRaw.kind === 'some') {
      colorList0 = unwrap(parsePaintOrList(c));
      if (colorList0.length !== 1 && colorList0.length !== n) throw new RangeError(`scatter: expected 1 or ${n} colors`);
      // cmap/norm/vmin/vmax with a colour c are accepted (matplotlib stores them) but do not colour the faces
    } else {
      colorList0 = [{ kind: 'solid', color: this.next('patch') }];
    }
    const se = this.theme.scatterEdge;
    const edgecolorsGiven = kw.read(['edgecolors', 'edgecolor'], (v) => (v === 'face' ? ok(colorList0) : parsePaintOrList(v)), (): readonly Paint[] => (se.kind === 'face' ? colorList0 : [se.paint]));
    const filled = MARKERS[marker.kind === 'some' ? marker.value : 'o'].filled;
    const edgecolorsList = filled ? edgecolorsGiven : colorList0;
    const linewidths = kw.read(['linewidths', 'linewidth', 'lw'], num('linewidths'), () => (filled ? this.theme.patch.linewidthPt : this.theme.lines.widthPt));
    const lbl = kw.read(['label'], label, (): Label => ({ kind: 'none' }));
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    const zorder = kw.read(['zorder'], num('zorder'), () => 1);
    kw.done();
    const faces = scatterPaints(colorList0, alpha);
    const edges = edgecolorsList === colorList0 ? faces : scatterPaints(edgecolorsList, alpha);
    const collection = { sizesPt2: sizes, faces, edges };
    const sc: ScatterArtist = { kind: 'scatter', ...coords, shape: marker.kind === 'some' ? marker.value : 'o', edgeWidthPt: linewidths, label: lbl, clip, collection, zorder, mappable };
    this.artists.push(sc);
    this.xaxis.request(); this.yaxis.request();
    return sc;
  }

  /** axvspan(xmin, xmax, { ymin, ymax, color, facecolor|fc, edgecolor|ec, linewidth|lw, linestyle|ls, alpha, label, clip_on, zorder }) — a
   *  Rectangle from data x xmin to xmax over axes-fraction y ymin to ymax. linestyle dashes the edge (scaled by linewidth, as
   *  Patch's are; 'None' draws no edge); zorder defaults to 1, as patches'. A labelled span is a legend child, as in matplotlib. */
  axvspan(xmin: unknown, xmax: unknown, ...rest: readonly unknown[]): SpanArtist {
    const kw = new KwReader(bindPositional('axvspan', ['ymin', 'ymax'], rest), 'axvspan');
    const x0 = unwrap(parseSeries([xmin], 'xmin')); const x1 = unwrap(parseSeries([xmax], 'xmax'));
    const ymin = kw.read(['ymin'], num('ymin'), () => 0); const ymax = kw.read(['ymax'], num('ymax'), () => 1);
    // Patch semantics: 'color' sets both face and edge colour.
    const both = kw.read(['color'], (v) => this.paint(v).ok ? ok(some(unwrap(this.paint(v)))) : err('bad color'), (): Option<Paint> => none);
    const face0 = kw.read(['facecolor', 'fc'], this.paint, (): Paint => (both.kind === 'some' ? both.value : { kind: 'solid', color: this.next('patch') }));
    const ec = kw.read(['edgecolor', 'ec'], this.paint, (): Paint => (both.kind === 'some' ? both.value : { kind: 'none' }));
    const lw = kw.read(['linewidth', 'lw'], num('linewidth'), () => this.theme.patch.linewidthPt);
    const alpha = kw.read(['alpha'], unitInterval('alpha'), () => -1);
    const lbl = kw.read(['label'], label, (): Label => ({ kind: 'none' }));
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    const edgeStyle = kw.read(['linestyle', 'ls'], parseLinestyle, (): Option<LineStyle> => some('solid'));
    const zorder = kw.read(['zorder'], num('zorder'), () => 1);
    kw.done();
    const withAlpha = (p: Paint): Paint => (p.kind === 'solid' && alpha >= 0 ? { kind: 'solid', color: { hex: p.color.hex, alpha } } : p);
    const face = withAlpha(face0);
    let edgeColor = ec.kind === 'solid' ? ec.color : { hex: '#000000', alpha: 0 };
    if (ec.kind === 'solid') { const ea = withAlpha(ec); if (ea.kind === 'solid') edgeColor = ea.color; }
    const edge: BarEdge = ec.kind === 'solid' && lw > 0 ? { kind: 'on', color: edgeColor, widthPt: lw } : { kind: 'none' };
    const sp: SpanArtist = { kind: 'span', orientation: 'vertical', a0: this.xaxis.convert(x0)[0], a1: this.xaxis.convert(x1)[0], f0: ymin, f1: ymax, face, edge, label: lbl, clip, edgeStyle, zorder };
    this.artists.push(sp); this.xaxis.request(); return sp;
  }
  /** axhspan(ymin, ymax, { xmin, xmax, …axvspan's }) — axvspan across: data y ymin to ymax over axes-fraction x xmin to xmax. */
  axhspan(ymin: unknown, ymax: unknown, ...rest: readonly unknown[]): SpanArtist {
    const kw = new KwReader(bindPositional('axhspan', ['xmin', 'xmax'], rest), 'axhspan');
    const y0 = unwrap(parseSeries([ymin], 'ymin')); const y1 = unwrap(parseSeries([ymax], 'ymax'));
    const xmin = kw.read(['xmin'], num('xmin'), () => 0); const xmax = kw.read(['xmax'], num('xmax'), () => 1);
    const both = kw.read(['color'], (v) => this.paint(v).ok ? ok(some(unwrap(this.paint(v)))) : err('bad color'), (): Option<Paint> => none);
    const face0 = kw.read(['facecolor', 'fc'], this.paint, (): Paint => (both.kind === 'some' ? both.value : { kind: 'solid', color: this.next('patch') }));
    const ec = kw.read(['edgecolor', 'ec'], this.paint, (): Paint => (both.kind === 'some' ? both.value : { kind: 'none' }));
    const lw = kw.read(['linewidth', 'lw'], num('linewidth'), () => this.theme.patch.linewidthPt);
    const alpha = kw.read(['alpha'], unitInterval('alpha'), () => -1);
    const lbl = kw.read(['label'], label, (): Label => ({ kind: 'none' }));
    const clip = kw.read(['clip_on', 'clipon', 'clip'], bool('clip_on'), () => true);
    const edgeStyle = kw.read(['linestyle', 'ls'], parseLinestyle, (): Option<LineStyle> => some('solid'));
    const zorder = kw.read(['zorder'], num('zorder'), () => 1);
    kw.done();
    const withAlpha = (p: Paint): Paint => (p.kind === 'solid' && alpha >= 0 ? { kind: 'solid', color: { hex: p.color.hex, alpha } } : p);
    const face = withAlpha(face0);
    let edgeColorH = ec.kind === 'solid' ? ec.color : { hex: '#000000', alpha: 0 };
    if (ec.kind === 'solid') { const ea = withAlpha(ec); if (ea.kind === 'solid') edgeColorH = ea.color; }
    const edge: BarEdge = ec.kind === 'solid' && lw > 0 ? { kind: 'on', color: edgeColorH, widthPt: lw } : { kind: 'none' };
    const sp: SpanArtist = { kind: 'span', orientation: 'horizontal', a0: this.yaxis.convert(y0)[0], a1: this.yaxis.convert(y1)[0], f0: xmin, f1: xmax, face, edge, label: lbl, clip, edgeStyle, zorder };
    this.artists.push(sp); this.yaxis.request(); return sp;
  }

  /** set_axis_off() — Axes.set_axis_off: no x and y Axis (ticks, tick labels, axis labels, offset text, grid), axes patch or spines.
   *  Artists, titles and the legend still draw, and tight_layout leaves the axis decorations out. */
  set_axis_off(): this { arity('set_axis_off', arguments.length, 0, false); this.axisOn = false; return this; }
  /** set_axis_on() — Axes.set_axis_on: undo set_axis_off(). */
  set_axis_on(): this { arity('set_axis_on', arguments.length, 0, false); this.axisOn = true; return this; }
  /**
   * axis(arg?, { xmin, xmax, ymin, ymax }) — Axes.axis: 'off' / false is set_axis_off(), 'on' / true set_axis_on(); [xmin, xmax,
   * ymin, ymax] sets both view limits, as do the keywords (each pair only when given). Returns [xmin, xmax, ymin, ymax], the view
   * limits after it. The other options ('equal', 'tight', 'scaled', 'auto', 'image', 'square') are not supported and throw.
   */
  axis(...argAndKwargs: readonly unknown[]): readonly [number, number, number, number] {
    // axis(arg=None, /, **kwargs): arg is positional-only, so it is not a key of the keyword object
    const last = argAndKwargs.length > 0 ? argAndKwargs[argAndKwargs.length - 1] : 0;
    const kwObj: Kwargs = isPlainObject(last) ? last : {};
    const pos = isPlainObject(last) ? argAndKwargs.slice(0, -1) : argAndKwargs;
    if (pos.length > 1) throw new TypeError(`axis() takes at most 1 positional argument and one keyword object, but got ${pos.length} positionals`);
    const arg: Option<unknown> = pos.length === 1 && !isNullish(pos[0]) ? some(pos[0]) : none;
    const kw = new KwReader(kwObj, 'axis');
    const xmin = kw.get(['xmin']), xmax = kw.get(['xmax']), ymin = kw.get(['ymin']), ymax = kw.get(['ymax']);
    kw.done();
    if (arg.kind === 'some' && (isGiven(xmin) || isGiven(xmax) || isGiven(ymin) || isGiven(ymax))) throw new TypeError('axis() got an unexpected keyword argument with a positional limit or option: pass one or the other');
    if (arg.kind === 'some') {
      const a = arg.value;
      if (a === 'off' || a === false) this.axisOn = false;
      else if (a === 'on' || a === true) this.axisOn = true;
      else if (typeof a === 'string') {
        const known = ['equal', 'tight', 'scaled', 'auto', 'image', 'square'];
        throw new Error(known.includes(a) ? `axis('${a}') is not supported in mpl yet` : `Unrecognized string '${a}' to axis; try 'on' or 'off'`);
      } else if (Array.isArray(a) && a.length === 4) {
        this.set_xlim(a[0], a[1]);
        this.set_ylim(a[2], a[3]);
      } else {
        throw new TypeError(`The first argument to axis() must be an array of length 4, a string or a bool, got ${describeArg(a)}`);
      }
    } else if (isGiven(xmin) || isGiven(xmax) || isGiven(ymin) || isGiven(ymax)) {
      // set_xlim(xmin, xmax): a bound left out keeps its current (autoscaled) value
      this.settle();
      const [x0, x1] = viewOf(this.xaxis), [y0, y1] = viewOf(this.yaxis);
      const boundOr = (o: Option<unknown>, d: number, what: string): number => (o.kind === 'some' ? unwrap(num(what)(o.value)) : d);
      if (isGiven(xmin) || isGiven(xmax)) this.set_xlim(boundOr(xmin, x0, 'xmin'), boundOr(xmax, x1, 'xmax'));
      if (isGiven(ymin) || isGiven(ymax)) this.set_ylim(boundOr(ymin, y0, 'ymin'), boundOr(ymax, y1, 'ymax'));
    }
    this.settle();
    const [x0, x1] = viewOf(this.xaxis), [y0, y1] = viewOf(this.yaxis);
    return [x0, x1, y0, y1];
  }
  /**
   * set_title(label, { loc, pad, y, fontdict, fontsize|size, fontweight|weight, color|c }) — Axes.set_title: each
   * loc ('left' | 'center' | 'right', default axes.titlelocation) is its own title, so a left and a right title can
   * sit beside the centred one. Every call resets that title's size and weight to axes.titlesize/titleweight (and its
   * colour to axes.titlecolor unless 'auto'), applies `fontdict`, then the keywords; `pad` (points, default
   * axes.titlepad) moves every title; `y` is the baseline in axes fractions (default 1, the top).
   */
  set_title(s: unknown, ...rest: readonly unknown[]): this {
    // set_title(label, fontdict, loc, pad): a lone trailing object is the keyword object; a fontdict positional needs one after it
    const kw = new KwReader(bindPositional('set_title', ['fontdict', 'loc', 'pad'], rest), 'set_title');
    const loc = kw.read(['loc'], parseHAlign, () => this.theme.axes.titleLoc);
    const padPt = kw.read(['pad'], num('pad'), () => this.theme.axes.titlePadPt);
    const y = kw.read(['y'], num('y'), () => 1);
    const fontdict = kw.read(['fontdict'], (v): Result<Kwargs> => (isPlainObject(v) ? ok(v) : err('fontdict must be an object of text properties')), (): Kwargs => ({}));
    const sizeP = (v: unknown): Result<number> => parseFontSize(v, this.theme.font.sizePt);
    const colorP = (v: unknown): Result<Rgb> => parseRgb(v, this.theme.axes.cycle);
    const sizeKw = kw.read(['fontsize', 'size'], optionOf(sizeP), (): Option<number> => none);
    const weightKw = kw.read(['fontweight', 'weight'], optionOf(weightOf), (): Option<number> => none);
    const colorKw = kw.read(['color', 'c'], optionOf(colorP), (): Option<Rgb> => none);
    kw.done();
    // Text.update(default), then update(fontdict), then the keywords: a keyword wins over the same key in fontdict
    const tc = this.theme.axes.titleColor;
    const fd = new KwReader(fontdict, 'set_title(fontdict)');
    const fromDict = {
      sizePt: fd.read(['fontsize', 'size'], sizeP, () => this.theme.axes.titleSizePt),
      weight: fd.read(['fontweight', 'weight'], weightOf, () => this.theme.font.titleWeight),
      color: fd.read(['color', 'c'], colorP, () => (tc.kind === 'set' ? tc.color : this.titles[loc].color)),
    };
    fd.done();
    const style = { sizePt: orElse(sizeKw, fromDict.sizePt), weight: orElse(weightKw, fromDict.weight), color: orElse(colorKw, fromDict.color) };
    this.titles = { ...this.titles, [loc]: { text: str(s), ...style, y }, padPt };
    return this;
  }
  /** get_title(loc = 'center') — the text of one of the three titles ('' when unset). */
  get_title(loc: unknown = 'center'): string {
    arity('get_title', arguments.length, 1, false);
    return this.titles[unwrap(parseHAlign(loc))].text;
  }
  /**
   * ax.spines[side]: set_visible, set_color, set_linewidth and set_position. set_position takes 'center', 'zero' or
   * [type, amount] with type 'outward' (points; negative moves inward), 'axes' (an axes fraction) or 'data' (a data
   * value), as matplotlib's Spine.set_position; the bottom (left) spine carries the x (y) ticks and their labels along.
   * Anything else throws.
   */
  get spines(): Record<'left' | 'right' | 'top' | 'bottom', {
    set_visible: (v: boolean) => void; set_color: (v: unknown) => void; set_linewidth: (w: number) => void;
    set_position: (pos: unknown) => void;
  }> {
    const api = (side: 'left' | 'right' | 'top' | 'bottom') => ({
      set_visible: oneArg('Spine.set_visible', (v: boolean) => { this.spineOv[side].visible = !!v; }),
      set_color: oneArg('Spine.set_color', (v: unknown) => { this.spineOv[side].color = some(unwrap(parseRgb(v, this.theme.axes.cycle))); }),
      set_linewidth: oneArg('Spine.set_linewidth', (w: number) => { this.spineOv[side].widthPt = some(unwrap(num('linewidth')(w))); }),
      set_position: oneArg('Spine.set_position', (p: unknown) => { this.spineOv[side].position = some(unwrap(parseSpinePosition(p))); }),
    });
    return { left: api('left'), right: api('right'), top: api('top'), bottom: api('bottom') };
  }
  /** Tick parameters: axis {'x','y','both'}, which {'major','minor','both'}, length, width, colors, labelsize, bottom/top/left/right, labelbottom/labelleft, pad, direction. */
  tick_params(kwargs: Kwargs = {}): this {
    arity('tick_params', arguments.length, 0, true);
    const kw = new KwReader(kwargs, 'tick_params');
    const axis = kw.read(['axis'], (v): Result<'both' | 'x' | 'y'> => (v === 'both' || v === 'x' || v === 'y' ? ok(v) : err(`axis must be 'both', 'x' or 'y'`)), () => 'both');
    kw.read(['which'], (v): Result<'both' | 'major' | 'minor'> => (v === 'both' || v === 'major' || v === 'minor' ? ok(v) : err(`which must be 'both'|'major'|'minor'`)), () => 'both');
    const length = kw.get(['length']); const width = kw.get(['width']);
    const colors = kw.get(['colors', 'color']); const labelsize = kw.get(['labelsize']);
    const bottom = kw.get(['bottom']); const top = kw.get(['top']); const left = kw.get(['left']); const right = kw.get(['right']);
    const labelbottom = kw.get(['labelbottom']); const labelleft = kw.get(['labelleft']);
    const pad = kw.get(['pad']); const direction = kw.get(['direction']);
    kw.done();
    const apply = (xy: 'x' | 'y'): void => {
      let tgt: TickTheme = xy === 'x' ? this.tickXOv : this.tickYOv;
      if (length.kind === 'some') { const L = unwrap(num('length')(length.value)); tgt = { ...tgt, sizePt: L, minorSizePt: L }; }
      if (width.kind === 'some') { const W = unwrap(num('width')(width.value)); tgt = { ...tgt, widthPt: W, minorWidthPt: W }; }
      if (colors.kind === 'some') { const c = unwrap(parseRgb(colors.value, this.theme.axes.cycle)); tgt = { ...tgt, color: c, labelColor: c }; }
      if (labelsize.kind === 'some') { const s = unwrap(parseFontSize(labelsize.value, this.theme.font.sizePt)); tgt = { ...tgt, labelSizePt: s }; }
      if (pad.kind === 'some') { const p = unwrap(num('pad')(pad.value)); tgt = { ...tgt, padPt: p, minorPadPt: p }; }
      if (direction.kind === 'some' && (direction.value === 'in' || direction.value === 'out' || direction.value === 'inout')) tgt = { ...tgt, direction: direction.value };
      if (xy === 'x') {
        if (bottom.kind === 'some') tgt = { ...tgt, near: !!bottom.value };
        if (top.kind === 'some') tgt = { ...tgt, far: !!top.value };
        if (labelbottom.kind === 'some') tgt = { ...tgt, labelNear: !!labelbottom.value };
      } else {
        if (left.kind === 'some') tgt = { ...tgt, near: !!left.value };
        if (right.kind === 'some') tgt = { ...tgt, far: !!right.value };
        if (labelleft.kind === 'some') tgt = { ...tgt, labelNear: !!labelleft.value };
      }
      if (xy === 'x') this.tickXOv = tgt; else this.tickYOv = tgt;
    };
    if (axis === 'both' || axis === 'x') apply('x');
    if (axis === 'both' || axis === 'y') apply('y');
    return this;
  }
  /**
   * set_xlabel(label, fontdict?, labelpad?, { fontdict, labelpad, loc, color|c, fontsize|size, fontweight|weight }) — the x axis label;
   * '\n' starts a new line. As in matplotlib the label is one Text, so its properties and labelpad stay for later calls, while
   * loc ('left' | 'center' | 'right', the label's x and ha) is set on every call. fontdict merges under the keywords.
   */
  set_xlabel(s: unknown, ...rest: readonly unknown[]): this { this.xlabel = str(s); this.setLabelStyle('x', rest, 'set_xlabel'); return this; }
  /** set_ylabel(label, fontdict?, labelpad?, { …set_xlabel's, loc: 'bottom' | 'center' | 'top' }) — the y axis label, rotated 90°. */
  set_ylabel(s: unknown, ...rest: readonly unknown[]): this { this.ylabel = str(s); this.setLabelStyle('y', rest, 'set_ylabel'); return this; }
  private labelStyle: { x: AxisLabelStyle; y: AxisLabelStyle } = { x: NO_LABEL_STYLE, y: NO_LABEL_STYLE };
  /** Axis.set_label_text: update the label Text with fontdict then the keywords; labelpad sets Axis.labelpad. */
  private setLabelStyle(a: 'x' | 'y', rest: readonly unknown[], fn: string): void {
    const kw = new KwReader(withFontdict(fn, bindPositional(fn, ['fontdict', 'labelpad'], rest)), fn);
    const padPt = kw.read(['labelpad'], optionOf(num('labelpad')), (): Option<number> => none);
    const locs = a === 'x' ? ['left', 'center', 'right'] as const : ['bottom', 'center', 'top'] as const;
    const loc = kw.read(['loc'], (v): Result<AxisLabelStyle['loc']> => (v === locs[0] ? ok('start') : v === 'center' ? ok('center') : v === locs[2] ? ok('end')
      : err(`${typeof v === 'string' ? `'${v}'` : JSON.stringify(v)} is not a valid value for loc. Supported values are '${locs.join("', '")}'`)), (): AxisLabelStyle['loc'] => 'center');
    const sizePt = kw.read(['fontsize', 'size'], optionOf((v) => parseFontSize(v, this.theme.font.sizePt)), (): Option<number> => none);
    const weight = kw.read(['fontweight', 'weight'], optionOf(weightOf), (): Option<number> => none);
    const color = kw.read(['color', 'c'], optionOf((v) => parseRgb(v, this.theme.axes.cycle)), (): Option<Rgb> => none);
    kw.done();
    const old = this.labelStyle[a];
    this.labelStyle = { ...this.labelStyle, [a]: { sizePt: keepSet(sizePt, old.sizePt), color: keepSet(color, old.color), weight: keepSet(weight, old.weight), padPt: keepSet(padPt, old.padPt), loc } };
  }
  /** set_xlim(lo, hi) or set_xlim([lo, hi]); lo > hi inverts the axis. */
  set_xlim(...args: readonly unknown[]): this { this.xaxis.setLimits(args, 'set_xlim'); return this; }
  /** set_ylim(lo, hi) or set_ylim([lo, hi]); lo > hi inverts the axis (top-down Gantt rows). */
  set_ylim(...args: readonly unknown[]): this { this.yaxis.setLimits(args, 'set_ylim'); return this; }
  /** invert_xaxis(): Axis.set_inverted(!get_inverted()). Swaps the view limits; an autoscaled axis stays autoscaled and inverted. */
  invert_xaxis(): this { arity('invert_xaxis', arguments.length, 0, false); return this.set_xinverted(!this.get_xinverted()); }
  /** invert_yaxis(): Axis.set_inverted(!get_inverted()), e.g. top-down rows. An autoscaled axis stays autoscaled and inverted. */
  invert_yaxis(): this { arity('invert_yaxis', arguments.length, 0, false); return this.set_yinverted(!this.get_yinverted()); }
  /** set_xinverted(inverted): the x view limits sorted high to low (true) or low to high (false). */
  set_xinverted(inverted: unknown): this { arity('set_xinverted', arguments.length, 1, false); this.settle(); this.xaxis.setInverted(unwrap(bool('inverted')(inverted))); return this; }
  /** set_yinverted(inverted): the y view limits sorted high to low (true) or low to high (false). */
  set_yinverted(inverted: unknown): this { arity('set_yinverted', arguments.length, 1, false); this.settle(); this.yaxis.setInverted(unwrap(bool('inverted')(inverted))); return this; }
  /** get_xinverted() / xaxis_inverted(): whether the x view limits run high to low. */
  get_xinverted(): boolean { arity('get_xinverted', arguments.length, 0, false); this.settle(); return this.xaxis.inverted(); }
  /** get_yinverted() / yaxis_inverted(): whether the y view limits run high to low. */
  get_yinverted(): boolean { arity('get_yinverted', arguments.length, 0, false); this.settle(); return this.yaxis.inverted(); }
  xaxis_inverted(): boolean { arity('xaxis_inverted', arguments.length, 0, false); return this.get_xinverted(); }
  yaxis_inverted(): boolean { arity('yaxis_inverted', arguments.length, 0, false); return this.get_yinverted(); }
  /**
   * set_xticks(ticks, labels?, { labels, minor, color|c, fontsize|size, fontweight|weight, rotation, ha, visible }) — fixed
   * major tick locations, and with labels, set_xticklabels(labels, { … }) too, as matplotlib's set_xticks(ticks, labels=None,
   * *, minor=False, **kwargs). labels must match ticks in length (an Error, matplotlib's ValueError); the text keywords need
   * labels (likewise). minor=true is not supported and throws.
   */
  set_xticks(ticks: unknown, ...labelsAndKwargs: readonly unknown[]): this {
    const kw = new KwReader(bindPositional('set_xticks', ['labels'], labelsAndKwargs), 'set_xticks');
    const labels = kw.get(['labels']);
    const minor = kw.read(['minor'], bool('minor'), () => false);
    return this.setTicks('x', ticks, labels, minor, kw, 'set_xticks');
  }
  /** set_yticks(ticks, labels?, { labels, minor, …text }) — set_xticks for the y axis. */
  set_yticks(ticks: unknown, ...labelsAndKwargs: readonly unknown[]): this {
    const kw = new KwReader(bindPositional('set_yticks', ['labels'], labelsAndKwargs), 'set_yticks');
    const labels = kw.get(['labels']);
    const minor = kw.read(['minor'], bool('minor'), () => false);
    return this.setTicks('y', ticks, labels, minor, kw, 'set_yticks');
  }
  /** Axis.set_ticks: the locations, then (labels given) Axis.set_ticklabels with the text keywords. */
  private setTicks(a: 'x' | 'y', t: unknown, labelsRaw: Option<unknown>, minor: boolean, kw: KwReader, fn: string): this {
    if (minor) throw new Error(`${fn}(minor=true) is not supported: mpl has no fixed minor ticks`);
    const style = this.readTextStyle(kw);
    kw.done();
    const ticks = fixedTicks(t);
    if (labelsRaw.kind === 'none') {
      const textKeys = Object.keys(kw.kw).filter((k) => k !== 'minor' && !isNullish(kw.kw[k]));
      if (textKeys.length > 0) {
        throw new Error(`Incorrect use of keyword argument '${textKeys[0]}'. Keyword arguments other than 'minor' modify the text labels and can only be used if 'labels' are passed as well.`);
      }
      (a === 'x' ? this.xaxis : this.yaxis).ticks = ticks;
      return this;
    }
    const labels = fixedLabels(labelsRaw.value);
    // Axis.set_ticklabels on a FixedLocator: one label per location
    if (labels.kind === 'fixed' && ticks.kind === 'fixed' && labels.labels.length !== ticks.locs.length) {
      throw new Error(`The number of FixedLocator locations (${ticks.locs.length}), usually from a call to set_ticks, does not match the number of labels (${labels.labels.length}).`);
    }
    (a === 'x' ? this.xaxis : this.yaxis).ticks = ticks;
    (a === 'x' ? this.xaxis : this.yaxis).labels = labels;
    if (labels.kind === 'fixed') labels.labels.forEach((_, i) => { this.styleTickLabel(a, i, style); });
    return this;
  }
  /** set_xticklabels(labels, { color|c, fontsize|size, fontweight|weight }): the kwargs style every label set here. */
  set_xticklabels(l: unknown, kwargs: Kwargs = {}): this { arity('set_xticklabels', arguments.length, 1, true); return this.setTickLabels('x', l, kwargs, 'set_xticklabels'); }
  /** set_yticklabels(labels, { color|c, fontsize|size, fontweight|weight }): the kwargs style every label set here. */
  set_yticklabels(l: unknown, kwargs: Kwargs = {}): this { arity('set_yticklabels', arguments.length, 1, true); return this.setTickLabels('y', l, kwargs, 'set_yticklabels'); }
  /** The major tick labels as Text handles: get_text(), set_fontweight(), set_color(), set_fontsize(). */
  get_xticklabels(): readonly TickLabelText[] { arity('get_xticklabels', arguments.length, 0, false); return this.tickLabelHandles('x'); }
  /** The major y tick labels as Text handles (see get_xticklabels). */
  get_yticklabels(): readonly TickLabelText[] { arity('get_yticklabels', arguments.length, 0, false); return this.tickLabelHandles('y'); }
  private labelStyles: { x: TickLabelStyles; y: TickLabelStyles } = { x: [], y: [] };
  private setTickLabels(a: 'x' | 'y', l: unknown, kwargs: Kwargs, fn: string): this {
    const labels = fixedLabels(l);
    const kw = new KwReader(kwargs, fn);
    const style = this.readTextStyle(kw);
    kw.done();
    (a === 'x' ? this.xaxis : this.yaxis).labels = labels;
    // Axis.set_ticklabels: kwargs go to each tick's label1 (Text.update), one per label given
    if (labels.kind === 'fixed') labels.labels.forEach((_, i) => { this.styleTickLabel(a, i, style); });
    return this;
  }
  private readTextStyle(kw: KwReader): TickLabelStyle {
    return {
      color: kw.read(['color', 'c'], (v) => { const r = parseRgb(v, this.theme.axes.cycle); return r.ok ? ok(some(r.value)) : r; }, (): Option<Rgb> => none),
      sizePt: kw.read(['fontsize', 'size'], (v) => { const r = parseFontSize(v, this.theme.font.sizePt); return r.ok ? ok(some(r.value)) : r; }, (): Option<number> => none),
      weight: kw.read(['fontweight', 'weight'], (v) => { const r = weightOf(v); return r.ok ? ok(some(r.value)) : r; }, (): Option<number> => none),
      rotation: kw.read(['rotation'], (v) => (typeof v === 'number' && Number.isFinite(v) ? ok(some(v)) : err('rotation must be a finite number of degrees')), (): Option<number> => none),
      ha: kw.read(['ha', 'horizontalalignment'], (v) => (v === 'left' || v === 'center' || v === 'right' ? ok(some(v)) : err(`ha must be 'left', 'center' or 'right'`)), (): Option<HAlign> => none),
      visible: kw.read(['visible'], (v) => (typeof v === 'boolean' ? ok(some(v)) : err('visible must be a boolean')), (): Option<boolean> => none),
    };
  }
  /** Merge `style` into major tick label i (only the properties it sets). */
  private styleTickLabel(a: 'x' | 'y', i: number, style: TickLabelStyle): void {
    const cur = new Map(this.labelStyles[a]);
    const old = lookup(cur, i);
    const empty: TickLabelStyle = { color: none, sizePt: none, weight: none, rotation: none, ha: none, visible: none };
    const base: TickLabelStyle = old.kind === 'some' ? old.value : empty;
    cur.set(i, {
      color: style.color.kind === 'some' ? style.color : base.color,
      sizePt: style.sizePt.kind === 'some' ? style.sizePt : base.sizePt,
      weight: style.weight.kind === 'some' ? style.weight : base.weight,
      rotation: style.rotation.kind === 'some' ? style.rotation : base.rotation,
      ha: style.ha.kind === 'some' ? style.ha : base.ha,
      visible: style.visible.kind === 'some' ? style.visible : base.visible,
    });
    this.labelStyles = { ...this.labelStyles, [a]: [...cur.entries()].toSorted((p, q) => p[0] - q[0]) };
  }
  private tickLabelHandles(a: 'x' | 'y'): readonly TickLabelText[] {
    // Axis.get_majorticklabels updates the ticks first: run the layout to learn the locator's ticks
    this.fig.toScene();
    const i = this.fig.axes.indexOf(this);
    const meta = this.fig.meta[i];
    const texts = a === 'x' ? meta.x.labels : meta.y.labels;
    const one: TickLabelStyle = { color: none, sizePt: none, weight: none, rotation: none, ha: none, visible: none };
    return texts.map((text, j): TickLabelText => ({
      get_text: (...more: readonly unknown[]) => { arity('Text.get_text', more.length, 0, false); return text; },
      set_fontweight: oneArg('Text.set_fontweight', (w: unknown) => { this.styleTickLabel(a, j, { ...one, weight: some(unwrap(weightOf(w))) }); }),
      set_color: oneArg('Text.set_color', (c: unknown) => { this.styleTickLabel(a, j, { ...one, color: some(unwrap(parseRgb(c, this.theme.axes.cycle))) }); }),
      set_fontsize: oneArg('Text.set_fontsize', (s: unknown) => { this.styleTickLabel(a, j, { ...one, sizePt: some(unwrap(parseFontSize(s, this.theme.font.sizePt))) }); }),
      set_rotation: oneArg('Text.set_rotation', (r: unknown) => {
        if (typeof r !== 'number' || !Number.isFinite(r)) throw new TypeError('rotation must be a finite number of degrees');
        this.styleTickLabel(a, j, { ...one, rotation: some(r) });
      }),
      set_ha: oneArg('Text.set_ha', (h: unknown) => {
        if (h !== 'left' && h !== 'center' && h !== 'right') throw new TypeError(`ha must be 'left', 'center' or 'right'`);
        this.styleTickLabel(a, j, { ...one, ha: some(h) });
      }),
      set_visible: oneArg('Text.set_visible', (v: unknown) => {
        if (typeof v !== 'boolean') throw new TypeError('visible must be a boolean');
        this.styleTickLabel(a, j, { ...one, visible: some(v) });
      }),
      set: oneArg('Text.set', (kwargs: Kwargs) => { const kw = new KwReader(kwargs, 'Text.set'); const st = this.readTextStyle(kw); kw.done(); this.styleTickLabel(a, j, st); }),
    }));
  }
  /** grid(visible?, which?, axis?, { visible, which, axis, color|c, linewidth|lw, linestyle|ls, alpha }) — Axes.grid, positionals
   *  in matplotlib's order. As in matplotlib: line kwargs imply visible=True, visible=null toggles, and the line properties
   *  stick to the chosen axes and tick families (major, minor) for later grid() calls. A kwargs object
   *  alone, grid({ ... }), is grid(null, { ... }); grid() with no arguments turns the grid on. */
  grid(...args: readonly unknown[]): this {
    const kw = new KwReader(bindPositional('grid', ['visible', 'which', 'axis'], args), 'grid');
    // visible: a bool sets it; null (or a lone kwargs object) is matplotlib's None
    const visibleKw = kw.get(['visible']);
    const asked: Option<boolean> = args.length === 0 ? some(true) : visibleKw.kind === 'none' ? none : some(unwrap(bool('grid visible')(visibleKw.value)));
    const axis = kw.read(['axis'], (v): Result<GridWhich> => (v === 'both' || v === 'x' || v === 'y' ? ok(v) : err(`grid axis must be 'both', 'x' or 'y'`)), (): GridWhich => 'both');
    const which = kw.read(['which'], (v): Result<'major' | 'minor' | 'both'> => (v === 'major' || v === 'minor' || v === 'both' ? ok(v) : err(`grid which must be 'major', 'minor' or 'both'`)), () => 'major' as const);
    const color = kw.read(['color', 'c'], (v) => parseRgb(v, this.theme.axes.cycle).ok ? ok(some(unwrap(parseRgb(v, this.theme.axes.cycle)))) : err(`grid color: ${JSON.stringify(v)} is not a color`), (): Option<Rgb> => none);
    const widthPt = kw.read(['linewidth', 'lw'], (v) => (typeof v === 'number' && v >= 0 ? ok(some(v)) : err('grid linewidth must be a number >= 0')), (): Option<number> => none);
    const style = kw.read(['linestyle', 'ls'], (v) => { const r = parseLinestyle(v); return r.ok ? ok(some(r.value)) : r; }, (): Option<Option<LineStyle>> => none);
    const alpha = kw.read(['alpha'], (v) => (typeof v === 'number' && v >= 0 && v <= 1 ? ok(some(v)) : err('grid alpha must be in [0, 1]')), (): Option<number> => none);
    kw.done();
    const styled = color.kind === 'some' || widthPt.kind === 'some' || style.kind === 'some' || alpha.kind === 'some';
    // Axis.grid: line properties turn the grid on (visible=False too, with matplotlib's warning)
    if (styled && asked.kind === 'some' && !asked.value) console.warn('UserWarning: First parameter to grid() is false, but line properties are supplied. The grid will be enabled.');
    const on: Option<boolean> = styled ? some(true) : asked;
    // Tick._apply_params: a colour with an alpha channel sets the line alpha unless alpha= is given
    const restyle = (l: GridLines): GridLines => ({
      color: color.kind === 'some' ? color.value : l.color,
      widthPt: widthPt.kind === 'some' ? widthPt.value : l.widthPt,
      style: style.kind === 'some' ? style.value : l.style,
      alpha: alpha.kind === 'some' ? alpha.value : color.kind === 'some' && color.value.alpha < 1 ? color.value.alpha : l.alpha,
    });
    const tick = (t: TickGrid): TickGrid => ({ on: on.kind === 'some' ? on.value : !t.on, lines: restyle(t.lines) });
    const axisGrid = (g: AxisGrid): AxisGrid => ({
      major: which === 'minor' ? g.major : tick(g.major),
      minor: which === 'major' ? g.minor : tick(g.minor),
    });
    const cur = this.grid_;
    this.grid_ = { x: axis === 'y' ? cur.x : axisGrid(cur.x), y: axis === 'x' ? cur.y : axisGrid(cur.y) };
    return this;
  }
  /** legend({ loc, bbox_to_anchor, borderaxespad, ncols|ncol, frameon, fontsize, scatterpoints, scatteryoffsets, markerscale }) — entries come from artists with a label; a scatter's entry draws scatterpoints markers (rc legend.scatterpoints) sized from its sizes, and markerscale (rc legend.markerscale) scales every entry's markers.
   *  bbox_to_anchor is [x, y] or [x, y, width, height] in axes fractions: loc then places the legend's loc corner (or edge, or centre) at that point, or inside that box, borderaxespad (rc legend.borderaxespad, in font sizes) in from it; { loc: 'lower left', bbox_to_anchor: [0, 1.02], ncols: 3 } is a row above the axes, { loc: 'upper left', bbox_to_anchor: [1.02, 1], borderaxespad: 0 } a column to the right. */
  legend(kwargs: Kwargs = {}): this {
    arity('legend', arguments.length, 0, true);
    const L = this.theme.legend;
    const kw = new KwReader(kwargs, 'legend');
    this.legendSpec = {
      kind: 'on',
      loc: kw.read(['loc'], parseLegendLoc, () => L.loc),
      ncols: kw.read(['ncols', 'ncol'], (v) => (Number.isInteger(v) && Number(v) >= 1 ? ok(Number(v)) : err(`ncols must be an integer >= 1`)), () => 1),
      frame: kw.read(['frameon'], bool('frameon'), () => L.frame),
      fontSizePt: kw.read(['fontsize'], (v) => parseFontSize(v, this.theme.font.sizePt), () => L.fontSizePt),
      markers: {
        scatterPoints: kw.read(['scatterpoints'], scatterPointsOf, () => L.scatterPoints),
        // Legend.__init__: 3/8, 4/8, 2.5/8 of the handle height, tiled to scatterpoints
        scatterYOffsets: kw.read(['scatteryoffsets'], (v): Result<readonly number[]> => (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number' && Number.isFinite(x))
          ? ok(v.map(Number)) : err('scatteryoffsets must be a non-empty list of numbers')), () => [3 / 8, 4 / 8, 2.5 / 8]),
        markerScale: kw.read(['markerscale'], (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? ok(v) : err('markerscale must be a number >= 0')), () => L.markerScale),
      },
      anchor: ((a) => (a.kind === 'some' ? some(bboxToAnchor(a.value)) : none))(kw.get(['bbox_to_anchor'])),
      borderAxesPad: kw.read(['borderaxespad'], (v) => (typeof v === 'number' && Number.isFinite(v) ? ok(v) : err('borderaxespad must be a finite number')), () => L.borderAxesPad),
    };
    kw.done();
    return this;
  }
  /** The Axes as plain data (what layout consumes); mostly for tooling and tests. */
  spec(): AxesSpec {
    arity('spec', arguments.length, 0, false);
    return {
      role: this.role, position: this.position, artists: [...this.artists], titles: this.titles, xlabel: this.xlabel, ylabel: this.ylabel,
      x: this.xaxis.spec(), y: this.yaxis.spec(), grid: this.grid_, legend: this.legendSpec, aspect: this.aspect, boxAspect: this.boxAspect, anchor: this.anchorXY, colorbarExtend: this.colorbarExtend,
      spines: {
        left: { visible: this.spineOv.left.visible, color: this.spineOv.left.color, widthPt: this.spineOv.left.widthPt, position: this.spineOv.left.position },
        right: { visible: this.spineOv.right.visible, color: this.spineOv.right.color, widthPt: this.spineOv.right.widthPt, position: this.spineOv.right.position },
        top: { visible: this.spineOv.top.visible, color: this.spineOv.top.color, widthPt: this.spineOv.top.widthPt, position: this.spineOv.top.position },
        bottom: { visible: this.spineOv.bottom.visible, color: this.spineOv.bottom.color, widthPt: this.spineOv.bottom.widthPt, position: this.spineOv.bottom.position },
      },
      tick: { x: this.tickXOv, y: this.tickYOv },
      tickLabels: this.labelStyles,
      // shared axes (sharex/sharey, twinx) hold the same Axis: the first Axes holding it leads the group
      xShare: this.fig.axes.findIndex((o) => o.xaxis === this.xaxis),
      yShare: this.fig.axes.findIndex((o) => o.yaxis === this.yaxis),
      hiddenLabels: this.hiddenLabels,
      labelStyle: this.labelStyle,
      frameOn: this.frameOn,
      axisOn: this.axisOn,
    };
  }
}

/** The rc grid: axes.grid on the axes named by axes.grid.axis, major ticks (axes.grid.which), grid.* lines. */
function initialGrid(theme: Theme): AxesGrid {
  const g = theme.grid, rcGrid = theme.axes.grid;
  // Tick.__init__: alpha precedence is the colour's own alpha channel, then grid.alpha
  const lines: GridLines = { color: g.color, widthPt: g.widthPt, style: some(g.style), alpha: g.color.alpha < 1 ? g.color.alpha : g.alpha };
  const on = (a: 'x' | 'y'): boolean => rcGrid.kind === 'on' && (rcGrid.which === 'both' || rcGrid.which === a);
  const axisGrid = (a: 'x' | 'y'): AxisGrid => ({ major: { on: on(a), lines }, minor: { on: false, lines } });
  return { x: axisGrid('x'), y: axisGrid('y') };
}

function fixedTicks(t: unknown): TickSpec {
  const s = unwrap(parseSeries(t, 'ticks'));
  if (s.kind === 'strings') throw new TypeError('ticks must be numeric');
  return { kind: 'fixed', locs: [...s.values] };
}
function fixedLabels(l: unknown): LabelSpec {
  if (!Array.isArray(l)) throw new TypeError('tick labels must be an array');
  const a: readonly unknown[] = l;
  return { kind: 'fixed', labels: a.map(str) };
}

// ---------------------------------------------------------------- styles & Figure
function rcValue(k: string, v: unknown): Result<RcValue> {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return ok(v);
  if (Array.isArray(v)) {
    const a: readonly unknown[] = v;
    if (a.every((x) => typeof x === 'number')) return ok(a.map(Number));
    if (a.every((x) => typeof x === 'string')) return ok(a.map(str));
  }
  return err(`rc ${k}: unsupported value ${JSON.stringify(v)}`);
}
function rcLayer(o: Readonly<Record<string, unknown>>): Result<RcLayer> {
  const m = new Map<string, RcValue>();
  for (const [k, v] of Object.entries(o)) { const r = rcValue(k, v); if (!r.ok) return r; m.set(k, r.value); }
  return ok(m);
}
function parseStyles(v: unknown): Result<readonly StyleSpec[]> {
  if (isNullish(v)) return ok([]);
  if (typeof v === 'string') return ok([/[:\n]/.test(v) ? { kind: 'text', text: v } : { kind: 'bundled', name: v }]);
  if (isPlainObject(v)) { const l = rcLayer(v); return l.ok ? ok([{ kind: 'layer', layer: l.value }]) : l; }
  if (Array.isArray(v)) {
    const out: StyleSpec[] = [];
    const a: readonly unknown[] = v;
    for (const s of a) { const r = parseStyles(s); if (!r.ok) return r; out.push(...r.value); }
    return ok(out);
  }
  return err(`style must be a name, .mplstyle text, an rc object, or a list of those`);
}

const NO_OVERRIDES: GridSpec['overrides'] = { left: none, bottom: none, right: none, top: none, wspace: none, hspace: none };
const sameCell = (a: SubplotSpec, b: SubplotSpec): boolean =>
  a.grid === b.grid && a.rows[0] === b.rows[0] && a.rows[1] === b.rows[1] && a.cols[0] === b.cols[0] && a.cols[1] === b.cols[1];

/** SubplotSpec.get_topmost_subplotspec: up through GridSpecFromSubplotSpec parents. */
const topmostSpec = (ss: SubplotSpec): SubplotSpec => (ss.grid.parent.kind === 'some' ? topmostSpec(ss.grid.parent.value) : ss);
/** GridSpec.locally_modified_subplot_params: any of left..hspace set to a truthy value (0 counts as unset, as `if getattr(...)`). */
const locallyModified = (gs: GridSpec): boolean => {
  const o = gs.overrides;
  return [o.left, o.bottom, o.right, o.top, o.wspace, o.hspace].some((v) => v.kind === 'some' && v.value !== 0);
};
/** _tight_layout.get_subplotspec_list for one Axes. */
const tightSubplotSpec = (ss: Option<SubplotSpec>): Option<SubplotSpec> => {
  if (ss.kind === 'none') return none;
  const top = topmostSpec(ss.value);
  return locallyModified(top.grid) ? none : some(top);
};

/** sharex / sharey after GridSpec.subplots maps a bool to 'all' or 'none'. */
type Share = 'none' | 'all' | 'row' | 'col';
const parseShare = (what: string) => (v: unknown): Result<Share> => {
  if (v === true) return ok('all');
  if (v === false) return ok('none');
  return v === 'none' || v === 'all' || v === 'row' || v === 'col' ? ok(v) : err(`${what} must be a bool or one of 'none', 'all', 'row', 'col', got ${JSON.stringify(v)}`);
};
const positiveInt = (what: string, v: unknown): number => {
  if (typeof v === 'number' && Number.isInteger(v) && v > 0) return v;
  throw new TypeError(`${what} must be a positive integer, got ${JSON.stringify(v)}`);
};
const ratios = (name: string, n: number) => (v: unknown): Result<readonly number[]> => {
  const a: readonly unknown[] = Array.isArray(v) ? v : [];
  return a.length === n && a.every((x) => typeof x === 'number' && x > 0)
    ? ok(a.map(Number)) : err(`${name} must be ${n} positive numbers, got ${JSON.stringify(v)}`);
};
const ones = (n: number): readonly number[] => Array.from({ length: n }, () => 1);
const zeros = (n: number): number[] => Array.from({ length: n }, () => 0);
const maxOf = (xs: readonly number[]): number => Math.max(...xs);
/** GridSpec(nrows, ncols, **gridspec_kw): left/bottom/right/top/wspace/hspace and width/height_ratios. */
function parseGridSpec(nrowsRaw: unknown, ncolsRaw: unknown, kwargs: Kwargs): GridSpec {
  const nrows = positiveInt('nrows', nrowsRaw), ncols = positiveInt('ncols', ncolsRaw);
  const kw = new KwReader(kwargs, 'GridSpec');
  const opt = (name: string): Option<number> => kw.read([name], (v) => (num(name)(v).ok ? ok(some(Number(v))) : err(`${name} must be a number`)), (): Option<number> => none);
  const overrides = { left: opt('left'), bottom: opt('bottom'), right: opt('right'), top: opt('top'), wspace: opt('wspace'), hspace: opt('hspace') };
  const widthRatios = kw.read(['width_ratios'], ratios('width_ratios', ncols), () => ones(ncols));
  const heightRatios = kw.read(['height_ratios'], ratios('height_ratios', nrows), () => ones(nrows));
  kw.done();
  return { nrows, ncols, widthRatios, heightRatios, overrides, parent: none };
}


const isArtist = (v: unknown): v is Artist => {
  if (!isPlainObject(v)) return false;
  const k = prop(v, 'kind');
  return k.kind === 'some' && typeof k.value === 'string';
};

function scatterPaints(paints: readonly Paint[], alpha: Option<number>): readonly Paint[] {
  return paints.map((p): Paint => p.kind === 'solid' && alpha.kind === 'some'
    ? { kind: 'solid', color: { hex: p.color.hex, alpha: alpha.value } } : p);
}

/** Colorbar._process_values expands a singular linear norm on the artist before layout.
 * Images map at draw time. Scatter already mapped its colors, so remap the same masked values. */
function prepareColorbarScale(a: Artist): Option<Mappable> {
  let scale: Mappable;
  if (a.kind === 'image') scale = a;
  else if (a.kind === 'scatter' && a.mappable.kind === 'some') scale = a.mappable.value;
  else return none;
  if (scale.vmin !== scale.vmax) return some(scale);
  if (scale.norm.kind !== 'linear') throw new RangeError('colorbar: constant nonlinear data requires distinct vmin and vmax');

  const [vmin, vmax] = nonsingular(scale.vmin, scale.vmax, 0.1, 1e-15, true);
  if (!Number.isFinite(vmin) || !Number.isFinite(vmax)) throw new RangeError('colorbar: expanded limits must be finite');
  const norm = { ...scale.norm, vmin, vmax };
  if (a.kind === 'scatter' && a.mappable.kind === 'some' && a.mappable.value.remap.kind === 'some') {
    const { values, alpha } = a.mappable.value.remap.value;
    const colors = mapPaints(requireColormap(scale.cmapName), applyNorm(norm, values, new Float64Array(values.length)));
    const faces = scatterPaints(colors, alpha);
    const prev = a.collection;
    a.collection = { ...prev, faces, edges: prev.edges === prev.faces ? faces : prev.edges };
    a.mappable.value.remap = none;
  }
  scale.vmin = vmin; scale.vmax = vmax; scale.norm = norm;
  return some(scale);
}

/** Colorbar.make_axes_gridspec for a given location: nest a GridSpec in the parent's cell. */
function makeAxesGridspec(parent: Axes, cell: SubplotSpec, opts: {
  readonly location: 'right' | 'left' | 'top' | 'bottom';
  readonly fraction: number; readonly pad: number; readonly shrink: number; readonly aspect: number;
  readonly anchor: readonly [number, number]; readonly panchor: readonly [number, number];
}): { readonly cax: Axes; readonly orientation: 'vertical' | 'horizontal'; readonly aspect: number } {
  const { location, fraction, pad, shrink, aspect: aspect0, anchor, panchor } = opts;
  const whSpace = 2 * pad / (1 - pad);
  let gs: GridSpec;
  let ssMain: SubplotSpec;
  let ssCb: SubplotSpec;
  let aspect = aspect0;
  if (location === 'left' || location === 'right') {
    const hr = [(1 - anchor[1]) * (1 - shrink), shrink, anchor[1] * (1 - shrink)];
    gs = subgridspec(cell, 3, 2, {
      wspace: whSpace, hspace: 0,
      heightRatios: hr,
      widthRatios: location === 'left' ? [fraction, 1 - fraction - pad] : [1 - fraction - pad, fraction],
    });
    if (location === 'left') {
      ssMain = subplotSpec(gs, 0, 3, 1, 2);
      ssCb = subplotSpec(gs, 1, 2, 0, 1);
    } else {
      ssMain = subplotSpec(gs, 0, 3, 0, 1);
      ssCb = subplotSpec(gs, 1, 2, 1, 2);
    }
  } else {
    const wr = [anchor[0] * (1 - shrink), shrink, (1 - anchor[0]) * (1 - shrink)];
    gs = subgridspec(cell, 2, 3, {
      hspace: whSpace, wspace: 0,
      widthRatios: wr,
      heightRatios: location === 'top' ? [fraction, 1 - fraction - pad] : [1 - fraction - pad, fraction],
    });
    aspect = 1 / aspect0;
    if (location === 'top') {
      ssMain = subplotSpec(gs, 1, 2, 0, 3);
      ssCb = subplotSpec(gs, 0, 1, 1, 2);
    } else {
      ssMain = subplotSpec(gs, 0, 1, 0, 3);
      ssCb = subplotSpec(gs, 1, 2, 1, 2);
    }
  }
  parent.set_subplotspec(ssMain);
  parent.set_anchor(panchor);
  const cax = parent.fig.addAxesFromSpec(ssCb, { kind: 'colorbar', orientation: (location === 'left' || location === 'right') ? 'vertical' : 'horizontal', ticklocation: location });
  cax.set_anchor(anchor);
  cax.set_box_aspect(aspect);
  cax.set_aspect('auto');
  cax.colorbarMode = true;
  return { cax, orientation: (location === 'left' || location === 'right') ? 'vertical' : 'horizontal', aspect };
}

/** Bbox.splitx / splity over [lo, hi]: the pieces between 0, ...fs, 1 of the span (lo + f·(hi − lo)). */
const splitSpan = (lo: number, hi: number, fs: readonly number[]): readonly (readonly [number, number])[] => {
  const w = hi - lo, xf = [0, ...fs, 1];
  return xf.slice(1).map((f1, i) => [lo + xf[i] * w, lo + f1 * w] as const);
};
/** Bbox.shrunk(mx, my).anchored(c, container=self), on [l, b, r, t] extents (Bbox.bounds widths are x1 − x0). */
const shrunkAnchored = (p: Position, mx: number, my: number, c: readonly [number, number]): Position => {
  const w = p[2] - p[0], h = p[3] - p[1];
  const s: Position = [p[0], p[1], p[0] + mx * w, p[1] + my * h];
  const W = s[2] - s[0], H = s[3] - s[1];
  const dx = (p[0] + c[0] * (w - W)) - s[0], dy = (p[1] + c[1] * (h - H)) - s[1];
  return [s[0] + dx, s[1] + dy, s[2] + dx, s[3] + dy];
};

/**
 * Colorbar.make_axes for a list of parents: the colorbar takes `fraction` (plus `pad`) of the parents' union
 * bbox, and every parent is mapped into what is left by BboxTransform(union, rest) — each keeps its
 * SubplotSpec but is moved (until subplots_adjust re-places it) and anchored at `panchor`. The cax is a
 * free Axes (fig.add_axes(pbcb)), so tight_layout leaves it out, as in matplotlib.
 */
function makeAxes(parents: readonly Axes[], opts: {
  readonly location: 'right' | 'left' | 'top' | 'bottom';
  readonly fraction: number; readonly pad: number; readonly shrink: number; readonly aspect: number;
  readonly anchor: readonly [number, number]; readonly panchor: readonly [number, number];
}): { readonly cax: Axes; readonly orientation: 'vertical' | 'horizontal'; readonly aspect: number } {
  const { location, fraction, pad, shrink, anchor, panchor } = opts;
  const fig = parents[0].fig;
  const ps = parents.map((a) => a.position);
  const pb: Position = [Math.min(...ps.map((q) => q[0])), Math.min(...ps.map((q) => q[1])), Math.max(...ps.map((q) => q[2])), Math.max(...ps.map((q) => q[3]))];
  const vertical = location === 'left' || location === 'right';
  const [lo, hi] = vertical ? [pb[0], pb[2]] : [pb[1], pb[3]];
  const parts = location === 'left' || location === 'bottom' ? splitSpan(lo, hi, [fraction, fraction + pad]) : splitSpan(lo, hi, [1 - fraction - pad, 1 - fraction]);
  const [cb, rest] = location === 'left' || location === 'bottom' ? [parts[0], parts[2]] : [parts[2], parts[0]];
  const pbcb = vertical
    ? shrunkAnchored([cb[0], pb[1], cb[1], pb[3]], 1.0, shrink, anchor)
    : shrunkAnchored([pb[0], cb[0], pb[2], cb[1]], shrink, 1.0, anchor);
  const pb1: Position = vertical ? [rest[0], pb[1], rest[1], pb[3]] : [pb[0], rest[0], pb[2], rest[1]];
  // BboxTransform(parents_bbox, pb1): x·sx + (−inl·sx + outl)
  const sx = (pb1[2] - pb1[0]) / (pb[2] - pb[0]), sy = (pb1[3] - pb1[1]) / (pb[3] - pb[1]);
  const ex = -pb[0] * sx + pb1[0], ey = -pb[1] * sy + pb1[1];
  for (const ax of parents) {
    // read now, as matplotlib does: a twin listed after its host has already moved with it
    const q = ax.position;
    const pos: Position = [q[0] * sx + ex, q[1] * sy + ey, q[2] * sx + ex, q[3] * sy + ey];
    // _set_position and set_anchor apply to every Axes twinned with this one
    for (const sib of twinGroup(ax)) {
      const ss = sib.subplotspec;
      sib.placement = ss.kind === 'some' ? { kind: 'moved', cell: ss.value, pos } : { kind: 'free', pos };
      sib.set_anchor(panchor);
    }
  }
  const orientation = vertical ? 'vertical' : 'horizontal';
  const cax = fig.addAxesAt(pbcb, { kind: 'colorbar', orientation, ticklocation: location });
  const aspect = vertical ? opts.aspect : 1.0 / opts.aspect;
  cax.set_anchor(anchor);
  cax.set_box_aspect(aspect);
  cax.set_aspect('auto');
  cax.colorbarMode = true;
  return { cax, orientation, aspect };
}

/** Figure.colorbar's anchor / panchor: an (x, y) pair. */
const anchorPair = (name: string) => (v: unknown): Result<Option<readonly [number, number]>> =>
  (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? ok(some([Number(v[0]), Number(v[1])] as const))
    : err(`${name} must be an [x, y] pair of numbers`));
/** _twinned_axes.get_siblings(ax): the Axes and every twin sharing its host. */
const twinGroup = (ax: Axes): readonly Axes[] => {
  const all = ax.fig.axes;
  const hostOf = (a: Axes): number => (a.role.kind === 'twinx' ? a.role.host : all.indexOf(a));
  const h = hostOf(ax);
  return all.filter((a) => hostOf(a) === h);
};
/** Figure.colorbar's ax: one Axes, or a list (nested lists flatten, as an ndarray's .flat) of them. */
type ColorbarParents = { readonly kind: 'one'; readonly ax: Axes } | { readonly kind: 'many'; readonly axes: readonly Axes[] };
const flattenAxes = (v: readonly unknown[]): Result<readonly Axes[]> => {
  const out: Axes[] = [];
  for (const x of v) {
    if (x instanceof Axes) out.push(x);
    else if (Array.isArray(x)) { const r = flattenAxes(x); if (!r.ok) return r; out.push(...r.value); }
    else return err(`ax must be an Axes or a list of Axes, got ${JSON.stringify(x)} in the list`);
  }
  return ok(out);
};
const colorbarParents = (v: unknown): Result<ColorbarParents> => {
  if (v instanceof Axes) return ok({ kind: 'one', ax: v });
  if (!Array.isArray(v)) return err('ax must be an Axes or a list of Axes');
  const r = flattenAxes(v);
  if (!r.ok) return r;
  if (r.value.length === 0) return err('ax must not be an empty list');
  return ok({ kind: 'many', axes: r.value });
};

/** Default extendfrac when Colorbar.extendfrac is None (matplotlib colorbar.py). */
const COLORBAR_EXTENDFRAC = 0.05;

/** Colorbar: solids as N coloured bars matching matplotlib's pcolormesh flat-shading strip.
 *  `extend` adds under/over triangles in axes-fraction coords (default extendfrac=0.05) and
 *  shrinks the axes box like `_ColorbarAxesLocator`. */
export class Colorbar {
  readonly ax: Axes;
  readonly orientation: 'vertical' | 'horizontal';
  constructor(cax: Axes, m: Mappable,
              orientation: 'vertical' | 'horizontal', cblabel: string,
              extend: 'neither' | 'min' | 'max' | 'both' = 'neither') {
    this.ax = cax;
    this.orientation = orientation;
    const cmap = requireColormap(m.cmapName);
    const N = cmap.N;
    // LogNorm: the long axis takes the norm's log scale; bands sit at LogNorm.inverse of a uniform grid
    const bands = colorbarBands(m.norm, N);
    if (typeof bands.scale === 'object') (orientation === 'vertical' ? cax.yaxis : cax.xaxis).scale = bands.scale;
    const b = bands.edges;
    const [lo, hi] = bands.lim;
    const faces = mapPaints(cmap, bands.colorAt);
    const x = new Float64Array(N), y = new Float64Array(N), w = new Float64Array(N), h = new Float64Array(N);
    if (orientation === 'vertical') {
      for (let i = 0; i < N; i++) { x[i] = 0; w[i] = 1; y[i] = b[i]; h[i] = b[i + 1] - b[i]; }
      cax.set_xlim(0, 1);
      if (bands.scale === 'log') cax.set_yscale('log');
      cax.set_ylim(lo, hi);
    } else {
      for (let i = 0; i < N; i++) { y[i] = 0; h[i] = 1; x[i] = b[i]; w[i] = b[i + 1] - b[i]; }
      cax.set_ylim(0, 1);
      if (bands.scale === 'log') cax.set_xscale('log');
      cax.set_xlim(lo, hi);
    }
    // under / over from cmap LUT indices N / N+1 (matplotlib Colorbar._do_extends → cmap(norm(values)))
    const under = mapPaints(cmap, [-1])[0];
    const over = mapPaints(cmap, [2])[0];
    const extendLower = extend === 'min' || extend === 'both';
    const extendUpper = extend === 'max' || extend === 'both';
    const bot = extendLower ? -COLORBAR_EXTENDFRAC : 0;
    const top = extendUpper ? 1 + COLORBAR_EXTENDFRAC : 1;
    // axes-fraction → data (colorbar ylim/xlim stay vmin/vmax; tips sit outside)
    const axToData = (u: number, v: number): readonly [number, number] =>
      orientation === 'vertical' ? [u, colorbarAxesToData(bands, v)] : [colorbarAxesToData(bands, u), v];
    // Extend triangles behind solids (zorder just below bar=1), clip_on=False
    if (extendLower) {
      const tri = orientation === 'vertical'
        ? [[0, 0], [0.5, bot], [1, 0]] as const
        : [[0, 0], [bot, 0.5], [0, 1]] as const;
      const pts = tri.map(([u, v]) => axToData(u, v));
      cax.artists.push({
        kind: 'polygon',
        x: Float64Array.from(pts.map((p) => p[0])),
        y: Float64Array.from(pts.map((p) => p[1])),
        closed: true, face: under, edge: { kind: 'none' },
        label: { kind: 'none' }, clip: false, zorder: 0.9, stickyBase: none, antialiased: false,
      });
    }
    if (extendUpper) {
      const tri = orientation === 'vertical'
        ? [[0, 1], [0.5, top], [1, 1]] as const
        : [[1, 0], [top, 0.5], [1, 1]] as const;
      const pts = tri.map(([u, v]) => axToData(u, v));
      cax.artists.push({
        kind: 'polygon',
        x: Float64Array.from(pts.map((p) => p[0])),
        y: Float64Array.from(pts.map((p) => p[1])),
        closed: true, face: over, edge: { kind: 'none' },
        label: { kind: 'none' }, clip: false, zorder: 0.9, stickyBase: none, antialiased: false,
      });
    }
    const bar: BarArtist = {
      kind: 'bar', orientation,
      x, y, w, h, face: faces[0], faces, edge: { kind: 'none' },
      label: { kind: 'none' }, clip: false, sticky: false, legend: 'container', zorder: 1,
    };
    cax.artists.push(bar);
    // Colorbar outline spine: pointed path when extended (matplotlib._ColorbarSpine / _do_extends)
    for (const side of ['left', 'right', 'top', 'bottom'] as const) cax.spines[side].set_visible(false);
    const xyOutAx: readonly (readonly [number, number])[] = orientation === 'vertical'
      ? [[0, 0], [0.5, bot], [1, 0], [1, 1], [0.5, top], [0, 1], [0, 0]]
      : [[0, 0], [bot, 0.5], [0, 1], [1, 1], [top, 0.5], [1, 0], [0, 0]];
    const xyOut = xyOutAx.map(([u, v]) => axToData(u, v));
    const outline: PolygonArtist = {
      kind: 'polygon',
      x: Float64Array.from(xyOut.map((p) => p[0])),
      y: Float64Array.from(xyOut.map((p) => p[1])),
      closed: true,
      face: { kind: 'none' },
      edge: { kind: 'on', color: cax.theme.axes.edge, widthPt: cax.theme.axes.linewidthPt },
      label: { kind: 'none' }, clip: false, zorder: 2,
      stickyBase: none, antialiased: true,
    };
    cax.artists.push(outline);
    if (cblabel) {
      if (orientation === 'vertical') cax.set_ylabel(cblabel);
      else cax.set_xlabel(cblabel);
    }
  }
  set_label(s: unknown): this {
    arity('Colorbar.set_label', arguments.length, 1, false);
    if (this.orientation === 'vertical') this.ax.set_ylabel(s);
    else this.ax.set_xlabel(s);
    return this;
  }
}


// Verify the emitted geometry (including path coordinates, clips and glyph positions).
// Scanning the post-mask scene avoids rejecting supported NaN gaps in source data.
function finiteGeometry(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (v instanceof Float64Array) return v.every(Number.isFinite);
  if (Array.isArray(v)) return v.every(finiteGeometry);
  if (isPlainObject(v)) return Object.values(v).every(finiteGeometry);
  return true;
}

export class Figure {
  /** Collected for the last layout, including cache hits and savefig dpi overrides. */
  diagnostics: readonly RenderDiagnostic[] = [];
  /** Reject output before serialization or rasterization when a diagnostic is present. */
  strictRendering: boolean = false;
  /** Optional exact axis labels (including units) to check against a caller's approved measurement contract. */
  expectedAxisLabels: readonly { readonly axis: number; readonly x: string; readonly y: string }[] = [];
  private layoutWarnings: RenderDiagnostic[] = [];
  private warnLayout(message: string): void {
    this.layoutWarnings.push({ kind: 'layout', axis: -1, message });
    console.warn(message);
  }
  private checkedScene(spec: FigureSpec, scene: Scene, issues: readonly RenderDiagnostic[]): Scene {
    const all = [...this.layoutWarnings, ...issues];
    for (const expected of this.expectedAxisLabels) {
      const ax = spec.axes[expected.axis];
      if (!ax || ax.xlabel !== expected.x || ax.ylabel !== expected.y) {
        all.push({ kind: 'axis-label', axis: expected.axis, message: 'Axis label or unit differs from the required label' });
      }
    }
    if (this.strictRendering && !finiteGeometry(scene)) all.push({ kind: 'invalid-geometry', axis: -1, message: 'Non-finite scene geometry' });
    this.diagnostics = all;
    if (this.strictRendering && all.length) throw new Error(`Rendering refused: ${all[0].message}`);
    return scene;
  }
  readonly theme: Theme;
  readonly widthIn: number;
  readonly heightIn: number;
  readonly dpi: number;
  readonly axes: Axes[] = [];
  meta: readonly AxesMeta[] = [];
  /** Figure.subplotpars: figure.subplot.* until subplots_adjust or tight_layout changes them */
  subplotpars: SubplotParams;
  private _figText: { readonly x: number; readonly y: number; readonly text: string; readonly ha: HAlign; readonly va: VAlign; readonly sizePt: number; readonly weight: number; readonly color: Rgb }[] = [];
  private _suptitle: Option<{ readonly text: string; readonly x: number; readonly y: number; readonly ha: HAlign; readonly va: VAlign; readonly sizePt: number; readonly weight: number; readonly color: Rgb }> = none;
  private _supx: Option<{ readonly text: string; readonly x: number; readonly y: number; readonly ha: HAlign; readonly va: VAlign; readonly sizePt: number; readonly weight: number; readonly color: Rgb }> = none;
  private _supy: Option<{ readonly text: string; readonly x: number; readonly y: number; readonly ha: HAlign; readonly va: VAlign; readonly sizePt: number; readonly weight: number; readonly color: Rgb }> = none;

  /** new Figure({ style, rc, figsize, dpi }) */
  constructor(kwargs: Kwargs = {}) {
    const kw = new KwReader(kwargs, 'Figure');
    const styles = kw.read(['style'], parseStyles, (): readonly StyleSpec[] => []);
    const rc = kw.read(['rc'], (v) => (isPlainObject(v) ? rcLayer(v) : err('rc must be an object')), (): RcLayer => new Map());
    for (const k of rc.keys()) if (!DEFAULTS.has(k)) throw new TypeError(`unknown rc key '${k}'`);
    this.theme = unwrap(parseTheme(unwrap(composeStyles([...styles, { kind: 'layer', layer: rc }]))));
    const size = kw.read(['figsize'], (v): Result<readonly [number, number]> => {
      const a: readonly unknown[] = Array.isArray(v) ? v : [];
      return a.length === 2 && a.every((x) => typeof x === 'number' && x > 0) ? ok([Number(a[0]), Number(a[1])]) : err('figsize must be [width, height] in inches');
    }, () => [this.theme.figure.widthIn, this.theme.figure.heightIn] as const);
    this.widthIn = size[0]; this.heightIn = size[1];
    this.dpi = kw.read(['dpi'], positive('dpi'), () => this.theme.figure.dpi);
    kw.done();
    const [left, bottom, right, top] = this.theme.figure.subplot;
    this.subplotpars = { left, bottom, right, top, ...this.theme.figure.spacing };
  }
  /** add_subplot() — one Axes filling a 1x1 GridSpec, placed by the subplot parameters. */
  add_subplot(): Axes {
    arity('Figure.add_subplot', arguments.length, 0, false);
    const grid: GridSpec = gridSpec(1, 1, [1], [1], NO_OVERRIDES);
    return this.addCell({ grid, rows: [0, 1], cols: [0, 1] }, none, none);
  }
  /** fig.add_axes(rect): an Axes at a fixed [left, bottom, right, top] with no SubplotSpec (make_axes cax). */
  addAxesAt(pos: Position, role: AxesRole = { kind: 'primary' }): Axes {
    arity('Figure.addAxesAt', arguments.length, 2, false);
    const ax = new Axes(this, role, { kind: 'free', pos }, new Axis(), new Axis());
    this.axes.push(ax);
    this.touch();
    return ax;
  }
  /** Add an Axes for a free SubplotSpec (colorbar cax). */
  addAxesFromSpec(cell: SubplotSpec, role: AxesRole = { kind: 'primary' }): Axes {
    arity('Figure.addAxesFromSpec', arguments.length, 2, false);
    const ax = new Axes(this, role, { kind: 'cell', cell }, new Axis(), new Axis());
    this.axes.push(ax);
    this.touch();
    return ax;
  }

  /**
   * fig.colorbar(mappable, { ax, label, orientation, location, shrink, pad, fraction, aspect, anchor, panchor, extend })
   * — steal space for the colorbar and draw a continuous colorbar, ticked and labelled on its `location` side.
   * `ax` is one Axes (make_axes_gridspec: a GridSpec nested in its SubplotSpec) or a list of Axes (nested lists
   * flatten, like an ndarray): Colorbar.make_axes takes the space from the list's union bbox and moves every
   * listed Axes (and its twins) into the rest, so a column of panels stays aligned; that cax has no SubplotSpec
   * and a later subplots_adjust or tight_layout puts the listed Axes back on their SubplotSpecs, as in matplotlib.
   */
  colorbar(mappable: unknown, kwargs: Kwargs = {}): Colorbar {
    arity('Figure.colorbar', arguments.length, 1, true);
    const kw = new KwReader(kwargs, 'Figure.colorbar');
    const axKw = kw.read(['ax'], colorbarParents, (): ColorbarParents => {
      if (isArtist(mappable)) {
        for (const a of this.axes) { if (a.artists.includes(mappable)) return { kind: 'one', ax: a }; }
      }
      if (this.axes.length === 0) throw new Error('colorbar: no Axes to steal space from');
      return { kind: 'one', ax: this.axes[0] };
    });
    const parents = axKw.kind === 'one' ? [axKw.ax] : axKw.axes;
    if (parents.some((a) => a.fig !== this)) throw new Error('Figure.colorbar: Unable to create a Colorbar Axes as not all parents share the same figure.');
    const orientationKw = kw.read(['orientation'], (v): Result<Option<'vertical' | 'horizontal'>> =>
      (v === 'vertical' || v === 'horizontal' ? ok(some(v)) : err("orientation must be 'vertical'|'horizontal'")),
      (): Option<'vertical' | 'horizontal'> => none);
    const locationDefault: 'right' | 'left' | 'top' | 'bottom' =
      orientationKw.kind === 'some' && orientationKw.value === 'horizontal' ? 'bottom'
      : orientationKw.kind === 'some' && orientationKw.value === 'vertical' ? 'right'
      : 'right';
    const location = kw.read(['location'], (v): Result<'right' | 'left' | 'top' | 'bottom'> =>
      (v === 'right' || v === 'left' || v === 'top' || v === 'bottom' ? ok(v) : err("location must be 'right'|'left'|'top'|'bottom'")),
      () => locationDefault);
    // _normalize_location_orientation: a location implies its orientation; both, disagreeing, is an error
    if (orientationKw.kind === 'some' && (orientationKw.value === 'vertical') !== (location === 'left' || location === 'right')) {
      throw new TypeError(`Figure.colorbar: location=${JSON.stringify(location)} and orientation=${JSON.stringify(orientationKw.value)} are mutually exclusive`);
    }
    const fraction = kw.read(['fraction'], num('fraction'), () => 0.15);
    const pad = kw.read(['pad'], num('pad'), () => (location === 'left' ? 0.1 : location === 'bottom' ? 0.15 : 0.05));
    const shrink = kw.read(['shrink'], num('shrink'), () => 1.0);
    const aspectN = kw.read(['aspect'], num('aspect'), () => 20);
    const cblabel = kw.read(['label'], (v): Result<string> => ok(str(v)), () => '');
    const extend = kw.read(['extend'], (v): Result<'neither' | 'both' | 'min' | 'max'> =>
      (v === 'neither' || v === 'both' || v === 'min' || v === 'max' ? ok(v)
        : err("extend must be 'neither'|'both'|'min'|'max'")), () => 'neither' as const);
    const anchorKw = kw.read(['anchor'], anchorPair('anchor'), (): Option<readonly [number, number]> => none);
    const panchorKw = kw.read(['panchor'], anchorPair('panchor'), (): Option<readonly [number, number]> => none);
    kw.done();
    let state: Mappable;
    if (isArtist(mappable)) {
      const mo = prepareColorbarScale(mappable);
      if (mo.kind === 'none') throw new Error('colorbar: mappable has no colormap state (imshow or scatter with numeric c)');
      state = mo.value;
    } else {
      let found: Option<Mappable> = none;
      for (const p of parents) {
        for (let i = p.artists.length - 1; i >= 0 && found.kind === 'none'; i--) {
          const mo = prepareColorbarScale(p.artists[i]);
          if (mo.kind === 'some') found = mo;
        }
      }
      if (found.kind === 'none') throw new Error('colorbar: no mappable on Axes');
      state = found.value;
    }
    const locDefaults = {
      right: { anchor: [0.0, 0.5] as const, panchor: [1.0, 0.5] as const },
      left: { anchor: [1.0, 0.5] as const, panchor: [0.0, 0.5] as const },
      top: { anchor: [0.5, 0.0] as const, panchor: [0.5, 1.0] as const },
      bottom: { anchor: [0.5, 1.0] as const, panchor: [0.5, 0.0] as const },
    };
    const d = locDefaults[location];
    const made = { location, fraction, pad, shrink, aspect: aspectN,
                   anchor: anchorKw.kind === 'some' ? anchorKw.value : d.anchor, panchor: panchorKw.kind === 'some' ? panchorKw.value : d.panchor };
    // use_gridspec: a single Axes with a SubplotSpec nests a GridSpec in it; a list (or a free Axes) takes make_axes
    const oneCell = axKw.kind === 'one' ? axKw.ax.subplotspec : none;
    const { cax, orientation: orient0, aspect: aspectMade } = axKw.kind === 'one' && oneCell.kind === 'some'
      ? makeAxesGridspec(axKw.ax, oneCell.value, made)
      : makeAxes(parents, made);
    const orientation = orientationKw.kind === 'some' ? orientationKw.value : orient0;
    // `_ColorbarAxesLocator`: record extend lengths; layout shrinks the position, then box_aspect
    const extLower = (extend === 'min' || extend === 'both') ? COLORBAR_EXTENDFRAC : 0;
    const extUpper = (extend === 'max' || extend === 'both') ? COLORBAR_EXTENDFRAC : 0;
    const extLen = 1 + extLower + extUpper;
    if (extLen > 1) {
      const frac = 1 / extLen;
      cax.colorbarExtend = some({ lower: extLower, upper: extUpper });
      if (orientation === 'vertical') cax.set_box_aspect(aspectMade * frac);
      else cax.set_box_aspect(aspectMade / frac);
    }
    return new Colorbar(cax, state, orientation, cblabel, extend);
  }

  private addCell(cell: SubplotSpec, sharex: Option<Axes>, sharey: Option<Axes>): Axes {
    const ax = new Axes(this, { kind: 'primary' }, { kind: 'cell', cell }, sharex.kind === 'some' ? sharex.value.xaxis : new Axis(), sharey.kind === 'some' ? sharey.value.yaxis : new Axis());
    this.axes.push(ax);
    this.touch();
    return ax;
  }
  /**
   * Figure.subplots / GridSpec.subplots: an nrows x ncols grid of Axes, row-major. sharex/sharey join
   * Axes to [0][0] ('all' or true), their row's first ('row') or their column's first ('col'); a
   * shared grid ('col'/'all' for x, 'row'/'all' for y) keeps tick labels on the outer Axes only.
   * Returns every Axes as rows; subplots() applies squeeze.
   */
  subplots(nrows: number, ncols: number, kwargs: Kwargs = {}): readonly (readonly Axes[])[] {
    arity('Figure.subplots', arguments.length, 2, true);
    const kw = new KwReader(kwargs, 'Figure.subplots');
    const sharex = kw.read(['sharex'], parseShare('sharex'), (): Share => 'none');
    const sharey = kw.read(['sharey'], parseShare('sharey'), (): Share => 'none');
    const gkw = kw.read(['gridspec_kw'], (v): Result<Kwargs> => (isPlainObject(v) ? ok(v) : err('gridspec_kw must be an object')), (): Kwargs => ({}));
    kw.done();
    const grid = parseGridSpec(nrows, ncols, gkw);
    const rows: Axes[][] = [];
    for (let r = 0; r < grid.nrows; r++) {
      const row: Axes[] = [];
      for (let c = 0; c < grid.ncols; c++) {
        const leader = (s: Share): Option<Axes> => {
          switch (s) {
            case 'none': return none;
            case 'all': return r === 0 && c === 0 ? none : some(rows.length > 0 ? rows[0][0] : row[0]);
            case 'row': return c === 0 ? none : some(row[0]);
            case 'col': return r === 0 ? none : some(rows[0][c]);
            default: return assertNever(s);
          }
        };
        row.push(this.addCell({ grid, rows: [r, r + 1], cols: [c, c + 1] }, leader(sharex), leader(sharey)));
      }
      rows.push(row);
    }
    if (sharex === 'col' || sharex === 'all') for (const ax of rows.flat()) ax.labelOuter('x');
    if (sharey === 'row' || sharey === 'all') for (const ax of rows.flat()) ax.labelOuter('y');
    return rows;
  }
  private spec(): FigureSpec {
    return {
      widthIn: this.widthIn, heightIn: this.heightIn, dpi: this.dpi, theme: this.theme, axes: this.axes.map((a) => a.spec()),
      figText: this._figText, suptitle: this._suptitle, supx: this._supx, supy: this._supy,
    };
  }
  // Layout cache: compute once per figure state; invalidated by any spec change.
  // The cache key is a snapshot of FigureSpec (core/snapshot.ts): layout is pure and deterministic in it.
  // one cached layout per device: PNG (Agg) and SVG geometry differ (frame.ts Device)
  private _layoutCache: Record<Device, Option<LayoutCacheEntry>> = { agg: none, svg: none };
  private touch(): void { this._layoutCache = { agg: none, svg: none }; }
  /** Figure.text(x, y, s, fontdict?, { fontdict, color|c, fontsize|size, fontweight|weight, ha, va }) — figure coordinates (0..1);
   *  fontdict (positional or keyword) merges under the keywords, as in matplotlib. */
  text(x: unknown, y: unknown, s: unknown, ...rest: readonly unknown[]): this {
    const kw = new KwReader(withFontdict('Figure.text', bindPositional('Figure.text', ['fontdict'], rest)), 'Figure.text');
    const color = kw.read(['color', 'c'], (v) => parseRgb(v, this.theme.axes.cycle), () => this.theme.text.color);
    const sizePt = kw.read(['fontsize', 'size'], (v) => parseFontSize(v, this.theme.font.sizePt), () => this.theme.font.sizePt);
    const ha = kw.read(['ha', 'horizontalalignment'], parseHAlign, () => unwrap(parseHAlign('left')));
    const va = kw.read(['va', 'verticalalignment'], parseVAlign, () => unwrap(parseVAlign('baseline')));
    const weight = kw.read(['fontweight', 'weight'], weightOf, () => this.theme.font.weight);
    kw.done();
    const fx = unwrap(num('x')(x)), fy = unwrap(num('y')(y));
    this._figText = [...this._figText, { x: fx, y: fy, text: str(s), ha, va, sizePt, weight, color }];
    this.touch(); return this;
  }
  /** suptitle(s, { color|c, fontsize|size, fontweight|weight }) — centred figure title (figure.titlesize/titleweight). */
  suptitle(s: unknown, kwargs: Kwargs = {}): this {
    arity('Figure.suptitle', arguments.length, 1, true);
    const kw = new KwReader(kwargs, 'Figure.suptitle');
    const color = kw.read(['color', 'c'], (v) => parseRgb(v, this.theme.axes.cycle), () => this.theme.text.color);
    const sizePt = kw.read(['fontsize', 'size'], (v) => parseFontSize(v, this.theme.font.sizePt), () => this.theme.figure.titleSizePt);
    const weight = kw.read(['fontweight', 'weight'], weightOf, () => this.theme.figure.titleWeight);
    kw.done();
    // Matplotlib default: layout-free placement near the top, aligned to the top.
    this._suptitle = some({ text: str(s), x: 0.5, y: 0.98, ha: 'center', va: 'top', sizePt, weight, color });
    this.touch(); return this;
  }
  /** supxlabel(s, { color|c, fontsize|size, fontweight|weight }) — figure-level x label at the bottom. */
  supxlabel(s: unknown, kwargs: Kwargs = {}): this {
    arity('Figure.supxlabel', arguments.length, 1, true);
    const kw = new KwReader(kwargs, 'Figure.supxlabel');
    const color = kw.read(['color', 'c'], (v) => parseRgb(v, this.theme.axes.cycle), () => this.theme.text.color);
    const sizePt = kw.read(['fontsize', 'size'], (v) => parseFontSize(v, this.theme.font.sizePt), () => this.theme.figure.labelSizePt);
    const weight = kw.read(['fontweight', 'weight'], weightOf, () => this.theme.figure.labelWeight);
    kw.done();
    // Matplotlib default: bottom of the figure area.
    this._supx = some({ text: str(s), x: 0.5, y: 0.01, ha: 'center', va: 'bottom', sizePt, weight, color });
    this.touch(); return this;
  }
  /** supylabel(s, { color|c, fontsize|size, fontweight|weight }) — figure-level y label at the left, rotated. */
  supylabel(s: unknown, kwargs: Kwargs = {}): this {
    arity('Figure.supylabel', arguments.length, 1, true);
    const kw = new KwReader(kwargs, 'Figure.supylabel');
    const color = kw.read(['color', 'c'], (v) => parseRgb(v, this.theme.axes.cycle), () => this.theme.text.color);
    const sizePt = kw.read(['fontsize', 'size'], (v) => parseFontSize(v, this.theme.font.sizePt), () => this.theme.figure.labelSizePt);
    const weight = kw.read(['fontweight', 'weight'], weightOf, () => this.theme.figure.labelWeight);
    kw.done();
    // Matplotlib default: left of the figure area, rotated like a ylabel.
    this._supy = some({ text: str(s), x: 0.02, y: 0.5, ha: 'left', va: 'center', sizePt, weight, color });
    this.touch(); return this;
  }
  /**
   * subplots_adjust({ left, bottom, right, top, wspace, hspace }) — SubplotParams.update: unset values are
   * kept; every Axes moves to its SubplotSpec's new position (a gridspec_kw value still wins for its grid).
   */
  subplots_adjust(...args: readonly unknown[]): this {
    const kw = new KwReader(bindPositional('Figure.subplots_adjust', ['left', 'bottom', 'right', 'top', 'wspace', 'hspace'], args), 'Figure.subplots_adjust');
    const p = this.subplotpars;
    const next: SubplotParams = {
      left: kw.read(['left'], num('left'), () => p.left), bottom: kw.read(['bottom'], num('bottom'), () => p.bottom),
      right: kw.read(['right'], num('right'), () => p.right), top: kw.read(['top'], num('top'), () => p.top),
      wspace: kw.read(['wspace'], num('wspace'), () => p.wspace), hspace: kw.read(['hspace'], num('hspace'), () => p.hspace),
    };
    kw.done();
    const bad = validParams(next);
    if (bad.kind === 'some') throw new RangeError(`subplots_adjust: ${bad.value}`);
    this.subplotpars = next;
    // every Axes with a SubplotSpec is re-placed from it, undoing a make_axes move
    for (const ax of this.axes) if (ax.placement.kind === 'moved') ax.placement = { kind: 'cell', cell: ax.placement.cell };
    this.touch(); return this;
  }

  /**
   * Figure.autofmt_xdate(bottom=0.2, rotation=30, ha='right', which='major') — rotate and align x tick
   * labels; on a shared-x grid, only the bottom row keeps visible labels (others hide labels and clear
   * xlabel); when every Axes is a subplot, also subplots_adjust(bottom). Minor labels (which='minor'|'both')
   * are not yet supported and throw.
   */
  autofmt_xdate(...args: readonly unknown[]): this {
    const kw = new KwReader(bindPositional('Figure.autofmt_xdate', ['bottom', 'rotation', 'ha', 'which'], args), 'Figure.autofmt_xdate');
    const bottom = kw.read(['bottom'], num('bottom'), () => 0.2);
    const rotation = kw.read(['rotation'], (v) => (typeof v === 'number' && Number.isFinite(v) ? ok(v) : err('rotation must be a finite number')), () => 30);
    const ha = kw.read(['ha'], (v) => (v === 'left' || v === 'center' || v === 'right' ? ok(v) : err(`ha must be 'left', 'center' or 'right'`)), (): HAlign => 'right');
    const which = kw.read(['which'], (v) => (v === 'major' || v === 'minor' || v === 'both' ? ok(v) : err(`which must be 'major', 'minor' or 'both'`)), () => 'major' as const);
    kw.done();
    if (which !== 'major') {
      throw new TypeError(`autofmt_xdate: which=${JSON.stringify(which)} is not supported yet (only 'major'); minor date labels are not implemented`);
    }
    const axes = this.axes.filter((ax) => !ax.colorbarMode && ax.role.kind !== 'colorbar');
    // all(ax.get_subplotspec() for ax in self.axes): a free Axes (a make_axes colorbar) has none
    const allsubplots = axes.length > 0 && this.axes.every((ax) => ax.subplotspec.kind === 'some');
    if (axes.length === 1) {
      for (const only of axes) {
        for (const tl of only.get_xticklabels()) {
          tl.set_ha(ha);
          tl.set_rotation(rotation);
        }
      }
    } else if (allsubplots) {
      for (const ax of axes) {
        const ss = ax.subplotspec;
        const lastRow = ss.kind === 'some' && ss.value.rows[1] === ss.value.grid.nrows;
        if (lastRow) {
          for (const tl of ax.get_xticklabels()) {
            tl.set_ha(ha);
            tl.set_rotation(rotation);
          }
        } else {
          for (const tl of ax.get_xticklabels()) tl.set_visible(false);
          ax.set_xlabel('');
        }
      }
    }
    // matplotlib: engine is None or adjust_compatible → always true for our constrained/tight-free path
    if (allsubplots) this.subplots_adjust({ bottom });
    return this;
  }

  /** tight_layout({ pad = 1.08, h_pad, w_pad, rect }) — _tight_layout.get_tight_layout_figure: lay out now,
   *  measure each subplot cell's tight bbox (an Axes and its twins), then subplots_adjust margins and
   *  wspace/hspace so the decorations fit with `pad` (h_pad/w_pad between cells) font sizes to spare.
   *  A colorbar made for one Axes joins that Axes' cell (their topmost SubplotSpec), so it works in a grid.
   *  Axes with no SubplotSpec (a colorbar for a list of Axes) or on a gridspec_kw-adjusted GridSpec are left
   *  where they are, with matplotlib's warning. As in matplotlib it runs once, at call time: call it after
   *  the plot is complete. */
  tight_layout(kwargs: Kwargs = {}): this {
    arity('Figure.tight_layout', arguments.length, 0, true);
    const kw = new KwReader(kwargs, 'Figure.tight_layout');
    const pad = kw.read(['pad'], num('pad'), () => 1.08);
    // h_pad / w_pad: the gap between cells, in font sizes (default: pad)
    const hPad = kw.read(['h_pad'], (v) => (num('h_pad')(v).ok ? ok(some(Number(v))) : err('h_pad must be a number')), (): Option<number> => none);
    const wPad = kw.read(['w_pad'], (v) => (num('w_pad')(v).ok ? ok(some(Number(v))) : err('w_pad must be a number')), (): Option<number> => none);
    const rect = kw.read(['rect'], (v): Result<Option<readonly [number, number, number, number]>> => {
      const a: readonly unknown[] = Array.isArray(v) ? v : [];
      return a.length === 4 && a.every((x) => typeof x === 'number') ? ok(some([Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3])])) : err('rect must be [left, bottom, right, top] in figure fractions');
    }, (): Option<readonly [number, number, number, number]> => none);
    kw.done();
    this.layoutWarnings = [];
    if (this.axes.length === 0) return this;
    const pads = { pad, h: hPad, w: wPad };
    // the measuring pass: both autoAdjust calls read the same layout (the subplot params change only after)
    const tight = this.measureTight();
    const first = this.autoAdjust(tight, pads, none);
    if (first.kind !== 'some') return this;
    // get_tight_layout_figure: a rect shifts by the first pass's margins, then lays out again
    const f = first.value;
    const out = rect.kind === 'some'
      ? this.autoAdjust(tight, pads, some([rect.value[0] + f.left, rect.value[1] + f.bottom, rect.value[2] - (1 - f.right), rect.value[3] - (1 - f.top)]))
      : first;
    if (out.kind === 'some') {
      const o = out.value;
      this.subplots_adjust({ left: o.left, bottom: o.bottom, right: o.right, top: o.top,
                             ...(o.wspace.kind === 'some' ? { wspace: o.wspace.value } : {}), ...(o.hspace.kind === 'some' ? { hspace: o.hspace.value } : {}) });
    }
    return this;
  }
  /** Each Axes' tight bbox at the current subplot params: the layout tight_layout measures (one trace). */
  private measureTight(): readonly TightBox[] {
    const root = tracer.startTrace('figure.tight', { axes: this.axes.length, dpi: this.dpi });
    try { return tightBoxes(this.spec(), tracer); } catch (e) { root.recordException(e); throw e; } finally { root.end(); }
  }
  /**
   * _tight_layout._auto_adjust_subplotpars over the figure's SubplotSpecs (twins join their host's cell):
   * each cell's tight bbox overhang is added into the gutter rows/columns it borders, the outer gutters
   * become margins (plus the suptitle and supx/supylabel), the inner ones wspace/hspace.
   */
  private autoAdjust(tightPx: readonly TightBox[], pads: { readonly pad: number; readonly h: Option<number>; readonly w: Option<number> }, rect: Option<readonly [number, number, number, number]>):
      Option<{ readonly left: number; readonly bottom: number; readonly right: number; readonly top: number; readonly wspace: Option<number>; readonly hspace: Option<number> }> {
    const W = this.widthIn * this.dpi, H = this.heightIn * this.dpi;
    // ss_to_subplots: one entry per distinct SubplotSpec, in first-seen order
    const cells: { readonly cell: SubplotSpec; readonly members: number[] }[] = [];
    let unplaced = false;
    this.axes.forEach((ax, i) => {
      // get_subplotspec_list: the topmost SubplotSpec (a make_axes_gridspec colorbar and its parent share their
      // original cell), none for a free Axes or a GridSpec with locally modified subplot params (gridspec_kw)
      const ss = tightSubplotSpec(ax.subplotspec);
      if (ss.kind === 'none') { unplaced = true; return; }
      const found = cells.find((c) => sameCell(c.cell, ss.value));
      if (found) found.members.push(i); else cells.push({ cell: ss.value, members: [i] });
    });
    // ss_to_subplots.pop(None): Axes without a SubplotSpec (fig.add_axes, a make_axes colorbar) are left out
    if (unplaced) this.warnLayout('UserWarning: This figure includes Axes that are not compatible with tight_layout, so results might be incorrect.');
    if (cells.length === 0) return none;
    const maxRows = Math.max(...cells.map((c) => c.cell.grid.nrows)), maxCols = Math.max(...cells.map((c) => c.cell.grid.ncols));
    if (cells.some((c) => maxRows % c.cell.grid.nrows !== 0 || maxCols % c.cell.grid.ncols !== 0)) {
      this.warnLayout('UserWarning: tight_layout not applied: number of rows/columns in subplot specifications must be multiples of one another.');
      return none;
    }
    const fontIn = this.theme.font.sizePt / 72;
    const padIn = pads.pad * fontIn;
    const vpadIn = pads.h.kind === 'some' ? pads.h.value * fontIn : padIn;
    const hpadIn = pads.w.kind === 'some' ? pads.w.value * fontIn : padIn;
    const vspaces = Array.from({ length: maxRows + 1 }, () => zeros(maxCols));
    const hspaces = Array.from({ length: maxRows }, () => zeros(maxCols + 1));
    for (const { cell, members } of cells) {
      const [l0, b0, r0, t0] = cellPosition(cell, this.subplotpars);
      const ms = members.map((i) => tightPx[i]);
      const t = { ...unionBox(ms), b: Math.min(...ms.map((m) => m.b)), t: Math.max(...ms.map((m) => m.t)) };
      // transFigure.inverted().transform_bbox: display y-up edges times the inverse matrix's 1/H
      const tight = { xmin: t.x0 / W, xmax: t.x1 / W, ymin: t.b * (1 / H), ymax: t.t * (1 / H) };
      const dr = maxRows / cell.grid.nrows, dc = maxCols / cell.grid.ncols;
      const rs = [cell.rows[0] * dr, cell.rows[1] * dr], cs = [cell.cols[0] * dc, cell.cols[1] * dc];
      for (let r = rs[0]; r < rs[1]; r++) { hspaces[r][cs[0]] += l0 - tight.xmin; hspaces[r][cs[1]] += tight.xmax - r0; }
      for (let c = cs[0]; c < cs[1]; c++) { vspaces[rs[0]][c] += tight.ymax - t0; vspaces[rs[1]][c] += b0 - tight.ymin; }
    }
    const padW = padIn / this.widthIn, padH = padIn / this.heightIn;
    const sup = supBoxes(this.spec());
    const relW = (o: Option<{ readonly x0: number; readonly x1: number }>): number => (o.kind === 'some' ? (o.value.x1 - o.value.x0) / W + padW : 0);
    const relH = (o: Option<{ readonly y0: number; readonly y1: number }>): number => (o.kind === 'some' ? (o.value.y1 - o.value.y0) / H + padH : 0);
    // a rect side of 0 (or none) is "not given", as `if not margin_left` reads it
    const given = (i: 0 | 1 | 2 | 3): Option<number> => (rect.kind === 'some' && rect.value[i] !== 0 ? some(rect.value[i]) : none);
    const gl = given(0), gb = given(1), gr = given(2), gt = given(3);
    const left = gl.kind === 'some' ? gl.value : Math.max(maxOf(hspaces.map((row) => row[0])), 0) + padW + relW(sup.y);
    const right = gr.kind === 'some' ? 1 - gr.value : Math.max(maxOf(hspaces.map((row) => row[maxCols])), 0) + padW;
    const top = gt.kind === 'some' ? 1 - gt.value : Math.max(maxOf(vspaces[0]), 0) + padH + relH(sup.title);
    const bottom = gb.kind === 'some' ? gb.value : Math.max(maxOf(vspaces[maxRows]), 0) + padH + relH(sup.x);
    if (left + right >= 1) { this.warnLayout('UserWarning: Tight layout not applied. The left and right margins cannot be made large enough to accommodate all Axes decorations.'); return none; }
    if (bottom + top >= 1) { this.warnLayout('UserWarning: Tight layout not applied. The bottom and top margins cannot be made large enough to accommodate all Axes decorations.'); return none; }
    let wspace: Option<number> = none, hspace: Option<number> = none;
    if (maxCols > 1) {
      const hs = maxOf(hspaces.flatMap((row) => row.slice(1, -1))) + hpadIn / this.widthIn;
      const hAxes = (1 - right - left - hs * (maxCols - 1)) / maxCols;
      if (hAxes < 0) { this.warnLayout('UserWarning: Tight layout not applied. tight_layout cannot make Axes width small enough to accommodate all Axes decorations'); return none; }
      wspace = some(hs / hAxes);
    }
    if (maxRows > 1) {
      const vs = maxOf(vspaces.slice(1, -1).flat()) + vpadIn / this.heightIn;
      const vAxes = (1 - top - bottom - vs * (maxRows - 1)) / maxRows;
      if (vAxes < 0) { this.warnLayout('UserWarning: Tight layout not applied. tight_layout cannot make Axes height small enough to accommodate all Axes decorations.'); return none; }
      hspace = some(vs / vAxes);
    }
    return some({ left, bottom, right: 1 - right, top: 1 - top, wspace, hspace });
  }
  /** Run layout; one trace per run. */
  toScene(): Scene { arity('Figure.toScene', arguments.length, 0, false); return this.sceneFor('agg'); }
  /** The scene for a device ('agg' rasterizes, 'svg' writes SVG), cached per device by a FigureSpec snapshot. */
  private sceneFor(dev: Device): Scene {
    // Cache by a FigureSpec snapshot: typed arrays are copied, not serialized. One walk compares and re-snapshots,
    // sharing the unchanged subtrees, so a miss (every frame of a pan) costs no deep copy.
    const spec = this.spec();
    const hit = this._layoutCache[dev];
    const prev = hit.kind === 'some' ? hit.value.key : NO_SNAPSHOT, key = resnapshot(prev, spec);
    if (hit.kind === 'some' && key === prev) {
      // Keep meta in sync with the last produced layout
      this.meta = hit.value.meta;
      return this.checkedScene(spec, hit.value.scene, hit.value.issues);
    }
    const root = tracer.startTrace('figure.layout', { axes: this.axes.length, dpi: this.dpi, device: dev });
    try {
      const seen = new Map<string, RenderDiagnostic>();
      const { scene, meta, annot } = withGlyphDiagnostics(seen, () => layoutFigure(spec, tracer, dev));
      const issues = [...seen.values()];
      this.meta = meta;
      root.setAttribute('nodes', scene.nodes.length);
      this._layoutCache[dev] = some({ key, scene, meta, annot, issues });
      return this.checkedScene(spec, scene, issues);
    } catch (e) { root.recordException(e); throw e; } finally { root.end(); }
  }
  /** toSVG's keywords: the id prefix, path data precision, and the annotated-SVG parts of the current layout (none for plain SVG). */
  private svgOptions(kwargs: Kwargs, fn: string): { readonly prefix: string; readonly pd: PathData; readonly annot: readonly SvgAxesAnnot[] } {
    const kw = new KwReader(kwargs, fn);
    const pd = kw.read(['precision'], (v): Result<PathData> => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 4
      ? ok({ kind: 'compact', decimals: v }) : err(`precision must be an integer from 0 to 4, got ${JSON.stringify(v)}`)), () => DEFAULT_PATH_DATA);
    const interactive = kw.read(['interactive'], bool('interactive'), () => false);
    const prefix = kw.read(['idPrefix'], (v): Result<string> => (typeof v === 'string' && /^[A-Za-z_][\w.-]*$|^$/.test(v) ? ok(v) : err(`idPrefix must be an XML name (letters, digits, _ . -), got ${JSON.stringify(v)}`)), () => '');
    kw.done();
    if (!interactive) return { prefix, pd, annot: [] };
    this.sceneFor('svg');
    const cached = this._layoutCache.svg;
    if (cached.kind !== 'some') return { prefix, pd, annot: [] };
    // sidecar pixels at the path data's own rounding when it is coarser than their 0.01 px, so they land on drawn vertices
    const spec = this.spec(), annot = cached.value.annot, write = sidecarWriter(), dp = Math.min(2, pd.kind === 'compact' ? pd.decimals : 4);
    return { prefix, pd, annot: tracer.span('render.annotate', { axes: annot.length }, () => annot.map((a, k) => ({ nodes: a.nodes, sidecar: write(spec.axes[k], a, dp, this.dpi) }))) };
  }
  /**
   * toSVG({ precision, interactive, idPrefix }) — the figure as an SVG document string, as matplotlib's SVG backend writes it.
   * precision (mpl's own, 0–4): path coordinates (line and path `d`, marker positions) rounded to that many decimals, a
   * repeated command letter written once, and line vertices that round onto the previous one dropped. Omitted, the
   * output is unchanged (4 decimals).
   * interactive: true (default false) also wraps each Axes in <g data-mpl-axes="k"> with a JSON sidecar in
   * <metadata class="mpl-axes"> (axes box, scales, limits, each artist's data and pixel points, legend boxes) for
   * the mpl/interactive client: hover readouts, tooltips, highlighting and legend toggles. Drawing is unchanged.
   * The writer is opt-in code: registerSidecar(sidecar) with `sidecar` from mpl/annotate first, or this throws.
   * idPrefix (default '') prefixes every element id, so several SVGs can be inlined in one HTML page.
   */
  toSVG(kwargs: Kwargs = {}): string {
    arity('Figure.toSVG', arguments.length, 0, true);
    const o = this.svgOptions(kwargs, 'toSVG');
    const scene = this.sceneFor('svg');
    return tracer.span('render.svg', { topNodes: scene.nodes.length }, (sp) => {
      const out = iolistToString(svgIO(scene, tracer, this.theme.svgText, o.prefix, o.pd, o.annot));
      sp.setAttribute('bytes', out.length).setAttribute('leaves', scene.nodes.reduce((a, n) => a + leafCount(n), 0));
      return out;
    });
  }
  /** svgChunks({ precision, interactive, idPrefix }) — the SVG as a generator of string chunks (keywords as in toSVG). */
  svgChunks(kwargs: Kwargs = {}): Generator<string> { arity('Figure.svgChunks', arguments.length, 0, true); const o = this.svgOptions(kwargs, 'svgChunks'); return svgChunks(this.sceneFor('svg'), tracer, this.theme.svgText, o.prefix, o.pd, o.annot); }
  /** svgStream({ precision, interactive, idPrefix }) — the SVG as a byte stream (Workers, browsers, Node; keywords as in toSVG). */
  svgStream(kwargs: Kwargs = {}): ReadableStream<Uint8Array> { arity('Figure.svgStream', arguments.length, 0, true); const o = this.svgOptions(kwargs, 'svgStream'); return svgStream(this.sceneFor('svg'), tracer, this.theme.svgText, o.prefix, o.pd, o.annot); }

  /**
   * Layout at a savefig dpi (matplotlib Figure.savefig(dpi=…)). Default is this.dpi
   * (rc savefig.dpi = 'figure'). Does not mutate the figure's dpi or layout cache.
   */
  private sceneAtDpi(dpi: number): Scene {
    if (dpi === this.dpi) return this.toScene();
    const spec = { ...this.spec(), dpi };
    const root = tracer.startTrace('figure.layout', { axes: this.axes.length, dpi, savefig: true });
    try {
      const seen = new Map<string, RenderDiagnostic>();
      const { scene } = withGlyphDiagnostics(seen, () => layoutFigure(spec, tracer));
      root.setAttribute('nodes', scene.nodes.length);
      return this.checkedScene(spec, scene, [...seen.values()]);
    } catch (e) { root.recordException(e); throw e; } finally { root.end(); }
  }

  /** Resolve savefig dpi from kwargs: dpi, or scale × figure.dpi (not both). Omitted → figure dpi. */
  private saveDpi(kw: KwReader, fn: string): number {
    const dpiV = kw.get(['dpi']);
    const scaleV = kw.get(['scale']);
    if (dpiV.kind === 'some' && scaleV.kind === 'some') {
      throw new TypeError(`${fn}() got both dpi and scale (pass one)`);
    }
    if (dpiV.kind === 'some') return saveDpiOf(dpiV.value, 'dpi');
    if (scaleV.kind === 'some') {
      const s = saveDpiOf(scaleV.value, 'scale');
      return saveDpiOf(this.dpi * s, 'dpi (= figure.dpi × scale)');
    }
    return this.dpi;
  }

  /**
   * toRGBA({ dpi | scale, out }) — RGBA8 pixels (straight alpha), rasterized like matplotlib's Agg backend.
   * out: a canvas from an earlier toRGBA that the caller no longer needs (e.g. the previous frame's, after
   * putImageData). When it has this render's size it is cleared and drawn into, and the result shares its buffers;
   * otherwise a new canvas is returned. Without out, every call returns a new canvas that nothing else touches.
   */
  toRGBA(kwargs: Kwargs = {}): Canvas {
    arity('Figure.toRGBA', arguments.length, 0, true);
    const kw = new KwReader(kwargs, 'toRGBA');
    const dpi = this.saveDpi(kw, 'toRGBA');
    const out = kw.read(['out'], (v): Result<Option<Canvas>> => { const c = parseCanvas(v); return c.ok ? ok(some(c.value)) : err(c.error); }, (): Option<Canvas> => none);
    kw.done();
    const scene = this.sceneAtDpi(dpi);
    return tracer.span('render.raster', { w: scene.width, h: scene.height, dpi },
      () => (out.kind === 'some' ? renderRGBAInto(out.value, scene, tracer) : renderRGBA(scene, tracer)));
  }
  /**
   * toPNG({ colors, dpi, scale }) — PNG bytes via CompressionStream. dpi is matplotlib savefig dpi
   * (default: figure dpi); scale is a convenience for dpi = figure.dpi × scale. Writes pHYs like Agg.
   */
  toPNG(kwargs: Kwargs = {}): Promise<Uint8Array> {
    arity('Figure.toPNG', arguments.length, 0, true);
    const kw = new KwReader(kwargs, 'toPNG');
    const colors = kw.read(['colors'], paletteColors, (): Option<number> => none);
    const dpi = this.saveDpi(kw, 'toPNG');
    kw.done();
    return encodePNG(this.toRGBA({ dpi }), { colors });
  }
  /**
   * toPNGSync({ colors, level, dpi, scale }) — PNG bytes synchronously. dpi/scale as in toPNG;
   * level (1..9) is the built-in deflate effort. Matches matplotlib fig.savefig(…, format='png', dpi=D)
   * pixel-for-pixel, including the pHYs chunk.
   */
  toPNGSync(kwargs: Kwargs = {}): Uint8Array {
    arity('Figure.toPNGSync', arguments.length, 0, true);
    const kw = new KwReader(kwargs, 'toPNGSync');
    const colors = kw.read(['colors'], paletteColors, (): Option<number> => none);
    const level = kw.read(['level'], (v): Result<Option<number>> => (Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 9 ? ok(some(Number(v))) : err('level must be an integer in 1..9')), (): Option<number> => none);
    const dpi = this.saveDpi(kw, 'toPNGSync');
    kw.done();
    const scene = this.sceneAtDpi(dpi);
    const c = tracer.span('render.raster', { w: scene.width, h: scene.height, dpi }, () => renderScratch(scene, tracer));
    return tracer.span('png.encode', { w: c.w, h: c.h, dpi }, (sp) => { const b = encodePNGSync(c, { colors, level }); sp.setAttribute('bytes', b.length); return b; });
  }
  /** pngStream({ colors, dpi, scale }) — PNG as a byte stream; dpi/scale as in toPNG. */
  pngStream(kwargs: Kwargs = {}): ReadableStream<Uint8Array> {
    arity('Figure.pngStream', arguments.length, 0, true);
    const kw = new KwReader(kwargs, 'pngStream');
    const colors = kw.read(['colors'], paletteColors, (): Option<number> => none);
    const dpi = this.saveDpi(kw, 'pngStream');
    kw.done();
    return pngStream(this.toRGBA({ dpi }), { colors });
  }
}

/** A major tick label (Tick.label1): its text, and the Text setters mpl supports. */
export type TickLabelText = {
  readonly get_text: () => string;
  readonly set_fontweight: (w: unknown) => void;
  readonly set_color: (c: unknown) => void;
  readonly set_fontsize: (s: unknown) => void;
  readonly set_rotation: (r: unknown) => void;
  readonly set_ha: (h: unknown) => void;
  readonly set_visible: (v: unknown) => void;
  readonly set: (kwargs: Kwargs) => void;
};
export type TransformRef = { readonly kind: 'transform'; readonly coords: TextCoords };
const parseCoords = (o: Option<unknown>): Result<TextCoords> => (o.kind === 'some' && (o.value === 'data' || o.value === 'axes') ? ok(o.value) : err('unknown transform'));
/** A parser for an optional keyword: its value as some(v), so a default can be chosen later. */
const optionOf = <T>(p: (v: unknown) => Result<T>) => (v: unknown): Result<Option<T>> => { const r = p(v); return r.ok ? ok(some(r.value)) : err(r.error); };
const orElse = <T>(o: Option<T>, d: T): T => (o.kind === 'some' ? o.value : d);
const weightOf = (v: unknown): Result<number> => (typeof v === 'number' || typeof v === 'string' ? ok(parseWeight(v)) : err('fontweight must be a number or a weight name'));
/** 'data' | '<figure|axes|offset> <points|pixels|fontsize|fraction>'; 'offset …' only for textcoords. */
/** A palette PNG's color budget: an integer in 1..256 (a PNG palette holds at most 256 entries). */
const paletteColors = (v: unknown): Result<Option<number>> =>
  (Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 256 ? ok(some(Number(v))) : err(`colors must be an integer in 1..256, got ${JSON.stringify(v)}`));

/** savefig dpi: finite and > 0, capped so a canvas stays below ~100 MP at typical figsizes. */
const MAX_SAVE_DPI = 10_000;

function saveDpiOf(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || !(v > 0)) {
    const shown = typeof v === 'number' ? String(v) : JSON.stringify(v);
    throw new RangeError(`${what} must be a finite number > 0, got ${shown}`);
  }
  if (v > MAX_SAVE_DPI) throw new RangeError(`${what} must be ≤ ${MAX_SAVE_DPI}, got ${v}`);
  return v;
}
/** The first set colour of several, in precedence order. */
const firstPaint = (...xs: readonly Option<Paint>[]): Option<Paint> => xs.reduce((acc, x) => (acc.kind === 'some' ? acc : x), none);

/** One annotate() coordinate in its axis' system: 'data' through the axis converter, anything else a plain number. */
function annotationValue(v: unknown, c: AnnotationCoords, axis: Axis, what: string): number {
  switch (c.kind) {
    case 'data': return unwrap(axis.position(v, `annotate: ${what}`));
    case 'relative':
      if (typeof v === 'number') return v;
      throw new TypeError(`annotate: ${what} must be a number in '${c.ref} ${c.unit}' coordinates (a Date or category needs 'data')`);
    default: return assertNever(c);
  }
}
/** xycoords / textcoords: one coordinate system for both axes, or an [x, y] pair of them. */
function parseAnnotationCoords(v: unknown, what: 'xycoords' | 'textcoords'): Result<AnnotationCoordPair> {
  if (Array.isArray(v)) {
    if (v.length !== 2) return err(`${what} as a pair must have two entries, got ${v.length}`);
    const x = parseAnnotationSystem(v[0], what), y = parseAnnotationSystem(v[1], what);
    return !x.ok ? x : !y.ok ? y : ok({ x: x.value, y: y.value, pair: true });
  }
  const c = parseAnnotationSystem(v, what);
  return c.ok ? ok({ x: c.value, y: c.value, pair: false }) : c;
}
function parseAnnotationSystem(v: unknown, what: 'xycoords' | 'textcoords'): Result<AnnotationCoords> {
  if (v === 'data') return ok({ kind: 'data' });
  const parts = typeof v === 'string' ? v.split(' ') : [];
  const [ref, unit] = parts;
  const refOk = ref === 'figure' || ref === 'axes' || (ref === 'offset' && what === 'textcoords');
  const unitOk = unit === 'points' || unit === 'pixels' || unit === 'fontsize' || (unit === 'fraction' && ref !== 'offset');
  return parts.length === 2 && refOk && unitOk
    ? ok({ kind: 'relative', ref, unit })
    : err(`${what} must be 'data' or '<figure|axes${what === 'textcoords' ? '|offset' : ''}> <points|pixels|fontsize|fraction>' (or a pair of them), got ${JSON.stringify(v)}`);
}
const parseHAlign = (v: unknown): Result<HAlign> => (v === 'left' || v === 'center' || v === 'right' ? ok(v) : err(`ha must be 'left', 'center' or 'right'`));
const parseVAlign = (v: unknown): Result<VAlign> => (v === 'top' || v === 'bottom' || v === 'center' || v === 'baseline' || v === 'center_baseline' ? ok(v) : err(`va must be one of top, bottom, center, baseline, center_baseline`));
const unitInterval = (name: string) => (v: unknown): Result<number> => (typeof v === 'number' && v >= 0 && v <= 1 ? ok(v) : err(`${name} must be a number in [0, 1]`));

/** Keyword arguments of subplots(): the Figure's, the grid's, and squeeze (each may be left out). */
export type SubplotsKwargs = Kwargs & Partial<{
  readonly style: unknown; readonly rc: Readonly<Record<string, unknown>>; readonly figsize: readonly [number, number]; readonly dpi: number;
  readonly sharex: boolean | Share; readonly sharey: boolean | Share; readonly squeeze: boolean;
  readonly gridspec_kw: Partial<{
    readonly left: number; readonly bottom: number; readonly right: number; readonly top: number;
    readonly wspace: number; readonly hspace: number; readonly width_ratios: readonly number[]; readonly height_ratios: readonly number[];
  }>;
}>;
/** A row-major grid of Axes: grid[row][col]. */
export type AxesGrid2D = readonly (readonly Axes[])[];
/** What subplots() can return when the shape is only known at run time. */
export type SubplotsAxes = Axes | readonly Axes[] | AxesGrid2D;
/**
 * The axes value subplots(nrows, ncols, { squeeze }) returns, from the literal types of its arguments:
 * squeeze=false: always rows of Axes; 1x1: one Axes; one row or column: a flat array; otherwise rows.
 * With non-literal sizes the shape is decided at run time, so it is the union.
 */
export type SubplotsResult<R extends number, C extends number, S extends boolean> =
  [S] extends [false] ? AxesGrid2D
  : number extends R ? SubplotsAxes : number extends C ? SubplotsAxes
  : [R] extends [1] ? ([C] extends [1] ? Axes : readonly Axes[])
  : [C] extends [1] ? readonly Axes[] : AxesGrid2D;

/** subplots() / subplots({ style, rc, figsize, dpi }) -> [fig, ax] */
export function subplots(): readonly [Figure, Axes];
export function subplots(kwargs: SubplotsKwargs): readonly [Figure, Axes];
/** subplots(nrows) -> [fig, axes]: a column of nrows Axes (one Axes when nrows is 1) */
export function subplots<R extends number>(nrows: R): readonly [Figure, SubplotsResult<R, 1, true>];
/** subplots(nrows, ncols) -> [fig, axes], squeezed as matplotlib does (SubplotsResult) */
export function subplots<R extends number, C extends number>(nrows: R, ncols: C): readonly [Figure, SubplotsResult<R, C, true>];
/** subplots(nrows, ncols, { sharex, sharey, squeeze = true, gridspec_kw, style, rc, figsize, dpi }) -> [fig, axes] */
export function subplots<R extends number, C extends number, S extends boolean = true>(
  nrows: R, ncols: C, kwargs: SubplotsKwargs & Partial<{ readonly squeeze: S }>): readonly [Figure, SubplotsResult<R, C, S>];
export function subplots(...args: readonly unknown[]): readonly [Figure, SubplotsAxes] {
  const [a, b, c] = args;
  if (args.length === 0 || isPlainObject(a)) {
    const fig = new Figure(isPlainObject(a) ? a : {});
    return [fig, fig.add_subplot()];
  }
  const kwargs: Kwargs = isPlainObject(c) ? c : {};
  const figKeys = new Set(['style', 'rc', 'figsize', 'dpi']);
  const pickKw = (f: (k: string) => boolean): Kwargs => Object.fromEntries(Object.entries(kwargs).filter(([k]) => f(k)));
  const squeezeRaw = prop(kwargs, 'squeeze');
  const squeeze = squeezeRaw.kind === 'some' && !isNullish(squeezeRaw.value) ? unwrap(bool('squeeze')(squeezeRaw.value)) : true;
  const fig = new Figure(pickKw((k) => figKeys.has(k)));
  const rows = fig.subplots(positiveInt('nrows', a), args.length < 2 ? 1 : positiveInt('ncols', b), pickKw((k) => !figKeys.has(k) && k !== 'squeeze'));
  if (!squeeze) return [fig, rows];
  // np.squeeze: drop the length-1 dimensions; a single Axes is returned as itself
  if (rows.length === 1 && rows[0].length === 1) return [fig, rows[0][0]];
  if (rows.length === 1) return [fig, rows[0]];
  if (rows[0].length === 1) return [fig, rows.map((r) => r[0])];
  return [fig, rows];
}
