/** Qodo Chat — the API's shapes, as the client sees them. */

export type ConversationKind = 'direct' | 'group' | 'channel' | 'assistant';
export type MemberRole = 'owner' | 'admin' | 'member';
export type NotifyLevel = 'all' | 'mentions' | 'none';
export type TaskPriority = 'low' | 'normal' | 'high' | 'urgent';
export type TaskStatus = 'open' | 'done' | 'cancelled';

export interface Person {
  id: string;
  name: string;
  email: string | null;
  title: string;
  department: string;
  avatarColor: string | null;
  avatarUrl: string | null;
  isAdmin: boolean;
  online: boolean;
}

export interface ChatFile {
  id: string;
  conversationId: string;
  messageId: string | null;
  uploaderId: string;
  name: string;
  mime: string;
  size: number;
  createdAt: string;
}

export interface ChatTask {
  id: string;
  conversationId: string | null;
  sourceMessageId: string | null;
  cardMessageId: string | null;
  createdBy: string;
  assigneeId: string;
  title: string;
  details: string;
  dueDate: string | null;
  priority: TaskPriority;
  status: TaskStatus;
  statusLabel: { ar: string; en: string } | null;
  viaAssistant: boolean;
  externalId: string | null;
  externalRef: string | null;
  externalUrl: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ReplyPreview {
  id: string;
  seq: number;
  senderId: string;
  kind: string;
  body: string;
  deleted: boolean;
  hasFiles: boolean;
}

export interface Proposal {
  action: 'task' | 'message';
  assigneeIds: string[];
  title: string;
  details: string;
  dueDate: string | null;
  priority: TaskPriority;
  note: string;
}

export interface MessageMeta {
  event?: string;
  title?: string;
  targetIds?: string[];
  newOwnerId?: string;
  posting?: string;
  visibility?: string;
  onBehalfOf?: string;
  forwarded?: boolean;
  taskId?: string;
  assigneeId?: string;
  template?: string;
  proposal?: Proposal;
  assistantReply?: boolean;
  [key: string]: unknown;
}

export interface Message {
  id: string;
  conversationId: string;
  seq: number;
  senderId: string;
  kind: 'text' | 'system' | 'task';
  body: string;
  mentions: string[];
  mentionAll: boolean;
  replyToId: string | null;
  replyTo: ReplyPreview | null;
  meta: MessageMeta;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  reactions: { emoji: string; userIds: string[] }[];
  files: ChatFile[];
  task: ChatTask | null;
  pinned: boolean;
  fileCount?: number;
  /** Client-only: still on its way to the server, or failed. */
  pending?: 'sending' | 'failed';
  clientId?: string;
}

export interface Membership {
  role: MemberRole;
  joinedAt: string | null;
  lastReadSeq: number;
  clearedSeq: number;
  notifyLevel: NotifyLevel;
  mutedUntil: string | null;
  pinnedAt: string | null;
  archivedAt: string | null;
}

export interface Conversation {
  id: string;
  kind: ConversationKind;
  title: string | null;
  description: string;
  visibility: 'private' | 'public';
  posting: 'all' | 'admins';
  avatarColor: string | null;
  createdBy: string;
  createdAt: string;
  archivedAt: string | null;
  lastSeq: number;
  lastMessageAt: string | null;
  lastMessage: Message | null;
  peerId: string | null;
  memberCount: number | null;
  unread: number;
  unreadMentions: number;
  me: Membership | null;
}

export interface MemberInfo {
  userId: string;
  role: MemberRole;
  joinedAt: string;
  lastReadSeq: number | null;
  lastDeliveredSeq: number | null;
}

export interface ConversationDetail {
  conversation: Conversation;
  members: MemberInfo[];
  pins: Message[];
}

export interface Settings {
  desktopAlerts: boolean;
  sound: boolean;
  previews: boolean;
  enterToSend: boolean;
  readReceipts: boolean;
  dndUntil: string | null;
}

export interface Capabilities {
  mode: 'qodo' | 'standalone' | string;
  isAdmin: boolean;
  canSpeakAsAssistant: boolean;
  canCreateTasks: boolean;
  ai: { enabled: boolean; provider?: string; model?: string; features: string[] };
  /** Voice messages to Qodo Assistant (transcribed on the server). */
  voice?: boolean;
  watch?: boolean;
  push: { configured: boolean; publicKey: string | null; managedByHost?: boolean };
  taskSystem: string;
  limits: {
    messageLength: number;
    fileBytes: number;
    filesPerMessage: number;
    editWindowMs: number;
    typingTtlMs: number;
    groupMembers: number;
    dispatchRecipients: number;
  };
}

export interface Bootstrap {
  me: Person;
  people: Person[];
  conversations: Conversation[];
  settings: Settings;
  capabilities: Capabilities;
  assistantId: string;
  serverTime: string;
}

export interface ChannelListing {
  id: string;
  title: string;
  description: string;
  posting: 'all' | 'admins';
  avatarColor: string | null;
  memberCount: number;
  joined: boolean;
  lastMessageAt: string | null;
}

export interface NotifyEvent {
  conversationId: string;
  messageId: string;
  reason: 'message' | 'mention' | 'reply';
  title: string;
  body: string;
  senderId: string;
  link: string;
  sound: boolean;
  desktop: boolean;
}
