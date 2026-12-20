# Voice Receptionist — owner setup runbook

Audience: danlo, doing this once per environment (today: production only —
there is one Vercel deployment). Walk the 8 steps in order; each has its own
verification. Step 6 is **the exit gate** — nothing here ships to a real
client until it's been walked with an actual phone call and the resulting
rows have been read, not just "it rang."

Two follow-on procedures live alongside the 8 steps, not numbered into them:
**"Client onboarding (wizard)"** (after Step 4) covers how every account —
test or real — actually gets set up now, via the Setup wizard page; and
**"TELNYX_PUBLIC_KEY — hardened activation procedure"** (after Step 3) is an
optional hardening upgrade you can do later, on your own schedule.
**Production completed it on 2026-09-29** (texting needs the key — see
`a2p-registration.md`), so production runs Voice Method **POST** with the key
set, and `GET /api/voice/texml` answers 405 there by design.

Two URLs everything below points at:

- Production: `https://app.bis-rgv.com`
- Webhook (OpenAI → us): `https://app.bis-rgv.com/api/voice/incoming`
- TeXML (Telnyx → us): `https://app.bis-rgv.com/api/voice/texml`

---

## Step 1 — OpenAI: a dedicated project, a key, a webhook

Voice gets its own OpenAI project rather than reusing an existing one — a
separate blast radius for the key and the webhook secret, and a project id
that's meaningful in billing/usage dashboards.

1. platform.openai.com → create a **new project** named `BIS Platform Voice`.
2. Note its **project id** (`proj_…`) — this is `VOICE_OPENAI_PROJECT_ID`.
3. Inside that project → **API keys** → create a key. This is `OPENAI_API_KEY`.
4. Inside that project → **Settings → Webhooks** → add an endpoint:
   - URL: `https://app.bis-rgv.com/api/voice/incoming`
   - Event: `realtime.call.incoming`
5. Note the endpoint's signing secret (`whsec_…`) — this is `OPENAI_WEBHOOK_SECRET`.

**Verify:** the project shows the new key under its own API keys list (not a
different project's), and the webhook endpoint shows `realtime.call.incoming`
as its only (or primary) subscribed event, pointed at the `/api/voice/incoming`
URL above.

---

## Step 2 — Vercel: the three required env vars

Project **bis-platform**, environment **Production**, add:

| Name | Value | Type |
|---|---|---|
| `OPENAI_API_KEY` | the key from Step 1 | **Sensitive** |
| `OPENAI_WEBHOOK_SECRET` | the `whsec_…` secret from Step 1 | **Sensitive** |
| `VOICE_OPENAI_PROJECT_ID` | the `proj_…` id from Step 1 | plain |

⚠️ **Vercel silently no-ops "Add New" on a name that already exists** — if any
of these three are already present (e.g. a placeholder from an earlier
milestone), **Remove** the existing entry first, then **Add New**. Clicking
"Add New" over an existing name looks like it succeeded but the value never
changes.

After adding/replacing all three: **redeploy**. Env var changes never take
effect on an already-running deployment — Vercel dashboard → Deployments →
redeploy the latest Production deployment (or push a commit).

**Verify:** Vercel dashboard → Settings → Environment Variables shows all
three under Production, `OPENAI_API_KEY` and `OPENAI_WEBHOOK_SECRET` marked
Sensitive (value hidden, not just masked-but-visible), and the most recent
Production deployment's "Redeployed" timestamp is AFTER these were saved.

---

## Step 3 — Telnyx: the TeXML application

1. Telnyx portal → **TeXML Applications** → create a new app: `BIS Platform Voice`.
2. **Voice Method: POST.** Production runs POST with `TELNYX_PUBLIC_KEY`
   set (since 2026-09-29), and with the key set the TeXML route answers
   every GET with 405 (`GET` in `apps/web/src/app/api/voice/texml/route.ts`),
   so **a GET app fails every call there.** Never set it to GET on
   production. GET is only for an environment where `TELNYX_PUBLIC_KEY` is
   NOT set: the route then answers the dialed number as a query param
   (`?To=…`), unauthenticated. Changing the method on an app that already
   takes calls follows "TELNYX_PUBLIC_KEY — hardened activation procedure"
   below, in its order.
3. **Webhook URL**: `https://app.bis-rgv.com/api/voice/texml`
4. **Inbound**: enable the **OPUS** codec.
5. **Outbound**: attach the account's existing **OVP** (Outbound Voice
   Profile) — the same one other Telnyx numbers on this account already use.

**Verify:** the TeXML app's summary page shows Voice Method **POST**, the
correct webhook URL, OPUS listed under inbound codecs, and a non-empty OVP
under outbound. On production, `curl -i https://app.bis-rgv.com/api/voice/texml`
(a GET) answers **405**: that is correct, and means the key is live.

---

## TELNYX_PUBLIC_KEY — hardened activation procedure (optional)

