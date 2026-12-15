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

The app can offer a one-tap **Get the shortcut** button. The easiest way is an iCloud link made on your iPhone (see Part 6, "One-tap install with an iCloud link"); no Mac needed. Alternatively, a downloadable file, which must be signed by Apple on a Mac **signed in to iCloud**:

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

Your profile and default categories (Food delivery, Groceries, Shopping, …) are created automatically. If you create the login before the first deploy (Part 4), they're added when the database is set up. If the category list is ever empty, the app adds the defaults the next time it loads.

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
npx supabase secrets set ALLOWED_ORIGINS=https://<github-user>.github.io --remote=<ref>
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

### One-tap install with an iCloud link (recommended)

The **More → SMS capture** screen has an **Apple Shortcut** section with two buttons:

- **Get the shortcut** opens the Shortcuts app on an **Add Shortcut** screen, the way shortcut gallery sites do it. It appears only once you've set up the link below.
- **Open in Shortcuts** jumps straight to your installed shortcut, named exactly **Capture Finance Message**, so you can add or edit its triggers.

**Create the link once (on your iPhone)**

> **⚠ An iCloud link is public:** anyone with the link can download that shortcut, and Apple keeps a copy. The shared copy must **not** contain your real token.

1. Build and test your shortcut first, following this part of the guide.
2. In Shortcuts, long-press it → **Duplicate**. Open the copy, and in the Text action that holds your token, replace the token with `PASTE-YOUR-TOKEN-HERE`. You can leave the Endpoint as it is, since it isn't secret. Rename the copy to **Capture Finance Message (share)**.
3. Optional: if your Shortcuts version offers **Import Questions** (in the shortcut's details/setup), add one for the token Text action. People adding the shortcut are then asked for their token. Without it, they edit that Text action after adding.
4. Long-press the copy → **Share** → **Copy iCloud Link**. It looks like `https://www.icloud.com/shortcuts/` followed by 32 letters and digits.
5. Open the link in a browser and check that the token field shows the placeholder and not your token. **If your token ever ends up in a shared link, revoke that token in the app straight away.** Revoking stops it working immediately.
6. In the repository on GitHub, open **Settings → Secrets and variables → Actions → Variables → New repository variable**. Set the name to `SHORTCUT_ICLOUD_URL` and the value to the full iCloud link. This is a repository variable, not a secret; the deploy workflow passes it into the frontend build.
7. Run **Deploy** (backend unticked). The **Get the shortcut** button now appears.

**Using it (you or a friend with an account):** create a token on the SMS capture screen, tap **Get the shortcut** → **Add Shortcut**, put the token in (via the question or the Text action), then tap **Open in Shortcuts** and add the Message triggers.

### Quick setup: install the ready-made shortcut file

If you haven't set up an iCloud link, but a signed `.shortcut` file was built and deployed (see 1.3), **Get the shortcut** downloads that file instead. You skip building Steps 3–8 by hand.

1. **Get a token** as in [Step 0](#step-0--get-your-token-from-the-app) and keep that screen open.
2. **Choose your bank phrases** as in [Step 1](#step-1--choose-your-bank-phrases).
3. Tap **Get the shortcut**. Safari downloads `Capture Finance Message.shortcut`. Tap it (or open it from **Files → Downloads**) and choose **Add Shortcut**.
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

- [One-tap install with an iCloud link](#one-tap-install-with-an-icloud-link-recommended)
- [Quick setup: install the ready-made shortcut file](#quick-setup-install-the-ready-made-shortcut-file)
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

---

### Step 8 — Check that it arrived

The backend replies with the same ID it received. If it doesn't, something went wrong, and you get a notification.

1. Add **Get Dictionary Value**.
   - Get: **Value**
   - Key: `client_event_id`
   - In: **Contents of URL**
2. Add **If**.
   - First blank: **Dictionary Value**
   - Condition: **is**
   - Value: variable **EventID**
3. Leave the space between **If** and **Otherwise** empty (success, nothing to do).
4. Add **Show Notification** and drag it between **Otherwise** and **End If**.
   - Text: `Finance capture failed — check the SMS capture screen in the app.`
   - Don't put the token or the message in the notification.
5. Tap **Done** (top right).

**Checkpoint:**

```
Get Contents of URL  (POST, 3 headers, JSON body)
Get Value for client_event_id in Contents of URL
If Dictionary Value is EventID
Otherwise
    Show Notification "Finance capture failed …"
End If
```

---

### Step 9 — Test it

Test by tapping the shortcut. Because no message triggered it, it will ask you to paste one.

**Test 1 — a valid alert should arrive**

1. In the Shortcuts app, tap **Capture Finance Message**.
2. When asked, paste a test alert that contains **one of your phrases**. Write it in the same style as your bank's real alerts, with **today's date** (`DD-MM-YY`) and a new Ref number. For example, if one of your phrases is `debited from ICICI Bank`:
   ```
   Rs.1.00 debited from ICICI Bank A/c XX0000 on 14-12-26 to VPA test@demo. UPI Ref 600000000101. SHORTCUT TEST
   ```
3. The first time, iOS asks whether the shortcut may connect to `supabase.co` → **Always Allow**.
4. No notification should appear (that means success).
5. In the Finance Tracker app:
   - **Transactions** shows a **₹1.00** expense.
   - **More → SMS capture → Devices** shows **iphone · last delivery: just now**.
6. Clean up: open the ₹1.00 transaction → **Delete**. Then **More → Accounts** → archive the account ending **0000**.

**Test 2 — an OTP must NOT leave the phone**

Run the shortcut again and paste:
```
482913 is your OTP for txn of Rs 10.00 on card XX1234. Do not share.
```
Nothing should appear in the app, and there's no error notification: the shortcut stopped itself on the phone before sending anything.

**Test 3 — other messages must NOT leave the phone**

Run it twice more, pasting each of these:

- `See you at 7, bring Rs 200 for the cab` (a personal message)
- `Rs.500.00 debited from A/c XX1234 to VPA shop@bank` (a transaction, but **without** any of your phrases)

Neither should appear in the app: check 4a stops them. When real messages like these arrive, the shortcut doesn't even start, because no trigger matches.

**Test 4 — a real message**

Wait for a real alert from one of your banks, or ask someone to text you a message containing one of your phrases (like the Test 1 line). It should appear in the app within a few seconds. Unusual formats go to the **Review** screen instead and don't count until you confirm them.

If a test doesn't behave as described, see [Common mistakes](#common-mistakes).

---

### The finished shortcut at a glance

Compare your shortcut, top to bottom, with this outline:

```
 1  When I receive a message where Message contains "debited from ICICI Bank"
    When I receive a message where Message contains "spent on HDFC Bank"
    …one trigger per phrase
       (each: Automation on · Confirm Before Run off · Allow Running When Locked on)

 2  If Shortcut Input does not have any value
 3      Ask for Text "Paste a test bank SMS"
 4      Set variable Msg to Provided Input
 5  Otherwise
 6      Set variable Msg to Shortcut Input
 7      Set variable Sender to Shortcut Input › Sender         (optional)
 8  End If

 9  Match <your phrases, joined with |> in Msg
    If Matches does not have any value → Stop This Shortcut · Otherwise · End If
    Match <OTP pattern> in Msg
10  If Matches has any value → Stop This Shortcut · Otherwise · End If
11  Match <amount pattern> in Msg
12  If Matches does not have any value → Stop This Shortcut · Otherwise · End If
13  Match <money-word pattern> in Msg
14  If Matches does not have any value → Stop This Shortcut · Otherwise · End If
15  Match <account pattern> in Msg
16  If Matches does not have any value → Stop This Shortcut · Otherwise · End If

17  Replace <card pattern> with "XX$1" in Msg        (Regular Expression on)
18  Set variable Msg to Updated Text
19  Replace <balance pattern> with " Bal [redacted]" in Msg
20  Set variable Msg to Updated Text

21  Current Date
22  Format Date (ISO 8601, include time)
23  Set variable CapturedAt to Formatted Date
24  Random Number between 0 and 999999999
25  Text: CapturedAt Random Number Msg
26  Generate MD5 Hash of Text
27  Set variable EventID to Hash

28  Get Contents of URL  POST <endpoint>
       Headers: Content-Type · X-Ingest-Token · Idempotency-Key = EventID
       JSON: schema_version(1) · client_event_id · device_id · source · sender
             sender_rule_label · message · captured_at · shortcut_version
29  Get Value for client_event_id in Contents of URL
30  If Dictionary Value is EventID
31  Otherwise
32      Show Notification "Finance capture failed …"
33  End If
```

---

### Common mistakes

| What you see | Most likely cause | Fix |
|---|---|---|
| Test 1: notification "Finance capture failed" | Something in Step 7 is off | Check the token (no spaces at the ends), the URL, and that `schema_version` is a **Number**. The app's **SMS capture** screen shows the last status |
| Test 1: nothing in the app, no notification | One of the five checks stopped it | Make sure the test text contains one of your phrases **exactly**, the 4a pattern lists it, and **Case Sensitive** is off in each Match Text |
| Test 2 (OTP) **did** appear in the app | Check 4b isn't stopping | Its If condition must be **has any value** (the others are **does not have any value**), and Stop This Shortcut must be *inside* the If |
| It asks "Paste a test bank SMS" when a real message arrives | Step 3 is upside down | **Ask for Input** must be in the **does not have any value** part; the real message uses the **Otherwise** part |
| Real alerts never arrive, but Test 1 works | No trigger phrase matches the real text, a trigger is off, or it asks for confirmation | Compare the phrase with a real alert letter by letter (capitals, spaces, words in between). Open each trigger → **Automation on**, **Confirm Before Run off**. Also check **Library → Automation** |
| Alerts from one bank arrive, another bank's don't | That bank's phrase is missing from a trigger **or** from the 4a pattern | It must be in both places |
| Works only when the phone is unlocked | Locked running not allowed | Trigger → **Privacy → Allow Running When Locked** on |
| Each alert shows up twice | The shortcut also runs on your Mac/iPad (automations sync in iOS 27) | On those devices: **Library → Automation** → turn it **off**. Only the iPhone should capture |
| A real alert is missing, and pasting it into the shortcut also does nothing | Your bank uses a word checks 4c–4e don't know | Add the missing word (see the tip in Step 4) |
| Notification says failed, but the transaction **is** in the app | The reply got lost on a bad connection | Nothing to do: the backend saved it once |
| `401` in the app's capture screen | Token wrong, revoked, or expired | Create a new token (Step 0) and paste it into the **X-Ingest-Token** header |

**Changing the token later** (every ~6 months, or if your phone is lost): create a new token in the app, open the shortcut, replace the **X-Ingest-Token** header value, run Test 1, then **Revoke** the old token in the app.

**Pausing capture:** Shortcuts → **Library → Automation** → turn **Capture Finance Message** off. Nothing is sent while it's off.

---

### Appendix A — Optional retry list

Without this, a capture that fails (no signal, backend paused) only shows the failure notification, and you add that transaction by hand in the app. With iOS 27's **Storage** actions you can keep failed captures on the phone and resend them later.

> **Privacy:** stored items contain the cleaned message text and **sync to your other Apple devices via iCloud**. Retry soon so the list stays short. Test this before relying on it; it hasn't been verified on a device.

**Add to the main shortcut**, inside the **Otherwise** part of Step 8 (below Show Notification):

1. **Dictionary** with Text entries: `id` = **EventID**, `msg` = **Msg**, `at` = **CapturedAt**.
2. **Add Item to List** → list name `pending finance captures`, item: **Dictionary**.

**Create a second shortcut "Retry Finance Captures"** (no trigger). Run it by tapping it when you're back online:

1. **Get Stored Content** → `pending finance captures`.
2. **Repeat with Each** item in **Stored Content**:
   1. **Get Dictionary Value** `id` from **Repeat Item** → **Set Variable** `RID`.
   2. **Get Dictionary Value** `msg` from **Repeat Item** → **Set Variable** `RMsg`.
   3. **Get Dictionary Value** `at` from **Repeat Item** → **Set Variable** `RAt`.
   4. **Get Contents of URL**: exactly as Step 7, but with `Idempotency-Key` = **RID**, `client_event_id` = **RID**, `message` = **RMsg**, `captured_at` = **RAt**.
   5. **Get Dictionary Value** `client_event_id` from **Contents of URL**.
   6. **If** Dictionary Value **is not** **RID** → **Add to Variable** `StillPending` ← **Repeat Item** → End If.
3. **End Repeat**.
4. **If** `StillPending` **has any value** → **Store Content** `pending finance captures` ← **StillPending** → **Otherwise** → **Delete Stored Content** `pending finance captures` → **End If**.
5. **Show Notification** `Retry finished`.

Resending with the **same ID** is what makes this safe. If a capture had actually arrived and only the reply was lost, the backend recognises the ID and doesn't create a second transaction.

---

### Appendix B — iOS 17–26

On older iOS, the trigger isn't part of the shortcut. Instead:

1. Build the shortcut exactly as above, but **skip Step 2's trigger steps** (no trigger inside the shortcut). Everything from Step 3 on is the same, including the phrase check.
2. Go to the **Automation** tab → **+** → **Message**.
3. **Message Contains:** your first phrase. → **Next**.
4. Choose **Run Immediately** and turn **Notify When Run** off.
5. Action: **Run Shortcut** → **Capture Finance Message**, with **Shortcut Input** as its input. → **Done**.
6. Repeat 2–5 for each phrase. Older iOS needs one automation per phrase.

The Storage actions in Appendix A need iOS 27.

---

### Appendix C — If you can't add a second trigger

If your Shortcuts app only allows one Message trigger per shortcut, keep **one** trigger in **Capture Finance Message** (your first phrase). Then, for each **other** phrase, create a tiny "starter" shortcut that hands the message over:

1. **+** → new shortcut, named e.g. **SMS: HDFC spent**.
2. Add the **Message** trigger → change **Sender** to **Message** → **contains** your phrase. Set Automation **on**, Confirm Before Run **off**, Allow Running When Locked **on**.
3. Add **Run Shortcut** → **Capture Finance Message**. Tap its input and choose **Shortcut Input**. Turn **Show When Run** off if you see it.
4. **Done.** Repeat for each remaining phrase.

The token stays only in **Capture Finance Message**. The starter shortcuts contain no token, just the phrase. Keep every phrase in the 4a pattern as well.

> **Other devices:** in iOS 27, automations sync to your iPad and Mac but arrive **turned off** there. Keep them off: only the iPhone that receives the SMS should capture. Otherwise, on a Mac with Text Message Forwarding, every alert would be sent twice.

---

## Part 7 — Verify end to end

### 7.1 Test without waiting for the bank

Run the four tests in [Step 9 of Part 6](#step-9--test-it): a valid alert arrives, an OTP doesn't, a personal message doesn't, and a real message does.

### 7.2 Real messages

Over the next few days:

- A normal bank/card alert should appear as a confirmed transaction within seconds.
- Unusual formats appear in **Review** (bell badge on Home) and are **not** counted until you confirm them.
- Credit-card bill payments should show as **Transfer** and not count as spending.

### 7.3 Record what you observe

The design depends on iPhone behaviour that differs between iOS versions. Note your iPhone model and iOS version, and whether:

- automations run while the phone is **locked**;
- they run on **mobile data** as well as Wi-Fi;
- two messages arriving close together are both captured;
- `Sender` is actually filled in;
- the triggers are still **on** after an iOS update (check **Library → Automation**).

Captures need connectivity when the SMS arrives. If the phone is offline or the request fails, there is **no automatic retry** — you'll get the failure notification. Either add that transaction manually in the app, or, if you set up the [optional retry list](#appendix-a--optional-retry-list), run **Retry Finance Captures** once you're back online.

---

## Part 8 — Ongoing operations

### Back up your data
**More → Settings & data → Export JSON** (and CSV if you like) — monthly, and always before a database change. Keep the file somewhere private. It contains your financial data but no tokens or passwords.

### Delete old message text automatically (recommended)
The app keeps sanitized message text for 30 days by default (configurable in Settings) so you can review and reprocess captures. To have old text deleted automatically:

1. Supabase → **Database → Extensions** → enable **pg_cron** (also available under **Integrations → Cron**).
2. **SQL Editor** → run:
   ```sql
   select cron.schedule('ft-retention', '15 3 * * *', 'select public.svc_purge_retention()');
   ```
   This runs daily at 03:15 UTC.

### Rotate the device token (every ~6 months, or if a phone is lost)
1. App → **More → SMS capture → + New** → create a new token.
2. Edit **Capture Finance Message** → replace the `X-Ingest-Token` header value.
3. Wait until a real capture arrives (or run the test Shortcut).
4. **Revoke** the old token in the app.

The app warns you 14 days before a token expires.

### Pausing capture
**Library → Automation** → switch **Capture Finance Message** off (and back on later). Nothing leaves the phone while it's off.

### If the project was paused
Supabase dashboard → your project → **Restore project**. Messages that arrived while it was paused were not captured; add important ones manually.

### Deploying changes
Commit → push to `main` → wait for **CI** to go green → **Actions → Deploy** (tick backend only when backend files changed — see 4.2).

### Rolling back
- Web app: re-run **Deploy** from an earlier commit (backend unticked).
- Database: add a new migration that fixes forward; export your data first.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| App shows "Configuration error" | Missing/invalid repository variables | Check `SUPABASE_PROJECT_REF` and `SUPABASE_PUBLISHABLE_KEY` are **repository** variables (3.3), then redeploy |
| Page loads but is blank / 404s for files | Repo named `<user>.github.io`, or Pages source not set | See the note in 1.5; set Pages source to GitHub Actions (3.1) |
| "Email or password is incorrect" | User not created or not confirmed | 2.4 — tick *Auto Confirm User* |
| "Backend unreachable" | Project paused, or wrong project ref | Restore the project; check the ref variable |
| Deploy: `failed to connect to postgres … host=127.0.0.1` | The workflow ran `db push` without `--remote` (Supabase CLI v3 targets the local database by default) | Use the current `.github/workflows/deploy.yml`, which passes `--remote`; push it and run Deploy again |
| Deploy: `link` / `db push` fails | Wrong `SUPABASE_DB_PASSWORD` or expired access token | Reset the DB password (Project Settings → Database) and update the secret; generate a new token |
| Deploy waits forever | Required reviewer approval pending | Open the run → **Review deployments** → Approve |
| Synthetic test: network error | `ALLOWED_ORIGINS` missing or has a path/trailing slash | Set it to exactly `https://<github-user>.github.io` (2.7) |
| Shortcut gets `401 invalid_token` | Token mistyped, revoked, or expired | Create a new token; paste it again |
| Shortcut gets `401 device_mismatch` | `device_id` field ≠ the token's device ID | Make them identical |
| Shortcut gets `400 invalid_field` | A field is the wrong type or format | `schema_version` must be **Number**; `captured_at` must be ISO 8601 *with time*; `client_event_id` must be the MD5 hash (32 letters/digits) or a UUID |
| Shortcut gets `400 idempotency_key_mismatch` | Header and body IDs differ | Both must use the same `EventID` variable |
| Shortcut gets `409` | Same `EventID` reused for a different message | The ID must be generated inside each run ([Step 6b](#step-6--create-a-timestamp-and-an-id)) |
| Shortcut gets `429` | More than 30 captures a minute | Narrow the automations' keywords |
| Shortcut problems (nothing arrives, OTP arrives, asks to paste on real messages, duplicates, only works unlocked) | See Part 6 | [Common mistakes](#common-mistakes) |
| Alert arrives but sits in Review | Format not recognised by the parser yet | Confirm it in Review; to teach the parser a new format see `docs/parser-authoring.md` |

---

## Security checklist

- [ ] Sign-ups disabled in Supabase (2.2).
- [ ] Only the **publishable** key is used anywhere outside Supabase; the secret/service_role key was never copied.
- [ ] `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD` exist **only** as `production` environment secrets.
- [ ] `production` environment requires your approval.
- [ ] The device token exists only inside the Shortcut (and any temporary note has been deleted).
- [ ] The shortcut has never been shared, and Describe a Shortcut / Apple Intelligence was not used on it.
- [ ] The shortcut's automation is **on** only on the iPhone that receives the SMS (off on iPad/Mac).
- [ ] If you use the optional retry list, `pending finance captures` is empty after retrying.
- [ ] The deployed app shows **no** LOCAL badge and Diagnostics says `PRODUCTION`.
- [ ] Password recovery tested on the iPhone.
- [ ] First data export saved.
