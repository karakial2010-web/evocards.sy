/*
 * evocards.sy — خادم خفيف بلغة Node.js
 *
 * التخزين (طبقة جد db.js):
 *   - PostgreSQL عبر متغير البيئة DATABASE_URL (موصى به على Render).
 *   - بدون DATABASE_URL → ملفات JSON محلية (server/data/) للاختبار فقط.
 *
 * التشغيل:
 *   1) ثبّت Node.js من https://nodejs.org (يفضّل النسخة 18+)
 *   2) في هذا المجلد (server):   npm install   ثم   npm start
 *   3) افتح المتصفح على:  https://[YOUR-APP-URL]
 *
 * الوظائف:
 *   - تقديم ملفات الموقع الثابتة
 *   - رفع صورة:          POST /api/upload   { data: "data:image/..." } (توافقياً)
 *   - نشر دعوة:          POST /api/invite   { ...بيانات الدعوة, photos: ["data:image/.."] }
 *   - جلب دعوة:          GET  /api/invite/:id
 *   - استقبال حضور:      POST /api/rsvp/:id { name, attending }
 *   - عرض الحضور:        GET  /api/rsvps/:id
 *   - رابط المشاركة:     GET  /v/:id   (يعيد تحويل الضيف إلى صفحة الدعوة)
 *
 * إشعارات تيليجرام (اختياري):
 *   - متغيرات بيئة:  TELEGRAM_TOKEN ، TELEGRAM_CHAT_ID  (موصى بها على Render)
 *   - أو انسخ config.local.example.json → config.local.json وضع التوكن و chatId.
 *   (config.local.json مستثنى من Git حتى لا تُرفع الأسرار إلى GitHub)
 */

'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const db = require('./db.js');

// ----- جذر المشروع -----
const cliArg = process.argv[2];
const PROJECT_ROOT = cliArg && fs.existsSync(cliArg)
    ? path.resolve(cliArg)
    : path.resolve(__dirname, '..');

const SERVER_DIR = path.join(PROJECT_ROOT, 'server');
const UPLOAD_DIR = path.join(SERVER_DIR, 'uploads');
const DATA_DIR = path.join(SERVER_DIR, 'data');
const INVITES_DIR = path.join(DATA_DIR, 'invites');
const RSVPS_DIR = path.join(DATA_DIR, 'rsvps');

db.configure({ invitesDir: INVITES_DIR, rsvpsDir: RSVPS_DIR });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const PORT = process.env.PORT || 3000;

// ----- إعدادات تيليجرام: متغيرات البيئة أولاً ثم config.local.json -----
const CONFIG_FILE = path.join(__dirname, 'config.local.json');
let TG = { token: '', chatId: '' };
let tgWarned = false;
try {
    if (fs.existsSync(CONFIG_FILE)) {
        const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        TG.token = String(cfg.telegramToken || '').trim();
        TG.chatId = String(cfg.telegramChatId || '').trim();
    }
} catch (e) {
    console.warn('⚠️ تعذر قراءة config.local.json:', e.message);
}
if (process.env.TELEGRAM_TOKEN) TG.token = String(process.env.TELEGRAM_TOKEN).trim();
if (process.env.TELEGRAM_CHAT_ID) TG.chatId = String(process.env.TELEGRAM_CHAT_ID).trim();

// ----- إعدادات الموقع القابلة للتغيير من لوحة التحكم -----
const SETTINGS_FILE = path.join(__dirname, 'settings.json');
const DEFAULT_SETTINGS = {
    siteName: 'evocards.sy',
    siteTagline: 'منصة تصاميم المناسبات',
    supportPhone: '963951742592',
    supportEmail: '',
    currency: 'USD',
    priceLabel: '49'
};
let SETTINGS = Object.assign({}, DEFAULT_SETTINGS);
try {
    if (fs.existsSync(SETTINGS_FILE)) {
        SETTINGS = Object.assign({}, DEFAULT_SETTINGS, JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')));
    }
} catch (e) {
    console.warn('⚠️ تعذر قراءة settings.json:', e.message);
}
function saveSettings() {
    const tmp = SETTINGS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(SETTINGS, null, 2), 'utf8');
    fs.renameSync(tmp, SETTINGS_FILE);
}