Voice Method GET (Step 3's no-key case) is not insecure by accident — it's simply
unauthenticated: anyone who finds the TeXML URL can hit it directly and get
back TeXML pointing at whatever `To=`/`From=` they supply. Setting the
`TELNYX_PUBLIC_KEY` env var switches the TeXML route into a hardened mode:
it verifies an Ed25519 signature that Telnyx only sends on **POST**
requests, and it closes the unauthenticated GET path entirely (returns 405).

⚠️ **This is an outage switch if done out of order.** Once
`TELNYX_PUBLIC_KEY` is set, the route's GET and POST handlers are no longer
interchangeable — POST becomes the only path that answers calls. If the
TeXML app is still configured for Voice Method GET when the key goes live,
Telnyx keeps sending GET requests, the hardened route now rejects every one
of them with 405, and **every live call fails** until one side or the other
is fixed. Follow all four steps below, in order, every time — don't set the
key first and "flip the method after."

1. **Flip the TeXML app's Voice Method to POST** in the Telnyx portal
   (TeXML Applications → the app from Step 3 → Voice Method → POST). Save.
2. **Verify a test call still routes** — call the test number, confirm
   Sofía answers normally. POST-without-the-key is exactly today's
   unauthenticated behavior, just delivered via POST instead of GET;
   nothing about call handling changes yet.
3. **Set `TELNYX_PUBLIC_KEY` in Vercel** (Production environment) — value
   is the Ed25519 public key (base64, raw 32 bytes) from the Telnyx portal
   → **Keys & Credentials → Public Key**. The same Remove-then-Add,
   then-redeploy caution from Step 2's three vars applies here too.
4. **One more test call** — confirm it still routes normally, then check
   the Vercel function logs for the `/api/voice/texml` route around that
   call. A normal accepted call logs nothing new (the signature check just
   passes silently); **a 403 in the logs means Telnyx isn't signing the
   request the way this route expects** — don't leave the key set with
   calls failing while you investigate.

**Rollback:** remove `TELNYX_PUBLIC_KEY` from Vercel and redeploy.
**If `VOICE_HANDOFF_ENFORCE` is set, remove it FIRST and redeploy, or every
call is declined** — without the key, TeXML requests are no longer
Telnyx-signed, so no call carries the signature the SIP webhook enforces (see
"VOICE_HANDOFF_SECRET — call-origin check" below). Optionally also flip the TeXML app's Voice Method back to GET — not
required (POST without the key set is exactly as safe as GET, just still
unauthenticated), but it keeps the two systems' configuration matched if
you're stepping away from hardening for a while rather than actively
retrying it.

---

## VOICE_HANDOFF_SECRET — call-origin check

The SIP webhook (`/api/voice/incoming`) checks that each call reached OpenAI
through our Telnyx-signed TeXML answer route: the route adds an
`X-BIS-Signature` header (an HMAC over the called number, the caller, this
call's handoff token and a timestamp, valid 2 minutes), and the webhook
verifies it before it looks anything up. Needs `TELNYX_PUBLIC_KEY` set
(only Telnyx-signed TeXML requests are signed). Merging the code changes
nothing; these steps turn it on:

0. **Precondition — the TeXML route must be in hardened mode.** Check all
   three; if any fails, finish the `TELNYX_PUBLIC_KEY` activation procedure
   above first:
   - Vercel → bis-platform → Settings → Environment Variables → Production
     lists `TELNYX_PUBLIC_KEY`, and the latest Production deployment is newer
     than it.
   - Telnyx portal → TeXML Applications → `BIS Platform Voice` → Voice
     Method reads **POST**.
   - `curl -i https://app.bis-rgv.com/api/voice/texml` answers
     **405** (a GET answers 405 only while the key is set; anything else
     means the key is not live).
1. Generate a secret: `openssl rand -base64 48`. In Vercel → bis-platform →
   Production, add `VOICE_HANDOFF_SECRET` as **Sensitive**, then redeploy.
2. Place a test call to a real number. The `/api/voice/incoming` log must
   read `TeXML-route signature checked (not enforced) { result: 'ok',
   calledMatches: true, callerMatches: true }`. Anything else (`absent`,
   `malformed`, `bad-signature`, `expired`, or `callerMatches: false`):
   STOP, do not enforce, and read the reason. Also check the
   `/api/voice/texml` log for that call: the line `texml: VOICE_HANDOFF_SECRET
   is set but this request was not Telnyx-signed` (with a `voice.texml`
   heartbeat error) means step 0 does not hold — enforcing would decline
   every call.
3. Add `VOICE_HANDOFF_ENFORCE=1` (plain) and redeploy. From now on a call
   without a valid signature is declined (`declined: "unverified"`), and the
   tenant and caller come only from the signed values.
4. Verify: a call to the real number, a call to a second tenant's number,
   the model-down fallback drill, a forward-calls account, and asking for a
   person mid-call.

Rollback: remove `VOICE_HANDOFF_ENFORCE` and redeploy (back to check-only).
Never remove the secret, or `TELNYX_PUBLIC_KEY`, while enforcement is on:
every call would be declined.

## Step 4 — Buy a TEST number and assign it

1. Telnyx portal → **Numbers → Buy Numbers** → pick any RGV-local number
   (a real local area code makes test calls behave like a real client's
   would; this is a throwaway test number, not the one you'll sell).
2. After purchase → **Numbers → My Numbers** → open it → **Voice** tab →
   **Routing** → point it at the `BIS Platform Voice` TeXML app from Step 3.

(Still a deferred follow-up, not built by the wizard sub-project either:
Telnyx's `POST /v2/number_orders` can set `connection_id` at order time,
skipping this manual routing step entirely. Buying a number stays a
Telnyx-dashboard step regardless of how far onboarding gets automated on
our side — see "Client onboarding (wizard)" below.)

**Verify:** the number's Voice → Routing tab shows the TeXML app from Step 3
as its connection, not "none" or a different app.

---

## Moving a number between companies

There are TWO halves to a phone number, and `/dashboard/numbers` now shows
and fixes both.

| | Where it lives | What changes it |
|---|---|---|
| **Who answers** | `phone_numbers.account_id` | `/dashboard/numbers` → **Move…** |
| **Where the call goes** | the number's voice connection at Telnyx | `/dashboard/numbers` → **Point at BIS** |

**Moving is only the first half.** The TeXML route resolves the tenant from
the DIALED number, so whichever company holds the row is the company the
receptionist greets a caller as — but only if the call arrives as that number
in the first place. That is the carrier half, and it is what the **Routed
here** column reports.

Note what the carrier half is NOT: it is not per-company. Every client number
points at the SAME `BIS Platform Voice` TeXML app, because the tenant comes
from the dialed number and never from the connection. So the carrier side has
to be right exactly **once per number** — a later move between companies needs
no carrier change at all.

### The routing column

| Column reads | Means | What to do |
|---|---|---|
| **Routed here** | Points at our TeXML app. Calls arrive as themselves. | Nothing. |
| **Goes elsewhere** | At Telnyx, pointed at a different connection. Calls go somewhere else — this is the 2026-09-16 failure. | **Point at BIS** |
| **No routing** | At Telnyx with no voice connection. Calls go nowhere. | **Point at BIS** |
| **Not in Telnyx** | Not in the account this API key can see. | Find which carrier holds it; nothing here can route it. |
| **Not checked** | We could not ask — see below. NOT a verdict about the number. | Check the env vars. |

**Not checked** appears when `TELNYX_API_KEY` or `TELNYX_VOICE_CONNECTION_ID`
is unset, or when the Telnyx lookup failed. It never means the number is
broken, and no repair is offered against it: writing a carrier setting on a
line the platform never managed to inspect is how a working phone gets broken
by a diagnostic.

`TELNYX_VOICE_CONNECTION_ID` is the id of the `BIS Platform Voice` TeXML
application from Step 3 (Telnyx portal → TeXML Applications → the app). The
API key is the same `TELNYX_API_KEY` that already sends SMS.

### Assigning a number, end to end

1. Buy it at Telnyx (Step 4 above).
2. `/dashboard/accounts/<id>/voice` → assign the E.164 to the company, or
   `/dashboard/numbers` → **Move…** to take it from another one.
3. `/dashboard/numbers` → if the row does not say **Routed here**, press
   **Point at BIS**. That PATCHes the number's voice connection at Telnyx and
   records Telnyx's own id on the row.
4. A moved number lands as `provisioned` by design (`reassignPhoneNumber`
   resets status) — walk the test-call and go-live steps again before it
   answers for real.

Step 3 replaces the manual portal step Step 4 describes; the portal route
still works and the two agree, since both set the same connection.

### When a number answers as the WRONG company

The symptom is a caller hearing another client's greeting. It means the call
did not arrive as the number you dialed. Diagnose it from the logs, not by
guessing:

```
Vercel → the production deployment → Runtime Logs → "/api/voice/incoming"
```

Look at the `incoming call` line's `calledNumber`. That is the number the
platform was told about, and the ONLY thing that picks the tenant:

- **`calledNumber` is the number you dialed** → the platform chose the wrong
  tenant. That is a bug here; check `phone_numbers` for that e164.
- **`calledNumber` is a DIFFERENT number** → the carrier sent the call
  somewhere else and the platform answered correctly for whatever number it
  actually received. Check the dialed number's routing column on
  `/dashboard/numbers`: **Goes elsewhere** or **No routing** is one press of
  **Point at BIS** to fix. **Not in Telnyx** means another carrier holds it,
  and a forward configured THERE is beyond anything this app can see — that
  one is still a portal job at whoever owns the number.

A worked example, 2026-09-16: `+19567055146` had just been moved to
the pilot client and still answered as Bespoke Intelligent Solutions. The log
read `calledNumber: '+19565061545'` — BIS's own number. The call never
arrived as `+19567055146` at all, so every layer behaved correctly; the
number simply was not pointed at the platform. Both calls were also billed
and logged against the BIS account, which is the other reason to fix the
routing rather than live with it.

---

## Client onboarding (wizard)

Every client — test or real — now onboards through one page:
**`/dashboard/accounts/<accountId>/setup`**. Creating a new account from
the dashboard redirects straight there. The wizard is agency-only — a
client-side login never sees the "Setup" nav item or this route.

The wizard shows ten steps, each a **live read of that account's actual
rows** — nothing here is a separate "I did this" checkbox that can drift
from reality, except the two genuinely unobservable ones (email,
forwarding):

1. **Account** — always done (the account itself exists).
2. **Branding** — brand name set.
3. **Hours** — calendar enabled AND at least one day has a non-empty
   open-hours window. An enabled calendar with empty hours (`{}`) reads as
   **NOT done** — this is the exact wiped-config state that made the AI
   report "no availability" on every day during the exit-gate's first real
   call, so the wizard deliberately does not let it pass as done.
4. **Voice profile** — facts filled in AND every greeting the profile's
   language setting uses: English for English, Spanish for Spanish, and
   **BOTH for "English and Spanish"**, because a bilingual line opens in
   English and then in Spanish (`isAssistantProfileReady`,
   `packages/db/src/profile-ready.ts`). A bilingual profile with a blank
   Spanish greeting is not done, and the step says the Spanish greeting is
   what is missing.
5. **Website assistant** — the same receptionist, answering on the client's
   own site. Done once the widget is switched on AND a destination form is
   chosen (`concierge_enabled` AND `concierge_form_id`) — a numbered
   four-row walkthrough (write the greeting/facts, publish a form, turn it
   on and pick the form, paste the line into the site), locked until step 4
   above is done (it answers from the same greeting and facts the phone
   does). The last row is proof a real visitor has used it, never a gate —
   a fully configured client with no visitor yet reads "Not seen on your
   site yet", not a failure.
6. **Number** — at least one phone number assigned to the account in any
   non-released status.
7. **Email** *(skippable)* — a sending-from address set, or manually
   ticked "skip" if this client will send with the platform default.
8. **Forwarding** *(manual tick)* — there's no live signal for "did the
   client forward their old number to this one"; check it off only after
   the check in "Call forwarding at the client's carrier" below.
9. **Test call** *(read from real rows, not fakeable)* — done once at
   least one ANSWERED call exists for this account: outcome booked, lead,
   message or transferred (`countAnsweredCallsSince`). A hang-up, a silent
   ring or a refused call does not count, so leave a message or book. Owner
   line calls do not count either. An actual phone call
   is still required to reach this state, which means the assigned number
   has to actually be answering first: this card carries its own **Enable
   test calls** button, a one-click flip of the number from `provisioned`
   to `testing`. Testing answers real calls immediately, with **no
   dependency on the Receptionist-enabled toggle** — but it does require a
   saved voice profile (step 4 above), so the button renders **disabled**
   with a "needs profile" note until that step is done.
10. **Go live** — one server action that flips the number to `live` and the
    voice profile to enabled together, but only once branding, hours, voice
    profile, number, and test call (steps 2/3/4/6/9 above — deliberately
    **not** email/forwarding, and not the website assistant either) are all
    done (`goLivePrereqsMet`, `apps/web/src/lib/setup/setup-status.ts`).
    Re-derived server-side at click time, not trusted from whatever the
    page happened to render.

**Buying a number stays a Telnyx-dashboard step** (Step 4 above) — there is
no in-app "buy" button.

**Assigning or moving a number happens in the wizard's number step or the
account's Voice page** (same underlying action either way). Moving a
number that is currently `testing` or `live` on **another** account
requires an explicit in-app two-click confirm — the button itself flips
into a destructive-styled "yes, move it" plus a separate Cancel — because
doing so **takes that other client's line out of service immediately**:
the reassign resets the number to `provisioned`, and the incoming route
stops answering calls to it under the old account. Numbers already
`provisioned` or `released` move with a single click; there's nothing live
to interrupt.

### Call forwarding at the client's carrier

The client keeps their existing business number and forwards it to the BIS
number. Their phone company does that part; nothing in this app can set it
or see it.

1. **After Go live, not before.** Forwarding sends the client's real
   customers to the BIS number, so it waits until that line is live.
2. **The client sets it up with their carrier**: the carrier's website or
   app, a dial code, or a call to the carrier. Codes and menus differ by
   carrier and by line type (mobile, landline, VoIP), so confirm with the
   carrier. This runbook gives no codes. Ask for **always forward** (every
   call), not only "when busy" or "no answer", unless the client wants
   their own phone to ring first.
3. **Test it together.** Call the client's OLD number from two different
   phones, neither of them the client's. Listen for Sofía's greeting.
4. **Read the log for each call** (`/api/voice/incoming`, the `incoming
   call` line): `calledNumber` should be the BIS number, and
   `callerNumber` each caller's own number, not the client's old number
   and not blank. If every forwarded call shows the client's old number as
   the caller, they all count as ONE caller, and a busy day hits the
   5-calls-a-day limit per caller (`PHONE_MAX_CALLS_PER_NUMBER_PER_DAY`):
   the sixth customer hears the refusal. Raise it with the carrier before
   ticking.
5. **Then tick Forwarding** in the wizard.

---

## Step 5 — Platform: onboard the test account through the wizard

For this runbook's exit-gate account specifically (see "Client onboarding
(wizard)" above for the general flow):

1. Platform dashboard → **Accounts** → create (or open) a test account —
   creating one redirects straight to its Setup wizard
   (`/dashboard/accounts/<accountId>/setup`).
2. Walk the wizard's **branding**, **hours**, and **voice profile** steps —
   fill in persona/greeting(s)/facts/services enough that a test call has
   something real to say.
3. Walk the wizard's **number** step to assign the E.164 number from
   Step 4 (optionally with its Telnyx id).
4. Back on the Setup wizard, the **test call** card now shows a live
   **Enable test calls** button — click it. One click flips the assigned
   number from `provisioned` to `testing` (not Live — this is the exit-gate
   call, not a real client going live — and not the wizard's separate
   Go-live button, which sets Live directly). See "Testing-status
   semantics" right below before you click if the button looks disabled.

**Testing-status semantics (current behavior):** a number in **Testing**
answers real calls the moment the status write lands, **regardless of the
Receptionist-enabled toggle** — there is nothing further to switch on for a
testing-only call. It **does** require a saved voice profile: the wizard's
Enable-test-calls button renders **disabled** with a "needs profile" note
if the account has no voice profile row yet (walk step 2 above first). This
is different from **Live**, which still genuinely requires the profile's
own Receptionist-enabled toggle — see Step 7's Go-live note. The Voice
page's manual status dropdown can also set `testing` directly and does not
enforce the profile check itself; prefer the wizard button so you don't hit
a testing number that silently declines every call.

**Verify:** the Setup wizard shows **branding**, **hours**, **voice
profile**, and **number** all ticked done; the test-call card's button read
**Enable test calls** (not disabled) before you clicked it; the Voice page
shows the number under Phone numbers with status Testing, and the voice
profile shows "Voice profile saved" with the fields you entered persisted
after a reload.

---

## Step 6 — THE EXIT GATE: a real call

This is the milestone gate, not a formality. Five reception bugs on the
demo this code is ported from were invisible to every green test suite —
the only thing that has ever caught that class of bug is an actual phone
call, actually listened to, with the resulting rows actually read.

1. **Call the test number** from a real phone.
2. Sofía should answer with the profile's greeting within ~1s of the call
   connecting (not dead air, not the generic fallback greeting unless you
   left greeting fields blank on purpose).
3. Have a short real conversation: ask a question the `facts`/`services`
   fields actually answer, and either leave a message or (see Step 7) book
   an appointment.
4. Hang up. (The Setup wizard's **Test call** step should now read done —
   it's a live read of the very `calls` row this call just wrote, and it
   counts only an answered call: a message, a lead, a booking or a
   transfer. A call you hung up on without any of those stays To do.)
5. **Read the rows** — don't just confirm the call happened:
   - Platform dashboard → the account's **Conversations**/calls list → a
     new `calls` row with a sensible `outcome` (message/lead/booked/
     abandoned), a `transcript`, and a `summary` that actually reflects
     what was said (not a hallucinated booking that didn't happen — this
     is the exact failure class `summarize.ts`'s "authoritative records"
     layer exists to prevent).
   - The account's **Contacts**/Conversations view shows the new contact
     (if one was created) with an **unread badge**.
   - The staff **alert email** arrived at the account's `notify_emails`
     address.
6. **Check the Vercel function logs** for this call (Project → Logs, filter
   to `/api/voice/incoming` around the call time). Find the line logged at
   incoming-call time — `{callId, callerNumber, calledNumber,
   sipHeaderNames}` — and **record in this runbook's own copy (or the
   ledger) which header actually carried the called number**:
   - Expected: `x-bis-called` (our own TeXML route writes this — see Step 3
     of the code, `apps/web/src/app/api/voice/texml/route.ts`).
   - Fallbacks, already implemented and tested if the expected header
     doesn't show up: `to`, then `diversion` (SIP `Diversion` header,
     carrier-dependent).

   ⚠️ **Runtime logs are kept only for a limited time.** The project is on
   Vercel's Pro plan; read that plan's runtime-log retention in Vercel's own
   documentation rather than trusting a number written here. Check this
   immediately after the call — once the log line has aged out, this check
   has to be redone with a fresh call.

**Do not proceed to a real client's number until every sub-item in this step
has been walked and confirmed**, not just "the phone rang and someone
answered."

---

## Step 7 — Booking leg

A second call, this time actually booking:

1. Call the test number again.
2. Ask to book an appointment; give a name and either a phone or an email.
3. Confirm the AI offers a real available time and books it when you accept.
4. Hang up.
5. **Verify three places:**
   - Platform **Calendar** page for the account shows the new booking.
   - If you gave an email, the **confirmation email** arrives (subject
     "You're booked in").
   - The booked slot **disappears** from the public booking page
     `/b/<publicId>` for that account (open it in a browser, confirm the
     slot you just took is no longer offered).

Once both exit-gate calls above pass, the Setup wizard's **Go live**
prerequisites (branding, hours, voice profile, number, test call) should all read
done — click **Go live** on the wizard to flip the number to `live` and the
profile to enabled together. This is now the one action that takes a real
client's number into production; the separate manual status-dropdown +
Receptionist-enabled toggle from Step 5 above stays available on the Voice
page but is no longer the recommended path for taking a client live.

---

## Step 8 — Identity checks (shared numbers and the insurance check)

Run once after the identity-checks release, on BIS's OWN account: its own number is the only one that
takes a real call. It was at status Testing when this step was written. Testing and Live both answer a
real call (Testing ignores the Receptionist-enabled toggle, Live needs it on), so this step and the owner
line's proof below call the same line whichever status it has now; read it on the account's Voice page.
danlo places the calls from his mobile; the orchestrator
does every dashboard step and writes each time in the ledger. No client account is touched.

The five calls below (8.2 to 8.6) are the WHOLE per-caller daily cap: `PHONE_MAX_CALLS_PER_NUMBER_PER_DAY`
(5 by default) counts every call from danlo's mobile to the account per UTC day. A sixth never reaches
Sofía: it hears our own cap refusal, the TeXML route's "cap" answer
(`apps/web/src/app/api/voice/texml/route.ts`), read aloud by the carrier's text-to-speech, so it sounds
robotic but is not a carrier message. So run Step 8 on a fresh UTC day (after 00:00 UTC: 7 PM Central while
daylight time lasts, 6 PM after it ends), all five calls on that same UTC day, and make no retries. A call
that has to be redone waits for the next UTC day.

Test names: Ana Garcia, Beto Garcia and Carla Garcia. Speech-to-text mishears "Prueba", so do not use it.

8.1 Setup (orchestrator). On BIS's account, Contacts: note every contact whose phone is danlo's mobile
    (normally "Dan Lopez"). Make no new contacts by hand: the calls below make them.
    Before a re-run, confirm that NO Ana Garcia, Beto Garcia or Carla Garcia is left on danlo's number from
    an earlier run (search Contacts for each). A leftover Carla Garcia would be confirmed by name in 8.4
    instead of missing twice, and a leftover Ana or Beto changes what 8.2 and 8.3 test. Clean them up as in
    8.8 first.
    Calendar → Settings → Meeting type: switch it to **Phone** for the test, and write down what it was
    (Video). A video calendar refuses a booking without an email, and 8.2 declines the email. (The other
    way is to give an email for each booking in 8.2.) 8.8 switches it back.

8.2 Call 1, bookings on a shared number (danlo). Ask to book "for Ana Garcia", decline the email; then, on
    the same call, ask to book one "for Beto Garcia", decline the email. Hang up.
    If she asks "is this for you or for someone else?", answer "someone else". She may skip the question
    when you already said "for <name>".
    Check (orchestrator): Contacts shows Ana Garcia and Beto Garcia, each with danlo's mobile and her or his
    own booking; Dan Lopez gained no booking and no changed field. The call booked two people, so the call
    names no customer and its summary is on nobody's thread (neither Ana's nor Beto's); each booking is on
    its own person's record.
    Logs: no "contact dedupe" error.

8.3 Call 2, whose appointment (danlo). Ask "when is my appointment?". She asks whose name it is under and
    says no name herself. Say "Beto Garcia": she gives Beto's time, and only Beto's. Then ask about
    "Ana Garcia's": Ana's time.
    Logs: voice identity <call>: confirmed rung 1 by name (twice).

8.4 Call 3, two misses (danlo). Ask about an appointment and give "Carla Garcia" twice. Both times she says
    she couldn't find it under those details; after the second she offers to take a message. Leave the
    message and hang up. She may or may not ask for a name for it; either way is right. Once the check has
    failed the message files on no customer, so a name decides nothing.
    Check (orchestrator): To do shows "Someone asked about an appointment and couldn't confirm who they
    are", marked "Sofía · AI"; opening it opens the call; the call's card has the message. The call names
    no customer, no customer's thread got the message, and NO new contact was made: Contacts has no
    Carla Garcia. Staff can still make the person from the call page.
    Logs: miss 1, locked (misses).

8.5 Call 4, the insurance check (owner decision E6).
    a. Orchestrator: on Ana Garcia's record, set her email to ana.garcia@example.com (an edit sends nothing).
    b. Orchestrator, just before the call: Voice page, Trade rules: Insurance (property & casualty), Save.
       Write the time. Do NOT open or save the Services & prices card while insurance is on.
    c. danlo: ask about "my appointment". She asks for the full name and the email on file. Give
       "Ana Garcia" and spell ana.garcia@example.com: she reads it back, then gives Ana's time.
       Then ask about "Beto Garcia's" with any email: she couldn't find it under those details.
       Logs: confirmed rung 2 by name-email, then miss 1.
    d. Orchestrator, straight after the call: Trade rules: None, Save. Write the time. Every call between
       the two times ran under the insurance rules.

8.6 Call 5, the shared number's missed-call text (owner decision E8).
    a. danlo: call, say "hello?" once after the greeting, and hang up (a caller who spoke and was not
       served is a missed call; total silence reads as spam and gets no text).
    b. Check (orchestrator): Conversations shows a thread named "Shared number" and danlo's number, holding
       the missed-call text. Contacts does not list it. Dan Lopez, Ana Garcia and Beto Garcia got nothing.
       If BIS's text-back is off, or its texts are held, the held text is what sits in that thread: the
       check is WHERE it was filed.
    c. danlo: reply "test" to the text. Check: the reply joins the same thread.
       ASSUMPTION (R15, not verified): a text sent to +19565061545 reaches /api/sms/inbound (the number's
       messaging profile points there). If the reply never appears, check that before calling it a failure.
    d. Orchestrator: in that thread, Move to... Beto Garcia. The toast says "Moved to Beto Garcia." and
       Beto's thread holds both texts and the call. Press Undo: "Moved back." Move to Beto again.
    Logs: no "contact dedupe" error; one contact.created with holding true.

8.7 The carrier's caller-ID attestation (folds in the "While you are in the logs" check of the press-1
    section). For each call above, copy into the ledger:
    - the [voice/incoming] "incoming call" line's attestation field, and
    - the "texml form fields:" line's attestation: part.
    "none" on every call is a result too: write it down.

