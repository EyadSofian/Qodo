-- When each person's read and delivered positions moved, so «معلومات الرسالة»
-- can say «قرأها ١٠:٤٢» and not only «قرأها». Read state stays a position on
-- `members`; a row here is written each time that position moves forward, and
-- a message's time for someone is the earliest row at or past its seq.
-- Messages read before this table existed simply have no time.
CREATE TABLE qodo_chat.receipt_marks (
  conversation_id uuid NOT NULL REFERENCES qodo_chat.conversations (id) ON DELETE CASCADE,
  user_id         text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('read', 'delivered')),
  seq             bigint NOT NULL,
  at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id, kind, seq)
);

CREATE INDEX receipt_marks_by_time ON qodo_chat.receipt_marks (at);