// ----- مواقع الدعوات الجاهزة (تُدار من لوحة التحكم) -----
const GALLERY_FILE = path.join(__dirname, 'gallery.json');
const DEFAULT_GALLERY = [
    {
        id: 'luxury', couple: 'لارا & آدم', sub: 'زفاف · قاعة الفورسيزون · دمشق', title: 'الدعوة الفاخرة 💌', titleEn: 'The Luxury Invitation 💌',
        desc: 'ظرف بختم شمعي + عدّ تنازلي + خريطة', descEn: 'Wax-sealed envelope + countdown + map',
        url: 'invitations/luxury/index.html', thumb: 'assets/thumbs/lux-aisle.jpg',
        grad: 'linear-gradient(160deg,#F5DCD8,#FDF3EF)'
    },
    {
        id: 'premium', couple: 'نورة & فهد', sub: 'ملكة · قاعة الياسمين · جدة', title: 'الدعوة الراقية 👑', titleEn: 'The Premium Invitation 👑',
        desc: 'تمرير ثابت ومساحات أنيقة', descEn: 'Smooth scroll & elegant spaces',
        url: 'invitations/premium/index.html', thumb: 'assets/thumbs/prem-couple.jpg',
        grad: 'linear-gradient(160deg,#EAD9F0,#F7F1FA)'
    },
    {
        id: 'perfect', couple: 'ريم & سالم', sub: 'زفاف · قاعة الورد · جدة', title: 'الدعوة المثالية 🌹', titleEn: 'The Perfect Invitation 🌹',
        desc: 'هيكل متدرّج وخطّ زمني أنيق', descEn: 'Layered structure & elegant timeline',
        url: 'invitations/perfect/index.html', thumb: 'assets/thumbs/perf-swing.jpg',
        grad: 'linear-gradient(160deg,#DDE9E2,#F0F7F3)'
    }
];
let GALLERY = null;
try {
    if (fs.existsSync(GALLERY_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(GALLERY_FILE, 'utf8'));
        if (Array.isArray(parsed)) GALLERY = parsed;
    }
} catch (e) {
    console.warn('⚠️ تعذر قراءة gallery.json:', e.message);
}
if (!GALLERY) GALLERY = DEFAULT_GALLERY.slice();

function saveGallery() {
    const tmp = GALLERY_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(GALLERY, null, 2), 'utf8');
    fs.renameSync(tmp, GALLERY_FILE);
}

// يقبل المسارات الداخلية فقط — يمنع javascript: وروابط خارجية و traversing
function safeRelPath(v, maxLen, allowedExt) {
    let s = String(v == null ? '' : v).trim().replace(/[\u0000-\u001f\u007f]/g, '');
    if (!s) return '';
    if (s.length > maxLen) return '';
    if (/[:\\]/.test(s)) return '';
    if (s.indexOf('..') >= 0 || s[0] === '/') return '';
    s = s.replace(/^\.\//, '');
    const ext = (s.match(/\.([A-Za-z0-9]+)$/) || [])[1] || '';
    if (allowedExt && allowedExt.indexOf(ext.toLowerCase()) < 0) return '';
    return s;
}
function galleryClean(v, max) {
    return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
}
function saveTelegramConfig() {
    try {
        const cur = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) : {};
        cur.telegramToken = TG.token;
        cur.telegramChatId = TG.chatId;
        const tmp = CONFIG_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(cur, null, 2), 'utf8');
        fs.renameSync(tmp, CONFIG_FILE);
    } catch (e) {
        console.warn('⚠️ تعذر حفظ إعدادات تيليجرام:', e.message);
    }
}

// ----- حماية لوحة التحكم -----
let ADMIN_PASS = String(process.env.ADMIN_PASSWORD || '').trim();
if (!ADMIN_PASS) {
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            const c2 = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
            if (c2.adminPassword) ADMIN_PASS = String(c2.adminPassword);
        }
    } catch (e) {}
}
const ADMIN_SESSIONS = new Map(); // token -> expiry
const SESSION_TTL = 8 * 60 * 60 * 1000;

function timingSafeEqual(a, b) {
    const ba = Buffer.from(String(a), 'utf8');
    const bb = Buffer.from(String(b), 'utf8');
    let diff = ba.length ^ bb.length;
    for (let i = 0; i < Math.max(ba.length, bb.length); i++) {
        diff |= (ba[i] || 0) ^ (bb[i] || 0);
    }
    return diff === 0;
}

