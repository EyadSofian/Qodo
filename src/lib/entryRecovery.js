// Inlined into the production HTML so it can run even when the entry bundle cannot.
(() => {
  const retryParam = '_qodo_retry';
  const retryWindow = 30_000;
  const retryValue = new URL(location.href).searchParams.get(retryParam);
  const [retryTime, retryReason] = (retryValue || '').split('.');
  const previousRetry = Number(retryTime);
  let retryAt = previousRetry <= Date.now() ? previousRetry : 0;
  let navigating = false;
  let started = false;
  const reported = new Set();

  function report(reason, outcome) {
    const body = reason + ':' + outcome;
    if (reported.has(body)) return;
    if (navigator.sendBeacon?.('/api/client-load', body)) {
      reported.add(body);
      return;
    }
    fetch('/api/client-load', { method: 'POST', body, keepalive: true })
      .then((response) => { if (response.ok) reported.add(body); })
      .catch(() => {});
  }

  function reload(reason, manual = false) {
    if (navigating) return true;
    if (!manual && (navigator.onLine === false || Date.now() - retryAt < retryWindow)) {
      report(reason, 'stopped');
      return false;
    }

    report(reason, 'retry');
    const url = new URL(location.href);
    retryAt = Date.now();
    url.searchParams.set(retryParam, retryAt + '.' + reason);
    navigating = true;
    location.replace(url.href);
    return true;
  }

  function showFallback() {
    const root = document.getElementById('root');
    if (!root || started || root.firstChild) return;
    let en = false;
    try { en = localStorage.getItem('engosoft.lang') === 'en'; } catch {}
    const panel = document.createElement('section');
    panel.dir = en ? 'ltr' : 'rtl';
    panel.setAttribute('role', 'alert');
    panel.style.cssText = 'max-width:28rem;margin:18vh auto;padding:1.5rem;font:1rem/1.6 system-ui;text-align:center;color:#0b2545';
    const title = document.createElement('h1');
    title.textContent = en ? 'The app could not load' : 'تعذّر فتح التطبيق';
    const message = document.createElement('p');
    message.textContent = en ? 'Check your connection and try again.' : 'اتأكد من اتصالك بالإنترنت وحاول تاني.';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = en ? 'Try again' : 'حاول تاني';
    button.onclick = () => reload('entry-asset', true);
    panel.append(title, message, button);
    root.append(panel);
  }

  function entryFailed() {
    if (reload('entry-asset')) return;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', showFallback, { once: true });
    } else {
      showFallback();
    }
  }

  window.addEventListener('error', (event) => {
    const resource = event.target;
    if (started || !(resource instanceof HTMLElement)) return;
    if (!resource.matches('script[type="module"][src],link[rel="modulepreload"],link[rel="stylesheet"]')) return;
    const url = new URL(resource.src || resource.href, location.href);
    if (url.origin === location.origin && url.pathname.startsWith('/assets/')) entryFailed();
  }, true);

  window.qodoLoadRecovery = {
    report,
    reload,
    started() {
      started = true;
      if (!retryValue || navigating) return;
      const url = new URL(location.href);
      url.searchParams.delete(retryParam);
      history.replaceState(history.state, '', url.href);
      if (Date.now() - retryAt < retryWindow && ['entry-asset', 'route-asset', 'render'].includes(retryReason)) {
        report(retryReason, 'started');
      }
    },
  };
})();
