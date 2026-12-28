const { app, BrowserWindow, dialog, Menu, shell } = require("electron");
const { spawn } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const APP_URL = "http://127.0.0.1:8765/";
const HEALTH_URL = "http://127.0.0.1:8765/api/health";
const appDataDirectory = path.join(app.getPath("appData"), "FinNest");
app.setPath("userData", appDataDirectory);
app.setAppUserModelId("com.apurv.finnest");

let backendProcess = null;
let mainWindow = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function getLocalResponse(url) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { timeout: 1500 }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        resolve({
          status: response.statusCode || 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    request.on("timeout", () => request.destroy(new Error("Local FinNest request timed out.")));
    request.on("error", reject);
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function getPackagedPaths() {
  if (app.isPackaged) {
    return {
      backendExe: path.join(process.resourcesPath, "backend", "FinNestBackend.exe"),
      frontendDist: path.join(process.resourcesPath, "frontend-dist"),
    };
  }

  const repositoryRoot = path.resolve(__dirname, "..");
  return {
    backendExe: path.join(repositoryRoot, "build", "backend", "FinNestBackend", "FinNestBackend.exe"),
    frontendDist: path.join(repositoryRoot, "frontend", "dist"),
  };
}

async function startBackend() {
  const paths = getPackagedPaths();
  if (!fs.existsSync(paths.backendExe)) {
    throw new Error("The bundled FinNest Python service is missing. Reinstall the latest Windows build.");
  }
  if (!fs.existsSync(path.join(paths.frontendDist, "index.html"))) {
    throw new Error("The FinNest dashboard files are missing. Reinstall the latest Windows build.");
  }

  const userData = app.getPath("userData");
  const dataDirectory = path.join(userData, "data");
  const legacyDataDirectory = path.join(app.getPath("home"), "FinNest-Python", "backend", "data");

  backendProcess = spawn(paths.backendExe, [], {
    cwd: path.dirname(paths.backendExe),
    windowsHide: true,
    detached: false,
    stdio: "ignore",
    env: {
      ...process.env,
      FINNEST_DATA_DIR: dataDirectory,
      FINNEST_LEGACY_DATA_DIR: legacyDataDirectory,
      FINNEST_FRONTEND_DIST: paths.frontendDist,
    },
  });

  backendProcess.on("error", (error) => {
    if (!quitting) {
      dialog.showErrorBox("FinNest could not start", error.message);
      app.quit();
    }
  });

  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (backendProcess && backendProcess.exitCode !== null) {
      throw new Error(
        "The local FinNest service stopped during startup. Close any old FinNest PowerShell server and try again."
      );
    }

    try {
      const health = await getLocalResponse(HEALTH_URL);
      if (health.status === 200) {
        const dashboard = await getLocalResponse(APP_URL);
        if (dashboard.status === 200 && dashboard.body.includes('id="root"')) {
          return;
        }
        throw new Error(
          "Port 8765 is being used by the old development server. Close the old FinNest backend PowerShell window, then open FinNest again."
        );
      }
    } catch (error) {
      if (error && String(error.message || error).includes("Port 8765")) {
        throw error;
      }
    }

    await delay(300);
  }

  throw new Error(
    "FinNest could not start its local service. Check whether another program is already using port 8765, then restart FinNest."
  );
}

function createWindow() {
  Menu.setApplicationMenu(null);
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 980,
    minHeight: 680,
    show: false,
    backgroundColor: "#101827",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(APP_URL)) {
      event.preventDefault();
      if (url.startsWith("https://")) void shell.openExternal(url);
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  void mainWindow.loadURL(APP_URL);
}

app.whenReady().then(async () => {
  if (!app.requestSingleInstanceLock()) return;
  try {
    await startBackend();
    createWindow();
  } catch (error) {
    dialog.showErrorBox(
      "FinNest could not open",
      String(error && error.message ? error.message : error) +
        "\n\nYour saved financial data has not been deleted."
    );
    app.quit();
  }
});

function stopBackend() {
  quitting = true;
  if (backendProcess && !backendProcess.killed) {
    backendProcess.kill();
    backendProcess = null;
  }
}

app.on("before-quit", stopBackend);
app.on("window-all-closed", () => app.quit());
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && backendProcess) {
    createWindow();
  }
});
