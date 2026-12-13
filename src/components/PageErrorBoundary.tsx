import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { isChunkLoadError } from '../lib/lazyPage';
import { reloadApp, reportLoadFailure } from '../lib/appRecovery';

/**
 * Without a boundary, one page that throws unmounts the whole app and leaves
 * a white screen until the browser is refreshed. This keeps the failure
 * inside the page: the shell and its navigation stay, a message explains
 * what happened, and moving to another page clears it.
 */
type Props = { children: ReactNode; resetKey?: string; fullScreen?: boolean };
type State = { error: Error | null };

class Boundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[page]', error, info.componentStack);
    if (!isChunkLoadError(error)) reportLoadFailure('render');
  }

  componentDidUpdate(previous: Props) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <PageError
        error={this.state.error}
        fullScreen={this.props.fullScreen}
        onRetry={() => this.setState({ error: null })}
      />
    );
  }
}

function PageError({ error, fullScreen, onRetry }: { error: Error; fullScreen?: boolean; onRetry: () => void }) {
  // The boundary may sit outside the language provider, so read the saved choice directly.
  const en = (() => {
    try {
      return localStorage.getItem('engosoft.lang') === 'en';
    } catch {
      return false;
    }
  })();
  const stale = isChunkLoadError(error);
  const title = stale
    ? en ? 'The page could not load' : 'تعذّر تحميل الصفحة'
    : en ? 'This page ran into a problem' : 'الصفحة دي واجهت مشكلة';
  const body = stale
    ? en ? 'Check your connection and try again.' : 'اتأكد من اتصالك بالإنترنت وحاول تاني.'
    : en ? 'The rest of the workspace still works. Try again, or open another page.' : 'باقي مساحة العمل شغال. جرّب تاني أو افتح صفحة تانية.';

  return (
    <div
      dir={en ? 'ltr' : 'rtl'}
      className={fullScreen ? 'grid min-h-[100dvh] place-items-center bg-surface-bg p-6' : 'py-6'}
    >
      <div className="card mx-auto max-w-md p-6 text-center">
        <h2 className="text-lg font-semibold text-ink">{title}</h2>
        <p className="mt-2 text-sm text-ink-muted">{body}</p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <button type="button" className="btn btn-primary" onClick={() => reloadApp(stale ? 'route-asset' : 'render', true)}>
            {en ? 'Reload' : 'تحديث الصفحة'}
          </button>
          {!stale && (
            <button type="button" className="btn btn-ghost" onClick={onRetry}>
              {en ? 'Try again' : 'حاول تاني'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Inside the router: clears itself when the address changes, so the next tab opens normally. */
export function PageErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return <Boundary resetKey={pathname}>{children}</Boundary>;
}

/** Outermost net, for anything that fails outside a page (the shell, a provider). */
export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return <Boundary fullScreen>{children}</Boundary>;
}
