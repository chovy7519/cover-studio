#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PortfolioStore, StoreError } from './server/store.mjs';
import { ENGINE_FORMAT, ENGINE_FORMAT_VERSION } from './shared/engine-format.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function argValue(name) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : null;
}

function parsePort() {
  const raw = argValue('--port');
  if (raw) {
    const p = Number(raw);
    if (Number.isInteger(p) && p > 0) return p;
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0) return envPort;
  return 4177;
}

const HOST = process.env.HOST || '127.0.0.1';
const PORT = parsePort();
const DATA_DIR = path.resolve(ROOT, argValue('--data-dir') || process.env.COVER_STUDIO_DATA || 'portfolio');
const MAX_JSON_BODY = 8 * 1024 * 1024;
const MAX_UPLOAD_BODY = 30 * 1024 * 1024;

const store = new PortfolioStore(DATA_DIR, { rootDir: ROOT });
await store.init();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new StoreError(413, '请求体超过大小限制'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req, limit = MAX_JSON_BODY) {
  const buffer = await readBody(req, limit);
  if (buffer.length === 0) return {};
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new StoreError(400, '请求体不是合法 JSON');
  }
}

function splitPath(pathname) {
  return pathname
    .split('/')
    .filter(Boolean)
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        throw new StoreError(400, '路径编码不合法');
      }
    });
}

