/** Qodo Chat — what every component may ask of the app shell. */

import { createContext, useContext } from 'react';
import type { ChatLang, Translate } from './i18n';
import type { Message } from './types';

export type ChatView = 'chats' | 'mentions' | 'tasks' | 'settings' | 'admin';

export type DialogRequest =
  | { type: 'newChat' }
  | { type: 'newGroup' }
  | { type: 'newChannel' }
  | { type: 'browseChannels' }
  | { type: 'task'; conversationId?: string; message?: Message; assigneeIds?: string[]; prefill?: Partial<TaskPrefill> }
  | { type: 'dispatch'; prefill?: { recipientIds?: string[]; body?: string } }
  | { type: 'forward'; conversationId: string; message: Message }
  | { type: 'messageInfo'; conversationId: string; message: Message }
  | { type: 'editRoom'; conversationId: string }
  | { type: 'addMembers'; conversationId: string }
  | { type: 'ai'; conversationId: string; mode: 'summary' | 'tasks' };

export interface TaskPrefill {
  title: string;
  details: string;
  dueDate: string | null;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  note: string;
  asAssistant: boolean;
}

export interface ChatContextValue {
  t: Translate;
  lang: ChatLang;
  setLang?: (lang: ChatLang) => void;
  theme: 'light' | 'dark' | 'system';
  setTheme: (theme: 'light' | 'dark' | 'system') => void;
  embedded: boolean;
  view: ChatView;
  setView: (view: ChatView) => void;
  openConversation: (id: string, target?: { seq?: number; messageId?: string | null }) => void;
  closeConversation: () => void;
  openDialog: (request: DialogRequest) => void;
  signOut?: () => void;
  /** Same-origin links (a task in Task Management) go through the host's router when embedded. */
  navigate: (url: string) => void;
}

export const ChatContext = createContext<ChatContextValue | null>(null);

export function useChatContext() {
  const value = useContext(ChatContext);
  if (!value) throw new Error('Qodo Chat components must render inside <ChatApp>');
  return value;
}
