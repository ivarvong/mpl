# Qualifying a renderer build

Choose supported chart types, time basis, units, allowed missing-value representations, measurement tolerances, color calibration, target hardware and export formats before acceptance. The consumer must approve this envelope. Start with fixed offline reports generated from a validated table. An image match alone cannot verify that the correct table was selected.

```ts
import { subplots } from 'mpl';

const [figure, axes] = subplots();
figure.strictRendering = true;
figure.expectedAxisLabels = [{ axis: 0, x: 'Elapsed time (s)', y: 'Voltage (V)' }];
axes.set_xlabel('Elapsed time (s)');
axes.set_ylabel('Voltage (V)');
axes.plot([0, 1, 2], [1.10, 1.13, 1.12]);
const image = figure.toPNGSync();
```

Strict rendering rejects reported diagnostics, including label mismatch, missing glyphs and invalid geometry. It cannot infer units, time scales, the intended coordinate system, or a scientific tolerance from the array. Validate those at ingestion and preserve original observations independently. Supply finite numeric values or explicitly supported missing values. Keep measurement precision separate from tick formatting. If a report cannot be produced, surface the failure and identify any previous revision that is still displayed.

A service handling transient inputs should call `setGlyphWarningSink(false)` from `mpl/core` once at startup. This clears the process-wide list of missing characters and prevents new entries or glyph warning logs. Inspect `figure.diagnostics` within each render. Do not toggle shared settings between concurrent requests or log measurements.

For an interactive report that needs every source point, register `fullSidecar` from `mpl/annotate` with `registerSidecar` at application initialization. The default client can sample large series. Both forms can disclose underlying measurements. Only deliver them to authorized readers. Bound the data size and test the supported browser, keyboard interaction and accessible equivalent. For independent rendering requests use separate figures and trace contexts. Check exporter failures and drops via `exportStats()`. Retrying a partial external write requires deduplication at the consumer.

## Evidence for each release

1. Pin the exact revision, platform, Node runtime and dependency lockfiles. Run `npm ci`, `npm test`, the browser, interactive, zoom, size and Worker suites and `npm run build`. Install the Worker harness with `npm ci --prefix test/workers`.
2. Use `sh scripts/verify-package.sh` from the repository root on a Linux builder. Retain the packed tarball, hashes, version record and dependency inventories from `build/evidence/`. Install that archive in an isolated consumer with outbound networking disabled to verify the supported offline profile.
3. Check the same input table through normalization, autoscaling, colors, legend, visible readout and decoded output. Include asymmetric ranges, large offsets, gaps, invalid dates, non-default fonts, repeated requests, slow readers and canceled streams. Use independently computed expected values. Archive the failing and passing cases together.
4. Rebuild references separately using the fixed oracle workflow. All four chart generators record every axis in figure order, including colorbar axes. Inspect every changed expectation. Compare fresh PNGs, SVG semantics and metadata independently. Never update an expected result solely to turn a failing test green.
5. Record who reviewed the changes, residual risk and expiration of exceptions. Verify the delivered archive digest against the tested one. Carry `LICENSE` and `THIRD_PARTY_NOTICES.md` into downstream distributions, including browser bundles. The package inventories cover npm inputs. Review embedded tables and font origins separately.

This procedure supports engineering review. It does not assign a safety designation or qualify an operational system.