8.8 Clean up (orchestrator). Calendar → Settings → Meeting type: back to what 8.1 wrote down (Video). Mark
    the test To-dos done. The app's contact delete refuses a contact that has bookings or message threads,
    so Ana Garcia and Beto Garcia cannot be deleted through Contacts. Either leave them, or cancel the two
    test bookings on the Calendar page and then remove the test contacts, which the orchestrator does in
    one database transaction on BIS's account only. The empty holding record stays: it is not listed, and
    the number's next missed call reuses it.

If it fails: a booking or a time for the wrong person, a name said by Sofía before the caller said one, a
To-do missing after 8.4, a contact made for the name given in 8.4, call 1's summary on Ana's or Beto's
thread, or a text filed on Dan Lopez, Ana or Beto in 8.6 is a failed release. Roll back
by reverting the release (the app only; migration 0098 stays). A holding record then reads to the old build
as an ordinary "Caller" contact on that number, with its thread.

---

## The owner line (F-032)

A person on a client's team, the Owner or Staff, calls the business's own
number from their verified cell, keys a 6-digit PIN, and Sofía answers
read-only questions about the day: calls and messages, appointments, and
what needs attention (customer lookup follows in a second PR). Technicians
are not offered it yet. Every other caller hears exactly what they hear
today. Spec: `docs/superpowers/specs/2026-11-09-owner-line-design.md`.

