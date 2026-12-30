// Renders the runtime cases with the published build (dist/browser) inside workerd: GET /render returns
// [{ name, svg, png64, ms }]. cases.gen.json is written by ../../workers.test.ts from fixtures/ref.
import { AutoDateLocator, ConciseDateFormatter, DateFormatter, DayLocator, HourLocator, MinuteLocator, MonthLocator, SecondLocator, YearLocator, registerFonts, subplots, pngStreamSync } from '../../../dist/browser/index.js';
import { allFonts } from '../../../dist/browser/fonts/all.js';
import { buildWith, type Fixture, type Subplots } from '../../../tools/replay-core.ts';
import cases from './cases.gen.json' with { type: 'json' };

registerFonts(...allFonts);   // the cases use every shipped face

const b64 = (u: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};

export default {
  async fetch(req: Request): Promise<Response> {
    if (new URL(req.url).pathname !== '/render') return new Response('GET /render', { status: 404 });
    const out = await Promise.all(Object.entries(cases).map(async ([name, spec]) => {
      const t0 = performance.now();
      // dist's declarations describe the same classes as src's, but private fields make them nominally distinct
      const fig = buildWith(spec as Fixture, subplots as unknown as Subplots, { AutoDateLocator, ConciseDateFormatter, DateFormatter, DayLocator, HourLocator, MinuteLocator, MonthLocator, SecondLocator, YearLocator });
      const svg = fig.toSVG(), png = fig.toPNGSync(), pal = fig.toPNGSync({ colors: 64, level: 9 });   // test/runtime/common.ts PALETTE
      const body = await new Response(pngStreamSync(fig.toRGBA())).arrayBuffer();
      return { name, svg, png64: b64(png), pal64: b64(pal), stream64: b64(new Uint8Array(body)), ms: performance.now() - t0 };
    }));
    return Response.json({ runtime: navigator.userAgent, out });
  },
};
