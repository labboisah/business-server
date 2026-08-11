import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Tray } from 'electron';
import { createLocalServer } from '../server/local-server';
import { createShopApplication } from '../services/application/shop-application';
import { loadShopEnvironment } from '../shared/environment';
import { verifyAccessToken } from '../services/security/token-service';
import { reportTypes, type LocalReportType, type ReportFilters } from '../services/domain/local-reporting-service';

const require = createRequire(import.meta.url);
const electron = require('electron') as typeof import('electron');
const { app, BrowserWindow, ipcMain, Menu, nativeImage, shell, Tray } = electron;
const __dirname = dirname(fileURLToPath(import.meta.url));
let environment: ReturnType<typeof loadShopEnvironment>;
let shopApplication: Awaited<ReturnType<typeof createShopApplication>>;
let localServer: Awaited<ReturnType<typeof createLocalServer>>;
let tray: Tray | undefined;

function registerIpcHandlers(): void {
  ipcMain.handle('system:ping', () => 'pong');
  ipcMain.handle('activation:status', () => activationStatus());
  ipcMain.handle('activation:test-platform-connection', (_event, input: { platformBaseUrl: string }) => {
    if (!input.platformBaseUrl?.trim()) return { success: false, reason: 'Platform URL is required.' };
    return shopApplication.services.activation.testConnection(input.platformBaseUrl.trim().replace(/\/$/, ''));
  });
  ipcMain.handle('activation:complete', async (_event, input: { activationCode: string; platformBaseUrl?: string }) => {
    const activationCode = input.activationCode?.trim();
    if (!activationCode) return { success: false, status: 'awaiting_activation', reason: 'Activation code is required.' };
    const installation = currentInstallation();
    if (!installation) return { success: false, status: 'not_initialized', reason: 'Installation is not initialized.' };
    return shopApplication.services.activation.completeActivation({
      activationCode,
      platformBaseUrl: input.platformBaseUrl?.trim(),
      deviceUuid: installation.deviceUuid,
      deviceName: installation.deviceName,
      operatingSystem: installation.operatingSystem,
      appVersion: installation.appVersion,
      deviceFingerprint: installation.deviceFingerprint,
    });
  });
  ipcMain.handle('authentication:login', async (_event, input: { username: string; password: string }) => {
    const result = await shopApplication.services.authentication.login(input);
    return { authenticated: result.authenticated, accessToken: result.accessToken };
  });
  ipcMain.handle('reporting:dashboard', (_event, input: { accessToken: string; date?: string }) => {
    authorizeReporting(input.accessToken, 'dashboard.view');
    return shopApplication.services.reporting.dashboard(input.date);
  });
  ipcMain.handle('reporting:staff-performance', (_event, input: { accessToken: string; filters: ReportFilters }) => {
    authorizeReporting(input.accessToken, 'staff.performance.view');
    return shopApplication.services.reporting.staffPerformance(input.filters);
  });
  ipcMain.handle('reporting:report', (_event, input: { accessToken: string; type: string; filters: ReportFilters }) => {
    authorizeReporting(input.accessToken, 'reports.view');
    if (!reportTypes.includes(input.type as LocalReportType)) throw new Error('Unsupported report type');
    return shopApplication.services.reporting.report(input.type as LocalReportType, input.filters);
  });
  ipcMain.handle('reporting:export', (_event, input: { accessToken: string; type: string; filters: ReportFilters; format: 'csv' | 'pdf' }) => {
    const userUuid = authorizeReporting(input.accessToken, 'reports.export');
    if (!reportTypes.includes(input.type as LocalReportType)) throw new Error('Unsupported report type');
    const job = shopApplication.services.reporting.createReportJob(input.type as LocalReportType, input.filters, input.format, userUuid);
    setImmediate(() => { try { shopApplication.services.reporting.processReportJob(job.uuid); } catch (error) { shopApplication.logger.error({ error, reportJobUuid: job.uuid }, 'Local report job failed'); } });
    return { uuid: job.uuid, status: 'queued' };
  });
  ipcMain.handle('synchronization:status', (_event, input: { accessToken: string }) => {
    authorizeReporting(input.accessToken, 'admin.manage_config');
    const failures = shopApplication.database.sqlite.prepare("SELECT queue_uuid AS queueUuid, error_code AS errorCode, redacted_detail AS detail, created_at AS createdAt FROM sync_failures ORDER BY id DESC LIMIT 10").all();
    const conflicts = shopApplication.database.sqlite.prepare("SELECT uuid, aggregate_type AS aggregateType, aggregate_uuid AS aggregateUuid, rule, status, created_at AS createdAt FROM sync_conflicts WHERE status = 'open' ORDER BY id DESC LIMIT 10").all();
    return { ...shopApplication.services.sync.status(), failures, conflicts };
  });
  ipcMain.handle('synchronization:retry', (_event, input: { accessToken: string; queueUuid?: string }) => {
    authorizeReporting(input.accessToken, 'admin.manage_config');
    shopApplication.services.sync.retry(input.queueUuid);
  });
  ipcMain.handle('backup:create', async (_event, input: { accessToken: string; type?: 'manual' | 'external_drive'; destinationPath?: string }) => {
    authorizeReporting(input.accessToken, 'admin.manage_backups');
    return shopApplication.services.backup.createBackup(input.type ?? 'manual', input.destinationPath);
  });
  ipcMain.handle('backup:maintain', (_event, input: { accessToken: string }) => {
    authorizeReporting(input.accessToken, 'admin.manage_backups');
    return shopApplication.services.backup.runMaintenance();
  });
  ipcMain.handle('backup:restore', async (_event, input: { accessToken: string; backupUuid: string; confirmation: string }) => {
    if (input.confirmation !== 'RESTORE') throw new Error('Restore requires explicit confirmation');
    const userUuid = authorizeReporting(input.accessToken, 'admin.manage_backups');
    const prepared = await shopApplication.services.backup.prepareRestore(input.backupUuid, userUuid);
    try {
      await localServer.stop();
      shopApplication.database.sqlite.close();
      copyFileSync(prepared.backupPath, resolve(environment.SHOP_SQLITE_PATH));
      app.relaunch();
      app.exit(0);
    } catch (error) {
      shopApplication.services.backup.completeRestore(prepared.restoreLogUuid, 'failed', error instanceof Error ? error.message : 'Restore failed');
      throw error;
    }
  });
  ipcMain.handle('deployment:network-status', (_event, input: { accessToken: string }) => { authorizeReporting(input.accessToken, 'admin.manage_config'); return shopApplication.services.network.status(); });
  ipcMain.handle('deployment:test-network', async (_event, input: { accessToken: string }) => { authorizeReporting(input.accessToken, 'admin.manage_config'); return shopApplication.services.network.testConnection(); });
  ipcMain.handle('deployment:check-updates', async (_event, input: { accessToken: string }) => { authorizeReporting(input.accessToken, 'admin.manage_config'); return shopApplication.services.updates.check(); });
  ipcMain.handle('deployment:shutdown', async (_event, input: { accessToken: string; confirmation: string }) => { if (input.confirmation !== 'SHUTDOWN') throw new Error('Shutdown requires explicit confirmation'); authorizeReporting(input.accessToken, 'admin.manage_config'); await localServer.stop(); app.quit(); });
}

