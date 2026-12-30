# Security policy

## Reporting a vulnerability

Report vulnerabilities, suspected abuse of the public demo and possible data exposure privately to
ivar@ivarvong.com. Expect an acknowledgement within a few days. Use the public issue tracker for ordinary
bugs involving only public examples.

Include the affected product, version if known, approximate UTC time and a short description. Use
synthetic examples. Omit full chart URLs, credentials, screenshots containing private data and customer
measurements. Ask for an approved secure transfer method first if additional evidence is needed.

The maintainer should acknowledge and triage the report, preserve minimal evidence, contain affected
distribution or service paths, verify a correction and notify the reporter. Follow the affected
organization’s incident process for restricted material.

## Scope notes

mpl is a pure computation library: it parses user-supplied numbers, strings (labels, `.mplstyle` text) and
format strings, and produces SVG or PNG bytes. It does no network or file I/O (except the opt-in
`tracer.flush(path)`). SVG output escapes text content; if you find a case where untrusted label, style or
color input can inject markup or cause pathological CPU/memory use, that is in scope.
