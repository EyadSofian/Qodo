import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { MessagesSquare, X } from 'lucide-react';
import { useChatAlerts } from '../chat/embed';
import type { NotifyEvent } from '../chat/types';
import { routeChatAlert } from '../chat/alertClaims';

/**
 * A chat message arriving while the person is on another page of the
 * workspace: a quiet card in the corner that opens the conversation, or a
 * desktop notification when the tab is in the background. On the chat page
 * the chat handles its own alerts, so this stays silent there.
 */
export function ChatAlert({ enabled, label }: { enabled: boolean; label: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [alert, setAlert] = useState<NotifyEvent | null>(null);
  const pathRef = useRef(location.pathname);
  pathRef.current = location.pathname;

  useChatAlerts(
    enabled,
    () => pathRef.current.startsWith('/chat'),
    (event) =>
      routeChatAlert(
        event.messageId,
        () => setAlert(event),
        () => {
          if (!event.desktop || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
          const notification = new Notification(event.title, { body: event.body, tag: `qodo-chat-${event.messageId}` });
          notification.onclick = () => {
            window.focus();
            navigate(event.link);
            notification.close();
          };
        }
      )
  );

  useEffect(() => {
    if (!alert) return;
    const timer = setTimeout(() => setAlert(null), 6500);
    return () => clearTimeout(timer);
  }, [alert]);

  if (!alert) return null;
  return (
    <div className="fixed bottom-24 end-4 z-[65] w-[min(340px,calc(100vw-2rem))] md:bottom-6" role="status">
      <div className="flex items-start gap-3 rounded-lg border border-neutral-200 bg-white p-3 shadow-lg">
        <button
          type="button"
          onClick={() => {
            navigate(alert.link);
            setAlert(null);
          }}
          className="flex min-w-0 flex-1 items-start gap-3 text-start"
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-neutral-100 text-neutral-600">
            <MessagesSquare size={16} />
          </span>
          <span className="min-w-0">
            <span className="block text-[11px] font-medium text-neutral-500">{label}</span>
            <span className="block truncate text-[13px] font-semibold text-neutral-900">{alert.title}</span>
            <span className="line-clamp-2 block text-[12.5px] text-neutral-600">{alert.body}</span>
          </span>
        </button>
        <button type="button" onClick={() => setAlert(null)} className="text-neutral-400 hover:text-neutral-700" aria-label="×">
          <X size={15} />
        </button>
      </div>
    </div>
  );
}