function newSession() {
    const tok = crypto.randomBytes(32).toString('hex');
    ADMIN_SESSIONS.set(tok, Date.now() + SESSION_TTL);
    // تنظيف الجلسات المنتهية
    if (ADMIN_SESSIONS.size > 200) {
        const now = Date.now();
        for (const [k, v] of ADMIN_SESSIONS) if (v < now) ADMIN_SESSIONS.delete(k);
    }
    return tok;
}

function parseCookies(req) {
    const out = {};
    const raw = req.headers.cookie || '';
    raw.split(';').forEach((p) => {
        const i = p.indexOf('=');
        if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
    });
    return out;
}

function isAdmin(req) {
    if (!ADMIN_PASS) return false;
    const cookies = parseCookies(req);
    const header = req.headers['x-admin-token'];
    const tok = (header && String(header)) || cookies.ws_admin || '';
    if (!tok) return false;
    const exp = ADMIN_SESSIONS.get(tok);
    if (!exp) return false;
    if (exp < Date.now()) { ADMIN_SESSIONS.delete(tok); return false; }
    return true;
}

// إرسال رسالة إلى تيليجرام (متجاهل الأخطاء حتى لا يكسر الخادم)
function tgSend(text) {
    if (!TG.token || !TG.chatId) {
        if (!tgWarned) {
            tgWarned = true;
            console.log('ℹ️ تيليجرام غير مفعل: أنشئ internal-config يحتوي {"telegramToken":"...","telegramChatId":"..."} لاستقبال إشعارات الدعوات.');
        }
        return;
    }
    try {
        const body = JSON.stringify({ chat_id: TG.chatId, text: text, disable_web_page_preview: false });
        const req = https.request({
            hostname: 'api.telegram.org',
            path: '/bot' + TG.token + '/sendMessage',
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
        }, (res) => {
            res.resume();
        });
        req.on('error', (err) => console.warn('⚠️ فشل إرسال تيليجرام:', err.message));
        req.setTimeout(8000, () => req.destroy());
        req.end(body);
    } catch (e) {
        console.warn('⚠️ خطأ تيليجرام:', e.message);
    }
}