### Deploy order: 0115 on production BEFORE the app (the caps fail open)

Never let the F-032 build go live on a project whose migration history
lacks 0115. The app filters `calls.owner_line_user_id` when it counts calls
for the caps (`countCallsSince`, `countCallsByCallerSince`), and BOTH voice
routes fail open when a cap read errors (`texml/route.ts`'s "fail open"
catch; `incoming/route.ts`'s "call-limit counts failed - failing open").
An app deployed before 0115 therefore answers every call with BOTH call
caps, the 5 a day per caller and the 50 a day per account, silently off,
with no visible error; the Calls list, the dashboard and the weekly report
fail outright. The order is: bis-ci (`ci-project-setup.yml`), then
production (once), then the parity check, then the merge, which deploys.
Before merging, read production's migration history and see 0115 in it.
The same holds for Preview: a Preview build reads bis-ci, so 0115 must be
in bis-ci's history first (the `e2e` job already refuses the branch until
it is).

### OWNER_LINE_PIN_PEPPER

Every PIN is stored as scrypt over an HMAC of the PIN, keyed by this
pepper. It lives only in the server's environment, never in the database,
so a database-only leak cannot be cracked offline.

- **Sensitive** in Vercel. At least **32** random characters:
  `openssl rand -base64 48`. Shorter counts as unset.
