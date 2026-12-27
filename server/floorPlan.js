// Takes a floor plan as Claude read it, checks it against the bylaws and saves
// it as a project the local viewer can open.
const fs = require('fs');
const path = require('path');
const { computeCompliance, loadBylawConfig } = require('./rulesEngine');
const projects = require('./projectStore');
const planning = require('../public/planning');
const { layout } = require('../public/interior');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const r1 = (n) => Math.round(n * 10) / 10;
const OPENINGS = ['door', 'window', 'opening', 'shutter'];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// ---- Input: reject what cannot be right, so Claude can correct and resend ----
function validate(a) {
  const errors = [];
  const positive = (v, name, zeroOk) => {
    if (v == null) return;
    if (!isNum(v) || v < 0 || (!zeroOk && v === 0)) errors.push(name + ' must be a ' + (zeroOk ? 'number of 0 or more' : 'number above 0') + ', or left out if the drawing does not give it');
  };
  const plot = a.plot || {}, sb = a.setbacks_m || {};
  positive(plot.width_m, 'plot.width_m'); positive(plot.depth_m, 'plot.depth_m');
  positive(plot.area_sqm, 'plot.area_sqm'); positive(plot.road_width_m, 'plot.road_width_m');
  positive(sb.front, 'setbacks_m.front', true); positive(sb.rear, 'setbacks_m.rear', true); positive(sb.side, 'setbacks_m.side', true);
  positive(a.height_m, 'height_m'); positive(a.floors, 'floors'); positive(a.units, 'units');
  positive(a.footprint_sqm, 'footprint_sqm'); positive(a.parking_ecs, 'parking_ecs', true);
  if (a.rooms != null) {
    if (!Array.isArray(a.rooms)) errors.push('rooms must be a list');
    else if (a.rooms.length > 500) errors.push('rooms has more than 500 entries');
    else a.rooms.forEach((r, i) => {
      const name = 'rooms[' + i + ']' + (r && r.label ? ' (' + r.label + ')' : '');
      if (!r || typeof r !== 'object' || !r.label) { errors.push(name + ' needs a label'); return; }
      positive(r.area_sqm, name + '.area_sqm');
      if (r.level != null && !Number.isInteger(r.level)) errors.push(name + '.level must be a whole number, with 0 for the ground floor');
      if (r.polygon_m != null) {
        const ok = Array.isArray(r.polygon_m) && r.polygon_m.length >= 3 && r.polygon_m.every((p) => Array.isArray(p) && p.length === 2 && p.every(isNum));
        if (!ok) errors.push(name + '.polygon_m must be a list of at least three [x, y] points in metres');
      }
    });
  }
  if (a.openings != null) {
    if (!Array.isArray(a.openings) || a.openings.length > 1000) errors.push('openings must be a list of up to 1000 entries');
    else a.openings.forEach((o, i) => {
      const name = 'openings[' + i + ']';
      if (!o || !OPENINGS.includes(o.kind)) { errors.push(name + '.kind must be one of ' + OPENINGS.join(', ')); return; }
      if (!Array.isArray(o.at) || o.at.length !== 2 || !o.at.every(isNum)) errors.push(name + '.at must be an [x, y] point in metres');
      if (o.level != null && !Number.isInteger(o.level)) errors.push(name + '.level must be a whole number, with 0 for the ground floor');
      positive(o.width_m, name + '.width_m');
    });
  }
  return errors;
}

