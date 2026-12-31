# دليل النشر والإطلاق (Phase 4 & 5)

## 1. نشر الباك إند (`server.js`) على Railway / Render / Fly.io
- استخدم ملف `Dockerfile` المرفق.
- اضبط متغيرات البيئة التالية من `.env.example` على منصة الاستضافة (لا ترفع `.env` إلى Git):
  - `NODE_ENV=production`
  - `PORT=8080`
  - `BASE_URL=https://api.your-domain.com`
  - `ALLOWED_ORIGINS=https://your-domain.com`
  - `ADMIN_USERNAME`, `ADMIN_PASSWORD` (>= 16 حرفاً)
  - `ADMIN_JWT_SECRET`, `CUSTOMER_JWT_SECRET` (قيمة عشوائية مستقلة >= 32 حرفاً لكل واحد)
  - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
  - `PAYMOB_*`, `STRIPE_*`, `TELEGRAM_*`, `SMTP_*`
- روابط الـ Webhook:
  - Paymob: `https://api.your-domain.com/api/webhooks/paymob`
  - Stripe: `https://api.your-domain.com/api/webhooks/stripe`

## 2. تحديث CSP في `public/_headers` (إذا كان Frontend منفصلاً)
عدّل `connect-src 'self'` إلى:
```text
connect-src 'self' https://api.your-domain.com;
```

## 3. تطبيق الموبايل (Capacitor)
```bash
cd "mobile app"
npm install
# على Windows PowerShell:
$env:MARKET_API_BASE = "https://api.your-domain.com"
npm run prepare:mobile
npx cap add android
npx cap sync
```