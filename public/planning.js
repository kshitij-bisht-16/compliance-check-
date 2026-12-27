// Turns what was read from a drawing into the planning inputs the bylaw checks
// use. Shared by the page and the local MCP server, so the answer Claude gives
// and the numbers on screen always come from the same rules.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DFIPlanning = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  function num(v) { var n = parseFloat(v); return isFinite(n) ? n : null; }
  function round1(n) { return Math.round(n * 10) / 10; }

  // Field values the drawing gave, leaving out everything it did not.
  function fromExtraction(e) {
    e = e || {};
    var plot = e.plot || {}, sb = e.setbacks_m || {};
    var all = {
      footprint: e.total_footprint_sqm_estimate, units: e.unit_count_estimate,
      plotw: plot.width_m, plotd: plot.depth_m,
      plot: num(plot.width_m) && num(plot.depth_m) ? null : plot.area_sqm,
      front: sb.front, rear: sb.rear, side: sb.side,
      height: e.building_height_m, floors: e.floor_count, road: plot.abutting_road_width_m
    };
    var out = {};
    Object.keys(all).forEach(function (k) { if (num(all[k]) != null) out[k] = num(all[k]); });
    return out;
  }

  // With a plot width and depth, area follows from them. The footprint read from
  // the drawing stands until the plot or a setback is changed; after that it is
  // the space the setbacks leave. Returns null when width or depth is missing.
  function derive(v, extraction) {
    var W = num(v.plotw), D = num(v.plotd);
    if (!W || !D) return null;
    var side = num(v.side) || 0, front = num(v.front) || 0, rear = num(v.rear) || 0;
    var bW = W - 2 * side, bD = D - front - rear, valid = bW > 0 && bD > 0;
    var read = fromExtraction(extraction);
    var untouched = ['plotw', 'plotd', 'front', 'rear', 'side'].every(function (k) { return num(v[k]) === (k in read ? read[k] : null); });
    return {
      W: W, D: D, side: side, front: front, rear: rear, bW: bW, bD: bD, valid: valid,
      plot: round1(W * D),
      footprint: !valid ? 0 : untouched && read.footprint ? read.footprint : round1(bW * bD)
    };
  }

  // The body the compliance engine expects.
  function toCompliance(v, rooms) {
    return {
      plot_area_sqm: v.plot, floors: v.floors, footprint_sqm: v.footprint, unit_count: v.units,
      setback_front_m: v.front, setback_rear_m: v.rear, setback_side_m: v.side,
      height_m: v.height, road_width_m: v.road, parking_provided: v.parking,
      rooms: Array.isArray(rooms) ? rooms : []
    };
  }

  return { fromExtraction: fromExtraction, derive: derive, toCompliance: toCompliance };
});
