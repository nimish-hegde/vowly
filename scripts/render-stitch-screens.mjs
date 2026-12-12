import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SCREENS_DIR = path.join(
  REPO_ROOT,
  'docs',
  'design',
  'stitch-agentic-design-system',
  'screens'
);

const MOBILE_SCREENS = new Set([
  'vowly_overview_mobile',
  'vowly_overview_mobile_light',
]);

const OVERVIEW_AI_OVERLAY_SCREENS = new Set([
  'vowly_overview_desktop',
  'vowly_overview_light',
  'vowly_overview_mobile',
  'vowly_overview_mobile_light',
]);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveBrowserPath() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    `Could not locate Chrome or Edge binary. Set CHROME_PATH env var. Checked: ${candidates.join(', ')}`
  );
}

function readPngDimensions(buffer) {
  // PNG IHDR width/height are big-endian uint32 at byte offsets 16 and 20
  if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') {
    return { width: 0, height: 0 };
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const reqPath = decodeURIComponent((req.url || '/').split('?')[0]);
        const safeRel = path.normalize(reqPath).replace(/^([/\\])+/, '');
        const fullPath = path.resolve(rootDir, safeRel);
        if (!fullPath.startsWith(rootDir)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        const content = await fs.readFile(fullPath);
        const ext = path.extname(fullPath).toLowerCase();
        const contentType =
          ext === '.html'
            ? 'text/html; charset=utf-8'
            : ext === '.png'
              ? 'image/png'
              : 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(content);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function launchBrowser(browserPath, userDataDir) {
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,1024',
    'about:blank',
  ];

  const proc = spawn(browserPath, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for DevTools WebSocket URL. stderr:\n${stderr}`));
    }, 15000);

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });

    proc.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Browser exited early with code ${code}. stderr:\n${stderr}`));
    });
  });

  const parsed = new URL(wsUrl);
  const debugPort = parsed.port;
  return { proc, debugPort };
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.eventListeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', (err) => reject(err), { once: true });
    });

    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data.toString());
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(`${entry.method}: ${msg.error.message}`));
          } else {
            entry.resolve(msg.result);
          }
        }
      } else if (msg.method) {
        const listeners = this.eventListeners.get(msg.method);
        if (listeners) {
          for (const cb of listeners) cb(msg.params);
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitForEvent(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        remove();
        reject(new Error(`Timed out waiting for CDP event ${method}`));
      }, timeoutMs);

      const handler = (params) => {
        clearTimeout(timer);
        remove();
        resolve(params);
      };

      const remove = () => {
        const set = this.eventListeners.get(method);
        if (set) set.delete(handler);
      };

      if (!this.eventListeners.has(method)) {
        this.eventListeners.set(method, new Set());
      }
      this.eventListeners.get(method).add(handler);
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Runtime exception: ${res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)}`
      );
    }
    return res.result?.value;
  }

  close() {
    this.ws.close();
  }
}

async function getPageWebSocketUrl(debugPort) {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
  const targets = await res.json();
  const pageTarget = targets.find((t) => t.type === 'page');
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error(`No page target found in ${JSON.stringify(targets)}`);
  }
  return pageTarget.webSocketDebuggerUrl;
}

async function waitForPageReady(cdp) {
  await cdp.evaluate(`(async () => {
    if (document.readyState !== 'complete') {
      await new Promise((resolve) => window.addEventListener('load', resolve, { once: true }));
    }
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      const styles = document.querySelectorAll('style').length;
      const pendingLucide = document.querySelectorAll('i[data-lucide]').length;
      const renderedLucide = document.querySelectorAll('svg.lucide').length;
      if (styles > 0 && pendingLucide === 0 && renderedLucide > 0) {
        break;
      }
      if (styles > 0 && window.lucide && typeof window.lucide.createIcons === 'function' && pendingLucide > 0) {
        window.lucide.createIcons();
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  })()`);
  await delay(300);
}

async function renderScreen(cdp, baseUrl, screenDirName) {
  const isMobile = MOBILE_SCREENS.has(screenDirName);
  const baseViewport = isMobile
    ? { width: 390, height: 884, deviceScaleFactor: 2, mobile: true }
    : { width: 1440, height: 1024, deviceScaleFactor: 1, mobile: false };

  await cdp.send('Emulation.setDeviceMetricsOverride', baseViewport);

  const screenDir = path.join(SCREENS_DIR, screenDirName);
  const htmlContent = await fs.readFile(path.join(screenDir, 'code.html'), 'utf8');
  const expectedLucide = htmlContent.includes('data-lucide=');

  const url = `${baseUrl}/${screenDirName}/code.html`;
  const loadPromise = cdp.waitForEvent('Page.loadEventFired', 20000);
  await cdp.send('Page.navigate', { url });
  await loadPromise;

  await waitForPageReady(cdp);

  const metrics = await cdp.evaluate(`(() => {
    const scrollHeight = Math.ceil(document.documentElement.scrollHeight);
    const bodyHeight = Math.ceil(document.body ? document.body.scrollHeight : 0);
    const svgCount = document.querySelectorAll('svg.lucide').length;
    const unrenderedLucide = document.querySelectorAll('i[data-lucide]').length;
    const styleCount = document.querySelectorAll('style').length;
    const loadedFonts = document.fonts ? Array.from(document.fonts).filter((f) => f.status === 'loaded').length : 0;
    return {
      fullHeight: Math.max(${baseViewport.height}, scrollHeight, bodyHeight),
      svgCount,
      unrenderedLucide,
      styleCount,
      loadedFonts,
    };
  })()`);

  if (expectedLucide && metrics.svgCount === 0) {
    throw new Error(
      `Screen ${screenDirName} expected Lucide icons but rendered 0 SVG icons (unrendered: ${metrics.unrenderedLucide}).`
    );
  }
  if (metrics.styleCount === 0) {
    throw new Error(`Screen ${screenDirName} has 0 injected <style> tags (Tailwind CDN may have failed).`);
  }

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    ...baseViewport,
    height: metrics.fullHeight,
  });
  await delay(150);

  const previewShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const previewBuffer = Buffer.from(previewShot.data, 'base64');
  const previewOutPath = path.join(screenDir, 'preview.png');
  await fs.writeFile(previewOutPath, previewBuffer);
  const previewDims = readPngDimensions(previewBuffer);

  console.log(
    `[preview] ${screenDirName}: ${previewDims.width}x${previewDims.height}px (${previewBuffer.length} bytes), svgs=${metrics.svgCount}, fonts=${metrics.loadedFonts}, styles=${metrics.styleCount}`
  );

  if (OVERVIEW_AI_OVERLAY_SCREENS.has(screenDirName)) {
    // Capture AI dialog/bottom sheet at base viewport height so top-layer dialog framing stays clean
    await cdp.send('Emulation.setDeviceMetricsOverride', baseViewport);
    await cdp.evaluate(`(() => {
      window.scrollTo(0, 0);
      const dlg = document.querySelector('dialog#modal-standard, dialog#ai-overlay');
      if (!dlg) throw new Error('Expected AI dialog element not found');
      if (!dlg.open) dlg.showModal();
      return dlg.id;
    })()`);
    await delay(250);

    const overlayShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const overlayBuffer = Buffer.from(overlayShot.data, 'base64');
    const overlayOutPath = path.join(screenDir, 'ai-overlay.png');
    await fs.writeFile(overlayOutPath, overlayBuffer);
    const overlayDims = readPngDimensions(overlayBuffer);

    console.log(
      `[ai-overlay] ${screenDirName}: ${overlayDims.width}x${overlayDims.height}px (${overlayBuffer.length} bytes)`
    );
  }
}

async function main() {
  const entries = await fs.readdir(SCREENS_DIR, { withFileTypes: true });
  const screenDirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  if (screenDirs.length === 0) {
    throw new Error(`No screen directories found in ${SCREENS_DIR}`);
  }

  const browserPath = await resolveBrowserPath();
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vowly-stitch-render-'));
  const { server, port } = await startStaticServer(SCREENS_DIR);
  const baseUrl = `http://127.0.0.1:${port}`;

  let browserProc = null;
  let cdp = null;

  try {
    const launched = await launchBrowser(browserPath, userDataDir);
    browserProc = launched.proc;
    const pageWsUrl = await getPageWebSocketUrl(launched.debugPort);

    cdp = new CdpClient(pageWsUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    for (const screenDirName of screenDirs) {
      await renderScreen(cdp, baseUrl, screenDirName);
    }

    console.log(`\nRendered ${screenDirs.length} screens successfully.`);
  } finally {
    if (cdp) {
      try {
        cdp.close();
      } catch {
        // ignore close error
      }
    }
    if (browserProc && !browserProc.killed) {
      browserProc.kill();
      await delay(300);
    }
    await new Promise((resolve) => server.close(() => resolve()));
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('Render failed:', err);
  process.exit(1);
});
