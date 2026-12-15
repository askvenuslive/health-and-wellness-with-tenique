'use strict';

// Health and Wellness with Tenique
// Small dependency free server. Serves the wellness home, the cookbook,
// and the perfume guide, plus a JSON API so cookbook edits, notes,
// photos, comments, and recipe requests save on the server and
// survive reloads on any device.

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, '.data');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const SEED_FILE = path.join(ROOT, 'data', 'recipes.json');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function loadStore() {
  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      overrides: parsed.overrides || {},
      comments: parsed.comments || {},
      requests: Array.isArray(parsed.requests) ? parsed.requests : [],
    };
  } catch {
    return { overrides: {}, comments: {}, requests: [] };
  }
}

function saveStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = STORE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
  fs.renameSync(tmp, STORE_FILE);
}

function loadSeed() {
  return JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
}

function mergedRecipes() {
  const seed = loadSeed();
  const store = loadStore();
  const recipes = seed.recipes.map((r) => {
    const o = store.overrides[String(r.n)] || {};
    return Object.assign({}, r, o);
  });
  return { groups: seed.groups, recipes };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function sendFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function safeJoin(base, urlPath) {
  const decoded = decodeURIComponent(urlPath);
  const full = path.normalize(path.join(base, decoded));
  if (!full.startsWith(path.normalize(base))) return null;
  return full;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 12 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const text = await readBody(req);
  if (!text) return {};
  return JSON.parse(text);
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.slice(0, max);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    // API
    if (pathname === '/api/recipes' && req.method === 'GET') {
      return sendJson(res, 200, mergedRecipes());
    }
    if (pathname === '/api/comments' && req.method === 'GET') {
      const store = loadStore();
      return sendJson(res, 200, { comments: store.comments });
    }
    if (pathname === '/api/requests' && req.method === 'GET') {
      const store = loadStore();
      return sendJson(res, 200, { requests: store.requests });
    }

    const editMatch = pathname.match(/^\/api\/recipes\/(\d+)\/edit$/);
    if (editMatch && req.method === 'POST') {
      const n = editMatch[1];
      const body = await readJson(req);
      const store = loadStore();
      const current = store.overrides[n] || {};
      if (typeof body.title === 'string' && body.title.trim()) current.title = cleanText(body.title.trim(), 300);
      if (typeof body.method === 'string') current.method = cleanText(body.method, 60000);
      if (typeof body.note === 'string') current.note = cleanText(body.note, 20000);
      store.overrides[n] = current;
      saveStore(store);
      const merged = mergedRecipes().recipes.find((r) => String(r.n) === n);
      return sendJson(res, 200, { ok: true, recipe: merged });
    }

    const photoMatch = pathname.match(/^\/api\/recipes\/(\d+)\/photo$/);
    if (photoMatch && req.method === 'POST') {
      const n = photoMatch[1];
      const body = await readJson(req);
      const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
      const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/);
      if (!m) return sendJson(res, 400, { ok: false, error: 'Please choose an image file.' });
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 8 * 1024 * 1024) return sendJson(res, 400, { ok: false, error: 'That photo is too large.' });
      const filename = 'recipe-' + n + '-' + Date.now() + '.' + ext;
      fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);
      const store = loadStore();
      const current = store.overrides[n] || {};
      current.img = '/uploads/' + filename;
      store.overrides[n] = current;
      saveStore(store);
      return sendJson(res, 200, { ok: true, img: current.img });
    }

    const commentMatch = pathname.match(/^\/api\/recipes\/(\d+)\/comments$/);
    if (commentMatch && req.method === 'POST') {
      const n = commentMatch[1];
      const body = await readJson(req);
      const name = cleanText((body.name || '').trim(), 80) || 'A reader';
      const text = cleanText((body.text || '').trim(), 2000);
      if (!text) return sendJson(res, 400, { ok: false, error: 'Write a comment first.' });
      const store = loadStore();
      if (!Array.isArray(store.comments[n])) store.comments[n] = [];
      const comment = { name, text, at: new Date().toISOString() };
      store.comments[n].push(comment);
      saveStore(store);
      return sendJson(res, 200, { ok: true, comment });
    }

    if (pathname === '/api/requests' && req.method === 'POST') {
      const body = await readJson(req);
      const name = cleanText((body.name || '').trim(), 80) || 'A reader';
      const requestText = cleanText((body.request || '').trim(), 2000);
      if (!requestText) return sendJson(res, 400, { ok: false, error: 'Tell us what recipe you would love to see.' });
      const store = loadStore();
      const entry = { name, request: requestText, at: new Date().toISOString() };
      store.requests.push(entry);
      saveStore(store);
      return sendJson(res, 200, { ok: true, entry });
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, error: 'Not found' });
    }

    // Uploaded photos
    if (pathname.startsWith('/uploads/')) {
      const filePath = safeJoin(UPLOAD_DIR, pathname.slice('/uploads/'.length));
      if (!filePath) { res.writeHead(400); return res.end('Bad path'); }
      return sendFile(res, filePath);
    }

    // Static site
    if (req.method === 'GET' || req.method === 'HEAD') {
      let rel = pathname === '/' ? '/index.html' : pathname;
      const filePath = safeJoin(ROOT, rel);
      if (!filePath) { res.writeHead(400); return res.end('Bad path'); }
      return sendFile(res, filePath);
    }

    res.writeHead(405);
    res.end('Method not allowed');
  } catch (err) {
    sendJson(res, 500, { ok: false, error: String(err && err.message ? err.message : err) });
  }
});

server.listen(PORT, () => {
  console.log('Health and Wellness with Tenique listening on port ' + PORT);
  console.log('Data directory: ' + DATA_DIR);
});
