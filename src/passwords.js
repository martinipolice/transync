import { pbkdf2Sync, randomBytes, timingSafeEqual } from 'node:crypto';
import { setting } from './config.js';

// Same format as PasswordHelper.vb (PBKDF2-HMAC-SHA256, 32-byte salt and hash, base64),
// so the seeded demo accounts and any migrated users keep working.
const SALT_LENGTH = 32;
const HASH_LENGTH = 32;

const derive = (password, salt) => pbkdf2Sync(password, salt, setting('Pbkdf2Iterations'), HASH_LENGTH, 'sha256');

export function createHash(password) {
    if (!password || !password.trim()) throw new Error('Password is required.');
    const salt = randomBytes(SALT_LENGTH);
    return { hash: derive(password, salt).toString('base64'), salt: salt.toString('base64') };
}

export function verifyPassword(password, hashBase64, saltBase64) {
    if (!password || !hashBase64 || !saltBase64) return false;
    const expected = Buffer.from(hashBase64, 'base64');
    const actual = derive(password, Buffer.from(saltBase64, 'base64'));
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}
