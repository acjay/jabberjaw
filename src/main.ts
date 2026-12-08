// A placeholder until the app lands: shows that the page and its Worker are both deployed.
const health = document.getElementById('health')!;

fetch('/api/health')
  .then((response) => response.json())
  .then(({ ok }) => (health.textContent = ok ? 'answering' : 'unhealthy'))
  .catch(() => (health.textContent = 'not reachable'));
