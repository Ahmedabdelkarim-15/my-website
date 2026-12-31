/**
 * Market.com - Backend Server
 * Express Server with Supabase, Paymob, Stripe, Webhooks, Admin Auth, and Telegram Notifications
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

// Security configuration must be set before the server starts.
function requireEnvironment(name) {
    const value = process.env[name];
    if (!value || !value.trim()) {
        throw new Error(`Missing required environment variable: ${name}`);
    }
    return value;
}

const ADMIN_USERNAME = requireEnvironment('ADMIN_USERNAME');
const ADMIN_PASSWORD = requireEnvironment('ADMIN_PASSWORD');
const JWT_SECRET = requireEnvironment('ADMIN_JWT_SECRET');
if (ADMIN_PASSWORD.length < 16) {
    throw new Error('ADMIN_PASSWORD must contain at least 16 characters');
}
const CUSTOMER_JWT_SECRET = requireEnvironment('CUSTOMER_JWT_SECRET');
if (CUSTOMER_JWT_SECRET.length < 32) {
    throw new Error('CUSTOMER_JWT_SECRET must contain at least 32 characters');
}
if (CUSTOMER_JWT_SECRET === JWT_SECRET) {
    throw new Error('CUSTOMER_JWT_SECRET must be distinct from ADMIN_JWT_SECRET');
}
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
if (JWT_SECRET.length < 32) {
    throw new Error('ADMIN_JWT_SECRET must contain at least 32 characters');
}

const supabaseService = require('./services/supabase');
const paymobService = require('./services/paymob');
const stripeService = require('./services/stripe');
const telegramService = require('./services/telegram');
const catalogService = require('./services/catalog');

const app = express();
const PORT = process.env.PORT || 8080;
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY !== undefined ? process.env.TRUST_PROXY : (IS_PRODUCTION ? 1 : false));

// Express-level security headers (applies even when hosted without Cloudflare Pages _headers)
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (IS_PRODUCTION) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
});

// Never cache private/dynamic API responses by default
app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});

// 1. CORS – allow only same-origin and explicit trusted origins
const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map(o => o.trim()).filter(Boolean);
app.use(cors({
    origin: (origin, callback) => {
        // Allow requests with no origin (mobile apps, curl, same-origin)
        if (!origin || (!IS_PRODUCTION && allowedOrigins.length === 0) || allowedOrigins.includes(origin)) {
            callback(null, true);
        } else {
            callback(new Error('Not allowed by CORS'));
        }
    },
    credentials: true
}));

// 2. Stripe Webhook needs RAW body for HMAC signature verification
app.post(
    '/api/webhooks/stripe',
    express.raw({ type: 'application/json' }),
    async (req, res) => {
        const sig = req.headers['stripe-signature'];
        let event;

        try {
            event = stripeService.constructWebhookEvent(req.body, sig);
        } catch (err) {
            console.error('❌ [Stripe Webhook] Signature verification failed:', err.message);
            return res.status(400).send(`Webhook Error: ${err.message}`);
        }

        console.log(`📩 [Stripe Webhook] Received event: ${event.type}`);

        try {
            if (
                event.type === 'checkout.session.completed' ||
                event.type === 'payment_intent.succeeded'
            ) {
                const session = event.data.object;
                const orderNumber = session.metadata?.order_number;
                const paymentId = session.payment_intent || session.id;

                if (orderNumber) {
                    console.log(`✅ [Stripe Webhook] Order #${orderNumber} marked as PAID`);
                    const result = await supabaseService.updateOrderStatus(orderNumber, 'paid', {
                        payment_id: paymentId,
                        payment_gateway: 'stripe',
                        payment_data: session
                    });

                    if (result.order) {
                        await telegramService.notifyOrderPaid(result.order);
                    }
                }
            }
            res.json({ received: true });
        } catch (err) {
            console.error('❌ [Stripe Webhook] Processing error:', err);
            res.status(500).json({ error: err.message });
        }
    }
);

// 3. Regular body parsers with size limits to prevent DoS
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// 4. Admin route aliases (served directly before static middleware)
const PUBLIC_DIR = path.join(__dirname, 'public');
app.get(['/admin', '/admin/'], (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'admin', 'index.html'));
});

// 5. Serve static frontend assets
app.use(express.static(PUBLIC_DIR, {
    dotfiles: 'deny',
    setHeaders: (res, filePath) => {
        if (/\.(html|webmanifest)$/i.test(filePath) || /[\\/]sw\.js$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        } else if (/\.(css|js)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=3600, must-revalidate');
        } else if (/\.(png|jpg|jpeg|webp|svg|ico)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
        }
    }
}));

// Simple in-memory rate limiter for sensitive endpoints
const rateLimitStore = new Map();
const RATE_LIMIT_MAX_KEYS = 10000;
function rateLimit(windowMs, maxHits) {
    return (req, res, next) => {
        const key = req.ip + ':' + req.path;
        const now = Date.now();
        const entry = rateLimitStore.get(key);
        if (entry && now - entry.start < windowMs) {
            if (entry.hits >= maxHits) {
                return res.status(429).json({ success: false, message: 'تم تجاوز عدد المحاولات المسموح بها، يرجى المحاولة لاحقاً' });
            }
            entry.hits++;
        } else {
            if (rateLimitStore.size >= RATE_LIMIT_MAX_KEYS) {
                const oldestKey = rateLimitStore.keys().next().value;
                rateLimitStore.delete(oldestKey);
            }
            rateLimitStore.set(key, { start: now, hits: 1 });
        }
        next();
    };
}
// Cleanup expired entries every 5 minutes
setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of rateLimitStore) {
        if (now - entry.start > 900000) rateLimitStore.delete(key);
    }
}, 300000);

// ====================================================================
// Authentication Middleware for Admin
// ====================================================================
function requireAdmin(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ success: false, message: 'غير مصرح لك بالدخول، يرجى تسجيل الدخول أولاً' });
    }

    const token = authHeader.split(' ')[1];
    try {
        const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
        req.admin = decoded;
        next();
    } catch (err) {
        return res.status(403).json({ success: false, message: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول' });
    }
}

// ====================================================================
// Public APIs: Config & Products
// ====================================================================
app.get('/api/health', (req, res) => {
    const healthy = !IS_PRODUCTION || Boolean(supabaseService.isConfigured);
    res.status(healthy ? 200 : 503).json({
        ok: healthy,
        uptime: Math.round(process.uptime()),
        env: IS_PRODUCTION ? 'production' : 'development',
        supabase: Boolean(supabaseService.isConfigured)
    });
});

app.get('/api/config', (req, res) => {
    res.json({
        stripePublishableKey: process.env.STRIPE_PUBLISHABLE_KEY || '',
        paymobConfigured: paymobService.isConfigured(),
        stripeConfigured: stripeService.isConfigured(),
        supabaseConfigured: supabaseService.isConfigured,
        currency: 'EGP'
    });
});

// ====================================================================
// Orders API: Create & Track
// ====================================================================
app.post('/api/orders', rateLimit(60000, 15), async (req, res) => {
    try {
        const orderData = req.body || {};
        const totals = catalogService.recomputeOrderTotals(orderData);

        // Generate unique order number: ORD-YYYYMMDD-XXXX
        const datePrefix = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        const randomSuffix = Math.floor(1000 + Math.random() * 9000);
        const safeOrder = {
            ...orderData,
            ...totals,
            order_number: `ORD-${datePrefix}-${randomSuffix}`,
            payment_status: 'pending'
        };

        const result = await supabaseService.createOrder(safeOrder);

        // If Cash on Delivery (COD), notify admin immediately
        if (orderData.payment_method === 'cod') {
            await telegramService.notifyOrderPaid(result.order);
        }

        res.json({
            success: true,
            order: result.order,
            message: 'تم تسجيل الطلب بنجاح'
        });
    } catch (err) {
        console.error('❌ [API /orders] Error:', err);
        res.status(err.statusCode || 500).json({ success: false, message: err.statusCode === 400 ? err.message : 'حدث خطأ أثناء تسجيل الطلب، يرجى المحاولة مرة أخرى' });
    }
});

app.get('/api/orders/:orderNumber', async (req, res) => {
    try {
        const order = await supabaseService.getOrderByNumber(req.params.orderNumber);
        if (!order) {
            return res.status(404).json({ success: false, message: 'الطلب غير موجود' });
        }
        let isAdmin = false;
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith('Bearer ')) {
            try {
                jwt.verify(authHeader.split(' ')[1], JWT_SECRET, { algorithms: ['HS256'] });
                isAdmin = true;
            } catch (_) { /* not a valid admin token */ }
        }
        if (!isAdmin) {
            const providedPhone = String(req.query.phone || '').replace(/\D/g, '');
            const orderPhone = String(order.customer_phone || '').replace(/\D/g, '');
            if (!providedPhone || providedPhone !== orderPhone) {
                return res.status(403).json({ success: false, message: 'يرجى تأكيد رقم الهاتف لعرض تفاصيل الطلب' });
            }
        }
        res.json({ success: true, order });
    } catch (err) {
        res.status(500).json({ success: false, message: 'حدث خطأ أثناء جلب الطلب' });
    }
});

