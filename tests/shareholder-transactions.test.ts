import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createShopApplication } from '../src/services/application/shop-application';
import type { ShopEnvironment } from '../src/shared/environment';

const tempDir = join(tmpdir(), 'marketlens-shop-app-shareholder-tests');
const sqlitePath = join(tempDir, 'shop-test.sqlite');

const testEnvironment: ShopEnvironment = {
  SHOP_APP_ENV: 'test',
  SHOP_APP_LOG_LEVEL: 'debug',
  SHOP_LOCAL_API_HOST: '127.0.0.1',
  SHOP_LOCAL_API_PORT: 5004,
  SHOP_LOCAL_API_PUBLIC_HOST: '',
  SHOP_LOCAL_API_ALLOWED_ORIGINS: 'http://127.0.0.1:4091',
  SHOP_SOCKET_IO_PATH: '/socket.io',
  SHOP_DEVICE_NAME: 'MarketLens Test Shop',
  SHOP_DEVICE_PAIRING_CODE: 'test-pairing-code',
  SHOP_INITIAL_ADMIN_USERNAME: 'admin',
  SHOP_INITIAL_ADMIN_PASSWORD: 'test-password',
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
  LOCAL_BACKUP_PATH: join(tempDir, 'backups'),
  LOCAL_EXPORT_PATH: join(tempDir, 'exports'),
};

