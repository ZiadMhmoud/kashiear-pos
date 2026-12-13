# معمارية التطبيق

## نظرة عامة

تطبيق سطح المكتب مبني بـ Electron وReact/Vite. الواجهة لا تتصل بقاعدة البيانات مباشرة؛ الطلبات تمر عبر واجهة محددة في preload ثم معالجات IPC في العملية الرئيسية.

```mermaid
flowchart LR
  UI["واجهة React / Vite<br/>src/"] --> Bridge["window.electronAPI<br/>electron/preload.js"]
  Bridge --> IPC["IPC invoke"]
  IPC --> Guard["safeHandle<br/>الترخيص والتحقق والصلاحيات"]
  Guard --> Handler["Handlers<br/>electron/handlers/"]
  Handler --> Service["Services<br/>electron/services/"]
  Service --> Repo["Repositories<br/>electron/repositories/"]
  Repo --> DB["SQLite محلية<br/>electron/database/"]
  Service --> External["خدمات خارجية اختيارية<br/>Central API / ETA / GitHub"]
```

## مسؤولية الطبقات

- **Renderer (`src/`)**: الشاشات والتفاعل والعرض. يستدعي وظائف `window.electronAPI` بدل استخدام `ipcRenderer` مباشرة.
- **Preload (`electron/preload.js`)**: يعرّف وظائف آمنة ومحددة عبر `contextBridge.exposeInMainWorld`. لا تضف واجهة عامة لتنفيذ IPC اعتباطي.
- **Handlers (`electron/handlers/`)**: تسجل قنوات IPC وتحوّل مدخلاتها إلى استدعاءات الخدمة. غالبًا تمر عبر `safeHandle`.
- **`safeHandle` والصلاحيات**: يطبقان فحوص الترخيص، التحقق من المخطط عند تعريفه، حد الطلبات، الجلسة، والصلاحيات المناسبة للقناة.
- **Services (`electron/services/`)**: منطق العمل وتنسيق المعاملات والملفات والخدمات الخارجية.
- **Repositories (`electron/repositories/`)**: استعلامات القراءة والكتابة وتفاصيل التخزين.
- **Database (`electron/database/`)**: اتصال SQLite، المخطط الأساسي، وترقيات `user_version`.

إعداد نافذة Electron يفعّل `contextIsolation` و`sandbox` ويعطّل `nodeIntegration`. حافظ على هذه الحدود عند إضافة نافذة أو preload جديد.

## تخزين محلي وخدمات اختيارية

قاعدة SQLite وملفات المستخدم تحفظ محليًا على الجهاز. توجد مكونات مركزية وخدمات اختيارية مثل PostgreSQL وRedis والمزامنة وETA؛ إعداداتها ليست شرطًا لكل تشغيل محلي، ويجب الرجوع إلى `.env.example` وملفات الخدمة المعنية قبل تفعيلها.

## تتبع طلب جديد

عند إضافة عملية جديدة، تتبع المسار التالي:

1. واجهة محددة في `preload.js`.
2. قناة IPC مسجلة في handler مناسب، مع تحقق ومدخلات وصلاحية واضحة.
3. منطق العمل في service؛ لا تضع قواعد العمل في JSX أو داخل استعلام repository.
4. استعلامات parameterized في repository، مع معاملة عند تحديث عدة سجلات مترابطة.
5. اختبار يغطي النجاح، المدخلات المرفوضة، وحالة الفشل أو التراجع.

روابط مرجعية: [خريطة المعمارية](../architecture/architecture-map.md)، [إعداد التطوير](development-setup.md)، [الأمان والصلاحيات](security-and-permissions.md).

