import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { appInstallation } from '../database/schema';
import type { ShopDatabase } from '../database/sqlite';
import { DrizzleRepository } from './base-repository';

export type AppInstallationInput = {
  deviceUuid: string;
  deviceName: string;
  operatingSystem: string;
  appVersion: string;
  deviceFingerprint: string;
};

export type AppInstallationRecord = {
  uuid: string;
  deviceUuid: string;
  deviceName: string;
  operatingSystem: string;
  appVersion: string;
  deviceFingerprint: string;
  installationState: string;
  activationState: string | null;
  subscriptionState: string | null;
  businessUuid: string | null;
  branchUuid: string | null;
  businessName: string | null;
  branchName: string | null;
  planFeaturesJson: string | null;
  enabledModulesJson: string | null;
  branchSettingsJson: string | null;
  syncProtocolVersion: string | null;
  createdAt: string;
  updatedAt: string;
  activatedAt: string | null;
};

export class InstallationRepository extends DrizzleRepository {
  constructor(db: ShopDatabase, private readonly sqlite?: Database.Database) {
    super(db);
  }

  create(input: AppInstallationInput): AppInstallationRecord {
    const now = new Date().toISOString();
    const record = {
      uuid: randomUUID(),
      deviceUuid: input.deviceUuid,
      deviceName: input.deviceName,
      operatingSystem: input.operatingSystem,
      appVersion: input.appVersion,
      deviceFingerprint: input.deviceFingerprint,
      installationState: 'awaiting_activation',
      activationState: 'awaiting_activation',
      subscriptionState: null,
      businessUuid: null,
      branchUuid: null,
      businessName: null,
      branchName: null,
      planFeaturesJson: null,
      enabledModulesJson: null,
      branchSettingsJson: null,
      syncProtocolVersion: null,
      createdAt: now,
      updatedAt: now,
      activatedAt: null,
    };

    if (this.sqlite) {
      this.sqlite.prepare(`
        INSERT INTO app_installation (
          uuid, device_uuid, device_name, operating_system, app_version, device_fingerprint,
          installation_state, activation_state, subscription_state, business_uuid, branch_uuid,
          business_name, branch_name, plan_features_json, enabled_modules_json, branch_settings_json,
          sync_protocol_version, created_at, updated_at, activated_at
        ) VALUES (
          @uuid, @deviceUuid, @deviceName, @operatingSystem, @appVersion, @deviceFingerprint,
          @installationState, @activationState, @subscriptionState, @businessUuid, @branchUuid,
          @businessName, @branchName, @planFeaturesJson, @enabledModulesJson, @branchSettingsJson,
          @syncProtocolVersion, @createdAt, @updatedAt, @activatedAt
        )
      `).run(record);
      return record;
    }

    this.db.insert(appInstallation).values(record).run();
    return record;
  }

  findCurrent(): AppInstallationRecord | null {
    if (this.sqlite) {
      return (this.sqlite.prepare(appInstallationSelectSql('ORDER BY id DESC LIMIT 1')).get() as AppInstallationRecord | undefined) ?? null;
    }

    return this.db
      .select()
      .from(appInstallation)
      .orderBy(appInstallation.createdAt, 'desc')
      .limit(1)
      .get();
  }

  findByDeviceUuid(deviceUuid: string): AppInstallationRecord | null {
    if (this.sqlite) {
      return (this.sqlite.prepare(appInstallationSelectSql('WHERE device_uuid = ? LIMIT 1')).get(deviceUuid) as AppInstallationRecord | undefined) ?? null;
    }

    return this.db.select().from(appInstallation).where(appInstallation.deviceUuid.eq(deviceUuid)).get();
  }

  updateActivation(record: AppInstallationRecord, activation: Partial<AppInstallationRecord>): AppInstallationRecord {
    const updatedAt = new Date().toISOString();
    if (this.sqlite) {
      const columns: Record<keyof AppInstallationRecord, string> = {
        uuid: 'uuid',
        deviceUuid: 'device_uuid',
        deviceName: 'device_name',
        operatingSystem: 'operating_system',
        appVersion: 'app_version',
        deviceFingerprint: 'device_fingerprint',
        installationState: 'installation_state',
        activationState: 'activation_state',
        subscriptionState: 'subscription_state',
        businessUuid: 'business_uuid',
        branchUuid: 'branch_uuid',
        businessName: 'business_name',
        branchName: 'branch_name',
        planFeaturesJson: 'plan_features_json',
        enabledModulesJson: 'enabled_modules_json',
        branchSettingsJson: 'branch_settings_json',
        syncProtocolVersion: 'sync_protocol_version',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
        activatedAt: 'activated_at',
      };
      const entries = Object.entries({ ...activation, updatedAt }).filter(([key]) => key in columns);
      const assignments = entries.map(([key]) => `${columns[key as keyof AppInstallationRecord]} = @${key}`).join(', ');
      this.sqlite.prepare(`UPDATE app_installation SET ${assignments} WHERE uuid = @uuid`).run({ ...activation, updatedAt, uuid: record.uuid });
      return { ...record, ...activation, updatedAt };
    }

    this.db
      .update(appInstallation)
      .set({ ...activation, updatedAt })
      .where(eq(appInstallation.uuid, record.uuid))
      .run();

    return { ...record, ...activation, updatedAt };
  }
}

function appInstallationSelectSql(suffix: string): string {
  return `
    SELECT
      uuid,
      device_uuid AS deviceUuid,
      device_name AS deviceName,
      operating_system AS operatingSystem,
      app_version AS appVersion,
      device_fingerprint AS deviceFingerprint,
      installation_state AS installationState,
      activation_state AS activationState,
      subscription_state AS subscriptionState,
      business_uuid AS businessUuid,
      branch_uuid AS branchUuid,
      business_name AS businessName,
      branch_name AS branchName,
      plan_features_json AS planFeaturesJson,
      enabled_modules_json AS enabledModulesJson,
      branch_settings_json AS branchSettingsJson,
      sync_protocol_version AS syncProtocolVersion,
      created_at AS createdAt,
      updated_at AS updatedAt,
      activated_at AS activatedAt
    FROM app_installation
    ${suffix}
  `;
}
