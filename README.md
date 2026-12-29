# CAMPUS CASH

A Kenya-focused student opportunities platform for legitimate paid work, sponsor-funded surveys and transparent payouts.

## Stack
- Node.js + Express API
- PostgreSQL
- Vanilla HTML, CSS and JavaScript
- Render deployment via `render.yaml`

## Core principles
- Free student registration.
- No pay-to-withdraw fees and no pyramid/referral payout schemes.
- Survey rewards are credited only after an administrator verifies completion and confirms sponsor funding.
- Jobs are moderated; prohibited academic cheating and exam completion are not allowed.
- Premium membership is optional, time-limited and never auto-renews.
- Wallet balances are backed by approved ledger entries, not fabricated display balances.
- M-Pesa disbursements remain manual until valid Daraja production credentials and a tested payout integration are configured.

## Local setup
1. Install Node.js 20+ and PostgreSQL.
2. Copy `.env.example` to `.env` and set `DATABASE_URL`, session secret and admin bootstrap credentials.
3. Run `npm install`.
4. Run `npm start`.
5. Open http://localhost:3000.

The server applies `schema.sql` at startup. Set `DATABASE_URL` to a PostgreSQL database you control.

## Render
The included Blueprint creates a Node web service and PostgreSQL database. Review the Blueprint plan in Render before applying it. Set the admin bootstrap values and a strong session secret in Render environment settings.

## Admin bootstrap
Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before first startup. The first admin is created if that email does not already exist. Change the password after first login.

## Important production checklist
- Configure and verify email/phone ownership and account recovery.
- Publish privacy policy, terms, complaint process and business contact details.
- Confirm Kenyan legal, tax, consumer-protection and data-protection obligations.
- Secure sponsor contracts and prefund every reward campaign.
- Add a reviewed Daraja integration only after Safaricom approval and credential validation.
- Test backups, restore procedures, rate limits, monitoring and payout reconciliation.
