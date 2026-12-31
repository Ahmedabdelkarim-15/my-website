# Threat Map — market.com (Web + Express API + Supabase + Capacitor)

| Threat | Surface | Risk | Required Mitigation |
| :--- | :--- | :--- | :--- |
| Price / discount tampering | `POST /api/orders`, `POST /api/checkout/*` | High | Recompute totals server-side from DB catalog & promo codes |
| JWT forgery via default secret | `server.js` (`CUSTOMER_JWT_SECRET`) | Critical | Require >=32-char env secret; fail startup if absent |
| OTP code leak | `services/notifications.js` | High | Enforce `NODE_ENV=production`; never return `dev.code` |
| Unauthorized order / admin read | `supabase/schema.sql` RLS policies | Critical | Remove `USING (true)` policies; restrict to owner/`service_role` |
| Forged payment webhook | `/api/webhooks/paymob`, `/api/webhooks/stripe` | Critical | Verify HMAC SHA512 / `stripe-signature` on raw body; reject if unset |
| Cross-origin API abuse | Express CORS config | High | Require non-empty `ALLOWED_ORIGINS` whitelist in production |
| Brute-force / credential stuffing | `/api/admin/login`, `/api/auth/send-otp` | High | Rate limiting + strong passwords + OTP attempt cap |
| XSS in admin / storefront UI | `public/admin/admin.js`, `public/js/app.js` | Medium | Escape all dynamic values before inserting into DOM |
| PII exposure in public repo | `public/*.html`, `*.md`, `public/js/*.js` | Medium | Remove personal phone numbers, addresses, and real names; use env/config |
| Exposed OAuth / API credentials in chat | Chat / user prompts | High | Never paste secrets/OAuth codes in chat; rotate immediately if exposed |
| Broken mobile API / offline UX | `profile.js`, `sw.js`, `capacitor.config.json` | Medium | Use `MARKET_API_BASE`, cache profile assets, enforce HTTPS only |