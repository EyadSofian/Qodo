-- Why people land on the «مساعد» login screen. One row per sign-in, per
-- session the server refused (with the reason it refused it), per sign-out
-- and per "the app dropped me" report from a phone — so «بيعمل sign out كل
-- شوية» can be answered from data: which person, which device, how often and
-- why. Kept 90 days (swept by the chat module).
CREATE TABLE qodo_chat.session_events (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  account_id  text,
  kind        text NOT NULL CHECK (kind IN ('sign_in', 'refused', 'sign_out', 'dropped')),
  reason      text NOT NULL DEFAULT '',
  device      text NOT NULL DEFAULT '',
  detail      text NOT NULL DEFAULT ''
);

CREATE INDEX session_events_by_account ON qodo_chat.session_events (account_id, at);
CREATE INDEX session_events_by_time ON qodo_chat.session_events (at);
