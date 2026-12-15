# End-to-end deployment guide

This guide takes the Finance Tracker from your laptop to a working setup on your iPhone, entirely on free tiers:

```
iPhone SMS ──► Apple Shortcut (filters on-device) ──► Supabase Edge Function ──► Supabase Postgres
                                                                                      ▲
                          iPhone Home Screen app (GitHub Pages) ──────────────────────┘
```

Work through the parts in order. Each part ends with a check, so you know it worked before moving on.

| Part | What you do | Where |
|---|---|---|
| 1 | Prepare and push the code | Laptop + GitHub |
| 2 | Create and configure the Supabase project | supabase.com |
| 3 | Configure the GitHub repository | github.com |
| 4 | Deploy backend + web app | GitHub Actions |
| 5 | Install the app on your iPhone | iPhone Safari |
| 6 | Build the Apple Shortcut | iPhone Shortcuts |
| 7 | Verify end to end | iPhone + app |
| 8 | Ongoing operations | — |

Throughout, replace:

- `<github-user>` with your GitHub username
- `<repo>` with the repository name you choose (e.g. `finance-tracker`)
- `<ref>` with your Supabase project reference (the `abcd1234` in `abcd1234.supabase.co`)

---

## Before you start

**You need:**
- A GitHub account (free) and a Supabase account (free — sign in with GitHub).
- On the laptop: Node 22+, pnpm 10, Git, Docker (only for running things locally). Optionally the GitHub CLI (`gh`).
- An iPhone with the Shortcuts app. Part 6 is written for **iOS 27**, with an appendix for iOS 17–26.

**Free-tier facts that affect you:**
- **GitHub Pages is free only for public repositories.** The code, the TRD, and the synthetic fixtures become public. Your data, keys, and tokens never live in the repo — they're stored in Supabase and in GitHub's encrypted settings.
- **Supabase pauses free projects after about a week with no activity.** Daily SMS captures normally keep it awake. If it pauses, the app shows "Backend unreachable" and captures fail until you press **Restore** in the Supabase dashboard. Messages that arrive while it's paused are not captured.
- **No reliable automatic backups on the free tier.** Export your data regularly (Part 8).

---

## Part 1 — Prepare and push the code

### 1.1 Make sure everything passes locally

From the project root:

```sh
pnpm install
pnpm -r typecheck
pnpm test
pnpm check:shared        # Edge Functions contain the current parser
```

All four must succeed. If `check:shared` fails, run `pnpm sync:shared` and repeat.

Optional but recommended — run the backend tests against the local stack:

```sh
npx supabase start -x imgproxy,storage-api,realtime,logflare,vector,supavisor
pnpm --filter @ft/backend-tests test:db
npx supabase stop
```

### 1.2 Decide what goes public

The repository will be public. Check two things:

1. **No local secrets are staged.** These must be ignored (they are, via `.gitignore`):
   - `app/.env.development.local`
   - `supabase/functions/.env.local`
   - `supabase/.temp/`, `supabase/.branches/`

   Confirm:
   ```sh
   git status --short --ignored | grep -E "\.env|supabase/\.temp"
   ```
   Those files should show with `!!` (ignored), never with `??` or `A`.

2. **`UI-Reference/` contains third-party design screenshots.** If you don't want them public, exclude them:
   ```sh
   echo "UI-Reference/" >> .gitignore
   ```

`app/.env.example` and `app/.env.test` are safe to commit — they hold placeholders only.

### 1.3 Build the ready-made Shortcut (optional, needs a Mac)

The app can offer a one-tap **Add the shortcut** button. The file must be signed by Apple, which needs a Mac **signed in to iCloud**:

```sh
node scripts/build-shortcut.mjs
```

This writes `app/public/shortcuts/capture-finance-message.shortcut`. The file holds placeholders only: endpoint, token, device ID and phrases are asked for when it's added on the iPhone. Commit the file; it's deployed with the web app. Re-run the script whenever `scripts/build-shortcut.mjs` changes.

Skip this step if you don't have a Mac signed in to iCloud. The app simply hides the button, and you build the shortcut by hand from the guide instead.

### 1.4 Create the first commit

```sh
git add -A
git status            # read the list once — no .env.development.local, no real SMS
git commit -m "Initial commit: Finance Tracker PWA, Supabase backend, parser"
```

### 1.5 Create the GitHub repository and push

**With the GitHub CLI:**
```sh
gh auth login
gh repo create <repo> --public --source=. --remote=origin --push
```

