'use strict';

const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const AUTH_TIMEOUT_MS = 8000;

function safeEqual(supplied, expected) {
  if (typeof supplied !== 'string') return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function attachWebSocketServer(server, { accessToken, fileManager }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

  server.on('upgrade', (request, socket, head) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname !== '/' && pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws) => {
    let authenticated = false;

    const authTimer = setTimeout(() => {
      if (!authenticated) {
        sendError(ws, 'Authentication timed out.');
        ws.close(1008, 'Authentication required');
      }
    }, AUTH_TIMEOUT_MS);

    ws.on('message', async (raw) => {
      let message;
      try {
        message = JSON.parse(raw.toString('utf8'));
      } catch {
        return sendError(ws, 'Message must be valid JSON.');
      }

      if (message.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
        return;
      }

      if (!authenticated) {
        if (message.type !== 'authenticate' || !safeEqual(message.token, accessToken)) {
          sendError(ws, 'Authentication failed.');
          ws.close(1008, 'Authentication failed');
          return;
        }
        authenticated = true;
        clearTimeout(authTimer);
        send(ws, { type: 'authenticated' });
        return;
      }

      try {
        await handleCommand(ws, message, fileManager);
      } catch (error) {
        sendError(ws, error.publicMessage || error.message || 'Operation failed.');
      }
    });

    ws.on('close', () => clearTimeout(authTimer));
    ws.on('error', () => clearTimeout(authTimer));
  });

  return wss;
}

function send(ws, message) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
}

function sendError(ws, message) {
  send(ws, { type: 'error', message });
}

async function handleCommand(ws, message, files) {
  switch (message.type) {
    case 'listFiles': {
      const entries = await files.listFiles(message.path || '.');
      send(ws, { type: 'fileList', files: entries });
      break;
    }

    case 'readFile': {
      const content = await files.readText(message.path);
      send(ws, { type: 'fileContent', path: message.path, content });
      break;
    }

    case 'writeFile': {
      await files.writeText(message.path, message.content);
      send(ws, { type: 'fileSaved', path: message.path });
      break;
    }

    case 'createFile': {
      await files.createFile(message.path);
      send(ws, { type: 'fileList', files: await files.listFiles('.') });
      break;
    }

    case 'createFolder': {
      await files.createFolder(message.path);
      send(ws, { type: 'fileList', files: await files.listFiles('.') });
      break;
    }

    case 'delete': {
      await files.deleteEntry(message.path);
      send(ws, { type: 'fileList', files: await files.listFiles('.') });
      break;
    }

    case 'rename': {
      await files.renameEntry(message.oldPath, message.newPath);

      send(ws, {
        type: 'renameResult',
        oldPath: message.oldPath,
        newPath: message.newPath
      });

      send(ws, { type: 'fileList', files: await files.listFiles('.') });
      break;
    }

    default:
      sendError(ws, `Unknown command: ${String(message.type || '(missing type)')}`);
  }
}

module.exports = { attachWebSocketServer };