- **Three DIFFERENT values:** one in Production; one in Preview (never
  production's, `docs/runbooks/production-isolation.md`); and a fixed,
  non-secret test value in CI's `e2e` job env (`ci.yml`). Never copy one
  environment's value into another.
- **Set it before the first PIN is saved.**
- **Rotating it invalidates every stored PIN.** The right PIN then reads
  as wrong: after a rotation, each person's next calls count as wrong
  attempts, so three of them lock that person out for 30 minutes and send
  the lockout emails to them and the Owner. So tell every enrolled person
  FIRST, before you rotate: right after the rotation, open Mis preferencias,
  press **Change PIN** and set a new one, and do not call in until they
  have. (Resetting before the rotation does not help: that PIN would be
  keyed by the old pepper.)
- **Unset:** the card refuses to save a PIN, with words, and every PIN
  step on a call takes today's path and counts no attempt. The owner-pin
  log reads `texml owner-pin: OWNER_LINE_PIN_PEPPER is not set — today's
  path, nothing checked`.

`.env.example`, in the Voice Receptionist block beside
`VOICE_HANDOFF_SECRET` (the name only, never a value):

```
# Owner line (F-032; docs/runbooks/voice-setup.md, "The owner line"). Keys every PIN hash; never in the database.
# At least 32 random characters: `openssl rand -base64 48`. Sensitive in Vercel. A DIFFERENT value per
# environment (Production, Preview, CI's fixed test value). Rotating it invalidates every stored PIN.
# Unset: no PIN can be saved, and every PIN step takes today's path and counts no attempt.
OWNER_LINE_PIN_PEPPER=
```

### The switch: off by default

Team → **"Let your team call in to hear the day"**. It is OFF for every
business until that business's Owner turns it on. BIS can turn it OFF
(a lost phone, a person let go) but never ON, and the card then reads
"Turned off by BIS" with the time. While it is off, nobody's PIN step
runs; people may still verify a cell and set a PIN, and their card says
nothing works until the Owner turns it on. BIS staff signed in as a client
cannot set any of it up.

### What a person does

Mis preferencias → **"Call in to your business"**, one card per business:
1. Enter the cell. The card shows a 6-digit code: call the business number
   from that cell and key it (10 minutes, 3 tries). Nothing is texted.
2. Set a 6-digit PIN. Trivial PINs (000000, 123456, one repeated digit, a
   run) are refused with a reason. It is never shown again.

### The real-call proof (O-5): the exit gate

Before ANY client's switch is turned on: on the BIS account, switch on,
from danlo's verified cell, to the BIS account's own number (the one Step 8
calls; "live" here means it answers real calls, status Testing or Live, and
the owner line works on either).

1. **Call 1, the right PIN.** Sofía greets by first name. Ask the
   questions (three in PR 1: "what calls did I get today?", "what's on my
   calendar tomorrow?", "what needs my attention?"; the fourth, a customer
   lookup, after PR 2). Each answer matches the dashboard (the same count
   as the "Calls answered" tile, "plus N calls that looked like spam").
2. **Call 2, a wrong PIN three times.** "That PIN didn't match. Try again."
   twice, then the call continues as a normal customer call; the lockout
   email reaches danlo and the account's Owner.
3. **Call 3, pound**, after the 30-minute lock has ended (a locked cell is
   not asked for a PIN at all): today's normal receptionist.

**Read the Vercel logs at once** (runtime logs age out; Step 6's warning):
- `/api/voice/texml`, calls 1–3: `texml owner line asking for a PIN,
  accountId …`.
- `/api/voice/texml/owner-pin`: call 1 `texml owner-pin: PIN ok`; call 2
  `PIN wrong` twice, then `PIN locked_now`; call 3 `texml owner-pin: pound
  or no PIN — today's path`.
- `/api/voice/incoming`, call 1 only: `owner pass checked` with
  `result: "ok"`, then `owner line accepted`. Neither call 2 nor call 3
  may log `owner line accepted`.

**Then read the rows:** call 1 is on the Calls list labelled "Owner line ·
Dan"; **no transcript of the three calls holds the PIN or any keyed
digits**; and the dashboard's "Calls answered" did not move for call 1. In
the Telnyx portal, read one call's detail record and note in the ledger
whether the gathered digits appear there (provider side; this app never
logs or stores them).

Do not turn on a client's switch until every item above is walked.

### Rollback

- **One business:** its Owner, or BIS, turns the Team switch off. It takes
  effect on the next call.
- **Every business:** remove `OWNER_LINE_PIN_PEPPER` from Production and
  redeploy: every PIN step takes today's path and nothing is read.
  Re-adding the SAME value restores every PIN; a new value invalidates
  them all.
- **The whole feature:** revert the app FIRST, then 0115's hand rollback
  (its header), which destroys every enrollment and every owner-line
  access-log entry. Never the other order: see the deploy order above.

---

## Video meetings (Daily.co)

Optional, per-company, off by default in the sense that it's entirely
config-driven — there is no separate on/off toggle beyond the calendar's
own **Meeting type** setting.

1. **Get a Daily.co API key**: Daily.co dashboard → **Developers** → API
   keys.
2. **Set `DAILY_API_KEY` in Vercel** — Project **bis-platform**,
   environment **Production**, type **Sensitive**. Same Remove-then-Add,
   then-redeploy caution as Step 2's voice vars applies here too.
3. **Set the calendar's Meeting type**: the account's **Calendar** page →
   Settings → **Meeting type** → **Video**. (The other two options, In
   person and Phone, never touch Daily.co at all — a room is only ever
   created for a `video` calendar.)

**DORMANT until `DAILY_API_KEY` is set**: `getMeetingProvider()`
(`apps/web/src/lib/meetings/provider.ts`) returns `null` with no key
configured, in every environment including production — this is a
deliberate design choice, not a placeholder. There is no fake provider the
way email has `fakeEmailProvider`; a video calendar with no key simply
**books without a meeting link**, silently, the same shape as a client who
never set video up. Nothing errors, nothing warns in the logs, the booking
still completes — check this env var first if a video calendar's
confirmation/reminder emails never carry a join link.

**Booking behavior once the key is set**: a booking on a `video` calendar
gets a Daily.co room created before the booking write commits (so a
room-creation failure never leaves a half-booked slot), and the join link
travels in the confirmation email and the reminder email. On voice bookings
the link is deliberately NEVER read aloud — Sofía says it arrives by email
(a URL by voice is noise; the prompt forbids reading web links).
**Video bookings require the caller's email at the tool layer**:
`book_appointment` (voice) refuses a video booking without a valid email
(a video-conditional gate); the public booking form requires an email for
EVERY booking regardless of meeting type, so it covers video incidentally — there is no code path that books a video meeting and
leaves the customer with no way to receive the join link. A caller who
declines to give an email on a video calendar gets the same polite refusal
+ take-a-message fallback as any other tool-boundary decline.

**Reschedules get a new room**, not a reused one — the old booking's room
is simply allowed to expire on Daily's side, never explicitly deleted (no
delete-room call exists in this milestone).

**Verify:** with `DAILY_API_KEY` set and redeployed, book a slot on a
`video` calendar (voice or public page) with a real email — the
confirmation email's "Join" link should open a working Daily.co room in the
browser for both parties.

---

## Follow-up emails

Off by default, per-company, delivered the morning after the appointment
ends: between 08:00 and 11:00 in the account's own timezone
(`apps/web/src/lib/booking/followup-timing.ts`). It rides the same scheduler
as booking reminders, `apps/web/src/app/api/cron/reminders/route.ts`, which
Vercel calls every 15 minutes (`apps/web/vercel.json`); the morning band,
not the schedule, is what makes it next-morning.

1. **Turn it on**: the account's **Calendar** page → Settings → the
   **"Send a follow-up email"** checkbox.
2. **Body (optional)**: the textarea directly below it. **Leave it empty to
   use the live default copy** (`DEFAULT_FOLLOWUP_BODY`,
   `apps/web/src/lib/email/templates/followup.ts`) — the empty textarea
   shows that default as greyed-out placeholder text, not a value that gets
   saved. Typing something and saving pins that exact text as the
   company's follow-up body going forward; clearing it back to empty and
   saving returns to the live default (the server normalizes a
   default-matching save back to `""` — saving never accidentally freezes
   the default text in place, even if a future edit changes what the
   "default" is).
3. **Who gets one**: every booking with a saved contact email, the morning
   after the appointment, sent once (`followup_sent_at` stamped
   send-then-stamp, same pattern as booking reminders — a delivery failure
   never gets silently marked sent). A booking with no contact email on
   file (e.g. the recorded voice-booking `fillBlanks` gap) is skipped on
   every tick — never stamped, never an error, counted as `skippedNoEmail`
   in the cron output on each tick inside the morning band until the 37-hour
   window (`FOLLOWUP_MAX_AGE_MS`) ages it out. Seeing the
   same booking skip across consecutive days is designed repetition, not a
   bug; it is never sent.

**Verify:** enable follow-ups on a test calendar with a short custom body,
complete a real booking (voice or public page) with a real email, wait for
the next morning's 08:00–11:00 band (account timezone) after the
appointment's end time, and confirm the
email arrives with your custom text (or the default copy, if you left the
body empty).

---

## Env vars — reference

See `.env.example` at the repo root for the full commented list (`OPENAI_*`,
`VOICE_OPENAI_PROJECT_ID`, all `REALTIME_MODEL`/`PHONE_*` tuning knobs with
their defaults). This runbook covers the three that MUST be set for voice to
work at all (Step 2); everything else is optional and ships with a sane
default — only touch them if a real call revealed a reason to.

Beyond Step 2's three, these are the ones worth knowing by name:

- **`VOICE_HANDOFF_SECRET`** — the key for the call-origin check (see
  "VOICE_HANDOFF_SECRET — call-origin check"). Sensitive, at least 32
  characters. Unset: calls are answered without the check and every call
  logs that it was not checked.
- **`VOICE_HANDOFF_ENFORCE`** — `1` makes the SIP webhook decline any call
  without a valid signature. Set only after a check-only test call logged
  `result: 'ok'`.

- **`APP_ORIGIN`** — set to `https://app.bis-rgv.com`. Absolute origin used
  to build every link inside outbound email (booking confirmations, staff
  alerts, cron reminders) instead of deriving one from the triggering
  request. Why it matters: cron/webhook-triggered emails have no browser
  request to derive an origin from, so without this they fall back to the
  `vercel.app` deployment URL — a link domain that doesn't match the
  sending domain (`bis-rgv.com`), which is exactly the mismatch signal that
  made Gmail silently discard platform mail for weeks (the deliverability
  saga this milestone closed out). Unset behavior: still works, just leaks
  the `vercel.app` domain into links again — don't unset this without a
  reason.
- **`CRON_SECRET`** — sensitive, Vercel Production only (never Preview;
  `production-isolation.md`). Any long random string. Vercel's cron calls
  `/api/cron/reminders` every 15 minutes (`apps/web/vercel.json`) and
  attaches `Authorization: Bearer <CRON_SECRET>` itself; that one route runs
  every automation pass, the follow-up emails above and the cron reminders
  included. Unset behavior: the route answers 503 and NO automation runs; a
  mismatched value answers 401 to the same effect. The alerting pass is one
  of the passes that stops, so what notices is the hourly `ops-health.yml`
  check (`OPS_HEALTH_SECRET`), which goes red once no tick has completed for
  45 minutes.
- **`TELNYX_PUBLIC_KEY`** — unset by default; SET in production since
  2026-09-29 (inbound texts need it). See "TELNYX_PUBLIC_KEY —
  hardened activation procedure" above before ever setting this one; it is
  not a "set and forget" var, the TeXML app's Voice Method has to be
  flipped to POST first or every live call breaks.
- **`DAILY_API_KEY`** — unset by default. See "Video meetings (Daily.co)"
  above. Sensitive in Vercel. Unset behavior: not an error — video
  calendars simply book without a meeting link, silently, in every
  environment.
- **`TELNYX_API_KEY`** — sensitive. Portal →
  https://portal.telnyx.com/#/app/api-keys → **Create API Key**; the value
  is shown ONCE. Two features need it and neither announces its absence:
  outbound SMS (`getSmsProvider` throws in production without it, but only
  at send time) and the numbers inventory's carrier routing column. On
  2026-09-16 it was found to have never been set in production at all —
  nothing had complained because no SMS had ever been sent and no alert
  phone was configured on any account. Unset behavior: routing reads "Not
  checked" and the first real SMS send throws.
- **`TELNYX_VOICE_CONNECTION_ID`** — not sensitive. The `BIS Platform
  Voice` TeXML application's Application ID (the portal labels it
  "Application ID (Connection ID)"), from
  https://portal.telnyx.com/#/app/next/call-control/applications. Turns on
  the routing column and the **Point at BIS** repair on
  `/dashboard/numbers` — see "Moving a number between companies" above.
  Unset behavior: routing reads "Not checked" for every number and no
  repair is offered anywhere, which is deliberate — the app never guesses
  at, or writes, a carrier setting it could not first verify.
