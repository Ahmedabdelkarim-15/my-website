/**
 * Customer service — Supabase + in-memory fallback
 * Mirrors the pattern used in services/supabase.js so the system works
 * in dev even without Supabase configured.
 */

const { createClient } = require('@supabase/supabase-js');

let supabase = null;
if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
        supabase = createClient(
            process.env.SUPABASE_URL,
            process.env.SUPABASE_SERVICE_ROLE_KEY,
            { auth: { autoRefreshToken: false, persistSession: false } }
        );
    } catch (err) {
        console.error('❌ [customer] Failed to initialize Supabase client:', err.message);
        supabase = null;
    }
}

const isConfigured = !!supabase;

// ============================================================
// In-memory fallback (used when Supabase is not configured)
// ============================================================
const mem = {
    customers: new Map(),          // identifier -> customer
    otps: new Map(),               // id -> otp
    messages: [],                  // customer_messages
    reads: new Map(),              // `${customerId}:${messageId}` -> read_at
    tickets: new Map()             // id -> ticket
};

function memFindCustomerByIdentifier(id) {
    for (const c of mem.customers.values()) {
        if (c.identifier === id) return c;
    }
    return null;
}

function memCreateCustomer({ full_name, identifier_type, identifier }) {
    const id = require('crypto').randomUUID();
    const customer = {
        id,
        full_name,
        identifier_type,
        identifier,
        telegram_chat_id: null,
        created_at: new Date().toISOString(),
        last_seen_at: null
    };
    mem.customers.set(id, customer);
    return customer;
}

function memCreateOtp({ identifier, code, purpose, ttlMinutes = 10 }) {
    const id = require('crypto').randomUUID();
    const otp = {
        id,
        identifier,
        code,
        purpose,
        attempts: 0,
        consumed: false,
        expires_at: new Date(Date.now() + ttlMinutes * 60_000).toISOString(),
        created_at: new Date().toISOString()
    };
    mem.otps.set(id, otp);
    return otp;
}

function memFindActiveOtp({ identifier, purpose }) {
    const now = new Date();
    let latest = null;
    for (const otp of mem.otps.values()) {
        if (otp.identifier !== identifier) continue;
        if (otp.purpose !== purpose) continue;
        if (otp.consumed) continue;
        if (new Date(otp.expires_at) < now) continue;
        if (!latest || new Date(otp.created_at) > new Date(latest.created_at)) latest = otp;
    }
    return latest;
}

function memIncrementOtp(id) {
    const otp = mem.otps.get(id);
    if (!otp) return null;
    otp.attempts += 1;
    return otp;
}

function memConsumeOtp(id) {
    const otp = mem.otps.get(id);
    if (!otp) return null;
    otp.consumed = true;
    return otp;
}

// ============================================================
// Public API
// ============================================================

/** Find customer by identifier (email or phone) */
async function findCustomerByIdentifier(identifier) {
    if (supabase) {
        const { data, error } = await supabase
            .from('customers')
            .select('*')
            .eq('identifier', identifier)
            .maybeSingle();
        if (error) throw error;
        return data || null;
    }
    return memFindCustomerByIdentifier(identifier) || null;
}

/** Find customer by id */
async function findCustomerById(id) {
    if (supabase) {
        const { data, error } = await supabase
            .from('customers')
            .select('*')
            .eq('id', id)
            .maybeSingle();
        if (error) throw error;
        return data || null;
    }
    return mem.customers.get(id) || null;
}

/** Create customer (signup) */
async function createCustomer({ full_name, identifier_type, identifier }) {
    if (supabase) {
        const { data, error } = await supabase
            .from('customers')
            .insert({ full_name, identifier_type, identifier })
            .select('*')
            .single();
        if (error) throw error;
        return data;
    }
    return memCreateCustomer({ full_name, identifier_type, identifier });
}

/** Touch last_seen_at */
async function touchLastSeen(id) {
    if (supabase) {
        await supabase.from('customers').update({ last_seen_at: new Date().toISOString() }).eq('id', id);
        return;
    }
    const c = mem.customers.get(id);
    if (c) c.last_seen_at = new Date().toISOString();
}

/** Update customer's name or telegram_chat_id */
async function updateCustomer(id, patch) {
    if (supabase) {
        const { data, error } = await supabase
            .from('customers')
            .update(patch)
            .eq('id', id)
            .select('*')
            .single();
        if (error) throw error;
        return data;
    }
    const c = mem.customers.get(id);
    if (!c) return null;
    Object.assign(c, patch);
    return c;
}

// ----------- OTP -----------

