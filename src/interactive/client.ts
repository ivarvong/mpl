// mpl/interactive: hover readouts, nearest-point tooltips, artist highlighting and legend toggles over SVGs written
// by fig.toSVG({ interactive: true }). Zero dependencies, no framework, nothing re-rendered: it reads each Axes'
// sidecar (<g data-mpl-axes="k"><metadata class="mpl-axes">, schema in src/render/annotate.ts), maps the pointer
// with getScreenCTM (so scaled, responsive and several inlined SVGs all work), and only toggles classes and draws a
// small overlay. Theming is CSS custom properties (--mpl-*) and classes (.mpl-*); see README, "Interactive SVG".
// When the SVG's content is replaced (mpl/zoom re-renders it), an `mpl:render` event on the <svg> re-reads the new
// sidecars; legend toggles carry over.
//
//   import { attach } from 'mpl/interactive';
//   const detach = attach(document);      // every annotated SVG under the root

/** One axis of an Axes as the sidecar describes it. `lim` is the view interval (inverted when lim[0] > lim[1]); `g` the
 *  index of the Axes that leads its share group (sharex/sharey/twinx), -1 when the sidecar predates it; `t` the axis
 *  label; `fixed` whether the axis has fixed tick labels (set_xticklabels) and `tk` those labels as [loc, text] pairs; `step` the resolution of the value being formatted (days on a date axis; 0 when unknown: the client fills it in). */
export type AxisInfo = { readonly s: string; readonly lim: readonly [number, number]; readonly b: number; readonly names: readonly string[]; readonly px: number; readonly g: number; readonly t: string; readonly step: number; readonly fixed: boolean; readonly tk: readonly (readonly [number, string])[] };
/** One artist: its kind, label, colour and points (data `d` and pixel `p`, flat x/y pairs), as the sidecar has them. */
export type ArtistInfo = {
  readonly n: number; readonly i: number; readonly k: string; readonly l: string; readonly c: string; readonly s: string; readonly ds: string;
  readonly d: readonly number[]; readonly p: readonly number[]; readonly b: readonly number[]; readonly r: number;
};
export type AxesInfo = {
  readonly box: readonly [number, number, number, number]; readonly x: AxisInfo; readonly y: AxisInfo; readonly cb: boolean;
  readonly a: readonly ArtistInfo[]; readonly lg: readonly (readonly number[])[]; readonly ti: string;
};
/** Formats a value on an axis for display (`exact`: a data point, not the cursor); the default is formatValue. A custom
 *  formatter's text is used as is: the axis unit is only appended to the default formatter's. */
export type Format = (v: number, axis: AxisInfo, which: 'x' | 'y', exact: boolean, svg: SVGSVGElement) => string;

// ---------------------------------------------------------------- sidecar parsing (no casts: parse, don't assert)
type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && !!v && !Array.isArray(v);
const field = (o: unknown, k: string, d = 0): unknown => (isObj(o) && Object.hasOwn(o, k) ? o[k] : d);
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const nums = (v: unknown): number[] => list(v).filter((n): n is number => typeof n === 'number');
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const num = (v: unknown, d: number): number => (typeof v === 'number' ? v : d);

/** A sidecar axis' fixed tick labels: [loc, text] pairs. Bad rows are dropped. */
const tickLabels = (v: unknown): readonly (readonly [number, string])[] =>
  list(v).flatMap((r): (readonly [number, string])[] => (Array.isArray(r) && typeof r[0] === 'number' && typeof r[1] === 'string' ? [[r[0], r[1]]] : []));
/** Choose only a unique, roundoff-close tick, never a nearby value on a large-offset axis. */
export function tickLabelAt(tk: readonly (readonly [number, string])[], v: number): string {
  let best = Infinity, second = Infinity, label = '';
  for (const [loc, text] of tk) {
    const d = Math.abs(loc - v);
    if (d < best) { second = best; best = d; label = text; }
    else if (d < second) second = d;
  }
  return best < second && best <= 4 * Number.EPSILON * Math.abs(v) ? label : '';
}

function axisOf(o: unknown, px: number): AxisInfo {
  const [lo = 0, hi = 1] = nums(field(o, 'lim')), s = str(field(o, 's'), 'linear'), tk = field(o, 'tk');
  return {
    s, lim: [lo, hi], b: num(field(o, s === 'twoslope' ? 'mid' : 'b', 10), 10),
    names: list(field(o, 'names')).map(String), px, g: num(field(o, 'g', -1), -1), t: str(field(o, 't')),
    step: 0, fixed: Array.isArray(tk), tk: tickLabels(tk),
  };
}

/** The sidecar JSON of one Axes, parsed. Throws on text that is not JSON. */
export function parseSidecar(text: string): AxesInfo {
  const j: unknown = JSON.parse(text);
  const [left = 0, top = 0, right = 0, bottom = 0] = nums(field(j, 'box'));
  return {
    box: [left, top, right, bottom], x: axisOf(field(j, 'x'), right - left), y: axisOf(field(j, 'y'), bottom - top), cb: field(j, 'cb') === 1,
    a: list(field(j, 'a')).map((o: unknown, i): ArtistInfo => ({
      i, n: num(field(o, 'n'), 0), k: str(field(o, 'k')), l: str(field(o, 'l')), c: str(field(o, 'c'), 'currentColor'), s: str(field(o, 's'), 'xy'), ds: str(field(o, 'ds')),
      d: nums(field(o, 'd')), p: nums(field(o, 'p')), b: nums(field(o, 'b')), r: num(field(o, 'r'), 0),
    })),
    lg: list(field(j, 'lg')).map(nums).filter((e) => e.length === 5), ti: str(field(j, 'ti')),
  };
}