async function handleApi(req, res, segments, urlObj) {
  const method = req.method || 'GET';
  const [, resource, projectId, sub, variantId, action] = segments;

  if (resource === 'health') {
    sendJson(res, 200, { ok: true, format: ENGINE_FORMAT, formatVersion: ENGINE_FORMAT_VERSION });
    return true;
  }

  if (resource === 'portfolio' && method === 'GET') {
    sendJson(res, 200, { projects: await store.listProjects(), formatVersion: ENGINE_FORMAT_VERSION });
    return true;
  }

  if (resource === 'projects' && !projectId) {
    if (method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, { project: await store.createProject(body) });
      return true;
    }
    if (method === 'GET') {
      sendJson(res, 200, { projects: await store.listProjects() });
      return true;
    }
  }

  if (resource === 'projects' && projectId && !sub) {
    if (method === 'GET') {
      sendJson(res, 200, { project: await store.getProject(projectId) });
      return true;
    }
    if (method === 'PATCH') {
      sendJson(res, 200, { project: await store.updateProject(projectId, await readJsonBody(req)) });
      return true;
    }
  }

  if (resource === 'projects' && projectId && sub === 'releases' && method === 'POST') {
    const result = await store.addRelease(projectId, await readJsonBody(req));
    sendJson(res, 201, result);
    return true;
  }

  if (resource === 'projects' && projectId && sub === 'design-runs' && method === 'POST') {
    const body = await readJsonBody(req);
    const result = await store.addDesignRun(projectId, body);
    sendJson(res, 201, result);
    return true;
  }

  /* ── 阶段 05：交接包 / 回稿 / 采纳 ─────────────────── */

  if (resource === 'projects' && projectId && sub === 'handoffs') {
    if (!variantId && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await store.createHandoff(projectId, body);
      sendJson(res, 201, result);
      return true;
    }
    if (!variantId && method === 'GET') {
      sendJson(res, 200, { handoffs: await store.listHandoffs(projectId) });
      return true;
    }
    if (variantId && !action && method === 'GET') {
      sendJson(res, 200, await store.getHandoff(projectId, variantId));
      return true;
    }
    if (variantId && action === 'returns') {
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const result = await store.addHandoffReturn(projectId, variantId, body);
        sendJson(res, 201, result);
        return true;
      }
      if (method === 'GET') {
        sendJson(res, 200, { returns: await store.listHandoffReturns(projectId, variantId) });
        return true;
      }
    }
    if (variantId && action === 'adoptions' && method === 'POST') {
      const body = await readJsonBody(req);
      const record = await store.addHandoffAdoption(projectId, variantId, body);
      sendJson(res, 201, { adoption: record });
      return true;
    }
  }

  if (resource === 'handoffs' && projectId === 'open-external' && method === 'POST') {
    const body = await readJsonBody(req);
    sendJson(res, 200, await store.openExternalPackage(body.dir));
    return true;
  }

  if (resource === 'projects' && projectId && sub === 'handoff-returns' && method === 'GET') {
    sendJson(res, 200, { returns: await store.listHandoffReturns(projectId) });
    return true;
  }

  if (resource === 'projects' && projectId && sub === 'variants' && !variantId && method === 'POST') {
    const body = await readJsonBody(req);
    if (body.fromVariantId) {
      const engine = await store.duplicateVariant(projectId, body.fromVariantId, { name: body.name });
      sendJson(res, 201, { engine });
      return true;
    }
    const engine = await store.createVariant(projectId, body);
    sendJson(res, 201, { engine });
    return true;
  }

  if (resource === 'projects' && projectId && sub === 'assets' && method === 'POST') {
    const kind = urlObj.searchParams.get('kind') || 'upload';
    const buffer = await readBody(req, MAX_UPLOAD_BODY);
    const asset = await store.addAsset(projectId, {
      kind,
      buffer,
      mime: (req.headers['content-type'] || '').split(';')[0].trim(),
      filename: urlObj.searchParams.get('filename') || '',
      assetId: urlObj.searchParams.get('assetId') || undefined,
      width: urlObj.searchParams.get('width'),
      height: urlObj.searchParams.get('height'),
    });
    sendJson(res, 201, { asset });
    return true;
  }

  if (resource === 'projects' && projectId && sub === 'variants' && variantId) {
    if (action === 'duplicate' && method === 'POST') {
      const body = await readJsonBody(req);
      sendJson(res, 201, { engine: await store.duplicateVariant(projectId, variantId, body) });
      return true;
    }
    if (!action && method === 'GET') {
      sendJson(res, 200, { engine: await store.getVariant(projectId, variantId) });
      return true;
    }
    if (!action && method === 'PUT') {
      const body = await readJsonBody(req);
      const result = await store.saveVariant(projectId, variantId, {
        engine: body.engine,
        baseRevision: body.baseRevision,
        thumbnail: body.thumbnail,
      });
      sendJson(res, 200, result);
      return true;
    }
    if (!action && method === 'PATCH') {
      const body = await readJsonBody(req);
      sendJson(res, 200, { engine: await store.renameVariant(projectId, variantId, body.name) });
      return true;
    }
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  let urlObj;
  try {
    urlObj = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const segments = splitPath(urlObj.pathname);

    if (segments[0] === 'api') {
      const handled = await handleApi(req, res, segments, urlObj);
      if (!handled) sendJson(res, 404, { error: '接口不存在' });
      return;
    }

    if (segments[0] === 'media' && (req.method === 'GET' || req.method === 'HEAD')) {
      const media = await store.readMedia(segments[1] || '', segments.slice(2).join('/'));
      res.writeHead(200, {
        'Content-Type': media.mime,
        'Content-Length': media.size,
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(media.file).pipe(res);
      return;
    }

    if (segments[0] === 'media-package' && (req.method === 'GET' || req.method === 'HEAD')) {
      const media = await store.readPackageMedia(segments[1] || '', segments.slice(2).join('/'));
      res.writeHead(200, {
        'Content-Type': media.mime,
        'Content-Length': media.size,
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(media.file).pipe(res);
      return;
    }

    let relPath = urlObj.pathname;
    if (relPath === '/') relPath = '/index.html';
    const filePath = path.resolve(ROOT, `.${relPath}`);
    const insideData = filePath === DATA_DIR || filePath.startsWith(DATA_DIR + path.sep);
    if (insideData) {
      sendText(res, 403, 'Forbidden');
      return;
    }
    if (!filePath.startsWith(ROOT + path.sep) && filePath !== ROOT) {
      sendText(res, 403, 'Forbidden');
      return;
    }

    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        sendText(res, 404, 'Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(filePath).pipe(res);
    });
  } catch (err) {
    if (err instanceof StoreError) {
      sendJson(res, err.status, { error: err.message });
      return;
    }
    console.error('[cover-studio]', err);
    sendJson(res, 500, { error: '服务端处理失败' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Cover Studio running at http://${HOST}:${PORT}/`);
  console.log(`Portfolio data dir: ${DATA_DIR}`);
});