**Without it:** on github.com → **New repository** → name `<repo>` → **Public** → *don't* add a README/licence/.gitignore → **Create**. Then:
```sh
git remote add origin https://github.com/<github-user>/<repo>.git
git push -u origin main
```

> **Repository name matters.** The app is served from `https://<github-user>.github.io/<repo>/`, and the workflow builds for the path `/<repo>/` automatically. If you name the repo `<github-user>.github.io`, the site is served from the root instead and you must change `VITE_APP_BASE_PATH` in `.github/workflows/deploy.yml` to `/`.

**Check:** the repo page on GitHub shows your files. The **Actions** tab shows a **CI** run starting — let it run. CI uses only synthetic data and placeholders; it doesn't need any secrets.

> If the CI's browser-test step fails on WebKit, it doesn't block deployment (Deploy is a separate workflow). Note the failure and continue.

---

## Part 2 — Create and configure the Supabase project

### 2.1 Create the project

1. Go to <https://supabase.com/dashboard> → **New project**.
2. Organization: your personal org (Free plan).
3. **Name:** e.g. `finance-tracker`.
4. **Database password:** generate a strong one and **save it in your password manager** — you need it in Part 3.
5. **Region:** the one closest to you (e.g. Mumbai `ap-south-1` for India).
6. **Create new project** and wait until it shows as healthy (1–2 minutes).

Note your **project ref** from the URL (`https://supabase.com/dashboard/project/<ref>`) or from **Project Settings → General**.

### 2.2 Lock down sign-up

Nobody can create their own account. You (the admin) create every login — yours in 2.4, and one for each friend you want to share expenses with (2.4a).

1. **Authentication → Sign In / Providers**.
2. Under **User Signups**, turn **off** "Allow new users to sign up". Save.
3. Leave **Email** enabled as a provider (needed for password login).

### 2.3 Set the URLs the app is served from

1. **Authentication → URL Configuration**.
2. **Site URL:** `https://<github-user>.github.io/<repo>/`
3. **Redirect URLs → Add URL:** `https://<github-user>.github.io/<repo>/`
4. Save.

These make password-reset links return to your deployed app.

### 2.4 Create your login

1. **Authentication → Users → Add user → Create new user**.
2. Enter your email and a strong password (not one you use anywhere else, and not the local test password).
3. Tick **Auto Confirm User**. Create.

The app creates your profile and default categories automatically on your first login.

### 2.4a Create logins for friends (optional)

Friends you split expenses with must have their own account. Shared expenses, groups and payments then appear in their login too. Their own transactions, SMS capture and reports stay completely private to them, just like yours.

1. **Authentication → Users → Add user → Create new user** with their email and a temporary password. Tick **Auto Confirm User**.
2. Send them the app link and the temporary password over a private channel. Ask them to change it straight away under **More → Settings → Change password**.
3. Ask them to set their **Display name** under **More → Settings**. Friends see this name; until it's set, they see the part of the email before `@`.
4. One of you adds the other under **Friends → Friend** using their account email. The friendship works both ways straight away.

What a friend can see:

- **Can see:** expenses that include them — description, total, who paid, everyone's share, date and group — plus payments between you, and everything inside groups they belong to.
- **Can never see:** your transactions, merchants, accounts, SMS text, budgets or reports. If you split an SMS expense, the friend sees only the description you typed and the amounts.

Anyone in a shared expense can edit or delete it. The app records who added and who last changed it.

To remove someone completely, delete their user under **Authentication → Users**. This fails while they're still part of shared expenses or payments — settle up and delete those first.

### 2.5 Email for password recovery

Supabase's built-in email only sends to addresses that are members of your Supabase organization, and only a few per hour.

- **Simplest:** use the same email address for your app login as for your Supabase account. Recovery emails will then reach you.
- **Otherwise:** configure a free SMTP provider (e.g. Resend, Brevo) under **Authentication → Emails → SMTP Settings**.

### 2.6 Collect the values you'll need

| Value | Where to find it | Secret? |
|---|---|---|
| Project ref | Project Settings → General | No |
| Publishable key (`sb_publishable_…`) | Project Settings → API Keys | No — safe in the browser |
| Database password | Your password manager (2.1) | **Yes** |
| Personal access token (`sbp_…`) | Avatar → **Account preferences → Access Tokens → Generate new token** (name it "GitHub deploy") | **Yes** |

