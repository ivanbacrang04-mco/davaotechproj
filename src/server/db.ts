import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { IS_VERCEL, getBundledDataDir, getWritableDataDir } from './paths.ts';

function resolveDatabasePath(): string {
  if (process.env.DB_PATH?.trim()) {
    const customPath = path.resolve(process.cwd(), process.env.DB_PATH.trim());
    fs.mkdirSync(path.dirname(customPath), { recursive: true });
    return customPath;
  }

  if (IS_VERCEL) {
    const writableDbPath = path.join(getWritableDataDir(), 'circuit_enthusiast.db');
    if (!fs.existsSync(writableDbPath)) {
      const bundledDbPath = path.join(getBundledDataDir(), 'circuit_enthusiast.db');
      if (fs.existsSync(bundledDbPath)) {
        fs.copyFileSync(bundledDbPath, writableDbPath);
        for (const suffix of ['-wal', '-shm']) {
          if (fs.existsSync(bundledDbPath + suffix)) {
            fs.copyFileSync(bundledDbPath + suffix, writableDbPath + suffix);
          }
        }
      }
    }
    return writableDbPath;
  }

  const localDbPath = path.join(getWritableDataDir(), 'circuit_enthusiast.db');
  fs.mkdirSync(path.dirname(localDbPath), { recursive: true });
  return localDbPath;
}

const dbPath = resolveDatabasePath();

export const db = new Database(dbPath);
db.pragma(IS_VERCEL ? 'journal_mode = DELETE' : 'journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function checkpointDatabase(): void {
  if (IS_VERCEL) return;
  try {
    db.pragma('wal_checkpoint(TRUNCATE)');
  } catch {
    // ignore checkpoint errors
  }
}

