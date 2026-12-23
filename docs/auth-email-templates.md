# Supabase authentication emails: 6° to the pin

Supabase → **Authentication → Emails** (Templates tab). Emails are sent through the
existing Resend SMTP setup; leave the SMTP host, port, username and password as they are.

**SMTP settings tab:** change only **Sender name** to `6° to the pin` (keep the sender email).

Paste each subject and body below. `{{ .ConfirmationURL }}` must stay exactly as written:
it carries the sign-in callback, which already points at the right address.

---

## Confirm signup

**Subject:** `Confirm your 6° to the pin account`

```html
<div style="background:#111816;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#f5f2e9;text-align:center">
  <img src="https://sixtothepin.cinelinks.workers.dev/img/icon-192.png" width="96" height="96" alt="6° to the pin" style="border-radius:20px">
  <h1 style="font-size:22px;margin:20px 0 6px;color:#f5f2e9">Welcome to 6° to the pin</h1>
  <p style="margin:0 0 4px;color:#ccb17a;font-weight:600">Connect the stars. Beat the par.</p>
  <p style="margin:16px auto 24px;max-width:420px;color:#c9c6bd;line-height:1.5">Confirm your email address to finish creating your account.</p>
  <a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#79c6a0;color:#0f2419;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:999px">Confirm my account</a>
  <p style="margin:28px auto 0;max-width:420px;font-size:12px;color:#8d8a83">If you didn't sign up for 6° to the pin, you can ignore this email.</p>
</div>
```

## Reset password

**Subject:** `Reset your 6° to the pin password`

```html
<div style="background:#111816;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#f5f2e9;text-align:center">
  <img src="https://sixtothepin.cinelinks.workers.dev/img/icon-192.png" width="96" height="96" alt="6° to the pin" style="border-radius:20px">
  <h1 style="font-size:22px;margin:20px 0 6px;color:#f5f2e9">Reset your password</h1>
  <p style="margin:16px auto 24px;max-width:420px;color:#c9c6bd;line-height:1.5">Tap the button to choose a new password for your 6° to the pin account.</p>
  <a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#79c6a0;color:#0f2419;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:999px">Choose a new password</a>
  <p style="margin:28px auto 0;max-width:420px;font-size:12px;color:#8d8a83">If you didn't ask for this, you can ignore this email: your password stays the same.</p>
</div>
```

## Change email address

**Subject:** `Confirm your new email for 6° to the pin`

```html
<div style="background:#111816;padding:32px 16px;font-family:Helvetica,Arial,sans-serif;color:#f5f2e9;text-align:center">
  <img src="https://sixtothepin.cinelinks.workers.dev/img/icon-192.png" width="96" height="96" alt="6° to the pin" style="border-radius:20px">
  <h1 style="font-size:22px;margin:20px 0 6px;color:#f5f2e9">Confirm your new email</h1>
  <p style="margin:16px auto 24px;max-width:420px;color:#c9c6bd;line-height:1.5">Confirm that you want to use {{ .NewEmail }} for your 6° to the pin account.</p>
  <a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#79c6a0;color:#0f2419;text-decoration:none;font-weight:700;padding:14px 28px;border-radius:999px">Confirm new email</a>
</div>
```

## Magic link, Invite user, Reauthentication

Not used by the app (email and password only). If you edit them, only replace
"CineLinks" or the default wording with "6° to the pin"; keep every `{{ ... }}` tag.
