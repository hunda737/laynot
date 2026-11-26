CREATE TABLE users (
    id                bigserial PRIMARY KEY,
    display_name      text        NOT NULL DEFAULT '',
    phone             text UNIQUE,                       -- E.164, set only once verified
    phone_verified_at timestamptz,
    lang              text        NOT NULL DEFAULT 'en'      CHECK (lang IN ('en', 'am')),
    tz_offset         integer     NOT NULL DEFAULT 180       CHECK (tz_offset BETWEEN -720 AND 840),
    adult             boolean     NOT NULL DEFAULT false,
    role              text        NOT NULL DEFAULT 'player'  CHECK (role IN ('player', 'editor', 'admin')),
    status            text        NOT NULL DEFAULT 'active'  CHECK (status IN ('active', 'banned', 'deleted')),
    created_at        timestamptz NOT NULL DEFAULT now(),
    last_seen_at      timestamptz NOT NULL DEFAULT now(),
    deleted_at        timestamptz
);

-- Ways to sign in other than the phone. Today only Telegram.
CREATE TABLE identities (
    user_id    bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider   text        NOT NULL CHECK (provider IN ('telegram')),
    subject    text        NOT NULL,                     -- the Telegram user id
    profile    jsonb       NOT NULL DEFAULT '{}',        -- username, first/last name as Telegram sent them
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_user_idx ON identities (user_id);

-- Refresh tokens are stored hashed. Each refresh replaces the token with a new one in the same family;
-- reusing a replaced token revokes the whole family.
CREATE TABLE refresh_tokens (
    id          bigserial PRIMARY KEY,
    user_id     bigint      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    family_id   uuid        NOT NULL,
    token_hash  bytea       NOT NULL UNIQUE,
    user_agent  text        NOT NULL DEFAULT '',
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    revoked_at  timestamptz
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);

CREATE TABLE otp_codes (
    id          bigserial PRIMARY KEY,
    phone       text        NOT NULL,
    purpose     text        NOT NULL CHECK (purpose IN ('login', 'link')),
    code_hash   bytea       NOT NULL,
    ip          text        NOT NULL DEFAULT '',
    attempts    integer     NOT NULL DEFAULT 0,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    consumed_at timestamptz
);
CREATE INDEX otp_codes_phone_idx ON otp_codes (phone, created_at DESC);
CREATE INDEX otp_codes_ip_idx ON otp_codes (ip, created_at DESC);
