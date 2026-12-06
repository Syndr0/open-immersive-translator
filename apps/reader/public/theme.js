// Applies a saved light or dark choice before the reader first paints, so it never
// flashes the other theme. The choice itself is made in src/theme.tsx.
try {
  var theme = localStorage.getItem('oit.theme.v1');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch (error) { /* Storage can be blocked; the system theme then applies. */ }
