// Cross-layer regression cases. Expected values come from independent arithmetic and Matplotlib 3.11.2/Agg.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { encodePNGSync, none, pngStreamSync, registerSidecar, setGlyphWarningSink, subplots, twoSlopeNorm, Tracer } from '../src/index.ts';
import { fullSidecar, MAX_POINTS, sidecar } from '../src/annotate.ts';
import { dataToPixel, formatValue, parseSidecar, pixelToData, tickLabelAt } from '../src/interactive/client.ts';
import { boxplotStatsOne, percentileLinear } from '../src/core/boxplot.ts';
import { newCanvas, invalidateBlocks } from '../src/render/agg/canvas.ts';
import { demoServer } from '../scripts/serve.ts';
import { readPNG } from './png-oracle.ts';

registerSidecar(sidecar);
const metadata = (svg: string) => [...svg.matchAll(/<metadata class="mpl-axes">([^<]*)<\/metadata>/g)].map((m) => parseSidecar(m[1]));
const read = async (body: ReadableStream<Uint8Array>) => Buffer.from(await new Response(body).arrayBuffer());

test('overlapping readers, sync encodes and cancellation never exchange PNG state', async () => {
  const canvases = [321, 347].map((w) => {
    const c = newCanvas(w, 389, 96);
    let seed = w;
    for (let i = 0; i < c.px.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      c.px[i] = seed >>> 24;
    }
    invalidateBlocks(c);
    return c;
  });
  const expected: Buffer[] = [];
  // oxlint-disable-next-line no-await-in-loop -- serial control
  for (const c of canvases) expected.push(await read(pngStreamSync(c)));
  const a = pngStreamSync(canvases[0]).getReader(), b = pngStreamSync(canvases[1]).getReader();
  const output: Uint8Array[][] = [[], []];
  for (let i = 0; ; i++) {
    const [left, right] = await Promise.all([a.read(), b.read()]); // oxlint-disable-line no-await-in-loop
    if (left.done && right.done) break;
    if (!left.done) output[0].push(left.value);
    if (!right.done) output[1].push(right.value);
    if (i === 2) {
      const other = pngStreamSync(canvases[0]).getReader();
      // oxlint-disable-next-line no-await-in-loop -- cancel a third reader between the same two pulls
      await other.read();
      // oxlint-disable-next-line no-await-in-loop
      await other.cancel();
      const sync = readPNG(Buffer.from(encodePNGSync(canvases[1])));
      assert.ok(Buffer.from(sync.px).equals(canvases[1].px));
    }
  }
  for (const [j, parts] of output.entries()) {
    assert.ok(parts.length > 5);
    const bytes = Buffer.concat(parts);
    assert.ok(bytes.equals(expected[j]));
    assert.ok(Buffer.from(readPNG(bytes).px).equals(canvases[j].px));
  }
  const overlap = await Promise.all(canvases.map((c) => read(pngStreamSync(c))));
  assert.ok(overlap.every((bytes, i) => bytes.equals(expected[i])));
});

test('scalar color bounds and colorbar use the same calibration', () => {
  for (const [kw, lo, hi] of [[{ vmin: 0 }, 0, 20], [{ vmax: 30 }, 10, 30], [{ norm: { kind: 'linear', vmin: 0, vmax: 30 } }, 0, 30]] as const) {
    const [fig, ax] = subplots();
    const m = ax.imshow([[10, 20]], kw);
    assert.deepEqual(fig.colorbar(m).ax.axis().slice(2), [lo, hi]);
    const [f, a] = subplots();
    const s = a.scatter([0, 1], [0, 1], { c: [10, 20], ...kw });
    assert.deepEqual(f.colorbar(s).ax.axis().slice(2), [lo, hi]);
    const face = s.collection.faces[0];
    if (lo === 0 && hi === 20) assert.ok(face.kind === 'solid' && face.color.hex === '#21918c');
  }
  const [f, a] = subplots();
  assert.throws(() => a.imshow([[1]], { vmin: 3, vmax: 1 }), RangeError);
  assert.throws(() => a.imshow([[1]], { vmin: 0, norm: twoSlopeNorm(-1, 0, 1) }), /norm/);
  const log = a.imshow([[1]], { norm: 'log' });
  assert.throws(() => f.colorbar(log), /constant/);
  assert.equal(log.norm.kind, 'log');
  const large = a.imshow([[Number.MAX_VALUE]]);
  assert.throws(() => f.colorbar(large), /finite/);
  assert.equal(large.vmin, Number.MAX_VALUE);
  assert.equal(f.axes.length, 1);
});

