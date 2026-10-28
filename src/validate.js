export class ApiError extends Error {
    constructor(code, message, statusCode) {
        super(message);
        this.code = code;
        this.statusCode = statusCode;
    }
}

const present = (body, key) => Object.prototype.hasOwnProperty.call(body, key) && body[key] !== null && body[key] !== undefined;
const text = value => String(value).trim();

export function requiredString(body, key, maximumLength) {
    if (!present(body, key)) throw new ApiError('INVALID_REQUEST', `${key} is required.`, 400);
    const value = text(body[key]);
    if (value.length === 0 || value.length > maximumLength) throw new ApiError('INVALID_REQUEST', `${key} is invalid.`, 400);
    return value;
}

export function optionalString(body, key, maximumLength) {
    if (!present(body, key)) return null;
    const value = text(body[key]);
    if (value.length > maximumLength) throw new ApiError('INVALID_REQUEST', `${key} is too long.`, 400);
    return value;
}

function parseInteger(body, key) {
    if (!present(body, key)) return null;
    const raw = text(body[key]);
    return /^[+-]?\d+$/.test(raw) ? Number.parseInt(raw, 10) : null;
}

export function requiredInteger(body, key, minimum = 1) {
    const value = parseInteger(body, key);
    if (value === null || value < minimum || value > 2147483647) throw new ApiError('INVALID_REQUEST', `${key} is invalid.`, 400);
    return value;
}

function parseBoolean(value) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    const raw = text(value).toLowerCase();
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    throw new ApiError('INVALID_REQUEST', 'A true/false value is invalid.', 400);
}

export function requiredBoolean(body, key) {
    if (!Object.prototype.hasOwnProperty.call(body, key)) throw new ApiError('INVALID_REQUEST', `${key} is required.`, 400);
    return parseBoolean(body[key]);
}

export const optionalBoolean = (body, key) => present(body, key) && parseBoolean(body[key]);

export function optionalDouble(body, key) {
    if (!present(body, key) || text(body[key]) === '') return null;
    const value = Number(text(body[key]));
    return Number.isNaN(value) ? null : value;
}

export function requiredCoordinate(body, key, minimum, maximum) {
    const value = optionalDouble(body, key);
    if (value === null || !Number.isFinite(value) || value < minimum || value > maximum) throw new ApiError('INVALID_COORDINATES', 'The supplied coordinates are invalid.', 400);
    return value;
}

// Close to what System.Net.Mail.MailAddress accepts for a bare address.
export const isValidEmail = email => /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/.test(email);
