# Referrals and group milestones

Both reward Player Points through the existing ledger (`cl_pp_add`: the weekly cap, one entry per
player, reason and reference, shown in the points history) and notify the player (`pp_reward`). Every
rule is enforced in the database: migration `20270110100000_referrals_group_rewards.sql`, tests
`supabase/tests/referrals.sql`, end-to-end suite `referrals`.

## Referrals

- Every player has a persistent code (`profiles.ref_code`, 8 characters, not editable). Their link is
  `/?ref=CODE`, shown with a Share button in **Profile** (with friends referred, PP earned and any
  awaiting verification) and the **Clubhouse**.
- Signed-in players' shared links (every share sheet: challenges, results, group invitations, and live
  room invitations) get `ref=CODE` added (`withRef` in `public/js/core.js`).
- Opening any page with `?ref=CODE` as a guest remembers the code on the device and tidies the address.
  Creating an account sends it in the sign-up metadata, so it survives e-mail verification: a pending
  referral is recorded when the account is created (`on_auth_user_referral`) and settled when the
  address is verified (`on_auth_user_referral_confirmed`, or at once if already verified).
- Rewards: referrer **+25 PP** (at most four rewarded referrals a week; beyond that the new player is
  still welcomed), new player **+10 PP**. Ledger reasons `referral` (ref: the new player) and `referred`.
- Refused, with the reason kept in `referrals`: self-referral; the referrer's own address under an
  alias (lower case, no `+tag`, no dots for Gmail); an address another account already uses; an
  address referred before (`referral_emails`, so deleting and recreating an account earns nothing);
  an unverified referrer; verification more than 30 days later. Unknown codes are ignored and never
  block a sign-up.

## Group milestones

- Creating a group earns nothing. A creator earns **+25 PP** when one of their groups has **3** active
  members, **+25** at **5** and **+50** at **10**.
- Active members: distinct verified addresses (aliases count once), not the creator or an alias of
  theirs, not an account that has used one of the creator's devices, with a verified game finished
  after they joined. Checked whenever a member's verified game is recorded.
- Each milestone is awarded once per creator, ever, across all their groups (ledger reason
  `group_milestone`, ref 3, 5 or 10), so deleting and recreating groups, or members leaving and
  rejoining, earns nothing more.
- Each group's page shows its active members, the milestones and which are earned (`group_rewards`).
- The rules are also listed under Player Points, How it works.
