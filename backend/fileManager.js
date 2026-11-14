'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LIST_ENTRIES = 10000;
const MAX_DEPTH = 30;

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.publicMessage = message;
  return error;
}

function cleanRelativePath(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw httpError('A relative file path is required.');
  }

  const normalized = input.replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (normalized === '.' || normalized === '') return '';
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw httpError('Absolute paths are not allowed.');
  }

  const segments = normalized.split('/');
  if (segments.some((part) => !part || part === '.' || part === '..' || part.includes('\0'))) {
    throw httpError('Invalid file path.');
  }

  return segments.join(path.sep);
}

function createFileManager(workspaceRoot) {
  let rootRealPath;

  async function initialize() {
    await fs.mkdir(workspaceRoot, { recursive: true });
    rootRealPath = await fs.realpath(workspaceRoot);
  }

  async function resolvePath(relativePath, options = {}) {
    await initialize();
    const clean = relativePath === '.' || relativePath === '' ? '' : cleanRelativePath(relativePath);
    const target = path.resolve(rootRealPath, clean);
    if (target !== rootRealPath && !target.startsWith(rootRealPath + path.sep)) {
      throw httpError('Path is outside the workspace.', 403);
    }

    if (options.mustExist) {
      const actual = await fs.realpath(target);
      if (actual !== rootRealPath && !actual.startsWith(rootRealPath + path.sep)) {
        throw httpError('Symlinks outside the workspace are not allowed.', 403);
      }
      return actual;
    }

    const parent = path.dirname(target);
    const actualParent = await fs.realpath(parent).catch(() => null);
    if (actualParent && actualParent !== rootRealPath && !actualParent.startsWith(rootRealPath + path.sep)) {
      throw httpError('Parent directory is outside the workspace.', 403);
    }
    return target;
  }

  async function listFiles(relativePath = '.') {
    await initialize();
    const base = relativePath === '.' ? '' : cleanRelativePath(relativePath);
    const start = await resolvePath(base, { mustExist: true });
    const startStat = await fs.stat(start);
    if (!startStat.isDirectory()) throw httpError('The requested path is not a directory.', 400);

    const entries = [];
    async function walk(directory, relativeDirectory, depth) {
      if (depth > MAX_DEPTH) return;
      const children = await fs.readdir(directory, { withFileTypes: true });
      children.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      for (const child of children) {
        if (entries.length >= MAX_LIST_ENTRIES) return;
        // Never follow symlinks: they can point outside the workspace.
        if (child.isSymbolicLink()) continue;

        const rel = relativeDirectory ? `${relativeDirectory}/${child.name}` : child.name;
        if (child.isDirectory()) {
          entries.push({ path: rel, name: child.name, type: 'directory' });
          await walk(path.join(directory, child.name), rel, depth + 1);
        } else if (child.isFile()) {
          entries.push({ path: rel, name: child.name, type: 'file' });
        }
      }
    }

    await walk(start, base.split(path.sep).join('/'), 0);
    return entries;
  }

  async function readText(relativePath) {
    const target = await resolvePath(relativePath, { mustExist: true });
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw httpError('Only files can be opened.', 400);
    if (stat.size > MAX_TEXT_FILE_BYTES) throw httpError('File is larger than the 2 MB editor limit.', 413);

    const buffer = await fs.readFile(target);
    if (buffer.includes(0)) throw httpError('This appears to be a binary file; open it as a preview or download instead.', 415);
    return buffer.toString('utf8');
  }

  async function writeText(relativePath, content) {
    if (typeof content !== 'string') throw httpError('File content must be text.');
    if (Buffer.byteLength(content, 'utf8') > MAX_TEXT_FILE_BYTES) {
      throw httpError('File exceeds the 2 MB editor limit.', 413);
    }

    const target = await resolvePath(relativePath, { mustExist: true });
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw httpError('Only files can be saved.', 400);
    await fs.writeFile(target, content, 'utf8');
  }

  async function createFile(relativePath) {
    const target = await resolvePath(relativePath);
    const parent = await fs.realpath(path.dirname(target)).catch(() => null);
    if (!parent) throw httpError('Parent directory does not exist.', 404);
    await fs.writeFile(target, '', { flag: 'wx' });
  }

  async function createFolder(relativePath) {
    const target = await resolvePath(relativePath);
    const parent = await fs.realpath(path.dirname(target)).catch(() => null);
    if (!parent) throw httpError('Parent directory does not exist.', 404);
    await fs.mkdir(target);
  }

  async function deleteEntry(relativePath) {
    const target = await resolvePath(relativePath, { mustExist: true });
    if (target === rootRealPath) throw httpError('The workspace root cannot be deleted.', 403);
    await fs.rm(target, { recursive: true, force: false });
  }

  async function renameEntry(oldPath, newPath) {
    const source = await resolvePath(oldPath, { mustExist: true });
    const destination = await resolvePath(newPath);
    if (source === rootRealPath || destination === rootRealPath) {
      throw httpError('The workspace root cannot be renamed.', 403);
    }
    const destinationParent = await fs.realpath(path.dirname(destination)).catch(() => null);
    if (!destinationParent) throw httpError('Destination directory does not exist.', 404);
    await fs.rename(source, destination);
  }

  async function saveUploads(uploadedFiles) {
    const results = [];
    for (const file of uploadedFiles) {
      const original = path.basename(String(file.originalname || 'upload').replace(/\\/g, '/'));
      const safeName = original.replace(/[\u0000-\u001f]/g, '_').trim();
      if (!safeName || safeName === '.' || safeName === '..') {
        throw httpError('An uploaded file has an invalid name.');
      }
      const target = await resolvePath(safeName);
      try {
        await fs.writeFile(target, file.buffer, { flag: 'wx' });
      } catch (error) {
        if (error.code === 'EEXIST') {
          throw httpError(`A file named "${safeName}" already exists. Rename it or remove the existing file first.`, 409);
        }
        throw error;
      }
      results.push({ name: safeName, path: safeName, size: file.size, mimetype: file.mimetype });
    }
    return results;
  }

  async function getDownload(relativePath) {
    const target = await resolvePath(relativePath, { mustExist: true });
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw httpError('Only files can be downloaded.', 400);
    return { name: path.basename(target), buffer: await fs.readFile(target) };
  }

  return {
    initialize,
    listFiles,
    readText,
    writeText,
    createFile,
    createFolder,
    deleteEntry,
    renameEntry,
    saveUploads,
    getDownload,
  };
}

module.exports = { createFileManager };
