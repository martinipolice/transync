import { get, all, run, transaction, now, secondsFromNow } from './db.js';
import { setting } from './config.js';
import * as auth from './auth.js';
import * as admin from './admin.js';
import { snapToRoute, etaSeconds, etaMode, friendlyEta, etaState, evaluateGpsMotion, LOW_SPEED_THRESHOLD_KPH } from './geo.js';
import {
    ApiError, requiredString, optionalString, requiredInteger, requiredBoolean, optionalBoolean,
    optionalDouble, requiredCoordinate
} from './validate.js';

// Port of ApiHandler.vb. Same actions, same JSON shapes, same error codes.

const bool = value => value === 1 || value === true;
const bit = value => (value ? 1 : 0);
const round1 = value => Math.round(value * 10) / 10;

const actions = {
    GETSESSION: { handler: getSessionData },
    GETROUTES: { handler: getRoutes },
    GETROUTE: { handler: getRoute },
    GETACTIVEVEHICLES: { handler: getActiveVehicles },
    GETPASSENGERHAILS: { role: 'PASSENGER', handler: getPassengerHails },
    CREATEHAIL: { post: true, role: 'PASSENGER', handler: createHail },
    CANCELHAIL: { post: true, role: 'PASSENGER', handler: cancelHail },
    GETDRIVERSTATE: { role: 'DRIVER', renew: false, handler: getDriverState },
    GETDRIVERHAILS: { role: 'DRIVER', renew: false, handler: getDriverHails },
    SETTRANSMISSIONSTATUS: { post: true, role: 'DRIVER', handler: setTransmissionStatus },
    UPDATEDRIVERLOCATION: { post: true, role: 'DRIVER', handler: updateDriverLocation },
    UPDATEPASSENGERCOUNT: { post: true, role: 'DRIVER', handler: updatePassengerCount },
    DECIDEHAIL: { post: true, role: 'DRIVER', handler: decideHail },
    BOARDHAIL: { post: true, role: 'DRIVER', handler: boardHail },
    GETADMINDATA: { role: 'ADMIN', handler: () => admin.getDashboard() },
    ADMINADDROUTE: { post: true, role: 'ADMIN', handler: ctx => admin.addRoute(ctx.body, auth.userId(ctx.session)) },
    ADMINADDSTOP: { post: true, role: 'ADMIN', handler: ctx => admin.addStop(ctx.body) },
    ADMINADDUSER: { post: true, role: 'ADMIN', handler: ctx => admin.addUser(ctx.body) },
    ADMINADDVEHICLE: { post: true, role: 'ADMIN', handler: ctx => admin.addVehicle(ctx.body) },
    ADMINSETUSERACTIVE: { post: true, role: 'ADMIN', handler: ctx => admin.setUserActive(ctx.body, auth.userId(ctx.session)) },
    ADMINSETROUTEACTIVE: { post: true, role: 'ADMIN', handler: ctx => admin.setRouteActive(ctx.body) }
};

// ctx: { method, query: URLSearchParams, body: object, session }
export function handleApi(ctx) {
    try {
        const action = actions[String(ctx.query.get('action') || '').trim().toUpperCase()];
        if (!action) throw new ApiError('NOT_FOUND', 'The requested operation does not exist.', 404);
        if (action.post && ctx.method !== 'POST') throw new ApiError('METHOD_NOT_ALLOWED', 'Use POST for this operation.', 405);
        if (action.role && !auth.requireRole(ctx.session, action.role, action.renew !== false)) throw new ApiError('UNAUTHORIZED', 'Please sign in with the required account.', 401);
        const data = action.handler(ctx);
        return { status: 200, body: { success: true, message: 'Operation completed.', data } };
    } catch (error) {
        if (error instanceof ApiError) return { status: error.statusCode, body: { success: false, code: error.code, message: error.message } };
        console.error('TranSync API_UNHANDLED:', error);
        if (error && error.code === 'ERR_SQLITE_ERROR') return { status: 503, body: { success: false, code: 'DATABASE_UNAVAILABLE', message: 'Live data is temporarily unavailable. Please retry.' } };
        return { status: 500, body: { success: false, code: 'SERVER_ERROR', message: 'The operation could not be completed.' } };
    }
}

function getSessionData({ session }) {
    // Checked first: it ends the session if the account was deactivated.
    const canHail = auth.requireRole(session, 'PASSENGER');
    const signedIn = auth.isAuthenticated(session);
    return {
        isAuthenticated: signedIn,
        role: auth.role(session),
        canHail,
        fullName: signedIn ? session.get('fullName') : null
    };
}

function getRoutes() {
    const rows = all(
        'SELECT r.id,r.route_name,r.route_code,r.direction_name,o.operator_name,' +
        '(SELECT COUNT(*) FROM route_points rp WHERE rp.route_id=r.id) point_count,' +
        '(SELECT COUNT(*) FROM stops s WHERE s.route_id=r.id AND s.is_active=1) stop_count ' +
        'FROM routes r JOIN operators o ON o.id=r.operator_id ' +
        'WHERE r.is_active=1 AND o.is_active=1 ORDER BY r.route_code,r.direction_name');
    return {
        routes: rows.map(row => ({
            routeId: row.id, routeName: row.route_name, routeCode: row.route_code, directionName: row.direction_name,
            operatorName: row.operator_name, pointCount: row.point_count, stopCount: row.stop_count
        }))
    };
}

