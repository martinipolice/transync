// Ports of DistanceHelper, RouteSnapper, EtaCalculator, EtaStateTracker and GpsMotionFilter.

export const EARTH_RADIUS_METERS = 6371000.0;
export const LOW_SPEED_THRESHOLD_KPH = 10.0;
const CONSISTENT_SLOW_SECONDS = 45;
const MINIMUM_MOVING_SPEED_KPH = 1.0;

export const toRadians = value => value * Math.PI / 180.0;

export function haversineMeters(a, b) {
    const latitude1 = toRadians(a.latitude);
    const latitude2 = toRadians(b.latitude);
    const deltaLatitude = latitude2 - latitude1;
    const deltaLongitude = toRadians(b.longitude - a.longitude);
    const value = Math.sin(deltaLatitude / 2) ** 2 + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(deltaLongitude / 2) ** 2;
    return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

// points: [{ latitude, longitude, cumulativeDistanceMeters }]
export function snapToRoute(latitude, longitude, points) {
    if (!points || points.length < 2) throw new Error('A route requires at least two points.');
    let best = null;
    const latitudeScale = 111320.0;
    const longitudeScale = Math.cos(toRadians(latitude)) * 111320.0;
    for (let index = 0; index < points.length - 1; index++) {
        const start = points[index];
        const end = points[index + 1];
        const dx = (end.longitude - start.longitude) * longitudeScale;
        const dy = (end.latitude - start.latitude) * latitudeScale;
        const px = (longitude - start.longitude) * longitudeScale;
        const py = (latitude - start.latitude) * latitudeScale;
        const denominator = dx * dx + dy * dy;
        let fraction = denominator <= 0 ? 0 : (px * dx + py * dy) / denominator;
        fraction = Math.max(0, Math.min(1, fraction));
        const snappedLatitude = start.latitude + (end.latitude - start.latitude) * fraction;
        const snappedLongitude = start.longitude + (end.longitude - start.longitude) * fraction;
        const distance = haversineMeters({ latitude, longitude }, { latitude: snappedLatitude, longitude: snappedLongitude });
        if (best === null || distance < best.distanceFromRouteMeters) {
            let segmentLength = end.cumulativeDistanceMeters - start.cumulativeDistanceMeters;
            if (segmentLength <= 0) segmentLength = haversineMeters(start, end);
            best = {
                latitude: snappedLatitude,
                longitude: snappedLongitude,
                segmentIndex: index,
                segmentFraction: fraction,
                routeDistanceMeters: start.cumulativeDistanceMeters + segmentLength * fraction,
                distanceFromRouteMeters: distance
            };
        }
    }
    return best;
}

export function etaSeconds(distanceMeters, smoothedSpeedKph, fallbackSpeedKph, isStationary = false, stationarySeconds = 0, lowSpeedSeconds = 0) {
    if (distanceMeters <= 0) return 0;
    const hasSpeed = smoothedSpeedKph !== null && smoothedSpeedKph !== undefined;
    const useMeasuredSpeed = !isStationary && hasSpeed &&
        (smoothedSpeedKph >= LOW_SPEED_THRESHOLD_KPH ||
         (smoothedSpeedKph >= MINIMUM_MOVING_SPEED_KPH && lowSpeedSeconds >= CONSISTENT_SLOW_SECONDS));
    let speed = useMeasuredSpeed ? smoothedSpeedKph : fallbackSpeedKph;
    speed = Math.max(MINIMUM_MOVING_SPEED_KPH, Math.min(100, speed));
    let travelSeconds = Math.ceil(distanceMeters / (speed * 1000.0 / 3600.0));
    if (isStationary) travelSeconds += Math.max(0, stationarySeconds);
    return travelSeconds;
}

export function etaMode(smoothedSpeedKph, isStationary, lowSpeedSeconds) {
    if (isStationary) return 'STATIONARY';
    if (smoothedSpeedKph === null || smoothedSpeedKph === undefined || smoothedSpeedKph < MINIMUM_MOVING_SPEED_KPH) return 'AVERAGE_SPEED';
    if (smoothedSpeedKph < LOW_SPEED_THRESHOLD_KPH) return lowSpeedSeconds >= CONSISTENT_SLOW_SECONDS ? 'CONSISTENT_SLOW' : 'AVERAGE_SPEED';
    return 'LIVE_SPEED';
}

export function friendlyEta(seconds) {
    if (seconds < 45) return 'Less than a minute';
    const minutes = Math.ceil(seconds / 60.0);
    if (minutes === 1) return '1 min';
    if (minutes > 59) {
        const hours = Math.floor(minutes / 60);
        const remainingMinutes = minutes % 60;
        const hourText = hours + (hours === 1 ? ' hr' : ' hrs');
        return remainingMinutes === 0 ? hourText : `${hourText} ${remainingMinutes} min`;
    }
    return `${minutes} min`;
}

// In-memory per-vehicle motion state, like the ConcurrentDictionary in EtaStateTracker.
const motionStates = new Map();

function elapsedSeconds(startedAt, nowMs) {
    return startedAt == null ? 0 : Math.max(0, Math.floor((nowMs - startedAt) / 1000));
}

function snapshot(state, nowMs) {
    return {
        isStationary: state.stationarySince != null,
        stationarySeconds: elapsedSeconds(state.stationarySince, nowMs),
        lowSpeedSeconds: elapsedSeconds(state.lowSpeedSince, nowMs)
    };
}

export const etaState = {
    update(vehicleId, isStationary, isSlowMoving, observedAtMs = Date.now()) {
        let state = motionStates.get(vehicleId);
        if (!state) { state = { stationarySince: null, lowSpeedSince: null }; motionStates.set(vehicleId, state); }
        if (isStationary) {
            if (state.stationarySince == null) state.stationarySince = observedAtMs;
            state.lowSpeedSince = null;
        } else {
            state.stationarySince = null;
            if (isSlowMoving) {
                if (state.lowSpeedSince == null) state.lowSpeedSince = observedAtMs;
            } else {
                state.lowSpeedSince = null;
            }
        }
        return snapshot(state, observedAtMs);
    },
    get(vehicleId) {
        const state = motionStates.get(vehicleId);
        return state ? snapshot(state, Date.now()) : { isStationary: false, stationarySeconds: 0, lowSpeedSeconds: 0 };
    },
    clear(vehicleId) {
        motionStates.delete(vehicleId);
    }
};

const accuracyOrZero = value => (value == null || value < 0 ? 0 : value);

export function evaluateGpsMotion({
    previousRaw, previousRouteDistanceMeters, candidateRaw, candidateRouteDistanceMeters, elapsedSeconds,
    currentAccuracyMeters, previousAccuracyMeters, browserSpeedKph, routeLengthMeters, isLoop,
    jitterRadiusMeters, maximumPlausibleSpeedKph, routeJumpAllowanceMeters
}) {
    const rawDistance = haversineMeters(previousRaw, candidateRaw);
    let routeDelta = candidateRouteDistanceMeters - previousRouteDistanceMeters;
    if (routeDelta < 0 && isLoop && routeLengthMeters > 0) routeDelta += routeLengthMeters;

    const decision = { acceptPosition: true, filterReason: 'ACCEPTED', rawDistanceMeters: rawDistance, routeDeltaMeters: routeDelta, calculatedSpeedKph: null };
    const reject = reason => Object.assign(decision, { acceptPosition: false, filterReason: reason });

    if (elapsedSeconds < 1) return reject('TOO_SOON');

    const uncertainty = Math.max(accuracyOrZero(currentAccuracyMeters), accuracyOrZero(previousAccuracyMeters));
    const deadband = Math.max(jitterRadiusMeters, Math.min(30, uncertainty));
    const lowReportedSpeed = browserSpeedKph == null || browserSpeedKph < 3;
    if (rawDistance <= deadband && lowReportedSpeed) {
        reject('GPS_JITTER');
        decision.routeDeltaMeters = 0;
        decision.calculatedSpeedKph = 0;
        return decision;
    }

    const effectiveRawDistance = Math.max(0, rawDistance - uncertainty);
    const rawSpeedKph = effectiveRawDistance / elapsedSeconds * 3.6;
    if (rawSpeedKph > maximumPlausibleSpeedKph) return reject('IMPLAUSIBLE_RAW_JUMP');

    if (!isLoop && routeDelta < -deadband) return reject('BACKWARD_ROUTE_JUMP');

    const maximumConsistentRouteDelta = rawDistance + routeJumpAllowanceMeters + uncertainty;
    if (routeDelta > maximumConsistentRouteDelta) return reject('ROUTE_SNAP_JUMP');

    if (routeDelta >= 0) {
        const routeSpeedKph = routeDelta / elapsedSeconds * 3.6;
        if (routeSpeedKph > maximumPlausibleSpeedKph) return reject('IMPLAUSIBLE_ROUTE_SPEED');
        decision.calculatedSpeedKph = routeSpeedKph;
    } else {
        // Small reverse deltas inside the accuracy deadband are treated as
        // zero movement; never fall back to a noisy device-derived speed.
        decision.calculatedSpeedKph = 0;
    }
    return decision;
}
