import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { ShopApplication } from '../../services/application/shop-application';

const completeActivationSchema = z.object({
  activationCode: z.string().min(1),
  platformBaseUrl: z.string().url().optional(),
  deviceUuid: z.string().uuid().optional(),
  deviceName: z.string().min(1).optional(),
  operatingSystem: z.string().min(1).optional(),
  appVersion: z.string().min(1).optional(),
  deviceFingerprint: z.string().min(1).optional(),
});

const platformConnectionSchema = z.object({
  platformBaseUrl: z.string().url(),
});

export async function registerActivationRoutes(server: FastifyInstance, app: ShopApplication): Promise<void> {
  server.post('/api/v1/activation/complete', async (request, reply) => {
    const body = completeActivationSchema.parse(request.body);
    const current = currentInstallation(app);
    const input = {
      activationCode: body.activationCode,
      platformBaseUrl: body.platformBaseUrl,
      deviceUuid: body.deviceUuid ?? current?.deviceUuid,
      deviceName: body.deviceName ?? current?.deviceName,
      operatingSystem: body.operatingSystem ?? current?.operatingSystem,
      appVersion: body.appVersion ?? current?.appVersion,
      deviceFingerprint: body.deviceFingerprint ?? current?.deviceFingerprint,
    };

    if (!input.deviceUuid || !input.deviceName || !input.operatingSystem || !input.appVersion || !input.deviceFingerprint) {
      return reply.code(400).send({ success: false, error: { code: 'INSTALLATION_NOT_INITIALIZED', message: 'Installation details are not initialized.' } });
    }

    const result = await app.services.activation.completeActivation(input);

    if (!result.success) {
      return reply.code(400).send({ success: false, error: { code: 'ACTIVATION_FAILED', message: result.reason ?? 'Activation failed' } });
    }

    return { success: true, data: result.activationData, meta: {} };
  });

  server.get('/api/v1/activation/status', async (request, reply) => {
    const deviceUuid = typeof request.query.deviceUuid === 'string' ? request.query.deviceUuid : undefined;
    const status = app.services.activation.getStatus(deviceUuid);
    const current = currentInstallation(app);
    return {
      success: true,
      data: {
        status,
        deviceUuid: current?.deviceUuid,
        deviceName: current?.deviceName,
        operatingSystem: current?.operatingSystem,
        appVersion: current?.appVersion,
        businessName: current?.businessName,
        branchName: current?.branchName,
        subscriptionState: current?.subscriptionState,
        activatedAt: current?.activatedAt,
      },
      meta: {},
    };
  });

  server.post('/api/v1/platform/connection-test', async (request, reply) => {
    const input = platformConnectionSchema.parse(request.body);
    const result = await app.services.activation.testConnection(input.platformBaseUrl);

    if (!result.success) {
      return reply.code(502).send({ success: false, error: { code: 'PLATFORM_CONNECTION_FAILED', message: result.reason ?? 'Unable to reach Platform' } });
    }

    return { success: true, data: { success: true }, meta: {} };
  });
}

function currentInstallation(app: ShopApplication) {
  return app.database.sqlite.prepare(`
    SELECT
      device_uuid AS deviceUuid,
      device_name AS deviceName,
      operating_system AS operatingSystem,
      app_version AS appVersion,
      device_fingerprint AS deviceFingerprint,
      business_name AS businessName,
      branch_name AS branchName,
      subscription_state AS subscriptionState,
      activated_at AS activatedAt
    FROM app_installation
    ORDER BY id DESC
    LIMIT 1
  `).get() as {
    deviceUuid: string;
    deviceName: string;
    operatingSystem: string;
    appVersion: string;
    deviceFingerprint: string;
    businessName: string | null;
    branchName: string | null;
    subscriptionState: string | null;
    activatedAt: string | null;
  } | undefined;
}