function getRoute({ query, session }) {
    let routeId = 1;
    const requested = Number.parseInt(query.get('routeId'), 10);
    if (requested > 0) routeId = requested;
    if (auth.requireRole(session, 'DRIVER') && !query.get('routeId')) {
        const row = get('SELECT route_id FROM vehicles WHERE id=$vehicleId AND driver_user_id=$driverId', { vehicleId: auth.vehicleId(session), driverId: auth.userId(session) });
        if (!row) throw new ApiError('VEHICLE_NOT_FOUND', 'The assigned vehicle was not found.', 404);
        routeId = row.route_id;
    }
    const row = get(
        'SELECT r.id,r.route_name,r.route_code,r.route_description,r.direction_name,r.average_operating_speed_kph,r.is_loop,o.operator_name,o.operator_description ' +
        'FROM routes r JOIN operators o ON o.id=r.operator_id WHERE r.id=$routeId AND r.is_active=1 AND o.is_active=1', { routeId });
    if (!row) throw new ApiError('ROUTE_NOT_FOUND', 'The route is not available.', 404);
    return {
        routeId: row.id, routeName: row.route_name, routeCode: row.route_code, routeDescription: row.route_description,
        directionName: row.direction_name, averageOperatingSpeedKph: row.average_operating_speed_kph, isLoop: bool(row.is_loop),
        operatorName: row.operator_name, operatorDescription: row.operator_description,
        points: all('SELECT sequence_number,latitude,longitude,cumulative_distance_meters FROM route_points WHERE route_id=$routeId ORDER BY sequence_number', { routeId })
            .map(p => ({ sequenceNumber: p.sequence_number, latitude: p.latitude, longitude: p.longitude, routeDistanceMeters: p.cumulative_distance_meters })),
        stops: all('SELECT id,stop_name,sequence_number,latitude,longitude,route_distance_meters FROM stops WHERE route_id=$routeId AND is_active=1 ORDER BY sequence_number', { routeId })
            .map(s => ({ stopId: s.id, stopName: s.stop_name, sequenceNumber: s.sequence_number, latitude: s.latitude, longitude: s.longitude, routeDistanceMeters: s.route_distance_meters }))
    };
}

const VEHICLE_COLUMNS =
    'v.id,v.route_id,v.vehicle_name,v.plate_number,v.seating_capacity,v.standing_capacity,v.seated_passenger_count,v.standing_passenger_count,' +
    'v.raw_latitude,v.raw_longitude,v.snapped_latitude,v.snapped_longitude,v.route_distance_meters,v.heading,v.reported_speed_kph,v.smoothed_speed_kph,v.last_seen_at,v.is_transmitting,v.status,' +
    'r.route_name,r.route_code,r.route_description,r.direction_name,r.average_operating_speed_kph,r.is_loop,o.operator_name ' +
    'FROM vehicles v JOIN routes r ON r.id=v.route_id JOIN operators o ON o.id=r.operator_id';

function getActiveVehicles() {
    const rows = all(`SELECT ${VEHICLE_COLUMNS} WHERE v.is_transmitting=1 AND v.status='ACTIVE' AND v.last_seen_at>=$cutoff AND v.snapped_latitude IS NOT NULL AND r.is_active=1 AND o.is_active=1`,
        { cutoff: secondsFromNow(-setting('VehicleStaleSeconds')) });
    const vehicles = rows.map(row => {
        const vehicle = vehicleBase(row);
        addCapacityAndNextStop(vehicle);
        vehicle.isStale = false;
        vehicle.isHailAllowed = vehicle.occupancyState !== 'FULL';
        vehicle.hailUnavailableReason = vehicle.isHailAllowed ? null : 'This vehicle is full.';
        return vehicle;
    });
    return { vehicles, serverTime: now() };
}

function getDriverState({ session }) {
    const row = get(`SELECT ${VEHICLE_COLUMNS} WHERE v.id=$vehicleId AND v.driver_user_id=$driverId`, { vehicleId: auth.vehicleId(session), driverId: auth.userId(session) });
    if (!row) throw new ApiError('VEHICLE_NOT_FOUND', 'The assigned vehicle was not found.', 404);
    const vehicle = vehicleBase(row);
    vehicle.rawLatitude = row.raw_latitude;
    vehicle.rawLongitude = row.raw_longitude;
    vehicle.isTransmitting = bool(row.is_transmitting);
    vehicle.status = row.status;
    addCapacityAndNextStop(vehicle);
    return vehicle;
}

function vehicleBase(row) {
    const speed = row.smoothed_speed_kph ?? row.reported_speed_kph;
    const motion = etaState.get(row.id);
    return {
        vehicleId: row.id, routeId: row.route_id, vehicleName: row.vehicle_name, plateNumber: row.plate_number,
        operatorName: row.operator_name, routeName: row.route_name, routeCode: row.route_code, routeDescription: row.route_description, directionName: row.direction_name,
        snappedLatitude: row.snapped_latitude, snappedLongitude: row.snapped_longitude, routeDistanceMeters: row.route_distance_meters, heading: row.heading,
        speedKph: speed, speedSource: row.smoothed_speed_kph != null ? 'smoothed' : 'browser',
        isStationary: motion.isStationary, stationarySeconds: motion.stationarySeconds, lowSpeedSeconds: motion.lowSpeedSeconds,
        etaMode: etaMode(speed, motion.isStationary, motion.lowSpeedSeconds),
        seatedPassengerCount: row.seated_passenger_count, seatingCapacity: row.seating_capacity,
        standingPassengerCount: row.standing_passenger_count, standingCapacity: row.standing_capacity,
        totalPassengerCount: row.seated_passenger_count + row.standing_passenger_count, totalCapacity: row.seating_capacity + row.standing_capacity,
        lastSeenAt: row.last_seen_at,
        averageOperatingSpeedKph: row.average_operating_speed_kph, isLoop: bool(row.is_loop)
    };
}