// ====================================================================
// Checkout APIs: Paymob & Stripe Initiators
// ====================================================================
app.post('/api/checkout/paymob', rateLimit(60000, 15), async (req, res) => {
    try {
        const { order, paymentSubtype } = req.body;
        if (!order) {
            return res.status(400).json({ success: false, message: 'بيانات الطلب مطلوبة' });
        }

        const totals = catalogService.recomputeOrderTotals(order);
        const dbResult = await supabaseService.createOrder({
            ...order,
            ...totals,
            payment_gateway: 'paymob',
            payment_method: paymentSubtype || 'paymob_card',
            payment_status: 'pending'
        });

        const session = await paymobService.createCheckoutSession(dbResult.order, paymentSubtype);
        res.json({
            success: true,
            orderNumber: dbResult.order.order_number,
            ...session
        });
    } catch (err) {
        console.error('❌ [API /checkout/paymob] Error:', err);
        res.status(err.statusCode || 500).json({ success: false, message: err.statusCode === 400 ? err.message : 'حدث خطأ أثناء معالجة عملية الدفع' });
    }
});

app.post('/api/checkout/stripe', rateLimit(60000, 15), async (req, res) => {
    try {
        const { order } = req.body;
        if (!order) {
            return res.status(400).json({ success: false, message: 'بيانات الطلب مطلوبة' });
        }

        const baseUrl = `${req.protocol}://${req.get('host')}`;

        const totals = catalogService.recomputeOrderTotals(order);
        const dbResult = await supabaseService.createOrder({
            ...order,
            ...totals,
            payment_gateway: 'stripe',
            payment_method: 'stripe',
            payment_status: 'pending'
        });

        const session = await stripeService.createCheckoutSession(dbResult.order, baseUrl);
        res.json({
            success: true,
            orderNumber: dbResult.order.order_number,
            ...session
        });
    } catch (err) {
        console.error('❌ [API /checkout/stripe] Error:', err);
        res.status(err.statusCode || 500).json({ success: false, message: err.statusCode === 400 ? err.message : 'حدث خطأ أثناء معالجة عملية الدفع' });
    }
});

