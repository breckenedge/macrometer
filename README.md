# Macro Meter

A small macro-tracking PWA. Data is stored per-account in Firebase so it
survives a phone wipe or a new device — it's no longer just in
`localStorage`.

## One-time Firebase setup

This needs to be done once, by whoever owns the app, in their own Google
account. Firebase's free tier is plenty for personal use.

1. Go to https://console.firebase.google.com and create a project.
2. **Authentication** > Sign-in method > enable **Google**.
3. **Firestore Database** > Create database (start in production mode, pick
   a region close to you).
4. In the Firestore **Rules** tab, paste in the contents of
   [`firestore.rules`](./firestore.rules) and publish. This is what
   restricts each account to only reading/writing its own data.
5. Project settings (gear icon) > General > "Your apps" > add a **Web app**.
   Copy the `firebaseConfig` object it gives you.
6. Paste those values into [`firebase-config.js`](./firebase-config.js),
   replacing the placeholders. This file is safe to commit — it's a public
   client identifier, not a secret; the Firestore rules are what actually
   enforce access control.

## Running it

This is still a static site with no build step. Because it now uses ES
modules and talks to Firebase, open it through a local web server rather
than as a `file://` URL, e.g.:

```
npx serve .
```

## Deploying (Firebase Hosting)

The repo is already wired up for it (`firebase.json` + `.firebaserc`, pinned
to the `macrometer-2048d` project). One-time setup:

```
npm install -g firebase-tools
firebase login
```

Then, from the repo root, to deploy:

```
firebase deploy
```

That pushes both the static site and `firestore.rules` (so the console rules
stay in sync with what's in the repo). The app will be live at
`https://macrometer-2048d.web.app`. Add that to your phone's home screen for
an app-like experience.

Firebase Hosting's own domains (`*.web.app` / `*.firebaseapp.com`) are
auto-authorized for Google sign-in — no extra config needed. If you ever
host it somewhere else (GitHub Pages, a custom domain, etc.), you'll need to
add that domain under **Authentication > Settings > Authorized domains** in
the Firebase console, or the Google sign-in popup will fail.

## Food search

Typing a food name searches two sources at once, tagged in the results list
so you can tell them apart:

- **USDA FoodData Central** — best for raw/whole ingredients (what you'd
  cook with). Needs a free API key: sign up at
  https://api.data.gov/signup and paste the key into Settings > Food Search.
- **Open Food Facts** — best for packaged/branded products. No API key
  needed, always searched.

Both return nutrition per 100g, so a selected result fills in the macro
fields and sets the serving size to 100g — adjust from there if you weighed
out something different.

## Data model

- `users/{uid}/data/settings` — daily macro targets + USDA API key.
- `users/{uid}/events/{eventId}` — individual tracked food log entries.

Each signed-in account only sees its own data.
