# The Grid Experiment

One shared 500×500 canvas. One pixel per minute. Every color.
Everything anyone places is permanent — until someone paints over it.

Plain HTML/CSS/JS (no build step). Shared, realtime storage is Firebase Realtime Database (free Spark plan).
The 1-minute cooldown is enforced by the database security rules, not just the page.

## Files

| File | What it is |
|---|---|
| `index.html`, `style.css`, `app.js` | The site |
| `backend.js` | Firebase connection (+ a local demo mode when no config is set) |
| `firebase-config.js` | **Your** Firebase web config goes here |
| `database.rules.json` | Security rules — paste into Firebase |

## 1. Firebase (the shared board)

1. Go to <https://console.firebase.google.com> → **Add project** (Google Analytics: off is fine).
2. **Build → Realtime Database → Create database** → pick a location → start in **locked mode**.
3. Open the **Rules** tab, replace everything with the contents of `database.rules.json`, click **Publish**.
4. **Build → Authentication → Get started → Sign-in method → Anonymous → Enable → Save.**
5. **Project settings (gear) → Your apps → Web (`</>`)** → register an app (no hosting) and copy the
   `firebaseConfig` values into `firebase-config.js`. Make sure `databaseURL` is included.

## 2. GitHub (the code)

1. Create a new public repository, e.g. `the-grid`.
2. **Add file → Upload files**, drag in every file from this folder, commit.
3. Optional: **Settings → Pages → Deploy from branch → main / root** gives you a second free URL.

## 3. itch.io (the public page)

1. Zip the files so `index.html` is at the top level of the zip (not inside a sub-folder).
2. itch.io → **Upload new project**:
   - Kind of project: **HTML**
   - Upload the zip and tick **This file will be played in the browser**
   - Embed options: **Click to launch in fullscreen** *or* a large viewport (e.g. 1280 × 760),
     tick **Mobile friendly** and **Fullscreen button**
3. Set visibility to **Public** and save.

## Controls

Click select · Drag pan · Scroll/pinch zoom · Space place · WASD/arrows nudge (Shift ×10) ·
C color wheel · I or Alt+click pick color · G grid · F focus · 0 fit · Esc deselect · ? help