// ---- Geometry ----
function areaOf(poly) {
  let s = 0;
  poly.forEach((p, i) => { const q = poly[(i + 1) % poly.length]; s += p[0] * q[1] - q[0] * p[1]; });
  return Math.abs(s) / 2;
}
function boxOf(poly) {
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
function inside(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
// Shared area, sampled on a 40 × 40 grid over the part where the boxes meet.
function overlap(a, b) {
  const p = boxOf(a), q = boxOf(b);
  const x0 = Math.max(p.x0, q.x0), x1 = Math.min(p.x1, q.x1), y0 = Math.max(p.y0, q.y0), y1 = Math.min(p.y1, q.y1);
  if (x1 - x0 < 0.05 || y1 - y0 < 0.05) return 0;
  const N = 40, dx = (x1 - x0) / N, dy = (y1 - y0) / N;
  let n = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const x = x0 + (i + 0.5) * dx, y = y0 + (j + 0.5) * dy;
    if (inside(a, x, y) && inside(b, x, y)) n++;
  }
  return n * dx * dy;
}

// ---- Things that look like a misread, for Claude to recheck on the drawing ----
function review(e, inputs, derived) {
  const out = [];
  if (e.dimensions_present === false) out.push('The drawing has no dimensions or scale, so every size is a guess. Do not present the result as reliable.');
  const drawn = (e.rooms || []).filter((r) => r.polygon_m);
  drawn.forEach((r) => {
    const a = areaOf(r.polygon_m), b = boxOf(r.polygon_m);
    if (r.approx_area_sqm && Math.abs(a - r.approx_area_sqm) > 0.15 * Math.max(a, r.approx_area_sqm)) out.push(r.label + ': the outline is ' + r1(a) + ' m² but the area given is ' + r.approx_area_sqm + ' m².');
    if (Math.max(b.x1 - b.x0, b.y1 - b.y0) > 60) out.push(r.label + ' is over 60 m long. Check that the sizes are in metres, not feet.');
    if (derived && (b.x0 < -0.3 || b.y0 < -0.3 || b.x1 > derived.W + 0.3 || b.y1 > derived.D + 0.3)) out.push(r.label + ' extends outside the ' + r1(derived.W) + ' × ' + r1(derived.D) + ' m plot.');
  });
  for (let i = 0; i < drawn.length; i++) for (let j = i + 1; j < drawn.length; j++) {
    const a = drawn[i], b = drawn[j];
    if ((a.level || 0) !== (b.level || 0)) continue;
    const shared = overlap(a.polygon_m, b.polygon_m);
    if (shared > 0.08 * Math.min(areaOf(a.polygon_m), areaOf(b.polygon_m))) out.push(a.label + ' and ' + b.label + ' overlap by about ' + r1(shared) + ' m².');
  }
  const levels = drawn.map((r) => r.level || 0);
  [...new Set((e.openings || []).map((o) => o.level || 0))].forEach((level) => {
    const plan = layout(drawn.filter((r) => (r.level || 0) === level).map((r) => ({ cat: 'room', label: r.label, poly: r.polygon_m })), { openings: e.openings.filter((o) => (o.level || 0) === level) });
    plan.unplaced.forEach((o) => out.push('The ' + o.kind + ' at [' + o.at.join(', ') + '] is not on any wall' + (level ? ' of level ' + level : '') + '.'));
  });
  if (e.floor_count && levels.length && Math.max(...levels) + 1 > e.floor_count) out.push('Rooms are drawn on more levels than the ' + e.floor_count + ' floors given.');
  if (inputs.floors == null && inputs.footprint != null) out.push('The number of floors was not given, so FSI counts one floor only. It rises with every floor, so do not report it as passed. Ask the user.');
  if (derived && !derived.valid) out.push('The setbacks leave no room for a building on this plot.');
  else if (derived && !e.total_footprint_sqm_estimate && ['front', 'rear', 'side'].some((k) => inputs[k] == null)) out.push('No footprint was given and some setbacks are missing, so the footprint assumes the building reaches the plot edge on those sides. Coverage and FSI may be overstated.');
  return out;
}

// ---- Claude's flat input → the extraction shape the app stores ----
function mergeExtraction(base, a) {
  const e = Object.assign({ typology_guess: null, dimensions_present: null, scale_note: null, rooms: [] }, base);
  const plot = Object.assign({}, e.plot), sb = Object.assign({}, e.setbacks_m);
  const set = (obj, key, v) => { if (v != null) obj[key] = v; };
  set(e, 'typology_guess', a.building_type); set(e, 'dimensions_present', a.dimensioned); set(e, 'scale_note', a.scale_note);
  set(e, 'building_height_m', a.height_m); set(e, 'floor_count', a.floors); set(e, 'unit_count_estimate', a.units);
  set(e, 'total_footprint_sqm_estimate', a.footprint_sqm); set(e, 'confidence_notes', a.notes);
  const p = a.plot || {}, s = a.setbacks_m || {};
  set(plot, 'width_m', p.width_m); set(plot, 'depth_m', p.depth_m); set(plot, 'area_sqm', p.area_sqm); set(plot, 'abutting_road_width_m', p.road_width_m);
  ['front', 'rear', 'side'].forEach((k) => set(sb, k, s[k]));
  e.plot = plot; e.setbacks_m = sb;
  if (a.rooms) {
    e.rooms = a.rooms.map((r) => {
      const room = { label: String(r.label), level: r.level || 0, approx_area_sqm: r.area_sqm != null ? r.area_sqm : r.polygon_m ? r1(areaOf(r.polygon_m)) : null };
      if (r.polygon_m) room.polygon_m = r.polygon_m;
      return room;
    });
  }
  if (a.openings) e.openings = a.openings.map((o) => ({ kind: o.kind, at: o.at, width_m: o.width_m, level: o.level || 0 }));
  return e;
}

// The drawing is kept beside the reading so the two can be compared.
function loadDrawing(file) {
  const full = path.resolve(String(file).replace(/^~(?=\/)/, require('os').homedir()));
  const stat = fs.statSync(full);
  if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) throw new Error('drawing_path must be an image file of 10 MB or less');
  const buf = fs.readFileSync(full);
  const type = buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png'
    : buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? 'image/jpeg'
      : buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;
  if (!type) throw new Error('drawing_path must be a PNG, JPEG or WebP image');
  return 'data:' + type + ';base64,' + buf.toString('base64');
}

