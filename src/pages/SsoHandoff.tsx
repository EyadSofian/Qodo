/**
 * Single sign-on handoff: `/sso/:appId`.
 *
 * A sibling app (today: the standalone Qodo Chat) sends a signed-out visitor
 * here. The workspace is the identity provider: once the person is signed in
 * (the Gate shows the login screen first if not), this page asks the server for
 * a five-minute token scoped to that app and posts it to the app in a form —
 * a top-level navigation, so the app sets its own first-party session cookie.
 *
 * The token never appears in a URL, and the destination is not a parameter:
 * the server answers with the one address configured for that app, so this page
 * cannot be used to hand a token to anyone else. See docs/SSO.md.
 */

import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { LogoMark } from '../components/Brand';
import { api } from '../lib/api';
import { useI18n } from '../lib/i18n';

interface Handoff {
  token: string;
  action: string;
}

export default function SsoHandoff() {
  const { appId = '' } = useParams();
  const [search] = useSearchParams();
  const { t } = useI18n();
  const form = useRef<HTMLFormElement>(null);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .post<Handoff>('/auth/sso/handoff', { appId })
      .then((value) => live && setHandoff(value))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [appId]);

  useEffect(() => {
    if (handoff) form.current?.submit();
  }, [handoff]);

  return (
    <div className="grid min-h-[100dvh] place-items-center bg-surface-bg px-5">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <LogoMark size={56} />
        {failed ? (
          <>
            <p className="text-[16px] font-bold text-ink">{t('sso.failedTitle')}</p>
            <p className="text-[13.5px] text-ink-muted">{t('sso.failedBody')}</p>
            <a href="/" className="btn-primary btn-sm">
              {t('common.home')}
            </a>
          </>
        ) : (
          <>
            <span className="h-6 w-6 animate-spin rounded-full border-2 border-surface-line border-t-brand-500" aria-hidden="true" />
            <p className="text-[14px] font-semibold text-ink-muted">{t('sso.signingIn')}</p>
          </>
        )}
        {handoff && (
          <form ref={form} method="post" action={handoff.action} className="hidden">
            <input type="hidden" name="token" value={handoff.token} />
            {appId === 'insights' && <input type="hidden" name="next" value={search.get('next') || '/'} />}
            {/* «مساعد» on an iPhone Home Screen: this sign-in is paired with the app, which claims its own session. */}
            {appId === 'chat' && search.get('state') && <input type="hidden" name="state" value={search.get('state') ?? ''} />}
          </form>
        )}
      </div>
    </div>
  );
}