- **`PHONE_SPAM_EXEMPT_CALLERS`** — not sensitive. Comma-separated +E.164
  caller numbers the reputation guard never blocks: the agency's own
  handsets. Needed because that guard counts history PER ACCOUNT, so a
  brand-new company is the one place a known-good tester has nothing on
  record to clear them with — three silent test calls there and the tester
  is refused, while the same number sails through on older accounts full of
  real bookings.

  Format is exact-string, unvalidated, and silent when wrong:
  `+19565550196`, never `9565550196` or `(956) 555-0196`. A malformed value
  exempts NOBODY — the safe direction, but it means a typo looks identical
  to leaving it unset and you will not find out until the guard refuses
  you. Check the string before saving.

  Scope is the BLOCK only. A call where nobody speaks is still recorded as
  `spam`, because that is what happened, and rewriting the outcome would
  put false data in a client's call log and in the KPIs the weekly report
  is built from. It does not lift the per-caller daily cap either
  (`PHONE_MAX_CALLS_PER_NUMBER_PER_DAY`, where "number" is the CALLING
  number: five calls per caller per account per UTC day by default) —
  different guard, different purpose. Unset behavior: nobody is exempt,
  which is how the guard shipped.

## Taking the phones back

Two levers send calls to a person instead of Sofía, plus one automatic fallback.

