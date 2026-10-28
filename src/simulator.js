// Demo simulator: signs in as the demo drivers and drives their vehicles along their routes
// through the real HTTP API, so the live map shows moving vehicles without a phone.
// Simulated drivers accept hails after a few seconds and board passengers on arrival.
//
// Runs inside the server when DEMO_SIMULATOR=1, or on its own via scripts/simulate.js.
// Inside the server it sends a per-process key, so a person signing in as a demo driver
// takes the vehicle over; the simulator steps aside and resumes after they sign out.

const TICK_SECONDS = 2;
const ACCEPT_AFTER_SECONDS = 5;
const RETRY_SECONDS = 60;
export const DEMO_DRIVERS = [
    { email: 'driver@commutesense.local', password: 'DriverDemo!2026' },
    { email: 'amadeo.driver@commutesense.local', password: 'AmadeoDriver!2026' }
];
export const SIMULATOR_HEADER = 'x-transync-simulator';

const toRadians = value => value * Math.PI / 180;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function bearing(a, b) {
    const y = Math.sin(toRadians(b.longitude - a.longitude)) * Math.cos(toRadians(b.latitude));
    const x = Math.cos(toRadians(a.latitude)) * Math.sin(toRadians(b.latitude)) - Math.sin(toRadians(a.latitude)) * Math.cos(toRadians(b.latitude)) * Math.cos(toRadians(b.longitude - a.longitude));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

// Position at a distance along the route, interpolated between route points.
function positionAt(points, distance) {
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1];
        const b = points[i];
        if (distance <= b.routeDistanceMeters || i === points.length - 1) {
            const span = b.routeDistanceMeters - a.routeDistanceMeters;
            const t = span > 0 ? Math.min(1, Math.max(0, (distance - a.routeDistanceMeters) / span)) : 0;
            return { latitude: a.latitude + (b.latitude - a.latitude) * t, longitude: a.longitude + (b.longitude - a.longitude) * t, heading: bearing(a, b) };
        }
    }
    return { ...points[0], heading: 0 };
}

class SimulatedDriver {
    constructor({ email, password }, { baseUrl, speedFactor, key, log }) {
        Object.assign(this, { email, password, baseUrl, speedFactor, key, log });
        this.cookie = '';
        this.firstSeen = new Map();
        this.active = false;
        this.retryAt = 0;
        this.label = email;
    }

    async request(path, init = {}) {
        const headers = { ...(init.headers || {}), cookie: this.cookie };
        if (this.key) headers[SIMULATOR_HEADER] = this.key;
        const res = await fetch(this.baseUrl + path, { ...init, redirect: 'manual', headers });
        const setCookie = res.headers.get('set-cookie');
        if (setCookie) this.cookie = setCookie.split(';')[0];
        return res;
    }

    async api(action, body) {
        const res = await this.request(`/api?action=${action}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
        const payload = await res.json();
        if (!payload.success) { const error = new Error(payload.message); error.code = payload.code; throw error; }
        return payload.data;
    }

    async start() {
        this.cookie = '';
        const res = await this.request('/driver-login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ email: this.email, password: this.password }) });
        if (res.headers.get('location') !== '/driver') {
            const html = await res.text();
            this.retryAt = Date.now() + RETRY_SECONDS * 1000;
            if (!this.announcedWait) this.log(`${this.label}: ${html.includes('another device') ? 'a person is signed in as this driver; waiting for them to sign out' : 'sign-in failed'}.`);
            this.announcedWait = true;
            return false;
        }
        this.announcedWait = false;
        const route = await this.api('GetRoute');
        this.points = route.points;
        this.isLoop = route.isLoop;
        this.length = this.points[this.points.length - 1].routeDistanceMeters;
        this.speedKph = Math.min(120, route.averageOperatingSpeedKph * this.speedFactor);
        this.label = `${route.routeCode} (${this.speedKph.toFixed(0)} km/h)`;
        this.distance = this.distance ?? 0;
        await this.api('SetTransmissionStatus', { enabled: true });
        this.active = true;
        this.log(`Driving ${this.label}, ${(this.length / 1000).toFixed(1)} km${this.isLoop ? ' loop' : ''}.`);
        return true;
    }

    async tick() {
        if (!this.active) {
            if (Date.now() >= this.retryAt) await this.start();
            return;
        }
        try {
            await this.drive();
        } catch (error) {
            if (error.code === 'UNAUTHORIZED') {
                // Someone signed in as this driver and took over the vehicle.
                this.active = false;
                this.retryAt = Date.now() + RETRY_SECONDS * 1000;
                this.log(`${this.label}: taken over by a signed-in driver; pausing the simulation for this vehicle.`);
                return;
            }
            throw error;
        }
    }

    async drive() {
        this.distance += this.speedKph / 3.6 * TICK_SECONDS;
        if (this.distance > this.length) {
            if (this.isLoop) {
                this.distance -= this.length;
            } else {
                // End of a one-way route: restart from the first stop. Toggling transmission
                // resets the motion filter so the jump back is not rejected.
                this.distance = 0;
                await this.api('SetTransmissionStatus', { enabled: false });
                await this.api('SetTransmissionStatus', { enabled: true });
            }
        }
        const position = positionAt(this.points, this.distance);
        await this.api('UpdateDriverLocation', { latitude: position.latitude, longitude: position.longitude, accuracy: 5, heading: position.heading, speed: this.speedKph / 3.6 });
        await this.handleHails();
    }

    async handleHails() {
        const { pending, accepted } = await this.api('GetDriverHails');
        const nowMs = Date.now();
        for (const hail of pending) {
            if (!this.firstSeen.has(hail.hailId)) this.firstSeen.set(hail.hailId, nowMs);
            if (nowMs - this.firstSeen.get(hail.hailId) < ACCEPT_AFTER_SECONDS * 1000) continue;
            try {
                await this.api('DecideHail', { hailId: hail.hailId, decision: 'ACCEPT' });
                this.log(`${this.label}: accepted ${hail.passengerName}'s hail near ${hail.nearestStopName || 'the route'}.`);
            } catch (error) {
                this.log(`${this.label}: could not accept hail ${hail.hailId} (${error.message}).`);
            }
        }
        for (const hail of accepted) {
            if (hail.etaToPickupSeconds > 0) continue;
            try {
                await this.api('BoardHail', { hailId: hail.hailId });
                this.log(`${this.label}: picked up ${hail.passengerName}.`);
            } catch (error) {
                this.log(`${this.label}: could not board hail ${hail.hailId} (${error.message}).`);
            }
        }
    }

    async stop() {
        if (this.active) await this.request('/logout').catch(() => {});
    }
}

// Returns { stop } once at least one driver is attempted. Keeps running until stop() is called.
export function startSimulator({ baseUrl, speedFactor = 1, key = null, log = message => console.log(`TranSync SIMULATOR: ${message}`) }) {
    const drivers = DEMO_DRIVERS.map(account => new SimulatedDriver(account, { baseUrl: baseUrl.replace(/\/$/, ''), speedFactor: Math.max(0.1, speedFactor), key, log }));
    let stopping = false;
    (async () => {
        while (!stopping) {
            await Promise.all(drivers.map(driver => driver.tick().catch(error => log(`${driver.label}: ${error.message}`))));
            await sleep(TICK_SECONDS * 1000);
        }
    })();
    return {
        async stop() {
            stopping = true;
            await Promise.all(drivers.map(driver => driver.stop()));
        }
    };
}
