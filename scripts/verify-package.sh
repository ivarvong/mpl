#!/bin/sh
# Verify the actual archive in a fresh consumer with no dependency installation.
set -eu
ROOT=$(pwd)
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
mkdir -p "$OUT/node_modules/mpl" build/evidence
PACKAGE=$(npm pack --silent --ignore-scripts --pack-destination "$OUT")
tar -xzf "$OUT/$PACKAGE" -C "$OUT/node_modules/mpl" --strip-components=1
for notice in LICENSE THIRD_PARTY_NOTICES.md; do
  cmp "$notice" "$OUT/node_modules/mpl/$notice"
done
cp "$OUT/$PACKAGE" build/evidence/
(
  cd "$OUT"
  node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import {readFileSync, readdirSync, writeFileSync} from 'node:fs'
const pkg = JSON.parse(readFileSync('node_modules/mpl/package.json', 'utf8'))
assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [])
globalThis.fetch = () => { throw Error('This consumer must render offline') }
const imports = []
for (const [key, entry] of Object.entries(pkg.exports)) {
  if (key === './package.json') continue
  const spec = key.replace(/^\./, pkg.name)
  if (!key.endsWith('/*')) imports.push(spec)
  else {
    const dir = entry.default.slice(0, -4)
    const modules = readdirSync('node_modules/mpl/' + dir).filter(x => x.endsWith('.js'))
    assert.ok(modules.length)
    for (const f of modules) imports.push(spec.replace('*', f.slice(0, -3)))
  }
}
for (const name of imports) assert.ok(Object.keys(await import(name)).length, name)
const [fig, ax] = (await import('mpl')).subplots()
ax.plot([1,2,3], [1,4,9])
assert.ok(fig.toPNGSync().length > 100 && fig.toSVG().includes('<svg'))
console.log('Verified archived entry points:', imports.length)
writeFileSync('consumer.mts', imports.map((s, i) => 'import * as part' + i + ' from ' + JSON.stringify(s)).join('\n') +
  '\nimport {subplots} from "mpl"\nconst [fig, ax] = subplots()\nax.plot([1,2,3],[1,4,9])\nfig.toPNGSync()\n')
JS
  "$ROOT/node_modules/.bin/tsc" --noEmit --strict --module NodeNext --target esnext consumer.mts
)
npm sbom --package-lock-only --sbom-format=cyclonedx > build/evidence/build.cdx.json
npm sbom --package-lock-only --omit=dev --sbom-format=cyclonedx > build/evidence/library.cdx.json
npm --prefix test/workers sbom --package-lock-only --sbom-format=cyclonedx > build/evidence/workers-test.cdx.json
git rev-parse HEAD HEAD^{tree} > build/evidence/revision.txt
node --version >> build/evidence/revision.txt
npm --version >> build/evidence/revision.txt
sha256sum package-lock.json test/workers/package-lock.json fixtures/requirements-linux-py312.txt > build/evidence/inputs.sha256
(cd build/evidence && sha256sum "$PACKAGE" *.json *.txt inputs.sha256 > SHA256SUMS)