// ---------------------------------------------------------------- data <-> pixel (the inverse of core/frame.ts)
// For a two-slope colorbar b holds the center instead of a log base.
const fwd = (a: AxisInfo, v: number): number => a.s === 'twoslope'
  ? (v - a.b) / (v < a.b ? a.b - a.lim[0] : a.lim[1] - a.b)
  : a.s === 'log' ? Math.log(v) / Math.log(a.b) : v;
const inv = (a: AxisInfo, v: number): number => a.s === 'twoslope'
  ? a.b + v * (v < 0 ? a.b - a.lim[0] : a.lim[1] - a.b)
  : a.s === 'log' ? a.b ** v : v;

const bounds = (a: AxisInfo): number[] => a.lim.map((v) => fwd(a, v));

/** A pixel (SVG user units, y down) to data on one axis of an Axes. */
export function pixelToData(ax: AxesInfo, which: 'x' | 'y', p: number): number {
  const a = ax[which], t = which === 'x' ? (p - ax.box[0]) / a.px : (ax.box[3] - p) / a.px;
  const [v0, v1] = bounds(a);
  return inv(a, v0 + t * (v1 - v0));
}
/** Data to a pixel (SVG user units, y down) on one axis of an Axes. */
export function dataToPixel(ax: AxesInfo, which: 'x' | 'y', v: number): number {
  const a = ax[which];
  const [v0, v1] = bounds(a), t = (fwd(a, v) - v0) / (v1 - v0);
  return which === 'x' ? ax.box[0] + t * a.px : ax.box[3] - t * a.px;
}

// ---------------------------------------------------------------- formatting
const trim = (s: string): string => (/^-0\.?0*$/.test(s) ? s.slice(1) : s);
const clip0 = (s: string): string => trim(s.includes('.') ? s.replace(/\.?0+$/, '') : s);
const SEC = 1 / 86400, MIN = 1 / 1440;

/** A date at resolution `r` days: "2026", "Nov 2026", "Nov 5", "Nov 5, 08:40", "Nov 5, 08:40:05", "Nov 5, 08:40:05.25".
 *  Rounded to that resolution, in UTC; the year only when the axis crosses one. */
function formatDate(v: number, a: AxisInfo, r: number): string {
  const digits = r >= SEC ? 0 : r >= SEC / 10 ? 1 : r >= SEC / 100 ? 2 : 3;
  const unit = r >= 1 ? 1 : r >= MIN ? MIN : r >= SEC ? SEC : SEC / 10 ** digits;
  const d = new Date(Math.round(Math.round(v / unit) * unit * 864e5)), y = d.getUTCFullYear();
  if (!Number.isFinite(y) || r >= 360) return String(y);
  const mon = d.toUTCString().slice(8, 11); // RFC 7231 always uses an English three-letter month.
  if (r >= 28) return `${mon} ${y}`;
  const crosses = new Date(a.lim[0] * 864e5).getUTCFullYear() !== new Date(a.lim[1] * 864e5).getUTCFullYear();
  const day = `${mon} ${d.getUTCDate()}${crosses ? `, ${y}` : ''}`;
  if (r >= 1) return day;
  const length = r >= MIN ? 5 : digits === 0 ? 8 : 9 + digits;
  return day + ', ' + d.toISOString().split('T')[1].slice(0, length);
}

/**
 * Dates in UTC at the resolution they have (the series' `step` for a point, one pixel for the cursor), categories by
 * name, log values to 3 significant digits, linear values to the axis' per-pixel resolution with at least 3 significant
 * digits (a data point keeps no trailing zeros).
 */
export function formatValue(v: number, a: AxisInfo, _which: 'x' | 'y', exact: boolean): string {
  if (!Number.isFinite(v)) return String(v);
  const res = Math.abs(a.lim[1] - a.lim[0]) / Math.max(a.px, 1);
  if (a.s === 'date') return formatDate(v, a, exact && a.step > 0 ? a.step : res);
  if (a.s === 'cat') { const n = a.names[Math.round(v)]; if (typeof n === 'string' && (exact || Math.abs(v - Math.round(v)) < 0.5)) return n; }
  if ((v !== 0 && Math.abs(v) < 1e-10) || (exact && Math.abs(v) >= 1e9)) return String(v);
  if (a.s === 'log') return Math.abs(v) >= 100 ? String(Math.round(v)) : String(Number(v.toPrecision(3)));
  const digits = Math.max(-Math.floor(Math.log10(res)), exact && v !== 0 ? 2 - Math.floor(Math.log10(Math.abs(v))) : 0);
  const text = v.toFixed(clamp(0, 12, digits));
  return exact ? clip0(text) : trim(text);
}

const steps = new WeakMap<ArtistInfo, number>();
// Infer date display resolution from exact UTC milliseconds across the retained samples.
function dateStep(art: ArtistInfo, o: number): number {
  const memo = steps.get(art);
  if (memo) return memo;
  const dates = art.d.filter((_, i) => i % 2 === o).map((v) => new Date(Math.round(v * 864e5)));
  const on = (ms: number): boolean => dates.every((d) => d.getTime() % ms === 0);
  const r = on(864e5)
    ? dates.length > 1 && dates.every((d) => d.getUTCDate() === 1) ? (dates.every((d) => d.getUTCMonth() === 0) ? 365 : 30) : 1
    : ([60000, 1000, 100, 10].find(on) || 1) / 864e5;
  steps.set(art, r);
  return r;
}

