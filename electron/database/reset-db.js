const Database = require('better-sqlite3-multiple-ciphers');
const path = require('node:path');
const fs = require('node:fs');
const { getDbKeyHex, hasDbKey, isPlaintextSqliteFile, openEncryptedDatabase } = require('../security/dbKey');

/**
 * Reset / Zero Database Script
 * تصفير قاعدة البيانات بالكامل لبدء جلسة جديدة وحساب مدير أول من الصفر
 */

const targetPaths = [
  path.join(__dirname, '..', '..', 'data', 'shop.db'),
  path.join(process.env.APPDATA || '', 'kashiear', 'shop.db'),
];

console.log('--- بدء تصفير قواعد البيانات بالكامل ---');

for (const dbPath of targetPaths) {
  if (!fs.existsSync(dbPath)) {
    console.log(`[تجاوز] الملف غير موجود: ${dbPath}`);
    continue;
  }

  console.log(`[معالجة] تصفير قاعدة البيانات: ${dbPath}`);
  let db;
  try {
    const dir = path.dirname(dbPath);
    db = !isPlaintextSqliteFile(dbPath) && hasDbKey(dir)
      ? openEncryptedDatabase(dbPath, { keyHex: getDbKeyHex(dir) })
      : new Database(dbPath);
    db.pragma('foreign_keys = OFF');

    // List of tables to empty completely
    const tablesToWipe = [
      'users',
      'user_activity',
      'shifts',
      'sales',
      'sale_items',
      'returns',
      'customers',
      'customer_payments',
      'customer_power_of_attorneys',
      'legal_client_interactions',
      'products',
      'product_variants',
      'warehouse_stock',
      'inventory_movements',
      'inventory_transfers',
      'inventory_transfer_items',
      'inventory_counts',
      'inventory_count_items',
      'categories',
      'cashier_audit_logs',
      'notifications',
      'attendance_records',
      'leave_requests',
      'appointments',
      'appointment_resources',
      'appointment_services',
      'appointment_holidays',
      'salon_chairs',
      'salon_services',
      'salon_service_sales',
      'salon_coupons',
      'subscriptions',
      'subscription_packages',
      'gym_classes',
      'gym_trainers',
      'gym_class_attendees',
    ];

    for (const tbl of tablesToWipe) {
      try {
        const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tbl);
        if (exists) {
          db.prepare(`DELETE FROM ${tbl}`).run();
        }
      } catch (err) {
        console.warn(`تحذير أثناء مسح جدول ${tbl}:`, err.message);
      }
    }

    // Reset Onboarding State
    try {
      const hasOnboarding = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'onboarding_state'").get();
      if (hasOnboarding) {
        db.prepare('DELETE FROM onboarding_state').run();
        db.prepare(`
          INSERT INTO onboarding_state (id, is_completed, current_step, selected_sector, custom_sector_name, setup_summary_json, completed_at)
          VALUES (1, 0, 1, NULL, NULL, '{}', NULL)
        `).run();
      }
    } catch (oErr) {
      console.warn('تحذير أثناء تصفير معالج التهيئة:', oErr.message);
    }

    // Clear session tokens and initial setup settings
    try {
      const hasSettings = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get();
      if (hasSettings) {
        db.prepare("DELETE FROM settings WHERE key IN ('last_active_session_token', 'business_type', 'onboarding_completed', 'onboarding_sector', 'store_name')").run();
      }
    } catch (sErr) {
      console.warn('تحذير أثناء تصفير الإعدادات:', sErr.message);
    }

    // Vacuum database to reclaim space
    try {
      db.prepare('VACUUM').run();
    } catch {}

    db.close();
    console.log(`✅ تم تصفير قاعدة البيانات بنجاح: ${dbPath}`);
  } catch (dbErr) {
    console.error(`❌ خطأ أثناء تصفير ${dbPath}:`, dbErr.message);
  }
}

console.log('--- انتهى تصفير قاعدة البيانات: النظام جاهز لإنشاء حساب المدير وتسجيل الدخول من جديد ---');
