import { useState, type FormEvent } from 'react';
import { Logo } from '../components/Brand';
import { Field } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { useI18n } from '../lib/i18n';

export function ResetPassword() {
  const { t, lang } = useI18n();
  const [token] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token'));
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (confirmation !== password) {
      setError(t('auth.passwordMismatch'));
      return;
    }
    setError('');
    setBusy(true);
    try {
      await api.post('/auth/password/reset', { token, password });
      window.history.replaceState(window.history.state, '', window.location.pathname);
      setPassword('');
      setConfirmation('');
      setDone(true);
    } catch (failure) {
      setError(errorMessage(failure, lang));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-brand-500 px-5 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-7 flex justify-center"><Logo tone="white" height={96} /></div>
        <form onSubmit={submit} className="space-y-4 rounded-3xl bg-white p-6 shadow-panel">
          <h1 className="text-lg font-bold text-ink">{t('auth.resetPassword')}</h1>
          {done || !token ? (
            <>
              <p role="status" className="text-sm text-ink-muted">
                {t(done ? 'auth.passwordResetDone' : 'auth.passwordResetInvalid')}
              </p>
              <a href="/" className="btn-primary w-full">{t('auth.signIn')}</a>
            </>
          ) : (
            <>
              <Field label={t('auth.newPassword')} required>
                <input type="password" className="input" autoComplete="new-password" minLength={8} maxLength={72}
                  required value={password} onChange={(event) => setPassword(event.target.value)} />
              </Field>
              <Field label={t('auth.confirmPassword')} required>
                <input type="password" className="input" autoComplete="new-password" minLength={8} maxLength={72}
                  required value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
              </Field>
              {error && <p className="text-sm text-status-bad" role="alert">{error}</p>}
              <button type="submit" className="btn-primary w-full" disabled={busy}>{t('auth.resetPassword')}</button>
            </>
          )}
        </form>
      </div>
    </main>
  );
}
