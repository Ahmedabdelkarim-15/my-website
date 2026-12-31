---
description: Core security guardrails for web, backend API, payment webhooks, and mobile WebView builds.
---

# Security Rules

- **Never hardcode secrets or fallback keys.** If a required secret (`ADMIN_JWT_SECRET`, `CUSTOMER_JWT_SECRET`, `PAYMOB_HMAC_SECRET`, `STRIPE_WEBHOOK_SECRET`) is missing, fail startup or reject the request — never fall back to a literal string.
- **No simulation mode in production.** When `NODE_ENV=production`, missing database or payment keys must fail closed rather than switching to in-memory or simulated checkout responses.
- **Strict CORS allowlist.** Never treat an empty `ALLOWED_ORIGINS` as "allow all origins" in production.
- **Verify all payment webhooks cryptographically.** Require Paymob HMAC SHA512 and Stripe `stripe-signature` verification on raw request bodies; reject unverified callbacks.
- **Never trust client-supplied prices or totals.** Recompute `subtotal`, `discount`, `shipping`, and `grand_total` server-side from authoritative product and promo records before creating orders or payment sessions.
- **Keep CSP tight and explicit.** When frontend and backend live on different domains, allow only the exact HTTPS API origin in `connect-src` (no wildcards).
- **Mobile WebView hardening.** Keep `allowMixedContent: false` and `android:allowBackup="false"` in Capacitor builds, and never bundle server code or `.env` files into `mobile-web/`.
- **Rate-limit sensitive endpoints** (`/api/admin/login`, `/api/auth/send-otp`, `/api/auth/verify-otp`, `/api/checkout/*`).
- **Escape dynamic HTML output** in admin and storefront UI to prevent XSS.