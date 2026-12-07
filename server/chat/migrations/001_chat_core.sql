-- Qodo Chat — core schema.
--
-- Everything the module owns lives in `qodo_chat`, so the honest rollback is
-- one `DROP SCHEMA qodo_chat CASCADE` and no other module is touched by it.
-- User ids are text, not foreign keys: the people come from whichever identity
-- adapter is running (the Qodo workspace, or the standalone accounts table at
-- the bottom of this file), and the chat must not care which.

-- ── conversations ────────────────────────────────────────────────────────
-- One row per direct chat, group, channel or assistant thread. `last_seq` is
-- the per-conversation message counter: messages are ordered by it, read state
-- is a position in it, and incrementing it inside the insert transaction takes
-- a row lock that serialises writers to the same conversation, so two
-- messages can never claim the same number.
CREATE TABLE qodo_chat.conversations (
  id               uuid PRIMARY KEY,
  org_id           text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('direct', 'group', 'channel', 'assistant')),
  title            text,
  description      text NOT NULL DEFAULT '',
  -- Channels only: a public channel can be found and joined by anyone in the
  -- organisation; a private one is invitation-only like a group.
  visibility       text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  -- 'admins' turns a channel into an announcement feed.
  posting          text NOT NULL DEFAULT 'all' CHECK (posting IN ('all', 'admins')),
  -- Direct and assistant conversations are unique per pair; this key enforces
  -- it in the database instead of hoping two simultaneous "open chat" clicks
  -- do not race.
  direct_key       text,
  avatar_color     text,
  created_by       text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  archived_at      timestamptz,
  last_seq         bigint NOT NULL DEFAULT 0,
  last_message_at  timestamptz
);

CREATE UNIQUE INDEX conversations_direct_key ON qodo_chat.conversations (org_id, direct_key)
  WHERE direct_key IS NOT NULL;
CREATE INDEX conversations_public_channels ON qodo_chat.conversations (org_id)
  WHERE kind = 'channel' AND visibility = 'public' AND archived_at IS NULL;

-- ── members ──────────────────────────────────────────────────────────────
-- Read state is a position (`last_read_seq`), not a row per message per
-- reader: unread = messages after the position. Leaving keeps the row with
-- `left_at` set, so history of who was in the room survives and a rejoin
-- restores the same row.
CREATE TABLE qodo_chat.members (
  conversation_id    uuid NOT NULL REFERENCES qodo_chat.conversations (id) ON DELETE CASCADE,
  user_id            text NOT NULL,
  org_id             text NOT NULL,
  role               text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  joined_at          timestamptz NOT NULL DEFAULT now(),
  left_at            timestamptz,
  last_read_seq      bigint NOT NULL DEFAULT 0,
  last_delivered_seq bigint NOT NULL DEFAULT 0,
  -- Messages at or below this are hidden for this member ("clear chat"), and
  -- it is also where a newcomer's view of a channel starts.
  cleared_seq        bigint NOT NULL DEFAULT 0,
  notify_level       text NOT NULL DEFAULT 'all' CHECK (notify_level IN ('all', 'mentions', 'none')),
  muted_until        timestamptz,
  pinned_at          timestamptz,
  archived_at        timestamptz,
  PRIMARY KEY (conversation_id, user_id)
);

CREATE INDEX members_by_user ON qodo_chat.members (org_id, user_id) WHERE left_at IS NULL;

-- ── messages ─────────────────────────────────────────────────────────────
CREATE TABLE qodo_chat.messages (
  id               uuid PRIMARY KEY,
  conversation_id  uuid NOT NULL REFERENCES qodo_chat.conversations (id) ON DELETE CASCADE,
  org_id           text NOT NULL,
  seq              bigint NOT NULL,
  sender_id        text NOT NULL,
  kind             text NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'system', 'task')),
  body             text NOT NULL DEFAULT '',
  -- Read out of the body (`<@id>` tokens) at write time and kept, so what
  -- rang somebody's bell and what is highlighted later can never differ.
  mentions         text[] NOT NULL DEFAULT '{}',
  mention_all      boolean NOT NULL DEFAULT false,
  reply_to_id      uuid REFERENCES qodo_chat.messages (id) ON DELETE SET NULL,
  meta             jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The client's idempotency key: a retried send after a dropped connection
  -- returns the message already stored instead of posting it twice.
  client_id        text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  edited_at        timestamptz,
  deleted_at       timestamptz,
  deleted_by       text,
  UNIQUE (conversation_id, seq)
);

CREATE UNIQUE INDEX messages_client_id ON qodo_chat.messages (conversation_id, sender_id, client_id)
  WHERE client_id IS NOT NULL;
CREATE INDEX messages_mentions ON qodo_chat.messages USING gin (mentions);
CREATE INDEX messages_reply_to ON qodo_chat.messages (reply_to_id) WHERE reply_to_id IS NOT NULL;

