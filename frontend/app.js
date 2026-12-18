(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const state = {
    socket: null,
    connected: false,
    monaco: null,
    editor: null,
    activePath: null,
    files: new Map(),
    openFiles: [],
    selectedPath: null,
    selectedType: null,
    expanded: new Set(['']),
    pendingRequests: new Map(),
    requestId: 0,
  };

  const MONACO_VS = 'https://cdn.jsdelivr.net/npm/monaco-editor@0.57.0/min/vs';
  const LOADER_URL = 'https://cdn.jsdelivr.net/npm/@monaco-editor/loader@1.7.0/lib/umd/monaco-loader.min.js';

  function toast(message, type = '') {
    const node = document.createElement('div');
    node.className = `toast ${type}`;
    node.textContent = message;
    $('toastRegion').appendChild(node);
    setTimeout(() => node.remove(), 3800);
  }

  function setConnection(connected, error = false) {
    state.connected = connected;
    $('connectionDot').className = `connection-dot${connected ? ' connected' : error ? ' error' : ''}`;
    $('connectBtn').textContent = connected ? 'Disconnect' : 'Connect';
    $('connectBtn').classList.toggle('button-primary', !connected);
  }

  function getHttpBase() {
    const raw = $('serverUrl').value.trim();
    return raw.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:').replace(/\/$/, '');
  }

  function connect() {
    if (state.socket && state.socket.readyState <= WebSocket.OPEN) {
      state.socket.close(1000, 'Disconnected by user');
      return;
    }
    const url = $('serverUrl').value.trim();
    // if (!/^wss?:\/\//i.test(url)) return toast('Enter a valid ws:// or wss:// URL.', 'error');
    let socket;
    try { socket = new WebSocket(url); } catch (error) { return toast(error.message, 'error'); }
    state.socket = socket;
    $('connectBtn').disabled = true;
    socket.addEventListener('open', () => {
      $('connectBtn').disabled = false;
      setConnection(true);
      toast('Connected to backend.');
      send('authenticate', { token: $('accessToken').value.trim() });
      send('listFiles', { path: '.' });

      const heartbeat = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'ping' }));
        }
        console.log('Heartbeat');
      }, 30_000);

      socket.addEventListener('close', () => {
        clearInterval(heartbeat);
      });
    });
    socket.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return toast('Received an invalid server message.', 'error'); }
      handleMessage(message);
    });
    socket.addEventListener('error', () => toast('WebSocket connection error.', 'error'));
    socket.addEventListener('close', () => {
      $('connectBtn').disabled = false;
      setConnection(false);
      state.socket = null;
    });
  }

  function send(type, payload = {}) {
    if (!state.socket || state.socket.readyState !== WebSocket.OPEN) {
      toast('Connect to the backend first.', 'error');
      return false;
    }
    state.socket.send(JSON.stringify({ type, ...payload }));
    return true;
  }

  function handleMessage(message) {
    switch (message.type) {
      case 'fileList':
      case 'files':
        renderTree(message.files || message.entries || []);
        break;
      case 'fileContent':
        if (typeof message.path === 'string' && typeof message.content === 'string') openFile(message.path, message.content);
        break;
      case 'fileSaved':
      case 'writeResult':
        markSaved(message.path || state.activePath);
        toast('File saved to server.');
        break;
      case 'renameResult':
        updateRenamedPaths(message.oldPath, message.newPath);
        toast('Renamed successfully.');
        break;
      case 'error':
        toast(message.message || 'The server reported an error.', 'error');
        break;
      default:
        console.debug('Unhandled backend message:', message);
    }
  }

  function requestFile(path) { send('readFile', { path }); }
  function normalizeEntry(entry) {
    if (typeof entry === 'string') return { path: entry, name: entry.split('/').pop(), type: entry.endsWith('/') ? 'directory' : 'file' };
    const path = entry.path || entry.name || '';
    return { ...entry, path, name: entry.name || path.split('/').filter(Boolean).pop() || path, type: entry.type || (entry.isDirectory ? 'directory' : 'file') };
  }

  function renderTree(entries) {
    const normalized = entries.map(normalizeEntry);
    state.files.clear();
    normalized.forEach((entry) => state.files.set(entry.path.replace(/^\.\//, '').replace(/\/$/, ''), entry));
    const root = $('fileTree');
    root.replaceChildren();
    const nested = new Map();
    for (const entry of normalized) {
      const path = entry.path.replace(/^\.\//, '').replace(/\/$/, '');
      const parts = path.split('/').filter(Boolean);
      let parent = '';
      parts.forEach((part, index) => {
        const full = parts.slice(0, index + 1).join('/');
        if (!nested.has(parent)) nested.set(parent, []);
        if (!nested.get(parent).some((item) => item.path === full)) {
          const isFinal = index === parts.length - 1;
          nested.get(parent).push({ path: full, name: part, type: isFinal ? entry.type : 'directory' });
        }
        parent = full;
      });
    }
    const draw = (parent, depth) => {
      (nested.get(parent) || []).sort((a, b) => a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1).forEach((entry) => {
        const isFolder = entry.type === 'directory' || entry.type === 'folder';
        const row = document.createElement('div');
        row.className = `tree-row${state.selectedPath === entry.path ? ' selected' : ''}`;
        row.style.paddingLeft = `${8 + depth * 15}px`;
        row.dataset.path = entry.path;
        const chevron = document.createElement('span');
        chevron.className = 'tree-chevron';
        chevron.textContent = isFolder ? (state.expanded.has(entry.path) ? '⌄' : '›') : '';
        const icon = document.createElement('span');
        icon.className = `tree-icon${isFolder ? ' folder' : ''}`;
        icon.textContent = isFolder ? '▰' : iconFor(entry.name);
        const name = document.createElement('span');
        name.className = 'tree-name'; name.textContent = entry.name;
        row.append(chevron, icon, name);
        row.addEventListener('click', () => {
          const wasAlreadySelected = state.selectedPath === entry.path;

          state.selectedPath = entry.path;
          $('deleteEntryBtn').disabled = false;
          $('renameEntryBtn').disabled = false;

          if (isFolder) {
            state.selectedType = 'folder';
            if (wasAlreadySelected && state.expanded.has(entry.path)) {
              state.expanded.delete(entry.path);
            } else {
              state.expanded.add(entry.path);
              console.log(`expanding ${state.selectedPath}`);
            }

            renderTree(normalized);
          } else {
            requestFile(entry.path);
          }
        });
        root.appendChild(row);
        if (isFolder && state.expanded.has(entry.path)) draw(entry.path, depth + 1);
      });
    };
    draw('', 0);
    $('fileCount').textContent = `${normalized.length} items`;
    $('workspaceLabel').textContent = 'Server workspace';
    if (!root.children.length) root.innerHTML = '<div class="empty-tree">This folder is empty.</div>';
  }

  function iconFor(name) {
    const ext = (name.split('.').pop() || '').toLowerCase();
    return ({ js: 'JS', mjs: 'JS', cjs: 'JS', ts: 'TS', json: '{}', html: '5', css: '#', md: 'M', png: '▧', jpg: '▧', jpeg: '▧', gif: '▧', svg: '◇', webp: '▧' })[ext] || '·';
  }

  function languageFor(path) {
    const ext = (path.split('.').pop() || '').toLowerCase();
    return ({ js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', json: 'json', html: 'html', css: 'css', scss: 'scss', md: 'markdown', py: 'python', sh: 'shell', xml: 'xml', yml: 'yaml', yaml: 'yaml', sql: 'sql', c: 'c', cpp: 'cpp', cs: 'csharp' })[ext] || 'plaintext';
  }

  function openFile(path, content) {
    if (!state.monaco) return toast('Monaco is not ready yet.', 'error');
    let file = state.openFiles.find((item) => item.path === path);
    if (!file) {
      const model = state.monaco.editor.createModel(content, languageFor(path), state.monaco.Uri.parse(`inmemory://workspace/${encodeURI(path)}`));
      file = { path, model, savedValue: content, viewState: null };
      state.openFiles.push(file);
    } else if (file.model.getValue() === file.savedValue && file.model.getValue() !== content) {
      file.model.setValue(content); file.savedValue = content;
    }
    if (state.activePath) {
      const previous = state.openFiles.find((item) => item.path === state.activePath);
      if (previous && state.editor) previous.viewState = state.editor.saveViewState();
    }
    state.activePath = path;
    state.editor.setModel(file.model);
    if (file.viewState) state.editor.restoreViewState(file.viewState);
    $('editorLoading').style.display = 'none';
    $('fileStatus').textContent = path;
    $('languageStatus').textContent = languageFor(path);
    state.selectedPath = path;
    state.selectedType = 'file';
    $('deleteEntryBtn').disabled = false;
    renderTabs();
    renderTree([...state.files.values()]);
    updateCursor();
  }

  function renderTabs() {
    const tabs = $('tabs'); tabs.replaceChildren();
    state.openFiles.forEach((file) => {
      const tab = document.createElement('div');
      tab.className = `tab${file.path === state.activePath ? ' active' : ''}`;
      const label = document.createElement('span'); label.textContent = file.path.split('/').pop();
      const dirty = document.createElement('span'); dirty.className = 'tab-dirty'; dirty.textContent = file.model.getValue() !== file.savedValue ? '•' : '';
      const close = document.createElement('button'); close.className = 'tab-close'; close.textContent = '×'; close.title = 'Close tab';
      close.addEventListener('click', (event) => { event.stopPropagation(); closeTab(file.path, false); });
      tab.append(label, dirty, close);
      tab.addEventListener('click', () => activateTab(file.path));
      tabs.appendChild(tab);
    });
    if (!state.openFiles.length) { const welcome = document.createElement('div'); welcome.className = 'welcome-tab'; welcome.textContent = 'Welcome'; tabs.appendChild(welcome); }
  }

  function activateTab(path) {
    const file = state.openFiles.find((item) => item.path === path); if (!file) return;
    if (state.activePath) {
      const previous = state.openFiles.find((item) => item.path === state.activePath);
      if (previous) previous.viewState = state.editor.saveViewState();
    }
    state.activePath = path; state.editor.setModel(file.model);
    if (file.viewState) state.editor.restoreViewState(file.viewState);
    $('fileStatus').textContent = path; $('languageStatus').textContent = languageFor(path);
    state.selectedPath = path; state.selectedType = 'file'; $('deleteEntryBtn').disabled = false; renderTabs(); renderTree([...state.files.values()]); updateCursor();
  }

  function closeTab(path, c = false) {
    const index = state.openFiles.findIndex((item) => item.path === path); if (index < 0) return;
    const file = state.openFiles[index];
    if (c || !file.model || file.model.getValue() === file.savedValue || confirm('Close unsaved tab? (all changes will be lost)')) {
      state.openFiles.splice(index,1);
      if (file.model) file.model.dispose();
      if (state.activePath === path) {
        state.activePath = null;
        if (state.openFiles.length) activateTab(state.openFiles[Math.max(0, index - 1)].path);
        else { state.editor.setModel(null); $('editorLoading').style.display = 'flex'; $('fileStatus').textContent = 'No file open'; $('languageStatus').textContent = 'Plain Text'; }
      }
      renderTabs();
    }
  }

  function updateCursor() {
    const pos = state.editor && state.editor.getPosition();
    $('cursorStatus').textContent = pos ? `Ln ${pos.lineNumber}, Col ${pos.column}` : 'Ln 1, Col 1';
  }

  function markSaved(path) {
    const file = state.openFiles.find((item) => item.path === path);
    if (file) file.savedValue = file.model.getValue();
    $('saveStatus').textContent = 'Saved'; renderTabs();
  }

  function uploadEditor() {
    const file = state.openFiles.find((item) => item.path === state.activePath);
    if (!file) return toast('Open a file first.', 'error');
    if (!state.connected) return toast('Connect to the backend first.', 'error');
    send('writeFile', { path: file.path, content: file.model.getValue() });
    $('saveStatus').textContent = 'Saving…';
  }

  async function uploadFiles(files) {
    if (!files.length) return;
    if (!state.connected) return toast('Connect to the backend first.', 'error');
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    const token = $('accessToken').value.trim();
    try {
      const response = await fetch(`${getHttpBase()}/api/upload`, {
        method: 'POST', body: form,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!response.ok) throw new Error(`Upload failed (${response.status})`);
      toast('Upload complete.');
      send('listFiles', { path: '.' });
    } catch (error) { toast(`${error.message}. Check the backend upload route and CORS settings.`, 'error'); }
  }

  function createEntry(kind) {
    const name = prompt(kind === 'folder' ? 'New folder name:' : 'New file name:');
    if (!name || !name.trim()) return;

    // A selected folder is the destination. If a file is selected, use its parent.
    let parent = '';
    if (state.selectedPath) {
      if (state.selectedType === 'directory' || state.selectedType === 'folder') {
        parent = state.selectedPath;
      } else {
        const parts = state.selectedPath.split('/');
        parts.pop();
        parent = parts.join('/');
      }
    }

    const cleanName = name.trim().replace(/^\/+|\/+$/g, '');
    if (!cleanName) return toast('Enter a valid name.', 'error');
    const path = parent ? `${parent}/${cleanName}` : cleanName;
    send(kind === 'folder' ? 'createFolder' : 'createFile', { path });
  }

  function updateRenamedPaths(oldPath, newPath) {
    const remap = (path) => {
      if (path === oldPath) return newPath;
      if (path.startsWith(oldPath + '/')) {
        return newPath + path.slice(oldPath.length);
      }
      return path;
    };

    // Update all open editor tabs, including files inside renamed folders.
    state.openFiles.forEach((file) => {
      file.path = remap(file.path);
    });

    // Update active and selected paths.
    if (state.activePath) {
      state.activePath = remap(state.activePath);
    }

    if (state.selectedPath) {
      state.selectedPath = remap(state.selectedPath);
    }

    // Update expanded folder paths.
    state.expanded = new Set(
      [...state.expanded].map(remap)
    );

    // Update editor status labels.
    if (state.activePath) {
      $('fileStatus').textContent = state.activePath;
      $('languageStatus').textContent = languageFor(state.activePath);
    }

    renderTabs();
    renderTree([...state.files.values()]);
  }

  function renameSelected() {
    const oldPath = state.selectedPath;

      if (!oldPath) {
        return toast('Select a file or folder first.', 'error');
      }

      const oldName = oldPath.split('/').pop();
      const newName = prompt('Enter the new name:', oldName);

      if (!newName || !newName.trim()) return;

      const cleanName = newName.trim();

      // Only accept a name, not another path.
      if (cleanName.includes('/') || cleanName.includes('\\')) {
        return toast('Enter a name, not a path.', 'error');
      }

      if (cleanName === oldName) return;

      const parent = oldPath.includes('/')
        ? oldPath.substring(0, oldPath.lastIndexOf('/') + 1)
        : '';

      const newPath = parent + cleanName;

      send('rename', {
        oldPath,
        newPath
      });
  }

  function deleteSelectedEntry() {
    const path = state.selectedPath;
    if (!path) return toast('Select a file or folder first.', 'error');

    const entry = state.files.get(path);
    const isFolder = entry && (entry.type === 'directory' || entry.type === 'folder');
    const label = isFolder ? 'folder and all of its contents' : 'file';
    if (!confirm(`Delete ${label} "${path}"? This cannot be undone.`)) return;

    // Close tabs for the selected file, or anything inside a deleted folder.
    const prefix = `${path}/`;
    const affectedTabs = state.openFiles
      .filter((file) => file.path === path || (isFolder && file.path.startsWith(prefix)))
      .map((file) => file.path);
    affectedTabs.forEach(tab=>closeTab(tab,true));

    if (state.selectedPath === path) { state.selectedPath = null; state.selectedType = null; }
    $('deleteEntryBtn').disabled = true;
    $('renameEntryBtn').disabled = true;
    send('delete', { path });
  }

  function initMonaco() {
    const status = $('monacoStatus');
    // The @monaco-editor/loader UMD bundle commonly exposes `monaco_loader`.
    // Its API can be the global itself or the `loader` export.
    const candidates = [
      window.__monacoLoader,
      window.monaco_loader && window.monaco_loader.loader,
      window.monaco_loader,
      window.monacoLoader && window.monacoLoader.loader,
      window.monacoLoader,
      window.MonacoEditorLoader,
      window.monacoEditorLoader,
      window.loader
    ];
    const loader = candidates.find((candidate) =>
      candidate && typeof candidate.config === 'function' && typeof candidate.init === 'function'
    );
    if (!loader) {
      status.textContent = 'Monaco loader script did not expose its API. Check the CDN request and browser console.';
      return;
    }
    loader.config({ paths: { vs: MONACO_VS } });
    loader.init().then((monaco) => {
      state.monaco = monaco;
      const container = document.createElement('div'); container.id = 'monacoContainer'; $('editorHost').appendChild(container);
      state.editor = monaco.editor.create(container, {
        value: '', language: 'javascript', theme: 'vs-dark', automaticLayout: true,
        minimap: { enabled: true }, fontSize: 13, fontFamily: '"JetBrains Mono", SFMono-Regular, Menlo, Consolas, monospace',
        tabSize: 2, insertSpaces: true, scrollBeyondLastLine: false, wordWrap: 'off',
        padding: { top: 12 }, roundedSelection: false, renderLineHighlight: 'all',
      });
      state.editor.onDidChangeCursorPosition(updateCursor);
      state.editor.onDidChangeModelContent(() => { $('saveStatus').textContent = 'Unsaved changes'; renderTabs(); });
      status.textContent = 'Monaco Editor ready';
      $('editorLoading').style.display = 'flex';
      $('editorLoading').querySelector('.loading-subtitle').textContent = 'Connect to your backend and open a file to get started.';
    }).catch((error) => {
      status.textContent = `Monaco failed to initialize: ${error.message}`;
      toast('Could not initialize Monaco Editor. Check the browser console.', 'error');
    });
  }

  function initSplitter() {
    const splitter = $('splitter');
    let dragging = false;
    const setWidth = (clientX) => {
      const min = 150, max = Math.min(window.innerWidth * 0.55, 620);
      const width = Math.max(min, Math.min(max, clientX));
      document.documentElement.style.setProperty('--sidebar-width', `${width}px`);
      if (state.editor) state.editor.layout();
    };
    splitter.addEventListener('pointerdown', (event) => {
      dragging = true; splitter.classList.add('dragging'); splitter.setPointerCapture(event.pointerId);
      document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none';
      setWidth(event.clientX);
    });
    splitter.addEventListener('pointermove', (event) => { if (dragging) setWidth(event.clientX); });
    const stop = () => { dragging = false; splitter.classList.remove('dragging'); document.body.style.cursor = ''; document.body.style.userSelect = ''; };
    splitter.addEventListener('pointerup', stop); splitter.addEventListener('pointercancel', stop);
    splitter.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const current = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width'), 10) || 260;
        document.documentElement.style.setProperty('--sidebar-width', `${Math.max(150, Math.min(620, current + (event.key === 'ArrowRight' ? 15 : -15)))}px`);
        if (state.editor) state.editor.layout();
      }
    });
  }

  $('connectBtn').addEventListener('click', connect);
  // $('connectionMode').addEventListener('change', () => {
  //   $('serverUrl').value = $('connectionMode').value === 'local' ? 'ws://127.0.0.1:3000' : 'wss://your-domain.example';
  // });
  $('uploadEditorBtn').addEventListener('click', uploadEditor);
  $('uploadFilesBtn').addEventListener('click', () => $('filePicker').click());
  $('filePicker').addEventListener('change', (event) => { uploadFiles([...event.target.files]); event.target.value = ''; });
  $('refreshBtn').addEventListener('click', () => send('listFiles', { path: '.' }));
  $('newFileBtn').addEventListener('click', () => createEntry('file'));
  $('newFolderBtn').addEventListener('click', () => createEntry('folder'));
  $('renameEntryBtn').addEventListener('click', renameSelected);
  $('deleteEntryBtn').addEventListener('click', deleteSelectedEntry);
  $('serverUrl').addEventListener('keydown', (event) => { if (event.key === 'Enter') connect(); });
  initSplitter();

  // Wait for the external UMD script to finish before initializing it.
  if (document.readyState === 'complete') initMonaco();
  else window.addEventListener('load', initMonaco, { once: true });
  window.addEventListener('beforeunload',e=>{
    e.preventDefault();
    e.returnValue='';
    return;
  })
})();
