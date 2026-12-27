// Interior layout shared by the 2D plan and the 3D view, so both show the same
// walls, doors, windows and furniture. Rooms come from the drawing; doors, windows
// and furniture do not. They are representative, placed by the rules below.
// Units are metres in plan coordinates: x to the right, y towards the road.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DFIInterior = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var TOL = 0.3;       // room outlines this close together share one wall
  var OUTDOOR = { balcony: 1, parking: 1 };
  var OPEN = { living: 1, dining: 1, passage: 1, stair: 1 };

  function edgesOf(poly) {
    return poly.map(function (a, i) {
      var b = poly[(i + 1) % poly.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return { a: a, len: len, ux: (b[0] - a[0]) / (len || 1), uy: (b[1] - a[1]) / (len || 1) };
    }).filter(function (e) { return e.len > 0.05; });
  }
  function at(e, t, off) { return [e.a[0] + e.ux * t - e.uy * (off || 0), e.a[1] + e.uy * t + e.ux * (off || 0)]; }
  function boundsOf(poly) {
    var xs = poly.map(function (p) { return p[0]; }), ys = poly.map(function (p) { return p[1]; });
    return { x0: Math.min.apply(0, xs), x1: Math.max.apply(0, xs), y0: Math.min.apply(0, ys), y1: Math.max.apply(0, ys) };
  }
  function inside(poly, x, y) {
    var c = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var a = poly[i], b = poly[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }

  // How natural a door between two kinds of room is. Higher is preferred.
  function doorWeight(a, b) {
    function is(x, y) { return (a === x && b === y) || (a === y && b === x); }
    function has(x) { return a === x || b === x; }
    if (is('bath', 'kitchen') || is('bed', 'bed') || is('bath', 'bath') || is('bath', 'puja') || is('kitchen', 'bed')) return 0.5;
    if (is('kitchen', 'dining') || is('bed', 'passage')) return 8;
    if (OPEN[a] && OPEN[b]) return 7;
    if (is('store', 'bed') || is('bed', 'living') || is('puja', 'living') || is('kitchen', 'living')) return 6;
    if (is('balcony', 'bed') || is('balcony', 'living')) return 6;
    if (has('passage')) return 5.5;
    if (has('parking') && (has('living') || has('stair'))) return 5;
    if (is('bath', 'bed') || is('bath', 'store')) return 4;
    return 2;
  }

  // rooms: [{ poly, cat }] on one level → walls with their doors and windows.
  // opts.ground marks the storey people enter from.
  function layoutWalls(rooms, opts) {
    var E = rooms.map(function (r) { return edgesOf(r.poly); });
    var covered = E.map(function (list) { return list.map(function () { return []; }); });
    var walls = [];
    for (var i = 0; i < rooms.length; i++) for (var j = i + 1; j < rooms.length; j++) {
      E[i].forEach(function (e, ei) {
        E[j].forEach(function (f, fi) {
          if (Math.abs(e.ux * f.uy - e.uy * f.ux) > 0.05) return;
          var off = -(f.a[0] - e.a[0]) * e.uy + (f.a[1] - e.a[1]) * e.ux;
          if (Math.abs(off) > TOL) return;
          var s0 = (f.a[0] - e.a[0]) * e.ux + (f.a[1] - e.a[1]) * e.uy, s1 = s0 + f.len * (e.ux * f.ux + e.uy * f.uy);
          var t0 = Math.max(0, Math.min(s0, s1)), t1 = Math.min(e.len, Math.max(s0, s1));
          if (t1 - t0 < 0.05) return;
          covered[i][ei].push([t0, t1]);
          var q = function (p) { return (p[0] - f.a[0]) * f.ux + (p[1] - f.a[1]) * f.uy; };
          var g0 = q(at(e, t0)), g1 = q(at(e, t1)); covered[j][fi].push([Math.min(g0, g1), Math.max(g0, g1)]);
          walls.push({ p1: at(e, t0, off / 2), p2: at(e, t1, off / 2), rooms: [i, j], kind: 'wall', outer: !!(OUTDOOR[rooms[i].cat] !== OUTDOOR[rooms[j].cat]) });
        });
      });
    }
    // Whatever no neighbour covers faces outside.
    rooms.forEach(function (r, ri) {
      E[ri].forEach(function (e, ei) {
        var cur = 0, gaps = [];
        covered[ri][ei].sort(function (p, q) { return p[0] - q[0]; }).forEach(function (c) { if (c[0] - cur > 0.1) gaps.push([cur, c[0]]); cur = Math.max(cur, c[1]); });
        if (e.len - cur > 0.1) gaps.push([cur, e.len]);
        gaps.forEach(function (g) { walls.push({ p1: at(e, g[0]), p2: at(e, g[1]), rooms: [ri], kind: r.cat === 'balcony' ? 'rail' : 'wall', outer: true }); });
      });
    });
    walls.forEach(function (w) {
      w.len = Math.hypot(w.p2[0] - w.p1[0], w.p2[1] - w.p1[1]);
      w.ux = (w.p2[0] - w.p1[0]) / w.len; w.uy = (w.p2[1] - w.p1[1]) / w.len; w.doors = []; w.windows = [];
    });

    // Doors: a spanning tree over the best connections, so every room can be reached
    // with no more doors than needed.
    var parent = rooms.map(function (_, k) { return k; });
    function find(k) { while (parent[k] !== k) k = parent[k]; return k; }
    walls.filter(function (w) { return w.rooms.length === 2 && w.len >= 0.95; })
      .map(function (w) { return { w: w, s: doorWeight(rooms[w.rooms[0]].cat, rooms[w.rooms[1]].cat) + Math.min(w.len, 2) * 0.2 }; })
      .sort(function (p, q) { return q.s - p.s; })
      .forEach(function (c) {
        var w = c.w, a = find(w.rooms[0]), b = find(w.rooms[1]); if (a === b) return;
        parent[a] = b;
        var ca = rooms[w.rooms[0]].cat, cb = rooms[w.rooms[1]].cat, open = OPEN[ca] && OPEN[cb];
        var wide = Math.min(w.len - 0.24, open ? 1.3 : (ca === 'bath' || cb === 'bath') ? 0.75 : 0.9);
        // A door sits by a corner so it opens against a wall; an open passage is centred.
        var t = open ? w.len / 2 : 0.14 + wide / 2, atEnd = false;
        if (!open) {
          var clash = function (tt) {
            var x = w.p1[0] + w.ux * tt, y = w.p1[1] + w.uy * tt;
            return walls.some(function (o) { return o.doors.some(function (d) { return Math.hypot(d.x - x, d.y - y) < 1.1; }); });
          };
          if (clash(t) && !clash(w.len - t)) { t = w.len - t; atEnd = true; }
        }
        // It swings into the more private of the two rooms.
        var into = OPEN[ca] || (OUTDOOR[ca] && !OUTDOOR[cb]) ? w.rooms[1] : w.rooms[0];
        var bb = boundsOf(rooms[into].poly), x = w.p1[0] + w.ux * t, y = w.p1[1] + w.uy * t;
        var side = (-(bb.x0 + bb.x1 - 2 * x) * w.uy + (bb.y0 + bb.y1 - 2 * y) * w.ux) >= 0 ? 1 : -1;
        w.doors.push({ x: x, y: y, t: t, w: wide, open: !!open, hingeEnd: atEnd, side: side, rooms: w.rooms });
      });

    // Outer walls: one window each where the room would have one, and a gate for parking.
    var gate = {};
    walls.forEach(function (w) {
      if (w.rooms.length !== 1 || w.kind === 'rail') return;
      var r = w.rooms[0], cat = rooms[r].cat;
      if (cat === 'parking') { if (!gate[r] || w.len > gate[r].len + 0.05 || (Math.abs(w.len - gate[r].len) <= 0.05 && w.p1[1] + w.p2[1] > gate[r].p1[1] + gate[r].p2[1])) gate[r] = w; return; }
      if (w.len < 1.1 || cat === 'store') return;
      var ww = cat === 'bath' ? 0.6 : Math.min(w.len * 0.5, 1.6);
      w.windows.push({ t: w.len / 2, w: ww, sill: cat === 'bath' ? 1.1 : 0.9, head: 2.1 });
    });
    // A room looks onto its balcony through a window beside the balcony door.
    walls.forEach(function (w) {
      if (w.rooms.length !== 2 || !w.outer) return;
      var cats = w.rooms.map(function (r) { return rooms[r].cat; });
      if (cats.indexOf('balcony') < 0 || !cats.some(function (c) { return c === 'bed' || c === 'living' || c === 'dining'; })) return;
      var a = 0.3, b = w.len - 0.3, d = w.doors[0];
      if (d) { if (d.t < w.len / 2) a = d.t + d.w / 2 + 0.3; else b = d.t - d.w / 2 - 0.3; }
      if (b - a > 0.8) w.windows.push({ t: (a + b) / 2, w: Math.min(b - a, 1.6), sill: 0.9, head: 2.1 });
    });
    Object.keys(gate).forEach(function (k) { if (gate[k].len > 2) gate[k].kind = 'gate'; });

    // The way in: through the parking if a door already leads there, otherwise a main
    // door in an outer wall, on the road side where a hall or living room allows it.
    var throughParking = walls.some(function (w) { return w.doors.length && w.outer && w.rooms.some(function (r) { return rooms[r].cat === 'parking'; }); });
    if (opts && opts.ground && !throughParking) {
      var roadY = Math.max.apply(0, rooms.map(function (r) { return boundsOf(r.poly).y1; })), best = null;
      walls.forEach(function (w) {
        if (w.rooms.length !== 1 || w.kind !== 'wall' || w.len < 1.3) return;
        var r = rooms[w.rooms[0]], s = { passage: 3, living: 3, stair: 2, dining: 1 }[r.cat]; if (!s) return;
        if (/entr|foyer|lobby/i.test(r.label || '')) s += 2;
        if (Math.abs((w.p1[1] + w.p2[1]) / 2 - roadY) < TOL) s += 3;
        if (!best || s > best.s) best = { s: s, w: w, r: r };
      });
      if (best) {
        var w = best.w, dw = 1, t = 0.25 + dw / 2, bb = boundsOf(best.r.poly), x = w.p1[0] + w.ux * t, y = w.p1[1] + w.uy * t;
        var side = (-(bb.x0 + bb.x1 - 2 * x) * w.uy + (bb.y0 + bb.y1 - 2 * y) * w.ux) >= 0 ? 1 : -1;
        w.doors.push({ x: x, y: y, t: t, w: dw, open: false, main: true, hingeEnd: false, side: side, rooms: w.rooms });
        var from = t + dw / 2 + 0.3, left = w.len - from - 0.2; // keep the window beside it if there is room
        w.windows = left > 0.7 ? [{ t: from + left / 2, w: Math.min(left, 1.6), sill: 0.9, head: 2.1 }] : [];
      }
    }
    return walls;
  }

  // ---- Furniture ----
  // Real sizes, set against a wall, clear of doors. rot turns the front (local +y)
  // to face into the room: 0 faces +y, 90 faces +x.
  function furnish(room, index, walls) {
    var b = boundsOf(room.poly), m = 0.11, X0 = b.x0 + m, X1 = b.x1 - m, Y0 = b.y0 + m, Y1 = b.y1 - m;
    var W = X1 - X0, D = Y1 - Y0, items = [], blocked = [], windows = [];
    if (W < 0.7 || D < 0.7) return items;
    walls.forEach(function (w) {
      if (w.rooms.indexOf(index) < 0) return;
      w.doors.forEach(function (d) {
        var reach = 0.85, hx = Math.abs(w.ux) * (d.w / 2 + 0.05) + Math.abs(w.uy) * reach, hy = Math.abs(w.uy) * (d.w / 2 + 0.05) + Math.abs(w.ux) * reach;
        blocked.push({ x0: d.x - hx, x1: d.x + hx, y0: d.y - hy, y1: d.y + hy });
      });
      w.windows.forEach(function (n) { windows.push([w.p1[0] + w.ux * n.t, w.p1[1] + w.uy * n.t]); });
    });
    var SIDES = [
      { rot: 0, len: W, dep: D, at: function (s, d) { return [X0 + s, Y0 + d]; } },
      { rot: 180, len: W, dep: D, at: function (s, d) { return [X0 + s, Y1 - d]; } },
      { rot: 90, len: D, dep: W, at: function (s, d) { return [X0 + d, Y0 + s]; } },
      { rot: -90, len: D, dep: W, at: function (s, d) { return [X1 - d, Y0 + s]; } }
    ];
    function rect(x, y, w, d, rot) { var q = Math.abs(rot) === 90, hw = (q ? d : w) / 2, hd = (q ? w : d) / 2; return { x0: x - hw, x1: x + hw, y0: y - hd, y1: y + hd }; }
    function hits(a, c, g) { g = g || 0; return a.x0 < c.x1 + g && a.x1 > c.x0 - g && a.y0 < c.y1 + g && a.y1 > c.y0 - g; }
    function free(r, gap) {
      if (r.x0 < X0 - 0.01 || r.x1 > X1 + 0.01 || r.y0 < Y0 - 0.01 || r.y1 > Y1 + 0.01) return false;
      if (blocked.some(function (k) { return hits(r, k); }) || items.some(function (it) { return !it.flat && hits(r, it.r, gap); })) return false;
      var e = 0.03;
      return [[r.x0 + e, r.y0 + e], [r.x1 - e, r.y0 + e], [r.x0 + e, r.y1 - e], [r.x1 - e, r.y1 - e]].every(function (p) { return inside(room.poly, p[0], p[1]); });
    }
    function add(type, x, y, w, d, rot, extra) { var it = Object.assign({ type: type, x: x, y: y, w: w, d: d, rot: rot, r: rect(x, y, w, d, rot) }, extra || {}); items.push(it); return it; }
    // Best free spot against a wall. sizes are tried largest first.
    function wall(type, sizes, o) {
      o = o || {};
      for (var k = 0; k < sizes.length; k++) {
        var w = sizes[k][0], d = sizes[k][1], best = null;
        SIDES.forEach(function (s) {
          if (w > s.len + 0.01 || d > s.dep + 0.01) return;
          [0.5, 0, 1, 0.25, 0.75].forEach(function (f, fi) {
            var c = s.at(w / 2 + (s.len - w) * f, d / 2), r = rect(c[0], c[1], w, d, s.rot);
            if (!free(r, o.gap)) return;
            var score = s.dep * (o.deep || 0) + (o.corner ? (f === 0 || f === 1 ? 1 : 0) : (f === 0.5 ? 1 : 0)) - fi * 0.01;
            if (o.tall && windows.some(function (n) { return hits(r, { x0: n[0], x1: n[0], y0: n[1], y1: n[1] }, 0.35); })) score -= 4;
            if (!best || score > best.score) best = { score: score, x: c[0], y: c[1], rot: s.rot };
          });
        });
        if (best) return add(type, best.x, best.y, w, d, best.rot);
      }
      return null;
    }
    // A spot in front of or beside something already placed, in its own frame.
    function near(it, type, dx, dy, w, d, turn, extra) {
      var a = -it.rot * Math.PI / 180, x = it.x + dx * Math.cos(a) - dy * Math.sin(a), y = it.y + dx * Math.sin(a) + dy * Math.cos(a);
      var rot = ((it.rot + (turn || 0) + 540) % 360) - 180, r = rect(x, y, w, d, rot);
      if (extra && extra.flat) { if (r.x0 < X0 || r.x1 > X1 || r.y0 < Y0 || r.y1 > Y1) return null; }
      else if (!free(r)) return null;
      return add(type, x, y, w, d, rot, extra);
    }
    function runs(d, min, max) { var out = []; for (var w = Math.min(max, Math.max(W, D)); w >= min; w -= 0.15) out.push([Math.round(w * 100) / 100, d]); return out; }

    var cat = room.cat, label = String(room.label || '').toLowerCase(), it;
    if (cat === 'bed') {
      it = wall('bed', [[1.8, 2.05], [1.5, 2], [1.2, 1.95], [0.95, 1.9]], { deep: 0.5 });
      if (it) { near(it, 'nightstand', -(it.w / 2 + 0.27), -(it.d / 2 - 0.2), 0.42, 0.4); near(it, 'nightstand', it.w / 2 + 0.27, -(it.d / 2 - 0.2), 0.42, 0.4); near(it, 'rug', 0, it.d * 0.32, it.w + 0.9, 1.3, 0, { flat: true }); }
      wall('wardrobe', [[2.1, 0.58], [1.6, 0.58], [1.2, 0.58], [0.9, 0.5]], { tall: true, corner: true, gap: 0.45 });
      if (W * D > 15) wall('desk', [[1.2, 0.55]], { gap: 0.6 });
    } else if (cat === 'living') {
      if (/stair/.test(label)) wall('flight', [[3, 0.95], [2.6, 0.95], [2.2, 0.85]], { corner: true, tall: true });
      it = wall('sofa', [[2.1, 0.88], [1.7, 0.85], [1.4, 0.8]], { deep: 1 });
      if (it) {
        near(it, 'rug', 0, it.d / 2 + 0.55, it.w + 0.2, 1.5, 0, { flat: true });
        near(it, 'coffee', 0, it.d / 2 + 0.62, Math.min(1, it.w * 0.5), 0.5);
        var deep = Math.abs(it.rot) === 90 ? W : D, dy = deep - it.d / 2 - 0.2;
        if (!near(it, 'tv', 0, dy, 1.5, 0.38, 180)) near(it, 'tv', 0, dy, 1.1, 0.38, 180);
      }
      if (W * D > 11) wall('armchair', [[0.8, 0.8]], { corner: true, gap: 0.35 });
      wall('plant', [[0.42, 0.42]], { corner: true, gap: 0.05 });
    } else if (cat === 'dining') {
      var q = D > W ? 90 : 0; add('dining', (X0 + X1) / 2, (Y0 + Y1) / 2, Math.min(1.6, Math.max(W, D) - 1.2), 0.85, q);
    } else if (cat === 'kitchen') {
      wall('counter', runs(0.6, 1.2, 3.6), {});
      wall('fridge', [[0.65, 0.65]], { corner: true, tall: true });
      if (W * D > 9) wall('worktop', runs(0.6, 0.9, 2.4), {});
    } else if (cat === 'bath' && /wash|utility|laundry/.test(label) && !/room/.test(label)) {
      wall('washer', [[0.6, 0.6]], { corner: true }); wall('basin', [[0.6, 0.45], [0.45, 0.4]], { corner: true, gap: 0.05 });
    } else if (cat === 'bath') {
      wall('shower', [[1.1, 0.9], [0.85, 0.8]], { corner: true });
      wall('wc', [[0.38, 0.64]], { gap: 0.12 }); wall('basin', [[0.7, 0.45], [0.48, 0.4]], { gap: 0.08 });
    } else if (cat === 'parking') {
      var turn = W >= D, l = Math.min(4.1, (turn ? W : D) - 0.3), cw = Math.min(1.72, (turn ? D : W) - 0.3);
      if (l > 2.6 && cw > 1.2) add('car', (X0 + X1) / 2, (Y0 + Y1) / 2 + (turn ? Math.max(0, (D - cw) / 2 - 0.35) : 0), cw, l, turn ? 90 : 0);
    } else if (cat === 'balcony') {
      it = wall('chair', [[0.62, 0.66]], {}); if (it) { near(it, 'side', 0.62, 0, 0.4, 0.4); near(it, 'chair', 1.24, 0, 0.62, 0.66); }
      wall('plant', [[0.42, 0.42]], { corner: true, gap: 0.1 }); wall('plant', [[0.36, 0.36]], { corner: true, gap: 0.1 });
    } else if (cat === 'stair') {
      it = wall('dogleg', [[2, 3], [2, 2.6], [1.8, 2.3]], { tall: true }) || wall('flight', [[3, 0.95], [2.4, 0.85], [1.8, 0.8]], { corner: true });
    } else if (cat === 'puja') {
      wall('mandir', [[1.1, 0.5], [0.8, 0.45]], { deep: 0.3 });
    } else if (cat === 'store') {
      wall('wardrobe', runs(0.55, 0.8, 2.4), { tall: true });
    } else if (cat === 'passage' && W * D > 4) {
      wall('plant', [[0.4, 0.4]], { corner: true, gap: 0.1 });
    }
    return items;
  }

  // The roomiest point inside an outline, for its label.
  function centreOf(poly) {
    var b = boundsOf(poly), best = null, E = edgesOf(poly), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    for (var i = 1; i < 16; i++) for (var j = 1; j < 16; j++) {
      var x = b.x0 + (b.x1 - b.x0) * i / 16, y = b.y0 + (b.y1 - b.y0) * j / 16; if (!inside(poly, x, y)) continue;
      var near = Math.min.apply(0, E.map(function (e) { var t = Math.max(0, Math.min(e.len, (x - e.a[0]) * e.ux + (y - e.a[1]) * e.uy)); return Math.hypot(e.a[0] + e.ux * t - x, e.a[1] + e.uy * t - y); }));
      var s = near - Math.hypot(x - cx, y - cy) * 0.15; if (!best || s > best.s) best = { s: s, x: x, y: y };
    }
    return best ? [best.x, best.y] : [cx, cy];
  }

  function layout(rooms, opts) {
    var walls = layoutWalls(rooms, opts);
    return { walls: walls, items: rooms.map(function (r, i) { return furnish(r, i, walls); }) };
  }
  return { layout: layout, centreOf: centreOf };
});
