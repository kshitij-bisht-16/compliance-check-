// A user creates a key on the hosted site and Claude's local server uses it. Runs a
// temporary copy of the site (no .env, so no live database or API keys).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const plan = { name: 'From Claude', dimensioned: true, footprint_sqm: 60, floors: 1, rooms: [{ label: 'Living', polygon_m: [[0, 0], [5, 0], [5, 4], [0, 4]] }] };
let dir, site, procs = [];

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function http(method, url, { cookie, key, body } = {}) {
  const res = await fetch(site + url, { method, headers: { 'content-type': 'application/json', ...(cookie && { cookie }), ...(key && { authorization: 'Bearer ' + key }) }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json(), cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
}
const signUp = async (email) => (await http('POST', '/api/auth/register', { body: { email, password: 'correct-horse' } })).cookie;

// Calls one tool the way Claude does, starting from the config the user pasted.
function claude(config, name, args) {
  return new Promise((resolve) => {
    const p = spawn(config.command, config.args, { env: { PATH: process.env.PATH, HOME: dir, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { err += c; });
    p.on('exit', (code) => {
      if (!out) return resolve({ code, err });
      const r = JSON.parse(out).result, text = r.content[0].text;
      resolve(r.isError ? { error: text } : JSON.parse(text));
    });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n');
  });
}
const config = (key, url = site) => ({ command: process.execPath, args: [path.join(ROOT, 'bin/dfi-compliance.js')], env: { DFI_KEY: key, DFI_URL: url } });

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfi-connect-'));
  for (const d of ['server', 'config', 'public', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  const port = await freePort();
  site = 'http://localhost:' + port;
  const p = spawn(process.execPath, ['server/index.js'], { cwd: dir, env: { PATH: process.env.PATH, PORT: String(port), SESSION_SECRET: 'test-only', ANTHROPIC_API_KEY: 'fake' }, stdio: ['ignore', 'pipe', 'inherit'] });
  procs.push(p);
  await new Promise((resolve, reject) => { p.stdout.on('data', (d) => { if (String(d).includes('local files')) resolve(); }); p.on('exit', () => reject(new Error('site did not start'))); });
});
after(() => { procs.forEach((p) => p.kill()); fs.rmSync(dir, { recursive: true, force: true }); });

test('a key lets Claude save to the right account, and only that one', async () => {
  const anita = await signUp('anita@example.com'), ravi = await signUp('ravi@example.com');
  const made = await http('POST', '/api/keys', { cookie: anita });
  assert.equal(made.status, 201);

  const r = await claude(config(made.body.key), 'check_floor_plan', plan);
  assert.equal(r.view, site + '/?project=' + r.project_id);
  const u = await claude(config(made.body.key), 'check_floor_plan', { project_id: r.project_id, floors: 3 });
  assert.equal(u.project_id, r.project_id);

  const seen = (await http('GET', '/api/projects/' + r.project_id, { cookie: anita })).body;
  assert.equal(seen.name, 'From Claude'); assert.equal(seen.inputs.floors, 3);
  assert.equal((await http('GET', '/api/projects/' + r.project_id, { cookie: ravi })).status, 404);
  assert.deepEqual((await http('GET', '/api/projects', { cookie: ravi })).body.projects, []);
  const raviKey = (await http('POST', '/api/keys', { cookie: ravi })).body.key;
  assert.deepEqual((await claude(config(raviKey), 'list_projects', {})).projects, []);
  assert.match((await claude(config(raviKey), 'open_project', { id: r.project_id })).error, /not found/);
  assert.equal(fs.existsSync(path.join(dir, '.dfi-compliance')), false); // nothing left on the computer
});

test('the key is shown once and only its hash is stored', async () => {
  const cookie = await signUp('once@example.com');
  const { key, keys } = (await http('POST', '/api/keys', { cookie })).body;
  assert.deepEqual(Object.keys(keys[0]).sort(), ['createdAt', 'hint', 'id']);
  assert.equal(JSON.stringify((await http('GET', '/api/keys', { cookie })).body).includes(key), false);
  assert.equal(fs.readFileSync(path.join(dir, 'auth/users.json'), 'utf8').includes(key), false);
});

test('a removed, altered or made-up key is refused with a way forward', async () => {
  const cookie = await signUp('removed@example.com');
  const { key, keys } = (await http('POST', '/api/keys', { cookie })).body;
  assert.equal((await http('GET', '/api/projects', { key })).status, 200);
  const altered = key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A');
  for (const bad of [altered, 'dfi_x', key.replace(/_[^_]+?_/, '_nobody_')]) assert.equal((await http('GET', '/api/projects', { key: bad })).status, 401);
  assert.deepEqual((await http('DELETE', '/api/keys/' + keys[0].id, { cookie })).body.keys, []);
  assert.equal((await http('GET', '/api/projects', { key })).status, 401);
  assert.match((await claude(config(key), 'check_floor_plan', plan)).error, /not accepted.*Connect to Claude/s);
});

test('a key cannot make keys, run paid extractions or act as a sign-in', async () => {
  const cookie = await signUp('limits@example.com');
  const { key, keys } = (await http('POST', '/api/keys', { cookie })).body;
  assert.equal((await http('POST', '/api/keys', { key })).status, 401);
  assert.equal((await http('GET', '/api/keys', { key })).status, 401);
  assert.equal((await http('DELETE', '/api/keys/' + keys[0].id, { key })).status, 401);
  assert.equal((await http('POST', '/api/extract', { key })).status, 401);
  assert.equal((await http('GET', '/api/auth/me', { key })).status, 401);
  assert.equal((await http('POST', '/api/keys')).status, 401);
  for (let i = 1; i < 10; i++) assert.equal((await http('POST', '/api/keys', { cookie })).status, 201);
  assert.match((await http('POST', '/api/keys', { cookie })).body.error, /already have 10 keys/);
});

test('the key is never sent to an unencrypted site', async () => {
  for (const url of ['http://example.com', 'nonsense', '']) {
    const r = await claude(config('dfi_a_b', url), 'list_projects', {});
    assert.equal(r.code, 1); assert.match(r.err, /https address/);
  }
});

test('a site that is down gives a clear message', async () => {
  const r = await claude(config('dfi_a_b', 'http://localhost:' + await freePort()), 'check_floor_plan', plan);
  assert.match(r.error, /Could not reach .*try again in a minute/);
});

test('the site hands out an installable package, not a path on the server', async () => {
  const { command, args } = (await http('GET', '/api/connect')).body;
  assert.equal(command, 'npx');
  assert.match(args[args.length - 1], /^https:\/\/codeload\.github\.com\/.+\/main$/);
});
