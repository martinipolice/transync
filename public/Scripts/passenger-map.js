(function () {
    'use strict';
    var root = document.querySelector('[data-passenger-map]');
    if (!root || !window.L) return;

    var map = L.map('passengerMap', { zoomControl: false }).setView([14.5491, 121.0410], 14);
    L.control.zoom({ position: 'bottomleft' }).addTo(map);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors'
    }).addTo(map);

    var routeLayer = L.layerGroup().addTo(map);
    var vehicleLayer = L.layerGroup().addTo(map);
    var privateLayer = L.layerGroup().addTo(map);
    var locationLayer = L.layerGroup().addTo(map);
    var markers = {};
    var stopMarkers = {};
    var vehicles = {};
    var vehicleFeedAvailable = false;
    var selectedId = null;
    var selectedStop = null;
    var currentRoute = null;
    var session = { isAuthenticated: false, role: '' };
    var vehicleBusy = false;
    var privateBusy = false;
    var vehicleTimer;
    var privateTimer;
    var pendingToken;
    var lastPrivateStatus;
    var displayedRouteId = null;
    var routeRequestId = 0;
    var progress = document.querySelector('[data-map-progress]');
    var routeSelect = document.getElementById('routeSelect');

    initialize();

    async function initialize() {
        try {
            var requestedRouteId = Number(new URLSearchParams(window.location.search).get('routeId')) || null;
            var results = await Promise.all([
                CommuteSenseApi.request('GetRoutes'),
                CommuteSenseApi.request('GetRoute', requestedRouteId ? { query: { routeId: requestedRouteId } } : undefined),
                CommuteSenseApi.request('GetSession')
            ]);
            populateRouteSelector(results[0].routes || []);
            renderRoute(results[1]);
            session = results[2];
            try {
                var liveData = await CommuteSenseApi.request('GetActiveVehicles');
                renderVehicles(liveData.vehicles || [], true);
            } catch (liveError) {
                renderVehicles([], false);
                CommuteSenseUI.snackbar(liveError.message || 'Live vehicles are temporarily unavailable.', { actionText: 'Retry', onAction: pollVehicles });
            }
            if (session.canHail === true || (session.isAuthenticated && String(session.role).toUpperCase() === 'PASSENGER')) {
                await pollPrivateHails();
                privateTimer = window.setInterval(pollPrivateHails, 3000);
            }
        } catch (error) {
            CommuteSenseUI.snackbar(error.message || 'The live map could not be loaded.', { critical: true, actionText: 'Retry', onAction: function () { location.reload(); } });
        } finally {
            progress.hidden = true;
        }
        vehicleTimer = window.setInterval(pollVehicles, 5000);
    }

    function populateRouteSelector(routes) {
        routeSelect.replaceChildren();
        routes.forEach(function (route) {
            var option = document.createElement('option');
            option.value = route.routeId;
            option.textContent = route.routeCode + ' \u00b7 ' + route.routeName + ' \u2014 ' + route.directionName;
            routeSelect.appendChild(option);
        });
        routeSelect.disabled = routes.length < 2;
        if (!routes.length) {
            var empty = document.createElement('option'); empty.textContent = 'No active routes'; routeSelect.appendChild(empty);
        }
    }

    async function selectDisplayedRoute() {
        var routeId = Number(routeSelect.value);
        if (!routeId || routeId === displayedRouteId) return;
        var requestId = ++routeRequestId;
        routeSelect.disabled = true;
        progress.hidden = false;
        closeDetails();
        try {
            var route = await CommuteSenseApi.request('GetRoute', { query: { routeId: routeId } });
            if (requestId !== routeRequestId) return;
            renderRoute(route);
            var url = new URL(window.location.href); url.searchParams.set('routeId', route.routeId); window.history.replaceState(null, '', url);
        } catch (error) {
            routeSelect.value = displayedRouteId || '';
            CommuteSenseUI.snackbar(error.message || 'The selected route could not be displayed.', { critical: true });
        } finally {
            routeSelect.disabled = routeSelect.options.length < 2;
            progress.hidden = true;
        }
    }

    function renderRoute(route) {
        currentRoute = route;
        displayedRouteId = Number(route.routeId);
        if (routeSelect) routeSelect.value = String(route.routeId);
        routeLayer.clearLayers();
        stopMarkers = {};
        var coordinates = (route.points || []).map(function (point) { return [point.latitude, point.longitude]; });
        if (!coordinates.length) return;
        L.polyline(coordinates, { className: 'route-line-edge', color: '#ffffff', opacity: .9, weight: 10, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
        L.polyline(coordinates, { className: 'route-line-core', color: '#405f91', opacity: 1, weight: 5, lineCap: 'round', lineJoin: 'round' }).addTo(routeLayer);
        (route.stops || []).forEach(function (stop) {
            var marker = L.circleMarker([stop.latitude, stop.longitude], { className: 'route-stop-marker', radius: 8, color: '#ffffff', weight: 3, fillColor: '#405f91', fillOpacity: 1, keyboard: true }).addTo(routeLayer);
            marker.bindTooltip(stop.stopName, { direction: 'top', offset: [0, -8] });
            marker.on('click', function () { selectStop(stop, route); });
            stopMarkers[stop.stopId] = marker;
        });
        styleStopMarkers();
        map.fitBounds(L.latLngBounds(coordinates), { padding: [46, 46], maxZoom: 15 });
    }

    async function pollVehicles() {
        if (vehicleBusy) return;
        vehicleBusy = true;
        try {
            var data = await CommuteSenseApi.request('GetActiveVehicles');
            renderVehicles(data.vehicles || [], true);
        } catch (error) {
            vehicleFeedAvailable = false;
            if (selectedStop && currentRoute) renderStopDetails(selectedStop, currentRoute);
            CommuteSenseUI.snackbar('Live vehicle refresh failed.', { actionText: 'Retry', onAction: pollVehicles });
        } finally { vehicleBusy = false; }
    }

    function renderVehicles(items, feedAvailable) {
        vehicleFeedAvailable = feedAvailable !== false;
        vehicles = {};
        var present = {};
        items.forEach(function (vehicle) {
            vehicles[vehicle.vehicleId] = vehicle;
            present[vehicle.vehicleId] = true;
            var marker = markers[vehicle.vehicleId];
            if (!marker) {
                marker = L.marker([vehicle.snappedLatitude, vehicle.snappedLongitude], { icon: vehicleIcon(vehicle), keyboard: true, title: vehicle.vehicleName + ' ' + vehicle.plateNumber }).addTo(vehicleLayer);
                marker.on('click', function () { selectVehicle(vehicle.vehicleId); });
                markers[vehicle.vehicleId] = marker;
            } else {
                marker.setLatLng([vehicle.snappedLatitude, vehicle.snappedLongitude]);
                marker.setIcon(vehicleIcon(vehicle));
            }
        });
        Object.keys(markers).forEach(function (id) {
            if (!present[id]) { vehicleLayer.removeLayer(markers[id]); delete markers[id]; }
        });
        var chip = document.querySelector('#vehicleCountChip span:last-child');
        chip.textContent = vehicleFeedAvailable ? (items.length === 1 ? '1 active vehicle' : items.length + ' active vehicles') : 'Vehicles unavailable';
        if (selectedId && vehicles[selectedId]) renderSelection(vehicles[selectedId]);
        if (selectedId && !vehicles[selectedId]) {
            closeDetails();
            CommuteSenseUI.snackbar('The selected vehicle is no longer live.');
        }
        if (selectedStop && currentRoute) renderStopDetails(selectedStop, currentRoute);
    }

    function vehicleIcon(vehicle) {
        var state = vehicle.occupancyState === 'FULL' ? 'full' : vehicle.occupancyState === 'STANDING_ONLY' ? 'standing' : '';
        if (Number(vehicle.vehicleId) === Number(selectedId)) state += ' selected';
        return L.divIcon({ className: '', html: '<div class="vehicle-map-marker ' + state + '"><span class="material-symbols-rounded">directions_bus</span></div>', iconSize: [48, 48], iconAnchor: [24, 43] });
    }

    function selectVehicle(id) {
        selectedId = Number(id);
        selectedStop = null;
        styleStopMarkers();
        Object.keys(markers).forEach(function (key) { markers[key].setIcon(vehicleIcon(vehicles[key])); });
        renderSelection(vehicles[selectedId]);
        showSelectedVehicleRoute(vehicles[selectedId]);
        if (window.innerWidth < 721) document.getElementById('vehiclePanel').scrollTo({ top: 0, behavior: 'smooth' });
    }

    async function showSelectedVehicleRoute(vehicle) {
        if (!vehicle || Number(vehicle.routeId) === displayedRouteId) return;
        var requestId = ++routeRequestId;
        try {
            var route = await CommuteSenseApi.request('GetRoute', { query: { routeId: vehicle.routeId } });
            if (requestId === routeRequestId && vehicles[selectedId] && Number(vehicles[selectedId].routeId) === Number(route.routeId)) renderRoute(route);
        } catch (error) {
            CommuteSenseUI.snackbar('The selected vehicle route could not be displayed.');
        }
    }

    function renderSelection(vehicle) {
        if (!vehicle) return;
        document.getElementById('vehiclePanel').hidden = false;
        document.getElementById('vehicleDetails').hidden = false;
        document.getElementById('stopDetails').hidden = true;
        text('operatorName', vehicle.operatorName + ' \u00b7 ' + vehicle.routeCode + ' ' + vehicle.directionName);
        text('vehicleName', vehicle.vehicleName);
        text('plateNumber', 'Plate ' + vehicle.plateNumber);
        text('routeDescription', vehicle.routeDescription);
        text('speedValue', vehicle.speedKph == null ? '\u2014' : Math.round(vehicle.speedKph) + ' km/h');
        text('etaValue', vehicle.etaToNextStopText || '\u2014');
        text('nextStopValue', vehicle.nextStopName || 'Next stop');
        text('seatedValue', vehicle.seatedPassengerCount + ' / ' + vehicle.seatingCapacity);
        text('standingValue', vehicle.standingPassengerCount + ' / ' + vehicle.standingCapacity);
        var seated = document.getElementById('seatedProgress'); seated.max = Math.max(1, vehicle.seatingCapacity); seated.value = vehicle.seatedPassengerCount;
        var standing = document.getElementById('standingProgress'); standing.max = Math.max(1, vehicle.standingCapacity); standing.value = vehicle.standingPassengerCount;
        var chip = document.getElementById('occupancyChip');
        var state = occupancyPresentation(vehicle.occupancyState);
        chip.className = 'md-status-chip ' + state.className; chip.textContent = state.label;
        text('freshness', 'Updated ' + relativeTime(vehicle.lastSeenAt) + ' \u00b7 ETA: ' + etaModeLabel(vehicle));
        var isPassenger = session.canHail === true || (session.isAuthenticated && String(session.role).toUpperCase() === 'PASSENGER');
        var allowed = !!vehicle.isHailAllowed && isPassenger;
        var button = document.getElementById('hailButton');
        var fab = document.getElementById('hailFab');
        button.disabled = !allowed;
        fab.disabled = !allowed;
        fab.hidden = !allowed || window.innerWidth >= 721;
        document.getElementById('loginToHail').hidden = session.isAuthenticated;
        var reason = document.getElementById('hailReason');
        if (session.isAuthenticated && session.role !== 'PASSENGER') reason.textContent = 'Driver accounts cannot create passenger hails.';
        else if (isPassenger && !vehicle.isHailAllowed) reason.textContent = vehicle.hailUnavailableReason || 'Hailing is not available.';
        else if (isPassenger) reason.textContent = 'Your location will be requested only after you press Hail.';
        else reason.textContent = 'Sign in as a passenger to request a pickup.';
    }

    function selectStop(stop, route) {
        selectedId = null;
        selectedStop = stop;
        currentRoute = route;
        Object.keys(markers).forEach(function (key) { markers[key].setIcon(vehicleIcon(vehicles[key])); });
        styleStopMarkers();
        renderStopDetails(stop, route);
        if (window.innerWidth < 721) document.getElementById('vehiclePanel').scrollTo({ top: 0, behavior: 'smooth' });
    }

    function renderStopDetails(stop, route) {
        var panel = document.getElementById('vehiclePanel');
        panel.hidden = false;
        document.getElementById('vehicleDetails').hidden = true;
        document.getElementById('stopDetails').hidden = false;
        document.getElementById('hailFab').hidden = true;
        text('stopRouteName', route.operatorName + ' \u00b7 ' + route.routeCode + ' ' + route.directionName);
        text('selectedStopName', stop.stopName);
        text('stopSequence', 'Regular stop \u00b7 ' + stop.sequenceNumber);
        text('stopRouteDescription', route.routeDescription);

        var routeVehicles = Object.keys(vehicles).map(function (id) { return vehicles[id]; }).filter(function (vehicle) { return Number(vehicle.routeId) === Number(route.routeId); });
        text('stopVehicleCount', routeVehicles.length === 1 ? '1 live' : routeVehicles.length + ' live');
        var arrivals = routeVehicles.map(function (vehicle) { return stopArrival(vehicle, stop, route); }).filter(Boolean).sort(function (a, b) { return a.seconds - b.seconds; });
        var list = document.getElementById('stopArrivals');
        list.replaceChildren();

        if (!vehicleFeedAvailable) {
            text('stopEtaValue', 'ETA unavailable');
            text('stopEtaReason', 'Live vehicle data is temporarily unavailable.');
            list.appendChild(stopEmpty('cloud_off', 'Retry the live vehicle feed to calculate this stop’s ETA.'));
            return;
        }
        if (!routeVehicles.length) {
            text('stopEtaValue', 'ETA unavailable');
            text('stopEtaReason', 'No active vehicle on this route.');
            list.appendChild(stopEmpty('directions_bus', 'ETAs will appear when a driver starts GPS transmission on this route.'));
            return;
        }
        if (!arrivals.length) {
            text('stopEtaValue', 'ETA unavailable');
            text('stopEtaReason', 'No active vehicle is currently approaching this stop.');
            list.appendChild(stopEmpty('wrong_location', 'The active vehicles on this non-loop route have already passed this stop.'));
            return;
        }

        text('stopEtaValue', friendlyEta(arrivals[0].seconds));
        text('stopEtaReason', arrivals[0].vehicle.vehicleName + ' \u00b7 ' + etaModeLabel(arrivals[0].vehicle));
        arrivals.forEach(function (arrival) {
            var row = document.createElement('article'); row.className = 'stop-arrival-row';
            var icon = document.createElement('span'); icon.className = 'material-symbols-rounded'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = 'directions_bus';
            var detail = document.createElement('div'); var name = document.createElement('strong'); var mode = document.createElement('small');
            name.textContent = arrival.vehicle.vehicleName + ' \u00b7 ' + arrival.vehicle.plateNumber;
            mode.textContent = etaModeLabel(arrival.vehicle); detail.appendChild(name); detail.appendChild(mode);
            var eta = document.createElement('strong'); eta.className = 'stop-arrival-eta'; eta.textContent = friendlyEta(arrival.seconds);
            row.appendChild(icon); row.appendChild(detail); row.appendChild(eta); list.appendChild(row);
        });
    }

    function stopArrival(vehicle, stop, route) {
        if (vehicle.routeDistanceMeters == null || stop.routeDistanceMeters == null) return null;
        var distance = Number(stop.routeDistanceMeters) - Number(vehicle.routeDistanceMeters);
        if (distance < -10 && route.isLoop) distance += routeLength(route);
        if (distance < -10) return null;
        distance = Math.max(0, distance);
        var useLiveSpeed = vehicle.etaMode === 'LIVE_SPEED' || vehicle.etaMode === 'CONSISTENT_SLOW';
        var speed = useLiveSpeed && Number(vehicle.speedKph) >= 1 ? Number(vehicle.speedKph) : Number(vehicle.averageOperatingSpeedKph || route.averageOperatingSpeedKph || 24);
        speed = Math.max(1, Math.min(100, speed));
        var seconds = Math.ceil(distance / (speed * 1000 / 3600));
        if (vehicle.etaMode === 'STATIONARY') seconds += Math.max(0, Number(vehicle.stationarySeconds) || 0);
        return { vehicle: vehicle, seconds: seconds };
    }

    function etaModeLabel(vehicle) {
        if (vehicle.etaMode === 'STATIONARY') {
            var stoppedMinutes = Math.max(0, Math.floor((Number(vehicle.stationarySeconds) || 0) / 60));
            return stoppedMinutes ? 'route average + ' + stoppedMinutes + ' min stopped delay' : 'route average while stopped';
        }
        if (vehicle.etaMode === 'CONSISTENT_SLOW') return 'sustained live speed (' + Math.max(1, Math.round(Number(vehicle.speedKph) || 0)) + ' km/h)';
        if (vehicle.etaMode === 'LIVE_SPEED') return 'live speed (' + Math.round(Number(vehicle.speedKph) || 0) + ' km/h)';
        return 'route average while speed stabilizes';
    }

    function routeLength(route) {
        var points = route.points || [];
        return points.length ? Number(points[points.length - 1].routeDistanceMeters) || 0 : 0;
    }

    function friendlyEta(seconds) {
        if (seconds < 45) return 'Less than 1 min';
        var minutes = Math.ceil(seconds / 60);
        if (minutes > 59) {
            var hours = Math.floor(minutes / 60);
            var remainingMinutes = minutes % 60;
            var hourText = hours === 1 ? '1 hr' : hours + ' hrs';
            return remainingMinutes ? hourText + ' ' + remainingMinutes + ' min' : hourText;
        }
        return minutes === 1 ? '1 min' : minutes + ' min';
    }

    function stopEmpty(iconName, message) {
        var node = document.createElement('div'); node.className = 'empty-inline';
        var icon = document.createElement('span'); icon.className = 'material-symbols-rounded'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = iconName;
        var label = document.createElement('span'); label.textContent = message;
        node.appendChild(icon); node.appendChild(label); return node;
    }

    function styleStopMarkers() {
        Object.keys(stopMarkers).forEach(function (id) {
            var selected = selectedStop && Number(selectedStop.stopId) === Number(id);
            var marker = stopMarkers[id];
            marker.setRadius(selected ? 11 : 8);
            if (marker.getElement()) marker.getElement().classList.toggle('selected', !!selected);
        });
    }

    function closeDetails() {
        selectedId = null;
        selectedStop = null;
        document.getElementById('vehiclePanel').hidden = true;
        document.getElementById('vehicleDetails').hidden = true;
        document.getElementById('stopDetails').hidden = true;
        document.getElementById('hailFab').hidden = true;
        Object.keys(markers).forEach(function (key) { if (vehicles[key]) markers[key].setIcon(vehicleIcon(vehicles[key])); });
        styleStopMarkers();
    }

    function occupancyPresentation(value) {
        if (value === 'FULL') return { label: '✕ Vehicle full', className: 'full' };
        if (value === 'STANDING_ONLY') return { label: '↕ Standing only', className: 'standing' };
        return { label: '✓ Seats available', className: 'available' };
    }

    async function beginHail() {
        var vehicle = vehicles[selectedId];
        var isPassenger = session.canHail === true || (session.isAuthenticated && String(session.role).toUpperCase() === 'PASSENGER');
        if (!isPassenger) { location.href = '/login'; return; }
        if (!vehicle || !vehicle.isHailAllowed) { CommuteSenseUI.snackbar(vehicle && vehicle.hailUnavailableReason ? vehicle.hailUnavailableReason : 'This vehicle cannot be hailed right now.', { critical: true }); return; }
        if (vehicle.occupancyState === 'STANDING_ONLY') {
            CommuteSenseUI.openDialog(document.getElementById('standingDialog'));
            return;
        }
        requestLocationAndHail(false);
    }

    function requestLocationAndHail(standingConfirmed) {
        if (!navigator.geolocation) { CommuteSenseUI.snackbar('This browser does not provide location services.', { critical: true }); return; }
        setHailBusy(true);
        navigator.geolocation.getCurrentPosition(function (position) {
            sendHail(position.coords, standingConfirmed);
        }, function (error) {
            setHailBusy(false);
            CommuteSenseUI.snackbar(error.code === 1 ? 'Location permission is required to hail.' : 'Your location could not be determined.', { critical: true });
        }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    }

    async function sendHail(coords, standingConfirmed) {
        pendingToken = pendingToken || CommuteSenseApi.token();
        try {
            await CommuteSenseApi.post('CreateHail', { vehicleId: selectedId, latitude: coords.latitude, longitude: coords.longitude, standingOnlyConfirmed: standingConfirmed, requestToken: pendingToken });
            pendingToken = null;
            CommuteSenseUI.snackbar('Hail sent. Waiting for the driver.');
            await pollPrivateHails();
        } catch (error) {
            if (error.code !== 'TIMEOUT') pendingToken = null;
            if (error.status === 401) { location.href = '/login'; return; }
            CommuteSenseUI.snackbar(error.message, { critical: true });
        } finally { setHailBusy(false); }
    }

    function setHailBusy(busy) {
        var button = document.getElementById('hailButton');
        var fab = document.getElementById('hailFab');
        button.disabled = busy; fab.disabled = busy;
        if (busy) { button.textContent = 'Getting your location…'; fab.textContent = 'Getting location…'; }
        else { button.innerHTML = '<span class="material-symbols-rounded" aria-hidden="true">hail</span> Hail this vehicle'; fab.innerHTML = '<span class="material-symbols-rounded" aria-hidden="true">hail</span> Hail this vehicle'; }
    }

    async function pollPrivateHails() {
        if (privateBusy) return;
        privateBusy = true;
        try {
            var data = await CommuteSenseApi.request('GetPassengerHails');
            var active = (data.hails || []).find(function (hail) { return hail.status === 'ACCEPTED'; });
            privateLayer.clearLayers();
            var card = document.getElementById('privatePickup');
            if (active) {
                var icon = L.divIcon({ className: '', html: '<div class="private-marker"><span class="material-symbols-rounded">lock</span></div>', iconSize: [46, 46], iconAnchor: [12, 42] });
                L.marker([active.privatePickupLatitude, active.privatePickupLongitude], { icon: icon, title: 'Your private pickup' }).addTo(privateLayer).bindPopup(popupContent('Your private pickup', 'Visible only to you and your driver'));
                card.hidden = false;
                text('privatePickupDetail', (active.nearestStopName ? 'Near ' + active.nearestStopName + ' \u00b7 ' : '') + 'ETA ' + active.etaToPickupText);
                if (lastPrivateStatus && lastPrivateStatus !== 'ACCEPTED') CommuteSenseUI.snackbar('Your driver accepted the hail. Your private pickup is on the map.');
            } else card.hidden = true;
            var latest = (data.hails || [])[0];
            if (latest && lastPrivateStatus && latest.status !== lastPrivateStatus) {
                if (latest.status === 'DECLINED') CommuteSenseUI.snackbar('The driver declined your hail' + (latest.responseReason ? ': ' + latest.responseReason : '.'), { critical: true });
                if (latest.status === 'BOARDED') CommuteSenseUI.snackbar('Boarding recorded. Have a safe trip!');
                if (latest.status === 'EXPIRED') CommuteSenseUI.snackbar('Your pickup reservation expired.', { critical: true });
            }
            lastPrivateStatus = latest ? latest.status : lastPrivateStatus;
        } catch (error) {
            if (error.status !== 401) CommuteSenseUI.snackbar('Pickup status refresh failed.');
        } finally { privateBusy = false; }
    }

    document.getElementById('hailButton').addEventListener('click', beginHail);
    routeSelect.addEventListener('change', selectDisplayedRoute);
    document.getElementById('hailFab').addEventListener('click', beginHail);
    document.getElementById('closeMapDetails').addEventListener('click', closeDetails);
    document.getElementById('confirmStanding').addEventListener('click', function () { CommuteSenseUI.closeDialog(document.getElementById('standingDialog')); requestLocationAndHail(true); });
    document.getElementById('locateMe').addEventListener('click', function () {
        navigator.geolocation.getCurrentPosition(function (position) {
            locationLayer.clearLayers();
            L.circleMarker([position.coords.latitude, position.coords.longitude], { radius: 9, color: '#fff', weight: 3, fillColor: '#405f91', fillOpacity: 1 }).addTo(locationLayer);
            map.flyTo([position.coords.latitude, position.coords.longitude], 16);
        }, function () { CommuteSenseUI.snackbar('Your location is unavailable.'); }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 });
    });
    window.addEventListener('resize', function () { if (selectedId) renderSelection(vehicles[selectedId]); map.invalidateSize(); });
    window.addEventListener('online', function () { pollVehicles(); pollPrivateHails(); });
    window.addEventListener('pagehide', function () { clearInterval(vehicleTimer); clearInterval(privateTimer); });

    function popupContent(title, subtitle) { var box = document.createElement('div'); var strong = document.createElement('strong'); var small = document.createElement('div'); strong.textContent = title; small.textContent = subtitle; box.appendChild(strong); box.appendChild(small); return box; }
    function text(id, value) { document.getElementById(id).textContent = value == null ? '' : String(value); }
    function relativeTime(value) { if (!value) return 'not yet'; var seconds = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 1000)); if (seconds < 5) return 'just now'; if (seconds < 60) return seconds + ' seconds ago'; return Math.round(seconds / 60) + ' minutes ago'; }
}());
