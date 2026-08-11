import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Server as SocketServer } from 'socket.io';
import type { ShopApplication } from '../../services/application/shop-application';
import { verifyAccessToken } from '../../services/security/token-service';
import { socketEvents } from '../socket-events';

type UnifiedApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';

type HistoryItem = {
  status: UnifiedApprovalStatus;
  actorUserUuid: string | null;
  actorName: string | null;
  reason: string | null;
  at: string;
};

type UnifiedApprovalRow = {
  approvalKey: string;
  requestType: string;
  requester: { userUuid: string | null; name: string | null };
  amount: string | null;
  reason: string | null;
  date: string;
  relatedRecord: { entity: string; uuid: string; reference: string | null };
  approvalHistory: HistoryItem[];
  status: UnifiedApprovalStatus;
};

const listQuerySchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'expired']).optional(),
  type: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

const approveSchema = z.object({ approvedByUserUuid: z.string().uuid() });
const rejectSchema = z.object({ rejectedByUserUuid: z.string().uuid(), reason: z.string().optional() });
const cancelSchema = z.object({ cancelledByUserUuid: z.string().uuid(), reason: z.string().optional() });

function parseBearer(header?: string): string | null {
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }

  return header.slice('Bearer '.length);
}

function normalizeStatus(status: string | null | undefined): UnifiedApprovalStatus {
  const value = String(status ?? '').toLowerCase();
  if (['pending', 'pending_approval', 'submitted', 'draft', 'in_progress', 'assigned'].includes(value)) return 'pending';
  if (['approved', 'completed', 'refunded', 'received', 'paid', 'partially_paid'].includes(value)) return 'approved';
  if (value === 'rejected') return 'rejected';
  if (['cancelled', 'canceled'].includes(value)) return 'cancelled';
  if (value === 'expired') return 'expired';
  return 'pending';
}

async function authorizeApprovalRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  app: ShopApplication,
  permissions: string[],
): Promise<{ userUuid: string; deviceUuid: string } | undefined> {
  const token = parseBearer(request.headers.authorization as string | undefined);
  const deviceUuid = String(request.headers['x-marketlens-device-uuid'] ?? '').trim();

  if (!token || !deviceUuid) {
    reply.code(401).send({ success: false, error: { code: 'AUTHENTICATION_REQUIRED', message: 'A valid workstation session is required' } });
    return undefined;
  }

  const payload = verifyAccessToken(token, app.environment.SHOP_JWT_SECRET);
  const userUuid = typeof payload?.sub === 'string' ? payload.sub : undefined;
  const sessionUuid = typeof payload?.session === 'string' ? payload.session : undefined;

  if (!userUuid || !sessionUuid) {
    reply.code(401).send({ success: false, error: { code: 'AUTHENTICATION_REQUIRED', message: 'A valid workstation session is required' } });
    return undefined;
  }

  const session = app.services.sessions.findByUuid(sessionUuid);
  if (!session || session.revokedAt || session.deviceUuid !== deviceUuid) {
    reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'This device is not authorized for approvals' } });
    return undefined;
  }

  const user = await app.services.users.findByUuid(userUuid);
  if (!user || user.status !== 'active') {
    reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'This account cannot operate approvals' } });
    return undefined;
  }

  const allowed = app.database.sqlite.prepare(`
    SELECT 1
    FROM user_roles ur
    JOIN roles r ON r.uuid = ur.role_uuid
    LEFT JOIN role_permissions rp ON rp.role_uuid = r.uuid
    LEFT JOIN permissions p ON p.uuid = rp.permission_uuid
    WHERE ur.user_uuid = ? AND (p.key IN (${permissions.map(() => '?').join(', ')}) OR r.name IN ('Owner', 'Administrator'))
    LIMIT 1
  `).get(userUuid, ...permissions);

  if (!allowed) {
    reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'You are not permitted to use the approval center' } });
    return undefined;
  }

  const device = app.services.clientDevices.findByUuid(deviceUuid);
  if (!device || device.status !== 'authorized') {
    reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'This workstation device is not authorized' } });
    return undefined;
  }

  return { userUuid, deviceUuid };
}