const UNIT = /^(%|‰|°[CF]|[nµu]?s|ms|sec|min|hrs?|h|[kKMGTP]?i?[Bb]|bytes?|bps|[kMG]?Hz|[kM]?[WV]|[mck]?m|ft|in|mi|yd|kt|mph|[kh]?Pa|inHg|psi|k?g|rps|qps)$/;
const RATE = /^[^\s/]+ ?\/ ?[^\s/]+$/;
/** An axis label read for units. `plain`: appended to values as is ("ms", from "ms", "latency (ms)" or "Latency [ms]");
 *  `muted`: a rate that reads as a phrase ("requests / s"), shown quietly; `name`: the label without its unit ("latency"). */
export function unitOf(label: string): { readonly plain: string; readonly muted: string; readonly name: string } {
  const t = label.trim(), p = /^(.*?)\s*[([]([^()[\]]{1,12})[)\]]$/.exec(t);
  const bare = p ? p[1] : t, u = p ? p[2].split(',')[0].trim() : t;
  if (UNIT.test(u)) return { plain: u, muted: '', name: p ? bare : '' };
  if (RATE.test(u) && u.length <= 16) return { plain: '', muted: u, name: p ? bare : '' };
  return { plain: '', muted: '', name: p && /^(log|linear|symlog|logit)/i.test(u) ? bare : t };
}
const glue = (v: string, u: string): string => (u === '' ? v : `${v}${/^[%‰°]/.test(u) ? '' : ' '}${u}`);

// ---------------------------------------------------------------- nearest point
export type Hit = { readonly art: ArtistInfo; readonly j: number; readonly dist: number };
/** The nearest visible point to (px, py): ordered series (s 'x' | 'y') snap along their axis (steps to the step
 *  that holds the value there), scatter and unordered lines by 2D distance; across artists, the closest point wins. */
export function nearest(arts: readonly ArtistInfo[], px: number, py: number, off: ReadonlySet<number> = new Set()): readonly Hit[] {
  let best: readonly Hit[] = [];
  for (const art of arts) {
    const n = art.p.length / 2;
    if (n === 0 || off.has(art.i)) continue;
    const o = art.s === 'y' ? 1 : 0, q = o === 1 ? py : px;
    let j = 0, dj = Infinity;
    for (let i = 0; i < n; i++) {
      const d = art.s === 'xy' ? Math.hypot(art.p[2 * i] - px, art.p[2 * i + 1] - py) : Math.abs(art.p[2 * i + o] - q);
      if (d < dj) { dj = d; j = i; }
    }
    if (art.ds !== '' && n > 1) {
      const dir = Math.sign(art.p[2 * (n - 1) + o] - art.p[o]), side = (q - art.p[2 * j + o]) * dir;
      if (art.ds === 'post' && side < 0 && j > 0) j--;
      if (art.ds === 'pre' && side > 0 && j < n - 1) j++;
    }
    const dist = Math.hypot(art.p[2 * j] - px, art.p[2 * j + 1] - py);
    if (best.length === 0 || dist <= best[0].dist) best = [{ art, j, dist }];   // a tie goes to the later artist (stacked on top)
  }
  return best;
}

// ---------------------------------------------------------------- DOM
const NS = 'http://www.w3.org/2000/svg';
const CSS = `[data-mpl-axes] [data-artist]{transition:none}
@media (prefers-reduced-motion:no-preference){[data-mpl-axes] [data-artist]{transition:opacity .12s}}
.mpl-dim{opacity:var(--mpl-dim-opacity,.5)}.mpl-off,.mpl-tip[hidden]{display:none}
.mpl-cross line,.mpl-ghost line{stroke:var(--mpl-crosshair,currentColor);stroke-opacity:var(--mpl-crosshair-opacity,.45);stroke-dasharray:3 3}
.mpl-cross line,.mpl-ghost *,.mpl-dot,.mpl-lg,.mpl-kb{vector-effect:non-scaling-stroke}
.mpl-ghost circle,.mpl-dot{fill:var(--mpl-dot-fill,Canvas);stroke-width:1.5}
.mpl-dot{stroke:var(--mpl-dot,currentColor);stroke-width:2}
.mpl-lg,.mpl-kb{fill:transparent;outline:none}.mpl-lg{cursor:pointer}
.mpl-lg.mpl-lg-off{fill:var(--mpl-legend-off,Canvas);fill-opacity:var(--mpl-legend-off-opacity,.7)}
.mpl-lg:focus-visible,.mpl-kb:focus-visible{stroke:var(--mpl-focus,Highlight);stroke-width:2}
.mpl-tip{position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;width:max-content;max-width:min(var(--mpl-tip-max-width,100vw),var(--mpl-tip-room,100vw));overflow-wrap:anywhere;font:var(--mpl-tip-font,12px/1.4 system-ui,sans-serif);font-variant-numeric:tabular-nums;background:var(--mpl-tip-bg,Canvas);color:var(--mpl-tip-fg,CanvasText);border:1px solid var(--mpl-tip-border,GrayText);border-radius:var(--mpl-tip-radius,4px);padding:var(--mpl-tip-padding,4px 8px);box-shadow:var(--mpl-tip-shadow,0 2px 8px rgb(0 0 0/.18))}
.mpl-tip-compact{font-size:var(--mpl-tip-compact-size,11px);line-height:1.3;padding:var(--mpl-tip-compact-padding,3px 6px)}
.mpl-tip b{font-weight:600;margin-right:.5em}.mpl-tip i{display:inline-block;width:.7em;height:.7em;border-radius:2px;margin-right:.4em}.mpl-tip small{display:block;font-size:var(--mpl-tip-small-size,smaller);opacity:.7}.mpl-tip u,.mpl-tip-r:not(.mpl-tip-active){text-decoration:none;opacity:.7}.mpl-tip-h{margin-top:.3em}`;

