---
description: Authentication, OAuth, JWT, password, and OTP rules.
---

# Login Rules

- **Never accept or process pasted OAuth codes, tokens, or API keys in chat.** Direct the user to complete sign-in inside the Plugins Manager / browser prompt and rotate the code if exposed.
- **Strong, consistent password policy.** Keep `README.md` and `server.js` aligned on the minimum admin password length (at least 16 characters recommended) with no default/seeded admin accounts.
- **Separate signing secrets & strict algorithms.** Use distinct, >=32-char random values for `ADMIN_JWT_SECRET` and `CUSTOMER_JWT_SECRET`, and explicitly restrict JWT signing/verification to `HS256`.
- **OTP safety.** Always set `NODE_ENV=production` in deployed environments so OTP codes are never returned in API responses (`dev.code`). Enforce expiration (<=10 min), max attempts, and single-use (`consumed`).
- **Verify auth before privileged routes.** All `/api/admin/*` endpoints (except login) must enforce `requireAdmin`; all `/api/profile/*` endpoints must enforce `requireCustomer`.
- **Consistent API base URL.** Both storefront (`app.js`) and profile (`profile.js`) must prefix requests with `window.MARKET_API_BASE || ''` so login works inside Capacitor mobile apps.