// إرسال صورة واحدة إلى تيليجرام (multipart) — عبر الخادم فقط
function tgSendPhoto(buffer, filename, mime, caption) {
    return new Promise((resolve) => {
        if (!TG.token || !TG.chatId || !buffer || !buffer.length) return resolve(false);
        try {
            const boundary = '----WS' + crypto.randomBytes(12).toString('hex');
            const head = Buffer.from(
                '--' + boundary + '\r\n' +
                'Content-Disposition: form-data; name="chat_id"\r\n\r\n' + TG.chatId + '\r\n' +
                '--' + boundary + '\r\n' +
                'Content-Disposition: form-data; name="photo"; filename="' + String(filename).replace(/["\\]/g, '') + '"\r\n' +
                'Content-Type: ' + (mime || 'image/jpeg') + '\r\n\r\n', 'utf8');
            const tail = Buffer.from(
                '\r\n--' + boundary + '\r\n' +
                'Content-Disposition: form-data; name="caption"\r\n\r\n' + String(caption || '').slice(0, 900) + '\r\n' +
                '--' + boundary + '--\r\n', 'utf8');
            const body = Buffer.concat([head, buffer, tail]);
            const req = https.request({
                hostname: 'api.telegram.org',
                path: '/bot' + TG.token + '/sendPhoto',
                method: 'POST',
                headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': body.length }
            }, (res) => { res.resume(); resolve(res.statusCode >= 200 && res.statusCode < 300); });
            req.on('error', (err) => { console.warn('⚠️ فشل إرسال صورة لتيليجرام:', err.message); resolve(false); });
            req.setTimeout(20000, () => { req.destroy(); resolve(false); });
            req.end(body);
        } catch (e) {
            console.warn('⚠️ خطأ صورة تيليجرام:', e.message);
            resolve(false);
        }
    });
}

// يحوّل مصدر صورة (data URL أو مسار /uploads/) إلى Buffer
function photoToBuffer(src) {
    try {
        if (typeof src !== 'string' || !src) return null;
        if (src.startsWith('data:image/')) {
            const m = src.match(/^data:(image\/(jpeg|png|webp|gif));base64,([\s\S]+)$/);
            if (!m) return null;
            const buf = Buffer.from(m[3], 'base64');
            if (buf.length > 8 * 1024 * 1024) return null;
            return { buffer: buf, mime: m[1], ext: m[2] === 'jpeg' ? 'jpg' : m[2] };
        }
        const um = src.match(/^\/uploads\/([A-Za-z0-9._-]+)$/);
        if (um) {
            const joined = safeJoin(UPLOAD_DIR, um[1]);
            if (!joined || !fs.existsSync(joined)) return null;
            const buf = fs.readFileSync(joined);
            if (buf.length > 8 * 1024 * 1024) return null;
            const ext = (path.extname(joined) || '.jpg').toLowerCase().replace(/[^a-z0-9.]/g, '');
            const mime = MIME[ext] || 'image/jpeg';
            return { buffer: buf, mime, ext: ext.replace(/^\./, '') };
        }
        return null;
    } catch (e) { return null; }
}

// صياغة رسالة "دعوة جديدة" لصاحب المنصة
function inviteToTelegram(invite, host) {
    const occ = invite.occasionLabel || invite.occasion || '';
    const name = invite.occasionName ? ' (Â«' + invite.occasionName + 'Â»)' : '';
    const phone = invite.phone ? '\n📞 هاتف صاحب الدعوة: ' + invite.phone : '';
    return [
        '🆕 <b>دعوة جديدة منشورة!</b>',
        '━━━━━━━━━━━━',
        '👤 ' + (invite.groom || '-') + ' & ' + (invite.bride || '-'),
        '🎉 المناسبة: ' + occ + name,
        '📅 ' + (invite.date || '-') + '  ' + (invite.time || ''),
        '📍 ' + (invite.venue || '-') + (invite.address ? ' — ' + invite.address : ''),phone,
        '🖼 الصور: ' + (Array.isArray(invite.photos) ? invite.photos.length : 0),
        '🌐 ' + invite.url + '   (المنشأ: ' + (host || '-') + ')',
        '──────────────────────',
        '👥 ردود الضيوف ستصل هنا فور تأكيدهم.'
    ].join('\n');
}

// صياغة رسالة "تأكيد حضور" لصاحب المنصة
function rsvpToTelegram(invite, entry, count) {
    return [
        (entry.attending === 'yes' ? '✅ <b>تأكيد حضور جديد</b>' : '❌ <b>اعتذار جديد</b>'),
        '━━━━━━━━━━━━',
        '👤 ' + entry.name,
        '📣 ' + (entry.attending === 'yes' ? 'سأحضر' : 'لن أحضر'),
        '🎉 ' + (invite.groom || '') + ' & ' + (invite.bride || '') + ' — ' + (invite.occasionLabel || invite.occasion || ''),
        '🔗 ' + invite.url,
        '📊 إجمالي الردود المسجلة: ' + count
    ].join('\n');
}

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.txt': 'text/plain; charset=utf-8',
    '.mp3': 'audio/mpeg',
    '.mp4': 'video/mp4',
    '.woff2': 'font/woff2'
};

function safeJoin(base, target) {
    const resolved = path.resolve(base, '.' + path.normalize('/' + target));
    if (resolved !== base && !resolved.startsWith(base + path.sep)) return null;
    return resolved;
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', (c) => { raw += c; if (raw.length > 25 * 1024 * 1024) { req.destroy(); reject(new Error('body too large')); } });
        req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch (e) { reject(new Error('bad json')); } });
        req.on('error', reject);
    });
}

function send(res, code, obj, type) {
    let body = obj;
    if (!Buffer.isBuffer(obj)) body = JSON.stringify(obj);
    res.writeHead(code, Object.assign({
        'Content-Type': type || 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-XSS-Protection': '0'
    }, securityHeaders(res)));
    res.end(body);
}

// رؤوس أمان أساسية
function securityHeaders(res) {
    return {
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; script-src 'self' 'unsafe-inline'; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self'; frame-src 'self' https://www.google.com https://maps.google.com; frame-ancestors 'self'; base-uri 'self'; form-action 'self'",
        'Permissions-Policy': 'geolocation=(), microphone=(), camera=()'
    };
}