test('attaching a colorbar expands a singular linear scale on the image and scatter together with their bars', () => {
  const [fig, ax] = subplots();
  const image = ax.imshow([[0, 0], [0, 0]], { interpolation: 'nearest' });
  assert.throws(() => fig.colorbar(image, { orientation: 'vertical', location: 'top' }), /mutually exclusive/);
  assert.deepEqual([image.vmin, image.vmax, fig.axes.length], [0, 0, 1]);
  const bar = fig.colorbar(image);
  assert.deepEqual(bar.ax.axis().slice(2), [-0.1, 0.1]);
  assert.deepEqual([image.norm.vmin, image.norm.vmax], [-0.1, 0.1]);
  fig.tight_layout();
  assert.doesNotMatch(fig.toSVG(), /NaN|Infinity/);

  for (const edgecolors of ['face', 'red']) {
    const [f, a] = subplots();
    const c = Float64Array.of(3, 3, 3);
    const sc = a.scatter([0, 1, 2], [1, NaN, 2], { c, edgecolors, alpha: 0.4 });
    assert.deepEqual(sc.collection.faces[0], { kind: 'solid', color: { hex: '#440154', alpha: 0.4 } });
    assert.equal(c[1], 3);
    c[0] = -10;
    const cb = f.colorbar(sc);
    assert.deepEqual(cb.ax.axis().slice(2), [2.7, 3.3]);
    const face = { kind: 'solid', color: { hex: '#21918c', alpha: 0.4 } };
    assert.deepEqual(sc.collection.faces, [face, { kind: 'none' }, face]);
    assert.deepEqual(sc.collection.edges[0], edgecolors === 'face' ? face : { kind: 'solid', color: { hex: '#ff0000', alpha: 0.4 } });
    f.tight_layout();
    assert.doesNotMatch(f.toSVG({ interactive: true }), /NaN|Infinity/);
  }
});

test('two-slope image and diverging legend share the exact midpoint, in either orientation', () => {
  for (const orientation of ['horizontal', 'vertical']) {
    const [f, a] = subplots();
    const m = a.imshow([[-1, 0, 9]], { norm: twoSlopeNorm(-1, 0, 9), interpolation: 'nearest' });
    const { px, w, h } = f.toRGBA();
    const i = 4 * (Math.round(h * 0.505) * w + Math.round(w * 0.5125));
    assert.deepEqual(Array.from(px.slice(i, i + 4)), [32, 144, 140, 255]);
    f.colorbar(m, { orientation, extend: 'both' });
    const cb = metadata(f.toSVG({ interactive: true }))[1];
    const axis = orientation === 'vertical' ? 'y' : 'x';
    const mid = axis === 'x' ? (cb.box[0] + cb.box[2]) / 2 : (cb.box[1] + cb.box[3]) / 2;
    assert.equal(cb[axis].s, 'twoslope');
    assert.equal(dataToPixel(cb, axis, 0), mid);
    assert.ok(Math.abs(pixelToData(cb, axis, mid)) < 1e-12);
  }
});

test('joint scatter masks include absent positions, scalar colors, and marker sizes', () => {
  for (const kw of [{}, { c: [10, 20, NaN] }, { s: [10, 20, NaN] }]) {
    const [f, a] = subplots();
    const x = Float64Array.of(1, 2, 1e6);
    a.scatter(x, [1, 2, 's' in kw || 'c' in kw ? 3 : NaN], kw);
    assert.equal(x[2], 1e6);
    assert.deepEqual(a.axis().slice(0, 2), [0.95, 2.05]);
    const svg = f.toSVG({ interactive: true });
    assert.doesNotMatch(svg, /NaN|Infinity/);
    assert.deepEqual(metadata(svg)[0].a[0].d, [1, 1, 2, 2]);
  }
});

