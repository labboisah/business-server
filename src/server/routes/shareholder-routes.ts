import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ShopApplication } from '../../services/application/shop-application';
import { verifyAccessToken } from '../../services/security/token-service';

const money = z.string().regex(/^-?\d+(\.\d+)?$/);
const snapshotQuerySchema = z.object({
  shareholderUuid: z.string().uuid().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
});

function parseBearer(header?: string): string | null {
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }

  return header.slice('Bearer '.length);
}

async function authorizeShareholderRequest(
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
    reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'This device is not authorized for shareholder operations' } });
    return undefined;
  }

  const user = await app.services.users.findByUuid(userUuid);
  if (!user || user.status !== 'active') {
    reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'This account cannot operate shareholder workflows' } });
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
    reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'You are not permitted to perform this shareholder action' } });
    return undefined;
  }

  const device = app.services.clientDevices.findByUuid(deviceUuid);
  if (!device || device.status !== 'authorized') {
    reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'This workstation device is not authorized' } });
    return undefined;
  }

  return { userUuid, deviceUuid };
}

export async function registerShareholderRoutes(server: FastifyInstance, app: ShopApplication): Promise<void> {
  server.get('/api/v1/shareholders/module-access', async (request, reply) => {
    const authorized = await authorizeShareholderRequest(request, reply, app, ['shareholders.view_info', 'shareholders.view_statements']);
    if (!authorized) return;

    return {
      success: true,
      data: app.services.shareholderOperations.listModuleAccess('shareholders'),
      meta: {},
    };
  });

  server.get('/api/v1/shareholders/operational-snapshot', async (request, reply) => {
    const authorized = await authorizeShareholderRequest(request, reply, app, ['shareholders.view_info', 'shareholders.view_statements']);
    if (!authorized) return;

    const query = snapshotQuerySchema.parse(request.query ?? {});
    return {
      success: true,
      data: app.services.shareholderOperations.operationalSnapshot(query),
      meta: {},
    };
  });

  server.post('/api/v1/shareholder-payments', async (request, reply) => {
    const authorized = await authorizeShareholderRequest(request, reply, app, ['shareholders.record_approved_payment']);
    if (!authorized) return;

    const body = z.object({
      platformDistributionUuid: z.string().uuid(),
      amount: money,
      paymentMethod: z.string().min(1),
      reference: z.string().optional(),
      authorizedByUserUuid: z.string().uuid(),
    }).parse(request.body);

    if (body.authorizedByUserUuid !== authorized.userUuid) {
      return reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'Approval signer must match the active workstation account' } });
    }

    return {
      success: true,
      data: await app.services.shareholderOperations.recordDistributionPayment(body),
      meta: {},
    };
  });

  server.post('/api/v1/shareholders/:shareholderUuid/capital-contributions', async (request, reply) => {
    const authorized = await authorizeShareholderRequest(request, reply, app, ['shareholders.record_capital_contribution']);
    if (!authorized) return;

    const { shareholderUuid } = request.params as { shareholderUuid: string };
    const body = z.object({ amount: money, reference: z.string().optional(), authorizedByUserUuid: z.string().uuid() }).parse(request.body);
    if (body.authorizedByUserUuid !== authorized.userUuid) {
      return reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'Approval signer must match the active workstation account' } });
    }

    return {
      success: true,
      data: await app.services.shareholderOperations.recordCapitalContribution({ shareholderUuid, ...body }),
      meta: {},
    };
  });

  server.post('/api/v1/shareholders/:shareholderUuid/loans', async (request, reply) => {
    const authorized = await authorizeShareholderRequest(request, reply, app, ['shareholders.record_loan']);
    if (!authorized) return;

    const { shareholderUuid } = request.params as { shareholderUuid: string };
    const body = z.object({ amount: money, reference: z.string().optional(), authorizedByUserUuid: z.string().uuid() }).parse(request.body);
    if (body.authorizedByUserUuid !== authorized.userUuid) {
      return reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'Approval signer must match the active workstation account' } });
    }

    return {
      success: true,
      data: await app.services.shareholderOperations.recordLoan({ shareholderUuid, ...body }),
      meta: {},
    };
  });

  server.post('/api/v1/shareholder-loans/:loanUuid/repayments', async (request, reply) => {
    const authorized = await authorizeShareholderRequest(request, reply, app, ['shareholders.record_loan']);
    if (!authorized) return;

    const { loanUuid } = request.params as { loanUuid: string };
    const body = z.object({ amount: money, reference: z.string().optional(), authorizedByUserUuid: z.string().uuid() }).parse(request.body);
    if (body.authorizedByUserUuid !== authorized.userUuid) {
      return reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'Approval signer must match the active workstation account' } });
    }

    return {
      success: true,
      data: await app.services.shareholderOperations.repayLoan({ loanUuid, ...body }),
      meta: {},
    };
  });

  server.post('/api/v1/shareholders/:shareholderUuid/adjustments', async (request, reply) => {
    const authorized = await authorizeShareholderRequest(request, reply, app, ['shareholders.record_approved_payment']);
    if (!authorized) return;

    const { shareholderUuid } = request.params as { shareholderUuid: string };
    const body = z.object({ amount: money, reference: z.string().optional(), authorizedByUserUuid: z.string().uuid() }).parse(request.body);
    if (body.authorizedByUserUuid !== authorized.userUuid) {
      return reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'Approval signer must match the active workstation account' } });
    }

    return {
      success: true,
      data: await app.services.shareholderOperations.recordAdjustment({ shareholderUuid, ...body }),
      meta: {},
    };
  });

  server.post('/api/v1/shareholder-account-transactions/:transactionUuid/reversal', async (request, reply) => {
    const authorized = await authorizeShareholderRequest(request, reply, app, ['shareholders.record_approved_payment']);
    if (!authorized) return;

    const { transactionUuid } = request.params as { transactionUuid: string };
    const body = z.object({ authorizedByUserUuid: z.string().uuid(), reason: z.string().min(1) }).parse(request.body);
    if (body.authorizedByUserUuid !== authorized.userUuid) {
      return reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'Approval signer must match the active workstation account' } });
    }

    return {
      success: true,
      data: await app.services.shareholderOperations.reverseTransaction({ transactionUuid, ...body }),
      meta: {},
    };
  });
}