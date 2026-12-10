CREATE TABLE instance_settings (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    password_min_length INTEGER NOT NULL DEFAULT 12 CHECK (password_min_length BETWEEN 10 AND 64),
    password_require_uppercase BOOLEAN NOT NULL DEFAULT FALSE,
    password_require_lowercase BOOLEAN NOT NULL DEFAULT FALSE,
    password_require_digit BOOLEAN NOT NULL DEFAULT FALSE,
    password_require_special BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO instance_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
