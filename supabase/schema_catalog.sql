-- ====================================================================
-- Market.com - Authoritative Catalog & Promo Codes Schema (Phase 3)
-- ====================================================================
-- Run in Supabase SQL Editor after schema.sql and schema_customer.sql.

CREATE TABLE IF NOT EXISTS public.products (
    id              SERIAL PRIMARY KEY,
    name            VARCHAR(255) NOT NULL,
    category        VARCHAR(60)  NOT NULL,
    subcategory     VARCHAR(60)  DEFAULT 'all',
    price           NUMERIC(10,2) NOT NULL CHECK (price >= 0),
    original_price  NUMERIC(10,2),
    stock           INTEGER      NOT NULL DEFAULT 10 CHECK (stock >= 0),
    image           TEXT         DEFAULT '',
    badge           VARCHAR(80)  DEFAULT '',
    specs           JSONB        NOT NULL DEFAULT '{}'::jsonb,
    active          BOOLEAN      NOT NULL DEFAULT true,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.promo_codes (
    code            VARCHAR(50)  PRIMARY KEY,
    type            VARCHAR(20)  NOT NULL CHECK (type IN ('percent', 'fixed', 'shipping')),
    value           NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (value >= 0),
    min_total       NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (min_total >= 0),
    label           VARCHAR(120) DEFAULT '',
    active          BOOLEAN      NOT NULL DEFAULT true,
    expires_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_category_active ON public.products(category, active);
CREATE INDEX IF NOT EXISTS idx_promo_codes_active ON public.promo_codes(active);

-- Least-privilege RLS: public can read active products; all writes go through service_role backend
ALTER TABLE public.products    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS products_public_read ON public.products;
CREATE POLICY products_public_read ON public.products
    FOR SELECT TO anon, authenticated
    USING (active = true);

-- Seed default promo codes (safe to re-run)
INSERT INTO public.promo_codes (code, type, value, min_total, label, active) VALUES
    ('WELCOME10', 'percent',  10,   0, 'خصم 10% ترحيبي', true),
    ('MARKET20',  'percent',  20, 400, 'خصم 20% للطلبات الكبرى', true),
    ('FREESHIP',  'shipping',  0, 250, 'شحن وتوصيل مجاني', true),
    ('EGYPT50',   'fixed',    50, 300, 'خصم فوري 50 ج.م', true)
ON CONFLICT (code) DO NOTHING;