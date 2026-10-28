import { randomBytes } from 'node:crypto';
import { get, run, transaction, now, secondsFromNow } from './db.js';
import { verifyPassword } from './passwords.js';
import { setting } from './config.js';

// Port of AuthenticationHelper.vb. Every function takes the request's session.
export const DRIVER_SESSION_IN_USE = 'DRIVER_SESSION_IN_USE';

const driverIdleSeconds = () => Math.max(30, setting('DriverSessionIdleSeconds'));
const newToken = () => randomBytes(16).toString('hex');

export const isAuthenticated = session => session.get('userId') != null;
export const userId = session => Number(session.get('userId')) || 0;
export const vehicleId = session => Number(session.get('vehicleId')) || 0;
export const role = session => session.get('role') || '';

export function requireRole(session, roleName, renewDriverActivity = true) {
    if (!isAuthenticated(session) || role(session).toUpperCase() !== roleName.toUpperCase()) return false;
    if (roleName.toUpperCase() === 'DRIVER') return validateDriverSession(session, renewDriverActivity);
    // An admin can deactivate an account; its open sessions end on their next request.
    if (!get('SELECT 1 ok FROM users WHERE id=$id AND is_active=1', { id: userId(session) })) {
        session.abandon();
        return false;
    }
    return true;
}

export function signIn(session, user) {
    session.regenerate();
    session.clear();
    session.set('userId', user.userId);
    session.set('fullName', user.fullName);
    session.set('role', user.role);
    if (user.vehicleId > 0) session.set('vehicleId', user.vehicleId);
    if (user.role === 'DRIVER') {
        session.set('driverSessionToken', user.driverSessionToken);
        session.set('driverLastActivity', Date.now());
        session.timeoutMinutes = Math.max(1, Math.ceil(driverIdleSeconds() / 60));
        session.touch();
    }
}

export function signOut(session) {
    const id = userId(session);
    const token = session.get('driverSessionToken');
    try {
        if (id > 0 && token) releaseDriverSession(id, token);
    } catch (error) {
        console.error('TranSync DRIVER_SESSION_RELEASE:', error.message);
    } finally {
        session.abandon();
    }
}

// Failed sign-ins per email address, kept in memory. After LoginMaxFailures failures within
// LoginLockMinutes, that address is locked for LoginLockMinutes.
export const LOGIN_LOCKED = 'LOGIN_LOCKED';
const loginFailures = new Map();

function lockedMinutesLeft(key) {
    const entry = loginFailures.get(key);
    if (!entry || !entry.lockedUntil) return 0;
    const left = entry.lockedUntil - Date.now();
    if (left <= 0) { loginFailures.delete(key); return 0; }
    return Math.ceil(left / 60000);
}

function recordLoginFailure(key) {
    const windowMs = setting('LoginLockMinutes') * 60000;
    let entry = loginFailures.get(key);
    if (!entry || Date.now() - entry.firstAt > windowMs) entry = { count: 0, firstAt: Date.now(), lockedUntil: 0 };
    entry.count++;
    if (entry.count >= setting('LoginMaxFailures')) entry.lockedUntil = Date.now() + windowMs;
    loginFailures.set(key, entry);
}

// Driver leases held by the built-in demo simulator start with this prefix. A person signing
// in as that driver may take the lease over; the simulator may never take over a person's.
const SIMULATOR_TOKEN_PREFIX = 'sim';

// Returns { ok: true } or { ok: false, failureCode, minutes }.
// options.simulator: the request came from the in-process demo simulator.
export function authenticate(session, email, password, requiredRole, options = {}) {
    const key = String(email || '').trim().toLowerCase();
    const minutes = lockedMinutesLeft(key);
    if (minutes > 0) return { ok: false, failureCode: LOGIN_LOCKED, minutes };
    const user = get(
        'SELECT u.id,u.full_name,u.password_hash,u.password_salt,u.role,u.is_authorized,u.is_active,COALESCE(v.id,0) vehicle_id ' +
        'FROM users u LEFT JOIN vehicles v ON v.driver_user_id=u.id WHERE u.email=$email LIMIT 1',
        { email: key });
    let isAllowed = !!user && user.is_active === 1 && user.role.toUpperCase() === requiredRole.toUpperCase();
    if (isAllowed && requiredRole === 'DRIVER') isAllowed = user.is_authorized === 1 && user.vehicle_id > 0;
    if (!isAllowed || !verifyPassword(String(password || ''), user.password_hash, user.password_salt)) {
        recordLoginFailure(key);
        return { ok: false };
    }
    loginFailures.delete(key);

    let driverSessionToken = null;
    if (requiredRole === 'DRIVER') {
        driverSessionToken = options.simulator ? SIMULATOR_TOKEN_PREFIX + newToken().slice(SIMULATOR_TOKEN_PREFIX.length) : newToken();
        const takeOverSimulator = options.simulator ? '' : ` OR driver_session_token LIKE '${SIMULATOR_TOKEN_PREFIX}%'`;
        const claimed = transaction(() => {
            const result = run(
                "UPDATE users SET driver_session_token=$token,driver_session_last_seen_at=$now " +
                "WHERE id=$userId AND role='DRIVER' AND is_active=1 AND is_authorized=1 " +
                `AND (driver_session_token IS NULL OR driver_session_last_seen_at IS NULL OR driver_session_last_seen_at<=$cutoff${takeOverSimulator})`,
                { token: driverSessionToken, now: now(), userId: user.id, cutoff: secondsFromNow(-driverIdleSeconds()) });
            if (result.changes !== 1) return false;
            pauseDriverVehicles(user.id);
            return true;
        });
        if (!claimed) return { ok: false, failureCode: DRIVER_SESSION_IN_USE };
    }
    signIn(session, { userId: user.id, fullName: user.full_name, role: user.role, vehicleId: user.vehicle_id, driverSessionToken });
    return { ok: true };
}

function validateDriverSession(session, renewActivity) {
    const token = session.get('driverSessionToken');
    if (!token) { session.abandon(); return false; }
    const lastActivity = session.get('driverLastActivity');
    if (!lastActivity || (Date.now() - lastActivity) / 1000 >= driverIdleSeconds()) {
        signOut(session);
        return false;
    }
    try {
        const params = { userId: userId(session), token, cutoff: secondsFromNow(-driverIdleSeconds()) };
        const where = "WHERE id=$userId AND role='DRIVER' AND driver_session_token=$token AND driver_session_last_seen_at IS NOT NULL AND driver_session_last_seen_at>$cutoff";
        const valid = renewActivity
            ? run(`UPDATE users SET driver_session_last_seen_at=$now ${where}`, { ...params, now: now() }).changes === 1
            : get(`SELECT COUNT(*) count FROM users ${where}`, params).count === 1;
        if (!valid) { signOut(session); return false; }
        if (renewActivity) session.set('driverLastActivity', Date.now());
        return true;
    } catch (error) {
        console.error('TranSync DRIVER_SESSION_VALIDATE:', error.message);
        session.abandon();
        return false;
    }
}

function releaseDriverSession(id, token) {
    transaction(() => {
        const result = run('UPDATE users SET driver_session_token=NULL,driver_session_last_seen_at=NULL WHERE id=$id AND driver_session_token=$token', { id, token });
        if (result.changes === 1) pauseDriverVehicles(id);
    });
}

function pauseDriverVehicles(id) {
    run("UPDATE vehicles SET is_transmitting=0,status='PAUSED',updated_at=$now WHERE driver_user_id=$id", { id, now: now() });
}
