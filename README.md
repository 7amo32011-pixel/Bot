# DARK HOST

منصة إدارة وتشغيل بوتات Python وNode.js لخادم خاص. تتضمن واجهة عربية RTL، مصادقة Telegram Mini App، REST API، WebSocket للسجلات والحالة، محرر Monaco، وملفات بيئة منفصلة لكل بوت.

## المتطلبات
- Node.js 20 أو أحدث
- Python 3 إذا كنت ستشغل بوتات Python
- بوت Telegram أنشأته عبر BotFather
- نطاق HTTPS عند النشر وربط Telegram Mini App

## التشغيل
```bash
cd dark-host
npm install
cp .env.example .env
```
عدّل `.env`:
- `BOT_TOKEN`: توكن بوتك من BotFather.
- `JWT_SECRET`: سر عشوائي طويل (مثلاً نفّذ `openssl rand -hex 48`).
- `ADMIN_TELEGRAM_IDS`: رقم Telegram ID الخاص بك. يمكن وضع أكثر من ID مفصولة بفواصل.
- `HOST=0.0.0.0` إذا أردت استقبال الاتصالات من خارج الجهاز؛ اتركه `127.0.0.1` للاختبار المحلي.

ثم:
```bash
npm start
```
افتح `http://localhost:3000`. تسجيل الدخول الأساسي يعمل من داخل Telegram Web App بعد إعداد زر/رابط Mini App في BotFather. لا تفعّل `DEV_AUTH` على خادم عام؛ هو للاختبار المحلي فقط.

## ربط Telegram Mini App
1. افتح BotFather واختر البوت ثم Bot Settings ثم Menu Button أو إعدادات Mini App.
2. اربط عنوان HTTPS العام الذي يعرض `index.html`.
3. أضف Telegram ID المسموح إلى `ADMIN_TELEGRAM_IDS`.
4. افتح التطبيق من زر القائمة داخل تيليجرام. الخادم يتحقق من `initData` بتوقيع HMAC قبل إصدار جلسة JWT.

## Ngrok للتجربة
شغّل التطبيق على منفذ 3000، ثم في نافذة أخرى:
```bash
ngrok http 3000
```
استخدم عنوان HTTPS الذي يعطيه Ngrok كرابط Mini App في BotFather. لا تستخدم رابط HTTP في إعداد Mini App.

## ملاحظات تشغيل مهمة
- أنشئ بوتاً من لوحة التحكم ثم عدّل `main.py` أو `index.js` واحفظه واضغط تشغيل.
- السجلات تظهر في الطرفية عبر WebSocket. متغيرات `.env` تُحمّل عند بدء العملية، لذلك أعد تشغيل البوت بعد تعديلها.
- `CPU` مبني على متوسط حمل النظام، و`RAM` على ذاكرة النظام، و`DISK DATA` تقدير لحجم بيانات المنصة من 1GB وليس قياساً دقيقاً لسعة القرص الكلية.
- هذه النسخة تشغّل العمليات مباشرة كمستخدم Node نفسه. لا تستضف أكواداً من أشخاص غير موثوقين ولا تمنح مستخدمين عامين صلاحية إنشاء بوتات. للإنتاج متعدد المستأجرين، شغّل كل بوت داخل Docker/Podman بحصص CPU/RAM، نظام ملفات read-only حيث يلزم، شبكة مقيدة، ومستخدم غير root.
- ضع Reverse Proxy مثل Caddy أو Nginx أمام Node لتفعيل HTTPS، وحدّث النظام والحزم باستمرار.
