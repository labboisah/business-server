import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { AuditLogRepository } from '../../repositories/audit-log-repository';
import type { SyncQueueRepository } from '../../repositories/sync-queue-repository';

export class ShareholderOperationsService {
  constructor(private readonly sqlite: Database, private readonly auditLogs: AuditLogRepository, private readonly syncQueue: SyncQueueRepository) {}

  listModuleAccess(moduleKey = 'shareholders') {
    const moduleSetting = this.sqlite.prepare(`
      SELECT
        module_key AS moduleKey,
        plan_allowed AS planAllowed,
        business_enabled AS businessEnabled,
        branch_effective_status AS branchEffectiveStatus,
        effective_value_json AS effectiveValueJson,
        updated_at AS updatedAt
      FROM module_settings
      WHERE module_key = ?
      ORDER BY last_received_at DESC, updated_at DESC
      LIMIT 1
    `).get(moduleKey) as {
      moduleKey: string;
      planAllowed: string;
      businessEnabled: string;
      branchEffectiveStatus: string;
      effectiveValueJson: string | null;
      updatedAt: string;
    } | undefined;

    if (!moduleSetting) {
      const installation = this.readInstallationFlags();
      const planAllowed = installation.plan.includes(moduleKey);
      const businessEnabled = installation.modules.includes(moduleKey);
      const branchEnabled = installation.settings[moduleKey] === true;
      return {
        moduleKey,
        planAllowed,
        businessEnabled,
        branchEnabled,
        enabled: planAllowed && businessEnabled && branchEnabled,
      };
    }

    const planAllowed = moduleSetting.planAllowed === '1';
    const businessEnabled = moduleSetting.businessEnabled === '1';
    const branchEnabled = moduleSetting.branchEffectiveStatus.toLowerCase() === 'enabled';
    return {
      moduleKey: moduleSetting.moduleKey,
      planAllowed,
      businessEnabled,
      branchEnabled,
      enabled: planAllowed && businessEnabled && branchEnabled,
      effectiveValue: moduleSetting.effectiveValueJson ? JSON.parse(moduleSetting.effectiveValueJson) : null,
      updatedAt: moduleSetting.updatedAt,
    };
  }