function buildUnifiedApprovals(app: ShopApplication, filter: { status?: UnifiedApprovalStatus; type?: string; from?: string; to?: string }): UnifiedApprovalRow[] {
  const rows: UnifiedApprovalRow[] = [];

  const expenseApprovals = app.database.sqlite.prepare(`
    SELECT
      e.uuid,
      e.amount,
      e.description,
      e.status,
      e.created_by_user_uuid AS requesterUserUuid,
      e.created_by_name AS requesterName,
      e.approved_by_user_uuid AS approvedByUserUuid,
      e.created_at AS createdAt,
      e.updated_at AS updatedAt
    FROM expenses e
    WHERE (? IS NULL OR date(e.created_at) >= date(?))
      AND (? IS NULL OR date(e.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    amount: string;
    description: string;
    status: string;
    requesterUserUuid: string | null;
    requesterName: string | null;
    approvedByUserUuid: string | null;
    createdAt: string;
    updatedAt: string;
  }>;

  for (const row of expenseApprovals) {
    const status = normalizeStatus(row.status);
    const history: HistoryItem[] = [{
      status: 'pending',
      actorUserUuid: row.requesterUserUuid,
      actorName: row.requesterName,
      reason: row.description,
      at: row.createdAt,
    }];
    if (status !== 'pending') {
      history.push({
        status,
        actorUserUuid: row.approvedByUserUuid,
        actorName: null,
        reason: null,
        at: row.updatedAt,
      });
    }

    rows.push({
      approvalKey: `expense:${row.uuid}`,
      requestType: 'expense',
      requester: { userUuid: row.requesterUserUuid, name: row.requesterName },
      amount: row.amount,
      reason: row.description,
      date: row.createdAt,
      relatedRecord: { entity: 'expense', uuid: row.uuid, reference: null },
      approvalHistory: history,
      status,
    });
  }

  const saleCancellations = app.database.sqlite.prepare(`
    SELECT
      sc.uuid,
      s.sale_number AS saleNumber,
      s.total_amount AS amount,
      sc.reason,
      sc.approval_state AS approvalState,
      sc.approved_by_user_uuid AS approvedByUserUuid,
      sc.created_at AS createdAt
    FROM sale_cancellations sc
    JOIN sales s ON s.uuid = sc.sale_uuid
    WHERE (? IS NULL OR date(sc.created_at) >= date(?))
      AND (? IS NULL OR date(sc.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    saleNumber: string;
    amount: string;
    reason: string;
    approvalState: string | null;
    approvedByUserUuid: string | null;
    createdAt: string;
  }>;

  for (const row of saleCancellations) {
    const status = normalizeStatus(row.approvalState ?? 'pending');
    rows.push({
      approvalKey: `sale_cancellation:${row.uuid}`,
      requestType: 'sale_cancellation',
      requester: { userUuid: null, name: null },
      amount: row.amount,
      reason: row.reason,
      date: row.createdAt,
      relatedRecord: { entity: 'sale', uuid: row.uuid, reference: row.saleNumber },
      approvalHistory: [
        { status: 'pending', actorUserUuid: null, actorName: null, reason: row.reason, at: row.createdAt },
        ...(status !== 'pending'
          ? [{ status, actorUserUuid: row.approvedByUserUuid, actorName: null, reason: null, at: row.createdAt }]
          : []),
      ],
      status,
    });
  }

  const saleReturns = app.database.sqlite.prepare(`
    SELECT
      sr.uuid,
      sr.status,
      sr.refund_amount AS amount,
      sr.reason,
      sr.approved_by_user_uuid AS approvedByUserUuid,
      sr.created_at AS createdAt,
      s.sale_number AS saleNumber
    FROM sale_returns sr
    JOIN sales s ON s.uuid = sr.sale_uuid
    WHERE (? IS NULL OR date(sr.created_at) >= date(?))
      AND (? IS NULL OR date(sr.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    status: string;
    amount: string;
    reason: string;
    approvedByUserUuid: string | null;
    createdAt: string;
    saleNumber: string;
  }>;

  for (const row of saleReturns) {
    const status = normalizeStatus(row.status);
    rows.push({
      approvalKey: `sale_return:${row.uuid}`,
      requestType: 'sale_return',
      requester: { userUuid: null, name: null },
      amount: row.amount,
      reason: row.reason,
      date: row.createdAt,
      relatedRecord: { entity: 'sale_return', uuid: row.uuid, reference: row.saleNumber },
      approvalHistory: [
        { status: 'pending', actorUserUuid: null, actorName: null, reason: row.reason, at: row.createdAt },
        ...(status !== 'pending'
          ? [{ status, actorUserUuid: row.approvedByUserUuid, actorName: null, reason: null, at: row.createdAt }]
          : []),
      ],
      status,
    });
  }

  const stockAdjustments = app.database.sqlite.prepare(`
    SELECT
      sa.uuid,
      sa.quantity AS amount,
      sa.reason,
      sa.created_by_user_uuid AS requesterUserUuid,
      sa.approval_state AS approvalState,
      sa.approved_by_user_uuid AS approvedByUserUuid,
      sa.created_at AS createdAt,
      sa.approved_at AS approvedAt
    FROM stock_adjustments sa
    WHERE (? IS NULL OR date(sa.created_at) >= date(?))
      AND (? IS NULL OR date(sa.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    amount: string;
    reason: string;
    requesterUserUuid: string | null;
    approvalState: string;
    approvedByUserUuid: string | null;
    createdAt: string;
    approvedAt: string | null;
  }>;

  for (const row of stockAdjustments) {
    const status = normalizeStatus(row.approvalState);
    rows.push({
      approvalKey: `stock_adjustment:${row.uuid}`,
      requestType: 'stock_adjustment',
      requester: { userUuid: row.requesterUserUuid, name: null },
      amount: row.amount,
      reason: row.reason,
      date: row.createdAt,
      relatedRecord: { entity: 'stock_adjustment', uuid: row.uuid, reference: null },
      approvalHistory: [
        { status: 'pending', actorUserUuid: row.requesterUserUuid, actorName: null, reason: row.reason, at: row.createdAt },
        ...(status !== 'pending'
          ? [{ status, actorUserUuid: row.approvedByUserUuid, actorName: null, reason: null, at: row.approvedAt ?? row.createdAt }]
          : []),
      ],
      status,
    });
  }

  const serviceExpenses = app.database.sqlite.prepare(`
    SELECT
      se.uuid,
      se.amount,
      se.description,
      se.approval_status AS approvalStatus,
      se.created_at AS createdAt,
      so.order_number AS orderNumber
    FROM service_expenses se
    JOIN service_orders so ON so.uuid = se.order_uuid
    WHERE (? IS NULL OR date(se.created_at) >= date(?))
      AND (? IS NULL OR date(se.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    amount: string;
    description: string;
    approvalStatus: string;
    createdAt: string;
    orderNumber: string;
  }>;

  for (const row of serviceExpenses) {
    const status = normalizeStatus(row.approvalStatus);
    rows.push({
      approvalKey: `service_expense:${row.uuid}`,
      requestType: 'service_expense',
      requester: { userUuid: null, name: null },
      amount: row.amount,
      reason: row.description,
      date: row.createdAt,
      relatedRecord: { entity: 'service_order', uuid: row.uuid, reference: row.orderNumber },
      approvalHistory: [{ status, actorUserUuid: null, actorName: null, reason: row.description, at: row.createdAt }],
      status,
    });
  }

  const revenueAllocations = app.database.sqlite.prepare(`
    SELECT
      sra.order_uuid AS orderUuid,
      so.order_number AS orderNumber,
      COALESCE(SUM(CAST(sra.amount AS REAL)), 0) AS totalAmount,
      CASE WHEN SUM(CASE WHEN sra.status = 'pending_approval' THEN 1 ELSE 0 END) > 0 THEN 'pending_approval'
        WHEN SUM(CASE WHEN sra.status = 'rejected' THEN 1 ELSE 0 END) > 0 THEN 'rejected'
        ELSE 'approved' END AS status,
      MAX(sra.created_at) AS createdAt
    FROM service_revenue_allocations sra
    JOIN service_orders so ON so.uuid = sra.order_uuid
    WHERE sra.reversal_of_uuid IS NULL
      AND (? IS NULL OR date(sra.created_at) >= date(?))
      AND (? IS NULL OR date(sra.created_at) <= date(?))
    GROUP BY sra.order_uuid, so.order_number
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    orderUuid: string;
    orderNumber: string;
    totalAmount: number;
    status: string;
    createdAt: string;
  }>;

  for (const row of revenueAllocations) {
    const status = normalizeStatus(row.status);
    rows.push({
      approvalKey: `revenue_allocation:${row.orderUuid}`,
      requestType: 'revenue_allocation',
      requester: { userUuid: null, name: null },
      amount: String(row.totalAmount),
      reason: 'Service revenue allocation',
      date: row.createdAt,
      relatedRecord: { entity: 'service_order', uuid: row.orderUuid, reference: row.orderNumber },
      approvalHistory: [{ status, actorUserUuid: null, actorName: null, reason: null, at: row.createdAt }],
      status,
    });
  }

  const staffSettlements = app.database.sqlite.prepare(`
    SELECT
      ss.uuid,
      ss.staff_user_uuid AS requesterUserUuid,
      ss.amount,
      ss.status,
      ss.created_at AS createdAt,
      u.display_name AS staffName
    FROM staff_settlements ss
    LEFT JOIN users u ON u.uuid = ss.staff_user_uuid
    WHERE (? IS NULL OR date(ss.created_at) >= date(?))
      AND (? IS NULL OR date(ss.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    requesterUserUuid: string;
    amount: string;
    status: string;
    createdAt: string;
    staffName: string | null;
  }>;

  for (const row of staffSettlements) {
    const status = normalizeStatus(row.status);
    rows.push({
      approvalKey: `staff_settlement:${row.uuid}`,
      requestType: 'staff_settlement',
      requester: { userUuid: row.requesterUserUuid, name: row.staffName },
      amount: row.amount,
      reason: 'Staff settlement',
      date: row.createdAt,
      relatedRecord: { entity: 'staff_settlement', uuid: row.uuid, reference: null },
      approvalHistory: [{ status, actorUserUuid: row.requesterUserUuid, actorName: row.staffName, reason: null, at: row.createdAt }],
      status,
    });
  }

  const shareholderPayments = app.database.sqlite.prepare(`
    SELECT
      sp.uuid,
      sp.amount,
      sp.reference,
      sp.created_at AS createdAt,
      ps.name AS shareholderName
    FROM shareholder_payments sp
    JOIN platform_shareholders ps ON ps.uuid = sp.shareholder_uuid
    WHERE (? IS NULL OR date(sp.created_at) >= date(?))
      AND (? IS NULL OR date(sp.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    amount: string;
    reference: string | null;
    createdAt: string;
    shareholderName: string;
  }>;

  for (const row of shareholderPayments) {
    rows.push({
      approvalKey: `shareholder_payment:${row.uuid}`,
      requestType: 'shareholder_payment',
      requester: { userUuid: null, name: row.shareholderName },
      amount: row.amount,
      reason: row.reference,
      date: row.createdAt,
      relatedRecord: { entity: 'shareholder_payment', uuid: row.uuid, reference: row.reference },
      approvalHistory: [{ status: 'approved', actorUserUuid: null, actorName: row.shareholderName, reason: row.reference, at: row.createdAt }],
      status: 'approved',
    });
  }

  const saleDiscounts = app.database.sqlite.prepare(`
    SELECT
      sd.uuid,
      sd.amount,
      sd.reason,
      sd.approved_by_user_uuid AS approvedByUserUuid,
      sd.created_at AS createdAt,
      s.sale_number AS saleNumber
    FROM sale_discounts sd
    JOIN sales s ON s.uuid = sd.sale_uuid
    WHERE (? IS NULL OR date(sd.created_at) >= date(?))
      AND (? IS NULL OR date(sd.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    amount: string;
    reason: string | null;
    approvedByUserUuid: string | null;
    createdAt: string;
    saleNumber: string;
  }>;

  for (const row of saleDiscounts) {
    const status: UnifiedApprovalStatus = row.approvedByUserUuid ? 'approved' : 'pending';
    rows.push({
      approvalKey: `sale_discount:${row.uuid}`,
      requestType: 'sale_discount',
      requester: { userUuid: null, name: null },
      amount: row.amount,
      reason: row.reason,
      date: row.createdAt,
      relatedRecord: { entity: 'sale_discount', uuid: row.uuid, reference: row.saleNumber },
      approvalHistory: [{ status, actorUserUuid: row.approvedByUserUuid, actorName: null, reason: row.reason, at: row.createdAt }],
      status,
    });
  }

  const purchases = app.database.sqlite.prepare(`
    SELECT
      p.uuid,
      p.total_amount AS amount,
      p.notes,
      p.status,
      p.created_at AS createdAt,
      s.name AS supplierName
    FROM purchases p
    JOIN suppliers s ON s.uuid = p.supplier_uuid
    WHERE (? IS NULL OR date(p.created_at) >= date(?))
      AND (? IS NULL OR date(p.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    amount: string;
    notes: string | null;
    status: string;
    createdAt: string;
    supplierName: string;
  }>;

  for (const row of purchases) {
    const status = normalizeStatus(row.status);
    rows.push({
      approvalKey: `purchase:${row.uuid}`,
      requestType: 'purchase',
      requester: { userUuid: null, name: row.supplierName },
      amount: row.amount,
      reason: row.notes,
      date: row.createdAt,
      relatedRecord: { entity: 'purchase', uuid: row.uuid, reference: null },
      approvalHistory: [{ status, actorUserUuid: null, actorName: row.supplierName, reason: row.notes, at: row.createdAt }],
      status,
    });
  }

  const serviceCompletions = app.database.sqlite.prepare(`
    SELECT
      so.uuid,
      so.order_number AS orderNumber,
      so.status,
      so.created_at AS createdAt,
      so.completed_at AS completedAt
    FROM service_orders so
    WHERE (? IS NULL OR date(so.created_at) >= date(?))
      AND (? IS NULL OR date(so.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    orderNumber: string;
    status: string;
    createdAt: string;
    completedAt: string | null;
  }>;

  for (const row of serviceCompletions) {
    const status = normalizeStatus(row.status);
    rows.push({
      approvalKey: `service_completion:${row.uuid}`,
      requestType: 'service_completion',
      requester: { userUuid: null, name: null },
      amount: null,
      reason: null,
      date: row.createdAt,
      relatedRecord: { entity: 'service_order', uuid: row.uuid, reference: row.orderNumber },
      approvalHistory: [{ status, actorUserUuid: null, actorName: null, reason: null, at: row.completedAt ?? row.createdAt }],
      status,
    });
  }

  const creditSales = app.database.sqlite.prepare(`
    SELECT
      ca.uuid,
      ca.customer_uuid AS customerUuid,
      c.name AS customerName,
      ca.requested_amount AS amount,
      ca.reason,
      ca.status,
      ca.approved_by_user_uuid AS approvedByUserUuid,
      ca.created_at AS createdAt
    FROM credit_approvals ca
    JOIN customers c ON c.uuid = ca.customer_uuid
    WHERE (? IS NULL OR date(ca.created_at) >= date(?))
      AND (? IS NULL OR date(ca.created_at) <= date(?))
  `).all(filter.from ?? null, filter.from ?? null, filter.to ?? null, filter.to ?? null) as Array<{
    uuid: string;
    customerUuid: string;
    customerName: string;
    amount: string;
    reason: string;
    status: string;
    approvedByUserUuid: string;
    createdAt: string;
  }>;

  for (const row of creditSales) {
    const status = normalizeStatus(row.status);
    rows.push({
      approvalKey: `credit_sale:${row.uuid}`,
      requestType: 'credit_sale',
      requester: { userUuid: row.customerUuid, name: row.customerName },
      amount: row.amount,
      reason: row.reason,
      date: row.createdAt,
      relatedRecord: { entity: 'credit_approval', uuid: row.uuid, reference: row.customerName },
      approvalHistory: [{ status, actorUserUuid: row.approvedByUserUuid, actorName: null, reason: row.reason, at: row.createdAt }],
      status,
    });
  }

  const filtered = rows.filter((row) => {
    if (filter.status && row.status !== filter.status) return false;
    if (filter.type && row.requestType !== filter.type) return false;
    return true;
  });

  return filtered.sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

function splitApprovalKey(approvalKey: string): { type: string; id: string } {
  const separator = approvalKey.indexOf(':');
  if (separator <= 0 || separator === approvalKey.length - 1) {
    throw new Error('Invalid approval key');
  }
  return {
    type: approvalKey.slice(0, separator),
    id: approvalKey.slice(separator + 1),
  };
}

export async function registerApprovalRoutes(server: FastifyInstance, app: ShopApplication, io: SocketServer): Promise<void> {
  const readPermissions = [
    'approvals.view',
    'approvals.manage',
    'approvals.approve',
    'expenses.view',
    'services.view',
    'inventory.view',
    'sales.view',
    'purchases.view',
    'shareholders.view_info',
  ];

  server.get('/api/v1/approvals/requests', async (request, reply) => {
    const authorized = await authorizeApprovalRequest(request, reply, app, readPermissions);
    if (!authorized) return;

    const query = listQuerySchema.parse(request.query ?? {});
    const data = buildUnifiedApprovals(app, query);
    return {
      success: true,
      data,
      meta: {
        total: data.length,
      },
    };
  });

  server.post('/api/v1/approvals/:approvalKey/approve', async (request, reply) => {
    const authorized = await authorizeApprovalRequest(request, reply, app, ['approvals.approve', 'approvals.manage', 'expenses.approve', 'services.approve_allocation']);
    if (!authorized) return;

    const { approvalKey } = request.params as { approvalKey: string };
    const body = approveSchema.parse(request.body);
    if (body.approvedByUserUuid !== authorized.userUuid) {
      return reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'Approval signer must match the active workstation account' } });
    }

    const { type, id } = splitApprovalKey(approvalKey);
    if (type === 'expense') {
      const data = await app.services.cashier.approveExpense(id, body.approvedByUserUuid);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'approved' });
      return { success: true, data, meta: {} };
    }

    if (type === 'revenue_allocation') {
      const data = await app.services.serviceRevenue.approveRevenueAllocation(id, body.approvedByUserUuid);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'approved' });
      return { success: true, data, meta: {} };
    }

    if (type === 'stock_adjustment') {
      const pending = app.database.sqlite.prepare('SELECT approval_state AS approvalState FROM stock_adjustments WHERE uuid = ?').get(id) as { approvalState: string } | undefined;
      if (!pending) throw new Error('Stock adjustment not found');
      if (pending.approvalState !== 'pending') throw new Error('Stock adjustment is not pending approval');
      app.database.sqlite.prepare("UPDATE stock_adjustments SET approval_state = 'approved', approved_by_user_uuid = ?, approved_at = ? WHERE uuid = ?").run(body.approvedByUserUuid, new Date().toISOString(), id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'approved' });
      return { success: true, data: { approvalKey, status: 'approved' }, meta: {} };
    }

    if (type === 'service_expense') {
      app.database.sqlite.prepare("UPDATE service_expenses SET approval_status = 'approved' WHERE uuid = ?").run(id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'approved' });
      return { success: true, data: { approvalKey, status: 'approved' }, meta: {} };
    }

    return reply.code(422).send({ success: false, error: { code: 'UNSUPPORTED_ACTION', message: `Approve is not supported for ${type}` } });
  });

  server.post('/api/v1/approvals/:approvalKey/reject', async (request, reply) => {
    const authorized = await authorizeApprovalRequest(request, reply, app, ['approvals.approve', 'approvals.manage', 'expenses.approve', 'services.approve_allocation']);
    if (!authorized) return;

    const { approvalKey } = request.params as { approvalKey: string };
    const body = rejectSchema.parse(request.body);
    if (body.rejectedByUserUuid !== authorized.userUuid) {
      return reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'Approval signer must match the active workstation account' } });
    }

    const { type, id } = splitApprovalKey(approvalKey);

    if (type === 'expense') {
      const data = await app.services.cashier.rejectExpense(id, body.rejectedByUserUuid, body.reason);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'rejected' });
      return { success: true, data, meta: {} };
    }

    if (type === 'revenue_allocation') {
      app.database.sqlite.prepare("UPDATE service_revenue_allocations SET status = 'rejected' WHERE order_uuid = ? AND status = 'pending_approval' AND reversal_of_uuid IS NULL").run(id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'rejected', reason: body.reason ?? null });
      return { success: true, data: { approvalKey, status: 'rejected' }, meta: {} };
    }

    if (type === 'sale_return') {
      app.database.sqlite.prepare("UPDATE sale_returns SET status = 'rejected' WHERE uuid = ? AND status = 'pending_approval'").run(id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'rejected', reason: body.reason ?? null });
      return { success: true, data: { approvalKey, status: 'rejected' }, meta: {} };
    }

    if (type === 'sale_cancellation') {
      app.database.sqlite.prepare("UPDATE sale_cancellations SET approval_state = 'rejected' WHERE uuid = ? AND (approval_state IS NULL OR approval_state = 'pending')").run(id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'rejected', reason: body.reason ?? null });
      return { success: true, data: { approvalKey, status: 'rejected' }, meta: {} };
    }

    if (type === 'stock_adjustment') {
      app.database.sqlite.prepare("UPDATE stock_adjustments SET approval_state = 'rejected' WHERE uuid = ? AND approval_state = 'pending'").run(id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'rejected', reason: body.reason ?? null });
      return { success: true, data: { approvalKey, status: 'rejected' }, meta: {} };
    }

    if (type === 'service_expense') {
      app.database.sqlite.prepare("UPDATE service_expenses SET approval_status = 'rejected' WHERE uuid = ? AND approval_status = 'pending'").run(id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'rejected', reason: body.reason ?? null });
      return { success: true, data: { approvalKey, status: 'rejected' }, meta: {} };
    }

    return reply.code(422).send({ success: false, error: { code: 'UNSUPPORTED_ACTION', message: `Reject is not supported for ${type}` } });
  });

  server.post('/api/v1/approvals/:approvalKey/cancel', async (request, reply) => {
    const authorized = await authorizeApprovalRequest(request, reply, app, ['approvals.manage', 'approvals.approve']);
    if (!authorized) return;

    const { approvalKey } = request.params as { approvalKey: string };
    const body = cancelSchema.parse(request.body);
    if (body.cancelledByUserUuid !== authorized.userUuid) {
      return reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'Approval signer must match the active workstation account' } });
    }

    const { type, id } = splitApprovalKey(approvalKey);

    if (type === 'purchase') {
      app.database.sqlite.prepare("UPDATE purchases SET status = 'cancelled', updated_at = ? WHERE uuid = ? AND status = 'draft'").run(new Date().toISOString(), id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'cancelled', reason: body.reason ?? null });
      return { success: true, data: { approvalKey, status: 'cancelled' }, meta: {} };
    }

    if (type === 'sale_return') {
      app.database.sqlite.prepare("UPDATE sale_returns SET status = 'cancelled' WHERE uuid = ? AND status = 'pending_approval'").run(id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'cancelled', reason: body.reason ?? null });
      return { success: true, data: { approvalKey, status: 'cancelled' }, meta: {} };
    }

    if (type === 'stock_adjustment') {
      app.database.sqlite.prepare("UPDATE stock_adjustments SET approval_state = 'cancelled' WHERE uuid = ? AND approval_state = 'pending'").run(id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'cancelled', reason: body.reason ?? null });
      return { success: true, data: { approvalKey, status: 'cancelled' }, meta: {} };
    }

    if (type === 'service_expense') {
      app.database.sqlite.prepare("UPDATE service_expenses SET approval_status = 'cancelled' WHERE uuid = ? AND approval_status = 'pending'").run(id);
      io.emit(socketEvents.approvalResolved, { approvalKey, requestType: type, status: 'cancelled', reason: body.reason ?? null });
      return { success: true, data: { approvalKey, status: 'cancelled' }, meta: {} };
    }

    return reply.code(422).send({ success: false, error: { code: 'UNSUPPORTED_ACTION', message: `Cancel is not supported for ${type}` } });
  });
}
