-- Messages an admin writes in the portal and the bot sends to players in their chats. The bot knows who can
-- be written to, so it does the sending and reports the counts back.
CREATE TABLE broadcast_images (
    id           bigserial PRIMARY KEY,
    content_type text        NOT NULL,
    data         bytea       NOT NULL,
    created_by   bigint      NOT NULL REFERENCES users (id),
    created_at   timestamptz NOT NULL
);

CREATE TABLE broadcasts (
    id               bigserial PRIMARY KEY,
    title            text        NOT NULL,
    body             text        NOT NULL,
    image_id         bigint      REFERENCES broadcast_images (id),
    buttons          jsonb       NOT NULL DEFAULT '[]',   -- [{"text", "kind": "play" | "link", "url"}]
    audience         text        NOT NULL CHECK (audience IN ('all', 'en', 'am')),
    test_telegram_id bigint,                              -- set for a test: it goes only to this person
    status           text        NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'done', 'cancelled')),
    total            int         NOT NULL DEFAULT 0,
    sent             int         NOT NULL DEFAULT 0,
    blocked          int         NOT NULL DEFAULT 0,      -- had blocked the bot
    failed           int         NOT NULL DEFAULT 0,
    created_by       bigint      NOT NULL REFERENCES users (id),
    created_at       timestamptz NOT NULL,
    finished_at      timestamptz
);
CREATE INDEX broadcasts_open_idx ON broadcasts (id) WHERE status IN ('queued', 'sending');
