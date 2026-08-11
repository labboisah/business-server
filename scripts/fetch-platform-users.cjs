/**
 * Fetches staff/users from the Platform and seeds them into the local SQLite database.
 * Run after activation when the initial sync hasn't populated users yet.
 *
 * Usage:
 *   node scripts/fetch-platform-users.cjs [--db ./data/shop-development.sqlite]
 *
 * The script reads credentials from the local database (set during activation).
 * Each fetched user is upserted with force_password_change=1 so they must set
 * a new password on first login to the Shop Server.
 */

'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const http = require('node:http');
const fs = require('node:fs');

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------
const args = process.argv.slice(2);
const dbPathArg = args.indexOf('--db');
const dbPath = path.resolve(dbPathArg !== -1 ? args[dbPathArg + 1] : './data/shop-development.sqlite');

if (!fs.existsSync(dbPath)) {
  console.error('Database not found at:', dbPath);
  console.error('Pass --db <path> to specify a different location.');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Load better-sqlite3 — must be the Electron-built version in node_modules
// ---------------------------------------------------------------------------
let Database;
try {
  Database = require('better-sqlite3');
} catch {
  console.error('Cannot load better-sqlite3. Ensure node_modules is installed.');
  process.exit(1);
}

const db = new Database(dbPath, { readonly: false });
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ---------------------------------------------------------------------------
// Read activation details from the database
// ---------------------------------------------------------------------------
const installation = db.prepare(
  `SELECT business_uuid, branch_uuid, business_name, branch_name, activation_state FROM app_installation WHERE activation_state = 'activated' LIMIT 1`,
).get();

if (!installation) {
  console.error('Server is not activated. Run activation first.');
  db.close();
  process.exit(1);
}

console.log(`Activated as: ${installation.business_name} / ${installation.branch_name}`);
console.log(`Branch UUID: ${installation.branch_uuid}`);

// Decrypt and load the device credential (token stored encrypted in platform_credentials)
const credRow = db.prepare(
  `SELECT pc.encrypted_credentials, ai.uuid AS installation_uuid
   FROM platform_credentials pc
   JOIN app_installation ai ON ai.uuid = pc.installation_uuid
   WHERE ai.activation_state = 'activated'
   ORDER BY pc.created_at DESC LIMIT 1`,
).get();

// ---------------------------------------------------------------------------
// Read PLATFORM_SYNC_BASE_URL and device token from environment / .env file
// ---------------------------------------------------------------------------
function loadEnv() {
  const envFile = path.resolve('.env');
  const env = {};
  if (fs.existsSync(envFile)) {
    fs.readFileSync(envFile, 'utf8').split('\n').forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const eq = trimmed.indexOf('=');
      if (eq === -1) return;
      env[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    });
  }
  return env;
}

const env = loadEnv();
const platformBaseUrl = (env.PLATFORM_SYNC_BASE_URL ?? 'http://localhost:8000/api').replace(/\/$/, '');
const deviceToken = env.PLATFORM_SYNC_DEVICE_TOKEN ?? '';
const jwtSecret = env.SHOP_JWT_SECRET ?? 'please-change-this-secret';

