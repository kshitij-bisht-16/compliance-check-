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
