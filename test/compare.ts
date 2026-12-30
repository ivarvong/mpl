// Compare mpl output against matplotlib fixtures.
//  1. exact: xlim/ylim, tick locations, tick label strings, offset text, legend box
//  2. pixels: our own Agg/FreeType rasterization vs matplotlib's Agg PNG, byte for byte.
//     No residual allowed: every case must be pixel-exact (log scales use correctly rounded log10/exp, src/core/libm.ts).
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { renderRGBA } from '../src/render/agg.ts';
import type { Scene } from '../src/index.ts';
import { checkBlocks } from '../src/render/agg/canvas.ts';
import { encodePNGSync } from '../src/render/png.ts';
import { Tracer } from '../src/trace.ts';
import { build, loadFixture, type Fixture } from '../tools/replay.ts';
import { compare, readPNG } from './png-oracle.ts';

const REF = fileURLToPath(new URL('../fixtures/ref/', import.meta.url));
const OUT = fileURLToPath(new URL('../fixtures/out/', import.meta.url));
mkdirSync(OUT, { recursive: true });

const names: string[] = JSON.parse(readFileSync(REF + '_index.json', 'utf8'));
const only = process.argv[2];
if (!names.length || new Set(names).size !== names.length) throw new Error('Empty or duplicate reference index');
if (only !== undefined && !names.includes(only)) throw new Error(`Unknown reference: ${only}`);
const expected = new Set(names.flatMap((name) => ['.json', '.svg', '.png'].map((e) => name + e)));
const metadata = new Set(['_index.json', '_dates_fuzz.json', '_layout.json', '_libm.json', '_rrule_dates_fuzz.json', '_ticker_fuzz.json']);
for (const file of readdirSync(REF)) {
  if (/\.(json|svg|png)$/.test(file) && !metadata.has(file) && !expected.delete(file)) throw new Error(`Unindexed reference: ${file}`);
}
if (expected.size) throw new Error(`Missing references: ${[...expected].join(', ')}`);
const close = (a: number, b: number): boolean => Math.abs(a - b) <= 32 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
const arrEq = <T>(a: readonly T[], b: readonly T[], f: (p: T, q: T) => boolean = close as unknown as (p: T, q: T) => boolean): boolean =>
  a.length === b.length && a.every((v, i) => f(v, b[i] as T));

// oxlint-disable-next-line typescript/no-explicit-any -- compared key by key against fixture JSON
type Got = any;
function render(fx: Fixture) {
  const fig = build(fx);
  const scene = fig.toScene();
  const svg = fig.toSVG();
  const all = fig.meta;
  const m = fig.meta[0];
  const meta = { xlim: m.x.lim, ylim: m.y.lim, xticks: m.x.ticks, yticks: m.y.ticks, xticklabels: m.x.labels, yticklabels: m.y.labels,
                 xoffset: m.x.offset, yoffset: m.y.offset, legend: m.legend.kind === 'some' ? m.legend.value : null };   // fixture JSON encodes absence as null
  // savefig dpi override (fixtures/generate_hidpi.py): raster at png_dpi without mutating figure dpi / layout cache
  const pngDpi = typeof fx.png_dpi === 'number' ? fx.png_dpi as number : null;
  return { meta: { ...meta, axes: all } as Got, svg, scene, fig, pngDpi };
}

