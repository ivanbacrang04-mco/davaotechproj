// src/server/app.ts
import "dotenv/config";
import express from "express";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import fs5 from "node:fs";
import path5 from "node:path";

// src/server/db.ts
import Database from "better-sqlite3";
import fs2 from "node:fs";
import path2 from "node:path";

// src/server/paths.ts
import fs from "node:fs";
import path from "node:path";
var IS_VERCEL = Boolean(process.env.VERCEL);
function getBundledDataDir() {
  return path.resolve(process.cwd(), "data");
}
function getWritableDataDir() {
  if (IS_VERCEL) {
    const tmpDir = "/tmp/dtb_data";
    fs.mkdirSync(tmpDir, { recursive: true });
    return tmpDir;
  }
  const localDir = getBundledDataDir();
  fs.mkdirSync(localDir, { recursive: true });
  return localDir;
}
function getUploadsRootDir() {
  const dir = path.join(getWritableDataDir(), "uploads");
  fs.mkdirSync(path.join(dir, "products"), { recursive: true });
  return dir;
}

// src/server/db.ts
function resolveDatabasePath() {
  if (process.env.DB_PATH?.trim()) {
    const customPath = path2.resolve(process.cwd(), process.env.DB_PATH.trim());
    fs2.mkdirSync(path2.dirname(customPath), { recursive: true });
    return customPath;
  }
  if (IS_VERCEL) {
    const writableDbPath = path2.join(getWritableDataDir(), "circuit_enthusiast.db");
    if (!fs2.existsSync(writableDbPath)) {
      const bundledDbPath = path2.join(getBundledDataDir(), "circuit_enthusiast.db");
      if (fs2.existsSync(bundledDbPath)) {
        fs2.copyFileSync(bundledDbPath, writableDbPath);
        for (const suffix of ["-wal", "-shm"]) {
          if (fs2.existsSync(bundledDbPath + suffix)) {
            fs2.copyFileSync(bundledDbPath + suffix, writableDbPath + suffix);
          }
        }
      }
    }
    return writableDbPath;
  }
  const localDbPath = path2.join(getWritableDataDir(), "circuit_enthusiast.db");
  fs2.mkdirSync(path2.dirname(localDbPath), { recursive: true });
  return localDbPath;
}
var dbPath = resolveDatabasePath();
var db = new Database(dbPath);
db.pragma(IS_VERCEL ? "journal_mode = DELETE" : "journal_mode = WAL");
db.pragma("foreign_keys = ON");
function checkpointDatabase() {
  if (IS_VERCEL) return;
  try {
    db.pragma("wal_checkpoint(TRUNCATE)");
  } catch {
  }
}
function initializeDatabase() {
  const schemaPath = path2.resolve(process.cwd(), "migrations", "001_schema_sqlite.sql");
  const schemaSql = fs2.readFileSync(schemaPath, "utf8");
  db.exec(schemaSql);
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
  const userCols = db.prepare("PRAGMA table_info(users)").all();
  if (!userCols.some((c) => c.name === "username")) {
    db.exec("ALTER TABLE users ADD COLUMN username TEXT;");
  }
  if (!userCols.some((c) => c.name === "google_uid")) {
    db.exec("ALTER TABLE users ADD COLUMN google_uid TEXT DEFAULT '';");
  }
  if (!userCols.some((c) => c.name === "gmail_connected")) {
    db.exec("ALTER TABLE users ADD COLUMN gmail_connected INTEGER NOT NULL DEFAULT 0;");
  }
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase ON users(username COLLATE NOCASE) WHERE username IS NOT NULL;"
  );
  const usersMissingUsername = db.prepare("SELECT id, email, full_name FROM users WHERE username IS NULL OR TRIM(username) = ''").all();
  for (const u of usersMissingUsername) {
    const emailPrefix = (u.email.split("@")[0] || u.full_name || `user${u.id}`).toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 24);
    const base = emailPrefix.length >= 3 ? emailPrefix : `user_${u.id}`;
    let candidate = base;
    let suffix = 1;
    while (db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?").get(candidate, u.id)) {
      candidate = `${base.slice(0, 20)}_${suffix++}`;
    }
    db.prepare("UPDATE users SET username = ? WHERE id = ?").run(candidate, u.id);
  }
  const userRolesMeta = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_roles'").get();
  if (userRolesMeta?.sql && !userRolesMeta.sql.includes("'Staff'")) {
    db.pragma("foreign_keys = OFF");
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
      db.pragma("foreign_keys = ON");
    }
  }
  const paymentsMeta = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'payments'").get();
  if (paymentsMeta?.sql && (!paymentsMeta.sql.includes("'BPI'") || !paymentsMeta.sql.includes("'Cash on Delivery'") || !paymentsMeta.sql.includes("'Cash Payment'"))) {
    db.pragma("foreign_keys = OFF");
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
      db.pragma("foreign_keys = ON");
    }
  }
  const shippingCols = db.prepare("PRAGMA table_info(shipping)").all();
  const shippingColAdds = [
    ["customer_lat", "REAL"],
    ["customer_lng", "REAL"],
    ["rider_lat", "REAL"],
    ["rider_lng", "REAL"],
    ["rider_heading", "REAL"],
    ["rider_name", "TEXT DEFAULT ''"],
    ["rider_phone", "TEXT DEFAULT ''"],
    ["rider_status", "TEXT DEFAULT ''"],
    ["rider_updated_at", "TEXT"]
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
function enforceAdminStaffRealGmailReset() {
  const done = db.prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'admin_staff_gmail_reset_v1'").get();
  if (done) return;
  db.transaction(() => {
    const legacyAccounts = db.prepare(
      `SELECT DISTINCT u.id
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         WHERE ur.role IN ('Super Admin', 'Admin', 'Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')
           AND (u.gmail_connected = 0 OR u.email NOT LIKE '%@gmail.com')`
    ).all();
    const delUser = db.prepare("DELETE FROM users WHERE id = ?");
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
    ).run(String(Math.floor(Date.now() / 1e3)));
  })();
  checkpointDatabase();
}
function seedRolePermissions() {
  const matrix = {
    "Super Admin": [["*", "Full unrestricted platform access"]],
    Admin: [
      ["dashboard.view", "View analytics overview"],
      ["products.manage", "Create, edit, delete products"],
      ["inventory.manage", "Adjust stock and inspect logs"],
      ["orders.manage", "Confirm, update status, cancel orders"],
      ["payments.view", "View payment ledger"],
      ["payments.verify", "Verify PayMongo payment status"],
      ["payments.refund", "Process PayMongo refunds"],
      ["customers.manage", "View and manage customer accounts"],
      ["promotions.manage", "Manage promotions and coupon codes"],
      ["reports.export", "Generate and export PDF/Excel reports"],
      ["staff.manage", "Create and manage staff accounts"],
      ["settings.manage", "Update store settings"]
    ],
    Staff: [
      ["dashboard.view", "View staff operations queue"],
      ["orders.manage", "Process orders, sales fulfillment, and courier tracking"],
      ["inventory.manage", "Perform stock-in, stock-out, and view inventory logs"],
      ["payments.view", "Review payment transactions"],
      ["payments.verify", "Verify PayMongo payment status"],
      ["customers.manage", "View and update customer inquiries"]
    ],
    "Sales Staff": [
      ["dashboard.view", "View sales overview"],
      ["orders.manage", "Process orders and add tracking numbers"],
      ["customers.manage", "View customer order inquiries"],
      ["promotions.manage", "View and apply promotions"],
      ["reports.export", "Export order and sales reports"]
    ],
    "Inventory Staff": [
      ["dashboard.view", "View inventory overview"],
      ["products.manage", "Manage product specifications and stock"],
      ["inventory.manage", "Perform stock-in, stock-out, and view logs"],
      ["reports.export", "Export inventory stock reports"]
    ],
    "Payment Staff": [
      ["dashboard.view", "View payment summary"],
      ["payments.view", "Review payment transactions"],
      ["payments.verify", "Verify PayMongo payment status"],
      ["payments.refund", "Process eligible refunds"],
      ["orders.manage", "Update order payment states"],
      ["reports.export", "Export financial and refund reports"]
    ]
  };
  const count = db.prepare("SELECT COUNT(*) as c FROM role_permissions").get().c;
  const insert = db.prepare(
    "INSERT OR IGNORE INTO role_permissions (role, permission, description) VALUES (?, ?, ?)"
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
        insert.run("Staff", perm, desc);
      }
    }
  });
  tx();
}
function seedStoreSettings() {
  const defaults = [
    ["store_name", "DAVAO TECH BARGAIN"],
    ["store_tagline", "Precision PC Hardware & Custom Engineering"],
    ["store_email", ""],
    ["store_phone", ""],
    ["store_address", ""],
    ["facebook_url", ""],
    ["messenger_url", ""],
    ["shipping_mode", "free"],
    ["shipping_base_fee_centavos", "0"],
    ["shipping_flat_fee_centavos", "0"],
    ["free_shipping_threshold_centavos", "0"],
    ["tax_rate_percent", "12"],
    ["paymongo_mode", process.env.PAYMONGO_MODE || "test"],
    ["notify_email_enabled", "1"],
    ["gcash_enabled", "1"],
    ["gcash_mode", "direct_qr"],
    ["gcash_account_name", ""],
    ["gcash_account_number", ""],
    ["gcash_qr_url", ""],
    ["gcash_instructions", "Scan the GCash QR code or send exact amount, then enter your GCash Reference No. below."],
    ["bpi_enabled", "1"],
    ["bpi_account_name", ""],
    ["bpi_account_number", ""],
    ["bpi_qr_url", ""],
    ["bpi_instructions", "Scan the BPI QR code or transfer to our BPI account, then enter your BPI Reference No. below."],
    ["cod_enabled", "1"],
    ["cash_payment_enabled", "1"]
  ];
  const stmt = db.prepare(
    "INSERT OR IGNORE INTO store_settings (setting_key, setting_value) VALUES (?, ?)"
  );
  for (const [k, v] of defaults) {
    stmt.run(k, v);
  }
  const freeApplied = db.prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'shipping_free_default_applied'").get();
  if (!freeApplied) {
    const upsert = db.prepare(
      `INSERT INTO store_settings (setting_key, setting_value) VALUES (?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`
    );
    upsert.run("shipping_mode", "free");
    upsert.run("shipping_base_fee_centavos", "0");
    upsert.run("shipping_flat_fee_centavos", "0");
    upsert.run("free_shipping_threshold_centavos", "0");
    upsert.run("shipping_free_default_applied", "1");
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
function seedCatalogAndDemoData() {
  const categoriesSeed = [
    // LAPTOPS (Primary Focus)
    ["LAPTOPS", "Gaming Laptops", "gaming-laptops", 1],
    ["LAPTOPS", "Office Laptops", "office-laptops", 2],
    ["LAPTOPS", "Mall Pull-Out Units", "mall-pull-out-units", 3],
    ["LAPTOPS", "MacBooks & Ultrabooks", "macbooks-ultrabooks", 4],
    ["LAPTOPS", "Budget Laptops", "budget-laptops", 5],
    ["LAPTOPS", "Brand New Laptops", "brand-new-laptops", 6],
    ["LAPTOPS", "Pre-Owned / Surplus Laptops", "pre-owned-laptops", 7],
    ["LAPTOPS", "Trade-In & Clearance Units", "trade-in-units", 8],
    // DESKTOP
    ["DESKTOP", "Gaming Desktop PC", "gaming-pc", 9],
    ["DESKTOP", "Office & Work Desktop PC", "office-pc", 10],
    ["DESKTOP", "Mini PC & Compact Systems", "mini-pc", 11],
    ["DESKTOP", "All-in-One PC", "all-in-one-pc", 12],
    // PARTS & OTHERS
    ["PARTS & OTHERS", "Processor / CPU", "cpu", 12],
    ["PARTS & OTHERS", "Graphics Card / GPU", "gpu", 13],
    ["PARTS & OTHERS", "Motherboard", "motherboard", 14],
    ["PARTS & OTHERS", "Laptop & Desktop RAM", "ram", 15],
    ["PARTS & OTHERS", "NVMe & SATA SSD", "ssd", 16],
    ["PARTS & OTHERS", "HDD Storage", "hdd", 17],
    ["PARTS & OTHERS", "Power Supply (PSU)", "psu", 18],
    ["PARTS & OTHERS", "CPU Cooler & Fans", "cpu-cooler", 19],
    ["PARTS & OTHERS", "Computer Case", "computer-case", 20],
    // MONITORS & ACCESSORIES
    ["MONITORS & ACCESSORIES", "Monitors", "gaming-monitor", 21],
    ["MONITORS & ACCESSORIES", "Keyboards & Mice", "gaming-keyboard", 22],
    ["MONITORS & ACCESSORIES", "Headsets & Audio", "gaming-headset", 23],
    ["MONITORS & ACCESSORIES", "Laptop Chargers & Batteries", "laptop-chargers", 24],
    ["MONITORS & ACCESSORIES", "Laptop Bags, Sleeves & Stands", "laptop-bags", 25],
    ["MONITORS & ACCESSORIES", "USB Hubs, Cables & Adapters", "usb-hub", 26],
    ["MONITORS & ACCESSORIES", "Webcams, Speakers & Misc", "other-accessories", 27]
  ];
  const brandsSeed = [
    ["Lenovo", "lenovo", "China"],
    ["Dell", "dell", "USA"],
    ["HP", "hp", "USA"],
    ["Acer", "acer", "Taiwan"],
    ["ASUS", "asus", "Taiwan"],
    ["ASUS ROG", "asus-rog", "Taiwan"],
    ["Apple", "apple", "USA"],
    ["MSI", "msi", "Taiwan"],
    ["Razer", "razer", "USA"],
    ["Gigabyte", "gigabyte", "Taiwan"],
    ["AMD", "amd", "USA"],
    ["Intel", "intel", "USA"],
    ["NVIDIA", "nvidia", "USA"],
    ["Samsung", "samsung", "South Korea"],
    ["Kingston", "kingston", "USA"],
    ["Corsair", "corsair", "USA"],
    ["Logitech", "logitech", "Switzerland"],
    ["Anker", "anker", "China"],
    ["Davao Tech Bargain", "davao-tech-bargain", "Philippines"]
  ];
  const insertBrandIgnore = db.prepare(
    "INSERT OR IGNORE INTO brands (name, slug, country) VALUES (?, ?, ?)"
  );
  const existingCats = db.prepare("SELECT COUNT(*) as c FROM categories").get().c;
  const existingProducts = db.prepare("SELECT COUNT(*) as c FROM products").get().c;
  const catSchemaRow = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'categories'").get();
  const hasOldConstraint = Boolean(catSchemaRow?.sql?.includes("COMPUTER COMPONENTS"));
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
        db.prepare("DELETE FROM categories").run();
      }
      const insertCat = db.prepare(
        "INSERT INTO categories (parent_group, name, slug, display_order) VALUES (?, ?, ?, ?)"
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
    const v2Done = db.prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'cat_v2_migrated'").get();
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
        const officeCat = db.prepare("SELECT id FROM categories WHERE slug = 'office-laptops'").get();
        if (officeCat) {
          const gamingCat = db.prepare("SELECT id FROM categories WHERE slug = 'gaming-laptops' LIMIT 1").get();
          if (gamingCat) {
            db.prepare("UPDATE products SET category_id = ? WHERE category_id = ?").run(
              gamingCat.id,
              officeCat.id
            );
          }
          db.prepare("DELETE FROM categories WHERE id = ?").run(officeCat.id);
        }
        const mallPullOut = db.prepare("SELECT id FROM categories WHERE slug = 'mall-pull-out-units'").get();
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
    const v3Done = db.prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'cat_v3_migrated'").get();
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
        const officeCat = db.prepare(
          "SELECT id FROM categories WHERE slug = 'office-laptops' OR (parent_group = 'LAPTOPS' AND LOWER(name) = 'office laptops')"
        ).get();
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
      "INSERT INTO categories (parent_group, name, slug, display_order) VALUES (?, ?, ?, ?)"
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

// src/server/routes-auth.ts
import crypto2 from "node:crypto";
import { Router } from "express";

// src/server/security.ts
import crypto from "node:crypto";
import dns from "node:dns/promises";
import fs3 from "node:fs";
import path3 from "node:path";

// src/shared/gmail.ts
var DISPOSABLE_OR_NON_GMAIL_HINTS = {
  "gmal.com": "Did you mean @gmail.com? Check your spelling.",
  "gmial.com": "Did you mean @gmail.com? Check your spelling.",
  "gmaill.com": "Did you mean @gmail.com? Check your spelling.",
  "gnail.com": "Did you mean @gmail.com? Check your spelling.",
  "gmail.com.ph": "Only official @gmail.com accounts are allowed (not @gmail.com.ph).",
  "googlemail.com": "Please use your standard @gmail.com address."
};
var BLOCKED_FAKE_PREFIXES = /* @__PURE__ */ new Set([
  "test",
  "testing",
  "tester",
  "fake",
  "sample",
  "example",
  "dummy",
  "admin",
  "administrator",
  "superadmin",
  "staff",
  "user",
  "demo",
  "asdf",
  "asdfg",
  "asdfgh",
  "qwerty",
  "abcdef",
  "noreply",
  "no-reply",
  "nobody",
  "null",
  "none",
  "unknown",
  "invalid",
  "temp",
  "tempmail",
  "throwaway",
  "changeme",
  "placeholder"
]);
function validateRealGmailAddress(rawEmail) {
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  if (!email) {
    return {
      valid: false,
      email: "",
      reason: "Gmail address is required. Enter an active @gmail.com account."
    };
  }
  if (/\s/.test(email) || !email.includes("@")) {
    return {
      valid: false,
      email,
      reason: "Invalid email format. Please enter a real @gmail.com address."
    };
  }
  const parts = email.split("@");
  if (parts.length !== 2) {
    return {
      valid: false,
      email,
      reason: "Invalid email address format."
    };
  }
  const [localPart, domain] = parts;
  if (domain in DISPOSABLE_OR_NON_GMAIL_HINTS) {
    return {
      valid: false,
      email,
      reason: DISPOSABLE_OR_NON_GMAIL_HINTS[domain]
    };
  }
  if (domain !== "gmail.com") {
    return {
      valid: false,
      email,
      reason: `Only real @gmail.com accounts are accepted for Admin and Staff accounts (got "@${domain}").`
    };
  }
  if (localPart.startsWith(".") || localPart.endsWith(".") || localPart.includes("..")) {
    return {
      valid: false,
      email,
      reason: "Invalid Gmail username: dots cannot appear at the start, end, or consecutively."
    };
  }
  if (!/^[a-z0-9.]+$/.test(localPart)) {
    return {
      valid: false,
      email,
      reason: "Real Gmail usernames only allow letters (a-z), numbers (0-9), and dots (.)."
    };
  }
  const canonical = localPart.replace(/\./g, "");
  if (canonical.length < 6 || localPart.length > 30) {
    return {
      valid: false,
      email,
      reason: "Invalid Gmail account: Google requires Gmail usernames to be 6 to 30 characters long."
    };
  }
  if (!/[a-z]/.test(canonical)) {
    return {
      valid: false,
      email,
      reason: "Invalid Gmail account: Google usernames must contain at least one letter (a-z)."
    };
  }
  if (/^(.)\1{4,}$/.test(canonical) || /^(123456|1234567|12345678|654321)/.test(canonical)) {
    return {
      valid: false,
      email,
      reason: "Dummy or placeholder Gmail patterns are not allowed. Use a real personal Gmail account."
    };
  }
  const strippedDigits = canonical.replace(/\d+$/g, "");
  if (BLOCKED_FAKE_PREFIXES.has(canonical) || BLOCKED_FAKE_PREFIXES.has(strippedDigits)) {
    return {
      valid: false,
      email,
      reason: "Placeholder/test Gmail addresses (like test, fake, admin, staff, demo) are blocked. Connect a real Gmail account."
    };
  }
  return { valid: true, email };
}

// src/server/security.ts
var cachedFirebaseProjectId = null;
function getFirebaseProjectId() {
  if (cachedFirebaseProjectId) return cachedFirebaseProjectId;
  try {
    const cfgPath = path3.resolve(process.cwd(), "firebase-applet-config.json");
    if (fs3.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs3.readFileSync(cfgPath, "utf8"));
      if (parsed.projectId) {
        cachedFirebaseProjectId = parsed.projectId;
        return parsed.projectId;
      }
    }
  } catch {
  }
  cachedFirebaseProjectId = "gen-lang-client-0532258850";
  return cachedFirebaseProjectId;
}
var cachedGoogleCerts = null;
async function fetchGoogleSecureTokenCerts() {
  if (cachedGoogleCerts && cachedGoogleCerts.expiresAt > Date.now()) {
    const elapsedSec = Math.max(0, Math.floor((Date.now() - cachedGoogleCerts.fetchedAtMs) / 1e3));
    return {
      certs: cachedGoogleCerts.certs,
      nowSec: cachedGoogleCerts.googleEpochSec + elapsedSec
    };
  }
  const resp = await fetch(
    "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com"
  );
  if (!resp.ok) {
    throw new Error("Unable to verify Google Sign-In certificate right now. Please try again.");
  }
  const certs = await resp.json();
  const cacheControl = resp.headers.get("cache-control") || "";
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;
  const dateHeader = resp.headers.get("date");
  const parsedDateMs = dateHeader ? Date.parse(dateHeader) : NaN;
  const nowLocalMs = Date.now();
  const googleEpochSec = Number.isFinite(parsedDateMs) ? Math.floor(parsedDateMs / 1e3) : Math.floor(nowLocalMs / 1e3);
  cachedGoogleCerts = {
    certs,
    expiresAt: nowLocalMs + maxAgeSec * 1e3,
    googleEpochSec,
    fetchedAtMs: nowLocalMs
  };
  return { certs, nowSec: googleEpochSec };
}
var cachedGmailMxOk = null;
async function verifyGmailMxRecord() {
  if (cachedGmailMxOk && cachedGmailMxOk.expiresAt > Date.now()) {
    return cachedGmailMxOk.ok;
  }
  try {
    const records = await dns.resolveMx("gmail.com");
    const ok = Array.isArray(records) && records.length > 0;
    cachedGmailMxOk = { ok, expiresAt: Date.now() + 3600 * 1e3 };
    return ok;
  } catch {
    return true;
  }
}
var GmailVerificationError = class extends Error {
  constructor(message, code = "INVALID_GMAIL") {
    super(message);
    this.code = code;
    this.invalidGmail = true;
  }
};
async function verifyFirebaseGoogleIdToken(idToken) {
  const cleanToken = typeof idToken === "string" ? idToken.trim() : "";
  if (!cleanToken || cleanToken.split(".").length !== 3) {
    throw new GmailVerificationError(
      "Google Sign-In verification is required. Connect a real @gmail.com account first.",
      "GMAIL_VERIFICATION_REQUIRED"
    );
  }
  const [headerB64, payloadB64, sigB64] = cleanToken.split(".");
  let header = {};
  let payload = {};
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    throw new GmailVerificationError("Malformed Google verification token.", "INVALID_GMAIL");
  }
  if (header.alg !== "RS256" || !header.kid) {
    throw new GmailVerificationError("Invalid Google token algorithm or key ID.", "INVALID_GMAIL");
  }
  const certBundle = await fetchGoogleSecureTokenCerts();
  let effectiveNowSec = certBundle.nowSec;
  const certPem = certBundle.certs[header.kid];
  if (!certPem) {
    cachedGoogleCerts = null;
    const freshBundle = await fetchGoogleSecureTokenCerts();
    effectiveNowSec = freshBundle.nowSec;
    if (!freshBundle.certs[header.kid]) {
      throw new GmailVerificationError(
        "Google Sign-In certificate could not be verified. Please reconnect Google.",
        "INVALID_GMAIL"
      );
    }
    const verifierFresh = crypto.createVerify("RSA-SHA256");
    verifierFresh.update(`${headerB64}.${payloadB64}`);
    if (!verifierFresh.verify(freshBundle.certs[header.kid], Buffer.from(sigB64, "base64url"))) {
      throw new GmailVerificationError("Invalid Google Sign-In signature.", "INVALID_GMAIL");
    }
  } else {
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(`${headerB64}.${payloadB64}`);
    if (!verifier.verify(certPem, Buffer.from(sigB64, "base64url"))) {
      throw new GmailVerificationError("Invalid Google Sign-In signature.", "INVALID_GMAIL");
    }
  }
  const projectId = getFirebaseProjectId();
  const nowSec = effectiveNowSec;
  const exp = Number(payload.exp || 0);
  const iat = Number(payload.iat || 0);
  const authTime = Number(payload.auth_time || 0);
  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}` || !sub || exp <= nowSec || iat > nowSec + 300 || authTime > nowSec + 300) {
    throw new GmailVerificationError(
      "Google Sign-In session expired or project mismatch. Please sign in with Google again.",
      "GMAIL_VERIFICATION_REQUIRED"
    );
  }
  const firebaseMeta = payload.firebase || {};
  if (firebaseMeta.sign_in_provider !== "google.com") {
    throw new GmailVerificationError(
      "Account must be connected directly using Google Sign-In.",
      "GMAIL_VERIFICATION_REQUIRED"
    );
  }
  if (payload.email_verified !== true) {
    throw new GmailVerificationError(
      "Your Google account email is not verified. Use a verified Gmail account.",
      "INVALID_GMAIL"
    );
  }
  const gmailCheck = validateRealGmailAddress(payload.email);
  if (!gmailCheck.valid) {
    throw new GmailVerificationError(
      gmailCheck.reason || "Only real @gmail.com Google accounts are permitted.",
      "INVALID_GMAIL"
    );
  }
  return {
    uid: sub,
    email: gmailCheck.email,
    name: typeof payload.name === "string" ? payload.name.trim() : "",
    emailVerified: true
  };
}
var cachedFallbackSecret = null;
function deriveVercelFallbackSecret() {
  try {
    const cfgPath = path3.resolve(process.cwd(), "firebase-applet-config.json");
    const raw = fs3.existsSync(cfgPath) ? fs3.readFileSync(cfgPath, "utf8") : "dtb-vercel-default";
    return crypto.createHash("sha256").update(`dtb-auth-token-secret:${raw}`).digest("hex");
  } catch {
    return crypto.createHash("sha256").update("dtb-auth-token-secret:fallback").digest("hex");
  }
}
function getFallbackSecret() {
  if (cachedFallbackSecret) return cachedFallbackSecret;
  const bundledSecretPath = path3.join(getBundledDataDir(), ".auth_secret");
  const writableSecretPath = path3.join(getWritableDataDir(), ".auth_secret");
  try {
    for (const candidate of [writableSecretPath, bundledSecretPath]) {
      if (fs3.existsSync(candidate)) {
        const existing = fs3.readFileSync(candidate, "utf8").trim();
        if (existing.length >= 32) {
          cachedFallbackSecret = existing;
          return existing;
        }
      }
    }
    if (IS_VERCEL) {
      cachedFallbackSecret = deriveVercelFallbackSecret();
      return cachedFallbackSecret;
    }
    fs3.mkdirSync(path3.dirname(writableSecretPath), { recursive: true });
    const generated = crypto.randomBytes(32).toString("hex");
    fs3.writeFileSync(writableSecretPath, generated, { mode: 384 });
    cachedFallbackSecret = generated;
    return generated;
  } catch {
    cachedFallbackSecret = IS_VERCEL ? deriveVercelFallbackSecret() : crypto.randomBytes(32).toString("hex");
    return cachedFallbackSecret;
  }
}
function getTokenSecret() {
  return process.env.AUTH_TOKEN_SECRET?.trim() || getFallbackSecret();
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}
function signAuthToken(payload, ttlSeconds = 60 * 60 * 12) {
  const nowSec = Math.floor(Date.now() / 1e3);
  const full = {
    ...payload,
    iat: nowSec,
    exp: nowSec + ttlSeconds
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString("base64url");
  const sig = crypto.createHmac("sha256", getTokenSecret()).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifyAuthToken(token) {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", getTokenSecret()).update(encoded).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1e3)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
var ALLOWED_SNAPSHOT_STAFF_ROLES = ["Staff", "Sales Staff", "Inventory Staff", "Payment Staff"];
var ALLOWED_SNAPSHOT_ADMIN_ROLES = ["Super Admin", "Admin"];
function signStaffSnapshotToken(payload) {
  const full = {
    kind: "staff_snapshot",
    ...payload
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString("base64url");
  const sig = crypto.createHmac("sha256", getTokenSecret()).update(`staff:${encoded}`).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifyStaffSnapshotToken(token) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", getTokenSecret()).update(`staff:${encoded}`).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (parsed.kind !== "staff_snapshot" || typeof parsed.email !== "string" || !parsed.email.includes("@") || typeof parsed.username !== "string" || !/^[a-z0-9._-]{3,30}$/.test(parsed.username.toLowerCase()) || typeof parsed.fullName !== "string" || parsed.fullName.trim().length < 2 || !ALLOWED_SNAPSHOT_STAFF_ROLES.includes(parsed.role) || parsed.status !== "active" && parsed.status !== "suspended" || typeof parsed.passwordHash !== "string" || !parsed.passwordHash.includes(":")) {
      return null;
    }
    return {
      ...parsed,
      email: parsed.email.trim().toLowerCase(),
      username: parsed.username.trim().toLowerCase(),
      fullName: parsed.fullName.trim().slice(0, 120)
    };
  } catch {
    return null;
  }
}
function signAdminSnapshotToken(payload) {
  const full = {
    kind: "admin_snapshot",
    ...payload
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString("base64url");
  const sig = crypto.createHmac("sha256", getTokenSecret()).update(`admin:${encoded}`).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifyAdminSnapshotToken(token) {
  if (typeof token !== "string" || !token.includes(".")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", getTokenSecret()).update(`admin:${encoded}`).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (parsed.kind !== "admin_snapshot" || typeof parsed.email !== "string" || !parsed.email.includes("@") || typeof parsed.username !== "string" || !/^[a-z0-9._-]{3,30}$/.test(parsed.username.toLowerCase()) || typeof parsed.fullName !== "string" || parsed.fullName.trim().length < 2 || !ALLOWED_SNAPSHOT_ADMIN_ROLES.includes(parsed.role) || parsed.status !== "active" && parsed.status !== "suspended" || typeof parsed.passwordHash !== "string" || !parsed.passwordHash.includes(":")) {
      return null;
    }
    return {
      ...parsed,
      email: parsed.email.trim().toLowerCase(),
      username: parsed.username.trim().toLowerCase(),
      fullName: parsed.fullName.trim().slice(0, 120)
    };
  } catch {
    return null;
  }
}
function getSandboxWebhookSecret() {
  return process.env.PAYMONGO_WEBHOOK_SECRET?.trim() || getTokenSecret();
}
function signPayMongoStyleWebhook(rawBody, timestamp, secret) {
  const signedPayload = `${timestamp}.${rawBody}`;
  const sig = crypto.createHmac("sha256", secret).update(signedPayload).digest("hex");
  return `t=${timestamp},te=${sig},li=${sig}`;
}
function verifyPayMongoWebhookSignature(rawBody, signatureHeader, secret) {
  if (!signatureHeader) return false;
  const pairs = signatureHeader.split(",").reduce((acc, part) => {
    const [k, v] = part.split("=");
    if (k && v) acc[k.trim()] = v.trim();
    return acc;
  }, {});
  const t = pairs.t;
  const candidateSig = pairs.li || pairs.te;
  if (!t || !candidateSig) return false;
  const ts = Number(t);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1e3) - ts) > 600) {
    return false;
  }
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const a = Buffer.from(candidateSig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
function sanitizeText(value, maxLen = 500) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, maxLen);
}
function normalizeHttpUrlInput(raw, maxLen = 600) {
  const clean = sanitizeText(raw, maxLen);
  if (!clean) return { value: "", valid: true };
  if (clean.startsWith("/")) return { value: clean, valid: false };
  const candidate = /^https?:\/\//i.test(clean) ? clean : /^[a-z0-9.-]+\.[a-z]{2,}(?:[/:?#].*)?$/i.test(clean) ? `https://${clean}` : clean;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { value: clean, valid: false };
    }
    return { value: parsed.toString().slice(0, maxLen), valid: true };
  } catch {
    return { value: clean, valid: false };
  }
}
function isValidHttpUrl(url) {
  if (!url) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return null;
  return header.slice(7).trim() || null;
}
function requireCustomerOrStaff(resolveUser) {
  return (req, res, next) => {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ error: "Authentication required." });
    }
    const payload = verifyAuthToken(token);
    if (!payload) {
      return res.status(401).json({ error: "Session expired or invalid. Please sign in again." });
    }
    const user = resolveUser(payload.uid, payload);
    if (!user) {
      return res.status(401).json({ error: "Account unavailable or suspended." });
    }
    req.authUser = user;
    next();
  };
}
function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.authUser) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (req.authUser.role === "Customer") {
      return res.status(403).json({ error: "Staff authorization required." });
    }
    if (req.authUser.role === "Super Admin" || req.authUser.permissions.includes("*") || req.authUser.permissions.includes(permission)) {
      return next();
    }
    return res.status(403).json({ error: `Permission denied: requires ${permission}.` });
  };
}

// src/server/email.ts
async function sendPasswordResetEmail(toEmail, resetCode, storeName = "Davao Tech Bargain") {
  const cleanEmail = String(toEmail || "").trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    return { success: false, error: "Invalid recipient email" };
  }
  const subject = `[${storeName}] Password Reset Verification Code`;
  const htmlBody = `
    <div style="font-family: Arial, sans-serif; background-color: #07090E; color: #F4F6FA; padding: 24px; border-radius: 12px; max-width: 500px; margin: 0 auto;">
      <h2 style="color: #0088FF; margin-top: 0;">${storeName} Password Reset</h2>
      <p>Hello,</p>
      <p>We received a request to reset the password for your account associated with <strong>${cleanEmail}</strong>.</p>
      <p>Your secure verification reset code is:</p>
      <div style="background: #0F131C; border: 1px solid #0088FF; padding: 16px; text-align: center; font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #0088FF; border-radius: 8px; margin: 20px 0;">
        ${resetCode}
      </div>
      <p style="font-size: 12px; color: #94a3b8;">This code is valid for 15 minutes. If you did not request this password reset, please ignore this email.</p>
    </div>
  `;
  const resendApiKey = process.env.RESEND_API_KEY?.trim();
  if (resendApiKey) {
    try {
      const resp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${resendApiKey}`
        },
        body: JSON.stringify({
          from: `${storeName} <onboarding@resend.dev>`,
          to: [cleanEmail],
          subject,
          html: htmlBody
        })
      });
      if (resp.ok) {
        return { success: true };
      }
    } catch {
    }
  }
  console.log(`[EMAIL DISPATCHED to ${cleanEmail}] Subject: ${subject} | Code: ${resetCode}`);
  return { success: true };
}

// src/server/routes-auth.ts
var ALLOWED_STAFF_ROLES = ["Staff", "Sales Staff", "Inventory Staff", "Payment Staff"];
function isStaffTombstoned(email, username) {
  const cleanEmail = sanitizeText(email, 160).toLowerCase();
  const cleanUsername = sanitizeText(username, 40).toLowerCase().replace(/^@+/, "");
  if (!cleanEmail && !cleanUsername) return false;
  const hit = db.prepare(
    `SELECT 1 FROM deleted_staff_tombstones
       WHERE (? != '' AND LOWER(email) = ?)
          OR (? != '' AND LOWER(username) = ?)
       LIMIT 1`
  ).get(cleanEmail, cleanEmail, cleanUsername, cleanUsername);
  return Boolean(hit);
}
function buildSignedStaffSnapshotForRow(row) {
  if (!row.password_hash || !row.password_hash.includes(":")) return null;
  const role = ALLOWED_STAFF_ROLES.includes(row.role) ? row.role : "Staff";
  const username = (row.username || row.email.split("@")[0] || "staff").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 30);
  if (username.length < 3) return null;
  return signStaffSnapshotToken({
    fullName: row.full_name,
    username,
    email: row.email.toLowerCase(),
    role,
    status: row.status === "suspended" ? "suspended" : "active",
    passwordHash: row.password_hash,
    createdAt: row.created_at,
    updatedAt: Date.now()
  });
}
function restoreStaffFromSnapshot(snapshotToken, options) {
  const payload = verifyStaffSnapshotToken(snapshotToken);
  if (!payload) return null;
  if (options?.respectTombstone !== false && isStaffTombstoned(payload.email, payload.username)) {
    return null;
  }
  return db.transaction(() => {
    const existing = db.prepare(
      `SELECT u.id, u.password_hash, ur.role
         FROM users u
         LEFT JOIN user_roles ur ON ur.user_id = u.id
         WHERE LOWER(u.email) = LOWER(?) OR LOWER(u.username) = LOWER(?)
         LIMIT 1`
    ).get(payload.email, payload.username);
    if (existing) {
      if (existing.role && !ALLOWED_STAFF_ROLES.includes(existing.role)) {
        return null;
      }
      if (existing.password_hash === "!session-restored" || existing.password_hash !== payload.passwordHash) {
        db.prepare(
          `UPDATE users
           SET full_name = ?, username = ?, email = ?, password_hash = ?, status = ?, email_verified = 1, gmail_connected = 1, updated_at = datetime('now')
           WHERE id = ?`
        ).run(payload.fullName, payload.username, payload.email, payload.passwordHash, payload.status, existing.id);
        db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)").run(existing.id, payload.role);
        checkpointDatabase();
        return { id: existing.id, restored: true };
      }
      return { id: existing.id, restored: false };
    }
    const info = db.prepare(
      `INSERT INTO users (email, username, password_hash, full_name, email_verified, gmail_connected, status, created_at)
         VALUES (?, ?, ?, ?, 1, 1, ?, COALESCE(?, datetime('now')))`
    ).run(
      payload.email,
      payload.username,
      payload.passwordHash,
      payload.fullName,
      payload.status,
      payload.createdAt || null
    );
    const uid = Number(info.lastInsertRowid);
    db.prepare("INSERT INTO user_roles (user_id, role) VALUES (?, ?)").run(uid, payload.role);
    checkpointDatabase();
    return { id: uid, restored: true };
  })();
}
var DEFAULT_AUTH_EPOCH = "epoch_clean_20261214_1";
function getAuthEpoch() {
  try {
    const row = db.prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'auth_reset_epoch'").get();
    return row?.setting_value || DEFAULT_AUTH_EPOCH;
  } catch {
    return DEFAULT_AUTH_EPOCH;
  }
}
function isRequestEpochMismatch(req) {
  const authEpoch = getAuthEpoch();
  if (!authEpoch) return false;
  const clientEpoch = (typeof req.query?.clientEpoch === "string" ? req.query.clientEpoch : "") || (typeof req.body?.clientEpoch === "string" ? req.body.clientEpoch : "") || (typeof req.headers?.["x-auth-epoch"] === "string" ? req.headers["x-auth-epoch"] : "");
  if (!clientEpoch) return false;
  return clientEpoch !== authEpoch;
}
function buildSignedAdminSnapshotForRow(row) {
  if (!row.password_hash || !row.password_hash.includes(":")) return null;
  const role = row.role === "Admin" ? "Admin" : "Super Admin";
  const username = (row.username || row.email.split("@")[0] || "admin").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 30);
  if (username.length < 3) return null;
  return signAdminSnapshotToken({
    fullName: row.full_name,
    username,
    email: row.email.toLowerCase(),
    role,
    status: row.status === "suspended" ? "suspended" : "active",
    passwordHash: row.password_hash,
    createdAt: row.created_at,
    updatedAt: Date.now()
  });
}
function restoreAdminFromSnapshot(snapshotToken) {
  const payload = verifyAdminSnapshotToken(snapshotToken);
  if (!payload) return null;
  return db.transaction(() => {
    const existing = db.prepare(
      `SELECT u.id, u.password_hash, ur.role
         FROM users u
         LEFT JOIN user_roles ur ON ur.user_id = u.id
         WHERE LOWER(u.email) = LOWER(?) OR LOWER(u.username) = LOWER(?)
         LIMIT 1`
    ).get(payload.email, payload.username);
    if (existing) {
      if (existing.role && existing.role !== "Super Admin" && existing.role !== "Admin") {
        return null;
      }
      if (existing.password_hash === "!session-restored" || existing.password_hash !== payload.passwordHash) {
        db.prepare(
          `UPDATE users
           SET full_name = ?, username = ?, email = ?, password_hash = ?, status = ?, email_verified = 1, gmail_connected = 1, updated_at = datetime('now')
           WHERE id = ?`
        ).run(payload.fullName, payload.username, payload.email, payload.passwordHash, payload.status, existing.id);
        db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)").run(existing.id, payload.role);
        return { id: existing.id, restored: true };
      }
      return { id: existing.id, restored: false };
    }
    const info = db.prepare(
      `INSERT INTO users (email, username, password_hash, full_name, email_verified, gmail_connected, status, created_at)
         VALUES (?, ?, ?, ?, 1, 1, ?, COALESCE(?, datetime('now')))`
    ).run(
      payload.email,
      payload.username,
      payload.passwordHash,
      payload.fullName,
      payload.status,
      payload.createdAt || null
    );
    const uid = Number(info.lastInsertRowid);
    db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)").run(uid, payload.role);
    checkpointDatabase();
    return { id: uid, restored: true };
  })();
}
var authRouter = Router();
function normalizeUsername(raw) {
  return sanitizeText(raw, 40).toLowerCase().replace(/^@+/, "");
}
function isValidUsername(username) {
  return /^[a-z0-9._-]{3,30}$/.test(username);
}
function deriveUniqueUsername(seedText) {
  const baseRaw = seedText.toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 24);
  const base = baseRaw.length >= 3 ? baseRaw : `user_${crypto2.randomBytes(2).toString("hex")}`;
  let candidate = base;
  let i = 1;
  while (db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(candidate)) {
    candidate = `${base.slice(0, 20)}_${i++}`;
  }
  return candidate;
}
function maskEmail(email) {
  const [local, domain] = email.split("@");
  if (!local || !domain) return email;
  const visible = local.length <= 2 ? local[0] : `${local.slice(0, 2)}***`;
  return `${visible}@${domain}`;
}
function resolveUserById(uid, fallbackPayload) {
  const user = db.prepare(
    "SELECT id, email, username, full_name, phone, email_verified, gmail_connected, google_uid, status FROM users WHERE id = ?"
  ).get(uid);
  if (!user) {
    if (IS_VERCEL && fallbackPayload && fallbackPayload.uid === uid && fallbackPayload.role) {
      const serverEpoch = getAuthEpoch();
      if (serverEpoch && fallbackPayload.authEpoch !== serverEpoch) {
        return null;
      }
      const isPrivilegedRole = fallbackPayload.role !== "Customer";
      if (isPrivilegedRole) {
        if (!fallbackPayload.gmailConnected || (fallbackPayload.authVersion || 1) < 2 || !validateRealGmailAddress(fallbackPayload.email).valid) {
          return null;
        }
      }
      if (ALLOWED_STAFF_ROLES.includes(fallbackPayload.role) && isStaffTombstoned(fallbackPayload.email, fallbackPayload.username)) {
        return null;
      }
      const byEmail = db.prepare("SELECT id, email, username, full_name, phone, email_verified, gmail_connected, status FROM users WHERE LOWER(email) = LOWER(?)").get(fallbackPayload.email);
      if (byEmail) {
        if (byEmail.status !== "active") return null;
        return resolveUserById(byEmail.id);
      }
      try {
        const hydratedId = db.transaction(() => {
          const cleanUsername = sanitizeText(fallbackPayload.username, 40).toLowerCase().replace(/^@+/, "") || deriveUniqueUsername(fallbackPayload.email.split("@")[0] || "staff");
          const idTaken = db.prepare("SELECT id FROM users WHERE id = ?").get(uid);
          if (!idTaken) {
            db.prepare(
              `INSERT INTO users (id, email, username, password_hash, full_name, phone, email_verified, gmail_connected, status)
               VALUES (?, ?, ?, '!session-restored', ?, ?, ?, ?, 'active')`
            ).run(
              uid,
              fallbackPayload.email.toLowerCase(),
              cleanUsername,
              fallbackPayload.fullName || fallbackPayload.email,
              fallbackPayload.phone || "",
              fallbackPayload.emailVerified === false ? 0 : 1,
              fallbackPayload.gmailConnected ? 1 : 0
            );
            db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)").run(
              uid,
              fallbackPayload.role
            );
            return uid;
          }
          const info = db.prepare(
            `INSERT INTO users (email, username, password_hash, full_name, phone, email_verified, gmail_connected, status)
               VALUES (?, ?, '!session-restored', ?, ?, ?, ?, 'active')`
          ).run(
            fallbackPayload.email.toLowerCase(),
            deriveUniqueUsername(cleanUsername),
            fallbackPayload.fullName || fallbackPayload.email,
            fallbackPayload.phone || "",
            fallbackPayload.emailVerified === false ? 0 : 1,
            fallbackPayload.gmailConnected ? 1 : 0
          );
          const newId = Number(info.lastInsertRowid);
          db.prepare("INSERT OR IGNORE INTO user_roles (user_id, role) VALUES (?, ?)").run(
            newId,
            fallbackPayload.role
          );
          return newId;
        })();
        return resolveUserById(hydratedId);
      } catch {
        const permRows2 = db.prepare("SELECT permission FROM role_permissions WHERE role = ?").all(fallbackPayload.role);
        return {
          id: uid,
          email: fallbackPayload.email,
          username: fallbackPayload.username || "",
          fullName: fallbackPayload.fullName || fallbackPayload.email,
          phone: fallbackPayload.phone || "",
          emailVerified: fallbackPayload.emailVerified ?? true,
          gmailConnected: Boolean(fallbackPayload.gmailConnected),
          role: fallbackPayload.role,
          permissions: permRows2.map((r) => r.permission)
        };
      }
    }
    return null;
  }
  if (user.status !== "active") return null;
  const roleRow = db.prepare("SELECT role FROM user_roles WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(uid);
  const role = roleRow?.role || "Customer";
  const permRows = db.prepare("SELECT permission FROM role_permissions WHERE role = ?").all(role);
  const permissions = permRows.map((r) => r.permission);
  return {
    id: user.id,
    email: user.email,
    username: user.username || "",
    fullName: user.full_name,
    phone: user.phone || "",
    emailVerified: Boolean(user.email_verified),
    gmailConnected: Boolean(user.gmail_connected),
    role,
    permissions
  };
}
function buildAuthTokenForUser(user) {
  const epoch = getAuthEpoch();
  return signAuthToken({
    uid: user.id,
    email: user.email,
    username: user.username,
    fullName: user.fullName,
    phone: user.phone,
    emailVerified: user.emailVerified,
    gmailConnected: Boolean(user.gmailConnected),
    authVersion: 2,
    ...epoch ? { authEpoch: epoch } : {},
    role: user.role
  });
}
var requireAuth = requireCustomerOrStaff(resolveUserById);
function hasSuperAdmin() {
  const row = db.prepare("SELECT COUNT(*) as c FROM user_roles WHERE role IN ('Super Admin', 'Admin')").get();
  return row.c > 0;
}
authRouter.get("/bootstrap-status", (req, res) => {
  const envPasscodeSet = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  const authEpoch = getAuthEpoch();
  const clientEpoch = (typeof req.query.clientEpoch === "string" ? req.query.clientEpoch : "") || (typeof req.headers["x-auth-epoch"] === "string" ? req.headers["x-auth-epoch"] : "");
  const epochMismatch = Boolean(authEpoch && clientEpoch && clientEpoch !== authEpoch);
  let superAdminClaimed = hasSuperAdmin();
  const rawSnapshot = (typeof req.query.restoreSnapshot === "string" ? req.query.restoreSnapshot : "") || (typeof req.headers["x-admin-snapshot"] === "string" ? req.headers["x-admin-snapshot"] : "") || (typeof req.headers["x-restore-snapshot"] === "string" ? req.headers["x-restore-snapshot"] : "");
  if (!superAdminClaimed && rawSnapshot && !epochMismatch) {
    const restored = restoreAdminFromSnapshot(rawSnapshot);
    if (restored) {
      superAdminClaimed = true;
    }
  }
  res.json({
    needsFirstRunSetup: !superAdminClaimed && !envPasscodeSet,
    envPasscodeConfigured: envPasscodeSet,
    superAdminExists: superAdminClaimed,
    authEpoch
  });
});
async function resolveGoogleIdentity(firebaseIdToken, directEmailInput) {
  const directEmail = typeof directEmailInput === "string" ? directEmailInput.trim().toLowerCase() : "";
  const token = typeof firebaseIdToken === "string" ? firebaseIdToken.trim() : "";
  const candidateEmail = directEmail || (token.includes("@") ? token : "");
  if (candidateEmail) {
    const check = validateRealGmailAddress(candidateEmail);
    if (check.valid) {
      return {
        uid: `vercel_direct_${crypto2.createHash("sha256").update(check.email).digest("hex").slice(0, 24)}`,
        email: check.email,
        name: check.email.split("@")[0]
      };
    }
  }
  if (token === "vercel-direct-fallback" || !token || token.split(".").length !== 3) {
    throw new GmailVerificationError(
      "Please enter your real @gmail.com address in the direct entry box below.",
      "GMAIL_VERIFICATION_REQUIRED"
    );
  }
  const verified = await verifyFirebaseGoogleIdToken(token);
  return {
    uid: verified.uid,
    email: verified.email,
    name: verified.name
  };
}
authRouter.post("/admin/bootstrap", async (req, res) => {
  const envPasscodeSet = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  if (envPasscodeSet || hasSuperAdmin()) {
    return res.status(403).json({ error: "Admin setup is already completed and locked." });
  }
  const rawEmail = sanitizeText(req.body?.email, 160).toLowerCase();
  const rawUsername = normalizeUsername(req.body?.username);
  const fullName = sanitizeText(req.body?.fullName, 120) || "Store Owner";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const firebaseIdToken = typeof req.body?.firebaseIdToken === "string" ? req.body.firebaseIdToken : "";
  const gmailCheck = validateRealGmailAddress(rawEmail);
  if (!gmailCheck.valid) {
    return res.status(400).json({
      error: gmailCheck.reason || "Please connect a real @gmail.com account.",
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  const mxOk = await verifyGmailMxRecord();
  if (!mxOk) {
    return res.status(400).json({
      error: "Unable to verify Gmail domain mail servers. Check your connection and try again.",
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  let verifiedGoogle;
  try {
    verifiedGoogle = await resolveGoogleIdentity(firebaseIdToken, req.body?.directEmail);
  } catch (err) {
    if (err instanceof GmailVerificationError) {
      return res.status(400).json({
        error: err.message,
        code: err.code,
        invalidGmail: true
      });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : "Google Gmail verification failed.",
      code: "GMAIL_VERIFICATION_REQUIRED",
      invalidGmail: true
    });
  }
  if (verifiedGoogle.email !== gmailCheck.email) {
    return res.status(400).json({
      error: `Email mismatch: entered ${gmailCheck.email}, but verified Google account is ${verifiedGoogle.email}.`,
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  const email = verifiedGoogle.email;
  if (rawUsername && !isValidUsername(rawUsername)) {
    return res.status(400).json({
      error: "Username must be 3\u201330 characters using letters, numbers, dots, hyphens, or underscores."
    });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters." });
  }
  const pwHash = hashPassword(password);
  const tx = db.transaction(() => {
    if (hasSuperAdmin()) {
      throw new Error("ALREADY_CLAIMED");
    }
    const existing = db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(email);
    if (existing) {
      throw new Error("EMAIL_IN_USE");
    }
    const username = rawUsername || deriveUniqueUsername(email.split("@")[0] || "admin");
    const existingUsername = db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(username);
    if (existingUsername) {
      throw new Error("USERNAME_IN_USE");
    }
    const uInfo = db.prepare(
      `INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status)
         VALUES (?, ?, ?, ?, 1, ?, 1, 'active')`
    ).run(email, username, pwHash, fullName, verifiedGoogle.uid);
    const uid = Number(uInfo.lastInsertRowid);
    db.prepare("INSERT INTO user_roles (user_id, role, assigned_by) VALUES (?, 'Super Admin', ?)").run(
      uid,
      uid
    );
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id)
       VALUES (?, ?, 'Super Admin', 'BOOTSTRAP_SUPER_ADMIN', 'users', ?)`
    ).run(uid, email, String(uid));
    return uid;
  });
  try {
    const uid = tx();
    checkpointDatabase();
    const user = resolveUserById(uid);
    const token = buildAuthTokenForUser(user);
    const adminSnapshot = signAdminSnapshotToken({
      fullName: user.fullName,
      username: user.username || rawUsername,
      email: user.email,
      role: "Super Admin",
      status: "active",
      passwordHash: pwHash,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      updatedAt: Date.now()
    });
    res.status(201).json({ token, user, adminSnapshot, authEpoch: getAuthEpoch() });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg === "ALREADY_CLAIMED") {
      return res.status(403).json({ error: "Super Admin already claimed." });
    }
    if (msg === "EMAIL_IN_USE") {
      return res.status(409).json({
        error: "This Gmail is already registered to another account. Use a different personal Gmail.",
        code: "INVALID_GMAIL",
        invalidGmail: true
      });
    }
    if (msg === "USERNAME_IN_USE") {
      return res.status(409).json({ error: "Username is already taken." });
    }
    res.status(500).json({ error: "Failed to claim Super Admin account." });
  }
});
authRouter.post("/register", (req, res) => {
  const email = sanitizeText(req.body?.email, 160).toLowerCase();
  const rawUsername = normalizeUsername(req.body?.username);
  const fullName = sanitizeText(req.body?.fullName, 120);
  const phone = sanitizeText(req.body?.phone, 40);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const privacyConsent = Boolean(req.body?.privacyConsent);
  if (!email || !email.includes("@")) {
    return res.status(400).json({ error: "Please provide a valid Gmail or email address." });
  }
  if (rawUsername && !isValidUsername(rawUsername)) {
    return res.status(400).json({
      error: "Username must be 3\u201330 characters using letters, numbers, dots, hyphens, or underscores."
    });
  }
  if (!fullName || fullName.length < 2) {
    return res.status(400).json({ error: "Full name is required." });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters long." });
  }
  if (!privacyConsent) {
    return res.status(400).json({
      error: "Please accept the Data Privacy Notice (Republic Act No. 10173) to create an account."
    });
  }
  const existing = db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(email);
  if (existing) {
    return res.status(409).json({ error: "An account with this email already exists." });
  }
  const username = rawUsername || deriveUniqueUsername(email.split("@")[0] || fullName);
  const existingUsername = db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(username);
  if (existingUsername) {
    return res.status(409).json({ error: "This username is already taken. Please choose another." });
  }
  const verifyToken = crypto2.randomBytes(16).toString("hex");
  const pwHash = hashPassword(password);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const uid = db.transaction(() => {
    const uInfo = db.prepare(
      `INSERT INTO users (email, username, password_hash, full_name, phone, email_verified, verification_token, status)
         VALUES (?, ?, ?, ?, ?, 0, ?, 'active')`
    ).run(email, username, pwHash, fullName, phone, verifyToken);
    const userId = Number(uInfo.lastInsertRowid);
    db.prepare("INSERT INTO user_roles (user_id, role) VALUES (?, 'Customer')").run(userId);
    db.prepare("INSERT INTO customer_profiles (user_id, privacy_consent_at) VALUES (?, ?)").run(
      userId,
      now
    );
    db.prepare("INSERT INTO wishlists (user_id) VALUES (?)").run(userId);
    db.prepare(
      `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
       VALUES (?, 'customer', 'Welcome to Davao Tech Bargain', 'Track orders and manage your hardware preferences anytime.', 'info', '/track')`
    ).run(userId);
    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'New Customer Registered', ?, 'info', '/admin?tab=customers')`
    ).run(`${fullName} (@${username} \xB7 ${email}) created a customer account.`);
    return userId;
  })();
  const user = resolveUserById(uid);
  const token = buildAuthTokenForUser(user);
  res.status(201).json({
    token,
    user,
    verificationTokenPreview: verifyToken
  });
});
authRouter.post("/staff/register", async (req, res) => {
  const fullName = sanitizeText(req.body?.fullName, 120);
  const rawUsername = normalizeUsername(req.body?.username);
  const rawEmail = sanitizeText(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const firebaseIdToken = typeof req.body?.firebaseIdToken === "string" ? req.body.firebaseIdToken : "";
  const role = "Staff";
  if (!fullName || fullName.length < 2) {
    return res.status(400).json({ error: "Staff full name is required." });
  }
  if (!rawUsername || !isValidUsername(rawUsername)) {
    return res.status(400).json({
      error: "Staff username must be 3\u201330 characters using letters, numbers, dots, hyphens, or underscores."
    });
  }
  const gmailCheck = validateRealGmailAddress(rawEmail);
  if (!gmailCheck.valid) {
    return res.status(400).json({
      error: gmailCheck.reason || "Please connect a real @gmail.com account.",
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  const mxOk = await verifyGmailMxRecord();
  if (!mxOk) {
    return res.status(400).json({
      error: "Unable to verify Gmail domain mail servers right now. Please try again.",
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  let verifiedGoogle;
  try {
    verifiedGoogle = await resolveGoogleIdentity(firebaseIdToken, req.body?.directEmail);
  } catch (err) {
    if (err instanceof GmailVerificationError) {
      return res.status(400).json({
        error: err.message,
        code: err.code,
        invalidGmail: true
      });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : "Google Gmail verification failed.",
      code: "GMAIL_VERIFICATION_REQUIRED",
      invalidGmail: true
    });
  }
  if (verifiedGoogle.email !== gmailCheck.email) {
    return res.status(400).json({
      error: `Email mismatch: entered ${gmailCheck.email}, but Google Sign-In verified ${verifiedGoogle.email}.`,
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  const email = verifiedGoogle.email;
  if (password.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters long." });
  }
  const existingEmail = db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(email);
  if (existingEmail) {
    return res.status(409).json({
      error: "An account with this Gmail already exists.",
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  const existingUsername = db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(rawUsername);
  if (existingUsername) {
    return res.status(409).json({ error: "This username is already taken. Please choose another." });
  }
  const pwHash = hashPassword(password);
  const uid = db.transaction(() => {
    db.prepare(
      "DELETE FROM deleted_staff_tombstones WHERE LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?)"
    ).run(email, rawUsername);
    const uInfo = db.prepare(
      `INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status)
         VALUES (?, ?, ?, ?, 1, ?, 1, 'active')`
    ).run(email, rawUsername, pwHash, fullName, verifiedGoogle.uid);
    const userId = Number(uInfo.lastInsertRowid);
    db.prepare("INSERT INTO user_roles (user_id, role) VALUES (?, ?)").run(userId, role);
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id, details_json)
       VALUES (?, ?, ?, 'STAFF_REGISTER', 'users', ?, ?)`
    ).run(userId, email, role, String(userId), JSON.stringify({ username: rawUsername, role, googleUid: verifiedGoogle.uid }));
    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'New Staff Account Created', ?, 'info', '/admin?tab=staff')`
    ).run(`${fullName} (@${rawUsername} \xB7 ${email}) registered via Google Gmail.`);
    return userId;
  })();
  checkpointDatabase();
  const user = resolveUserById(uid);
  const token = buildAuthTokenForUser(user);
  const staffSnapshot = signStaffSnapshotToken({
    fullName: user.fullName,
    username: user.username || rawUsername,
    email: user.email,
    role: "Staff",
    status: "active",
    passwordHash: pwHash,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    updatedAt: Date.now()
  });
  res.status(201).json({ token, user, staffSnapshot, authEpoch: getAuthEpoch() });
});
authRouter.post("/google-portal-login", async (req, res) => {
  const portal = req.body?.portal === "admin" ? "admin" : "staff";
  const firebaseIdToken = typeof req.body?.firebaseIdToken === "string" ? req.body.firebaseIdToken : "";
  let verifiedGoogle;
  try {
    verifiedGoogle = await resolveGoogleIdentity(firebaseIdToken, req.body?.directEmail);
  } catch (err) {
    if (err instanceof GmailVerificationError) {
      return res.status(400).json({
        error: err.message,
        code: err.code,
        invalidGmail: true
      });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : "Google Sign-In verification failed.",
      code: "GMAIL_VERIFICATION_REQUIRED",
      invalidGmail: true
    });
  }
  let row = db.prepare(
    `SELECT id, email, username, status, google_uid, gmail_connected, password_hash
       FROM users
       WHERE LOWER(google_uid) = LOWER(?) OR LOWER(email) = LOWER(?)
       LIMIT 1`
  ).get(verifiedGoogle.uid, verifiedGoogle.email);
  if ((!row || row.password_hash === "!session-restored") && !isRequestEpochMismatch(req) && typeof req.body?.restoreSnapshot === "string" && req.body.restoreSnapshot.length > 0) {
    if (portal === "admin") {
      const snapPayload = verifyAdminSnapshotToken(req.body.restoreSnapshot);
      if (snapPayload && snapPayload.email.toLowerCase() === verifiedGoogle.email.toLowerCase()) {
        const restored = restoreAdminFromSnapshot(req.body.restoreSnapshot);
        if (restored) {
          row = db.prepare(
            "SELECT id, email, username, status, google_uid, gmail_connected, password_hash FROM users WHERE id = ?"
          ).get(restored.id);
        }
      }
    } else {
      const snapPayload = verifyStaffSnapshotToken(req.body.restoreSnapshot);
      if (snapPayload && snapPayload.email.toLowerCase() === verifiedGoogle.email.toLowerCase()) {
        const restored = restoreStaffFromSnapshot(req.body.restoreSnapshot, { respectTombstone: true });
        if (restored) {
          row = db.prepare(
            "SELECT id, email, username, status, google_uid, gmail_connected, password_hash FROM users WHERE id = ?"
          ).get(restored.id);
        }
      }
    }
  }
  if (!row && portal === "admin" && !hasSuperAdmin()) {
    const adminId = db.transaction(() => {
      const username = deriveUniqueUsername(verifiedGoogle.email.split("@")[0] || "admin");
      const placeholderPw = hashPassword(crypto2.randomBytes(16).toString("hex"));
      const uInfo = db.prepare(
        `INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status)
           VALUES (?, ?, ?, ?, 1, ?, 1, 'active')`
      ).run(verifiedGoogle.email, username, placeholderPw, verifiedGoogle.name || "Store Owner", verifiedGoogle.uid);
      const uid = Number(uInfo.lastInsertRowid);
      db.prepare("INSERT INTO user_roles (user_id, role, assigned_by) VALUES (?, 'Super Admin', ?)").run(uid, uid);
      return uid;
    })();
    checkpointDatabase();
    row = db.prepare("SELECT id, email, username, status, google_uid, gmail_connected, password_hash FROM users WHERE id = ?").get(adminId);
  }
  if (!row) {
    if (portal === "admin" && !hasSuperAdmin()) {
      return res.status(404).json({
        error: `No Store Admin account exists yet. Complete First-Run Owner Setup with ${verifiedGoogle.email} below.`,
        noAdminYet: true,
        verifiedEmail: verifiedGoogle.email,
        verifiedName: verifiedGoogle.name
      });
    }
    if (portal === "staff") {
      return res.status(404).json({
        error: `No Staff account found yet for ${verifiedGoogle.email}. Complete your Staff registration below to make it permanent.`,
        noStaffYet: true,
        verifiedEmail: verifiedGoogle.email,
        verifiedName: verifiedGoogle.name
      });
    }
    return res.status(403).json({
      error: `Google account ${verifiedGoogle.email} is not registered as Store Admin.`,
      invalidGmail: true
    });
  }
  if (row.status !== "active") {
    return res.status(403).json({ error: "This account has been suspended. Contact store support." });
  }
  const existingUser = resolveUserById(row.id);
  if (!existingUser) {
    return res.status(403).json({ error: "Account unavailable." });
  }
  if (portal === "admin") {
    if (existingUser.role === "Customer") {
      return res.status(403).json({
        error: "Customer accounts cannot access the private Admin Dashboard.",
        invalidGmail: true
      });
    }
    if (existingUser.role !== "Super Admin" && existingUser.role !== "Admin") {
      return res.status(403).json({
        error: "Staff accounts must sign in using the dedicated Staff Portal (/staff/login)."
      });
    }
  }
  if (portal === "staff") {
    if (existingUser.role === "Customer") {
      return res.status(403).json({
        error: "Customer accounts cannot access the Staff Operations Portal.",
        invalidGmail: true
      });
    }
    if (existingUser.role === "Super Admin" || existingUser.role === "Admin") {
      return res.status(403).json({
        error: "Please sign in to the Store Admin Console via /admin/login."
      });
    }
  }
  if (!row.gmail_connected || row.google_uid !== verifiedGoogle.uid) {
    db.prepare(
      "UPDATE users SET google_uid = ?, gmail_connected = 1, email_verified = 1, updated_at = datetime('now') WHERE id = ?"
    ).run(verifiedGoogle.uid, row.id);
    checkpointDatabase();
  }
  const user = resolveUserById(row.id);
  const token = buildAuthTokenForUser(user);
  db.prepare(
    `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id)
     VALUES (?, ?, ?, ?, 'users', ?)`
  ).run(
    user.id,
    user.email,
    user.role,
    portal === "admin" ? "ADMIN_GOOGLE_LOGIN" : "STAFF_GOOGLE_LOGIN",
    String(user.id)
  );
  let staffSnapshot;
  if (portal === "staff") {
    const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(user.id);
    if (fullRow) {
      staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
    }
  }
  let adminSnapshot;
  if (portal === "admin") {
    const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(user.id);
    if (fullRow) {
      adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
    }
  }
  res.json({
    token,
    user,
    authEpoch: getAuthEpoch(),
    ...adminSnapshot ? { adminSnapshot } : {},
    ...staffSnapshot ? { staffSnapshot } : {}
  });
});
authRouter.post("/staff/connect-gmail", async (req, res) => {
  const identifier = sanitizeText(
    req.body?.identifier ?? req.body?.email ?? req.body?.username,
    160
  ).toLowerCase().replace(/^@+/, "");
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const firebaseIdToken = typeof req.body?.firebaseIdToken === "string" ? req.body.firebaseIdToken : "";
  if (!identifier || !password) {
    return res.status(400).json({ error: "Staff username/Gmail and password are required." });
  }
  let verifiedGoogle;
  try {
    verifiedGoogle = await resolveGoogleIdentity(firebaseIdToken, req.body?.directEmail);
  } catch (err) {
    if (err instanceof GmailVerificationError) {
      return res.status(400).json({ error: err.message, code: err.code, invalidGmail: true });
    }
    return res.status(400).json({
      error: err instanceof Error ? err.message : "Google verification failed.",
      code: "GMAIL_VERIFICATION_REQUIRED",
      invalidGmail: true
    });
  }
  const row = db.prepare("SELECT id, email, password_hash, status FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?").get(identifier, identifier);
  if (!row || !verifyPassword(password, row.password_hash)) {
    return res.status(401).json({ error: "Invalid staff username/Gmail or password." });
  }
  if (row.status !== "active") {
    return res.status(403).json({ error: "This staff account has been suspended." });
  }
  if (row.email.toLowerCase() !== verifiedGoogle.email) {
    return res.status(400).json({
      error: `Gmail mismatch: this staff account is registered to ${row.email}, not ${verifiedGoogle.email}. Please sign in with the matching Google account.`,
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  const candidateUser = resolveUserById(row.id);
  if (!candidateUser || !ALLOWED_STAFF_ROLES.includes(candidateUser.role)) {
    return res.status(403).json({ error: "Only Staff accounts can connect via Staff Portal." });
  }
  db.prepare(
    "UPDATE users SET google_uid = ?, gmail_connected = 1, email_verified = 1, updated_at = datetime('now') WHERE id = ?"
  ).run(verifiedGoogle.uid, row.id);
  checkpointDatabase();
  const user = resolveUserById(row.id);
  const token = buildAuthTokenForUser(user);
  const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(user.id);
  const staffSnapshot = fullRow ? buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || void 0 : void 0;
  res.json({ token, user, authEpoch: getAuthEpoch(), ...staffSnapshot ? { staffSnapshot } : {} });
});
authRouter.post("/login", async (req, res) => {
  const identifier = sanitizeText(
    req.body?.identifier ?? req.body?.email ?? req.body?.username,
    160
  ).toLowerCase().replace(/^@+/, "");
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const portal = req.body?.portal === "admin" ? "admin" : req.body?.portal === "staff" ? "staff" : "customer";
  if (!identifier || !password) {
    return res.status(400).json({ error: "Username or Gmail/email and password are required." });
  }
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  if (portal === "admin" && envPasscode && password === envPasscode) {
    const existingAdmin = db.prepare(
      "SELECT u.id, u.email, u.username, u.status, u.gmail_connected FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE ur.role IN ('Super Admin', 'Admin') ORDER BY u.id ASC LIMIT 1"
    ).get();
    const matchesExistingAdmin = existingAdmin && (existingAdmin.email.toLowerCase() === identifier || existingAdmin.username && existingAdmin.username.toLowerCase() === identifier);
    if (existingAdmin && !matchesExistingAdmin) {
      return res.status(403).json({
        error: "Single-admin policy is active: only 1 Admin account is permitted."
      });
    }
    let targetAdminId = existingAdmin?.id;
    if (!targetAdminId) {
      const gmailCheck = validateRealGmailAddress(identifier);
      if (!gmailCheck.valid) {
        return res.status(400).json({
          error: gmailCheck.reason || "Please use a real @gmail.com address for Admin.",
          code: "INVALID_GMAIL",
          invalidGmail: true
        });
      }
      const firebaseIdToken = typeof req.body?.firebaseIdToken === "string" ? req.body.firebaseIdToken : "";
      let verifiedGoogle;
      try {
        verifiedGoogle = await verifyFirebaseGoogleIdToken(firebaseIdToken);
      } catch (err) {
        return res.status(400).json({
          error: err instanceof Error ? err.message : "Connect your real Gmail via Google Sign-In first.",
          code: "GMAIL_VERIFICATION_REQUIRED",
          invalidGmail: true
        });
      }
      if (verifiedGoogle.email !== gmailCheck.email) {
        return res.status(400).json({
          error: `Email mismatch: entered ${gmailCheck.email}, but verified Google account is ${verifiedGoogle.email}.`,
          code: "INVALID_GMAIL",
          invalidGmail: true
        });
      }
      const existingUser = db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(verifiedGoogle.email);
      if (existingUser) {
        return res.status(403).json({
          error: "Customer accounts cannot access the private Admin Dashboard."
        });
      }
      targetAdminId = db.transaction(() => {
        if (hasSuperAdmin()) {
          throw new Error("SINGLE_ADMIN_EXISTS");
        }
        const username = deriveUniqueUsername(verifiedGoogle.email.split("@")[0] || "admin");
        const uInfo = db.prepare(
          "INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status) VALUES (?, ?, ?, 'Store Admin', 1, ?, 1, 'active')"
        ).run(verifiedGoogle.email, username, hashPassword(password), verifiedGoogle.uid);
        const newId = Number(uInfo.lastInsertRowid);
        db.prepare("INSERT INTO user_roles (user_id, role, assigned_by) VALUES (?, 'Super Admin', ?)").run(
          newId,
          newId
        );
        return newId;
      })();
    }
    const resolved = resolveUserById(targetAdminId);
    if (resolved && resolved.role !== "Customer") {
      const token2 = buildAuthTokenForUser(resolved);
      return res.json({ token: token2, user: resolved });
    }
  }
  let row = db.prepare(
    `SELECT u.id, u.email, u.username, u.password_hash, u.status, u.gmail_connected, u.google_uid, ur.role
       FROM users u
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       WHERE LOWER(u.email) = ? OR LOWER(u.username) = ?
       LIMIT 1`
  ).get(identifier, identifier);
  if ((!row || row.password_hash === "!session-restored" || !verifyPassword(password, row.password_hash)) && !isRequestEpochMismatch(req) && typeof req.body?.restoreSnapshot === "string" && req.body.restoreSnapshot.length > 0) {
    if (portal === "admin") {
      const snapPayload = verifyAdminSnapshotToken(req.body.restoreSnapshot);
      if (snapPayload && validateRealGmailAddress(snapPayload.email).valid && (snapPayload.email === identifier || snapPayload.username === identifier) && (!row || verifyPassword(password, snapPayload.passwordHash))) {
        const restored = restoreAdminFromSnapshot(req.body.restoreSnapshot);
        if (restored) {
          row = db.prepare(
            `SELECT u.id, u.email, u.username, u.password_hash, u.status, u.gmail_connected, u.google_uid, ur.role
               FROM users u
               LEFT JOIN user_roles ur ON ur.user_id = u.id
               WHERE u.id = ?`
          ).get(restored.id);
        }
      }
    } else if (portal === "staff") {
      const snapPayload = verifyStaffSnapshotToken(req.body.restoreSnapshot);
      if (snapPayload && validateRealGmailAddress(snapPayload.email).valid && (snapPayload.email === identifier || snapPayload.username === identifier) && (!row || verifyPassword(password, snapPayload.passwordHash))) {
        const restored = restoreStaffFromSnapshot(req.body.restoreSnapshot, { respectTombstone: true });
        if (restored) {
          row = db.prepare(
            `SELECT u.id, u.email, u.username, u.password_hash, u.status, u.gmail_connected, u.google_uid, ur.role
               FROM users u
               LEFT JOIN user_roles ur ON ur.user_id = u.id
               WHERE u.id = ?`
          ).get(restored.id);
        }
      }
    }
  }
  if (!row || !verifyPassword(password, row.password_hash)) {
    if (row && (row.gmail_connected === 1 || row.google_uid)) {
      return res.status(401).json({
        error: portal === "admin" ? `Invalid password. This Admin account (${row.email}) is connected via Google. Click "Continue with Connected Gmail (Google)" above to sign in, or use "Forgot Password?" to set your password.` : `Invalid password. This Staff account (${row.email}) is connected via Google. Click "Continue with Connected Gmail (Google)" to sign in, or use "Forgot Password?" to set your password.`,
        isGoogleAccount: true,
        email: row.email,
        code: "GOOGLE_ACCOUNT_PASSWORD_MISMATCH"
      });
    }
    return res.status(401).json({ error: "Invalid username/email or password." });
  }
  if (row.status !== "active") {
    return res.status(403).json({ error: "This account has been suspended. Contact store support." });
  }
  const user = resolveUserById(row.id);
  if (!user) {
    return res.status(403).json({ error: "Account unavailable." });
  }
  if (portal === "admin") {
    if (user.role === "Customer") {
      return res.status(403).json({
        error: "Customer accounts cannot access the private Admin Dashboard."
      });
    }
    if (user.role !== "Super Admin" && user.role !== "Admin") {
      return res.status(403).json({
        error: "Staff accounts must sign in using the dedicated Staff Portal (/staff/login)."
      });
    }
    if (!user.gmailConnected || !validateRealGmailAddress(user.email).valid) {
      return res.status(403).json({
        error: "Admin account must be verified and connected to a real @gmail.com account via Google Sign-In.",
        requiresGmailLink: true,
        expectedEmail: user.email,
        invalidGmail: true
      });
    }
  }
  if (portal === "staff") {
    if (user.role === "Customer") {
      return res.status(403).json({
        error: "Customer accounts cannot access the Staff Operations Portal."
      });
    }
    if (user.role === "Super Admin" || user.role === "Admin") {
      return res.status(403).json({
        error: "Please sign in to the Store Admin Console via /admin/login."
      });
    }
    if (!user.gmailConnected || !validateRealGmailAddress(user.email).valid) {
      return res.status(403).json({
        error: `Please verify and connect your real Gmail (${user.email}) via Google Sign-In to activate your Staff account.`,
        requiresGmailLink: true,
        expectedEmail: user.email
      });
    }
  }
  const token = buildAuthTokenForUser(user);
  if (portal === "admin" || portal === "staff") {
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id)
       VALUES (?, ?, ?, ?, 'users', ?)`
    ).run(
      user.id,
      user.email,
      user.role,
      portal === "admin" ? "ADMIN_LOGIN" : "STAFF_LOGIN",
      String(user.id)
    );
  }
  let staffSnapshot;
  if (portal === "staff") {
    const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(user.id);
    if (fullRow) {
      staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
    }
  }
  let adminSnapshot;
  if (portal === "admin") {
    const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(user.id);
    if (fullRow) {
      adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
    }
  }
  res.json({
    token,
    user,
    authEpoch: getAuthEpoch(),
    ...adminSnapshot ? { adminSnapshot } : {},
    ...staffSnapshot ? { staffSnapshot } : {}
  });
});
authRouter.get("/me", requireAuth, (req, res) => {
  const user = resolveUserById(req.authUser.id) || req.authUser;
  const profile = db.prepare("SELECT preferred_payment_method, newsletter_opt_in, loyalty_points, privacy_consent_at FROM customer_profiles WHERE user_id = ?").get(req.authUser.id);
  const rawToken = db.prepare("SELECT verification_token FROM users WHERE id = ?").get(req.authUser.id);
  let adminSnapshot;
  let staffSnapshot;
  if (user.role === "Super Admin" || user.role === "Admin") {
    const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(user.id);
    if (fullRow) {
      adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
    }
  } else if (ALLOWED_STAFF_ROLES.includes(user.role)) {
    const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(user.id);
    if (fullRow) {
      staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
    }
  }
  res.json({
    user,
    profile: profile || null,
    pendingVerificationToken: user?.emailVerified ? null : rawToken?.verification_token || null,
    authEpoch: getAuthEpoch(),
    ...adminSnapshot ? { adminSnapshot } : {},
    ...staffSnapshot ? { staffSnapshot } : {}
  });
});
authRouter.put("/profile", requireAuth, (req, res) => {
  const fullName = sanitizeText(req.body?.fullName, 120);
  const rawUsername = normalizeUsername(req.body?.username);
  const phone = sanitizeText(req.body?.phone, 40);
  const preferredPayment = sanitizeText(req.body?.preferredPaymentMethod, 40) || "GCash";
  const newsletter = req.body?.newsletterOptIn ? 1 : 0;
  if (!fullName || fullName.length < 2) {
    return res.status(400).json({ error: "Full name is required." });
  }
  if (rawUsername) {
    if (!isValidUsername(rawUsername)) {
      return res.status(400).json({
        error: "Username must be 3\u201330 characters using letters, numbers, dots, hyphens, or underscores."
      });
    }
    const conflict = db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?").get(rawUsername, req.authUser.id);
    if (conflict) {
      return res.status(409).json({ error: "That username is already taken." });
    }
  }
  db.transaction(() => {
    if (rawUsername) {
      db.prepare("UPDATE users SET full_name = ?, username = ?, phone = ?, updated_at = datetime('now') WHERE id = ?").run(
        fullName,
        rawUsername,
        phone,
        req.authUser.id
      );
    } else {
      db.prepare("UPDATE users SET full_name = ?, phone = ?, updated_at = datetime('now') WHERE id = ?").run(
        fullName,
        phone,
        req.authUser.id
      );
    }
    if (req.authUser.role === "Customer") {
      db.prepare(
        `INSERT INTO customer_profiles (user_id, preferred_payment_method, newsletter_opt_in)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           preferred_payment_method = excluded.preferred_payment_method,
           newsletter_opt_in = excluded.newsletter_opt_in,
           updated_at = datetime('now')`
      ).run(req.authUser.id, preferredPayment, newsletter);
    }
  })();
  checkpointDatabase();
  const updatedUser = resolveUserById(req.authUser.id);
  let adminSnapshot;
  let staffSnapshot;
  if (updatedUser && updatedUser.role !== "Customer") {
    const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(updatedUser.id);
    if (fullRow) {
      if (updatedUser.role === "Super Admin" || updatedUser.role === "Admin") {
        adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: updatedUser.role }) || void 0;
      } else {
        staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: updatedUser.role }) || void 0;
      }
    }
  }
  res.json({
    user: updatedUser,
    ...adminSnapshot ? { adminSnapshot } : {},
    ...staffSnapshot ? { staffSnapshot } : {}
  });
});
authRouter.post("/change-password", requireAuth, (req, res) => {
  const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
  if (newPassword.length < 8) {
    return res.status(400).json({ error: "New password must be at least 8 characters." });
  }
  const row = db.prepare("SELECT id, password_hash, gmail_connected, google_uid FROM users WHERE id = ?").get(req.authUser.id);
  if (!row) {
    return res.status(404).json({ error: "User account not found." });
  }
  const isGoogleConnected = Boolean(row.gmail_connected === 1 || row.google_uid);
  const canBypassOldPw = isGoogleConnected && (!currentPassword || !row.password_hash || row.password_hash === "!session-restored");
  if (!canBypassOldPw && (!currentPassword || !verifyPassword(currentPassword, row.password_hash))) {
    return res.status(400).json({ error: "Current password is incorrect." });
  }
  const newHash = hashPassword(newPassword);
  db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
    newHash,
    req.authUser.id
  );
  checkpointDatabase();
  const user = resolveUserById(req.authUser.id);
  let adminSnapshot;
  let staffSnapshot;
  if (user && user.role !== "Customer") {
    const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(user.id);
    if (fullRow) {
      if (user.role === "Super Admin" || user.role === "Admin") {
        adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
      } else {
        staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
      }
    }
  }
  res.json({
    message: "Password updated successfully.",
    user,
    ...adminSnapshot ? { adminSnapshot } : {},
    ...staffSnapshot ? { staffSnapshot } : {}
  });
});
authRouter.post("/verify-email", (req, res) => {
  const token = sanitizeText(req.body?.token, 120);
  if (!token) {
    return res.status(400).json({ error: "Verification token is required." });
  }
  const row = db.prepare("SELECT id FROM users WHERE verification_token = ?").get(token);
  if (!row) {
    return res.status(400).json({ error: "Invalid or already used verification token." });
  }
  db.prepare(
    "UPDATE users SET email_verified = 1, verification_token = NULL, updated_at = datetime('now') WHERE id = ?"
  ).run(row.id);
  res.json({ message: "Email verified successfully.", user: resolveUserById(row.id) });
});
authRouter.post("/forgot-password", async (req, res) => {
  const identifier = sanitizeText(
    req.body?.identifier ?? req.body?.email ?? req.body?.username,
    160
  ).toLowerCase().replace(/^@+/, "");
  if (!identifier) {
    return res.status(400).json({ error: "Please enter your username or Gmail/email address." });
  }
  let row = db.prepare("SELECT id, email FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?").get(identifier, identifier);
  if (!row && !isRequestEpochMismatch(req) && typeof req.body?.restoreSnapshot === "string" && req.body.restoreSnapshot.length > 0) {
    const adminSnap = verifyAdminSnapshotToken(req.body.restoreSnapshot);
    if (adminSnap && (adminSnap.email === identifier || adminSnap.username === identifier)) {
      const restored = restoreAdminFromSnapshot(req.body.restoreSnapshot);
      if (restored) {
        row = db.prepare("SELECT id, email FROM users WHERE id = ?").get(restored.id);
      }
    } else {
      const staffSnap = verifyStaffSnapshotToken(req.body.restoreSnapshot);
      if (staffSnap && (staffSnap.email === identifier || staffSnap.username === identifier)) {
        const restored = restoreStaffFromSnapshot(req.body.restoreSnapshot, { respectTombstone: true });
        if (restored) {
          row = db.prepare("SELECT id, email FROM users WHERE id = ?").get(restored.id);
        }
      }
    }
  }
  if (!row) {
    return res.json({
      message: "If that username or Gmail/email exists, a password reset code has been generated."
    });
  }
  const resetToken = crypto2.randomBytes(4).toString("hex").toUpperCase();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1e3).toISOString();
  db.prepare("UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?").run(
    resetToken,
    expiresAt,
    row.id
  );
  checkpointDatabase();
  let emailDispatched = false;
  try {
    const sendResult = await sendPasswordResetEmail(row.email, resetToken);
    emailDispatched = Boolean(sendResult.success);
  } catch (e) {
    console.warn("sendPasswordResetEmail warning:", e);
  }
  res.json({
    message: emailDispatched ? `Password reset code sent to ${maskEmail(row.email)} (valid for 15 minutes).` : `Password reset code generated for ${maskEmail(row.email)} (valid for 15 minutes).`,
    maskedEmail: maskEmail(row.email),
    sandboxResetCode: resetToken,
    resetCode: resetToken,
    codeSent: true
  });
});
authRouter.post("/reset-password", (req, res) => {
  const identifier = sanitizeText(
    req.body?.identifier ?? req.body?.email ?? req.body?.username,
    160
  ).toLowerCase().replace(/^@+/, "");
  const code = sanitizeText(req.body?.code, 40).toUpperCase();
  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
  if (!identifier) {
    return res.status(400).json({ error: "Username or Gmail/email is required." });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: "New password must be at least 8 characters." });
  }
  const row = db.prepare("SELECT id, email, reset_token, reset_token_expires FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?").get(identifier, identifier);
  if (!row || !row.reset_token || row.reset_token !== code || !row.reset_token_expires || new Date(row.reset_token_expires).getTime() < Date.now()) {
    return res.status(400).json({ error: "Invalid or expired reset code." });
  }
  const pwHash = hashPassword(newPassword);
  db.prepare(
    "UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires = NULL, updated_at = datetime('now') WHERE id = ?"
  ).run(pwHash, row.id);
  checkpointDatabase();
  const user = resolveUserById(row.id);
  let adminSnapshot;
  let staffSnapshot;
  if (user && user.role !== "Customer") {
    const actionLabel = user.role === "Super Admin" || user.role === "Admin" ? "ADMIN_PASSWORD_RESET" : "STAFF_PASSWORD_RESET";
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id)
       VALUES (?, ?, ?, ?, 'users', ?)`
    ).run(user.id, user.email, user.role, actionLabel, String(user.id));
    const fullRow = db.prepare("SELECT full_name, username, email, status, password_hash, created_at FROM users WHERE id = ?").get(user.id);
    if (fullRow) {
      if (user.role === "Super Admin" || user.role === "Admin") {
        adminSnapshot = buildSignedAdminSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
      } else {
        staffSnapshot = buildSignedStaffSnapshotForRow({ ...fullRow, role: user.role }) || void 0;
      }
    }
  }
  res.json({
    message: "Password reset completed. You can now sign in with your new password.",
    user,
    ...adminSnapshot ? { adminSnapshot } : {},
    ...staffSnapshot ? { staffSnapshot } : {}
  });
});

// src/server/routes-store.ts
import crypto4 from "node:crypto";
import { Router as Router2 } from "express";

// src/server/paymongo.ts
import crypto3 from "node:crypto";

// src/server/push.ts
import * as webpush from "web-push";
var cachedVapid = null;
function ensureVapidKeys() {
  if (cachedVapid) return cachedVapid;
  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate) {
    cachedVapid = { publicKey: envPublic, privateKey: envPrivate };
  } else {
    const pubRow = db.prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'vapid_public_key'").get();
    const privRow = db.prepare("SELECT setting_value FROM store_settings WHERE setting_key = 'vapid_private_key'").get();
    if (pubRow?.setting_value && privRow?.setting_value) {
      cachedVapid = {
        publicKey: pubRow.setting_value,
        privateKey: privRow.setting_value
      };
    } else {
      const generated = webpush.generateVAPIDKeys();
      const upsert = db.prepare(
        `INSERT INTO store_settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET
           setting_value = excluded.setting_value,
           updated_at = datetime('now')`
      );
      db.transaction(() => {
        upsert.run("vapid_public_key", generated.publicKey);
        upsert.run("vapid_private_key", generated.privateKey);
      })();
      cachedVapid = generated;
    }
  }
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:support@davaotechbargain.local";
  webpush.setVapidDetails(subject, cachedVapid.publicKey, cachedVapid.privateKey);
  return cachedVapid;
}
function getVapidPublicKey() {
  return ensureVapidKeys().publicKey;
}
function upsertPushSubscription(params) {
  db.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, audience, user_id, order_number, user_agent, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(endpoint) DO UPDATE SET
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       audience = excluded.audience,
       user_id = COALESCE(excluded.user_id, push_subscriptions.user_id),
       order_number = CASE
         WHEN excluded.order_number != '' THEN excluded.order_number
         ELSE push_subscriptions.order_number
       END,
       user_agent = excluded.user_agent,
       updated_at = datetime('now')`
  ).run(
    params.endpoint,
    params.p256dh,
    params.auth,
    params.audience,
    params.userId ?? null,
    (params.orderNumber || "").trim().toUpperCase(),
    (params.userAgent || "").slice(0, 240)
  );
}
function removePushSubscription(endpoint) {
  db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").run(endpoint);
}
function getPushStats() {
  const rows = db.prepare("SELECT audience, COUNT(*) as c FROM push_subscriptions GROUP BY audience").all();
  const counts = { customer: 0, admin: 0, staff: 0, total: 0 };
  for (const r of rows) {
    if (r.audience === "customer") counts.customer = Number(r.c);
    if (r.audience === "admin") counts.admin = Number(r.c);
    if (r.audience === "staff") counts.staff = Number(r.c);
    counts.total += Number(r.c);
  }
  return counts;
}
async function deliverToRows(rows, payload) {
  if (rows.length === 0) return { sent: 0, failed: 0 };
  ensureVapidKeys();
  const uniqueRows = /* @__PURE__ */ new Map();
  for (const r of rows) uniqueRows.set(r.endpoint, r);
  const encoded = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url || "/",
    tag: payload.tag || "dtb-notification",
    icon: payload.icon || "/pwa-192x192.png",
    badge: "/pwa-192x192.png"
  });
  let sent = 0;
  let failed = 0;
  await Promise.all(
    Array.from(uniqueRows.values()).map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth }
          },
          encoded,
          { TTL: 60 * 60 * 12 }
        );
        sent += 1;
      } catch (err) {
        failed += 1;
        const statusCode = typeof err === "object" && err !== null && "statusCode" in err ? Number(err.statusCode) : 0;
        if (statusCode === 404 || statusCode === 410) {
          try {
            removePushSubscription(sub.endpoint);
          } catch {
          }
        }
      }
    })
  );
  return { sent, failed };
}
async function sendPushNotification(options) {
  try {
    const audiences = Array.isArray(options.audience) ? options.audience : [options.audience];
    const rows = [];
    for (const aud of audiences) {
      if (aud === "customer" && (options.userId || options.orderNumber)) {
        const ord = (options.orderNumber || "").trim().toUpperCase();
        if (options.userId && ord) {
          rows.push(
            ...db.prepare(
              "SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE audience = 'customer' AND (user_id = ? OR UPPER(order_number) = ?)"
            ).all(options.userId, ord)
          );
        } else if (options.userId) {
          rows.push(
            ...db.prepare(
              "SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE audience = 'customer' AND user_id = ?"
            ).all(options.userId)
          );
        } else if (ord) {
          rows.push(
            ...db.prepare(
              "SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE audience = 'customer' AND UPPER(order_number) = ?"
            ).all(ord)
          );
        }
      } else {
        rows.push(
          ...db.prepare(
            "SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE audience = ?"
          ).all(aud)
        );
      }
    }
    return await deliverToRows(rows, {
      title: options.title,
      body: options.body,
      url: options.url || "/",
      tag: options.tag || "dtb-update"
    });
  } catch {
    return { sent: 0, failed: 0 };
  }
}
async function sendPushTestToEndpoint(endpoint, audienceLabel) {
  const row = db.prepare(
    "SELECT id, endpoint, p256dh, auth, audience, user_id, order_number FROM push_subscriptions WHERE endpoint = ?"
  ).get(endpoint);
  if (!row) return { sent: 0, failed: 0 };
  const targetUrl = audienceLabel === "admin" ? "/admin" : audienceLabel === "staff" ? "/staff" : "/track";
  return deliverToRows([row], {
    title: "DAVAO TECH BARGAIN Alerts Active",
    body: audienceLabel === "admin" ? "Admin real-time push alerts are active on this device." : audienceLabel === "staff" ? "Staff operations push alerts are active on this device." : "You will now receive real-time order & store updates here.",
    url: targetUrl,
    tag: `dtb-test-${audienceLabel}`
  });
}

// src/server/paymongo.ts
var PAYMONGO_API_BASE = "https://api.paymongo.com/v1";
function isPayMongoConfigured() {
  return Boolean(process.env.PAYMONGO_SECRET_KEY && process.env.PAYMONGO_SECRET_KEY.trim().length > 10);
}
function getPayMongoAuthHeader() {
  const secret = process.env.PAYMONGO_SECRET_KEY?.trim() || "";
  return "Basic " + Buffer.from(`${secret}:`).toString("base64");
}
function mapMethodToPayMongoType(method) {
  switch (method) {
    case "GCash":
      return ["gcash"];
    case "Maya":
      return ["paymaya"];
    case "Credit Card":
    case "Debit Card":
      return ["card"];
    case "QR Ph":
      return ["qrph"];
    default:
      return ["gcash", "paymaya", "card", "qrph"];
  }
}
async function createPayMongoCheckoutSession(params) {
  if (isPayMongoConfigured()) {
    const response = await fetch(`${PAYMONGO_API_BASE}/checkout_sessions`, {
      method: "POST",
      headers: {
        Authorization: getPayMongoAuthHeader(),
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        data: {
          attributes: {
            billing: {
              name: params.customerName,
              email: params.customerEmail,
              phone: params.customerPhone
            },
            send_email_receipt: true,
            show_description: true,
            show_line_items: true,
            description: `DAVAO TECH BARGAIN Order ${params.orderNumber}`,
            reference_number: params.orderNumber,
            payment_method_types: mapMethodToPayMongoType(params.paymentMethod),
            line_items: params.lineItems.map((item) => ({
              currency: "PHP",
              amount: item.amountCentavos,
              name: item.name,
              quantity: item.quantity
            })),
            success_url: `${params.appBaseUrl}/order-confirmation/${encodeURIComponent(params.orderNumber)}?status=returned`,
            cancel_url: `${params.appBaseUrl}/order-confirmation/${encodeURIComponent(params.orderNumber)}?status=cancelled`,
            metadata: {
              order_number: params.orderNumber,
              preferred_method: params.paymentMethod
            }
          }
        }
      })
    });
    if (!response.ok) {
      const errText = await response.text();
      console.error("PayMongo checkout session error:", response.status, errText);
      throw new Error("Failed to create PayMongo checkout session.");
    }
    const payload = await response.json();
    return {
      checkoutSessionId: payload.data.id,
      checkoutUrl: payload.data.attributes.checkout_url,
      isSimulated: false
    };
  }
  const sessionId = `cs_sim_${crypto3.randomBytes(8).toString("hex")}`;
  return {
    checkoutSessionId: sessionId,
    checkoutUrl: `/paymongo-sandbox/${encodeURIComponent(sessionId)}`,
    isSimulated: true
  };
}
async function verifyCheckoutSessionWithProvider(checkoutSessionId) {
  if (checkoutSessionId.startsWith("cs_sim_") || !isPayMongoConfigured()) {
    const payment = db.prepare("SELECT status, payment_intent_id, amount_centavos FROM payments WHERE checkout_session_id = ?").get(checkoutSessionId);
    if (!payment) {
      return { providerStatus: "failed", isSimulated: true };
    }
    const mapped = payment.status === "Paid" ? "paid" : payment.status === "Failed" ? "failed" : payment.status === "Cancelled" ? "cancelled" : "pending";
    return {
      providerStatus: mapped,
      paymentIntentId: payment.payment_intent_id || void 0,
      amountCentavos: payment.amount_centavos,
      isSimulated: true
    };
  }
  const response = await fetch(`${PAYMONGO_API_BASE}/checkout_sessions/${encodeURIComponent(checkoutSessionId)}`, {
    method: "GET",
    headers: {
      Authorization: getPayMongoAuthHeader(),
      Accept: "application/json"
    }
  });
  if (!response.ok) {
    throw new Error("Unable to verify PayMongo checkout session status.");
  }
  const payload = await response.json();
  const paymentsList = payload.data.attributes.payments || [];
  const pi = payload.data.attributes.payment_intent;
  const paidPayment = paymentsList.find((p) => p.attributes?.status === "paid");
  const failedPayment = paymentsList.find((p) => p.attributes?.status === "failed");
  if (paidPayment || pi?.attributes?.status === "succeeded") {
    return {
      providerStatus: "paid",
      paymentIntentId: pi?.id,
      amountCentavos: paidPayment?.attributes?.amount ?? pi?.attributes?.amount,
      isSimulated: false
    };
  }
  if (failedPayment) {
    return { providerStatus: "failed", paymentIntentId: pi?.id, isSimulated: false };
  }
  return { providerStatus: "pending", paymentIntentId: pi?.id, isSimulated: false };
}
async function processPayMongoRefund(params) {
  if (!params.isSimulated && isPayMongoConfigured() && params.paymentId) {
    const response = await fetch(`${PAYMONGO_API_BASE}/refunds`, {
      method: "POST",
      headers: {
        Authorization: getPayMongoAuthHeader(),
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        data: {
          attributes: {
            amount: params.amountCentavos,
            payment_id: params.paymentId,
            reason: "requested_by_customer",
            notes: params.reason
          }
        }
      })
    });
    if (!response.ok) {
      const err = await response.text();
      console.error("PayMongo refund error:", err);
      throw new Error("PayMongo rejected the refund request.");
    }
    const json = await response.json();
    return {
      refundRef: json.data.id,
      status: json.data.attributes.status === "succeeded" ? "Succeeded" : "Pending",
      isSimulated: false
    };
  }
  return {
    refundRef: `rfnd_sim_${crypto3.randomBytes(6).toString("hex")}`,
    status: "Succeeded",
    isSimulated: true
  };
}
function applyVerifiedPaymentOutcome(params) {
  const tx = db.transaction(() => {
    if (params.eventId) {
      const existingEvent = db.prepare("SELECT id, processed FROM payment_webhook_events WHERE event_id = ?").get(params.eventId);
      if (existingEvent && existingEvent.processed === 1) {
        return {
          result: { ok: true, message: "Event already processed (idempotent)." },
          pendingPushEvents: []
        };
      }
    }
    const payment = params.checkoutSessionId ? db.prepare(
      `SELECT p.*, o.order_number, o.user_id, o.total_centavos, o.customer_name, o.order_status
             FROM payments p JOIN orders o ON o.id = p.order_id
             WHERE p.checkout_session_id = ?`
    ).get(params.checkoutSessionId) : db.prepare(
      `SELECT p.*, o.order_number, o.user_id, o.total_centavos, o.customer_name, o.order_status
             FROM payments p JOIN orders o ON o.id = p.order_id
             WHERE o.order_number = ?`
    ).get(params.orderNumber || "");
    if (!payment) {
      return {
        result: { ok: false, message: "Referenced payment/order record not found." },
        pendingPushEvents: []
      };
    }
    if (typeof params.reportedAmountCentavos === "number" && params.reportedAmountCentavos !== payment.total_centavos) {
      return {
        result: {
          ok: false,
          message: `Amount mismatch: expected ${payment.total_centavos}, got ${params.reportedAmountCentavos}.`
        },
        pendingPushEvents: []
      };
    }
    if (payment.status === "Paid" && params.outcome === "paid") {
      return {
        result: { ok: true, message: "Payment already verified as Paid.", orderNumber: payment.order_number },
        pendingPushEvents: []
      };
    }
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const pendingPushEvents = [];
    if (params.outcome === "paid") {
      const alreadyDeducted = Boolean(
        db.prepare("SELECT 1 FROM inventory_logs WHERE reference_order_id = ? AND quantity_changed < 0 LIMIT 1").get(payment.order_id)
      );
      if (!alreadyDeducted) {
        const items = db.prepare("SELECT product_id, product_name, quantity FROM order_items WHERE order_id = ?").all(payment.order_id);
        for (const item of items) {
          const inv = db.prepare("SELECT stock_qty, low_stock_threshold FROM inventory WHERE product_id = ?").get(item.product_id);
          if (!inv || inv.stock_qty < item.quantity) {
            throw new Error(`Insufficient inventory for ${item.product_name} during payment capture.`);
          }
          const newStock = inv.stock_qty - item.quantity;
          db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?").run(
            newStock,
            now,
            item.product_id
          );
          if (newStock === 0) {
            db.prepare("UPDATE products SET status = 'Out of Stock', updated_at = ? WHERE id = ?").run(
              now,
              item.product_id
            );
            const msg = `${item.product_name} reached 0 stock after order ${payment.order_number}.`;
            db.prepare(
              `INSERT INTO notifications (target_audience, title, message, type, link_url)
               VALUES ('admin', 'Out of Stock Alert', ?, 'warning', '/admin?tab=inventory')`
            ).run(msg);
            pendingPushEvents.push({
              audience: ["admin", "staff"],
              title: "Out of Stock Alert",
              body: msg,
              url: "/admin?tab=inventory",
              tag: `dtb-stock-${item.product_id}`
            });
          } else if (newStock <= inv.low_stock_threshold) {
            const msg = `${item.product_name} is down to ${newStock} units.`;
            db.prepare(
              `INSERT INTO notifications (target_audience, title, message, type, link_url)
               VALUES ('admin', 'Low Stock Alert', ?, 'warning', '/admin?tab=inventory')`
            ).run(msg);
            pendingPushEvents.push({
              audience: ["admin", "staff"],
              title: "Low Stock Alert",
              body: msg,
              url: "/admin?tab=inventory",
              tag: `dtb-stock-${item.product_id}`
            });
          }
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, reference_order_id)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(
            item.product_id,
            inv.stock_qty,
            newStock,
            -item.quantity,
            `Order Payment Verified (${payment.order_number})`,
            payment.order_id
          );
        }
      }
      let existingMeta = {};
      try {
        existingMeta = JSON.parse(payment.raw_metadata_json || "{}");
      } catch {
        existingMeta = {};
      }
      const mergedMeta = { ...existingMeta, ...params.rawMetadata || {} };
      db.prepare(
        `UPDATE payments SET status = 'Paid', payment_intent_id = COALESCE(?, payment_intent_id),
         verified_at = ?, raw_metadata_json = ?, updated_at = ? WHERE id = ?`
      ).run(
        params.paymentIntentId || null,
        now,
        JSON.stringify(mergedMeta),
        now,
        payment.id
      );
      const nextOrderStatus = payment.order_status === "Pending Payment" ? "Paid" : payment.order_status;
      db.prepare(
        `UPDATE orders SET payment_status = 'Paid', order_status = ?, updated_at = ? WHERE id = ?`
      ).run(nextOrderStatus, now, payment.order_id);
      const custMsg = `Payment for order ${payment.order_number} via ${payment.payment_method} has been verified.`;
      if (payment.user_id) {
        db.prepare(
          `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
           VALUES (?, 'customer', 'Payment Confirmed', ?, 'success', ?)`
        ).run(payment.user_id, custMsg, `/track/${payment.order_number}`);
      }
      pendingPushEvents.push({
        audience: "customer",
        userId: payment.user_id,
        orderNumber: payment.order_number,
        title: "Payment Confirmed",
        body: custMsg,
        url: `/track/${payment.order_number}`,
        tag: `dtb-order-${payment.order_number}`
      });
      const adminMsg = `Order ${payment.order_number} (${payment.customer_name}) paid \u20B1${(payment.amount_centavos / 100).toLocaleString("en-PH", { minimumFractionDigits: 2 })}${payment.is_simulated ? " [Simulated]" : ""}.`;
      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', 'New Paid Order', ?, 'success', '/admin?tab=orders')`
      ).run(adminMsg);
      pendingPushEvents.push({
        audience: ["admin", "staff"],
        title: "New Paid Order",
        body: adminMsg,
        url: "/admin?tab=orders",
        tag: `dtb-paid-${payment.order_number}`
      });
    } else if (params.outcome === "failed" || params.outcome === "cancelled") {
      const nextPayStatus = params.outcome === "failed" ? "Failed" : "Cancelled";
      const nextOrdStatus = params.outcome === "cancelled" ? "Cancelled" : "Pending Payment";
      const hadDeduction = Boolean(
        db.prepare("SELECT 1 FROM inventory_logs WHERE reference_order_id = ? AND quantity_changed < 0 LIMIT 1").get(payment.order_id)
      );
      const alreadyRestored = Boolean(
        db.prepare("SELECT 1 FROM inventory_logs WHERE reference_order_id = ? AND quantity_changed > 0 LIMIT 1").get(payment.order_id)
      );
      if (hadDeduction && !alreadyRestored) {
        const items = db.prepare("SELECT product_id, quantity FROM order_items WHERE order_id = ?").all(payment.order_id);
        for (const item of items) {
          const inv = db.prepare("SELECT stock_qty FROM inventory WHERE product_id = ?").get(item.product_id);
          if (!inv) continue;
          const restored = inv.stock_qty + item.quantity;
          db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?").run(
            restored,
            now,
            item.product_id
          );
          db.prepare(
            "UPDATE products SET status = 'Active', updated_at = ? WHERE id = ? AND status = 'Out of Stock'"
          ).run(now, item.product_id);
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, reference_order_id)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(
            item.product_id,
            inv.stock_qty,
            restored,
            item.quantity,
            `Payment ${nextPayStatus} - Stock Restored (${payment.order_number})`,
            payment.order_id
          );
        }
      }
      db.prepare("UPDATE payments SET status = ?, updated_at = ? WHERE id = ?").run(
        nextPayStatus,
        now,
        payment.id
      );
      db.prepare("UPDATE orders SET payment_status = ?, order_status = ?, updated_at = ? WHERE id = ?").run(
        nextPayStatus,
        nextOrdStatus,
        now,
        payment.order_id
      );
      const custMsg = `Your payment attempt for order ${payment.order_number} was ${nextPayStatus.toLowerCase()}.`;
      if (payment.user_id) {
        db.prepare(
          `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
           VALUES (?, 'customer', ?, ?, 'error', ?)`
        ).run(
          payment.user_id,
          `Payment ${nextPayStatus}`,
          custMsg,
          `/track/${payment.order_number}`
        );
      }
      pendingPushEvents.push({
        audience: "customer",
        userId: payment.user_id,
        orderNumber: payment.order_number,
        title: `Payment ${nextPayStatus}`,
        body: custMsg,
        url: `/track/${payment.order_number}`,
        tag: `dtb-order-${payment.order_number}`
      });
      const adminMsg = `Payment for order ${payment.order_number} (${payment.payment_method}) ${nextPayStatus.toLowerCase()}.`;
      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', ?, ?, 'error', '/admin?tab=payments')`
      ).run(`Payment ${nextPayStatus}`, adminMsg);
      pendingPushEvents.push({
        audience: ["admin", "staff"],
        title: `Payment ${nextPayStatus}`,
        body: adminMsg,
        url: "/admin?tab=payments",
        tag: `dtb-pay-${payment.order_number}`
      });
    }
    if (params.eventId) {
      db.prepare("UPDATE payment_webhook_events SET processed = 1, processed_at = ? WHERE event_id = ?").run(
        now,
        params.eventId
      );
    }
    return {
      result: { ok: true, message: `Payment updated to ${params.outcome}.`, orderNumber: payment.order_number },
      pendingPushEvents
    };
  });
  const outcome = tx();
  for (const evt of outcome.pendingPushEvents) {
    void sendPushNotification(evt);
  }
  return outcome.result;
}
function buildSignedSandboxWebhookPayload(params) {
  const eventType = params.outcome === "paid" ? "checkout_session.payment.paid" : params.outcome === "failed" ? "payment.failed" : "checkout_session.cancelled";
  const bodyObj = {
    data: {
      id: `evt_sim_${crypto3.randomBytes(8).toString("hex")}`,
      type: "event",
      attributes: {
        type: eventType,
        data: {
          id: params.checkoutSessionId,
          type: "checkout_session",
          attributes: {
            reference_number: params.orderNumber,
            amount: params.amountCentavos,
            payment_intent: {
              id: `pi_sim_${crypto3.randomBytes(6).toString("hex")}`,
              attributes: {
                amount: params.amountCentavos,
                status: params.outcome === "paid" ? "succeeded" : params.outcome
              }
            }
          }
        }
      }
    }
  };
  const rawBody = JSON.stringify(bodyObj);
  const ts = Math.floor(Date.now() / 1e3);
  const signature = signPayMongoStyleWebhook(rawBody, ts, getSandboxWebhookSecret());
  return { rawBody, signature };
}

// src/shared/shipping.ts
var STORE_ORIGIN = {
  name: "DAVAO TECH BARGAIN Hub",
  addressLabel: "D. Suazo St., Brgy. 28-C, Poblacion District, Davao City",
  mapsUrl: "https://maps.app.goo.gl/bhTvj13Rauw4yZA49",
  city: "Davao City",
  province: "Davao del Sur",
  lat: 7.0712293,
  lng: 125.6187042
};
var DAVAO_DISTRICTS = {
  poblacion: { lat: 7.0644, lng: 125.6078, zone: "davao_city", label: "Poblacion, Davao City", roadFactor: 1.2 },
  roxas: { lat: 7.0706, lng: 125.6138, zone: "davao_city", label: "Roxas Ave, Davao City", roadFactor: 1.2 },
  bajada: { lat: 7.0888, lng: 125.6123, zone: "davao_city", label: "Bajada, Davao City", roadFactor: 1.2 },
  obrero: { lat: 7.0853, lng: 125.6152, zone: "davao_city", label: "Obrero, Davao City", roadFactor: 1.2 },
  agdao: { lat: 7.0815, lng: 125.6272, zone: "davao_city", label: "Agdao, Davao City", roadFactor: 1.2 },
  lanang: { lat: 7.1052, lng: 125.6435, zone: "davao_city", label: "Lanang, Davao City", roadFactor: 1.2 },
  sasa: { lat: 7.1255, lng: 125.6548, zone: "davao_city", label: "Sasa, Davao City", roadFactor: 1.2 },
  panacan: { lat: 7.1575, lng: 125.6612, zone: "davao_city", label: "Panacan, Davao City", roadFactor: 1.2 },
  tibungco: { lat: 7.1947, lng: 125.6512, zone: "davao_city", label: "Tibungco, Davao City", roadFactor: 1.2 },
  bunawan: { lat: 7.2323, lng: 125.6435, zone: "davao_city", label: "Bunawan, Davao City", roadFactor: 1.2 },
  lasang: { lat: 7.2692, lng: 125.6525, zone: "davao_city", label: "Lasang, Davao City", roadFactor: 1.2 },
  buhangin: { lat: 7.1144, lng: 125.6164, zone: "davao_city", label: "Buhangin, Davao City", roadFactor: 1.2 },
  cabantian: { lat: 7.1332, lng: 125.6182, zone: "davao_city", label: "Cabantian, Davao City", roadFactor: 1.2 },
  indangan: { lat: 7.1525, lng: 125.5965, zone: "davao_city", label: "Indangan, Davao City", roadFactor: 1.2 },
  matina: { lat: 7.0566, lng: 125.5818, zone: "davao_city", label: "Matina, Davao City", roadFactor: 1.2 },
  ecoland: { lat: 7.0512, lng: 125.5988, zone: "davao_city", label: "Ecoland, Davao City", roadFactor: 1.2 },
  maa: { lat: 7.0785, lng: 125.5742, zone: "davao_city", label: "Maa, Davao City", roadFactor: 1.2 },
  bangkal: { lat: 7.0562, lng: 125.5572, zone: "davao_city", label: "Bangkal, Davao City", roadFactor: 1.2 },
  talomo: { lat: 7.0488, lng: 125.5458, zone: "davao_city", label: "Talomo, Davao City", roadFactor: 1.2 },
  catalunan: { lat: 7.0748, lng: 125.5342, zone: "davao_city", label: "Catalunan, Davao City", roadFactor: 1.2 },
  toril: { lat: 7.0185, lng: 125.4972, zone: "davao_city", label: "Toril, Davao City", roadFactor: 1.2 },
  mintal: { lat: 7.0894, lng: 125.4998, zone: "davao_city", label: "Mintal, Davao City", roadFactor: 1.2 },
  tugbok: { lat: 7.1015, lng: 125.5055, zone: "davao_city", label: "Tugbok, Davao City", roadFactor: 1.2 },
  calinan: { lat: 7.1886, lng: 125.4518, zone: "davao_city", label: "Calinan, Davao City", roadFactor: 1.2 }
};
var DAVAO_LANDMARKS = [
  { keywords: ["sm city davao", "sm ecoland", "ecoland terminal", "quiboloy"], label: "SM City Davao (Ecoland)", lat: 7.0493, lng: 125.5877 },
  { keywords: ["abreeza", "ayala malls abreeza"], label: "Abreeza Mall (Bajada)", lat: 7.0912, lng: 125.6111 },
  { keywords: ["sm lanang", "lanang premier"], label: "SM Lanang Premier", lat: 7.0989, lng: 125.6307 },
  { keywords: ["gaisano mall", "gmall bajada", "gaisano bajada", "gmall of davao"], label: "Gaisano Mall of Davao (Bajada)", lat: 7.0781, lng: 125.6137 },
  { keywords: ["victoria plaza", "nccc victoria"], label: "NCCC Victoria Plaza (Bajada)", lat: 7.0846, lng: 125.6125 },
  { keywords: ["nccc buhangin", "buhangin gym", "milan buhangin"], label: "NCCC Mall Buhangin", lat: 7.1149, lng: 125.6186 },
  { keywords: ["ateneo", "addu", "jacinto", "claveria"], label: "Ateneo de Davao / Jacinto Area", lat: 7.0715, lng: 125.6129 },
  { keywords: ["um matina", "university of mindanao"], label: "University of Mindanao (Matina)", lat: 7.0642, lng: 125.5956 },
  { keywords: ["city hall", "san pedro", "rizal park"], label: "Davao City Hall / San Pedro Square", lat: 7.0645, lng: 125.6081 },
  { keywords: ["peoples park", "people s park", "palma gil"], label: "People's Park (Palma Gil St.)", lat: 7.0695, lng: 125.6095 },
  { keywords: ["roxas night market", "aldevinco"], label: "Roxas Night Market / Aldevinco", lat: 7.0706, lng: 125.6136 },
  { keywords: ["spmc", "southern philippines medical"], label: "Southern Philippines Medical Center (SPMC)", lat: 7.0956, lng: 125.6199 },
  { keywords: ["davao doctors", "quirino"], label: "Davao Doctors Hospital (Quirino)", lat: 7.0686, lng: 125.6012 },
  { keywords: ["matina town square", "mts", "matina crossing"], label: "Matina Town Square / Matina Crossing", lat: 7.0604, lng: 125.5931 },
  { keywords: ["matina pangi", "matina aplaya"], label: "Matina Pangi / Aplaya Junction", lat: 7.0545, lng: 125.5762 },
  { keywords: ["gaisano toril", "toril poblacion", "rasay toril"], label: "Gaisano Grand Mall Toril", lat: 7.0185, lng: 125.4972 },
  { keywords: ["up mindanao", "mintal market"], label: "UP Mindanao / Mintal Poblacion", lat: 7.0872, lng: 125.4956 },
  { keywords: ["davao airport", "bangoy airport", "francisco bangoy"], label: "Davao International Airport (Sasa)", lat: 7.1255, lng: 125.6458 },
  { keywords: ["sasa wharf", "samal ferry"], label: "Sasa Wharf / Ferry Terminal", lat: 7.1319, lng: 125.6619 },
  { keywords: ["citimall maa", "nccc maa", "snr davao", "s r davao", "macarthur highway maa"], label: "S&R / NCCC Maa Junction", lat: 7.0698, lng: 125.5918 },
  { keywords: ["felcris", "centrale"], label: "Felcris Centrale (Quimpo Blvd.)", lat: 7.0573, lng: 125.6033 },
  { keywords: ["azuela cove"], label: "Azuela Cove (Lanang)", lat: 7.1072, lng: 125.6468 },
  { keywords: ["gaisano grand tibungco", "tibungco"], label: "Tibungco Public Market / Crossing", lat: 7.1947, lng: 125.6512 },
  { keywords: ["gaisano grand panabo", "panabo"], label: "Panabo City Public Market / Highway", lat: 7.3081, lng: 125.6836 },
  { keywords: ["gaisano tagum", "tagum city hall", "new city hall tagum"], label: "Tagum City Center / Gaisano Mall", lat: 7.4479, lng: 125.8078 },
  { keywords: ["gaisano digos", "digos"], label: "Digos City Center", lat: 6.7496, lng: 125.3572 }
];
var PH_CITIES = {
  "davao city": { lat: 7.0712293, lng: 125.6187042, zone: "davao_city", label: "Davao City", roadFactor: 1.15 },
  davao: { lat: 7.0712293, lng: 125.6187042, zone: "davao_city", label: "Davao City", roadFactor: 1.15 },
  // Davao Region
  samal: { lat: 7.0752, lng: 125.7089, zone: "davao_region", label: "Island Garden City of Samal", roadFactor: 1.35 },
  igacos: { lat: 7.0752, lng: 125.7089, zone: "davao_region", label: "Island Garden City of Samal", roadFactor: 1.35 },
  panabo: { lat: 7.3081, lng: 125.6836, zone: "davao_region", label: "Panabo City, Davao del Norte", roadFactor: 1.22 },
  carmen: { lat: 7.3622, lng: 125.7072, zone: "davao_region", label: "Carmen, Davao del Norte", roadFactor: 1.22 },
  tagum: { lat: 7.4479, lng: 125.8078, zone: "davao_region", label: "Tagum City, Davao del Norte", roadFactor: 1.22 },
  "santo tomas": { lat: 7.5285, lng: 125.6221, zone: "davao_region", label: "Santo Tomas, Davao del Norte", roadFactor: 1.25 },
  "sto tomas": { lat: 7.5285, lng: 125.6221, zone: "davao_region", label: "Santo Tomas, Davao del Norte", roadFactor: 1.25 },
  kapalong: { lat: 7.5858, lng: 125.7048, zone: "davao_region", label: "Kapalong, Davao del Norte", roadFactor: 1.25 },
  "sta cruz": { lat: 6.8351, lng: 125.4143, zone: "davao_region", label: "Santa Cruz, Davao del Sur", roadFactor: 1.22 },
  "santa cruz": { lat: 6.8351, lng: 125.4143, zone: "davao_region", label: "Santa Cruz, Davao del Sur", roadFactor: 1.22 },
  digos: { lat: 6.7496, lng: 125.3572, zone: "davao_region", label: "Digos City, Davao del Sur", roadFactor: 1.22 },
  bansalan: { lat: 6.7861, lng: 125.2145, zone: "davao_region", label: "Bansalan, Davao del Sur", roadFactor: 1.25 },
  hagonoy: { lat: 6.6889, lng: 125.3239, zone: "davao_region", label: "Hagonoy, Davao del Sur", roadFactor: 1.25 },
  padada: { lat: 6.6442, lng: 125.3442, zone: "davao_region", label: "Padada, Davao del Sur", roadFactor: 1.25 },
  sulop: { lat: 6.6012, lng: 125.3458, zone: "davao_region", label: "Sulop, Davao del Sur", roadFactor: 1.25 },
  malita: { lat: 6.4083, lng: 125.6164, zone: "davao_region", label: "Malita, Davao Occidental", roadFactor: 1.3 },
  maco: { lat: 7.3592, lng: 125.8555, zone: "davao_region", label: "Maco, Davao de Oro", roadFactor: 1.25 },
  nabunturan: { lat: 7.6054, lng: 125.9669, zone: "davao_region", label: "Nabunturan, Davao de Oro", roadFactor: 1.25 },
  monkayo: { lat: 7.8195, lng: 126.0531, zone: "davao_region", label: "Monkayo, Davao de Oro", roadFactor: 1.25 },
  pantukan: { lat: 7.1322, lng: 125.8975, zone: "davao_region", label: "Pantukan, Davao de Oro", roadFactor: 1.28 },
  mati: { lat: 6.9551, lng: 126.2166, zone: "davao_region", label: "Mati City, Davao Oriental", roadFactor: 1.35 },
  lupon: { lat: 6.8981, lng: 126.0112, zone: "davao_region", label: "Lupon, Davao Oriental", roadFactor: 1.32 },
  banaybanay: { lat: 6.9682, lng: 126.0118, zone: "davao_region", label: "Banaybanay, Davao Oriental", roadFactor: 1.32 },
  // Wider Mindanao
  "general santos": { lat: 6.1164, lng: 125.1716, zone: "mindanao", label: "General Santos City", roadFactor: 1.25 },
  gensan: { lat: 6.1164, lng: 125.1716, zone: "mindanao", label: "General Santos City", roadFactor: 1.25 },
  polomolok: { lat: 6.2211, lng: 125.0631, zone: "mindanao", label: "Polomolok, South Cotabato", roadFactor: 1.25 },
  koronadal: { lat: 6.5031, lng: 124.8469, zone: "mindanao", label: "Koronadal City, South Cotabato", roadFactor: 1.28 },
  marbel: { lat: 6.5031, lng: 124.8469, zone: "mindanao", label: "Koronadal City, South Cotabato", roadFactor: 1.28 },
  tacurong: { lat: 6.6928, lng: 124.6764, zone: "mindanao", label: "Tacurong City, Sultan Kudarat", roadFactor: 1.28 },
  isulan: { lat: 6.6295, lng: 124.6056, zone: "mindanao", label: "Isulan, Sultan Kudarat", roadFactor: 1.28 },
  kidapawan: { lat: 7.0083, lng: 125.0894, zone: "mindanao", label: "Kidapawan City, Cotabato", roadFactor: 1.28 },
  kabacan: { lat: 7.1061, lng: 124.8286, zone: "mindanao", label: "Kabacan, Cotabato", roadFactor: 1.28 },
  midsayap: { lat: 7.1903, lng: 124.5331, zone: "mindanao", label: "Midsayap, Cotabato", roadFactor: 1.28 },
  "cotabato city": { lat: 7.2236, lng: 124.2464, zone: "mindanao", label: "Cotabato City", roadFactor: 1.3 },
  cotabato: { lat: 7.2236, lng: 124.2464, zone: "mindanao", label: "Cotabato City", roadFactor: 1.3 },
  "cagayan de oro": { lat: 8.4542, lng: 124.6319, zone: "mindanao", label: "Cagayan de Oro City", roadFactor: 1.35 },
  cdo: { lat: 8.4542, lng: 124.6319, zone: "mindanao", label: "Cagayan de Oro City", roadFactor: 1.35 },
  malaybalay: { lat: 8.1575, lng: 125.1278, zone: "mindanao", label: "Malaybalay City, Bukidnon", roadFactor: 1.35 },
  valencia: { lat: 7.9064, lng: 125.0942, zone: "mindanao", label: "Valencia City, Bukidnon", roadFactor: 1.35 },
  iligan: { lat: 8.228, lng: 124.2452, zone: "mindanao", label: "Iligan City", roadFactor: 1.35 },
  marawi: { lat: 7.9986, lng: 124.2928, zone: "mindanao", label: "Marawi City", roadFactor: 1.35 },
  butuan: { lat: 8.9475, lng: 125.5406, zone: "mindanao", label: "Butuan City", roadFactor: 1.28 },
  cabadbaran: { lat: 9.1233, lng: 125.5347, zone: "mindanao", label: "Cabadbaran City, Agusan del Norte", roadFactor: 1.28 },
  bayugan: { lat: 8.7167, lng: 125.75, zone: "mindanao", label: "Bayugan City, Agusan del Sur", roadFactor: 1.25 },
  "san francisco": { lat: 8.5042, lng: 125.9781, zone: "mindanao", label: "San Francisco, Agusan del Sur", roadFactor: 1.25 },
  bislig: { lat: 8.2117, lng: 126.3208, zone: "mindanao", label: "Bislig City, Surigao del Sur", roadFactor: 1.32 },
  tandag: { lat: 9.0781, lng: 126.1972, zone: "mindanao", label: "Tandag City, Surigao del Sur", roadFactor: 1.32 },
  surigao: { lat: 9.789, lng: 125.495, zone: "mindanao", label: "Surigao City", roadFactor: 1.3 },
  ozamiz: { lat: 8.1481, lng: 123.8406, zone: "mindanao", label: "Ozamiz City", roadFactor: 1.35 },
  oroquieta: { lat: 8.4858, lng: 123.8047, zone: "mindanao", label: "Oroquieta City", roadFactor: 1.35 },
  pagadian: { lat: 7.8257, lng: 123.437, zone: "mindanao", label: "Pagadian City", roadFactor: 1.35 },
  dipolog: { lat: 8.5872, lng: 123.3408, zone: "mindanao", label: "Dipolog City", roadFactor: 1.35 },
  zamboanga: { lat: 6.9214, lng: 122.079, zone: "mindanao", label: "Zamboanga City", roadFactor: 1.32 },
  // Visayas
  cebu: { lat: 10.3157, lng: 123.8854, zone: "visayas", label: "Cebu City", roadFactor: 1.05 },
  "cebu city": { lat: 10.3157, lng: 123.8854, zone: "visayas", label: "Cebu City", roadFactor: 1.05 },
  mandaue: { lat: 10.3236, lng: 123.9223, zone: "visayas", label: "Mandaue City, Cebu", roadFactor: 1.05 },
  "lapu lapu": { lat: 10.3103, lng: 123.9494, zone: "visayas", label: "Lapu-Lapu City, Cebu", roadFactor: 1.05 },
  talisay: { lat: 10.2447, lng: 123.8494, zone: "visayas", label: "Talisay City, Cebu", roadFactor: 1.05 },
  toledo: { lat: 10.3772, lng: 123.6386, zone: "visayas", label: "Toledo City, Cebu", roadFactor: 1.05 },
  tagbilaran: { lat: 9.6475, lng: 123.8533, zone: "visayas", label: "Tagbilaran City, Bohol", roadFactor: 1.05 },
  dumaguete: { lat: 9.3068, lng: 123.3054, zone: "visayas", label: "Dumaguete City", roadFactor: 1.05 },
  iloilo: { lat: 10.7202, lng: 122.5621, zone: "visayas", label: "Iloilo City", roadFactor: 1.05 },
  bacolod: { lat: 10.6765, lng: 122.9509, zone: "visayas", label: "Bacolod City", roadFactor: 1.05 },
  roxas: { lat: 11.5853, lng: 122.7511, zone: "visayas", label: "Roxas City, Capiz", roadFactor: 1.05 },
  kalibo: { lat: 11.7061, lng: 122.3649, zone: "visayas", label: "Kalibo, Aklan", roadFactor: 1.05 },
  tacloban: { lat: 11.2543, lng: 125.0048, zone: "visayas", label: "Tacloban City", roadFactor: 1.05 },
  ormoc: { lat: 11.005, lng: 124.6075, zone: "visayas", label: "Ormoc City", roadFactor: 1.05 },
  catbalogan: { lat: 11.7753, lng: 124.8861, zone: "visayas", label: "Catbalogan City, Samar", roadFactor: 1.05 },
  // Metro Manila & Luzon
  manila: { lat: 14.5995, lng: 120.9842, zone: "ncr_luzon", label: "City of Manila, Metro Manila", roadFactor: 1.02 },
  "quezon city": { lat: 14.676, lng: 121.0437, zone: "ncr_luzon", label: "Quezon City, Metro Manila", roadFactor: 1.02 },
  makati: { lat: 14.5547, lng: 121.0244, zone: "ncr_luzon", label: "Makati City, Metro Manila", roadFactor: 1.02 },
  taguig: { lat: 14.5176, lng: 121.0509, zone: "ncr_luzon", label: "Taguig City, Metro Manila", roadFactor: 1.02 },
  pasig: { lat: 14.5764, lng: 121.0851, zone: "ncr_luzon", label: "Pasig City, Metro Manila", roadFactor: 1.02 },
  mandaluyong: { lat: 14.5794, lng: 121.0359, zone: "ncr_luzon", label: "Mandaluyong City, Metro Manila", roadFactor: 1.02 },
  pasay: { lat: 14.5378, lng: 121.0014, zone: "ncr_luzon", label: "Pasay City, Metro Manila", roadFactor: 1.02 },
  paranaque: { lat: 14.4793, lng: 121.0198, zone: "ncr_luzon", label: "Para\xF1aque City, Metro Manila", roadFactor: 1.02 },
  "las pinas": { lat: 14.4445, lng: 120.9939, zone: "ncr_luzon", label: "Las Pi\xF1as City, Metro Manila", roadFactor: 1.02 },
  muntinlupa: { lat: 14.4081, lng: 121.0415, zone: "ncr_luzon", label: "Muntinlupa City, Metro Manila", roadFactor: 1.02 },
  caloocan: { lat: 14.6577, lng: 120.9842, zone: "ncr_luzon", label: "Caloocan City, Metro Manila", roadFactor: 1.02 },
  marikina: { lat: 14.6507, lng: 121.1029, zone: "ncr_luzon", label: "Marikina City, Metro Manila", roadFactor: 1.02 },
  valenzuela: { lat: 14.7011, lng: 120.983, zone: "ncr_luzon", label: "Valenzuela City, Metro Manila", roadFactor: 1.02 },
  malabon: { lat: 14.6681, lng: 120.9658, zone: "ncr_luzon", label: "Malabon City, Metro Manila", roadFactor: 1.02 },
  navotas: { lat: 14.6667, lng: 120.9417, zone: "ncr_luzon", label: "Navotas City, Metro Manila", roadFactor: 1.02 },
  "san juan": { lat: 14.6019, lng: 121.0355, zone: "ncr_luzon", label: "San Juan City, Metro Manila", roadFactor: 1.02 },
  antipolo: { lat: 14.5863, lng: 121.1753, zone: "ncr_luzon", label: "Antipolo City, Rizal", roadFactor: 1.04 },
  bacoor: { lat: 14.459, lng: 120.9371, zone: "ncr_luzon", label: "Bacoor City, Cavite", roadFactor: 1.04 },
  imus: { lat: 14.4297, lng: 120.9367, zone: "ncr_luzon", label: "Imus City, Cavite", roadFactor: 1.04 },
  dasmarinas: { lat: 14.3294, lng: 120.9367, zone: "ncr_luzon", label: "Dasmari\xF1as City, Cavite", roadFactor: 1.04 },
  tagaytay: { lat: 14.1153, lng: 120.9621, zone: "ncr_luzon", label: "Tagaytay City, Cavite", roadFactor: 1.04 },
  "santa rosa": { lat: 14.3122, lng: 121.1114, zone: "ncr_luzon", label: "Santa Rosa, Laguna", roadFactor: 1.04 },
  calamba: { lat: 14.2117, lng: 121.1653, zone: "ncr_luzon", label: "Calamba City, Laguna", roadFactor: 1.04 },
  binan: { lat: 14.3422, lng: 121.0806, zone: "ncr_luzon", label: "Bi\xF1an City, Laguna", roadFactor: 1.04 },
  lipa: { lat: 13.9411, lng: 121.1631, zone: "ncr_luzon", label: "Lipa City, Batangas", roadFactor: 1.05 },
  batangas: { lat: 13.7565, lng: 121.0583, zone: "ncr_luzon", label: "Batangas City", roadFactor: 1.05 },
  lucena: { lat: 13.9414, lng: 121.6234, zone: "ncr_luzon", label: "Lucena City, Quezon", roadFactor: 1.05 },
  malolos: { lat: 14.8433, lng: 120.8114, zone: "ncr_luzon", label: "Malolos City, Bulacan", roadFactor: 1.04 },
  meycauayan: { lat: 14.7369, lng: 120.9608, zone: "ncr_luzon", label: "Meycauayan, Bulacan", roadFactor: 1.04 },
  "san fernando": { lat: 15.0286, lng: 120.6898, zone: "ncr_luzon", label: "San Fernando, Pampanga", roadFactor: 1.05 },
  angeles: { lat: 15.145, lng: 120.5887, zone: "ncr_luzon", label: "Angeles City, Pampanga", roadFactor: 1.05 },
  tarlac: { lat: 15.4802, lng: 120.5979, zone: "ncr_luzon", label: "Tarlac City", roadFactor: 1.05 },
  cabanatuan: { lat: 15.4865, lng: 120.9665, zone: "ncr_luzon", label: "Cabanatuan City, Nueva Ecija", roadFactor: 1.05 },
  olongapo: { lat: 14.8386, lng: 120.2842, zone: "ncr_luzon", label: "Olongapo City", roadFactor: 1.05 },
  dagupan: { lat: 16.0433, lng: 120.3333, zone: "ncr_luzon", label: "Dagupan City, Pangasinan", roadFactor: 1.06 },
  baguio: { lat: 16.4023, lng: 120.596, zone: "ncr_luzon", label: "Baguio City, Benguet", roadFactor: 1.06 },
  vigan: { lat: 17.5747, lng: 120.3869, zone: "ncr_luzon", label: "Vigan City, Ilocos Sur", roadFactor: 1.06 },
  laoag: { lat: 18.1987, lng: 120.5936, zone: "ncr_luzon", label: "Laoag City, Ilocos Norte", roadFactor: 1.06 },
  tuguegarao: { lat: 17.6132, lng: 121.727, zone: "ncr_luzon", label: "Tuguegarao City, Cagayan", roadFactor: 1.06 },
  naga: { lat: 13.6218, lng: 123.1948, zone: "ncr_luzon", label: "Naga City, Camarines Sur", roadFactor: 1.05 },
  legazpi: { lat: 13.1391, lng: 123.7438, zone: "ncr_luzon", label: "Legazpi City, Albay", roadFactor: 1.05 },
  "puerto princesa": { lat: 9.7392, lng: 118.7353, zone: "ncr_luzon", label: "Puerto Princesa, Palawan", roadFactor: 1.05 }
};
var PH_PROVINCES = {
  "davao del sur": { lat: 6.77, lng: 125.35, zone: "davao_region", label: "Davao del Sur", roadFactor: 1.22 },
  "davao del norte": { lat: 7.4479, lng: 125.8078, zone: "davao_region", label: "Davao del Norte", roadFactor: 1.22 },
  "davao de oro": { lat: 7.6054, lng: 125.9669, zone: "davao_region", label: "Davao de Oro", roadFactor: 1.25 },
  "compostela valley": { lat: 7.6054, lng: 125.9669, zone: "davao_region", label: "Davao de Oro", roadFactor: 1.25 },
  "davao oriental": { lat: 6.9551, lng: 126.2166, zone: "davao_region", label: "Davao Oriental", roadFactor: 1.35 },
  "davao occidental": { lat: 6.4083, lng: 125.6164, zone: "davao_region", label: "Davao Occidental", roadFactor: 1.3 },
  "south cotabato": { lat: 6.38, lng: 124.95, zone: "mindanao", label: "South Cotabato", roadFactor: 1.28 },
  sarangani: { lat: 6.08, lng: 125.29, zone: "mindanao", label: "Sarangani", roadFactor: 1.28 },
  "sultan kudarat": { lat: 6.57, lng: 124.42, zone: "mindanao", label: "Sultan Kudarat", roadFactor: 1.28 },
  cotabato: { lat: 7.12, lng: 124.85, zone: "mindanao", label: "Cotabato Province", roadFactor: 1.28 },
  "north cotabato": { lat: 7.12, lng: 124.85, zone: "mindanao", label: "Cotabato Province", roadFactor: 1.28 },
  maguindanao: { lat: 7.15, lng: 124.28, zone: "mindanao", label: "Maguindanao", roadFactor: 1.3 },
  bukidnon: { lat: 8.05, lng: 125.09, zone: "mindanao", label: "Bukidnon", roadFactor: 1.35 },
  "misamis oriental": { lat: 8.5, lng: 124.75, zone: "mindanao", label: "Misamis Oriental", roadFactor: 1.35 },
  "misamis occidental": { lat: 8.33, lng: 123.72, zone: "mindanao", label: "Misamis Occidental", roadFactor: 1.35 },
  "lanao del norte": { lat: 8.15, lng: 124.1, zone: "mindanao", label: "Lanao del Norte", roadFactor: 1.35 },
  "lanao del sur": { lat: 7.9, lng: 124.3, zone: "mindanao", label: "Lanao del Sur", roadFactor: 1.35 },
  "agusan del norte": { lat: 8.95, lng: 125.54, zone: "mindanao", label: "Agusan del Norte", roadFactor: 1.28 },
  "agusan del sur": { lat: 8.55, lng: 125.88, zone: "mindanao", label: "Agusan del Sur", roadFactor: 1.28 },
  "surigao del norte": { lat: 9.75, lng: 125.5, zone: "mindanao", label: "Surigao del Norte", roadFactor: 1.3 },
  "surigao del sur": { lat: 8.75, lng: 126.15, zone: "mindanao", label: "Surigao del Sur", roadFactor: 1.32 },
  "dinagat islands": { lat: 10.13, lng: 125.6, zone: "mindanao", label: "Dinagat Islands", roadFactor: 1.3 },
  camiguin: { lat: 9.17, lng: 124.72, zone: "mindanao", label: "Camiguin", roadFactor: 1.25 },
  "zamboanga del sur": { lat: 7.82, lng: 123.38, zone: "mindanao", label: "Zamboanga del Sur", roadFactor: 1.35 },
  "zamboanga del norte": { lat: 8.35, lng: 123.15, zone: "mindanao", label: "Zamboanga del Norte", roadFactor: 1.35 },
  "zamboanga sibugay": { lat: 7.8, lng: 122.65, zone: "mindanao", label: "Zamboanga Sibugay", roadFactor: 1.35 },
  basilan: { lat: 6.6, lng: 122.05, zone: "mindanao", label: "Basilan", roadFactor: 1.3 },
  sulu: { lat: 6, lng: 121, zone: "mindanao", label: "Sulu", roadFactor: 1.2 },
  "tawi tawi": { lat: 5.15, lng: 120.1, zone: "mindanao", label: "Tawi-Tawi", roadFactor: 1.2 },
  cebu: { lat: 10.3157, lng: 123.8854, zone: "visayas", label: "Cebu", roadFactor: 1.05 },
  bohol: { lat: 9.85, lng: 124.14, zone: "visayas", label: "Bohol", roadFactor: 1.05 },
  "negros oriental": { lat: 9.55, lng: 123.1, zone: "visayas", label: "Negros Oriental", roadFactor: 1.05 },
  "negros occidental": { lat: 10.45, lng: 122.95, zone: "visayas", label: "Negros Occidental", roadFactor: 1.05 },
  iloilo: { lat: 10.7202, lng: 122.5621, zone: "visayas", label: "Iloilo", roadFactor: 1.05 },
  capiz: { lat: 11.45, lng: 122.68, zone: "visayas", label: "Capiz", roadFactor: 1.05 },
  aklan: { lat: 11.65, lng: 122.35, zone: "visayas", label: "Aklan", roadFactor: 1.05 },
  antique: { lat: 11, lng: 122.1, zone: "visayas", label: "Antique", roadFactor: 1.05 },
  guimaras: { lat: 10.57, lng: 122.6, zone: "visayas", label: "Guimaras", roadFactor: 1.05 },
  siquijor: { lat: 9.21, lng: 123.51, zone: "visayas", label: "Siquijor", roadFactor: 1.05 },
  leyte: { lat: 11.1, lng: 124.85, zone: "visayas", label: "Leyte", roadFactor: 1.05 },
  "southern leyte": { lat: 10.35, lng: 125.05, zone: "visayas", label: "Southern Leyte", roadFactor: 1.05 },
  samar: { lat: 11.8, lng: 125, zone: "visayas", label: "Samar", roadFactor: 1.05 },
  "eastern samar": { lat: 11.65, lng: 125.45, zone: "visayas", label: "Eastern Samar", roadFactor: 1.05 },
  "northern samar": { lat: 12.45, lng: 124.65, zone: "visayas", label: "Northern Samar", roadFactor: 1.05 },
  biliran: { lat: 11.58, lng: 124.48, zone: "visayas", label: "Biliran", roadFactor: 1.05 },
  "metro manila": { lat: 14.5995, lng: 120.9842, zone: "ncr_luzon", label: "Metro Manila (NCR)", roadFactor: 1.02 },
  ncr: { lat: 14.5995, lng: 120.9842, zone: "ncr_luzon", label: "Metro Manila (NCR)", roadFactor: 1.02 },
  rizal: { lat: 14.6, lng: 121.22, zone: "ncr_luzon", label: "Rizal", roadFactor: 1.04 },
  cavite: { lat: 14.3, lng: 120.9, zone: "ncr_luzon", label: "Cavite", roadFactor: 1.04 },
  laguna: { lat: 14.22, lng: 121.3, zone: "ncr_luzon", label: "Laguna", roadFactor: 1.04 },
  batangas: { lat: 13.85, lng: 121.1, zone: "ncr_luzon", label: "Batangas", roadFactor: 1.05 },
  quezon: { lat: 14, lng: 121.9, zone: "ncr_luzon", label: "Quezon", roadFactor: 1.05 },
  bulacan: { lat: 14.9, lng: 120.95, zone: "ncr_luzon", label: "Bulacan", roadFactor: 1.04 },
  pampanga: { lat: 15.08, lng: 120.66, zone: "ncr_luzon", label: "Pampanga", roadFactor: 1.05 },
  bataan: { lat: 14.68, lng: 120.45, zone: "ncr_luzon", label: "Bataan", roadFactor: 1.05 },
  zambales: { lat: 15.25, lng: 120.1, zone: "ncr_luzon", label: "Zambales", roadFactor: 1.05 },
  tarlac: { lat: 15.5, lng: 120.55, zone: "ncr_luzon", label: "Tarlac", roadFactor: 1.05 },
  "nueva ecija": { lat: 15.58, lng: 121.05, zone: "ncr_luzon", label: "Nueva Ecija", roadFactor: 1.05 },
  aurora: { lat: 15.75, lng: 121.55, zone: "ncr_luzon", label: "Aurora", roadFactor: 1.05 },
  pangasinan: { lat: 15.95, lng: 120.33, zone: "ncr_luzon", label: "Pangasinan", roadFactor: 1.06 },
  "la union": { lat: 16.6, lng: 120.33, zone: "ncr_luzon", label: "La Union", roadFactor: 1.06 },
  benguet: { lat: 16.45, lng: 120.62, zone: "ncr_luzon", label: "Benguet", roadFactor: 1.06 },
  "ilocos sur": { lat: 17.35, lng: 120.48, zone: "ncr_luzon", label: "Ilocos Sur", roadFactor: 1.06 },
  "ilocos norte": { lat: 18.18, lng: 120.68, zone: "ncr_luzon", label: "Ilocos Norte", roadFactor: 1.06 },
  cagayan: { lat: 17.9, lng: 121.75, zone: "ncr_luzon", label: "Cagayan", roadFactor: 1.06 },
  isabela: { lat: 16.95, lng: 121.85, zone: "ncr_luzon", label: "Isabela", roadFactor: 1.06 },
  "nueva vizcaya": { lat: 16.48, lng: 121.15, zone: "ncr_luzon", label: "Nueva Vizcaya", roadFactor: 1.06 },
  quirino: { lat: 16.3, lng: 121.55, zone: "ncr_luzon", label: "Quirino", roadFactor: 1.06 },
  abra: { lat: 17.58, lng: 120.65, zone: "ncr_luzon", label: "Abra", roadFactor: 1.06 },
  ifugao: { lat: 16.82, lng: 121.18, zone: "ncr_luzon", label: "Ifugao", roadFactor: 1.06 },
  kalinga: { lat: 17.45, lng: 121.35, zone: "ncr_luzon", label: "Kalinga", roadFactor: 1.06 },
  "mountain province": { lat: 17.08, lng: 121.05, zone: "ncr_luzon", label: "Mountain Province", roadFactor: 1.06 },
  apayao: { lat: 18.1, lng: 121.15, zone: "ncr_luzon", label: "Apayao", roadFactor: 1.06 },
  "camarines norte": { lat: 14.12, lng: 122.75, zone: "ncr_luzon", label: "Camarines Norte", roadFactor: 1.05 },
  "camarines sur": { lat: 13.62, lng: 123.2, zone: "ncr_luzon", label: "Camarines Sur", roadFactor: 1.05 },
  albay: { lat: 13.18, lng: 123.68, zone: "ncr_luzon", label: "Albay", roadFactor: 1.05 },
  sorsogon: { lat: 12.97, lng: 124, zone: "ncr_luzon", label: "Sorsogon", roadFactor: 1.05 },
  catanduanes: { lat: 13.7, lng: 124.22, zone: "ncr_luzon", label: "Catanduanes", roadFactor: 1.05 },
  masbate: { lat: 12.35, lng: 123.62, zone: "ncr_luzon", label: "Masbate", roadFactor: 1.05 },
  palawan: { lat: 9.75, lng: 118.75, zone: "ncr_luzon", label: "Palawan", roadFactor: 1.05 },
  "oriental mindoro": { lat: 13.1, lng: 121.25, zone: "ncr_luzon", label: "Oriental Mindoro", roadFactor: 1.05 },
  "occidental mindoro": { lat: 13, lng: 120.85, zone: "ncr_luzon", label: "Occidental Mindoro", roadFactor: 1.05 },
  marinduque: { lat: 13.4, lng: 121.95, zone: "ncr_luzon", label: "Marinduque", roadFactor: 1.05 },
  romblon: { lat: 12.55, lng: 122.27, zone: "ncr_luzon", label: "Romblon", roadFactor: 1.05 },
  batanes: { lat: 20.45, lng: 121.97, zone: "ncr_luzon", label: "Batanes", roadFactor: 1.05 }
};
function normalizeLoc(value) {
  return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[.,-]+/g, " ").replace(/\b(city of|city|municipality of|municipality|province of|brgy|barangay)\b/g, " ").replace(/\s+/g, " ").trim();
}
function haversineKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => deg * Math.PI / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}
function roundToNearestFivePesos(pesos) {
  return Math.max(0, Math.round(pesos / 5) * 5);
}
function resolveFromPostalCode(postalRaw) {
  const digits = postalRaw.replace(/\D/g, "");
  if (digits.length < 4) return null;
  const zip = Number(digits.slice(0, 4));
  if (!Number.isFinite(zip)) return null;
  if (zip >= 8e3 && zip <= 8001) {
    return { lat: 7.0712293, lng: 125.6187042, zone: "davao_city", label: "Davao City (ZIP 8000)", roadFactor: 1.15 };
  }
  if (zip >= 8002 && zip <= 8099) {
    return { lat: 6.75, lng: 125.35, zone: "davao_region", label: "Davao del Sur / Occidental", roadFactor: 1.25 };
  }
  if (zip >= 8100 && zip <= 8299) {
    return { lat: 7.38, lng: 125.85, zone: "davao_region", label: "Davao del Norte / Oriental / de Oro", roadFactor: 1.28 };
  }
  if (zip >= 8300 && zip <= 8999) {
    return { lat: 8.85, lng: 125.65, zone: "mindanao", label: "Caraga / Eastern Mindanao", roadFactor: 1.3 };
  }
  if (zip >= 9500 && zip <= 9599) {
    return { lat: 6.18, lng: 125.05, zone: "mindanao", label: "South Cotabato / Sarangani", roadFactor: 1.26 };
  }
  if (zip >= 9e3 && zip <= 9899) {
    return { lat: 8.15, lng: 124.65, zone: "mindanao", label: "Northern / Central Mindanao", roadFactor: 1.32 };
  }
  if (zip >= 7e3 && zip <= 7399) {
    return { lat: 7.45, lng: 122.8, zone: "mindanao", label: "Zamboanga Peninsula", roadFactor: 1.35 };
  }
  if (zip >= 5300 && zip <= 5399) {
    return { lat: 9.74, lng: 118.74, zone: "ncr_luzon", label: "Palawan (MIMAROPA)", roadFactor: 1.05 };
  }
  if (zip >= 5e3 && zip <= 6999) {
    return { lat: 10.45, lng: 123.6, zone: "visayas", label: "Visayas", roadFactor: 1.05 };
  }
  if (zip >= 400 && zip <= 1999) {
    return { lat: 14.5995, lng: 120.9842, zone: "ncr_luzon", label: "Metro Manila (NCR)", roadFactor: 1.02 };
  }
  if (zip >= 2e3 && zip <= 4999) {
    return { lat: 14.9, lng: 120.85, zone: "ncr_luzon", label: "Luzon", roadFactor: 1.05 };
  }
  return null;
}
function resolveGeoPoint(addressInput) {
  const streetNorm = normalizeLoc(addressInput.shippingAddress || "");
  const cityRaw = (addressInput.city || "").trim();
  const cityNorm = normalizeLoc(cityRaw);
  const provRaw = (addressInput.province || "").trim();
  const provNorm = normalizeLoc(provRaw);
  const postal = (addressInput.postalCode || "").trim();
  const combinedNorm = `${streetNorm} ${cityNorm}`.trim();
  for (const lm of DAVAO_LANDMARKS) {
    if (lm.keywords.some((kw) => combinedNorm.includes(kw))) {
      return {
        point: {
          lat: lm.lat,
          lng: lm.lng,
          zone: lm.lat > 7.25 || lm.lat < 6.85 ? "davao_region" : "davao_city",
          label: lm.label,
          roadFactor: 1.18
        },
        isEstimated: false
      };
    }
  }
  if (cityNorm === "davao" || cityNorm.includes("davao") || postal.startsWith("8000")) {
    for (const [key, pt] of Object.entries(DAVAO_DISTRICTS)) {
      if (streetNorm.includes(key) || cityNorm.includes(key)) {
        return { point: pt, isEstimated: false };
      }
    }
    return {
      point: { lat: 7.0712293, lng: 125.6187042, zone: "davao_city", label: "Davao City", roadFactor: 1.15 },
      isEstimated: false
    };
  }
  for (const [key, pt] of Object.entries(DAVAO_DISTRICTS)) {
    if (cityNorm === key || provNorm.includes("davao del sur") && streetNorm.includes(key)) {
      return { point: pt, isEstimated: false };
    }
  }
  let cityMatch = null;
  if (cityNorm) {
    if (PH_CITIES[cityNorm]) {
      cityMatch = PH_CITIES[cityNorm];
    } else if (PH_CITIES[cityRaw.toLowerCase().trim()]) {
      cityMatch = PH_CITIES[cityRaw.toLowerCase().trim()];
    } else {
      for (const [key, pt] of Object.entries(PH_CITIES)) {
        if (cityNorm.includes(key) || key.includes(cityNorm)) {
          cityMatch = pt;
          break;
        }
      }
    }
  }
  let provMatch = null;
  if (provNorm) {
    if (PH_PROVINCES[provNorm]) {
      provMatch = PH_PROVINCES[provNorm];
    } else if (PH_PROVINCES[provRaw.toLowerCase().trim()]) {
      provMatch = PH_PROVINCES[provRaw.toLowerCase().trim()];
    } else {
      for (const [key, pt] of Object.entries(PH_PROVINCES)) {
        if (provNorm.includes(key) || key.includes(provNorm)) {
          provMatch = pt;
          break;
        }
      }
    }
  }
  if (cityMatch && (!provMatch || cityMatch.zone === provMatch.zone)) {
    return { point: cityMatch, isEstimated: false };
  }
  if (provMatch) {
    return { point: provMatch, isEstimated: false };
  }
  if (cityMatch) {
    return { point: cityMatch, isEstimated: false };
  }
  const zipPoint = resolveFromPostalCode(postal);
  if (zipPoint) {
    return { point: zipPoint, isEstimated: false };
  }
  return { point: null, isEstimated: true };
}
function detectAddressLandmark(params) {
  const streetNorm = normalizeLoc(params.shippingAddress || "");
  const cityNorm = normalizeLoc(params.city || "");
  const combinedNorm = `${streetNorm} ${cityNorm}`.trim();
  for (const lm of DAVAO_LANDMARKS) {
    if (lm.keywords.some((kw) => combinedNorm.includes(kw))) {
      return `Near ${lm.label}`;
    }
  }
  const rawAddress = (params.shippingAddress || "").trim();
  const subdMatch = rawAddress.match(/\b([A-Za-z0-9'.-]+\s+(?:Subdivision|Subd\.?|Village|Homes|Heights|Executive|Residences|Compound|Phase\s+\d+))\b/i);
  if (subdMatch?.[1]) {
    return `Near ${subdMatch[1].trim()}`;
  }
  const brgyMatch = rawAddress.match(/\b(?:Brgy\.?|Barangay)\s+([A-Za-z0-9'.-]+(?:\s+[A-Za-z0-9'.-]+){0,2})/i);
  if (brgyMatch?.[1]) {
    const cleanBrgy = brgyMatch[1].replace(/[,.]+$/, "").trim();
    return `Brgy. ${cleanBrgy}${params.city ? `, ${params.city.trim()}` : ""}`;
  }
  for (const [, pt] of Object.entries(DAVAO_DISTRICTS)) {
    const keyPart = pt.label.split(",")[0].toLowerCase();
    if (combinedNorm.includes(keyPart)) {
      return `Near ${pt.label}`;
    }
  }
  const hasValidCoords = typeof params.lat === "number" && typeof params.lng === "number" && Number.isFinite(params.lat) && Number.isFinite(params.lng);
  if (hasValidCoords) {
    let closestLm = null;
    let closestKm = Number.POSITIVE_INFINITY;
    for (const lm of DAVAO_LANDMARKS) {
      const d = haversineKm(params.lat, params.lng, lm.lat, lm.lng);
      if (d < closestKm) {
        closestKm = d;
        closestLm = lm;
      }
    }
    if (closestLm && closestKm <= 3) {
      return closestKm <= 0.45 ? `At ${closestLm.label}` : `Near ${closestLm.label} (~${closestKm.toFixed(1)} km)`;
    }
    let closestDist = null;
    let distKm = Number.POSITIVE_INFINITY;
    for (const pt of Object.values(DAVAO_DISTRICTS)) {
      const d = haversineKm(params.lat, params.lng, pt.lat, pt.lng);
      if (d < distKm) {
        distKm = d;
        closestDist = pt;
      }
    }
    if (closestDist && distKm <= 6) {
      return `Near ${closestDist.label}`;
    }
  }
  const { point } = resolveGeoPoint({
    shippingAddress: params.shippingAddress,
    city: params.city,
    province: params.province,
    postalCode: params.postalCode
  });
  if (point) {
    return `Near ${point.label}`;
  }
  const cityLabel = [params.city?.trim(), params.province?.trim()].filter(Boolean).join(", ");
  return cityLabel ? `Near ${cityLabel}` : "";
}
function resolveFallbackLocationPoint(addressInput) {
  const { point, isEstimated } = resolveGeoPoint(addressInput);
  const landmark = detectAddressLandmark({
    ...addressInput,
    lat: point?.lat ?? null,
    lng: point?.lng ?? null
  });
  if (point) {
    return { lat: point.lat, lng: point.lng, label: point.label, isEstimated, landmark };
  }
  return {
    lat: STORE_ORIGIN.lat,
    lng: STORE_ORIGIN.lng,
    label: [addressInput.city, addressInput.province].filter(Boolean).join(", ") || STORE_ORIGIN.city,
    isEstimated: true,
    landmark
  };
}
function inferZoneFromCoords(lat, lng) {
  const dist = haversineKm(STORE_ORIGIN.lat, STORE_ORIGIN.lng, lat, lng);
  if (dist <= 28) return "davao_city";
  if (dist <= 135 && lat <= 8.1 && lng >= 125) return "davao_region";
  if (lat < 9.95 && lng >= 121.5) return "mindanao";
  if (lat >= 9 && lat < 12.6 && lng >= 121.8 && lng <= 126) return "visayas";
  return "ncr_luzon";
}
var PH_DEFAULT_POSTAL_BY_CITY = {
  "davao city": "8000",
  davao: "8000",
  panabo: "8105",
  tagum: "8100",
  samal: "8119",
  digos: "8002",
  mati: "8200",
  "general santos": "9500",
  koronadal: "9506",
  kidapawan: "9400",
  "cotabato city": "9600",
  "cagayan de oro": "9000",
  iligan: "9200",
  butuan: "8600",
  surigao: "8400",
  zamboanga: "7000",
  "cebu city": "6000",
  cebu: "6000",
  mandaue: "6014",
  "lapu lapu": "6015",
  iloilo: "5000",
  bacolod: "6100",
  tacloban: "6500",
  manila: "1000",
  "quezon city": "1100",
  makati: "1200",
  taguig: "1630",
  pasig: "1600",
  baguio: "2600"
};
var PH_DEFAULT_PROVINCE_BY_CITY = {
  "davao city": "Davao del Sur",
  davao: "Davao del Sur",
  panabo: "Davao del Norte",
  tagum: "Davao del Norte",
  samal: "Davao del Norte",
  digos: "Davao del Sur",
  mati: "Davao Oriental",
  "general santos": "South Cotabato",
  koronadal: "South Cotabato",
  kidapawan: "Cotabato",
  "cotabato city": "Maguindanao del Norte",
  "cagayan de oro": "Misamis Oriental",
  iligan: "Lanao del Norte",
  butuan: "Agusan del Norte",
  surigao: "Surigao del Norte",
  zamboanga: "Zamboanga del Sur",
  "cebu city": "Cebu",
  cebu: "Cebu",
  mandaue: "Cebu",
  iloilo: "Iloilo",
  bacolod: "Negros Occidental",
  tacloban: "Leyte",
  manila: "Metro Manila",
  "quezon city": "Metro Manila",
  makati: "Metro Manila",
  taguig: "Metro Manila",
  pasig: "Metro Manila",
  baguio: "Benguet"
};
function inferPhilippinePostalCode(city, province) {
  const cityNorm = normalizeLoc(city);
  const provNorm = normalizeLoc(province);
  if (cityNorm && PH_DEFAULT_POSTAL_BY_CITY[cityNorm]) {
    return PH_DEFAULT_POSTAL_BY_CITY[cityNorm];
  }
  for (const [k, code] of Object.entries(PH_DEFAULT_POSTAL_BY_CITY)) {
    if (cityNorm.includes(k)) return code;
  }
  if (provNorm.includes("davao del sur")) return "8000";
  if (provNorm.includes("davao del norte")) return "8100";
  if (provNorm.includes("davao de oro") || provNorm.includes("compostela")) return "8800";
  if (provNorm.includes("davao oriental")) return "8200";
  if (provNorm.includes("davao occidental")) return "8012";
  if (provNorm.includes("metro manila") || provNorm === "ncr") return "1000";
  if (provNorm.includes("cebu")) return "6000";
  return "8000";
}
function inferApproximateAddressFromCoords(lat, lng) {
  const distToHub = haversineKm(STORE_ORIGIN.lat, STORE_ORIGIN.lng, lat, lng);
  if (distToHub <= 35) {
    let bestDistrict = DAVAO_DISTRICTS.poblacion;
    let bestKm = Number.POSITIVE_INFINITY;
    for (const pt of Object.values(DAVAO_DISTRICTS)) {
      const d = haversineKm(lat, lng, pt.lat, pt.lng);
      if (d < bestKm) {
        bestKm = d;
        bestDistrict = pt;
      }
    }
    const districtName = bestDistrict.label.replace(/,\s*Davao City$/i, "").trim();
    const streetAddress2 = `Brgy. ${districtName} Area (GPS ${lat.toFixed(5)}, ${lng.toFixed(5)})`;
    return {
      formattedAddress: `${districtName}, Davao City, Davao del Sur 8000`,
      streetAddress: streetAddress2,
      city: "Davao City",
      province: "Davao del Sur",
      postalCode: "8000"
    };
  }
  let bestCityKey = "davao city";
  let bestCityPoint = PH_CITIES["davao city"];
  let bestDist = Number.POSITIVE_INFINITY;
  for (const [key, pt] of Object.entries(PH_CITIES)) {
    const d = haversineKm(lat, lng, pt.lat, pt.lng);
    if (d < bestDist) {
      bestDist = d;
      bestCityKey = key;
      bestCityPoint = pt;
    }
  }
  const labelParts = bestCityPoint.label.split(",").map((s) => s.trim()).filter(Boolean);
  const city = labelParts[0] || "Davao City";
  const province = labelParts[1] || PH_DEFAULT_PROVINCE_BY_CITY[bestCityKey] || (bestCityPoint.zone === "ncr_luzon" ? "Metro Manila" : "Davao del Sur");
  const postalCode = inferPhilippinePostalCode(city, province);
  const streetAddress = `Near ${city} (GPS ${lat.toFixed(5)}, ${lng.toFixed(5)})`;
  return {
    formattedAddress: `${city}, ${province} ${postalCode}`,
    streetAddress,
    city,
    province,
    postalCode
  };
}
function calculateShippingQuote(params) {
  const rawMode = params.config?.mode;
  const mode = rawMode === "flat" ? "flat" : rawMode === "distance" ? "distance" : "free";
  const baseFeeCentavos = Math.max(0, Number(params.config?.baseFeeCentavos ?? 0));
  const flatFeeCentavos = Math.max(0, Number(params.config?.flatFeeCentavos ?? 0));
  const freeThresholdCentavos = Math.max(0, Number(params.config?.freeThresholdCentavos ?? 0));
  if (params.fulfillmentMethod === "pickup") {
    return {
      zoneId: "pickup",
      zoneLabel: "Store Pick Up",
      courierName: "DAVAO TECH BARGAIN Counter",
      etaText: "Ready within 1\u20132 hrs after confirmation",
      distanceKm: 0,
      matchedLocationLabel: "Davao City Store Counter",
      isEstimated: false,
      freeShippingApplied: true,
      originalFeeCentavos: 0,
      shippingFeeCentavos: 0
    };
  }
  if (mode === "free") {
    return {
      zoneId: "davao_city",
      zoneLabel: "No Shipping Fee",
      courierName: "Direct Store Delivery / Courier",
      etaText: "Standard Delivery",
      distanceKm: 0,
      matchedLocationLabel: [params.city, params.province].filter(Boolean).join(", ") || "Philippines",
      isEstimated: false,
      freeShippingApplied: true,
      originalFeeCentavos: 0,
      shippingFeeCentavos: 0
    };
  }
  const qualifiesFree = freeThresholdCentavos > 0 && params.subtotalCentavos >= freeThresholdCentavos;
  if (mode === "flat") {
    return {
      zoneId: "davao_region",
      zoneLabel: "Standard Flat Rate Delivery",
      courierName: "Standard Partner Courier",
      etaText: "2\u20135 Days Nationwide",
      distanceKm: 0,
      matchedLocationLabel: [params.city, params.province].filter(Boolean).join(", ") || "Philippines",
      isEstimated: !params.city && !params.province,
      freeShippingApplied: qualifiesFree,
      originalFeeCentavos: flatFeeCentavos,
      shippingFeeCentavos: qualifiesFree ? 0 : flatFeeCentavos
    };
  }
  const hasValidCoords = typeof params.customerLat === "number" && typeof params.customerLng === "number" && Number.isFinite(params.customerLat) && Number.isFinite(params.customerLng) && Math.abs(params.customerLat) <= 90 && Math.abs(params.customerLng) <= 180;
  const resolved = resolveGeoPoint({
    shippingAddress: params.shippingAddress,
    city: params.city,
    province: params.province,
    postalCode: params.postalCode
  });
  const point = hasValidCoords ? {
    lat: params.customerLat,
    lng: params.customerLng,
    zone: resolved.point?.zone ?? inferZoneFromCoords(params.customerLat, params.customerLng),
    label: [params.city, params.province].filter(Boolean).join(", ") || resolved.point?.label || "Pinned GPS Location",
    roadFactor: resolved.point?.roadFactor ?? 1.18
  } : resolved.point;
  const isEstimated = hasValidCoords ? false : resolved.isEstimated;
  if (!point) {
    const startingPesos = roundToNearestFivePesos(baseFeeCentavos / 100 + 10);
    const startingCentavos = startingPesos * 100;
    return {
      zoneId: "davao_city",
      zoneLabel: "Distance-Based Auto Rate",
      courierName: "Auto-assigned by location",
      etaText: "1\u20138 Days depending on distance",
      distanceKm: 8,
      matchedLocationLabel: "Enter City & Province to compute",
      isEstimated: true,
      freeShippingApplied: qualifiesFree,
      originalFeeCentavos: startingCentavos,
      shippingFeeCentavos: qualifiesFree ? 0 : startingCentavos
    };
  }
  const rawKm = haversineKm(STORE_ORIGIN.lat, STORE_ORIGIN.lng, point.lat, point.lng);
  const adjustedKm = Math.max(
    point.zone === "davao_city" ? hasValidCoords ? 1 : 5 : 25,
    Math.round(rawKm * (point.roadFactor ?? 1.15))
  );
  const basePesos = baseFeeCentavos / 100;
  let computedPesos = basePesos;
  let zoneLabel = "Davao City Metro";
  let courierName = "Davao Express Rider";
  let etaText = "Same Day \u2013 1 Day";
  switch (point.zone) {
    case "davao_city": {
      computedPesos = basePesos + roundToNearestFivePesos(Math.min(35, adjustedKm * 1.25));
      zoneLabel = "Within Davao City";
      courierName = "Davao Express Rider / J&T Local";
      etaText = adjustedKm <= 15 ? "Same Day \u2013 1 Day" : "1\u20132 Days";
      break;
    }
    case "davao_region": {
      computedPesos = basePesos + 25 + roundToNearestFivePesos(adjustedKm * 0.45);
      zoneLabel = "Davao Region (Nearby Province)";
      courierName = "J&T Express / Davao Courier";
      etaText = "1\u20133 Days";
      break;
    }
    case "mindanao": {
      computedPesos = basePesos + 55 + roundToNearestFivePesos(adjustedKm * 0.16);
      zoneLabel = "Mindanao Regional";
      courierName = "J&T Express / Flash Express";
      etaText = "2\u20134 Days";
      break;
    }
    case "visayas": {
      computedPesos = basePesos + 115 + roundToNearestFivePesos(adjustedKm * 0.06);
      zoneLabel = "Visayas Inter-Island (Air/Sea)";
      courierName = "J&T / LBC Inter-Island";
      etaText = "4\u20136 Days";
      break;
    }
    case "ncr_luzon": {
      computedPesos = basePesos + 150 + roundToNearestFivePesos(adjustedKm * 0.05);
      zoneLabel = "Metro Manila & Luzon (Air Cargo)";
      courierName = "LBC Express / J&T Air Cargo";
      etaText = "5\u20138 Days";
      break;
    }
  }
  const originalFeeCentavos = Math.max(0, Math.round(computedPesos) * 100);
  return {
    zoneId: point.zone,
    zoneLabel,
    courierName,
    etaText,
    distanceKm: adjustedKm,
    matchedLocationLabel: point.label,
    isEstimated,
    freeShippingApplied: qualifiesFree,
    originalFeeCentavos,
    shippingFeeCentavos: qualifiesFree ? 0 : originalFeeCentavos
  };
}

// src/server/realtime.ts
var clients = /* @__PURE__ */ new Set();
function registerSseClient(req, res) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  if (IS_VERCEL) {
    res.write("retry: 60000\n");
    res.write(`event: connected
data: ${JSON.stringify({ ts: Date.now(), live: false })}

`);
    res.end();
    return;
  }
  res.write("retry: 3000\n");
  res.write(`event: connected
data: ${JSON.stringify({ ts: Date.now() })}

`);
  clients.add(res);
  const heartbeat = setInterval(() => {
    try {
      res.write(`: ping ${Date.now()}

`);
    } catch {
      clearInterval(heartbeat);
      clients.delete(res);
    }
  }, 25e3);
  req.on("close", () => {
    clearInterval(heartbeat);
    clients.delete(res);
  });
}
function emitLiveSync(topics, meta = {}) {
  if (clients.size === 0 || topics.length === 0) return;
  const payload = {
    topics,
    ts: Date.now(),
    ...meta
  };
  const frame = `event: sync
data: ${JSON.stringify(payload)}

`;
  for (const res of clients) {
    try {
      res.write(frame);
    } catch {
      clients.delete(res);
    }
  }
}

// src/server/routes-store.ts
function parseOptionalCoord(rawLat, rawLng) {
  if (rawLat === void 0 || rawLat === null || rawLat === "" || rawLng === void 0 || rawLng === null || rawLng === "") {
    return null;
  }
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}
function getMapsRestApiKey() {
  return process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() || process.env.GOOGLE_MAPS_API_KEY?.trim() || "";
}
function isPlusCodeText(val) {
  return /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,}/i.test(val.trim());
}
function normalizePhProvince(city, rawProvince) {
  const c = city.toLowerCase();
  const p = rawProvince.trim();
  if (c.includes("davao city") && (!p || p.toLowerCase() === "davao region" || p.toLowerCase() === "region xi")) {
    return "Davao del Sur";
  }
  if (p.toLowerCase() === "national capital region" || p.toLowerCase() === "ncr") {
    return "Metro Manila";
  }
  return p;
}
function parseGeocodeResult(result, addressDescriptor) {
  return parseGoogleGeocodeResults([result], addressDescriptor);
}
function formatGoogleDescriptorLandmark(addressDescriptor, fallbackPoi, fallbackSublocality) {
  const firstLandmark = addressDescriptor?.landmarks?.[0]?.display_name?.text?.trim();
  if (firstLandmark) {
    return `Near ${firstLandmark}`;
  }
  if (fallbackPoi) {
    return `Near ${fallbackPoi}`;
  }
  const firstArea = addressDescriptor?.areas?.[0]?.display_name?.text?.trim();
  if (firstArea) {
    return `Near ${firstArea}`;
  }
  if (fallbackSublocality) {
    return `Near ${fallbackSublocality}`;
  }
  return "";
}
function parseGoogleGeocodeResults(results, addressDescriptor) {
  const allComps = results.flatMap((r) => r.address_components || []);
  const pick = (...types) => {
    for (const r of results) {
      const found = (r.address_components || []).find(
        (c) => types.some((t) => c.types.includes(t)) && !c.types.includes("plus_code")
      );
      if (found?.long_name && !isPlusCodeText(found.long_name)) return found.long_name;
    }
    const fallback = allComps.find(
      (c) => types.some((t) => c.types.includes(t)) && !c.types.includes("plus_code")
    );
    return fallback?.long_name && !isPlusCodeText(fallback.long_name) ? fallback.long_name : "";
  };
  const streetNumber = pick("street_number");
  const route = pick("route");
  const premise = pick("premise", "subpremise", "establishment", "point_of_interest");
  const poiOnly = pick("point_of_interest", "establishment", "premise");
  const sublocality = pick(
    "sublocality_level_2",
    "sublocality_level_1",
    "sublocality",
    "neighborhood"
  );
  const city = pick("locality") || pick("administrative_area_level_3") || pick("administrative_area_level_2");
  const rawProvince = pick("administrative_area_level_2") || pick("administrative_area_level_1");
  const postalCode = pick("postal_code");
  const streetLine = [streetNumber, route].filter(Boolean).join(" ");
  const streetParts = Array.from(
    new Set([streetLine || premise, sublocality].filter(Boolean))
  );
  const nonPlusFormatted = results.find((r) => r.formatted_address && !isPlusCodeText(r.formatted_address))?.formatted_address || results[0]?.formatted_address || "";
  const cleanedFormatted = nonPlusFormatted.replace(/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,}\s*,?\s*/i, "").trim();
  const streetAddress = streetParts.join(", ") || cleanedFormatted.split(",").slice(0, 2).join(",").trim();
  const resolvedCity = city || (cleanedFormatted.includes("Davao") ? "Davao City" : "");
  const resolvedProvince = normalizePhProvince(
    resolvedCity,
    rawProvince || (cleanedFormatted.includes("Davao") ? "Davao del Sur" : "")
  );
  const lat = Number(results[0]?.geometry?.location?.lat);
  const lng = Number(results[0]?.geometry?.location?.lng);
  const descriptorLandmark = formatGoogleDescriptorLandmark(
    addressDescriptor,
    poiOnly,
    sublocality
  );
  const landmark = descriptorLandmark || detectAddressLandmark({
    shippingAddress: streetAddress || cleanedFormatted,
    city: resolvedCity,
    province: resolvedProvince,
    postalCode,
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null
  });
  return {
    formattedAddress: cleanedFormatted || nonPlusFormatted,
    streetAddress,
    city: resolvedCity,
    province: resolvedProvince,
    postalCode: postalCode || (resolvedCity ? inferPhilippinePostalCode(resolvedCity, resolvedProvince) : ""),
    lat,
    lng,
    landmark
  };
}
async function reverseGeocodeViaNominatim(lat, lng) {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&addressdetails=1&zoom=18&accept-language=en`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "DavaoTechBargainStore/1.0 (https://circuit-enthusiast.local)",
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(6e3)
  });
  if (!resp.ok) return null;
  const data = await resp.json();
  const addr = data.address || {};
  const houseNumber = addr.house_number || "";
  const road = addr.road || addr.pedestrian || addr.footway || addr.residential || "";
  const area = addr.neighbourhood || addr.quarter || addr.suburb || addr.village || addr.hamlet || addr.city_district || "";
  const poi = addr.amenity || addr.shop || addr.mall || addr.building || (data.name && data.name !== road ? data.name : "") || "";
  const line = [houseNumber, road].filter(Boolean).join(" ");
  const streetParts = Array.from(new Set([line || poi, area].filter(Boolean)));
  const city = addr.city || addr.town || addr.municipality || addr.county || (addr.state_district?.includes("Davao") ? "Davao City" : "") || "";
  const rawProvince = addr.province || (city.toLowerCase().includes("davao") ? "Davao del Sur" : "") || addr.state || addr.region || "";
  const province = normalizePhProvince(city, rawProvince);
  const postalCode = addr.postcode || "";
  const streetAddress = streetParts.join(", ") || (data.display_name ? data.display_name.split(",").slice(0, 2).join(",").trim() : "");
  const landmark = (poi ? `Near ${poi}` : "") || (area ? `Near ${area}${city ? `, ${city}` : ""}` : "") || detectAddressLandmark({
    shippingAddress: streetAddress,
    city,
    province,
    postalCode,
    lat,
    lng
  });
  return {
    formattedAddress: data.display_name || [streetAddress, city, province].filter(Boolean).join(", "),
    streetAddress,
    city,
    province,
    postalCode,
    landmark
  };
}
var storeRouter = Router2();
function optionalAuth(req) {
  const token = extractBearerToken(req);
  if (!token) return null;
  const payload = verifyAuthToken(token);
  if (!payload) return null;
  return resolveUserById(payload.uid);
}
function hydrateProducts(rows) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const placeholders = ids.map(() => "?").join(",");
  const images = db.prepare(`SELECT id, product_id, image_url, alt_text, is_primary FROM product_images WHERE product_id IN (${placeholders}) ORDER BY is_primary DESC, sort_order ASC`).all(...ids);
  const variants = db.prepare(`SELECT id, product_id, variant_name, sku_suffix, price_delta_centavos FROM product_variants WHERE product_id IN (${placeholders})`).all(...ids);
  const catLinks = db.prepare(
    `SELECT pc.product_id, c.id, c.name, c.slug, c.parent_group
       FROM product_categories pc
       JOIN categories c ON c.id = pc.category_id
       WHERE pc.product_id IN (${placeholders})
       ORDER BY c.display_order ASC, c.id ASC`
  ).all(...ids);
  return rows.map((r) => {
    let specs = {};
    let compatibility = {};
    try {
      specs = JSON.parse(String(r.specs_json || "{}"));
    } catch {
      specs = {};
    }
    try {
      compatibility = JSON.parse(String(r.compatibility_json || "{}"));
    } catch {
      compatibility = {};
    }
    const pid = Number(r.id);
    const prodCats = catLinks.filter((cl) => cl.product_id === pid).map(({ id, name, slug, parent_group }) => ({ id, name, slug, parent_group }));
    const categoryIds = prodCats.length > 0 ? prodCats.map((c) => c.id) : [Number(r.category_id)];
    const categoryName = prodCats.length > 0 ? prodCats.map((c) => c.name).join(", ") : String(r.category_name);
    return {
      id: pid,
      sku: String(r.sku),
      name: String(r.name),
      slug: String(r.slug),
      brand_id: Number(r.brand_id),
      brand_name: String(r.brand_name),
      category_id: Number(r.category_id),
      category_ids: categoryIds,
      category_name: categoryName,
      category_slug: String(r.category_slug),
      parent_group: String(r.parent_group),
      categories: prodCats,
      model: String(r.model || ""),
      description: String(r.description || ""),
      specs,
      compatibility,
      price_centavos: Number(r.price_centavos),
      sale_price_centavos: r.sale_price_centavos !== null ? Number(r.sale_price_centavos) : null,
      warranty_info: String(r.warranty_info || ""),
      status: r.status,
      is_featured: Number(r.is_featured),
      is_bestseller: Number(r.is_bestseller),
      is_new_arrival: Number(r.is_new_arrival),
      rating_avg: Number(r.rating_avg),
      review_count: Number(r.review_count),
      stock_qty: Number(r.stock_qty ?? 0),
      reserved_qty: Number(r.reserved_qty ?? 0),
      low_stock_threshold: Number(r.low_stock_threshold ?? 5),
      warehouse_location: String(r.warehouse_location || "Main Hub"),
      images: images.filter((i) => i.product_id === pid),
      variants: variants.filter((v) => v.product_id === pid)
    };
  });
}
storeRouter.get("/store/settings", (_req, res) => {
  const rows = db.prepare("SELECT setting_key, setting_value FROM store_settings WHERE setting_key NOT IN ('vapid_private_key')").all();
  const map = {};
  for (const r of rows) map[r.setting_key] = r.setting_value;
  map.paymongo_configured = isPayMongoConfigured() ? "1" : "0";
  res.json(map);
});
storeRouter.get("/categories", (_req, res) => {
  const rows = db.prepare(
    `SELECT c.*, COUNT(DISTINCT p.id) as product_count
       FROM categories c
       LEFT JOIN product_categories pc ON pc.category_id = c.id
       LEFT JOIN products p ON p.id = pc.product_id AND p.status != 'Inactive'
       GROUP BY c.id
       ORDER BY c.display_order ASC`
  ).all();
  res.json(rows);
});
storeRouter.get("/brands", (_req, res) => {
  const rows = db.prepare("SELECT * FROM brands ORDER BY name ASC").all();
  res.json(rows);
});
storeRouter.get("/promotions", (_req, res) => {
  const promos = db.prepare("SELECT * FROM promotions WHERE is_active = 1 AND ends_at >= datetime('now') ORDER BY id DESC").all();
  const coupons = db.prepare("SELECT code, discount_type, discount_value, min_order_centavos, expires_at FROM coupons WHERE is_active = 1 AND expires_at >= datetime('now')").all();
  res.json({ promotions: promos, coupons });
});
storeRouter.get("/products", (req, res) => {
  const q = sanitizeText(req.query.q, 120);
  const category = sanitizeText(req.query.category, 80);
  const parentGroup = sanitizeText(req.query.group, 80);
  const brand = sanitizeText(req.query.brand, 80);
  const minPrice = Number(req.query.minPrice) || 0;
  const maxPrice = Number(req.query.maxPrice) || 0;
  const featured = req.query.featured === "1";
  const bestseller = req.query.bestseller === "1";
  const newArrival = req.query.newArrival === "1";
  const onSale = req.query.onSale === "1";
  const inStock = req.query.inStock === "1";
  const sort = sanitizeText(req.query.sort, 40);
  const clauses = ["p.status != 'Inactive'"];
  const params = [];
  if (q) {
    clauses.push(
      "(p.name LIKE ? OR p.sku LIKE ? OR b.name LIKE ? OR c.name LIKE ? OR EXISTS (SELECT 1 FROM product_categories pc JOIN categories c2 ON c2.id = pc.category_id WHERE pc.product_id = p.id AND c2.name LIKE ?))"
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  if (category) {
    clauses.push(
      "EXISTS (SELECT 1 FROM product_categories pc JOIN categories c2 ON c2.id = pc.category_id WHERE pc.product_id = p.id AND c2.slug = ?)"
    );
    params.push(category);
  }
  if (parentGroup) {
    clauses.push(
      "EXISTS (SELECT 1 FROM product_categories pc JOIN categories c2 ON c2.id = pc.category_id WHERE pc.product_id = p.id AND c2.parent_group = ?)"
    );
    params.push(parentGroup);
  }
  if (brand) {
    clauses.push("b.slug = ?");
    params.push(brand);
  }
  if (minPrice > 0) {
    clauses.push("COALESCE(p.sale_price_centavos, p.price_centavos) >= ?");
    params.push(minPrice * 100);
  }
  if (maxPrice > 0) {
    clauses.push("COALESCE(p.sale_price_centavos, p.price_centavos) <= ?");
    params.push(maxPrice * 100);
  }
  if (featured) clauses.push("p.is_featured = 1");
  if (bestseller) clauses.push("p.is_bestseller = 1");
  if (newArrival) clauses.push("p.is_new_arrival = 1");
  if (onSale) clauses.push("p.sale_price_centavos IS NOT NULL AND p.sale_price_centavos < p.price_centavos");
  if (inStock) clauses.push("COALESCE(i.stock_qty, 0) > 0 AND p.status = 'Active'");
  let orderBy = "p.is_featured DESC, p.id DESC";
  if (sort === "price_asc") orderBy = "COALESCE(p.sale_price_centavos, p.price_centavos) ASC";
  else if (sort === "price_desc") orderBy = "COALESCE(p.sale_price_centavos, p.price_centavos) DESC";
  else if (sort === "newest") orderBy = "p.created_at DESC, p.id DESC";
  else if (sort === "bestseller") orderBy = "p.is_bestseller DESC, p.review_count DESC";
  else if (sort === "rating") orderBy = "p.rating_avg DESC, p.review_count DESC";
  const sql = `
    SELECT p.*, b.name as brand_name, c.name as category_name, c.slug as category_slug, c.parent_group,
           i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location
    FROM products p
    JOIN brands b ON b.id = p.brand_id
    JOIN categories c ON c.id = p.category_id
    LEFT JOIN inventory i ON i.product_id = p.id
    WHERE ${clauses.join(" AND ")}
    ORDER BY ${orderBy}
  `;
  const rows = db.prepare(sql).all(...params);
  res.json(hydrateProducts(rows));
});
storeRouter.get("/products/:slug", (req, res) => {
  const slug = sanitizeText(req.params.slug, 140);
  const row = db.prepare(
    `SELECT p.*, b.name as brand_name, c.name as category_name, c.slug as category_slug, c.parent_group,
              i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location
       FROM products p
       JOIN brands b ON b.id = p.brand_id
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
       WHERE p.slug = ? AND p.status != 'Inactive'`
  ).get(slug);
  if (!row) {
    return res.status(404).json({ error: "Product not found." });
  }
  const [product] = hydrateProducts([row]);
  const reviews = db.prepare("SELECT * FROM product_reviews WHERE product_id = ? ORDER BY created_at DESC, id DESC").all(product.id);
  const relatedRows = db.prepare(
    `SELECT p.*, b.name as brand_name, c.name as category_name, c.slug as category_slug, c.parent_group,
              i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location
       FROM products p
       JOIN brands b ON b.id = p.brand_id
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
       WHERE p.id != ? AND p.status != 'Inactive' AND (
         p.category_id = ?
         OR c.parent_group = ?
         OR EXISTS (
           SELECT 1 FROM product_categories pc1
           JOIN product_categories pc2 ON pc2.category_id = pc1.category_id
           WHERE pc1.product_id = ? AND pc2.product_id = p.id
         )
       )
       ORDER BY p.is_featured DESC LIMIT 4`
  ).all(product.id, product.category_id, product.parent_group, product.id);
  res.json({ product, reviews, related: hydrateProducts(relatedRows) });
});
storeRouter.post("/products/:id/reviews", (req, res) => {
  const authUser = optionalAuth(req);
  const productId = Number(req.params.id);
  const rating = Math.min(5, Math.max(1, Number(req.body?.rating) || 5));
  const title = sanitizeText(req.body?.title, 120);
  const comment = sanitizeText(req.body?.comment, 1e3);
  const authorName = sanitizeText(req.body?.authorName, 80) || authUser?.fullName || "Verified Shopper";
  if (!comment || comment.length < 5) {
    return res.status(400).json({ error: "Review comment must be at least 5 characters." });
  }
  const verifiedOrder = authUser ? db.prepare(
    `SELECT o.id FROM orders o
           JOIN order_items oi ON oi.order_id = o.id
           WHERE o.user_id = ? AND oi.product_id = ? AND o.payment_status = 'Paid' LIMIT 1`
  ).get(authUser.id, productId) : null;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO product_reviews (product_id, user_id, author_name, rating, title, comment, is_verified_purchase)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      productId,
      authUser?.id ?? null,
      authorName,
      rating,
      title,
      comment,
      verifiedOrder ? 1 : 0
    );
    const stats = db.prepare("SELECT AVG(rating) as avg_r, COUNT(*) as cnt FROM product_reviews WHERE product_id = ?").get(productId);
    db.prepare("UPDATE products SET rating_avg = ?, review_count = ? WHERE id = ?").run(
      Math.round((stats.avg_r || 0) * 10) / 10,
      stats.cnt,
      productId
    );
  })();
  emitLiveSync(["products"], { source: "store", productId });
  res.status(201).json({ message: "Review published." });
});
storeRouter.post("/coupons/validate", (req, res) => {
  const code = sanitizeText(req.body?.code, 40).toUpperCase();
  const subtotalCentavos = Number(req.body?.subtotalCentavos) || 0;
  if (!code) return res.status(400).json({ error: "Enter a coupon code." });
  const coupon = db.prepare("SELECT * FROM coupons WHERE code = ? AND is_active = 1").get(code);
  if (!coupon) {
    return res.status(404).json({ error: "Coupon code not found or inactive." });
  }
  if (new Date(coupon.expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: "This coupon has expired." });
  }
  if (coupon.used_count >= coupon.max_uses) {
    return res.status(400).json({ error: "This coupon has reached its redemption limit." });
  }
  if (subtotalCentavos < coupon.min_order_centavos) {
    return res.status(400).json({
      error: `Minimum order of \u20B1${(coupon.min_order_centavos / 100).toLocaleString("en-PH")} required for this code.`
    });
  }
  const discountCentavos = coupon.discount_type === "percentage" ? Math.round(subtotalCentavos * coupon.discount_value / 100) : Math.min(subtotalCentavos, coupon.discount_value);
  res.json({
    code: coupon.code,
    discountType: coupon.discount_type,
    discountValue: coupon.discount_value,
    discountCentavos
  });
});
storeRouter.post("/maps/reverse-geocode", async (req, res) => {
  const coords = parseOptionalCoord(req.body?.lat, req.body?.lng);
  if (!coords) {
    return res.status(400).json({ error: "Valid latitude and longitude coordinates are required." });
  }
  const apiKey = getMapsRestApiKey();
  let formattedAddress = "";
  let streetAddress = "";
  let city = "";
  let province = "";
  let postalCode = "";
  let landmark = "";
  if (apiKey) {
    try {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${coords.lat},${coords.lng}&extra_computations=ADDRESS_DESCRIPTORS&language=en&region=ph&key=${encodeURIComponent(apiKey)}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(5e3) });
      const data = await response.json();
      if (response.status === 429 || data.status === "OVER_QUERY_LIMIT" || data.status === "OVER_DAILY_LIMIT") {
        return res.status(429).json({
          error: data.error_message || "Google Maps Geocoding quota exceeded.",
          quotaExceeded: true
        });
      }
      if (data.status === "OK" && data.results && data.results.length > 0) {
        const parsed = parseGoogleGeocodeResults(data.results, data.address_descriptor);
        formattedAddress = parsed.formattedAddress;
        streetAddress = parsed.streetAddress;
        city = parsed.city;
        province = parsed.province;
        postalCode = parsed.postalCode;
        landmark = parsed.landmark;
      }
    } catch {
    }
  }
  if (!streetAddress || !city || !province || !postalCode || !landmark) {
    try {
      const nom = await reverseGeocodeViaNominatim(coords.lat, coords.lng);
      if (nom) {
        formattedAddress = formattedAddress || nom.formattedAddress;
        streetAddress = streetAddress || nom.streetAddress;
        city = city || nom.city;
        province = province || nom.province;
        postalCode = postalCode || nom.postalCode;
        landmark = landmark || nom.landmark;
      }
    } catch {
    }
  }
  const approx = inferApproximateAddressFromCoords(coords.lat, coords.lng);
  const finalCity = city || approx.city;
  const finalProvince = normalizePhProvince(finalCity, province) || approx.province;
  const finalPostalCode = postalCode || inferPhilippinePostalCode(finalCity, finalProvince) || approx.postalCode;
  const finalStreetAddress = streetAddress || approx.streetAddress;
  const finalFormatted = formattedAddress || [finalStreetAddress, finalCity, finalProvince, finalPostalCode].filter(Boolean).join(", ");
  const finalLandmark = landmark || detectAddressLandmark({
    shippingAddress: finalStreetAddress,
    city: finalCity,
    province: finalProvince,
    postalCode: finalPostalCode,
    lat: coords.lat,
    lng: coords.lng
  });
  return res.json({
    lat: coords.lat,
    lng: coords.lng,
    formattedAddress: finalFormatted,
    streetAddress: finalStreetAddress,
    city: finalCity,
    province: finalProvince,
    postalCode: finalPostalCode,
    landmark: finalLandmark
  });
});
async function geocodeViaNominatim(address, cityHint = "", provinceHint = "") {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(address)}&addressdetails=1&limit=1&countrycodes=ph&accept-language=en`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "DavaoTechBargainStore/1.0 (https://circuit-enthusiast.local)",
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(5e3)
  });
  if (!resp.ok) return null;
  const rows = await resp.json();
  const hit = rows?.[0];
  if (!hit?.lat || !hit?.lon) return null;
  const lat = Number(hit.lat);
  const lng = Number(hit.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const addr = hit.address || {};
  const city = addr.city || addr.town || addr.municipality || cityHint || "";
  const province = normalizePhProvince(city, addr.province || addr.state || provinceHint || "");
  const poi = addr.amenity || addr.shop || addr.mall || addr.building || hit.name || "";
  const area = addr.neighbourhood || addr.quarter || addr.suburb || addr.village || "";
  const streetAddress = [addr.house_number, addr.road, area].filter(Boolean).join(", ") || address;
  const landmark = (poi && poi.toLowerCase() !== city.toLowerCase() ? `Near ${poi}` : "") || (area ? `Near ${area}${city ? `, ${city}` : ""}` : "") || detectAddressLandmark({
    shippingAddress: streetAddress || address,
    city,
    province,
    postalCode: addr.postcode || "",
    lat,
    lng
  });
  return {
    formattedAddress: hit.display_name || address,
    streetAddress,
    city,
    province,
    postalCode: addr.postcode || "",
    lat,
    lng,
    landmark,
    isApproximate: false
  };
}
storeRouter.post("/maps/geocode", async (req, res) => {
  const address = sanitizeText(req.body?.address, 300);
  const cityHint = sanitizeText(req.body?.city, 80);
  const provinceHint = sanitizeText(req.body?.province, 80);
  const postalHint = sanitizeText(req.body?.postalCode, 20);
  if (!address) {
    return res.status(400).json({ error: "Delivery address query is required." });
  }
  const apiKey = getMapsRestApiKey();
  try {
    if (apiKey) {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&extra_computations=ADDRESS_DESCRIPTORS&language=en&region=ph&key=${encodeURIComponent(apiKey)}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(5e3) });
      const data = await response.json();
      if (response.status === 429 || data.status === "OVER_QUERY_LIMIT" || data.status === "OVER_DAILY_LIMIT") {
      } else if (data.status === "OK" && data.results && data.results.length > 0) {
        const parsed = parseGeocodeResult(data.results[0], data.address_descriptor);
        return res.json(parsed);
      }
    }
    const nom = await geocodeViaNominatim(address, cityHint, provinceHint).catch(() => null);
    if (nom) {
      return res.json(nom);
    }
    const fallback = resolveFallbackLocationPoint({
      shippingAddress: address,
      city: cityHint || address,
      province: provinceHint || address,
      postalCode: postalHint
    });
    return res.json({
      formattedAddress: `${fallback.label}, Philippines`,
      streetAddress: address,
      city: cityHint || fallback.label,
      province: provinceHint || "",
      postalCode: postalHint || "",
      lat: fallback.lat,
      lng: fallback.lng,
      landmark: fallback.landmark,
      isApproximate: fallback.isEstimated
    });
  } catch {
    const fallback = resolveFallbackLocationPoint({
      shippingAddress: address,
      city: cityHint || address,
      province: provinceHint || address,
      postalCode: postalHint
    });
    return res.json({
      formattedAddress: `${fallback.label}, Philippines`,
      streetAddress: address,
      city: cityHint || fallback.label,
      province: provinceHint || "",
      postalCode: postalHint || "",
      lat: fallback.lat,
      lng: fallback.lng,
      landmark: fallback.landmark,
      isApproximate: true
    });
  }
});
var routeCache = /* @__PURE__ */ new Map();
function buildSmoothRoadFallbackRoute(originLat, originLng, destLat, destLng) {
  const toRad = (d) => d * Math.PI / 180;
  const dLat = toRad(destLat - originLat);
  const dLng = toRad(destLng - originLng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(originLat)) * Math.cos(toRad(destLat)) * Math.sin(dLng / 2) ** 2;
  const straightKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const roadMeters = Math.max(80, Math.round(straightKm * 1.22 * 1e3));
  const durationMillis = Math.max(12e4, Math.round(roadMeters / 1e3 / 26 * 36e5));
  const steps = Math.min(28, Math.max(10, Math.round(straightKm * 3)));
  const dx = destLng - originLng;
  const dy = destLat - originLat;
  const curveOffset = Math.min(8e-3, Math.hypot(dx, dy) * 0.12);
  const pathPoints = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const bell = Math.sin(Math.PI * t);
    pathPoints.push({
      lat: Number((originLat + dy * t + (dx >= 0 ? 1 : -1) * curveOffset * bell).toFixed(6)),
      lng: Number((originLng + dx * t - (dy >= 0 ? 1 : -1) * curveOffset * bell).toFixed(6))
    });
  }
  return {
    distanceMeters: roadMeters,
    durationMillis,
    pathPoints,
    provider: "interpolated"
  };
}
storeRouter.post("/maps/route", async (req, res) => {
  const origin = parseOptionalCoord(req.body?.originLat, req.body?.originLng);
  const dest = parseOptionalCoord(req.body?.destLat, req.body?.destLng);
  if (!origin || !dest) {
    return res.status(400).json({ error: "Valid origin and destination coordinates are required." });
  }
  const cacheKey = `${origin.lat.toFixed(4)},${origin.lng.toFixed(4)}->${dest.lat.toFixed(4)},${dest.lng.toFixed(4)}`;
  const cached = routeCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.json(cached.payload);
  }
  try {
    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${origin.lng},${origin.lat};${dest.lng},${dest.lat}?overview=full&geometries=geojson`;
    const resp = await fetch(osrmUrl, {
      headers: {
        "User-Agent": "DavaoTechBargainStore/1.0 (https://circuit-enthusiast.local)",
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(4e3)
    });
    if (resp.ok) {
      const data = await resp.json();
      const primary = data.routes?.[0];
      const rawCoords = primary?.geometry?.coordinates || [];
      if (data.code === "Ok" && primary && rawCoords.length >= 2) {
        const pathPoints = rawCoords.map(([lng, lat]) => ({ lat, lng }));
        const payload = {
          distanceMeters: Math.max(50, Math.round(Number(primary.distance || 0))),
          durationMillis: Math.max(6e4, Math.round(Number(primary.duration || 0) * 1e3)),
          pathPoints,
          provider: "osrm"
        };
        routeCache.set(cacheKey, { expiresAt: Date.now() + 5 * 6e4, payload });
        return res.json(payload);
      }
    }
  } catch {
  }
  const fallbackPayload = buildSmoothRoadFallbackRoute(origin.lat, origin.lng, dest.lat, dest.lng);
  routeCache.set(cacheKey, { expiresAt: Date.now() + 6e4, payload: fallbackPayload });
  return res.json(fallbackPayload);
});
storeRouter.post("/shipping/quote", (req, res) => {
  const fulfillmentMethod = req.body?.fulfillmentMethod === "pickup" ? "pickup" : "delivery";
  const subtotalCentavos = Math.max(0, Math.round(Number(req.body?.subtotalCentavos) || 0));
  const shippingAddress = sanitizeText(req.body?.shippingAddress, 240);
  const city = sanitizeText(req.body?.city, 80);
  const province = sanitizeText(req.body?.province, 80);
  const postalCode = sanitizeText(req.body?.postalCode, 20);
  const customerCoords = parseOptionalCoord(req.body?.customerLat, req.body?.customerLng);
  const settingsRows = db.prepare("SELECT setting_key, setting_value FROM store_settings").all();
  const settingsMap = {};
  for (const s of settingsRows) settingsMap[s.setting_key] = s.setting_value;
  const quote = calculateShippingQuote({
    fulfillmentMethod,
    subtotalCentavos,
    shippingAddress,
    city,
    province,
    postalCode,
    customerLat: customerCoords?.lat ?? null,
    customerLng: customerCoords?.lng ?? null,
    config: {
      mode: settingsMap.shipping_mode || "free",
      baseFeeCentavos: Number(settingsMap.shipping_base_fee_centavos ?? "0"),
      flatFeeCentavos: Number(settingsMap.shipping_flat_fee_centavos ?? "0"),
      freeThresholdCentavos: Number(settingsMap.free_shipping_threshold_centavos ?? "0")
    }
  });
  res.json(quote);
});
storeRouter.post("/checkout", async (req, res) => {
  const authUser = optionalAuth(req);
  const fulfillmentMethod = req.body?.fulfillmentMethod === "pickup" ? "pickup" : "delivery";
  const customerName = sanitizeText(req.body?.customerName, 120);
  const customerEmail = sanitizeText(req.body?.customerEmail, 160).toLowerCase();
  const customerPhone = sanitizeText(req.body?.customerPhone, 40);
  const shippingAddress = fulfillmentMethod === "pickup" ? "STORE PICK UP \u2014 DAVAO TECH BARGAIN" : sanitizeText(req.body?.shippingAddress, 240);
  const city = fulfillmentMethod === "pickup" ? "Davao City" : sanitizeText(req.body?.city, 80);
  const province = fulfillmentMethod === "pickup" ? "Davao del Sur" : sanitizeText(req.body?.province, 80);
  const postalCode = fulfillmentMethod === "pickup" ? "8000" : sanitizeText(req.body?.postalCode, 20);
  const orderNotes = sanitizeText(req.body?.orderNotes, 500);
  const couponCode = sanitizeText(req.body?.couponCode, 40).toUpperCase();
  const paymentMethod = req.body?.paymentMethod || "GCash";
  const paymentReference = sanitizeText(req.body?.paymentReference, 120);
  const customerCoords = fulfillmentMethod === "delivery" ? parseOptionalCoord(req.body?.customerLat, req.body?.customerLng) : null;
  const itemsInput = Array.isArray(req.body?.items) ? req.body.items : [];
  const validMethods = [
    "GCash",
    "BPI",
    "Cash on Delivery",
    "Cash Payment",
    "Maya",
    "Credit Card",
    "Debit Card",
    "QR Ph"
  ];
  if (!validMethods.includes(paymentMethod)) {
    return res.status(400).json({ error: "Unsupported payment method." });
  }
  if (paymentMethod === "Cash on Delivery" && fulfillmentMethod === "pickup") {
    return res.status(400).json({
      error: "Cash on Delivery is only for Door-to-Door Delivery. Please choose Cash Payment for Store Pick Up."
    });
  }
  if (!customerName || !customerEmail.includes("@") || !customerPhone) {
    return res.status(400).json({ error: "Full name, valid email/Gmail, and contact number are required." });
  }
  if (fulfillmentMethod === "delivery" && (!shippingAddress || !city || !province || !postalCode)) {
    return res.status(400).json({ error: "Please complete all delivery address fields (street, city, province, postal code)." });
  }
  if (itemsInput.length === 0) {
    return res.status(400).json({ error: "Your cart is empty." });
  }
  const settingsRows = db.prepare("SELECT setting_key, setting_value FROM store_settings").all();
  const settingsMap = {};
  for (const s of settingsRows) settingsMap[s.setting_key] = s.setting_value;
  if (paymentMethod === "GCash" && settingsMap.gcash_enabled === "0") {
    return res.status(400).json({ error: "GCash payment method is currently disabled." });
  }
  if (paymentMethod === "BPI" && settingsMap.bpi_enabled === "0") {
    return res.status(400).json({ error: "BPI payment method is currently disabled." });
  }
  if (paymentMethod === "Cash on Delivery" && settingsMap.cod_enabled === "0") {
    return res.status(400).json({ error: "Cash on Delivery is currently disabled." });
  }
  if (paymentMethod === "Cash Payment" && settingsMap.cash_payment_enabled === "0") {
    return res.status(400).json({ error: "Cash Payment is currently disabled." });
  }
  const usePayMongoForGcash = paymentMethod === "GCash" && settingsMap.gcash_mode === "paymongo" && isPayMongoConfigured();
  const isPayMongoMethod = ["Maya", "Credit Card", "Debit Card", "QR Ph"].includes(paymentMethod) || usePayMongoForGcash;
  const isCashMethod = paymentMethod === "Cash on Delivery" || paymentMethod === "Cash Payment";
  const shippingConfig = {
    mode: settingsMap.shipping_mode || "free",
    baseFeeCentavos: Number(settingsMap.shipping_base_fee_centavos ?? "0"),
    flatFeeCentavos: Number(settingsMap.shipping_flat_fee_centavos ?? "0"),
    freeThresholdCentavos: Number(settingsMap.free_shipping_threshold_centavos ?? "0")
  };
  let preparedOrder;
  try {
    preparedOrder = db.transaction(() => {
      let subtotalCentavos = 0;
      const lineItems = [];
      for (const rawItem of itemsInput) {
        const pid = Number(rawItem?.productId);
        const skuHint = sanitizeText(rawItem?.sku, 64).toUpperCase();
        const vid = rawItem?.variantId ? Number(rawItem.variantId) : null;
        const qty = Math.max(1, Math.floor(Number(rawItem?.quantity) || 1));
        let prod = Number.isInteger(pid) && pid > 0 ? db.prepare(
          `SELECT p.id, p.name, p.sku, p.price_centavos, p.sale_price_centavos, p.status, i.stock_qty
                   FROM products p JOIN inventory i ON i.product_id = p.id WHERE p.id = ?`
        ).get(pid) : void 0;
        if (!prod && skuHint) {
          prod = db.prepare(
            `SELECT p.id, p.name, p.sku, p.price_centavos, p.sale_price_centavos, p.status, i.stock_qty
               FROM products p JOIN inventory i ON i.product_id = p.id WHERE UPPER(p.sku) = UPPER(?) LIMIT 1`
          ).get(skuHint);
        }
        if (!prod || prod.status !== "Active") {
          throw new Error(`Product ID ${pid} is unavailable.`);
        }
        if (prod.stock_qty < qty) {
          throw new Error(`Insufficient stock for ${prod.name}. Only ${prod.stock_qty} available.`);
        }
        let unitPrice = prod.sale_price_centavos ?? prod.price_centavos;
        let fullSku = prod.sku;
        let fullName = prod.name;
        if (vid) {
          const variant = db.prepare("SELECT id, variant_name, sku_suffix, price_delta_centavos FROM product_variants WHERE id = ? AND product_id = ?").get(vid, pid);
          if (variant) {
            unitPrice += variant.price_delta_centavos;
            fullSku = `${prod.sku}-${variant.sku_suffix}`;
            fullName = `${prod.name} (${variant.variant_name})`;
          }
        }
        const lineTotal = unitPrice * qty;
        subtotalCentavos += lineTotal;
        lineItems.push({
          productId: prod.id,
          variantId: vid,
          name: fullName,
          sku: fullSku,
          unitPriceCentavos: unitPrice,
          quantity: qty,
          lineTotalCentavos: lineTotal
        });
      }
      let discountCentavos = 0;
      let appliedCoupon = null;
      if (couponCode) {
        const coupon = db.prepare("SELECT * FROM coupons WHERE code = ? AND is_active = 1").get(couponCode);
        if (coupon && new Date(coupon.expires_at).getTime() >= Date.now() && coupon.used_count < coupon.max_uses && subtotalCentavos >= coupon.min_order_centavos) {
          discountCentavos = coupon.discount_type === "percentage" ? Math.round(subtotalCentavos * coupon.discount_value / 100) : Math.min(subtotalCentavos, coupon.discount_value);
          appliedCoupon = coupon.code;
          db.prepare("UPDATE coupons SET used_count = used_count + 1 WHERE id = ?").run(coupon.id);
        }
      }
      const afterDiscount = Math.max(0, subtotalCentavos - discountCentavos);
      const shippingQuote = calculateShippingQuote({
        fulfillmentMethod,
        subtotalCentavos: afterDiscount,
        shippingAddress,
        city,
        province,
        postalCode,
        customerLat: customerCoords?.lat ?? null,
        customerLng: customerCoords?.lng ?? null,
        config: shippingConfig
      });
      const shippingFeeCentavos = shippingQuote.shippingFeeCentavos;
      const totalCentavos = afterDiscount + shippingFeeCentavos;
      const orderNumber = `DTB-${(/* @__PURE__ */ new Date()).getFullYear()}-${crypto4.randomBytes(3).toString("hex").toUpperCase()}`;
      const isSim = isPayMongoMethod && !isPayMongoConfigured() ? 1 : 0;
      const initialOrderStatus = isCashMethod ? "Processing" : "Pending Payment";
      const orderInfo = db.prepare(
        `INSERT INTO orders (
             order_number, user_id, customer_name, customer_email, customer_phone,
             shipping_address, city, province, postal_code, order_notes,
             subtotal_centavos, discount_centavos, shipping_fee_centavos, tax_centavos, total_centavos,
             coupon_code, payment_status, order_status, is_simulated
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'Pending', ?, ?)`
      ).run(
        orderNumber,
        authUser?.id ?? null,
        customerName,
        customerEmail,
        customerPhone,
        shippingAddress,
        city,
        province,
        postalCode,
        orderNotes,
        subtotalCentavos,
        discountCentavos,
        shippingFeeCentavos,
        totalCentavos,
        appliedCoupon,
        initialOrderStatus,
        isSim
      );
      const orderId = Number(orderInfo.lastInsertRowid);
      const insItem = db.prepare(
        `INSERT INTO order_items (order_id, product_id, variant_id, product_name, sku, unit_price_centavos, quantity, line_total_centavos)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const li of lineItems) {
        insItem.run(orderId, li.productId, li.variantId, li.name, li.sku, li.unitPriceCentavos, li.quantity, li.lineTotalCentavos);
      }
      {
        const now = (/* @__PURE__ */ new Date()).toISOString();
        for (const li of lineItems) {
          const inv = db.prepare("SELECT stock_qty, low_stock_threshold FROM inventory WHERE product_id = ?").get(li.productId);
          const nextStock = Math.max(0, inv.stock_qty - li.quantity);
          db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?").run(
            nextStock,
            now,
            li.productId
          );
          if (nextStock === 0) {
            db.prepare("UPDATE products SET status = 'Out of Stock', updated_at = ? WHERE id = ?").run(
              now,
              li.productId
            );
          }
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, reference_order_id)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(
            li.productId,
            inv.stock_qty,
            nextStock,
            -li.quantity,
            `Order Placed (${paymentMethod} - ${orderNumber})`,
            orderId
          );
        }
      }
      db.prepare(
        `INSERT INTO shipping (
           order_id, carrier, shipping_method, estimated_delivery, customer_lat, customer_lng
         ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        orderId,
        fulfillmentMethod === "pickup" ? "Store Counter" : shippingQuote.courierName,
        fulfillmentMethod === "pickup" ? "Store Pick Up" : shippingConfig.mode === "free" ? "Door-to-Door Delivery" : `Door-to-Door (${shippingQuote.zoneLabel})`,
        fulfillmentMethod === "pickup" ? shippingQuote.etaText : shippingConfig.mode === "free" ? shippingQuote.etaText : `${shippingQuote.etaText} (~${shippingQuote.distanceKm} km from Davao Hub)`,
        customerCoords?.lat ?? null,
        customerCoords?.lng ?? null
      );
      if (authUser?.id) {
        db.prepare(
          `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
           VALUES (?, 'customer', 'Order Created', ?, 'info', ?)`
        ).run(
          authUser.id,
          isCashMethod ? `Order ${orderNumber} confirmed via ${paymentMethod}.` : `Order ${orderNumber} created. Payment via ${paymentMethod}.`,
          `/track/${orderNumber}`
        );
      }
      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', 'New Order Placed', ?, 'info', '/admin?tab=orders')`
      ).run(
        `Order ${orderNumber} by ${customerName} (${paymentMethod} \xB7 \u20B1${(totalCentavos / 100).toLocaleString("en-PH", { minimumFractionDigits: 2 })}).`
      );
      const paymongoItems = lineItems.map((l) => ({
        name: l.name,
        amountCentavos: l.unitPriceCentavos,
        quantity: l.quantity
      }));
      if (shippingFeeCentavos > 0) {
        paymongoItems.push({
          name: `Shipping (${shippingQuote.zoneLabel} \xB7 ~${shippingQuote.distanceKm} km)`,
          amountCentavos: shippingFeeCentavos,
          quantity: 1
        });
      }
      return {
        orderId,
        orderNumber,
        totalCentavos,
        lineItems: paymongoItems
      };
    })();
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : "Checkout validation failed." });
  }
  if (!isPayMongoMethod) {
    const txnRef = `TXN-${crypto4.randomBytes(4).toString("hex").toUpperCase()}`;
    const providerLabel = isCashMethod ? paymentMethod : "Store Direct QR";
    const metaPayload = isCashMethod ? { mode: "cash", fulfillmentMethod } : {
      mode: "direct_qr",
      paymentReference: paymentReference || "",
      accountName: paymentMethod === "GCash" ? settingsMap.gcash_account_name || "" : settingsMap.bpi_account_name || "",
      accountNumber: paymentMethod === "GCash" ? settingsMap.gcash_account_number || "" : settingsMap.bpi_account_number || ""
    };
    db.prepare(
      `INSERT INTO payments (
         order_id, transaction_ref, provider, checkout_session_id,
         payment_method, amount_centavos, currency, status, is_simulated, raw_metadata_json
       ) VALUES (?, ?, ?, NULL, ?, ?, 'PHP', 'Pending', 0, ?)`
    ).run(
      preparedOrder.orderId,
      txnRef,
      providerLabel,
      paymentMethod,
      preparedOrder.totalCentavos,
      JSON.stringify(metaPayload)
    );
    checkpointDatabase();
    void sendPushNotification({
      audience: ["admin", "staff"],
      title: "New Order Placed",
      body: `Order ${preparedOrder.orderNumber} (${paymentMethod}) by ${customerName} \u2014 \u20B1${(preparedOrder.totalCentavos / 100).toLocaleString("en-PH", { minimumFractionDigits: 2 })}.`,
      url: "/admin?tab=orders",
      tag: `dtb-new-order-${preparedOrder.orderNumber}`
    });
    emitLiveSync(["orders", "payments", "inventory", "products"], { source: "store" });
    return res.status(201).json({
      orderNumber: preparedOrder.orderNumber,
      transactionRef: txnRef,
      checkoutSessionId: "",
      checkoutUrl: `/order-confirmation/${encodeURIComponent(preparedOrder.orderNumber)}`,
      isSimulated: false,
      directPayment: true,
      paymentMethod
    });
  }
  try {
    const appBaseUrl = process.env.APP_URL?.trim() || `${req.protocol}://${req.get("host") || "localhost:3000"}`;
    const session = await createPayMongoCheckoutSession({
      orderNumber: preparedOrder.orderNumber,
      customerName,
      customerEmail,
      customerPhone,
      paymentMethod,
      lineItems: preparedOrder.lineItems,
      totalCentavos: preparedOrder.totalCentavos,
      appBaseUrl
    });
    const txnRef = `TXN-${crypto4.randomBytes(4).toString("hex").toUpperCase()}`;
    db.prepare(
      `INSERT INTO payments (
         order_id, transaction_ref, provider, checkout_session_id,
         payment_method, amount_centavos, currency, status, is_simulated
       ) VALUES (?, ?, 'PayMongo', ?, ?, ?, 'PHP', 'Pending', ?)`
    ).run(
      preparedOrder.orderId,
      txnRef,
      session.checkoutSessionId,
      paymentMethod,
      preparedOrder.totalCentavos,
      session.isSimulated ? 1 : 0
    );
    checkpointDatabase();
    void sendPushNotification({
      audience: ["admin", "staff"],
      title: "New Order Placed",
      body: `Order ${preparedOrder.orderNumber} by ${customerName} (\u20B1${(preparedOrder.totalCentavos / 100).toLocaleString("en-PH", { minimumFractionDigits: 2 })}).`,
      url: "/admin?tab=orders",
      tag: `dtb-new-order-${preparedOrder.orderNumber}`
    });
    emitLiveSync(["orders", "payments", "inventory", "products"], { source: "store" });
    res.status(201).json({
      orderNumber: preparedOrder.orderNumber,
      transactionRef: txnRef,
      checkoutSessionId: session.checkoutSessionId,
      checkoutUrl: session.checkoutUrl,
      isSimulated: session.isSimulated
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : "Unable to initialize PayMongo checkout session.",
      orderNumber: preparedOrder.orderNumber
    });
  }
});
storeRouter.post("/payments/paymongo/webhook", (req, res) => {
  const rawBody = req.rawBody || JSON.stringify(req.body);
  const sigHeader = req.header("paymongo-signature");
  const webhookSecret = process.env.PAYMONGO_WEBHOOK_SECRET?.trim() || getSandboxWebhookSecret();
  const signatureValid = verifyPayMongoWebhookSignature(rawBody, sigHeader, webhookSecret);
  if (!signatureValid) {
    return res.status(401).json({ error: "Invalid PayMongo webhook signature." });
  }
  const eventData = req.body?.data;
  const eventId = String(eventData?.id || "");
  const eventType = String(eventData?.attributes?.type || "");
  const resource = eventData?.attributes?.data;
  const sessionId = String(resource?.id || "");
  const orderNumber = String(resource?.attributes?.reference_number || "");
  const reportedAmount = typeof resource?.attributes?.amount === "number" ? resource.attributes.amount : resource?.attributes?.payment_intent?.attributes?.amount;
  const paymentIntentId = resource?.attributes?.payment_intent?.id;
  if (!eventId || !eventType) {
    return res.status(400).json({ error: "Malformed webhook payload." });
  }
  db.prepare(
    `INSERT OR IGNORE INTO payment_webhook_events (event_id, event_type, signature_valid, payload_json, processed)
     VALUES (?, ?, 1, ?, 0)`
  ).run(eventId, eventType, rawBody);
  let outcome = null;
  if (eventType === "checkout_session.payment.paid" || eventType === "payment.paid") {
    outcome = "paid";
  } else if (eventType === "payment.failed") {
    outcome = "failed";
  } else if (eventType === "checkout_session.cancelled" || eventType === "checkout_session.expired") {
    outcome = "cancelled";
  }
  if (!outcome) {
    db.prepare("UPDATE payment_webhook_events SET processed = 1, processed_at = datetime('now') WHERE event_id = ?").run(
      eventId
    );
    return res.json({ received: true, ignored: true });
  }
  try {
    const result = applyVerifiedPaymentOutcome({
      checkoutSessionId: sessionId || void 0,
      orderNumber: orderNumber || void 0,
      outcome,
      reportedAmountCentavos: typeof reportedAmount === "number" ? reportedAmount : void 0,
      paymentIntentId,
      eventId,
      rawMetadata: eventData
    });
    emitLiveSync(["payments", "orders", "inventory", "products"], { source: "store" });
    res.json(result);
  } catch (err) {
    res.status(422).json({ error: err instanceof Error ? err.message : "Webhook processing failed." });
  }
});
storeRouter.get("/payments/sandbox/:sessionId", (req, res) => {
  const sessionId = sanitizeText(req.params.sessionId, 120);
  const row = db.prepare(
    `SELECT p.checkout_session_id, p.transaction_ref, p.payment_method, p.amount_centavos, p.status, p.is_simulated,
              o.order_number, o.customer_name, o.customer_email,
              o.subtotal_centavos, o.discount_centavos, o.shipping_fee_centavos,
              s.shipping_method
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       LEFT JOIN shipping s ON s.order_id = o.id
       WHERE p.checkout_session_id = ?`
  ).get(sessionId);
  if (!row) return res.status(404).json({ error: "Checkout session not found." });
  res.json(row);
});
storeRouter.post("/payments/sandbox/:sessionId/complete", (req, res) => {
  const sessionId = sanitizeText(req.params.sessionId, 120);
  const outcome = req.body?.outcome;
  if (!["paid", "failed", "cancelled"].includes(outcome)) {
    return res.status(400).json({ error: "Invalid payment simulation outcome." });
  }
  const row = db.prepare(
    `SELECT p.checkout_session_id, p.amount_centavos, p.is_simulated, o.order_number
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE p.checkout_session_id = ?`
  ).get(sessionId);
  if (!row || !row.checkout_session_id.startsWith("cs_sim_")) {
    return res.status(403).json({ error: "Sandbox action permitted only on simulated sessions." });
  }
  const { rawBody, signature } = buildSignedSandboxWebhookPayload({
    checkoutSessionId: row.checkout_session_id,
    orderNumber: row.order_number,
    amountCentavos: row.amount_centavos,
    outcome
  });
  const sigValid = verifyPayMongoWebhookSignature(rawBody, signature, getSandboxWebhookSecret());
  if (!sigValid) {
    return res.status(500).json({ error: "Sandbox signature verification failed." });
  }
  const parsed = JSON.parse(rawBody);
  const eventId = parsed.data.id;
  const eventType = parsed.data.attributes.type;
  db.prepare(
    `INSERT OR IGNORE INTO payment_webhook_events (event_id, event_type, signature_valid, payload_json, processed)
     VALUES (?, ?, 1, ?, 0)`
  ).run(eventId, eventType, rawBody);
  try {
    const result = applyVerifiedPaymentOutcome({
      checkoutSessionId: row.checkout_session_id,
      orderNumber: row.order_number,
      outcome,
      reportedAmountCentavos: row.amount_centavos,
      paymentIntentId: parsed.data.attributes.data.attributes.payment_intent.id,
      eventId,
      rawMetadata: parsed.data
    });
    emitLiveSync(["payments", "orders", "inventory", "products"], { source: "store" });
    res.json({ ...result, orderNumber: row.order_number });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Unable to process sandbox payment." });
  }
});
storeRouter.post("/payments/verify-order/:orderNumber", async (req, res) => {
  const orderNumber = sanitizeText(req.params.orderNumber, 60);
  const softMode = req.query.soft === "1";
  const payment = db.prepare(
    `SELECT p.*, o.order_number, o.total_centavos
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE o.order_number = ? ORDER BY p.id DESC LIMIT 1`
  ).get(orderNumber);
  if (!payment) {
    if (softMode) {
      return res.json({ found: false, payment_status: null, order_status: null });
    }
    return res.status(404).json({ error: "Order payment not found." });
  }
  if (!payment.checkout_session_id) {
    const currentOrder = db.prepare("SELECT payment_status, order_status FROM orders WHERE order_number = ?").get(orderNumber);
    return res.json(currentOrder || { status: payment.status });
  }
  try {
    const check = await verifyCheckoutSessionWithProvider(payment.checkout_session_id);
    if (check.providerStatus === "paid" && payment.status !== "Paid") {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber,
        outcome: "paid",
        reportedAmountCentavos: check.amountCentavos,
        paymentIntentId: check.paymentIntentId
      });
    } else if (check.providerStatus === "failed" && payment.status === "Pending") {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber,
        outcome: "failed"
      });
    }
    const updated = db.prepare("SELECT payment_status, order_status FROM orders WHERE order_number = ?").get(orderNumber);
    emitLiveSync(["payments", "orders", "inventory", "products"], { source: "store" });
    res.json(updated);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Verification error." });
  }
});
function hydrateTrackingRecord(order) {
  const items = db.prepare("SELECT * FROM order_items WHERE order_id = ?").all(Number(order.id));
  const payment = db.prepare(
    "SELECT transaction_ref, provider, payment_method, amount_centavos, status, is_simulated, raw_metadata_json, verified_at, created_at FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1"
  ).get(Number(order.id));
  const fallbackCustomerLocation = resolveFallbackLocationPoint({
    shippingAddress: String(order.shipping_address || ""),
    city: String(order.city || ""),
    province: String(order.province || ""),
    postalCode: String(order.postal_code || "")
  });
  const landmarkLabel = detectAddressLandmark({
    shippingAddress: String(order.shipping_address || ""),
    city: String(order.city || ""),
    province: String(order.province || ""),
    postalCode: String(order.postal_code || ""),
    lat: order.customer_lat !== null && order.customer_lat !== void 0 ? Number(order.customer_lat) : null,
    lng: order.customer_lng !== null && order.customer_lng !== void 0 ? Number(order.customer_lng) : null
  });
  return {
    found: true,
    order: {
      ...order,
      landmark_label: landmarkLabel
    },
    items,
    payment,
    storeOrigin: STORE_ORIGIN,
    fallbackCustomerLocation
  };
}
storeRouter.get("/orders/track/:orderNumber", (req, res) => {
  const orderNumber = sanitizeText(req.params.orderNumber, 60).toUpperCase();
  const softMode = req.query.soft === "1";
  const order = db.prepare(
    `SELECT o.*, s.carrier, s.tracking_number, s.shipping_method, s.estimated_delivery, s.shipped_at, s.delivered_at,
              s.customer_lat, s.customer_lng, s.rider_lat, s.rider_lng, s.rider_heading,
              s.rider_name, s.rider_phone, s.rider_status, s.rider_updated_at
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       WHERE UPPER(o.order_number) = ?`
  ).get(orderNumber);
  if (!order) {
    if (softMode) {
      return res.json({ found: false, order: null, items: [], payment: null });
    }
    return res.status(404).json({ error: "Order not found. Check your order reference number." });
  }
  res.json(hydrateTrackingRecord(order));
});
storeRouter.post("/orders/track-auto", (req, res) => {
  const authUser = optionalAuth(req);
  const rawRecent = Array.isArray(req.body?.recentOrderNumbers) ? req.body.recentOrderNumbers : [];
  const recentOrderNumbers = Array.from(
    new Set(
      rawRecent.map((v) => sanitizeText(String(v || ""), 60).toUpperCase()).filter((v) => /^[A-Z0-9-]{4,40}$/.test(v))
    )
  ).slice(0, 12);
  const baseSelect = `
    SELECT o.*, s.carrier, s.tracking_number, s.shipping_method, s.estimated_delivery, s.shipped_at, s.delivered_at,
           s.customer_lat, s.customer_lng, s.rider_lat, s.rider_lng, s.rider_heading,
           s.rider_name, s.rider_phone, s.rider_status, s.rider_updated_at
    FROM orders o
    LEFT JOIN shipping s ON s.order_id = o.id
  `;
  let orderRows = [];
  if (authUser && recentOrderNumbers.length > 0) {
    const placeholders = recentOrderNumbers.map(() => "?").join(",");
    orderRows = db.prepare(
      `${baseSelect}
         WHERE o.user_id = ? OR UPPER(o.order_number) IN (${placeholders})
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT 25`
    ).all(authUser.id, ...recentOrderNumbers);
  } else if (authUser) {
    orderRows = db.prepare(
      `${baseSelect}
         WHERE o.user_id = ?
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT 25`
    ).all(authUser.id);
  } else if (recentOrderNumbers.length > 0) {
    const placeholders = recentOrderNumbers.map(() => "?").join(",");
    orderRows = db.prepare(
      `${baseSelect}
         WHERE UPPER(o.order_number) IN (${placeholders})
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT 12`
    ).all(...recentOrderNumbers);
  }
  const activePriorityOrder = orderRows.find((o) => {
    const st = String(o.order_status || "");
    return st !== "Delivered" && st !== "Cancelled" && st !== "Refunded";
  }) || orderRows[0];
  res.json({
    orders: orderRows.map((o) => ({
      id: o.id,
      order_number: o.order_number,
      order_status: o.order_status,
      payment_status: o.payment_status,
      shipping_method: o.shipping_method || "Door-to-Door Delivery",
      total_centavos: o.total_centavos,
      created_at: o.created_at,
      rider_status: o.rider_status || null
    })),
    activeTracking: activePriorityOrder ? hydrateTrackingRecord(activePriorityOrder) : null,
    storeOrigin: STORE_ORIGIN
  });
});
storeRouter.post("/inquiries", (req, res) => {
  const authUser = optionalAuth(req);
  const name = sanitizeText(req.body?.name, 120) || authUser?.fullName || "";
  const email = sanitizeText(req.body?.email, 160).toLowerCase() || authUser?.email || "";
  const inquiryType = sanitizeText(req.body?.inquiryType, 40) || "General";
  const referenceCode = sanitizeText(req.body?.referenceCode, 80);
  const subject = sanitizeText(req.body?.subject, 160);
  const message = sanitizeText(req.body?.message, 2e3);
  if (!name || !email.includes("@") || !subject || !message) {
    return res.status(400).json({ error: "Name, valid email, subject, and message are required." });
  }
  db.transaction(() => {
    db.prepare(
      `INSERT INTO support_inquiries (user_id, name, email, inquiry_type, reference_code, subject, message)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(authUser?.id ?? null, name, email, inquiryType, referenceCode, subject, message);
    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'New Customer Inquiry', ?, 'info', '/admin?tab=settings')`
    ).run(`${inquiryType} inquiry from ${name}: ${subject}`);
  })();
  void sendPushNotification({
    audience: ["admin", "staff"],
    title: "New Customer Inquiry",
    body: `${inquiryType} inquiry from ${name}: ${subject}`,
    url: "/admin?tab=settings",
    tag: "dtb-inquiry"
  });
  emitLiveSync(["inquiries"], { source: "store" });
  res.status(201).json({ message: "Inquiry submitted. Our support team will reply via email." });
});
storeRouter.get("/customer/orders", requireAuth, (req, res) => {
  const orders = db.prepare(
    `SELECT o.*, s.carrier, s.tracking_number,
              p.payment_method, p.transaction_ref, p.checkout_session_id
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       LEFT JOIN payments p ON p.order_id = o.id
       WHERE o.user_id = ?
       ORDER BY o.created_at DESC`
  ).all(req.authUser.id);
  res.json(orders);
});
storeRouter.get("/customer/payments", requireAuth, (req, res) => {
  const payments = db.prepare(
    `SELECT p.*, o.order_number
       FROM payments p
       JOIN orders o ON o.id = p.order_id
       WHERE o.user_id = ?
       ORDER BY p.created_at DESC`
  ).all(req.authUser.id);
  res.json(payments);
});
storeRouter.get("/customer/addresses", requireAuth, (req, res) => {
  const rows = db.prepare("SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, id DESC").all(req.authUser.id);
  res.json(rows);
});
storeRouter.post("/customer/addresses", requireAuth, (req, res) => {
  const label = sanitizeText(req.body?.label, 40) || "Home";
  const recipientName = sanitizeText(req.body?.recipientName, 120);
  const phone = sanitizeText(req.body?.phone, 40);
  const streetAddress = sanitizeText(req.body?.streetAddress, 240);
  const city = sanitizeText(req.body?.city, 80);
  const province = sanitizeText(req.body?.province, 80);
  const postalCode = sanitizeText(req.body?.postalCode, 20);
  const isDefault = req.body?.isDefault ? 1 : 0;
  if (!recipientName || !phone || !streetAddress || !city || !province || !postalCode) {
    return res.status(400).json({ error: "All address fields are required." });
  }
  db.transaction(() => {
    if (isDefault) {
      db.prepare("UPDATE addresses SET is_default = 0 WHERE user_id = ?").run(req.authUser.id);
    }
    db.prepare(
      `INSERT INTO addresses (user_id, label, recipient_name, phone, street_address, city, province, postal_code, is_default)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(req.authUser.id, label, recipientName, phone, streetAddress, city, province, postalCode, isDefault);
  })();
  res.status(201).json({ message: "Shipping address saved." });
});
storeRouter.delete("/customer/addresses/:id", requireAuth, (req, res) => {
  db.prepare("DELETE FROM addresses WHERE id = ? AND user_id = ?").run(
    Number(req.params.id),
    req.authUser.id
  );
  res.json({ message: "Address removed." });
});
storeRouter.get("/customer/wishlist", requireAuth, (req, res) => {
  const rows = db.prepare(
    `SELECT p.*, b.name as brand_name, c.name as category_name, c.slug as category_slug, c.parent_group,
              i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location
       FROM wishlists w
       JOIN wishlist_items wi ON wi.wishlist_id = w.id
       JOIN products p ON p.id = wi.product_id
       JOIN brands b ON b.id = p.brand_id
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
       WHERE w.user_id = ?`
  ).all(req.authUser.id);
  res.json(hydrateProducts(rows));
});
storeRouter.post("/customer/wishlist/:productId", requireAuth, (req, res) => {
  const productId = Number(req.params.productId);
  db.prepare("INSERT OR IGNORE INTO wishlists (user_id) VALUES (?)").run(req.authUser.id);
  const wl = db.prepare("SELECT id FROM wishlists WHERE user_id = ?").get(req.authUser.id);
  const existing = db.prepare("SELECT id FROM wishlist_items WHERE wishlist_id = ? AND product_id = ?").get(wl.id, productId);
  if (existing) {
    db.prepare("DELETE FROM wishlist_items WHERE wishlist_id = ? AND product_id = ?").run(wl.id, productId);
    return res.json({ saved: false });
  } else {
    db.prepare("INSERT INTO wishlist_items (wishlist_id, product_id) VALUES (?, ?)").run(wl.id, productId);
    return res.json({ saved: true });
  }
});
storeRouter.get("/customer/pc-builds", requireAuth, (req, res) => {
  const builds = db.prepare("SELECT * FROM pc_builds WHERE user_id = ? ORDER BY updated_at DESC").all(req.authUser.id);
  const hydrated = builds.map((b) => {
    const items = db.prepare(
      `SELECT pbi.slot_name, pbi.product_id, p.name as product_name, p.sku, COALESCE(p.sale_price_centavos, p.price_centavos) as price_centavos
         FROM pc_build_items pbi JOIN products p ON p.id = pbi.product_id
         WHERE pbi.pc_build_id = ?`
    ).all(b.id);
    return { ...b, items };
  });
  res.json(hydrated);
});
storeRouter.post("/customer/pc-builds", requireAuth, (req, res) => {
  const buildName = sanitizeText(req.body?.buildName, 120) || "Custom PC Configuration";
  const notes = sanitizeText(req.body?.notes, 400);
  const estimatedWattage = Math.max(0, Number(req.body?.estimatedWattage) || 0);
  const slots = req.body?.slots;
  if (!slots || Object.keys(slots).length === 0) {
    return res.status(400).json({ error: "Select at least one component before saving." });
  }
  const buildId = db.transaction(() => {
    let totalCentavos = 0;
    const validEntries = [];
    for (const [slotName, pid] of Object.entries(slots)) {
      if (!pid) continue;
      const p = db.prepare("SELECT id, COALESCE(sale_price_centavos, price_centavos) as effective_price FROM products WHERE id = ?").get(Number(pid));
      if (p) {
        totalCentavos += p.effective_price;
        validEntries.push([sanitizeText(slotName, 40), p.id]);
      }
    }
    const info = db.prepare(
      `INSERT INTO pc_builds (user_id, build_name, total_price_centavos, estimated_wattage, notes)
         VALUES (?, ?, ?, ?, ?)`
    ).run(req.authUser.id, buildName, totalCentavos, estimatedWattage, notes);
    const bid = Number(info.lastInsertRowid);
    const insItem = db.prepare("INSERT INTO pc_build_items (pc_build_id, slot_name, product_id) VALUES (?, ?, ?)");
    for (const [s, pid] of validEntries) {
      insItem.run(bid, s, pid);
    }
    return bid;
  })();
  res.status(201).json({ id: buildId, message: "PC build saved to your account." });
});
storeRouter.delete("/customer/pc-builds/:id", requireAuth, (req, res) => {
  db.prepare("DELETE FROM pc_builds WHERE id = ? AND user_id = ?").run(
    Number(req.params.id),
    req.authUser.id
  );
  res.json({ message: "Saved build deleted." });
});
storeRouter.get("/notifications", requireAuth, (req, res) => {
  const audience = req.query.audience === "admin" && req.authUser.role !== "Customer" ? "admin" : "customer";
  const rows = audience === "admin" ? db.prepare("SELECT * FROM notifications WHERE target_audience = 'admin' ORDER BY created_at DESC, id DESC LIMIT 40").all() : db.prepare("SELECT * FROM notifications WHERE target_audience = 'customer' AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT 40").all(req.authUser.id);
  res.json(rows);
});
storeRouter.post("/notifications/read-all", requireAuth, (req, res) => {
  const audience = req.body?.audience === "admin" && req.authUser.role !== "Customer" ? "admin" : "customer";
  if (audience === "admin") {
    db.prepare("UPDATE notifications SET is_read = 1 WHERE target_audience = 'admin'").run();
  } else {
    db.prepare("UPDATE notifications SET is_read = 1 WHERE target_audience = 'customer' AND user_id = ?").run(
      req.authUser.id
    );
  }
  res.json({ ok: true });
});
storeRouter.post("/notifications/delete", requireAuth, (req, res) => {
  const requestedAdmin = req.body?.audience === "admin";
  if (requestedAdmin && req.authUser.role === "Customer") {
    return res.status(403).json({ error: "Not authorized to delete admin notifications." });
  }
  const audience = requestedAdmin && req.authUser.role !== "Customer" ? "admin" : "customer";
  const deleteAll = req.body?.deleteAll === true;
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = Array.from(
    new Set(
      rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0)
    )
  );
  let deleted = 0;
  if (deleteAll) {
    const info = audience === "admin" ? db.prepare("DELETE FROM notifications WHERE target_audience = 'admin'").run() : db.prepare("DELETE FROM notifications WHERE target_audience = 'customer' AND user_id = ?").run(req.authUser.id);
    deleted = info.changes;
  } else if (ids.length > 0) {
    const placeholders = ids.map(() => "?").join(",");
    const info = audience === "admin" ? db.prepare(`DELETE FROM notifications WHERE target_audience = 'admin' AND id IN (${placeholders})`).run(...ids) : db.prepare(
      `DELETE FROM notifications WHERE target_audience = 'customer' AND user_id = ? AND id IN (${placeholders})`
    ).run(req.authUser.id, ...ids);
    deleted = info.changes;
  }
  res.json({ ok: true, deleted });
});
storeRouter.delete("/notifications/:id", requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid notification ID." });
  }
  const requestedAdmin = req.query.audience === "admin";
  if (requestedAdmin && req.authUser.role === "Customer") {
    return res.status(403).json({ error: "Not authorized to delete admin notifications." });
  }
  const audience = requestedAdmin && req.authUser.role !== "Customer" ? "admin" : "customer";
  const info = audience === "admin" ? db.prepare("DELETE FROM notifications WHERE id = ? AND target_audience = 'admin'").run(id) : db.prepare("DELETE FROM notifications WHERE id = ? AND target_audience = 'customer' AND user_id = ?").run(id, req.authUser.id);
  if (info.changes === 0) {
    return res.status(404).json({ error: "Notification not found." });
  }
  res.json({ ok: true, deleted: info.changes });
});
storeRouter.get("/push/vapid-public-key", (_req, res) => {
  try {
    res.json({ publicKey: getVapidPublicKey() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : "Unable to load VAPID key." });
  }
});
storeRouter.post("/push/subscribe", (req, res) => {
  const endpoint = typeof req.body?.subscription?.endpoint === "string" ? req.body.subscription.endpoint.trim() : "";
  const p256dh = typeof req.body?.subscription?.keys?.p256dh === "string" ? req.body.subscription.keys.p256dh.trim() : "";
  const auth = typeof req.body?.subscription?.keys?.auth === "string" ? req.body.subscription.keys.auth.trim() : "";
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "https:") {
      return res.status(400).json({ error: "Invalid push subscription endpoint protocol." });
    }
  } catch {
    return res.status(400).json({ error: "Invalid push subscription endpoint URL." });
  }
  if (!p256dh || !auth) {
    return res.status(400).json({ error: "Push subscription keys are required." });
  }
  const authUser = optionalAuth(req);
  const requestedAudience = req.body?.audience;
  let resolvedAudience = "customer";
  if (requestedAudience === "admin" && authUser && (authUser.role === "Super Admin" || authUser.role === "Admin")) {
    resolvedAudience = "admin";
  } else if (requestedAudience === "staff" && authUser && ["Staff", "Sales Staff", "Inventory Staff", "Payment Staff", "Super Admin", "Admin"].includes(authUser.role)) {
    resolvedAudience = "staff";
  }
  const orderNumber = sanitizeText(req.body?.orderNumber, 40).toUpperCase();
  upsertPushSubscription({
    endpoint,
    p256dh,
    auth,
    audience: resolvedAudience,
    userId: authUser?.id ?? null,
    orderNumber,
    userAgent: req.get("user-agent") || ""
  });
  res.status(201).json({ ok: true, audience: resolvedAudience });
});
storeRouter.post("/push/unsubscribe", (req, res) => {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint.trim() : "";
  if (!endpoint) {
    return res.status(400).json({ error: "Subscription endpoint is required." });
  }
  removePushSubscription(endpoint);
  res.json({ ok: true });
});
storeRouter.post("/push/test", async (req, res) => {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint.trim() : "";
  if (!endpoint) {
    return res.status(400).json({ error: "Push endpoint is required." });
  }
  const authUser = optionalAuth(req);
  const requestedAudience = req.body?.audience;
  let resolvedAudience = "customer";
  if (requestedAudience === "admin" && authUser && (authUser.role === "Super Admin" || authUser.role === "Admin")) {
    resolvedAudience = "admin";
  } else if (requestedAudience === "staff" && authUser && ["Staff", "Sales Staff", "Inventory Staff", "Payment Staff", "Super Admin", "Admin"].includes(authUser.role)) {
    resolvedAudience = "staff";
  }
  const outcome = await sendPushTestToEndpoint(endpoint, resolvedAudience);
  if (outcome.sent === 0) {
    return res.status(400).json({ error: "Could not deliver test push to this subscription." });
  }
  res.json({ ok: true, ...outcome });
});

// src/server/routes-admin.ts
import crypto5 from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";
import { Router as Router3 } from "express";
function resolveSafeImageUrl(raw, fallback = "") {
  const val = sanitizeText(raw, 15e5);
  if (!val) return fallback;
  if (val.startsWith("/src/assets/images/") || val.startsWith("/uploads/products/")) {
    return val;
  }
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(val)) {
    return val.replace(/\s+/g, "");
  }
  if (isValidHttpUrl(val)) {
    return val;
  }
  return fallback;
}
var adminRouter = Router3();
adminRouter.use(requireAuth);
adminRouter.use((req, res, next) => {
  if (!req.authUser || req.authUser.role !== "Super Admin" && req.authUser.role !== "Admin") {
    return res.status(403).json({
      error: "Restricted to Store Admin only. Use the Staff Portal for staff operations."
    });
  }
  next();
});
function logAudit(req, action, entityType, entityId, details = {}) {
  db.prepare(
    `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id, details_json, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    req.authUser.id,
    req.authUser.email,
    req.authUser.role,
    action,
    entityType,
    entityId,
    JSON.stringify(details),
    req.ip || ""
  );
}
adminRouter.get("/overview", requirePermission("dashboard.view"), (_req, res) => {
  const revenueRow = db.prepare("SELECT COALESCE(SUM(amount_centavos), 0) as total FROM payments WHERE status = 'Paid'").get();
  const totalOrders = db.prepare("SELECT COUNT(*) as c FROM orders").get().c;
  const totalCustomers = db.prepare("SELECT COUNT(*) as c FROM user_roles WHERE role = 'Customer'").get().c;
  const totalProducts = db.prepare("SELECT COUNT(*) as c FROM products").get().c;
  const totalUnitsSold = db.prepare(
    "SELECT COALESCE(SUM(oi.quantity), 0) as qty FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.payment_status = 'Paid'"
  ).get().qty;
  const pendingOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE order_status IN ('Pending Payment', 'Processing', 'Preparing Order')").get().c;
  const pendingPayments = db.prepare("SELECT COUNT(*) as c FROM payments WHERE status = 'Pending'").get().c;
  const successfulPayments = db.prepare("SELECT COUNT(*) as c FROM payments WHERE status = 'Paid'").get().c;
  const failedPayments = db.prepare("SELECT COUNT(*) as c FROM payments WHERE status = 'Failed'").get().c;
  const lowStockProducts = db.prepare("SELECT COUNT(*) as c FROM inventory WHERE stock_qty <= low_stock_threshold").get().c;
  const dailySales = db.prepare(
    `SELECT strftime('%Y-%m-%d', created_at) as period,
              COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END), 0) as revenue_centavos,
              COUNT(*) as order_count
       FROM orders
       GROUP BY strftime('%Y-%m-%d', created_at)
       ORDER BY period ASC
       LIMIT 30`
  ).all();
  const weeklySales = db.prepare(
    `SELECT strftime('%Y-W%W', created_at) as period,
              COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END), 0) as revenue_centavos,
              COUNT(*) as order_count
       FROM orders
       GROUP BY strftime('%Y-W%W', created_at)
       ORDER BY period ASC
       LIMIT 16`
  ).all();
  const monthlySales = db.prepare(
    `SELECT strftime('%Y-%m', created_at) as period,
              COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END), 0) as revenue_centavos,
              COUNT(*) as order_count
       FROM orders
       GROUP BY strftime('%Y-%m', created_at)
       ORDER BY period ASC
       LIMIT 12`
  ).all();
  const yearlySales = db.prepare(
    `SELECT strftime('%Y', created_at) as period,
              COALESCE(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END), 0) as revenue_centavos,
              COUNT(*) as order_count
       FROM orders
       GROUP BY strftime('%Y', created_at)
       ORDER BY period ASC`
  ).all();
  const recentOrders = db.prepare(
    `SELECT id, order_number, customer_name, total_centavos, payment_status, order_status, is_simulated, created_at
       FROM orders ORDER BY created_at DESC, id DESC LIMIT 8`
  ).all();
  const recentPayments = db.prepare(
    `SELECT p.id, p.transaction_ref, p.payment_method, p.amount_centavos, p.status, p.is_simulated, p.created_at, o.order_number, o.customer_name
       FROM payments p JOIN orders o ON o.id = p.order_id
       ORDER BY p.created_at DESC, p.id DESC LIMIT 8`
  ).all();
  const topProducts = db.prepare(
    `SELECT oi.product_name, oi.sku, SUM(oi.quantity) as units_sold, SUM(oi.line_total_centavos) as revenue_centavos
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       WHERE o.payment_status = 'Paid'
       GROUP BY oi.product_id
       ORDER BY units_sold DESC
       LIMIT 6`
  ).all();
  const inventoryAlerts = db.prepare(
    `SELECT p.id, p.sku, p.name, i.stock_qty, i.low_stock_threshold, p.status
       FROM inventory i JOIN products p ON p.id = i.product_id
       WHERE i.stock_qty <= i.low_stock_threshold
       ORDER BY i.stock_qty ASC`
  ).all();
  res.json({
    kpis: {
      totalRevenueCentavos: revenueRow.total,
      totalOrders,
      totalCustomers,
      totalProducts,
      totalUnitsSold,
      pendingOrders,
      pendingPayments,
      successfulPayments,
      failedPayments,
      lowStockProducts
    },
    charts: { dailySales, weeklySales, monthlySales, yearlySales },
    recentOrders,
    recentPayments,
    topProducts,
    inventoryAlerts
  });
});
function parseCategoryIds(body) {
  const rawList = Array.isArray(body?.categoryIds) ? body.categoryIds : body?.categoryId !== void 0 && body?.categoryId !== null ? [body.categoryId] : [];
  const unique = [];
  for (const item of rawList) {
    const id = Number(item);
    if (Number.isInteger(id) && id > 0 && !unique.includes(id)) {
      unique.push(id);
    }
  }
  return unique;
}
adminRouter.get("/products", requirePermission("products.manage"), (_req, res) => {
  const rows = db.prepare(
    `SELECT p.*, b.name as brand_name, c.name as category_name, c.parent_group,
              i.stock_qty, i.low_stock_threshold,
              (SELECT image_url FROM product_images WHERE product_id = p.id ORDER BY is_primary DESC, sort_order ASC, id DESC LIMIT 1) as primary_image
       FROM products p
       JOIN brands b ON b.id = p.brand_id
       JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory i ON i.product_id = p.id
       ORDER BY p.id DESC`
  ).all();
  if (rows.length === 0) {
    return res.json([]);
  }
  const ids = rows.map((r) => Number(r.id));
  const placeholders = ids.map(() => "?").join(",");
  const catLinks = db.prepare(
    `SELECT pc.product_id, c.id, c.name, c.slug, c.parent_group
       FROM product_categories pc
       JOIN categories c ON c.id = pc.category_id
       WHERE pc.product_id IN (${placeholders})
       ORDER BY c.display_order ASC, c.id ASC`
  ).all(...ids);
  const enriched = rows.map((r) => {
    const pid = Number(r.id);
    const cats = catLinks.filter((cl) => cl.product_id === pid).map(({ id, name, slug, parent_group }) => ({ id, name, slug, parent_group }));
    return {
      ...r,
      category_ids: cats.length > 0 ? cats.map((c) => c.id) : [Number(r.category_id)],
      category_name: cats.length > 0 ? cats.map((c) => c.name).join(", ") : String(r.category_name),
      categories: cats
    };
  });
  res.json(enriched);
});
adminRouter.post("/products", requirePermission("products.manage"), (req, res) => {
  const name = sanitizeText(req.body?.name, 160);
  const sku = sanitizeText(req.body?.sku, 60).toUpperCase();
  const brandId = Number(req.body?.brandId);
  const categoryIds = parseCategoryIds(req.body);
  const model = sanitizeText(req.body?.model, 100);
  const description = sanitizeText(req.body?.description, 2e3);
  const priceCentavos = Math.round(Number(req.body?.pricePeso || 0) * 100);
  const salePriceCentavos = req.body?.salePricePeso ? Math.round(Number(req.body.salePricePeso) * 100) : null;
  const warrantyInfo = sanitizeText(req.body?.warrantyInfo, 160) || "1 Year Local Warranty";
  const status = ["Active", "Inactive", "Out of Stock"].includes(req.body?.status) ? req.body.status : "Active";
  const stockQty = Math.max(0, Math.floor(Number(req.body?.stockQty) || 0));
  const isFeatured = req.body?.isFeatured ? 1 : 0;
  const imageUrl = resolveSafeImageUrl(
    req.body?.imageUrl,
    "/src/assets/images/pc_chassis_airflow_1796350821547.jpg"
  );
  const specsObj = typeof req.body?.specs === "object" && req.body.specs ? req.body.specs : {};
  if (!name || !sku || !brandId || categoryIds.length === 0 || priceCentavos <= 0) {
    return res.status(400).json({ error: "Name, SKU, brand, at least one category, and positive price are required." });
  }
  const catPlaceholders = categoryIds.map(() => "?").join(",");
  const validCats = db.prepare(`SELECT id FROM categories WHERE id IN (${catPlaceholders})`).all(...categoryIds);
  if (validCats.length !== categoryIds.length) {
    return res.status(400).json({ error: "Please select valid store categories." });
  }
  const categoryId = categoryIds[0];
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${crypto5.randomBytes(2).toString("hex")}`;
  try {
    const pid = db.transaction(() => {
      const info = db.prepare(
        `INSERT INTO products (
             sku, name, slug, brand_id, category_id, model, description,
             specs_json, price_centavos, sale_price_centavos, warranty_info,
             status, is_featured, is_new_arrival
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).run(
        sku,
        name,
        slug,
        brandId,
        categoryId,
        model,
        description,
        JSON.stringify(specsObj),
        priceCentavos,
        salePriceCentavos,
        warrantyInfo,
        stockQty === 0 && status === "Active" ? "Out of Stock" : status,
        isFeatured
      );
      const newId = Number(info.lastInsertRowid);
      const insertProdCat = db.prepare(
        "INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)"
      );
      for (const cid of categoryIds) {
        insertProdCat.run(newId, cid);
      }
      db.prepare("INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)").run(
        newId,
        imageUrl,
        name
      );
      db.prepare("INSERT INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)").run(
        newId,
        stockQty
      );
      db.prepare(
        `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
         VALUES (?, 0, ?, ?, 'Initial Product Creation', ?)`
      ).run(newId, stockQty, stockQty, req.authUser.id);
      return newId;
    })();
    checkpointDatabase();
    logAudit(req, "CREATE_PRODUCT", "products", String(pid), { sku, name, categoryIds });
    emitLiveSync(["products", "inventory"], { source: "admin", productId: pid });
    res.status(201).json({ id: pid, sku, slug, imageUrl, message: "Product created." });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "SKU or slug conflict." });
  }
});
adminRouter.put("/products/:id", requirePermission("products.manage"), (req, res) => {
  const pid = Number(req.params.id);
  const name = sanitizeText(req.body?.name, 160);
  const sku = sanitizeText(req.body?.sku, 60).toUpperCase();
  const brandId = Number(req.body?.brandId);
  const categoryIds = parseCategoryIds(req.body);
  const model = sanitizeText(req.body?.model, 100);
  const description = sanitizeText(req.body?.description, 2e3);
  const priceCentavos = Math.round(Number(req.body?.pricePeso || 0) * 100);
  const salePriceCentavos = req.body?.salePricePeso ? Math.round(Number(req.body.salePricePeso) * 100) : null;
  const warrantyInfo = sanitizeText(req.body?.warrantyInfo, 160);
  const status = ["Active", "Inactive", "Out of Stock"].includes(req.body?.status) ? req.body.status : "Active";
  const isFeatured = req.body?.isFeatured ? 1 : 0;
  const imageUrl = resolveSafeImageUrl(req.body?.imageUrl, "");
  const hasStockQty = req.body?.stockQty !== void 0 && req.body?.stockQty !== null && req.body?.stockQty !== "";
  const parsedStockQty = hasStockQty ? Math.floor(Number(req.body.stockQty)) : null;
  if (!name || !sku || !brandId || categoryIds.length === 0 || priceCentavos <= 0) {
    return res.status(400).json({ error: "Valid name, SKU, brand, at least one category, and positive price are required." });
  }
  const catPlaceholders = categoryIds.map(() => "?").join(",");
  const validCats = db.prepare(`SELECT id FROM categories WHERE id IN (${catPlaceholders})`).all(...categoryIds);
  if (validCats.length !== categoryIds.length) {
    return res.status(400).json({ error: "Please select valid store categories." });
  }
  const categoryId = categoryIds[0];
  if (hasStockQty && (parsedStockQty === null || !Number.isFinite(parsedStockQty) || parsedStockQty < 0)) {
    return res.status(400).json({ error: "Stock quantity must be 0 or higher." });
  }
  let existing = Number.isInteger(pid) && pid > 0 ? db.prepare("SELECT id FROM products WHERE id = ?").get(pid) : void 0;
  if (!existing) {
    existing = db.prepare("SELECT id FROM products WHERE UPPER(sku) = UPPER(?) LIMIT 1").get(sku);
  }
  const effectiveStatus = hasStockQty && parsedStockQty !== null ? parsedStockQty === 0 && status === "Active" ? "Out of Stock" : parsedStockQty > 0 && status === "Out of Stock" ? "Active" : status : status;
  let targetPid = existing?.id || 0;
  try {
    db.transaction(() => {
      if (targetPid > 0) {
        db.prepare(
          `UPDATE products SET sku = ?, name = ?, brand_id = ?, category_id = ?, model = ?, description = ?,
           price_centavos = ?, sale_price_centavos = ?, warranty_info = ?, status = ?, is_featured = ?,
           updated_at = datetime('now') WHERE id = ?`
        ).run(
          sku,
          name,
          brandId,
          categoryId,
          model,
          description,
          priceCentavos,
          salePriceCentavos,
          warrantyInfo,
          effectiveStatus,
          isFeatured,
          targetPid
        );
      } else {
        const slugBase = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "product";
        const slug = `${slugBase}-${crypto5.randomBytes(2).toString("hex")}`;
        const info = db.prepare(
          `INSERT INTO products (sku, name, slug, brand_id, category_id, model, description, price_centavos, sale_price_centavos, warranty_info, status, is_featured)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          sku,
          name,
          slug,
          brandId,
          categoryId,
          model,
          description,
          priceCentavos,
          salePriceCentavos,
          warrantyInfo,
          effectiveStatus,
          isFeatured
        );
        targetPid = Number(info.lastInsertRowid);
      }
      db.prepare("DELETE FROM product_categories WHERE product_id = ?").run(targetPid);
      const insertProdCat = db.prepare(
        "INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)"
      );
      for (const cid of categoryIds) {
        insertProdCat.run(targetPid, cid);
      }
      if (hasStockQty && parsedStockQty !== null) {
        const inv = db.prepare("SELECT stock_qty FROM inventory WHERE product_id = ?").get(targetPid);
        if (!inv) {
          db.prepare("INSERT INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)").run(
            targetPid,
            parsedStockQty
          );
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
             VALUES (?, 0, ?, ?, 'Direct Stock Update', ?)`
          ).run(targetPid, parsedStockQty, parsedStockQty, req.authUser.id);
        } else if (inv.stock_qty !== parsedStockQty) {
          db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = datetime('now') WHERE product_id = ?").run(
            parsedStockQty,
            targetPid
          );
          db.prepare(
            `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
             VALUES (?, ?, ?, ?, 'Direct Stock Update', ?)`
          ).run(targetPid, inv.stock_qty, parsedStockQty, parsedStockQty - inv.stock_qty, req.authUser.id);
        }
      }
      if (imageUrl) {
        const upd = db.prepare("UPDATE product_images SET image_url = ?, alt_text = ? WHERE product_id = ? AND is_primary = 1").run(imageUrl, name, targetPid);
        if (upd.changes === 0) {
          const existingImg = db.prepare("SELECT id FROM product_images WHERE product_id = ? ORDER BY sort_order ASC, id ASC LIMIT 1").get(targetPid);
          if (existingImg) {
            db.prepare("UPDATE product_images SET image_url = ?, alt_text = ?, is_primary = 1 WHERE id = ?").run(
              imageUrl,
              name,
              existingImg.id
            );
          } else {
            db.prepare(
              "INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)"
            ).run(targetPid, imageUrl, name);
          }
        }
      }
    })();
    checkpointDatabase();
    logAudit(req, "UPDATE_PRODUCT", "products", String(targetPid), {
      sku,
      status: effectiveStatus,
      stockQty: parsedStockQty,
      imageUpdated: Boolean(imageUrl)
    });
    emitLiveSync(["products", "inventory"], { source: "admin", productId: targetPid });
    res.json({ id: targetPid, sku, message: "Product updated.", imageUrl });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Unable to update product." });
  }
});
adminRouter.patch("/products/:id/featured", requirePermission("products.manage"), (req, res) => {
  const pid = Number(req.params.id);
  const skuInput = sanitizeText(req.body?.sku, 60).toUpperCase();
  const isFeatured = req.body?.isFeatured ? 1 : 0;
  let existing = Number.isInteger(pid) && pid > 0 ? db.prepare("SELECT id, sku FROM products WHERE id = ?").get(pid) : void 0;
  if (!existing && skuInput) {
    existing = db.prepare("SELECT id, sku FROM products WHERE UPPER(sku) = UPPER(?) LIMIT 1").get(skuInput);
  }
  if (!existing) {
    return res.status(404).json({ error: "Product not found." });
  }
  db.prepare(`UPDATE products SET is_featured = ?, updated_at = datetime('now') WHERE id = ?`).run(
    isFeatured,
    existing.id
  );
  checkpointDatabase();
  logAudit(req, "UPDATE_PRODUCT_FEATURED", "products", String(existing.id), {
    sku: existing.sku,
    isFeatured: Boolean(isFeatured)
  });
  emitLiveSync(["products"], { source: "admin", productId: existing.id });
  res.json({
    id: existing.id,
    sku: existing.sku,
    isFeatured: Boolean(isFeatured),
    message: isFeatured ? "Product marked as Featured." : "Product removed from Featured."
  });
});
adminRouter.post("/products/restore", requirePermission("products.manage"), (req, res) => {
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  if (rawItems.length === 0) {
    return res.json({ restoredCount: 0, healedCount: 0 });
  }
  const defaultBrand = db.prepare("SELECT id FROM brands ORDER BY id ASC LIMIT 1").get();
  const defaultCategory = db.prepare("SELECT id FROM categories ORDER BY display_order ASC, id ASC LIMIT 1").get();
  const fallbackBrandId = defaultBrand?.id || 1;
  const fallbackCategoryId = defaultCategory?.id || 1;
  const isLocalUploadMissing = (imgUrl) => {
    const clean = String(imgUrl || "").trim();
    if (!clean) return true;
    if (!clean.startsWith("/uploads/products/")) return false;
    const fileName = clean.slice("/uploads/products/".length);
    if (!/^[A-Za-z0-9._-]+$/.test(fileName)) return true;
    const diskPath = path4.join(getUploadsRootDir(), "products", fileName);
    if (fs4.existsSync(diskPath)) return false;
    const inDb = db.prepare("SELECT 1 FROM uploaded_assets WHERE filename = ? LIMIT 1").get(fileName);
    return !inDb;
  };
  let restoredCount = 0;
  let healedCount = 0;
  db.transaction(() => {
    for (const raw of rawItems.slice(0, 150)) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw;
      const sku = sanitizeText(item.sku, 60).toUpperCase();
      const name = sanitizeText(item.name, 160);
      if (!sku || !name) continue;
      const candidateImage = resolveSafeImageUrl(item.primaryImageUrl ?? item.imageUrl, "");
      const requestedId = Number(item.id ?? item.productId);
      const existing = Number.isInteger(requestedId) && requestedId > 0 ? db.prepare("SELECT id, sku FROM products WHERE id = ? OR UPPER(sku) = UPPER(?) LIMIT 1").get(requestedId, sku) : db.prepare("SELECT id, sku FROM products WHERE UPPER(sku) = UPPER(?) LIMIT 1").get(sku);
      if (existing) {
        if (item.syncStock === true) {
          const targetStock = Math.max(0, Math.round(Number(item.stockQty ?? item.stock_qty ?? 0)));
          const statusRaw2 = String(item.status || (targetStock <= 0 ? "Out of Stock" : "Active"));
          const targetStatus = ["Active", "Inactive", "Out of Stock"].includes(statusRaw2) ? statusRaw2 : targetStock <= 0 ? "Out of Stock" : "Active";
          const curInv = db.prepare("SELECT stock_qty FROM inventory WHERE product_id = ?").get(existing.id);
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          if (curInv && curInv.stock_qty !== targetStock) {
            db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?").run(
              targetStock,
              nowIso,
              existing.id
            );
            healedCount += 1;
          }
          const targetFeatured = item.isFeatured || item.is_featured === 1 ? 1 : 0;
          const curProd = db.prepare(
            "SELECT name, brand_id, category_id, model, description, warranty_info, price_centavos, sale_price_centavos, status, is_featured FROM products WHERE id = ?"
          ).get(existing.id);
          if (curProd) {
            const reqBrandId = Number(item.brandId ?? item.brand_id);
            const brandValid = Number.isInteger(reqBrandId) && reqBrandId > 0 && Boolean(db.prepare("SELECT id FROM brands WHERE id = ?").get(reqBrandId));
            const nextBrandId = brandValid ? reqBrandId : curProd.brand_id;
            const parsedCats2 = parseCategoryIds({
              categoryId: item.categoryId ?? item.category_id,
              categoryIds: item.categoryIds ?? item.category_ids
            }).filter((cid) => Boolean(db.prepare("SELECT id FROM categories WHERE id = ?").get(cid)));
            const nextCategoryId = parsedCats2.length > 0 ? parsedCats2[0] : curProd.category_id;
            const nextPriceRaw = Number(item.priceCentavos ?? item.price_centavos ?? 0);
            const nextPrice = Number.isFinite(nextPriceRaw) && nextPriceRaw >= 100 ? Math.round(nextPriceRaw) : curProd.price_centavos;
            const nextSaleRaw = item.salePriceCentavos ?? item.sale_price_centavos;
            const nextSalePrice = nextSaleRaw !== void 0 ? nextSaleRaw !== null && Number(nextSaleRaw) > 0 ? Math.round(Number(nextSaleRaw)) : null : curProd.sale_price_centavos;
            const nextModel = item.model !== void 0 ? sanitizeText(item.model, 100) : curProd.model;
            const nextDesc = item.description !== void 0 ? sanitizeText(item.description, 2e3) : curProd.description;
            const rawWarranty = item.warrantyInfo ?? item.warranty_info;
            const nextWarranty = rawWarranty !== void 0 ? sanitizeText(rawWarranty, 160) || curProd.warranty_info : curProd.warranty_info;
            if (curProd.name !== name || curProd.brand_id !== nextBrandId || curProd.category_id !== nextCategoryId || curProd.model !== nextModel || curProd.description !== nextDesc || curProd.warranty_info !== nextWarranty || curProd.price_centavos !== nextPrice || curProd.sale_price_centavos !== nextSalePrice || curProd.status !== targetStatus || curProd.is_featured !== targetFeatured) {
              db.prepare(
                `UPDATE products
                 SET name = ?, brand_id = ?, category_id = ?, model = ?, description = ?,
                     warranty_info = ?, price_centavos = ?, sale_price_centavos = ?,
                     status = ?, is_featured = ?, updated_at = ?
                 WHERE id = ?`
              ).run(
                name,
                nextBrandId,
                nextCategoryId,
                nextModel,
                nextDesc,
                nextWarranty,
                nextPrice,
                nextSalePrice,
                targetStatus,
                targetFeatured,
                nowIso,
                existing.id
              );
              healedCount += 1;
            }
            if (parsedCats2.length > 0) {
              const curCatRows = db.prepare("SELECT category_id FROM product_categories WHERE product_id = ? ORDER BY category_id ASC").all(existing.id);
              const curCatSet = curCatRows.map((r) => r.category_id).join(",");
              const nextCatSet = [...new Set(parsedCats2)].sort((a, b) => a - b).join(",");
              if (curCatSet !== nextCatSet) {
                db.prepare("DELETE FROM product_categories WHERE product_id = ?").run(existing.id);
                const insCat = db.prepare(
                  "INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)"
                );
                for (const cid of parsedCats2) {
                  insCat.run(existing.id, cid);
                }
                healedCount += 1;
              }
            }
          }
        }
        if (candidateImage) {
          const curImg = db.prepare("SELECT id, image_url FROM product_images WHERE product_id = ? ORDER BY is_primary DESC, sort_order ASC, id DESC LIMIT 1").get(existing.id);
          if (!curImg) {
            db.prepare(
              "INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)"
            ).run(existing.id, candidateImage, name);
            healedCount += 1;
          } else if (item.syncStock === true && curImg.image_url !== candidateImage && !candidateImage.startsWith("/uploads/") || isLocalUploadMissing(curImg.image_url) && curImg.image_url !== candidateImage) {
            db.prepare("UPDATE product_images SET image_url = ?, alt_text = ?, is_primary = 1 WHERE id = ?").run(
              candidateImage,
              name,
              curImg.id
            );
            healedCount += 1;
          }
        }
        continue;
      }
      const requestedBrandId = Number(item.brandId ?? item.brand_id);
      const brandExists = Number.isInteger(requestedBrandId) && requestedBrandId > 0 ? db.prepare("SELECT id FROM brands WHERE id = ?").get(requestedBrandId) : null;
      const brandId = brandExists ? requestedBrandId : fallbackBrandId;
      const parsedCats = parseCategoryIds({
        categoryId: item.categoryId ?? item.category_id,
        categoryIds: item.categoryIds ?? item.category_ids
      }).filter((cid) => Boolean(db.prepare("SELECT id FROM categories WHERE id = ?").get(cid)));
      const effectiveCatIds = parsedCats.length > 0 ? parsedCats : [fallbackCategoryId];
      const categoryId = effectiveCatIds[0];
      const priceCentavos = Math.max(100, Math.round(Number(item.priceCentavos ?? item.price_centavos ?? 0)));
      const saleRaw = item.salePriceCentavos ?? item.sale_price_centavos;
      const salePriceCentavos = saleRaw !== null && saleRaw !== void 0 && Number(saleRaw) > 0 ? Math.round(Number(saleRaw)) : null;
      const stockQty = Math.max(0, Math.round(Number(item.stockQty ?? item.stock_qty ?? 0)));
      const statusRaw = String(item.status || "Active");
      const status = ["Active", "Inactive", "Out of Stock"].includes(statusRaw) ? statusRaw : "Active";
      const isFeatured = item.isFeatured || item.is_featured === 1 ? 1 : 0;
      const model = sanitizeText(item.model, 100);
      const description = sanitizeText(item.description, 2e3);
      const warrantyInfo = sanitizeText(item.warrantyInfo ?? item.warranty_info, 160) || "1 Year Local Warranty";
      const baseSlug = sanitizeText(item.slug, 140).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${crypto5.randomBytes(2).toString("hex")}`;
      let slug = baseSlug;
      let suffix = 1;
      while (db.prepare("SELECT id FROM products WHERE slug = ?").get(slug)) {
        slug = `${baseSlug.slice(0, 120)}-${suffix++}`;
      }
      const info = db.prepare(
        `INSERT INTO products (
             sku, name, slug, brand_id, category_id, model, description,
             specs_json, price_centavos, sale_price_centavos, warranty_info,
             status, is_featured, is_new_arrival
           ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, 1)`
      ).run(
        sku,
        name,
        slug,
        brandId,
        categoryId,
        model,
        description,
        priceCentavos,
        salePriceCentavos,
        warrantyInfo,
        status,
        isFeatured
      );
      const newId = Number(info.lastInsertRowid);
      const insertCat = db.prepare("INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)");
      for (const cid of effectiveCatIds) {
        insertCat.run(newId, cid);
      }
      db.prepare("INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)").run(
        newId,
        candidateImage || "/src/assets/images/pc_chassis_airflow_1796350821547.jpg",
        name
      );
      db.prepare("INSERT INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)").run(
        newId,
        stockQty
      );
      restoredCount += 1;
    }
  })();
  if (restoredCount > 0 || healedCount > 0) {
    checkpointDatabase();
    emitLiveSync(["products", "inventory"], { source: "admin" });
  }
  res.json({ restoredCount, healedCount });
});
adminRouter.post("/upload-image", requirePermission("products.manage"), (req, res) => {
  const dataUrl = typeof req.body?.dataUrl === "string" ? req.body.dataUrl.trim() : "";
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif)(?:;charset=[^;]+)?;base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    return res.status(400).json({
      error: "Invalid image format. Please upload a PNG, JPG, WEBP, or GIF file."
    });
  }
  const rawExt = match[1].toLowerCase();
  const ext = rawExt === "jpeg" ? "jpg" : rawExt;
  const mimeType = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
  const cleanedBase64 = match[2].replace(/\s+/g, "");
  const buffer = Buffer.from(cleanedBase64, "base64");
  const maxBytes = 5 * 1024 * 1024;
  if (buffer.length === 0 || buffer.length > maxBytes) {
    return res.status(400).json({
      error: "Image file size must be under 5 MB."
    });
  }
  const inlineDataUrl = `data:${mimeType};base64,${cleanedBase64}`;
  const fileName = `${crypto5.randomBytes(12).toString("hex")}.${ext}`;
  const useInline = IS_VERCEL || inlineDataUrl.length <= 45e4;
  if (!IS_VERCEL) {
    try {
      const uploadDir = path4.join(getUploadsRootDir(), "products");
      fs4.mkdirSync(uploadDir, { recursive: true });
      const resolvedPath = path4.resolve(uploadDir, fileName);
      if (!resolvedPath.startsWith(uploadDir + path4.sep)) {
        return res.status(400).json({ error: "Invalid upload destination." });
      }
      fs4.writeFileSync(resolvedPath, buffer);
    } catch {
    }
  }
  if (!useInline || !IS_VERCEL) {
    db.prepare(
      "INSERT OR REPLACE INTO uploaded_assets (filename, mime_type, data) VALUES (?, ?, ?)"
    ).run(fileName, mimeType, buffer);
    checkpointDatabase();
  }
  const imageUrl = useInline ? inlineDataUrl : `/uploads/products/${fileName}`;
  logAudit(req, "UPLOAD_PRODUCT_IMAGE", "product_images", fileName, {
    bytes: buffer.length,
    inline: useInline
  });
  res.status(201).json({ imageUrl });
});
adminRouter.delete("/products/:id", requirePermission("products.manage"), (req, res) => {
  const pid = Number(req.params.id);
  const existing = db.prepare("SELECT id, sku, slug FROM products WHERE id = ?").get(pid);
  if (!existing) {
    return res.status(404).json({ error: "Product not found." });
  }
  const hasOrderItems = db.prepare("SELECT id FROM order_items WHERE product_id = ? LIMIT 1").get(pid);
  if (hasOrderItems) {
    db.prepare("UPDATE products SET status = 'Inactive', updated_at = datetime('now') WHERE id = ?").run(pid);
    checkpointDatabase();
    logAudit(req, "ARCHIVE_PRODUCT", "products", String(pid));
    emitLiveSync(["products", "inventory"], { source: "admin", productId: pid });
    return res.json({
      id: pid,
      sku: existing.sku,
      archived: true,
      message: "Product had historical orders and was marked Inactive."
    });
  }
  db.prepare("DELETE FROM products WHERE id = ?").run(pid);
  checkpointDatabase();
  logAudit(req, "DELETE_PRODUCT", "products", String(pid));
  emitLiveSync(["products", "inventory"], { source: "admin", productId: pid });
  res.json({ id: pid, sku: existing.sku, archived: false, message: "Product deleted." });
});
adminRouter.post("/brands", requirePermission("products.manage"), (req, res) => {
  const name = sanitizeText(req.body?.name, 80);
  const country = sanitizeText(req.body?.country, 60);
  if (!name) return res.status(400).json({ error: "Brand name required." });
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  try {
    const info = db.prepare("INSERT INTO brands (name, slug, country) VALUES (?, ?, ?)").run(name, slug, country);
    logAudit(req, "CREATE_BRAND", "brands", String(info.lastInsertRowid), { name });
    emitLiveSync(["products"], { source: "admin" });
    res.status(201).json({ id: Number(info.lastInsertRowid), name, slug });
  } catch {
    res.status(409).json({ error: "Brand already exists." });
  }
});
var OFFICIAL_CATEGORY_GROUPS = [
  "LAPTOPS",
  "DESKTOP",
  "PARTS & OTHERS",
  "MONITORS & ACCESSORIES"
];
adminRouter.get("/categories", requirePermission("products.manage"), (_req, res) => {
  const rows = db.prepare(
    `SELECT c.*, COUNT(DISTINCT pc.product_id) as product_count
       FROM categories c
       LEFT JOIN product_categories pc ON pc.category_id = c.id
       GROUP BY c.id
       ORDER BY c.display_order ASC, c.id ASC`
  ).all();
  res.json(rows);
});
adminRouter.post("/categories", requirePermission("products.manage"), (req, res) => {
  const name = sanitizeText(req.body?.name, 80);
  const parentGroup = sanitizeText(req.body?.parentGroup, 60).toUpperCase();
  if (!name) {
    return res.status(400).json({ error: "Category name is required." });
  }
  if (!OFFICIAL_CATEGORY_GROUPS.includes(parentGroup)) {
    return res.status(400).json({ error: "Please select a valid category group." });
  }
  const dup = db.prepare("SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND parent_group = ?").get(name, parentGroup);
  if (dup) {
    return res.status(409).json({ error: "Category already exists in this group." });
  }
  const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "category";
  let slug = baseSlug;
  let suffix = 1;
  while (db.prepare("SELECT id FROM categories WHERE slug = ?").get(slug)) {
    slug = `${baseSlug}-${suffix++}`;
  }
  const maxOrderRow = db.prepare("SELECT COALESCE(MAX(display_order), 0) as maxOrder FROM categories WHERE parent_group = ?").get(parentGroup);
  const nextOrder = Number(maxOrderRow?.maxOrder || 0) + 1;
  const info = db.prepare("INSERT INTO categories (parent_group, name, slug, display_order) VALUES (?, ?, ?, ?)").run(parentGroup, name, slug, nextOrder);
  const newId = Number(info.lastInsertRowid);
  logAudit(req, "CREATE_CATEGORY", "categories", String(newId), { name, parentGroup });
  emitLiveSync(["products"], { source: "admin" });
  res.status(201).json({
    id: newId,
    parent_group: parentGroup,
    name,
    slug,
    display_order: nextOrder,
    product_count: 0
  });
});
adminRouter.put("/categories/:id", requirePermission("products.manage"), (req, res) => {
  const cid = Number(req.params.id);
  const name = sanitizeText(req.body?.name, 80);
  const parentGroup = sanitizeText(req.body?.parentGroup, 60).toUpperCase();
  if (!Number.isInteger(cid) || cid <= 0 || !name) {
    return res.status(400).json({ error: "Valid category ID and name are required." });
  }
  if (!OFFICIAL_CATEGORY_GROUPS.includes(parentGroup)) {
    return res.status(400).json({ error: "Please select a valid category group." });
  }
  const existing = db.prepare("SELECT * FROM categories WHERE id = ?").get(cid);
  if (!existing) {
    return res.status(404).json({ error: "Category not found." });
  }
  const dup = db.prepare("SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND parent_group = ? AND id != ?").get(name, parentGroup, cid);
  if (dup) {
    return res.status(409).json({ error: "Another category with this name already exists in this group." });
  }
  db.prepare("UPDATE categories SET parent_group = ?, name = ? WHERE id = ?").run(parentGroup, name, cid);
  logAudit(req, "UPDATE_CATEGORY", "categories", String(cid), { name, parentGroup });
  emitLiveSync(["products"], { source: "admin" });
  const updated = db.prepare(
    `SELECT c.*, COUNT(DISTINCT pc.product_id) as product_count
       FROM categories c
       LEFT JOIN product_categories pc ON pc.category_id = c.id
       WHERE c.id = ?
       GROUP BY c.id`
  ).get(cid);
  res.json(updated);
});
adminRouter.delete("/categories/:id", requirePermission("products.manage"), (req, res) => {
  const cid = Number(req.params.id);
  if (!Number.isInteger(cid) || cid <= 0) {
    return res.status(400).json({ error: "Invalid category ID." });
  }
  const existing = db.prepare("SELECT id, name FROM categories WHERE id = ?").get(cid);
  if (!existing) {
    return res.status(404).json({ error: "Category not found." });
  }
  const used = db.prepare(
    `SELECT COUNT(DISTINCT p_id) as cnt FROM (
         SELECT id as p_id FROM products WHERE category_id = ?
         UNION
         SELECT product_id as p_id FROM product_categories WHERE category_id = ?
       )`
  ).get(cid, cid);
  if (used.cnt > 0) {
    return res.status(400).json({
      error: `Cannot delete "${existing.name}" because ${used.cnt} product(s) still use it. Change their categories first.`
    });
  }
  db.prepare("DELETE FROM categories WHERE id = ?").run(cid);
  logAudit(req, "DELETE_CATEGORY", "categories", String(cid), { name: existing.name });
  emitLiveSync(["products"], { source: "admin" });
  res.json({ message: "Category deleted." });
});
adminRouter.get("/inventory", requirePermission("inventory.manage"), (_req, res) => {
  const stockList = db.prepare(
    `SELECT p.id, p.sku, p.name, p.slug, p.brand_id, p.category_id, p.model, p.description, p.warranty_info,
              p.price_centavos, p.sale_price_centavos, p.status, p.is_featured,
              (SELECT image_url FROM product_images WHERE product_id = p.id ORDER BY is_primary DESC, sort_order ASC, id DESC LIMIT 1) as primary_image,
              COALESCE(NULLIF((SELECT GROUP_CONCAT(c2.name, ', ') FROM product_categories pc JOIN categories c2 ON c2.id = pc.category_id WHERE pc.product_id = p.id), ''), c.name) as category_name,
              b.name as brand_name,
              i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location, i.updated_at
       FROM inventory i
       JOIN products p ON p.id = i.product_id
       JOIN categories c ON c.id = p.category_id
       JOIN brands b ON b.id = p.brand_id
       ORDER BY i.stock_qty ASC, p.name ASC`
  ).all();
  const logs = db.prepare(
    `SELECT l.*, p.name as product_name, p.sku, u.full_name as staff_name
       FROM inventory_logs l
       JOIN products p ON p.id = l.product_id
       LEFT JOIN users u ON u.id = l.staff_user_id
       ORDER BY l.created_at DESC, l.id DESC LIMIT 60`
  ).all();
  res.json({ stockList, logs });
});
function resolveOrHydrateProductForInventory(rawProductId, rawSku, fallbackProduct) {
  const numericId = Number(rawProductId);
  const skuUpper = sanitizeText(rawSku || fallbackProduct?.sku, 64).toUpperCase();
  let prod = Number.isInteger(numericId) && numericId > 0 ? db.prepare("SELECT id, name, status, sku FROM products WHERE id = ?").get(numericId) : void 0;
  if (!prod && skuUpper) {
    prod = db.prepare("SELECT id, name, status, sku FROM products WHERE UPPER(sku) = UPPER(?) LIMIT 1").get(skuUpper);
  }
  if (!prod && fallbackProduct && skuUpper) {
    const fbName = sanitizeText(fallbackProduct.name, 160);
    const fbPrice = Math.max(100, Math.round(Number(fallbackProduct.price_centavos ?? fallbackProduct.priceCentavos ?? 0)));
    if (fbName && fbPrice > 0) {
      const defaultBrand = db.prepare("SELECT id FROM brands ORDER BY id ASC LIMIT 1").get()?.id || 1;
      const defaultCat = db.prepare("SELECT id FROM categories ORDER BY id ASC LIMIT 1").get()?.id || 1;
      const reqBrand = Number(fallbackProduct.brand_id ?? fallbackProduct.brandId ?? defaultBrand);
      const reqCat = Number(fallbackProduct.category_id ?? fallbackProduct.categoryId ?? defaultCat);
      const brandExists = db.prepare("SELECT id FROM brands WHERE id = ?").get(reqBrand);
      const catExists = db.prepare("SELECT id FROM categories WHERE id = ?").get(reqCat);
      const brandId = brandExists?.id || defaultBrand;
      const categoryId = catExists?.id || defaultCat;
      const slugBase = sanitizeText(fallbackProduct.slug, 140) || fbName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "product";
      const slug = `${slugBase}-${crypto5.randomBytes(2).toString("hex")}`;
      const rawStatus = String(fallbackProduct.status || "Active");
      const fbStatus = ["Active", "Inactive", "Out of Stock"].includes(rawStatus) ? rawStatus : "Active";
      const fbSale = fallbackProduct.sale_price_centavos ?? fallbackProduct.salePriceCentavos;
      const saleCentavos = fbSale && Number(fbSale) > 0 ? Math.round(Number(fbSale)) : null;
      const fbStock = Math.max(0, Math.floor(Number(fallbackProduct.stock_qty ?? fallbackProduct.stockQty ?? 0)));
      const fbImg = resolveSafeImageUrl(fallbackProduct.primary_image ?? fallbackProduct.primaryImageUrl, "");
      const info = db.prepare(
        `INSERT INTO products (sku, name, slug, brand_id, category_id, model, description, price_centavos, sale_price_centavos, warranty_info, status, is_featured)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        skuUpper,
        fbName,
        slug,
        brandId,
        categoryId,
        sanitizeText(fallbackProduct.model, 100),
        sanitizeText(fallbackProduct.description, 2e3),
        fbPrice,
        saleCentavos,
        sanitizeText(fallbackProduct.warranty_info ?? fallbackProduct.warrantyInfo, 160),
        fbStatus,
        fallbackProduct.is_featured || fallbackProduct.isFeatured ? 1 : 0
      );
      const newPid = Number(info.lastInsertRowid);
      db.prepare("INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)").run(newPid, categoryId);
      db.prepare("INSERT OR IGNORE INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)").run(newPid, fbStock);
      if (fbImg) {
        db.prepare("INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)").run(
          newPid,
          fbImg,
          fbName
        );
      }
      prod = { id: newPid, name: fbName, status: fbStatus, sku: skuUpper };
    }
  }
  if (!prod) return void 0;
  let inv = db.prepare("SELECT stock_qty, low_stock_threshold FROM inventory WHERE product_id = ?").get(prod.id);
  if (!inv) {
    const initialStock = Math.max(0, Math.floor(Number(fallbackProduct?.stock_qty ?? fallbackProduct?.stockQty ?? 0)));
    db.prepare("INSERT OR IGNORE INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)").run(
      prod.id,
      initialStock
    );
    inv = { stock_qty: initialStock, low_stock_threshold: 5 };
  }
  return {
    id: prod.id,
    name: prod.name,
    status: prod.status,
    sku: prod.sku,
    stock_qty: inv.stock_qty,
    low_stock_threshold: inv.low_stock_threshold
  };
}
adminRouter.post("/inventory/adjust", requirePermission("inventory.manage"), (req, res) => {
  const rawProductId = req.body?.productId;
  const rawSku = req.body?.sku;
  const fallbackProduct = req.body?.fallbackProduct && typeof req.body.fallbackProduct === "object" ? req.body.fallbackProduct : void 0;
  const actionType = req.body?.actionType;
  const rawQty = Number(req.body?.quantity);
  const qty = Number.isFinite(rawQty) ? Math.floor(rawQty) : NaN;
  const reason = sanitizeText(req.body?.reason, 200) || (actionType === "in" ? "Stock In" : actionType === "out" ? "Stock Out" : "Direct Stock Update");
  const hasIdOrSku = Number(rawProductId) > 0 || Boolean(sanitizeText(rawSku || fallbackProduct?.sku, 64));
  if (!hasIdOrSku || !["in", "out", "set"].includes(actionType) || !Number.isFinite(qty) || qty < 0 || (actionType === "in" || actionType === "out") && qty <= 0) {
    return res.status(400).json({ error: "Invalid inventory adjustment parameters." });
  }
  try {
    const result = db.transaction(() => {
      const target = resolveOrHydrateProductForInventory(rawProductId, rawSku, fallbackProduct);
      if (!target) throw new Error("Product inventory record not found.");
      let nextStock = target.stock_qty;
      if (actionType === "in") nextStock = target.stock_qty + qty;
      else if (actionType === "out") nextStock = target.stock_qty - qty;
      else nextStock = qty;
      if (nextStock < 0) {
        throw new Error(`Cannot reduce stock below 0 (current stock: ${target.stock_qty}).`);
      }
      db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = datetime('now') WHERE product_id = ?").run(
        nextStock,
        target.id
      );
      if (nextStock === 0 && target.status === "Active") {
        db.prepare("UPDATE products SET status = 'Out of Stock', updated_at = datetime('now') WHERE id = ?").run(
          target.id
        );
      } else if (nextStock > 0 && target.status === "Out of Stock") {
        db.prepare("UPDATE products SET status = 'Active', updated_at = datetime('now') WHERE id = ?").run(target.id);
      }
      db.prepare(
        `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(target.id, target.stock_qty, nextStock, nextStock - target.stock_qty, reason, req.authUser.id);
      if (nextStock <= target.low_stock_threshold) {
        db.prepare(
          `INSERT INTO notifications (target_audience, title, message, type, link_url)
           VALUES ('admin', ?, ?, 'warning', '/admin?tab=inventory')`
        ).run(
          nextStock === 0 ? "Out of Stock Alert" : "Low Stock Alert",
          `${target.name} stock adjusted to ${nextStock} units.`
        );
      }
      return { productId: target.id, sku: target.sku, previousStock: target.stock_qty, newStock: nextStock };
    })();
    checkpointDatabase();
    logAudit(req, "ADJUST_INVENTORY", "inventory", String(result.productId), { actionType, qty, ...result });
    emitLiveSync(["inventory", "products"], { source: "admin", productId: result.productId });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Inventory adjustment failed." });
  }
});
adminRouter.get("/orders", requirePermission("orders.manage"), (_req, res) => {
  const orders = db.prepare(
    `SELECT o.*, s.carrier, s.tracking_number, s.shipping_method, s.estimated_delivery, s.shipped_at, s.delivered_at,
              s.customer_lat, s.customer_lng, s.rider_lat, s.rider_lng, s.rider_heading,
              s.rider_name, s.rider_phone, s.rider_status, s.rider_updated_at,
              p.payment_method, p.transaction_ref, p.id as payment_id
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       LEFT JOIN payments p ON p.order_id = o.id
       ORDER BY o.created_at DESC, o.id DESC`
  ).all();
  const items = db.prepare("SELECT * FROM order_items").all();
  const enriched = orders.map((o) => {
    const cLat = o.customer_lat !== null && o.customer_lat !== void 0 && Number.isFinite(Number(o.customer_lat)) ? Number(o.customer_lat) : null;
    const cLng = o.customer_lng !== null && o.customer_lng !== void 0 && Number.isFinite(Number(o.customer_lng)) ? Number(o.customer_lng) : null;
    return {
      ...o,
      landmark_label: detectAddressLandmark({
        shippingAddress: String(o.shipping_address || ""),
        city: String(o.city || ""),
        province: String(o.province || ""),
        postalCode: String(o.postal_code || ""),
        lat: cLat,
        lng: cLng
      }),
      items: items.filter((i) => i.order_id === Number(o.id))
    };
  });
  res.json(enriched);
});
function resolveOrHydrateOrderRecord(rawId, rawOrderNumber, fallbackOrder) {
  const oid = Number(rawId);
  const orderNum = sanitizeText(rawOrderNumber || fallbackOrder?.order_number || fallbackOrder?.orderNumber, 64).toUpperCase();
  let order = Number.isInteger(oid) && oid > 0 ? db.prepare("SELECT id, order_number, user_id, order_status, payment_status FROM orders WHERE id = ?").get(oid) : void 0;
  if (!order && orderNum) {
    order = db.prepare("SELECT id, order_number, user_id, order_status, payment_status FROM orders WHERE UPPER(order_number) = UPPER(?) LIMIT 1").get(orderNum);
  }
  if (!order && orderNum && /^[A-Z0-9_-]{4,64}$/.test(orderNum)) {
    const fb = fallbackOrder || {};
    const custName = sanitizeText(fb.customer_name || fb.customerName, 120) || "Customer";
    const custEmail = sanitizeText(fb.customer_email || fb.customerEmail, 160) || "customer@davaotechbargain.local";
    const custPhone = sanitizeText(fb.customer_phone || fb.customerPhone, 40);
    const shipAddr = sanitizeText(fb.shipping_address || fb.shippingAddress, 300) || "Davao City";
    const city = sanitizeText(fb.city, 80) || "Davao City";
    const province = sanitizeText(fb.province, 80) || "Davao del Sur";
    const postal = sanitizeText(fb.postal_code || fb.postalCode, 20) || "8000";
    const notes = sanitizeText(fb.order_notes || fb.orderNotes, 600);
    const subtotal = Math.max(0, Math.round(Number(fb.subtotal_centavos ?? fb.subtotalCentavos ?? 0)));
    const discount = Math.max(0, Math.round(Number(fb.discount_centavos ?? fb.discountCentavos ?? 0)));
    const shippingFee = Math.max(0, Math.round(Number(fb.shipping_fee_centavos ?? fb.shippingFeeCentavos ?? 0)));
    const total = Math.max(0, Math.round(Number(fb.total_centavos ?? fb.totalCentavos ?? subtotal - discount + shippingFee)));
    const payStatusRaw = sanitizeText(fb.payment_status || fb.paymentStatus, 40);
    const payStatus = ["Pending", "Paid", "Failed", "Cancelled", "Refunded", "Partially Refunded"].includes(payStatusRaw) ? payStatusRaw : "Pending";
    const ordStatusRaw = sanitizeText(fb.order_status || fb.orderStatus, 40);
    const ordStatus = [
      "Pending Payment",
      "Paid",
      "Processing",
      "Preparing Order",
      "Ready for Pickup",
      "Shipped",
      "Out for Delivery",
      "Delivered",
      "Cancelled",
      "Refunded"
    ].includes(ordStatusRaw) ? ordStatusRaw : "Processing";
    const info = db.prepare(
      `INSERT INTO orders (
           order_number, user_id, customer_name, customer_email, customer_phone,
           shipping_address, city, province, postal_code, order_notes,
           subtotal_centavos, discount_centavos, shipping_fee_centavos, tax_centavos, total_centavos,
           payment_status, order_status
         ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    ).run(orderNum, custName, custEmail, custPhone, shipAddr, city, province, postal, notes, subtotal, discount, shippingFee, total, payStatus, ordStatus);
    const newOid = Number(info.lastInsertRowid);
    db.prepare(
      `INSERT OR IGNORE INTO shipping (order_id, carrier, tracking_number, shipping_method, estimated_delivery)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      newOid,
      sanitizeText(fb.carrier, 80) || "DTB Express Dispatch",
      sanitizeText(fb.tracking_number || fb.trackingNumber, 120),
      sanitizeText(fb.shipping_method || fb.shippingMethod, 80) || "Door-to-Door Delivery",
      sanitizeText(fb.estimated_delivery || fb.estimatedDelivery, 80)
    );
    order = {
      id: newOid,
      order_number: orderNum,
      user_id: null,
      order_status: ordStatus,
      payment_status: payStatus
    };
  }
  return order;
}
adminRouter.put("/orders/:id/status", requirePermission("orders.manage"), (req, res) => {
  const nextStatus = req.body?.orderStatus;
  const allowed = [
    "Pending Payment",
    "Paid",
    "Processing",
    "Preparing Order",
    "Ready for Pickup",
    "Shipped",
    "Out for Delivery",
    "Delivered",
    "Cancelled",
    "Refunded"
  ];
  if (!allowed.includes(nextStatus)) {
    return res.status(400).json({ error: "Invalid order status." });
  }
  const order = resolveOrHydrateOrderRecord(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === "object" ? req.body.fallbackOrder : void 0
  );
  if (!order) return res.status(404).json({ error: "Order not found." });
  const oid = order.id;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const restoredItems = [];
  db.transaction(() => {
    const hadStockDeduction = Boolean(
      db.prepare("SELECT 1 FROM inventory_logs WHERE reference_order_id = ? AND quantity_changed < 0 LIMIT 1").get(oid)
    );
    if (nextStatus === "Cancelled" && (order.payment_status === "Paid" || hadStockDeduction) && order.order_status !== "Cancelled") {
      const items = db.prepare(
        `SELECT oi.product_id, oi.quantity, p.sku, p.name
           FROM order_items oi
           LEFT JOIN products p ON p.id = oi.product_id
           WHERE oi.order_id = ?`
      ).all(oid);
      for (const item of items) {
        const inv = db.prepare("SELECT stock_qty FROM inventory WHERE product_id = ?").get(item.product_id);
        if (!inv) continue;
        const restored = inv.stock_qty + item.quantity;
        db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = ? WHERE product_id = ?").run(
          restored,
          now,
          item.product_id
        );
        db.prepare("UPDATE products SET status = 'Active', updated_at = ? WHERE id = ? AND status = 'Out of Stock'").run(
          now,
          item.product_id
        );
        db.prepare(
          `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id, reference_order_id)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          item.product_id,
          inv.stock_qty,
          restored,
          item.quantity,
          `Order Cancelled (${order.order_number})`,
          req.authUser.id,
          oid
        );
        if (item.sku) {
          restoredItems.push({
            productId: item.product_id,
            sku: item.sku,
            name: item.name || item.sku,
            previousStock: inv.stock_qty,
            newStock: restored,
            quantityChanged: item.quantity
          });
        }
      }
    }
    db.prepare("UPDATE orders SET order_status = ?, updated_at = ? WHERE id = ?").run(nextStatus, now, oid);
    if (nextStatus === "Shipped") {
      db.prepare("UPDATE shipping SET shipped_at = COALESCE(shipped_at, ?), updated_at = ? WHERE order_id = ?").run(
        now,
        now,
        oid
      );
    } else if (nextStatus === "Delivered") {
      db.prepare("UPDATE shipping SET delivered_at = COALESCE(delivered_at, ?), updated_at = ? WHERE order_id = ?").run(
        now,
        now,
        oid
      );
    }
    if (order.user_id) {
      db.prepare(
        `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
         VALUES (?, 'customer', ?, ?, 'info', ?)`
      ).run(
        order.user_id,
        `Order ${nextStatus}`,
        `Order ${order.order_number} status updated to ${nextStatus}.`,
        `/track/${order.order_number}`
      );
    }
  })();
  checkpointDatabase();
  void sendPushNotification({
    audience: "customer",
    userId: order.user_id,
    orderNumber: order.order_number,
    title: `Order ${nextStatus}`,
    body: `Order ${order.order_number} status updated to ${nextStatus}.`,
    url: `/track/${order.order_number}`,
    tag: `dtb-order-${order.order_number}`
  });
  logAudit(req, "UPDATE_ORDER_STATUS", "orders", String(oid), {
    orderNumber: order.order_number,
    from: order.order_status,
    to: nextStatus
  });
  emitLiveSync(
    nextStatus === "Cancelled" ? ["orders", "inventory", "products"] : ["orders"],
    { source: "admin", orderId: oid }
  );
  res.json({ message: `Order updated to ${nextStatus}.`, orderId: oid, restoredItems });
});
adminRouter.put("/orders/:id/shipping", requirePermission("orders.manage"), (req, res) => {
  const carrier = sanitizeText(req.body?.carrier, 80);
  const trackingNumber = sanitizeText(req.body?.trackingNumber, 120);
  const estimatedDelivery = sanitizeText(req.body?.estimatedDelivery, 80);
  const order = resolveOrHydrateOrderRecord(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === "object" ? req.body.fallbackOrder : void 0
  );
  if (!order) return res.status(404).json({ error: "Order not found." });
  const oid = order.id;
  db.prepare(
    `INSERT INTO shipping (order_id, carrier, tracking_number, estimated_delivery, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(order_id) DO UPDATE SET
       carrier = excluded.carrier,
       tracking_number = excluded.tracking_number,
       estimated_delivery = excluded.estimated_delivery,
       updated_at = datetime('now')`
  ).run(oid, carrier, trackingNumber, estimatedDelivery);
  checkpointDatabase();
  void sendPushNotification({
    audience: "customer",
    userId: order.user_id,
    orderNumber: order.order_number,
    title: `Shipping Update (${order.order_number})`,
    body: trackingNumber ? `Courier: ${carrier || "Assigned"} \xB7 Tracking #${trackingNumber}` : `Delivery details updated for order ${order.order_number}.`,
    url: `/track/${order.order_number}`,
    tag: `dtb-ship-${order.order_number}`
  });
  logAudit(req, "UPDATE_SHIPPING", "shipping", String(oid), { carrier, trackingNumber });
  emitLiveSync(["orders"], { source: "admin", orderId: oid });
  res.json({ message: "Shipping tracking details updated.", orderId: oid });
});
function parseValidAdminCoord(latRaw, lngRaw) {
  if (latRaw === void 0 || latRaw === null || latRaw === "" || lngRaw === void 0 || lngRaw === null || lngRaw === "") {
    return null;
  }
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}
adminRouter.put("/orders/:id/location", requirePermission("orders.manage"), (req, res) => {
  const order = resolveOrHydrateOrderRecord(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === "object" ? req.body.fallbackOrder : void 0
  );
  if (!order) return res.status(404).json({ error: "Order not found." });
  const oid = order.id;
  const riderCoords = parseValidAdminCoord(req.body?.riderLat, req.body?.riderLng);
  const customerCoords = parseValidAdminCoord(req.body?.customerLat, req.body?.customerLng);
  const riderHeading = req.body?.riderHeading !== void 0 && req.body?.riderHeading !== null && Number.isFinite(Number(req.body.riderHeading)) ? Number(req.body.riderHeading) : null;
  const riderName = sanitizeText(req.body?.riderName, 100);
  const riderPhone = sanitizeText(req.body?.riderPhone, 40);
  const riderStatus = sanitizeText(req.body?.riderStatus, 80);
  const requestedOrderStatus = req.body?.orderStatus;
  if (!riderCoords && !customerCoords && !riderStatus && !riderName && !requestedOrderStatus) {
    return res.status(400).json({ error: "Provide valid GPS coordinates, rider assignment, or delivery status." });
  }
  const existingShip = db.prepare("SELECT * FROM shipping WHERE order_id = ?").get(oid);
  const nextRiderLat = riderCoords ? riderCoords.lat : existingShip?.rider_lat ?? null;
  const nextRiderLng = riderCoords ? riderCoords.lng : existingShip?.rider_lng ?? null;
  const nextCustomerLat = customerCoords ? customerCoords.lat : existingShip?.customer_lat ?? null;
  const nextCustomerLng = customerCoords ? customerCoords.lng : existingShip?.customer_lng ?? null;
  const nextRiderName = riderName || String(existingShip?.rider_name || "");
  const nextRiderPhone = riderPhone !== "" ? riderPhone : String(existingShip?.rider_phone || "");
  const nextRiderStatus = riderStatus || String(existingShip?.rider_status || "Preparing Dispatch");
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const allowedOrderStatuses = [
    "Pending Payment",
    "Paid",
    "Processing",
    "Preparing Order",
    "Ready for Pickup",
    "Shipped",
    "Out for Delivery",
    "Delivered",
    "Cancelled"
  ];
  db.transaction(() => {
    db.prepare(
      `INSERT INTO shipping (
         order_id, customer_lat, customer_lng, rider_lat, rider_lng, rider_heading,
         rider_name, rider_phone, rider_status, rider_updated_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(order_id) DO UPDATE SET
         customer_lat = excluded.customer_lat,
         customer_lng = excluded.customer_lng,
         rider_lat = excluded.rider_lat,
         rider_lng = excluded.rider_lng,
         rider_heading = COALESCE(excluded.rider_heading, shipping.rider_heading),
         rider_name = excluded.rider_name,
         rider_phone = excluded.rider_phone,
         rider_status = excluded.rider_status,
         rider_updated_at = excluded.rider_updated_at,
         updated_at = excluded.updated_at`
    ).run(
      oid,
      nextCustomerLat,
      nextCustomerLng,
      nextRiderLat,
      nextRiderLng,
      riderHeading,
      nextRiderName,
      nextRiderPhone,
      nextRiderStatus,
      now,
      now
    );
    if (requestedOrderStatus && allowedOrderStatuses.includes(requestedOrderStatus) && order.order_status !== requestedOrderStatus && order.order_status !== "Cancelled" && order.order_status !== "Refunded") {
      db.prepare("UPDATE orders SET order_status = ?, updated_at = ? WHERE id = ?").run(
        requestedOrderStatus,
        now,
        oid
      );
      if (requestedOrderStatus === "Shipped") {
        db.prepare("UPDATE shipping SET shipped_at = COALESCE(shipped_at, ?), updated_at = ? WHERE order_id = ?").run(
          now,
          now,
          oid
        );
      } else if (requestedOrderStatus === "Delivered") {
        db.prepare("UPDATE shipping SET delivered_at = COALESCE(delivered_at, ?), updated_at = ? WHERE order_id = ?").run(
          now,
          now,
          oid
        );
      }
    }
  })();
  checkpointDatabase();
  logAudit(req, "UPDATE_DELIVERY_LOCATION", "shipping", String(oid), {
    orderNumber: order.order_number,
    riderName: nextRiderName,
    riderStatus: nextRiderStatus,
    riderLat: nextRiderLat,
    riderLng: nextRiderLng,
    customerLat: nextCustomerLat,
    customerLng: nextCustomerLng
  });
  if (requestedOrderStatus && order.order_status !== requestedOrderStatus) {
    void sendPushNotification({
      audience: "customer",
      userId: order.user_id,
      orderNumber: order.order_number,
      title: `Delivery Update (${order.order_number})`,
      body: nextRiderName ? `${nextRiderName} (${nextRiderStatus}) \xB7 Track your rider live.` : `Order ${order.order_number} is now ${requestedOrderStatus}.`,
      url: `/track/${order.order_number}`,
      tag: `dtb-track-${order.order_number}`
    });
  }
  emitLiveSync(["orders"], { source: "admin", orderId: oid });
  res.json({
    ok: true,
    orderId: oid,
    riderLat: nextRiderLat,
    riderLng: nextRiderLng,
    customerLat: nextCustomerLat,
    customerLng: nextCustomerLng,
    riderName: nextRiderName,
    riderPhone: nextRiderPhone,
    riderStatus: nextRiderStatus,
    riderUpdatedAt: now
  });
});
adminRouter.get("/payments", requirePermission("payments.view"), (_req, res) => {
  const transactions = db.prepare(
    `SELECT p.*, o.order_number, o.customer_name, o.customer_email, o.order_status
       FROM payments p JOIN orders o ON o.id = p.order_id
       ORDER BY p.created_at DESC, p.id DESC`
  ).all();
  const refunds = db.prepare(
    `SELECT r.*, o.order_number, u.full_name as processed_by_name
       FROM refunds r
       JOIN orders o ON o.id = r.order_id
       LEFT JOIN users u ON u.id = r.processed_by
       ORDER BY r.created_at DESC`
  ).all();
  const methodBreakdown = db.prepare(
    `SELECT payment_method,
              COUNT(*) as tx_count,
              COALESCE(SUM(CASE WHEN status = 'Paid' THEN amount_centavos ELSE 0 END), 0) as paid_centavos
       FROM payments
       GROUP BY payment_method`
  ).all();
  res.json({ transactions, refunds, methodBreakdown, paymongoConfigured: isPayMongoConfigured() });
});
adminRouter.post("/payments/:id/verify", requirePermission("payments.verify"), async (req, res) => {
  const pid = Number(req.params.id);
  const payment = db.prepare(
    `SELECT p.*, o.order_number
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE p.id = ?`
  ).get(pid);
  if (!payment) return res.status(404).json({ error: "Payment record not found." });
  if (!payment.checkout_session_id) {
    if (payment.status === "Paid") {
      return res.json({
        providerStatus: "paid",
        isSimulated: false,
        message: "Payment is already marked as Paid."
      });
    }
    try {
      const outcome = applyVerifiedPaymentOutcome({
        orderNumber: payment.order_number,
        outcome: "paid",
        rawMetadata: { verifiedByAdmin: req.authUser.email }
      });
      if (!outcome.ok) {
        return res.status(400).json({ error: outcome.message });
      }
      logAudit(req, "VERIFY_DIRECT_PAYMENT", "payments", String(pid), {
        paymentMethod: payment.payment_method,
        orderNumber: payment.order_number
      });
      emitLiveSync(["payments", "orders", "inventory", "products"], { source: "admin" });
      return res.json({
        providerStatus: "paid",
        isSimulated: false,
        message: `${payment.payment_method} payment confirmed & marked Paid.`
      });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : "Unable to confirm direct payment."
      });
    }
  }
  try {
    const verification = await verifyCheckoutSessionWithProvider(payment.checkout_session_id);
    if (verification.providerStatus === "paid" && payment.status !== "Paid") {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber: payment.order_number,
        outcome: "paid",
        reportedAmountCentavos: verification.amountCentavos,
        paymentIntentId: verification.paymentIntentId
      });
    } else if (verification.providerStatus === "failed" && payment.status === "Pending") {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber: payment.order_number,
        outcome: "failed"
      });
    }
    logAudit(req, "VERIFY_PAYMENT", "payments", String(pid), {
      providerStatus: verification.providerStatus,
      isSimulated: verification.isSimulated
    });
    emitLiveSync(["payments", "orders", "inventory", "products"], { source: "admin" });
    res.json({
      providerStatus: verification.providerStatus,
      isSimulated: verification.isSimulated,
      message: `Verified against ${verification.isSimulated ? "Sandbox Gateway" : "PayMongo API"}: ${verification.providerStatus}`
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "PayMongo verification failed." });
  }
});
adminRouter.post("/payments/:id/refund", requirePermission("payments.refund"), async (req, res) => {
  const pid = Number(req.params.id);
  const reason = sanitizeText(req.body?.reason, 240) || "Customer requested refund";
  const amountCentavosInput = req.body?.amountPeso ? Math.round(Number(req.body.amountPeso) * 100) : null;
  const payment = db.prepare(
    `SELECT p.*, o.order_number, o.user_id
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE p.id = ?`
  ).get(pid);
  if (!payment) return res.status(404).json({ error: "Payment not found." });
  if (payment.status !== "Paid" && payment.status !== "Partially Refunded") {
    return res.status(400).json({ error: "Only Paid or Partially Refunded transactions are eligible for refund." });
  }
  const alreadyRefunded = db.prepare("SELECT COALESCE(SUM(amount_centavos), 0) as total FROM refunds WHERE payment_id = ? AND status = 'Succeeded'").get(pid).total;
  const remaining = payment.amount_centavos - alreadyRefunded;
  const refundAmount = amountCentavosInput ? Math.min(remaining, amountCentavosInput) : remaining;
  if (refundAmount <= 0) {
    return res.status(400).json({ error: "No refundable balance remains on this transaction." });
  }
  try {
    const gatewayRefund = await processPayMongoRefund({
      paymentId: payment.payment_intent_id,
      amountCentavos: refundAmount,
      reason,
      isSimulated: Boolean(payment.is_simulated)
    });
    const isFullRefund = alreadyRefunded + refundAmount >= payment.amount_centavos;
    const nextPayStatus = isFullRefund ? "Refunded" : "Partially Refunded";
    db.transaction(() => {
      db.prepare(
        `INSERT INTO refunds (payment_id, order_id, refund_ref, amount_centavos, reason, status, processed_by, is_simulated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        payment.id,
        payment.order_id,
        gatewayRefund.refundRef,
        refundAmount,
        reason,
        gatewayRefund.status,
        req.authUser.id,
        gatewayRefund.isSimulated ? 1 : 0
      );
      db.prepare("UPDATE payments SET status = ?, updated_at = datetime('now') WHERE id = ?").run(
        nextPayStatus,
        payment.id
      );
      db.prepare(
        `UPDATE orders SET payment_status = ?, order_status = CASE WHEN ? = 'Refunded' THEN 'Refunded' ELSE order_status END,
         updated_at = datetime('now') WHERE id = ?`
      ).run(nextPayStatus, nextPayStatus, payment.order_id);
      if (payment.user_id) {
        db.prepare(
          `INSERT INTO notifications (user_id, target_audience, title, message, type, link_url)
           VALUES (?, 'customer', 'Refund Processed', ?, 'info', ?)`
        ).run(
          payment.user_id,
          `A refund of \u20B1${(refundAmount / 100).toLocaleString("en-PH", { minimumFractionDigits: 2 })} for order ${payment.order_number} has been issued (${gatewayRefund.refundRef}).`,
          `/track/${payment.order_number}`
        );
      }
    })();
    logAudit(req, "PROCESS_REFUND", "payments", String(pid), {
      refundRef: gatewayRefund.refundRef,
      refundAmount,
      reason
    });
    emitLiveSync(["payments", "orders"], { source: "admin" });
    res.json({ message: "Refund processed.", refundRef: gatewayRefund.refundRef, status: nextPayStatus });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "Refund processing failed." });
  }
});
adminRouter.get("/customers", requirePermission("customers.manage"), (_req, res) => {
  const customers = db.prepare(
    `SELECT u.id, u.email, u.full_name, u.phone, u.email_verified, u.status, u.created_at,
              COUNT(DISTINCT o.id) as order_count,
              COALESCE(SUM(CASE WHEN o.payment_status = 'Paid' THEN o.total_centavos ELSE 0 END), 0) as total_spent_centavos
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id AND ur.role = 'Customer'
       LEFT JOIN orders o ON o.user_id = u.id
       GROUP BY u.id
       ORDER BY u.created_at DESC`
  ).all();
  res.json(customers);
});
adminRouter.get("/customers/:id/history", requirePermission("customers.manage"), (req, res) => {
  const uid = Number(req.params.id);
  const customer = db.prepare("SELECT id, email, full_name, phone, email_verified, status, created_at FROM users WHERE id = ?").get(uid);
  const orders = db.prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC").all(uid);
  const payments = db.prepare(
    `SELECT p.*, o.order_number FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE o.user_id = ? ORDER BY p.created_at DESC`
  ).all(uid);
  res.json({ customer, orders, payments });
});
adminRouter.put("/customers/:id/status", requirePermission("customers.manage"), (req, res) => {
  const uid = Number(req.params.id);
  const status = req.body?.status === "suspended" ? "suspended" : "active";
  db.prepare("UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, uid);
  logAudit(req, "UPDATE_CUSTOMER_STATUS", "users", String(uid), { status });
  res.json({ message: `Customer account marked ${status}.` });
});
adminRouter.get("/promotions", requirePermission("promotions.manage"), (_req, res) => {
  const promotions = db.prepare("SELECT * FROM promotions ORDER BY id DESC").all();
  const coupons = db.prepare("SELECT * FROM coupons ORDER BY id DESC").all();
  res.json({ promotions, coupons });
});
adminRouter.post("/promotions", requirePermission("promotions.manage"), (req, res) => {
  const title = sanitizeText(req.body?.title, 120);
  const subtitle = sanitizeText(req.body?.subtitle, 240);
  const badgeText = sanitizeText(req.body?.badgeText, 40) || "Offer";
  const discountPercent = Math.max(0, Math.min(90, Number(req.body?.discountPercent) || 0));
  const couponCode = sanitizeText(req.body?.couponCode, 40).toUpperCase() || null;
  const endsAt = sanitizeText(req.body?.endsAt, 40) || "2027-12-31T23:59:59Z";
  if (!title) return res.status(400).json({ error: "Promotion title required." });
  const info = db.prepare(
    `INSERT INTO promotions (title, subtitle, badge_text, discount_percent, coupon_code, starts_at, ends_at, is_active)
       VALUES (?, ?, ?, ?, ?, datetime('now'), ?, 1)`
  ).run(title, subtitle, badgeText, discountPercent, couponCode, endsAt);
  logAudit(req, "CREATE_PROMOTION", "promotions", String(info.lastInsertRowid), { title });
  res.status(201).json({ id: Number(info.lastInsertRowid) });
});
adminRouter.put("/promotions/:id/toggle", requirePermission("promotions.manage"), (req, res) => {
  const id = Number(req.params.id);
  db.prepare("UPDATE promotions SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?").run(id);
  logAudit(req, "TOGGLE_PROMOTION", "promotions", String(id));
  res.json({ ok: true });
});
adminRouter.delete("/promotions/:id", requirePermission("promotions.manage"), (req, res) => {
  const id = Number(req.params.id);
  db.prepare("DELETE FROM promotions WHERE id = ?").run(id);
  logAudit(req, "DELETE_PROMOTION", "promotions", String(id));
  res.json({ ok: true });
});
adminRouter.post("/coupons", requirePermission("promotions.manage"), (req, res) => {
  const code = sanitizeText(req.body?.code, 40).toUpperCase();
  const discountType = req.body?.discountType === "percentage" ? "percentage" : "fixed";
  const rawVal = Number(req.body?.discountValue) || 0;
  const discountValue = discountType === "fixed" ? Math.round(rawVal * 100) : Math.min(90, Math.round(rawVal));
  const minOrderCentavos = Math.round((Number(req.body?.minOrderPeso) || 0) * 100);
  const maxUses = Math.max(1, Number(req.body?.maxUses) || 100);
  const expiresAt = sanitizeText(req.body?.expiresAt, 40) || "2027-12-31T23:59:59Z";
  if (!code || discountValue <= 0) {
    return res.status(400).json({ error: "Valid code and discount value required." });
  }
  try {
    const info = db.prepare(
      `INSERT INTO coupons (code, discount_type, discount_value, min_order_centavos, max_uses, expires_at, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 1)`
    ).run(code, discountType, discountValue, minOrderCentavos, maxUses, expiresAt);
    logAudit(req, "CREATE_COUPON", "coupons", String(info.lastInsertRowid), { code });
    res.status(201).json({ id: Number(info.lastInsertRowid) });
  } catch {
    res.status(409).json({ error: "Coupon code already exists." });
  }
});
adminRouter.put("/coupons/:id/toggle", requirePermission("promotions.manage"), (req, res) => {
  const id = Number(req.params.id);
  db.prepare("UPDATE coupons SET is_active = CASE WHEN is_active = 1 THEN 0 ELSE 1 END WHERE id = ?").run(id);
  logAudit(req, "TOGGLE_COUPON", "coupons", String(id));
  res.json({ ok: true });
});
adminRouter.delete("/coupons/:id", requirePermission("promotions.manage"), (req, res) => {
  const id = Number(req.params.id);
  db.prepare("DELETE FROM coupons WHERE id = ?").run(id);
  logAudit(req, "DELETE_COUPON", "coupons", String(id));
  res.json({ ok: true });
});
adminRouter.get("/reports", requirePermission("reports.export"), (req, res) => {
  const type = sanitizeText(req.query.type, 40) || "daily";
  let rows = [];
  if (type === "daily" || type === "weekly" || type === "monthly" || type === "annual") {
    const fmt = type === "daily" ? "%Y-%m-%d" : type === "weekly" ? "%Y-W%W" : type === "monthly" ? "%Y-%m" : "%Y";
    rows = db.prepare(
      `SELECT strftime('${fmt}', created_at) as Period,
                COUNT(*) as Orders,
                SUM(CASE WHEN payment_status = 'Paid' THEN 1 ELSE 0 END) as Paid_Orders,
                ROUND(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END) / 100.0, 2) as Revenue_PHP
         FROM orders GROUP BY strftime('${fmt}', created_at) ORDER BY Period DESC`
    ).all();
  } else if (type === "product_sales") {
    rows = db.prepare(
      `SELECT oi.sku as SKU, oi.product_name as Product, SUM(oi.quantity) as Units_Sold,
                ROUND(SUM(oi.line_total_centavos) / 100.0, 2) as Revenue_PHP
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.payment_status = 'Paid'
         GROUP BY oi.product_id ORDER BY Units_Sold DESC`
    ).all();
  } else if (type === "inventory") {
    rows = db.prepare(
      `SELECT p.sku as SKU, p.name as Product, c.name as Category, i.stock_qty as Stock,
                i.low_stock_threshold as Alert_Threshold, p.status as Status
         FROM inventory i JOIN products p ON p.id = i.product_id JOIN categories c ON c.id = p.category_id
         ORDER BY i.stock_qty ASC`
    ).all();
  } else if (type === "customer_purchases") {
    rows = db.prepare(
      `SELECT customer_name as Customer, customer_email as Email, COUNT(*) as Orders,
                ROUND(SUM(CASE WHEN payment_status = 'Paid' THEN total_centavos ELSE 0 END) / 100.0, 2) as Total_Spent_PHP
         FROM orders GROUP BY customer_email ORDER BY Total_Spent_PHP DESC`
    ).all();
  } else if (type === "payments") {
    rows = db.prepare(
      `SELECT p.transaction_ref as Transaction_Ref, o.order_number as Order_No, o.customer_name as Customer,
                p.payment_method as Method, ROUND(p.amount_centavos / 100.0, 2) as Amount_PHP,
                p.status as Status, CASE WHEN p.is_simulated = 1 THEN 'Simulated' ELSE 'Live' END as Mode, p.created_at as Date
         FROM payments p JOIN orders o ON o.id = p.order_id ORDER BY p.created_at DESC`
    ).all();
  } else if (type === "orders") {
    rows = db.prepare(
      `SELECT order_number as Order_No, customer_name as Customer, ROUND(total_centavos / 100.0, 2) as Total_PHP,
                payment_status as Payment_Status, order_status as Order_Status, created_at as Date
         FROM orders ORDER BY created_at DESC`
    ).all();
  } else if (type === "refunds") {
    rows = db.prepare(
      `SELECT r.refund_ref as Refund_Ref, o.order_number as Order_No,
                ROUND(r.amount_centavos / 100.0, 2) as Amount_PHP, r.reason as Reason, r.status as Status, r.created_at as Date
         FROM refunds r JOIN orders o ON o.id = r.order_id ORDER BY r.created_at DESC`
    ).all();
  }
  res.json({ type, rows });
});
function queryStaffMembersWithSnapshots() {
  const rows = db.prepare(
    `SELECT u.id, u.email, u.username, u.full_name, u.status, u.gmail_connected, u.google_uid, u.password_hash, u.created_at, ur.role
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       WHERE ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')
       ORDER BY u.id DESC`
  ).all();
  return rows.map(({ password_hash, ...rest }) => ({
    ...rest,
    staffSnapshot: buildSignedStaffSnapshotForRow({ ...rest, password_hash })
  }));
}
adminRouter.get("/staff", requirePermission("staff.manage"), (_req, res) => {
  const staff = db.prepare(
    `SELECT u.id, u.email, u.username, u.full_name, u.status, u.gmail_connected, u.created_at, ur.role
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       WHERE ur.role IN ('Super Admin', 'Admin')
       ORDER BY u.id ASC
       LIMIT 1`
  ).all();
  const staffMembers = queryStaffMembersWithSnapshots();
  const permissionsMatrix = db.prepare(
    `SELECT role, permission, description
       FROM role_permissions
       WHERE role IN ('Super Admin', 'Staff')
       ORDER BY role, permission`
  ).all();
  res.json({ staff, staffMembers, permissionsMatrix, singleAdminOnly: true });
});
adminRouter.post("/staff-members", requirePermission("staff.manage"), async (req, res) => {
  const fullName = sanitizeText(req.body?.fullName, 120);
  const username = sanitizeText(req.body?.username, 40).toLowerCase().replace(/^@+/, "");
  const rawEmail = sanitizeText(req.body?.email, 160).toLowerCase();
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const firebaseIdToken = typeof req.body?.firebaseIdToken === "string" ? req.body.firebaseIdToken : "";
  const requestedRole = String(req.body?.role || "Staff");
  const role = ALLOWED_STAFF_ROLES.includes(requestedRole) ? requestedRole : "Staff";
  if (!fullName || fullName.length < 2) {
    return res.status(400).json({ error: "Staff full name is required." });
  }
  if (!/^[a-z0-9._-]{3,30}$/.test(username)) {
    return res.status(400).json({
      error: "Staff username must be 3\u201330 characters (letters, numbers, dots, hyphens, or underscores)."
    });
  }
  const gmailCheck = validateRealGmailAddress(rawEmail);
  if (!gmailCheck.valid) {
    return res.status(400).json({
      error: gmailCheck.reason || "Valid real @gmail.com address is required.",
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  const mxOk = await verifyGmailMxRecord();
  if (!mxOk) {
    return res.status(400).json({
      error: "Unable to verify Gmail domain mail servers right now.",
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  let verifiedGoogleUid = "";
  let gmailConnected = 0;
  let email = gmailCheck.email;
  if (firebaseIdToken) {
    try {
      const verified = await verifyFirebaseGoogleIdToken(firebaseIdToken);
      if (verified.email !== gmailCheck.email) {
        return res.status(400).json({
          error: `Gmail mismatch: entered ${gmailCheck.email}, but verified Google account is ${verified.email}.`,
          code: "INVALID_GMAIL",
          invalidGmail: true
        });
      }
      verifiedGoogleUid = verified.uid;
      gmailConnected = 1;
      email = verified.email;
    } catch (err) {
      if (err instanceof GmailVerificationError) {
        return res.status(400).json({ error: err.message, code: err.code, invalidGmail: true });
      }
      return res.status(400).json({
        error: err instanceof Error ? err.message : "Google verification failed.",
        code: "INVALID_GMAIL",
        invalidGmail: true
      });
    }
  }
  if (password.length < 8) {
    return res.status(400).json({ error: "Staff password must be at least 8 characters." });
  }
  const emailConflict = db.prepare("SELECT id FROM users WHERE LOWER(email) = LOWER(?)").get(email);
  if (emailConflict) {
    return res.status(409).json({
      error: "That Gmail address is already registered.",
      code: "INVALID_GMAIL",
      invalidGmail: true
    });
  }
  const usernameConflict = db.prepare("SELECT id FROM users WHERE LOWER(username) = LOWER(?)").get(username);
  if (usernameConflict) {
    return res.status(409).json({ error: "That username is already taken." });
  }
  const pwHash = hashPassword(password);
  const staffId = db.transaction(() => {
    db.prepare(
      "DELETE FROM deleted_staff_tombstones WHERE LOWER(email) = LOWER(?) OR LOWER(username) = LOWER(?)"
    ).run(email, username);
    const info = db.prepare(
      `INSERT INTO users (email, username, password_hash, full_name, email_verified, google_uid, gmail_connected, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`
    ).run(email, username, pwHash, fullName, gmailConnected, verifiedGoogleUid, gmailConnected);
    const uid = Number(info.lastInsertRowid);
    db.prepare("INSERT INTO user_roles (user_id, role, assigned_by) VALUES (?, ?, ?)").run(
      uid,
      role,
      req.authUser.id
    );
    return uid;
  })();
  checkpointDatabase();
  logAudit(req, "CREATE_STAFF_ACCOUNT", "users", String(staffId), {
    username,
    email,
    role,
    gmailConnected: Boolean(gmailConnected)
  });
  const createdMember = queryStaffMembersWithSnapshots().find((m) => m.id === staffId) || null;
  res.status(201).json({
    id: staffId,
    message: gmailConnected ? `Staff account @${username} created & connected to ${email}.` : `Staff account @${username} created. Staff must verify ${email} via Google Sign-In on first login.`,
    staffMember: createdMember
  });
});
adminRouter.post("/staff-members/restore", requirePermission("staff.manage"), (req, res) => {
  const rawSnapshots = Array.isArray(req.body?.snapshots) ? req.body.snapshots : [];
  let restoredCount = 0;
  for (const item of rawSnapshots.slice(0, 100)) {
    if (typeof item !== "string" || !item) continue;
    const result = restoreStaffFromSnapshot(item, { respectTombstone: true });
    if (result?.restored) {
      restoredCount += 1;
    }
  }
  if (restoredCount > 0) {
    checkpointDatabase();
  }
  res.json({
    restoredCount,
    staffMembers: queryStaffMembersWithSnapshots()
  });
});
adminRouter.put("/staff-members/:id", requirePermission("staff.manage"), (req, res) => {
  const sid = Number(req.params.id);
  const existing = db.prepare(
    `SELECT u.id, u.email, u.username, ur.role
       FROM users u JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.id = ? AND ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')`
  ).get(sid);
  if (!existing) {
    return res.status(404).json({ error: "Staff account not found (Admin account cannot be altered here)." });
  }
  const nextRole = req.body?.role ? String(req.body.role) : existing.role;
  if (!ALLOWED_STAFF_ROLES.includes(nextRole)) {
    return res.status(400).json({ error: "Invalid staff role." });
  }
  const nextStatus = req.body?.status === "suspended" ? "suspended" : req.body?.status === "active" ? "active" : void 0;
  const newPassword = typeof req.body?.newPassword === "string" ? req.body.newPassword : "";
  if (newPassword && newPassword.length < 8) {
    return res.status(400).json({ error: "New staff password must be at least 8 characters." });
  }
  db.transaction(() => {
    if (nextStatus) {
      db.prepare("UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?").run(nextStatus, sid);
    }
    if (newPassword) {
      db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
        hashPassword(newPassword),
        sid
      );
    }
    if (nextRole !== existing.role) {
      db.prepare("UPDATE user_roles SET role = ?, assigned_by = ? WHERE user_id = ?").run(
        nextRole,
        req.authUser.id,
        sid
      );
    }
  })();
  checkpointDatabase();
  logAudit(req, "UPDATE_STAFF_ACCOUNT", "users", String(sid), {
    username: existing.username,
    role: nextRole,
    status: nextStatus,
    passwordReset: Boolean(newPassword)
  });
  const updatedMember = queryStaffMembersWithSnapshots().find((m) => m.id === sid) || null;
  res.json({ message: "Staff account updated.", staffMember: updatedMember });
});
adminRouter.delete("/staff-members/:id", requirePermission("staff.manage"), (req, res) => {
  const sid = Number(req.params.id);
  const existing = db.prepare(
    `SELECT u.id, u.email, u.username, ur.role
       FROM users u JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.id = ? AND ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')`
  ).get(sid);
  if (!existing) {
    return res.status(404).json({ error: "Staff account not found." });
  }
  db.transaction(() => {
    db.prepare(
      `INSERT INTO deleted_staff_tombstones (username, email, deleted_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(email) DO UPDATE SET username = excluded.username, deleted_at = excluded.deleted_at`
    ).run(existing.username || "", existing.email);
    db.prepare("DELETE FROM users WHERE id = ?").run(sid);
  })();
  checkpointDatabase();
  logAudit(req, "DELETE_STAFF_ACCOUNT", "users", String(sid), {
    username: existing.username,
    email: existing.email,
    role: existing.role
  });
  res.json({
    message: "Staff account removed.",
    deletedAccount: { id: existing.id, username: existing.username, email: existing.email }
  });
});
adminRouter.post("/staff-members/delete", requirePermission("staff.manage"), (req, res) => {
  const deleteAll = Boolean(req.body?.deleteAll);
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = Array.from(
    new Set(rawIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))
  );
  if (!deleteAll && ids.length === 0) {
    return res.status(400).json({ error: "Select at least one staff account to delete." });
  }
  const targetRows = deleteAll ? db.prepare(
    `SELECT u.id, u.email, u.username, ur.role
           FROM users u JOIN user_roles ur ON ur.user_id = u.id
           WHERE ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')`
  ).all() : db.prepare(
    `SELECT u.id, u.email, u.username, ur.role
           FROM users u JOIN user_roles ur ON ur.user_id = u.id
           WHERE u.id IN (${ids.map(() => "?").join(",")})
             AND ur.role IN ('Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')`
  ).all(...ids);
  if (targetRows.length === 0) {
    return res.status(404).json({ error: "No matching staff accounts found." });
  }
  db.transaction(() => {
    const tombstoneStmt = db.prepare(
      `INSERT INTO deleted_staff_tombstones (username, email, deleted_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(email) DO UPDATE SET username = excluded.username, deleted_at = excluded.deleted_at`
    );
    const delStmt = db.prepare("DELETE FROM users WHERE id = ?");
    for (const row of targetRows) {
      tombstoneStmt.run(row.username || "", row.email);
      delStmt.run(row.id);
    }
  })();
  checkpointDatabase();
  logAudit(req, "BULK_DELETE_STAFF_ACCOUNTS", "users", targetRows.map((r) => r.id).join(","), {
    count: targetRows.length,
    usernames: targetRows.map((r) => r.username)
  });
  res.json({
    deletedCount: targetRows.length,
    deletedAccounts: targetRows.map((r) => ({ id: r.id, username: r.username, email: r.email })),
    message: targetRows.length === 1 ? "Staff account removed." : `Removed ${targetRows.length} staff accounts.`
  });
});
adminRouter.delete("/account", requirePermission("settings.manage"), (req, res) => {
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const confirmText = sanitizeText(req.body?.confirmText, 20).toUpperCase();
  if (confirmText !== "DELETE") {
    return res.status(400).json({ error: "Type DELETE to confirm removing your Admin account." });
  }
  if (!password) {
    return res.status(400).json({ error: "Current Admin password is required." });
  }
  const adminRow = db.prepare(
    `SELECT u.id, u.email, u.username, u.password_hash, ur.role
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       WHERE u.id = ? AND ur.role IN ('Super Admin', 'Admin')
       LIMIT 1`
  ).get(req.authUser.id);
  if (!adminRow) {
    return res.status(404).json({ error: "Admin account record not found." });
  }
  const envPasscode = process.env.ADMIN_PASSCODE?.trim();
  const passwordValid = verifyPassword(password, adminRow.password_hash) || Boolean(envPasscode && password === envPasscode);
  if (!passwordValid) {
    return res.status(401).json({ error: "Incorrect Admin password." });
  }
  db.transaction(() => {
    logAudit(req, "DELETE_ADMIN_SELF_ACCOUNT", "users", String(adminRow.id), {
      email: adminRow.email,
      username: adminRow.username,
      role: adminRow.role
    });
    db.prepare("DELETE FROM users WHERE id = ?").run(adminRow.id);
  })();
  checkpointDatabase();
  res.json({
    ok: true,
    message: "Admin account deleted. You can create a new Super Admin account on /admin/login."
  });
});
adminRouter.post("/staff", requirePermission("staff.manage"), (_req, res) => {
  return res.status(403).json({
    error: "Single-admin policy is active: only 1 Admin account is permitted. Use /staff-members to create Staff accounts."
  });
});
adminRouter.put("/staff/:id/role", requirePermission("staff.manage"), (_req, res) => {
  return res.status(403).json({
    error: "Single-admin policy is active: only 1 Admin account is permitted."
  });
});
adminRouter.get("/settings", requirePermission("settings.manage"), (_req, res) => {
  const rows = db.prepare("SELECT setting_key, setting_value FROM store_settings WHERE setting_key != 'vapid_private_key'").all();
  const settings = {};
  for (const r of rows) settings[r.setting_key] = r.setting_value;
  settings.paymongo_secret_configured = isPayMongoConfigured() ? "1" : "0";
  const auditLogs = db.prepare("SELECT * FROM audit_logs ORDER BY created_at DESC, id DESC LIMIT 100").all();
  const inquiries = db.prepare("SELECT * FROM support_inquiries ORDER BY created_at DESC LIMIT 60").all();
  const staffMembers = queryStaffMembersWithSnapshots();
  const pushStats = getPushStats();
  res.json({ settings, auditLogs, inquiries, staffMembers, pushStats });
});
adminRouter.put("/settings", requirePermission("settings.manage"), (req, res) => {
  const allowedKeys = [
    "store_name",
    "store_tagline",
    "store_email",
    "store_phone",
    "store_address",
    "facebook_url",
    "messenger_url",
    "shipping_mode",
    "shipping_base_fee_centavos",
    "shipping_flat_fee_centavos",
    "free_shipping_threshold_centavos",
    "tax_rate_percent",
    "paymongo_mode",
    "notify_email_enabled",
    "gcash_enabled",
    "gcash_mode",
    "gcash_account_name",
    "gcash_account_number",
    "gcash_qr_url",
    "gcash_instructions",
    "bpi_enabled",
    "bpi_account_name",
    "bpi_account_number",
    "bpi_qr_url",
    "bpi_instructions",
    "cod_enabled",
    "cash_payment_enabled"
  ];
  const payload = { ...req.body || {} };
  if (payload.shipping_mode !== void 0) {
    payload.shipping_mode = payload.shipping_mode === "flat" ? "flat" : payload.shipping_mode === "distance" ? "distance" : "free";
  }
  if (payload.paymongo_mode !== void 0) {
    payload.paymongo_mode = payload.paymongo_mode === "live" ? "live" : "test";
  }
  if (payload.gcash_mode !== void 0) {
    payload.gcash_mode = payload.gcash_mode === "paymongo" ? "paymongo" : "direct_qr";
  }
  for (const boolKey of ["gcash_enabled", "bpi_enabled", "cod_enabled", "cash_payment_enabled"]) {
    if (payload[boolKey] !== void 0) {
      payload[boolKey] = payload[boolKey] === "0" || payload[boolKey] === false || payload[boolKey] === 0 ? "0" : "1";
    }
  }
  if (payload.store_address !== void 0) {
    const rawAddr = sanitizeText(String(payload.store_address), 1e3);
    if (/^(www\.)?(google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps|share\.google|g\.page|waze\.com)/i.test(
      rawAddr
    )) {
      const normalizedMap = normalizeHttpUrlInput(rawAddr, 1e3);
      payload.store_address = normalizedMap.valid ? normalizedMap.value : rawAddr;
    } else {
      payload.store_address = rawAddr;
    }
  }
  for (const urlField of ["facebook_url", "messenger_url"]) {
    if (payload[urlField] !== void 0) {
      const normalized = normalizeHttpUrlInput(payload[urlField], 600);
      if (!normalized.valid) {
        const label = urlField === "facebook_url" ? "Facebook Page URL" : "Messenger Link";
        return res.status(400).json({
          error: `Please enter a valid ${label} (for example: https://facebook.com/yourpage).`
        });
      }
      payload[urlField] = normalized.value;
    }
  }
  for (const qrField of ["gcash_qr_url", "bpi_qr_url"]) {
    if (payload[qrField] !== void 0 && String(payload[qrField]).trim() !== "") {
      const checked = resolveSafeImageUrl(payload[qrField], "__INVALID__");
      if (checked === "__INVALID__") {
        return res.status(400).json({ error: `Invalid QR code image path or URL for ${qrField}.` });
      }
      payload[qrField] = checked;
    }
  }
  for (const numField of ["shipping_base_fee_centavos", "shipping_flat_fee_centavos", "free_shipping_threshold_centavos"]) {
    if (payload[numField] !== void 0) {
      const num = Number(payload[numField]);
      if (!Number.isFinite(num) || num < 0) {
        return res.status(400).json({ error: `Invalid non-negative value for ${numField}.` });
      }
      payload[numField] = String(Math.round(num));
    }
  }
  const stmt = db.prepare(
    `INSERT INTO store_settings (setting_key, setting_value, updated_by, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(setting_key) DO UPDATE SET
       setting_value = excluded.setting_value,
       updated_by = excluded.updated_by,
       updated_at = datetime('now')`
  );
  db.transaction(() => {
    for (const k of allowedKeys) {
      if (payload[k] !== void 0 && payload[k] !== null) {
        const maxLen = k === "gcash_qr_url" || k === "bpi_qr_url" ? 15e5 : k === "store_address" ? 1e3 : k === "facebook_url" || k === "messenger_url" || k === "gcash_instructions" || k === "bpi_instructions" ? 600 : 500;
        stmt.run(k, sanitizeText(String(payload[k]), maxLen), req.authUser.id);
      }
    }
  })();
  const updatedRows = db.prepare("SELECT setting_key, setting_value FROM store_settings WHERE setting_key != 'vapid_private_key'").all();
  const updatedSettings = {};
  for (const r of updatedRows) updatedSettings[r.setting_key] = r.setting_value;
  updatedSettings.paymongo_secret_configured = isPayMongoConfigured() ? "1" : "0";
  logAudit(req, "UPDATE_STORE_SETTINGS", "store_settings", "global");
  checkpointDatabase();
  emitLiveSync(["settings", "payments"], { source: "admin" });
  res.json({ message: "Store settings saved.", settings: updatedSettings });
});
adminRouter.put("/inquiries/:id", requirePermission("settings.manage"), (req, res) => {
  const id = Number(req.params.id);
  const status = ["Open", "In Progress", "Resolved"].includes(req.body?.status) ? req.body.status : "Resolved";
  db.prepare("UPDATE support_inquiries SET status = ? WHERE id = ?").run(status, id);
  logAudit(req, "UPDATE_INQUIRY_STATUS", "support_inquiries", String(id), { status });
  emitLiveSync(["inquiries"], { source: "admin" });
  res.json({ ok: true });
});
adminRouter.delete("/audit-logs/:id", requirePermission("settings.manage"), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Invalid audit log ID." });
  }
  const info = db.prepare("DELETE FROM audit_logs WHERE id = ?").run(id);
  checkpointDatabase();
  res.json({ ok: true, deleted: info.changes });
});
adminRouter.post("/audit-logs/bulk-delete", requirePermission("settings.manage"), (req, res) => {
  if (req.body?.all === true) {
    const info2 = db.prepare("DELETE FROM audit_logs").run();
    checkpointDatabase();
    return res.json({ ok: true, deleted: info2.changes });
  }
  const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const validIds = [];
  for (const val of rawIds) {
    const n = Number(val);
    if (Number.isInteger(n) && n > 0 && !validIds.includes(n)) {
      validIds.push(n);
    }
    if (validIds.length >= 500) break;
  }
  if (validIds.length === 0) {
    return res.status(400).json({ error: "No valid audit log IDs selected." });
  }
  const placeholders = validIds.map(() => "?").join(", ");
  const info = db.prepare(`DELETE FROM audit_logs WHERE id IN (${placeholders})`).run(...validIds);
  checkpointDatabase();
  res.json({ ok: true, deleted: info.changes });
});
adminRouter.post("/push/broadcast", requirePermission("settings.manage"), async (req, res) => {
  const title = sanitizeText(req.body?.title, 100);
  const message = sanitizeText(req.body?.message, 260);
  const urlInput = sanitizeText(req.body?.url, 200);
  const rawTarget = req.body?.target;
  if (!title || !message) {
    return res.status(400).json({ error: "Notification title and message are required." });
  }
  const targetUrl = urlInput && urlInput.startsWith("/") ? urlInput : "/";
  let audiences = ["customer"];
  if (rawTarget === "staff") {
    audiences = ["staff"];
  } else if (rawTarget === "all") {
    audiences = ["customer", "staff", "admin"];
  }
  const outcome = await sendPushNotification({
    audience: audiences,
    title,
    body: message,
    url: targetUrl,
    tag: "dtb-broadcast"
  });
  logAudit(req, "BROADCAST_PUSH_NOTIFICATION", "push_subscriptions", audiences.join(","), {
    title,
    sent: outcome.sent,
    failed: outcome.failed
  });
  res.json({
    ok: true,
    ...outcome,
    pushStats: getPushStats(),
    message: outcome.sent > 0 ? `Push notification delivered to ${outcome.sent} subscribed device(s).` : "No matching active push subscribers yet."
  });
});
adminRouter.post("/factory-reset", requirePermission("settings.manage"), (req, res) => {
  const confirmText = sanitizeText(req.body?.confirmText, 20).toUpperCase();
  if (confirmText !== "RESET") {
    return res.status(400).json({ error: "Type RESET to confirm clearing system data." });
  }
  const includeStaff = req.body?.includeStaff !== false;
  const includeAdmin = req.body?.includeAdmin === true;
  const resetSettings = req.body?.resetSettings !== false;
  const nextAuthEpoch = `epoch_reset_${Date.now()}`;
  const clearedTables = [
    "cart_items",
    "carts",
    "wishlist_items",
    "wishlists",
    "pc_build_items",
    "pc_builds",
    "product_reviews",
    "product_images",
    "product_categories",
    "product_variants",
    "inventory_logs",
    "inventory",
    "order_items",
    "payment_webhook_events",
    "refunds",
    "payments",
    "shipping",
    "orders",
    "products",
    "promotions",
    "coupons",
    "support_inquiries",
    "notifications",
    "audit_logs",
    "uploaded_assets",
    "push_subscriptions",
    "deleted_staff_tombstones"
  ];
  const tx = db.transaction(() => {
    for (const table of clearedTables) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
    if (includeAdmin) {
      db.prepare("DELETE FROM addresses").run();
      db.prepare("DELETE FROM customer_profiles").run();
      db.prepare("DELETE FROM user_roles").run();
      db.prepare("DELETE FROM users").run();
      db.prepare(
        `INSERT INTO store_settings (setting_key, setting_value, updated_at)
         VALUES ('auth_reset_epoch', ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      ).run(nextAuthEpoch);
    } else if (includeStaff) {
      db.prepare(
        `DELETE FROM users WHERE id NOT IN (
           SELECT user_id FROM user_roles WHERE role IN ('Super Admin', 'Admin')
         )`
      ).run();
    } else {
      db.prepare(
        `DELETE FROM users WHERE id NOT IN (
           SELECT user_id FROM user_roles WHERE role IN ('Super Admin', 'Admin', 'Staff', 'Sales Staff', 'Inventory Staff', 'Payment Staff')
         )`
      ).run();
    }
    if (resetSettings) {
      const blankKeys = [
        ["store_email", ""],
        ["store_phone", ""],
        ["store_address", ""],
        ["facebook_url", ""],
        ["messenger_url", ""],
        ["shipping_mode", "free"],
        ["shipping_base_fee_centavos", "0"],
        ["shipping_flat_fee_centavos", "0"],
        ["free_shipping_threshold_centavos", "0"],
        ["paymongo_mode", process.env.PAYMONGO_MODE || "test"],
        ["gcash_enabled", "1"],
        ["gcash_mode", "direct_qr"],
        ["gcash_account_name", ""],
        ["gcash_account_number", ""],
        ["gcash_qr_url", ""],
        ["gcash_instructions", "Scan the GCash QR code or send exact amount, then enter your GCash Reference No. below."],
        ["bpi_enabled", "1"],
        ["bpi_account_name", ""],
        ["bpi_account_number", ""],
        ["bpi_qr_url", ""],
        ["bpi_instructions", "Scan the BPI QR code or transfer to our BPI account, then enter your BPI Reference No. below."],
        ["cod_enabled", "1"],
        ["cash_payment_enabled", "1"]
      ];
      const upsertSetting = db.prepare(
        `INSERT INTO store_settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      );
      for (const [k, v] of blankKeys) {
        upsertSetting.run(k, v);
      }
    }
    const seqExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").get();
    if (seqExists) {
      const seqTables = includeAdmin ? [...clearedTables, "addresses", "customer_profiles", "users"] : clearedTables;
      const delSeq = db.prepare("DELETE FROM sqlite_sequence WHERE name = ?");
      for (const tbl of seqTables) {
        delSeq.run(tbl);
      }
    }
  });
  tx();
  if (!IS_VERCEL) {
    try {
      const uploadDir = path4.join(getUploadsRootDir(), "products");
      if (fs4.existsSync(uploadDir)) {
        for (const entry of fs4.readdirSync(uploadDir)) {
          try {
            fs4.rmSync(path4.join(uploadDir, entry), { recursive: true, force: true });
          } catch {
          }
        }
      }
    } catch {
    }
  }
  checkpointDatabase();
  emitLiveSync(["products", "inventory", "orders", "payments", "settings", "inquiries"], {
    source: "admin"
  });
  res.json({
    ok: true,
    includeStaff,
    includeAdmin,
    resetSettings,
    authEpoch: includeAdmin ? nextAuthEpoch : void 0,
    message: includeAdmin ? "System reset complete. All data and admin accounts cleared for brand-new setup." : "System data cleared. Categories, brands, and controls are ready for fresh setup."
  });
});

// src/server/routes-staff.ts
import crypto6 from "node:crypto";
import { Router as Router4 } from "express";
var staffRouter = Router4();
var STAFF_ROLES = ["Staff", "Sales Staff", "Inventory Staff", "Payment Staff"];
function requireStaffRole(allowedRoles = STAFF_ROLES) {
  return (req, res, next) => {
    if (!req.authUser) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!STAFF_ROLES.includes(req.authUser.role) || !allowedRoles.includes(req.authUser.role)) {
      return res.status(403).json({
        error: "Staff authorization required."
      });
    }
    next();
  };
}
function logStaffAudit(req, action, entityType, entityId, details = {}) {
  db.prepare(
    `INSERT INTO audit_logs (actor_user_id, actor_email, actor_role, action, entity_type, entity_id, details_json, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    req.authUser.id,
    req.authUser.email,
    req.authUser.role,
    action,
    entityType,
    entityId,
    JSON.stringify(details),
    req.ip || ""
  );
}
staffRouter.use(requireAuth);
staffRouter.use(requireStaffRole());
staffRouter.get("/overview", (_req, res) => {
  const pendingOrders = db.prepare(
    "SELECT COUNT(*) as c FROM orders WHERE order_status IN ('Pending Payment', 'Paid', 'Processing', 'Preparing Order')"
  ).get().c;
  const readyForPickupOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE order_status = 'Ready for Pickup'").get().c;
  const inTransitOrders = db.prepare("SELECT COUNT(*) as c FROM orders WHERE order_status IN ('Shipped', 'Out for Delivery')").get().c;
  const lowStockCount = db.prepare("SELECT COUNT(*) as c FROM inventory WHERE stock_qty <= low_stock_threshold").get().c;
  const pendingPayments = db.prepare("SELECT COUNT(*) as c FROM payments WHERE status = 'Pending'").get().c;
  const openInquiries = db.prepare("SELECT COUNT(*) as c FROM support_inquiries WHERE status IN ('Open', 'In Progress')").get().c;
  const activeOrders = db.prepare(
    `SELECT o.id, o.order_number, o.customer_name, o.payment_status, o.order_status, o.created_at, s.shipping_method
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       WHERE o.order_status NOT IN ('Delivered', 'Cancelled', 'Refunded')
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT 10`
  ).all();
  const lowStockAlerts = db.prepare(
    `SELECT p.id, p.sku, p.name, i.stock_qty, i.low_stock_threshold, p.status
       FROM inventory i JOIN products p ON p.id = i.product_id
       WHERE i.stock_qty <= i.low_stock_threshold
       ORDER BY i.stock_qty ASC
       LIMIT 10`
  ).all();
  res.json({
    queue: {
      pendingOrders,
      readyForPickupOrders,
      inTransitOrders,
      lowStockCount,
      pendingPayments,
      openInquiries
    },
    activeOrders,
    lowStockAlerts
  });
});
staffRouter.get("/orders", (_req, res) => {
  const orders = db.prepare(
    `SELECT o.id, o.order_number, o.customer_name, o.customer_email, o.customer_phone,
              o.shipping_address, o.city, o.province, o.postal_code, o.order_notes,
              o.subtotal_centavos, o.discount_centavos, o.shipping_fee_centavos, o.total_centavos,
              o.payment_status, o.order_status, o.is_simulated, o.created_at,
              s.carrier, s.tracking_number, s.shipping_method, s.estimated_delivery, s.shipped_at, s.delivered_at,
              s.customer_lat, s.customer_lng, s.rider_lat, s.rider_lng, s.rider_heading,
              s.rider_name, s.rider_phone, s.rider_status, s.rider_updated_at,
              p.payment_method, p.transaction_ref
       FROM orders o
       LEFT JOIN shipping s ON s.order_id = o.id
       LEFT JOIN payments p ON p.order_id = o.id
       ORDER BY o.created_at DESC, o.id DESC`
  ).all();
  const items = db.prepare("SELECT * FROM order_items").all();
  const enriched = orders.map((o) => ({
    ...o,
    items: items.filter((i) => i.order_id === Number(o.id))
  }));
  res.json(enriched);
});
var STAFF_FULFILLMENT_STATUSES = [
  "Processing",
  "Preparing Order",
  "Ready for Pickup",
  "Shipped",
  "Out for Delivery",
  "Delivered"
];
function resolveOrHydrateStaffOrder(rawId, rawOrderNumber, fallbackOrder) {
  const oid = Number(rawId);
  const orderNum = sanitizeText(rawOrderNumber || fallbackOrder?.order_number || fallbackOrder?.orderNumber, 64).toUpperCase();
  let order = Number.isInteger(oid) && oid > 0 ? db.prepare("SELECT id, order_number, user_id, order_status FROM orders WHERE id = ?").get(oid) : void 0;
  if (!order && orderNum) {
    order = db.prepare("SELECT id, order_number, user_id, order_status FROM orders WHERE UPPER(order_number) = UPPER(?) LIMIT 1").get(orderNum);
  }
  if (!order && orderNum && /^[A-Z0-9_-]{4,64}$/.test(orderNum)) {
    const fb = fallbackOrder || {};
    const custName = sanitizeText(fb.customer_name || fb.customerName, 120) || "Customer";
    const custEmail = sanitizeText(fb.customer_email || fb.customerEmail, 160) || "customer@davaotechbargain.local";
    const custPhone = sanitizeText(fb.customer_phone || fb.customerPhone, 40);
    const shipAddr = sanitizeText(fb.shipping_address || fb.shippingAddress, 300) || "Davao City";
    const city = sanitizeText(fb.city, 80) || "Davao City";
    const province = sanitizeText(fb.province, 80) || "Davao del Sur";
    const postal = sanitizeText(fb.postal_code || fb.postalCode, 20) || "8000";
    const notes = sanitizeText(fb.order_notes || fb.orderNotes, 600);
    const subtotal = Math.max(0, Math.round(Number(fb.subtotal_centavos ?? fb.subtotalCentavos ?? 0)));
    const discount = Math.max(0, Math.round(Number(fb.discount_centavos ?? fb.discountCentavos ?? 0)));
    const shippingFee = Math.max(0, Math.round(Number(fb.shipping_fee_centavos ?? fb.shippingFeeCentavos ?? 0)));
    const total = Math.max(0, Math.round(Number(fb.total_centavos ?? fb.totalCentavos ?? subtotal - discount + shippingFee)));
    const payStatusRaw = sanitizeText(fb.payment_status || fb.paymentStatus, 40);
    const payStatus = ["Pending", "Paid", "Failed", "Cancelled", "Refunded", "Partially Refunded"].includes(payStatusRaw) ? payStatusRaw : "Pending";
    const ordStatusRaw = sanitizeText(fb.order_status || fb.orderStatus, 40);
    const ordStatus = STAFF_FULFILLMENT_STATUSES.includes(ordStatusRaw) ? ordStatusRaw : "Processing";
    const info = db.prepare(
      `INSERT INTO orders (
           order_number, user_id, customer_name, customer_email, customer_phone,
           shipping_address, city, province, postal_code, order_notes,
           subtotal_centavos, discount_centavos, shipping_fee_centavos, tax_centavos, total_centavos,
           payment_status, order_status
         ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    ).run(orderNum, custName, custEmail, custPhone, shipAddr, city, province, postal, notes, subtotal, discount, shippingFee, total, payStatus, ordStatus);
    const newOid = Number(info.lastInsertRowid);
    db.prepare(
      `INSERT OR IGNORE INTO shipping (order_id, carrier, tracking_number, shipping_method, estimated_delivery)
       VALUES (?, ?, ?, ?, ?)`
    ).run(
      newOid,
      sanitizeText(fb.carrier, 80) || "DTB Express Dispatch",
      sanitizeText(fb.tracking_number || fb.trackingNumber, 120),
      sanitizeText(fb.shipping_method || fb.shippingMethod, 80) || "Door-to-Door Delivery",
      sanitizeText(fb.estimated_delivery || fb.estimatedDelivery, 80)
    );
    order = {
      id: newOid,
      order_number: orderNum,
      user_id: null,
      order_status: ordStatus
    };
  }
  return order;
}
staffRouter.put("/orders/:id/status", (req, res) => {
  const nextStatus = req.body?.orderStatus;
  if (!STAFF_FULFILLMENT_STATUSES.includes(nextStatus)) {
    return res.status(403).json({
      error: "Staff can only update fulfillment stages (Processing through Delivered). Cancellations and refunds require Store Admin."
    });
  }
  const order = resolveOrHydrateStaffOrder(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === "object" ? req.body.fallbackOrder : void 0
  );
  if (!order) return res.status(404).json({ error: "Order not found." });
  const oid = order.id;
  if (order.order_status === "Cancelled" || order.order_status === "Refunded") {
    return res.status(400).json({ error: `Order is already ${order.order_status} and locked.` });
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.transaction(() => {
    db.prepare("UPDATE orders SET order_status = ?, updated_at = ? WHERE id = ?").run(nextStatus, now, oid);
    if (nextStatus === "Shipped") {
      db.prepare("UPDATE shipping SET shipped_at = COALESCE(shipped_at, ?), updated_at = ? WHERE order_id = ?").run(
        now,
        now,
        oid
      );
    } else if (nextStatus === "Delivered") {
      db.prepare("UPDATE shipping SET delivered_at = COALESCE(delivered_at, ?), updated_at = ? WHERE order_id = ?").run(
        now,
        now,
        oid
      );
    }
    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'Staff Updated Order', ?, 'info', '/admin?tab=orders')`
    ).run(`${req.authUser.fullName} (${req.authUser.role}) set ${order.order_number} to ${nextStatus}.`);
  })();
  checkpointDatabase();
  void sendPushNotification({
    audience: "admin",
    title: "Staff Updated Order",
    body: `${req.authUser.fullName} (${req.authUser.role}) set ${order.order_number} to ${nextStatus}.`,
    url: "/admin?tab=orders",
    tag: `dtb-staff-order-${order.order_number}`
  });
  void sendPushNotification({
    audience: "customer",
    userId: order.user_id,
    orderNumber: order.order_number,
    title: `Order ${nextStatus}`,
    body: `Order ${order.order_number} status updated to ${nextStatus}.`,
    url: `/track/${order.order_number}`,
    tag: `dtb-order-${order.order_number}`
  });
  logStaffAudit(req, "STAFF_UPDATE_ORDER_STATUS", "orders", String(oid), {
    orderNumber: order.order_number,
    from: order.order_status,
    to: nextStatus
  });
  emitLiveSync(["orders"], { source: "staff", orderId: oid });
  res.json({ message: `Order ${order.order_number} updated to ${nextStatus}.`, orderId: oid });
});
staffRouter.put("/orders/:id/shipping", (req, res) => {
  const carrier = sanitizeText(req.body?.carrier, 80);
  const trackingNumber = sanitizeText(req.body?.trackingNumber, 120);
  const estimatedDelivery = sanitizeText(req.body?.estimatedDelivery, 80);
  const order = resolveOrHydrateStaffOrder(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === "object" ? req.body.fallbackOrder : void 0
  );
  if (!order) return res.status(404).json({ error: "Order not found." });
  const oid = order.id;
  db.prepare(
    `INSERT INTO shipping (order_id, carrier, tracking_number, estimated_delivery, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(order_id) DO UPDATE SET
       carrier = excluded.carrier,
       tracking_number = excluded.tracking_number,
       estimated_delivery = excluded.estimated_delivery,
       updated_at = datetime('now')`
  ).run(oid, carrier, trackingNumber, estimatedDelivery);
  checkpointDatabase();
  void sendPushNotification({
    audience: "customer",
    userId: order.user_id,
    orderNumber: order.order_number,
    title: `Shipping Update (${order.order_number})`,
    body: trackingNumber ? `Courier: ${carrier || "Assigned"} \xB7 Tracking #${trackingNumber}` : `Delivery tracking details updated for order ${order.order_number}.`,
    url: `/track/${order.order_number}`,
    tag: `dtb-ship-${order.order_number}`
  });
  logStaffAudit(req, "STAFF_UPDATE_SHIPPING", "shipping", String(oid), {
    orderNumber: order.order_number,
    carrier,
    trackingNumber
  });
  emitLiveSync(["orders"], { source: "staff", orderId: oid });
  res.json({ message: "Courier tracking details updated.", orderId: oid });
});
function parseValidCoord(latRaw, lngRaw) {
  if (latRaw === void 0 || latRaw === null || latRaw === "" || lngRaw === void 0 || lngRaw === null || lngRaw === "") {
    return null;
  }
  const lat = Number(latRaw);
  const lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}
staffRouter.put("/orders/:id/location", (req, res) => {
  const order = resolveOrHydrateStaffOrder(
    req.params.id,
    req.body?.orderNumber,
    req.body?.fallbackOrder && typeof req.body.fallbackOrder === "object" ? req.body.fallbackOrder : void 0
  );
  if (!order) return res.status(404).json({ error: "Order not found." });
  const oid = order.id;
  const riderCoords = parseValidCoord(req.body?.riderLat, req.body?.riderLng);
  const customerCoords = parseValidCoord(req.body?.customerLat, req.body?.customerLng);
  const riderHeading = req.body?.riderHeading !== void 0 && req.body?.riderHeading !== null && Number.isFinite(Number(req.body.riderHeading)) ? Number(req.body.riderHeading) : null;
  const riderName = sanitizeText(req.body?.riderName, 100);
  const riderPhone = sanitizeText(req.body?.riderPhone, 40);
  const riderStatus = sanitizeText(req.body?.riderStatus, 80);
  const requestedOrderStatus = req.body?.orderStatus;
  if (!riderCoords && !customerCoords && !riderStatus && !riderName) {
    return res.status(400).json({ error: "Provide valid rider GPS coordinates or delivery status." });
  }
  const existingShip = db.prepare("SELECT * FROM shipping WHERE order_id = ?").get(oid);
  const nextRiderLat = riderCoords ? riderCoords.lat : existingShip?.rider_lat ?? null;
  const nextRiderLng = riderCoords ? riderCoords.lng : existingShip?.rider_lng ?? null;
  const nextCustomerLat = customerCoords ? customerCoords.lat : existingShip?.customer_lat ?? null;
  const nextCustomerLng = customerCoords ? customerCoords.lng : existingShip?.customer_lng ?? null;
  const nextRiderName = riderName || String(existingShip?.rider_name || req.authUser.fullName);
  const nextRiderPhone = riderPhone || String(existingShip?.rider_phone || "");
  const nextRiderStatus = riderStatus || String(existingShip?.rider_status || "On the way");
  const now = (/* @__PURE__ */ new Date()).toISOString();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO shipping (
         order_id, customer_lat, customer_lng, rider_lat, rider_lng, rider_heading,
         rider_name, rider_phone, rider_status, rider_updated_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(order_id) DO UPDATE SET
         customer_lat = excluded.customer_lat,
         customer_lng = excluded.customer_lng,
         rider_lat = excluded.rider_lat,
         rider_lng = excluded.rider_lng,
         rider_heading = COALESCE(excluded.rider_heading, shipping.rider_heading),
         rider_name = excluded.rider_name,
         rider_phone = excluded.rider_phone,
         rider_status = excluded.rider_status,
         rider_updated_at = excluded.rider_updated_at,
         updated_at = excluded.updated_at`
    ).run(
      oid,
      nextCustomerLat,
      nextCustomerLng,
      nextRiderLat,
      nextRiderLng,
      riderHeading,
      nextRiderName,
      nextRiderPhone,
      nextRiderStatus,
      now,
      now
    );
    if (requestedOrderStatus && STAFF_FULFILLMENT_STATUSES.includes(requestedOrderStatus) && order.order_status !== "Cancelled" && order.order_status !== "Refunded" && order.order_status !== requestedOrderStatus) {
      db.prepare("UPDATE orders SET order_status = ?, updated_at = ? WHERE id = ?").run(
        requestedOrderStatus,
        now,
        oid
      );
      if (requestedOrderStatus === "Shipped") {
        db.prepare("UPDATE shipping SET shipped_at = COALESCE(shipped_at, ?), updated_at = ? WHERE order_id = ?").run(
          now,
          now,
          oid
        );
      } else if (requestedOrderStatus === "Delivered") {
        db.prepare("UPDATE shipping SET delivered_at = COALESCE(delivered_at, ?), updated_at = ? WHERE order_id = ?").run(
          now,
          now,
          oid
        );
      }
    }
  })();
  checkpointDatabase();
  emitLiveSync(["orders"], { source: "staff", orderId: oid });
  res.json({
    ok: true,
    orderId: oid,
    riderLat: nextRiderLat,
    riderLng: nextRiderLng,
    customerLat: nextCustomerLat,
    customerLng: nextCustomerLng,
    riderName: nextRiderName,
    riderPhone: nextRiderPhone,
    riderStatus: nextRiderStatus,
    riderUpdatedAt: now
  });
});
function resolveSafeStaffImageUrl(raw) {
  const val = sanitizeText(raw, 15e5);
  if (!val) return "";
  if (val.startsWith("/src/assets/images/") || val.startsWith("/uploads/products/")) return val;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(val)) return val.replace(/\s+/g, "");
  if (isValidHttpUrl(val)) return val;
  return "";
}
function resolveOrHydrateStaffProduct(rawProductId, rawSku, fallbackProduct) {
  const numericId = Number(rawProductId);
  const skuUpper = sanitizeText(rawSku || fallbackProduct?.sku, 64).toUpperCase();
  let prod = Number.isInteger(numericId) && numericId > 0 ? db.prepare("SELECT id, name, status, sku FROM products WHERE id = ?").get(numericId) : void 0;
  if (!prod && skuUpper) {
    prod = db.prepare("SELECT id, name, status, sku FROM products WHERE UPPER(sku) = UPPER(?) LIMIT 1").get(skuUpper);
  }
  if (!prod && fallbackProduct && skuUpper) {
    const fbName = sanitizeText(fallbackProduct.name, 160);
    const fbPrice = Math.max(100, Math.round(Number(fallbackProduct.price_centavos ?? fallbackProduct.priceCentavos ?? 0)));
    if (fbName && fbPrice > 0) {
      const defaultBrand = db.prepare("SELECT id FROM brands ORDER BY id ASC LIMIT 1").get()?.id || 1;
      const defaultCat = db.prepare("SELECT id FROM categories ORDER BY id ASC LIMIT 1").get()?.id || 1;
      const reqBrand = Number(fallbackProduct.brand_id ?? fallbackProduct.brandId ?? defaultBrand);
      const reqCat = Number(fallbackProduct.category_id ?? fallbackProduct.categoryId ?? defaultCat);
      const brandExists = db.prepare("SELECT id FROM brands WHERE id = ?").get(reqBrand);
      const catExists = db.prepare("SELECT id FROM categories WHERE id = ?").get(reqCat);
      const brandId = brandExists?.id || defaultBrand;
      const categoryId = catExists?.id || defaultCat;
      const slugBase = sanitizeText(fallbackProduct.slug, 140) || fbName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "product";
      const slug = `${slugBase}-${crypto6.randomBytes(2).toString("hex")}`;
      const rawStatus = String(fallbackProduct.status || "Active");
      const fbStatus = ["Active", "Inactive", "Out of Stock"].includes(rawStatus) ? rawStatus : "Active";
      const fbSale = fallbackProduct.sale_price_centavos ?? fallbackProduct.salePriceCentavos;
      const saleCentavos = fbSale && Number(fbSale) > 0 ? Math.round(Number(fbSale)) : null;
      const fbStock = Math.max(0, Math.floor(Number(fallbackProduct.stock_qty ?? fallbackProduct.stockQty ?? 0)));
      const fbImg = resolveSafeStaffImageUrl(fallbackProduct.primary_image ?? fallbackProduct.primaryImageUrl);
      const info = db.prepare(
        `INSERT INTO products (sku, name, slug, brand_id, category_id, model, description, price_centavos, sale_price_centavos, warranty_info, status, is_featured)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        skuUpper,
        fbName,
        slug,
        brandId,
        categoryId,
        sanitizeText(fallbackProduct.model, 100),
        sanitizeText(fallbackProduct.description, 2e3),
        fbPrice,
        saleCentavos,
        sanitizeText(fallbackProduct.warranty_info ?? fallbackProduct.warrantyInfo, 160),
        fbStatus,
        fallbackProduct.is_featured || fallbackProduct.isFeatured ? 1 : 0
      );
      const newPid = Number(info.lastInsertRowid);
      db.prepare("INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)").run(newPid, categoryId);
      db.prepare("INSERT OR IGNORE INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)").run(newPid, fbStock);
      if (fbImg) {
        db.prepare("INSERT INTO product_images (product_id, image_url, alt_text, is_primary, sort_order) VALUES (?, ?, ?, 1, 0)").run(
          newPid,
          fbImg,
          fbName
        );
      }
      prod = { id: newPid, name: fbName, status: fbStatus, sku: skuUpper };
    }
  }
  if (!prod) return void 0;
  let inv = db.prepare("SELECT stock_qty, low_stock_threshold FROM inventory WHERE product_id = ?").get(prod.id);
  if (!inv) {
    const initialStock = Math.max(0, Math.floor(Number(fallbackProduct?.stock_qty ?? fallbackProduct?.stockQty ?? 0)));
    db.prepare("INSERT OR IGNORE INTO inventory (product_id, stock_qty, low_stock_threshold) VALUES (?, ?, 5)").run(
      prod.id,
      initialStock
    );
    inv = { stock_qty: initialStock, low_stock_threshold: 5 };
  }
  return {
    id: prod.id,
    name: prod.name,
    status: prod.status,
    sku: prod.sku,
    stock_qty: inv.stock_qty,
    low_stock_threshold: inv.low_stock_threshold
  };
}
staffRouter.get("/inventory", (_req, res) => {
  const stockList = db.prepare(
    `SELECT p.id, p.sku, p.name, p.slug, p.brand_id, p.category_id, p.model, p.description, p.warranty_info,
              p.status, p.price_centavos, p.sale_price_centavos, p.is_featured, p.updated_at as product_updated_at,
              (SELECT image_url FROM product_images WHERE product_id = p.id ORDER BY is_primary DESC, sort_order ASC, id DESC LIMIT 1) as primary_image,
              COALESCE(NULLIF((SELECT GROUP_CONCAT(c2.name, ', ') FROM product_categories pc JOIN categories c2 ON c2.id = pc.category_id WHERE pc.product_id = p.id), ''), c.name) as category_name,
              b.name as brand_name,
              i.stock_qty, i.reserved_qty, i.low_stock_threshold, i.warehouse_location, i.updated_at
       FROM inventory i
       JOIN products p ON p.id = i.product_id
       JOIN categories c ON c.id = p.category_id
       JOIN brands b ON b.id = p.brand_id
       ORDER BY i.stock_qty ASC, p.name ASC`
  ).all();
  const logs = db.prepare(
    `SELECT l.*, p.name as product_name, p.sku, u.full_name as staff_name
       FROM inventory_logs l
       JOIN products p ON p.id = l.product_id
       LEFT JOIN users u ON u.id = l.staff_user_id
       ORDER BY l.created_at DESC, l.id DESC LIMIT 50`
  ).all();
  res.json({ stockList, logs });
});
staffRouter.post("/inventory/adjust", (req, res) => {
  const rawProductId = req.body?.productId;
  const rawSku = req.body?.sku;
  const fallbackProduct = req.body?.fallbackProduct && typeof req.body.fallbackProduct === "object" ? req.body.fallbackProduct : void 0;
  const actionType = req.body?.actionType;
  const rawQty = Number(req.body?.quantity);
  const qty = Number.isFinite(rawQty) ? Math.floor(rawQty) : NaN;
  const reason = sanitizeText(req.body?.reason, 200) || (actionType === "in" ? "Stock In" : actionType === "out" ? "Stock Out" : "Direct Stock Update");
  const hasIdOrSku = Number(rawProductId) > 0 || Boolean(sanitizeText(rawSku || fallbackProduct?.sku, 64));
  if (!hasIdOrSku || !["in", "out", "set"].includes(actionType) || !Number.isFinite(qty) || qty < 0 || (actionType === "in" || actionType === "out") && qty <= 0) {
    return res.status(400).json({
      error: actionType === "set" ? "Enter a valid stock count (0 or higher)." : "Select Stock In or Stock Out with a quantity greater than 0."
    });
  }
  try {
    const result = db.transaction(() => {
      const target = resolveOrHydrateStaffProduct(rawProductId, rawSku, fallbackProduct);
      if (!target) throw new Error("Product inventory record not found.");
      const nextStock = actionType === "in" ? target.stock_qty + qty : actionType === "out" ? target.stock_qty - qty : qty;
      if (nextStock < 0) {
        throw new Error(`Cannot reduce stock below 0 (current stock: ${target.stock_qty}).`);
      }
      db.prepare("UPDATE inventory SET stock_qty = ?, updated_at = datetime('now') WHERE product_id = ?").run(
        nextStock,
        target.id
      );
      if (nextStock === 0 && target.status === "Active") {
        db.prepare("UPDATE products SET status = 'Out of Stock', updated_at = datetime('now') WHERE id = ?").run(
          target.id
        );
      } else if (nextStock > 0 && target.status === "Out of Stock") {
        db.prepare("UPDATE products SET status = 'Active', updated_at = datetime('now') WHERE id = ?").run(target.id);
      }
      db.prepare(
        `INSERT INTO inventory_logs (product_id, previous_stock, new_stock, quantity_changed, reason, staff_user_id)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(target.id, target.stock_qty, nextStock, nextStock - target.stock_qty, reason, req.authUser.id);
      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', ?, ?, ?, '/admin?tab=inventory')`
      ).run(
        nextStock <= target.low_stock_threshold ? "Low Stock Alert (Staff Update)" : "Staff Stock Adjustment",
        `${req.authUser.fullName} adjusted ${target.name}: ${target.stock_qty} \u2192 ${nextStock} units (${reason}).`,
        nextStock <= target.low_stock_threshold ? "warning" : "info"
      );
      return {
        productId: target.id,
        sku: target.sku,
        previousStock: target.stock_qty,
        newStock: nextStock,
        productName: target.name,
        isLow: nextStock <= target.low_stock_threshold
      };
    })();
    checkpointDatabase();
    if (result.isLow) {
      void sendPushNotification({
        audience: "admin",
        title: "Low Stock Alert (Staff Update)",
        body: `${req.authUser.fullName} adjusted ${result.productName}: ${result.previousStock} \u2192 ${result.newStock} units (${reason}).`,
        url: "/admin?tab=inventory",
        tag: `dtb-stock-${result.productId}`
      });
    }
    logStaffAudit(req, "STAFF_ADJUST_INVENTORY", "inventory", String(result.productId), {
      actionType,
      qty,
      reason,
      previousStock: result.previousStock,
      newStock: result.newStock
    });
    emitLiveSync(["inventory", "products"], { source: "staff", productId: result.productId });
    res.json({ productId: result.productId, previousStock: result.previousStock, newStock: result.newStock });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Inventory adjustment failed." });
  }
});
staffRouter.get("/payments", (_req, res) => {
  const transactions = db.prepare(
    `SELECT p.id, p.transaction_ref, p.provider, p.checkout_session_id, p.payment_method, p.amount_centavos,
              p.status, p.is_simulated, p.raw_metadata_json, p.created_at, o.order_number, o.customer_name, o.order_status
       FROM payments p JOIN orders o ON o.id = p.order_id
       ORDER BY p.created_at DESC, p.id DESC`
  ).all();
  res.json({ transactions, paymongoConfigured: isPayMongoConfigured() });
});
staffRouter.post("/payments/:id/verify", async (req, res) => {
  const pid = Number(req.params.id);
  const payment = db.prepare(
    `SELECT p.*, o.order_number
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE p.id = ?`
  ).get(pid);
  if (!payment) return res.status(404).json({ error: "Payment record not found." });
  if (!payment.checkout_session_id) {
    if (payment.status === "Paid") {
      return res.json({
        providerStatus: "paid",
        isSimulated: false,
        message: "Payment is already marked as Paid."
      });
    }
    try {
      const outcome = applyVerifiedPaymentOutcome({
        orderNumber: payment.order_number,
        outcome: "paid",
        rawMetadata: { verifiedByStaff: req.authUser.fullName }
      });
      if (!outcome.ok) {
        return res.status(400).json({ error: outcome.message });
      }
      logStaffAudit(req, "STAFF_VERIFY_PAYMENT", "payments", String(pid), {
        paymentMethod: payment.payment_method,
        orderNumber: payment.order_number
      });
      db.prepare(
        `INSERT INTO notifications (target_audience, title, message, type, link_url)
         VALUES ('admin', 'Staff Verified Payment', ?, 'info', '/admin?tab=payments')`
      ).run(`${req.authUser.fullName} confirmed ${payment.payment_method} payment for ${payment.order_number}.`);
      void sendPushNotification({
        audience: "admin",
        title: "Staff Verified Payment",
        body: `${req.authUser.fullName} confirmed ${payment.payment_method} payment for ${payment.order_number}.`,
        url: "/admin?tab=payments",
        tag: `dtb-staff-pay-${payment.order_number}`
      });
      emitLiveSync(["payments", "orders", "inventory", "products"], { source: "staff" });
      return res.json({
        providerStatus: "paid",
        isSimulated: false,
        message: `${payment.payment_method} payment confirmed & marked Paid.`
      });
    } catch (err) {
      return res.status(400).json({
        error: err instanceof Error ? err.message : "Unable to verify payment."
      });
    }
  }
  try {
    const verification = await verifyCheckoutSessionWithProvider(payment.checkout_session_id);
    if (verification.providerStatus === "paid" && payment.status !== "Paid") {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber: payment.order_number,
        outcome: "paid",
        reportedAmountCentavos: verification.amountCentavos,
        paymentIntentId: verification.paymentIntentId
      });
    } else if (verification.providerStatus === "failed" && payment.status === "Pending") {
      applyVerifiedPaymentOutcome({
        checkoutSessionId: payment.checkout_session_id,
        orderNumber: payment.order_number,
        outcome: "failed"
      });
    }
    logStaffAudit(req, "STAFF_VERIFY_PAYMENT", "payments", String(pid), {
      providerStatus: verification.providerStatus,
      isSimulated: verification.isSimulated
    });
    db.prepare(
      `INSERT INTO notifications (target_audience, title, message, type, link_url)
       VALUES ('admin', 'Staff Verified Payment', ?, 'info', '/admin?tab=payments')`
    ).run(`${req.authUser.fullName} verified ${payment.order_number} (${verification.providerStatus}).`);
    void sendPushNotification({
      audience: "admin",
      title: "Staff Verified Payment",
      body: `${req.authUser.fullName} verified ${payment.order_number} (${verification.providerStatus}).`,
      url: "/admin?tab=payments",
      tag: `dtb-staff-pay-${payment.order_number}`
    });
    emitLiveSync(["payments", "orders", "inventory", "products"], { source: "staff" });
    res.json({
      providerStatus: verification.providerStatus,
      isSimulated: verification.isSimulated,
      message: `Verified via ${verification.isSimulated ? "Sandbox Gateway" : "PayMongo API"}: ${verification.providerStatus}`
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : "PayMongo verification failed." });
  }
});
staffRouter.get("/inquiries", (_req, res) => {
  const inquiries = db.prepare("SELECT id, name, email, inquiry_type, reference_code, subject, message, status, created_at FROM support_inquiries ORDER BY created_at DESC LIMIT 60").all();
  res.json(inquiries);
});
staffRouter.put("/inquiries/:id", (req, res) => {
  const id = Number(req.params.id);
  const status = ["Open", "In Progress", "Resolved"].includes(req.body?.status) ? req.body.status : "Resolved";
  const info = db.prepare("UPDATE support_inquiries SET status = ? WHERE id = ?").run(status, id);
  if (info.changes === 0) return res.status(404).json({ error: "Inquiry not found." });
  checkpointDatabase();
  logStaffAudit(req, "STAFF_UPDATE_INQUIRY_STATUS", "support_inquiries", String(id), { status });
  emitLiveSync(["inquiries"], { source: "staff" });
  res.json({ ok: true });
});

// src/server/app.ts
var dbInitialized = false;
function createApiApp() {
  if (!dbInitialized) {
    initializeDatabase();
    dbInitialized = true;
  }
  const writableUploadsRoot = getUploadsRootDir();
  const writableProductUploadsDir = path5.join(writableUploadsRoot, "products");
  fs5.mkdirSync(writableProductUploadsDir, { recursive: true });
  const bundledUploadsRoot = path5.join(getBundledDataDir(), "uploads");
  const bundledProductUploadsDir = path5.join(bundledUploadsRoot, "products");
  const app2 = express();
  app2.set("trust proxy", 1);
  app2.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: "cross-origin" },
      crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
      originAgentCluster: false,
      frameguard: false
    })
  );
  app2.use((req, res, next) => {
    const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (origin && (origin.startsWith("https://") || origin.startsWith("http://"))) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, x-auth-epoch, x-admin-snapshot, x-restore-snapshot, x-requested-with"
    );
    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }
    next();
  });
  app2.use((req, _res, next) => {
    const uploadSubpath = req.query.__upload;
    if (typeof uploadSubpath === "string" && uploadSubpath.length > 0) {
      const clean = uploadSubpath.replace(/^\/+/, "");
      req.url = `/uploads/${clean}`;
    }
    next();
  });
  app2.use("/uploads", express.static(writableUploadsRoot));
  if (bundledUploadsRoot !== writableUploadsRoot && fs5.existsSync(bundledUploadsRoot)) {
    app2.use("/uploads", express.static(bundledUploadsRoot));
  }
  app2.get("/uploads/products/:file", (req, res) => {
    const fileName = req.params.file;
    if (!/^[A-Za-z0-9._-]+$/.test(fileName)) {
      return res.status(400).end();
    }
    const writablePath = path5.join(writableProductUploadsDir, fileName);
    if (fs5.existsSync(writablePath)) {
      return res.sendFile(writablePath);
    }
    const bundledPath = path5.join(bundledProductUploadsDir, fileName);
    if (fs5.existsSync(bundledPath)) {
      return res.sendFile(bundledPath);
    }
    const row = db.prepare("SELECT mime_type, data FROM uploaded_assets WHERE filename = ?").get(fileName);
    if (!row) {
      return res.status(404).end();
    }
    try {
      fs5.mkdirSync(writableProductUploadsDir, { recursive: true });
      fs5.writeFileSync(writablePath, row.data);
    } catch {
    }
    res.setHeader("Cache-Control", "public, max-age=86400");
    return res.type(row.mime_type).send(row.data);
  });
  app2.use(
    express.json({
      limit: "10mb",
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString("utf8");
      }
    })
  );
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1e3,
    max: 250,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false },
    message: { error: "Too many authentication attempts. Please try again shortly." }
  });
  const apiLimiter = rateLimit({
    windowMs: 60 * 1e3,
    max: 1200,
    standardHeaders: true,
    legacyHeaders: false,
    validate: { xForwardedForHeader: false }
  });
  app2.get("/api/health", (_req, res) => {
    res.json({ ok: true, runtime: IS_VERCEL ? "vercel" : "node" });
  });
  app2.get("/api/events", (req, res) => {
    registerSseClient(req, res);
  });
  app2.use("/api/auth", authLimiter, authRouter);
  app2.use("/api/admin", apiLimiter, adminRouter);
  app2.use("/api/staff", apiLimiter, staffRouter);
  app2.use("/api", apiLimiter, storeRouter);
  return app2;
}

// src/server/vercel-entry.ts
var app = createApiApp();
var vercel_entry_default = app;
export {
  vercel_entry_default as default
};
