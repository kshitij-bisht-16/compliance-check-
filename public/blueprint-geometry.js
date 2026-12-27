/* Pure geometry shared by the trace editor, renderer and regression tests. */
(function (root) {
  const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const positive = n => typeof n === 'number' && Number.isFinite(n) && n > 0;
  function project(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
    return { t, point: [a[0] + t * dx, a[1] + t * dy] };
  }
  function validate(model) {
    const issues = [], scale = model.metresPerPixel;
    if (!positive(scale)) issues.push('Calibrate the blueprint using a known dimension.');
    if (!model.walls.length) issues.push('Trace at least one wall.');
    for (const wall of model.walls) {
      const prefix = wall.id + ': ';
      if (!wall.a.concat(wall.b).every(Number.isFinite) || distance(wall.a, wall.b) < 1) issues.push(prefix + 'wall endpoints must be distinct.');
      if (!positive(wall.thickness)) issues.push(prefix + 'confirm wall thickness.');
      if (!positive(wall.height)) issues.push(prefix + 'confirm wall height.');
      if (!wall.reviewed) issues.push(prefix + 'review this trace against the drawing.');
      const openings = model.openings.filter(o => o.wallId === wall.id).sort((a, b) => a.start - b.start);
      let end = -1;
      for (const o of openings) {
        if (!Number.isFinite(o.start) || !Number.isFinite(o.end) || o.start < 0 || o.end > 1 || o.end <= o.start) issues.push(o.id + ': opening must lie within its wall.');
        if (o.start < end - 1e-6) issues.push(o.id + ': openings overlap.');
        end = Math.max(end, o.end);
        if (!Number.isFinite(o.sill) || o.sill < 0 || !positive(o.height) || o.sill + o.height > wall.height) issues.push(o.id + ': confirm sill and opening height within the wall.');
        if (!o.reviewed) issues.push(o.id + ': review this opening against the drawing.');
      }
    }
    for (const o of model.openings) if (!model.walls.some(w => w.id === o.wallId)) issues.push(o.id + ': missing host wall.');
    return issues;
  }
  // Partition walls around actual opening rectangles; no fabricated openings.
  function segments(wall, openings, scale) {
    const length = distance(wall.a, wall.b) * scale, out = [];
    const add = (start, end, bottom, top) => { if (end - start > 1e-8 && top - bottom > 1e-8) out.push({ start, end, bottom, top }); };
    let cursor = 0;
    for (const o of openings.slice().sort((a, b) => a.start - b.start)) {
      add(cursor, o.start * length, 0, wall.height);
      add(o.start * length, o.end * length, 0, o.sill);
      add(o.start * length, o.end * length, o.sill + o.height, wall.height);
      cursor = o.end * length;
    }
    add(cursor, length, 0, wall.height);
    return out;
  }
  const api = { distance, positive, project, validate, segments };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BlueprintGeometry = api;
})(typeof window !== 'undefined' ? window : globalThis);
