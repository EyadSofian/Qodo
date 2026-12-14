/**
 * «مساعد» (Mosaed) — the standalone employee app: Qodo Chat plus leave,
 * attendance, absences and tasks.
 *
 * Signs in against the chat's own accounts (or arrives already signed in
 * through workspace single sign-on), then renders the same <ChatApp> the
 * workspace embeds.
 */

import { Component, StrictMode, useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { reloadApp, reportLoadFailure } from '../../lib/appRecovery';
import './standalone.css';
import '../chat.css';
import { ChatApp } from '../ChatApp';
import { ChatApiError, chatApi, displayMode, lastSessionOk, onChatUnauthorized, setDropReporter } from '../api';
import { makeT, useChatLang } from '../i18n';

type Session = 'checking' | 'in' | 'out' | 'unavailable';

function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [lang, setLang] = useChatLang();
  const t = makeT(lang);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [orgName, setOrgName] = useState('Engosoft');
  const [ssoUrl, setSsoUrl] = useState<string | null>(null);
  // A failed handoff from the workspace comes back as /?sso=<code>.
  const [ssoError] = useState(() => new URLSearchParams(window.location.search).get('sso'));
  const [pairing, setPairing] = useState(false);
  const pairingStop = useRef<(() => void) | null>(null);
  useEffect(() => () => pairingStop.current?.(), []);

  /**
   * From the Home Screen app, «Sign in with Engosoft» opens the workspace in
   * a sheet that has its own cookies, so the session must not be set there:
   * the server pairs that sign-in with this app (/auth/sso/start → claim).
   */
  const startPairing = async (event: MouseEvent<HTMLAnchorElement>) => {
    if (displayMode() !== 'standalone') return; // a browser tab: the plain link works
    event.preventDefault();
    let started: { state: string; claim: string; url: string };
    try {
      started = await chatApi.post('/auth/sso/start');
    } catch {
      setError(t('ssoFailed'));
      return;
    }
    setPairing(true);
    window.open(started.url, '_blank');
    let stopped = false;
    let timer = 0;
    const until = Date.now() + 10 * 60_000;
    const poll = async () => {
      if (stopped) return;
      try {
        const result = await chatApi.post<{ ready: boolean }>('/auth/sso/claim', { state: started.state, claim: started.claim });
        if (result.ready) {
          stop();
          onSignedIn();
          return;
        }
      } catch (failure) {
        if ((failure as ChatApiError).status && (failure as ChatApiError).status !== 0) {
          stop();
          setPairing(false);
          setError(t('ssoFailed'));
          return;
        }
      }
      if (Date.now() > until) {
        stop();
        setPairing(false);
        return;
      }
      timer = window.setTimeout(poll, 2000);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        window.clearTimeout(timer);
        void poll();
      }
    };
    const stop = () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      pairingStop.current = null;
    };
    pairingStop.current = stop;
    document.addEventListener('visibilitychange', onVisible);
    timer = window.setTimeout(poll, 2000);
  };

  useEffect(() => {
    chatApi
      .get<{ orgName: string; ssoUrl?: string | null }>('/auth/config')
      .then((config) => {
        setOrgName(config.orgName);
        setSsoUrl(config.ssoUrl ?? null);
      })
      .catch(() => {});
    if (ssoError) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [ssoError]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await chatApi.post('/auth/login', { email, password });
      onSignedIn();
    } catch (failure) {
      const code = (failure as ChatApiError).code;
      setError(code === 'rate_limited' ? t('tooManyAttempts') : t('invalidCredentials'));
    } finally {
      setBusy(false);
    }
  };

  // Fields are 16px on phones: anything smaller makes iOS zoom the page in
  // when the field takes focus.
  const field =
    'h-12 w-full rounded-xl border border-qc-line bg-qc-panel px-3.5 text-[16px] text-qc-text transition-colors focus:border-qc-primary focus:outline-none focus:ring-4 focus:ring-qc-primary/15 md:h-11 md:text-[14px]';

  return (
    <div
      className="qc-root flex min-h-[100dvh] flex-col items-center justify-center bg-qc-bg px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))]"
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      lang={lang}
    >
      <div className="w-full max-w-sm">
        <div className="mb-7 flex flex-col items-center text-center">
          <img src="/mosaed-icon.svg" alt="" className="h-16 w-16 rounded-[22%]" />
          <h1 className="mt-4 text-[22px] font-bold text-qc-text">{t('appName')}</h1>
          <p className="mt-1 text-[13.5px] text-qc-muted">{orgName}</p>
        </div>
        <form onSubmit={submit} className="qc-float-lg space-y-4 rounded-3xl bg-qc-panel p-6">
          <div>
            <p className="text-[16px] font-bold text-qc-text">{t('signIn')}</p>
            <p className="mt-0.5 text-[12.5px] text-qc-muted">{t('signInHint')}</p>
          </div>
          {ssoError === 'paired' ? (
            <p className="rounded-xl bg-qc-primary/10 px-3 py-2 text-[12.5px] font-semibold text-qc-primary" role="status">
              {t('ssoPaired')}
            </p>
          ) : ssoError ? (
            <p className="rounded-xl bg-qc-danger/10 px-3 py-2 text-[12.5px] text-qc-danger" role="alert">
              {ssoError === 'account_disabled' ? t('ssoDisabled') : ssoError === 'no_account' ? t('ssoNoAccount') : t('ssoFailed')}
            </p>
          ) : null}
          {pairing && (
            <div className="flex items-center gap-3 rounded-xl bg-qc-primary/10 px-3 py-2.5 text-[12.5px] text-qc-text" role="status">
              <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-qc-line border-t-qc-primary" aria-hidden="true" />
              <span className="flex-1">{t('ssoPairing')}</span>
              <button
                type="button"
                className="font-bold text-qc-primary"
                onClick={() => {
                  pairingStop.current?.();
                  setPairing(false);
                }}
              >
                {t('ssoPairingCancel')}
              </button>
            </div>
          )}
          {ssoUrl && (
            <>
              <a
                href={ssoUrl}
                onClick={startPairing}
                className="flex h-12 w-full items-center justify-center gap-2.5 rounded-full border border-qc-line bg-qc-panel text-[15px] font-bold text-qc-text transition-colors hover:border-qc-primary hover:text-qc-primary md:h-11 md:text-[14px]"
              >
                <img src="/engosoft-mark.svg" alt="" className="h-5 w-5" />
                {t('ssoButton')}
              </a>
              <div className="flex items-center gap-3 text-[11.5px] text-qc-faint">
                <span className="h-px flex-1 bg-qc-line" />
                {t('ssoOr')}
                <span className="h-px flex-1 bg-qc-line" />
              </div>
            </>
          )}
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-semibold text-qc-muted">{t('email')}</span>
            <input
              type="email"
              dir="ltr"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={field}
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-semibold text-qc-muted">{t('password')}</span>
            <input
              type="password"
              dir="ltr"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={field}
            />
          </label>
          {error && <p className="text-[12.5px] text-qc-danger" role="alert">{error}</p>}
          <button
            type="submit"
            disabled={busy}
            className="h-12 w-full rounded-full bg-qc-primary text-[15px] font-bold text-qc-on-primary transition-colors hover:bg-qc-primary-strong disabled:opacity-60 md:h-11 md:text-[14px]"
          >
            {t('signIn')}
          </button>
        </form>
        <div className="mt-5 flex justify-center gap-3 text-[13px] text-qc-muted">
          <button type="button" onClick={() => setLang('ar')} className={lang === 'ar' ? 'font-semibold text-qc-text' : ''}>العربية</button>
          <span aria-hidden="true">·</span>
          <button type="button" onClick={() => setLang('en')} className={lang === 'en' ? 'font-semibold text-qc-text' : ''}>English</button>
        </div>
      </div>
    </div>
  );
}

