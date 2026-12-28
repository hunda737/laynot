-- A username and password for the admin portal. Only editors and admins have one; players sign in with Telegram.
CREATE TABLE staff_logins (
    user_id       bigint      PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    username      text        NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9._-]{3,32}$'),   -- stored in lower case
    password_hash text        NOT NULL,                 -- pbkdf2-sha256$rounds$salt$key
    updated_by    bigint      REFERENCES users (id),    -- null when set from the command line
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Tries that did not succeed, to slow down guessing. Rows are only kept for an hour.
CREATE TABLE staff_login_failures (
    id         bigserial   PRIMARY KEY,
    username   text        NOT NULL,                    -- as typed, or '' when it can't be a username
    ip         text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_login_failures_username_idx ON staff_login_failures (username, created_at);
CREATE INDEX staff_login_failures_ip_idx ON staff_login_failures (ip, created_at);
