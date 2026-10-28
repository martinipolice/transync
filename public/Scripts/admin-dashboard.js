(function () {
    'use strict';
    var root = document.querySelector('[data-admin-dashboard]');
    if (!root) return;
    var currentData = { routes: [], users: [], vehicles: [] };
    var refreshBusy = false;
    var pendingDeactivation = null;
    document.getElementById('confirmDeactivate').addEventListener('click', confirmDeactivation);

    document.getElementById('routeCsv').addEventListener('change', function () {
        document.getElementById('routeFileName').textContent = this.files && this.files[0] ? this.files[0].name : 'No file selected';
    });
    document.getElementById('refreshAdminData').addEventListener('click', loadData);
    document.getElementById('addRouteButton').addEventListener('click', addRoute);
    document.getElementById('addStopButton').addEventListener('click', addStop);
    document.getElementById('addAccountButton').addEventListener('click', addAccount);
    document.getElementById('addVehicleButton').addEventListener('click', addVehicle);

    loadData();

    async function loadData() {
        if (refreshBusy) return;
        refreshBusy = true;
        try {
            currentData = await CommuteSenseApi.request('GetAdminData');
            render(currentData);
        } catch (error) {
            if (error.status === 401) location.href = '/admin-login';
            else CommuteSenseUI.snackbar(error.message || 'Admin data could not be loaded.', { critical: true, actionText: 'Retry', onAction: loadData });
        } finally { refreshBusy = false; }
    }

    async function addRoute() {
        var trigger = this;
        var fileInput = document.getElementById('routeCsv');
        var file = fileInput.files && fileInput.files[0];
        if (!file) { CommuteSenseUI.snackbar('Choose a LINESTRING CSV file.', { critical: true }); return; }
        if (file.size > 4000000) { CommuteSenseUI.snackbar('The route CSV must be smaller than 4 MB.', { critical: true }); return; }
        await runMutation(trigger, 'AdminAddRoute', async function () {
            var csvText = await file.text();
            return {
                operatorName: value('routeOperator'), operatorDescription: value('operatorDescription'),
                routeName: value('routeName'), routeCode: value('routeCode'), routeDescription: value('routeDescription'),
                directionName: value('routeDirection'), averageOperatingSpeedKph: numberValue('routeSpeed'),
                isLoop: document.getElementById('routeLoop').checked, csvText: csvText
            };
        }, function (data) {
            CommuteSenseUI.snackbar('Route added with ' + data.pointCount + ' geometry points.');
            ['routeName', 'routeCode', 'routeDescription', 'routeDirection'].forEach(clear);
            fileInput.value = ''; document.getElementById('routeFileName').textContent = 'No file selected';
        }, 120000);
    }

    async function addStop() {
        await runMutation(this, 'AdminAddStop', function () {
            return Promise.resolve({ routeId: integerValue('stopRoute'), stopName: value('stopName'), latitude: numberValue('stopLatitude'), longitude: numberValue('stopLongitude') });
        }, function (data) {
            CommuteSenseUI.snackbar('Stop added and snapped to the route (' + data.distanceFromSubmittedPointMeters + ' m adjustment).');
            ['stopName', 'stopLatitude', 'stopLongitude'].forEach(clear);
        });
    }

    async function addAccount() {
        await runMutation(this, 'AdminAddUser', function () {
            return Promise.resolve({ fullName: value('accountName'), email: value('accountEmail'), password: value('accountPassword'), role: value('accountRole') });
        }, function (data) {
            CommuteSenseUI.snackbar(roleLabel(data.role) + ' account added.');
            ['accountName', 'accountEmail', 'accountPassword'].forEach(clear);
        });
    }

    async function addVehicle() {
        await runMutation(this, 'AdminAddVehicle', function () {
            return Promise.resolve({
                routeId: integerValue('vehicleRoute'), driverUserId: integerValue('vehicleDriver'), vehicleName: value('vehicleName'),
                plateNumber: value('vehiclePlate'), seatingCapacity: integerValue('vehicleSeats'), standingCapacity: integerValue('vehicleStanding')
            });
        }, function () {
            CommuteSenseUI.snackbar('Vehicle added and assigned to the driver.');
            ['vehicleName', 'vehiclePlate'].forEach(clear);
        });
    }

    async function runMutation(trigger, action, bodyFactory, onSuccess, timeout) {
        trigger.disabled = true;
        try {
            var body = await bodyFactory();
            var data = await CommuteSenseApi.post(action, body, { timeout: timeout || 12000 });
            onSuccess(data || {});
            await loadData();
        } catch (error) {
            CommuteSenseUI.snackbar(error.message || 'The change could not be saved.', { critical: true });
        } finally { trigger.disabled = false; }
    }

    function render(data) {
        var routes = data.routes || [];
        var users = data.users || [];
        var vehicles = data.vehicles || [];
        text('adminRouteCount', routes.length);
        text('adminVehicleCount', vehicles.length);
        text('adminDriverCount', users.filter(function (user) { return user.role === 'DRIVER'; }).length);
        text('adminUserCount', users.length);
        populateRoutes(document.getElementById('stopRoute'), routes);
        populateRoutes(document.getElementById('vehicleRoute'), routes);
        populateDrivers(document.getElementById('vehicleDriver'), users);
        renderRoutes(routes);
        renderVehicles(vehicles);
        renderUsers(users);
    }

    function populateRoutes(select, routes) {
        var previous = select.value;
        select.replaceChildren(option('', 'Choose a route'));
        routes.filter(function (route) { return route.isActive; }).forEach(function (route) {
            select.appendChild(option(route.routeId, route.routeCode + ' — ' + route.routeName + ' (' + route.directionName + ')'));
        });
        if (Array.prototype.some.call(select.options, function (item) { return item.value === previous; })) select.value = previous;
    }

    function populateDrivers(select, users) {
        var previous = select.value;
        select.replaceChildren(option('', 'Choose an unassigned driver'));
        users.filter(function (user) { return user.role === 'DRIVER' && user.isActive && user.isAuthorized && !user.vehicleId; }).forEach(function (user) {
            select.appendChild(option(user.userId, user.fullName + ' — ' + user.email));
        });
        if (Array.prototype.some.call(select.options, function (item) { return item.value === previous; })) select.value = previous;
    }

    function renderRoutes(routes) {
        var body = document.getElementById('routeRows'); body.replaceChildren();
        if (!routes.length) { body.appendChild(emptyRow(5, 'No routes have been added.')); return; }
        routes.forEach(function (route) {
            var row = document.createElement('tr');
            row.appendChild(cell(route.routeCode + ' · ' + route.routeName, route.directionName));
            row.appendChild(cell(route.operatorName));
            row.appendChild(cell(route.pointCount + ' points' + (route.isLoop ? ' · loop' : '')));
            row.appendChild(cell(String(route.stopCount)));
            row.appendChild(statusCell(route.isActive, route.routeCode, 'AdminSetRouteActive', { routeId: route.routeId },
                route.isActive ? 'Route taken out of service.' : 'Route back in service.'));
            body.appendChild(row);
        });
    }

    function renderVehicles(vehicles) {
        var body = document.getElementById('vehicleRows'); body.replaceChildren();
        if (!vehicles.length) { body.appendChild(emptyRow(5, 'No vehicles have been added.')); return; }
        vehicles.forEach(function (vehicle) {
            var row = document.createElement('tr');
            row.appendChild(cell(vehicle.vehicleName, vehicle.status));
            row.appendChild(cell(vehicle.plateNumber));
            row.appendChild(cell(vehicle.routeCode + ' · ' + vehicle.routeName));
            row.appendChild(cell(vehicle.driverName));
            row.appendChild(cell(vehicle.seatingCapacity + ' seated · ' + vehicle.standingCapacity + ' standing'));
            body.appendChild(row);
        });
    }

    function renderUsers(users) {
        var body = document.getElementById('userRows'); body.replaceChildren();
        if (!users.length) { body.appendChild(emptyRow(5, 'No accounts have been added.')); return; }
        users.forEach(function (user) {
            var row = document.createElement('tr');
            row.appendChild(cell(user.fullName));
            row.appendChild(cell(user.email));
            var roleCell = cell(roleLabel(user.role)); roleCell.appendChild(chip(user.role.toLowerCase())); row.appendChild(roleCell);
            row.appendChild(cell(user.vehicleName || (user.role === 'DRIVER' ? 'Unassigned' : '—')));
            row.appendChild(statusCell(user.isActive, user.fullName, 'AdminSetUserActive', { userId: user.userId },
                user.isActive ? 'Account deactivated.' : 'Account reactivated.'));
            body.appendChild(row);
        });
    }

    // Status text plus a low-emphasis toggle. Deactivating asks for confirmation first.
    function statusCell(isActive, name, action, ids, successMessage) {
        var node = cell(isActive ? 'Active' : 'Inactive');
        var toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'md-text-button admin-row-action';
        toggle.textContent = isActive ? 'Deactivate' : 'Activate';
        toggle.setAttribute('aria-label', toggle.textContent + ' ' + name);
        var change = function (trigger) {
            return runMutation(trigger, action, function () { return Promise.resolve(Object.assign({ isActive: !isActive }, ids)); }, function () { CommuteSenseUI.snackbar(successMessage); });
        };
        toggle.addEventListener('click', function () {
            if (!isActive) { change(toggle); return; }
            document.getElementById('deactivateName').textContent = name;
            pendingDeactivation = change;
            CommuteSenseUI.openDialog(document.getElementById('deactivateDialog'));
        });
        node.appendChild(toggle);
        return node;
    }

    async function confirmDeactivation() {
        if (!pendingDeactivation) return;
        var change = pendingDeactivation;
        pendingDeactivation = null;
        CommuteSenseUI.closeDialog(document.getElementById('deactivateDialog'));
        await change(this);
    }

    function cell(primary, secondary) {
        var node = document.createElement('td');
        var main = document.createElement('span'); main.textContent = primary == null ? '—' : String(primary); node.appendChild(main);
        if (secondary) { var small = document.createElement('small'); small.textContent = secondary; node.appendChild(small); }
        return node;
    }
    function chip(kind) { var node = document.createElement('span'); node.className = 'admin-role-dot ' + kind; node.setAttribute('aria-hidden', 'true'); return node; }
    function emptyRow(columns, label) { var row = document.createElement('tr'); var node = document.createElement('td'); node.colSpan = columns; node.className = 'admin-empty'; node.textContent = label; row.appendChild(node); return row; }
    function option(valueText, label) { var node = document.createElement('option'); node.value = String(valueText); node.textContent = label; return node; }
    function value(id) { return document.getElementById(id).value.trim(); }
    function numberValue(id) { var result = Number(value(id)); return Number.isFinite(result) ? result : null; }
    function integerValue(id) { var result = Number(value(id)); return Number.isInteger(result) ? result : null; }
    function clear(id) { document.getElementById(id).value = ''; }
    function text(id, content) { document.getElementById(id).textContent = content == null ? '' : String(content); }
    function roleLabel(role) { return role === 'ADMIN' ? 'Admin' : role === 'DRIVER' ? 'Driver' : 'Passenger'; }
}());