/** The browser's install prompt, held until the person asks for it (Chrome, Edge, Android). */
interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const INSTALL_DISMISSED = 'qodo.chat.installDismissed';

/**
 * "Install on your phone": a slim card above the chat, phones only, until it
 * is installed or dismissed. Android gets the real install button; iPhone,
 * which has no install API, gets the two taps that do it.
 */
function InstallBanner({ lang }: { lang: 'ar' | 'en' }) {
  const t = makeT(lang);
  const [deferred, setDeferred] = useState<InstallPromptEvent | null>(null);
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(INSTALL_DISMISSED) === '1';
    } catch {
      return false;
    }
  });
  const standalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const phone = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
  // Only on the conversation list: inside a conversation every line of the
  // screen belongs to the messages.
  const [inConversation, setInConversation] = useState(() => new URLSearchParams(window.location.search).has('c'));
  const ios = typeof navigator !== 'undefined' && /iphone|ipad|ipod/i.test(navigator.userAgent);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as InstallPromptEvent);
    };
    const onInstalled = () => setHidden(true);
    const onLocation = () => setInConversation(new URLSearchParams(window.location.search).has('c'));
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('qodo-chat:location', onLocation);
    window.addEventListener('popstate', onLocation);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('qodo-chat:location', onLocation);
      window.removeEventListener('popstate', onLocation);
    };
  }, []);

  if (hidden || standalone || !phone || inConversation || (!deferred && !ios)) return null;

  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(INSTALL_DISMISSED, '1');
    } catch {
      /* private mode: it simply comes back next visit */
    }
  };

  return (
    <div className="qc-root shrink-0 bg-qc-bg px-3 pb-1 pt-[max(0.5rem,env(safe-area-inset-top))]" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
      <div className="qc-float flex items-center gap-3 rounded-2xl bg-qc-panel p-3">
        <img src="/mosaed-icon.svg" alt="" className="h-10 w-10 shrink-0 rounded-[22%]" />
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-bold text-qc-text">{t('installTitle')}</p>
          <p className="text-[12px] leading-snug text-qc-muted">{deferred ? t('installBody') : t('installIosBody')}</p>
        </div>
        {deferred && (
          <button
            type="button"
            onClick={async () => {
              await deferred.prompt();
              const choice = await deferred.userChoice;
              if (choice.outcome === 'accepted') setHidden(true);
              setDeferred(null);
            }}
            className="h-9 shrink-0 rounded-full bg-qc-primary px-4 text-[13px] font-bold text-qc-on-primary"
          >
            {t('installAction')}
          </button>
        )}
        <button type="button" onClick={dismiss} className="h-9 shrink-0 rounded-full px-2 text-[12.5px] font-semibold text-qc-muted">
          {t('later')}
        </button>
      </div>
    </div>
  );
}

