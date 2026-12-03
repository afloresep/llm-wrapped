// Apply the saved or linked theme before the first paint.
try {
  const dark = /(?:^|[#&])theme=dark\b/.test(location.hash);
  const light = /(?:^|[#&])theme=light\b/.test(location.hash);
  if (dark || (!light && localStorage.getItem('llm-wrapped-theme') === 'dark')) {
    document.documentElement.dataset.theme = 'dark';
  }
} catch { /* storage may be unavailable */ }

if (location.protocol === 'file:') {
  document.addEventListener('DOMContentLoaded', () => { document.getElementById('file-note').hidden = false; });
}
