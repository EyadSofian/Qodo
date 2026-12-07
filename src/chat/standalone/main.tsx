/**
 * Qodo Chat — standalone entry.
 *
 * Signs in against the chat's own accounts (or arrives already signed in
 * through workspace single sign-on), then renders the same <ChatApp> the
 * workspace embeds.
 */

import { StrictMode, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import './standalone.css';
import '../chat.css';
import { ChatApp } from '../ChatApp';
import { ChatApiError, chatApi, onChatUnauthorized } from '../api';
import { makeT, useChatLang } from '../i18n';

type Session = 'checking' | 'in' | 'out';

function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [lang, setLang] = useChatLang();
  const t = makeT(lang);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [orgName, setOrgName] = useState('Qodo Chat');

  useEffect(() => {
    chatApi
      .get<{ orgName: string }>('/auth/config')
      .then((config) => setOrgName(config.orgName))
      .catch(() => {});
  }, []);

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

  return (
    <div className="qc-root flex min-h-[100dvh] items-center justify-center bg-qc-bg px-4" dir={lang === 'ar' ? 'rtl' : 'ltr'} lang={lang}>
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center gap-3">
          <img src="/chat-icon.svg" alt="" className="h-10 w-10" />
          <div>
            <p className="text-[18px] font-semibold text-qc-text">Qodo Chat</p>
            <p className="text-[12.5px] text-qc-muted">{orgName}</p>
          </div>
        </div>
        <form onSubmit={submit} className="space-y-4 rounded-lg border border-qc-line bg-qc-panel p-5 shadow-sm">
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-qc-muted">{t('email')}</span>
            <input
              type="email"
              dir="ltr"
              autoComplete="username"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="h-10 w-full rounded-lg border border-qc-line bg-qc-panel px-3 text-[13.5px] text-qc-text focus:border-qc-primary focus:outline-none focus:ring-2 focus:ring-qc-primary/15"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[12px] font-medium text-qc-muted">{t('password')}</span>
            <input
              type="password"
              dir="ltr"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="h-10 w-full rounded-lg border border-qc-line bg-qc-panel px-3 text-[13.5px] text-qc-text focus:border-qc-primary focus:outline-none focus:ring-2 focus:ring-qc-primary/15"
            />
          </label>
          {error && <p className="text-[12.5px] text-qc-danger" role="alert">{error}</p>}
          <button
            type="submit"
            disabled={busy}
            className="h-10 w-full rounded-lg bg-qc-primary text-[13.5px] font-semibold text-qc-on-primary hover:bg-qc-primary-strong disabled:opacity-60"
          >
            {t('signIn')}
          </button>
        </form>
        <div className="mt-4 flex justify-center gap-3 text-[12px] text-qc-muted">
          <button type="button" onClick={() => setLang('ar')} className={lang === 'ar' ? 'font-semibold text-qc-text' : ''}>العربية</button>
          <span>·</span>
          <button type="button" onClick={() => setLang('en')} className={lang === 'en' ? 'font-semibold text-qc-text' : ''}>English</button>
        </div>
      </div>
    </div>
  );
}

function Standalone() {
  const [session, setSession] = useState<Session>('checking');

  useEffect(() => {
    chatApi
      .get('/unread')
      .then(() => setSession('in'))
      .catch((error: ChatApiError) => setSession(error.status === 401 ? 'out' : 'in'));
    return onChatUnauthorized(() => setSession('out'));
  }, []);

  if (session === 'checking') return <div className="qc-root min-h-[100dvh] bg-qc-bg" />;
  if (session === 'out') return <Login onSignedIn={() => setSession('in')} />;
  return (
    <ChatApp
      className="h-[100dvh]"
      onSignOut={async () => {
        await chatApi.post('/auth/logout').catch(() => {});
        setSession('out');
      }}
    />
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Standalone />
  </StrictMode>
);
