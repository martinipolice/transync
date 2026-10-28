import { get, all, run, transaction, now, isUniqueViolation } from './db.js';
import { createHash } from './passwords.js';
import { haversineMeters, snapToRoute } from './geo.js';
import {
    ApiError, requiredString, optionalString, requiredInteger, requiredBoolean, optionalBoolean, optionalDouble,
    requiredCoordinate, isValidEmail
} from './validate.js';

// Port of AdminService.vb.
const MAXIMUM_CSV_LENGTH = 4000000;
const MAXIMUM_ROUTE_POINTS = 20000;
const bool = value => value === 1;

export function getDashboard() {
    const routes = all(
        'SELECT r.id,r.route_name,r.route_code,r.direction_name,r.is_loop,r.is_active,o.operator_name,' +
        '(SELECT COUNT(*) FROM route_points rp WHERE rp.route_id=r.id) point_count,' +
        '(SELECT COUNT(*) FROM stops s WHERE s.route_id=r.id AND s.is_active=1) stop_count ' +
        'FROM routes r JOIN operators o ON o.id=r.operator_id ORDER BY r.route_code,r.direction_name'
    ).map(r => ({
        routeId: r.id, routeName: r.route_name, routeCode: r.route_code, directionName: r.direction_name, operatorName: r.operator_name,
        isLoop: bool(r.is_loop), isActive: bool(r.is_active), pointCount: r.point_count, stopCount: r.stop_count
    }));
    const users = all(
        'SELECT u.id,u.full_name,u.email,u.role,u.is_authorized,u.is_active,u.created_at,v.id vehicle_id,v.vehicle_name ' +
        'FROM users u LEFT JOIN vehicles v ON v.driver_user_id=u.id ORDER BY u.created_at DESC,u.id DESC'
    ).map(u => ({
        userId: u.id, fullName: u.full_name, email: u.email, role: u.role, isAuthorized: bool(u.is_authorized), isActive: bool(u.is_active),
        vehicleId: u.vehicle_id, vehicleName: u.vehicle_name, createdAt: u.created_at
    }));
    const vehicles = all(
        'SELECT v.id,v.vehicle_name,v.plate_number,v.seating_capacity,v.standing_capacity,v.status,r.id route_id,r.route_code,r.route_name,u.id driver_id,u.full_name driver_name ' +
        'FROM vehicles v JOIN routes r ON r.id=v.route_id JOIN users u ON u.id=v.driver_user_id ORDER BY v.vehicle_name'
    ).map(v => ({
        vehicleId: v.id, vehicleName: v.vehicle_name, plateNumber: v.plate_number, seatingCapacity: v.seating_capacity, standingCapacity: v.standing_capacity,
        status: v.status, routeId: v.route_id, routeCode: v.route_code, routeName: v.route_name, driverId: v.driver_id, driverName: v.driver_name
    }));
    return { routes, users, vehicles };
}