let pass = 0, fail = 0; const rows: { name: string; ok: boolean; rms: number; exact: boolean; diff: number }[] = [];
for (const name of names) {
  if (only && name !== only) continue;
  const fx = loadFixture(name);
  let got: Got, svg: string, scene: Scene, fig: ReturnType<typeof build>, pngDpi: number | null;
  try { ({ meta: got, svg, scene, fig, pngDpi } = render(fx)); } catch (e) { console.log(`FAIL ${name.padEnd(20)} threw: ${(e as Error).stack?.split('\n').slice(0, 3).join(' | ')}`); fail++; continue; }
  writeFileSync(OUT + name + '.svg', svg);
  const problems = [];
  if ((fx.legend === null) !== (got.legend === null)) problems.push(`legend presence: got ${JSON.stringify(got.legend)} want ${JSON.stringify(fx.legend)}`);
  else if (fx.legend) {
    if (got.legend.loc !== fx.legend.loc) problems.push(`legend loc: got ${got.legend.loc} want ${fx.legend.loc}`);
    for (const k of ['x0', 'x1', 'top', 'bottom']) if (Math.abs(got.legend[k] - fx.legend[k]) > 0.05) problems.push(`legend ${k}: got ${got.legend[k].toFixed(3)} want ${fx.legend[k].toFixed(3)}`);
  }
  for (const k of ['xlim', 'ylim', 'xticks', 'yticks']) if (!arrEq(got[k], fx[k])) problems.push(`${k}: got ${JSON.stringify(got[k])} want ${JSON.stringify(fx[k])}`);
  for (const k of ['xticklabels', 'yticklabels']) if (!arrEq(got[k], fx[k], (a: string, b: string) => a === b)) problems.push(`${k}: got ${JSON.stringify(got[k])} want ${JSON.stringify(fx[k])}`);
  for (const k of ['xoffset', 'yoffset']) if (got[k] !== fx[k]) problems.push(`${k}: got ${JSON.stringify(got[k])} want ${JSON.stringify(fx[k])}`);
  // Require the complete list, including twins and colorbar axes. Never fall back to a partial record.
  const axes = fx.figaxes;
  if (!Array.isArray(axes) || axes.length === 0) throw new Error(`Missing figaxes in ${name}`);
  if (got.axes.length !== axes.length) problems.push(`axis count: got ${got.axes.length} want ${axes.length}`);
  axes.forEach((want: Got, i: number) => {
    const g = got.axes[i];
    if (!g) { problems.push(`axes[${i}] missing`); return; }
    for (const a of ['x', 'y']) {
      const W = want[a], G = g[a];
      if (!arrEq(G.lim, W.lim)) problems.push(`axes[${i}].${a}.lim: got ${JSON.stringify(G.lim)} want ${JSON.stringify(W.lim)}`);
      if (!arrEq(G.ticks, W.ticks)) problems.push(`axes[${i}].${a}.ticks: got ${JSON.stringify(G.ticks)} want ${JSON.stringify(W.ticks)}`);
      if (!arrEq(G.labels, W.labels, (p: string, q: string) => p === q)) problems.push(`axes[${i}].${a}.labels: got ${JSON.stringify(G.labels)} want ${JSON.stringify(W.labels)}`);
      if (!arrEq(G.minor, W.minor)) problems.push(`axes[${i}].${a}.minor: got ${JSON.stringify(G.minor)} want ${JSON.stringify(W.minor)}`);
      if (!arrEq(G.minorLabels, W.minorlabels, (p: string, q: string) => p === q)) problems.push(`axes[${i}].${a}.minorlabels: got ${JSON.stringify(G.minorLabels)} want ${JSON.stringify(W.minorlabels)}`);
      if (G.offset !== W.offset) problems.push(`axes[${i}].${a}.offset: got ${JSON.stringify(G.offset)} want ${JSON.stringify(W.offset)}`);
    }
  });

  const ref = readPNG(readFileSync(REF + name + '.png'));
  // default: figure dpi via toScene(); hidpi fixtures: savefig dpi via toRGBA({ dpi })
  const ours = pngDpi === null ? renderRGBA(scene, new Tracer()) : fig.toRGBA({ dpi: pngDpi });
  const px = compare(ref, ours);
  // the canvas' uniform-block claims must match its pixels (the PNG encoder trusts them)
  const badBlock = checkBlocks(ours);
  if (badBlock >= 0) problems.push(`block state: block ${badBlock} claims uniform but is not`);
  const png = encodePNGSync(ours), back = readPNG(Buffer.from(png));
  if (back.px.some((v, i) => v !== ours.px[i])) problems.push('encodePNGSync does not round-trip');
  writeFileSync(OUT + name + '.png', png);
  if (px.diff > 0) problems.push(`pixels: max |Δ| ${px.maxd}, ${px.diff} px differ, rms ${px.rms.toFixed(4)}`);
  const ok = problems.length === 0;
  if (ok) pass++; else fail++;
  rows.push({ name, ok, rms: px.rms, exact: px.diff === 0, diff: px.diff });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name.padEnd(36)} ${px.diff === 0 ? 'pixel-exact' : `${px.diff} px within ±${px.maxd}`}`);
  for (const p of problems) console.log('     ' + p);
}
console.log(`\n${pass} pass, ${fail} fail; ${rows.filter((r) => r.exact).length}/${rows.length} pixel-exact vs Agg; mean rms ${(rows.reduce((s, r) => s + r.rms, 0) / rows.length).toFixed(4)}`);
if (fail > 0 || pass !== (only ? 1 : names.length)) process.exitCode = 1;
writeFileSync(OUT + '_results.json', JSON.stringify(rows, null, 1));
