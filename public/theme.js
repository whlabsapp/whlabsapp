// Light / dark mode. Loaded in <head> so the saved choice applies before the page paints.
// No saved choice means "follow the device".
(function () {
  var KEY = 'wh-theme';
  var root = document.documentElement;
  function saved() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function current() {
    return root.dataset.theme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }
  function label(btn) { btn.textContent = current() === 'dark' ? 'Light mode' : 'Dark mode'; }
  var choice = saved();
  if (choice === 'light' || choice === 'dark') root.dataset.theme = choice;
  document.addEventListener('DOMContentLoaded', function () {
    var btn = document.getElementById('themeToggle');
    if (!btn) return;
    label(btn);
    btn.addEventListener('click', function () {
      var next = current() === 'dark' ? 'light' : 'dark';
      root.dataset.theme = next;
      try { localStorage.setItem(KEY, next); } catch (e) { /* stays for this page only */ }
      label(btn);
    });
  });
})();
