import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';

export const reportTypes = [
  'daily-sales',
  'sales-by-product',
  'sales-by-category',
  'sales-by-cashier',
  'payment-breakdown',
  'returns-and-cancellations',
  'inventory',
  'current-stock',
  'low-stock',
  'stock-movement',
  'damaged-stock',
  'expired-stock',
  'stock-count-variance',
  'purchases',
  'customer-debt',
  'supplier-balances',
  'expenses',
  'cashier-settlements',
  'payment-reconciliation',
  'service-revenue',
  'service-staff-performance',
  'services-by-staff',
  'direct-service-expenses',
  'revenue-allocations',
  'staff-earnings',
  'staff-settlements',
] as const;

export type LocalReportType = (typeof reportTypes)[number];
export type ReportFilters = {
  from: string;
  to: string;
  branchUuid?: string;
  userUuid?: string;
  productUuid?: string;
  customerUuid?: string;
  supplierUuid?: string;
  serviceUuid?: string;
};
type Row = Record<string, string | number | null>;

export class LocalReportingService {
  constructor(
    private readonly sqlite: Database,
    private readonly branchUuid: string,
    private readonly exportPath: string,
  ) {}

  dashboard(date = this.today()) {
    const filters = { from: `${date}T00:00:00.000Z`, to: `${date}T23:59:59.999Z` };
    const sales = this.total("SELECT COALESCE(SUM(CAST(total_amount AS REAL)), 0) AS total FROM sales WHERE status = 'completed' AND created_at BETWEEN ? AND ?", filters);
    const cost = this.total("SELECT COALESCE(SUM(CAST(si.quantity AS REAL) * CAST(p.cost_price AS REAL)), 0) AS total FROM sale_items si JOIN sales s ON s.uuid = si.sale_uuid JOIN products p ON p.uuid = si.product_uuid WHERE s.status = 'completed' AND s.created_at BETWEEN ? AND ?", filters);
    const expenses = this.total("SELECT COALESCE(SUM(CAST(amount AS REAL)), 0) AS total FROM expenses WHERE status = 'approved' AND created_at BETWEEN ? AND ?", filters);
    const serviceRevenue = this.total("SELECT COALESCE(SUM(CAST(amount AS REAL)), 0) AS total FROM service_payments WHERE created_at BETWEEN ? AND ?", filters);
    const paymentBreakdown = this.rows("SELECT pm.name AS paymentMethod, COALESCE(SUM(CAST(sp.amount AS REAL)), 0) AS amount FROM sale_payments sp JOIN sales s ON s.uuid = sp.sale_uuid JOIN payment_methods pm ON pm.uuid = sp.payment_method_uuid WHERE s.status = 'completed' AND s.created_at BETWEEN ? AND ? GROUP BY pm.uuid, pm.name ORDER BY amount DESC", filters);
    const grossProfit = sales - cost;
    const stockValue = this.total('SELECT COALESCE(SUM(CAST(st.quantity AS REAL) * CAST(p.cost_price AS REAL)), 0) AS total FROM stocks st JOIN products p ON p.uuid = st.product_uuid');

    return {
      date,
      todaySales: sales,
      paymentBreakdown,
      expenses,
      grossProfit,
      estimatedNetProfit: grossProfit + serviceRevenue - expenses,
      customerDebt: this.total('SELECT COALESCE(SUM(CAST(current_balance AS REAL)), 0) AS total FROM customer_accounts'),
      supplierBalance: this.total('SELECT COALESCE(SUM(CAST(current_balance AS REAL)), 0) AS total FROM supplier_accounts'),
      stockValue,
      lowStockCount: this.count('SELECT COUNT(*) AS count FROM stocks st JOIN products p ON p.uuid = st.product_uuid WHERE CAST(st.quantity AS REAL) <= CAST(COALESCE(p.reorder_level, 0) AS REAL)'),
      openCashierShifts: this.count("SELECT COUNT(*) AS count FROM cashier_shifts WHERE status = 'open'"),
      cashierShortages: this.total("SELECT COALESCE(SUM(ABS(CAST(variance AS REAL))), 0) AS total FROM cashier_settlements WHERE CAST(variance AS REAL) < 0"),
      servicesInProgress: this.count("SELECT COUNT(*) AS count FROM service_orders WHERE status IN ('pending', 'assigned', 'in_progress')"),
      serviceRevenue,
      pendingStaffEarnings: this.total("SELECT COALESCE(SUM(CAST(amount AS REAL)), 0) AS total FROM service_revenue_allocations WHERE component_type = 'staff' AND status = 'pending'"),
      lastPlatformSynchronization: (this.sqlite.prepare("SELECT updated_at AS value FROM sync_queue WHERE status = 'completed' ORDER BY updated_at DESC LIMIT 1").get() as { value: string } | undefined)?.value ?? null,
      authorizedClientApps: this.count("SELECT COUNT(*) AS count FROM devices WHERE kind = 'client_app' AND status IN ('authorized', 'paired')"),
    };
  }

