/**
 * market.com — Customer profile page logic
 * Pure vanilla JS, no build, no dependencies.
 * Uses fetch() against the /api/* endpoints declared in server-additions.js.
 */
(function () {
    'use strict';

    // ============================================================
    // Storage
    // ============================================================
    const API_BASE = window.MARKET_API_BASE || '';
    const TOKEN_KEY = 'market_customer_token';
    const getToken = () => localStorage.getItem(TOKEN_KEY);
    const setToken = (t) => localStorage.setItem(TOKEN_KEY, t);
    const clearToken = () => localStorage.removeItem(TOKEN_KEY);

    // ============================================================
    // Auth state (used during the OTP flow only)
    // ============================================================
    const state = {
        mode: 'login',                  // 'login' | 'signup'
        channel: 'phone',               // 'phone' | 'email'
        identifier_type: 'phone',
        identifier: '',
        pendingOtpId: null,
        resendTimer: null,
        resendSecs: 30
    };

    // ============================================================
    // Helpers
    // ============================================================
    const $  = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

    function toast(message, type = '') {
        const el = $('#toast');
        el.textContent = message;
        el.className = 'toast ' + type;
        el.hidden = false;
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { el.hidden = true; }, 2800);
    }

    async function api(path, opts = {}) {
        const headers = Object.assign(
            { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            opts.headers || {}
        );
        const token = getToken();
        if (token && !headers.Authorization) headers.Authorization = 'Bearer ' + token;

        let body;
        if (opts.body && typeof opts.body === 'object') {
            body = JSON.stringify(opts.body);
        } else {
            body = opts.body;
        }

        const res = await fetch(API_BASE + path, Object.assign({ method: opts.method || 'GET' }, opts, { headers, body }));
        let json = null;
        try { json = await res.json(); } catch (_) { /* ignore non-json */ }
        if (!res.ok) {
            const err = new Error((json && json.message) || ('Request failed (' + res.status + ')'));
            err.status = res.status;
            err.data = json;
            throw err;
        }
        return json;
    }

    function showErr(el, msg) {
        el.textContent = msg || '';
        el.hidden = !msg;
    }
    function clearErr(el) { showErr(el, ''); }

    function setButtonBusy(btn, busy) {
        if (!btn) return;
        const label = btn.querySelector('.btn-label');
        const sp    = btn.querySelector('.btn-spinner');
        if (label) label.hidden = busy;
        if (sp)    sp.hidden = !busy;
        btn.disabled = !!busy;
    }

    function setMode(mode) {
        state.mode = mode;
        $$('.mode-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
        if ($('#form-name') && ! $('#form-name').hidden) {
            // user had reached step 3 — reset
            resetAuth();
        }
    }
    function setChannel(channel) {
        state.channel = channel;
        state.identifier_type = channel;
        $$('.channel-tab').forEach(b => b.classList.toggle('active', b.dataset.channel === channel));
        const input = $('#id-input');
        if (channel === 'email') {
            input.type = 'email';
            input.placeholder = 'مثال: you@example.com';
            input.inputMode = 'email';
            input.removeAttribute('inputmode');
            input.autocomplete = 'username';
        } else {
            input.type = 'tel';
            input.placeholder = 'مثال: 01012345678';
            input.inputMode = 'tel';
            input.autocomplete = 'tel';
        }
        input.value = '';
        clearErr($('#id-error'));
    }

    function resetAuth() {
        $('#form-identifier').hidden = false;
        $('#form-otp').hidden = true;
        $('#form-name').hidden = true;
        clearErr($('#id-error'));
        clearErr($('#otp-error'));
        clearErr($('#name-error'));
        $$('.otp-cell').forEach(c => { c.value = ''; c.classList.remove('filled', 'error'); });
        $('#dev-otp-banner').hidden = true;
        stopResendTimer();
        $('#resend-count').textContent = '30';
    }

    function startResendTimer() {
        stopResendTimer();
        state.resendSecs = 30;
        $('#resend-btn').hidden = true;
        $('#resend-timer').hidden = false;
        state.resendTimer = setInterval(() => {
            state.resendSecs -= 1;
            $('#resend-count').textContent = String(state.resendSecs);
            if (state.resendSecs <= 0) {
                stopResendTimer();
                $('#resend-btn').hidden = false;
                $('#resend-timer').hidden = true;
            }
        }, 1000);
    }
    function stopResendTimer() {
        if (state.resendTimer) clearInterval(state.resendTimer);
        state.resendTimer = null;
    }

    function maskIdentifier(type, value) {
        if (type === 'email') return value.replace(/(^.)(.*)(@.*)/, '$1***$3');
        return value.replace(/(.{4})(.*)(.{2})/, '$1****$3');
    }

    // ============================================================
    // AUTH FLOW
    // ============================================================
    async function sendOtp(identifierOverride) {
        try {
            clearErr($('#id-error'));
            const identifier = identifierOverride || $('#id-input').value.trim();
            if (!identifier) {
                showErr($('#id-error'), 'من فضلك أدخل رقم الموبايل أو البريد الإلكتروني');
                return;
            }
            const btn = $('#send-otp-btn');
            setButtonBusy(btn, true);

            const data = await api('/api/auth/send-otp', {
                method: 'POST',
                body: {
                    identifier_type: state.identifier_type,
                    identifier,
                    purpose: state.mode
                }
            });
            state.identifier = (data.identifier_masked && identifierOverride)
                ? identifier
                : identifier;

            state.identifier = identifier; // keep raw for verify

            // Reveal dev OTP banner if returned (dev mode only)
            if (data.dev_otp && data.dev_otp.code) {
                $('#dev-otp-code').textContent = data.dev_otp.code;
                $('#dev-otp-banner').hidden = false;
            } else {
                $('#dev-otp-banner').hidden = true;
            }

            $('#otp-target').textContent = maskIdentifier(data.identifier_type, identifier);
            $('#otp-channel-icon').textContent = data.identifier_type === 'email' ? '✉️' : '📱';

            $('#form-identifier').hidden = true;
            $('#form-otp').hidden = false;
            $$('.otp-cell').forEach(c => c.value = '');
            $('.otp-cell').focus();
            startResendTimer();
            toast('تم إرسال رمز التحقق', 'success');
        } catch (err) {
            if (err.status === 429) {
                showErr($('#id-error'), err.message || 'تم إرسال رمز سابق قبل قليل. انتظر قليلاً.');
            } else {
                showErr($('#id-error'), err.message || 'تعذّر إرسال الرمز');
            }
        } finally {
            setButtonBusy($('#send-otp-btn'), false);
        }
    }

    function readOtpCells() {
        return $$('.otp-cell').map(c => c.value).join('');
    }

    function distributeOtpCells() {
        const cells = $$('.otp-cell');
        cells.forEach((cell, idx) => {
            cell.addEventListener('input', () => {
                cell.value = cell.value.replace(/\D/g, '').slice(0, 1);
                cell.classList.toggle('filled', !!cell.value);
                cell.classList.remove('error');
                if (cell.value && idx < cells.length - 1) cells[idx + 1].focus();
                $('#verify-otp-btn').disabled = readOtpCells().length !== 6;
            });
            cell.addEventListener('keydown', (e) => {
                if (e.key === 'Backspace' && !cell.value && idx > 0) {
                    cells[idx - 1].focus();
                    cells[idx - 1].value = '';
                    cells[idx - 1].classList.remove('filled');
                }
            });
            cell.addEventListener('paste', (e) => {
                const pasted = (e.clipboardData || window.clipboardData).getData('text') || '';
                const digits = pasted.replace(/\D/g, '').slice(0, 6).split('');
                if (!digits.length) return;
                e.preventDefault();
                cells.forEach((c, i) => {
                    c.value = digits[i] || '';
                    c.classList.toggle('filled', !!c.value);
                    c.classList.remove('error');
                });
                $('#verify-otp-btn').disabled = readOtpCells().length !== 6;
                const last = cells[digits.length - 1];
                if (last) last.focus();
            });
        });
    }

    async function verifyOtp() {
        try {
            clearErr($('#otp-error'));
            const code = readOtpCells();
            if (code.length !== 6) {
                showErr($('#otp-error'), 'أدخل الرمز المكوّن من 6 أرقام');
                return;
            }

            const btn = $('#verify-otp-btn');
            setButtonBusy(btn, true);

            // If signup and we don't have a name yet → go to step 3
            if (state.mode === 'signup') {
                $('#form-otp').hidden = true;
                $('#form-name').hidden = false;
                $('#full-name').focus();
                // Stash code in closure via window so we can read it on finish
                window.__pendingCode = code;
                return;
            }

            const data = await api('/api/auth/verify-otp', {
                method: 'POST',
                body: {
                    identifier_type: state.identifier_type,
                    identifier: state.identifier,
                    code,
                    purpose: 'login'
                }
            });
            setToken(data.token);
            toast('تم تسجيل الدخول — أهلاً بك!', 'success');
            await enterDashboard(data.customer);
        } catch (err) {
            $$('.otp-cell').forEach(c => { c.value = ''; c.classList.remove('filled'); c.classList.add('error'); });
            $('.otp-cell').focus();
            $('#verify-otp-btn').disabled = true;
            showErr($('#otp-error'), err.message || 'رمز غير صحيح');
        } finally {
            setButtonBusy($('#verify-otp-btn'), false);
        }
    }

    async function finishSignup() {
        try {
            clearErr($('#name-error'));
            const name = $('#full-name').value.trim();
            if (name.length < 2) {
                showErr($('#name-error'), 'الاسم مطلوب (حرفان على الأقل)');
                return;
            }
            const btn = $('#finish-btn');
            setButtonBusy(btn, true);

            const data = await api('/api/auth/verify-otp', {
                method: 'POST',
                body: {
                    identifier_type: state.identifier_type,
                    identifier: state.identifier,
                    code: window.__pendingCode,
                    purpose: 'signup',
                    full_name: name
                }
            });
            setToken(data.token);
            toast('تم إنشاء حسابك بنجاح!', 'success');
            await enterDashboard(data.customer);
        } catch (err) {
            showErr($('#name-error'), err.message || 'تعذّر إكمال التسجيل');
        } finally {
            setButtonBusy($('#finish-btn'), false);
        }
    }

    // ============================================================
    // DASHBOARD
    // ============================================================
    function statusBadge(status) {
        const s = (status || 'pending').toLowerCase();
        const map = {
            pending:   ['قيد الانتظار', 'status-pending'],
            paid:      ['مدفوع', 'status-paid'],
            confirmed: ['مؤكَّد', 'status-paid'],
            shipped:   ['تم الشحن', 'status-shipped'],
            in_transit:['في الطريق', 'status-shipped'],
            delivered: ['تم التوصيل', 'status-delivered'],
            cancelled: ['ملغي', 'status-cancelled'],
            failed:    ['فشل الدفع', 'status-failed']
        };
        const [label, cls] = map[s] || [status || 'غير معروف', 'status-unknown'];
        return '<span class="status-badge ' + cls + '">' + label + '</span>';
    }

    function fmtDate(s) {
        try {
            const d = new Date(s);
            return d.toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
        } catch (_) { return s; }
    }

    function fmtMoney(n, ccy) {
        if (typeof n !== 'number' && typeof n !== 'string') return '';
        const num = Number(n) || 0;
        return num.toLocaleString('ar-EG', { maximumFractionDigits: 2 }) + ' ' + (ccy || 'ج.م');
    }

    async function enterDashboard(customerFromLogin) {
        $('#auth-view').hidden = true;
        $('#dash-view').hidden = false;
        const me = customerFromLogin || await loadMe();
        if (!me) { logout(); return; }
        renderWelcome(me);
        await Promise.all([loadOrders(), loadMessages(), loadTickets()]);
        bindDashHandlers();
    }

    async function loadMe() {
        try {
            const data = await api('/api/profile/me');
            return data.customer;
        } catch (err) {
            return null;
        }
    }

    function renderWelcome(me) {
        $('#avatar-letter').textContent = (me.full_name || '?').trim().charAt(0);
        $('#welcome-name').textContent = me.full_name;
        $('#welcome-id').textContent = me.identifier;
        $('#welcome-id-icon').textContent = me.identifier_type === 'email' ? '✉️' : '📱';
        $('#settings-name').value = me.full_name || '';
        $('#settings-telegram').value = me.telegram_chat_id || '';
        $('#session-indicator').innerHTML = '<span class="pill">✓ مسجّل دخول</span>';
    }

    async function loadOrders() {
        try {
            const data = await api('/api/profile/orders');
            const orders = data.orders || [];
            $('#orders-count').textContent = orders.length ? '(' + orders.length + ')' : '';
            const list = $('#orders-list');
            if (!orders.length) {
                list.innerHTML = '<div class="empty-state"><span class="empty-emoji">🛍️</span><p>لا توجد طلبات على هذا الحساب بعد.</p><a class="primary-btn small" href="/">تسوّق الآن</a></div>';
                return;
            }
            list.innerHTML = orders.map(o => renderOrderCard(o)).join('');
        } catch (err) {
            $('#orders-list').innerHTML = '<div class="err-line">تعذّر تحميل الطلبات. حاول مرة أخرى.</div>';
        }
    }

    function renderOrderCard(o) {
        const items = (o.items || []).map(i => {
            const qty = i.quantity || i.qty || 1;
            const price = Number(i.price || i.unit_price || 0);
            const size  = i.size  ? ' مقاس ' + i.size  : '';
            const color = i.color ? ' لون ' + i.color : '';
            return `<li><span>${escapeHtml(i.name || i.title || 'منتج')} × ${qty}${size}${color}</span><span>${fmtMoney(price * qty, o.currency || 'ج.م')}</span></li>`;
        }).join('');
        const payMethod = ({
            'cod': 'الدفع عند الاستلام',
            'paymob': 'Paymob',
            'paymob_card': 'Paymob (بطاقة)',
            'paymob_wallet': 'Paymob (محفظة)',
            'stripe': 'Stripe'
        })[o.payment_method] || o.payment_method || '—';

        return `
            <article class="order-card">
                <header class="order-head">
                    <div>
                        <div class="order-num">#${escapeHtml(o.order_number || '—')}</div>
                        <div class="order-date">${fmtDate(o.created_at)}</div>
                    </div>
                    ${statusBadge(o.payment_status || o.status)}
                </header>
                ${items ? `<ul class="order-items">${items}</ul>` : ''}
                <div class="order-total">
                    <span>الإجمالي</span>
                    <span>${fmtMoney(o.total, o.currency || 'ج.م')}</span>
                </div>
                <div class="order-meta">
                    <span>💳 ${escapeHtml(payMethod)}</span>
                    ${o.tracking_url ? `<a href="${escapeHtml(o.tracking_url)}" target="_blank" rel="noopener noreferrer">🔗 رابط التتبع</a>` : ''}
                </div>
            </article>
        `;
    }

    async function loadMessages() {
        try {
            const data = await api('/api/profile/messages');
            const msgs = data.messages || [];
            updateMsgBadge(msgs);
            if (!msgs.length) {
                $('#messages-list').innerHTML = '<div class="empty-state"><span class="empty-emoji">📭</span><p>لا توجد رسائل حالياً.</p></div>';
                return;
            }
            $('#messages-list').innerHTML = msgs.map(renderMessageCard).join('');
            $$('.message-card.unread').forEach(card => {
                card.addEventListener('click', async () => {
                    const id = card.dataset.id;
                    card.classList.remove('unread');
                    try { await api('/api/profile/messages/' + encodeURIComponent(id) + '/read', { method: 'POST' }); }
                    catch (_) {}
                    const unread = $$('.message-card.unread').length;
                    if (!unread) {
                        $('#msg-badge').hidden = true;
                    } else {
                        $('#msg-badge').textContent = String(unread);
                    }
                });
            });
        } catch (err) {
            $('#messages-list').innerHTML = '<div class="err-line">تعذّر تحميل الرسائل.</div>';
        }
    }

    function updateMsgBadge(msgs) {
        const unread = (msgs || []).filter(m => !m.read).length;
        if (unread > 0) {
            $('#msg-badge').hidden = false;
            $('#msg-badge').textContent = String(unread);
        } else {
            $('#msg-badge').hidden = true;
        }
    }

    function renderMessageCard(m) {
        const tag = m.is_broadcast ? '<span class="message-tag broadcast">📢 للجميع</span>' : '<span class="message-tag">🔒 خاصة</span>';
        return `
            <article class="message-card ${m.read ? '' : 'unread'}" data-id="${escapeHtml(m.id)}">
                <div class="message-head">
                    <h3 class="message-subject">${escapeHtml(m.subject)}</h3>
                    ${tag}
                </div>
                <div class="message-meta">${fmtDate(m.created_at)} • ${escapeHtml(m.sent_by || 'admin')}</div>
                <div class="message-body">${escapeHtml(m.body)}</div>
            </article>
        `;
    }

    async function loadTickets() {
        try {
            const data = await api('/api/profile/support');
            const tickets = data.tickets || [];
            $('#tickets-list').innerHTML = tickets.length
                ? tickets.map(renderTicketCard).join('')
                : '<div class="empty-state small"><span class="empty-emoji">📋</span><p>لم تفتح أي تذكرة بعد.</p></div>';
        } catch (err) {
            $('#tickets-list').innerHTML = '<div class="err-line">تعذّر تحميل التذاكر.</div>';
        }
    }

    function ticketStatusLabel(status) {
        const map = {
            open:    ['⏳ قيد المراجعة',  'status-pending'],
            replied: ['✅ تم الرد',        'status-delivered'],
            closed:  ['🔒 مغلقة',          'status-cancelled']
        };
        const [label, cls] = map[status] || [status, 'status-unknown'];
        return `<span class="status-badge ${cls}">${label}</span>`;
    }

    function renderTicketCard(t) {
        return `
            <article class="ticket-card">
                <header class="ticket-head">
                    <span>#${escapeHtml(t.id.slice(0, 8))} — ${escapeHtml(t.subject)}</span>
                    ${ticketStatusLabel(t.status)}
                </header>
                <div class="ticket-body">${escapeHtml(t.message)}</div>
                ${t.admin_reply ? `<div class="ticket-reply">${escapeHtml(t.admin_reply)}</div>` : ''}
                <div class="message-meta">${fmtDate(t.created_at)}${t.replied_at ? ' • ردّنا بتاريخ ' + fmtDate(t.replied_at) : ''}</div>
            </article>
        `;
    }

    // ============================================================
    // SUPPORT FORM (new ticket)
    // ============================================================
    function bindSupportForm() {
        const form   = $('#support-form');
        const ta    = $('#ticket-message');
        const counter = $('#ticket-counter');
        if (!form) return;

        ta.addEventListener('input', () => { counter.textContent = String(ta.value.length); });

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            showErr($('#ticket-error'), '');
            $('#ticket-success').hidden = true;
            const subject = $('#ticket-subject').value.trim();
            const message = ta.value.trim();
            if (subject.length < 3) { showErr($('#ticket-error'), 'الموضوع قصير جداً'); return; }
            if (message.length < 10) { showErr($('#ticket-error'), 'الرسالة قصيرة جداً'); return; }
            const btn = $('#ticket-submit');
            setButtonBusy(btn, true);
            try {
                await api('/api/profile/support', { method: 'POST', body: { subject, message } });
                $('#ticket-success').textContent = '✅ تم استلام رسالتك، سيتواصل معك فريق الدعم قريباً';
                $('#ticket-success').hidden = false;
                $('#ticket-subject').value = '';
                ta.value = '';
                counter.textContent = '0';
                await loadTickets();
                toast('تم الإرسال', 'success');
            } catch (err) {
                showErr($('#ticket-error'), err.message || 'تعذّر الإرسال، حاول مرة أخرى');
            } finally {
                setButtonBusy(btn, false);
            }
        });
    }

    // ============================================================
    // SETTINGS FORM (name + telegram)
    // ============================================================
    function bindSettingsForm() {
        const btn = $('#save-settings-btn');
        if (!btn) return;
        btn.addEventListener('click', async () => {
            showErr($('#settings-error'), '');
            $('#settings-success').hidden = true;
            setButtonBusy(btn, true);
            try {
                const data = await api('/api/profile/me', {
                    method: 'PATCH',
                    body: {
                        full_name: $('#settings-name').value.trim(),
                        telegram_chat_id: $('#settings-telegram').value.trim()
                    }
                });
                $('#settings-success').textContent = '✅ تم حفظ التغييرات';
                $('#settings-success').hidden = false;
                renderWelcome(data.customer);
                toast('تم الحفظ', 'success');
            } catch (err) {
                showErr($('#settings-error'), err.message || 'تعذّر الحفظ');
            } finally {
                setButtonBusy(btn, false);
            }
        });
    }

    // ============================================================
    // Wiring dashboard tabs / logout
    // ============================================================
    function bindDashHandlers() {
        $$('.dash-tab').forEach(tab => {
            tab.onclick = () => {
                const name = tab.dataset.tab;
                $$('.dash-tab').forEach(t => t.classList.toggle('active', t === tab));
                $$('.dash-panel').forEach(p => p.classList.toggle('active', p.dataset.panel === name));
            };
        });
        $('#refresh-orders').onclick = () => loadOrders().then(() => toast('تم التحديث', 'success'));

        const editBtn = $('#edit-name-btn');
        if (editBtn) editBtn.onclick = () => {
            $$('.dash-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === 'settings'));
            $$('.dash-panel').forEach(p => p.classList.toggle('active', p.dataset.panel === 'settings'));
        };

        const logout = () => { clearToken(); window.location.reload(); };
        const handler = () => logout();
        $('#logout-btn').onclick = handler;
        $('#logout-btn-2').onclick = handler;
    }

    // ============================================================
    // Init
    // ============================================================
    function attachAuthHandlers() {
        $$('.mode-btn').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
        $$('.channel-tab').forEach(b => b.addEventListener('click', () => setChannel(b.dataset.channel)));

        $('#form-identifier').addEventListener('submit', (e) => { e.preventDefault(); sendOtp(); });
        $('#form-otp').addEventListener('submit', (e) => { e.preventDefault(); verifyOtp(); });
        $('#form-name').addEventListener('submit', (e) => { e.preventDefault(); finishSignup(); });

        $('#back-to-id-btn').addEventListener('click', () => resetAuth());

        $('#resend-btn').addEventListener('click', async () => {
            await sendOtp(state.identifier);
            startResendTimer();
        });

        distributeOtpCells();
    }

    async function init() {
        attachAuthHandlers();
        bindSupportForm();
        bindSettingsForm();

        const token = getToken();
        if (token) {
            // Try silent profile load
            try {
                const data = await api('/api/profile/me');
                if (data && data.customer) {
                    await enterDashboard(data.customer);
                    return;
                }
            } catch (_) { /* fall through to auth */ }
            clearToken();
        }
        $('#auth-view').hidden = false;
        $('#dash-view').hidden = true;
        setMode('login');
        setChannel('phone');
    }

    // ============================================================
    // XSS protection
    // ============================================================
    function escapeHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
    }

    document.addEventListener('DOMContentLoaded', init);
})();
