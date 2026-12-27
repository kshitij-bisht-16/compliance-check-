const { test } = require('node:test');
const assert = require('node:assert/strict');
const G = require('../public/blueprint-geometry');
const wall = () => ({ id: 'w', a: [0, 0], b: [300, 400], height: 3, thickness: .2, reviewed: true });
const model = () => ({ metresPerPixel: .01, walls: [wall()], openings: [] });

test('calibration and projection preserve diagonal wall lengths and opening placement', () => {
  assert.equal(G.distance(wall().a, wall().b) * .01, 5);
  const p = G.project([150, 200], wall().a, wall().b);
  assert.equal(p.t, .5);
  assert.deepEqual(p.point, [150, 200]);
});
test('door and raised window remove exactly their rectangular volumes', () => {
  const openings = [{ start: .1, end: .3, sill: 0, height: 2.1 }, { start: .5, end: .8, sill: .9, height: 1.2 }];
  const parts = G.segments(wall(), openings, .01);
  const area = parts.reduce((sum, p) => sum + (p.end - p.start) * (p.top - p.bottom), 0);
  assert.ok(Math.abs(area - (5 * 3 - 1 * 2.1 - 1.5 * 1.2)) < 1e-9);
  assert.ok(parts.some(p => p.start === 2.5 && p.end === 4 && p.bottom === 0 && p.top === .9));
});
test('unscaled, unknown and unreviewed geometry cannot generate', () => {
  const m = model(); m.metresPerPixel = null; m.walls[0].height = null; m.walls[0].reviewed = false;
  assert.equal(G.validate(m).length, 3);
});
test('overlapping openings, unknown sills and openings above walls are rejected', () => {
  const m = model();
  m.openings = [
    { id: 'd', wallId: 'w', start: .1, end: .4, sill: 0, height: 2, reviewed: true },
    { id: 'v', wallId: 'w', start: .3, end: .6, sill: 2, height: 2, reviewed: true }
  ];
  assert.ok(G.validate(m).some(x => x.includes('overlap')));
  assert.ok(G.validate(m).some(x => x.includes('sill')));
  m.openings = [{ id: 'v', wallId: 'w', start: .3, end: .6, sill: null, height: 1, reviewed: true }];
  assert.ok(G.validate(m).some(x => x.includes('sill')));
});
test('reviewed valid geometry passes and an opening with a missing host does not', () => {
  const m = model(); assert.deepEqual(G.validate(m), []);
  m.openings = [{ id: 'x', wallId: 'missing' }];
  assert.ok(G.validate(m).some(x => x.includes('missing host')));
});
