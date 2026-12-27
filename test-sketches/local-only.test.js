// Starts the real server from a temporary copy (no .env, so no live database or
// API keys) and checks that the local-only features cannot be reached publicly.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC_HOST = { host: 'example.onrender.com', 'x-forwarded-for': '203.0.113.9' };
let dir;
const servers = [];

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

async function start(extraEnv) {
  const port = await freePort();
  const env = { PATH: process.env.PATH, PORT: String(port), SESSION_SECRET: 'test-only', ...extraEnv };
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'inherit'] });
  servers.push(proc);
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => { if (String(d).includes('Storage:')) { assert.match(String(d), /local files/); resolve(); } });
    proc.on('exit', () => reject(new Error('server did not start')));
  });
  return (method, url, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { host: 'localhost:' + port, 'content-type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, cookie: (res.headers['set-cookie'] || [])[0], body: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

let hosted, local, n = 0;
const marker = () => path.join(dir, 'ran-' + (++n));
const touch = (file) => ({ command: process.execPath, args: ['-e', `require('fs').writeFileSync(${JSON.stringify(file)}, 'x')`] });
async function signUp(call, email) {
  const r = await call('POST', '/api/auth/register', { email, password: 'correct-horse' });
  assert.equal(r.status, 201);
  return { cookie: r.cookie.split(';')[0] };
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfi-local-only-'));
  for (const d of ['server', 'config', 'public', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
  hosted = await start({});
  local = await start({ LOCAL_FEATURES: 'on' });
});
after(() => {
  servers.forEach((p) => p.kill());
  fs.rmSync(dir, { recursive: true, force: true });
});

test('hosted: nobody can sign in with just an email address', async () => {
  await signUp(hosted, 'victim@example.com');
  for (const headers of [{}, PUBLIC_HOST]) {
    const r = await hosted('POST', '/api/auth/google', { demoEmail: 'victim@example.com' }, headers);
    assert.equal(r.status, 403);
    assert.equal(r.cookie, undefined);
  }
});

test('hosted: Google tokens are refused when no client ID is set', async () => {
  const r = await hosted('POST', '/api/auth/google', { credential: 'a.b.c' });
  assert.equal(r.status, 403);
});

test('hosted: a signed-in user cannot run a command', async () => {
  const session = await signUp(hosted, 'attacker@example.com');
  const file = marker();
  const r = await hosted('POST', '/api/mcp/servers', touch(file), session);
  assert.equal(r.status, 403);
  assert.equal((await hosted('POST', '/api/mcp/servers/x/call', { tool: 'y' }, session)).status, 403);
  assert.equal((await hosted('GET', '/api/mcp/servers', null, session)).status, 403);
  assert.equal(fs.existsSync(file), false);
});

test('hosted: the page is told to hide both features; password sign-in still works', async () => {
  const cfg = await hosted('GET', '/api/auth/config');
  assert.deepEqual(cfg.body, { googleClientId: null, googleDemo: false, mcpClient: false });
  await signUp(hosted, 'normal@example.com');
  assert.equal((await hosted('POST', '/api/auth/login', { email: 'normal@example.com', password: 'correct-horse' })).status, 200);
  assert.equal((await hosted('POST', '/api/auth/login', { email: 'normal@example.com', password: 'wrong-password' })).status, 401);
});

test('LOCAL_FEATURES set by mistake: outside requests are still refused', async () => {
  const session = await signUp(local, 'outsider@example.com');
  for (const headers of [PUBLIC_HOST, { host: 'example.onrender.com' }, { 'x-forwarded-for': '203.0.113.9' }]) {
    const file = marker();
    assert.equal((await local('POST', '/api/auth/google', { demoEmail: 'outsider@example.com' }, headers)).status, 403);
    assert.equal((await local('POST', '/api/mcp/servers', touch(file), { ...session, ...headers })).status, 403);
    assert.equal(fs.existsSync(file), false);
  }
});

test('local: demo sign-in and MCP servers still work', async () => {
  const r = await local('POST', '/api/auth/google', { demoEmail: 'me@example.com' });
  assert.equal(r.status, 200);
  const session = { cookie: r.cookie.split(';')[0] };
  const added = await local('POST', '/api/mcp/servers', { name: 'DFI', command: process.execPath, args: [path.join(dir, 'server/mcp.js')] }, session);
  assert.equal(added.status, 201);
  assert.ok(added.body.server.tools.some((t) => t.name === 'check_compliance'));
  assert.equal((await local('DELETE', '/api/mcp/servers/' + added.body.server.id, null, session)).status, 200);
});