const attrs = (e: Element, values: Readonly<Record<string, string | number>>): void => {
  for (const [k, v] of Object.entries(values)) e.setAttribute(k, String(v));
};
// Match the exact retained coordinate in data space, including samples drawn at the same pixel.
const sampleAt = (s: ArtistInfo, v: number, axis: number): number => s.d.findIndex((d, i) => d === v && i % 2 === axis);
const display = (e: SVGElement, on: boolean): void => { e.style.display = on ? '' : 'none'; };
const point = (dot: SVGCircleElement, s: ArtistInfo, j: number): void => attrs(dot, { cx: s.p[2 * j], cy: s.p[2 * j + 1] });
const el = <K extends keyof SVGElementTagNameMap>(tag: K, values: Readonly<Record<string, string | number>>): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(NS, tag);
  attrs(e, values);
  return e;
};
const html = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.textContent = text;
  e.className = cls;
  return e;
};

/** Keyboard stepping on a focused plot: the point index step per key (Home/End jump, Up/Down change series). */
const KEYS: Readonly<Record<string, number>> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 0, ArrowUp: 0, Home: 0, End: 0 };

const inside = (b: AxesInfo['box'], x: number, y: number): boolean => x >= b[0] - 1 && x <= b[2] + 1 && y >= b[1] - 1 && y <= b[3] + 1;

// ---------------------------------------------------------------- sync: which Axes read and move together
/** Whether two Axes show the same x: the same kind of scale (never categories), x-limits at least 80% the same
 *  (intersection over union), and each holding data along x (a series with points on a date axis; on a linear or log axis
 *  a series ordered along x, so scatter plots and horizontal bars, whose x is a value and not a position, stay apart). */
function sameX(a: AxesInfo, b: AxesInfo): boolean {
  if (a.x.s !== b.x.s || a.x.s === 'cat' || a.cb || b.cb) return false;
  const along = (q: AxesInfo): boolean => q.a.some((s) => s.p.length > 0 && (q.x.s === 'date' || s.s === 'x'));
  if (!along(a) || !along(b)) return false;
  const x = bounds(a.x), y = bounds(b.x);
  const lo1 = Math.min(...x), hi1 = Math.max(...x), lo2 = Math.min(...y), hi2 = Math.max(...y);
  const union = Math.max(hi1, hi2) - Math.min(lo1, lo2);
  return union > 0 && (Math.min(hi1, hi2) - Math.max(lo1, lo2)) / union >= 0.8;
}
type Entry = { readonly svg: SVGSVGElement; readonly k: number; readonly info: AxesInfo; readonly gid: number; readonly lead: boolean };
/** `paint` returns the readout of its synced panels at that x (`readout: 'synced'`): a heading and rows per panel. */
type Painter = { readonly paint: (gid: number, v: number, skip: readonly Live[], hit: readonly Hit[], read: boolean) => readonly HTMLElement[]; readonly clear: () => void };
/** The Axes that sync with each other: one per figure by default, one per name across figures. */
export type Hub = { readonly entries: Entry[]; readonly painters: Set<Painter>; readonly zooms: Set<HubZoom>; last: readonly number[] };
/** A zoom controller as its hub sees it: another figure's x-limits arriving, and a reset. */
export type HubZoom = { readonly svg: SVGSVGElement; readonly setX: (key: string, u: readonly [number, number]) => void; readonly reset: () => void };
const named = new Map<string, Hub>(), bySvg = new WeakMap<SVGSVGElement, Hub>();
const newHub = (): Hub => ({ entries: [], painters: new Set(), zooms: new Set(), last: [] });
/** The hub of `svg` for a `sync` option: true its own figure, a name shared across figures, false none (an empty list). */
export function hubFor(sync: boolean | string, svg: SVGSVGElement): readonly Hub[] {
  if (sync === false) return [];
  const m = typeof sync === 'string' ? named.get(sync) : bySvg.get(svg);
  if (m) return [m];
  const h = newHub();
  if (typeof sync === 'string') named.set(sync, h); else bySvg.set(svg, h);
  return [h];
}
/** The sync group of Axes `k` of `svg`, fixed by its first-paint limits (a zoomed view must not change who it syncs with).
 *  Axes sharing an x axis (sharex, twinx) are one group; otherwise an Axes joins the first group whose leader it matches. */
export function groupOf(h: Hub, svg: SVGSVGElement, k: number, info: AxesInfo): number {
  const known = h.entries.find((e) => e.svg === svg && e.k === k);
  if (known) return known.gid;
  const peer = h.entries.find((e) => e.svg === svg && info.x.g >= 0 && e.info.x.g === info.x.g && !info.cb)
    || h.entries.find((e) => e.lead && sameX(e.info, info));
  const gid = peer ? peer.gid : h.entries.reduce((m, e) => Math.max(m, e.gid + 1), 0);
  h.entries.push({ svg, k, info, gid, lead: !peer });
  return gid;
}

type Live = { readonly k: number; readonly info: AxesInfo; readonly groups: ReadonlyMap<number, readonly Element[]>; readonly off: Set<number> };
/** The SVG currently showing the readout: what another SVG, a tap outside, Escape or a scroll asks of it. */
type Owner = { readonly svg: SVGSVGElement; readonly hide: () => void; readonly place: () => void };
/** The tooltip one attach() shares among its SVGs, its settings, and which SVG holds it (at most one). */
type Tip = Required<AttachOptions> & { readonly el: HTMLDivElement; on: readonly Owner[] };

/** The part of `svg` the reader can see, as client [left, top, right, bottom]: its box cut by the viewport and any
 *  ancestor that clips (a sideways-scrolling figure). Empty (right <= left) when it is out of view. */