function authorizeReporting(accessToken: string, permission: string): string {
  const payload = verifyAccessToken(accessToken, environment.SHOP_JWT_SECRET);
  const userUuid = typeof payload?.sub === 'string' ? payload.sub : undefined;
  if (!userUuid) throw new Error('Authentication is required');
  const allowed = shopApplication.database.sqlite.prepare(`
    SELECT 1 FROM user_roles ur
    JOIN roles r ON r.uuid = ur.role_uuid
    LEFT JOIN role_permissions rp ON rp.role_uuid = r.uuid
    LEFT JOIN permissions p ON p.uuid = rp.permission_uuid
    WHERE ur.user_uuid = ? AND (p.key = ? OR r.name IN ('Owner', 'Administrator')) LIMIT 1
  `).get(userUuid, permission);
  if (!allowed) throw new Error('Reporting permission denied');
  return userUuid;
}

type CurrentInstallation = {
  deviceUuid: string;
  deviceName: string;
  operatingSystem: string;
  appVersion: string;
  deviceFingerprint: string;
  activationState: string | null;
  businessName: string | null;
  branchName: string | null;
  subscriptionState: string | null;
  activatedAt: string | null;
};

function currentInstallation(): CurrentInstallation | undefined {
  return shopApplication.database.sqlite.prepare(`
    SELECT
      device_uuid AS deviceUuid,
      device_name AS deviceName,
      operating_system AS operatingSystem,
      app_version AS appVersion,
      device_fingerprint AS deviceFingerprint,
      activation_state AS activationState,
      business_name AS businessName,
      branch_name AS branchName,
      subscription_state AS subscriptionState,
      activated_at AS activatedAt
    FROM app_installation
    ORDER BY id DESC
    LIMIT 1
  `).get() as CurrentInstallation | undefined;
}

