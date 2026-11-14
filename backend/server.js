'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');

const { createFileManager } = require('./fileManager');
const { attachWebSocketServer } = require('./websocket');

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const MAX_UPLOAD_MB = Math.max(1, Number.parseInt(process.env.MAX_UPLOAD_MB || '25', 10));
const MAX_UPLOAD_FILES = Math.max(1, Number.parseInt(process.env.MAX_UPLOAD_FILES || '20', 10));
const ROOT_DIR = path.resolve(__dirname, process.env.WORKSPACE_DIR || 'workspace');
const TOKEN_FILE = path.join(__dirname, '.access-token');

function loadAccessToken() {
  if (process.env.ACCESS_TOKEN && process.env.ACCESS_TOKEN.trim()) {
    return process.env.ACCESS_TOKEN.trim();
  }

  try {
    const existing = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    // Create a token on first startup.
  }

  const token = crypto.randomBytes(32).toString('base64url');
  fs.writeFileSync(TOKEN_FILE, `${token}\n`, { mode: 0o600, flag: 'wx' });
  try { fs.chmodSync(TOKEN_FILE, 0o600); } catch {}
  return token;
}

const accessToken = loadAccessToken();
const fileManager = createFileManager(ROOT_DIR);
const app = express();
const server = http.createServer(app);

const allowedOrigins = new Set([
  'null',
  ...String(process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
]);

// The standalone file:// frontend sends Origin: null. It is explicitly
// allowed for CORS, but it is never treated as proof of identity.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }

  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');

  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

function requireToken(req, res, next) {
  const header = req.headers.authorization || '';
  const supplied = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const a = Buffer.from(supplied);
  const b = Buffer.from(accessToken);
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b);

  if (!valid) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_MB * 1024 * 1024,
    files: MAX_UPLOAD_FILES,
    fields: 10,
  },
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'web-ide-backend' });
});

app.post('/api/upload', requireToken, (req, res, next) => {
  upload.array('files', MAX_UPLOAD_FILES)(req, res, async (error) => {
    if (error) {
      const status = error.code === 'LIMIT_FILE_SIZE' || error.code === 'LIMIT_FILE_COUNT' ? 413 : 400;
      return res.status(status).json({ error: error.message || 'Upload rejected' });
    }

    try {
      const files = await fileManager.saveUploads(req.files || []);
      res.status(201).json({ ok: true, files });
    } catch (saveError) {
      next(saveError);
    }
  });
});

app.get('/api/download', requireToken, async (req, res, next) => {
  try {
    if (typeof req.query.path !== 'string') {
      return res.status(400).json({ error: 'A file path is required' });
    }
    const result = await fileManager.getDownload(req.query.path);
    res.type('application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(result.name)}`);
    res.send(result.buffer);
  } catch (error) {
    next(error);
  }
});

app.use((error, _req, res, _next) => {
  console.error('[http]', error.message);
  if (res.headersSent) return;
  const status = error.statusCode || (error.code === 'ENOENT' ? 404 : error.code === 'EEXIST' ? 409 : 400);
  res.status(status).json({ error: error.publicMessage || 'Request failed' });
});

attachWebSocketServer(server, { accessToken, fileManager });

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('Web IDE backend is running.');
  console.log(`HTTP:      http://${HOST}:${PORT}`);
  console.log(`WebSocket: ws://${HOST}:${PORT}`);
  console.log(`Workspace: ${ROOT_DIR}`);
  console.log('');
  console.log('Access token (paste into the frontend):');
  console.log(accessToken);
  console.log('');
  console.log('Keep this token private. The token is also stored in .access-token.');
  console.log('For Cloudflare Tunnel, forward the public hostname to this HTTP service.');
});

function shutdown(signal) {
  console.log(`\n${signal}: shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
