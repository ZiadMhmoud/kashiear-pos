<div align="center">
  <h1>Kashiear POS</h1>
  <p><strong>Offline-First Desktop POS & Inventory Management System for Retail & Apparel Stores</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Electron-44-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React" />
    <img src="https://img.shields.io/badge/SQLite-better--sqlite3-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite" />
    <img src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite" />
    <img src="https://img.shields.io/badge/Jest-Tested-C21325?style=flat-square&logo=jest&logoColor=white" alt="Jest" />
    <img src="https://img.shields.io/badge/Platform-Windows-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows" />
  </p>
</div>

---

## English Overview

**Kashiear POS** is a production-grade, offline-first Windows desktop Point of Sale and store management application built for clothing & retail stores using **Electron**, **React 19**, and local **SQLite** (`better-sqlite3`).

### Core Highlights
- **Fast POS Checkout**: Search by name, SKU, or USB HID barcode scanner, apply discounts/coupons, hold & resume invoices, and accept Cash, Card, or Credit (deferred) payments.
- **Inventory & Apparel Variants**: Manage products, sizes, colors, SKUs, low-stock alerts, and barcode label printing.
- **Customers, Suppliers & Returns**: Track customer debts/credit sales, supplier purchase invoices & payments, and returns/exchanges linked to original invoices.
- **Shifts & Financial Reports**: Cash drawer open/close, shift expenses, **X/Z reports**, sales & profit analytics, and Excel (`.xlsx`) export.
- **Security & Reliability**: First-run admin onboarding (no default credentials), `bcrypt` password hashing, `admin`/`cashier` RBAC, automated backups on exit (last 5 retained), manual backup/restore, and `electron-updater` support.
- **Testing & API Tooling**: Unit/integration tests via **Jest**, ESLint + Prettier quality gates (`prebuild` check), and a local Express/REST test server (`npm run api`) with an included [Postman Collection](./Kashiear-POS.postman_collection.json).

### Architecture

![Kashiear POS Architecture](./rulse/design.png)

---

## التوثيق الكامل (العربية)

نظام كاشير وإدارة متكامل لمحلات الملابس، مبني باستخدام Electron وReact، ويعمل محليًا على Windows باستخدام قاعدة بيانات SQLite.

## المزايا

- نقطة بيع مع البحث بالاسم وSKU والباركود.
- سلة مشتريات وخصومات وكوبونات ودفع نقدي أو بطاقة أو آجل.
- تعليق الفواتير واستكمالها لاحقًا.
- إدارة المنتجات والمتغيرات والمقاسات والألوان والمخزون.
- SKU وباركود وتنبيهات نقص المخزون وطباعة ملصقات الباركود.
- إدارة العملاء والمديونيات والبيع الآجل.
- إدارة الموردين وفواتير الشراء والمدفوعات.
- المرتجعات والاستبدال وربط العمليات بالفواتير الأصلية.
- الورديات وفتح وإغلاق الدرج ومصروفات الوردية وتقارير X/Z.
- تقارير المبيعات والأرباح والمنتجات الأكثر مبيعًا.
- إدارة المستخدمين والأدوار: مدير وكاشير.
- نسخ احتياطي واستعادة ونسخ تلقائي عند إغلاق التطبيق.
- طباعة الإيصالات وتصدير البيانات إلى Excel.
- إعدادات المتجر والشعار.
- تحديث تلقائي لنسخ Windows الموزعة عند تفعيل رابط التحديث.

## توحيد إرجاع النسخ الاحتياطي

تُعيد خدمات النسخ الاحتياطي نتيجة موحدة تحتوي على `filePath` و`path` بنفس القيمة، حتى
تظل واجهات الاستخدام والتكاملات القديمة متوافقة:

```js
{ success: true, filePath: 'C:\\backups\\shop.db', path: 'C:\\backups\\shop.db' }
```

وعند الفشل تُعاد نتيجة واضحة مع رسالة، وتُسجل التفاصيل في سجل الأخطاء المركزي:

```js
{ success: false, message: 'فشل النسخ الاحتياطي: ...', filePath: null, path: null }
```

تستخدم الخدمات الحرجة `logError` لتسجيل السياق والخطأ دون إخفائه عن طبقة الاستدعاء:

```js
const { logError } = require('./logger.service');
logError('SettingsBackup', error);
```

## تسجيل الدخول والإعداد الأولي

لا يوجد حساب مدير افتراضي مثل `admin/admin123`.

عند أول تشغيل، إذا لم توجد حسابات في قاعدة البيانات، تظهر صفحة **الإعداد لأول مرة** لإنشاء حساب المدير:

1. أدخل اسم مستخدم المدير.
2. أدخل كلمة مرور لا تقل عن 6 أحرف وأكدها.
3. يحفظ التطبيق كلمة المرور باستخدام `bcrypt`، ثم يسجل دخول المدير تلقائيًا.
4. يستطيع المدير بعد ذلك إنشاء حسابات الكاشير من صفحة إدارة المستخدمين.

بعد إنشاء الحسابات، تظهر صفحة **تسجيل الدخول** العادية. الحسابات المعطلة لا يمكنها تسجيل الدخول، وإجراءات الإدارة محمية بدور المدير.

## التشغيل في وضع التطوير

تثبيت الاعتمادات:

```bash
npm install
```

تشغيل التطبيق:

```bash
npm start
```

تشغيل خادم Vite للواجهة فقط:

```bash
npm run dev
```

تشغيل خادم REST المحلي المخصص لاختبارات Postman فقط:

```bash
npm run api
```

لا يتم تشغيل `api-server.js` تلقائيًا مع تطبيق Electron، وهو مخصص للتطوير والاختبار المحلي.

## جودة الكود والاختبارات

```bash
npm run lint
npm test
```

الأمر `npm run build` يشغل `npm run lint` تلقائيًا أولًا عن طريق `prebuild`. لذلك يجب إصلاح أخطاء ESLint قبل إنشاء نسخة إنتاج.

## بناء نسخة Windows

```bash
npm run package:win
```

أو لإنشاء نسخة مجلد غير مثبتة:

```bash
npm run package:dir
```

تتضمن عملية التغليف بناء الواجهة وإعادة بناء `better-sqlite3` وإنشاء نسخة Windows بواسطة `electron-builder`. الملفات الناتجة تكون داخل `release/`.

## مكان تخزين البيانات

يخزن Electron قاعدة البيانات داخل مجلد بيانات المستخدم:

```text
%APPDATA%\kashiear\shop.db
%APPDATA%\kashiear\backups\
```

قد تبقى قاعدة البيانات بعد إزالة التطبيق، وهذا يحافظ على بيانات المتجر عند التحديث أو إعادة التثبيت.

## النسخ الاحتياطي والاستعادة

- النسخ التلقائي يتم عند إغلاق التطبيق، مع الاحتفاظ بآخر 5 نسخ تلقائية.
- النسخ اليدوي والاستعادة متاحان للمدير فقط.
- الاستعادة تستبدل قاعدة البيانات الحالية، لذلك يجب أخذ نسخة احتياطية قبل تنفيذها.
- بعد الاستعادة قد يحتاج التطبيق إلى إعادة التشغيل حتى يفتح قاعدة البيانات الجديدة بصورة صحيحة.

## الأدوار والصلاحيات

### المدير `admin`

يمتلك صلاحية إدارة المنتجات والعملاء والموردين والتقارير والمستخدمين والإعدادات والنسخ الاحتياطي والاستعادة وطباعة ملصقات الباركود.

### الكاشير `cashier`

يمتلك صلاحية نقطة البيع والمرتجعات والطباعة المرتبطة بالبيع، ولا يستطيع تنفيذ إجراءات الإدارة أو تعديل إعدادات المتجر أو إدارة النسخ الاحتياطية.

## قارئ الباركود والطباعة

يدعم التطبيق قارئات الباركود التي تعمل كلوحة مفاتيح USB HID، ولا تحتاج عادةً إلى تعريف خاص. يمكن اختبار الطباعة بطابعة فعلية أو باستخدام خيار `Save as PDF` من نافذة الطباعة.

## التحديث التلقائي

التحديث التلقائي يعمل فقط في نسخة Windows المعبأة، وعند ضبط المتغير `KASHIEAR_UPDATE_URL` على مجلد يحتوي على ملفات `latest.yml` والمثبت وملف blockmap:

```powershell
$env:KASHIEAR_UPDATE_URL = "https://updates.example.com/kashiear/"
npm run package:win
```

يجب رفع ملفات الإصدار الموجودة في `release/` إلى رابط التحديث. لا تفعل التحديث التلقائي أثناء التطوير.

## اختبار إصدار Windows

قبل التسليم، نفذ القائمة التالية على جهاز Windows، ويفضل جهازًا لا يحتوي على Node.js أو VS Code:

1. شغل ملف التثبيت من `release/` وتأكد من فتح المثبت وإمكانية اختيار مكان التثبيت وإنشاء اختصار سطح المكتب.
2. افتح التطبيق من الاختصار وتأكد من ظهور صفحة الإعداد لأول مرة عند عدم وجود قاعدة بيانات، ثم أنشئ حساب المدير.
3. سجل الخروج وسجل الدخول من صفحة الدخول العادية باستخدام بيانات الحساب الذي أنشأته.
4. أضف منتجًا وسجل عملية بيع، أغلق التطبيق تمامًا، ثم افتحه وتأكد من بقاء البيانات.
5. اختبر طباعة فاتورة فعلية أو استخدم `Save as PDF`.
6. اختبر قارئ الباركود والصوت وإضافة المنتج إلى السلة من نقطة البيع.
7. أضف صورة لمنتج وتأكد من ظهورها بعد إعادة تشغيل التطبيق.
8. اختبر النسخ الاحتياطي والاستعادة بحساب المدير.
9. احذف التطبيق من Windows وتأكد من نجاح الإزالة، ثم تحقق من بقاء أو حذف `%APPDATA%\kashiear` حسب سياسة المنتج.
10. تأكد أن التطبيق يعمل دون Node.js أو VS Code أو أدوات تطوير.

## هيكل المشروع

```text
kashiear-pos/
├── electron/
│   ├── database/       # SQLite والمخططات وعمليات migration
│   ├── repositories/   # استعلامات قاعدة البيانات
│   ├── services/       # منطق العمل والتحقق
│   └── handlers/       # Electron IPC handlers
├── src/                # واجهة React
│   ├── pages/
│   ├── components/
│   └── hooks/
├── build/              # أيقونة التطبيق
└── release/            # نواتج التغليف المحلية
```

## متطلبات التطوير

- Node.js.
- npm أو pnpm.
- Windows مطلوب عادةً لإنشاء واختبار حزمة Windows النهائية.
