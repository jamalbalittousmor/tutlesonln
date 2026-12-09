// T-062: normalized alpha-weighted linear RGB from current local PNGs.
// Engineering lighting tints; source hashes/measurements in stage-4 evidence.
export const RAIL_CHARGE_RGB = Object.freeze([
  [1, 1, 1], [.583532, .630264, 1], [1, .583532, .862224], [1, .78178, .497497],
].map(Object.freeze));
export const RAIL_BEAM_RGB = Object.freeze([
  [1, 1, 1], [.54709, .484194, 1], [.906634, .404604, 1], [1, .494439, .265164],
].map(Object.freeze));
export const TWINS_RGB = Object.freeze([
  [.180798, .5486, 1], [.180805, .418007, 1], [.213377, 1, .519757], [.183999, 1, .180317],
].map(Object.freeze));
export const fxMod = value => Math.max(0, Math.min(3, Number.isInteger(value) ? value : 0));