> Never copy the **secret** / **service_role** key anywhere. The app doesn't need it — Supabase injects it into the Edge Functions on its own. The build also refuses to ship a key that looks privileged.

### 2.7 Allow the web app to call your functions

The deployed app calls Edge Functions directly for the synthetic test and for reprocessing, so its origin must be allowed. Use the origin only (no path):

**Dashboard:** **Edge Functions → Secrets → Add new secret**
- Name: `ALLOWED_ORIGINS`
- Value: `https://<github-user>.github.io`

**Or from the laptop:**
```sh
npx supabase login                     # opens the browser
npx supabase secrets set ALLOWED_ORIGINS=https://<github-user>.github.io --project-ref <ref>
```

**Check:** the project dashboard is healthy, your user appears under **Authentication → Users**, sign-ups are off, and `ALLOWED_ORIGINS` is listed under Edge Functions → Secrets.

---

## Part 3 — Configure the GitHub repository

All of these are under your repo's **Settings**.

### 3.1 Turn on GitHub Pages

**Settings → Pages → Build and deployment → Source: GitHub Actions.**

(Nothing else to fill in; the Deploy workflow publishes the site.)

### 3.2 Create the `production` environment (holds the secrets)

1. **Settings → Environments → New environment** → name it exactly `production`.
2. **Required reviewers** (recommended): add yourself. Every backend deploy will then wait for you to click **Approve**.
3. **Deployment branches:** "Selected branches" → add `main`.
4. **Environment secrets → Add secret**:

   | Name | Value |
   |---|---|
   | `SUPABASE_ACCESS_TOKEN` | the `sbp_…` token from 2.6 |
   | `SUPABASE_DB_PASSWORD` | the database password from 2.1 |

### 3.3 Add repository variables (non-secret)

These must be **repository** variables, not environment variables — the web-app build job runs in a different environment (`github-pages`) and wouldn't see environment-level ones.

**Settings → Secrets and variables → Actions → Variables tab → New repository variable**:

| Name | Value |
|---|---|
| `SUPABASE_PROJECT_REF` | your `<ref>` |
| `SUPABASE_PUBLISHABLE_KEY` | the `sb_publishable_…` key |

### 3.4 Workflow permissions

**Settings → Actions → General → Workflow permissions:** leave "Read repository contents" (the default). The Deploy workflow requests the extra Pages permissions it needs itself.

**Check:** Pages source says *GitHub Actions*; environment `production` has 2 secrets; the Variables tab has 2 repository variables.

---

## Part 4 — Deploy

### 4.1 First deployment (backend + web app)

1. **Actions → Deploy → Run workflow**.
2. Branch: `main`. Tick **"Apply migrations and deploy Edge Functions"**. **Run workflow**.
3. If you set yourself as a required reviewer: open the run → **Review deployments** → tick `production` → **Approve and deploy**.

What happens, in order:

| Job / step | What it does |
|---|---|
| backend → `check:shared` | Confirms the functions bundle the tested parser |
| backend → link | Connects the CLI to project `<ref>` |
| backend → `db push` | Applies every file in `supabase/migrations/` (schema, access rules, functions, merchant list). **The local seed data and test users are not applied.** |
| backend → functions deploy | Deploys `ingest-message` (device-token auth) and `reprocess-message` (user-session auth) |
| backend → smoke test | Calls `ingest-message` without a token and expects `401` |
| frontend → build | Builds the app for `https://<ref>.supabase.co` under `/<repo>/` — the build itself fails if the URL is local/HTTP or the key looks privileged |
| frontend → `check-artifacts` | Scans the build for local URLs, secret keys, tokens |
| frontend → Pages | Publishes the site |

The final step prints the site URL.

### 4.2 Later deployments

| You changed… | Run Deploy with backend… |
|---|---|
| Only `app/` (UI) | **unticked** — web app only, no approval needed |
| `supabase/migrations/`, `supabase/functions/`, or `packages/` | **ticked** |

Before pushing changes to `packages/`, run `pnpm sync:shared` and commit the result.

