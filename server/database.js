const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

const dataDirectory = path.join(__dirname, "..", "data");

if (!fs.existsSync(dataDirectory)) {
    fs.mkdirSync(dataDirectory, { recursive: true });
}

const dbPath = path.join(dataDirectory, "restaurant.db");

const db = new Database(dbPath);

db.pragma("foreign_keys = ON");

db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password TEXT NOT NULL,
        recovery_email TEXT,
        reset_token_hash TEXT,
        reset_token_expires_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,

        category_type TEXT NOT NULL DEFAULT 'restaurant'
            CHECK(category_type IN ('restaurant', 'cafe')),

        display_order INTEGER DEFAULT 0,
        active INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS menu_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        price REAL NOT NULL DEFAULT 0,
        image TEXT,
        veg INTEGER DEFAULT 1,
        available INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (category_id)
            REFERENCES categories(id)
            ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS restaurant_tables (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        table_number TEXT NOT NULL UNIQUE,
        active INTEGER DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        order_number TEXT NOT NULL UNIQUE,

        order_type TEXT NOT NULL
            CHECK(order_type IN ('dine_in', 'takeaway')),

        table_number TEXT,

        customer_name TEXT,
        customer_phone TEXT,
        pickup_time TEXT,

        subtotal REAL NOT NULL DEFAULT 0,
        tax REAL NOT NULL DEFAULT 0,
        total REAL NOT NULL DEFAULT 0,

        status TEXT NOT NULL DEFAULT 'new'
            CHECK(status IN (
                'new',
                'accepted',
                'preparing',
                'ready',
                'completed',
                'cancelled'
            )),

        notes TEXT,

        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS order_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,

        order_id INTEGER NOT NULL,
        menu_item_id INTEGER NOT NULL,

        item_name TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 1,
        price REAL NOT NULL DEFAULT 0,
        total REAL NOT NULL DEFAULT 0,

        FOREIGN KEY (order_id)
            REFERENCES orders(id)
            ON DELETE CASCADE,

        FOREIGN KEY (menu_item_id)
            REFERENCES menu_items(id)
    );

    CREATE TABLE IF NOT EXISTS business_settings (
        id INTEGER PRIMARY KEY CHECK(id = 1),

        restaurant_name TEXT NOT NULL DEFAULT 'My Restaurant',

        description TEXT,

        phone TEXT,

        email TEXT,

        address TEXT,

        opening_hours TEXT,

        logo TEXT,

        tax_rate REAL NOT NULL DEFAULT 5,

        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
`);

/* =====================================================
   CATEGORY TYPE MIGRATION
===================================================== */

function addCategoryTypeColumn() {

    const columns =
        db.prepare(
            "PRAGMA table_info(categories)"
        ).all();

    const exists =
        columns.some(
            column =>
                column.name === "category_type"
        );

    if (!exists) {

        db.exec(`
            ALTER TABLE categories
            ADD COLUMN category_type
            TEXT NOT NULL
            DEFAULT 'restaurant'
        `);

    }
}


addCategoryTypeColumn();


/* =====================================================
   BUSINESS SETTINGS MIGRATION
===================================================== */

function addColumnIfMissing(
    table,
    column,
    definition
) {

    const columns =
        db.prepare(
            `PRAGMA table_info(${table})`
        ).all();

    const exists =
        columns.some(
            item =>
                item.name === column
        );

    if (!exists) {

        db.exec(
            `ALTER TABLE ${table}
             ADD COLUMN ${column}
             ${definition}`
        );

    }
}


addColumnIfMissing(
    "business_settings",
    "description",
    "TEXT"
);


addColumnIfMissing(
    "business_settings",
    "email",
    "TEXT"
);


addColumnIfMissing(
    "business_settings",
    "opening_hours",
    "TEXT"
);


/* =====================================================
   ADMIN ACCOUNT / PASSWORD RECOVERY MIGRATION
===================================================== */

addColumnIfMissing(
    "admins",
    "recovery_email",
    "TEXT"
);


addColumnIfMissing(
    "admins",
    "reset_token_hash",
    "TEXT"
);


addColumnIfMissing(
    "admins",
    "reset_token_expires_at",
    "DATETIME"
);


const categoryCount = db
    .prepare("SELECT COUNT(*) AS count FROM categories")
    .get();

if (categoryCount.count === 0) {
    const insertCategory = db.prepare(`
        INSERT INTO categories
        (name, category_type, display_order)
        VALUES (?, ?, ?)
    `);

    const categories = [
        ["Starters", "restaurant", 1],
        ["Main Course", "restaurant", 2],
        ["Biryani", "restaurant", 3],
        ["Desserts", "restaurant", 4],
        ["Beverages", "restaurant", 5],

        ["Coffee", "cafe", 6],
        ["Tea", "cafe", 7],
        ["Milkshakes", "cafe", 8],
        ["Fresh Juices", "cafe", 9],
        ["Cakes", "cafe", 10],
        ["Pastries", "cafe", 11],
        ["Sandwiches", "cafe", 12],
        ["Burgers", "cafe", 13],
        ["Pizza", "cafe", 14],
        ["Snacks", "cafe", 15]
    ];

    const transaction = db.transaction(() => {
        for (const category of categories) {
            insertCategory.run(
                category[0],
                category[1],
                category[2]
            );
        }
    });

    transaction();
}

const tableCount = db
    .prepare("SELECT COUNT(*) AS count FROM restaurant_tables")
    .get();

if (tableCount.count === 0) {
    const insertTable = db.prepare(`
        INSERT INTO restaurant_tables (table_number)
        VALUES (?)
    `);

    const transaction = db.transaction(() => {
        for (let i = 1; i <= 20; i++) {
            insertTable.run(String(i));
        }
    });

    transaction();
}

const settingsCount = db
    .prepare("SELECT COUNT(*) AS count FROM business_settings")
    .get();

if (settingsCount.count === 0) {
    db.prepare(`
        INSERT INTO business_settings
        (id, restaurant_name, tax_rate)
        VALUES (1, 'My Restaurant', 5)
    `).run();
}

console.log("Database initialized successfully.");

module.exports = db;