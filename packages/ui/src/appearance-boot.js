// Runs as a blocking classic script in <head>, before the first paint, so the page opens in
// the colours it will keep. It is a file and not inline because the pages' content security
// policy allows no inline script. The same rules as appearance.ts — test/appearance.test.ts
// holds the two to one table of cases. Plain ES5 on purpose: nothing compiles it.
(function () {
  var dark = false;
  var mode = 'system';
  try {
    var now = localStorage.getItem('substrat.appearance');
    mode = now === 'light' || now === 'dark' || now === 'system' ? now : localStorage.getItem('substrat.dash.theme') === 'dark' ? 'dark' : 'system';
  } catch (e) { /* storage refused: System */ }
  try {
    var m = /[?&]theme=(dark|light)(&|$)/.exec(location.search);
    if (m) dark = m[1] === 'dark';
    else dark = mode === 'dark' || (mode === 'system' && !!matchMedia('(prefers-color-scheme: dark)').matches);
  } catch (e) { /* a page that cannot ask is light */ }
  var root = document.documentElement;
  root.setAttribute('data-theme', dark ? 'dark' : 'light');
  root.classList.add(dark ? 'wa-dark' : 'wa-light');
  root.style.colorScheme = dark ? 'dark' : 'light';
})();