function room(svg: SVGSVGElement): readonly number[] {
  const r = svg.getBoundingClientRect();
  let l = Math.max(r.left, 0), t = Math.max(r.top, 0), R = Math.min(r.right, innerWidth), B = Math.min(r.bottom, innerHeight);
  for (let p = svg.parentElement; p; p = p.parentElement) {
    if (getComputedStyle(p).overflow === 'visible') continue;
    const q = p.getBoundingClientRect();
    l = Math.max(l, q.left); t = Math.max(t, q.top); R = Math.min(R, q.right); B = Math.min(B, q.bottom);
  }
  return [l, t, R, B];
}
const clamp = (lo: number, hi: number, v: number): number => Math.max(lo, Math.min(hi, v));
const onLegend = (e: Event): boolean => e.target instanceof Element && e.target.classList.contains('mpl-lg');

/** Wire one annotated SVG, and again whenever its content is re-rendered (`mpl:render`); returns its detach function. */
function wire(svg: SVGSVGElement, tip: Tip): () => void {
  const offs = new Map<number, Set<number>>();   // legend toggles by Axes index: they survive a re-render
  const at: number[] = [];                        // [x, y, touch 0|1] of the last pointer readout, in SVG user units
  let undo = wireContent(svg, tip, offs, at, false);
  // the readout stays up when it was (a wheel zoom under a resting pointer, a tapped value); whoever replaced the content keeps focus
  const rerender = (): void => { const shown = tip.on.some((o) => o.svg === svg); undo(); undo = wireContent(svg, tip, offs, at, shown); };
  svg.addEventListener('mpl:render', rerender);
  return () => {
    svg.removeEventListener('mpl:render', rerender); undo();
    for (const h of hubFor(tip.sync, svg)) for (let i = h.entries.length - 1; i >= 0; i--) if (h.entries[i].svg === svg) h.entries.splice(i, 1);
  };
}

