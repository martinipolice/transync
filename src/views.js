import * as auth from './auth.js';

// HTML ported from Site.Master and the .aspx pages. Markup and class names are unchanged so
// the original CSS and scripts apply as-is.

const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => escapeMap[ch]);

const LEAFLET_CSS = '<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />';
const LEAFLET_JS = '<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>';
const icon = name => `<span class="material-symbols-rounded" aria-hidden="true">${name}</span>`;

function layout(session, { title, head = '', body, scripts = '' }) {
    const signedIn = auth.isAuthenticated(session);
    const hailsLink = auth.requireRole(session, 'PASSENGER')
        ? `<a href="/my-hails" class="md-icon-button nav-hails" aria-label="My hail requests">${icon('hail')}</a>` : '';
    const adminLink = auth.requireRole(session, 'ADMIN')
        ? `<a href="/admin" class="md-icon-button" aria-label="Admin panel" title="Admin panel">${icon('admin_panel_settings')}</a>` : '';
    const account = signedIn
        ? `<span class="account-name">${escapeHtml(session.get('fullName'))}</span><a class="md-tonal-button compact-action" href="/logout">${icon('logout')} Sign out</a>`
        : `<a class="md-tonal-button compact-action" href="/login">${icon('person')} Sign in</a>`;
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#405F91" />
    <title>${escapeHtml(title)} &middot; TranSync</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
    <link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..48,400,0,0&family=Roboto:wght@400;500;700&display=swap" rel="stylesheet" />
    <link rel="stylesheet" href="/Content/commutesense-theme.css" />
    <link rel="stylesheet" href="/Content/commutesense-components.css" />
    <link rel="stylesheet" href="/Content/commutesense-layout.css" />
    <script src="/Scripts/theme-controller.js"></script>
    ${head}
</head>
<body>
    <header class="top-app-bar">
        <a class="brand" href="/" aria-label="TranSync map">
            <span class="brand-mark material-symbols-rounded" aria-hidden="true">directions_bus</span>
            <span><strong>TranSync</strong><small>Move with confidence</small></span>
        </a>
        <nav class="app-actions" aria-label="Account navigation">
            ${hailsLink}${adminLink}
            <button type="button" class="md-icon-button" data-theme-toggle aria-label="Change color theme" title="Change theme">${icon('brightness_auto')}</button>
            ${account}
        </nav>
    </header>
    <div id="offlineBanner" class="offline-banner" role="status" hidden>${icon('cloud_off')} Internet unavailable. Local live data remains available; basemap tiles may not refresh.</div>
    <main id="mainContent">
${body}
    </main>
    <div id="snackbar" class="md-snackbar" role="status" aria-live="polite" aria-atomic="true" hidden><span data-snackbar-text></span><button type="button" class="md-text-button" data-snackbar-action hidden>Retry</button></div>
    <script src="/Scripts/material-components.js"></script>
    ${scripts}
</body>
</html>`;
}

const errorPanel = message => message ? `<div class="error-container" role="alert">${icon('error')}${escapeHtml(message)}</div>` : '';
const passwordField = (label, autocomplete, name = 'password') =>
    `<div class="md-field password-field"><input id="${name}" name="${name}" type="password" autocomplete="${autocomplete}" required /><label for="${name}">${label}</label><button type="button" class="md-icon-button password-toggle" aria-label="Show password"><span class="material-symbols-rounded">visibility</span></button></div>`;
const emailField = (label, value) =>
    `<div class="md-field"><input id="email" name="email" type="email" autocomplete="email" maxlength="254" required value="${escapeHtml(value)}" /><label for="email">${label}</label></div>`;

function authPage(session, { title, iconName, eyebrow, heading, supporting, error, fields, button, alternate = '' }) {
    return layout(session, {
        title,
        body: `    <section class="auth-shell">
        <form class="auth-card elevated-card" method="post">
            <div class="auth-icon material-symbols-rounded" aria-hidden="true">${iconName}</div>
            <p class="eyebrow">${eyebrow}</p><h1>${heading}</h1><p class="supporting">${supporting}</p>
            ${errorPanel(error)}
            ${fields}
            <button type="submit" class="md-filled-button full-width">${button}</button>
            ${alternate}
        </form>
    </section>`
    });
}

export const passengerLogin = (session, { error, email } = {}) => authPage(session, {
    title: 'Passenger sign in', iconName: 'person_pin_circle', eyebrow: 'Passenger account', heading: 'Welcome back',
    supporting: 'Sign in to hail a vehicle and follow your private pickup.', error,
    fields: emailField('Email address', email) + passwordField('Password', 'current-password'),
    button: 'Sign in',
    alternate: '<p class="auth-alternate">New to TranSync? <a class="md-text-button" href="/register">Create account</a></p>'
});

export const passengerRegister = (session, { error, fullName, email } = {}) => authPage(session, {
    title: 'Create passenger account', iconName: 'person_add', eyebrow: 'Passenger account', heading: 'Join TranSync',
    supporting: 'Your location is requested only when you choose to hail.', error,
    fields: `<div class="md-field"><input id="fullName" name="fullName" autocomplete="name" maxlength="100" required value="${escapeHtml(fullName)}" /><label for="fullName">Full name</label></div>` +
        emailField('Email address', email) +
        passwordField('Password', 'new-password') + '<small class="field-helper">Use at least 10 characters.</small>' +
        '<div class="md-field"><input id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" required /><label for="confirmPassword">Confirm password</label></div>',
    button: 'Create account',
    alternate: '<p class="auth-alternate">Already registered? <a class="md-text-button" href="/login">Sign in instead</a></p>'
});

export const driverLogin = (session, { error, email } = {}) => authPage(session, {
    title: 'Driver sign in', iconName: 'badge', eyebrow: 'Authorized drivers', heading: 'Start your route',
    supporting: 'Only authorized, active drivers with an assigned vehicle can sign in.', error,
    fields: emailField('Driver email', email) + passwordField('Password', 'current-password'),
    button: 'Sign in as driver'
});

export const adminLogin = (session, { error, email } = {}) => authPage(session, {
    title: 'Admin sign in', iconName: 'admin_panel_settings', eyebrow: 'Administration', heading: 'Manage TranSync',
    supporting: 'Sign in with an active administrator account to manage routes, stops, accounts, and vehicles.', error,
    fields: emailField('Admin email', email) + passwordField('Password', 'current-password'),
    button: 'Sign in as administrator'
});

export const publicMap = session => layout(session, {
    title: 'Live map',
    head: LEAFLET_CSS,
    body: `    <section class="passenger-map-shell" data-passenger-map>
        <div id="passengerMap" class="map-canvas" aria-label="Live route and vehicle map"></div>
        <div class="map-progress md-linear-progress" data-map-progress aria-label="Loading map"><span></span></div>
        <div class="map-status-row">
            <label class="map-route-picker" for="routeSelect">
                ${icon('route')}
                <span class="sr-only">Displayed route</span>
                <select id="routeSelect" aria-label="Displayed route"><option value="">Loading routes&hellip;</option></select>
                <span class="material-symbols-rounded route-picker-arrow" aria-hidden="true">arrow_drop_down</span>
            </label>
            <span class="md-chip" id="vehicleCountChip">${icon('directions_bus')}<span>Loading vehicles&hellip;</span></span>
            <button type="button" class="md-icon-button map-locate" id="locateMe" aria-label="Show my location">${icon('my_location')}</button>
        </div>
        <aside class="vehicle-panel filled-card" id="vehiclePanel" aria-live="polite" hidden>
            <div class="panel-handle" aria-hidden="true"></div>
            <button type="button" class="md-icon-button details-close" id="closeMapDetails" aria-label="Close map details">${icon('close')}</button>
            <div id="vehicleDetails" hidden>
                <div class="card-title-row">
                    <div><p class="eyebrow" id="operatorName"></p><h1 id="vehicleName"></h1><p id="plateNumber" class="supporting"></p></div>
                    <span class="md-status-chip" id="occupancyChip"></span>
                </div>
                <p id="routeDescription" class="route-description"></p>
                <div class="metric-grid compact">
                    <div class="metric">${icon('speed')}<strong id="speedValue">&mdash;</strong><small>Speed</small></div>
                    <div class="metric">${icon('schedule')}<strong id="etaValue">&mdash;</strong><small id="nextStopValue">Next stop</small></div>
                </div>
                <div class="capacity-bars" aria-label="Vehicle capacity">
                    <div><span><b>Seated</b><output id="seatedValue">0 / 0</output></span><progress id="seatedProgress" max="1" value="0"></progress></div>
                    <div><span><b>Standing</b><output id="standingValue">0 / 0</output></span><progress id="standingProgress" max="1" value="0"></progress></div>
                </div>
                <p class="supporting freshness" id="freshness"></p>
                <div id="hailReason" class="state-note"></div>
                <a class="md-text-button" href="/login" id="loginToHail">Sign in to hail</a>
                <button type="button" class="md-filled-button full-width" id="hailButton">${icon('hail')} Hail this vehicle</button>
            </div>
            <div id="stopDetails" hidden>
                <div class="card-title-row">
                    <div><p class="eyebrow" id="stopRouteName"></p><h1 id="selectedStopName"></h1><p id="stopSequence" class="supporting"></p></div>
                    <span class="md-status-chip neutral">${icon('directions_bus')}<span id="stopVehicleCount">0 live</span></span>
                </div>
                <p id="stopRouteDescription" class="route-description"></p>
                <div class="stop-eta-summary">
                    ${icon('schedule')}
                    <div><small>Next vehicle ETA</small><strong id="stopEtaValue">ETA unavailable</strong><p id="stopEtaReason">No active vehicle on this route.</p></div>
                </div>
                <div class="stop-arrivals" id="stopArrivals" aria-label="Approaching vehicles"></div>
            </div>
            <div id="privatePickup" class="private-pickup" hidden>
                ${icon('lock')}
                <div><strong>Your private pickup</strong><p id="privatePickupDetail"></p></div>
            </div>
        </aside>
        <button type="button" class="md-extended-fab" id="hailFab" hidden>${icon('hail')} Hail this vehicle</button>
    </section>
    <div class="md-dialog-backdrop" id="standingDialog" hidden>
        <section class="md-dialog" role="dialog" aria-modal="true" aria-labelledby="standingTitle">
            <span class="dialog-icon material-symbols-rounded" aria-hidden="true">airline_seat_flat</span>
            <h2 id="standingTitle">Standing space only</h2>
            <p>All seats are currently occupied or reserved. Confirm that you are willing and able to stand for this trip.</p>
            <div class="dialog-actions"><button type="button" class="md-text-button" data-dialog-cancel>Cancel</button><button type="button" class="md-filled-button" id="confirmStanding">Continue and hail</button></div>
        </section>
    </div>`,
    scripts: `${LEAFLET_JS}<script src="/Scripts/shared-ajax.js"></script><script src="/Scripts/passenger-map.js"></script>`
});

export const passengerHails = session => layout(session, {
    title: 'My hail requests',
    body: `    <section class="page-container hails-page" data-passenger-hails>
        <header class="page-heading"><div><p class="eyebrow">Passenger</p><h1>My hail requests</h1><p>Track current pickups and review previous requests.</p></div><a class="md-tonal-button" href="/">${icon('map')} Return to map</a></header>
        <div class="md-linear-progress" id="hailsProgress"><span></span></div>
        <div id="currentPickup" class="private-summary filled-card" hidden>
            <span class="private-icon material-symbols-rounded" aria-hidden="true">lock</span><div><p class="eyebrow">Visible only to you and your driver</p><h2>Your private pickup is active</h2><p id="currentPickupText"></p></div>
        </div>
        <div id="hailsError" class="error-container" hidden>${icon('cloud_off')}<div><strong>Couldn’t load hail requests</strong><p>Check your connection and try again.</p><button type="button" class="md-tonal-button" id="retryHails">Retry</button></div></div>
        <div id="hailsList" class="hail-history-list" aria-live="polite">
            <div class="skeleton-card"></div><div class="skeleton-card"></div>
        </div>
        <div id="hailsEmpty" class="empty-state filled-card" hidden><span class="empty-icon material-symbols-rounded" aria-hidden="true">waving_hand</span><h2>No hail requests yet</h2><p>Open the live map, select a vehicle, and hail when you’re near its route.</p><a class="md-filled-button" href="/">Open live map</a></div>
    </section>
    <div class="md-dialog-backdrop" id="cancelDialog" hidden><section class="md-dialog" role="dialog" aria-modal="true" aria-labelledby="cancelTitle"><span class="dialog-icon material-symbols-rounded" aria-hidden="true">cancel</span><h2 id="cancelTitle">Cancel this hail?</h2><p>The driver will no longer see your request, and any space held for you is released.</p><div class="dialog-actions"><button type="button" class="md-text-button" data-dialog-cancel>Keep request</button><button type="button" class="md-outlined-button" id="confirmCancel">Cancel request</button></div></section></div>`,
    scripts: '<script src="/Scripts/shared-ajax.js"></script><script src="/Scripts/passenger-hails.js"></script>'
});

// vehicle: { operatorName, vehicleName, plateNumber, routeName, routeCode, routeDescription }
export const driverDashboard = (session, vehicle) => layout(session, {
    title: 'Driver dashboard',
    head: LEAFLET_CSS,
    body: `    <section class="driver-shell" data-driver-dashboard>
        <div class="driver-glance-grid">
            <header class="driver-hero filled-card">
                <div class="driver-route-copy"><p class="eyebrow">${escapeHtml(vehicle.operatorName)}</p><h1>${escapeHtml(vehicle.vehicleName)}</h1><p><span class="plate">${escapeHtml(vehicle.plateNumber)}</span> &middot; ${escapeHtml(`${vehicle.routeName} - ${vehicle.routeCode}`)}</p><p class="supporting">${escapeHtml(vehicle.routeDescription)}</p><span class="md-status-chip neutral" id="driverVehicleStatus">${icon('pause_circle')} Paused</span></div>
                <div class="driver-gps-control" id="gpsCard" title="GPS paused. Your location is not being transmitted.">
                    <label class="md-switch"><input type="checkbox" id="transmissionSwitch" aria-label="Enable GPS transmission" /><span aria-hidden="true"></span></label>
                    <strong class="sr-only" id="gpsStateTitle">GPS paused</strong><span class="sr-only" id="gpsStateDetail">Your location is not being transmitted.</span><span class="sr-only material-symbols-rounded" id="gpsStateIcon" aria-hidden="true">location_disabled</span>
                </div>
            </header>
            <article class="capacity-card elevated-card">
                <div class="section-title"><div><p class="eyebrow">On board</p><h2>Passenger capacity</h2></div><span class="md-status-chip" id="driverOccupancy">Loading</span></div>
                <div class="count-container"><div>${icon('airline_seat_recline_normal')}<span><small>Seated</small><strong id="driverSeated">&mdash;</strong></span></div><div>${icon('airline_seat_flat')}<span><small>Standing</small><strong id="driverStanding">&mdash;</strong></span></div></div>
                <div class="passenger-stepper" aria-label="Change onboard passenger count"><button type="button" class="passenger-step-button subtract" data-count-operation="ALIGHT" aria-label="Alight one passenger" title="Alight one passenger">&minus;</button><button type="button" class="passenger-step-button add" data-count-operation="BOARD" aria-label="Board one walk-in passenger" title="Board one walk-in passenger">+</button></div>
                <p class="field-helper">Walk-ins can&#39;t consume reserved space. Alighting removes standing passengers first.</p>
            </article>
            <article class="driver-requests-card elevated-card" aria-labelledby="passengerRequestsTitle">
                <div class="section-title"><div><p class="eyebrow">Passenger requests</p><h2 id="passengerRequestsTitle">Hails and pickups</h2></div><span class="md-badge" id="pendingBadge">0</span></div>
                <section class="hail-section"><div class="subsection-title">${icon('hail')}<h3>Pending hails</h3></div><div id="pendingHails" class="hail-list"><div class="skeleton-card"></div></div></section>
                <section class="hail-section"><div class="subsection-title">${icon('where_to_vote')}<h3>Accepted pickups</h3></div><div id="acceptedHails" class="hail-list"><div class="skeleton-card"></div></div></section>
            </article>
        </div>
        <div class="driver-detail-grid">
            <article class="elevated-card map-card"><div class="section-title"><div><p class="eyebrow">Live route</p><h2>Route-snapped vehicle position</h2></div><span class="md-chip" id="nextStopChip">Next stop: &mdash;</span></div><div id="driverMap" class="driver-map" aria-label="Driver route and route-snapped vehicle map"></div></article>
            <article class="filled-card trip-card"><div class="section-title"><div><p class="eyebrow">Current trip</p><h2>Route state</h2></div></div><div class="metric-grid">
                <div class="metric">${icon('speed')}<strong id="driverSpeed">&mdash;</strong><small>Current speed</small></div>
                <div class="metric">${icon('schedule')}<strong id="driverEta">&mdash;</strong><small>ETA to next stop</small></div>
                <div class="metric">${icon('gps_fixed')}<strong id="rawCoordinates">&mdash;</strong><small>Raw device GPS</small></div>
                <div class="metric">${icon('route')}<strong id="snappedCoordinates">&mdash;</strong><small>Displayed map position</small></div>
            </div></article>
        </div>
    </section>
    <div class="md-dialog-backdrop" id="declineDialog" hidden><section class="md-dialog" role="dialog" aria-modal="true" aria-labelledby="declineTitle"><span class="dialog-icon material-symbols-rounded" aria-hidden="true">do_not_disturb_on</span><h2 id="declineTitle">Decline this request?</h2><p>The passenger will be notified. You can add a brief reason.</p><div class="md-field"><input id="declineReason" maxlength="200" /><label for="declineReason">Reason (optional)</label></div><div class="dialog-actions"><button type="button" class="md-text-button" data-dialog-cancel>Cancel</button><button type="button" class="md-outlined-button" id="confirmDecline">Decline request</button></div></section></div>`,
    scripts: `${LEAFLET_JS}<script src="/Scripts/shared-ajax.js"></script><script src="/Scripts/driver-dashboard.js"></script>`
});

export const adminDashboard = session => layout(session, {
    title: 'Admin panel',
    body: `    <section class="admin-shell" data-admin-dashboard>
        <header class="admin-hero filled-card">
            <div><p class="eyebrow">Administration</p><h1>Operations panel</h1><p>Create service data and accounts. Every change is validated on the server.</p></div>
            <a class="md-tonal-button" href="/">${icon('map')} Live map</a>
        </header>

        <section class="admin-summary" aria-label="System summary">
            <article class="metric">${icon('route')}<strong id="adminRouteCount">—</strong><small>Routes</small></article>
            <article class="metric">${icon('directions_bus')}<strong id="adminVehicleCount">—</strong><small>Vehicles</small></article>
            <article class="metric">${icon('badge')}<strong id="adminDriverCount">—</strong><small>Drivers</small></article>
            <article class="metric">${icon('group')}<strong id="adminUserCount">—</strong><small>Accounts</small></article>
        </section>

        <div class="admin-action-grid">
            <article class="elevated-card admin-form-card">
                <div class="section-title"><div><p class="eyebrow">Network</p><h2>Add route</h2></div>${icon('conversion_path')}</div>
                <p class="supporting">Upload a Google My Maps CSV containing WKT <code>LINESTRING (longitude latitude, ...)</code> geometry.</p>
                <div class="admin-fields two-column">
                    <div class="md-field"><input id="routeOperator" maxlength="150" autocomplete="organization" /><label for="routeOperator">Operator name</label></div>
                    <div class="md-field"><input id="routeCode" maxlength="20" /><label for="routeCode">Route code</label></div>
                    <div class="md-field"><input id="routeName" maxlength="120" /><label for="routeName">Route name</label></div>
                    <div class="md-field"><input id="routeDirection" maxlength="100" /><label for="routeDirection">Direction</label></div>
                    <div class="md-field span-two"><textarea id="routeDescription" maxlength="600" rows="2"></textarea><label for="routeDescription">Route description</label></div>
                    <div class="md-field span-two"><textarea id="operatorDescription" maxlength="500" rows="2"></textarea><label for="operatorDescription">Operator description (for a new operator)</label></div>
                    <div class="md-field"><input id="routeSpeed" type="number" min="1" max="120" step="0.1" value="24" /><label for="routeSpeed">Average speed (km/h)</label></div>
                    <label class="admin-check"><input id="routeLoop" type="checkbox" /> Loop route</label>
                    <label class="file-picker span-two" for="routeCsv">${icon('upload_file')}<span><strong>Choose LINESTRING CSV</strong><small id="routeFileName">No file selected</small></span><input id="routeCsv" type="file" accept=".csv,text/csv" /></label>
                </div>
                <button type="button" class="md-filled-button full-width" id="addRouteButton">${icon('add_road')} Add route</button>
            </article>

            <article class="elevated-card admin-form-card">
                <div class="section-title"><div><p class="eyebrow">Network</p><h2>Add stop</h2></div>${icon('add_location_alt')}</div>
                <p class="supporting">Coordinates are snapped to the nearest point on the selected route.</p>
                <div class="md-field"><select id="stopRoute"><option value="">Choose a route</option></select><label for="stopRoute">Route</label></div>
                <div class="md-field"><input id="stopName" maxlength="140" /><label for="stopName">Stop name</label></div>
                <div class="admin-fields two-column">
                    <div class="md-field"><input id="stopLatitude" type="number" min="-90" max="90" step="0.0000001" /><label for="stopLatitude">Latitude</label></div>
                    <div class="md-field"><input id="stopLongitude" type="number" min="-180" max="180" step="0.0000001" /><label for="stopLongitude">Longitude</label></div>
                </div>
                <button type="button" class="md-filled-button full-width" id="addStopButton">${icon('add')} Add stop</button>
            </article>

            <article class="elevated-card admin-form-card">
                <div class="section-title"><div><p class="eyebrow">Access</p><h2>Add account</h2></div>${icon('manage_accounts')}</div>
                <p class="supporting">Create a passenger, authorized driver, or another administrator.</p>
                <div class="md-field"><input id="accountName" maxlength="100" autocomplete="off" /><label for="accountName">Full name</label></div>
                <div class="md-field"><input id="accountEmail" type="email" maxlength="254" autocomplete="off" /><label for="accountEmail">Email address</label></div>
                <div class="md-field"><input id="accountPassword" type="password" minlength="10" maxlength="200" autocomplete="new-password" /><label for="accountPassword">Temporary password</label></div>
                <div class="md-field"><select id="accountRole"><option value="PASSENGER">Passenger user</option><option value="DRIVER">Driver</option><option value="ADMIN">Admin user</option></select><label for="accountRole">Account role</label></div>
                <button type="button" class="md-filled-button full-width" id="addAccountButton">${icon('person_add')} Add account</button>
            </article>

            <article class="elevated-card admin-form-card">
                <div class="section-title"><div><p class="eyebrow">Fleet</p><h2>Add vehicle</h2></div>${icon('directions_bus')}</div>
                <p class="supporting">Assign one active driver and route to the new vehicle.</p>
                <div class="md-field"><select id="vehicleRoute"><option value="">Choose a route</option></select><label for="vehicleRoute">Route</label></div>
                <div class="md-field"><select id="vehicleDriver"><option value="">Choose an unassigned driver</option></select><label for="vehicleDriver">Driver</label></div>
                <div class="admin-fields two-column">
                    <div class="md-field"><input id="vehicleName" maxlength="100" /><label for="vehicleName">Vehicle name</label></div>
                    <div class="md-field"><input id="vehiclePlate" maxlength="32" /><label for="vehiclePlate">Plate number</label></div>
                    <div class="md-field"><input id="vehicleSeats" type="number" min="0" max="1000" value="20" /><label for="vehicleSeats">Seated capacity</label></div>
                    <div class="md-field"><input id="vehicleStanding" type="number" min="0" max="1000" value="10" /><label for="vehicleStanding">Standing capacity</label></div>
                </div>
                <button type="button" class="md-filled-button full-width" id="addVehicleButton">${icon('add')} Add vehicle</button>
            </article>
        </div>

        <section class="admin-inventory elevated-card">
            <div class="section-title"><div><p class="eyebrow">Current configuration</p><h2>Routes and fleet</h2></div><button type="button" class="md-icon-button" id="refreshAdminData" aria-label="Refresh admin data">${icon('refresh')}</button></div>
            <div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Route</th><th>Operator</th><th>Geometry</th><th>Stops</th><th>Status</th></tr></thead><tbody id="routeRows"><tr><td colspan="5">Loading…</td></tr></tbody></table></div>
            <div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Vehicle</th><th>Plate</th><th>Route</th><th>Driver</th><th>Capacity</th></tr></thead><tbody id="vehicleRows"><tr><td colspan="5">Loading…</td></tr></tbody></table></div>
        </section>

        <section class="admin-inventory elevated-card">
            <div class="section-title"><div><p class="eyebrow">Access directory</p><h2>Users, drivers, and admins</h2></div></div>
            <div class="admin-table-scroll"><table class="admin-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Assignment</th><th>Status</th></tr></thead><tbody id="userRows"><tr><td colspan="5">Loading…</td></tr></tbody></table></div>
        </section>
    </section>
    <div class="md-dialog-backdrop" id="deactivateDialog" hidden><section class="md-dialog" role="dialog" aria-modal="true" aria-labelledby="deactivateTitle"><span class="dialog-icon material-symbols-rounded" aria-hidden="true">block</span><h2 id="deactivateTitle">Deactivate <span id="deactivateName"></span>?</h2><p>It stops working right away: open hails are closed and any vehicle involved stops transmitting. You can activate it again later.</p><div class="dialog-actions"><button type="button" class="md-text-button" data-dialog-cancel>Keep active</button><button type="button" class="md-outlined-button" id="confirmDeactivate">Deactivate</button></div></section></div>`,
    scripts: '<script src="/Scripts/shared-ajax.js"></script><script src="/Scripts/admin-dashboard.js"></script>'
});
