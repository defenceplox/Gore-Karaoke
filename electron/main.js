/**
 * Gore Karaoke — Electron Main Process
 *
 * Spawns the Express server, opens a fullscreen display window,
 * and handles graceful shutdown.
 *
 * Works on Windows, macOS, and Linux (x64 & ARM64).
 * Phones connect the same way as ever — just point them at the
 * machine's LAN IP on port 3000 (HTTP) or 3443 (HTTPS).
 */

const { app, BrowserWindow } = require('electron');
const { fork } = require('child_process');
const path = require('path');
const http = require('http');
const fs = require('fs');

const isDev = !app.isPackaged;
const SERVER_PORT = process.env.PORT || 3000;
const HEALTH_URL = `http://localhost:${SERVER_PORT}/health`;

let mainWindow = null;
let serverProcess = null;

// ── Log to file (visible when packaged) ──────────────────────────────────
const LOG_PATH = path.join(app.getPath('userData'), 'gore-karaoke.log');
const logStream = fs.createWriteStream(LOG_PATH, { flags: 'a' });

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  logStream.write(line + '\n');
  console.log(msg);
}

function getServerPath() {
  if (isDev) {
    return path.join(__dirname, '..', 'server', 'src', 'index.js');
  }
  // Production: use the esbuild-bundled server (includes all JS deps)
  return path.join(process.resourcesPath, 'server', 'server-bundle.mjs');
}

function getDisplayDistPath() {
  if (isDev) {
    return path.join(__dirname, '..', 'client', 'display', 'dist');
  }
  return path.join(process.resourcesPath, 'display-dist');
}

function getMobileDistPath() {
  if (isDev) {
    return path.join(__dirname, '..', 'client', 'mobile', 'dist');
  }
  return path.join(process.resourcesPath, 'mobile-dist');
}

function waitForServer(url, maxRetries = 40) {
  return new Promise((resolve, reject) => {
    let retries = 0;
    const check = () => {
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve();
        retry();
      });
      req.on('error', retry);
      req.setTimeout(2000, () => { req.destroy(); retry(); });

      function retry() {
        if (++retries >= maxRetries) {
          return reject(new Error('Server did not start'));
        }
        setTimeout(check, 500);
      }
    };
    check();
  });
}

function startServer() {
  const serverPath = getServerPath();
  const displayDist = getDisplayDistPath();
  const mobileDist = getMobileDistPath();

  if (!fs.existsSync(serverPath)) {
    log(`Server not found at: ${serverPath}`);
    showErrorWindow('Server Not Found', `Could not find server/index.js at:<br><code>${serverPath}</code><br><br>Make sure the app was built correctly.`);
    return;
  }

  log(`Server path: ${serverPath}`);
  log(`Display dist: ${displayDist} (exists: ${fs.existsSync(displayDist)})`);
  log(`Mobile dist: ${mobileDist} (exists: ${fs.existsSync(mobileDist)})`);

  serverProcess = fork(serverPath, [], {
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ELECTRON_RUN: '1',
      NODE_ENV: isDev ? 'development' : 'production',
      DISPLAY_DIST_PATH: displayDist,
      MOBILE_DIST_PATH: mobileDist,
    },
  });

  serverProcess.stdout.on('data', (d) => log(`[srv] ${d.toString().trim()}`));
  serverProcess.stderr.on('data', (d) => log(`[srv:err] ${d.toString().trim()}`));

  serverProcess.on('exit', (code, signal) => {
    log(`Server exited (code: ${code}, signal: ${signal})`);
    if (code !== 0 && mainWindow && !mainWindow.isDestroyed()) {
      setTimeout(() => startServer(), 2000);
    }
  });

  serverProcess.on('error', (err) => {
    log(`Server error: ${err.message}`);
    showErrorWindow('Server Error', `Failed to start server process:<br><code>${err.message}</code>`);
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    fullscreen: true,
    frame: false,
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(`http://localhost:${SERVER_PORT}/display`);

  mainWindow.webContents.on('did-fail-load', (e, code, desc) => {
    log(`Window load failed: ${code} ${desc}`);
  });

  mainWindow.on('close', (e) => {
    if (!app.isQuitting) { e.preventDefault(); mainWindow.hide(); }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

// ── Show error screen ────────────────────────────────────────────────────
function showErrorWindow(title, message) {
  if (mainWindow) return;
  mainWindow = new BrowserWindow({
    width: 800, height: 600,
    backgroundColor: '#000000',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  mainWindow.loadURL(`data:text/html,
    <html><body style="background:#1a1a2e;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;padding:40px;text-align:center;">
    <h1 style="color:#e94560;font-size:28px;">${title}</h1>
    <p style="color:#8888aa;font-size:16px;max-width:500px;line-height:1.5;">${message}</p>
    <p style="color:#555;font-size:13px;position:absolute;bottom:20px;">Log: ${LOG_PATH}</p>
    </body></html>`);
  mainWindow.on('closed', () => { mainWindow = null; });
}

// ── App lifecycle ────────────────────────────────────────────────────────
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.whenReady().then(async () => {
  log(`Starting (Dev: ${isDev}, ${process.platform}/${process.arch})`);

  startServer();

  try {
    await waitForServer(HEALTH_URL);
    log('Server is ready, opening window...');
    createWindow();
  } catch (err) {
    log(`Server not ready: ${err.message}`);
    showErrorWindow('Server Not Responding',
      `Started the server but it didn't become ready.<br><br>Check the log:<br><code>${LOG_PATH}</code>`);
  }

  app.on('activate', () => { if (mainWindow === null) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => { app.isQuitting = true; });

app.on('will-quit', () => {
  if (serverProcess) {
    log('Shutting down server...');
    serverProcess.kill('SIGTERM');
    setTimeout(() => {
      if (serverProcess && !serverProcess.killed) serverProcess.kill('SIGKILL');
    }, 3000);
  }
  logStream.end();
});
