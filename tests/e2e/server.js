// Static harness server for the blackbox browser scenarios.
// Run from anywhere: node tests/e2e/server.js
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const HERE = __dirname;
const EXT = path.resolve(HERE, '../..'); // project root == extension root
const PORT = 8792;

http.createServer((req, res) => {
  if (req.url.startsWith('/api/chat')) {
    let b = '';
    req.on('data', c => (b += c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
    return;
  }
  // Serve the real extension modules under /ext/ so scenarios exercise
  // production code, not a simplified copy.
  if (req.url.startsWith('/ext/')) {
    const rel = req.url.slice('/ext/'.length).split('?')[0];
    const f = path.join(EXT, rel);
    if (!f.startsWith(EXT)) { res.writeHead(403); res.end(); return; }
    fs.readFile(f, (e, d) => {
      if (e) { res.writeHead(404); res.end('missing ' + rel); }
      else {
        res.writeHead(200, { 'Content-Type': rel.endsWith('.js') ? 'text/javascript' : 'text/plain' });
        res.end(d);
      }
    });
    return;
  }
  const name = path.basename(req.url.split('?')[0]) || 'harness.html';
  const f = path.join(HERE, name);
  fs.readFile(f, (e, d) => {
    if (e) { res.writeHead(404); res.end(); }
    else { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(d); }
  });
}).listen(PORT, () => console.log('e2e harness server on ' + PORT));
