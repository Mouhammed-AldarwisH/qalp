# 4. البناء والاعتماديات

الملفات: `package.json`, `vite.config.ts`, `vercel.json`, `.env.example`, `.gitignore`

## ما نفحصه
- [ ] `npm audit` بلا ثغرات high/critical.
- [ ] الاعتماديات: هل `@google/genai` أو مشابه مستخدم فعلاً؟ إن نعم، المفتاح في bundle = مكشوف.
- [ ] `VITE_*` في `.env`: أي متغير بهذه البادئة يُضمَّن في الواجهة علناً.
- [ ] `.gitignore` يستثني `.env` و`.env.local`.
- [ ] `vercel.json`: CSP يمنع inline script وexternal origins غير ضرورية، `X-Frame-Options`, `Referrer-Policy`.
- [ ] `vite.config.ts`: لا `define` يسرّب متغيرات، لا sourcemap في الإنتاج (اختياري).
- [ ] حزم غير مستخدمة تُحذف (تقليل سطح supply chain).
- [ ] `package-lock.json` موجود ومثبّت.

## كيف نتحقق
1. `npm audit --omit=dev` و`npx depcheck`.
2. `npm run build` ثم `grep -r "AIza\|sk-" dist/` للبحث عن مفاتيح في الناتج.
3. اقرأ `vercel.json` و`.env.example` كاملين.

## النتائج

### ما هو سليم ✅
- `.gitignore` يستثني `.env*` ويُبقي `.env.example` فقط. `GEMINI_API_KEY` بلا بادئة `VITE_` → Vite لا يضمّنه في الواجهة حتى لو وُجد.
- `@google/genai` **غير مستخدم** في `src/` إطلاقاً → لا مفتاح في bundle، ولا اتصال بـ Google AI. (تحقق بـ grep، لا ببناء `dist`.)
- `package-lock.json` موجود. `X-Frame-Options: DENY` و`nosniff` و`Referrer-Policy` و`Permissions-Policy` مضبوطة.
- `vite.config.ts` لا يسرّب متغيرات عبر `define`.

### نتيجة `npm audit`: 7 (3 high، 4 moderate)

| # | الخطورة | الحزمة | الأثر الفعلي |
|---|---|---|---|
| 4.1 | **عالٍ** | `xlsx@0.18.5` (SheetJS) | **الوحيدة التي تصل للمستخدم.** ثغرتان بلا إصلاح على npm: ReDoS (CVE-2024-22363) → ملف xlsx خبيث يجمّد التبويب، وPrototype Pollution (CVE-2023-30533) → ملف خبيث يعدّل `Object.prototype` ويغيّر سلوك التطبيق. نسخة npm مهجورة عند 0.18.5؛ الإصلاح في 0.20.x يُوزَّع من `cdn.sheetjs.com` فقط. |
| 4.2 | **منخفض** | `express`, `qs`, `body-parser` | غير مستخدمة في الكود (بقايا قالب AI Studio). لا تصل للـ bundle، لكنها سطح supply chain بلا فائدة. |
| 4.3 | **منخفض** | `browserslist`, `postcss`, `nanoid` | أدوات build فقط، لا تصل للمستخدم. تُحدَّث بـ `npm update`. |

### ثغرات الإعداد

| # | الخطورة | الموقع | المشكلة |
|---|---|---|---|
| 4.4 | **متوسط** | `vercel.json` | لا يوجد `Content-Security-Policy`. هو خط الدفاع الأخير: لو ظهرت XSS مستقبلاً (أو عبر حزمة مخترقة)، CSP يمنع إرسال البيانات لخادم خارجي. |
| 4.5 | **منخفض** | `package.json` | `@google/genai`, `express`, `dotenv`, `motion` غير مستخدمة. `vite` مكرر في dependencies وdevDependencies. `X-XSS-Protection` مهمل في المتصفحات الحديثة (بلا ضرر). |
| 4.6 | **منخفض** | `package.json` scripts | `vite --host=0.0.0.0` يعرض خادم التطوير على الشبكة المحلية. تطوير فقط. |

### الإصلاحات المقترحة
1. **(4.1)** `npm rm xlsx` ثم `npm i https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` ثم `npm run lint`. يبقى الحد على الحجم والصفوف (3.1) ضرورياً.
2. **(4.2, 4.5)** `npm rm @google/genai express dotenv motion @types/express` ونقل `vite` إلى devDependencies فقط. يزيل 5 من 7 تحذيرات audit.
3. **(4.4)** إضافة إلى `vercel.json`:
   ```
   Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'
   ```
   (`unsafe-inline` للـ style فقط لأن React inline styles؛ لو استُضيفت الخطوط محلياً (3.4) تُحذف نطاقات Google.) يُختبر بعد النشر بفتح Console والتأكد من عدم وجود CSP violations.


## سجل الإصلاح (2026-09-07)
| # | الحالة | التغيير |
|---|---|---|
| 4.1, 4.2, 4.5 | ✅ | `npm rm xlsx @google/genai express dotenv motion @types/express`، `vite` في devDependencies فقط. |
| 4.3 | ✅ | `npm audit fix` → **0 ثغرات**. |
| 4.4 | ✅ | CSP مضافة في `vercel.json`، وحُذف `X-XSS-Protection` المهمل. **يحتاج تحققاً بعد النشر**: افتح Console وتأكد من عدم وجود `Refused to ...`. |
| 4.6 | ⬜ | تطوير فقط، تُرك. |

نتيجة البناء: `npm run build` ناجح، حجم الـ bundle الرئيسي 275 KB (كان يتضمن xlsx ~1 MB).
ملاحظة: `npm run lint` يُظهر 9 أخطاء TypeScript **سابقة** غير مرتبطة بهذه التغييرات (أنواع `vite/client` و`react` في `ErrorBoundary.tsx`/`FillerMode.tsx`).
