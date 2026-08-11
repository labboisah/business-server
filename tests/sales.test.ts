import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createShopApplication } from '../src/services/application/shop-application';
import type { ShopEnvironment } from '../src/shared/environment';

const tempDir = join(tmpdir(), 'marketlens-shop-app-sales-tests');
const sqlitePath = join(tempDir, 'shop-test.sqlite');
const backupPath = join(tempDir, 'backups');
const exportPath = join(tempDir, 'exports');

const testEnvironment: ShopEnvironment = {
  SHOP_APP_ENV: 'test',
  SHOP_APP_LOG_LEVEL: 'debug',
  SHOP_LOCAL_API_HOST: '127.0.0.1',
  SHOP_LOCAL_API_PORT: 5012,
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
  LOCAL_BACKUP_PATH: backupPath,
  LOCAL_EXPORT_PATH: exportPath,
};

describe('Shop App sales', () => {
  beforeEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    mkdirSync(tempDir, { recursive: true });
    mkdirSync(backupPath, { recursive: true });
    mkdirSync(exportPath, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('is idempotent and records stock, payment, receipt, audit, and outbox effects atomically', async () => {
    const app = await createShopApplication(testEnvironment);

    const unit = app.services.products.createUnit({ code: 'PCS', name: 'Pieces', isBase: true });
    const product = app.services.products.createProduct({
      sku: 'SALE-001',
      name: 'Atomic Sale Product',
      baseUnitUuid: unit.uuid,
      defaultSalesUnitUuid: unit.uuid,
      active: true,
      retailPrice: '100',
      minSellingPrice: '80',
    });
    app.services.products.createProductUnit({ productUuid: product.uuid, unitUuid: unit.uuid, toBaseMultiplier: '1' });

    const warehouse = app.services.inventory.createWarehouse({ code: 'SALE-WH', name: 'Sales Warehouse' });
    app.services.inventory.createStock({ productUuid: product.uuid, warehouseUuid: warehouse.uuid, unitUuid: unit.uuid, quantity: '5' });

    const paymentMethod = await app.services.sales.createPaymentMethod({ code: 'CASH-SALE', name: 'Cash', type: 'cash' });
    const terminal = await app.services.cashier.createTerminal({ code: 'SALE-POS', name: 'Sales Counter' });
    const cashAccount = await app.services.cashier.createCashAccount({ code: 'SALE-TILL', name: 'Sales Till' });
    const shift = await app.services.cashier.openShift({ terminalUuid: terminal.uuid, cashAccountUuid: cashAccount.uuid, cashierUserUuid: randomUUID(), openingCash: '50' });

    const idempotencyKey = randomUUID();
    const sale = await app.services.sales.completeSale({
      idempotencyKey,
      shiftUuid: shift.uuid,
      warehouseUuid: warehouse.uuid,
      discountAmount: '10',
      receiptFormat: 'thermal',
      items: [{ productUuid: product.uuid, unitUuid: unit.uuid, quantity: '2', unitPrice: '100' }],
      payments: [{ paymentMethodUuid: paymentMethod.uuid, amount: '190', amountTendered: '200' }],
    });
    const repeated = await app.services.sales.completeSale({
      idempotencyKey,
      shiftUuid: shift.uuid,
      warehouseUuid: warehouse.uuid,
      discountAmount: '10',
      receiptFormat: 'thermal',
      items: [{ productUuid: product.uuid, unitUuid: unit.uuid, quantity: '2', unitPrice: '100' }],
      payments: [{ paymentMethodUuid: paymentMethod.uuid, amount: '190', amountTendered: '200' }],
    });

    expect(repeated.uuid).toBe(sale.uuid);
    expect((app.database.sqlite.prepare('SELECT quantity FROM stocks WHERE product_uuid = ? AND warehouse_uuid = ? AND unit_uuid = ?').get(product.uuid, warehouse.uuid, unit.uuid) as { quantity: string }).quantity).toBe('3.0');
    expect((app.database.sqlite.prepare('SELECT COUNT(*) AS count FROM receipts WHERE sale_uuid = ?').get(sale.uuid) as { count: number }).count).toBe(1);
    expect((app.database.sqlite.prepare('SELECT COUNT(*) AS count FROM cashier_shift_payments WHERE reference = ?').get(sale.uuid) as { count: number }).count).toBe(1);
    expect((app.database.sqlite.prepare("SELECT COUNT(*) AS count FROM stock_movements WHERE reference = ? AND movement_type = 'sale'").get(sale.uuid) as { count: number }).count).toBe(1);
    expect((app.database.sqlite.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'sale.completed' AND subject_uuid = ?").get(sale.uuid) as { count: number }).count).toBe(1);
    expect((app.database.sqlite.prepare('SELECT COUNT(*) AS count FROM sync_queue WHERE aggregate_uuid = ?').get(sale.uuid) as { count: number }).count).toBe(1);
    app.database.sqlite.close();
  });
});
