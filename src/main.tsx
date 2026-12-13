import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { reloadApp } from './lib/appRecovery';
import './index.css';

// A deploy renamed the files this tab was built with: Vite reports it here
// when a page's styles or helpers fail to load. Reload once into the new
// version. The error still reaches the page loader, which waits for the reload.
window.addEventListener('vite:preloadError', () => {
  reloadApp('route-asset');
});

const container = document.getElementById('root');
if (!container) throw new Error('#root is missing from index.html');

window.qodoLoadRecovery?.started();
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
);
