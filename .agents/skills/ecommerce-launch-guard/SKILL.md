---
name: ecommerce-launch-guard
description: >-
  Use this skill when performing a pre-launch security review, auditing a web/API/mobile
  e-commerce project (Express, Supabase, Paymob, Stripe, Capacitor), or reviewing the
  threat map and launch checklist before deployment.
---

# E-Commerce Launch Guard

Run this checklist before deploying the storefront, backend API, or mobile app to production.
For the detailed attack surface and mitigations, read [threat-map.md](./references/threat-map.md).

## Launch Checklist

### 1. Secrets & Environment
- [ ] `NODE_ENV=production` is set on the backend host (disables OTP `dev.code` exposure and simulations).
- [ ] `ADMIN_USERNAME`, `ADMIN_PASSWORD` (strong, matching server check), `ADMIN_JWT_SECRET` (>=32 chars), and `CUSTOMER_JWT_SECRET` (>=32 chars, distinct) are set.
- [ ] `ALLOWED_ORIGINS` lists only the exact production frontend domain(s).
- [ ] `.env` is untracked and `.env.example` contains only placeholders (no real phone numbers, addresses, or keys).

### 2. Data, PII & Database (Supabase)
- [ ] No personal phone numbers, home addresses, or real names remain in repo files (`public/`, docs, blueprints).
- [ ] `supabase/schema.sql` and `supabase/schema_customer.sql` are applied.
- [ ] RLS policies restrict `orders` and `admin_users` (no `USING (true)` leaks).
- [ ] No demo/seeded admin user exists in `public.admin_users`.

### 3. Payments & Checkout
- [ ] Server recomputes `subtotal`, `discount`, `shipping`, and `grand_total` before creating orders/sessions.
- [ ] Paymob HMAC SHA512 and Stripe `stripe-signature` webhooks are configured with live secrets and tested end-to-end.
- [ ] Telegram bot token & chat ID tested for order and support-ticket alerts.

### 4. Web, PWA & Mobile App (Capacitor)
- [ ] `public/js/profile.js` and `public/js/app.js` both use `window.MARKET_API_BASE || ''`.
- [ ] `public/sw.js` `APP_SHELL` includes `/profile.html`, `/css/profile.css`, and `/js/profile.js`.
- [ ] `public/_headers` `connect-src` allows the deployed HTTPS API origin.
- [ ] `android/` and/or `ios/` projects created, icons/splash generated, `allowMixedContent: false`, `allowBackup="false"`, and release signing configured.
- [ ] `*.zip` build archives removed from Git.

### 5. Verification & Operations
- [ ] Test order created, paid via sandbox gateway, webhook marks order `paid`, Telegram alert received.
- [ ] Admin panel login, order update, CSV export, and support ticket replies verified.
- [ ] Privacy Policy & Terms of Service pages published.
- [ ] 2FA enabled on GitHub, Supabase, hosting, and payment dashboards.