export function addRoute(body, adminUserId) {
    const operatorName = requiredString(body, 'operatorName', 150);
    const operatorDescription = optionalString(body, 'operatorDescription', 500);
    const routeName = requiredString(body, 'routeName', 120);
    const routeCode = requiredString(body, 'routeCode', 20).toUpperCase();
    const routeDescription = requiredString(body, 'routeDescription', 600);
    const directionName = requiredString(body, 'directionName', 100);
    const speedText = body.averageOperatingSpeedKph;
    const averageSpeed = speedText == null || String(speedText).trim() === '' ? 24.0 : optionalDouble(body, 'averageOperatingSpeedKph');
    if (averageSpeed === null) throw new ApiError('INVALID_REQUEST', 'averageOperatingSpeedKph must be a number.', 400);
    if (averageSpeed < 1 || averageSpeed > 120) throw new ApiError('INVALID_SPEED', 'Average operating speed must be between 1 and 120 km/h.', 400);
    const isLoop = optionalBoolean(body, 'isLoop');
    const points = parseLineStrings(requiredString(body, 'csvText', MAXIMUM_CSV_LENGTH));

    try {
        return transaction(() => {
            const operatorId = getOrCreateOperator(operatorName, operatorDescription);
            const routeId = Number(run(
                'INSERT INTO routes(operator_id,route_name,route_code,route_description,direction_name,average_operating_speed_kph,is_loop,is_active) ' +
                'VALUES($operatorId,$name,$code,$description,$direction,$speed,$isLoop,1)',
                { operatorId, name: routeName, code: routeCode, description: routeDescription, direction: directionName, speed: averageSpeed, isLoop: isLoop ? 1 : 0 }
            ).lastInsertRowid);
            let cumulative = 0;
            points.forEach((point, index) => {
                if (index > 0) cumulative += haversineMeters(points[index - 1], point);
                run('INSERT INTO route_points(route_id,sequence_number,latitude,longitude,cumulative_distance_meters) VALUES($routeId,$sequence,$latitude,$longitude,$distance)',
                    { routeId, sequence: index + 1, latitude: point.latitude, longitude: point.longitude, distance: Math.round(cumulative * 100) / 100 });
            });
            console.log(`TranSync ADMIN_ROUTE_CREATED: Route ${routeId} by admin ${adminUserId}`);
            return { routeId, pointCount: points.length, routeLengthMeters: Math.round(cumulative * 100) / 100 };
        });
    } catch (error) {
        if (isUniqueViolation(error)) throw new ApiError('ROUTE_EXISTS', 'That route code and direction already exist.', 409);
        throw error;
    }
}

export function addStop(body) {
    const routeId = requiredInteger(body, 'routeId');
    const stopName = requiredString(body, 'stopName', 140);
    const latitude = requiredCoordinate(body, 'latitude', -90, 90);
    const longitude = requiredCoordinate(body, 'longitude', -180, 180);
    return transaction(() => {
        const points = all('SELECT latitude,longitude,cumulative_distance_meters FROM route_points WHERE route_id=$routeId ORDER BY sequence_number', { routeId })
            .map(p => ({ latitude: p.latitude, longitude: p.longitude, cumulativeDistanceMeters: p.cumulative_distance_meters }));
        if (points.length < 2) throw new ApiError('ROUTE_NOT_FOUND', 'The selected route does not have usable geometry.', 404);
        const snapped = snapToRoute(latitude, longitude, points);
        if (snapped.distanceFromRouteMeters > 1000) throw new ApiError('STOP_TOO_FAR_FROM_ROUTE', 'The stop must be within 1 km of its route.', 409);
        const sequence = get('SELECT COALESCE(MAX(sequence_number),0)+1 next FROM stops WHERE route_id=$routeId', { routeId }).next;
        const stopId = Number(run(
            'INSERT INTO stops(route_id,stop_name,sequence_number,latitude,longitude,route_distance_meters,is_active) VALUES($routeId,$name,$sequence,$latitude,$longitude,$distance,1)',
            { routeId, name: stopName, sequence, latitude: snapped.latitude, longitude: snapped.longitude, distance: snapped.routeDistanceMeters }
        ).lastInsertRowid);
        console.log(`TranSync ADMIN_STOP_CREATED: Stop ${stopId}`);
        return { stopId, sequenceNumber: sequence, latitude: snapped.latitude, longitude: snapped.longitude, distanceFromSubmittedPointMeters: Math.round(snapped.distanceFromRouteMeters * 10) / 10 };
    });
}

// Shared with passenger self-registration.
export function insertUser({ fullName, email, password, role }) {
    const { hash, salt } = createHash(password);
    try {
        return Number(run(
            'INSERT INTO users(full_name,email,password_hash,password_salt,role,is_authorized,is_active,created_at,updated_at) VALUES($name,$email,$hash,$salt,$role,$authorized,1,$now,$now)',
            { name: fullName, email, hash, salt, role, authorized: role === 'DRIVER' || role === 'ADMIN' ? 1 : 0, now: now() }
        ).lastInsertRowid);
    } catch (error) {
        if (isUniqueViolation(error)) throw new ApiError('EMAIL_EXISTS', 'An account already exists for that email address.', 409);
        throw error;
    }
}

