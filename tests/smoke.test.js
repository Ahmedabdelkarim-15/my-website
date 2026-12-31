const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const catalog = require('../services/catalog');
const paymob = require('../services/paymob');
const stripe = require('../services/stripe');

test('recomputeOrderTotals rejects empty cart', () => {
    assert.throws(() => catalog.recomputeOrderTotals({ items: [] }), { statusCode: 400 });
});

test('recomputeOrderTotals rejects unknown product ID', () => {
    assert.throws(() => catalog.recomputeOrderTotals({ items: [{ id: 99999, quantity: 1 }] }), { statusCode: 400 });
});

test('recomputeOrderTotals ignores client-tampered prices and totals', () => {
    const result = catalog.recomputeOrderTotals({
        items: [{ id: 1, quantity: 1, price: 1 }],
        subtotal: 1,
        discount: 999,
        shipping: 0,
        grand_total: 1
    });
    assert.equal(result.items[0].price, 199);
    assert.equal(result.subtotal, 199);
    assert.equal(result.shipping, 35);
    assert.equal(result.grand_total, 234);
    assert.equal(result.currency, 'EGP');
});

test('recomputeOrderTotals applies WELCOME10 promo and free shipping threshold', () => {
    const result = catalog.recomputeOrderTotals({
        items: [{ id: 6, quantity: 1 }], // price 550
        promo_code: 'welcome10'
    });
    assert.equal(result.subtotal, 550);
    assert.equal(result.discount, 55);
    assert.equal(result.shipping, 0);
    assert.equal(result.grand_total, 495);
    assert.equal(result.promo_code, 'WELCOME10');
});

test('paymob.verifyHmac rejects when secret is missing', () => {
    delete process.env.PAYMOB_HMAC_SECRET;
    assert.equal(paymob.verifyHmac({ obj: {} }, 'abc'), false);
});

test('paymob.verifyHmac accepts valid HMAC SHA512 and rejects tampered HMAC', () => {
    process.env.PAYMOB_HMAC_SECRET = 'test_hmac_secret_12345';
    const obj = {
        amount_cents: 10000, created_at: '2026-01-01', currency: 'EGP',
        error_occured: false, has_parent_transaction: false, id: 123,
        integration_id: 456, is_3d_secure: true, is_auth: false,
        is_capture: false, is_refunded: false, is_standalone_payment: true,
        is_voided: false, order: { id: 789 }, owner: 1, pending: false,
        source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
        success: true
    };
    const concat = [
        obj.amount_cents, obj.created_at, obj.currency, obj.error_occured,
        obj.has_parent_transaction, obj.id, obj.integration_id, obj.is_3d_secure,
        obj.is_auth, obj.is_capture, obj.is_refunded, obj.is_standalone_payment,
        obj.is_voided, obj.order.id, obj.owner, obj.pending,
        obj.source_data.pan, obj.source_data.sub_type, obj.source_data.type, obj.success
    ].join('');
    const valid = crypto.createHmac('sha512', process.env.PAYMOB_HMAC_SECRET).update(concat).digest('hex');
    assert.equal(paymob.verifyHmac({ obj }, valid), true);
    assert.equal(paymob.verifyHmac({ obj }, '0'.repeat(128)), false);
});

test('stripe.constructWebhookEvent throws when secret missing', () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    assert.throws(() => stripe.constructWebhookEvent(Buffer.from('{}'), 'sig'));
});
test('security headers and caching rules exist in _headers', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const h = fs.readFileSync(path.join(__dirname, '..', 'public', '_headers'), 'utf8');
    assert.match(h, /\/api\/\*[\s\S]*Cache-Control:\s*no-store/);
    assert.match(h, /\/sw\.js[\s\S]*Cache-Control:\s*no-cache/);
    assert.match(h, /\/\*\.html[\s\S]*Cache-Control:\s*no-cache/);
});

test('service worker excludes /admin and /api and checks res.ok', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
    assert.match(sw, /\/api\//);
    assert.match(sw, /\/admin/);
    assert.match(sw, /res\.ok/);
    assert.match(sw, /MAX_RUNTIME_ENTRIES/);
});

test('server.js enables hardening, health check, graceful shutdown, and error handler', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(srv, /disable\('x-powered-by'\)/);
    assert.match(srv, /\/api\/health/);
    assert.match(srv, /SIGTERM/);
    assert.match(srv, /RATE_LIMIT_MAX_KEYS/);
    assert.match(srv, /SyntaxError/);
});

test('paymob service uses bounded axios timeout', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const pm = fs.readFileSync(path.join(__dirname, '..', 'services', 'paymob.js'), 'utf8');
    assert.match(pm, /timeout:\s*10000/);
});