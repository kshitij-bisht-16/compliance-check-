(function () {
  'use strict';
  const G = window.BlueprintGeometry;
  const host = document.createElement('section'); host.className = 'bp-workspace'; host.id = 'blueprint-workspace';
  host.innerHTML = `
    <h3>Blueprint model</h3>
    <p class="bp-note bp-intro">Trace one floor of your own drawing to scale. Calibrate a known dimension, trace the walls and openings, then confirm each one. This geometry stays separate from the compliance proposal.</p>
    <p class="bp-note" id="bp-empty">Upload a PNG or JPG above to start tracing. The worked sample has no source drawing.</p>
    <div class="bp-toolbar" aria-label="Trace tools">
      <div class="tb-group">
        <button type="button" class="tb-btn" data-tool="select" aria-pressed="true">Select</button>
        <button type="button" class="tb-btn" data-tool="calibrate" aria-pressed="false">Calibrate</button>
        <button type="button" class="tb-btn" data-tool="wall" aria-pressed="false">Wall</button>
        <button type="button" class="tb-btn" data-tool="door" aria-pressed="false">Door</button>
        <button type="button" class="tb-btn" data-tool="window" aria-pressed="false">Window</button>
      </div>
      <label>Known distance <input id="bp-distance" type="number" min="0.001" step="any" aria-label="Calibration distance"><select id="bp-unit" aria-label="Calibration units"><option value="1">metres</option><option value="0.001">millimetres</option><option value="0.3048">feet</option></select></label>
      <div class="bp-end">
        <button type="button" class="btn small ghost" id="bp-undo">Undo</button>
        <button type="button" class="btn small ghost" id="bp-candidates">Use AI traces</button>
      </div>
    </div>
    <div class="bp-toolbar"><label>Zoom <input id="bp-zoom" type="range" min="100" max="400" value="100"></label><label><input id="bp-snap" type="checkbox"> Snap endpoints</label><span id="bp-count">No blueprint loaded</span></div>
    <div class="bp-layout">
      <div class="bp-stage"><svg id="bp-svg" hidden aria-label="Blueprint trace editor" role="img"></svg></div>
      <div class="bp-properties">
        <h4 id="bp-selection">New wall dimensions</h4>
        <p class="bp-note">All dimensions below are metres. Supply heights from an elevation, section, or your own confirmed measurements. Blank means unknown.</p>
        <label>Wall thickness <input id="bp-thickness" type="number" min="0.01" step="0.01"></label>
        <label>Wall height <input id="bp-height" type="number" min="0.01" step="0.01"></label>
        <div id="bp-opening-fields" hidden>
          <label>Opening width <input id="bp-opening-width" type="number" min="0.01" step="0.01"></label>
          <label>Sill / bottom height <input id="bp-sill" type="number" min="0" step="0.01"></label>
          <label>Opening height <input id="bp-opening-height" type="number" min="0.01" step="0.01"></label>
        </div>
        <label class="bp-check" id="bp-review-label" hidden><input id="bp-reviewed" type="checkbox"> <span>I checked this against the drawing</span></label>
        <button class="btn small ghost" id="bp-delete" disabled>Delete selected</button>
        <p class="bp-note" id="bp-element-info">Select a wall to inspect its length; drag its endpoints to correct the trace. Escape cancels a pending point.</p>
      </div>
    </div>
    <p id="bp-message" role="status" aria-live="polite">Upload a blueprint to begin.</p>
    <div class="bp-toolbar"><button class="btn" id="bp-build">Generate technical 3D</button><button class="btn ghost" id="bp-export">Export geometry JSON</button></div>
    <div class="bp-viewer" id="bp-viewer" hidden>
      <div class="bp-toolbar"><b>Confirmed blueprint geometry</b><div class="tb-group"><button type="button" class="tb-btn" data-camera="iso">Isometric</button><button type="button" class="tb-btn" data-camera="top">Plan</button><button type="button" class="tb-btn" data-camera="front">Front</button></div>
      <button type="button" class="tb-btn" id="bp-dimensions" aria-pressed="false">Dimensions</button>
      <label>Cut height (m) <input id="bp-cut" type="number" min="0" step="0.1" placeholder="Off"></label></div>
      <canvas id="bp-3d" aria-label="Orthographic 3D model of reviewed walls and openings"></canvas>
      <p class="bp-note">Orthographic, measured wall geometry. Openings are true voids. No inferred furniture, roof, glazing, stairs or slabs. A cut clips geometry; it does not add section caps.</p>
    </div>`;
  (document.getElementById('bp-slot') || document.getElementById('step-1')).appendChild(host);
  const $ = id => document.getElementById('bp-' + id), svg = $('svg');
  const fresh = () => ({ version: 1, imageWidth: 0, imageHeight: 0, metresPerPixel: null, calibration: null, walls: [], openings: [] });
  let model = fresh(), source = null, candidates = null, tool = 'select', pending = null, selected = null, history = [], drag = null, viewer = null, imageVersion = 0;
  const copy = x => JSON.parse(JSON.stringify(x));
  const number = id => { const value = $(id).value; return value === '' ? null : Number(value); };
  const message = text => { $('message').textContent = text; };
  const item = () => model.walls.find(w => w.id === selected) || model.openings.find(o => o.id === selected);
  const wallFor = o => model.walls.find(w => w.id === o.wallId);
  const id = prefix => prefix + '-' + Math.random().toString(36).slice(2, 8);
  function checkpoint() { history.push(copy(model)); if (history.length > 50) history.shift(); }
  function changed() {
    $('viewer').hidden = true; // Never leave an obsolete render labelled as current.
    document.dispatchEvent(new CustomEvent('blueprint-change'));
    draw();
  }
  function setTool(next) {
    tool = next; pending = null;
    host.querySelectorAll('[data-tool]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === next)));
    message({ select: 'Click a trace to inspect it. Drag the selected wall endpoints to correct its position.', calibrate: 'Enter the known distance and units, then click its two endpoints on the blueprint.', wall: 'Click two points on the wall centre line. Enable Snap endpoints to join nearby walls. Set thickness and height, then review the trace.', door: 'Click two points along a traced wall to mark the door opening. Confirm its height.', window: 'Click two points along a traced wall to mark the window opening. Confirm sill and height.' }[next]);
    draw();
  }
  host.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
  function element(tag, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs || {})) node.setAttribute(key, String(value));
    svg.appendChild(node); return node;
  }
  function line(a, b, attrs) { return element('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], ...attrs }); }
  function draw() {
    host.classList.toggle('bp-idle', !source);
    svg.replaceChildren(); svg.style.display = source ? 'block' : 'none';
    if (!source || !model.imageWidth) return;
    svg.setAttribute('viewBox', `0 0 ${model.imageWidth} ${model.imageHeight}`);
    element('image', { href: source, width: model.imageWidth, height: model.imageHeight });
    const unit = model.imageWidth / Math.max(svg.clientWidth, 1);
    for (const w of model.walls) {
      const color = w.id === selected ? '#c04f0c' : w.reviewed ? '#117a65' : '#275fc2';
      if (model.metresPerPixel && w.thickness) line(w.a, w.b, { stroke: color, 'stroke-opacity': .22, 'stroke-width': w.thickness / model.metresPerPixel });
      line(w.a, w.b, { stroke: color, 'stroke-width': 2 * unit, 'stroke-dasharray': w.reviewed ? 'none' : `${6 * unit} ${3 * unit}`, 'pointer-events': 'none' });
      line(w.a, w.b, { stroke: 'transparent', 'stroke-width': 14 * unit, 'data-id': w.id, class: 'bp-hit' });
      if (model.metresPerPixel) {
        const text = element('text', { x: (w.a[0] + w.b[0]) / 2, y: (w.a[1] + w.b[1]) / 2 - 7 * unit, style: `font-size:${12 * unit}px;stroke-width:${3 * unit}px` });
        text.textContent = `${(G.distance(w.a, w.b) * model.metresPerPixel).toFixed(3)} m`;
      }
      if (selected === w.id) ['a', 'b'].forEach(end => element('circle', { cx: w[end][0], cy: w[end][1], r: 6 * unit, fill: '#fff', stroke: color, 'stroke-width': 2 * unit, 'data-end': end, 'data-id': w.id }));
    }
    for (const o of model.openings) {
      const w = wallFor(o); if (!w) continue;
      const at = t => [w.a[0] + (w.b[0] - w.a[0]) * t, w.a[1] + (w.b[1] - w.a[1]) * t];
      line(at(o.start), at(o.end), { stroke: selected === o.id ? '#c04f0c' : o.kind === 'door' ? '#a23cb0' : '#008ba3', 'stroke-width': 7 * unit, 'data-id': o.id, class: 'bp-hit' });
    }
    if (model.calibration) line(model.calibration.a, model.calibration.b, { stroke: '#9e2380', 'stroke-width': unit, 'stroke-dasharray': `${4 * unit} ${4 * unit}`, 'pointer-events': 'none' });
    if (pending) element('circle', { cx: pending.point[0], cy: pending.point[1], r: 5 * unit, fill: '#e87812' });
    $('count').textContent = `${model.walls.length} walls, ${model.openings.length} openings, ${model.metresPerPixel ? (model.metresPerPixel * 1000).toFixed(3) + ' mm/pixel' : 'scale not confirmed'}. Dashed lines need review.`;
  }
  function properties() {
    const o = item(), isOpening = !!o?.wallId, w = isOpening ? wallFor(o) : o;
    $('selection').textContent = o ? isOpening ? (o.kind === 'door' ? 'Door' : 'Window') : 'Wall' : 'New wall dimensions';
    $('opening-fields').hidden = !isOpening; $('review-label').hidden = !o; $('delete').disabled = !o;
    $('thickness').disabled = isOpening; $('height').disabled = isOpening;
    if (w) { $('thickness').value = w.thickness ?? ''; $('height').value = w.height ?? ''; }
    if (o) $('reviewed').checked = !!o.reviewed;
    if (isOpening) {
      $('opening-width').value = model.metresPerPixel ? ((o.end - o.start) * G.distance(w.a, w.b) * model.metresPerPixel).toFixed(3) : '';
      $('sill').value = o.sill ?? ''; $('opening-height').value = o.height ?? '';
    }
    $('element-info').textContent = o ? `Source: ${o.source || 'manual trace'}. ${o.reviewed ? 'Reviewed by user.' : 'Unreviewed.'} ${w && model.metresPerPixel ? 'Host wall length: ' + (G.distance(w.a, w.b) * model.metresPerPixel).toFixed(3) + ' m.' : ''}` : 'Select a wall to inspect it; drag its endpoints to correct the trace.';
  }
  function point(event) {
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
    return [Math.max(0, Math.min(model.imageWidth, p.x)), Math.max(0, Math.min(model.imageHeight, p.y))];
  }
  function snap(p, except) {
    if (!$('snap').checked) return p;
    const limit = 10 * model.imageWidth / svg.clientWidth;
    let best = p, dist = limit;
    model.walls.filter(w => w.id !== except).forEach(w => [w.a, w.b].forEach(v => { const d = G.distance(p, v); if (d < dist) { dist = d; best = v; } }));
    return best.slice();
  }
  svg.addEventListener('pointerdown', e => {
    if (!source || e.button !== 0) return;
    const p = point(e), targetId = e.target.getAttribute('data-id');
    if (tool === 'select') {
      selected = targetId; properties();
      if (e.target.hasAttribute('data-end')) { checkpoint(); drag = { id: targetId, end: e.target.getAttribute('data-end') }; svg.setPointerCapture(e.pointerId); }
      draw(); return;
    }
    if (tool === 'calibrate') {
      const metres = number('distance') * Number($('unit').value);
      if (!G.positive(metres)) return message('Enter a positive known dimension first.');
      if (!pending) pending = { point: p };
      else {
        const pixels = G.distance(pending.point, p); if (pixels < 5) return message('Calibration points are too close. Choose a longer known dimension.');
        checkpoint(); model.metresPerPixel = metres / pixels; model.calibration = { a: pending.point, b: p, distanceMetres: metres };
        model.walls.forEach(w => w.reviewed = false); model.openings.forEach(o => o.reviewed = false);
        pending = null; changed(); message('Scale calibrated. Review wall thicknesses, heights and opening dimensions against the drawing.'); properties();
      }
    } else if (tool === 'wall') {
      if (!model.metresPerPixel) return message('Calibrate the drawing before tracing walls.');
      const next = snap(p);
      if (!pending) pending = { point: next };
      else {
        if (G.distance(next, pending.point) < 2) return message('Choose a distinct endpoint.');
        checkpoint(); const w = { id: id('wall'), a: pending.point, b: next, thickness: number('thickness'), height: number('height'), reviewed: false, source: 'manual trace' };
        model.walls.push(w); selected = w.id; pending = null; changed(); properties();
      }
    } else {
      if (!model.metresPerPixel) return message('Calibrate the drawing first.');
      let nearest = null, distance = 14 * model.imageWidth / svg.clientWidth;
      for (const w of model.walls) { const q = G.project(p, w.a, w.b), d = G.distance(q.point, p); if (d < distance) { nearest = { w, ...q }; distance = d; } }
      if (!nearest) return message('Click directly on a traced wall to place an opening.');
      if (!pending) pending = { point: nearest.point, t: nearest.t, wallId: nearest.w.id };
      else {
        if (pending.wallId !== nearest.w.id) return message('Both opening endpoints must be on the same wall. Escape cancels.');
        if (Math.abs(pending.t - nearest.t) < .001) return message('Choose two distinct opening endpoints.');
        checkpoint(); const o = { id: id(tool), kind: tool, wallId: nearest.w.id, start: Math.min(pending.t, nearest.t), end: Math.max(pending.t, nearest.t), sill: tool === 'door' ? 0 : null, height: null, reviewed: false, source: 'manual trace' };
        model.openings.push(o); selected = o.id; pending = null; changed(); properties();
      }
    }
    draw();
  });
  svg.addEventListener('pointermove', e => {
    if (!drag) return;
    const w = model.walls.find(w => w.id === drag.id); w[drag.end] = snap(point(e), w.id); w.reviewed = false;
    model.openings.filter(o => o.wallId === w.id).forEach(o => o.reviewed = false); draw();
  });
  svg.addEventListener('pointerup', () => { if (drag) { drag = null; changed(); properties(); } });
  svg.addEventListener('pointercancel', () => { if (drag) { drag = null; changed(); properties(); } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { pending = null; draw(); } });
  ['thickness', 'height', 'sill', 'opening-height', 'opening-width', 'reviewed'].forEach(key => $(key).addEventListener('change', () => {
    const o = item(); if (!o) return;
    checkpoint();
    if (key === 'reviewed') o.reviewed = $('reviewed').checked;
    else {
      if (key === 'opening-width') {
        const w = wallFor(o), width = number(key), length = G.distance(w.a, w.b) * model.metresPerPixel;
        if (!G.positive(width) || o.start + width / length > 1) { history.pop(); properties(); return message('Opening width must fit within its host wall.'); }
        o.end = o.start + width / length;
      } else o[key === 'opening-height' ? 'height' : key] = number(key);
      o.reviewed = false;
    }
    changed(); properties();
  }));
  $('delete').onclick = () => { if (!selected) return; checkpoint(); model.walls = model.walls.filter(w => w.id !== selected); model.openings = model.openings.filter(o => o.id !== selected && o.wallId !== selected); selected = null; changed(); properties(); };
  $('undo').onclick = () => { if (!history.length) return; model = history.pop(); selected = null; pending = null; changed(); properties(); };
  $('zoom').oninput = () => { svg.style.width = $('zoom').value + '%'; draw(); };
  $('build').onclick = async () => {
    const issues = G.validate(model);
    if (issues.length) return message('Before generating 3D:\n' + issues.join('\n'));
    try {
      if (!viewer) viewer = (await import('/blueprint-viewer.js')).createViewer($('3d'), wallId => { selected = wallId; properties(); draw(); });
      $('viewer').hidden = false; viewer.build(model);
      message('Built from calibrated, user-reviewed traces. Dimensions describe your confirmed geometry; review does not certify automated extraction accuracy.');
    } catch (error) { $('viewer').hidden = true; message('Could not build the model: ' + error.message); }
  };
  host.querySelectorAll('[data-camera]').forEach(b => b.onclick = () => viewer?.view(b.dataset.camera));
  $('dimensions').onclick = () => { const on = $('dimensions').getAttribute('aria-pressed') !== 'true'; $('dimensions').setAttribute('aria-pressed', String(on)); viewer?.dimensions(on); };
  $('cut').oninput = () => { const h = number('cut'); viewer?.section(h == null || h < 0 ? null : h); };
  $('export').onclick = () => {
    const payload = { ...copy(model), units: 'metres', coordinateSystem: 'image pixels, origin top-left; X right, plan Y down; vertical Z up', issues: G.validate(model) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = 'blueprint-geometry.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  $('candidates').onclick = () => {
    if (!source || !Array.isArray(candidates?.walls) || !candidates.walls.length) return message('No image-aligned AI traces available. Run extraction on this image, or trace manually.');
    if (model.walls.length) return message('AI import is available on an empty trace model so it cannot replace your edits.');
    const validPoint = p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && n >= 0 && n <= 1);
    const seen = new Set();
    const walls = candidates.walls.filter(w => { if (!w || typeof w.id !== 'string' || !w.id || seen.has(w.id) || !validPoint(w.a) || !validPoint(w.b) || G.distance(w.a, w.b) <= .001) return false; seen.add(w.id); return true; });
    if (!walls.length) return message('The AI response contained no valid normalized wall traces. Trace this drawing manually.');
    checkpoint(); const ids = new Map();
    model.walls = walls.map(w => { const uid = id('wall'); ids.set(w.id, uid); return { id: uid, a: [w.a[0] * model.imageWidth, w.a[1] * model.imageHeight], b: [w.b[0] * model.imageWidth, w.b[1] * model.imageHeight], thickness: G.positive(w.thickness_m) ? w.thickness_m : null, height: G.positive(w.height_m) ? w.height_m : null, reviewed: false, source: 'AI candidate' }; });
    model.openings = (Array.isArray(candidates.openings) ? candidates.openings : []).filter(o => o && ids.has(o.wall_id) && ['door', 'window'].includes(o.kind) && Number.isFinite(o.start) && Number.isFinite(o.end) && o.start >= 0 && o.end <= 1 && o.end > o.start).map(o => ({ id: id(o.kind), wallId: ids.get(o.wall_id), kind: o.kind, start: o.start, end: o.end, sill: Number.isFinite(o.sill_m) && o.sill_m >= 0 ? o.sill_m : null, height: G.positive(o.height_m) ? o.height_m : null, reviewed: false, source: 'AI candidate' }));
    changed(); message('AI candidates loaded as dashed traces. Calibrate and correct every trace against the blueprint; missing dimensions require your input.');
  };
  function load(image, state) {
    source = image || null; model = state?.version === 1 ? copy(state) : fresh(); history = []; pending = null; selected = null; candidates = null;
    $('viewer').hidden = true; $('zoom').value = 100; svg.style.width = '100%';
    $('snap').checked = false; $('cut').value = ''; viewer?.section(null); setTool('select');
    $('thickness').value = ''; $('height').value = ''; properties(); draw();
    const version = ++imageVersion;
    if (!source) { $('count').textContent = 'No blueprint loaded'; return; }
    const img = new Image(); img.onload = () => { if (version !== imageVersion) return; model.imageWidth = img.naturalWidth; model.imageHeight = img.naturalHeight; draw(); message('Blueprint loaded. Calibrate using a known dimension, then trace or import AI candidates.'); };
    img.onerror = () => message('The source image could not be loaded. Upload it again.'); img.src = source;
  }
  window.BlueprintEditor = { load, capture: () => copy(model), setCandidates: data => { candidates = data?.blueprint_geometry || null; } };
  new ResizeObserver(draw).observe($('svg').parentElement);
})();