1. **One account: Settings → Voice → "Send calls straight to a person".**
   - The agency's switch, per account (`voice_profiles.forward_calls`, 0058). It rings the
     account's existing transfer number ("Transfer to a person"); there is no second number.
   - It is disabled until a transfer number is saved, and it runs at once with an undo toast.
     Each change records a `voice.forward_changed` event with who made it.
   - It replaces the bridge to Sofía and nothing else: unknown numbers, a disabled line and numbers
     already marked as spam still refuse first, and a call whose screening could not be checked
     goes to Sofía, never to the person. Each forwarded call is capped at an hour.
   - Forwarded calls write no call record (no transcript, no outcome), but since 0059 each one is
     recorded in `forwarded_calls` and COUNTS toward the daily caps: a caller's sixth call of the
     day hears the cap sentence instead of ringing the phone. They are still not judged for spam
     (a forwarded call has no outcome to judge), so numbers already marked as spam are turned away
     but new robots are only capped. Treat it as a short-lived lever, not a permanent setting.
2. **Every number at once: `VOICE_FORWARD_TO` in Vercel.**
   - The deployment-wide override, checked before anything else. Set it to an E.164 number and
     redeploy; every call on every number rings it. Unset it and redeploy to hand the phones back.
   - Its failure mode is being left on, so the TeXML route logs `texml FORWARDING` on every call.
3. **Automatic: when Sofía's line does not connect.**
   - If the SIP leg to OpenAI ends `failed`, `busy` or `no-answer` and Sofía never answered, the
     handoff route rings the account's transfer number instead of hanging up.
   - With no transfer number it hangs up, as before. Either way it records a `voice.sip_webhook`
     error heartbeat, so the ops alert emails BIS that Sofía was unreachable.
   - Each call it puts through is recorded (`forwarded_calls`, kind `model-down`) and counts toward
     the daily caps, so an outage cannot become an unbounded stream of calls to a person's phone.
   - It acts only for calls the TeXML route fully cleared (a signed ticket on the handoff URL);
     a call whose screening reads failed is never forwarded.

## Drilling the model-down fallback (quarterly, with the restore drill)

The automatic fallback (lever 3 above) only runs when Sofía is unreachable, and the address
her line dials is shared by every account. The drill switch makes ONE caller's calls to ONE
line fail the way an outage would, and leaves everyone else on Sofía. Ten minutes.

**You need:** a line BIS owns whose account has a transfer number saved, a phone to call FROM,
and a DIFFERENT phone that the transfer number rings. If the transfer number is the phone you
call from, the fallback rings a phone that is already on this call, and you learn nothing.

1. **Check the account first.** Voice settings → the transfer number is saved, and "Send calls
   straight to a person" is OFF (a forward replaces the bridge, so the drill would never run).
2. **Set the switch in Vercel (Production)** and redeploy:
   - `VOICE_FALLBACK_DRILL_TO` = the line, E.164 (`+1956…`).
   - `VOICE_FALLBACK_DRILL_FROM` = the phone you will call from, E.164.
   Both must be set and valid, or nothing changes.
3. **Call the line from that phone.** Expected, in order:
   - Ringing for a second or two, then the transfer phone rings and shows the line's number.
   - Runtime logs: `texml FALLBACK DRILL on …`, then
     `handoff: Sofía's leg did not connect (<status>) — ringing the transfer number instead`.
     **Write down `<status>`** (`failed`, `busy` or `no-answer`): it is what the carrier really
     sends, which no test can tell us.
4. **Confirm the outage was recorded** — before anyone calls Sofía again. The drill stamps a
   `voice.sip_webhook` error exactly as a real outage would. Read it (Claude, read-only, on
   production): `select last_error_at, last_error, last_ok_at from public.ops_heartbeats where
   key = 'voice.sip_webhook';` — `last_error_at` should be the drill's minute, with
   `Sofia's line did not connect (DialCallStatus <status>)`.
   - The alert EMAIL is best-effort here, not a pass/fail: the key is platform-wide, and ANY call
     Sofía accepts on ANY account (step 5's, or a client's) stamps a success that clears the error
     before the 15-minute pass sees it. That is correct for a real outage — it is over — and it
     means a drill only emails if nobody reaches Sofía until the next pass.
5. **Remove both variables and redeploy — promptly.** While they are set, anyone who fakes the
   drill caller's number reaches the transfer phone without Sofía (or her caps) in between, so keep
   the window to the minutes the drill takes. Then confirm the next call from the same phone
   reaches Sofía, and that the logs no longer say `FALLBACK DRILL`.

**What a failure looks like:**
- Silence, then a hang-up, and the log says `handoff: no call for this token (DialCallStatus …)`:
  the leg failed in a way outside `failed`/`busy`/`no-answer`, so the fallback did not run.
  **Record that status** — it is the finding, and the fallback's set may need it added.
- Silence, then a hang-up, with NO `handoff:` line at all: Telnyx never called back the action URL
  (it may have refused the address outright). Note what the caller heard and check Telnyx's call
  log for that call.
