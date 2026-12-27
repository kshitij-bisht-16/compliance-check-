// Runs the local MCP server the way Claude does, over stdin and stdout, with its
// own data folder, and checks what it saves, answers and serves.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const planning = require('../public/planning');
const { overlap, areaOf } = require('../server/floorPlan');
const hosted = require('../server/mcpTools');

const ROOT = path.join(__dirname, '..');
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
let dir, port, claude;
const started = [];

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)); });
});

function connect(extraEnv) {
  const env = { PATH: process.env.PATH, HOME: dir, DFI_DATA_DIR: dir, DFI_PORT: String(port), ...extraEnv };
  const proc = spawn(process.execPath, ['bin/dfi-compliance.js'], { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'ignore'] });
  started.push(proc);
  const waiting = new Map();
  let buf = '', id = 0;
  proc.stdout.on('data', (c) => {
    buf += c;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl)); // anything but JSON on stdout would break Claude
      buf = buf.slice(nl + 1);
      waiting.get(msg.id)(msg.result);
    }
  });
  const rpc = (method, params) => new Promise((resolve) => { waiting.set(++id, resolve); proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return {
    proc, rpc,
    async call(name, args) {
      const r = await rpc('tools/call', { name, arguments: args });
      const text = r.content[0].text;
      return r.isError ? { error: text } : JSON.parse(text);
    },
    close: () => new Promise((resolve) => { proc.on('exit', resolve); proc.stdin.end(); })
  };
}

function request(method, url, { headers = {}, body } = {}) {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: u.port, path: u.pathname + u.search, method, headers: { host: u.host, 'content-type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, text, json: () => JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

const house = {
  name: 'Test house', building_type: 'House', dimensioned: true,
  plot: { width_m: 10, depth_m: 15, road_width_m: 9 }, setbacks_m: { front: 3, rear: 1.5, side: 1.5 },
  floors: 1, height_m: 3.2, units: 1, parking_ecs: 1, footprint_sqm: 60,
  rooms: [{ label: 'Living', polygon_m: box(1.5, 6, 8.5, 12) }, { label: 'Kitchen', polygon_m: box(1.5, 1.5, 4, 6) }]
};
const find = (r, name) => r.checks.find((c) => c.check === name);

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfi-local-mcp-'));
  port = await freePort();
  // A database left in the environment must not be used by the local version.
  claude = connect({ SUPABASE_URL: 'http://127.0.0.1:9', SUPABASE_KEY: 'x' });
});
after(() => { started.forEach((p) => p.kill()); fs.rmSync(dir, { recursive: true, force: true }); });

test('Claude is offered the floor plan tool and told when to use it', async () => {
  const init = await claude.rpc('initialize', { protocolVersion: '2024-11-05' });
  assert.match(init.instructions, /check_floor_plan/);
  const { tools } = await claude.rpc('tools/list');
  assert.deepEqual(tools.map((t) => t.name), ['check_floor_plan', 'open_project', 'check_compliance', 'get_bylaw_config', 'parse_extraction', 'list_projects', 'get_project']);
});

test('the hosted endpoint does not offer the local tools', async () => {
  const r = await hosted.dispatch({ id: 1, method: 'tools/list' });
  assert.equal(r.result.tools.some((t) => /check_floor_plan|open_project/.test(t.name)), false);
  assert.equal((await hosted.dispatch({ id: 2, method: 'tools/call', params: { name: 'check_floor_plan', arguments: house } })).result.isError, true);
});

test('a plan is checked, saved as a file and opens in the viewer', async () => {
  const r = await claude.call('check_floor_plan', house);
  assert.equal(find(r, 'Front setback').result, 'pass');
  assert.equal(find(r, 'Ground coverage %').value, 40); // 60 of 150 m², the footprint that was read
  assert.deepEqual(r.recheck, []);
  assert.ok(fs.existsSync(path.join(dir, 'projects', r.project_id + '.json')));

  const page = await request('GET', r.view);
  assert.equal(page.status, 200);
  assert.match(page.text, /<html data-mode="local"/);
  const base = new URL(r.view).origin;
  const saved = (await request('GET', base + '/api/projects/' + r.project_id)).json();
  assert.equal(saved.name, 'Test house');
  // What the page would send for these inputs gives the same answer Claude got.
  const again = (await request('POST', base + '/api/comply', { body: planning.toCompliance(saved.inputs, saved.extraction.rooms) })).json();
  assert.deepEqual(again.checks.map((c) => c.proposed), r.checks.map((c) => c.value));
  assert.equal((await request('GET', base + '/three/build/three.module.js')).status, 200);
});

test('an update changes only what was sent and keeps edits made in the viewer', async () => {
  const r = await claude.call('check_floor_plan', { ...house, name: 'Update me' });
  const url = new URL(r.view).origin + '/api/projects/' + r.project_id;
  const saved = (await request('GET', url)).json();
  await request('PUT', url, { body: { inputs: { ...saved.inputs, front: '4', parking: '2' } } });

  const u = await claude.call('check_floor_plan', { project_id: r.project_id, plot: { road_width_m: 24 } });
  assert.equal(u.project_id, r.project_id);
  assert.equal(find(u, 'Front setback').limit, 4.5); // wider road, larger setback
  assert.equal(find(u, 'Front setback').value, 4);
  assert.equal(find(u, 'Parking (ECS)').value, 2);
  assert.equal(find(u, 'Ground coverage %').value, 44.33); // 7 × 9.5 m now that the setback has moved
});

test('missing values are reported, not invented', async () => {
  const r = await claude.call('check_floor_plan', { name: 'Unit plan', dimensioned: true, footprint_sqm: 108, units: 1, rooms: [{ label: 'Bedroom', area_sqm: 11 }] });
  for (const c of ['FSI / FAR', 'Ground coverage %', 'Front setback', 'Height']) assert.equal(find(r, c).result, 'needs data', c);
  assert.ok(r.recheck.some((w) => /road width/.test(w)));
});

test('likely misreadings are pointed out', async () => {
  const r = await claude.call('check_floor_plan', {
    ...house, name: 'Misread', dimensioned: false,
    rooms: [{ label: 'Living', area_sqm: 20, polygon_m: box(0, 0, 7, 6) }, { label: 'Kitchen', polygon_m: box(5, 2, 12, 6) }]
  });
  const text = r.recheck.join('\n');
  assert.match(text, /no dimensions/);
  assert.match(text, /Living: the outline is 42 m² but the area given is 20 m²/);
  assert.match(text, /Living and Kitchen overlap by about 8 m²/);
  assert.match(text, /Kitchen extends outside the 10 × 15 m plot/);
});

test('drawn openings are saved, and one that is off the walls is pointed out', async () => {
  const r = await claude.call('check_floor_plan', { ...house, name: 'Openings', openings: [{ kind: 'door', at: [2.5, 6], width_m: 0.9 }, { kind: 'window', at: [5, 9] }] });
  assert.deepEqual(r.recheck, ['The window at [5, 9] is not on any wall.']);
  const u = await claude.call('check_floor_plan', { project_id: r.project_id, units: 2 });
  assert.equal(u.recheck.length, 1); // kept on an update that does not mention them
  assert.match((await claude.call('check_floor_plan', { ...house, openings: [{ kind: 'hatch', at: [1] }] })).error, /openings\[0\]\.kind/);
});

test('FSI is flagged when the number of floors is unknown', async () => {
  const { floors, height_m, ...rest } = house;
  assert.ok((await claude.call('check_floor_plan', { ...rest, name: 'No floors' })).recheck.some((w) => /FSI counts one floor only/.test(w)));
});

test('bad input is refused with a reason and nothing is saved', async () => {
  const count = () => fs.readdirSync(path.join(dir, 'projects')).length;
  const n = count();
  const bad = await claude.call('check_floor_plan', { name: 'Bad', plot: { width_m: '10' }, setbacks_m: { front: -1 }, rooms: [{ label: 'Hall', polygon_m: [[0, 0], [1, 1]] }] });
  assert.match(bad.error, /plot\.width_m/); assert.match(bad.error, /setbacks_m\.front/); assert.match(bad.error, /rooms\[0\] \(Hall\)\.polygon_m/);
  assert.match((await claude.call('check_floor_plan', { dimensioned: true })).error, /needs a name/);
  assert.match((await claude.call('check_floor_plan', { project_id: '../../etc/passwd' })).error, /Invalid project id/);
  assert.equal(count(), n);
});

test('a drawing is kept with the project, and other files are refused', async () => {
  const drawing = path.join(ROOT, 'test-sketches/images/dummy_2bhk_plan.png');
  const r = await claude.call('check_floor_plan', { ...house, name: 'With drawing', drawing_path: drawing });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'projects', r.project_id + '.json'), 'utf8'));
  assert.ok(saved.image.startsWith('data:image/png;base64,'));
  assert.equal((await claude.call('get_project', { id: r.project_id })).image, 'saved with the project');
  assert.match((await claude.call('check_floor_plan', { ...house, drawing_path: path.join(ROOT, 'package.json') })).error, /PNG, JPEG or WebP/);
});