// ====================================================================
// Paymob Webhook: Transaction Processed Callback
// ====================================================================
app.post('/api/webhooks/paymob', async (req, res) => {
    try {
        const queryHmac = req.query.hmac || req.headers['hmac'];
        const callbackData = req.body;

        console.log('📩 [Paymob Webhook] Received callback data');

        const isValid = paymobService.verifyHmac(callbackData, queryHmac);
        if (!isValid) {
            console.error('❌ [Paymob Webhook] Invalid HMAC signature');
            return res.status(400).send('Invalid signature');
        }

        const obj = callbackData.obj || callbackData;
        const isSuccess = obj.success === true || obj.success === 'true';
        const orderNumber = obj.order?.merchant_order_id || obj.merchant_order_id;
        const transactionId = obj.id;

        if (isSuccess && orderNumber) {
            console.log(`✅ [Paymob Webhook] Transaction #${transactionId} succeeded for order #${orderNumber}`);
            const result = await supabaseService.updateOrderStatus(orderNumber, 'paid', {
                payment_id: String(transactionId),
                payment_gateway: 'paymob',
                payment_data: obj
            });

            if (result.order) {
                await telegramService.notifyOrderPaid(result.order);
            }
        } else if (orderNumber) {
            console.log(`⚠️ [Paymob Webhook] Transaction failed for order #${orderNumber}`);
            await supabaseService.updateOrderStatus(orderNumber, 'failed', {
                payment_id: String(transactionId),
                payment_gateway: 'paymob',
                payment_data: obj
            });
        }

        res.status(200).json({ status: 'success' });
    } catch (err) {
        console.error('❌ [Paymob Webhook] Error:', err);
        res.status(500).json({ error: err.message });
    }
});