class CrashGuard extends Component<{ lang: 'ar' | 'en'; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[mosaed] screen failed —', error);
    reportLoadFailure('render');
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const t = makeT(this.props.lang);
    return (
      <div className="qc-root flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-qc-bg px-6 text-center" dir={this.props.lang === 'ar' ? 'rtl' : 'ltr'} role="alert">
        <img src="/mosaed-icon.svg" alt="" className="h-14 w-14 rounded-[22%]" />
        <p className="text-[16px] font-bold text-qc-text">{t('crashTitle')}</p>
        <p className="max-w-xs text-[13.5px] text-qc-muted">{t('crashBody')}</p>
        <button type="button" onClick={() => reloadApp('render', true)} className="h-11 rounded-full bg-qc-primary px-6 text-[14px] font-bold text-qc-on-primary">
          {t('crashReload')}
        </button>
      </div>
    );
  }
}

const remembered = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const sinceStored = () => {
  const at = Number(remembered('qc.lastOk'));
  return at ? Date.now() - at : null;
};

/** One row in the server's session log (sessionEvents.js): this phone just lost its session. */
function sendDrop(info: { path: string; sinceMs: number | null; confirmed: boolean; reason?: string }) {
  void fetch('/api/chat/auth/dropped', {
    method: 'POST',
    credentials: 'same-origin',
    keepalive: true,
    headers: { 'Content-Type': 'application/json', 'x-qc-display': displayMode() },
    body: JSON.stringify({ account: remembered('qc.account'), path: info.path, sinceMs: info.sinceMs, reason: info.reason ?? (info.confirmed ? 'refused' : 'refused_once') }),
  }).catch(() => {});
}
setDropReporter(sendDrop);
// When the session last worked, kept across launches (at most once a minute).
window.setInterval(() => {
  const ok = lastSessionOk();
  if (ok && Date.now() - ok < 70_000) {
    try {
      localStorage.setItem('qc.lastOk', String(ok));
    } catch {
      /* private mode */
    }
  }
}, 60_000);

function Standalone() {
  const [session, setSession] = useState<Session>('checking');
  const [sessionRetry, setSessionRetry] = useState(0);
  const [lang] = useChatLang();

  useEffect(() => {
    const controller = new AbortController();
    const unsubscribe = onChatUnauthorized(() => setSession('out'));
    chatApi
      .get('/unread', controller.signal)
      .then(() => setSession('in'))
      .catch((error: ChatApiError) => {
        if (controller.signal.aborted) return;
        if (error.status === 401) {
          // This phone was signed in before and the app opened on the login
          // screen: the cookie did not survive. Say so to the server's session log.
          if (remembered('qc.account')) sendDrop({ path: '/unread', sinceMs: sinceStored(), confirmed: true, reason: 'opened_signed_out' });
          setSession('out');
        } else {
          reportLoadFailure('session');
          setSession('unavailable');
        }
      });
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [sessionRetry]);

  if (session === 'checking') return <div className="qc-root min-h-[100dvh] bg-qc-bg" />;
  if (session === 'out') return <Login onSignedIn={() => setSession('in')} />;
  if (session === 'unavailable') {
    const t = makeT(lang);
    return (
      <div className="qc-root grid min-h-[100dvh] place-content-center gap-4 bg-qc-bg px-6 text-center" role="alert">
        <p className="text-qc-text">{t('sessionUnavailable')}</p>
        <button type="button" className="h-11 rounded-full bg-qc-primary px-6 font-bold text-qc-on-primary" onClick={() => {
          setSession('checking');
          setSessionRetry((count) => count + 1);
        }}>
          {t('crashReload')}
        </button>
      </div>
    );
  }
  return (
    <CrashGuard lang={lang}>
    <div className="flex h-[100dvh] flex-col">
      <InstallBanner lang={lang} />
      <ChatApp
        appTabs
        className="min-h-0 flex-1"
        onSignOut={async () => {
          await chatApi.post('/auth/logout').catch(() => {});
          try {
            localStorage.removeItem('qc.account');
          } catch {
            /* private mode */
          }
          setSession('out');
        }}
      />
    </div>
    </CrashGuard>
  );
}

// The service worker carries phone notifications and makes the app
// installable from the browser; register it as soon as the page has loaded.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/chat-sw.js').catch(() => {});
  });
}

window.qodoLoadRecovery?.started();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Standalone />
  </StrictMode>
);
