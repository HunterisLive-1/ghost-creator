import { app, BrowserWindow, ipcMain, dialog, shell } from "electron";
import path from "path";
import { PythonBridge } from "./python-bridge";

let mainWindow: BrowserWindow | null = null;
let pythonBridge: PythonBridge | null = null;

const isDev = !app.isPackaged;

// Launched at Windows startup with --hidden → open minimized to the taskbar so
// Auto Mode runs quietly in the background.
const startMinimized = process.argv.includes("--hidden");

function createWindow(apiBaseUrl: string) {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    show: false,
    backgroundColor: "#050A10",
    title: "Ghost Creator AI — Neural Interface",
    icon: path.join(__dirname, "..", "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once("ready-to-show", () => {
    if (startMinimized) {
      mainWindow?.minimize();   // present in taskbar, not focused
    } else {
      mainWindow?.show();
    }
  });

  mainWindow.webContents.on("did-finish-load", () => {
    mainWindow?.webContents.send("api-ready", { baseUrl: apiBaseUrl });
  });

  if (isDev) {
    mainWindow.loadURL("http://127.0.0.1:5173");
    // DevTools no longer auto-opens (no extra window). Set GHOST_DEVTOOLS=1 to
    // re-enable, or toggle at runtime with Ctrl+Shift+I / F12.
    if (process.env.GHOST_DEVTOOLS === "1") {
      mainWindow.webContents.openDevTools({ mode: "detach" });
    }
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

async function bootstrap() {
  try {
    pythonBridge = new PythonBridge();
    const apiBaseUrl = await pythonBridge.start();
    createWindow(apiBaseUrl);
  } catch (error: any) {
    console.error("[Bootstrap Error]", error);
    dialog.showErrorBox(
      "Ghost Creator AI Startup Error",
      `Failed to start the local Python API service.\n\nError: ${error?.message || error}\n\nPlease check if port 8766 is already in use, or check your firewall/antivirus settings.`
    );
    app.quit();
  }
}

// Auto-start raises the chance of a double launch (boot + manual). Keep a single
// instance so two processes never race the same port 8766 / auto queue.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  app.whenReady().then(bootstrap);
}

app.on("window-all-closed", () => {
  pythonBridge?.stop();
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  pythonBridge?.stop();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && pythonBridge) {
    createWindow(pythonBridge.baseUrl);
  }
});

ipcMain.handle("dialog:openFile", async (_evt, opts: Electron.OpenDialogOptions) => {
  const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, opts);
  return result.canceled ? null : result.filePaths;
});

ipcMain.handle("dialog:openDirectory", async (_evt, opts: Electron.OpenDialogOptions) => {
  const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, { ...opts, properties: ["openDirectory"] });
  return result.canceled ? null : result.filePaths[0] ?? null;
});

ipcMain.handle("shell:openPath", async (_evt, filePath: string) => {
  return shell.openPath(filePath);
});

ipcMain.handle("shell:showItemInFolder", async (_evt, filePath: string) => {
  shell.showItemInFolder(filePath);
});

ipcMain.handle("shell:openExternal", async (_evt, url: string) => {
  await shell.openExternal(url);
});

// ── Auto Mode: run Ghost Creator AI at Windows startup ──────────────────────
ipcMain.handle("autostart:get", () => {
  return app.getLoginItemSettings().openAtLogin;
});

ipcMain.handle("autostart:set", (_evt, enabled: boolean) => {
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: process.execPath,
      args: ["--hidden"],
    });
    return { ok: true, openAtLogin: app.getLoginItemSettings().openAtLogin };
  } catch (error: any) {
    return { ok: false, error: String(error?.message || error) };
  }
});