// ----- تحديد المعدّل (حماية من الإساءة) -----
const RATE_LIMIT = { windowMs: 60 * 1000, max: 60 };
const rateHits = new Map();
function rateLimited(key) {
    const now = Date.now();
    const rec = rateHits.get(key);
    if (!rec || now - rec.start > RATE_LIMIT.windowMs) {
        rateHits.set(key, { start: now, count: 1 });
        return false;
    }
    rec.count++;
    if (rateHits.size > 5000) rateHits.clear();
    return rec.count > RATE_LIMIT.max;
}

function clientKey(req) {
    return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
}

function randomId() {
    return crypto.randomBytes(4).toString('hex');
}

// في وضع الملفات نكتب الصور على القرص ونستبدلها بمسار /uploads/
// في وضع PostgreSQL تُخزَّن الصور داخل قاعدة البيانات (data URLs) لأن قرص Render مؤقت.
function storePhotos(photos) {
    if (db.mode() === 'pg') return Array.isArray(photos) ? photos : [];
    return (Array.isArray(photos) ? photos : []).map((src) => {
        if (!src || !src.startsWith('data:')) return src;
        const m = src.match(/^data:(image\/(jpeg|png|webp|gif));base64,(.*)$/);
        if (!m) return src;
        const ext = m[2] === 'jpeg' ? 'jpg' : m[2];
        const buf = Buffer.from(m[3], 'base64');
        if (buf.length > 6 * 1024 * 1024) return src;
        const name = 'inv-' + Date.now() + '-' + randomId() + '.' + ext;
        fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
        return '/uploads/' + name;
    });
}