function activationStatus() {
  const installation = currentInstallation();
  if (!installation) return { status: 'not_initialized' };

  return {
    status: installation.activationState ?? 'not_initialized',
    deviceUuid: installation.deviceUuid,
    deviceName: installation.deviceName,
    operatingSystem: installation.operatingSystem,
    appVersion: installation.appVersion,
    businessName: installation.businessName ?? undefined,
    branchName: installation.branchName ?? undefined,
    subscriptionState: installation.subscriptionState ?? undefined,
    activatedAt: installation.activatedAt ?? undefined,
  };
}

async function createMainWindow(): Promise<BrowserWindow> {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    title: 'MarketLens Shop App',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  // These bare identifiers are replaced at build time by @electron-forge/plugin-vite's define injection
  const devServerUrl = MAIN_WINDOW_VITE_DEV_SERVER_URL;
  const rendererName = MAIN_WINDOW_VITE_NAME ?? 'main_window';

  if (devServerUrl) {
    await mainWindow.loadURL(devServerUrl);
    mainWindow.webContents.openDevTools();
  } else {
    await mainWindow.loadFile(join(__dirname, `../renderer/${rendererName}/index.html`));
  }

  return mainWindow;
}

function createTray(): void {
  tray = new Tray(nativeImage.createEmpty());
  tray.setToolTip('MarketLens Shop App');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Shop server: ${environment.SHOP_LOCAL_API_PORT}`, enabled: false },
    { label: 'Open MarketLens Shop App', click: () => BrowserWindow.getAllWindows()[0]?.show() },
  ]));
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  void localServer?.stop();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    void createMainWindow();
  }
});

async function bootstrap(): Promise<void> {
  environment = loadShopEnvironment();
  shopApplication = await createShopApplication(environment);
  localServer = await createLocalServer(shopApplication);
  registerIpcHandlers();

  await app.whenReady();
  if (process.platform === 'win32') app.setLoginItemSettings({ openAtLogin: environment.SHOP_WINDOWS_STARTUP_ENABLED, openAsHidden: environment.SHOP_WINDOWS_STARTUP_ENABLED });
  if (shopApplication.services.backup.integrityCheck() !== 'ok') {
    throw new Error('SQLite integrity check failed; local services will not start.');
  }
  await localServer.start();
  shopApplication.services.backup.startScheduledBackups();
  createTray();
  await createMainWindow();
}

void bootstrap().catch((error) => {
  console.error(error);
  app.quit();
});