function addCapacityAndNextStop(vehicle) {
    const capacity = loadCapacity(vehicle.vehicleId);
    vehicle.activeSeatReservations = capacity.seatReservations;
    vehicle.activeStandingReservations = capacity.standingReservations;
    vehicle.effectiveAvailableSeats = capacity.availableSeats;
    vehicle.effectiveAvailableStanding = capacity.availableStanding;
    vehicle.occupancyState = capacity.occupancyState;
    const currentDistance = vehicle.routeDistanceMeters ?? 0;
    const nextStop = findNextStop(vehicle.routeId, currentDistance, vehicle.isLoop);
    if (!nextStop) {
        Object.assign(vehicle, { nextStopId: null, nextStopName: 'End of route', etaToNextStopSeconds: 0, etaToNextStopText: 'Arrived' });
        return;
    }
    const eta = etaSeconds(nextStop.distanceAhead, vehicle.speedKph, vehicle.averageOperatingSpeedKph, vehicle.isStationary, vehicle.stationarySeconds, vehicle.lowSpeedSeconds);
    Object.assign(vehicle, { nextStopId: nextStop.stopId, nextStopName: nextStop.stopName, etaToNextStopSeconds: eta, etaToNextStopText: friendlyEta(eta) });
}

function findNextStop(routeId, currentDistance, isLoop) {
    const ahead = get('SELECT id,stop_name,route_distance_meters FROM stops WHERE route_id=$routeId AND is_active=1 AND route_distance_meters>$distance ORDER BY route_distance_meters LIMIT 1',
        { routeId, distance: currentDistance + 1 });
    if (ahead) return { stopId: ahead.id, stopName: ahead.stop_name, distanceAhead: ahead.route_distance_meters - currentDistance };
    if (!isLoop) return null;
    const routeLength = get('SELECT MAX(cumulative_distance_meters) length FROM route_points WHERE route_id=$routeId', { routeId }).length ?? 0;
    const first = get('SELECT id,stop_name,route_distance_meters FROM stops WHERE route_id=$routeId AND is_active=1 ORDER BY route_distance_meters LIMIT 1', { routeId });
    return first ? { stopId: first.id, stopName: first.stop_name, distanceAhead: routeLength - currentDistance + first.route_distance_meters } : null;
}

// ReservationHelper.vb, plus a timeout for pending hails: the original left an unanswered
// hail pending forever, which blocked that passenger from ever hailing again.
const PENDING_TIMEOUT_REASON = 'No response from the driver in time.';

function expireHails(column, id) {
    const stamp = now();
    run(`UPDATE hail_requests SET status='EXPIRED',expired_at=$now,updated_at=$now WHERE ${column}=$id AND status='ACCEPTED' AND reservation_expires_at<=$now`, { id, now: stamp });
    run(`UPDATE hail_requests SET status='EXPIRED',response_reason=$reason,expired_at=$now,updated_at=$now WHERE ${column}=$id AND status='PENDING' AND created_at<=$cutoff`,
        { id, now: stamp, reason: PENDING_TIMEOUT_REASON, cutoff: secondsFromNow(-setting('PendingHailMinutes') * 60) });
}
const expireReservations = vehicleId => expireHails('vehicle_id', vehicleId);

function loadCapacity(vehicleId) {
    const row = get(
        'SELECT v.seating_capacity,v.standing_capacity,v.seated_passenger_count,v.standing_passenger_count,' +
        "(SELECT COALESCE(SUM(h.reserved_passenger_slots),0) FROM hail_requests h WHERE h.vehicle_id=v.id AND h.status='ACCEPTED' AND h.reservation_expires_at>$now AND h.reservation_type='SEATED') seat_reservations," +
        "(SELECT COALESCE(SUM(h.reserved_passenger_slots),0) FROM hail_requests h WHERE h.vehicle_id=v.id AND h.status='ACCEPTED' AND h.reservation_expires_at>$now AND h.reservation_type='STANDING') standing_reservations " +
        'FROM vehicles v WHERE v.id=$vehicleId', { vehicleId, now: now() });
    if (!row) throw new Error('Assigned vehicle was not found.');
    const capacity = {
        seatingCapacity: row.seating_capacity, standingCapacity: row.standing_capacity,
        seatedCount: row.seated_passenger_count, standingCount: row.standing_passenger_count,
        seatReservations: row.seat_reservations, standingReservations: row.standing_reservations
    };
    capacity.availableSeats = Math.max(0, capacity.seatingCapacity - capacity.seatedCount - capacity.seatReservations);
    capacity.availableStanding = Math.max(0, capacity.standingCapacity - capacity.standingCount - capacity.standingReservations);
    capacity.occupancyState = capacity.availableSeats > 0 ? 'SEATS_AVAILABLE' : capacity.availableStanding > 0 ? 'STANDING_ONLY' : 'FULL';
    return capacity;
}

function setTransmissionStatus({ body, session }) {
    const enabled = requiredBoolean(body, 'enabled');
    const result = run(
        "UPDATE vehicles SET is_transmitting=$enabled,status='PAUSED'," +
        'location_accepted_at=CASE WHEN $enabled=1 THEN NULL ELSE location_accepted_at END,' +
        'reported_speed_kph=CASE WHEN $enabled=1 THEN NULL ELSE reported_speed_kph END,' +
        'calculated_speed_kph=CASE WHEN $enabled=1 THEN NULL ELSE calculated_speed_kph END,' +
        'smoothed_speed_kph=CASE WHEN $enabled=1 THEN NULL ELSE smoothed_speed_kph END,' +
        'updated_at=$now WHERE id=$vehicleId AND driver_user_id=$driverId',
        { enabled: bit(enabled), now: now(), vehicleId: auth.vehicleId(session), driverId: auth.userId(session) });
    if (result.changes !== 1) throw new ApiError('VEHICLE_NOT_FOUND', 'The assigned vehicle was not found.', 404);
    etaState.clear(auth.vehicleId(session));
    console.log(`TranSync GPS_TRANSMISSION: ${enabled ? 'Enabled' : 'Disabled'} for vehicle ${auth.vehicleId(session)}`);
    return { isTransmitting: enabled, status: 'PAUSED' };
}

