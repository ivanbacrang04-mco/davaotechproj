import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const dbPath = path.resolve(process.cwd(), process.env.DB_PATH || './data/circuit_enthusiast.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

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
  `);

  // Migrate users table cleanly to support sign-in by username
  const userCols = db.prepare('PRAGMA table_info(users)').all() as { name: string }[];
  if (!userCols.some((c) => c.name === 'username')) {
    db.exec('ALTER TABLE users ADD COLUMN username TEXT;');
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

  seedRolePermissions();
  seedStoreSettings();
  seedCatalogAndDemoData();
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
    ['store_address', 'Davao City, Philippines'],
    ['facebook_url', ''],
    ['messenger_url', ''],
    ['shipping_mode', 'free'],
    ['shipping_base_fee_centavos', '0'],
    ['shipping_flat_fee_centavos', '0'],
    ['free_shipping_threshold_centavos', '0'],
    ['tax_rate_percent', '12'],
    ['paymongo_mode', process.env.PAYMONGO_MODE || 'test'],
    ['notify_email_enabled', '1'],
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
    // GAMING & OFFICE LAPTOPS (Primary Focus)
    ['GAMING & OFFICE LAPTOPS', 'Gaming Laptops', 'gaming-laptops', 1],
    ['GAMING & OFFICE LAPTOPS', 'Office & Business Laptops', 'office-laptops', 2],
    ['GAMING & OFFICE LAPTOPS', 'MacBooks & Ultrabooks', 'macbooks-ultrabooks', 3],
    ['GAMING & OFFICE LAPTOPS', 'Student & Budget Laptops', 'budget-laptops', 4],
    ['GAMING & OFFICE LAPTOPS', 'Brand New Laptops', 'brand-new-laptops', 5],
    ['GAMING & OFFICE LAPTOPS', 'Pre-Owned / Surplus Laptops', 'pre-owned-laptops', 6],
    ['GAMING & OFFICE LAPTOPS', 'Trade-In & Clearance Units', 'trade-in-units', 7],
    // DESKTOP PCS & SYSTEMS
    ['DESKTOP PCS & SYSTEMS', 'Gaming Desktop PC', 'gaming-pc', 8],
    ['DESKTOP PCS & SYSTEMS', 'Office & Work Desktop PC', 'office-pc', 9],
    ['DESKTOP PCS & SYSTEMS', 'Mini PC & Compact Systems', 'mini-pc', 10],
    ['DESKTOP PCS & SYSTEMS', 'All-in-One PC', 'all-in-one-pc', 11],
    // PARTS & UPGRADES
    ['PARTS & UPGRADES', 'Processor / CPU', 'cpu', 12],
    ['PARTS & UPGRADES', 'Graphics Card / GPU', 'gpu', 13],
    ['PARTS & UPGRADES', 'Motherboard', 'motherboard', 14],
    ['PARTS & UPGRADES', 'Laptop & Desktop RAM', 'ram', 15],
    ['PARTS & UPGRADES', 'NVMe & SATA SSD', 'ssd', 16],
    ['PARTS & UPGRADES', 'HDD Storage', 'hdd', 17],
    ['PARTS & UPGRADES', 'Power Supply (PSU)', 'psu', 18],
    ['PARTS & UPGRADES', 'CPU Cooler & Fans', 'cpu-cooler', 19],
    ['PARTS & UPGRADES', 'Computer Case', 'computer-case', 20],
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
    });
    migrateTx();
    return;
  }

  if (existingCats > 0) return;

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
  });

  tx();
}