test('missing observations split fills, including interpolated steps, without invalid SVG or bar readouts', () => {
  for (const index of [0, 1, 2]) {
    const [f, a] = subplots();
    const args = [[0, 1, 2, 3, 4], [1, 2, 3, 2, 1], [0, 0, 0, 0, 0]];
    args[index][2] = NaN;
    const fill = a.fill_between(args[0], args[1], args[2], { interpolate: true, step: 'pre' });
    assert.equal(fill.polygons.length, 2);
    a.bar([0, 1, 2], [1, null, 2]);
    const svg = f.toSVG({ interactive: true });
    assert.doesNotMatch(svg, /NaN|Infinity/);
    assert.deepEqual(metadata(svg)[0].a[1].d, [0, 1, 2, 2]);
  }
});

test('interactive data round-trips milliseconds and large offsets, tiny values and close tick labels', () => {
  for (const x of [[0, 1, 2].map((i) => new Date(Date.UTC(2026, 0, 1) + i)), [1e12, 1e12 + 1, 1e12 + 2]]) {
    const [f, a] = subplots();
    a.plot(x, [0, 1, 2]);
    const m = metadata(f.toSVG({ interactive: true }))[0];
    assert.equal(new Set(m.a[0].d.filter((_, i) => i % 2 === 0)).size, 3);
    assert.ok(m.x.lim[0] < m.x.lim[1]);
    assert.equal(Number(formatValue(1e-14, { ...m.y, lim: [0, 3e-14] }, 'y', true)), 1e-14);
  }
  const ticks = [[1e9, 'a'], [1e9 + 1, 'b']] as const;
  assert.equal(tickLabelAt(ticks, 1e9 + 1), 'b');
  assert.equal(tickLabelAt(ticks, 1e9 + 0.5), '');
});

test('the client exposes the pre-sampling count, with an explicit full-data option', () => {
  const [f, a] = subplots();
  const range = Array.from({ length: MAX_POINTS + 1 }, (_, i) => i);
  a.scatter(range, range);
  const points = () => metadata(f.toSVG({ interactive: true }))[0].a[0];
  assert.equal(points().n, range.length);
  assert.ok(points().p.length / 2 <= MAX_POINTS);
  registerSidecar(fullSidecar);
  try { assert.equal(points().d.length, range.length * 2); } finally { registerSidecar(sidecar); }
});

test('explicit color tuples cannot become scalar data', () => {
  for (const n of [1, 2, 3, 4, 5]) {
    const x = Array.from({ length: n }, (_, i) => i);
    const [, a] = subplots();
    for (const color of [[1, 0, 0], [1, 0, 0, 1], 'red', [[1, 0, 0]]]) {
      const s = a.scatter(x, x, { color });
      const face = s.collection.faces[0];
      assert.ok(face.kind === 'solid' && face.color.hex === '#ff0000');
      assert.equal(s.mappable.kind, 'none');
    }
    assert.equal(a.scatter(x, x, { c: Float32Array.from(x) }).mappable.kind, 'some');
  }
});

test('only ordered, bounded whisker percentiles or finite non-negative multipliers are accepted', () => {
  const [, a] = subplots();
  for (const whis of [[-1, 105], [90, 10], [1, NaN], -1, Infinity]) {
    assert.throws(() => a.boxplot([1, 2, 3, 4, 5], { whis }), /whis|percentile/i);
  }
  assert.throws(() => percentileLinear(Float64Array.of(2), 101), RangeError);
  assert.throws(() => boxplotStatsOne(Float64Array.of(), { kind: 'percentiles', lo: 100, hi: 0 }, true, none), RangeError);
  const b = boxplotStatsOne(Float64Array.of(-7, 1, 1, 2, 20), { kind: 'percentiles', lo: 0, hi: 100 }, false, none);
  assert.deepEqual([b.whislo, b.whishi, b.fliers.length], [-7, 20, 0]);
});

