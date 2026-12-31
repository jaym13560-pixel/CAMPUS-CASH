CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT,
  university TEXT NOT NULL,
  student_number TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student','admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS jobs (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  requirements TEXT DEFAULT '',
  pay_kes INTEGER NOT NULL CHECK (pay_kes >= 0),
  slots INTEGER NOT NULL DEFAULT 1 CHECK (slots > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','closed')),
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS job_applications (
  id BIGSERIAL PRIMARY KEY,
  job_id BIGINT NOT NULL REFERENCES jobs(id),
  user_id BIGINT NOT NULL REFERENCES users(id),
  message TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(job_id,user_id)
);
CREATE TABLE IF NOT EXISTS surveys (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  sponsor TEXT NOT NULL,
  reward_kes INTEGER NOT NULL CHECK (reward_kes >= 0),
  funded_slots INTEGER NOT NULL CHECK (funded_slots > 0),
  approved_slots INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','paused','closed','rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS survey_submissions (
  id BIGSERIAL PRIMARY KEY,
  survey_id BIGINT NOT NULL REFERENCES surveys(id),
  user_id BIGINT NOT NULL REFERENCES users(id),
  response TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewed_by BIGINT REFERENCES users(id),
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(survey_id,user_id)
);
CREATE TABLE IF NOT EXISTS wallet_ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes <> 0),
  entry_type TEXT NOT NULL CHECK (entry_type IN ('job_reward','survey_reward','withdrawal','adjustment','reversal')),
  reference TEXT NOT NULL,
  description TEXT NOT NULL,
  created_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id,reference)
);
CREATE TABLE IF NOT EXISTS withdrawals (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','paid','rejected')),
  mpesa_receipt TEXT,
  admin_note TEXT,
  processed_by BIGINT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS memberships (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ends_at TIMESTAMPTZ NOT NULL,
  amount_kes INTEGER NOT NULL DEFAULT 200,
  payment_reference TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','expired','cancelled'))
);
CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs(status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_surveys_status_created ON surveys(status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON wallet_ledger(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON withdrawals(status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_applications_user ON job_applications(user_id,created_at DESC);


CREATE TABLE IF NOT EXISTS payments (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL DEFAULT 'premium_membership',
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  phone TEXT NOT NULL,
  account_reference TEXT NOT NULL UNIQUE,
  merchant_request_id TEXT,
  checkout_request_id TEXT UNIQUE,
  mpesa_receipt TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','success','failed')),
  result_code TEXT,
  result_description TEXT,
  callback_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_payments_user_created ON payments(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_status_created ON payments(status,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_payment_reference ON memberships(payment_reference) WHERE payment_reference IS NOT NULL;

CREATE TABLE IF NOT EXISTS photo_tasks (
 id BIGSERIAL PRIMARY KEY,
 title TEXT NOT NULL,
 description TEXT NOT NULL,
 category TEXT NOT NULL DEFAULT 'general',
 reward_kes INTEGER NOT NULL DEFAULT 0 CHECK (reward_kes >= 0),
 funded_slots INTEGER NOT NULL CHECK (funded_slots > 0),
 approved_slots INTEGER NOT NULL DEFAULT 0,
 sponsor TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','paused','closed','rejected')),
 created_by BIGINT REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS photo_submissions (
 id BIGSERIAL PRIMARY KEY,
 task_id BIGINT NOT NULL REFERENCES photo_tasks(id),
 user_id BIGINT NOT NULL REFERENCES users(id),
 photo BYTEA NOT NULL,
 mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
 file_size INTEGER NOT NULL,
 caption TEXT NOT NULL DEFAULT '',
 consent_publication BOOLEAN NOT NULL DEFAULT FALSE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
 reviewed_by BIGINT REFERENCES users(id),
 reviewed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 UNIQUE(task_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_photo_submissions_status ON photo_submissions(status,created_at DESC);

CREATE TABLE IF NOT EXISTS photo_tasks (
 id BIGSERIAL PRIMARY KEY,
 title TEXT NOT NULL,
 description TEXT NOT NULL,
 category TEXT NOT NULL DEFAULT 'general',
 reward_kes INTEGER NOT NULL DEFAULT 0 CHECK (reward_kes >= 0),
 funded_slots INTEGER NOT NULL CHECK (funded_slots > 0),
 approved_slots INTEGER NOT NULL DEFAULT 0,
 sponsor TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','paused','closed','rejected')),
 created_by BIGINT REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS photo_submissions (
 id BIGSERIAL PRIMARY KEY,
 task_id BIGINT NOT NULL REFERENCES photo_tasks(id),
 user_id BIGINT NOT NULL REFERENCES users(id),
 photo BYTEA NOT NULL,
 mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
 file_size INTEGER NOT NULL,
 caption TEXT NOT NULL DEFAULT '',
 consent_publication BOOLEAN NOT NULL DEFAULT FALSE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
 reviewed_by BIGINT REFERENCES users(id),
 reviewed_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 UNIQUE(task_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_photo_submissions_status ON photo_submissions(status,created_at DESC);
