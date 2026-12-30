// mpl/annotate: the annotated-SVG sidecar writer, kept out of the default bundles. Pass it to registerSidecar() to
// enable fig.toSVG({ interactive: true }); the browser side is mpl/interactive.
import { axesSidecar } from './render/annotate.ts';
import type { SidecarWriter } from './render/sidecar-registry.ts';

export const sidecar: SidecarWriter = axesSidecar;
/** Opt into every in-view sample for exact readouts. Requires memory proportional to the full dataset. */
export const fullSidecar: SidecarWriter = (ax, an, dp, dpi) => axesSidecar(ax, an, dp, dpi, Infinity);
export { decimate, MAX_POINTS } from './render/annotate.ts';
