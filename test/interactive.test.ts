// mpl/interactive in real headless Chromium (Playwright): examples/interactive.ts's page, four annotated SVGs inlined
// with prefixed ids and scaled by CSS. Real pointer events at a sidecar point's screen position must produce the
// right tooltip; legend entries toggle by click and keyboard; arrow keys step through points; the mapping holds at
// several viewport widths. `npm run test:interactive` (needs `npx playwright install chromium-headless-shell`).
// SHOTS=dir also writes light and dark screenshots while hovering.
/* oxlint-disable no-await-in-loop -- one browser page, driven step by step */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import type { Figure } from '../src/index.ts';
import { registerSidecar, subplots } from '../src/index.ts';
import { sidecar } from '../src/annotate.ts';
import { dashboard } from '../examples/_zoom-charts.ts';

registerSidecar(sidecar);

const ROOT = new URL('../', import.meta.url).pathname;
execFileSync(process.execPath, [join(ROOT, 'examples/interactive.ts')], { stdio: 'pipe' });
// the example page, with attach()'s argument taken from the test (window.mplAttach, set before the page loads)
const html = readFileSync(join(ROOT, 'examples/out/interactive.html'), 'utf8')
  .replace(/attach\(document\);(?=\s*<\/script>)/, "attach(document, window.mplFormat ? (v) => 'F' + v : window.mplAttach || {});");
const shots = process.env['SHOTS'] ?? '';

const executablePath = process.env['CHROMIUM_PATH'];
const browser = await chromium.launch(typeof executablePath === 'string' && executablePath !== '' ? { executablePath } : {});
let fails = 0;
const check = (ok: boolean, what: string, detail = ''): void => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${detail === '' ? '' : `: ${detail}`}`);
};

/** Screen position of artist `a`'s point `j` in Axes `k` of SVG `#id`, read from its sidecar and getScreenCTM. */
const pointAt = (page: Page, id: string, k: number, a: number, j: number): Promise<{ x: number; y: number }> =>
  page.evaluate(([sid, ax, ai, pj]) => {
    const svg = document.querySelector<SVGSVGElement>(`#${String(sid)}`);
    if (!svg) throw new Error(`no svg #${String(sid)}`);
    const md = svg.querySelector(`g[data-mpl-axes="${ax}"] > metadata`);
    const art = JSON.parse(md?.textContent ?? '{}').a[ai];
    const p = new DOMPoint(art.p[2 * Number(pj)], art.p[2 * Number(pj) + 1]).matrixTransform(svg.getScreenCTM() ?? new DOMMatrix());
    return { x: p.x, y: p.y };
  }, [id, k, a, j] as const);
const tipText = (page: Page): Promise<string> => page.evaluate(async () => {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const t = document.querySelector<HTMLElement>('.mpl-tip');
  // every row, whatever the compact styles show
  return t && !t.hidden ? Array.from(t.children, (c) => c.textContent).join(' ').replace(/\s+/g, ' ').trim() : '(hidden)';
});
const hover = async (page: Page, id: string, k: number, a: number, j: number, dx = 0, dy = 0): Promise<string> => {
  const el = await page.$(`#${id}`);
  await el?.scrollIntoViewIfNeeded();
  const p = await pointAt(page, id, k, a, j);
  await page.mouse.move(p.x + dx, p.y + dy);
  return tipText(page);
};

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
const rectOf = (page: Page, sel: string): Promise<Box> => page.evaluate((s) => {
  const e = document.querySelector(s);
  if (!e) throw new Error(`no ${s}`);
  const r = e.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}, sel);
const settle = (page: Page): Promise<unknown> => page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }));
/** A client position inside Axes 0 of `id`: fx, fy are fractions across its box. */
const inAxes = (page: Page, id: string, fx: number, fy: number): Promise<{ x: number; y: number }> => page.evaluate(([sid, a, b]) => {
  const svg = document.querySelector<SVGSVGElement>(`#${String(sid)}`);
  if (!svg) throw new Error('no svg');
  const box: number[] = JSON.parse(svg.querySelector('g[data-mpl-axes="0"] > metadata')?.textContent ?? '{}').box;
  const q = new DOMPoint(box[0] + (box[2] - box[0]) * Number(a), box[1] + (box[3] - box[1]) * Number(b)).matrixTransform(svg.getScreenCTM() ?? new DOMMatrix());
  return { x: q.x, y: q.y };
}, [id, fx, fy] as const);
type Sync = { line: boolean; dots: number; x: number };
const synced = (page: Page, id: string, k: number): Promise<Sync> => page.evaluate(async ([sid, ax]) => {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const svg = document.querySelector(`#${String(sid)}`), order = Array.from(svg?.querySelectorAll('g[data-mpl-axes]') ?? []).map((g) => Number(g.getAttribute('data-mpl-axes')));
  const gs = Array.from(svg?.querySelectorAll<SVGGElement>('.mpl-ghost') ?? []).toReversed();   // prepended: last Axes first
  const g = gs[order.indexOf(Number(ax))];
  const shown = !!g && g.style.display === '', line = g?.querySelector<SVGLineElement>('line');
  return { line: shown && !!line && line.style.display === '', dots: shown ? Array.from(g.querySelectorAll<SVGElement>('circle')).filter((c) => c.style.display === '').length : 0, x: Number(line?.getAttribute('x1') ?? 0) };
}, [id, k] as const);
const dataX = (page: Page, id: string, k: number, px: number): Promise<number> => page.evaluate(([sid, ax, p]) => {
  const j = JSON.parse(document.querySelector(`#${String(sid)} g[data-mpl-axes="${ax}"] > metadata`)?.textContent ?? '{}');
  return j.x.lim[0] + ((Number(p) - j.box[0]) / (j.box[2] - j.box[0])) * (j.x.lim[1] - j.x.lim[0]);
}, [id, k, px] as const);
/** The tooltip of a multi-row readout, by role: the shared position, each panel heading, and each row (name, value, emphasis). */
type Rows = { x: string; heads: string[]; panels: string[][]; rows: { name: string; value: string; active: boolean }[]; compact: boolean };
const rowsOf = (page: Page): Promise<Rows> => page.evaluate(async () => {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const t = document.querySelector<HTMLElement>('.mpl-tip'), out: Rows = { x: '', heads: [], panels: [[]], rows: [], compact: !!t?.classList.contains('mpl-tip-compact') };
  for (const c of Array.from(t && !t.hidden ? t.children : [])) {
    if (c.classList.contains('mpl-tip-x')) out.x = c.textContent ?? '';
    if (c.classList.contains('mpl-tip-h')) { out.heads.push(c.textContent ?? ''); out.panels.push([]); }
    if (!c.classList.contains('mpl-tip-r')) continue;
    const name = (c.querySelector('b') ?? c.querySelector('u'))?.textContent ?? '';
    out.rows.push({ name, value: c.querySelector('span')?.textContent ?? '', active: c.classList.contains('mpl-tip-active') });
    out.panels[out.panels.length - 1].push(name);
  }
  if (out.heads.length > 0) out.panels.shift();   // rows come after a heading in a synced readout
  return out;
});
const inline = (fig: Figure, id: string): string =>
  fig.toSVG({ interactive: true, idPrefix: id + '-' }).replace('<svg ', '<svg id="' + id + '" ');