test('other websites cannot reach the viewer', async () => {
  const { view } = await claude.call('check_floor_plan', { ...house, name: 'Private' });
  const url = new URL(view).origin + '/api/projects';
  assert.equal((await request('GET', url, { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await request('POST', url, { headers: { origin: 'https://evil.example' }, body: { name: 'x' } })).status, 403);
  assert.equal((await request('GET', url)).status, 200);
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
  if (lan) await assert.rejects(new Promise((resolve, reject) => http.get({ host: lan.address, port, path: '/', timeout: 1500 }, resolve).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')); })));
});

test('two copies share one viewer, and the second takes over when the first closes', async () => {
  const mine = await claude.call('check_floor_plan', { ...house, name: 'Shared' });
  const second = connect();
  assert.equal((await second.call('open_project', { id: mine.project_id })).view, mine.view);
  // Port taken by something else: use another one.
  const blocker = http.createServer((q, s) => s.end('hello')).listen(0, '127.0.0.1');
  await new Promise((resolve) => blocker.once('listening', resolve));
  const third = connect({ DFI_PORT: String(blocker.address().port) });
  const other = (await third.call('open_project', { id: mine.project_id })).view;
  assert.notEqual(new URL(other).port, String(blocker.address().port));
  assert.equal((await request('GET', other)).status, 200);
  blocker.close();
  await claude.close();
  const taken = (await second.call('open_project', { id: mine.project_id })).view;
  assert.equal(taken, mine.view);
  assert.equal((await request('GET', taken)).status, 200);
  await Promise.all([second.close(), third.close()]);
  claude = connect();
});

test('footprint: the one read stands until the plot or a setback changes', () => {
  const read = { plot: { width_m: 10, depth_m: 15 }, setbacks_m: { front: 3 }, total_footprint_sqm_estimate: 60 };
  const v = planning.fromExtraction(read);
  assert.equal(planning.derive(v, read).footprint, 60);
  assert.equal(planning.derive({ ...v, front: '4' }, read).footprint, 110);
  assert.equal(planning.derive({ plotw: '10', plotd: '15' }, null).footprint, 150);
  assert.equal(planning.derive({ plotw: 10 }, null), null);
  assert.equal(planning.derive({ plotw: 10, plotd: 15, side: 6 }, null).footprint, 0);
});

test('area and overlap of outlines', () => {
  const L = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
  assert.equal(areaOf(L), 12);
  assert.equal(overlap(L, box(2, 2, 4, 4)), 0); // in the notch
  assert.ok(Math.abs(overlap(box(0, 0, 4, 4), box(3, 3, 6, 6)) - 1) < 0.05);
  assert.equal(overlap(box(0, 0, 3, 3), box(3, 0, 6, 3)), 0); // sharing a wall
});