function loadRoutePoints(routeId) {
    const points = all('SELECT sequence_number,latitude,longitude,cumulative_distance_meters FROM route_points WHERE route_id=$routeId ORDER BY sequence_number', { routeId })
        .map(p => ({ sequenceNumber: p.sequence_number, latitude: p.latitude, longitude: p.longitude, cumulativeDistanceMeters: p.cumulative_distance_meters }));
    if (points.length < 2) throw new ApiError('ROUTE_GEOMETRY_MISSING', 'The assigned route geometry is unavailable.', 500);
    return points;
}

function updateDriverLocation({ body, session }) {
    const latitude = requiredCoordinate(body, 'latitude', -90, 90);
    const longitude = requiredCoordinate(body, 'longitude', -180, 180);
    const accuracy = optionalDouble(body, 'accuracy');
    if (accuracy !== null && (accuracy < 0 || accuracy > 5000)) throw new ApiError('INVALID_ACCURACY', 'The reported location accuracy is invalid.', 400);
    const heading = optionalDouble(body, 'heading');
    const browserSpeedMps = optionalDouble(body, 'speed');
    const maximumAccuracyMeters = Math.max(10, setting('GpsMaximumAccuracyMeters'));
    const maximumPlausibleSpeedKph = Math.max(30, setting('GpsMaximumPlausibleSpeedKph'));
    const browserSpeedKph = browserSpeedMps !== null && browserSpeedMps >= 0 && browserSpeedMps * 3.6 <= maximumPlausibleSpeedKph ? browserSpeedMps * 3.6 : null;
    const vehicleId = auth.vehicleId(session);
    const driverId = auth.userId(session);
    const ids = { vehicleId, driverId };

    const outcome = transaction(() => {
        const old = get(
            'SELECT v.route_id,v.raw_latitude,v.raw_longitude,v.snapped_latitude,v.snapped_longitude,v.route_distance_meters,v.location_accuracy_meters,v.location_accepted_at,v.smoothed_speed_kph,v.is_transmitting,r.is_loop ' +
            'FROM vehicles v JOIN routes r ON r.id=v.route_id WHERE v.id=$vehicleId AND v.driver_user_id=$driverId', ids);
        if (!old) throw new ApiError('VEHICLE_NOT_FOUND', 'The assigned vehicle was not found.', 404);
        if (!bool(old.is_transmitting)) throw new ApiError('TRANSMISSION_DISABLED', 'Enable GPS transmission before sending a location.', 409);
        const isLoop = bool(old.is_loop);
        const points = loadRoutePoints(old.route_id);
        const routeLength = points[points.length - 1].cumulativeDistanceMeters;
        const hasAcceptedPosition = old.raw_latitude != null && old.raw_longitude != null && old.snapped_latitude != null && old.snapped_longitude != null && old.route_distance_meters != null && old.location_accepted_at != null;
        let snapped = null;
        let decision;

        if (accuracy !== null && accuracy > maximumAccuracyMeters) {
            if (!hasAcceptedPosition) throw new ApiError('GPS_ACCURACY_TOO_LOW', 'Wait for a more accurate GPS fix before transmitting.', 409);
            decision = { acceptPosition: false, filterReason: 'LOW_ACCURACY' };
        } else {
            snapped = snapToRoute(latitude, longitude, points);
            const driverRouteProximityMeters = Math.max(10, setting('DriverRouteProximityMeters'));
            if (snapped.distanceFromRouteMeters > driverRouteProximityMeters) {
                // Pause is committed, then the error is raised outside the transaction.
                run("UPDATE vehicles SET is_transmitting=0,status='PAUSED',updated_at=$now WHERE id=$vehicleId AND driver_user_id=$driverId", { ...ids, now: now() });
                return { tooFar: driverRouteProximityMeters };
            }
            decision = hasAcceptedPosition
                ? evaluateGpsMotion({
                    previousRaw: { latitude: old.raw_latitude, longitude: old.raw_longitude },
                    previousRouteDistanceMeters: old.route_distance_meters,
                    candidateRaw: { latitude, longitude },
                    candidateRouteDistanceMeters: snapped.routeDistanceMeters,
                    elapsedSeconds: (Date.now() - Date.parse(old.location_accepted_at)) / 1000,
                    currentAccuracyMeters: accuracy,
                    previousAccuracyMeters: old.location_accuracy_meters,
                    browserSpeedKph, routeLengthMeters: routeLength, isLoop,
                    jitterRadiusMeters: Math.max(1, setting('GpsJitterRadiusMeters')),
                    maximumPlausibleSpeedKph,
                    routeJumpAllowanceMeters: Math.max(10, setting('GpsRouteJumpAllowanceMeters'))
                })
                : { acceptPosition: true, filterReason: 'INITIAL_FIX', calculatedSpeedKph: null };
        }

        const stateTime = Date.now();
        if (!decision.acceptPosition) {
            const isStationary = decision.filterReason === 'GPS_JITTER';
            const filteredSpeed = isStationary ? 0 : old.smoothed_speed_kph;
            const stamp = now();
            const refreshHeartbeat = isStationary || decision.filterReason === 'TOO_SOON';
            const result = run(
                `UPDATE vehicles SET reported_speed_kph=NULL,calculated_speed_kph=NULL,smoothed_speed_kph=$smooth,location_accuracy_meters=$accuracy,` +
                `last_seen_at=${refreshHeartbeat ? '$now' : 'last_seen_at'},status='ACTIVE',updated_at=$now ` +
                'WHERE id=$vehicleId AND driver_user_id=$driverId AND is_transmitting=1',
                { ...ids, smooth: filteredSpeed, accuracy, now: stamp });
            if (result.changes !== 1) throw new ApiError('LOCATION_REJECTED', 'The location update was not accepted.', 409);
            return { filtered: true, decision, isStationary, filteredSpeed, snapped, old, stateTime };
        }

        const calculatedSpeed = decision.calculatedSpeedKph ?? null;
        let measured = calculatedSpeed ?? browserSpeedKph;
        if (decision.filterReason === 'INITIAL_FIX') measured = null;
        let smooth = measured;
        if (measured !== null && old.smoothed_speed_kph != null) smooth = old.smoothed_speed_kph * 0.75 + measured * 0.25;
        const progressDelta = hasAcceptedPosition ? decision.routeDeltaMeters : null;
        const isAcceptedStationary = progressDelta !== null && Math.abs(progressDelta) < 2 && (browserSpeedKph === null || browserSpeedKph < 1);
        if (isAcceptedStationary) smooth = 0;
        const isSlowMoving = !isAcceptedStationary && measured !== null && measured >= 1 && measured < LOW_SPEED_THRESHOLD_KPH;
        const stamp = now();
        const result = run(
            'UPDATE vehicles SET raw_latitude=$rawLat,raw_longitude=$rawLng,snapped_latitude=$snapLat,snapped_longitude=$snapLng,snap_segment_index=$segment,' +
            'snap_segment_fraction=$fraction,route_distance_meters=$distance,heading=$heading,reported_speed_kph=$reported,calculated_speed_kph=$calculated,' +
            "smoothed_speed_kph=$smooth,location_accuracy_meters=$accuracy,last_seen_at=$now,location_accepted_at=$now,status='ACTIVE',updated_at=$now " +
            'WHERE id=$vehicleId AND driver_user_id=$driverId AND is_transmitting=1',
            {
                ...ids, rawLat: latitude, rawLng: longitude, snapLat: snapped.latitude, snapLng: snapped.longitude, segment: snapped.segmentIndex,
                fraction: snapped.segmentFraction, distance: snapped.routeDistanceMeters, heading, reported: browserSpeedKph, calculated: calculatedSpeed,
                smooth, accuracy, now: stamp
            });
        if (result.changes !== 1) throw new ApiError('LOCATION_REJECTED', 'The location update was not accepted.', 409);
        return { filtered: false, decision, snapped, smooth, isAcceptedStationary, isSlowMoving, stateTime };
    });

    if (outcome.tooFar) {
        etaState.clear(vehicleId);
        throw new ApiError('DRIVER_TOO_FAR_FROM_ROUTE', `GPS transmission was paused because the device is more than ${outcome.tooFar} metres from the assigned route.`, 409);
    }
    if (outcome.filtered) {
        const { old, snapped } = outcome;
        const motion = outcome.isStationary ? etaState.update(vehicleId, true, false, outcome.stateTime) : etaState.get(vehicleId);
        return {
            locationSource: 'DEVICE_GPS', sampleFiltered: true, filterReason: outcome.decision.filterReason,
            rawLatitude: old.raw_latitude, rawLongitude: old.raw_longitude,
            snappedLatitude: old.snapped_latitude, snappedLongitude: old.snapped_longitude,
            mapLatitude: old.snapped_latitude, mapLongitude: old.snapped_longitude,
            distanceFromRouteMeters: snapped ? round1(snapped.distanceFromRouteMeters) : null,
            routeDistanceMeters: old.route_distance_meters, speedKph: outcome.filteredSpeed,
            isStationary: motion.isStationary, stationarySeconds: motion.stationarySeconds, lowSpeedSeconds: motion.lowSpeedSeconds
        };
    }
    const { snapped } = outcome;
    const motion = etaState.update(vehicleId, outcome.isAcceptedStationary, outcome.isSlowMoving, outcome.stateTime);
    return {
        locationSource: 'DEVICE_GPS', sampleFiltered: false, filterReason: outcome.decision.filterReason,
        rawLatitude: latitude, rawLongitude: longitude,
        snappedLatitude: snapped.latitude, snappedLongitude: snapped.longitude,
        mapLatitude: snapped.latitude, mapLongitude: snapped.longitude,
        distanceFromRouteMeters: round1(snapped.distanceFromRouteMeters),
        routeDistanceMeters: snapped.routeDistanceMeters, speedKph: outcome.smooth,
        isStationary: motion.isStationary, stationarySeconds: motion.stationarySeconds, lowSpeedSeconds: motion.lowSpeedSeconds
    };
}