test('transient glyph diagnostics never enter the shared warning sink', () => {
  const warnings: string[] = [];
  const saved = setGlyphWarningSink((m) => { warnings.push(m); });
  try {
    const [first, axis] = subplots();
    axis.set_title('Missing \u{10ffff}');
    first.toSVG();
    assert.equal(warnings.length, 1);
    const restore = setGlyphWarningSink(false);
    for (let i = 0; i < 2; i++) {
      const [figure, ax] = subplots();
      ax.set_title('Private \u{10fffe}');
      figure.toSVG();
      assert.ok(figure.diagnostics.some((d) => d.kind === 'missing-glyph' && d.codepoint === 0x10fffe));
    }
    assert.equal(warnings.length, 1);
    assert.equal(setGlyphWarningSink(restore), false);
    const [next, repeated] = subplots();
    repeated.set_title('Missing \u{10ffff}');
    next.toSVG();
    assert.equal(warnings.length, 2);
  } finally { setGlyphWarningSink(saved); }
});

test('warm and cached renders retain diagnostics and strict policy refuses delivery', () => {
  for (let i = 0; i < 2; i++) {
    const [f, a] = subplots();
    a.set_title('ΔT \u{10ffff}');
    f.toSVG();
    assert.ok(f.diagnostics.some((d) => d.kind === 'missing-glyph' && d.codepoint === 0x10ffff && d.axis === 0));
    f.strictRendering = true;
    assert.throws(() => f.toSVG(), /Rendering refused/);
    assert.throws(() => f.toRGBA({ dpi: 150 }), /Rendering refused/);
    a.set_title('ΔT');
    f.expectedAxisLabels = [{ axis: 0, x: 'Time (s)', y: 'Temperature (K)' }];
    assert.throws(() => f.toPNGSync(), /unit/);
    a.set_xlabel('Time (s)');
    a.set_ylabel('Temperature (K)');
    f.toSVG();
    assert.equal(f.diagnostics.length, 0);
    f.tight_layout({ pad: 1000 });
    assert.throws(() => f.toSVG(), /layout/);
  }
});

