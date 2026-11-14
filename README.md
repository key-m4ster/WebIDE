# WebIDE: WebSocket-based code editor

WebIDE is a code editor built with ChatGPT. It consists of a frontend, which contains the .html file, the CSS, and app.js, and the backend, which has all the server-side logic.

## Getting Started
First-time users, clone the repository:

```bash
git clone https://github.com/key-m4ster/WebIDE
```

After that, navigate into the `backend` and run

```bash
npm install
npm start
```

This will generate a token in `backend/.access-token`. **DO NOT SHARE THIS TOKEN**, it lets anyone who has it modify your files.

If you want, you can also [install `cloudflared` and open it to the public](https://developers.cloudflare.com/tunnel/downloads/). To use `cloudflared`, run:

```bash
cloudflared tunnel --url http://localhost:3000
```

More information in the backend README.