type LoadFailure = 'entry-asset' | 'route-asset' | 'render' | 'session';

type LoadRecovery = {
  report: (reason: LoadFailure, outcome: 'failed') => void;
  reload: (reason: LoadFailure, manual?: boolean) => boolean;
  started: () => void;
};

declare global {
  interface Window {
    qodoLoadRecovery?: LoadRecovery;
  }
}

export function reportLoadFailure(reason: LoadFailure) {
  window.qodoLoadRecovery?.report(reason, 'failed');
}

export function reloadApp(reason: LoadFailure, manual = false): boolean {
  if (window.qodoLoadRecovery) return window.qodoLoadRecovery.reload(reason, manual);
  if (manual) window.location.reload();
  return manual;
}
