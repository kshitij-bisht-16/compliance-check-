#!/usr/bin/env node
// Entry point for the installed package.
//   dfi-compliance        started by Claude: MCP server over stdio
//   dfi-compliance view   opens the saved projects without Claude
const mcp = require('../server/mcp');
const arg = process.argv[2];

const HELP = `DFI Compliance checks floor plans against UDCPR-style bylaws, on your own computer.

Add it to Claude Code:
  claude mcp add --scope user dfi-compliance -- npx -y dfi-compliance

Or add this inside "mcpServers" in your Claude Desktop config, then restart Claude:
  "dfi-compliance": { "command": "npx", "args": ["-y", "dfi-compliance"] }

Then share a floor plan with Claude and ask it to check the plan.

Commands:
  view       Show your saved projects in the browser
  --version  Show the version

Projects are saved in ~/.dfi-compliance. Set DFI_DATA_DIR to use another folder,
or DFI_PORT to change the viewer's port (4820). To save to an account instead,
set DFI_KEY and DFI_URL, which the site gives you under Connect to Claude.
`;

if (arg === 'view' && process.env.DFI_KEY) {
  console.log('Your projects are at ' + require('../server/projectStore').accountUrl());
} else if (arg === 'view') {
  const local = require('../server/localApp');
  local.viewerUrl().then(
    (url) => console.log('Your projects are at ' + url + (local.isServing() ? '\nPress Ctrl+C to stop.' : ' (already running)')),
    (e) => { console.error('Could not start the viewer: ' + e.message); process.exit(1); }
  );
} else if (arg === '--version' || arg === '-v') {
  console.log(require('../package.json').version);
} else if (arg || process.stdin.isTTY) {
  const known = !arg || arg === '--help' || arg === '-h' || arg === 'help';
  (known ? process.stdout : process.stderr).write((known ? '' : 'Unknown command: ' + arg + '\n\n') + HELP);
  process.exitCode = known ? 0 : 1;
} else {
  mcp.run();
}
