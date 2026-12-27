-- Referrals: one code per player, one referral per invited player, and an audit trail.

-- A player's own code. It is also their friend code (friends and leagues reuse it).
CREATE TABLE referral_codes (
    user_id    bigint      PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    code       text        NOT NULL UNIQUE CHECK (code ~ '^[0-9a-z]{6,12}$'),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- referee_id is unique: a player can be invited once. The row stays when either player is deleted
-- (the users row is kept), so the history and the totals stay true.
CREATE TABLE referrals (
    id                bigserial PRIMARY KEY,
    referrer_id       bigint      NOT NULL REFERENCES users (id),
    referee_id        bigint      NOT NULL UNIQUE REFERENCES users (id),
    status            text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'qualified', 'rewarded', 'revoked')),
    flagged           boolean     NOT NULL DEFAULT false,
    flag_reason       text        NOT NULL DEFAULT '',
    coins_paid        integer     NOT NULL DEFAULT 0 CHECK (coins_paid >= 0),   -- to the inviter
    referee_paid_at   timestamptz,                                              -- when the friend's own coins were paid
    created_at        timestamptz NOT NULL DEFAULT now(),
    qualified_at      timestamptz,
    rewarded_at       timestamptz,
    revoked_at        timestamptz,
    CHECK (referrer_id <> referee_id)
);
CREATE INDEX referrals_referrer_idx ON referrals (referrer_id, created_at DESC);
CREATE INDEX referrals_status_idx ON referrals (status);

CREATE TABLE referral_events (
    id          bigserial PRIMARY KEY,
    referral_id bigint      NOT NULL REFERENCES referrals (id) ON DELETE CASCADE,
    action      text        NOT NULL CHECK (action IN ('claimed', 'qualified', 'rewarded', 'referee_paid', 'revoked', 'flagged', 'unflagged')),
    actor_id    bigint      REFERENCES users (id),   -- null when the system did it
    note        text        NOT NULL DEFAULT '',
    data        jsonb       NOT NULL DEFAULT '{}',
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX referral_events_referral_idx ON referral_events (referral_id, id);
