import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createShopApplication } from '../src/services/application/shop-application';
import { createLocalServer } from '../src/server/local-server';
import type { ShopEnvironment } from '../src/shared/environment';

const tempDir = join(tmpdir(), 'marketlens-shop-app-activation-route-tests');
const sqlitePath = join(tempDir, 'shop-test.sqlite');
const backupPath = join(tempDir, 'backups');
const exportPath = join(tempDir, 'exports');

const testEnvironment: ShopEnvironment = {
  SHOP_APP_ENV: 'test',
  SHOP_APP_LOG_LEVEL: 'debug',
  SHOP_LOCAL_API_HOST: '127.0.0.1',
  SHOP_LOCAL_API_PORT: 5024,
  SHOP_LOCAL_API_PUBLIC_HOST: '',
  SHOP_LOCAL_API_ALLOWED_ORIGINS: 'http://127.0.0.1:5173',
  SHOP_SOCKET_IO_PATH: '/socket.io',
  SHOP_DEVICE_NAME: 'MarketLens Test Shop',
  SHOP_DEVICE_PAIRING_CODE: 'test-pairing-code',
  SHOP_INITIAL_ADMIN_USERNAME: 'admin',
  SHOP_INITIAL_ADMIN_PASSWORD: 'test-password',
  SHOP_JWT_SECRET: 'test-secret-with-enough-length',
  SHOP_JWT_ACCESS_EXPIRES_SECONDS: 60,
  SHOP_JWT_REFRESH_EXPIRES_DAYS: 7,
  SHOP_BRANCH_UUID: '00000000-0000-4000-8000-000000000001',
  SHOP_TENANT_UUID: '00000000-0000-4000-8000-000000000001',
  SHOP_SQLITE_PATH: sqlitePath,
  SHOP_TEST_SQLITE_PATH: sqlitePath,
  SHOP_AUTO_START_ENABLED: false,
  SHOP_BACKUP_RETENTION_DAYS: 14,
  PLATFORM_SYNC_ENABLED: false,
  PLATFORM_SYNC_BASE_URL: 'http://localhost:8000/api',
  PLATFORM_SYNC_DEVICE_TOKEN: '',
  PLATFORM_SYNC_INTERVAL_SECONDS: 60,
  LOCAL_BACKUP_PATH: backupPath,
  LOCAL_EXPORT_PATH: exportPath,
};

describe('Shop App activation routes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    rmSync(tempDir, { recursive: true, force: true });
    mkdirSync(tempDir, { recursive: true });
    mkdirSync(backupPath, { recursive: true });
    mkdirSync(exportPath, { recursive: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('supports browser activation page status, CORS preflight, and code-only activation', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          device_uuid: '00000000-0000-4000-8000-000000000123',
          credential: 'ml_device_test_credential',
          business_uuid: '00000000-0000-4000-8000-000000000111',
          branch_uuid: '00000000-0000-4000-8000-000000000222',
          business_name: 'Ada Stores',
          branch_name: 'Main Branch',
          subscription_state: 'trialing',
          plan_features: ['sales', 'inventory'],
          enabled_modules: ['sales', 'inventory', 'purchases'],
          branch_settings: { branch_code: 'MAIN' },
          sync_protocol_version: '1.0',
        },
      }),
    } as Response);
    const app = await createShopApplication(testEnvironment);
    const server = await createLocalServer(app);

    try {
      const preflight = await server.server.inject({
        method: 'OPTIONS',
        url: '/api/v1/platform/connection-test',
        headers: {
          origin: 'http://127.0.0.1:5173',
          'access-control-request-method': 'POST',
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe('http://127.0.0.1:5173');

      const status = await server.server.inject({ method: 'GET', url: '/api/v1/activation/status' });
      expect(status.statusCode).toBe(200);
      expect(status.json().data).toMatchObject({
        status: 'awaiting_activation',
        deviceName: 'MarketLens Test Shop',
        appVersion: '0.0.0',
      });
      expect(status.json().data.deviceFingerprint).toBeUndefined();

      const activation = await server.server.inject({
        method: 'POST',
        url: '/api/v1/activation/complete',
        payload: { activationCode: 'TEST-ACTIVATION-CODE', platformBaseUrl: 'http://localhost:8000' },
      });
      expect(activation.statusCode).toBe(200);
      expect(fetchMock).toHaveBeenCalledWith('http://localhost:8000/api/v1/device/activate', expect.objectContaining({ method: 'POST' }));

      const activated = await server.server.inject({ method: 'GET', url: '/api/v1/activation/status' });
      expect(activated.json().data.status).toBe('activated');
      expect(activated.json().data).toMatchObject({ businessName: 'Ada Stores', branchName: 'Main Branch' });
    } finally {
      await server.stop();
      app.database.sqlite.close();
    }
  });
});
