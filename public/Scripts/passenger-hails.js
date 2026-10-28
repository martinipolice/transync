(function () {
    'use strict';
    var root = document.querySelector('[data-passenger-hails]');
    if (!root) return;
    var busy = false;
    var timer;
    var cancelHailId = null;

    load();
    timer = setInterval(load, 3000);
    document.getElementById('retryHails').addEventListener('click', load);
    document.getElementById('confirmCancel').addEventListener('click', confirmCancel);
    window.addEventListener('pagehide', function () { clearInterval(timer); });
    window.addEventListener('online', load);

    async function load() {
        if (busy) return;
        busy = true;
        try {
            var data = await CommuteSenseApi.request('GetPassengerHails');
            render(data.hails || []);
            document.getElementById('hailsError').hidden = true;
        } catch (error) {
            document.getElementById('hailsError').hidden = false;
            document.getElementById('hailsProgress').hidden = true;
        } finally { busy = false; }
    }

    function render(hails) {
        var list = document.getElementById('hailsList');
        list.replaceChildren();
        document.getElementById('hailsProgress').hidden = true;
        document.getElementById('hailsEmpty').hidden = hails.length !== 0;
        var active = hails.find(function (hail) { return hail.status === 'ACCEPTED'; });
        var summary = document.getElementById('currentPickup');
        summary.hidden = !active;
        if (active) document.getElementById('currentPickupText').textContent = 'Near ' + (active.nearestStopName || 'the route') + ' · vehicle ETA ' + active.etaToPickupText + ' · reservation expires ' + formatDate(active.reservationExpiresAt);
        hails.forEach(function (hail) { list.appendChild(card(hail)); });
    }

    function card(hail) {
        var article = el('article', 'hail-history-card');
        var main = el('div');
        main.appendChild(el('p', 'eyebrow', hail.operatorName));
        main.appendChild(el('h2', '', hail.vehicleName + ' · ' + hail.plateNumber));
        var meta = el('p', 'hail-meta');
        meta.appendChild(el('span', '', hail.routeCode + ' ' + hail.routeName));
        meta.appendChild(el('span', '', 'Requested ' + formatDate(hail.createdAt)));
        main.appendChild(meta);
        article.appendChild(main);
        var presentation = statusPresentation(hail.status);
        article.appendChild(el('span', 'md-status-chip ' + presentation.className, presentation.label));
        var details = document.createElement('details'); details.className = 'hail-details';
        var summary = document.createElement('summary'); summary.textContent = 'Request details'; details.appendChild(summary);
        details.appendChild(el('p', '', 'Nearest regular stop: ' + (hail.nearestStopName || 'Not available')));
        details.appendChild(el('p', '', 'Standing-only confirmation: ' + (hail.standingOnlyConfirmed ? 'Confirmed' : 'Not required')));
        if (hail.reservationType !== 'NONE') details.appendChild(el('p', '', 'Reserved space: ' + hail.reservationType.toLowerCase()));
        if (hail.status === 'ACCEPTED') details.appendChild(el('p', '', 'Private pickup ETA: ' + hail.etaToPickupText));
        if (hail.responseReason) details.appendChild(el('p', '', 'Driver response: ' + hail.responseReason));
        article.appendChild(details);
        if (hail.status === 'PENDING' || hail.status === 'ACCEPTED') {
            var actions = el('div', 'request-actions');
            var cancel = button('md-outlined-button', 'close', hail.status === 'ACCEPTED' ? 'Cancel pickup' : 'Cancel request');
            cancel.addEventListener('click', function () { cancelHailId = hail.hailId; CommuteSenseUI.openDialog(document.getElementById('cancelDialog')); });
            actions.appendChild(cancel);
            article.appendChild(actions);
        }
        return article;
    }

    async function confirmCancel() {
        var trigger = this;
        if (!cancelHailId) return;
        trigger.disabled = true;
        try {
            await CommuteSenseApi.post('CancelHail', { hailId: cancelHailId });
            CommuteSenseUI.closeDialog(document.getElementById('cancelDialog'));
            CommuteSenseUI.snackbar('Hail request cancelled.');
            cancelHailId = null;
            await load();
        } catch (error) {
            CommuteSenseUI.snackbar(error.message || 'The request could not be cancelled.', { critical: true });
        } finally { trigger.disabled = false; }
    }

    function statusPresentation(status) {
        var values = { PENDING: ['pending', '⌛ Pending'], ACCEPTED: ['accepted', '✓ Accepted'], DECLINED: ['declined', '✕ Declined'], BOARDED: ['boarded', '✓ Boarded'], EXPIRED: ['expired', '⌛ Expired'], CANCELLED: ['neutral', 'Cancelled'] };
        var value = values[status] || ['neutral', status]; return { className: value[0], label: value[1] };
    }
    function formatDate(value) { return value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—'; }
    function button(className, icon, label) { var node = el('button', className); node.type = 'button'; var symbol = el('span', 'material-symbols-rounded', icon); symbol.setAttribute('aria-hidden', 'true'); node.appendChild(symbol); node.appendChild(document.createTextNode(label)); return node; }
    function el(tag, className, value) { var node = document.createElement(tag); if (className) node.className = className; if (value != null) node.textContent = value; return node; }
}());