> **Upgrading from a build with contact-style friends.** Migration `20260401000100_shared_expenses.sql` replaces friends who were just names with real accounts. It **removes** the old friends, splits, settlements and groups (contacts can't be matched to accounts automatically). Your transactions stay; a share that a friend paid stays as an ordinary manual expense. If you had already deployed and recorded splits, use **More → Settings → Export** first.

### 4.3 Check the backend from the laptop (optional)

```sh
curl -i -X POST https://<ref>.supabase.co/functions/v1/ingest-message \
  -H 'Content-Type: application/json' -d '{}'
```

Expected: `HTTP/2 401` with `{"error":"invalid_token"}`. That proves the function is live and refusing unauthenticated calls.

**Check:** the Deploy run is green; in Supabase, **Table Editor** shows tables such as `transactions` and `merchants` (with 6 merchants); **Edge Functions** lists both functions.

---

## Part 5 — Install the app on your iPhone

1. On the iPhone, open **Safari** (not another browser — Home Screen apps on iOS need Safari) and go to `https://<github-user>.github.io/<repo>/`.
2. Sign in with the account from 2.4.
3. **Check there's no yellow LOCAL badge.** If you see one, the wrong build was deployed.
4. Tap **Share → Add to Home Screen → Add**.
5. Open it from the Home Screen icon and sign in again. (The Home Screen app keeps its own login, separate from Safari's.)
6. Go to **More → Settings & data**:
   - Check **Default currency** (`INR`) and **Reporting timezone** (`Asia/Kolkata`) and adjust if needed. Save.
   - Under **Diagnostics**, *Environment* should say `PRODUCTION` and *Backend* should say `reachable`.

**Test password recovery once now** (while things are fresh): sign out → **Forgot password?** → open the email link on the iPhone → set a new password. If no email arrives, revisit 2.5.

---

## Part 6 — Build the Apple Shortcut

This part walks you through setting up **one** shortcut on your iPhone. It:

1. starts automatically **only** when a message contains one of the bank phrases you choose (e.g. `debited from ICICI Bank`),
2. double-checks **on your phone** that the message really is a bank or card transaction,
3. sends only those messages to your Finance Tracker backend, with card numbers and balances removed first,
4. warns you if sending failed.

For every other message the shortcut doesn't even start. Personal texts, OTPs, promotions and delivery updates **never leave your phone**.

You only need to build it once. Set aside about 30 minutes, and keep the Finance Tracker app open on the **SMS capture** screen nearby.

> **iOS version:** this part is written for iOS 27. On iOS 17–26 see [Appendix B](#appendix-b--ios-1726).
> **Exact wording may differ slightly** between iOS updates. If a label doesn't match exactly, look for the closest one.

---

### Quick setup: install the ready-made shortcut

If the app's **More → SMS capture** screen shows a **Quick setup** section with an **Add the shortcut** button, use it. You skip building Steps 3–8 by hand.

1. **Get a token** as in [Step 0](#step-0--get-your-token-from-the-app) and keep that screen open.
2. **Choose your bank phrases** as in [Step 1](#step-1--choose-your-bank-phrases).
3. Tap **Add the shortcut**. Safari downloads `Capture Finance Message.shortcut`. Tap it (or open it from **Files → Downloads**) and choose **Add Shortcut**.
4. iOS asks four questions. Answer them:

   | Question | What to enter |
   |---|---|
   | Paste the Endpoint… | the **Endpoint** from the app |
   | Paste the X-Ingest-Token… | the **X-Ingest-Token** from the app |
   | Device ID… | `iphone` (or whatever you typed when creating the token) |
   | Your bank phrases… | your phrases on one line separated by `|`, e.g. `debited from ICICI Bank|spent on HDFC Bank` |

5. **Add the triggers yourself** — this part isn't included: open the shortcut and follow [Step 2](#step-2--create-the-shortcut-and-its-triggers) from item 4 (one **Message** trigger per phrase, **Confirm Before Run** off).
6. **Test it** with [Step 9](#step-9--test-it).

To change a value later (e.g. a new token, or another bank phrase), open the shortcut: the four values are the **Text** actions right at the top, under the SETTINGS comment. **When you add a bank phrase**, add it in both places: a new trigger, and the Phrases text at the top.

> The downloaded file contains placeholders only. Once you've answered the questions, **your** copy contains your token, so never share it.

The rest of this part explains how to build the same shortcut by hand. It's also useful for understanding what each part does.

---

### In this part

- [Quick setup: install the ready-made shortcut](#quick-setup-install-the-ready-made-shortcut)
- [Before you start: how the Shortcuts editor works](#before-you-start-how-the-shortcuts-editor-works)
- [Step 0 — Get your token from the app](#step-0--get-your-token-from-the-app)
- [Step 1 — Choose your bank phrases](#step-1--choose-your-bank-phrases)
- [Step 2 — Create the shortcut and its triggers](#step-2--create-the-shortcut-and-its-triggers)
- [Step 3 — Get the message text](#step-3--get-the-message-text)
- [Step 4 — The five safety checks](#step-4--the-five-safety-checks)
- [Step 5 — Remove card numbers and balances](#step-5--remove-card-numbers-and-balances)
- [Step 6 — Create a timestamp and an ID](#step-6--create-a-timestamp-and-an-id)
- [Step 7 — Send the message](#step-7--send-the-message)
- [Step 8 — Check that it arrived](#step-8--check-that-it-arrived)
- [Step 9 — Test it](#step-9--test-it)
- [The finished shortcut at a glance](#the-finished-shortcut-at-a-glance)
- [Common mistakes](#common-mistakes)
- [Appendix A — Optional retry list](#appendix-a--optional-retry-list)
- [Appendix B — iOS 17–26](#appendix-b--ios-1726)
- [Appendix C — If you can't add a second trigger](#appendix-c--if-you-cant-add-a-second-trigger)

---

### Before you start: how the Shortcuts editor works

If you've never built a shortcut, read this first. Everything below uses these six moves.

**1. Adding an action.** At the bottom of the editor there's a search field (**Search for actions**). Type the action's name, e.g. `Match Text`, and tap the result. The new action is added at the **bottom** of the shortcut. In this guide, action names are written like **Match Text**.

**2. Filling in blanks.** Inside an action, words shown in **blue** (or faded) are blanks. Tap one to type a value or pick a variable. For example, **Match Text** appears as *"Match `[Pattern]` in `[Text]`"*.

**3. Picking a variable.** A *variable* is a named box holding a value, such as the message text. When you tap a blank, a bar above the keyboard shows the variables you can insert. If the one you need isn't there, tap **Select Variable** and choose it from the list. Variables appear as small coloured "pills" inside the action.

We'll create our own variables with the **Set Variable** action and give them short names (`Msg`, `EventID`, …). Then you always pick variables by name.

**4. Hidden options.** Some actions hide extra settings. Tap the small **arrow / chevron** on the action (or **Show More**) to reveal them.

**5. If blocks.** Adding **If** inserts three rows at once:

```
If [something] [condition]
   ← actions here run when the condition is true
Otherwise
   ← actions here run when it's false
End If
```

To put an action *inside* the If, add it as usual (it lands at the bottom), then **drag** it up between **If** and **Otherwise**. When you add an **If** right after another action, iOS usually fills in that action's result as the "something" automatically.

**6. Undo and delete.** The ↶ button undoes. To delete an action, tap its ⓧ or swipe it left.

> **About the patterns:** in steps 4 and 5 you'll paste text patterns (called *regular expressions*). **Copy them exactly** — every bracket and backslash matters. The easiest way: open this guide on the iPhone (on GitHub), long-press the pattern, **Copy**, then paste into the action.

---

### Step 0 — Get your token from the app

The token is the password your shortcut uses to send messages. It is shown **only once**.

1. Open the **Finance Tracker** app → **More** → **SMS capture** → **+ New**.
2. Fill in:
   - **Label:** `My iPhone`
   - **Device ID:** `iphone`
   - **Expires after:** `180`
3. Tap **Create token**.
4. Tap **Send synthetic test capture**. You should see **HTTP 201 · processed**. If not, stop and fix that first (see the [Troubleshooting](#troubleshooting) at the end of this guide).
5. **Leave this screen open.** You'll copy three things from it in Step 7:
   - **Endpoint** (starts with `https://` and ends with `/ingest-message`)
   - **X-Ingest-Token** (starts with `ftk_`)
   - **device_id** (`iphone`)

> Treat the token like a password. Don't screenshot it, don't send it to anyone, and never share the finished shortcut.

---

### Step 1 — Choose your bank phrases

The shortcut will only start when a message contains one of your **phrases**. Choose them from your **real** bank alerts, not from memory:

1. Open **Messages** and find a recent alert from each bank or card you want to track.
2. In each alert, find a short run of words that **never changes** between alerts: no amounts, dates, merchant names or account numbers. Copy it **exactly**, including capital letters and spacing.

| Good phrase | Why |
|---|---|
| `debited from ICICI Bank` | Words that appear together in every ICICI debit alert |
| `spent on HDFC Bank` | …only if your HDFC alerts really contain these words *next to each other* |
| `Rs.450 debited` | ✗ includes an amount, so it changes every time |
| `Swiggy` | ✗ a merchant name, which changes every time |

> **Check the words are next to each other.** Some alerts put the amount in the middle, e.g. *"Spent Rs.450 On HDFC Bank Card…"*. Here `spent on HDFC Bank` would **not** match, because "Rs.450" sits between "Spent" and "On". Use `On HDFC Bank Card` instead. When in doubt, copy the phrase straight out of a real alert.

3. Write your list down, one phrase per line. For example:

   ```
   debited from ICICI Bank
   credited to ICICI Bank
   spent on HDFC Bank
   ```

   Include the **credit** alerts too (refunds, salary, card payments) if you want them tracked.

You'll use this list twice: once for the triggers (Step 2) and once for the phrase check on the phone (Step 4).

---

### Step 2 — Create the shortcut and its triggers

In iOS 27, the "when should this run" part (the **trigger**) is the first step of the shortcut. You can stack several triggers, and the shortcut runs when **any** of them matches. You'll add **one trigger per phrase**.

1. Open the **Shortcuts** app.
2. Tap **+** (top right) to create a new shortcut.
   - If you see **Describe a Shortcut**, tap **Edit** to get the normal editor. **Don't** use Describe a Shortcut for this one: it will contain your token.
3. Tap the name at the top and rename it **Capture Finance Message**.

**Add the first trigger:**

4. In the action search, type `Message` and pick the **Message** trigger (it's listed under **Automation**, in the **Communication** group). It appears as the first step:

   > **When I receive a message where `Sender` is `…`**

5. Tap **Sender** and change it to **Message**. The step now reads:

   > **When I receive a message where `Message` contains `…`**

   Use *Message contains*, not *Sender*: the Sender option only lists people in your Contacts, so it can't match bank senders like `AX-ICICIB`.

6. Tap the blank after **contains** and type your **first phrase** exactly, e.g. `debited from ICICI Bank`. Confirm.
7. Tap the trigger step to open its options and set:
   - **Automation:** **on**
   - **Confirm Before Run:** **off** (otherwise iOS asks you every time)
   - **Privacy → Allow Running When Locked:** **on**, if you see it (otherwise messages that arrive while the phone is locked are missed)

**Add a trigger for each remaining phrase:**

8. Search for `Message` again and add another **Message** trigger. It stacks at the top with the first one.
9. Repeat steps 5–7 for it with your next phrase (change **Sender** → **Message**, type the phrase, Automation **on**, Confirm Before Run **off**, Allow Running When Locked **on**).
10. Repeat until every phrase from Step 1 has its own trigger.

> **Don't add two phrases to the same trigger.** If you add more than one condition inside a single trigger, iOS requires **all** of them to match. One phrase per trigger is what gives you "any of these".
>
> If your Shortcuts app won't let you add a second Message trigger, use [Appendix C](#appendix-c--if-you-cant-add-a-second-trigger) instead.

**Checkpoint — your shortcut so far:**

```
When I receive a message where Message contains "debited from ICICI Bank"
When I receive a message where Message contains "credited to ICICI Bank"
When I receive a message where Message contains "spent on HDFC Bank"
```

---

### Step 3 — Get the message text

This step stores the message text in a variable called `Msg`. It also handles test runs: when you tap the shortcut yourself, there's no incoming message, so it asks you to paste one instead.

1. Add **If**.
   - Tap the first blank and choose **Shortcut Input** (this is the message from the trigger).
   - Tap the condition and choose **does not have any value**.
2. Add **Ask for Input**. Drag it between **If** and **Otherwise**.
   - Input type: **Text**
   - Prompt: `Paste a test bank SMS`
3. Add **Set Variable**. Drag it directly under **Ask for Input** (still above **Otherwise**).
   - Variable name: type `Msg`
   - Value: **Provided Input** (the answer from Ask for Input)
4. Add **Set Variable** again. Drag it between **Otherwise** and **End If**.
   - Variable name: `Msg`
   - Value: **Shortcut Input**
5. *(Optional — the sender's name.)* Add one more **Set Variable** under the one from step 4 (still above **End If**).
   - Variable name: `Sender`
   - Value: **Shortcut Input**, then **tap the Shortcut Input pill** and choose **Sender** from its list of details.
   - If there is no **Sender** option, delete this action. Sender is optional.

**Checkpoint:**

```
When I receive a message where Message contains "…"   (one per phrase)
If Shortcut Input does not have any value
    Ask for Text: "Paste a test bank SMS"
    Set variable Msg to Provided Input
Otherwise
    Set variable Msg to Shortcut Input
    Set variable Sender to Shortcut Input › Sender      (optional)
End If
```

---

### Step 4 — The five safety checks

These decide what may leave the phone. The first one repeats your phrase list on the phone: the triggers may be less strict than expected (e.g. about capital letters), and when you test by tapping the shortcut there's no trigger at all. Each check is the same three-action pattern:

```
Match [pattern] in Msg
If Matches [condition]
    Stop This Shortcut
Otherwise
End If
```

Build each one the same way:

1. Add **Match Text**. Tap **Pattern** and paste the pattern. Tap **Text** and choose **Msg**. Tap the arrow and turn **Case Sensitive off**.
2. Add **If**. Its first blank should already say **Matches**; if not, choose **Matches**. Set the condition shown in the table.
3. Add **Stop This Shortcut** and drag it between **If** and **Otherwise**.

Leave the **Otherwise** part empty.

| Check | What it asks | If condition | Result |
|---|---|---|---|
| **4a** | Does it contain one of **your bank phrases**? | **does not have any value** | no → stop |
| **4b** | Does the message show an OTP / one-time code? | **has any value** | yes → stop |
| **4c** | Is there an amount (Rs / INR / ₹)? | **does not have any value** | no → stop |
| **4d** | Is there a money word (debited, credited, spent…)? | **does not have any value** | no → stop |
| **4e** | Is there an account / card / UPI word? | **does not have any value** | no → stop |

Note that **4b is the opposite** of the others: it stops when it *finds* something.

The patterns to paste (copy each block exactly):

**4a — your bank phrases** (condition: **does not have any value**)

Type your phrases from Step 1 on **one line**, separated by `|` (the vertical bar, on the iPhone keyboard under **#+=**). No spaces around the `|`. For example:
```
debited from ICICI Bank|credited to ICICI Bank|spent on HDFC Bank
```
Turn **Case Sensitive off** as usual, so capital letters don't matter here.

If a phrase contains any of these characters `. ( ) [ ] + ? * ^ $ \`, put a `\` in front of each one. For example `A/c no. XX` becomes `A/c no\. XX`. (The `/` is fine as it is.)

**4b — OTP check** (condition: **has any value**)
```
(\b[0-9]{4,8}\s+is\s+(your|the)\b)|(\b(OTP|one[ -]?time password|verification code|passcode|password|code)\s*(is|:|-)?\s*[0-9]{4,8}\b)
```

**4c — amount** (condition: **does not have any value**)
```
(rs\.?|inr|₹)\s?[0-9,]+(\.[0-9]{1,2})?
```

**4d — money word** (condition: **does not have any value**)
```
\b(debited|credited|spent|paid|sent|withdrawn|refund(ed)?|received|reversed)\b
```

**4e — account word** (condition: **does not have any value**)
```
\b(a/c|acct|account|card|upi|vpa|ref)\b
```

What these do, in plain words: a message is sent **only if** it contains one of your phrases, **and** it is not an OTP, **and** it has an amount, **and** a money word, **and** an account/card/UPI word. A bank alert that merely says "Never share your OTP" still passes, because 4b only catches messages that actually show a code.

**Checkpoint (added below Step 3):**

```
Match bank-phrases in Msg       → If Matches does not have any value → Stop This Shortcut
Match OTP-pattern in Msg        → If Matches has any value          → Stop This Shortcut
Match amount-pattern in Msg     → If Matches does not have any value → Stop This Shortcut
Match money-word-pattern in Msg → If Matches does not have any value → Stop This Shortcut
Match account-pattern in Msg    → If Matches does not have any value → Stop This Shortcut
```

> **Adding a bank later:** add a new trigger for its phrase (Step 2, steps 8–9) **and** add the phrase to the 4a pattern with a `|`.
>
> If one of your bank's real alerts doesn't arrive in the app later, it probably uses a word these patterns don't know (e.g. "deducted"). Add the word inside the brackets of 4d, separated by `|`: `…|reversed|deducted)\b`.

---

### Step 5 — Remove card numbers and balances

*Recommended.* This changes the message **before** it's sent, so less leaves your phone. The backend removes these again anyway.

**5a — full card numbers → last 4 digits**

1. Add **Replace Text**.
   - **Find** (first blank) — paste:
     ```
     \b(?:\d[ -]?){9,15}(\d{4})\b
     ```
   - **Replace with** (second blank): `XX$1`
   - **in** (third blank): **Msg**
   - Tap the arrow: **Regular Expression on**, **Case Sensitive off**.
2. Add **Set Variable** → name `Msg`, value **Updated Text**.

**5b — balances**

1. Add **Replace Text**.
   - **Find** — paste:
     ```
     (?:avl\.?|available|closing|total)?\s*bal(?:ance)?\.?\s*(?::|is)?\s*(?:rs\.?|inr|₹)?\s*[0-9,]+(?:\.[0-9]{1,2})?
     ```
   - **Replace with:** ` Bal [redacted]` (start with a space)
   - **in:** **Msg**
   - Arrow: **Regular Expression on**, **Case Sensitive off**.
2. Add **Set Variable** → name `Msg`, value **Updated Text**.

Example: `…card 4111 1111 1111 1234 … Avl Bal Rs 98,765.43` becomes `…card XX1234 … Bal [redacted]`.

Your 12-digit UPI reference number is deliberately kept. The backend uses it to recognise the same transaction if it's ever sent twice.

---

### Step 6 — Create a timestamp and an ID

Each message needs the time it was captured, and a unique ID so the backend never counts it twice.

**6a — timestamp**

1. Add **Current Date**.
2. Add **Format Date**. It should use **Current Date** automatically.
   - Tap the arrow: **Date Format → ISO 8601**, and turn **Include ISO 8601 Time on**.
3. Add **Set Variable** → name `CapturedAt`, value **Formatted Date**.

(Looks like `2026-12-14T09:15:30+05:30`.)

**6b — unique ID**

1. Add **Random Number** → between `0` and `999999999`.
2. Add **Text**. In its box, insert three variables one after another: **CapturedAt**, **Random Number**, **Msg**.
3. Add **Generate Hash** → type **MD5**, input **Text**.
4. Add **Set Variable** → name `EventID`, value **Hash**.

(`EventID` looks like `9e107d9d372bb6826bd81d3542a419d6`.)

**Checkpoint (added below Step 5):**

```
Current Date
Format Date (ISO 8601, with time)      → Set variable CapturedAt
Random Number 0–999999999
Text: CapturedAt RandomNumber Msg
Generate MD5 Hash of Text               → Set variable EventID
```

---

### Step 7 — Send the message

1. Add **Get Contents of URL**.
2. Tap **URL** and paste the **Endpoint** from the app (Step 0). It looks like:
   `https://abcd1234.supabase.co/functions/v1/ingest-message`
   **Never** put the token in the URL.
3. Tap the arrow to show all options.
4. **Method:** **POST**.
5. **Headers** → tap **Add new header** three times and fill in:

   | Key | Value |
   |---|---|
   | `Content-Type` | `application/json` |
   | `X-Ingest-Token` | paste the **X-Ingest-Token** from the app |
   | `Idempotency-Key` | the variable **EventID** |

6. **Request Body** → **JSON**. Tap **Add new field** for each row. Pick the **type** first (Text or Number), then type the key and fill the value:

   | Type | Key | Value |
   |---|---|---|
   | **Number** | `schema_version` | `1` |
   | Text | `client_event_id` | variable **EventID** |
   | Text | `device_id` | `iphone` (exactly as in the app) |
   | Text | `source` | `apple_shortcuts_message` |
   | Text | `sender` | variable **Sender** (skip this row if you skipped Sender in Step 3) |
   | Text | `sender_rule_label` | `iOS message trigger` |
   | Text | `message` | variable **Msg** |
   | Text | `captured_at` | variable **CapturedAt** |
   | Text | `shortcut_version` | `2.0` |

   Double-check: keys are lower-case with underscores, and `schema_version` is a **Number**, not Text.

   For shortcut testing, the completed JSON body will look like this (replace the ID, sender, message and timestamp with values produced by the shortcut):

   ```json
   {
     "schema_version": 1,
     "client_event_id": "9e107d9d372bb6826bd81d3542a419d6",
     "device_id": "iphone16pro",
     "source": "apple_shortcuts_message",
     "sender": "AX-ICICIB",
     "sender_rule_label": "iOS message trigger",
     "message": "Rs.1.00 debited from ICICI Bank A/c XX0000 on 14-12-26 to VPA test@demo. UPI Ref 600000000101. SHORTCUT TEST",
     "captured_at": "2026-12-14T09:15:30+05:30",
     "shortcut_version": "2.0"
   }
   ```

   Use a unique `client_event_id` for each test so the backend does not treat a repeat as a duplicate. If your shortcut skipped **Sender** in Step 3, omit the `sender` field rather than setting it to an empty string.