export function addUser(body) {
    const fullName = requiredString(body, 'fullName', 100);
    if (fullName.length < 2) throw new ApiError('INVALID_NAME', 'Enter a valid full name.', 400);
    const email = requiredString(body, 'email', 254).toLowerCase();
    if (!isValidEmail(email)) throw new ApiError('INVALID_EMAIL', 'Enter a valid email address.', 400);
    const password = requiredString(body, 'password', 200);
    if (password.length < 10) throw new ApiError('WEAK_PASSWORD', 'Use a password with at least 10 characters.', 400);
    const role = requiredString(body, 'role', 16).toUpperCase();
    if (!['PASSENGER', 'DRIVER', 'ADMIN'].includes(role)) throw new ApiError('INVALID_ROLE', 'Choose passenger, driver, or admin.', 400);
    const userId = insertUser({ fullName, email, password, role });
    console.log(`TranSync ADMIN_USER_CREATED: ${role} user ${userId}`);
    return { userId, role };
}

export function addVehicle(body) {
    const routeId = requiredInteger(body, 'routeId');
    const driverId = requiredInteger(body, 'driverUserId');
    const vehicleName = requiredString(body, 'vehicleName', 100);
    const plateNumber = requiredString(body, 'plateNumber', 32).toUpperCase();
    const seatingCapacity = requiredInteger(body, 'seatingCapacity', 0);
    const standingCapacity = requiredInteger(body, 'standingCapacity', 0);
    if (seatingCapacity + standingCapacity <= 0) throw new ApiError('INVALID_CAPACITY', 'A vehicle must have at least one passenger space.', 400);
    try {
        const result = run(
            'INSERT INTO vehicles(route_id,driver_user_id,vehicle_name,plate_number,seating_capacity,standing_capacity,status,is_transmitting) ' +
            "SELECT $routeId,u.id,$name,$plate,$seats,$standing,'OFFLINE',0 FROM users u JOIN routes r ON r.id=$routeId AND r.is_active=1 " +
            "WHERE u.id=$driverId AND u.role='DRIVER' AND u.is_authorized=1 AND u.is_active=1",
            { routeId, driverId, name: vehicleName, plate: plateNumber, seats: seatingCapacity, standing: standingCapacity });
        if (result.changes !== 1) throw new ApiError('DRIVER_OR_ROUTE_UNAVAILABLE', 'Choose an active route and an authorized driver.', 409);
        const vehicleId = Number(result.lastInsertRowid);
        console.log(`TranSync ADMIN_VEHICLE_CREATED: Vehicle ${vehicleId}`);
        return { vehicleId };
    } catch (error) {
        if (isUniqueViolation(error)) throw new ApiError('VEHICLE_EXISTS', 'That plate or driver is already assigned to a vehicle.', 409);
        throw error;
    }
}

// Deactivating blocks sign-in and ends current sessions. A deactivated driver's vehicle stops
// transmitting and its open hails expire.
export function setUserActive(body, adminUserId) {
    const userId = requiredInteger(body, 'userId');
    const active = requiredBoolean(body, 'isActive');
    if (!active && userId === adminUserId) throw new ApiError('CANNOT_DEACTIVATE_SELF', 'You cannot deactivate your own account.', 409);
    return transaction(() => {
        const stamp = now();
        const result = run(
            `UPDATE users SET is_active=$active,updated_at=$now${active ? '' : ',driver_session_token=NULL,driver_session_last_seen_at=NULL'} WHERE id=$userId`,
            { active: active ? 1 : 0, now: stamp, userId });
        if (result.changes !== 1) throw new ApiError('USER_NOT_FOUND', 'The account was not found.', 404);
        if (!active) {
            run("UPDATE vehicles SET is_transmitting=0,status='PAUSED',updated_at=$now WHERE driver_user_id=$userId", { now: stamp, userId });
            closeOpenHails('(passenger_user_id=$id OR vehicle_id IN (SELECT id FROM vehicles WHERE driver_user_id=$id))', userId, 'The account was deactivated.');
        }
        console.log(`TranSync ADMIN_USER_${active ? 'ACTIVATED' : 'DEACTIVATED'}: User ${userId}`);
        return { userId, isActive: active };
    });
}

