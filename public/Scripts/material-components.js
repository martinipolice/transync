(function () {
    'use strict';
    var snackbarTimer;
    var activeDialog;
    var previousFocus;

    function snackbar(message, options) {
        options = options || {};
        var element = document.getElementById('snackbar');
        if (!element) return;
        clearTimeout(snackbarTimer);
        element.querySelector('[data-snackbar-text]').textContent = message;
        var action = element.querySelector('[data-snackbar-action]');
        action.hidden = !options.actionText;
        action.textContent = options.actionText || '';
        action.onclick = options.onAction || null;
        element.hidden = false;
        requestAnimationFrame(function () { element.classList.add('visible'); });
        snackbarTimer = setTimeout(function () {
            element.classList.remove('visible');
            setTimeout(function () { element.hidden = true; }, 220);
        }, options.critical ? 7000 : 4000);
    }

    function openDialog(element) {
        if (!element) return;
        previousFocus = document.activeElement;
        activeDialog = element;
        element.hidden = false;
        requestAnimationFrame(function () { element.classList.add('visible'); });
        var focusable = element.querySelector('button, input, [href], [tabindex]:not([tabindex="-1"])');
        if (focusable) focusable.focus();
    }

    function closeDialog(element) {
        element = element || activeDialog;
        if (!element) return;
        element.classList.remove('visible');
        setTimeout(function () { element.hidden = true; }, 220);
        if (previousFocus) previousFocus.focus();
        activeDialog = null;
    }

    document.addEventListener('click', function (event) {
        if (event.target.closest('[data-dialog-cancel]')) closeDialog(event.target.closest('.md-dialog-backdrop'));
        if (event.target.classList.contains('md-dialog-backdrop')) closeDialog(event.target);
        var passwordButton = event.target.closest('.password-toggle');
        if (passwordButton) {
            var input = passwordButton.closest('.password-field').querySelector('input');
            var revealing = input.type === 'password';
            input.type = revealing ? 'text' : 'password';
            passwordButton.setAttribute('aria-label', revealing ? 'Hide password' : 'Show password');
            passwordButton.querySelector('.material-symbols-rounded').textContent = revealing ? 'visibility_off' : 'visibility';
        }
    });

    document.addEventListener('keydown', function (event) {
        if (!activeDialog) return;
        if (event.key === 'Escape') closeDialog();
        if (event.key !== 'Tab') return;
        var items = Array.prototype.slice.call(activeDialog.querySelectorAll('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'));
        if (!items.length) return;
        var first = items[0], last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });

    function updateOnlineState() {
        var banner = document.getElementById('offlineBanner');
        if (banner) banner.hidden = navigator.onLine;
    }
    window.addEventListener('online', function () { updateOnlineState(); snackbar('Internet connection restored.'); });
    window.addEventListener('offline', updateOnlineState);
    updateOnlineState();

    window.CommuteSenseUI = { snackbar: snackbar, openDialog: openDialog, closeDialog: closeDialog };
}());
