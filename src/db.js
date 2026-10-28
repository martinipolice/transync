import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATABASE_PATH } from './config.js';

const databaseFile = DATABASE_PATH instanceof URL ? fileURLToPath(DATABASE_PATH) : DATABASE_PATH;
const isNew = !existsSync(databaseFile);
mkdirSync(dirname(databaseFile), { recursive: true });

export const db = new DatabaseSync(databaseFile);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

if (isNew) {
    const read = name => readFileSync(new URL(`../db/${name}`, import.meta.url), 'utf8');
    db.exec('BEGIN');
    db.exec(read('schema.sql'));
    db.exec(read('seed.sql'));
    db.exec('COMMIT');
    console.log(`TranSync: created database at ${databaseFile} with demo data.`);
}

const statements = new Map();
function prepare(sql) {
    let statement = statements.get(sql);
    if (!statement) {
        statement = db.prepare(sql);
        statements.set(sql, statement);
    }
    return statement;
}

export const get = (sql, params = {}) => prepare(sql).get(params);
export const all = (sql, params = {}) => prepare(sql).all(params);
export const run = (sql, params = {}) => prepare(sql).run(params);

// node:sqlite is synchronous and the server is single-threaded, so a transaction body with
// no awaits runs without interleaving. That gives the same guarantees the MySQL version got
// from SELECT ... FOR UPDATE row locks.
export function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
        const result = work();
        db.exec('COMMIT');
        return result;
    } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
    }
}

export const now = () => new Date().toISOString();
export const secondsFromNow = seconds => new Date(Date.now() + seconds * 1000).toISOString();

export function isUniqueViolation(error) {
    return /UNIQUE constraint failed/i.test(String(error && error.message));
}
