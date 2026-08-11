import { randomUUID } from 'node:crypto';
import type { ShopApplication } from '../src/services/application/shop-application';
import { signAccessToken } from '../src/services/security/token-service';

export function createAuthorizedHeaders(app: ShopApplication) {
  app.environment.SHOP_JWT_SECRET = app.environment.SHOP_JWT_SECRET ?? 'please-change-this-secret';
  app.environment.SHOP_JWT_ACCESS_EXPIRES_SECONDS = app.environment.SHOP_JWT_ACCESS_EXPIRES_SECONDS ?? 60;
  const user = app.database.sqlite.prepare('SELECT uuid FROM users WHERE username = ? LIMIT 1').get('admin') as { uuid: string } | undefined;
  if (!user) {
    throw new Error('Test admin user was not created');
  }

  const now = new Date().toISOString();
  const deviceUuid = randomUUID();
  app.database.sqlite.prepare('INSERT INTO client_devices (uuid, name, kind, status, paired_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(deviceUuid, 'Authorized test workstation', 'client_app', 'authorized', now, now, now);

  const sessionUuid = randomUUID();
  app.database.sqlite.prepare('INSERT INTO user_sessions (uuid, user_uuid, device_uuid, access_token_hash, refresh_token_hash, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(sessionUuid, user.uuid, deviceUuid, 'test-access-token-hash', 'test-refresh-token-hash', new Date(Date.now() + 60 * 60 * 1000).toISOString(), now, now);

  const token = signAccessToken(
    { sub: user.uuid, session: sessionUuid },
    app.environment.SHOP_JWT_SECRET ?? 'please-change-this-secret',
    app.environment.SHOP_JWT_ACCESS_EXPIRES_SECONDS ?? 60,
  );

  return {
    authorization: `Bearer ${token}`,
    'x-marketlens-device-uuid': deviceUuid,
  };
}