function requireOwnVehicle(ids, error = new ApiError('VEHICLE_NOT_FOUND', 'The assigned vehicle was not found.', 404)) {
    if (!get('SELECT id FROM vehicles WHERE id=$vehicleId AND driver_user_id=$driverId', ids)) throw error;
}

function writeCounts(ids, capacity, newSeated, newStanding) {
    const result = run(
        'UPDATE vehicles SET seated_passenger_count=$newSeated,standing_passenger_count=$newStanding,updated_at=$now ' +
        'WHERE id=$vehicleId AND driver_user_id=$driverId AND seated_passenger_count=$oldSeated AND standing_passenger_count=$oldStanding',
        { ...ids, newSeated, newStanding, oldSeated: capacity.seatedCount, oldStanding: capacity.standingCount, now: now() });
    if (result.changes !== 1) throw new ApiError('CAPACITY_CHANGED', 'Passenger capacity changed. Please retry.', 409);
}

function updatePassengerCount({ body, session }) {
    const operation = requiredString(body, 'operation', 16).toUpperCase();
    if (operation !== 'BOARD' && operation !== 'ALIGHT') throw new ApiError('INVALID_OPERATION', 'Choose board or alight.', 400);
    const ids = { vehicleId: auth.vehicleId(session), driverId: auth.userId(session) };
    return transaction(() => {
        requireOwnVehicle(ids);
        expireReservations(ids.vehicleId);
        const capacity = loadCapacity(ids.vehicleId);
        let newSeated = capacity.seatedCount;
        let newStanding = capacity.standingCount;
        if (operation === 'BOARD') {
            if (capacity.availableSeats > 0) newSeated++;
            else if (capacity.availableStanding > 0) newStanding++;
            else throw new ApiError('CAPACITY_RESERVED_OR_FULL', 'No unreserved capacity is available for a walk-in passenger.', 409);
        } else if (newStanding > 0) newStanding--;
        else if (newSeated > 0) newSeated--;
        else throw new ApiError('VEHICLE_EMPTY', 'There are no passengers to remove.', 409);
        writeCounts(ids, capacity, newSeated, newStanding);
        console.log(`TranSync PASSENGER_COUNT: ${operation} vehicle ${ids.vehicleId}`);
        return { seatedPassengerCount: newSeated, standingPassengerCount: newStanding };
    });
}

