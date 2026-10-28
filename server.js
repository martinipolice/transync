import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setting } from './src/config.js';
import { get } from './src/db.js';
import { loadSession, saveSession } from './src/session.js';
import * as auth from './src/auth.js';
import * as views from './src/views.js';
import { handleApi } from './src/api.js';
import { insertUser } from './src/admin.js';
import { ApiError, isValidEmail } from './src/validate.js';
import { startSimulator, SIMULATOR_HEADER } from './src/simulator.js';

const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
// DEMO_SIMULATOR=1 runs the demo vehicles inside this server. The random key marks the
// simulator's own sign-ins so a person can take its vehicles over.
const DEMO_SIMULATOR = /^(1|true|yes)$/i.test(process.env.DEMO_SIMULATOR || '');
const SIMULATOR_KEY = DEMO_SIMULATOR ? randomBytes(24).toString('hex') : null;
const MAX_BODY_BYTES = 8 * 1024 * 1024; // matches maxRequestLength="8192" in Web.config
const MIME_TYPES = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.html': 'text/html; charset=utf-8' };

// Old Web Forms URLs keep working.
const LEGACY_PATHS = {
    '/default.aspx': '/', '/passengerlogin.aspx': '/login', '/passengerregister.aspx': '/register', '/passengerhails.aspx': '/my-hails',
    '/driverlogin.aspx': '/driver-login', '/driverdashboard.aspx': '/driver', '/adminlogin.aspx': '/admin-login',
    '/admindashboard.aspx': '/admin', '/logout.aspx': '/logout'
};

class HttpError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) { reject(new HttpError(413, 'Request too large.')); req.destroy(); return; }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

const parseForm = raw => Object.fromEntries(new URLSearchParams(raw));

function send(res, status, body, type = 'text/html; charset=utf-8') {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
}

function redirect(res, location) {
    res.writeHead(302, { Location: location });
    res.end();
}