// ----- التوجيه -----
const server = http.createServer(async (req, res) => {
    const url = req.url.split('?')[0];
    const method = req.method;

    // CORS: نفس الأصل فقط (Reflected Origin)
    const origin = req.headers.origin;
    if (origin && /^https?:\/\//.test(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Credentials', 'true');

    if (method === 'OPTIONS') { res.writeHead(204); return res.end(); }

    // حماية من الإساءة على المسارات الحساسة
    if (url.startsWith('/api/') && rateLimited(clientKey(req))) {
        return send(res, 429, { error: 'محاولات كثيرة، حاول بعد قليل' });
    }

    try {
        // ---- API: إعدادات الموقع (عامة — بدون أسرار) ----
if (method === 'GET' && url === '/api/site') {
            return send(res, 200, SETTINGS);
        }

// ---- API: دخول لوحة التحكم ----
if (method === 'POST' && url === '/api/admin/login') {
            if (!ADMIN_PASS) return send(res, 503, { error: 'لم يتم تعيين كلمة مرور المشرف (ADMIN_PASSWORD)' });
            const body = await readBody(req);
            if (!timingSafeEqual(String(body.password || ''), ADMIN_PASS)) {
                console.warn('⚠️ محاولة دخول فاشلة من ' + clientKey(req));
                return send(res, 401, { error: 'كلمة المرور غير صحيحة' });
            }
            const tok = newSession();
            res.setHeader('Set-Cookie',
                'ws_admin=' + tok + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + (SESSION_TTL / 1000) +
                (process.env.SECURE_COOKIE === '1' ? '; Secure' : ''));
            return send(res, 200, { ok: true });
        }

// ---- API: خروج ----
if (method === 'POST' && url === '/api/admin/logout') {
            const tok = parseCookies(req).ws_admin;
            if (tok) ADMIN_SESSIONS.delete(tok);
            res.setHeader('Set-Cookie', 'ws_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
            return send(res, 200, { ok: true });
        }

// ---- API: حالة الجلسة ----
if (method === 'GET' && url === '/api/admin/session') {
            return send(res, 200, { ok: isAdmin(req), configured: !!ADMIN_PASS });
        }

// ---- API: قراءة الإعدادات (للمشرف فقط) ----
if (method === 'GET' && url === '/api/admin/settings') {
            if (!isAdmin(req)) return send(res, 401, { error: 'يلزم تسجيل الدخول' });
            // لا نُعيد الرمز السري إطلاقاً
            return send(res, 200, Object.assign({}, SETTINGS, {
                telegramConfigured: !!(TG.token && TG.chatId),
                telegramChatId: TG.chatId ? TG.chatId.slice(0, 4) + '***' : ''
            }));
        }

// ---- API: حفظ الإعدادات ----
if (method === 'POST' && url === '/api/admin/settings') {
            if (!isAdmin(req)) return send(res, 401, { error: 'يلزم تسجيل الدخول' });
            const body = await readBody(req);
            const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
            const next = {
                siteName: str(body.siteName, 60) || DEFAULT_SETTINGS.siteName,
                siteTagline: str(body.siteTagline, 120),
                supportPhone: str(body.supportPhone, 30).replace(/[^\d+]/g, ''),
                supportEmail: str(body.supportEmail, 120),
                currency: str(body.currency, 10) || 'USD',
                priceLabel: str(body.priceLabel, 10)
            };
            if (body.telegramToken !== undefined) {
                const t = str(body.telegramToken, 200).trim();
                if (t) TG.token = t;
            }
            if (body.telegramChatId !== undefined) {
                const c = str(body.telegramChatId, 60).trim();
                if (c) TG.chatId = c;
            }
            if (body.telegramToken !== undefined || body.telegramChatId !== undefined) saveTelegramConfig();
            SETTINGS = Object.assign({}, SETTINGS, next);
            saveSettings();
            return send(res, 200, { ok: true, settings: SETTINGS });
        }

// ---- API: مواقع الدعوات الجاهزة (عامة للعرض في الموقع) ----
        if (method === 'GET' && url === '/api/gallery') {
            return send(res, 200, GALLERY);
        }

// ---- API: إضافة موقع دعوة (للمشرف فقط) ----
        if (method === 'POST' && url === '/api/admin/gallery') {
            if (!isAdmin(req)) return send(res, 401, { error: 'يلزم تسجيل الدخول' });
            const body = await readBody(req);
            const link = safeRelPath(body.url, 200, ['html', 'htm']);
            if (!link) return send(res, 400, { error: 'رابط غير صالح — استخدم مساراً داخلياً مثل invitations/luxury/index.html' });
            const title = galleryClean(body.title, 120);
            if (!title) return send(res, 400, { error: 'العنوان مطلوب' });
            const thumb = safeRelPath(body.thumb, 200, ['jpg', 'jpeg', 'png', 'webp', 'svg']);
            const entry = {
                id: (galleryClean(body.id, 40) || randomId()).toLowerCase().replace(/[^a-z0-9_-]/g, ''),
                title: title,
                titleEn: galleryClean(body.titleEn, 120),
                desc: galleryClean(body.desc, 200),
                descEn: galleryClean(body.descEn, 200),
                url: link,
                thumb: thumb,
                grad: galleryClean(body.grad, 200),
                couple: galleryClean(body.couple, 60),
                sub: galleryClean(body.sub, 120)
            };
            if (!entry.id) return send(res, 400, { error: 'معرّف غير صالح' });
            const at = GALLERY.findIndex(g => g.id === entry.id);
            if (at >= 0 && !body.update) return send(res, 409, { error: 'هذا المعرّف مستخدم مسبقاً' });
            if (at >= 0) GALLERY[at] = Object.assign({}, GALLERY[at], entry); else GALLERY.push(entry);
            saveGallery();
            return send(res, 200, { ok: true, entry: entry });
        }

// ---- API: حذف موقع دعوة (للمشرف فقط) ----
        if (method === 'DELETE' && url.startsWith('/api/admin/gallery/')) {
            if (!isAdmin(req)) return send(res, 401, { error: 'يلزم تسجيل الدخول' });
            const id = url.slice('/api/admin/gallery/'.length).replace(/[^A-Za-z0-9_-]/g, '');
            const before = GALLERY.length;
            GALLERY = GALLERY.filter(g => g.id !== id);
            if (GALLERY.length === before) return send(res, 404, { error: 'الموقع غير موجود' });
            saveGallery();
            return send(res, 200, { ok: true, deleted: id });
        }

// ---- API: إشعار تيليجرام (تفاصيل + كل الصور) ----
        if (method === 'POST' && url === '/api/notify') {
            const payload = await readBody(req);
            const text = String(payload.text || '').slice(0, 4000);
            if (!text) return send(res, 400, { error: 'لا توجد بيانات' });
            tgSend(text);
            const photos = Array.isArray(payload.photos) ? payload.photos.slice(0, 60) : [];
            const who = String(payload.who || '').slice(0, 120);
            const when = String(payload.date || '').slice(0, 40);
            let sent = 0;
            for (let i = 0; i < photos.length; i++) {
                const p = photoToBuffer(photos[i]);
                if (!p) continue;
                const cap = '\u{1F5BC} ' + (i + 1) + '/' + photos.length +
                    (who ? ' \u2014 ' + who : '') + (when ? ' \u2014 ' + when : '');
                if (await tgSendPhoto(p.buffer, 'photo-' + (i + 1) + '.' + p.ext, p.mime, cap)) sent++;
            }
            return send(res, 200, { ok: true, sent, total: photos.length });
        }

        // ---- API: رفع صورة ----
        if (method === 'POST' && url === '/api/upload') {
            const body = await readBody(req);
            const dataUrl = String(body.data || '');
            const m = dataUrl.match(/^data:(image\/(jpeg|png|webp|gif));base64,(.*)$/);
            if (!m) return send(res, 400, { error: 'صيغة الصورة غير صحيحة' });
            const ext = m[2] === 'jpeg' ? 'jpg' : m[2];
            const buf = Buffer.from(m[3], 'base64');
            if (buf.length > 6 * 1024 * 1024) return send(res, 400, { error: 'الصورة أكبر من 6MB' });
            const name = 'inv-' + Date.now() + '-' + randomId() + '.' + ext;
            fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
            return send(res, 200, { url: '/uploads/' + name });
        }

        // ---- API: نشر دعوة ----
        if (method === 'POST' && url === '/api/invite') {
            const invite = await readBody(req);
            if (!invite.groom) return send(res, 400, { error: 'بيانات ناقصة' });
            const id = randomId();
            invite.id = id;
            invite.createdAt = new Date().toISOString();
            invite.photos = storePhotos(invite.photos);
            await db.saveInvite(id, invite);
            const host = req.headers && req.headers.host;
            const abs = 'https://' + (host || '[host]');
            invite.url = abs + '/v/' + id;
            tgSend(inviteToTelegram(invite, host));
            // إرسال الصور المرفوعة إلى تيليجرام عبر الخادم
            (async () => {
                const photos = Array.isArray(invite.photos) ? invite.photos : [];
                for (let i = 0; i < photos.length; i++) {
                    const p = photoToBuffer(photos[i]);
                    if (!p) continue;
                    const who = (invite.groom || '') + ' & ' + (invite.bride || '');
                    const cap = '\u{1F5BC} ' + (i + 1) + '/' + photos.length + (who ? ' \u2014 ' + who : '');
                    await tgSendPhoto(p.buffer, 'inv-' + id + '-' + (i + 1) + '.' + p.ext, p.mime, cap);
                }
            })();
            return send(res, 200, { id, url: '/v/' + id, fullUrl: abs + '/v/' + id });
        }

        // ---- API: قائمة الدعوات (للمشرف فقط) ----
        if (method === 'GET' && url === '/api/invites') {
            if (!isAdmin(req)) return send(res, 401, { error: 'يلزم تسجيل الدخول' });
            const list = await db.listInvites();
            return send(res, 200, list);
        }

        // ---- API: حذف دعوة (للمشرف فقط) ----
        if (method === 'DELETE' && url.startsWith('/api/invite/')) {
            if (!isAdmin(req)) return send(res, 401, { error: 'يلزم تسجيل الدخول' });
            const id = url.slice('/api/invite/'.length).replace(/[^a-f0-9]/g, '');
            const ok = await db.deleteInvite(id);
            if (!ok) return send(res, 404, { error: 'الدعوة غير موجودة' });
            return send(res, 200, { ok: true, deleted: id });
        }

        // ---- API: جلب دعوة ----
        if (method === 'GET' && url.startsWith('/api/invite/')) {
            const id = url.slice('/api/invite/'.length).replace(/[^a-f0-9]/g, '');
            const obj = await db.loadInvite(id);
            if (!obj) return send(res, 404, { error: 'الدعوة غير موجودة' });
            return send(res, 200, obj);
        }

        // ---- API: استقبال تأكيد حضور ----
        if (method === 'POST' && url.startsWith('/api/rsvp/')) {
            const id = url.slice('/api/rsvp/'.length).replace(/[^a-f0-9]/g, '');
            const invite = await db.loadInvite(id);
            if (!invite) return send(res, 404, { error: 'الدعوة غير موجودة' });
            const body = await readBody(req);
            if (!body.name) return send(res, 400, { error: 'أدخل اسمك' });
            const entry = { name: String(body.name).slice(0, 80), attending: body.attending === 'yes' ? 'yes' : 'no', at: new Date().toISOString() };
            const { total } = await db.appendRsvp(id, entry);
            tgSend(rsvpToTelegram(invite, entry, total));
            return send(res, 200, { ok: true, total });
        }

        // ---- API: عرض تأكيدات الحضور (للمشرف فقط) ----
        if (method === 'GET' && url.startsWith('/api/rsvps/')) {
            if (!isAdmin(req)) return send(res, 401, { error: 'يلزم تسجيل الدخول' });
            const id = url.slice('/api/rsvps/'.length).replace(/[^a-f0-9]/g, '');
            const list = await db.listRsvps(id);
            return send(res, 200, list);
        }

        // ---- رابط المشاركة ----
        if (url.startsWith('/v/')) {
            const id = url.slice('/v/'.length).replace(/[^a-f0-9]/g, '');
            res.writeHead(302, { Location: '/studio/preview.html?id=' + id });
            return res.end();
        }

        // ---- فحص صحة ----
        if (url === '/api/health') return send(res, 200, { ok: true, app: 'evocards.sy', db: db.mode() });

        // ---- الملفات الثابتة ----
        let filePath = url === '/' ? '/index.html' : url;

        // منع الوصول لملفات الخادم والأسرار وملفات النظام
        let probe;
        try { probe = decodeURIComponent(filePath); } catch (e) { probe = filePath; }
        probe = probe.replace(/\\/g, '/').toLowerCase();
        const denied = [
            /^\/server(\/|$)/,
            /(^|\/)\.(git|env|ssh|npmrc|htaccess)/,
            /(^|\/)node_modules(\/|$)/,
            /\.(local|pem|key|crt|log|bak|old|ini|sql|env|lock|map)$/,
            /(^|\/)(package(-lock)?\.json|server\.js|db\.js|config\.local(\.example)?\.json)$/
        ];
        for (const re of denied) {
            if (re.test(probe)) return send(res, 403, { error: 'غير مسموح' });
        }

        const joined = safeJoin(PROJECT_ROOT, filePath);
        if (!joined) return send(res, 403, { error: 'غير مسموح' });

        // مجلد؟ نعم → نسعى لـ index.html داخله
        let target = joined;
        if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
            target = path.join(target, 'index.html');
        }
        if (!fs.existsSync(target)) return send(res, 404, { error: 'غير موجود' });
        const ext = path.extname(target).toLowerCase();
        // بدون هذه الترويسات يطبّق المتصفح تخزيناً استدلالياً ويعرض نسخاً قديمة من HTML
        // HTML/CSS/JS => إعادة تحقق دائماً | صور/خطوط => تخزين قصير
        const immutableExt = /\.(jpe?g|png|gif|webp|svg|ico|woff2?|ttf|eot|mp4|webm)$/;
        res.setHeader('Cache-Control', immutableExt.test(ext)
            ? 'public, max-age=3600'
            : 'no-cache, must-revalidate');
        res.setHeader('Last-Modified', fs.statSync(target).mtime.toUTCString());
        return send(res, 200, fs.readFileSync(target), MIME[ext] || 'application/octet-stream');
    } catch (err) {
        return send(res, 500, { error: String(err && err.message || err) });
    }
});

// ----- تشغيل الخادم بعد تهيئة التخزين -----
db.ensureSchema().then(() => {
    server.listen(PORT, '0.0.0.0', () => {
        const os = require('os');
        const nets = os.networkInterfaces();
        const addrs = [];
        for (const name of Object.keys(nets)) {
            for (const n of nets[name]) {
                if (n.family === 'IPv4' && !n.internal) addrs.push(n.address);
            }
        }
        console.log('✅ evocards.sy يعمل الآن:');
        console.log('   التخزين: ' + (db.mode() === 'pg' ? 'PostgreSQL' : 'ملفات JSON محلية'));
        console.log('   محلياً:   http://[host]:' + PORT);
        addrs.forEach((a) => console.log('   على الشبكة: http://' + a + ':' + PORT));
        console.log('   (قام ببدء الجذر: ' + PROJECT_ROOT + ')');
    });
}).catch((err) => {
    console.error('💥 تعذر بدء الخادم:', err);
    process.exit(1);
});