  operationalSnapshot(filter?: { shareholderUuid?: string; from?: string; to?: string }) {
    this.assertEnabled();

    const shareholders = this.sqlite.prepare(`
      SELECT
        ps.uuid AS shareholderUuid,
        ps.name AS shareholder,
        COALESCE((
          SELECT SUM(CAST(psd.approved_entitlement AS REAL))
          FROM platform_shareholder_distributions psd
          WHERE psd.shareholder_uuid = ps.uuid AND psd.status = 'approved'
        ), 0) AS approvedEntitlement,
        COALESCE((
          SELECT SUM(CAST(sp.amount AS REAL))
          FROM shareholder_payments sp
          WHERE sp.shareholder_uuid = ps.uuid
            AND (? IS NULL OR date(sp.created_at) >= date(?))
            AND (? IS NULL OR date(sp.created_at) <= date(?))
        ), 0) AS amountAlreadyPaid
      FROM platform_shareholders ps
      WHERE ps.status = 'active'
        AND (? IS NULL OR ps.uuid = ?)
      ORDER BY ps.name ASC
    `).all(
      filter?.from ?? null,
      filter?.from ?? null,
      filter?.to ?? null,
      filter?.to ?? null,
      filter?.shareholderUuid ?? null,
      filter?.shareholderUuid ?? null,
    ) as Array<{
      shareholderUuid: string;
      shareholder: string;
      approvedEntitlement: number;
      amountAlreadyPaid: number;
    }>;

    const distributions = this.sqlite.prepare(`
      SELECT
        psd.uuid AS distributionUuid,
        psd.shareholder_uuid AS shareholderUuid,
        ps.name AS shareholder,
        psd.approved_entitlement AS approvedEntitlement,
        COALESCE((SELECT SUM(CAST(sp.amount AS REAL)) FROM shareholder_payments sp WHERE sp.platform_distribution_uuid = psd.uuid), 0) AS amountAlreadyPaid,
        psd.status,
        psd.synced_at AS syncedAt
      FROM platform_shareholder_distributions psd
      JOIN platform_shareholders ps ON ps.uuid = psd.shareholder_uuid
      WHERE psd.status = 'approved'
        AND (? IS NULL OR psd.shareholder_uuid = ?)
      ORDER BY psd.synced_at DESC
    `).all(
      filter?.shareholderUuid ?? null,
      filter?.shareholderUuid ?? null,
    ) as Array<{
      distributionUuid: string;
      shareholderUuid: string;
      shareholder: string;
      approvedEntitlement: string;
      amountAlreadyPaid: number;
      status: string;
      syncedAt: string;
    }>;

    const paymentHistory = this.sqlite.prepare(`
      SELECT
        sp.uuid,
        sp.platform_distribution_uuid AS platformDistributionUuid,
        sp.shareholder_uuid AS shareholderUuid,
        ps.name AS shareholder,
        sp.amount,
        sp.payment_method AS paymentMethod,
        sp.reference,
        sp.created_at AS createdAt
      FROM shareholder_payments sp
      JOIN platform_shareholders ps ON ps.uuid = sp.shareholder_uuid
      WHERE (? IS NULL OR sp.shareholder_uuid = ?)
        AND (? IS NULL OR date(sp.created_at) >= date(?))
        AND (? IS NULL OR date(sp.created_at) <= date(?))
      ORDER BY sp.created_at DESC
    `).all(
      filter?.shareholderUuid ?? null,
      filter?.shareholderUuid ?? null,
      filter?.from ?? null,
      filter?.from ?? null,
      filter?.to ?? null,
      filter?.to ?? null,
    );

    const capitalContributions = this.sqlite.prepare(`
      SELECT
        scc.uuid,
        scc.shareholder_uuid AS shareholderUuid,
        ps.name AS shareholder,
        scc.amount,
        scc.reference,
        scc.created_at AS createdAt
      FROM shareholder_capital_contributions scc
      JOIN platform_shareholders ps ON ps.uuid = scc.shareholder_uuid
      WHERE (? IS NULL OR scc.shareholder_uuid = ?)
        AND (? IS NULL OR date(scc.created_at) >= date(?))
        AND (? IS NULL OR date(scc.created_at) <= date(?))
      ORDER BY scc.created_at DESC
    `).all(
      filter?.shareholderUuid ?? null,
      filter?.shareholderUuid ?? null,
      filter?.from ?? null,
      filter?.from ?? null,
      filter?.to ?? null,
      filter?.to ?? null,
    );

    const shareholderLoans = this.sqlite.prepare(`
      SELECT
        sl.uuid,
        sl.shareholder_uuid AS shareholderUuid,
        ps.name AS shareholder,
        sl.principal_amount AS principalAmount,
        sl.outstanding_balance AS outstandingBalance,
        sl.reference,
        sl.created_at AS createdAt,
        COALESCE((SELECT SUM(CAST(slp.amount AS REAL)) FROM shareholder_loan_payments slp WHERE slp.loan_uuid = sl.uuid), 0) AS totalRepaid
      FROM shareholder_loans sl
      JOIN platform_shareholders ps ON ps.uuid = sl.shareholder_uuid
      WHERE (? IS NULL OR sl.shareholder_uuid = ?)
      ORDER BY sl.created_at DESC
    `).all(
      filter?.shareholderUuid ?? null,
      filter?.shareholderUuid ?? null,
    );

    const loanRepayments = this.sqlite.prepare(`
      SELECT
        slp.uuid,
        slp.loan_uuid AS loanUuid,
        sl.shareholder_uuid AS shareholderUuid,
        ps.name AS shareholder,
        slp.amount,
        slp.reference,
        slp.created_at AS createdAt
      FROM shareholder_loan_payments slp
      JOIN shareholder_loans sl ON sl.uuid = slp.loan_uuid
      JOIN platform_shareholders ps ON ps.uuid = sl.shareholder_uuid
      WHERE (? IS NULL OR sl.shareholder_uuid = ?)
        AND (? IS NULL OR date(slp.created_at) >= date(?))
        AND (? IS NULL OR date(slp.created_at) <= date(?))
      ORDER BY slp.created_at DESC
    `).all(
      filter?.shareholderUuid ?? null,
      filter?.shareholderUuid ?? null,
      filter?.from ?? null,
      filter?.from ?? null,
      filter?.to ?? null,
      filter?.to ?? null,
    );

    const reversals = this.sqlite.prepare(`
      SELECT
        sat.uuid,
        sat.shareholder_uuid AS shareholderUuid,
        ps.name AS shareholder,
        sat.transaction_type AS transactionType,
        sat.amount,
        sat.reference_uuid AS referenceUuid,
        sat.reversal_of_uuid AS reversalOfUuid,
        sat.metadata_json AS metadataJson,
        sat.created_at AS createdAt
      FROM shareholder_account_transactions sat
      JOIN platform_shareholders ps ON ps.uuid = sat.shareholder_uuid
      WHERE sat.transaction_type = 'reversal'
        AND (? IS NULL OR sat.shareholder_uuid = ?)
        AND (? IS NULL OR date(sat.created_at) >= date(?))
        AND (? IS NULL OR date(sat.created_at) <= date(?))
      ORDER BY sat.created_at DESC
    `).all(
      filter?.shareholderUuid ?? null,
      filter?.shareholderUuid ?? null,
      filter?.from ?? null,
      filter?.from ?? null,
      filter?.to ?? null,
      filter?.to ?? null,
    );

    const accountTransactions = this.sqlite.prepare(`
      SELECT
        sat.uuid,
        sat.shareholder_uuid AS shareholderUuid,
        ps.name AS shareholder,
        sat.transaction_type AS transactionType,
        sat.amount,
        sat.reference_uuid AS referenceUuid,
        sat.reversal_of_uuid AS reversalOfUuid,
        sat.metadata_json AS metadataJson,
        sat.created_at AS createdAt
      FROM shareholder_account_transactions sat
      JOIN platform_shareholders ps ON ps.uuid = sat.shareholder_uuid
      WHERE (? IS NULL OR sat.shareholder_uuid = ?)
        AND (? IS NULL OR date(sat.created_at) >= date(?))
        AND (? IS NULL OR date(sat.created_at) <= date(?))
      ORDER BY sat.created_at DESC
    `).all(
      filter?.shareholderUuid ?? null,
      filter?.shareholderUuid ?? null,
      filter?.from ?? null,
      filter?.from ?? null,
      filter?.to ?? null,
      filter?.to ?? null,
    );

    return {
      shareholders: shareholders.map((row) => ({
        ...row,
        outstandingAmount: Math.max(row.approvedEntitlement - row.amountAlreadyPaid, 0),
      })),
      approvedDistributions: distributions.map((row) => ({
        ...row,
        outstandingAmount: Math.max(Number(row.approvedEntitlement) - row.amountAlreadyPaid, 0),
      })),
      paymentHistory,
      capitalContributions,
      shareholderLoans,
      loanRepayments,
      accountTransactions,
      reversals,
      platformAuthoritativeRestrictions: [
        'Ownership editing',
        'Share creation',
        'Share transfer',
        'Profit-period approval',
        'Distribution entitlement editing',
      ],
    };
  }