function createHail({ body, session }) {
    const vehicleId = requiredInteger(body, 'vehicleId');
    const latitude = requiredCoordinate(body, 'latitude', -90, 90);
    const longitude = requiredCoordinate(body, 'longitude', -180, 180);
    const token = requiredString(body, 'requestToken', 64);
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw new ApiError('INVALID_TOKEN', 'The request token is invalid.', 400);
    const standingConfirmed = optionalBoolean(body, 'standingOnlyConfirmed');
    const userId = auth.userId(session);
    return transaction(() => {
        if (!get("SELECT id FROM users WHERE id=$userId AND role='PASSENGER' AND is_active=1", { userId })) throw new ApiError('UNAUTHORIZED', 'The passenger account is unavailable.', 401);
        const existing = get('SELECT id,status FROM hail_requests WHERE request_token=$token AND passenger_user_id=$userId', { token, userId });
        if (existing) return { hailId: existing.id, status: existing.status, idempotent: true };
        expireHails('passenger_user_id', userId);
        if (get("SELECT id FROM hail_requests WHERE passenger_user_id=$userId AND status IN ('PENDING','ACCEPTED') LIMIT 1", { userId })) throw new ApiError('ACTIVE_HAIL_EXISTS', 'You already have an active hail request.', 409);
        const vehicle = get(
            'SELECT v.route_id,COALESCE(v.route_distance_meters,0) route_distance_meters,v.is_transmitting,v.status,(v.last_seen_at>=$cutoff AND r.is_active=1) is_fresh,r.is_loop ' +
            'FROM vehicles v JOIN routes r ON r.id=v.route_id WHERE v.id=$vehicleId',
            { vehicleId, cutoff: secondsFromNow(-setting('VehicleStaleSeconds')) });
        if (!vehicle) throw new ApiError('VEHICLE_NOT_FOUND', 'The selected vehicle is unavailable.', 404);
        if (!bool(vehicle.is_transmitting) || vehicle.status !== 'ACTIVE' || !bool(vehicle.is_fresh)) throw new ApiError('VEHICLE_UNAVAILABLE', 'This vehicle is no longer live.', 409);
        expireReservations(vehicleId);
        const capacity = loadCapacity(vehicleId);
        if (capacity.occupancyState === 'FULL') throw new ApiError('VEHICLE_FULL', 'This vehicle is full.', 409);
        if (capacity.occupancyState === 'STANDING_ONLY' && !standingConfirmed) throw new ApiError('STANDING_CONFIRMATION_REQUIRED', 'Confirm that you are willing to stand.', 409);
        const points = loadRoutePoints(vehicle.route_id);
        const snapped = snapToRoute(latitude, longitude, points);
        if (snapped.distanceFromRouteMeters > setting('RouteProximityMeters')) throw new ApiError('TOO_FAR_FROM_ROUTE', 'Move closer to the route before hailing.', 409);
        const routeLength = points[points.length - 1].cumulativeDistanceMeters;
        let aheadDistance = snapped.routeDistanceMeters - vehicle.route_distance_meters;
        if (aheadDistance < -75 && bool(vehicle.is_loop)) aheadDistance += routeLength;
        if (aheadDistance < -75) throw new ApiError('VEHICLE_ALREADY_PASSED', 'This vehicle has already passed your pickup point.', 409);
        const nearest = get('SELECT id FROM stops WHERE route_id=$routeId AND is_active=1 ORDER BY ABS(route_distance_meters-$pickupDistance) LIMIT 1',
            { routeId: vehicle.route_id, pickupDistance: snapped.routeDistanceMeters });
        const result = run(
            'INSERT INTO hail_requests(request_token,passenger_user_id,vehicle_id,route_id,raw_pickup_latitude,raw_pickup_longitude,snapped_pickup_latitude,snapped_pickup_longitude,' +
            'snap_segment_index,snap_segment_fraction,pickup_route_distance_meters,distance_from_route_meters,nearest_stop_id,occupancy_state_at_request,standing_only_confirmed,' +
            "reservation_type,reserved_passenger_slots,status,created_at,updated_at) VALUES($token,$userId,$vehicleId,$routeId,$rawLat,$rawLng,$snapLat,$snapLng,$segment,$fraction,$distance,$fromRoute,$nearestStop,$state,$standing,'NONE',0,'PENDING',$now,$now)",
            {
                token, userId, vehicleId, routeId: vehicle.route_id, rawLat: latitude, rawLng: longitude, snapLat: snapped.latitude, snapLng: snapped.longitude,
                segment: snapped.segmentIndex, fraction: snapped.segmentFraction, distance: snapped.routeDistanceMeters, fromRoute: snapped.distanceFromRouteMeters,
                nearestStop: nearest ? nearest.id : null, state: capacity.occupancyState, standing: bit(standingConfirmed), now: now()
            });
        const hailId = Number(result.lastInsertRowid);
        console.log(`TranSync HAIL_CREATED: Hail ${hailId}`);
        return { hailId, status: 'PENDING', pickupLatitude: snapped.latitude, pickupLongitude: snapped.longitude };
    });
}