const RESULT = { pass: 'pass', fail: 'fail', insufficient_data: 'needs data' };

async function checkFloorPlan(a) {
  const errors = validate(a);
  if (errors.length) throw new Error('Nothing was saved. Fix these and send it again:\n- ' + errors.join('\n- '));

  const existing = a.project_id ? await projects.get(a.project_id) : null;
  if (a.project_id && !existing) throw new Error('No project with the id ' + a.project_id + '. Use list_projects to find it.');
  const name = (a.name && String(a.name).trim()) || (existing && existing.name);
  if (!name) throw new Error('A new project needs a name.');

  const image = a.drawing_path ? loadDrawing(a.drawing_path) : existing ? existing.image : null;
  const extraction = mergeExtraction(existing && existing.extraction, a);

  // On an update, edits made in the viewer stand unless this call changes them.
  const inputs = Object.assign({}, existing ? existing.inputs : null, planning.fromExtraction(existing ? mergeExtraction(null, a) : extraction));
  Object.keys(inputs).forEach((k) => { if (inputs[k] === '') delete inputs[k]; });
  if (a.parking_ecs != null) inputs.parking = a.parking_ecs;
  const derived = planning.derive(inputs, extraction);
  if (derived) { inputs.plot = derived.plot; inputs.footprint = derived.footprint; }

  const result = computeCompliance(planning.toCompliance(inputs, extraction.rooms), loadBylawConfig());
  const count = (s) => result.checks.filter((c) => c.status === s).length;
  const compliance = { total: result.checks.length, fails: count('fail'), needs: count('insufficient_data') };
  const data = { name, extraction, inputs, compliance, image, meta: Object.assign({}, existing && existing.meta, { project: name }) };
  const saved = existing ? await projects.update(existing.id, data) : await projects.create(data);

  const warnings = review(extraction, inputs, derived);
  if (inputs.road == null) warnings.push('No road width was given, so the check assumed ' + result.derived.road_width_m + ' m. Front setback and height limits depend on it, so ask the user.');
  return {
    project_id: saved.id,
    name,
    summary: { pass: count('pass'), fail: compliance.fails, needs_data: compliance.needs },
    checks: result.checks.map((c) => ({
      check: c.parameter, result: RESULT[c.status], limit: c.permissible, value: c.proposed,
      why: c.reason, clause: c.clause, ...(c.severity === 'advisory' ? { advisory: true } : {})
    })),
    rooms_to_review: result.roomChecks.filter((r) => r.status === 'fail').map((r) => ({ room: r.room, level: r.level, issues: r.issues })),
    recheck: warnings,
    rules: result.authority
  };
}

module.exports = { checkFloorPlan, validate, areaOf, overlap };
