import { useLocation, useNavigate } from 'react-router-dom';
import { ChatApp } from '../chat/ChatApp';
import { useI18n } from '../lib/i18n';

/**
 * Qodo Chat inside the workspace. The chat is its own module (src/chat/) that
 * also ships as a standalone app; here it borrows the workspace's language and
 * router and fills the space under the top bar.
 */
export function Chat() {
  const { lang } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <ChatApp
      embedded
      linkSearch={location.search}
      lang={lang}
      navigate={(url) => navigate(url)}
      className="h-[calc(100dvh-var(--topbar-h)-var(--sat))]"
    />
  );
}

export default Chat;