function wireContent(svg: SVGSVGElement, tip: Tip, offs: Map<number, Set<number>>, at: number[], shown: boolean): () => void {
  const { format } = tip, custom = format !== formatValue;
  /** One series' value at point j: swatch, name (or a muted fallback), value and unit. barh: the value is along x. */
  const valueRow = (info: AxesInfo, art: ArtistInfo, j: number, under: string[], cls = ''): HTMLElement => {
    const horiz = art.s === 'y', V = horiz ? info.x : info.y, vw = horiz ? 'x' : 'y';
    const val = art.d[2 * j + (horiz ? 0 : 1)], base = art.b[j] || 0;
    // the unit from the value axis' label, else from the title ("API latency (ms, log)")
    const vu = unitOf(V.t || info.ti), head = html('div', '', cls), sw = html('i');
    sw.style.background = art.c;
    head.append(sw);
    // an unlabelled artist is named, muted, by the value axis' label or else the Axes title, without their parentheses
    const name = art.l || [unitOf(V.t).name, info.ti.replace(/\s*[([].*$/, '')].find((t) => t && t.length <= 28);
    if (name) head.append(html(art.l ? 'b' : 'u', name), ' ');
    const showValue = (n: number, axis: AxisInfo): string => {
      const text = format(n, axis, vw, true, svg);
      return custom ? text : glue(text, vu.plain);
    };
    head.append(html('span', showValue(val - base, base ? { ...V, s: 'linear' } : V)));
    if (!custom && vu.muted) head.append(' ', html('u', vu.muted));
    if (base) under.push(showValue(val, V) + ' total');
    if (art.n > 0) under.push(`sampled ${art.d.length / 2} of ${art.n}`);
    if (cls && under.length) head.append(' ', html('small', under.join(' · ')));
    return head;
  };
  /** Where point j sits along the position axis, as that axis shows it: a fixed-tick axis shows only a point on a tick.
   *  `shared`: the unit may come from another Axes sharing that axis (a sharex stack labels only its bottom one). */
  const position = (info: AxesInfo, art: ArtistInfo, j: number, shared: boolean): string[] => {
    const o = art.s === 'y' ? 1 : 0, key = o ? 'y' : 'x', P = info[key], v = art.d[2 * j + o];
    if (!custom && P.fixed) return [tickLabelAt(P.tk, v)].filter(Boolean);
    const text = format(v, P.s === 'date' ? { ...P, step: dateStep(art, o) } : P, key, true, svg);
    if (custom || P.s === 'date' || P.s === 'cat') return [text];
    const label = (!P.t && shared && P.g >= 0 && axes.map(({ info: b }) => b[key]).find((q) => q.g === P.g && q.t)) || P;
    return [glue(text, unitOf(label.t).plain)];
  };
  /** Match the exact retained coordinate. Pixel proximity alone can show a value from another
   *  timestamp, or carry a shorter series past its end. Keep the active index for repeated positions. */
  const panelRows = (a: Live, { art, j }: Hit): readonly HTMLElement[] => {
    const o = art.s === 'y' ? 1 : 0, v = art.d[2 * j + o], labelled = a.info.a.some((s) => s.l);
    const rows: HTMLElement[] = [];
    for (const s of a.info.a) {
      if (a.off.has(s.i) || s.s !== art.s || (s !== art && labelled && !s.l)) continue;
      const offset = s === art ? 2 * j + o : sampleAt(s, v, o);
      if (offset < 0) continue;
      rows.push(valueRow(a.info, s, (offset - o) / 2, [], s === art ? 'mpl-tip-r mpl-tip-active' : 'mpl-tip-r'));
    }
    return rows;
  };
  const axes: Live[] = [];
  for (const g of Array.from(svg.querySelectorAll('g[data-mpl-axes]'))) {
    const md = g.querySelector(':scope > metadata');
    if (!md) continue;
    const groups = new Map<number, Element[]>();
    for (const e of Array.from(g.querySelectorAll('[data-artist]'))) {
      const i = Number(str(e.getAttribute('data-artist')).split('/')[1]);
      groups.set(i, [...(groups.get(i) || []), e]);
    }
    const k = Number(g.getAttribute('data-mpl-axes')), off = offs.get(k) || new Set<number>();
    offs.set(k, off);
    for (const i of off) for (const e of groups.get(i) || []) e.classList.add('mpl-off');
    axes.push({ k, info: parseSidecar(str(md.textContent)), groups, off });
  }
  if (axes.length === 0) return () => {};
  const layer = el('g', { class: 'mpl-overlay', 'pointer-events': 'none' });
  const cross = el('g', { class: 'mpl-cross' }), vx = el('line', {}), hy = el('line', {}), dot = el('circle', { class: 'mpl-dot', r: 3.5 });
  cross.append(vx, hy, dot);
  cross.style.display = 'none';
  const hits = el('g', { 'pointer-events': 'all' });
  layer.append(cross, hits);
  svg.append(layer);

  const dims: Element[] = [];
  const undim = (): void => { for (const e of dims.splice(0)) e.classList.remove('mpl-dim'); };
  let lx = 0, ly = 0, touch = false;   // where the readout is anchored (SVG user units), and whether a finger put it there
  // the other panels' crosshairs: a line and a dot per series on every synced Axes, moved without re-rendering
  const hub = hubFor(tip.sync, svg);
  const ghosts = hub.length === 0 ? [] : axes.map((a) => {
    const g = el('g', { class: 'mpl-ghost' }), line = el('line', { y1: a.info.box[1], y2: a.info.box[3] }), series = a.info.a.filter((s) => s.s === 'x' && s.p.length);
    const dots = series.map((s) => { const c = el('circle', { r: 2.5 }); c.style.stroke = s.c; return c; });
    g.append(line, ...dots);
    g.style.display = 'none';
    layer.prepend(g);
    return { a, g, line, series, dots, gid: groupOf(hub[0], svg, a.k, a.info) };
  });
  const painter: Painter = {
    paint: (gid, v, skip, hit, read) => {
      if (svg.getClientRects().length === 0) return [];
      const panels = new Map<string, HTMLElement[]>();
      for (const g of ghosts) {
        const b = g.a.info.box, x = dataToPixel(g.a.info, 'x', v), within = g.gid === gid && x >= b[0] - 1 && x <= b[2] + 1;
        display(g.g, within);
        if (!within) continue;
        const rows = read ? panelRows(g.a, hit[0]) : [];
        if (rows.length > 0) panels.set(b.join(), [...(panels.get(b.join()) || [html('small', g.a.info.ti || g.a.info.y.t, 'mpl-tip-h')]), ...rows]);
        const own = skip.includes(g.a);    // under the pointer: its crosshair is already there
        display(g.line, !own);
        if (!own) attrs(g.line, { x1: x, x2: x });
        g.series.forEach((s, i) => {
          const j = sampleAt(s, v, 0);
          const near = j >= 0 && !hit.some((m) => m.art === s) && !g.a.off.has(s.i);
          display(g.dots[i], near);
          if (near) point(g.dots[i], s, j / 2);
        });
      }
      return [...panels.values()].flat();
    },
    clear: () => { for (const g of ghosts) g.g.style.display = 'none'; },
  };
  for (const h of hub) { h.painters.add(painter); if (h.last.length === 2) painter.paint(h.last[0], h.last[1], [], [], false); }
  /** Whether this group spans more than one plot box (a twin alone has nothing to sync with). */
  const spread = (h: Hub, gid: number, a: Live): boolean => h.entries.some((e) => e.gid === gid && (e.svg !== svg || e.info.box.join() !== a.info.box.join()));
  const unpaint = (): void => { for (const h of hub) { h.last = []; for (const p of h.painters) p.clear(); } };

  const hide = (): void => {
    cross.style.display = 'none'; undim();
    if (tip.on.includes(me)) { unpaint(); tip.el.hidden = true; tip.on = []; }
  };
  const dismiss = (): void => { at.splice(0); hide(); };

  /** Put the tooltip by its anchor, inside the visible part of this chart: beside a mouse or focus, above a finger. */
  const place = (): void => {
    const t = tip.el;
    if (t.hidden) return;
    const [L, T, R, B] = room(svg), wide = R - L, m = tip.margin;
    t.style.visibility = wide <= 0 || B <= T ? 'hidden' : '';
    if (wide <= 0 || B <= T) return;
    t.classList.toggle('mpl-tip-compact', wide < tip.compact);
    t.style.setProperty('--mpl-tip-room', `${Math.max(120, wide - 2 * m)}px`);
    const { width, height } = t.getBoundingClientRect(), [cx, cy] = transform(lx, ly, false);
    const g = touch ? tip.touchGap : tip.gap, above = touch || tip.placement === 'above';
    const offset = (c: number, size: number, lo: number, hi: number, horizontal: boolean): string => {
      const before = c - g - size, after = c + g;
      const pos = above ? horizontal ? c - size / 2 : before >= lo ? before : after : after + size > hi ? before : after;
      return Math.round(clamp(lo, hi - size, pos)) + 'px';
    };
    t.style.left = offset(cx, width, L + m, R - m, true);
    t.style.top = offset(cy, height, T + m, B - m, false);
  };
  const me: Owner = { svg, hide: dismiss, place };

  /** Show the readout at SVG point (x, y): the nearest point of any Axes there, under the crosshair. */
  const show = (x: number, y: number, pick: readonly Hit[]): void => {
    const here = axes.filter((a) => inside(a.info.box, x, y));
    if (!here.length) return dismiss();
    for (const o of tip.on) if (o !== me) o.hide();
    tip.on = [me];
    lx = x; ly = y;
    // series ordered along an axis follow the crosshair; a 2D point (a scatter marker) wins only under the pointer
    const best = (spotsOnly: boolean): readonly Hit[] =>
      nearest(here.flatMap((a) => a.info.a.filter((s) => (s.s === 'xy') === spotsOnly && !a.off.has(s.i))), x, y);
    const lines = best(false), spots = best(true), ctm = svg.getScreenCTM(), scale = ctm ? Math.hypot(ctm.a, ctm.b) : 1;
    const onSpot = spots.length > 0 && spots[0].dist <= spots[0].art.r + (touch ? 8 : 3) / scale;
    const hit = pick.length > 0 ? pick : onSpot || lines.length === 0 ? spots : lines;
    // the crosshair snaps to the point the tooltip reports, so the two always agree (not to a far-off 2D point)
    const [target] = hit, snap = target && (onSpot || hit !== spots), snapX = snap && target.art.s !== 'y';
    const sx = snapX ? target.art.p[2 * target.j] : x, sy = snap && target.art.s === 'y' ? target.art.p[2 * target.j + 1] : y;
    const b = here[0].info.box;
    attrs(vx, { x1: sx, x2: sx, y1: b[1], y2: b[3] });
    attrs(hy, { y1: sy, y2: sy, x1: b[0], x2: b[2] });
    cross.style.display = '';
    const rows: HTMLElement[] = [];
    // readout 'series' / 'synced': at an ordered series' snapped position, every series there (and in 'synced' every synced panel)
    const multi = !!target && target.art.s !== 'xy' && tip.readout !== 'nearest';
    undim();
    if (target) {
      const { art, j } = target, owner = axes.find((a) => a.info.a[art.i] === art) || here[0];
      point(dot, art, j);
      dot.style.display = '';
      const under = position(owner.info, art, j, multi);
      if (!multi) rows.push(valueRow(owner.info, art, j, under));
      if (under.length > 0) rows.push(html('small', under.join(' · '), multi ? 'mpl-tip-x' : ''));
      // only series in the Axes under the pointer (twins included) give way to the hovered one: other panels stay as they are
      for (const a of here) for (const [i, es] of a.groups) {
        const kind = a.info.a[i];
        if ((a !== owner || i !== art.i) && kind && kind.p.length > 0) for (const e of es) { e.classList.add('mpl-dim'); dims.push(e); }
      }
    } else dot.style.display = 'none';
    const panels: HTMLElement[] = [];
    for (const h of hub) {
      const gid = groupOf(h, svg, here[0].k, here[0].info);
      unpaint();
      if (!spread(h, gid, here[0])) continue;
      h.last = [gid, snapX ? target.art.d[2 * target.j] : pixelToData(here[0].info, 'x', x)];
      for (const p of h.painters) panels.push(...p.paint(gid, h.last[1], here, hit, multi && tip.readout === 'synced' && target.art.s === 'x'));
    }
    if (multi) rows.push(...(panels.length ? panels : here.flatMap((a) => panelRows(a, target))));
    if (tip.cursor) rows.push(html('small', [format(pixelToData(here[0].info, 'x', x), here[0].info.x, 'x', false, svg),
      ...here.map((a) => format(pixelToData(a.info, 'y', y), a.info.y, 'y', false, svg))].join(' · ')));
    tip.el.replaceChildren(...rows);
    tip.el.hidden = rows.length === 0;     // nothing near and no cursor readout: the crosshair alone
    place();
  };
  const transform = (x: number, y: number, inverse: boolean): readonly number[] => {
    const m = svg.getScreenCTM();
    if (!m) return [];
    const p = new DOMPoint(x, y).matrixTransform(inverse ? m.inverse() : m);
    return [p.x, p.y];
  };

  let frame = 0, fingers = 0, cur: readonly number[] = [], press: readonly number[] = [];
  const showAt = (): void => {
    const p = transform(cur[0], cur[1], true);
    if (p.length !== 2) return;
    at.splice(0, 3, ...p, touch ? 1 : 0);
    show(p[0], p[1], []);
  };
  const zoomed = (): boolean => svg.hasAttribute('data-mpl-zoom');
  const move = (e: PointerEvent): void => {
    if (onLegend(e)) return;
    cur = [e.clientX, e.clientY];
    touch = e.pointerType === 'touch';
    // under mpl/zoom a pressed pointer pans or zooms: no readout until it lifts
    if (e.buttons !== 0 && zoomed()) { dismiss(); return; }
    if (frame !== 0) return;
    frame = requestAnimationFrame(() => { frame = 0; showAt(); });
  };
  // under mpl/zoom a touch pans, so the readout comes on lift, when the finger did not travel (a tap)
  const lift = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch') return;
    fingers = Math.max(0, fingers - 1);
    if (e.type === 'pointerup' && press.length === 2 && zoomed() && Math.hypot(e.clientX - press[0], e.clientY - press[1]) < 10) {
      cur = [e.clientX, e.clientY];
      touch = true;
      showAt();
    }
    press = [];
  };
  const events = new AbortController(), options = { signal: events.signal };
  svg.addEventListener('pointermove', move, options);
  svg.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') { press = fingers === 0 && !onLegend(e) ? [e.clientX, e.clientY] : []; fingers++; }
    move(e);
  }, options);
  svg.addEventListener('pointerup', lift, options);
  svg.addEventListener('pointercancel', lift, options);
  // A finger lifting fires pointerleave too. Keep a tapped value until the next tap or Escape.
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') dismiss(); }, options);
  // re-rendered under a resting pointer or a tapped value: the readout follows the new view
  if (at.length === 3 && shown) { touch = at[2] === 1; show(at[0], at[1], []); }

  // legend toggles and keyboard stepping through points
  for (const a of axes) {
    for (const [i, x0, y0, x1, y1] of a.info.lg) {
      const art = a.info.a[i], r = el('rect', { class: 'mpl-lg', x: x0, y: y0, width: x1 - x0, height: y1 - y0, tabindex: 0, role: 'button', 'aria-pressed': 'true' });
      r.setAttribute('aria-label', art && art.l !== '' ? art.l : `${art ? art.k : 'artist'} ${i}`);
      const toggle = (): void => {
        const on = a.off.has(i);
        if (on) a.off.delete(i); else a.off.add(i);
        for (const e of a.groups.get(i) || []) e.classList.toggle('mpl-off', !on);
        r.classList.toggle('mpl-lg-off', !on);
        r.setAttribute('aria-pressed', String(on));
        hide();
      };
      r.addEventListener('click', toggle);
      r.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
      r.addEventListener('pointermove', (e) => e.stopPropagation());
      r.addEventListener('pointerenter', hide);
      hits.append(r);
    }
    const series = a.info.a.filter((s) => s.p.length > 0);
    if (series.length === 0) continue;
    const [x, y, right, bottom] = a.info.box;
    const kb = el('rect', { class: 'mpl-kb', x, y, width: right - x, height: bottom - y, tabindex: 0, role: 'application',
      'data-mpl-k': a.k, 'aria-label': `Plot ${a.k + 1}: arrow keys move between points, up and down between series`, 'pointer-events': 'none' });
    let si = 0, pj = -1;
    kb.addEventListener('keydown', (e) => {
      const dir = KEYS[e.key];
      if (e.key === 'Escape') { hide(); pj = -1; return; }
      if (typeof dir !== 'number' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;   // Shift+arrows: mpl/zoom pans
      e.preventDefault();
      const vis = series.filter((s) => !a.off.has(s.i));
      if (vis.length === 0) return;
      si += e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      const s = vis[((si % vis.length) + vis.length) % vis.length], n = s.p.length / 2;
      pj = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : clamp(0, n - 1, pj + dir);
      touch = false;
      show(s.p[2 * pj], s.p[2 * pj + 1], [{ art: s, j: pj, dist: 0 }]);
    });
    kb.addEventListener('blur', hide);
    hits.append(kb);
  }
  return () => {
    events.abort();
    if (frame !== 0) cancelAnimationFrame(frame);
    hide(); layer.remove();
    for (const h of hub) h.painters.delete(painter);
    for (const a of axes) for (const es of a.groups.values()) for (const e of es) e.classList.remove('mpl-off');
  };
}

