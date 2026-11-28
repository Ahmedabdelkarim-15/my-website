/**
 * Customer notifications service.
 * - Sends OTPs via Telegram bot (for phone customers with linked chat_id)
 *   or SMTP email (for email customers). Falls back to console log.
 * - Forwards new support tickets to admin via Telegram.
 *
 * Uses existing axios (already in package.json).
 */

const axios = require('axios');

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_CHAT_ID   = process.env.TELEGRAM_CHAT_ID   || '';

// SMTP (Gmail-compatible) — initialized lazily so missing config does not crash.
let nodemailer = null;
try { nodemailer = require('nodemailer'); } catch (_) { nodemailer = null; }

let smtpTransporter = null;
function getSmtpTransporter() {
    if (smtpTransporter) return smtpTransporter;
    if (!nodemailer) return null;
    const host = process.env.SMTP_HOST;
    const port = parseInt(process.env.SMTP_PORT || '587', 10);
    const user = process.env.SMTP_USER;
    const pass = process.env.SMTP_PASS;
    if (!host || !user || !pass) return null;
    smtpTransporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: { user, pass }
    });
    return smtpTransporter;
}

// ------------------------------------------------------------
// Telegram
// ------------------------------------------------------------
async function sendTelegramMessage(chatId, text) {
    if (!TELEGRAM_BOT_TOKEN || !chatId) return false;
    try {
        await axios.post(
            `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
            { chat_id: chatId, text, parse_mode: 'HTML' },
            { timeout: 10_000 }
        );
        return true;
    } catch (err) {
        console.error('❌ [notifications/telegram] send failed:', err.response?.data || err.message);
        return false;
    }
}

function isPhoneIdentifier(id) {
    return /^[\d+\s\-()]{6,20}$/.test(id);
}

function fmtOtpBody({ identifier, code, purpose }) {
    const action = purpose === 'signup' ? 'تأكيد إنشاء حسابك' :
                   purpose === 'login'  ? 'تسجيل الدخول' :
                   purpose === 'reset'  ? 'إعادة تعيين كلمة المرور' : 'تأكيد العملية';
    return [
        '🔐 <b>market.com — رمز التحقق</b>',
        '',
        `العملية: <b>${action}</b>`,
        `الحساب: <code>${identifier}</code>`,
        '',
        `رمز التحقق: <code>${code}</code>`,
        '',
        '⏱️ صالح لمدة 10 دقائق.',
        '⚠️ لا تشارك هذا الرمز مع أي شخص.'
    ].join('\n');
}

function fmtOtpEmail({ identifier, code, purpose }) {
    const action = purpose === 'signup' ? 'تأكيد إنشاء حسابك' :
                   purpose === 'login'  ? 'تسجيل الدخول' :
                   purpose === 'reset'  ? 'إعادة تعيين كلمة المرور' : 'تأكيد العملية';
    return {
        subject: `رمز التحقق من market.com — ${action}`,
        html: `
            <div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;max-width:560px;margin:auto;background:#f5f7fa;padding:24px;border-radius:12px;">
                <h2 style="color:#0f7b5a;margin:0 0 8px 0;">market.com — رمز التحقق</h2>
                <p style="color:#334155;margin:0 0 4px 0;"><b>${action}</b></p>
                <p style="color:#64748b;margin:0 0 24px 0;">الحساب: <code style="background:#e2e8f0;padding:2px 8px;border-radius:4px;">${identifier}</code></p>
                <div style="background:#0f7b5a;color:#fff;font-size:34px;font-weight:700;letter-spacing:8px;text-align:center;padding:18px 0;border-radius:10px;margin-bottom:16px;">
                    ${code}
                </div>
                <p style="color:#64748b;font-size:14px;margin:0;">⏱️ صالح لمدة 10 دقائق. لا تشارك هذا الرمز مع أي شخص.</p>
            </div>
        `
    };
}

// ------------------------------------------------------------
// Public: dispatch OTP to customer
// ------------------------------------------------------------
async function sendOtp({ identifier, identifier_type, code, purpose, telegram_chat_id }) {
    const result = { deliveredTo: [], dev: null };

    // Always log to server console (so dev can see it)
    console.log(`\n🔐 [OTP] ${purpose.toUpperCase()} → ${identifier} = ${code}`);

    const body = fmtOtpBody({ identifier, code, purpose });

    if (identifier_type === 'email') {
        const transporter = getSmtpTransporter();
        if (transporter) {
            const { subject, html } = fmtOtpEmail({ identifier, code, purpose });
            try {
                await transporter.sendMail({
                    from: `"market.com" <${process.env.SMTP_USER}>`,
                    to: identifier,
                    subject,
                    html
                });
                result.deliveredTo.push('email');
            } catch (err) {
                console.error('❌ [notifications/email] send failed:', err.message);
            }
        } else {
            console.log('   (no SMTP configured — set SMTP_HOST/USER/PASS in .env)');
        }
    } else if (identifier_type === 'phone') {
        // Prefer Telegram if linked
        if (telegram_chat_id) {
            const ok = await sendTelegramMessage(telegram_chat_id, body);
            if (ok) result.deliveredTo.push('telegram');
        } else {
            console.log('   (phone user has no Telegram linked — open /profile and link Telegram for fast delivery)');
        }
    }

    // Dev convenience: include the code in the response when not in production.
    if (process.env.NODE_ENV !== 'production') {
        result.dev = { code, expires_in_minutes: 10 };
    }

    return result;
}

// ------------------------------------------------------------
// Public: notify admin (via Telegram bot) of new support tickets
// ------------------------------------------------------------
async function notifyAdminNewTicket({ ticket, customer }) {
    if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
        console.log(`📨 [support] new ticket from ${customer?.full_name || customer?.identifier}`);
        return false;
    }
    const text = [
        '🆘 <b>تذكرة دعم جديدة — market.com</b>',
        '',
        `👤 العميل: <b>${customer?.full_name || '—'}</b>`,
        `📧/📱: <code>${customer?.identifier}</code>`,
        `📝 الموضوع: <b>${ticket.subject}</b>`,
        '',
        '— الرسالة —',
        ticket.message
    ].join('\n');
    return sendTelegramMessage(TELEGRAM_CHAT_ID, text);
}

// ------------------------------------------------------------
// Public: notify admin of new OTP request overflow (optional)
// ------------------------------------------------------------
async function notifyAdminOtpRequested({ identifier, purpose }) {
    // Currently silent — left here for future rate/abuse alerts.
    return false;
}

module.exports = {
    sendOtp,
    notifyAdminNewTicket,
    notifyAdminOtpRequested
};
