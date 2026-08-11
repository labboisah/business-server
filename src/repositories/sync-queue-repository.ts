import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { syncQueue } from '../database/schema';
import type { ShopDatabase } from '../database/sqlite';

export interface SyncQueueInput {
  aggregateType: string;
  aggregateUuid: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
}

export class SyncQueueRepository {
  constructor(private readonly db: ShopDatabase, private readonly sqlite?: Database) {}

  enqueue(input: SyncQueueInput): string {
    const existingOutboxUuid = this.findExistingOutboxRecord(input.aggregateUuid);
    if (existingOutboxUuid) {
      return existingOutboxUuid;
    }

    const uuid = randomUUID();
    const now = new Date().toISOString();

    this.db.insert(syncQueue).values({
      uuid,
      aggregateType: input.aggregateType,
      aggregateUuid: input.aggregateUuid,
      payloadJson: JSON.stringify(input.payload),
      status: 'pending',
      idempotencyKey: input.idempotencyKey,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    }).run();

    return uuid;
  }

  private findExistingOutboxRecord(aggregateUuid: string): string | null {
    if (!this.sqlite) {
      return null;
    }

    const row = this.sqlite.prepare("SELECT uuid FROM sync_queue WHERE aggregate_uuid = ? AND idempotency_key LIKE 'outbox:%' LIMIT 1")
      .get(aggregateUuid) as { uuid: string } | undefined;
    return row?.uuid ?? null;
  }
}
