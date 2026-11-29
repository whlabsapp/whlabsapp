# whlabsapp

WH Labs lab app: intake, job tracking, test results and final reports in one place.

**What exists today: the foundation only.** Sign-in, people, tablets and the audit log. Jobs, intake and reports come next.

## How people sign in

| Who | How | Where it works |
|---|---|---|
| Staff with a whlabs.com Google account | "Sign in with Google" | Anywhere |
| Staff without one (app account) | Tablet PIN | Only on a tablet an admin has set up |
| App account that was also given a password | Username and password | Anywhere |

- An admin adds every person under **People**. Nobody can create their own account.
- A new PIN or password is temporary and shown to the admin once. The person must choose their own the first time they use it.
- A PIN is 4 to 6 digits. Five wrong tries lock it for 15 minutes; an admin can reset it sooner.
- A tablet PIN session ends after 30 minutes without use and cannot do admin work, even for an admin.
- Removing a tablet under **Tablets** ends every session on it and stops PINs working there.
- Everything above is recorded in **Activity** with the person and the tablet.

Roles: `admin` manages people and tablets, `office` creates and edits jobs, `signatory` releases final reports, `tech` enters results. Only `admin` does anything yet.

The first admin is created automatically the first time `orders@whlabs.com` signs in with Google, and only while no admin exists.

## Layout

```
src/            the server (Node 22, Express 5)
  routes/       sign-in and admin endpoints
public/         the pages (plain HTML/CSS/JS, no build step)
db/             numbered SQL migrations, applied in order
scripts/        migrate.js
test/           automated tests (run against a real PostgreSQL)
infra/          one-time Google Cloud setup and the deploy script
.github/        test and deploy workflows
```

## One-time Google Cloud setup

Project `whlabsapp-516219`, region `us-south1`. Run these in **Cloud Shell** (the terminal icon at the top right of the Google Cloud console) signed in as a project Owner.

```bash
git clone https://github.com/whlabsapp/whlabsapp.git
cd whlabsapp

bash infra/bootstrap.sh         # services, accounts, secrets, GitHub deploy trust. No ongoing cost.
bash infra/create-database.sh   # PostgreSQL. STARTS A MONTHLY CHARGE. About 10 minutes.
```

### Google sign-in

This part is done by hand in the console, once:

1. Open **APIs & Services** and set up the OAuth consent screen with user type **Internal** (only whlabs.com accounts can use it). App name "WH Labs".
2. Create an OAuth client of type **Web application**.
3. Under **Authorized redirect URIs** add exactly:
   `https://whlabsapp-1026695848568.us-south1.run.app/auth/google/callback`
4. Back in Cloud Shell run `bash infra/set-google-signin.sh` and paste the client ID and client secret when asked.

### Deploy

On GitHub open **Actions > Deploy > Run workflow**. It builds the image, applies database migrations, and releases to Cloud Run. The same thing can be done from Cloud Shell with `bash infra/deploy.sh`.

The app is then at `https://whlabsapp-1026695848568.us-south1.run.app`. Sign in as `orders@whlabs.com` to become the first admin.

To deploy automatically on every change to `main`, add the push trigger shown at the top of `.github/workflows/deploy.yml`.

## Running it locally

Needs Node 22 and PostgreSQL 16.

```bash
createuser whlabsapp --pwprompt          # use "whlabsapp" for local work
createdb whlabsapp -O whlabsapp
createdb whlabsapp_test -O whlabsapp

npm install
export SESSION_SECRET="$(openssl rand -base64 48)" DB_PASSWORD=whlabsapp
npm run migrate
npm start                                # http://localhost:8080
npm test                                 # uses whlabsapp_test and wipes it each run
```

Google sign-in is off locally unless `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set.

## Settings

All settings are environment variables; secrets come from Secret Manager in production.

| Variable | Purpose |
|---|---|
| `SESSION_SECRET` | Signs session cookies. Required, 32+ characters. |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | PostgreSQL. In Cloud Run `DB_HOST` is the `/cloudsql/...` socket path. |
| `PUBLIC_URL` | The app's address, used for the Google sign-in redirect. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in client. |
| `GOOGLE_HOSTED_DOMAIN` | Which Google Workspace domain may sign in. Default `whlabs.com`. |
| `BOOTSTRAP_ADMIN_EMAIL` | Whose first Google sign-in creates the first admin. |