- Silence, then a hang-up, and the log says `there is no usable fallback ticket (<reason>)`: the
  ticket was refused — `expired` (clocks or a very slow leg), `bad-signature` or `no-key` (the
  service-role key differs between, or is missing in, the deployment). A call that was not cleared
  never gets here: it is not drilled at all, and Sofía answers it (`fallback drill NOT engaged`).
- A spoken refusal instead of ringing: the screening refused your phone (usually the repeat-caller
  guard, from earlier test calls). Add it to `PHONE_SPAM_EXEMPT_CALLERS` and try again.
- "We can't take more calls today": the per-caller daily cap. Every drill call that rings the
  transfer phone counts toward it (0059), as do your test calls to Sofía, so five in a day from the
  same phone is the limit by default (`PHONE_MAX_CALLS_PER_NUMBER_PER_DAY`). Use another phone or
  wait for midnight UTC.
- Sofía answers: the variables did not reach the running deployment (redeploy), or one of them is
  not exactly the E.164 form the carrier sends.

Record the date, the line, the `<status>`, whether the transfer phone rang and whether step 4 found
the stamp, in the fallback drill log at the bottom of `restore-drill.md`.

## The press-1 screen (robocalls)

**What it does.** On a number listed in `VOICE_SCREEN_NUMBERS`, a caller with no answered call
(booked, lead, message, transferred) on that account in the reputation window (30 days by default,
`PHONE_SPAM_BLOCK_WINDOW_DAYS`) hears "Thanks for calling. To be connected, please press 1." Pressing
1 connects them exactly as before. A caller who presses nothing, or another key, is asked once more;
nothing or a wrong key the second time gets a goodbye and a hang-up before Sofía, so no AI minutes
are spent. Agency handsets (`PHONE_SPAM_EXEMPT_CALLERS`), calls whose screening reads failed, the
fallback drill and `VOICE_FORWARD_TO` are never asked. Anything unexpected on the screen's own route connects the call.

1. **Prove it first, on the BIS line only.** In Vercel (Production) set `VOICE_SCREEN_NUMBERS` = the
   BIS line and `VOICE_SCREEN_ALWAYS_FROM` = your phone (E.164), then redeploy.
2. **Call and press 1.** Sofía answers. Logs, in order: `texml screen FORCED on …`,
   `texml screen form fields: …Digits,To,From…`, `texml screen passed for …`.
3. **Call and press nothing.** You hear the question twice, then the goodbye ("Sorry, we didn't get
   that…"), then the line hangs up. The logs show `texml screen FORCED on …` and then ONE of two
   things — **write down which**, because Telnyx's docs do not say what its carrier does when a
   keypress prompt times out:
   - `texml screen asking again (no-keypress) for …`, then `texml screen declined (no-keypress) for …`
     (the carrier asked our server after each silence), or
   - nothing more after the `FORCED` line (the carrier played the second question and the goodbye
     itself; the caller hears the same thing, but this decline cannot appear in the logs).

   **Call again, press 2, then press 2 again.** You hear the question, then the question again, then
   the goodbye. Logs: `texml screen asking again (wrong-key) for …`, then
   `texml screen declined (wrong-key) for …`. A first wrong key is never hung up on.
4. **Remove `VOICE_SCREEN_ALWAYS_FROM` and redeploy.** Only then consider adding client numbers.
5. **Rollback:** unset `VOICE_SCREEN_NUMBERS` and redeploy. Nothing else changes.

**If it fails:**
- Pressing 1 asks the question again (and pressing 1 again gives the goodbye), with
  `asking again (no-keypress)` in the logs: the key arrived under a field name other than `Digits` —
  read the `texml screen form fields` line, then roll back.
- Silence after pressing: look for `texml screen: rejected request …` (signature) or a 405 (the TeXML
  app is on GET while `TELNYX_PUBLIC_KEY` is set). Roll back.
- Turned-away calls do not appear on the Calls screen yet; they are in the logs only.

**While you are in the logs:** each `texml form fields:` line lists the field names the carrier sent
with the call. Record whether a caller-ID attestation field is among them. Since the
identity-checks release, record the result in Step 8.7.

## Troubleshooting quick-reference

- **Every call declined, log says `declined: unverified`:** the call-origin
  check is enforced and calls are not carrying a valid signature. Remove
  `VOICE_HANDOFF_ENFORCE`, redeploy, and read the `reason` in the check-only
  log line (see "VOICE_HANDOFF_SECRET — call-origin check").

- **Your OWN test phone gets the "can't take your call" refusal:** the
  reputation guard, and almost certainly on a NEW client — it counts per
  account, so three silent test calls on a company with no real calls yet
  is enough. Add the number to `PHONE_SPAM_EXEMPT_CALLERS` (see the env
  reference below) and redeploy. Confirm before blaming it: a refused call
  writes NO `calls` row at all, so the tell is a call that is declined with
  nothing new in the account's call list.
- **Call rings then dead air, nothing in `calls`:** check Step 2's env vars
  actually redeployed (the silent-no-op trap), then check Telnyx's TeXML
  app's webhook URL and Voice Method from Step 3 — POST on production (GET
  only where `TELNYX_PUBLIC_KEY` is not set).
- **Every live call suddenly 405s:** classic sign `TELNYX_PUBLIC_KEY` got
  set in Vercel before the TeXML app's Voice Method was flipped to POST (or
  the two got out of sync some other way) — see the activation procedure's
  rollback (remove the key, redeploy).
- **Calls start 403ing after setting `TELNYX_PUBLIC_KEY`:** Telnyx isn't
  signing the request the way the route expects — don't leave the key set
  while calls are failing; roll back (remove the key) and investigate.
- **Call reaches Sofía but she doesn't know the business:** the voice
  profile's `facts`/`services` fields are probably empty or the wrong
  account's number got assigned (wizard's **number** step, or Step 5 for
  the exit-gate account) — check the E.164 match.
- **No staff alert email:** confirm `notify_emails` is set on the account's
  calendar (same field the booking-confirmation flow uses) — voice reuses
  it, it isn't a separate setting.
- **Booking succeeds but no confirmation email:** this is a soft failure by
  design (`emailFailed: true` in the tool result, never a hard booking
  failure) — check Resend delivery for the account's `from_email`/domain
  before assuming code is broken.
- **Platform email lands as "Delivered" in Resend but never shows up in
  Gmail:** check `APP_ORIGIN` is actually set in Production and the
  deployment was redeployed after — a link/sender domain mismatch is a
  silent-discard trigger, not a bounce, so nothing in our own logs will
  flag it.
- **Video calendar bookings have no join link:** check `DAILY_API_KEY` is
  actually set in Vercel Production and the deployment was redeployed after
  — this is the designed dormant behavior (no error, no fake link), not a
  bug, until the key is live.
- **Voice caller can't complete a booking on a video calendar:**
  `book_appointment` refuses video bookings without a valid email at the
  tool layer by design — confirm the caller actually gave (and the model
  actually captured) an email; a declined/missing email should route to
  the take-a-message fallback, not a silent failure.
- **Follow-up email never arrives:** confirm the checkbox is ON for that
  calendar, the booking has a saved contact email (voice bookings can lack
  one — the recorded `fillBlanks` gap), and that the next morning's
  08:00–11:00 band in the account's timezone has come since the appointment
  ended — follow-ups are next-morning by design, not real-time, even though
  the scheduler ticks every 15 minutes. An account whose timezone cannot be
  resolved gets no follow-up at all (the cron output counts it as
  `unresolvableTimezone`).
- **Testing number doesn't answer calls:** check the wizard's test-call
  card — if the **Enable test calls** button is disabled with a "needs
  profile" note, the account has no saved voice profile yet (see
  "Testing-status semantics" under Step 5); this is unrelated to the
  Receptionist-enabled toggle, which Testing status ignores entirely.
