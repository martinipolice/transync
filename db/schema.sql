-- TranSync schema (SQLite). Same tables and columns as database/commutesense_schema.sql
-- in the original ASP.NET project. Timestamps are UTC ISO-8601 strings (toISOString format),
-- so string comparison orders them correctly.

PRAGMA foreign_keys = ON;

CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('PASSENGER','DRIVER','ADMIN')),
    is_authorized INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    driver_session_token TEXT NULL,
    driver_session_last_seen_at TEXT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_users_role_active ON users(role, is_active, is_authorized);

CREATE TABLE operators (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_name TEXT NOT NULL,
    operator_description TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE routes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_id INTEGER NOT NULL REFERENCES operators(id),
    route_name TEXT NOT NULL,
    route_code TEXT NOT NULL,
    route_description TEXT NOT NULL,
    direction_name TEXT NOT NULL,
    average_operating_speed_kph REAL NOT NULL DEFAULT 24.00,
    is_loop INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (route_code, direction_name)
);
CREATE INDEX idx_routes_operator_active ON routes(operator_id, is_active);

CREATE TABLE route_points (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    sequence_number INTEGER NOT NULL,
    latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    cumulative_distance_meters REAL NOT NULL CHECK (cumulative_distance_meters >= 0),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (route_id, sequence_number)
);

CREATE TABLE stops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    route_id INTEGER NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
    stop_name TEXT NOT NULL,
    sequence_number INTEGER NOT NULL,
    latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    route_distance_meters REAL NOT NULL CHECK (route_distance_meters >= 0),
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (route_id, sequence_number)
);
CREATE INDEX idx_stops_route_distance ON stops(route_id, route_distance_meters);

CREATE TABLE vehicles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    route_id INTEGER NOT NULL REFERENCES routes(id),
    driver_user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
    vehicle_name TEXT NOT NULL,
    plate_number TEXT NOT NULL UNIQUE,
    seating_capacity INTEGER NOT NULL CHECK (seating_capacity >= 0),
    standing_capacity INTEGER NOT NULL CHECK (standing_capacity >= 0),
    seated_passenger_count INTEGER NOT NULL DEFAULT 0,
    standing_passenger_count INTEGER NOT NULL DEFAULT 0,
    is_transmitting INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'OFFLINE' CHECK (status IN ('OFFLINE','ACTIVE','PAUSED')),
    raw_latitude REAL NULL CHECK (raw_latitude IS NULL OR raw_latitude BETWEEN -90 AND 90),
    raw_longitude REAL NULL CHECK (raw_longitude IS NULL OR raw_longitude BETWEEN -180 AND 180),
    snapped_latitude REAL NULL CHECK (snapped_latitude IS NULL OR snapped_latitude BETWEEN -90 AND 90),
    snapped_longitude REAL NULL CHECK (snapped_longitude IS NULL OR snapped_longitude BETWEEN -180 AND 180),
    snap_segment_index INTEGER NULL,
    snap_segment_fraction REAL NULL,
    route_distance_meters REAL NULL,
    heading REAL NULL,
    reported_speed_kph REAL NULL,
    calculated_speed_kph REAL NULL,
    smoothed_speed_kph REAL NULL,
    location_accuracy_meters REAL NULL,
    last_seen_at TEXT NULL,
    location_accepted_at TEXT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CHECK (seated_passenger_count <= seating_capacity AND standing_passenger_count <= standing_capacity)
);
CREATE INDEX idx_vehicle_active ON vehicles(is_transmitting, status, last_seen_at);
CREATE INDEX idx_vehicle_route ON vehicles(route_id);

CREATE TABLE hail_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_token TEXT NOT NULL UNIQUE,
    passenger_user_id INTEGER NOT NULL REFERENCES users(id),
    vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
    route_id INTEGER NOT NULL REFERENCES routes(id),
    raw_pickup_latitude REAL NOT NULL CHECK (raw_pickup_latitude BETWEEN -90 AND 90),
    raw_pickup_longitude REAL NOT NULL CHECK (raw_pickup_longitude BETWEEN -180 AND 180),
    snapped_pickup_latitude REAL NOT NULL CHECK (snapped_pickup_latitude BETWEEN -90 AND 90),
    snapped_pickup_longitude REAL NOT NULL CHECK (snapped_pickup_longitude BETWEEN -180 AND 180),
    snap_segment_index INTEGER NOT NULL,
    snap_segment_fraction REAL NOT NULL,
    pickup_route_distance_meters REAL NOT NULL,
    distance_from_route_meters REAL NOT NULL,
    nearest_stop_id INTEGER NULL REFERENCES stops(id),
    occupancy_state_at_request TEXT NOT NULL CHECK (occupancy_state_at_request IN ('SEATS_AVAILABLE','STANDING_ONLY','FULL')),
    standing_only_confirmed INTEGER NOT NULL DEFAULT 0,
    reservation_type TEXT NOT NULL DEFAULT 'NONE' CHECK (reservation_type IN ('SEATED','STANDING','NONE')),
    reserved_passenger_slots INTEGER NOT NULL DEFAULT 0 CHECK (reserved_passenger_slots <= 1),
    reservation_expires_at TEXT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','DECLINED','BOARDED','CANCELLED','EXPIRED')),
    driver_response TEXT NULL,
    response_reason TEXT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    responded_at TEXT NULL,
    boarded_at TEXT NULL,
    expired_at TEXT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- Replaces the MySQL generated column active_passenger_user_id: one active hail per passenger.
CREATE UNIQUE INDEX uq_hail_one_active_per_passenger ON hail_requests(passenger_user_id) WHERE status IN ('PENDING','ACCEPTED');
CREATE INDEX idx_hail_passenger_status ON hail_requests(passenger_user_id, status);
CREATE INDEX idx_hail_vehicle_status ON hail_requests(vehicle_id, status);
CREATE INDEX idx_hail_vehicle_reservation ON hail_requests(vehicle_id, status, reservation_expires_at);
CREATE INDEX idx_hail_route ON hail_requests(route_id);
CREATE INDEX idx_hail_nearest_stop ON hail_requests(nearest_stop_id);
