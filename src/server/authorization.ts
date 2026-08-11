import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ShopApplication } from '../services/application/shop-application';
import { verifyAccessToken } from '../services/security/token-service';

export type AuthorizedRequest = {
  userUuid: string;
  sessionUuid: string;
  deviceUuid: string | null;
};

const publicRoutes: Array<{ method?: string; path: RegExp }> = [
  { method: 'GET', path: /^\/health$/ },
  { method: 'GET', path: /^\/api\/v1\/system\/status$/ },
  { method: 'GET', path: /^\/api\/v1\/activation\/status$/ },
  { method: 'POST', path: /^\/api\/v1\/activation\/complete$/ },
  { method: 'POST', path: /^\/api\/v1\/activation\/bootstrap-admin$/ },
  { method: 'POST', path: /^\/api\/v1\/platform\/connection-test$/ },
  { method: 'POST', path: /^\/api\/v1\/auth\/login$/ },
  { method: 'POST', path: /^\/api\/v1\/auth\/refresh$/ },
  { method: 'POST', path: /^\/api\/v1\/auth\/logout$/ },
  { method: 'POST', path: /^\/api\/v1\/devices\/pair$/ },
  { method: 'POST', path: /^\/api\/v1\/devices\/pair-request$/ },
  { method: 'GET', path: /^\/api\/v1\/devices\/status$/ },
];

const bearerPrefix = /^Bearer\s+/i;

export function isPublicLocalApiRoute(method: string, url: string): boolean {
  const path = url.split('?')[0] ?? url;
  return publicRoutes.some((route) => (!route.method || route.method === method.toUpperCase()) && route.path.test(path));
}

export function routeAllowsSessionWithoutDevice(method: string, url: string): boolean {
  const path = url.split('?')[0] ?? url;
  return method.toUpperCase() === 'GET' && (path === '/api/v1/auth/me' || path === '/api/v1/session/me');
}

export function parseBearer(header?: string): string | null {
  if (!header || !bearerPrefix.test(header)) {
    return null;
  }

  return header.replace(bearerPrefix, '');
}

export async function authorizeLocalApiRequest(
  request: FastifyRequest,
  reply: FastifyReply,
  app: ShopApplication,
  permissions: string[] = [],
  options: { requireDevice?: boolean } = {},
): Promise<AuthorizedRequest | undefined> {
  const token = parseBearer(request.headers.authorization as string | undefined);
  if (!token) {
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

  const session = app.database.sqlite.prepare('SELECT uuid, user_uuid AS userUuid, device_uuid AS deviceUuid, expires_at AS expiresAt, revoked_at AS revokedAt FROM user_sessions WHERE uuid = ? LIMIT 1').get(sessionUuid) as { uuid: string; userUuid: string; deviceUuid: string | null; expiresAt: string; revokedAt: string | null } | undefined;
  if (!session || session.revokedAt || session.expiresAt <= new Date().toISOString()) {
    reply.code(401).send({ success: false, error: { code: 'SESSION_REVOKED', message: 'Your session is no longer active' } });
    return undefined;
  }

  const user = app.database.sqlite.prepare('SELECT uuid, status FROM users WHERE uuid = ? LIMIT 1').get(userUuid) as { uuid: string; status: string } | undefined;
  if (!user || user.status !== 'active') {
    reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'This account is not active' } });
    return undefined;
  }

  const headerDeviceUuid = String(request.headers['x-marketlens-device-uuid'] ?? '').trim();
  const requireDevice = options.requireDevice ?? true;
  if (requireDevice) {
    // Sessions created without a device (e.g. Shop Server's own UI) bypass the device check
    if (session.deviceUuid !== null) {
      if (!headerDeviceUuid || session.deviceUuid !== headerDeviceUuid) {
        reply.code(403).send({ success: false, error: { code: 'DEVICE_AUTHORIZATION_REQUIRED', message: 'This workstation device is not authorized' } });
        return undefined;
      }

      const device = app.database.sqlite.prepare('SELECT uuid, status FROM client_devices WHERE uuid = ? LIMIT 1').get(headerDeviceUuid) as { uuid: string; status: string } | undefined;
      if (!device || device.status !== 'authorized') {
        reply.code(403).send({ success: false, error: { code: 'DEVICE_AUTHORIZATION_REQUIRED', message: 'This workstation device is not authorized' } });
        return undefined;
      }
    }
  }

  if (permissions.length > 0) {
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
      reply.code(403).send({ success: false, error: { code: 'AUTHORIZATION_DENIED', message: 'You are not permitted to perform this action' } });
      return undefined;
    }
  }

  return { userUuid, sessionUuid, deviceUuid: session.deviceUuid ?? null };
}