  staffPerformance(filters: ReportFilters) {
    this.assertBranch(filters.branchUuid);
    const range = this.range(filters);
    const staff = this.rows(`
      SELECT u.uuid AS staffUserUuid, u.display_name AS staffName,
        COUNT(DISTINCT s.uuid) AS transactionCount,
        COALESCE(SUM(CASE WHEN s.status = 'completed' THEN CAST(s.total_amount AS REAL) ELSE 0 END), 0) AS salesValue,
        COALESCE(SUM(CAST(sd.amount AS REAL)), 0) AS discounts,
        COALESCE((SELECT SUM(CAST(sr.refund_amount AS REAL)) FROM sale_returns sr WHERE sr.sale_uuid IN (SELECT uuid FROM sales WHERE shift_uuid IN (SELECT uuid FROM cashier_shifts WHERE cashier_user_uuid = u.uuid)) AND sr.created_at BETWEEN ? AND ?), 0) AS returns,
        COALESCE((SELECT COUNT(*) FROM sale_cancellations sc JOIN sales cancelled ON cancelled.uuid = sc.sale_uuid JOIN cashier_shifts cancelled_shift ON cancelled_shift.uuid = cancelled.shift_uuid WHERE cancelled_shift.cashier_user_uuid = u.uuid AND sc.created_at BETWEEN ? AND ?), 0) AS cancellations,
        COALESCE(SUM(CASE WHEN cs.status = 'closed' THEN CAST(cs.expected_cash AS REAL) ELSE 0 END), 0) AS expectedCash,
        COALESCE(SUM(CASE WHEN cs.status = 'closed' THEN CAST(cs.actual_cash AS REAL) ELSE 0 END), 0) AS actualCash,
        COALESCE(SUM(CASE WHEN cs.status = 'closed' THEN CAST(cs.variance AS REAL) ELSE 0 END), 0) AS cashVariance,
        COALESCE((SELECT COUNT(*) FROM service_staff_assignments ssa WHERE ssa.staff_user_uuid = u.uuid), 0) AS servicesAssigned,
        COALESCE((SELECT COUNT(*) FROM service_staff_assignments ssa JOIN service_order_items soi ON soi.uuid = ssa.order_item_uuid JOIN service_orders so ON so.uuid = soi.order_uuid WHERE ssa.staff_user_uuid = u.uuid AND so.status = 'completed' AND so.completed_at BETWEEN ? AND ?), 0) AS servicesCompleted,
        COALESCE((SELECT COUNT(*) FROM service_staff_assignments ssa JOIN service_order_items soi ON soi.uuid = ssa.order_item_uuid JOIN service_orders so ON so.uuid = soi.order_uuid WHERE ssa.staff_user_uuid = u.uuid AND so.status IN ('cancelled', 'refunded') AND so.created_at BETWEEN ? AND ?), 0) AS servicesCancelled,
        COALESCE((SELECT SUM(CAST(sp.amount AS REAL)) FROM service_staff_assignments ssa JOIN service_order_items soi ON soi.uuid = ssa.order_item_uuid JOIN service_payments sp ON sp.order_uuid = soi.order_uuid WHERE ssa.staff_user_uuid = u.uuid AND sp.created_at BETWEEN ? AND ?), 0) AS serviceRevenue,
        COALESCE((SELECT SUM(CAST(se.amount AS REAL)) FROM service_staff_assignments ssa JOIN service_order_items soi ON soi.uuid = ssa.order_item_uuid JOIN service_expenses se ON se.order_uuid = soi.order_uuid WHERE ssa.staff_user_uuid = u.uuid AND se.created_at BETWEEN ? AND ?), 0) AS directServiceExpenses,
        COALESCE((SELECT SUM(CAST(sra.amount AS REAL)) FROM service_revenue_allocations sra WHERE sra.staff_user_uuid = u.uuid AND sra.component_type = 'staff' AND sra.created_at BETWEEN ? AND ?), 0) AS staffShareEarned,
        COALESCE((SELECT SUM(CAST(sra.amount AS REAL)) FROM service_revenue_allocations sra WHERE sra.staff_user_uuid = u.uuid AND sra.component_type = 'staff' AND sra.status = 'approved' AND sra.created_at BETWEEN ? AND ?), 0) AS staffShareApproved,
        COALESCE((SELECT SUM(CAST(ss.amount AS REAL)) FROM staff_settlements ss WHERE ss.staff_user_uuid = u.uuid AND ss.status = 'completed' AND ss.created_at BETWEEN ? AND ?), 0) AS staffShareSettled,
        COALESCE((SELECT current_balance FROM staff_earning_accounts sea WHERE sea.staff_user_uuid = u.uuid), 0) AS outstandingEarnings,
        COALESCE((SELECT s.name FROM service_staff_assignments ssa JOIN service_order_items soi ON soi.uuid = ssa.order_item_uuid JOIN services s ON s.uuid = soi.service_uuid WHERE ssa.staff_user_uuid = u.uuid GROUP BY s.uuid, s.name ORDER BY COUNT(*) DESC LIMIT 1), '') AS mostRenderedService
      FROM users u
      LEFT JOIN cashier_shifts cs ON cs.cashier_user_uuid = u.uuid AND cs.opened_at BETWEEN ? AND ?
      LEFT JOIN sales s ON s.shift_uuid = cs.uuid AND s.created_at BETWEEN ? AND ?
      LEFT JOIN sale_discounts sd ON sd.sale_uuid = s.uuid
      GROUP BY u.uuid, u.display_name
      HAVING transactionCount > 0 OR servicesAssigned > 0 OR outstandingEarnings <> 0
      ORDER BY salesValue DESC, serviceRevenue DESC`, [
      range.from, range.to, range.from, range.to, range.from, range.to, range.from, range.to, range.from, range.to, range.from, range.to, range.from, range.to, range.from, range.to, range.from, range.to, range.from, range.to, range.from, range.to, range.from, range.to,
    ]);

    return staff.map((row) => ({ ...row, indicators: this.indicators(row) }));
  }

