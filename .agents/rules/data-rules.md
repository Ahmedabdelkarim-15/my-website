---
description: Personal data (PII), repository hygiene, and database access (RLS) rules.
---

# Data Rules

- **No personal PII in Git.** Never commit real personal phone numbers, home addresses, private names, or live credentials into HTML, JS, blueprints, or docs. Store operational contact values (WhatsApp number, wallet number, InstaPay IPA) in environment variables / backend config only.
- **Least-privilege Supabase RLS.** Never use `USING (true)` for `SELECT` on `orders` or `ALL` for any `authenticated` user on `admin_users`. Restrict reads to the owning customer or `service_role` backend.
- **Sanitize search inputs** before passing them to PostgREST `.or()` / `.ilike()` filters.
- **Document every env var in `.env.example`** using clearly fake placeholders (`YOUR_*`, `010XXXXXXXX`) — never real values.
- **Keep build artifacts out of Git.** Do not commit `.env`, archives (`*.zip`), or generated keystores; add them to `.gitignore`.
- **Authoritative catalog in DB.** Products, prices, inventory, and promo codes should be stored and validated server-side rather than hardcoded solely in client-side JS.