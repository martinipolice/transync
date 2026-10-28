(function () {
    'use strict';
    async function request(action, options) {
        options = options || {};
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, options.timeout || 12000);
        try {
            var url = '/api?action=' + encodeURIComponent(action);
            if (options.query) Object.keys(options.query).forEach(function (key) {
                if (options.query[key] != null) url += '&' + encodeURIComponent(key) + '=' + encodeURIComponent(options.query[key]);
            });
            var response = await fetch(url, {
                method: options.method || 'GET',
                credentials: 'same-origin',
                cache: 'no-store',
                headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
                body: options.body ? JSON.stringify(options.body) : undefined,
                signal: controller.signal
            });
            var payload;
            try { payload = await response.json(); } catch (_) { payload = { success: false, message: 'The server returned an invalid response.', code: 'INVALID_RESPONSE' }; }
            if (!response.ok || !payload.success) {
                var error = new Error(payload.message || 'The request failed.');
                error.code = payload.code || 'REQUEST_FAILED';
                error.status = response.status;
                throw error;
            }
            return payload.data;
        } catch (error) {
            if (error.name === 'AbortError') { error = new Error('The request timed out.'); error.code = 'TIMEOUT'; }
            throw error;
        } finally { clearTimeout(timer); }
    }

    function post(action, body, options) {
        options = options || {};
        options.method = 'POST';
        options.body = body;
        return request(action, options);
    }
    function token() {
        if (window.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '');
        var bytes = new Uint8Array(24); crypto.getRandomValues(bytes);
        return Array.prototype.map.call(bytes, function (value) { return value.toString(16).padStart(2, '0'); }).join('');
    }
    window.CommuteSenseApi = { request: request, post: post, token: token };
}());