export function initializeDatabase(): void {
  const schemaPath = path.resolve(process.cwd(), 'migrations', '001_schema_sqlite.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  db.exec(schemaSql);

  // Additional support inquiries table linked to users/orders
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_inquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      inquiry_type TEXT NOT NULL DEFAULT 'General',
      reference_code TEXT DEFAULT '',
      subject TEXT NOT NULL,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'In Progress', 'Resolved')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      audience TEXT NOT NULL DEFAULT 'customer' CHECK (audience IN ('customer', 'admin', 'staff')),
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      order_number TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_push_subs_audience ON push_subscriptions(audience);
    CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);
    CREATE INDEX IF NOT EXISTS idx_push_subs_order ON push_subscriptions(order_number);

    CREATE TABLE IF NOT EXISTS uploaded_assets (
      filename TEXT PRIMARY KEY,
      mime_type TEXT NOT NULL,
      data BLOB NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS product_categories (
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
      PRIMARY KEY (product_id, category_id)
    );

    CREATE INDEX IF NOT EXISTS idx_product_categories_cat ON product_categories(category_id);

    CREATE TABLE IF NOT EXISTS deleted_staff_tombstones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT DEFAULT '',
      email TEXT NOT NULL,
      deleted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_deleted_staff_email_nocase
      ON deleted_staff_tombstones(email COLLATE NOCASE);
  `);

  // Migrate users table cleanly to support sign-in by username and verified Google Gmail connection
  const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
  if (!userCols.some((c) => c.name === 'username')) {
    db.exec('ALTER TABLE users ADD COLUMN username TEXT;');
  }
  if (!userCols.some((c) => c.name === 'google_uid')) {
    db.exec("ALTER TABLE users ADD COLUMN google_uid TEXT DEFAULT '';");
  }
  if (!userCols.some((c) => c.name === 'gmail_connected')) {
    db.exec('ALTER TABLE users ADD COLUMN gmail_connected INTEGER NOT NULL DEFAULT 0;');
  }
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON users(username COLLATE NOCASE) WHERE username IS NOT NULL;'
  );

  // Backfill unique usernames for any existing accounts without one
  const usersMissingUsername = db
    .prepare("SELECT id, email, full_name FROM users WHERE username IS NULL OR TRIM(username) = ''")
    .all() as { id: number; email: string; full_name: string }[];

  for (const u of usersMissingUsername) {
    const emailPrefix = (u.email.split('@')[0] || u.full_name || `user${u.id}`)
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '')
      .slice(0, 24);
    const base = emailPrefix.length >= 3 ? emailPrefix : `user_${u.id}`;
    let candidate = base;
    let suffix = 1;
    while (
      db
        .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?')
        .get(candidate, u.id)
    ) {
      candidate = `${base.slice(0, 20)}_${suffix++}`;
    }
    db.prepare('UPDATE users SET username = ? WHERE id = ?').run(candidate, u.id);
  }

  // Migrate user_roles CHECK constraint on existing databases to allow unified 'Staff' role
  const userRolesMeta = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_roles'")
    .get() as { sql?: string } | undefined;
  if (userRolesMeta?.sql && !userRolesMeta.sql.includes("'Staff'")) {
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE user_roles_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role TEXT NOT NULL CHECK (role IN ('Super Admin', 'Admin', 'Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff', 'Customer')),
            assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(user_id, role)
          );
          INSERT INTO user_roles_new (id, user_id, role, assigned_by, created_at)
          SELECT id, user_id, role, assigned_by, created_at FROM user_roles;
          DROP TABLE user_roles;
          ALTER TABLE user_roles_new RENAME TO user_roles;
        `);
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }

  // Migrate payments CHECK constraint on existing databases to allow BPI, Cash on Delivery, and Cash Payment
  const paymentsMeta = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'payments'")
    .get() as { sql?: string } | undefined;
  if (
    paymentsMeta?.sql &&
    (!paymentsMeta.sql.includes("'BPI'") ||
      !paymentsMeta.sql.includes("'Cash on Delivery'") ||
      !paymentsMeta.sql.includes("'Cash Payment'"))
  ) {
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE payments_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            transaction_ref TEXT NOT NULL UNIQUE,
            provider TEXT NOT NULL DEFAULT 'PayMongo',
            checkout_session_id TEXT,
            payment_intent_id TEXT,
            payment_method TEXT NOT NULL CHECK (payment_method IN ('GCash', 'BPI', 'Cash on Delivery', 'Cash Payment', 'Maya', 'Credit Card', 'Debit Card', 'QR Ph')),
            amount_centavos INTEGER NOT NULL,
            currency TEXT NOT NULL DEFAULT 'PHP',
            status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Paid', 'Failed', 'Cancelled', 'Refunded', 'Partially Refunded')),
            is_simulated INTEGER NOT NULL DEFAULT 0,
            raw_metadata_json TEXT DEFAULT '{}',
            verified_at TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
          INSERT INTO payments_new (
            id, order_id, transaction_ref, provider, checkout_session_id, payment_intent_id,
            payment_method, amount_centavos, currency, status, is_simulated,
            raw_metadata_json, verified_at, created_at, updated_at
          )
          SELECT
            id, order_id, transaction_ref, provider, checkout_session_id, payment_intent_id,
            payment_method, amount_centavos, currency, status, is_simulated,
            raw_metadata_json, verified_at, created_at, updated_at
          FROM payments;
          DROP TABLE payments;
          ALTER TABLE payments_new RENAME TO payments;
          CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
        `);
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }

  // Migrate shipping table cleanly to support customer & live rider GPS tracking
  const shippingCols = db.prepare('PRAGMA table_info(shipping)').all() as { name: string }[];
  const shippingColAdds: [string, string][] = [
    ['customer_lat', 'REAL'],
    ['customer_lng', 'REAL'],
    ['rider_lat', 'REAL'],
    ['rider_lng', 'REAL'],
    ['rider_heading', 'REAL'],
    ['rider_name', "TEXT DEFAULT ''"],
    ['rider_phone', "TEXT DEFAULT ''"],
    ['rider_status', "TEXT DEFAULT ''"],
    ['rider_updated_at', 'TEXT'],
  ];
  for (const [colName, colDef] of shippingColAdds) {
    if (!shippingCols.some((c) => c.name === colName)) {
      db.exec(`ALTER TABLE shipping ADD COLUMN ${colName} ${colDef};`);
    }
  }

  seedRolePermissions();
  seedStoreSettings();
  seedCatalogAndDemoData();
  enforceAdminStaffRealGmailReset();

  db.exec(`
    INSERT OR IGNORE INTO product_categories (product_id, category_id)
    SELECT id, category_id FROM products WHERE category_id IS NOT NULL;
  `);
}

function enforceAdminStaffRealGmailReset(): void {
  const done = db
    .prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'admin_staff_gmail_reset_v1'")
    .get() as { setting_value: string } | undefined;
  if (done) return;

  db.transaction(() => {
    // Only remove accounts that are legacy dummy accounts (not verified with real @gmail.com)
    const legacyAccounts = db
      .prepare(
        `SELECT DISTINCT u.id
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         WHERE ur.role IN ('Super Admin', 'Admin', 'Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')
           AND (u.gmail_connected = 0 OR u.email NOT LIKE '%@gmail.com')`
      )
      .all() as { id: number }[];

    const delUser = db.prepare('DELETE FROM users WHERE id = ?');
    for (const acc of legacyAccounts) {
      delUser.run(acc.id);
    }
    db.prepare(
      `INSERT OR REPLACE INTO store_settings (setting_key, setting_value, updated_at)
       VALUES ('admin_staff_gmail_reset_v1', '1', datetime('now'))`
    ).run();
    db.prepare(
      `INSERT OR REPLACE INTO store_settings (setting_key, setting_value, updated_at)
       VALUES ('gmail_reset_epoch', ?, datetime('now'))`
    ).run(String(Math.floor(Date.now() / 1000)));
  })();
  checkpointDatabase();
}

function seedRolePermissions(): void {
  const matrix: Record<string, [string, string][]> = {
    'Super Admin': [['*', 'Full unrestricted platform access']],
    Admin: [
      ['dashboard.view', 'View analytics overview'],
      ['products.manage', 'Create, edit, delete products'],
      ['inventory.manage', 'Adjust stock and inspect logs'],
      ['orders.manage', 'Confirm, update status, cancel orders'],
      ['payments.view', 'View payment ledger'],
      ['payments.verify', 'Verify PayMongo payment status'],
      ['payments.refund', 'Process PayMongo refunds'],
      ['customers.manage', 'View and manage customer accounts'],
      ['promotions.manage', 'Manage promotions and coupon codes'],
      ['reports.export', 'Generate and export PDF/Excel reports'],
      ['staff.manage', 'Create and manage staff accounts'],
      ['settings.manage', 'Update store settings'],
    ],
    Staff: [
      ['dashboard.view', 'View staff operations queue'],
      ['orders.manage', 'Process orders, sales fulfillment, and courier tracking'],
      ['inventory.manage', 'Perform stock-in, stock-out, and view inventory logs'],
      ['payments.view', 'Review payment transactions'],
      ['payments.verify', 'Verify PayMongo payment status'],
      ['customers.manage', 'View and update customer inquiries'],
    ],
    'Sales Staff': [
      ['dashboard.view', 'View sales overview'],
      ['orders.manage', 'Process orders and add tracking numbers'],
      ['customers.manage', 'View customer order inquiries'],
      ['promotions.manage', 'View and apply promotions'],
      ['reports.export', 'Export order and sales reports'],
    ],
    'Inventory Staff': [
      ['dashboard.view', 'View inventory overview'],
      ['products.manage', 'Manage product specifications and stock'],
      ['inventory.manage', 'Perform stock-in, stock-out, and view logs'],
      ['reports.export', 'Export inventory stock reports'],
    ],
    'Payment Staff': [
      ['dashboard.view', 'View payment summary'],
      ['payments.view', 'Review payment transactions'],
      ['payments.verify', 'Verify PayMongo payment status'],
      ['payments.refund', 'Process eligible refunds'],
      ['orders.manage', 'Update order payment states'],
      ['reports.export', 'Export financial and refund reports'],
    ],
  };

  const count = (db.prepare('SELECT COUNT(*) as c FROM role_permissions').get() as { c: number }).c;
  const insert = db.prepare(
    'INSERT OR IGNORE INTO role_permissions (role, permission, description) VALUES (?, ?, ?)'
  );
  const tx = db.transaction(() => {
    if (count === 0) {
      for (const [role, perms] of Object.entries(matrix)) {
        for (const [perm, desc] of perms) {
          insert.run(role, perm, desc);
        }
      }
    } else {
      for (const [perm, desc] of matrix.Staff) {
        insert.run('Staff', perm, desc);
      }
    }
  });
  tx();
}

function seedStoreSettings(): void {
  const defaults: [string, string][] = [
    ['store_name', 'DAVAO TECH BARGAIN'],
    ['store_tagline', 'Precision PC Hardware & Custom Engineering'],
    ['store_email', ''],
    ['store_phone', ''],
    ['store_address', 'https://maps.app.goo.gl/bhTvj13Rauw4yZA49'],
    ['facebook_url', ''],
    ['messenger_url', ''],
    ['shipping_mode', 'free'],
    ['shipping_base_fee_centavos', '0'],
    ['shipping_flat_fee_centavos', '0'],
    ['free_shipping_threshold_centavos', '0'],
    ['tax_rate_percent', '12'],
    ['paymongo_mode', process.env.PAYMONGO_MODE || 'test'],
    ['notify_email_enabled', '1'],
    ['gcash_enabled', '1'],
    ['gcash_mode', 'direct_qr'],
    ['gcash_account_name', ''],
    ['gcash_account_number', ''],
    ['gcash_qr_url', ''],
    ['gcash_instructions', 'Scan the GCash QR code or send exact amount, then enter your GCash Reference No. below.'],
    ['bpi_enabled', '1'],
    ['bpi_account_name', ''],
    ['bpi_account_number', ''],
    ['bpi_qr_url', ''],
    ['bpi_instructions', 'Scan the BPI QR code or transfer to our BPI account, then enter your BPI Reference No. below.'],
    ['cod_enabled', '1'],
    ['cash_payment_enabled', '1'],
  ];

  const stmt = db.prepare(
    'INSERT OR IGNORE INTO store_settings (setting_key, setting_value) VALUES (?, ?)'
  );
  for (const [k, v] of defaults) {
    stmt.run(k, v);
  }

  const freeApplied = db
    .prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'shipping_free_default_applied'")
    .get() as { setting_value: string } | undefined;
  if (!freeApplied) {
    const upsert = db.prepare(
      `INSERT INTO store_settings (setting_key, setting_value) VALUES (?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`
    );
    upsert.run('shipping_mode', 'free');
    upsert.run('shipping_base_fee_centavos', '0');
    upsert.run('shipping_flat_fee_centavos', '0');
    upsert.run('free_shipping_threshold_centavos', '0');
    upsert.run('shipping_free_default_applied', '1');
  }

  db.prepare(
    "UPDATE store_settings SET setting_value = 'DAVAO TECH BARGAIN' WHERE setting_key = 'store_name' AND setting_value LIKE 'CIRCUIT ENTHUSIAST%'"
  ).run();
  db.prepare(
    "UPDATE brands SET name = 'Davao Tech Bargain', slug = 'davao-tech-bargain' WHERE slug = 'circuit-enthusiast'"
  ).run();
  db.prepare(
    "UPDATE products SET name = 'Davao Tech Bargain Apex 4080S Custom Gaming PC', slug = 'davao-tech-bargain-apex-4080s-pc' WHERE sku = 'CE-SYS-APEX90' AND name LIKE 'Circuit Enthusiast%'"
  ).run();
}

function seedCatalogAndDemoData(): void {
  const categoriesSeed: [string, string, string, number][] = [
    // LAPTOPS (Primary Focus)
    ['LAPTOPS', 'Gaming Laptops', 'gaming-laptops', 1],
    ['LAPTOPS', 'Office Laptops', 'office-laptops', 2],
    ['LAPTOPS', 'Mall Pull-Out Units', 'mall-pull-out-units', 3],
    ['LAPTOPS', 'MacBooks & Ultrabooks', 'macbooks-ultrabooks', 4],
    ['LAPTOPS', 'Budget Laptops', 'budget-laptops', 5],
    ['LAPTOPS', 'Brand New Laptops', 'brand-new-laptops', 6],
    ['LAPTOPS', 'Pre-Owned / Surplus Laptops', 'pre-owned-laptops', 7],
    ['LAPTOPS', 'Trade-In & Clearance Units', 'trade-in-units', 8],
    // DESKTOP
    ['DESKTOP', 'Gaming Desktop PC', 'gaming-pc', 9],
    ['DESKTOP', 'Office & Work Desktop PC', 'office-pc', 10],
    ['DESKTOP', 'Mini PC & Compact Systems', 'mini-pc', 11],
    ['DESKTOP', 'All-in-One PC', 'all-in-one-pc', 12],
    // PARTS & OTHERS
    ['PARTS & OTHERS', 'Processor / CPU', 'cpu', 12],
    ['PARTS & OTHERS', 'Graphics Card / GPU', 'gpu', 13],
    ['PARTS & OTHERS', 'Motherboard', 'motherboard', 14],
    ['PARTS & OTHERS', 'Laptop & Desktop RAM', 'ram', 15],
    ['PARTS & OTHERS', 'NVMe & SATA SSD', 'ssd', 16],
    ['PARTS & OTHERS', 'HDD Storage', 'hdd', 17],
    ['PARTS & OTHERS', 'Power Supply (PSU)', 'psu', 18],
    ['PARTS & OTHERS', 'CPU Cooler & Fans', 'cpu-cooler', 19],
    ['PARTS & OTHERS', 'Computer Case', 'computer-case', 20],
    // MONITORS & ACCESSORIES
    ['MONITORS & ACCESSORIES', 'Monitors', 'gaming-monitor', 21],
    ['MONITORS & ACCESSORIES', 'Keyboards & Mice', 'gaming-keyboard', 22],
    ['MONITORS & ACCESSORIES', 'Headsets & Audio', 'gaming-headset', 23],
    ['MONITORS & ACCESSORIES', 'Laptop Chargers & Batteries', 'laptop-chargers', 24],
    ['MONITORS & ACCESSORIES', 'Laptop Bags, Sleeves & Stands', 'laptop-bags', 25],
    ['MONITORS & ACCESSORIES', 'USB Hubs, Cables & Adapters', 'usb-hub', 26],
    ['MONITORS & ACCESSORIES', 'Webcams, Speakers & Misc', 'other-accessories', 27],
  ];

  const brandsSeed: [string, string, string][] = [
    ['Lenovo', 'lenovo', 'China'],
    ['Dell', 'dell', 'USA'],
    ['HP', 'hp', 'USA'],
    ['Acer', 'acer', 'Taiwan'],
    ['ASUS', 'asus', 'Taiwan'],
    ['ASUS ROG', 'asus-rog', 'Taiwan'],
    ['Apple', 'apple', 'USA'],
    ['MSI', 'msi', 'Taiwan'],
    ['Razer', 'razer', 'USA'],
    ['Gigabyte', 'gigabyte', 'Taiwan'],
    ['AMD', 'amd', 'USA'],
    ['Intel', 'intel', 'USA'],
    ['NVIDIA', 'nvidia', 'USA'],
    ['Samsung', 'samsung', 'South Korea'],
    ['Kingston', 'kingston', 'USA'],
    ['Corsair', 'corsair', 'USA'],
    ['Logitech', 'logitech', 'Switzerland'],
    ['Anker', 'anker', 'China'],
    ['Davao Tech Bargain', 'davao-tech-bargain', 'Philippines'],
  ];

  const insertBrandIgnore = db.prepare(
    'INSERT OR IGNORE INTO brands (name, slug, country) VALUES (?, ?, ?)'
  );

  const existingCats = (db.prepare('SELECT COUNT(*) as c FROM categories').get() as { c: number }).c;
  const existingProducts = (db.prepare('SELECT COUNT(*) as c FROM products').get() as { c: number }).c;
  const catSchemaRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'categories'")
    .get() as { sql?: string } | undefined;
  const hasOldConstraint = Boolean(catSchemaRow?.sql?.includes('COMPUTER COMPONENTS'));
  const hasOldGroup = Boolean(
    db.prepare("SELECT 1 FROM categories WHERE parent_group = 'COMPUTER COMPONENTS' LIMIT 1").get()
  );

  if ((hasOldConstraint || hasOldGroup) && existingProducts === 0) {
    const migrateTx = db.transaction(() => {
      if (hasOldConstraint) {
        db.exec(`
          DROP TABLE IF EXISTS categories;
          CREATE TABLE categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            parent_group TEXT NOT NULL,
            name TEXT NOT NULL,
            slug TEXT NOT NULL UNIQUE,
            description TEXT DEFAULT '',
            display_order INTEGER NOT NULL DEFAULT 0
          );
        `);
      } else {
        db.prepare('DELETE FROM categories').run();
      }
      const insertCat = db.prepare(
        'INSERT INTO categories (parent_group, name, slug, display_order) VALUES (?, ?, ?, ?)'
      );
      for (const [group, name, slug, order] of categoriesSeed) {
        insertCat.run(group, name, slug, order);
      }
      for (const [name, slug, country] of brandsSeed) {
        insertBrandIgnore.run(name, slug, country);
      }
      db.prepare(
        "INSERT OR REPLACE INTO store_settings (setting_key, setting_value) VALUES ('cat_v2_migrated', '1')"
      ).run();
    });
    migrateTx();
    return;
  }

  if (existingCats > 0) {
    const v2Done = db
      .prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'cat_v2_migrated'")
      .get() as { setting_value: string } | undefined;

    if (!v2Done) {
      db.transaction(() => {
        db.prepare(
          "UPDATE categories SET parent_group = 'GAMING LAPTOPS' WHERE parent_group = 'GAMING & OFFICE LAPTOPS'"
        ).run();
        db.prepare(
          "UPDATE categories SET parent_group = 'DESKTOP PCS' WHERE parent_group = 'DESKTOP PCS & SYSTEMS'"
        ).run();
        db.prepare(
          "UPDATE categories SET parent_group = 'PARTS & OTHERS' WHERE parent_group = 'PARTS & UPGRADES'"
        ).run();

        const officeCat = db
          .prepare("SELECT id FROM categories WHERE slug = 'office-laptops'")
          .get() as { id: number } | undefined;
        if (officeCat) {
          const gamingCat = db
            .prepare("SELECT id FROM categories WHERE slug = 'gaming-laptops' LIMIT 1")
            .get() as { id: number } | undefined;
          if (gamingCat) {
            db.prepare('UPDATE products SET category_id = ? WHERE category_id = ?').run(
              gamingCat.id,
              officeCat.id
            );
          }
          db.prepare('DELETE FROM categories WHERE id = ?').run(officeCat.id);
        }

        const mallPullOut = db
          .prepare("SELECT id FROM categories WHERE slug = 'mall-pull-out-units'")
          .get() as { id: number } | undefined;
        if (!mallPullOut) {
          db.prepare(
            "INSERT INTO categories (parent_group, name, slug, display_order) VALUES ('GAMING LAPTOPS', 'Mall Pull-Out Units', 'mall-pull-out-units', 2)"
          ).run();
        } else {
          db.prepare(
            "UPDATE categories SET parent_group = 'GAMING LAPTOPS', display_order = 2 WHERE id = ?"
          ).run(mallPullOut.id);
        }

        db.prepare(
          "INSERT OR REPLACE INTO store_settings (setting_key, setting_value) VALUES ('cat_v2_migrated', '1')"
        ).run();
      })();
    }

    const v3Done = db
      .prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'cat_v3_migrated'")
      .get() as { setting_value: string } | undefined;

    if (!v3Done) {
      db.transaction(() => {
        db.prepare(
          "UPDATE categories SET parent_group = 'LAPTOPS' WHERE parent_group IN ('GAMING LAPTOPS', 'GAMING & OFFICE LAPTOPS')"
        ).run();
        db.prepare(
          "UPDATE categories SET parent_group = 'DESKTOP' WHERE parent_group IN ('DESKTOP PCS', 'DESKTOP PCS & SYSTEMS')"
        ).run();
        db.prepare(
          "UPDATE categories SET name = 'Budget Laptops' WHERE slug = 'budget-laptops' OR name = 'Student & Budget Laptops'"
        ).run();

        const officeCat = db
          .prepare(
            "SELECT id FROM categories WHERE slug = 'office-laptops' OR (parent_group = 'LAPTOPS' AND LOWER(name) = 'office laptops')"
          )
          .get() as { id: number } | undefined;
        if (!officeCat) {
          db.prepare(
            "INSERT INTO categories (parent_group, name, slug, display_order) VALUES ('LAPTOPS', 'Office Laptops', 'office-laptops', 2)"
          ).run();
        } else {
          db.prepare(
            "UPDATE categories SET parent_group = 'LAPTOPS', name = 'Office Laptops', display_order = 2 WHERE id = ?"
          ).run(officeCat.id);
        }

        db.prepare(
          "INSERT OR REPLACE INTO store_settings (setting_key, setting_value) VALUES ('cat_v3_migrated', '1')"
        ).run();
      })();
    }
    return;
  }

  const tx = db.transaction(() => {
    const insertCat = db.prepare(
      'INSERT INTO categories (parent_group, name, slug, display_order) VALUES (?, ?, ?, ?)'
    );
    for (const [group, name, slug, order] of categoriesSeed) {
      insertCat.run(group, name, slug, order);
    }
    for (const [name, slug, country] of brandsSeed) {
      insertBrandIgnore.run(name, slug, country);
    }
    db.prepare(
      "INSERT OR REPLACE INTO store_settings (setting_key, setting_value) VALUES ('cat_v2_migrated', '1')"
    ).run();
    db.prepare(
      "INSERT OR REPLACE INTO store_settings (setting_key, setting_value) VALUES ('cat_v3_migrated', '1')"
    ).run();
  });

  tx();
}
