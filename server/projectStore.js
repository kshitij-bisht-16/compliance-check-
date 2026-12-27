// Project store — dual-mode. Uses Supabase Postgres when configured, else local
// JSON files in projects/. All functions are async (files are wrapped so both
// backends share one interface). A project is stored whole in a `data` jsonb
// column; id/owner_id/updated_at are duplicated as columns for filtering.
const fs = require('fs');
const path = require('path');
const sb = require('./supabase');

let DIR = path.join(__dirname, '..', 'projects');
let localOnly = false;
const TABLE = 'projects';

// The local version keeps projects in the user's own folder and never uses a
// database, whatever happens to be set in the environment.
function useLocalFiles(dir) { DIR = dir; localOnly = true; }
function dataDir() { return DIR; }

// With a personal key, projects live in the user's account on the hosted site.
let account = null; // { url, key }
function useAccount(url, key) { account = { url, key }; }
function accountUrl() { return account && account.url; }
async function remote(method, route, body) {
  let res, text;
  try {
    res = await fetch(account.url + '/api/projects' + route, {
      method, redirect: 'error', signal: AbortSignal.timeout(100000), // a sleeping site takes about a minute to wake
      headers: { authorization: 'Bearer ' + account.key, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    text = await res.text();
  } catch (e) { throw new Error('Could not reach ' + account.url + '. If the site was asleep, try again in a minute.'); }
  let data = null;
  try { data = JSON.parse(text); } catch (e) { /* an error page, handled below */ }
  if (res.status === 401) throw new Error('The DFI key was not accepted. Create a new one at ' + account.url + ' under Connect to Claude, then update DFI_KEY in the Claude config.');
  if (res.status === 404 && data) return null;
  if (!res.ok || !data) throw new Error((data && data.error) || account.url + ' did not answer properly (' + res.status + '). Try again in a minute.');
  return data;
}
const routeFor = (id) => { if (!/^proj_[a-z0-9]+$/i.test(id)) throw new Error('Invalid project id'); return '/' + id; };

function useDb() { return !localOnly && sb.configured(); }

function ensureDir() { if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true }); }
function idFor() { return 'proj_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function fileFor(id) {
  if (!/^proj_[a-z0-9]+$/i.test(id)) throw new Error('Invalid project id');
  return path.join(DIR, id + '.json');
}
function owns(p, ownerId) { return !ownerId || !p.ownerId || p.ownerId === ownerId; }

// Compact card view for the listing page (no heavy geometry).
function summarize(p) {
  return {
    id: p.id,
    name: p.name || 'Untitled project',
    typology: (p.extraction && p.extraction.typology_guess) || null,
    plot_area_sqm: (p.extraction && p.extraction.plot && p.extraction.plot.area_sqm) || (p.inputs && parseFloat(p.inputs.plot_area_sqm)) || null,
    floors: p.extraction && p.extraction.floor_count != null ? p.extraction.floor_count : (p.inputs && parseFloat(p.inputs.floors)) || null,
    rooms: p.extraction && Array.isArray(p.extraction.rooms) ? p.extraction.rooms.length : 0,
    compliance: p.compliance || null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt
  };
}

function readAllFiles() {
  ensureDir();
  return fs.readdirSync(DIR).filter((f) => f.endsWith('.json'))
    .map((f) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch (e) { return null; } })
    .filter(Boolean);
}

async function list(ownerId) {
  if (account) return (await remote('GET', '')).projects;
  if (useDb()) {
    // visible = owned OR legacy (owner_id null)
    const filter = ownerId ? 'or=(owner_id.' + sb.eq(ownerId) + ',owner_id.is.null)&' : '';
    const rows = await sb.select(TABLE, filter + 'select=data&order=updated_at.desc');
    return (rows || []).map((r) => summarize(r.data));
  }
  return readAllFiles().filter((p) => owns(p, ownerId)).map(summarize)
    .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
}

async function get(id, ownerId) {
  if (account) return remote('GET', routeFor(id));
  if (useDb()) {
    const rows = await sb.select(TABLE, 'id=' + sb.eq(id) + '&select=data');
    if (!rows || !rows.length) return null;
    const p = rows[0].data;
    return owns(p, ownerId) ? p : null;
  }
  ensureDir();
  const fp = fileFor(id);
  if (!fs.existsSync(fp)) return null;
  const p = JSON.parse(fs.readFileSync(fp, 'utf8'));
  return owns(p, ownerId) ? p : null;
}

async function create(data, ownerId) {
  if (account) return remote('POST', '', data);
  const now = new Date().toISOString();
  const project = Object.assign({}, data, { id: idFor(), ownerId: ownerId || null, createdAt: now, updatedAt: now });
  if (useDb()) {
    await sb.insert(TABLE, { id: project.id, owner_id: project.ownerId, data: project, updated_at: now });
  } else {
    ensureDir();
    fs.writeFileSync(fileFor(project.id), JSON.stringify(project, null, 2));
  }
  return project;
}

async function update(id, data, ownerId) {
  if (account) return remote('PUT', routeFor(id), data);
  const existing = await get(id, ownerId);
  if (!existing) return null;
  const project = Object.assign({}, existing, data, {
    id: existing.id,
    ownerId: existing.ownerId || ownerId || null,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString()
  });
  if (useDb()) {
    await sb.update(TABLE, 'id=' + sb.eq(id), { data: project, owner_id: project.ownerId, updated_at: project.updatedAt });
  } else {
    fs.writeFileSync(fileFor(id), JSON.stringify(project, null, 2));
  }
  return project;
}

async function remove(id, ownerId) {
  if (account) return !!(await remote('DELETE', routeFor(id)));
  const existing = await get(id, ownerId);
  if (!existing) return false;
  if (useDb()) await sb.remove(TABLE, 'id=' + sb.eq(id));
  else fs.unlinkSync(fileFor(id));
  return true;
}

module.exports = { useLocalFiles, dataDir, useAccount, accountUrl, list, get, create, update, remove, summarize };