/** Options of attach(); every field is optional. */
export type AttachOptions = {
  /** How values print (default formatValue). */
  readonly format: Format;
  /** Below this visible chart width (CSS px) the tooltip is compact: smaller type and padding. Default 480; 0 never, Infinity always. */
  readonly compact: number;
  /** Distance from a mouse or focus position to the tooltip, CSS px. Default 14. */
  readonly gap: number;
  /** Distance from a finger to the tooltip, CSS px. Default 32. */
  readonly touchGap: number;
  /** Space kept between the tooltip and the chart's edges, CSS px. Default 4. */
  readonly margin: number;
  /** 'auto' (default): beside a mouse, above a finger. 'above': above and centred for every pointer. */
  readonly placement: 'auto' | 'above';
  /** Also list the cursor's own data coordinates under the point. Default false. */
  readonly cursor: boolean;
  /** The crosshair follows along in Axes that show the same x. true (default): within each figure; a name: also across
   *  every figure attached with that name; false: off. See sameX for the rule. mpl/zoom has the same option. */
  readonly sync: boolean | string;
} & Partial<{
  /** What the tooltip lists. 'nearest' (default): the nearest point. 'series': at an ordered series' snapped position,
   *  every visible series of the hovered Axes (and its twin) with a point there, under the shared position. 'synced': that,
   *  for every panel synced with it (see `sync`), each under a heading. */
  readonly readout: Readout;
}>;
/** The readout option of attach(). */
export type Readout = 'nearest' | 'series' | 'synced';

