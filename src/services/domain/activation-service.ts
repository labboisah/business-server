import { randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import type Database from 'better-sqlite3';
import type { AuditLogRepository } from '../../repositories/audit-log-repository';
import type { InstallationRepository, AppInstallationRecord } from '../../repositories/installation-repository';
import type { PlatformCredentialsRepository } from '../../repositories/platform-credentials-repository';
import type { ShopEnvironment } from '../../shared/environment';
import { encryptSecret } from '../security/secret-encryption';

type InitialUser = {
  uuid: string;
  username: string;
  displayName: string;
  staffCode?: string;
  role: string;
  temporaryPassword?: string;
};

export type ActivationInput = {
  activationCode: string;
  platformBaseUrl?: string;
  deviceUuid: string;
  deviceName: string;
  operatingSystem: string;
  appVersion: string;
  deviceFingerprint: string;
};

export type ActivationStatus =
  | 'not_initialized'
  | 'awaiting_activation'
  | 'activated'
  | 'suspended'
  | 'revoked'
  | 'subscription_expired'
  | 'update_required'
  | 'ready';

export type ActivationResult = {
  success: boolean;
  status: ActivationStatus;
  reason?: string;
  activationData?: {
    businessUuid: string;
    branchUuid: string;
    businessName: string;
    branchName: string;
    subscriptionState: string;
    planFeatures: string[];
    enabledModules: string[];
    branchSettings: Record<string, unknown>;
    syncProtocolVersion: string;
  };
};

export type InternalActivationResult = ActivationResult & {
  deviceCredential?: string;
  initialUsers?: InitialUser[];
};

export class ActivationService {
  constructor(
    private readonly installations: InstallationRepository,
    private readonly credentials: PlatformCredentialsRepository,
    private readonly auditLogs: AuditLogRepository,
    private readonly environment: ShopEnvironment,
    private readonly sqlite: Database.Database,
  ) {}

  async completeActivation(input: ActivationInput): Promise<ActivationResult> {
    const installation = this.installations.findByDeviceUuid(input.deviceUuid);
    if (!installation) {
      return { success: false, status: 'not_initialized', reason: 'Installation not found.' };
    }

    if (installation.activationState === 'activated') {
      return { success: false, status: 'activated', reason: 'Already activated.' };
    }

    const platformResponse = await this.performPlatformActivation(input);
    if (!platformResponse.success) {
      return { success: false, status: 'awaiting_activation', reason: platformResponse.reason };
    }

    const updatedInstallation = this.installations.updateActivation(installation, {
      activationState: 'activated',
      subscriptionState: platformResponse.subscriptionState,
      businessUuid: platformResponse.businessUuid,
      branchUuid: platformResponse.branchUuid,
      businessName: platformResponse.businessName,
      branchName: platformResponse.branchName,
      planFeaturesJson: JSON.stringify(platformResponse.planFeatures),
      enabledModulesJson: JSON.stringify(platformResponse.enabledModules),
      branchSettingsJson: JSON.stringify(platformResponse.branchSettings),
      syncProtocolVersion: platformResponse.syncProtocolVersion,
      activatedAt: new Date().toISOString(),
      installationState: 'ready',
    });

    if (platformResponse.deviceCredential) {
      this.credentials.storeCredentials(updatedInstallation.uuid, encryptSecret(platformResponse.deviceCredential, this.environment.SHOP_JWT_SECRET));
    }

    if (platformResponse.initialUsers && platformResponse.initialUsers.length > 0) {
      await this.seedInitialUsers(platformResponse.initialUsers);
    }

    this.auditLogs.record({
      action: 'activation.completed',
      subjectType: 'app_installation',
      subjectUuid: updatedInstallation.uuid,
      metadata: {
        businessUuid: platformResponse.businessUuid,
        branchUuid: platformResponse.branchUuid,
      },
    });

    return {
      success: true,
      status: 'activated',
      activationData: {
        businessUuid: platformResponse.businessUuid,
        branchUuid: platformResponse.branchUuid,
        businessName: platformResponse.businessName,
        branchName: platformResponse.branchName,
        subscriptionState: platformResponse.subscriptionState,
        planFeatures: platformResponse.planFeatures,
        enabledModules: platformResponse.enabledModules,
        branchSettings: platformResponse.branchSettings,
        syncProtocolVersion: platformResponse.syncProtocolVersion,
      },
    };
  }

  getStatus(deviceUuid?: string): ActivationStatus {
    const installation =
      typeof deviceUuid === 'string' && deviceUuid.length > 0
        ? this.installations.findByDeviceUuid(deviceUuid)
        : this.installations.findCurrent();

    return installation?.activationState ?? 'not_initialized';
  }

  revokePlatformCredentials(installationUuid: string, actorUserUuid?: string): void {
    this.credentials.revokeCredentials(installationUuid);
    this.auditLogs.record({ actorUserUuid, action: 'platform.credentials_revoked', subjectType: 'app_installation', subjectUuid: installationUuid });
  }

  async testConnection(platformBaseUrl: string): Promise<{ success: boolean; reason?: string }> {
    try {
      const response = await fetch(`${normalizePlatformBaseUrl(platformBaseUrl)}/activation/ping`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });

      if (!response.ok) {
        return { success: false, reason: `Platform connection failed with ${response.status}` };
      }

      return { success: true };
    } catch (error) {
      return { success: false, reason: 'Could not reach Platform.' };
    }
  }

  private async performPlatformActivation(input: ActivationInput): Promise<InternalActivationResult> {
    if (input.platformBaseUrl && !platformBaseUrlAllowed(input.platformBaseUrl, this.environment.PLATFORM_SYNC_BASE_URL)) {
      return {
        success: false,
        status: 'awaiting_activation',
        reason: 'Platform URL is not allowed for activation. Update PLATFORM_SYNC_BASE_URL to trust this Platform.',
      };
    }

    const platformBaseUrl = normalizePlatformBaseUrl(input.platformBaseUrl ?? this.environment.PLATFORM_SYNC_BASE_URL);

    try {
      const response = await fetch(`${platformBaseUrl}/device/activate`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          activation_code: input.activationCode,
          device_identity: input.deviceFingerprint,
          device_name: input.deviceName,
          app_version: input.appVersion,
          operating_system: {
            name: input.operatingSystem,
          },
        }),
      });

      const payload = await response.json().catch(() => ({})) as {
        data?: Record<string, unknown>;
        message?: string;
        error?: { message?: string };
      };

      if (!response.ok) {
        return {
          success: false,
          status: 'awaiting_activation',
          reason: payload.error?.message ?? payload.message ?? `Platform activation failed with ${response.status}`,
        };
      }

      const data = payload.data ?? {};
      const deviceCredential = stringValue(data.credential);
      const businessUuid = stringValue(data.business_uuid);
      const branchUuid = stringValue(data.branch_uuid);
      if (!deviceCredential || !businessUuid || !branchUuid) {
        return {
          success: false,
          status: 'awaiting_activation',
          reason: 'Platform activation response did not include required device or branch details.',
        };
      }

      return {
        success: true,
        status: 'activated',
        businessUuid,
        branchUuid,
        businessName: stringValue(data.business_name),
        branchName: stringValue(data.branch_name),
        subscriptionState: stringValue(data.subscription_state),
        planFeatures: stringArray(data.plan_features),
        enabledModules: stringArray(data.enabled_modules),
        branchSettings: recordValue(data.branch_settings),
        deviceCredential,
        syncProtocolVersion: stringValue(data.sync_protocol_version),
        initialUsers: parseInitialUsers(data.initial_users),
        reason: undefined,
      };
    } catch (error) {
      return {
        success: false,
        status: 'awaiting_activation',
        reason: error instanceof Error ? error.message : 'Could not activate with Platform.',
      };
    }
  }

  private async seedInitialUsers(users: InitialUser[]): Promise<void> {
    // Role UUIDs are stable — seeded by migrations
    const roleUuidByLabel: Record<string, string> = {
      owner: '00000000-0000-0000-0000-000000000001',
      administrator: '00000000-0000-0000-0000-000000000002',
      admin: '00000000-0000-0000-0000-000000000002',
    };

    const now = new Date().toISOString();
    const upsertUser = this.sqlite.prepare(
      `INSERT INTO users (uuid, username, staff_code, display_name, password_hash, status, force_password_change, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', '1', ?, ?)
       ON CONFLICT(uuid) DO UPDATE SET
         username = excluded.username,
         display_name = excluded.display_name,
         status = excluded.status,
         updated_at = excluded.updated_at`,
    );
    const assignRole = this.sqlite.prepare(
      `INSERT OR IGNORE INTO user_roles (uuid, user_uuid, role_uuid, created_at) VALUES (?, ?, ?, ?)`,
    );

    for (const user of users) {
      if (!user.uuid || !user.username) continue;

      const passwordHash = await argon2.hash(user.temporaryPassword ?? randomUUID());
      const roleUuid = roleUuidByLabel[user.role?.toLowerCase()] ?? roleUuidByLabel.administrator;

      this.sqlite.transaction(() => {
        upsertUser.run(
          user.uuid, user.username.trim().toLowerCase(), user.staffCode ?? null,
          user.displayName || user.username, passwordHash, now, now,
        );
        assignRole.run(randomUUID(), user.uuid, roleUuid, now);
      })();

      this.auditLogs.record({
        action: 'activation.user_seeded',
        subjectType: 'user',
        subjectUuid: user.uuid,
        metadata: { username: user.username, role: user.role },
      });
    }
  }
}

function parseInitialUsers(value: unknown): InitialUser[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const u = item as Record<string, unknown>;
    const uuid = typeof u.uuid === 'string' ? u.uuid : '';
    const username = typeof u.username === 'string' ? u.username : '';
    if (!uuid || !username) return [];
    return [{
      uuid,
      username,
      displayName: typeof u.display_name === 'string' ? u.display_name : username,
      staffCode: typeof u.staff_code === 'string' ? u.staff_code : undefined,
      role: typeof u.role === 'string' ? u.role : 'administrator',
      temporaryPassword: typeof u.temporary_password === 'string' ? u.temporary_password : undefined,
    }];
  });
}

function normalizePlatformBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/$/, '');
  return trimmed.endsWith('/api/v1') ? trimmed : `${trimmed.replace(/\/api$/, '')}/api/v1`;
}

function platformBaseUrlAllowed(candidate: string, configured: string): boolean {
  try {
    return new URL(candidate).origin === new URL(configured).origin;
  } catch {
    return false;
  }
}

function stringValue(value: unknown): string {
  return typeof value === 'string' && value.length > 0 ? value : '';
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function recordValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
