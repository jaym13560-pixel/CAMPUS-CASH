# Security and launch checklist

This repository is an initial implementation, not a completed security audit.

Before public launch:
- Set a unique, random SESSION_SECRET of at least 32 characters.
- Use a dedicated production PostgreSQL database and restrict network access.
- Configure HTTPS and verify secure cookies through the Render domain.
- Add email/phone verification, account recovery, CSRF controls, account lockout/abuse detection and security monitoring.
- Review admin access, rotate credentials and never share administrator passwords.
- Keep API keys and credentials in Render environment variables; never commit .env.
- Verify sponsor funds before activating each survey campaign.
- Reconcile every withdrawal against an actual M-Pesa transfer before marking it paid.
- Back up the database and test restore procedures.
- Obtain legal/privacy review and publish the operator's real contact details.
- Run dependency audits and a penetration test before handling real money or sensitive personal data.

Report security concerns to the operator using the published security contact once one has been established.
