// How Claude should start the MCP server, for the "Connect to Claude" screen.
const path = require('path');
const { name } = require('../package.json');

// `onThisComputer`: the page and Claude share this machine, so point at this copy.
// Everyone else gets the published package.
module.exports = function connectCommand(onThisComputer) {
  const fromNpx = /[\\/]_npx[\\/]/.test(__dirname); // a temporary folder, so not worth pointing at
  if (onThisComputer && !fromNpx) return { command: process.execPath, args: [path.join(__dirname, '..', 'bin', 'dfi-compliance.js')] };
  return { command: 'npx', args: ['-y', name] };
};
