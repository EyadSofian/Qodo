# Self-service password recovery

The sign-in page links to `/forgot-password`. An active user enters their own
email address and receives a one-hour, single-use link to `/reset-password`.
The response is identical for an unknown, pending, and active account. Requests
are limited by IP address and email. Completing a reset invalidates prior
workspace sessions.

Configure the existing company SMTP transport in the Qodo workspace service:

- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`
- `SMTP_FROM` (optional; defaults to `SMTP_USER`)
- `PUBLIC_URL=https://qodo-production.up.railway.app` (optional if Railway
  supplies the correct `RAILWAY_PUBLIC_DOMAIN`)

The SMTP password belongs in Railway variables, never in Git. Without a valid
HTTPS public origin and SMTP configuration, the request endpoint returns 503
instead of claiming that a message was sent. A 202 response means the request
was accepted; SMTP acceptance and inbox delivery are separate events.
