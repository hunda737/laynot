-- Reminders the bot has sent to editors and admins about the Daily Challenge. The key is what keeps a
-- restart, or a second copy of the server, from sending the same reminder twice.
CREATE TABLE staff_alerts (
    day     date        NOT NULL,
    kind    text        NOT NULL CHECK (kind IN ('morning', 'evening', 'reserve')),
    sent_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (day, kind)
);
