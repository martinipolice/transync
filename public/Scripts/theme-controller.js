(function () {
    'use strict';
    var key = 'commutesense-theme';
    var saved = localStorage.getItem(key) || 'system';
    apply(saved);

    function apply(mode) {
        var dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        document.documentElement.dataset.themeMode = mode;
        document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    }

    document.addEventListener('DOMContentLoaded', function () {
        var button = document.querySelector('[data-theme-toggle]');
        if (!button) return;
        updateButton(button, saved);
        button.addEventListener('click', function () {
            saved = saved === 'system' ? 'light' : saved === 'light' ? 'dark' : 'system';
            localStorage.setItem(key, saved);
            apply(saved);
            updateButton(button, saved);
            window.dispatchEvent(new CustomEvent('commutesense:themechange', { detail: saved }));
            if (window.CommuteSenseUI) window.CommuteSenseUI.snackbar(saved === 'system' ? 'Using your device theme' : 'Using ' + saved + ' theme');
        });
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
            if (saved === 'system') apply(saved);
        });
    });

    function updateButton(button, mode) {
        var icon = button.querySelector('.material-symbols-rounded');
        var labels = { system: 'Use light theme', light: 'Use dark theme', dark: 'Use device theme' };
        var icons = { system: 'brightness_auto', light: 'light_mode', dark: 'dark_mode' };
        button.setAttribute('aria-label', labels[mode]);
        button.title = 'Theme: ' + mode;
        if (icon) icon.textContent = icons[mode];
    }
}());

