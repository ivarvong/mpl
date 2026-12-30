// Scale transforms (matplotlib.scale). Everything that maps data to the axis
// line goes through here, so a new Scale variant is a compile error at each site.
import type { Scale, TwoSlope } from './types.ts';
import { assertNever } from './types.ts';
import { exp, log10 } from './libm.ts';

/** LogTransform (nonpositive='clip'): log_b, with v <= 0 sent to -1000. base 10 uses log10, as numpy does. */
const logB = (base: number, v: number): number => {
  if (!(v > 0)) return Number.isNaN(v) ? NaN : -1000;
  return base === 10 ? log10(v) : base === 2 ? Math.log2(v) : Math.log(v) / Math.log(base);
};

// Piecewise-linear scale for diverging colorbars, extrapolated to their extend tips.
export const twoSlopeForward = (s: TwoSlope, v: number): number => v < s.vcenter
  ? 0.5 * (v - s.vmin) / (s.vcenter - s.vmin)
  : 0.5 + 0.5 * (v - s.vcenter) / (s.vmax - s.vcenter);
export const twoSlopeInverse = (s: TwoSlope, u: number): number => u < 0.5
  ? s.vmin + 2 * u * (s.vcenter - s.vmin)
  : s.vcenter + 2 * (u - 0.5) * (s.vmax - s.vcenter);

export function forward(s: Scale, v: number): number {
  switch (s.kind) {
    case 'linear': return v;
    case 'twoslope': return twoSlopeForward(s, v);
    case 'log': return logB(s.base, v);
    default: return assertNever(s);
  }
}

/** InvertedLogTransform: np.exp(v * np.log(base)) for base 10 (numpy has no exp10 in its table). */
export function inverse(s: Scale, v: number): number {
  switch (s.kind) {
    case 'linear': return v;
    case 'twoslope': return twoSlopeInverse(s, v);
    case 'log': return s.base === 2 ? Math.pow(2, v) : exp(v * Math.log(s.base));
    default: return assertNever(s);
  }
}

/** Typed-array forward transform; the switch is outside the loop. */
export function forwardAll(s: Scale, src: Float64Array): Float64Array {
  switch (s.kind) {
    case 'linear': return src;
    case 'twoslope': return src.map((v) => twoSlopeForward(s, v));
    case 'log': {
      const out = new Float64Array(src.length), b = s.base;
      for (let i = 0; i < src.length; i++) out[i] = logB(b, src[i]);
      return out;
    }
    default: return assertNever(s);
  }
}
