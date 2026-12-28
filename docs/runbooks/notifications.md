# Runbook: notifications

Alerts can also go to a webhook and to email. Both are off until you configure
them. The worker sends them; nothing is configured in the browser.

## Turn on a channel

1. Webhook: write the full URL into `.secrets/notify_webhook_url` (https only).
   The body is `{"text": "..."}`, which Slack, Mattermost and Rocket.Chat accept.
   Telegram: use `https://api.telegram.org/bot<TOKEN>/sendMessage` and set
   `NOTIFY_WEBHOOK_CHAT_ID` in `.env`.
2. Email: set `NOTIFY_SMTP_ADDR` (host:port), `NOTIFY_SMTP_FROM`,
   `NOTIFY_SMTP_TO` (comma separated) and, when the relay needs a login,
   `NOTIFY_SMTP_USERNAME` in `.env` with the password in
   `.secrets/notify_smtp_password`. TLS is required: port 465 direct, every
   other port with STARTTLS.
3. Start with the overlay, which gives only the worker a way out:
   `docker compose -f compose.yaml -f compose.notify.yaml up -d` (add
   `compose.prod.yaml` between them in production).
4. Open **Pengaturan → Sistem** and press **Kirim pesan uji**.

`NOTIFY_MIN_SEVERITY=critical` leaves out warnings. A relay with a private CA:
mount the CA file and set `NOTIFY_CA_FILE`.

## What is sent

One message when an alert opens and one when it ends. Messages that are due
together go out as one. Alerts during a maintenance window are not sent.
Messages contain device names and the alert title, never passwords or tokens.
The URL is stored only in the secret file; the page shows its host.

## When a channel fails

The alert *Notifikasi gagal dikirim* opens inside the application; it is not
sent through the failing channel only to fail again.

| Text | Meaning |
|---|---|
| Server tujuan tidak bisa dihubungi | no route or wrong name; is `compose.notify.yaml` in use, does the firewall allow it? |
| Sertifikat tujuan tidak dipercaya | private CA: set `NOTIFY_CA_FILE` |
| Ditolak tujuan (kode 401, 403, 404) | wrong or revoked token |
| Login ke server email ditolak | username or `.secrets/notify_smtp_password` is wrong |

After changing a secret file: `docker compose ... up -d --force-recreate worker`.