/** Three panels over time sharing x (labelled only at the bottom): two labelled series and an unlabelled zero line on
 *  top, one unlabelled series in the middle, one labelled series below. */
const climb = (): Figure => {
  const t = Array.from({ length: 200 }, (_, i) => i / 10);
  const [fig, [acc, vel, hgt]] = subplots(3, 1, { figsize: [6.4, 6], sharex: true, rc: { 'svg.fonttype': 'path' } });
  acc.plot(t, t.map((s) => Math.sin(s)), { label: 'vertical' });
  acc.plot(t, t.map((s) => 0.3 * Math.cos(s)), { label: 'lateral' });
  acc.plot([0, 19.9], [0, 0], { color: '0.6' });   // decoration: in the sidecar, ordered along x, no label
  acc.set_ylabel('a (m/s²)'); acc.set_title('A. Vertical acceleration'); acc.legend({ loc: 'upper right' });
  vel.plot(t, t.map((s) => 1 - Math.cos(s)));
  vel.set_ylabel('velocity (m/s)'); vel.set_title('B. Vertical velocity');
  hgt.plot(t, t.map((s) => s - Math.sin(s)), { label: 'climbed' });
  hgt.set_ylabel('height (m)'); hgt.set_xlabel('time (s)'); hgt.set_title('C. Cumulative height climbed');
  fig.tight_layout();
  return fig;
};
const two = (id: string): string => dashboard().toSVG({ interactive: true, idPrefix: `${id}-` }).replace(/^<svg([^>]*) width="[^"]*" height="[^"]*"/, `<svg$1 id="${id}"`);

