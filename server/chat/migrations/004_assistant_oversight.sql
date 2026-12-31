-- What the admin screen «محادثات مساعد» needs and nothing else recorded:
--
-- presence_days: the days each person actually had the app in front of them
-- (a request from a visible page, not a background tab's polling).
-- channel_messages: conversations with Mosaed that do not live in
-- qodo_chat.messages — Telegram, and the assistant panel inside Qodo.
CREATE TABLE qodo_chat.presence_days (
  org_id    text NOT NULL,
  user_id   text NOT NULL,
  day       date NOT NULL,
  first_at  timestamptz NOT NULL DEFAULT now(),
  last_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id, day)
);
CREATE INDEX presence_days_by_day ON qodo_chat.presence_days (org_id, day);

CREATE TABLE qodo_chat.channel_messages (
  id           bigserial PRIMARY KEY,
  org_id       text NOT NULL,
  user_id      text NOT NULL,
  channel      text NOT NULL CHECK (channel IN ('telegram', 'panel')),
  from_person  boolean NOT NULL,
  body         text NOT NULL DEFAULT '',
  meta         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX channel_messages_by_time ON qodo_chat.channel_messages (org_id, created_at);
CREATE INDEX channel_messages_by_user ON qodo_chat.channel_messages (org_id, user_id, created_at);

CREATE INDEX messages_by_time ON qodo_chat.messages (org_id, created_at);
