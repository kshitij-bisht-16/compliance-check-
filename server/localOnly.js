// Two prototype features must never be reachable on a public deployment:
//   - demo Google sign-in: trusts whatever email it is given
//   - MCP client: starts any command it is given on the host
// They are off unless LOCAL_FEATURES=on, and even then answer only requests
// made on this computer. Do not set LOCAL_FEATURES on a hosted server.
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

function isLocalRequest(req) {
  const from = req.socket.remoteAddress || '';
  const loopback = from === '::1' || /^(::ffff:)?127\./.test(from);
  // A forwarded request came through a proxy or tunnel, so the real client is elsewhere.
  const proxied = !!(req.headers['x-forwarded-for'] || req.headers.forwarded);
  // Checking Host stops another website from reaching us through DNS rebinding.
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
  return loopback && !proxied && LOCAL_HOSTS.includes(host);
}

function localFeatures(req) {
  return process.env.LOCAL_FEATURES === 'on' && isLocalRequest(req);
}

function requireLocal(req, res, next) {
  if (localFeatures(req)) return next();
  res.status(403).json({ error: 'This feature is only available when the app runs on your own computer.' });
}

module.exports = { localFeatures, requireLocal };