// A passenger can withdraw a pending hail, or give up an accepted pickup, which frees the reserved space.
function cancelHail({ body, session }) {
    const hailId = requiredInteger(body, 'hailId');
    const userId = auth.userId(session);
    return transaction(() => {
        const hail = get('SELECT status FROM hail_requests WHERE id=$hailId AND passenger_user_id=$userId', { hailId, userId });
        if (!hail) throw new ApiError('HAIL_NOT_FOUND', 'The hail request was not found.', 404);
        if (hail.status !== 'PENDING' && hail.status !== 'ACCEPTED') throw new ApiError('HAIL_NOT_ACTIVE', 'This request is no longer active.', 409);
        const stamp = now();
        run("UPDATE hail_requests SET status='CANCELLED',reserved_passenger_slots=0,response_reason=NULL,updated_at=$now WHERE id=$hailId AND passenger_user_id=$userId AND status IN ('PENDING','ACCEPTED')",
            { hailId, userId, now: stamp });
        console.log(`TranSync HAIL_CANCELLED: Hail ${hailId}`);
        return { hailId, status: 'CANCELLED' };
    });
}

function getPassengerHails({ session }) {
    const userId = auth.userId(session);
    expireHails('passenger_user_id', userId);
    const rows = all(
        'SELECT h.id,h.status,h.driver_response,h.response_reason,h.standing_only_confirmed,h.reservation_type,h.reservation_expires_at,h.created_at,h.responded_at,h.boarded_at,h.expired_at,' +
        'h.snapped_pickup_latitude,h.snapped_pickup_longitude,h.pickup_route_distance_meters,' +
        'v.id vehicle_id,v.vehicle_name,v.plate_number,v.route_distance_meters,v.smoothed_speed_kph,r.route_name,r.route_code,r.average_operating_speed_kph,r.is_loop,o.operator_name,s.stop_name ' +
        'FROM hail_requests h JOIN vehicles v ON v.id=h.vehicle_id JOIN routes r ON r.id=h.route_id JOIN operators o ON o.id=r.operator_id LEFT JOIN stops s ON s.id=h.nearest_stop_id ' +
        'WHERE h.passenger_user_id=$userId ORDER BY h.created_at DESC LIMIT 50', { userId });
    const hails = rows.map(row => {
        const item = {
            hailId: row.id, status: row.status, driverResponse: row.driver_response, responseReason: row.response_reason,
            standingOnlyConfirmed: bool(row.standing_only_confirmed), reservationType: row.reservation_type,
            vehicleName: row.vehicle_name, plateNumber: row.plate_number, routeName: row.route_name, routeCode: row.route_code,
            operatorName: row.operator_name, nearestStopName: row.stop_name, createdAt: row.created_at,
            respondedAt: row.responded_at, boardedAt: row.boarded_at, expiredAt: row.expired_at, reservationExpiresAt: row.reservation_expires_at
        };
        if (row.status === 'ACCEPTED') {
            item.privatePickupLatitude = row.snapped_pickup_latitude;
            item.privatePickupLongitude = row.snapped_pickup_longitude;
            const ahead = row.pickup_route_distance_meters - (row.route_distance_meters ?? 0);
            const motion = etaState.get(row.vehicle_id);
            item.etaToPickupSeconds = etaSeconds(Math.max(0, ahead), row.smoothed_speed_kph, row.average_operating_speed_kph, motion.isStationary, motion.stationarySeconds, motion.lowSpeedSeconds);
            item.etaToPickupText = friendlyEta(item.etaToPickupSeconds);
        }
        return item;
    });
    return { hails };
}

function getDriverHails({ session }) {
    const vehicleId = auth.vehicleId(session);
    expireReservations(vehicleId);
    const rows = all(
        'SELECT h.id,h.status,h.created_at,h.snapped_pickup_latitude,h.snapped_pickup_longitude,h.pickup_route_distance_meters,h.distance_from_route_meters,' +
        'h.standing_only_confirmed,h.occupancy_state_at_request,h.reservation_type,h.reservation_expires_at,u.full_name,s.stop_name,v.route_distance_meters,v.smoothed_speed_kph,r.average_operating_speed_kph ' +
        'FROM hail_requests h JOIN users u ON u.id=h.passenger_user_id JOIN vehicles v ON v.id=h.vehicle_id JOIN routes r ON r.id=h.route_id LEFT JOIN stops s ON s.id=h.nearest_stop_id ' +
        "WHERE h.vehicle_id=$vehicleId AND h.status IN ('PENDING','ACCEPTED') ORDER BY h.created_at", { vehicleId });
    const pending = [];
    const accepted = [];
    const motion = etaState.get(vehicleId);
    for (const row of rows) {
        const ahead = row.pickup_route_distance_meters - (row.route_distance_meters ?? 0);
        const eta = etaSeconds(Math.max(0, ahead), row.smoothed_speed_kph, row.average_operating_speed_kph, motion.isStationary, motion.stationarySeconds, motion.lowSpeedSeconds);
        const item = {
            hailId: row.id, status: row.status, passengerName: row.full_name, pickupLatitude: row.snapped_pickup_latitude, pickupLongitude: row.snapped_pickup_longitude,
            distanceFromRouteMeters: row.distance_from_route_meters, nearestStopName: row.stop_name, standingOnlyConfirmed: bool(row.standing_only_confirmed),
            occupancyStateAtRequest: row.occupancy_state_at_request, reservationType: row.reservation_type, createdAt: row.created_at,
            reservationExpiresAt: row.reservation_expires_at, etaToPickupSeconds: eta, etaToPickupText: friendlyEta(eta)
        };
        (row.status === 'PENDING' ? pending : accepted).push(item);
    }
    return { pending, accepted };
}

