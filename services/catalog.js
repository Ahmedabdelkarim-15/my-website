/**
 * Server-side authoritative catalog & order total recomputation.
 * Reads product prices and promo codes from public/js/products.js as a single
 * source of truth until the catalog is migrated into Supabase (Phase 3).
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const STANDARD_SHIPPING_FEE = 35;
const FREE_SHIPPING_THRESHOLD = 350;

let cachedCatalog = null;

function loadCatalog() {
    if (cachedCatalog) return cachedCatalog;
    const productsPath = path.join(__dirname, '..', 'public', 'js', 'products.js');
    const source = fs.readFileSync(productsPath, 'utf8');
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(`${source}\n;this.__PRODUCTS = PRODUCTS; this.__PROMO_CODES = PROMO_CODES;`, sandbox, { timeout: 1000 });

    const productsById = new Map();
    for (const p of (sandbox.__PRODUCTS || [])) {
        productsById.set(String(p.id), p);
    }
    const promoCodes = sandbox.__PROMO_CODES || {};
    cachedCatalog = { productsById, promoCodes };
    return cachedCatalog;
}

/**
 * Validate line items and recompute subtotal, discount, shipping, and grand_total
 * strictly on the server. Never trusts client-supplied prices or totals.
 */
function recomputeOrderTotals(orderData = {}) {
    const rawItems = Array.isArray(orderData.items) ? orderData.items : [];
    if (rawItems.length === 0) {
        const err = new Error('بيانات الطلب غير مكتملة أو السلة فارغة');
        err.statusCode = 400;
        throw err;
    }

    const { productsById, promoCodes } = loadCatalog();
    const verifiedItems = [];
    let subtotal = 0;

    for (const item of rawItems) {
        const id = item && (item.id ?? item.product_id ?? item.productId);
        const product = productsById.get(String(id));
        if (!product) {
            const err = new Error(`منتج غير صالح أو غير موجود: ${id}`);
            err.statusCode = 400;
            throw err;
        }
        const qty = Math.floor(Number(item.quantity ?? item.qty ?? 0));
        if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
            const err = new Error('كمية المنتج غير صالحة');
            err.statusCode = 400;
            throw err;
        }
        const unitPrice = Number(product.price);
        subtotal += unitPrice * qty;
        verifiedItems.push({
            id: product.id,
            title: product.name || product.title || 'منتج',
            name: product.name || product.title || 'منتج',
            price: unitPrice,
            quantity: qty,
            size: item.size ? String(item.size).slice(0, 40) : '',
            color: item.color ? String(item.color).slice(0, 40) : '',
            image: product.image || ''
        });
    }

    let discount = 0;
    let appliedPromo = null;
    let freeShippingPromo = false;

    if (orderData.promo_code) {
        const code = String(orderData.promo_code).trim().toUpperCase();
        const promo = Object.prototype.hasOwnProperty.call(promoCodes, code) ? promoCodes[code] : null;
        if (promo && subtotal >= Number(promo.minTotal || 0)) {
            appliedPromo = code;
            if (promo.type === 'percent') {
                discount = Math.round((subtotal * Number(promo.value || 0)) / 100);
            } else if (promo.type === 'fixed') {
                discount = Math.min(subtotal, Number(promo.value || 0));
            } else if (promo.type === 'shipping') {
                freeShippingPromo = true;
            }
        }
    }

    const discountedSubtotal = Math.max(0, subtotal - discount);
    const shipping = (freeShippingPromo || discountedSubtotal >= FREE_SHIPPING_THRESHOLD)
        ? 0
        : STANDARD_SHIPPING_FEE;
    const grandTotal = discountedSubtotal + shipping;

    return {
        items: verifiedItems,
        subtotal: Math.round(subtotal * 100) / 100,
        discount: Math.round(discount * 100) / 100,
        shipping: Math.round(shipping * 100) / 100,
        grand_total: Math.round(grandTotal * 100) / 100,
        promo_code: appliedPromo,
        currency: 'EGP'
    };
}

function listCatalogProducts() {
    const { productsById } = loadCatalog();
    return Array.from(productsById.values());
}

function listPromoCodes() {
    const { promoCodes } = loadCatalog();
    return promoCodes;
}

module.exports = { recomputeOrderTotals, listCatalogProducts, listPromoCodes };