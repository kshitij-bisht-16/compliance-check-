#!/usr/bin/env node
// Local MCP server (stdio transport). Claude starts it on the user's computer;
// projects are saved as files in the user's own folder, or in their account on
// the hosted site when DFI_KEY and DFI_URL are set.
// Tools live in localTools.js. JSON-RPC 2.0, newline-delimited.
// IMPORTANT: only JSON-RPC may go to stdout — logging must use stderr.
const os = require('os');
const path = require('path');
const projects = require('./projectStore');

function accountSite(value) {
  let url = null;
  try { url = new URL(value); } catch (e) { /* reported below */ }
  // The key must not travel unencrypted, except to a copy on this computer.
  const safe = url && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)));
  if (safe) return url.origin;
  process.stderr.write('DFI_KEY is set, so DFI_URL must be the https address of the site it came from.\n');
  process.exit(1);
}

if (process.env.DFI_KEY) projects.useAccount(accountSite(process.env.DFI_URL), process.env.DFI_KEY.trim());
else projects.useLocalFiles(path.join(process.env.DFI_DATA_DIR || path.join(os.homedir(), '.dfi-compliance'), 'projects'));

function run() {
  const { dispatch } = require('./mcpTools');
  const local = require('./localTools');
  const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
  const pending = new Set();
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { process.stderr.write('[mcp] bad JSON line\n'); continue; }
      const job = Promise.resolve()
        .then(() => dispatch(msg, local))
        .then((resp) => { if (resp) send(resp); })
        .catch((e) => process.stderr.write('[mcp] handler error: ' + e.message + '\n'))
        .finally(() => pending.delete(job));
      pending.add(job);
    }
  });
  // Claude has closed the connection: finish what was asked, then stop the viewer too.
  process.stdin.on('end', () => Promise.all(pending).then(() => process.stdout.write('', () => process.exit(0))));
  process.stderr.write('[mcp] dfi-compliance MCP server ready (stdio)\n');
}

if (require.main === module) run();
module.exports = { run };