function decideHail({ body, session }) {
    const hailId = requiredInteger(body, 'hailId');
    const decision = requiredString(body, 'decision', 16).toUpperCase();
    if (decision !== 'ACCEPT' && decision !== 'DECLINE') throw new ApiError('INVALID_DECISION', 'Choose accept or decline.', 400);
    const reason = optionalString(body, 'reason', 200);
    const ids = { vehicleId: auth.vehicleId(session), driverId: auth.userId(session) };
    return transaction(() => {
        requireOwnVehicle(ids, new ApiError('UNAUTHORIZED', 'This vehicle is not assigned to you.', 403));
        expireReservations(ids.vehicleId);
        const hail = get('SELECT status,standing_only_confirmed FROM hail_requests WHERE id=$hailId AND vehicle_id=$vehicleId', { hailId, vehicleId: ids.vehicleId });
        if (!hail) throw new ApiError('HAIL_NOT_FOUND', 'The hail request was not found.', 404);
        if (hail.status !== 'PENDING') throw new ApiError('HAIL_ALREADY_DECIDED', 'This request has already been handled.', 409);
        let status;
        let reservationType = 'NONE';
        const stamp = now();
        if (decision === 'ACCEPT') {
            const capacity = loadCapacity(ids.vehicleId);
            if (capacity.availableSeats > 0) reservationType = 'SEATED';
            else if (capacity.availableStanding > 0 && bool(hail.standing_only_confirmed)) reservationType = 'STANDING';
            else if (capacity.availableStanding > 0) throw new ApiError('STANDING_CONFIRMATION_REQUIRED', 'The passenger did not confirm standing-only travel.', 409);
            else throw new ApiError('CAPACITY_CHANGED', 'The vehicle no longer has available passenger capacity.', 409);
            status = 'ACCEPTED';
            const result = run(
                "UPDATE hail_requests SET status='ACCEPTED',reservation_type=$type,reserved_passenger_slots=1,reservation_expires_at=$expires,driver_response='Accepted by driver'," +
                "response_reason=NULL,responded_at=$now,updated_at=$now WHERE id=$hailId AND vehicle_id=$vehicleId AND status='PENDING'",
                { type: reservationType, expires: secondsFromNow(setting('ReservationMinutes') * 60), now: stamp, hailId, vehicleId: ids.vehicleId });
            if (result.changes !== 1) throw new ApiError('HAIL_ALREADY_DECIDED', 'This request has already been handled.', 409);
        } else {
            status = 'DECLINED';
            const result = run(
                "UPDATE hail_requests SET status='DECLINED',reservation_type='NONE',reserved_passenger_slots=0,driver_response='Declined by driver',response_reason=$reason," +
                "responded_at=$now,updated_at=$now WHERE id=$hailId AND vehicle_id=$vehicleId AND status='PENDING'",
                { reason: reason ? reason : null, now: stamp, hailId, vehicleId: ids.vehicleId });
            if (result.changes !== 1) throw new ApiError('HAIL_ALREADY_DECIDED', 'This request has already been handled.', 409);
        }
        console.log(`TranSync HAIL_DECISION: ${decision} hail ${hailId}`);
        return { hailId, status, reservationType };
    });
}

function boardHail({ body, session }) {
    const hailId = requiredInteger(body, 'hailId');
    const ids = { vehicleId: auth.vehicleId(session), driverId: auth.userId(session) };
    return transaction(() => {
        requireOwnVehicle(ids);
        expireReservations(ids.vehicleId);
        const capacity = loadCapacity(ids.vehicleId);
        const hail = get('SELECT status,reservation_type,reservation_expires_at FROM hail_requests WHERE id=$hailId AND vehicle_id=$vehicleId', { hailId, vehicleId: ids.vehicleId });
        if (!hail) throw new ApiError('HAIL_NOT_FOUND', 'The accepted hail was not found.', 404);
        if (hail.status !== 'ACCEPTED' || !hail.reservation_expires_at || hail.reservation_expires_at <= now()) throw new ApiError('RESERVATION_EXPIRED', 'This pickup reservation is no longer active.', 409);
        let newSeated = capacity.seatedCount;
        let newStanding = capacity.standingCount;
        if (hail.reservation_type === 'SEATED') {
            if (newSeated >= capacity.seatingCapacity) throw new ApiError('CAPACITY_CHANGED', 'The reserved seat is no longer available.', 409);
            newSeated++;
        } else if (hail.reservation_type === 'STANDING') {
            if (newStanding >= capacity.standingCapacity) throw new ApiError('CAPACITY_CHANGED', 'The reserved standing space is no longer available.', 409);
            newStanding++;
        } else {
            throw new ApiError('INVALID_RESERVATION', 'This hail does not have a valid reservation.', 409);
        }
        writeCounts(ids, capacity, newSeated, newStanding);
        const stamp = now();
        const result = run("UPDATE hail_requests SET status='BOARDED',reserved_passenger_slots=0,boarded_at=$now,updated_at=$now WHERE id=$hailId AND vehicle_id=$vehicleId AND status='ACCEPTED'",
            { now: stamp, hailId, vehicleId: ids.vehicleId });
        if (result.changes !== 1) throw new ApiError('HAIL_ALREADY_BOARDED', 'Boarding has already been recorded.', 409);
        console.log(`TranSync HAIL_BOARDED: Hail ${hailId}`);
        return { hailId, status: 'BOARDED', seatedPassengerCount: newSeated, standingPassengerCount: newStanding };
    });
}