  async recordDistributionPayment(input: { platformDistributionUuid: string; amount: string; paymentMethod: string; reference?: string; authorizedByUserUuid: string }) {
    this.assertEnabled();
    const payment = this.sqlite.transaction(() => {
      const distribution = this.sqlite.prepare("SELECT shareholder_uuid AS shareholderUuid, approved_entitlement AS approvedEntitlement FROM platform_shareholder_distributions WHERE uuid = ? AND status = 'approved'").get(input.platformDistributionUuid) as { shareholderUuid: string; approvedEntitlement: string } | undefined;
      if (!distribution) throw new Error('Approved Platform distribution not found');
      const paid = this.sum('shareholder_payments', 'amount', 'platform_distribution_uuid', input.platformDistributionUuid);
      if (paid + this.num(input.amount) > this.num(distribution.approvedEntitlement)) throw new Error('Distribution payment exceeds Platform-approved entitlement');
      const now = new Date().toISOString(); const record = { uuid: randomUUID(), platformDistributionUuid: input.platformDistributionUuid, shareholderUuid: distribution.shareholderUuid, amount: input.amount, paymentMethod: input.paymentMethod, reference: input.reference ?? null, createdAt: now };
      this.sqlite.prepare('INSERT INTO shareholder_payments (uuid, platform_distribution_uuid, shareholder_uuid, amount, payment_method, reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(record.uuid, record.platformDistributionUuid, record.shareholderUuid, record.amount, record.paymentMethod, record.reference, now);
      this.ledger(record.shareholderUuid, 'distribution_payment', -this.num(input.amount), record.uuid, null, { platformDistributionUuid: record.platformDistributionUuid, authorizedByUserUuid: input.authorizedByUserUuid }, now); return record;
    })(); this.audit('shareholder.distribution_payment_recorded', 'shareholder_payment', payment.uuid, payment); return payment;
  }

  async recordCapitalContribution(input: { shareholderUuid: string; amount: string; reference?: string; authorizedByUserUuid: string }) { this.assertEnabled(); this.requirePlatformShareholder(input.shareholderUuid); const now = new Date().toISOString(); const record = { uuid: randomUUID(), ...input, reference: input.reference ?? null, createdAt: now }; this.sqlite.transaction(() => { this.sqlite.prepare('INSERT INTO shareholder_capital_contributions (uuid, shareholder_uuid, amount, reference, created_at) VALUES (?, ?, ?, ?, ?)').run(record.uuid, record.shareholderUuid, record.amount, record.reference, now); this.ledger(record.shareholderUuid, 'capital_contribution', this.num(record.amount), record.uuid, null, { authorizedByUserUuid: input.authorizedByUserUuid }, now); })(); this.audit('shareholder.capital_contribution_recorded', 'shareholder_capital_contribution', record.uuid, record); return record; }
  async recordLoan(input: { shareholderUuid: string; amount: string; reference?: string; authorizedByUserUuid: string }) { this.assertEnabled(); this.requirePlatformShareholder(input.shareholderUuid); const now = new Date().toISOString(); const record = { uuid: randomUUID(), shareholderUuid: input.shareholderUuid, principalAmount: input.amount, outstandingBalance: input.amount, reference: input.reference ?? null, createdAt: now }; this.sqlite.transaction(() => { this.sqlite.prepare('INSERT INTO shareholder_loans (uuid, shareholder_uuid, principal_amount, outstanding_balance, reference, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(record.uuid, record.shareholderUuid, record.principalAmount, record.outstandingBalance, record.reference, now); this.ledger(record.shareholderUuid, 'loan_to_business', this.num(record.principalAmount), record.uuid, null, { authorizedByUserUuid: input.authorizedByUserUuid }, now); })(); this.audit('shareholder.loan_recorded', 'shareholder_loan', record.uuid, record); return record; }
  async repayLoan(input: { loanUuid: string; amount: string; reference?: string; authorizedByUserUuid: string }) { this.assertEnabled(); const result = this.sqlite.transaction(() => { const loan = this.sqlite.prepare('SELECT shareholder_uuid AS shareholderUuid, outstanding_balance AS outstandingBalance FROM shareholder_loans WHERE uuid = ?').get(input.loanUuid) as { shareholderUuid: string; outstandingBalance: string } | undefined; if (!loan) throw new Error('Shareholder loan not found'); if (this.num(input.amount) > this.num(loan.outstandingBalance)) throw new Error('Loan repayment exceeds outstanding balance'); const now = new Date().toISOString(); const payment = { uuid: randomUUID(), loanUuid: input.loanUuid, amount: input.amount, reference: input.reference ?? null, createdAt: now }; this.sqlite.prepare('INSERT INTO shareholder_loan_payments (uuid, loan_uuid, amount, reference, created_at) VALUES (?, ?, ?, ?, ?)').run(payment.uuid, payment.loanUuid, payment.amount, payment.reference, now); this.sqlite.prepare('UPDATE shareholder_loans SET outstanding_balance = ? WHERE uuid = ?').run(this.format(this.num(loan.outstandingBalance) - this.num(input.amount)), input.loanUuid); this.ledger(loan.shareholderUuid, 'loan_repayment', -this.num(input.amount), payment.uuid, null, { authorizedByUserUuid: input.authorizedByUserUuid }, now); return payment; })(); this.audit('shareholder.loan_repayment_recorded', 'shareholder_loan_payment', result.uuid, result); return result; }
  async recordAdjustment(input: { shareholderUuid: string; amount: string; reference?: string; authorizedByUserUuid: string }) { this.assertEnabled(); this.requirePlatformShareholder(input.shareholderUuid); const now = new Date().toISOString(); const transaction = this.ledger(input.shareholderUuid, 'approved_adjustment', this.num(input.amount), null, null, { reference: input.reference, authorizedByUserUuid: input.authorizedByUserUuid }, now); this.audit('shareholder.adjustment_recorded', 'shareholder_account_transaction', transaction.uuid, transaction); return transaction; }
  async reverseTransaction(input: { transactionUuid: string; authorizedByUserUuid: string; reason: string }) { this.assertEnabled(); const original = this.sqlite.prepare('SELECT shareholder_uuid AS shareholderUuid, transaction_type AS transactionType, amount FROM shareholder_account_transactions WHERE uuid = ?').get(input.transactionUuid) as { shareholderUuid: string; transactionType: string; amount: string } | undefined; if (!original) throw new Error('Shareholder transaction not found'); if (original.transactionType === 'reversal') throw new Error('Reversal entries cannot be reversed again'); const existingReversal = this.sqlite.prepare('SELECT uuid FROM shareholder_account_transactions WHERE reversal_of_uuid = ? LIMIT 1').get(input.transactionUuid) as { uuid: string } | undefined; if (existingReversal) throw new Error('This transaction already has an approved reversal'); const reversal = this.ledger(original.shareholderUuid, 'reversal', -this.num(original.amount), null, input.transactionUuid, { reason: input.reason, authorizedByUserUuid: input.authorizedByUserUuid }, new Date().toISOString()); this.audit('shareholder.transaction_reversed', 'shareholder_account_transaction', reversal.uuid, reversal); return reversal; }

  private requirePlatformShareholder(uuid: string) { const record = this.sqlite.prepare("SELECT uuid FROM platform_shareholders WHERE uuid = ? AND status = 'active'").get(uuid); if (!record) throw new Error('Active Platform shareholder not found'); }
  private readInstallationFlags() {
    const installation = this.sqlite.prepare('SELECT plan_features_json AS planFeatures, enabled_modules_json AS enabledModules, branch_settings_json AS branchSettings FROM app_installation ORDER BY id DESC LIMIT 1').get() as { planFeatures: string | null; enabledModules: string | null; branchSettings: string | null } | undefined;
    return {
      plan: JSON.parse(installation?.planFeatures ?? '[]') as string[],
      modules: JSON.parse(installation?.enabledModules ?? '[]') as string[],
      settings: JSON.parse(installation?.branchSettings ?? '{}') as Record<string, unknown>,
    };
  }
  private assertEnabled() {
    const access = this.listModuleAccess('shareholders');
    if (!access.enabled) {
      throw new Error('Shareholders module is not enabled for this branch');
    }
  }
  private ledger(shareholderUuid: string, transactionType: string, amount: number, referenceUuid: string | null, reversalOfUuid: string | null, metadata: Record<string, unknown>, createdAt: string) { const record = { uuid: randomUUID(), shareholderUuid, transactionType, amount: this.format(amount), referenceUuid, reversalOfUuid, metadataJson: JSON.stringify(metadata), createdAt }; this.sqlite.prepare('INSERT INTO shareholder_account_transactions (uuid, shareholder_uuid, transaction_type, amount, reference_uuid, reversal_of_uuid, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(record.uuid, record.shareholderUuid, record.transactionType, record.amount, record.referenceUuid, record.reversalOfUuid, record.metadataJson, createdAt); return record; }
  private sum(table: string, column: string, where: string, value: string) { return (this.sqlite.prepare(`SELECT COALESCE(SUM(CAST(${column} AS REAL)), 0) AS total FROM ${table} WHERE ${where} = ?`).get(value) as { total: number }).total; }
  private audit(action: string, subjectType: string, subjectUuid: string, payload: Record<string, unknown>) { this.auditLogs.record({ action, subjectType, subjectUuid, metadata: payload }); this.syncQueue.enqueue({ aggregateType: subjectType, aggregateUuid: subjectUuid, payload, idempotencyKey: `${subjectType}:${subjectUuid}` }); }
  private num(value: string) { return Number(value); } private format(value: number) { return String(value); }
}
