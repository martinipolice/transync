import { randomBytes } from 'node:crypto';
import { setting } from './config.js';

// In-memory sessions, the equivalent of ASP.NET InProc session state. Restarting the
// server signs everyone out, exactly as recycling the IIS app pool did.
const COOKIE_NAME = 'transync.sid';
const sessions = new Map();

function readCookie(header, name) {
    for (const part of (header || '').split(';')) {
        const index = part.indexOf('=');
        if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
    }
    return null;
}

class Session {
    constructor(id) {
        this.id = id;
        this.data = {};
        this.timeoutMinutes = setting('SessionTimeoutMinutes');
        this.touch();
    }
    touch() { this.expiresAt = Date.now() + this.timeoutMinutes * 60000; }
    get(key) { return this.data[key] ?? null; }
    set(key, value) { this.data[key] = value; }
    clear() { this.data = {}; this.timeoutMinutes = setting('SessionTimeoutMinutes'); }
    abandon() { sessions.delete(this.id); this.data = {}; this.abandoned = true; this.abandonedId = this.isNew ? null : this.id; }
    // New id on sign-in so a pre-login cookie can't be fixed onto a signed-in session.
    regenerate() {
        sessions.delete(this.id);
        this.id = randomBytes(24).toString('base64url');
        this.abandoned = false;
        sessions.set(this.id, this);
        this.changed = true;
    }
}

export function loadSession(req) {
    const id = readCookie(req.headers.cookie, COOKIE_NAME);
    let session = id ? sessions.get(id) : null;
    if (session && session.expiresAt < Date.now()) { sessions.delete(id); session = null; }
    if (!session) {
        session = new Session(randomBytes(24).toString('base64url'));
        session.isNew = true;
    }
    session.touch();
    return session;
}

export function saveSession(req, res, session) {
    // Only an explicit sign-out clears the cookie. An unrecognised cookie is left alone: it may
    // belong to another server on the same host (cookies ignore the port), and it is harmless here.
    if (session.abandoned) {
        if (readCookie(req.headers.cookie, COOKIE_NAME) === session.abandonedId) res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
        return;
    }
    if (Object.keys(session.data).length === 0 && session.isNew) return;
    sessions.set(session.id, session);
    if (session.isNew || session.changed) {
        const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
        res.setHeader('Set-Cookie', `${COOKIE_NAME}=${session.id}; Path=/; HttpOnly; SameSite=Lax${secure}`);
    }
}

setInterval(() => {
    const nowMs = Date.now();
    for (const [id, session] of sessions) if (session.expiresAt < nowMs) sessions.delete(id);
}, 60000).unref();
