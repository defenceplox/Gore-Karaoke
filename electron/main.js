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

const isDev = !app.isPackaged;
const SERVER_PORT = process.env.PORT || 3000;
const HEALTH_URL = `http://localhost:${SERVER_PORT}/health`;

let mainWindow = null;
let serverProcess = null;

function getServerPath() {
  if (isDev) {
    return path.join(__dirname, '..', 'server', 'src', 'index.js');
  }
  return path.join(process.resourcesPath, 'server', 'src', 'index.js');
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

  serverProcess = fork(serverPath, [], {
    stdio: 'pipe',
    env: {
      ...process.env,
      ELECTRON_RUN: '1',
      NODE_ENV: isDev ? 'development' : 'production',
      DISPLAY_DIST_PATH: displayDist,
      MOBILE_DIST_PATH: mobileDist,
    },
  });

  serverProcess.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  serverProcess.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));

  serverProcess.on('exit', (code) => {
    console.log(`Server exited with code ${code}`);
    if (code !== 0 && mainWindow) {
      setTimeout(() => startServer(), 1000);
    }
  });

  serverProcess.on('error', (err) => {
    console.error('Failed to start server:', err);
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

  mainWindow.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.whenReady().then(async () => {
  console.log(`Gore Karaoke starting in ${isDev ? 'development' : 'production'} mode...`);

  startServer();

  try {
    await waitForServer(HEALTH_URL);
    console.log('Server is ready');
    createWindow();
  } catch (err) {
    console.error('Server failed to start:', err.message);
    app.quit();
  }

  app.on('activate', () => {
    if (mainWindow === null) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  app.isQuitting = true;
});

app.on('will-quit', () => {
  if (serverProcess) {
    console.log('Shutting down server...');
    serverProcess.kill('SIGTERM');
    setTimeout(() => {
      if (serverProcess && !serverProcess.killed) {
        serverProcess.kill('SIGKILL');
      }
    }, 3000);
  }
});
