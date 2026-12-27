// Routes shared by the hosted site (index.js) and the local viewer (localApp.js):
// bylaw checks, reading prompts and saved projects.
const { computeCompliance, loadBylawConfig } = require('./rulesEngine');
const { parseModelJson, EXTRACTION_PROMPT } = require('./extraction');
const projects = require('./projectStore');

// `requireUser` must set req.user; projects are scoped to that user.
module.exports = function mountCoreRoutes(app, requireUser) {
  app.post('/api/comply', (req, res) => {
    try {
      const bylawConfig = loadBylawConfig();
      const result = computeCompliance(req.body || {}, bylawConfig);
      res.json(result);
    } catch (err) {
      console.error('[comply]', err);
      res.status(500).json({ error: err.message });
    }
  });

  // Exposes the exact extraction prompt so the manual Claude.ai bridge in the UI
  // uses the same instructions the automated /api/extract route would.
  app.get('/api/extraction-prompt', (req, res) => {
    res.json({ prompt: EXTRACTION_PROMPT });
  });

  // Parses a raw model response (e.g. pasted back from claude.ai) into the same
  // structured shape the automated route returns — one place for the parse logic.
  app.post('/api/parse-extraction', (req, res) => {
    const raw = (req.body && req.body.raw) || '';
    const result = parseModelJson(raw);
    res.json({ data: result.data, raw, error: result.error });
  });

  app.get('/api/bylaw-config', (req, res) => {
    try {
      res.json(loadBylawConfig());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ---- Projects (CRUD, scoped to the user; Supabase or files) ----
  app.get('/api/projects', requireUser, async (req, res) => {
    try { res.json({ projects: await projects.list(req.user.id) }); }
    catch (err) { console.error('[projects.list]', err); res.status(500).json({ error: err.message }); }
  });

  app.get('/api/projects/:id', requireUser, async (req, res) => {
    try {
      const p = await projects.get(req.params.id, req.user.id);
      if (!p) return res.status(404).json({ error: 'Not found' });
      res.json(p);
    } catch (err) { res.status(400).json({ error: err.message }); }
  });

  app.post('/api/projects', requireUser, async (req, res) => {
    try { res.status(201).json(await projects.create(req.body || {}, req.user.id)); }
    catch (err) { console.error('[projects.create]', err); res.status(500).json({ error: err.message }); }
  });

  app.put('/api/projects/:id', requireUser, async (req, res) => {
    try {
      const p = await projects.update(req.params.id, req.body || {}, req.user.id);
      if (!p) return res.status(404).json({ error: 'Not found' });
      res.json(p);
    } catch (err) { res.status(400).json({ error: err.message }); }
  });

  app.delete('/api/projects/:id', requireUser, async (req, res) => {
    try {
      const ok = await projects.remove(req.params.id, req.user.id);
      if (!ok) return res.status(404).json({ error: 'Not found' });
      res.json({ ok: true });
    } catch (err) { res.status(400).json({ error: err.message }); }
  });
};