/**
 * Make every annotated SVG under `root` interactive (fig.toSVG({ interactive: true }), inlined in the page).
 * Returns a function that undoes it. The second argument is either a value formatter (see formatValue) or AttachOptions.
 */
export function attach(root: ParentNode = document, options: Format | Partial<AttachOptions> = {}): () => void {
  if (!document.querySelector('style.mpl-css')) document.head.append(html('style', CSS, 'mpl-css'));
  const {
    format, compact = 480, gap = 14, touchGap = 32, margin = 4, placement = 'auto', cursor = false, sync = true, readout = 'nearest',
  } = typeof options === 'function' ? { format: options } : options;
  const el0 = html('div', '', 'mpl-tip');
  el0.hidden = true;
  el0.setAttribute('role', 'status');
  document.body.append(el0);
  const tip: Tip = {
    compact, gap, touchGap, margin, placement, cursor, sync, readout,
    format: typeof format === 'function' ? format : formatValue, el: el0, on: [],
  };
  const svgs = Array.from(root.querySelectorAll('svg')).filter((s) => s.querySelector('g[data-mpl-axes]'));
  if (root instanceof SVGSVGElement) svgs.push(root);
  const undo = svgs.map((s) => wire(s, tip));
  // a tap outside the chart holding the readout, or Escape, dismisses it; it stays by its point through a scroll or resize
  const replace = (): void => { for (const h of tip.on) h.place(); };
  const events = new AbortController(), { signal } = events, capture = { signal, capture: true, passive: true };
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') for (const h of tip.on) if (!(e.target instanceof Node && h.svg.contains(e.target))) h.hide();
  }, capture);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') for (const h of tip.on) h.hide(); }, { signal });
  addEventListener('scroll', replace, capture);
  addEventListener('resize', replace, { signal });
  return () => {
    events.abort();
    for (const u of undo) u();
    el0.remove();
  };
}