CREATE TABLE qodo_chat.reactions (
  message_id  uuid NOT NULL REFERENCES qodo_chat.messages (id) ON DELETE CASCADE,
  user_id     text NOT NULL,
  emoji       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE qodo_chat.pins (
  conversation_id uuid NOT NULL REFERENCES qodo_chat.conversations (id) ON DELETE CASCADE,
  message_id      uuid NOT NULL REFERENCES qodo_chat.messages (id) ON DELETE CASCADE,
  pinned_by       text NOT NULL,
  pinned_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, message_id)
);

-- ── files ────────────────────────────────────────────────────────────────
-- Metadata and bytes are separate tables so listing a conversation's files
-- never reads the bytes. A file with no message is a composer draft: only its
-- uploader can see it, and the sweeper deletes drafts nobody sent.
CREATE TABLE qodo_chat.files (
  id              uuid PRIMARY KEY,
  org_id          text NOT NULL,
  conversation_id uuid NOT NULL REFERENCES qodo_chat.conversations (id) ON DELETE CASCADE,
  message_id      uuid REFERENCES qodo_chat.messages (id) ON DELETE SET NULL,
  uploader_id     text NOT NULL,
  name            text NOT NULL,
  mime            text NOT NULL,
  size            integer NOT NULL CHECK (size > 0),
  sha256          text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX files_by_message ON qodo_chat.files (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX files_by_conversation ON qodo_chat.files (conversation_id, created_at DESC);

CREATE TABLE qodo_chat.file_blobs (
  file_id uuid PRIMARY KEY REFERENCES qodo_chat.files (id) ON DELETE CASCADE,
  bytes   bytea NOT NULL
);

-- ── tasks raised from chat ───────────────────────────────────────────────
-- The chat's record of a task it raised. Inside the Qodo workspace the task
-- itself lives in Task Management and `external_*` points at it; standalone,
-- this row *is* the task.
CREATE TABLE qodo_chat.tasks (
  id               uuid PRIMARY KEY,
  org_id           text NOT NULL,
  conversation_id  uuid REFERENCES qodo_chat.conversations (id) ON DELETE SET NULL,
  source_message_id uuid REFERENCES qodo_chat.messages (id) ON DELETE SET NULL,
  card_message_id  uuid REFERENCES qodo_chat.messages (id) ON DELETE SET NULL,
  created_by       text NOT NULL,
  assignee_id      text NOT NULL,
  title            text NOT NULL,
  details          text NOT NULL DEFAULT '',
  due_date         date,
  priority         text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  via_assistant    boolean NOT NULL DEFAULT false,
  external_id      text,
  external_ref     text,
  external_url     text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  completed_at     timestamptz
);

CREATE INDEX tasks_by_assignee ON qodo_chat.tasks (org_id, assignee_id, created_at DESC);
CREATE INDEX tasks_by_creator ON qodo_chat.tasks (org_id, created_by, created_at DESC);

-- ── per-person settings ──────────────────────────────────────────────────
CREATE TABLE qodo_chat.user_settings (
  org_id          text NOT NULL,
  user_id         text NOT NULL,
  desktop_alerts  boolean NOT NULL DEFAULT true,
  sound           boolean NOT NULL DEFAULT true,
  previews        boolean NOT NULL DEFAULT true,
  enter_to_send   boolean NOT NULL DEFAULT true,
  read_receipts   boolean NOT NULL DEFAULT true,
  dnd_until       timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);

-- ── audit ────────────────────────────────────────────────────────────────
-- Append-only. The trigger refuses UPDATE and DELETE, so "the log says so" is
-- something the database guarantees rather than something the code promises.
-- Message bodies never go here; who-did-what-to-which-room does.
CREATE TABLE qodo_chat.audit (
  id              bigserial PRIMARY KEY,
  org_id          text NOT NULL,
  actor_id        text NOT NULL,
  action          text NOT NULL,
  conversation_id uuid,
  target_id       text,
  meta            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX audit_by_org ON qodo_chat.audit (org_id, created_at DESC);

CREATE FUNCTION qodo_chat.refuse_audit_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'qodo_chat.audit is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_append_only
  BEFORE UPDATE OR DELETE ON qodo_chat.audit
  FOR EACH ROW EXECUTE FUNCTION qodo_chat.refuse_audit_change();

-- ── standalone deployment only ───────────────────────────────────────────
-- Inside the Qodo workspace people, sessions and phone push belong to the
-- workspace and these two tables stay empty.
CREATE TABLE qodo_chat.accounts (
  id             text PRIMARY KEY,
  org_id         text NOT NULL,
  email          text NOT NULL,
  name           text NOT NULL,
  password_hash  text,
  role           text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  title          text NOT NULL DEFAULT '',
  department     text NOT NULL DEFAULT '',
  avatar_color   text,
  session_epoch  integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz
);

CREATE UNIQUE INDEX accounts_email ON qodo_chat.accounts (org_id, lower(email));

CREATE TABLE qodo_chat.push_subscriptions (
  endpoint    text PRIMARY KEY,
  org_id      text NOT NULL,
  user_id     text NOT NULL,
  keys        jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX push_by_user ON qodo_chat.push_subscriptions (org_id, user_id);