// Deactivating a route hides it and its vehicles from the public map and pauses those vehicles.
export function setRouteActive(body) {
    const routeId = requiredInteger(body, 'routeId');
    const active = requiredBoolean(body, 'isActive');
    return transaction(() => {
        const stamp = now();
        const result = run('UPDATE routes SET is_active=$active,updated_at=$now WHERE id=$routeId', { active: active ? 1 : 0, now: stamp, routeId });
        if (result.changes !== 1) throw new ApiError('ROUTE_NOT_FOUND', 'The route was not found.', 404);
        if (!active) {
            run("UPDATE vehicles SET is_transmitting=0,status='PAUSED',updated_at=$now WHERE route_id=$routeId", { now: stamp, routeId });
            closeOpenHails('route_id=$id', routeId, 'The route was taken out of service.');
        }
        console.log(`TranSync ADMIN_ROUTE_${active ? 'ACTIVATED' : 'DEACTIVATED'}: Route ${routeId}`);
        return { routeId, isActive: active };
    });
}

function closeOpenHails(where, id, reason) {
    const stamp = now();
    run(`UPDATE hail_requests SET status='EXPIRED',reserved_passenger_slots=0,response_reason=$reason,expired_at=$now,updated_at=$now WHERE ${where} AND status IN ('PENDING','ACCEPTED')`,
        { id, reason, now: stamp });
}

function getOrCreateOperator(name, description) {
    const existing = get('SELECT id FROM operators WHERE operator_name=$name LIMIT 1', { name });
    if (existing) return existing.id;
    return Number(run('INSERT INTO operators(operator_name,operator_description,is_active) VALUES($name,$description,1)',
        { name, description: description && description.trim() ? description : `${name} routes` }).lastInsertRowid);
}

const samePoint = (a, b) => Math.abs(a.latitude - b.latitude) < 0.00000001 && Math.abs(a.longitude - b.longitude) < 0.00000001;

function parseLineStrings(csvText) {
    const matches = [...csvText.matchAll(/\bLINESTRING(?:\s+(?:Z|M|ZM))?\s*\(([^()]*)\)/gi)];
    if (matches.length === 0) throw new ApiError('LINESTRING_MISSING', 'The CSV must contain WKT LINESTRING geometry exported from Google My Maps.', 400);
    const result = [];
    for (const match of matches) {
        const segment = [];
        for (const coordinateText of match[1].split(',')) {
            const values = coordinateText.trim().split(/\s+/);
            const longitude = Number(values[0]);
            const latitude = Number(values[1]);
            if (values.length < 2 || values[0] === '' || values[1] === '' || !Number.isFinite(longitude) || !Number.isFinite(latitude) ||
                latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
                throw new ApiError('INVALID_LINESTRING', 'The LINESTRING contains an invalid longitude/latitude pair.', 400);
            }
            const point = { latitude, longitude };
            if (segment.length === 0 || !samePoint(segment[segment.length - 1], point)) segment.push(point);
        }
        if (segment.length < 2) throw new ApiError('INVALID_LINESTRING', 'Each LINESTRING must contain at least two distinct points.', 400);
        appendConnectedSegment(result, segment);
        if (result.length > MAXIMUM_ROUTE_POINTS) throw new ApiError('ROUTE_TOO_DETAILED', 'The route contains more than 20,000 points. Simplify it before uploading.', 400);
    }
    if (result.length < 2) throw new ApiError('INVALID_LINESTRING', 'The route must contain at least two distinct points.', 400);
    return result;
}

function appendConnectedSegment(result, segment) {
    if (result.length === 0) { result.push(...segment); return; }
    const last = result[result.length - 1];
    const distanceToStart = haversineMeters(last, segment[0]);
    const distanceToEnd = haversineMeters(last, segment[segment.length - 1]);
    if (Math.min(distanceToStart, distanceToEnd) > 100) throw new ApiError('DISCONNECTED_LINESTRING', 'Multiple LINESTRING rows must connect within 100 metres.', 400);
    if (distanceToEnd < distanceToStart) segment.reverse();
    result.push(...segment.slice(samePoint(last, segment[0]) ? 1 : 0));
}