async function serveStatic(res, pathname) {
    const filePath = normalize(join(PUBLIC_DIR, decodeURIComponent(pathname)));
    if (!filePath.startsWith(PUBLIC_DIR.endsWith(sep) ? PUBLIC_DIR : PUBLIC_DIR + sep)) return false;
    try {
        if (!(await stat(filePath)).isFile()) return false;
    } catch {
        return false;
    }
    res.writeHead(200, { 'Content-Type': MIME_TYPES[extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'public, max-age=300' });
    res.end(await readFile(filePath));
    return true;
}

// Sign-in pages share one shape: GET shows the form (or skips it if already signed in),
// POST authenticates and redirects or re-renders with an error.
function loginPage({ role, view, destination, failureMessage, logEvent }) {
    return async ({ req, res, session }) => {
        if (req.method === 'GET') {
            if (auth.requireRole(session, role)) return redirect(res, destination);
            return send(res, 200, view(session));
        }
        const form = parseForm(await readBody(req));
        try {
            const fromSimulator = SIMULATOR_KEY !== null && req.headers[SIMULATOR_HEADER] === SIMULATOR_KEY;
            const result = auth.authenticate(session, form.email, form.password, role, { simulator: fromSimulator });
            if (result.ok) return redirect(res, destination);
            console.log(`TranSync LOGIN_FAILURE: ${logEvent} login rejected.`);
            const error = result.failureCode === auth.LOGIN_LOCKED
                ? `Too many failed sign-in attempts. Try again in ${result.minutes} minute${result.minutes === 1 ? '' : 's'}.`
                : failureMessage(result.failureCode);
            return send(res, 200, view(session, { email: form.email, error }));
        } catch (error) {
            console.error(`TranSync ${logEvent}_LOGIN:`, error);
            return send(res, 200, view(session, { email: form.email, error: 'Sign in is temporarily unavailable. Please try again.' }));
        }
    };
}

async function register({ req, res, session }) {
    if (req.method === 'GET') return send(res, 200, views.passengerRegister(session));
    const form = parseForm(await readBody(req));
    const fullName = String(form.fullName || '').trim();
    const email = String(form.email || '').trim().toLowerCase();
    const password = String(form.password || '');
    const fail = error => send(res, 200, views.passengerRegister(session, { fullName, email, error }));
    if (fullName.length < 2 || fullName.length > 100) return fail('Enter a valid full name.');
    if (email.length > 254 || !isValidEmail(email)) return fail('Enter a valid email address.');
    if (password.length < 10) return fail('Use a password with at least 10 characters.');
    if (password !== String(form.confirmPassword || '')) return fail('The passwords do not match.');
    try {
        const userId = insertUser({ fullName, email, password, role: 'PASSENGER' });
        auth.signIn(session, { userId, fullName, role: 'PASSENGER', vehicleId: 0 });
        return redirect(res, '/');
    } catch (error) {
        if (error instanceof ApiError && error.code === 'EMAIL_EXISTS') return fail('An account already exists for that email address.');
        console.error('TranSync PASSENGER_REGISTER:', error);
        return fail('We could not create the account. Please try again.');
    }
}

function driverDashboard({ res, session }) {
    if (!auth.requireRole(session, 'DRIVER')) return redirect(res, '/driver-login');
    const row = get(
        'SELECT o.operator_name,v.vehicle_name,v.plate_number,r.route_name,r.route_code,r.route_description ' +
        'FROM vehicles v JOIN routes r ON r.id=v.route_id JOIN operators o ON o.id=r.operator_id WHERE v.id=$vehicleId AND v.driver_user_id=$driverId',
        { vehicleId: auth.vehicleId(session), driverId: auth.userId(session) });
    if (!row) { auth.signOut(session); return redirect(res, '/driver-login'); }
    return send(res, 200, views.driverDashboard(session, {
        operatorName: row.operator_name, vehicleName: row.vehicle_name, plateNumber: row.plate_number,
        routeName: row.route_name, routeCode: row.route_code, routeDescription: row.route_description
    }));
}

const pages = {
    '/': ({ res, session }) => send(res, 200, views.publicMap(session)),
    '/login': loginPage({
        role: 'PASSENGER', view: views.passengerLogin, destination: '/', logEvent: 'PASSENGER',
        failureMessage: () => 'The email or password is incorrect.'
    }),
    '/register': register,
    '/driver-login': loginPage({
        role: 'DRIVER', view: views.driverLogin, destination: '/driver', logEvent: 'DRIVER',
        failureMessage: code => code === auth.DRIVER_SESSION_IN_USE
            ? 'This driver is already signed in on another device. Sign out there or wait two minutes without activity before trying again.'
            : 'The credentials are invalid or this driver is not authorized.'
    }),
    '/admin-login': loginPage({
        role: 'ADMIN', view: views.adminLogin, destination: '/admin', logEvent: 'ADMIN',
        failureMessage: () => 'The credentials are invalid or this administrator is inactive.'
    }),
    '/my-hails': ({ res, session }) => auth.requireRole(session, 'PASSENGER') ? send(res, 200, views.passengerHails(session)) : redirect(res, '/login'),
    '/driver': driverDashboard,
    '/admin': ({ res, session }) => auth.requireRole(session, 'ADMIN') ? send(res, 200, views.adminDashboard(session)) : redirect(res, '/admin-login'),
    '/logout': ({ res, session }) => { auth.signOut(session); redirect(res, '/'); }
};

async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(self)');
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;

    const legacy = LEGACY_PATHS[pathname.toLowerCase()];
    if (legacy) return redirect(res, legacy + url.search);

    if (pathname === '/api' || pathname.toLowerCase() === '/api.ashx') {
        const session = loadSession(req);
        let body = {};
        if (req.method === 'POST') {
            const raw = await readBody(req);
            try { body = raw.trim() ? JSON.parse(raw) : {}; } catch { body = null; }
            if (!body || typeof body !== 'object' || Array.isArray(body)) {
                return send(res, 400, JSON.stringify({ success: false, code: 'INVALID_REQUEST', message: 'The request body must be a JSON object.' }), 'application/json; charset=utf-8');
            }
        }
        const result = handleApi({ method: req.method, query: url.searchParams, body, session });
        saveSession(req, res, session);
        return send(res, result.status, JSON.stringify(result.body), 'application/json; charset=utf-8');
    }

    const page = pages[pathname];
    if (page) {
        if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, 'Method not allowed', 'text/plain');
        const session = loadSession(req);
        // Every page ends with send() or redirect(), which call writeHead; set the cookie there.
        const writeHead = res.writeHead;
        res.writeHead = (...args) => { saveSession(req, res, session); return writeHead.apply(res, args); };
        return page({ req, res, session });
    }

    if (req.method === 'GET' && await serveStatic(res, pathname)) return;
    send(res, 404, 'Not found', 'text/plain; charset=utf-8');
}

const server = createServer((req, res) => {
    handle(req, res).catch(error => {
        if (res.headersSent) { res.destroy(); return; }
        const status = error instanceof HttpError ? error.status : 500;
        if (status === 500) console.error('TranSync UNHANDLED:', error);
        send(res, status, status === 500 ? 'The operation could not be completed.' : error.message, 'text/plain; charset=utf-8');
    });
});

const port = setting('PORT');
server.listen(port, () => {
    console.log(`TranSync running at http://localhost:${port}/`);
    if (DEMO_SIMULATOR) {
        startSimulator({ baseUrl: `http://127.0.0.1:${port}`, speedFactor: Number(process.env.SIM_SPEED) || 1, key: SIMULATOR_KEY });
        console.log('TranSync: demo simulator started. Signing in as a demo driver takes that vehicle over.');
    }
});