try {
  for (const width of [1280, 420]) {
    const page = await (await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'Pacific/Kiritimati', locale: 'de-DE' })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent(html, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('.mpl-overlay').length === 6);
    const at = `@${width}px`;

    // several SVGs in one page: no id is defined twice
    const dupes = await page.evaluate(() => { const ids = Array.from(document.querySelectorAll('[id]'), (e) => e.id); return ids.filter((v, i) => ids.indexOf(v) !== i); });
    check(dupes.length === 0, `${at} ids unique across inlined SVGs`, dupes.slice(0, 3).join(', '));

    // lines: snap to x; sin at x = 2 is sin(2)
    let t = await hover(page, 'lines', 0, 0, 12, 0, -2);
    check(t === 'sin 0.909 2', `${at} line tooltip: series, value, muted position; no x/y letters`, t);
    check(await page.evaluate(() => document.querySelectorAll('#lines .mpl-dim').length > 0 && !document.querySelector('#lines [data-artist^="artist/0/"]')?.classList.contains('mpl-dim')),
      `${at} hover dims the other artists, not the hovered one`);
    // scatter: nearest 2D point
    t = await hover(page, 'lines', 0, 2, 1, 3, 3);
    check(t === 'samples -0.4 3', `${at} scatter tooltip, no cursor line by default`, t);

    // legend: click 'cos' off, its groups hide and hover skips it; Enter turns it back on
    const lg = await page.evaluate(() => {
      const r = document.querySelectorAll('#lines .mpl-lg')[1].getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await page.mouse.click(lg.x, lg.y);
    const hidden = await page.evaluate(() => Array.from(document.querySelectorAll('#lines [data-artist^="artist/1/"]')).every((e) => getComputedStyle(e).display === 'none'));
    check(hidden, `${at} legend click hides the artist`);
    t = await hover(page, 'lines', 0, 1, 30);
    check(!t.startsWith('cos'), `${at} a hidden artist is never the nearest`, t);
    await page.focus('#lines .mpl-lg:nth-of-type(2)');
    await page.keyboard.press('Enter');
    const back = await page.evaluate(() => ({
      shown: Array.from(document.querySelectorAll('#lines [data-artist^="artist/1/"]')).every((e) => getComputedStyle(e).display !== 'none'),
      pressed: document.querySelectorAll('#lines .mpl-lg')[1].getAttribute('aria-pressed'),
    }));
    check(back.shown && back.pressed === 'true', `${at} legend Enter shows it again`, JSON.stringify(back));

    // date axis, steps-post: between points 4 and 5 (nearer 5) the value shown is point 4's
    const p4 = await pointAt(page, 'dates', 0, 0, 4), p5 = await pointAt(page, 'dates', 0, 0, 5);
    await page.mouse.move(p4.x + 0.7 * (p5.x - p4.x), p4.y);
    t = await tipText(page);
    check(t === 'deploys / day 26 Oct 5', `${at} date + steps-post tooltip: daily data reads as a day`, t);

    // log bars + twinx: the cursor readout lists both y axes; a bar reports its top and height above its base
    t = await hover(page, 'logtwin', 0, 0, 1, 0, -4);
    check(t === 'requests 40 2', `${at} log bar tooltip`, t);
    t = await hover(page, 'logtwin', 1, 0, 2);
    check(t === 'p99 ms 31 3', `${at} twin line tooltip`, t);

    // subplots: categories by name (barh snaps on y), inverted y
    t = await hover(page, 'grid', 0, 0, 1, -10, 0);
    check(t === 'score 9 beta', `${at} barh: value along x, category below`, t);
    t = await hover(page, 'grid', 1, 0, 3);
    check(t === 'depth 3 3', `${at} inverted-axis tooltip`, t);
    // highlight stays inside the hovered Axes: its neighbour keeps full strength, the highlighted Axes only dims series
    check(await page.evaluate(() => document.querySelectorAll('#grid g[data-mpl-axes="0"] .mpl-dim, #lines .mpl-dim, #dates .mpl-dim, #logtwin .mpl-dim').length === 0),
      `${at} other panels are not dimmed`);

    // keyboard: focus a plot, step with the arrow keys (the first press lands on point 0)
    await page.mouse.move(0, 0);
    await page.focus('#lines .mpl-kb');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    t = await tipText(page);
    check(t === 'sin 0.166 0.167', `${at} arrow keys step through points`, t);
    await page.keyboard.press('Escape');
    check(await tipText(page) === '(hidden)', `${at} Escape hides the tooltip`);

    // leaving the SVG hides everything
    await hover(page, 'lines', 0, 0, 12);
    await page.mouse.move(2, 2);
    check(await tipText(page) === '(hidden)' && await page.evaluate(() => document.querySelectorAll('.mpl-dim').length === 0), `${at} pointerleave clears`);

    if (shots !== '') {
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await hover(page, 'lines', 0, 0, 12, 0, -2);
        await page.screenshot({ path: join(shots, `interactive-${width}-${scheme}.png`), fullPage: false });
      }
    }
    check(errors.length === 0, `${at} no page errors`, errors.join('; '));
    await page.close();
  }

  // ------------------------------------------------------------------ the tooltip: box, touch, options, several SVGs
  const open = async (width: number, touch: boolean, config: unknown = {}, format = false): Promise<{ page: Page; errors: string[] }> => {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: touch, timezoneId: 'Pacific/Kiritimati', locale: 'de-DE' });
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.evaluate(([c, f]) => { const w = window as unknown as Record<string, unknown>; w['mplAttach'] = c; w['mplFormat'] = f; }, [config, format] as const);   // setContent keeps this window
    await page.setContent(html, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('.mpl-overlay').length === 6);
    return { page, errors };
  };
  const within = (t: Box, c: Box, m = 4): boolean => t.left >= c.left + m - 1 && t.right <= c.right - m + 1 && t.top >= c.top + m - 1 && t.bottom <= c.bottom - m + 1;
  const EDGES: readonly [string, number, number][] = [['left', 0.01, 0.5], ['right', 0.99, 0.5], ['top', 0.5, 0.01], ['bottom', 0.5, 0.99], ['top-left', 0.01, 0.01], ['bottom-right', 0.99, 0.99]];

  for (const width of [1280, 390]) {
    const { page, errors } = await open(width, false);
    const at = `@${width}px`;
    await (await page.$('#lines'))?.scrollIntoViewIfNeeded();
    for (const [name, fx, fy] of EDGES) {
      const p = await inAxes(page, 'lines', fx, fy);
      await page.mouse.move(p.x, p.y);
      await settle(page);
      const tip = await rectOf(page, '.mpl-tip'), svg = await rectOf(page, '#lines');
      check(within(tip, svg), `${at} mouse at the ${name} edge: the tooltip stays in the chart`, JSON.stringify(tip));
    }
    await page.mouse.move(2, 2);
    check(errors.length === 0, `${at} clamping: no page errors`, errors.join('; '));
    await page.close();
  }

  {
    const { page, errors } = await open(390, true);
    const at = '@390px touch';
    await (await page.$('#lines'))?.scrollIntoViewIfNeeded();
    const tap = async (p: { x: number; y: number }): Promise<void> => { await page.touchscreen.tap(p.x, p.y); await settle(page); };

    // a tapped value stays after the finger lifts
    const p12 = await pointAt(page, 'lines', 0, 0, 12);
    await tap(p12);
    await page.waitForTimeout(200);
    check(await tipText(page) === 'sin 0.909 2', `${at} a tapped value survives the finger lifting`, await tipText(page));
    check(await page.evaluate(() => document.querySelector<SVGElement>('#lines .mpl-cross')?.style.display === ''), `${at} and its crosshair`);
    // above the finger: low on the chart there is room for it
    const p30 = await pointAt(page, 'lines', 0, 0, 30);
    await tap(p30);
    const tip = await rectOf(page, '.mpl-tip');
    check(tip.bottom <= p30.y - 31 && Math.abs((tip.left + tip.right) / 2 - p30.x) <= 2, `${at} sits above the finger`, JSON.stringify({ tip, finger: p30 }));
    // compact on a narrow chart: the case that covered a third of a 375 px chart
    const sv = await rectOf(page, '#lines'), cls = await page.evaluate(() => document.querySelector('.mpl-tip')?.classList.contains('mpl-tip-compact'));
    const share = (tip.width * tip.height) / (sv.width * sv.height);
    check(cls === true && share < 0.08, `${at} compact by default on a narrow chart`, `${(100 * share).toFixed(1)}% of the chart, ${tip.width.toFixed(0)}x${tip.height.toFixed(0)}`);
    // the next tap replaces it
    await tap(await pointAt(page, 'lines', 0, 0, 30));
    check((await tipText(page)).startsWith('sin -0.9'), `${at} the next tap replaces it`, await tipText(page));
    // a tap inside the SVG but outside the axes
    const out = await inAxes(page, 'lines', 0.5, 1.09);
    await tap(out);
    check(await tipText(page) === '(hidden)', `${at} a tap outside the axes dismisses`);
    // a tap outside the chart
    await tap(p12);
    const h1 = await rectOf(page, 'h1');
    await tap({ x: h1.left + 20, y: h1.top + h1.height / 2 });
    check(await tipText(page) === '(hidden)' && await page.evaluate(() => document.querySelectorAll('.mpl-dim').length === 0), `${at} a tap on the page dismisses`);
    // Escape
    await tap(p12);
    await page.keyboard.press('Escape');
    check(await tipText(page) === '(hidden)', `${at} Escape dismisses`);
    // near the top of the chart the tooltip goes below the finger, and every edge clamps
    for (const [name, fx, fy] of EDGES) {
      const p = await inAxes(page, 'lines', fx, fy);
      await tap(p);
      const t = await rectOf(page, '.mpl-tip'), svg = await rectOf(page, '#lines');
      check(within(t, svg), `${at} tap at the ${name} edge: inside the chart`, JSON.stringify(t));
      check(!(t.left <= p.x && p.x <= t.right && t.top <= p.y && p.y <= t.bottom), `${at} tap at the ${name} edge: not under the finger`, JSON.stringify({ t, p }));
    }
    // a scroll carries the readout with its chart
    await tap(p12);
    const b0 = await rectOf(page, '.mpl-tip');
    await page.evaluate(() => { window.scrollBy(0, 60); });
    await settle(page);
    const b1 = await rectOf(page, '.mpl-tip');
    check(Math.abs(b1.top - (b0.top - 60)) <= 1.5 || await page.evaluate(() => scrollY === 0), `${at} scrolling moves the readout with the chart`, JSON.stringify([b0.top, b1.top]));
    await page.evaluate(() => { window.scrollTo(0, 0); });

    // several SVGs on a page: one readout at a time, in the chart that has it
    await (await page.$('#dates'))?.scrollIntoViewIfNeeded();
    await tap(await pointAt(page, 'dates', 0, 0, 10));
    check((await tipText(page)).startsWith('deploys / day'), `${at} tapped the second chart`, await tipText(page));
    const db = await rectOf(page, '.mpl-tip'), dsv = await rectOf(page, '#dates');
    check(within(db, dsv), `${at} clamped to that chart, not the first`, JSON.stringify(db));
    await (await page.$('#logtwin'))?.scrollIntoViewIfNeeded();
    await tap(await pointAt(page, 'logtwin', 0, 0, 1));
    const st = await page.evaluate(() => ({
      tips: document.querySelectorAll('.mpl-tip').length,
      first: document.querySelector<SVGElement>('#dates .mpl-cross')?.style.display,
      second: document.querySelector<SVGElement>('#logtwin .mpl-cross')?.style.display,
    }));
    check(st.tips === 1 && st.first === 'none' && st.second === '', `${at} a tap on another chart moves the readout, one crosshair at a time`, JSON.stringify(st));

    // nothing to read (every series toggled off): the crosshair alone, no empty box
    const off = await (await page.$('#dates .mpl-lg'))?.boundingBox();
    await (await page.$('#dates'))?.scrollIntoViewIfNeeded();
    if (off) await tap({ x: off.x + off.width / 2, y: off.y + off.height / 2 });
    const mid = await inAxes(page, 'dates', 0.3, 0.3);
    await tap(mid);
    check(await tipText(page) === '(hidden)' && await page.evaluate(() => document.querySelector<SVGElement>('#dates .mpl-cross')?.style.display === ''), `${at} no point to report: crosshair only`, await tipText(page));
    check(errors.length === 0, `${at} no page errors`, errors.join('; '));
    await page.close();
  }

  // the options: size, position and the cursor readout
  {
    const { page, errors } = await open(1280, false, { compact: 1e9, gap: 40, margin: 12, placement: 'above', cursor: true });
    await (await page.$('#lines'))?.scrollIntoViewIfNeeded();
    const p = await pointAt(page, 'lines', 0, 0, 30);
    await page.mouse.move(p.x, p.y);
    const t = await tipText(page);
    check(/^sin -?[\d.]+ [\d.]+ [\d.-]+ · [\d.-]+$/.test(t), 'option cursor: the cursor line comes back, without x/y letters', t);
    const tip = await rectOf(page, '.mpl-tip');
    check(await page.evaluate(() => document.querySelector('.mpl-tip')?.classList.contains('mpl-tip-compact')) === true, 'option compact: always');
    check(Math.abs(tip.bottom - (p.y - 40)) <= 1.5 && Math.abs((tip.left + tip.right) / 2 - p.x) <= 2, 'option placement above, gap 40', JSON.stringify({ tip, p }));
    const corner = await inAxes(page, 'lines', 0.99, 0.5);
    await page.mouse.move(corner.x, corner.y);
    await settle(page);
    const t2 = await rectOf(page, '.mpl-tip'), svg = await rectOf(page, '#lines');
    check(t2.right <= svg.right - 11, 'option margin 12', JSON.stringify([t2.right, svg.right]));
    // CSS custom properties reach the tooltip
    await page.addStyleTag({ content: ':root{--mpl-tip-compact-padding:9px 13px;--mpl-tip-shadow:none;--mpl-tip-small-size:9px;--mpl-tip-max-width:90px}' });
    await page.mouse.move(p.x + 3, p.y);
    await settle(page);
    const cs = await page.evaluate(() => { const e = document.querySelector('.mpl-tip'), g = e ? getComputedStyle(e) : getComputedStyle(document.body), sm = e?.querySelector('small'); return { pad: g.paddingLeft, shadow: g.boxShadow, small: sm ? getComputedStyle(sm).fontSize : '', w: e?.getBoundingClientRect().width ?? 0 }; });
    check(cs.pad === '13px' && cs.shadow === 'none' && cs.small === '9px' && cs.w <= 90.5, 'CSS custom properties tune it', JSON.stringify(cs));
    check(errors.length === 0, 'options: no page errors', errors.join('; '));
    await page.close();
  }
  // ------------------------------------------------------------------ sync across panels
  for (const width of [1280, 390]) {
    const touch = width === 390, { page, errors } = await open(width, touch), at = `sync @${width}px${touch ? ' touch' : ''}`;
    await (await page.$('#dash'))?.scrollIntoViewIfNeeded();
    const pt = await pointAt(page, 'dash', 0, 2, 60);
    if (touch) await page.touchscreen.tap(pt.x, pt.y); else await page.mouse.move(pt.x, pt.y);
    await settle(page);
    const t = await tipText(page), dated = await dataX(page, 'dash', 0, (await page.evaluate(([x, y]) => new DOMPoint(Number(x), Number(y)).matrixTransform(document.querySelector<SVGSVGElement>('#dash')?.getScreenCTM()?.inverse() ?? new DOMMatrix()).x, [pt.x, pt.y] as const)));
    check(t.startsWith('p99 '), `${at} the hovered panel has the tooltip`, t);
    for (const [k, name, dots] of [[1, 'budget', 1], [2, 'throughput', 1], [4, 'cpu', 1]] as const) {
      const s = await synced(page, 'dash', k), x = await dataX(page, 'dash', k, s.x);
      check(s.line && s.dots === dots && Math.abs(x - dated) < 1e-4, `${at} ${name}: crosshair at the same x, a dot per series`, JSON.stringify(s));
    }
    const twin = await synced(page, 'dash', 6);
    check(twin.dots === 1, `${at} the twin's series gets its dot too`, JSON.stringify(twin));
    for (const [k, name] of [[3, 'histogram'], [5, 'categorical bars']] as const) {
      const s = await synced(page, 'dash', k);
      check(!s.line && s.dots === 0, `${at} ${name} stays out of sync`, JSON.stringify(s));
    }
    const own = await synced(page, 'dash', 0);
    check(!own.line && own.dots === 2, `${at} the hovered panel: no second line, a dot on its other series`, JSON.stringify(own));
    check(await page.evaluate(() => document.querySelectorAll('.mpl-tip:not([hidden])').length === 1 && document.querySelectorAll('#dash .mpl-cross line[y1]').length >= 2), `${at} one tooltip`);
    check(await page.evaluate(() => Array.from(document.querySelectorAll('#dash [data-mpl-axes]')).filter((g) => g.getAttribute('data-mpl-axes') !== '0').every((g) => g.querySelectorAll('.mpl-dim').length === 0)), `${at} other panels not dimmed`);
    if (touch) {
      await page.waitForTimeout(200);
      check((await synced(page, 'dash', 1)).line, `${at} a tapped value's crosshairs stay`);
      const h1 = await rectOf(page, 'h1');
      await page.touchscreen.tap(h1.left + 20, h1.top + h1.height / 2);
      await settle(page);
      check(!(await synced(page, 'dash', 1)).line, `${at} and go with it`);
    } else {
      await page.mouse.move(2, 2);
      await settle(page);
      check(!(await synced(page, 'dash', 1)).line, `${at} leaving clears the other panels`);
    }
    check(errors.length === 0, `${at} no page errors`, errors.join('; '));
    await page.close();
  }
  // the tooltip describes the crosshair's x: an outlier wins only under the pointer
  {
    const { page, errors } = await open(1280, false);
    await (await page.$('#dash'))?.scrollIntoViewIfNeeded();
    const crossX = (): Promise<{ line: number; dot: number }> => page.evaluate(() => {
      const c = document.querySelector('#dash .mpl-cross'), l = c?.querySelector('line'), d = c?.querySelector('circle');
      return { line: Number(l?.getAttribute('x1')), dot: Number(d?.getAttribute('cx')) };
    });
    const out = await pointAt(page, 'dash', 0, 3, 2);   // the third outlier (ts[60] = 10:00)
    // 14 screen px left of it (and 6 down): near, but off the marker: the tooltip is a line's, at the crosshair
    await page.mouse.move(out.x - 14, out.y + 6);
    let t = await tipText(page);
    check(/^p(50|95|99) /.test(t) && / Nov 5, \d\d:\d0$/.test(t), 'near an outlier, not on it: the tooltip is a line point', t);
    let c = await crossX();
    check(Math.abs(c.line - c.dot) < 0.01, 'the crosshair snaps to the reported point', JSON.stringify(c));
    const cl = await page.evaluate(() => { const svg = document.querySelector<SVGSVGElement>('#dash'), line = svg?.querySelector('.mpl-cross line'), j = JSON.parse(svg?.querySelector('g[data-mpl-axes="0"] > metadata')?.textContent ?? '{}'); const p = (Number(line?.getAttribute('x1')) - j.box[0]) / (j.box[2] - j.box[0]); return j.x.lim[0] + p * (j.x.lim[1] - j.x.lim[0]); });
    const stamp = new Date(Math.round(cl * 86400) * 1000);
    const hhmm = `${String(stamp.getUTCHours()).padStart(2, '0')}:${String(stamp.getUTCMinutes()).padStart(2, '0')}`;
    check(t.endsWith(hhmm), 'the tooltip time is the crosshair time', `${t} vs ${hhmm}`);
    const peer = await synced(page, 'dash', 1), peerX = await dataX(page, 'dash', 1, peer.x);
    check(Math.abs(peerX - cl) < 1e-4, 'the other panels sit at that same x', `${peerX} vs ${cl}`);
    // directly on it (hit radius: the marker's, plus a few px): the marker's value, its time, named by the fallback
    await page.mouse.move(out.x + 1, out.y);
    t = await tipText(page);
    check(/^API latency 3[3-9]\d ms Nov 5, 10:00$/.test(t), 'on an outlier: its value and time, named by the Axes title', t);
    c = await crossX();
    check(Math.abs(c.line - (await page.evaluate(() => JSON.parse(document.querySelector('#dash g[data-mpl-axes="0"] > metadata')?.textContent ?? '{}').a[3].p[4]))) < 0.01, 'the crosshair snaps to the marker too', JSON.stringify(c));
    check(await page.evaluate(() => { const u = document.querySelector('.mpl-tip u'); return !!u && getComputedStyle(u).opacity !== '1'; }), 'the fallback name is muted');
    check(errors.length === 0, 'outliers: no page errors', errors.join('; '));
    await page.close();
  }
  // opt out; and a name links separate figures (with idPrefix)
  {
    const { page } = await open(1280, false, { sync: false });
    await (await page.$('#dash'))?.scrollIntoViewIfNeeded();
    await hover(page, 'dash', 0, 2, 60);
    check(!(await synced(page, 'dash', 1)).line, 'sync: false turns it off');
    await page.close();
  }
  {
    const client = html.slice(html.indexOf('<script type="module">') + 22, html.lastIndexOf('</script>'));
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 800 } })).newPage();
    await page.evaluate(() => { (window as unknown as Record<string, unknown>)['mplAttach'] = { sync: 'ops' }; });
    await page.setContent(`<!doctype html><style>svg{display:block;width:900px;height:auto}</style>${two('one')}${two('two')}<script type="module">${client}</script>`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('.mpl-overlay').length === 2);
    await hover(page, 'one', 0, 2, 60);
    const a = await synced(page, 'two', 0), b = await synced(page, 'two', 3);
    check(a.line && a.dots === 3 && !b.line, "sync: 'ops' links two figures by the same rule, across idPrefixes", JSON.stringify([a, b]));
    await page.close();
  }

  // a tooltip never prints an x the axis does not show. Expected values are the chart spec's own (examples/interactive.ts 'ticks': x hours,
  // set_xticks at 6, 18, ... and set_xticklabels Mon..Sun). The numeric and date charts are the controls: they keep their x.
  {
    const DAY_AT: Readonly<Record<number, string>> = { 6: 'Mon', 18: 'Tue', 30: 'Wed', 42: 'Thu', 54: 'Fri', 66: 'Sat', 78: 'Sun' };
    const DAYS = Object.values(DAY_AT);
    const { page } = await open(1280, false, {}, false);
    const onTick = await hover(page, 'ticks', 0, 0, 42);
    check(onTick.includes(DAY_AT[42] as string) && !/\b42\b/.test(onTick), 'fixed tick labels: a point on a tick shows that tick\'s label, not its x', onTick);
    const between = await hover(page, 'ticks', 0, 0, 44);
    check(between.startsWith('this week') && !/\b44\b/.test(between) && !DAYS.some((d) => between.includes(d)), 'fixed tick labels: a point between ticks shows no x line, no guessed day', between);
    const numeric = await hover(page, 'lines', 0, 0, 12);
    check(/\b2\b/.test(numeric.replace(/^sin [^ ]+/, '')), 'control: a plain numeric axis keeps its x', numeric);
    const dates = await hover(page, 'dates', 0, 0, 5);
    check(/Oct/.test(dates), 'control: a date axis keeps its date', dates);
    await page.close();
  }

  // ------------------------------------------------------------------ readout: 'nearest' (default) | 'series' | 'synced'
  {
    const { page: d } = await open(1280, false);
    const { page: n, errors } = await open(1280, false, { readout: 'nearest' });
    const t0 = await hover(d, 'dash', 0, 2, 60), t1 = await hover(n, 'dash', 0, 2, 60), r = await rowsOf(n);
    check(t0 === t1 && /^p99 .* Nov 5, 10:00$/.test(t1) && r.rows.length === 0 && r.x === '', "readout 'nearest' is the default: one series, no rows", `${t0} | ${t1}`);
    check(errors.length === 0, "readout 'nearest': no page errors", errors.join('; '));
    await d.close(); await n.close();
  }
  {
    const { page, errors } = await open(1280, false, { readout: 'series' });
    await (await page.$('#dash'))?.scrollIntoViewIfNeeded();
    await hover(page, 'dash', 0, 2, 60);
    let r = await rowsOf(page);
    check(r.x === 'Nov 5, 10:00' && r.heads.length === 0, "readout 'series': the shared x once, no panel headings", JSON.stringify(r));
    check(JSON.stringify(r.rows.map((w) => [w.name, w.active])) === '[["p50",false],["p95",false],["p99",true]]', "readout 'series': every series of the hovered Axes, the hovered one emphasised, unlabelled outliers left out", JSON.stringify(r.rows));
    check(r.rows.every((w) => w.value.endsWith(' ms')), "readout 'series': values with their unit", JSON.stringify(r.rows));
    // the values are the sidecar's own at that x
    const want = await page.evaluate(() => JSON.parse(document.querySelector('#dash g[data-mpl-axes="0"] > metadata')?.textContent ?? '{}').a.slice(0, 3).map((s: { d: number[] }) => s.d[121]));
    check(r.rows.every((w, i) => Math.abs(Number.parseFloat(w.value) - want[i]) <= 0.01 * want[i]), "readout 'series': each value is its series' point at that x", `${JSON.stringify(r.rows.map((w) => w.value))} vs ${JSON.stringify(want)}`);
    // twins read together: throughput and its 5xx twin
    await hover(page, 'dash', 2, 0, 60);
    r = await rowsOf(page);
    check(JSON.stringify(r.rows.map((w) => w.name)) === '["requests","5xx"]', "readout 'series': the twin's series too", JSON.stringify(r.rows));
    // a legend toggle takes p95 out of the readout
    const lg = await page.evaluate(() => { const b = document.querySelectorAll('#dash .mpl-lg')[1].getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; });
    await page.mouse.click(lg.x, lg.y);
    await hover(page, 'dash', 0, 2, 60);
    r = await rowsOf(page);
    check(JSON.stringify(r.rows.map((w) => w.name)) === '["p50","p99"]', "readout 'series': a series toggled off in the legend is omitted", JSON.stringify(r.rows));
    // a scatter marker under the pointer is still its own nearest readout
    const out = await pointAt(page, 'dash', 0, 3, 2);
    await page.mouse.move(out.x + 1, out.y);
    check(/^API latency 3[3-9]\d ms Nov 5, 10:00$/.test(await tipText(page)), "readout 'series': on a scatter marker, that marker alone", await tipText(page));
    check(errors.length === 0, "readout 'series': no page errors", errors.join('; '));
    await page.close();
  }
  {
    const { page, errors } = await open(1280, false, { readout: 'synced' });
    await (await page.$('#dash'))?.scrollIntoViewIfNeeded();
    await hover(page, 'dash', 0, 2, 60);
    const r = await rowsOf(page);
    check(r.x === 'Nov 5, 10:00', "readout 'synced': the shared x once at the top", JSON.stringify(r));
    check(JSON.stringify(r.heads) === '["API latency","Error budget remaining","Throughput and 5xx","CPU"]', "readout 'synced': a section per synced panel, by title, in figure order; histogram and bars stay out", JSON.stringify(r.heads));
    check(JSON.stringify(r.panels) === '[["p50","p95","p99"],["% left"],["requests","5xx"],["median"]]', "readout 'synced': each panel's visible series; an Axes with no labels keeps its fallback name; the twin under its host", JSON.stringify(r.panels));
    check(r.rows.filter((w) => w.active).map((w) => w.name).join() === 'p99', "readout 'synced': only the hovered series emphasised", JSON.stringify(r.rows));
    check(errors.length === 0, "readout 'synced': no page errors", errors.join('; '));
    await page.close();
  }
  // a 3-panel sharex figure: the x unit from the bottom axis, unlabelled decoration skipped, every panel at that x
  {
    const client = html.slice(html.indexOf('<script type="module">') + 22, html.lastIndexOf('</script>'));
    const fig = climb().toSVG({ interactive: true, idPrefix: 'climb-' }).replace(/^<svg([^>]*) width="[^"]*" height="[^"]*"/, '<svg$1 id="climb"');
    for (const [readout, width, touch] of [['synced', 1280, false], ['synced', 390, true], ['series', 1280, false]] as const) {
      const at = `readout '${readout}' 3 panels @${width}px${touch ? ' touch' : ''}`;
      const page = await (await browser.newContext({ viewport: { width, height: 900 }, hasTouch: touch })).newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.evaluate((c) => { (window as unknown as Record<string, unknown>)['mplAttach'] = { readout: c }; }, readout);
      await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:8px}svg{display:block;width:100%;height:auto}</style>${fig}<script type="module">${client}</script>`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.querySelectorAll('.mpl-overlay').length === 1);
      const p = await pointAt(page, 'climb', 0, 0, 76);
      if (touch) await page.touchscreen.tap(p.x, p.y); else await page.mouse.move(p.x, p.y);
      const r = await rowsOf(page);
      check(r.x === '7.6 s', `${at}: the shared x, with the unit of the bottom axis' label`, JSON.stringify(r));
      const sync = readout === 'synced';
      check(JSON.stringify(r.heads) === (sync ? '["A. Vertical acceleration","B. Vertical velocity","C. Cumulative height climbed"]' : '[]'), `${at}: panel headings`, JSON.stringify(r.heads));
      check(JSON.stringify(r.panels) === (sync ? '[["vertical","lateral"],["velocity"],["climbed"]]' : '[["vertical","lateral"]]'), `${at}: rows per panel, the unlabelled zero line left out`, JSON.stringify(r.panels));
      const want = [Math.sin(7.6), 0.3 * Math.cos(7.6), 1 - Math.cos(7.6), 7.6 - Math.sin(7.6)].slice(0, r.rows.length);
      check(r.rows.length > 0 && r.rows.every((w, i) => Math.abs(Number.parseFloat(w.value) - want[i]) < 0.005), `${at}: every value is its series at x = 7.6`, JSON.stringify(r.rows.map((w) => w.value)));
      if (touch) {
        const tip = await rectOf(page, '.mpl-tip'), svg = await rectOf(page, '#climb');
        check(r.compact && within(tip, svg), `${at}: compact, and inside the chart`, JSON.stringify({ tip, svg }));
      }
      check(errors.length === 0, `${at}: no page errors`, errors.join('; '));
      await page.close();
    }
    // across figures: a sync name joins two dashboards' panels into one readout
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 800 } })).newPage();
    await page.evaluate(() => { (window as unknown as Record<string, unknown>)['mplAttach'] = { sync: 'ops', readout: 'synced' }; });
    await page.setContent(`<!doctype html><style>svg{display:block;width:900px;height:auto}</style>${two('one')}${two('two')}<script type="module">${client}</script>`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('.mpl-overlay').length === 2);
    await hover(page, 'one', 0, 2, 60);
    const r = await rowsOf(page);
    check(r.heads.length === 8 && r.heads.filter((h) => h === 'API latency').length === 2, "readout 'synced' with sync: 'ops': the other figure's panels too", JSON.stringify(r.heads));
    await page.close();
  }

  // The initiating SVG owns the readout scope even when other charts use different modes.
  // Match raw coordinates, including when samples share a pixel and when an earlier series has ended.
  {
    const client = html.slice(html.indexOf('<script type="module">') + 22, html.lastIndexOf('attach(document, window.mplFormat'));
    const x = Array.from({ length: 11 }, (_, i) => i);
    const [first, a] = subplots(), [second, b] = subplots(), [timed, c] = subplots();
    a.plot(x, x, { label: 'signal' });
    a.plot([0, 10], [100, 200], { label: 'sparse' });
    a.plot([0, 1, 2], [7, 8, 9], { label: 'stopped' });
    a.plot([0, 5.000001, 10], [1, 2, 3], { label: 'nearby' });
    a.set_xlabel('time (s)');
    b.plot(x, x.map((n) => n + 2), { label: 'peer' });
    const ms = Array.from({ length: 3001 }, (_, i) => new Date(Date.UTC(2026, 0, 2, 0, 0, 0, i + 1)));
    c.plot(ms, ms.map((_, i) => i), { label: 'timed' });
    for (const readout of ['series', 'synced'] as const) {
      const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setContent(`<!doctype html><style>svg{width:540px;height:auto}</style>
        ${inline(first, 'first')}${inline(second, 'second')}${inline(timed, 'timed')}
        <script type="module">${client}
          attach(document.getElementById('first'), {sync: 'compare', readout: '${readout}'});
          attach(document.getElementById('second'), {sync: 'compare', readout: '${readout === 'synced' ? 'series' : 'synced'}'});
          attach(document.getElementById('timed'), {readout: '${readout}'});
        </script>`);
      await page.waitForFunction(() => document.querySelectorAll('.mpl-overlay').length === 3);
      await hover(page, 'first', 0, 0, 5);
      const r = await rowsOf(page);
      check(r.x === '5 s' && r.rows.map((row) => row.name + row.value).join() === (readout === 'series' ? 'signal5' : 'signal5,peer7'),
        readout + ' ignores missing samples and respects the initiating mode', JSON.stringify(r));
      check((await synced(page, 'first', 0)).dots === 0, readout + ' has no stale dots at missing samples');
      await page.locator('#first .mpl-kb').focus();
      await page.keyboard.press('Home');
      const start = await rowsOf(page);
      check(start.rows.some((row) => row.name === 'sparse' && row.value === '100') && start.rows.some((row) => row.name === 'stopped' && row.value === '7'),
        readout + ' keyboard includes the same series when they have a sample', JSON.stringify(start));
      await page.locator('#timed .mpl-kb').focus();
      await page.keyboard.press('Home');
      const text = await page.locator('.mpl-tip').last().innerText();
      check(text.includes('00:00:00.001') && /sampled \d+ of 3001/.test(text), readout + ' retains milliseconds and sampling disclosure', text);
      check(errors.length === 0, readout + ' mixed-scope charts have no page errors', errors.join('; '));
      await page.close();
    }
  }

  // attach(root, format) still takes a bare formatter, whose text is used as is
  {
    const { page } = await open(1280, false, {}, true);
    const t = await hover(page, 'lines', 0, 0, 12);
    check(t.startsWith('sin F0.909') && !t.includes(' ms'), 'attach(root, format): the formatter is used', t);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(fails === 0 ? 'interactive: ok' : `interactive: ${fails} failure(s)`);
process.exit(fails === 0 ? 0 : 1);
