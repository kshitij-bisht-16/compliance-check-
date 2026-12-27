const { test } = require('node:test');
const assert = require('node:assert/strict');
const { layout } = require('../public/interior');
const R = (cat, x0, y0, x1, y1, label) => ({ cat, label: label || cat, poly: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
const house = () => [
  R('bed', 0, 0, 3.5, 3.66), R('bath', 3.5, 0, 5.79, 1.5, 'Wash Area'), R('kitchen', 3.5, 1.5, 5.79, 5.34),
  R('bath', 0, 3.66, 1.83, 5.34, 'Toilet'), R('passage', 1.83, 3.66, 3.5, 5.34), R('living', 0, 5.34, 3.5, 8.5, 'Stair / Hall'),
  R('passage', 3.5, 5.34, 5.79, 8.5), R('living', 0, 8.5, 4, 12.57), R('puja', 4, 8.5, 5.79, 10.6), R('passage', 4, 10.6, 5.79, 12.57), R('parking', 0, 12.57, 5.79, 15.24)
];
test('a shared wall is one wall, and wall length is conserved', () => {
  const { walls } = layout([R('bed', 0, 0, 4, 3), R('bath', 4, 0, 6, 3)]);
  assert.equal(walls.filter(w => w.rooms.length === 2).length, 1);
  assert.ok(Math.abs(walls.reduce((s, w) => s + w.len, 0) - (18 + 3)) < 0.01);
});
test('rooms drawn a wall thickness apart still share one wall', () => {
  const { walls } = layout([R('bed', 0, 0, 4, 3), R('bath', 4.2, 0, 6, 3)]);
  const shared = walls.filter(w => w.rooms.length === 2);
  assert.equal(shared.length, 1); assert.ok(Math.abs(shared[0].p1[0] - 4.1) < 0.01);
});
test('every room can be reached, with one door fewer than there are rooms', () => {
  const rooms = house(), { walls } = layout(rooms), seen = new Set([0]);
  const doors = walls.flatMap(w => w.doors);
  assert.equal(doors.length, rooms.length - 1);
  for (let n = 0; n < rooms.length; n++) doors.forEach(d => { if (d.rooms.some(r => seen.has(r))) d.rooms.forEach(r => seen.add(r)); });
  assert.equal(seen.size, rooms.length);
});
test('furniture stays in its room, off other furniture and clear of doors', () => {
  const rooms = house(), { walls, items } = layout(rooms);
  items.forEach((list, i) => {
    const xs = rooms[i].poly.map(p => p[0]), ys = rooms[i].poly.map(p => p[1]), solid = list.filter(t => !t.flat);
    list.forEach(t => assert.ok(t.r.x0 >= Math.min(...xs) && t.r.x1 <= Math.max(...xs) && t.r.y0 >= Math.min(...ys) && t.r.y1 <= Math.max(...ys), rooms[i].label + ' ' + t.type));
    solid.forEach((a, m) => solid.slice(m + 1).forEach(b => assert.ok(a.r.x0 >= b.r.x1 - .01 || a.r.x1 <= b.r.x0 + .01 || a.r.y0 >= b.r.y1 - .01 || a.r.y1 <= b.r.y0 + .01, `${a.type} overlaps ${b.type}`)));
    if (rooms[i].cat !== 'parking') walls.filter(w => w.rooms.includes(i)).flatMap(w => w.doors).forEach(d => solid.forEach(t => assert.ok(!(d.x > t.r.x0 && d.x < t.r.x1 && d.y > t.r.y0 - .3 && d.y < t.r.y1 + .3), `${t.type} blocks a door`)));
  });
  assert.ok(items[0].some(t => t.type === 'bed') && items[2].some(t => t.type === 'counter') && items[7].some(t => t.type === 'sofa'));
});
test('L-shaped, tiny and detached rooms are handled', () => {
  const rooms = [{ cat: 'living', label: 'Living', poly: [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]] }, R('bed', 3, 3, 6, 6), R('bath', 6, 0, 6.6, 0.6), R('store', 20, 20, 22, 22)];
  const { walls, items } = layout(rooms);
  assert.ok(walls.every(w => Number.isFinite(w.len) && w.len > 0 && Number.isFinite(w.ux)));
  assert.equal(walls.filter(w => w.rooms.length === 2 && w.rooms.includes(1)).length, 2);
  items[0].filter(t => !t.flat).forEach(t => assert.ok(!(t.r.x1 > 3.05 && t.r.y1 > 3.05), t.type + ' sits outside the L'));
});
test('the ground floor always has a way in', () => {
  const flat = [R('living', 0, 0, 5, 4), R('bed', 5, 0, 8, 4), R('bath', 8, 0, 10, 4)];
  const main = layout(flat, { ground: true }).walls.flatMap(w => w.doors.map(d => ({ w, d }))).filter(x => x.d.main);
  assert.equal(main.length, 1); assert.ok(Math.abs(main[0].w.p1[1] - 4) < .01, 'faces the road');
  main[0].w.windows.forEach(n => assert.ok(n.t - n.w / 2 > main[0].d.t + main[0].d.w / 2, 'window clears the door'));
  assert.equal(layout(flat).walls.flatMap(w => w.doors).filter(d => d.main).length, 0, 'upper floors have none');
  assert.equal(layout(house(), { ground: true }).walls.flatMap(w => w.doors).filter(d => d.main).length, 0, 'parking door is the entrance');
});
const doorsBetween = (walls, a, b) => walls.filter(w => w.rooms.includes(a) && w.rooms.includes(b)).flatMap(w => w.doors);
test('flats and shops stay separate, and each gets its own way in', () => {
  const rooms = [
    R('living', 0, 0, 4, 4, 'Flat 1 Living'), R('kitchen', 0, -3, 4, 0, 'Flat 1 Kitchen'),
    R('living', 4, 0, 8, 4, 'Flat 2 Living'), R('kitchen', 4, -3, 8, 0, 'Flat 2 Kitchen'),
    R('shop', 0, 4, 4, 8, 'Shop 1'), R('shop', 4, 4, 8, 8, 'Shop 2'), R('bath', 8, 4, 10, 8, 'Common Toilet'), R('yard', 0, -5, 8, -3, 'Backyard'), R('duct', 8, 0, 9, 1, 'Duct')
  ];
  const { walls } = layout(rooms, { ground: true });
  assert.equal(doorsBetween(walls, 0, 1).length, 1); assert.equal(doorsBetween(walls, 2, 3).length, 1);
  assert.equal(doorsBetween(walls, 0, 2).length + doorsBetween(walls, 1, 3).length, 0, 'flats are not joined');
  assert.equal(doorsBetween(walls, 1, 7).length + doorsBetween(walls, 3, 7).length, 1, 'the yard is not a way through');
  [4, 5].forEach(k => {
    const own = walls.filter(w => w.rooms.includes(k));
    assert.equal(own.flatMap(w => w.windows).length, 0); const d = own.flatMap(w => w.doors.map(d => ({ w, d })));
    assert.equal(d.length, 1); assert.ok(d[0].d.shutter && d[0].w.p1[1] === 8, 'the shop opens to the road');
  });
  [0, 2].forEach(k => assert.equal(walls.filter(w => w.rooms.length === 1 && w.rooms[0] === k).flatMap(w => w.doors).filter(d => d.main).length, 1));
  assert.equal(walls.filter(w => w.rooms.length === 1 && w.rooms[0] === 6).flatMap(w => w.doors).length, 1, 'the common toilet opens outside');
  assert.equal(walls.filter(w => w.rooms.includes(8)).flatMap(w => w.doors.concat(w.windows)).length, 0);
});
test('doors and windows read from the drawing are used as they are', () => {
  const rooms = [R('living', 0, 0, 5, 4), R('bed', 5, 0, 8, 4), { cat: 'bath', label: 'Toilet', poly: [[8, 0], [11, 4], [8, 4]] }];
  const openings = [{ kind: 'door', at: [5, 3], width_m: 0.9 }, { kind: 'window', at: [2, 0.1], width_m: 1.5 }, { kind: 'window', at: [9.5, 2], width_m: 0.6 }, { kind: 'opening', at: [8, 2], width_m: 1 }, { kind: 'door', at: [2.5, 2] }];
  const { walls, unplaced } = layout(rooms, { ground: true, openings });
  assert.deepEqual(unplaced, [openings[4]], 'the one in the middle of a room is reported');
  assert.equal(walls.flatMap(w => w.doors).length, 2); assert.equal(walls.flatMap(w => w.windows).length, 2);
  const d = doorsBetween(walls, 0, 1)[0]; assert.ok(Math.abs(d.y - 3) < 1e-9 && d.w === 0.9 && !d.open);
  assert.ok(doorsBetween(walls, 1, 2)[0].open);
  assert.equal(walls.find(w => Math.abs(w.ux * w.uy) > 0.1).windows.length, 1, 'on the slanting wall');
});
test('a staircase at an angle gets stairs that fit inside it', () => {
  const a = 40 * Math.PI / 180, turn = ([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
  const poly = [[0, 0], [5, 0], [5, 2.4], [0, 2.4]].map(turn), { items } = layout([{ cat: 'stair', label: 'Staircase', poly }]);
  assert.equal(items[0].length, 1); const it = items[0][0], q = it.rot * Math.PI / 180;
  [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([i, j]) => {
    const u = i * it.w / 2, v = j * it.d / 2, x = it.x + u * Math.cos(q) + v * Math.sin(q), y = it.y - u * Math.sin(q) + v * Math.cos(q);
    const lx = x * Math.cos(a) + y * Math.sin(a), ly = -x * Math.sin(a) + y * Math.cos(a);
    assert.ok(lx > 0 && lx < 5 && ly > 0 && ly < 2.4, 'corner ' + lx.toFixed(2) + ', ' + ly.toFixed(2));
  });
});