  report(type: LocalReportType, filters: ReportFilters): Row[] {
    this.assertBranch(filters.branchUuid);
    const range = this.range(filters);
    const queries: Record<LocalReportType, { sql: string; params?: unknown[] }> = {
      'daily-sales': {
        sql: `
          SELECT
            substr(s.created_at, 1, 10) AS date,
            COUNT(*) AS transactionCount,
            SUM(CAST(s.total_amount AS REAL)) AS salesValue,
            SUM(CAST(s.discount_amount AS REAL)) AS discounts
          FROM sales s
          JOIN cashier_shifts cs ON cs.uuid = s.shift_uuid
          WHERE s.status = 'completed'
            AND s.created_at BETWEEN ? AND ?
            AND (? IS NULL OR cs.cashier_user_uuid = ?)
            AND (? IS NULL OR s.customer_uuid = ?)
          GROUP BY date
          ORDER BY date
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null, filters.customerUuid ?? null, filters.customerUuid ?? null],
      },
      'sales-by-product': {
        sql: `
          SELECT
            p.uuid AS productUuid,
            p.sku,
            p.name AS product,
            SUM(CAST(si.quantity AS REAL)) AS quantity,
            SUM(CAST(si.line_total AS REAL)) AS salesValue
          FROM sale_items si
          JOIN sales s ON s.uuid = si.sale_uuid
          JOIN products p ON p.uuid = si.product_uuid
          JOIN cashier_shifts cs ON cs.uuid = s.shift_uuid
          WHERE s.status = 'completed'
            AND s.created_at BETWEEN ? AND ?
            AND (? IS NULL OR cs.cashier_user_uuid = ?)
            AND (? IS NULL OR s.customer_uuid = ?)
            AND (? IS NULL OR p.uuid = ?)
          GROUP BY p.uuid, p.sku, p.name
          ORDER BY salesValue DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null, filters.customerUuid ?? null, filters.customerUuid ?? null, filters.productUuid ?? null, filters.productUuid ?? null],
      },
      'sales-by-category': {
        sql: `
          SELECT
            COALESCE(pc.name, 'Uncategorized') AS category,
            SUM(CAST(si.line_total AS REAL)) AS salesValue
          FROM sale_items si
          JOIN sales s ON s.uuid = si.sale_uuid
          JOIN products p ON p.uuid = si.product_uuid
          JOIN cashier_shifts cs ON cs.uuid = s.shift_uuid
          LEFT JOIN product_categories pc ON pc.uuid = p.category_uuid
          WHERE s.status = 'completed'
            AND s.created_at BETWEEN ? AND ?
            AND (? IS NULL OR cs.cashier_user_uuid = ?)
            AND (? IS NULL OR s.customer_uuid = ?)
            AND (? IS NULL OR p.uuid = ?)
          GROUP BY pc.uuid, pc.name
          ORDER BY salesValue DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null, filters.customerUuid ?? null, filters.customerUuid ?? null, filters.productUuid ?? null, filters.productUuid ?? null],
      },
      'sales-by-cashier': {
        sql: `
          SELECT
            u.uuid AS cashierUserUuid,
            u.display_name AS cashier,
            COUNT(s.uuid) AS transactionCount,
            SUM(CAST(s.total_amount AS REAL)) AS salesValue
          FROM sales s
          JOIN cashier_shifts cs ON cs.uuid = s.shift_uuid
          JOIN users u ON u.uuid = cs.cashier_user_uuid
          WHERE s.status = 'completed'
            AND s.created_at BETWEEN ? AND ?
            AND (? IS NULL OR u.uuid = ?)
            AND (? IS NULL OR s.customer_uuid = ?)
          GROUP BY u.uuid, u.display_name
          ORDER BY salesValue DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null, filters.customerUuid ?? null, filters.customerUuid ?? null],
      },
      'payment-breakdown': {
        sql: `
          SELECT
            pm.name AS paymentMethod,
            SUM(CAST(sp.amount AS REAL)) AS amount
          FROM sale_payments sp
          JOIN sales s ON s.uuid = sp.sale_uuid
          JOIN payment_methods pm ON pm.uuid = sp.payment_method_uuid
          JOIN cashier_shifts cs ON cs.uuid = s.shift_uuid
          WHERE s.status = 'completed'
            AND s.created_at BETWEEN ? AND ?
            AND (? IS NULL OR cs.cashier_user_uuid = ?)
            AND (? IS NULL OR s.customer_uuid = ?)
          GROUP BY pm.uuid, pm.name
          ORDER BY amount DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null, filters.customerUuid ?? null, filters.customerUuid ?? null],
      },
      'returns-and-cancellations': {
        sql: `
          SELECT
            'sale_return' AS recordType,
            sr.uuid AS recordUuid,
            s.sale_number AS saleNumber,
            sr.status,
            sr.reason,
            sr.refund_amount AS amount,
            sr.created_at AS date
          FROM sale_returns sr
          JOIN sales s ON s.uuid = sr.sale_uuid
          WHERE sr.created_at BETWEEN ? AND ?
            AND (? IS NULL OR s.customer_uuid = ?)

          UNION ALL

          SELECT
            'sale_cancellation' AS recordType,
            sc.uuid AS recordUuid,
            s.sale_number AS saleNumber,
            COALESCE(sc.approval_state, 'pending') AS status,
            sc.reason,
            s.total_amount AS amount,
            sc.created_at AS date
          FROM sale_cancellations sc
          JOIN sales s ON s.uuid = sc.sale_uuid
          WHERE sc.created_at BETWEEN ? AND ?
            AND (? IS NULL OR s.customer_uuid = ?)

          ORDER BY date DESC
        `,
        params: [range.from, range.to, filters.customerUuid ?? null, filters.customerUuid ?? null, range.from, range.to, filters.customerUuid ?? null, filters.customerUuid ?? null],
      },
      inventory: {
        sql: `
          SELECT
            p.uuid AS productUuid,
            p.sku,
            p.name AS product,
            SUM(CAST(st.quantity AS REAL)) AS quantity,
            SUM(CAST(st.quantity AS REAL) * CAST(p.cost_price AS REAL)) AS stockValue,
            p.reorder_level AS reorderLevel
          FROM stocks st
          JOIN products p ON p.uuid = st.product_uuid
          WHERE (? IS NULL OR p.uuid = ?)
          GROUP BY p.uuid, p.sku, p.name, p.reorder_level
          ORDER BY p.name
        `,
        params: [filters.productUuid ?? null, filters.productUuid ?? null],
      },
      'current-stock': {
        sql: `
          SELECT
            p.uuid AS productUuid,
            p.sku,
            p.name AS product,
            SUM(CAST(st.quantity AS REAL)) AS quantity,
            SUM(CAST(st.quantity AS REAL) * CAST(p.cost_price AS REAL)) AS stockValue,
            p.reorder_level AS reorderLevel
          FROM stocks st
          JOIN products p ON p.uuid = st.product_uuid
          WHERE (? IS NULL OR p.uuid = ?)
          GROUP BY p.uuid, p.sku, p.name, p.reorder_level
          ORDER BY p.name
        `,
        params: [filters.productUuid ?? null, filters.productUuid ?? null],
      },
      'low-stock': {
        sql: `
          SELECT
            p.uuid AS productUuid,
            p.sku,
            p.name AS product,
            SUM(CAST(st.quantity AS REAL)) AS quantity,
            p.reorder_level AS reorderLevel
          FROM stocks st
          JOIN products p ON p.uuid = st.product_uuid
          WHERE (? IS NULL OR p.uuid = ?)
          GROUP BY p.uuid, p.sku, p.name, p.reorder_level
          HAVING SUM(CAST(st.quantity AS REAL)) <= CAST(COALESCE(p.reorder_level, 0) AS REAL)
          ORDER BY quantity ASC
        `,
        params: [filters.productUuid ?? null, filters.productUuid ?? null],
      },
      'stock-movement': {
        sql: `
          SELECT
            sm.created_at AS date,
            sm.movement_type AS movementType,
            p.uuid AS productUuid,
            p.name AS product,
            sm.quantity_base AS quantity,
            sm.reference
          FROM stock_movements sm
          JOIN products p ON p.uuid = sm.product_uuid
          WHERE sm.created_at BETWEEN ? AND ?
            AND (? IS NULL OR p.uuid = ?)
          ORDER BY sm.created_at DESC
        `,
        params: [range.from, range.to, filters.productUuid ?? null, filters.productUuid ?? null],
      },
      'damaged-stock': {
        sql: `
          SELECT
            sm.created_at AS date,
            p.uuid AS productUuid,
            p.name AS product,
            sm.quantity_base AS quantity,
            sm.movement_type AS movementType,
            sm.reference
          FROM stock_movements sm
          JOIN products p ON p.uuid = sm.product_uuid
          WHERE sm.created_at BETWEEN ? AND ?
            AND sm.movement_type IN ('damage', 'damaged', 'stock_adjustment_decrease')
            AND (? IS NULL OR p.uuid = ?)
          ORDER BY sm.created_at DESC
        `,
        params: [range.from, range.to, filters.productUuid ?? null, filters.productUuid ?? null],
      },
      'expired-stock': {
        sql: `
          SELECT
            pi.product_uuid AS productUuid,
            p.sku,
            p.name AS product,
            pi.expiry_date AS expiryDate,
            SUM(CAST(pi.quantity AS REAL) - CAST(pi.received_quantity AS REAL)) AS pendingQuantity
          FROM purchase_items pi
          JOIN products p ON p.uuid = pi.product_uuid
          WHERE pi.expiry_date IS NOT NULL
            AND date(pi.expiry_date) <= date(?)
            AND (? IS NULL OR p.uuid = ?)
          GROUP BY pi.product_uuid, p.sku, p.name, pi.expiry_date
          ORDER BY pi.expiry_date ASC
        `,
        params: [filters.to, filters.productUuid ?? null, filters.productUuid ?? null],
      },
      'stock-count-variance': {
        sql: `
          SELECT
            scs.uuid AS stockCountSessionUuid,
            scs.created_at AS date,
            scs.status,
            scs.approval_state AS approvalState,
            SUM(CAST(sci.variance_quantity AS REAL)) AS netVariance,
            SUM(ABS(CAST(sci.variance_quantity AS REAL))) AS absoluteVariance
          FROM stock_count_sessions scs
          JOIN stock_count_items sci ON sci.session_uuid = scs.uuid
          WHERE scs.created_at BETWEEN ? AND ?
          GROUP BY scs.uuid, scs.created_at, scs.status, scs.approval_state
          ORDER BY scs.created_at DESC
        `,
        params: [range.from, range.to],
      },
      purchases: {
        sql: `
          SELECT
            p.uuid AS purchaseUuid,
            p.invoice_number AS invoiceNumber,
            s.uuid AS supplierUuid,
            s.name AS supplier,
            p.status,
            p.total_amount AS totalAmount,
            p.amount_paid AS amountPaid,
            p.created_at AS date
          FROM purchases p
          JOIN suppliers s ON s.uuid = p.supplier_uuid
          WHERE p.created_at BETWEEN ? AND ?
            AND (? IS NULL OR s.uuid = ?)
          ORDER BY p.created_at DESC
        `,
        params: [range.from, range.to, filters.supplierUuid ?? null, filters.supplierUuid ?? null],
      },
      'customer-debt': {
        sql: `
          SELECT
            c.uuid AS customerUuid,
            c.code,
            c.name AS customer,
            ca.current_balance AS balance
          FROM customer_accounts ca
          JOIN customers c ON c.uuid = ca.customer_uuid
          WHERE CAST(ca.current_balance AS REAL) <> 0
            AND (? IS NULL OR c.uuid = ?)
          ORDER BY CAST(ca.current_balance AS REAL) DESC
        `,
        params: [filters.customerUuid ?? null, filters.customerUuid ?? null],
      },
      'supplier-balances': {
        sql: `
          SELECT
            s.uuid AS supplierUuid,
            s.code,
            s.name AS supplier,
            sa.current_balance AS balance
          FROM supplier_accounts sa
          JOIN suppliers s ON s.uuid = sa.supplier_uuid
          WHERE CAST(sa.current_balance AS REAL) <> 0
            AND (? IS NULL OR s.uuid = ?)
          ORDER BY CAST(sa.current_balance AS REAL) DESC
        `,
        params: [filters.supplierUuid ?? null, filters.supplierUuid ?? null],
      },
      expenses: {
        sql: `
          SELECT
            e.created_at AS date,
            ec.name AS category,
            e.created_by_user_uuid AS requesterUserUuid,
            e.created_by_name AS requester,
            e.description,
            e.amount,
            e.payment_method AS paymentMethod,
            e.status
          FROM expenses e
          JOIN expense_categories ec ON ec.uuid = e.category_uuid
          WHERE e.created_at BETWEEN ? AND ?
            AND (? IS NULL OR e.created_by_user_uuid = ?)
          ORDER BY e.created_at DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null],
      },
      'cashier-settlements': {
        sql: `
          SELECT
            u.uuid AS cashierUserUuid,
            u.display_name AS cashier,
            cs.opened_at,
            cs.closed_at,
            st.expected_cash AS expectedCash,
            st.actual_cash AS actualCash,
            st.variance,
            st.status
          FROM cashier_settlements st
          JOIN cashier_shifts cs ON cs.uuid = st.shift_uuid
          JOIN users u ON u.uuid = cs.cashier_user_uuid
          WHERE st.created_at BETWEEN ? AND ?
            AND (? IS NULL OR u.uuid = ?)
          ORDER BY st.created_at DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null],
      },
      'payment-reconciliation': {
        sql: `
          SELECT
            paymentMethod,
            SUM(salesAmount) AS salesAmount,
            SUM(serviceAmount) AS serviceAmount,
            SUM(totalAmount) AS totalAmount
          FROM (
            SELECT
              pm.name AS paymentMethod,
              CAST(sp.amount AS REAL) AS salesAmount,
              0.0 AS serviceAmount,
              CAST(sp.amount AS REAL) AS totalAmount
            FROM sale_payments sp
            JOIN sales s ON s.uuid = sp.sale_uuid
            JOIN payment_methods pm ON pm.uuid = sp.payment_method_uuid
            WHERE s.status = 'completed' AND s.created_at BETWEEN ? AND ?

            UNION ALL

            SELECT
              ssp.payment_method AS paymentMethod,
              0.0 AS salesAmount,
              CAST(ssp.amount AS REAL) AS serviceAmount,
              CAST(ssp.amount AS REAL) AS totalAmount
            FROM service_payments ssp
            WHERE ssp.created_at BETWEEN ? AND ?
          ) grouped
          GROUP BY paymentMethod
          ORDER BY totalAmount DESC
        `,
        params: [range.from, range.to, range.from, range.to],
      },
      'service-revenue': {
        sql: `
          SELECT
            so.uuid AS orderUuid,
            so.order_number AS orderNumber,
            so.status,
            SUM(CAST(sp.amount AS REAL)) AS revenue,
            SUM(CAST(se.amount AS REAL)) AS directExpenses
          FROM service_orders so
          LEFT JOIN service_payments sp ON sp.order_uuid = so.uuid
          LEFT JOIN service_expenses se ON se.order_uuid = so.uuid
          WHERE so.created_at BETWEEN ? AND ?
            AND (? IS NULL OR so.customer_uuid = ?)
          GROUP BY so.uuid, so.order_number, so.status
          ORDER BY revenue DESC
        `,
        params: [range.from, range.to, filters.customerUuid ?? null, filters.customerUuid ?? null],
      },
      'service-staff-performance': {
        sql: `
          SELECT
            u.uuid AS staffUserUuid,
            u.display_name AS staff,
            COUNT(DISTINCT ssa.order_item_uuid) AS servicesAssigned,
            SUM(CASE WHEN so.status = 'completed' THEN 1 ELSE 0 END) AS servicesCompleted,
            SUM(CASE WHEN so.status IN ('cancelled', 'refunded') THEN 1 ELSE 0 END) AS servicesCancelled
          FROM service_staff_assignments ssa
          JOIN users u ON u.uuid = ssa.staff_user_uuid
          JOIN service_order_items soi ON soi.uuid = ssa.order_item_uuid
          JOIN service_orders so ON so.uuid = soi.order_uuid
          WHERE so.created_at BETWEEN ? AND ?
            AND (? IS NULL OR u.uuid = ?)
            AND (? IS NULL OR soi.service_uuid = ?)
          GROUP BY u.uuid, u.display_name
          ORDER BY servicesCompleted DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null, filters.serviceUuid ?? null, filters.serviceUuid ?? null],
      },
      'services-by-staff': {
        sql: `
          SELECT
            u.uuid AS staffUserUuid,
            u.display_name AS staff,
            s.uuid AS serviceUuid,
            s.name AS service,
            COUNT(*) AS serviceCount,
            SUM(CAST(soi.line_total AS REAL)) AS billedAmount
          FROM service_staff_assignments ssa
          JOIN users u ON u.uuid = ssa.staff_user_uuid
          JOIN service_order_items soi ON soi.uuid = ssa.order_item_uuid
          JOIN services s ON s.uuid = soi.service_uuid
          JOIN service_orders so ON so.uuid = soi.order_uuid
          WHERE so.created_at BETWEEN ? AND ?
            AND (? IS NULL OR u.uuid = ?)
            AND (? IS NULL OR s.uuid = ?)
          GROUP BY u.uuid, u.display_name, s.uuid, s.name
          ORDER BY billedAmount DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null, filters.serviceUuid ?? null, filters.serviceUuid ?? null],
      },
      'direct-service-expenses': {
        sql: `
          SELECT
            se.created_at AS date,
            so.order_number AS orderNumber,
            s.uuid AS serviceUuid,
            s.name AS service,
            se.category,
            se.description,
            se.amount,
            se.paid_by AS paidBy,
            se.payment_method AS paymentMethod,
            se.approval_status AS approvalStatus
          FROM service_expenses se
          JOIN service_orders so ON so.uuid = se.order_uuid
          LEFT JOIN service_order_items soi ON soi.order_uuid = so.uuid
          LEFT JOIN services s ON s.uuid = soi.service_uuid
          WHERE se.created_at BETWEEN ? AND ?
            AND (? IS NULL OR s.uuid = ?)
          ORDER BY se.created_at DESC
        `,
        params: [range.from, range.to, filters.serviceUuid ?? null, filters.serviceUuid ?? null],
      },
      'revenue-allocations': {
        sql: `
          SELECT
            sra.created_at AS date,
            so.order_number AS orderNumber,
            s.uuid AS serviceUuid,
            s.name AS service,
            sra.component_type AS componentType,
            u.display_name AS staff,
            sra.amount,
            sra.status
          FROM service_revenue_allocations sra
          JOIN service_orders so ON so.uuid = sra.order_uuid
          LEFT JOIN users u ON u.uuid = sra.staff_user_uuid
          LEFT JOIN service_order_items soi ON soi.order_uuid = so.uuid
          LEFT JOIN services s ON s.uuid = soi.service_uuid
          WHERE sra.created_at BETWEEN ? AND ?
            AND (? IS NULL OR u.uuid = ?)
            AND (? IS NULL OR s.uuid = ?)
          ORDER BY sra.created_at DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null, filters.serviceUuid ?? null, filters.serviceUuid ?? null],
      },
      'staff-earnings': {
        sql: `
          SELECT
            u.uuid AS staffUserUuid,
            u.display_name AS staff,
            sea.current_balance AS outstandingBalance
          FROM staff_earning_accounts sea
          JOIN users u ON u.uuid = sea.staff_user_uuid
          WHERE (? IS NULL OR u.uuid = ?)
          ORDER BY CAST(sea.current_balance AS REAL) DESC
        `,
        params: [filters.userUuid ?? null, filters.userUuid ?? null],
      },
      'staff-settlements': {
        sql: `
          SELECT
            ss.created_at AS date,
            u.uuid AS staffUserUuid,
            u.display_name AS staff,
            ss.amount,
            ss.status
          FROM staff_settlements ss
          JOIN users u ON u.uuid = ss.staff_user_uuid
          WHERE ss.created_at BETWEEN ? AND ?
            AND (? IS NULL OR u.uuid = ?)
          ORDER BY ss.created_at DESC
        `,
        params: [range.from, range.to, filters.userUuid ?? null, filters.userUuid ?? null],
      },
    };
    const query = queries[type];
    return this.rows(query.sql, query.params ?? []);
  }

  refreshDailySummary(date = this.today()) {
    const dashboard = this.dashboard(date);
    const now = new Date().toISOString();
    this.sqlite.prepare(`INSERT INTO daily_report_summaries (uuid, branch_uuid, report_date, sales_total, expenses_total, gross_profit, net_profit, payment_breakdown_json, generated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(branch_uuid, report_date) DO UPDATE SET sales_total = excluded.sales_total, expenses_total = excluded.expenses_total, gross_profit = excluded.gross_profit, net_profit = excluded.net_profit, payment_breakdown_json = excluded.payment_breakdown_json, generated_at = excluded.generated_at`)
      .run(randomUUID(), this.branchUuid, date, String(dashboard.todaySales), String(dashboard.expenses), String(dashboard.grossProfit), String(dashboard.estimatedNetProfit), JSON.stringify(dashboard.paymentBreakdown), now);
    return dashboard;
  }

  createReportJob(type: LocalReportType, filters: ReportFilters, format: 'csv' | 'pdf', requestedByUserUuid: string) {
    this.assertBranch(filters.branchUuid);
    const job = { uuid: randomUUID(), type, filters, format, requestedByUserUuid };
    this.sqlite.prepare('INSERT INTO report_jobs (uuid, report_type, requested_by_user_uuid, filters_json, format, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(job.uuid, type, requestedByUserUuid, JSON.stringify(filters), format, 'queued', new Date().toISOString());
    return job;
  }

  processReportJob(jobUuid: string) {
    const job = this.sqlite.prepare("SELECT report_type AS type, filters_json AS filters, format FROM report_jobs WHERE uuid = ? AND status = 'queued'").get(jobUuid) as { type: LocalReportType; filters: string; format: 'csv' | 'pdf' } | undefined;
    if (!job) throw new Error('Queued report job was not found');
    this.sqlite.prepare("UPDATE report_jobs SET status = 'processing' WHERE uuid = ?").run(jobUuid);
    try {
      const rows = this.report(job.type, JSON.parse(job.filters) as ReportFilters);
      if (job.format === 'pdf') throw new Error('PDF export foundation is registered; a PDF renderer must be configured before this report can be generated.');
      mkdirSync(this.exportPath, { recursive: true });
      const path = join(this.exportPath, `${job.type}-${jobUuid}.csv`);
      writeFileSync(path, this.toCsv(rows), 'utf8');
      this.sqlite.prepare("UPDATE report_jobs SET status = 'completed', result_path = ?, completed_at = ? WHERE uuid = ?").run(path, new Date().toISOString(), jobUuid);
      return { jobUuid, path };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Report processing failed';
      this.sqlite.prepare("UPDATE report_jobs SET status = 'failed', error_message = ?, completed_at = ? WHERE uuid = ?").run(message, new Date().toISOString(), jobUuid);
      throw error;
    }
  }

  private range(filters: ReportFilters) { return { from: `${filters.from}T00:00:00.000Z`, to: `${filters.to}T23:59:59.999Z` }; }
  private today() { return new Date().toISOString().slice(0, 10); }
  private assertBranch(branchUuid: string | undefined) { if (branchUuid && branchUuid !== this.branchUuid) throw new Error('This Shop App can only report on its configured branch'); }
  private rows(sql: string, params: unknown[] | { from: string; to: string } = []): Row[] { const values = Array.isArray(params) ? params : [params.from, params.to]; return this.sqlite.prepare(sql).all(...values) as Row[]; }
  private total(sql: string, filters?: { from: string; to: string }) { const row = this.sqlite.prepare(sql).get(...(filters ? [filters.from, filters.to] : [])) as { total: number }; return row.total; }
  private count(sql: string) { return (this.sqlite.prepare(sql).get() as { count: number }).count; }
  private indicators(row: Row) { const variance = Number(row.cashVariance ?? 0); return [variance < 0 ? 'Requires review' : null, Number(row.discounts ?? 0) > Number(row.salesValue ?? 0) * 0.15 ? 'Higher than usual' : null, Number(row.transactionCount ?? 0) === 0 ? 'Lower than expected' : null, Math.abs(variance) > Number(row.expectedCash ?? 0) * 0.05 ? 'Outside expected range' : null].filter((indicator): indicator is string => indicator !== null); }
  private toCsv(rows: Row[]) { if (rows.length === 0) return ''; const headers = Object.keys(rows[0]); const escape = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`; return [headers.map(escape).join(','), ...rows.map((row) => headers.map((header) => escape(row[header])).join(','))].join('\n'); }
}