test('trace exports serialize, retain failed batches, report overflow and isolate concurrent roots', async () => {
  const t = new Tracer(2).enable();
  const dir = await mkdtemp(join(tmpdir(), 'mpl-trace-'));
  try {
    t.startTrace('first', {}).end();
    await assert.rejects(t.flush(join(dir, 'absent', 'out')), { code: 'ENOENT' });
    assert.equal(t.spans().length, 1);
    const path = join(dir, 'out.ndjson');
    const first = t.flush(path);
    t.startTrace('second', {}).end();
    t.startTrace('overflow', {}).end();
    assert.deepEqual(await Promise.all([first, t.flush(path)]), [1, 1]);
    assert.deepEqual(t.exportStats(), { failures: 1, dropped: 1 });
    assert.equal(t.spans().length, 0);
    assert.deepEqual((await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line).name), ['first', 'second']);
    await Promise.all([
      t.traceAsync('one', {}, async () => { await Promise.resolve(); }),
      assert.rejects(t.traceAsync('two', {}, () => Promise.reject(new Error('failure'))), /failure/),
    ]);
    const [a, b] = t.spans();
    assert.notEqual(a.traceId, b.traceId);
    assert.equal(a.parent.kind, 'none');
    assert.equal(b.parent.kind, 'none');
    assert.equal(t.spans().find((s) => s.name === 'two')?.status.kind, 'error');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('unknown comparison selector fails', () => {
  const r = spawnSync(process.execPath, ['test/compare.ts', 'no-such-reference'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Unknown reference/);
});

test('developer server handles malformed, absent and unreadable paths before success', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mpl demo Δ-'));
  await mkdir(join(root, 'lib'));
  await writeFile(join(root, 'index.html'), 'ok');
  const server = demoServer(root);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const status = async (path: string) => {
      const r = await fetch(`http://127.0.0.1:${addr.port}/${path}`);
      await r.arrayBuffer();
      return r.status;
    };
    assert.deepEqual(await Promise.all(['%', 'does-not-exist.txt', 'lib', ''].map(status)), [400, 404, 500, 200]);
  } finally { server.close(); await rm(root, { recursive: true, force: true }); }
});

test('shared calibration, reversed Viridis and logarithmic bad colors retain the same legend', () => {
  const [fig, [a, b]] = subplots(1, 2);
  const kw = { cmap: 'viridis_r', norm: twoSlopeNorm(-1, 0, 9) };
  const im = a.imshow([[-1, 0, 9]], kw);
  const points = b.scatter([0, 1, 2], [1, 2, 3], { ...kw, c: [-1, 0, 9] });
  assert.ok(points.mappable.kind === 'some');
  assert.deepEqual(points.mappable.value.norm, im.norm);
  assert.deepEqual(points.collection.faces.map((p) => p.kind === 'solid' && p.color.hex), ['#fde725', '#21908d', '#440154']);
  assert.deepEqual(fig.colorbar(im, { ax: [a, b] }).ax.axis().slice(2), [-1, 9]);
  const [f, ax] = subplots();
  const m = ax.scatter([0, 1, 2, 3, 4], [1, 2, 3, 4, 5], { c: [-1, 0, 1, 10, 100], norm: 'log' });
  assert.deepEqual(m.collection.faces.map((p) => p.kind === 'solid' ? p.color.hex : p.kind), ['none', 'none', '#440154', '#21918c', '#fde725']);
  const limits = f.colorbar(m).ax.axis().slice(2);
  assert.equal(limits[0], 1);
  assert.ok(Math.abs(limits[1] - 100) <= 1e-12);
  assert.throws(() => ax.imshow([[0, -1]], { norm: 'log' }), /positive/);
});

test('missing endpoints and a where mask split fill runs, missing observations cannot calibrate a legend', () => {
  const [f, a] = subplots();
  const pts = a.scatter([1, 2, 3], [1, 1, null], { c: [2, 3, 1e9] });
  assert.deepEqual(f.colorbar(pts).ax.axis().slice(2), [2, 3]);
  const fill = a.fill_between([0, 1, 2, 3, 4, 5], [NaN, 1, 1, 1, 2, NaN], 0, { where: [true, true, true, false, true, true], interpolate: true });
  assert.equal(fill.polygons.length, 2);
  assert.ok(fill.polygons.every(({ x, y }) => x.every(Number.isFinite) && y.every(Number.isFinite)));
  assert.equal(a.fill_between([0, 1], [null, NaN]).polygons.length, 0);
  a.scatter([0, 1], [0, 1], { c: [null, NaN] });
  const svg = f.toSVG({ interactive: true });
  assert.doesNotMatch(svg, /NaN|Infinity/);
  assert.deepEqual(metadata(svg)[0].a.at(-1)?.d, []);
});

test('a nonfinite interpolated crossing breaks both fill orientations without leaking into SVG or metadata', () => {
  for (const method of ['fill_between', 'fill_betweenx'] as const) {
    for (const gap of [Infinity, -Infinity, NaN]) {
      const [f, a] = subplots();
      f.strictRendering = true;
      const area = a[method]([0, 1, gap, 3, 4], [2, 2, -2, 2, 2], 0, { interpolate: true });
      assert.deepEqual([...area.t], [0, 1, 3, 4]);
      assert.equal(area.polygons.length, 2);
      const svg = f.toSVG({ interactive: true });
      assert.doesNotMatch(svg, /NaN|Infinity/);
      const panel = metadata(svg)[0];
      assert.deepEqual((method === 'fill_between' ? panel.y : panel.x).lim, [-0.1, 2.1]);
      const paths = [...svg.matchAll(/<path d="([^"]+)" fill="#1f77b4"/g)];
      assert.deepEqual(paths.map((m) => m[1].split('M').length - 1), [2, 1]);
    }
  }
  const [, ax] = subplots();
  const masked = ax.fill_between([0, 1, 2], [-2, 2, 2], 0, { where: [false, true, true], interpolate: true });
  assert.equal(masked.polygons[0].x[0], 0.5);
  assert.equal(masked.polygons[0].y[0], 0);
});

test('millisecond hover labels cross midnight into a new year', () => {
  const [f, a] = subplots();
  a.plot([-1, 0, 1].map((i) => new Date(Date.UTC(2026, 0, 1) + i)), [0, 1, 2]);
  const m = metadata(f.toSVG({ interactive: true }))[0];
  const labels = m.a[0].d.filter((_, i) => i % 2 === 0).map((v) => formatValue(v, m.x, 'x', true));
  assert.deepEqual(labels, ['Dec 31, 2025, 23:59:59.999', 'Jan 1, 2026, 00:00:00.000', 'Jan 1, 2026, 00:00:00.001']);
});
