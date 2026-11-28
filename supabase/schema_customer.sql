-- ====================================================================
-- Market.com - Customer Profile & OTP Authentication Schema
-- ====================================================================
-- Run this in Supabase SQL Editor (after running the original schema.sql)
-- Adds: customers, customer_otps, customer_messages, support_tickets
-- ====================================================================

-- 1) Customers ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.customers (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    full_name       VARCHAR(120) NOT NULL,
    identifier_type VARCHAR(10)  NOT NULL CHECK (identifier_type IN ('phone','email')),
    identifier      VARCHAR(180) NOT NULL UNIQUE,
    telegram_chat_id VARCHAR(64),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_customers_identifier ON public.customers(identifier);
CREATE INDEX IF NOT EXISTS idx_customers_telegram  ON public.customers(telegram_chat_id)
    WHERE telegram_chat_id IS NOT NULL;

-- 2) One-Time Passwords (OTPs) ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.customer_otps (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    identifier      VARCHAR(180) NOT NULL,
    code            VARCHAR(6)   NOT NULL,
    purpose         VARCHAR(20)  NOT NULL CHECK (purpose IN ('signup','login','reset','verify')),
    attempts        INTEGER      NOT NULL DEFAULT 0,
    consumed        BOOLEAN      NOT NULL DEFAULT false,
    expires_at      TIMESTAMPTZ  NOT NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_otps_identifier_active
    ON public.customer_otps(identifier, consumed, expires_at)
    WHERE consumed = false;

-- 3) Customer (store) Messages ─────────────────────────────────────
-- Broadcasts (customer_id NULL) reach every logged-in customer.
-- Targeted (customer_id set) reach one customer.
CREATE TABLE IF NOT EXISTS public.customer_messages (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id  UUID REFERENCES public.customers(id) ON DELETE CASCADE,
    is_broadcast BOOLEAN NOT NULL DEFAULT false,
    subject      VARCHAR(200) NOT NULL,
    body         TEXT NOT NULL,
    sent_by      VARCHAR(80)  NOT NULL DEFAULT 'admin',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_messages_customer   ON public.customer_messages(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_broadcast  ON public.customer_messages(created_at DESC)
    WHERE is_broadcast = true;

-- Per-customer read-state (so broadcasts can be marked read per user)
CREATE TABLE IF NOT EXISTS public.customer_message_reads (
    customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
    message_id  UUID NOT NULL REFERENCES public.customer_messages(id) ON DELETE CASCADE,
    read_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (customer_id, message_id)
);

-- 4) Support Tickets ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.support_tickets (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id   UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
    subject       VARCHAR(200) NOT NULL,
    message       TEXT NOT NULL,
    status        VARCHAR(20) NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','replied','closed')),
    admin_reply   TEXT,
    replied_at    TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tickets_customer ON public.support_tickets(customer_id, created_at DESC);

-- ====================================================================
-- Row-Level Security (RLS)
-- Backend uses SERVICE_ROLE_KEY → bypasses RLS. These policies only
-- affect any anon-key access in the future.
-- ====================================================================
ALTER TABLE public.customers          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_otps       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_messages   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_message_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets     ENABLE ROW LEVEL SECURITY;

-- Customers can read their own row (via a JWT claim added by the backend)
DROP POLICY IF EXISTS customers_self_read ON public.customers;
CREATE POLICY customers_self_read ON public.customers
    FOR SELECT USING (auth.uid()::text = id::text);

DROP POLICY IF EXISTS customers_self_update ON public.customers;
CREATE POLICY customers_self_update ON public.customers
    FOR UPDATE USING (auth.uid()::text = id::text);

DROP POLICY IF EXISTS messages_self_read ON public.customer_messages;
CREATE POLICY messages_self_read ON public.customer_messages
    FOR SELECT USING (
        is_broadcast = true
        OR auth.uid()::text = customer_id::text
    );

DROP POLICY IF EXISTS tickets_self_rw ON public.support_tickets;
CREATE POLICY tickets_self_rw ON public.support_tickets
    FOR ALL USING (auth.uid()::text = customer_id::text);

-- ====================================================================
-- Optional seed: welcome broadcast
-- ====================================================================
INSERT INTO public.customer_messages (customer_id, is_broadcast, subject, body, sent_by)
VALUES (
    NULL,
    true,
    'مرحباً بك في market.com 👋',
    E'أهلاً بك في متجرنا!\n\nستجد هنا آخر العروض، تحديثات طلباتك، ورسائل من فريق خدمة العملاء.\n\nفريق market.com',
    'admin'
)
ON CONFLICT DO NOTHING;
