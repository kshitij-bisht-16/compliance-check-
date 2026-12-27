// The viewer that runs on the user's own computer: the same page as the hosted
// site, without accounts, API keys or a database. Projects are local files.
const http = require('http');
const fs = require('fs');
const path = require('path');
const express = require('express');
const projects = require('./projectStore');
const mountCoreRoutes = require('./coreRoutes');
const connectCommand = require('./connect');

const PUBLIC = path.join(__dirname, '..', 'public');
const DEFAULT_PORT = 4820;
const APP_ID = 'dfi-compliance-local';
// Found by name, since an installed package keeps three in a parent folder.
const THREE_DIR = path.dirname(path.dirname(require.resolve('three')));

function createLocalApp() {
  const app = express();
  app.disable('x-powered-by');

  // Only pages served from here may use the API. The Host check stops DNS
  // rebinding; the Origin check stops other websites from writing to it.
  app.use((req, res, next) => {
    const host = String(req.headers.host || '').toLowerCase();
    const own = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
    const origin = req.headers.origin;
    if (!own || (origin && origin.toLowerCase() !== 'http://' + host)) return res.status(403).json({ error: 'Only available on this computer.' });
    next();
  });
  app.use(express.json({ limit: '20mb' })); // room for saved drawings (data URLs)

  app.get('/api/local', (req, res) => res.json({ app: APP_ID, dataDir: projects.dataDir() }));
  app.get('/api/auth/config', (req, res) => res.json({ googleClientId: null, googleDemo: false, mcpClient: false }));
  app.get('/api/auth/me', (req, res) => res.json({ user: { id: 'local', name: 'This computer' } }));
  app.get('/api/connect', (req, res) => res.json(connectCommand(true)));
  // No owner: every project in the folder belongs to whoever uses this computer.
  mountCoreRoutes(app, (req, res, next) => { req.user = { id: null }; next(); });
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not available in the local version.' }));

  app.get(['/', '/index.html'], (req, res) => {
    const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
    res.type('html').send(html.replace('<html ', '<html data-mode="local" '));
  });
  app.use(express.static(PUBLIC));
  app.use('/three', express.static(THREE_DIR));
  return app;
}

function listen(port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(createLocalApp());
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.removeListener('error', reject); resolve(server); });
  });
}

// Is the port already held by another copy of this viewer on the same folder?
function sameViewer(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/local', timeout: 1500 }, (res) => {
      let text = '';
      res.on('data', (c) => { if (text.length < 5000) text += c; });
      res.on('end', () => { try { const d = JSON.parse(text); resolve(d.app === APP_ID && d.dataDir === projects.dataDir()); } catch (e) { resolve(false); } });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

let running = null; // { url, server }

// Starts the viewer once per process and returns its address. Claude Desktop and
// Claude Code may each run a copy, so an existing one is reused when it matches.
async function viewerUrl() {
  if (running) return running.url;
  const port = parseInt(process.env.DFI_PORT, 10) || DEFAULT_PORT;
  try {
    const server = await listen(port);
    running = { server, url: 'http://localhost:' + port };
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    // Not remembered: the other copy can close, and then this one takes over.
    if (await sameViewer(port)) return 'http://localhost:' + port;
    const server = await listen(0);
    running = { server, url: 'http://localhost:' + server.address().port };
  }
  return running.url;
}

// True when this process is the one serving the viewer.
const isServing = () => !!running;

module.exports = { createLocalApp, viewerUrl, isServing };
