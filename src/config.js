// Mirrors the appSettings block of the original Web.config. Each value can be overridden
// with an environment variable of the same name.
const defaults = {
    PORT: 3000,
    RouteProximityMeters: 200,
    DriverRouteProximityMeters: 200,
    GpsMaximumAccuracyMeters: 100,
    GpsJitterRadiusMeters: 8,
    GpsMaximumPlausibleSpeedKph: 130,
    GpsRouteJumpAllowanceMeters: 75,
    DriverSessionIdleSeconds: 120,
    VehicleStaleSeconds: 30,
    ReservationMinutes: 10,
    PendingHailMinutes: 3,
    LoginMaxFailures: 5,
    LoginLockMinutes: 15,
    Pbkdf2Iterations: 120000,
    SessionTimeoutMinutes: 30
};

export function setting(key) {
    const parsed = Number.parseInt(process.env[key], 10);
    return Number.isFinite(parsed) ? parsed : defaults[key];
}

export const DATABASE_PATH = process.env.DATABASE_PATH || new URL('../data/commutesense.db', import.meta.url);
