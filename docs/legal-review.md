# Legal, privacy and licensing review (public beta)

The drafts are in `public/legal/*.md` and shown at /privacy, /terms, /guidelines,
/about, /support and /credits. Approved on 24 December 2026 (`POLICY.draft` is
`false` in `public/js/legal.js`; set it to `true` to show a "Draft for review"
notice on a future revision). When a policy changes, change
`POLICY.version` (and `updated`). Signed-in players who haven't accepted that
version are then asked once, and sign-up records it (`policy_acceptances`).

Operator and contact details are Worker variables in `wrangler.jsonc`
(`LEGAL_OPERATOR`, `SUPPORT_EMAIL`, `PRIVACY_EMAIL`, `DATA_REGION`,
`LEGAL_JURISDICTION`). Until they are set, the pages show "to be confirmed".

## Data audit (what the policy describes)

- **Device (local storage)**: settings, stats, Daily results, course library,
  games in progress, a random player key, the session when signed in. No cookies
  are set by the app.
- **Cloudflare (Workers and Durable Objects)**:
  - game rooms: names, moves and scores, deleted after 6 hours, 7 days or
    30 days of inactivity;
  - shared courses and their results: entered name and hashed player key;
  - the community connection database: hashed player key;
  - anonymous daily event counters;
  - rate limiting by IP address (in memory only);
  - Workers observability logs.
- **Supabase**: everything listed under "With an account" in the policy. RLS is
  verified by `supabase/tests/privacy.sql`: visitors read no table directly,
  players read only their own private rows, and writes go through checked
  functions (except a player's own course library and games in progress).
- **Resend**: the account e-mails sent by Supabase.
- **Deletion**: `DELETE /api/account` needs the typed word DELETE and the
  password (or a sign-in in the last 10 minutes for Google/Apple). It then:
  - hands over or closes groups (`cl_prepare_delete`);
  - replaces the player's device hashes in the connection database with random
    values;
  - deletes the auth user, and everything else goes by cascade.

  Reports keep their reason, with the reporter removed. Courses published from a
  device stay, unless the player chooses "stop sharing" in the delete form.
- **Access**: Settings › Download my data (`export_my_data()` plus this device's
  local data, without the session).

## Licensing: review before commercial launch

1. **Actor photos (1,468 from Wikimedia Commons)**: 312 public domain, 16 CC0,
   389 CC BY (2.0–4.0) and 751 CC BY-SA (2.0–4.0, including 3 CC BY-SA 3.0 NL).
   - Photos are cropped and resized. For CC BY-SA, the adapted photo must be
     offered under the same licence; the credits now say "cropped". Each photo's
     credit is one tap away. Consider whether that is "reasonable" attribution
     inside an app, and whether an app-store binary complicates ShareAlike.
   - 49 public-domain files have no named author. Check that the PD status is
     right, especially for US-government and "own work" claims.
   - Free licences cover the photograph only. **Personality and publicity rights
     of the actors pictured are not covered.** Using real people's names and
     likenesses in a commercial game, especially if monetised or advertised,
     needs legal advice (for example, US state right-of-publicity laws, and
     passing off in Australia).
2. **Actor and film data**: categories and reference casts come from Wikidata
   (CC0), and connections from players. Film titles and actor names are used
   descriptively. A licensed movie database (TMDB or a commercial one) would
   bring its own attribution and terms.
3. **Fonts, icons, code**: Outfit (SIL OFL 1.1), Lucide (ISC) and the QR Code
   Generator (MIT) all allow commercial use with notice. Keep the licence texts
   with distributed app builds.
4. **Sound effects, logo and artwork**: original (synthesised and made in the
   repo). No action needed.
5. **The name "6° to the pin"**: a trademark search, and possibly a
   registration, before a global launch. "Six degrees" phrasing is widely used.

## Confirmed (24 December 2026)

- Operator: Stephen Smith. Governing law: Queensland, Australia.
- Database region: the European Union, kept there deliberately for European players (decided 24 December 2026). If it ever moves, update `DATA_REGION`.
- Support and privacy e-mail addresses: still to come (`SUPPORT_EMAIL`, `PRIVACY_EMAIL`).

## Open legal questions for you

1. Who is the operator (individual or company, with an ABN if any), and which
   address and e-mail addresses should be shown?
2. Where is the Supabase project hosted (its region)? This affects the
   "international processing" section.
3. What is the minimum age? The draft says 13, with parental permission under
   18. Some EU countries need 14–16 for consent-based processing (the draft
   doesn't rely on consent). App Store age ratings and possible "made for kids"
   rules also apply.
4. What is the governing law and jurisdiction (an Australian state)?
5. GDPR and UK GDPR: if you will actively offer the game in the EU or UK, do you
   need an EU or UK representative (Article 27)? This is possibly not needed
   while processing is occasional and low risk, but get advice.
6. Australian Privacy Act: small businesses (turnover under A$3m) are often
   exempt, but the draft follows the APPs anyway. Confirm with an adviser.
7. Supabase backups: confirm your plan's backup retention, so the "limited
   period" wording can be made specific.
8. App Store and Play Store: they need an in-app account deletion path (done)
   and a privacy policy URL (/privacy), plus privacy "nutrition labels" based on
   the data audit above.
9. Choose whether published courses should be removed (rather than kept under
   the creator name) when an account is deleted.