function enableShareholdersModule(sqlite: { prepare(sql: string): { run(...params: unknown[]): void } }) {
  const now = new Date().toISOString();
  sqlite.prepare(`
    INSERT INTO module_settings (
      uuid,
      module_key,
      plan_allowed,
      business_enabled,
      branch_effective_status,
      last_received_at,
      effective_value_json,
      created_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(),
    'shareholders',
    '1',
    '1',
    'enabled',
    now,
    JSON.stringify({ enabled: true }),
    now,
    now,
  );
}

function seedPlatformShareholder(sqlite: { prepare(sql: string): { run(...params: unknown[]): void } }, shareholderUuid: string, distributionUuid: string) {
  const now = new Date().toISOString();
  sqlite.prepare('INSERT INTO platform_shareholders (uuid, name, status, synced_at) VALUES (?, ?, ?, ?)').run(
    shareholderUuid,
    'Ada Shareholder',
    'active',
    now,
  );
  sqlite.prepare('INSERT INTO platform_shareholder_distributions (uuid, shareholder_uuid, profit_period_uuid, approved_entitlement, status, synced_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    distributionUuid,
    shareholderUuid,
    randomUUID(),
    '10000',
    'approved',
    now,
  );
}

describe('shareholder operational transactions', () => {
  beforeEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    mkdirSync(testEnvironment.LOCAL_BACKUP_PATH, { recursive: true });
    mkdirSync(testEnvironment.LOCAL_EXPORT_PATH, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('requires the shareholders module to be enabled before local operations', async () => {
    const app = await createShopApplication(testEnvironment);
    const shareholderUuid = randomUUID();
    seedPlatformShareholder(app.database.sqlite, shareholderUuid, randomUUID());

    await expect(app.services.shareholderOperations.recordCapitalContribution({
      shareholderUuid,
      amount: '100',
      authorizedByUserUuid: randomUUID(),
    })).rejects.toThrow('Shareholders module is not enabled for this branch');
  });

  it('allows partial approved-distribution payments up to entitlement and rejects excess', async () => {
    const app = await createShopApplication(testEnvironment);
    enableShareholdersModule(app.database.sqlite);

    const shareholderUuid = randomUUID();
    const distributionUuid = randomUUID();
    seedPlatformShareholder(app.database.sqlite, shareholderUuid, distributionUuid);

    await app.services.shareholderOperations.recordDistributionPayment({
      platformDistributionUuid: distributionUuid,
      amount: '6000',
      paymentMethod: 'bank_transfer',
      authorizedByUserUuid: randomUUID(),
    });
    await app.services.shareholderOperations.recordDistributionPayment({
      platformDistributionUuid: distributionUuid,
      amount: '4000',
      paymentMethod: 'bank_transfer',
      authorizedByUserUuid: randomUUID(),
    });

    await expect(app.services.shareholderOperations.recordDistributionPayment({
      platformDistributionUuid: distributionUuid,
      amount: '1',
      paymentMethod: 'bank_transfer',
      authorizedByUserUuid: randomUUID(),
    })).rejects.toThrow('Payment exceeds approved entitlement');

    const totalPaid = app.database.sqlite.prepare('SELECT COALESCE(SUM(CAST(amount AS REAL)), 0) AS totalPaid FROM shareholder_payments WHERE platform_distribution_uuid = ?').get(distributionUuid) as { totalPaid: number };
    expect(totalPaid.totalPaid).toBe(10_000);
  });

  it('rejects loan repayments above outstanding balance', async () => {
    const app = await createShopApplication(testEnvironment);
    enableShareholdersModule(app.database.sqlite);

    const shareholderUuid = randomUUID();
    seedPlatformShareholder(app.database.sqlite, shareholderUuid, randomUUID());

    const loan = await app.services.shareholderOperations.recordLoan({
      shareholderUuid,
      amount: '300',
      authorizedByUserUuid: randomUUID(),
    });

    await app.services.shareholderOperations.repayLoan({
      loanUuid: loan.uuid,
      amount: '200',
      authorizedByUserUuid: randomUUID(),
    });

    await expect(app.services.shareholderOperations.repayLoan({
      loanUuid: loan.uuid,
      amount: '101',
      authorizedByUserUuid: randomUUID(),
    })).rejects.toThrow('Loan repayment exceeds outstanding balance');

    const outstanding = app.database.sqlite.prepare('SELECT outstanding_balance AS outstandingBalance FROM shareholder_loans WHERE uuid = ?').get(loan.uuid) as { outstandingBalance: string };
    expect(outstanding.outstandingBalance).toBe('100');
  });

  it('records approved reversals as append-only ledger entries', async () => {
    const app = await createShopApplication(testEnvironment);
    enableShareholdersModule(app.database.sqlite);

    const shareholderUuid = randomUUID();
    seedPlatformShareholder(app.database.sqlite, shareholderUuid, randomUUID());

    await app.services.shareholderOperations.recordCapitalContribution({
      shareholderUuid,
      amount: '750',
      authorizedByUserUuid: randomUUID(),
    });

    const original = app.database.sqlite.prepare(`
      SELECT uuid, amount
      FROM shareholder_account_transactions
      WHERE shareholder_uuid = ? AND transaction_type = 'capital_contribution'
      ORDER BY created_at DESC
      LIMIT 1
    `).get(shareholderUuid) as { uuid: string; amount: string };

    const beforeCount = (app.database.sqlite.prepare('SELECT COUNT(*) AS count FROM shareholder_account_transactions WHERE shareholder_uuid = ?').get(shareholderUuid) as { count: number }).count;
    const reversal = await app.services.shareholderOperations.reverseTransaction({
      transactionUuid: original.uuid,
      authorizedByUserUuid: randomUUID(),
      reason: 'Approved correction',
    });
    const afterCount = (app.database.sqlite.prepare('SELECT COUNT(*) AS count FROM shareholder_account_transactions WHERE shareholder_uuid = ?').get(shareholderUuid) as { count: number }).count;

    expect(afterCount).toBe(beforeCount + 1);
    expect(reversal.reversalOfUuid).toBe(original.uuid);

    const persistedOriginal = app.database.sqlite.prepare('SELECT uuid FROM shareholder_account_transactions WHERE uuid = ?').get(original.uuid) as { uuid: string } | undefined;
    expect(persistedOriginal?.uuid).toBe(original.uuid);

    await expect(app.services.shareholderOperations.reverseTransaction({
      transactionUuid: original.uuid,
      authorizedByUserUuid: randomUUID(),
      reason: 'Duplicate reversal',
    })).rejects.toThrow('This transaction already has an approved reversal');
  });
});