if (!deviceToken) {
  console.error('PLATFORM_SYNC_DEVICE_TOKEN is not set in .env.');
  console.error('After activation the token should have been written there, or set it manually.');
  db.close();
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Role mapping (UUIDs seeded by migrations)
// ---------------------------------------------------------------------------
const ROLE_UUIDS = {
  owner:         '00000000-0000-0000-0000-000000000001',
  administrator: '00000000-0000-0000-0000-000000000002',
  admin:         '00000000-0000-0000-0000-000000000002',
  manager:       '00000000-0000-0000-0000-000000000003',
  cashier:       '00000000-0000-0000-0000-000000000004',
  storekeeper:   '00000000-0000-0000-0000-000000000005',
  accountant:    '00000000-0000-0000-0000-000000000006',
  service_staff: '00000000-0000-0000-0000-000000000007',
  supervisor:    '00000000-0000-0000-0000-000000000008',
};

// ---------------------------------------------------------------------------
// HTTP helper
// ---------------------------------------------------------------------------
function platformRequest(urlPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const fullUrl = `${platformBaseUrl}${urlPath}`;
    const parsed = new URL(fullUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const options = {
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method,
      headers: {
        Authorization: `Bearer ${deviceToken}`,
        Accept: 'application/json',
      },
    };

    const req = lib.request(options, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(raw) });
        } catch {
          reject(new Error(`Non-JSON response from platform (${res.statusCode}): ${raw.slice(0, 200)}`));
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Fetch + seed
// ---------------------------------------------------------------------------
async function fetchAndSeedUsers() {
  console.log(`\nFetching users from: ${platformBaseUrl}/branch/staff`);

  let response;
  try {
    response = await platformRequest(`/branch/staff?branch_uuid=${installation.branch_uuid}`);
  } catch (err) {
    // Fallback endpoint path
    try {
      response = await platformRequest(`/staff?branch_uuid=${installation.branch_uuid}`);
    } catch {
      throw err;
    }
  }

  if (response.status !== 200) {
    throw new Error(`Platform returned ${response.status}: ${JSON.stringify(response.body)}`);
  }

  const users = response.body.data ?? response.body.users ?? response.body ?? [];
  if (!Array.isArray(users)) {
    throw new Error(`Unexpected response shape: ${JSON.stringify(users).slice(0, 200)}`);
  }

  console.log(`Received ${users.length} user(s) from platform.`);

  if (users.length === 0) {
    console.log('No users returned. Check the platform has staff assigned to this branch.');
    return;
  }

  const now = new Date().toISOString();

  const upsertUser = db.prepare(
    `INSERT INTO users (uuid, username, staff_code, display_name, password_hash, status, force_password_change, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'active', '1', ?, ?)
     ON CONFLICT(uuid) DO UPDATE SET
       username      = excluded.username,
       display_name  = excluded.display_name,
       staff_code    = excluded.staff_code,
       status        = excluded.status,
       updated_at    = excluded.updated_at`,
  );

  const assignRole = db.prepare(
    `INSERT OR IGNORE INTO user_roles (uuid, user_uuid, role_uuid, created_at) VALUES (?, ?, ?, ?)`,
  );

  let seeded = 0;
  let skipped = 0;

  const seedAll = db.transaction(() => {
    for (const user of users) {
      const uuid       = typeof user.uuid === 'string'         ? user.uuid                              : null;
      const username   = typeof user.username === 'string'     ? user.username.trim().toLowerCase()     : null;
      const display    = typeof user.display_name === 'string' ? user.display_name                      : (username ?? '');
      const staffCode  = typeof user.staff_code === 'string'   ? user.staff_code                        : null;
      const roleName   = typeof user.role === 'string'         ? user.role.toLowerCase().replace(' ', '_') : 'administrator';

      if (!uuid || !username) {
        console.warn('  Skipping user with missing uuid or username:', JSON.stringify(user));
        skipped++;
        continue;
      }

      // Use a placeholder hash — force_password_change = '1' means they set a real password on first login
      upsertUser.run(uuid, username, staffCode, display, '', now, now);

      const roleUuid = ROLE_UUIDS[roleName] ?? ROLE_UUIDS.administrator;
      assignRole.run(crypto.randomUUID(), uuid, roleUuid, now);

      console.log(`  Seeded: ${username} (${display}) → role: ${roleName}`);
      seeded++;
    }
  });

  seedAll();
  console.log(`\nDone. Seeded ${seeded} user(s), skipped ${skipped}.`);
  console.log('Users have force_password_change=1 — they must set a password via the platform or change-password endpoint.');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
fetchAndSeedUsers()
  .catch((err) => {
    console.error('\nFailed:', err.message);
    process.exit(1);
  })
  .finally(() => db.close());
