(function () {
    'use strict';
    var root = document.querySelector('[data-driver-dashboard]');
    if (!root || !window.L) return;

    var map = L.map('driverMap', { zoomControl: false }).setView([14.5491, 121.0410], 14);
    L.control.zoom({ position: 'bottomleft' }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    var routeLayer = L.layerGroup().addTo(map);
    var vehicleLayer = L.layerGroup().addTo(map);
    var pickupLayer = L.layerGroup().addTo(map);
    var vehicleMarker;
    var watchId = null;
    var locationBusy = false;
    var stateBusy = false;
    var hailsBusy = false;
    var lastUpload = 0;
    var stateTimer;
    var hailsTimer;
    var declineHailId;
    var switchElement = document.getElementById('transmissionSwitch');

    initialize();

    async function initialize() {
        try {
            var values = await Promise.all([
                CommuteSenseApi.request('GetRoute'),
                CommuteSenseApi.request('GetDriverState'),
                CommuteSenseApi.request('GetDriverHails')
            ]);
            renderRoute(values[0]);
            renderState(values[1]);
            renderHails(values[2]);
            if (values[1].isTransmitting) startWatch(false);
        } catch (error) {
            CommuteSenseUI.snackbar(error.message || 'The dashboard could not load.', { critical: true, actionText: 'Retry', onAction: function () { location.reload(); } });
        }
        stateTimer = setInterval(pollState, 4000);
        hailsTimer = setInterval(pollHails, 4000);
    }

    function renderRoute(route) {
        routeLayer.clearLayers();
        var coordinates = (route.points || []).map(function (point) { return [point.latitude, point.longitude]; });
        if (!coordinates.length) return;
        L.polyline(coordinates, { className: 'route-line-edge', color: '#ffffff', opacity: .9, weight: 10, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
        L.polyline(coordinates, { className: 'route-line-core', color: '#405f91', weight: 5, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
        (route.stops || []).forEach(function (stop) {
            L.circleMarker([stop.latitude, stop.longitude], { className: 'route-stop-marker', radius: 8, color: '#fff', weight: 3, fillColor: '#405f91', fillOpacity: 1 }).addTo(routeLayer).bindTooltip(stop.stopName);
        });
        map.fitBounds(L.latLngBounds(coordinates), { padding: [36, 36], maxZoom: 15 });
    }

    async function pollState() {
        if (stateBusy) return;
        stateBusy = true;
        try { renderState(await CommuteSenseApi.request('GetDriverState')); }
        catch (error) { if (error.status === 401) location.href = '/driver-login'; else CommuteSenseUI.snackbar('Trip state refresh failed.'); }
        finally { stateBusy = false; }
    }

    function renderState(state) {
        if (document.activeElement !== switchElement) switchElement.checked = !!state.isTransmitting;
        text('driverSpeed', state.speedKph == null ? '\u2014' : Math.round(state.speedKph) + ' km/h');
        text('driverEta', state.etaToNextStopText || '\u2014');
        text('nextStopChip', 'Next stop: ' + (state.nextStopName || '\u2014'));
        text('rawCoordinates', coordinates(state.rawLatitude, state.rawLongitude));
        text('snappedCoordinates', coordinates(state.snappedLatitude, state.snappedLongitude));
        text('driverSeated', state.seatedPassengerCount + ' / ' + state.seatingCapacity);
        text('driverStanding', state.standingPassengerCount + ' / ' + state.standingCapacity);
        var status = occupancyPresentation(state.occupancyState);
        var chip = document.getElementById('driverOccupancy'); chip.className = 'md-status-chip ' + status.className; chip.textContent = status.label;
        var vehicleStatus = document.getElementById('driverVehicleStatus');
        if (state.status === 'ACTIVE' && state.isTransmitting) { vehicleStatus.className = 'md-status-chip available'; vehicleStatus.innerHTML = '<span class="material-symbols-rounded" aria-hidden="true">sensors</span> Live'; }
        else { vehicleStatus.className = 'md-status-chip neutral'; vehicleStatus.innerHTML = '<span class="material-symbols-rounded" aria-hidden="true">pause_circle</span> Paused'; }
        if (state.snappedLatitude != null && state.snappedLongitude != null) {
            if (!vehicleMarker) {
                vehicleMarker = L.marker([state.snappedLatitude, state.snappedLongitude], { icon: busIcon(), title: 'Your route-snapped vehicle position' }).addTo(vehicleLayer);
            } else vehicleMarker.setLatLng([state.snappedLatitude, state.snappedLongitude]);
        }
    }

    switchElement.addEventListener('change', async function () {
        switchElement.disabled = true;
        var enabled = switchElement.checked;
        var serverEnabled = false;
        try {
            if (enabled) {
                switchElement.checked = false;
                setGpsState('starting', 'Getting a fresh GPS fix', 'Allow precise location access. Transmission starts after real coordinates are captured.');
                var position = await getFreshPosition();
                await CommuteSenseApi.post('SetTransmissionStatus', { enabled: true });
                serverEnabled = true;
                switchElement.checked = true;
                await transmitPosition(position, true);
                startWatch(false);
                CommuteSenseUI.snackbar('GPS transmission enabled with a fresh location fix.');
            } else {
                stopWatch();
                await CommuteSenseApi.post('SetTransmissionStatus', { enabled: false });
                CommuteSenseUI.snackbar('GPS transmission disabled.');
            }
        } catch (error) {
            if (serverEnabled) CommuteSenseApi.post('SetTransmissionStatus', { enabled: false }).catch(function () {});
            if (watchId !== null) navigator.geolocation.clearWatch(watchId);
            watchId = null;
            switchElement.checked = false;
            setGpsState('error', 'GPS did not start', error.message || 'A fresh location could not be captured.');
            CommuteSenseUI.snackbar(error.message, { critical: true });
        } finally { switchElement.disabled = false; }
    });

    function getFreshPosition() {
        return new Promise(function (resolve, reject) {
            if (!window.isSecureContext) { reject(new Error('GPS requires HTTPS or localhost. Open this page over a secure connection.')); return; }
            if (!navigator.geolocation) { reject(new Error('This browser does not provide geolocation.')); return; }
            navigator.geolocation.getCurrentPosition(resolve, function (error) { reject(new Error(locationErrorMessage(error))); }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
        });
    }

    function startWatch(showStarting) {
        if (watchId !== null) return;
        if (!window.isSecureContext || !navigator.geolocation) { switchElement.checked = false; setGpsState('error', 'GPS unavailable', 'Use a browser with location services over HTTPS or localhost.'); return; }
        if (showStarting) setGpsState('starting', 'Waiting for GPS', 'Keep this page open while driving.');
        watchId = navigator.geolocation.watchPosition(receivePosition, locationError, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    }

    function stopWatch() {
        if (watchId !== null) navigator.geolocation.clearWatch(watchId);
        watchId = null;
        setGpsState('paused', 'GPS paused', 'Your location is not being transmitted.');
    }

    async function receivePosition(position) {
        if (Date.now() - Number(position.timestamp) > 20000) return;
        await transmitPosition(position, false);
    }

    async function transmitPosition(position, force) {
        if (locationBusy || (!force && Date.now() - lastUpload < 3500) || !switchElement.checked) return;
        locationBusy = true; lastUpload = Date.now();
        setGpsState('active', 'GPS active', 'Sending fresh high-accuracy coordinates every few seconds.');
        try {
            // These values come only from the browser's fresh device GPS callback.
            var data = await CommuteSenseApi.post('UpdateDriverLocation', {
                latitude: position.coords.latitude,
                longitude: position.coords.longitude,
                accuracy: position.coords.accuracy,
                heading: position.coords.heading,
                speed: position.coords.speed,
                clientTimestamp: new Date(position.timestamp).toISOString()
            });
            if (data.locationSource !== 'DEVICE_GPS') throw new Error('The server did not confirm a device GPS update.');
            if (data.sampleFiltered) setGpsState('active', 'GPS active', 'A noisy GPS fix was filtered; holding the last verified route position.');
            text('rawCoordinates', coordinates(data.rawLatitude, data.rawLongitude));
            text('snappedCoordinates', coordinates(data.mapLatitude, data.mapLongitude));
            if (data.speedKph != null) text('driverSpeed', Math.round(data.speedKph) + ' km/h');
            // Never render the raw GPS point as the bus marker; the API map point is route-snapped.
            if (!vehicleMarker) vehicleMarker = L.marker([data.mapLatitude, data.mapLongitude], { icon: busIcon(), title: 'Your route-snapped vehicle position' }).addTo(vehicleLayer);
            else vehicleMarker.setLatLng([data.mapLatitude, data.mapLongitude]);
        } catch (error) {
            var transmissionStopped = error.code === 'TRANSMISSION_DISABLED' || error.code === 'DRIVER_TOO_FAR_FROM_ROUTE';
            setGpsState(transmissionStopped ? 'paused' : 'error', transmissionStopped ? 'GPS transmission paused' : 'Location not sent', error.message);
            if (transmissionStopped) { switchElement.checked = false; stopWatch(); }
            if (force) throw error;
        } finally { locationBusy = false; }
    }

    function locationError(error) {
        var message = locationErrorMessage(error);
        if (error.code === 1) { switchElement.checked = false; CommuteSenseApi.post('SetTransmissionStatus', { enabled: false }).catch(function () {}); stopWatch(); }
        setGpsState('error', 'GPS needs attention', message);
        CommuteSenseUI.snackbar(message, { critical: true });
    }

    function locationErrorMessage(error) {
        return error.code === 1 ? 'Location permission was denied. Enable precise location in browser settings.' : error.code === 2 ? 'No fresh GPS position is currently available.' : 'The GPS request timed out before a fresh fix was captured.';
    }

    function setGpsState(kind, title, detail) {
        var card = document.getElementById('gpsCard');
        card.classList.toggle('active', kind === 'active'); card.classList.toggle('error', kind === 'error');
        text('gpsStateTitle', title); text('gpsStateDetail', detail);
        text('gpsStateIcon', kind === 'active' ? 'my_location' : kind === 'error' ? 'location_off' : kind === 'starting' ? 'progress_activity' : 'location_disabled');
        card.title = title + '. ' + detail;
        switchElement.setAttribute('aria-label', kind === 'active' ? 'Disable GPS transmission' : 'Enable GPS transmission. ' + title + '. ' + detail);
    }

    document.querySelectorAll('[data-count-operation]').forEach(function (button) {
        button.addEventListener('click', async function () {
            var buttons = document.querySelectorAll('[data-count-operation]'); buttons.forEach(function (item) { item.disabled = true; });
            try {
                await CommuteSenseApi.post('UpdatePassengerCount', { operation: button.dataset.countOperation });
                CommuteSenseUI.snackbar(button.dataset.countOperation === 'BOARD' ? 'Walk-in passenger boarded.' : 'Passenger alighted.');
                await pollState();
            } catch (error) { CommuteSenseUI.snackbar(error.message, { critical: true }); }
            finally { buttons.forEach(function (item) { item.disabled = false; }); }
        });
    });

    async function pollHails() {
        if (hailsBusy) return;
        hailsBusy = true;
        try { renderHails(await CommuteSenseApi.request('GetDriverHails')); }
        catch (error) { CommuteSenseUI.snackbar('Hail request refresh failed.'); }
        finally { hailsBusy = false; }
    }

    function renderHails(data) {
        renderHailList(document.getElementById('pendingHails'), data.pending || [], false);
        renderHailList(document.getElementById('acceptedHails'), data.accepted || [], true);
        text('pendingBadge', (data.pending || []).length);
        pickupLayer.clearLayers();
        (data.pending || []).concat(data.accepted || []).forEach(function (hail) {
            var isAccepted = hail.status === 'ACCEPTED';
            var icon = L.divIcon({ className: '', html: '<div class="private-marker"><span class="material-symbols-rounded">' + (isAccepted ? 'lock' : 'hail') + '</span></div>', iconSize: [46, 46], iconAnchor: [12, 42] });
            L.marker([hail.pickupLatitude, hail.pickupLongitude], { icon: icon, title: isAccepted ? 'Accepted private pickup' : 'Pending hail pickup' }).addTo(pickupLayer).bindTooltip(hail.passengerName + ' \u00b7 ' + hail.etaToPickupText);
        });
    }

    function renderHailList(container, hails, accepted) {
        container.replaceChildren();
        if (!hails.length) {
            var empty = el('div', 'empty-inline'); empty.appendChild(el('span', 'material-symbols-rounded', accepted ? 'where_to_vote' : 'hail')); empty.appendChild(el('span', '', accepted ? 'No accepted private pickups.' : 'No pending hail requests.')); container.appendChild(empty); return;
        }
        hails.forEach(function (hail) { container.appendChild(hailCard(hail, accepted)); });
    }

    function hailCard(hail, accepted) {
        var card = el('article', 'hail-request-card' + (accepted ? ' accepted' : ''));
        var head = el('div', 'request-head');
        var title = el('div'); title.appendChild(el('p', 'eyebrow', accepted ? 'Private pickup' : 'New request')); title.appendChild(el('h3', '', hail.passengerName)); head.appendChild(title);
        head.appendChild(el('span', 'md-status-chip ' + (accepted ? 'accepted' : 'pending'), accepted ? '\u2713 Accepted' : '\u231b Pending')); card.appendChild(head);
        card.appendChild(el('p', 'request-meta', 'Near ' + (hail.nearestStopName || 'the route') + ' \u00b7 ETA ' + hail.etaToPickupText));
        card.appendChild(el('p', 'request-meta', hail.standingOnlyConfirmed ? 'Standing travel confirmed' : 'Seat expected if available'));
        var actions = el('div', 'request-actions');
        var view = button('md-tonal-button', 'map', 'View on map'); view.addEventListener('click', function () { map.flyTo([hail.pickupLatitude, hail.pickupLongitude], 17); }); actions.appendChild(view);
        if (accepted) {
            var boarded = button('md-filled-button', 'how_to_reg', 'Mark as boarded'); boarded.addEventListener('click', function () { boardHail(hail.hailId, boarded); }); actions.appendChild(boarded);
        } else {
            var decline = button('md-outlined-button', 'close', 'Decline'); decline.addEventListener('click', function () { declineHailId = hail.hailId; document.getElementById('declineReason').value = ''; CommuteSenseUI.openDialog(document.getElementById('declineDialog')); }); actions.appendChild(decline);
            var accept = button('md-filled-button', 'check', 'Accept'); accept.addEventListener('click', function () { decide(hail.hailId, 'ACCEPT', '', accept); }); actions.appendChild(accept);
        }
        card.appendChild(actions); return card;
    }

    async function decide(hailId, decision, reason, trigger) {
        trigger.disabled = true;
        try {
            await CommuteSenseApi.post('DecideHail', { hailId: hailId, decision: decision, reason: reason });
            CommuteSenseUI.snackbar(decision === 'ACCEPT' ? 'Hail accepted. Capacity is reserved.' : 'Hail declined.');
            await Promise.all([pollHails(), pollState()]);
        } catch (error) { CommuteSenseUI.snackbar(error.message, { critical: true }); }
        finally { trigger.disabled = false; }
    }

    document.getElementById('confirmDecline').addEventListener('click', function () {
        var button = this; var reason = document.getElementById('declineReason').value;
        CommuteSenseUI.closeDialog(document.getElementById('declineDialog'));
        decide(declineHailId, 'DECLINE', reason, button);
    });

    async function boardHail(hailId, trigger) {
        trigger.disabled = true;
        try {
            await CommuteSenseApi.post('BoardHail', { hailId: hailId });
            CommuteSenseUI.snackbar('Boarding recorded. Passenger count updated.');
            await Promise.all([pollHails(), pollState()]);
        } catch (error) { CommuteSenseUI.snackbar(error.message, { critical: true }); }
        finally { trigger.disabled = false; }
    }

    window.addEventListener('online', function () { pollState(); pollHails(); });
    window.addEventListener('pagehide', function () { clearInterval(stateTimer); clearInterval(hailsTimer); if (watchId !== null) navigator.geolocation.clearWatch(watchId); });
    window.addEventListener('resize', function () { map.invalidateSize(); });

    function occupancyPresentation(value) { if (value === 'FULL') return { className: 'full', label: '\u2715 Full' }; if (value === 'STANDING_ONLY') return { className: 'standing', label: '\u2195 Standing only' }; return { className: 'available', label: '\u2713 Seats available' }; }
    function busIcon() { return L.divIcon({ className: '', html: '<div class="vehicle-map-marker selected"><span class="material-symbols-rounded">directions_bus</span></div>', iconSize: [48, 48], iconAnchor: [24, 43] }); }
    function coordinates(latitude, longitude) { return latitude == null || longitude == null ? '\u2014' : Number(latitude).toFixed(5) + ', ' + Number(longitude).toFixed(5); }
    function button(className, icon, label) { var node = el('button', className); node.type = 'button'; var symbol = el('span', 'material-symbols-rounded', icon); symbol.setAttribute('aria-hidden', 'true'); node.appendChild(symbol); node.appendChild(document.createTextNode(label)); return node; }
    function el(tag, className, value) { var node = document.createElement(tag); if (className) node.className = className; if (value != null) node.textContent = value; return node; }
    function text(id, value) { document.getElementById(id).textContent = value == null ? '' : String(value); }
}());
