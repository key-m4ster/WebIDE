# Web IDE backend

A private Node.js backend for the standalone `file://` Web IDE frontend.

## Requirements

- Node.js 20 or newer
- npm
- (Optional) `cloudflared` for remote access

## Install

```bash
cd web-ide-backend
npm install
```

## Start

```bash
npm start
```

On first startup the server creates `backend/.access-token` and prints the token.
Paste that token into the frontend's **Access token** field.

The server listens on `127.0.0.1:3000` by default. The workspace is stored in
`backend/workspace/`.

Configuration environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `HOST` | `127.0.0.1` | Listening interface |
| `PORT` | `3000` | HTTP and WebSocket port |
| `WORKSPACE_DIR` | `./workspace` | Workspace directory |
| `ACCESS_TOKEN` | generated/persisted | Override the generated token |
| `MAX_UPLOAD_MB` | `25` | Maximum size per uploaded file |
| `MAX_UPLOAD_FILES` | `20` | Maximum files per upload request |
| `ALLOWED_ORIGINS` | `null` | Comma-separated extra browser origins |

Keep `HOST=127.0.0.1` when using Cloudflare Tunnel on the same computer.
Do not bind to `0.0.0.0` unless you deliberately want LAN exposure.

## Cloudflare Tunnel

Create a Cloudflare Tunnel route to the local HTTP service, for example:

```bash
cloudflared tunnel --url http://127.0.0.1:3000
```

For a named tunnel, configure its public hostname to forward to
`http://127.0.0.1:3000`.

In the frontend, select **Remote** and enter the WebSocket URL:

```text
wss://your-hostname.example
```

The frontend derives the matching HTTPS URL for uploads. The same access token
is required for WebSocket commands and HTTP uploads.

Cloudflare Tunnel provides transport, not application authentication. Keep the
backend token private. Cloudflare Access can be added as an additional layer.

## Frontend protocol implemented

WebSocket JSON messages:

- Client: `{"type":"authenticate","token":"..."}`
- Server: `{"type":"authenticated"}`
- Client: `{"type":"listFiles","path":"."}`
- Server: `{"type":"fileList","files":[{"path":"scripts/main.js","name":"main.js","type":"file"}]}`
- Client: `{"type":"readFile","path":"scripts/main.js"}`
- Server: `{"type":"fileContent","path":"scripts/main.js","content":"..."}`
- Client: `{"type":"writeFile","path":"scripts/main.js","content":"..."}`
- Server: `{"type":"fileSaved","path":"scripts/main.js"}`
- Client: `{"type":"createFile","path":"scripts/new.js"}`
- Client: `{"type":"createFolder","path":"images"}`
- Server: `{"type":"fileList","files":[...]}` after successful creation

HTTP upload:

```text
POST /api/upload
Authorization: Bearer <access-token>
Content-Type: multipart/form-data
Field name: files (one or more)
```

The upload endpoint saves files in the workspace root. Existing files are not
silently overwritten.

## Security notes

- WebSocket commands are unavailable until the first message authenticates.
- HTTP uploads require the bearer token.
- The workspace is the filesystem boundary; path traversal and symlinks that
  escape it are rejected.
- The server binds to loopback by default.
- The browser `file://` origin is serialized as `Origin: null`. The CORS
  handler explicitly allows that origin, but the origin is **not** used as
  authentication; the token is.
- The backend intentionally does not execute uploaded JavaScript.
