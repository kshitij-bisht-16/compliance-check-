// How Claude should start the MCP server, for the "Connect to Claude" screen.
const path = require('path');

// Not on npm yet, so the package is installed from the public repository. npm 12
// refuses web addresses unless told otherwise; "root" allows this one package only.
// Once published, this becomes ['-y', 'dfi-compliance'].
const PACKAGE = ['-y', '--allow-remote=root', 'https://codeload.github.com/kshitij-bisht-16/compliance-check-/tar.gz/refs/heads/main'];

// `onThisComputer`: the page and Claude share this machine, so point at this copy.
// Everyone else installs the package.
module.exports = function connectCommand(onThisComputer) {
  const fromNpx = /[\\/]_npx[\\/]/.test(__dirname); // a temporary folder, so not worth pointing at
  if (onThisComputer && !fromNpx) return { command: process.execPath, args: [path.join(__dirname, '..', 'bin', 'dfi-compliance.js')] };
  return { command: 'npx', args: PACKAGE };
};