// ====================================================================
// Admin APIs: Login, Orders, Stats
// ====================================================================
app.post('/api/admin/login', rateLimit(900000, 10), async (req, res) => {
    try {
        const { username, password } = req.body;
        const defaultUser = ADMIN_USERNAME;
        const defaultPass = ADMIN_PASSWORD;

        // Check credentials against env or Supabase admin_users
        let authenticated = false;
        let adminData = { username: defaultUser, role: 'admin' };

        if (username === defaultUser && password === defaultPass) {
            authenticated = true;
        } else if (supabaseService.supabase) {
            const { data, error } = await supabaseService.supabase
                .from('admin_users')
                .select('*')
                .eq('username', username)
                .single();

            if (!error && data) {
                const match = await bcrypt.compare(password, data.password_hash);
                if (match) {
                    authenticated = true;
                    adminData = { username: data.username, role: data.role || 'admin', fullName: data.full_name };
                }
            }
        }

        if (!authenticated) {
            return res.status(401).json({ success: false, message: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
        }

        const token = jwt.sign(adminData, JWT_SECRET, { algorithm: 'HS256', expiresIn: '7d' });
        res.json({
            success: true,
            token,
            admin: adminData,
            message: 'تم تسجيل الدخول بنجاح'
        });
    } catch (err) {
        console.error('❌ [API /admin/login] Error:', err);
        res.status(500).json({ success: false, message: 'حدث خطأ أثناء تسجيل الدخول' });
    }
});

app.get('/api/admin/orders', requireAdmin, async (req, res) => {
    try {
        const { status, search, limit } = req.query;
        const result = await supabaseService.getAdminOrders({
            status,
            search,
            limit: limit ? parseInt(limit, 10) : 100
        });

        res.json({
            success: true,
            orders: result.orders,
            total: result.count
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.get('/api/admin/stats', requireAdmin, async (req, res) => {
    try {
        const stats = await supabaseService.getAdminStats();
        res.json({ success: true, stats });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

const VALID_ORDER_STATUSES = ['pending', 'paid', 'failed', 'refunded'];
app.patch('/api/admin/orders/:orderNumber', requireAdmin, async (req, res) => {
    try {
        const { status } = req.body || {};
        const { orderNumber } = req.params;
        if (!VALID_ORDER_STATUSES.includes(status)) {
            return res.status(400).json({ success: false, message: 'حالة الطلب غير صالحة' });
        }

        const result = await supabaseService.updateOrderStatus(orderNumber, status);
        res.json({ success: true, order: result.order });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ====================================================================
// Customer Profile & OTP Auth Additions
// ====================================================================
const customerService     = require('./services/customer');
const customerNotify      = require('./services/notifications');

// CUSTOMER_JWT_SECRET is validated strictly at startup (no fallback allowed).

function isValidEmail(s)   { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s).trim()); }
function isValidPhone(s)   { return /^[\d+\s\-()]{8,20}$/.test(String(s).trim()); }

function normalizeIdentifier(type, raw) {
    const v = String(raw || '').trim();
    if (type === 'email') return v.toLowerCase();
    if (type === 'phone') return v.replace(/\s|-/g, '');
    return v;
}

function generateOtpCode() {
    return String(Math.floor(100000 + Math.random() * 900000));
}

function requireCustomer(req, res, next) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
        return res.status(401).json({ success: false, message: 'يجب تسجيل الدخول أولاً' });
    }
    const token = header.slice(7);
    try {
        const decoded = jwt.verify(token, CUSTOMER_JWT_SECRET, { algorithms: ['HS256'] });
        if (decoded.kind !== 'customer') {
            return res.status(403).json({ success: false, message: 'رمز غير صالح لهذا الحساب' });
        }
        req.customer = decoded;
        next();
    } catch (err) {
        return res.status(401).json({ success: false, message: 'انتهت صلاحية الجلسة، يرجى إعادة تسجيل الدخول' });
    }
}

app.post('/api/auth/send-otp', rateLimit(300000, 8), async (req, res) => {
    try {
        const { identifier_type, identifier, purpose } = req.body || {};

        if (!['phone', 'email'].includes(identifier_type)) {
            return res.status(400).json({ success: false, message: 'نوع المعرّف غير صالح (phone أو email)' });
        }
        const value = normalizeIdentifier(identifier_type, identifier);
        if (identifier_type === 'email' && !isValidEmail(value)) {
            return res.status(400).json({ success: false, message: 'صيغة البريد الإلكتروني غير صحيحة' });
        }
        if (identifier_type === 'phone' && !isValidPhone(value)) {
            return res.status(400).json({ success: false, message: 'صيغة رقم الهاتف غير صحيحة' });
        }
        if (!['signup', 'login', 'reset'].includes(purpose)) {
            return res.status(400).json({ success: false, message: 'نوع العملية غير صالح' });
        }

        const existing = await customerService.findActiveOtp({ identifier: value, purpose });
        if (existing) {
            return res.status(429).json({
                success: false,
                message: 'تم إرسال رمز سابق قبل قليل، يرجى الانتظار حتى انتهاء صلاحيته أو استخدام نفس الرمز'
            });
        }

        let telegram_chat_id = null;
        const existingCustomer = await customerService.findCustomerByIdentifier(value);
        if (existingCustomer?.telegram_chat_id) telegram_chat_id = existingCustomer.telegram_chat_id;

        const code = generateOtpCode();
        await customerService.createOtp({ identifier: value, code, purpose });

        const delivery = await customerNotify.sendOtp({
            identifier: value,
            identifier_type,
            code,
            purpose,
            telegram_chat_id
        });

        const masked = identifier_type === 'email'
            ? value.replace(/(^.)(.*)(@.*)/, '$1***$3')
            : value.replace(/(.{4})(.*)(.{2})/, '$1****$3');

        res.json({
            success: true,
            message: 'تم إرسال رمز التحقق',
            identifier_type,
            identifier_masked: masked,
            delivered_to: delivery.deliveredTo,
            ttl_minutes: 10,
            dev_otp: delivery.dev
        });
    } catch (err) {
        console.error('❌ [auth/send-otp]', err);
        res.status(500).json({ success: false, message: 'حدث خطأ أثناء إرسال الرمز' });
    }
});

app.post('/api/auth/verify-otp', rateLimit(60000, 20), async (req, res) => {
    try {
        const { identifier_type, identifier, code, purpose, full_name } = req.body || {};
        if (!['phone','email'].includes(identifier_type)) {
            return res.status(400).json({ success: false, message: 'نوع المعرّف غير صالح' });
        }
        const value = normalizeIdentifier(identifier_type, identifier);
        if (!['signup','login','reset'].includes(purpose)) {
            return res.status(400).json({ success: false, message: 'نوع العملية غير صالح' });
        }
        const codeStr = String(code || '').trim();
        if (!/^\d{4,8}$/.test(codeStr)) {
            return res.status(400).json({ success: false, message: 'صيغة الرمز غير صحيحة' });
        }

        const otp = await customerService.findActiveOtp({ identifier: value, purpose });
        if (!otp) {
            return res.status(400).json({ success: false, message: 'الرمز منتهي أو غير موجود، اطلب رمزاً جديداً' });
        }
        if (otp.attempts >= 5) {
            await customerService.consumeOtp(otp.id);
            return res.status(429).json({ success: false, message: 'تم تجاوز عدد المحاولات، اطلب رمزاً جديداً' });
        }

        if (otp.code !== codeStr) {
            try { await customerService.consumeOtp(otp.id); } catch (_) {}
            return res.status(401).json({ success: false, message: 'الرمز غير صحيح' });
        }

        await customerService.consumeOtp(otp.id);

        let customer = await customerService.findCustomerByIdentifier(value);

        if (purpose === 'signup') {
            if (customer) {
                return res.status(409).json({ success: false, message: 'هذا الحساب مسجّل مسبقاً، يمكنك تسجيل الدخول مباشرة' });
            }
            const name = String(full_name || '').trim();
            if (name.length < 2 || name.length > 120) {
                return res.status(400).json({ success: false, message: 'الاسم مطلوب (2-120 حرفاً)' });
            }
            customer = await customerService.createCustomer({
                full_name: name,
                identifier_type,
                identifier: value
            });
        } else {
            if (!customer) {
                return res.status(404).json({ success: false, message: 'لا يوجد حساب مرتبط بهذا المعرّف، أنشئ حساباً جديداً أولاً' });
            }
            if (typeof full_name === 'string' && full_name.trim().length >= 2 && full_name.trim() !== customer.full_name) {
                customer = await customerService.updateCustomer(customer.id, { full_name: full_name.trim() });
            }
        }

        await customerService.touchLastSeen(customer.id);

        const token = jwt.sign(
            { kind: 'customer', id: customer.id, identifier: customer.identifier },
            CUSTOMER_JWT_SECRET,
            { algorithm: 'HS256', expiresIn: '30d' }
        );

        res.json({
            success: true,
            message: purpose === 'signup' ? 'تم إنشاء الحساب بنجاح' : 'تم تسجيل الدخول بنجاح',
            token,
            customer: {
                id: customer.id,
                full_name: customer.full_name,
                identifier: customer.identifier,
                identifier_type: customer.identifier_type,
                telegram_chat_id: customer.telegram_chat_id
            }
        });
    } catch (err) {
        console.error('❌ [auth/verify-otp]', err);
        res.status(500).json({ success: false, message: 'حدث خطأ أثناء التحقق من الرمز' });
    }
});

app.get('/api/profile/me', requireCustomer, async (req, res) => {
    try {
        const customer = await customerService.findCustomerById(req.customer.id);
        if (!customer) return res.status(404).json({ success: false, message: 'الحساب غير موجود' });
        await customerService.touchLastSeen(customer.id);
        res.json({ success: true, customer: {
            id: customer.id,
            full_name: customer.full_name,
            identifier: customer.identifier,
            identifier_type: customer.identifier_type,
            telegram_chat_id: customer.telegram_chat_id,
            created_at: customer.created_at,
            last_seen_at: customer.last_seen_at
        }});
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.patch('/api/profile/me', requireCustomer, async (req, res) => {
    try {
        const patch = {};
        if (typeof req.body.full_name === 'string') {
            const v = req.body.full_name.trim();
            if (v.length < 2 || v.length > 120) {
                return res.status(400).json({ success: false, message: 'الاسم يجب أن يكون بين 2 و 120 حرفاً' });
            }
            patch.full_name = v;
        }
        if (typeof req.body.telegram_chat_id === 'string') {
            const v = req.body.telegram_chat_id.replace(/\s/g, '');
            if (v && !/^\-?\d{5,20}$/.test(v)) {
                return res.status(400).json({ success: false, message: 'صيغة معرّف تيليجرام غير صحيحة' });
            }
            patch.telegram_chat_id = v || null;
        }
        const customer = await customerService.updateCustomer(req.customer.id, patch);
        res.json({ success: true, customer });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.get('/api/profile/orders', requireCustomer, async (req, res) => {
    try {
        const customer = await customerService.findCustomerById(req.customer.id);
        const result = await supabaseService.getAdminOrders({
            search: customer.identifier,
            limit: 50
        });
        const orders = (result.orders || []).filter(o => {
            return o.customer_phone === customer.identifier ||
                   (o.customer_email && o.customer_email.toLowerCase() === customer.identifier.toLowerCase());
        });
        res.json({ success: true, orders, total: orders.length });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.get('/api/profile/messages', requireCustomer, async (req, res) => {
    try {
        const msgs = await customerService.listMessagesForCustomer(req.customer.id, 50);
        res.json({ success: true, messages: msgs, total: msgs.length });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post('/api/profile/messages/:id/read', requireCustomer, async (req, res) => {
    try {
        await customerService.markMessageRead(req.customer.id, req.params.id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post('/api/profile/support', requireCustomer, async (req, res) => {
    try {
        const subject = String(req.body.subject || '').trim();
        const message = String(req.body.message || '').trim();
        if (subject.length < 3 || subject.length > 200) {
            return res.status(400).json({ success: false, message: 'الموضوع يجب أن يكون بين 3 و 200 حرفاً' });
        }
        if (message.length < 10 || message.length > 2000) {
            return res.status(400).json({ success: false, message: 'الرسالة يجب أن تكون بين 10 و 2000 حرفاً' });
        }
        const ticket = await customerService.createSupportTicket({
            customer_id: req.customer.id,
            subject,
            message
        });
        const customer = await customerService.findCustomerById(req.customer.id);
        customerNotify.notifyAdminNewTicket({ ticket, customer }).catch(() => {});
        res.json({ success: true, ticket, message: 'تم استلام رسالتك، سيتواصل معك فريق الدعم قريباً' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.get('/api/profile/support', requireCustomer, async (req, res) => {
    try {
        const tickets = await customerService.listSupportTicketsForCustomer(req.customer.id);
        res.json({ success: true, tickets, total: tickets.length });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ====================================================================
// Phase 3: Catalog API & Admin Support/Messages Endpoints
// ====================================================================
let productsCache = { data: null, source: null, expiresAt: 0 };
function invalidateProductsCache() { productsCache = { data: null, source: null, expiresAt: 0 }; }

app.get('/api/products', rateLimit(60000, 120), async (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    if (productsCache.data && Date.now() < productsCache.expiresAt) {
        return res.json({ success: true, products: productsCache.data, source: productsCache.source, cached: true });
    }
    try {
        if (supabaseService.supabase) {
            const { data, error } = await supabaseService.supabase
                .from('products')
                .select('*')
                .eq('active', true)
                .order('id', { ascending: true });
            if (!error && Array.isArray(data) && data.length > 0) {
                productsCache = { data, source: 'supabase', expiresAt: Date.now() + 60000 };
                return res.json({ success: true, products: data, source: 'supabase' });
            }
        }
        const fallbackProducts = catalogService.listCatalogProducts();
        productsCache = { data: fallbackProducts, source: 'catalog', expiresAt: Date.now() + 60000 };
        return res.json({ success: true, products: fallbackProducts, source: 'catalog' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'تعذر تحميل المنتجات' });
    }
});

app.get('/api/admin/products', requireAdmin, async (req, res) => {
    try {
        if (supabaseService.supabase) {
            const { data, error } = await supabaseService.supabase
                .from('products')
                .select('*')
                .order('id', { ascending: true });
            if (!error) return res.json({ success: true, products: data || [] });
        }
        res.json({ success: true, products: catalogService.listCatalogProducts(), source: 'catalog' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post('/api/admin/products', requireAdmin, async (req, res) => {
    try {
        if (!supabaseService.supabase) {
            return res.status(503).json({ success: false, message: 'قاعدة البيانات غير مهيأة' });
        }
        const { name, category, subcategory, price, original_price, stock, image, badge, specs, active } = req.body || {};
        if (!name || !category || Number(price) < 0 || !Number.isFinite(Number(price))) {
            return res.status(400).json({ success: false, message: 'بيانات المنتج غير مكتملة' });
        }
        const { data, error } = await supabaseService.supabase
            .from('products')
            .insert([{
                name: String(name).trim(),
                category: String(category).trim(),
                subcategory: subcategory ? String(subcategory).trim() : 'all',
                price: Number(price),
                original_price: original_price != null ? Number(original_price) : null,
                stock: Number.isInteger(Number(stock)) ? Math.max(0, Number(stock)) : 10,
                image: image ? String(image).trim() : '',
                badge: badge ? String(badge).trim() : '',
                specs: (specs && typeof specs === 'object') ? specs : {},
                active: active !== false
            }])
            .select()
            .single();
        if (error) throw error;
        invalidateProductsCache();
        res.status(201).json({ success: true, product: data });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.patch('/api/admin/products/:id', requireAdmin, async (req, res) => {
    try {
        if (!supabaseService.supabase) {
            return res.status(503).json({ success: false, message: 'قاعدة البيانات غير مهيأة' });
        }
        const allowed = ['name', 'category', 'subcategory', 'price', 'original_price', 'stock', 'image', 'badge', 'specs', 'active'];
        const patch = { updated_at: new Date().toISOString() };
        for (const k of allowed) {
            if (Object.prototype.hasOwnProperty.call(req.body || {}, k)) patch[k] = req.body[k];
        }
        const { data, error } = await supabaseService.supabase
            .from('products')
            .update(patch)
            .eq('id', req.params.id)
            .select()
            .single();
        if (error) throw error;
        invalidateProductsCache();
        res.json({ success: true, product: data });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.get('/api/admin/tickets', requireAdmin, async (req, res) => {
    try {
        if (!supabaseService.supabase) {
            return res.json({ success: true, tickets: [] });
        }
        const { data, error } = await supabaseService.supabase
            .from('support_tickets')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(100);
        if (error) throw error;
        res.json({ success: true, tickets: data || [] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.patch('/api/admin/tickets/:id', requireAdmin, async (req, res) => {
    try {
        if (!supabaseService.supabase) {
            return res.status(503).json({ success: false, message: 'قاعدة البيانات غير مهيأة' });
        }
        const { status, admin_reply } = req.body || {};
        if (status && !['open', 'replied', 'closed'].includes(status)) {
            return res.status(400).json({ success: false, message: 'حالة التذكرة غير صالحة' });
        }
        const patch = { updated_at: new Date().toISOString() };
        if (status) patch.status = status;
        if (typeof admin_reply === 'string') {
            patch.admin_reply = admin_reply.trim();
            patch.replied_at = new Date().toISOString();
            if (!status) patch.status = 'replied';
        }
        const { data, error } = await supabaseService.supabase
            .from('support_tickets')
            .update(patch)
            .eq('id', req.params.id)
            .select()
            .single();
        if (error) throw error;
        res.json({ success: true, ticket: data });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

app.post('/api/admin/messages', requireAdmin, async (req, res) => {
    try {
        const { customer_id = null, is_broadcast = false, subject, body } = req.body || {};
        const subj = String(subject || '').trim();
        const msgBody = String(body || '').trim();
        if (subj.length < 2 || subj.length > 200 || msgBody.length < 2) {
            return res.status(400).json({ success: false, message: 'العنوان ونص الرسالة مطلوبان' });
        }
        const message = await customerService.createMessage({
            customer_id: is_broadcast ? null : customer_id,
            is_broadcast: Boolean(is_broadcast),
            subject: subj,
            body: msgBody,
            sent_by: req.admin?.username || 'admin'
        });
        res.status(201).json({ success: true, message });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 404 handler for unmatched API routes
app.all('/api/*', (req, res) => {
    res.status(404).json({ success: false, message: 'Endpoint not found' });
});

// Fallback for SPA routing to index.html
app.get('*', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// Global error handler (prevents leaking HTML stack traces on CORS / JSON parse errors)
app.use((err, req, res, _next) => {
    if (err && err.message === 'Not allowed by CORS') {
        return res.status(403).json({ success: false, message: 'غير مصرح بهذا النطاق' });
    }
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({ success: false, message: 'صيغة JSON غير صالحة' });
    }
    console.error('❌ [Unhandled Error]:', err);
    return res.status(500).json({ success: false, message: 'حدث خطأ داخلي في السيرفر' });
});

// ====================================================================
// Start Server
// ====================================================================
const server = app.listen(PORT, () => {
    console.log(`====================================================`);
    console.log(`🚀 Market.com Server running on: http://localhost:${PORT}`);
    console.log(`👑 Admin Dashboard: http://localhost:${PORT}/admin`);
    console.log(`📦 Orders API: http://localhost:${PORT}/api/orders`);
    console.log(`🔔 Telegram Bot: ${process.env.TELEGRAM_BOT_TOKEN ? 'Enabled' : 'Disabled (Set in .env)'}`);
    console.log(`💳 Paymob Gateway: ${paymobService.isConfigured() ? 'Connected' : 'Simulation Mode'}`);
    console.log(`💳 Stripe Gateway: ${stripeService.isConfigured() ? 'Connected' : 'Simulation Mode'}`);
    console.log(`🗄️ Supabase DB: ${supabaseService.isConfigured ? 'Connected' : 'In-Memory Fallback'}`);
    console.log(`====================================================`);
});


// Graceful shutdown & process error guardrails
function shutdown(signal) {
    console.log(`\n🛑 [${signal}] Shutting down gracefully...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => console.error('❌ [unhandledRejection]:', reason));
process.on('uncaughtException', (err) => console.error('❌ [uncaughtException]:', err));