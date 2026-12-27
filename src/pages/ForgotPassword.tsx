import { useState, type FormEvent } from 'react';
import { Logo } from '../components/Brand';
import { Field } from '../components/ui';
import { api, errorMessage } from '../lib/api';
import { useI18n } from '../lib/i18n';

export function ForgotPassword() {
  const { t, lang } = useI18n();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await api.post('/auth/password/request', { email: email.trim() });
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
          <h1 className="text-lg font-bold text-ink">{t('auth.forgotTitle')}</h1>
          {done ? (
            <p role="status" className="text-sm text-ink-muted">{t('auth.forgotSent')}</p>
          ) : (
            <>
              <p className="text-sm text-ink-muted">{t('auth.forgotHint')}</p>
              <Field label={t('auth.email')} required>
                <input type="email" className="field ltr text-start" autoComplete="email" required
                  value={email} onChange={(event) => setEmail(event.target.value)} />
              </Field>
              {error && <p role="alert" className="text-sm text-status-bad">{error}</p>}
              <button type="submit" className="btn-primary w-full" disabled={busy}>{t('auth.sendResetLink')}</button>
            </>
          )}
          <a href="/" className="block text-center text-sm text-brand-500">{t('auth.signIn')}</a>
        </form>
      </div>
    </main>
  );
}