/** Create OTP record */
async function createOtp({ identifier, code, purpose, ttlMinutes = 10 }) {
    if (supabase) {
        const expires_at = new Date(Date.now() + ttlMinutes * 60_000).toISOString();
        const { data, error } = await supabase
            .from('customer_otps')
            .insert({ identifier, code, purpose, expires_at })
            .select('*')
            .single();
        if (error) throw error;
        return data;
    }
    return memCreateOtp({ identifier, code, purpose, ttlMinutes });
}

/** Find latest active OTP for (identifier, purpose) */
async function findActiveOtp({ identifier, purpose }) {
    if (supabase) {
        const { data, error } = await supabase
            .from('customer_otps')
            .select('*')
            .eq('identifier', identifier)
            .eq('purpose', purpose)
            .eq('consumed', false)
            .gt('expires_at', new Date().toISOString())
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
        if (error) throw error;
        return data || null;
    }
    return memFindActiveOtp({ identifier, purpose });
}

/** Increment OTP attempts
 * Note: our verifier consumes the OTP on every wrong attempt,
 * so this is primarily a stub for future metrics. */
async function incrementOtp(id) {
    if (supabase) {
        await supabase.rpc('increment_otp_attempts', { otp_id: id }).catch(() => {});
        return null;
    }
    return memIncrementOtp(id);
}

/** Mark OTP as consumed */
async function consumeOtp(id) {
    if (supabase) {
        // Direct delete is safer than update for short-lived OTPs
        await supabase.from('customer_otps').delete().eq('id', id);
        return true;
    }
    memConsumeOtp(id);
    return true;
}

// ----------- Messages -----------

/** Create a message (called by /admin via server) */
async function createMessage({ customer_id = null, is_broadcast = false, subject, body, sent_by = 'admin' }) {
    if (supabase) {
        const { data, error } = await supabase
            .from('customer_messages')
            .insert({ customer_id, is_broadcast, subject, body, sent_by })
            .select('*')
            .single();
        if (error) throw error;
        return data;
    }
    const msg = {
        id: require('crypto').randomUUID(),
        customer_id,
        is_broadcast,
        subject,
        body,
        sent_by,
        created_at: new Date().toISOString()
    };
    mem.messages.unshift(msg);
    return msg;
}

/** Read messages for a customer (broadcasts + targeted, recent first) */
async function listMessagesForCustomer(customerId, limit = 50) {
    if (supabase) {
        const { data, error } = await supabase
            .from('customer_messages')
            .select('*, customer_message_reads!left(read_at)')
            .or(`is_broadcast.eq.true,customer_id.eq.${customerId}`)
            .order('created_at', { ascending: false })
            .limit(limit);
        if (error) throw error;
        return (data || []).map(m => ({
            ...m,
            read: Array.isArray(m.customer_message_reads)
                ? m.customer_message_reads.some(r => r)
                : false
        }));
    }
    return mem.messages
        .filter(m => m.is_broadcast || m.customer_id === customerId)
        .slice(0, limit)
        .map(m => ({ ...m, read: mem.reads.has(`${customerId}:${m.id}`) }));
}

/** Mark a message read for a customer */
async function markMessageRead(customerId, messageId) {
    if (supabase) {
        await supabase.from('customer_message_reads').upsert({
            customer_id: customerId,
            message_id: messageId,
            read_at: new Date().toISOString()
        });
        return true;
    }
    mem.reads.set(`${customerId}:${messageId}`, new Date().toISOString());
    return true;
}

// ----------- Support tickets -----------

async function createSupportTicket({ customer_id, subject, message }) {
    if (supabase) {
        const { data, error } = await supabase
            .from('support_tickets')
            .insert({ customer_id, subject, message })
            .select('*')
            .single();
        if (error) throw error;
        return data;
    }
    const id = require('crypto').randomUUID();
    const now = new Date().toISOString();
    const t = { id, customer_id, subject, message, status: 'open', admin_reply: null, replied_at: null, created_at: now, updated_at: now };
    mem.tickets.set(id, t);
    return t;
}

async function listSupportTicketsForCustomer(customerId) {
    if (supabase) {
        const { data, error } = await supabase
            .from('support_tickets')
            .select('*')
            .eq('customer_id', customerId)
            .order('created_at', { ascending: false });
        if (error) throw error;
        return data || [];
    }
    return Array.from(mem.tickets.values())
        .filter(t => t.customer_id === customerId)
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
}

module.exports = {
    supabase,
    isConfigured,
    // customers
    findCustomerByIdentifier,
    findCustomerById,
    createCustomer,
    updateCustomer,
    touchLastSeen,
    // otp
    createOtp,
    findActiveOtp,
    incrementOtp,
    consumeOtp,
    // messages
    createMessage,
    listMessagesForCustomer,
    markMessageRead,
    // support
    createSupportTicket,
    listSupportTicketsForCustomer
};
