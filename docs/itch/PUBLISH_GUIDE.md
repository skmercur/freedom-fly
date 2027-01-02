# Freedom Fly — itch.io Publishing & Butler Guide

This guide covers creating the itch.io page, preparing the HTML5 build (avoiding Next.js subfolder path pitfalls), uploading via `butler`, and automating releases in GitHub Actions.

---

## 1. Visual Assets Checklist

Upload these on **Edit game** before switching visibility from **Draft** to **Public**:

| Asset | Dimensions | Suggested Source |
| :--- | :--- | :--- |
| **Cover image** *(required)* | `630 × 500` px (PNG/JPG/WebP) | Crop from `public/showcase/hero.webp` or `public/showcase/algiers.webp` with crisp **Freedom Fly** title overlay |
| **Screenshot 1** | `1280 × 720` px | `public/showcase/algiers.webp` — Algiers bay & 100k buildings |
| **Screenshot 2** | `1280 × 720` px | `public/showcase/algeria.webp` — Ghardaïa / real Algeria streaming |
| **Screenshot 3** | `1280 × 720` px | `public/showcase/above-the-clouds.webp` — Cumulus deck & valley |
| **Screenshot 4** | `1280 × 720` px | `public/showcase/approach.webp` — Final approach & river |
| **Screenshot 5** *(recommended)* | `1280 × 720` px | Capture in-game **Night Storm** (`C` → Night, `M` → Storm) over Algiers or the lit runway |
| **Screenshot 6** *(recommended)* | `1280 × 720` px | Capture in-game **Golden Sunset** (`C` → Dusk) over the bay or mountains |
| **Optional GIF** | `630 × 500` or `315 × 250` (< 3 MB) | 4-second takeoff or night-storm flyby loop for higher click-through on itch.io browse feeds |

---

## 2. Step-by-Step Initial Setup

1. **Create the page** at `https://itch.io/game/new`:
   - Set **Kind of project** = `HTML`.
   - Keep **Visibility** = `Draft` (or `Restricted` with a password while testing).
   - Fill in copy, tags, embed settings, and **AI Generation Disclosure** from [STORE_PAGE.md](./STORE_PAGE.md).
   - Click **Save** so the page URL (`https://<user>.itch.io/freedom-fly`) exists before pushing with `butler`.

2. **Install `butler`** from `https://itchio.itch.io/butler` (or via the itch desktop app) and verify:
   ```bash
   butler version
   ```

3. **Choose your HTML5 packaging mode** (read Section 3 carefully before pushing!).

---

## 3. Critical HTML5 Build Note: itch.io Subfolder CDN

itch.io serves uploaded HTML5 games from a **subfolder URL** such as:
`https://html-classic.itch.zone/html/12345678/index.html`

Current build audit (`out/`):
- **File count**: ~201 files (itch.io limit: `1,000` files) — **PASS**
- **Total size**: ~22.6 MB (itch.io limit: `500 MB`) — **PASS**
- **Largest file**: ~2.2 MB (itch.io limit: `200 MB`) — **PASS**

**Important gotcha**: By default, Next.js static export (`out/`) emits root-absolute paths (`/_next/static/...`, `/models/cessna.glb`, `/textures/...`), which return **404** under itch.io's `/html/<id>/` subfolder. You have two clean ways to ship on itch.io:

### Option A — Instant Embed Wrapper (Zero path changes, always stays synced with `freedom-fly.online`)
Create a small folder `itch-embed/` containing a single `index.html` that embeds your Cloudflare Pages deployment cleanly with fullscreen, gamepad, and touch permissions:

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
    <title>Freedom Fly</title>
    <style>
      html, body, iframe { margin: 0; padding: 0; width: 100%; height: 100%; border: 0; overflow: hidden; background: #05060f; }
    </style>
  </head>
  <body>
    <iframe
      src="https://freedom-fly.online"
      title="Freedom Fly"
      allow="fullscreen; gamepad; autoplay; wake-lock"
      allowfullscreen
    ></iframe>
  </body>
</html>
```

> Verify that `public/_headers` does not block framing via `X-Frame-Options: DENY` or restrictive `frame-ancestors` CSP headers. If you want `https://freedom-fly.online` to stay embeddable on itch.io, allow `frame-ancestors https://*.itch.io https://*.itch.zone`.

### Option B — Self-Contained Offline-First HTML5 Bundle (Hosted directly on itch.io CDN)
To push `out/` directly to itch.io's CDN without depending on `freedom-fly.online`:
1. Set `assetPrefix: "./"` in `next.config.ts` (for an `ITCH_BUILD=1` env flag).
2. Prefix all runtime public asset URLs in `lib/constants.ts`, `game/entities/cityGround.ts`, `game/ui/FrontPage.tsx`, and `lib/radioVoice.ts` with `"./"` instead of `"/"` (relative to `index.html`).
3. Ensure `index.html` sits at the root of the pushed folder (`out/index.html`) and test locally from a subfolder URL (e.g., `http://127.0.0.1:8080/sub/index.html`) before pushing.

---

## 4. Dry-Run, Validate, Login & Push with `butler`

Replace `<user>` with your lowercase itch.io username and `<build-dir>` with `./itch-embed` (Option A) or `./out` (Option B):

```bash
# 1. Verify the file list offline (no login needed)
butler push <build-dir> <user>/freedom-fly:html --dry-run

# 2. Validate build structure offline
butler validate <build-dir>

# 3. Log in once (opens browser OAuth flow)
butler login

# 4. Push the HTML5 channel with an explicit semantic version
butler push <build-dir> <user>/freedom-fly:html --userversion 0.1.0 --if-changed

# 5. Confirm channel & version status
butler status <user>/freedom-fly
```

After the **first** push:
1. Open **Edit game** on itch.io.
2. Under **Uploads**, tick **This file will be played in the browser** on the `html` upload.
3. Click **Save**.

For subsequent updates, simply re-run `butler push <build-dir> <user>/freedom-fly:html --userversion <next-version> --if-changed` (use `butler push-preview` beforehand to inspect changed files).

---

## 5. Automated CI Upload (GitHub Actions Template)

Store your itch.io `wharf` API key (from `https://itch.io/user/settings/api-keys` or `%USERPROFILE%\.config\itch\butler_creds`) as a GitHub Actions repository secret named **`BUTLER_API_KEY`**. Never echo or print it in logs.

```yaml
name: Publish to itch.io
on:
  push:
    tags: ["v*"]

jobs:
  itch:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm test && pnpm build
      - name: Install pinned butler (v15.32.0)
        run: |
          set -euo pipefail
          BUTLER_VERSION=15.32.0
          BUTLER_SHA256=5db7b053fc9b578b86ffaf3520a12b952eb95c9225171cc5720dfbc9fe4574b3
          curl -fL -o butler.zip "https://github.com/itchio/butler/releases/download/v${BUTLER_VERSION}/butler-linux-amd64.zip"
          printf '%s  %s\n' "$BUTLER_SHA256" butler.zip | sha256sum -c -
          unzip -jq butler.zip
          chmod +x butler
          ./butler -V
      - name: Push HTML5 channel
        env:
          BUTLER_API_KEY: ${{ secrets.BUTLER_API_KEY }}
        run: |
          VERSION="${GITHUB_REF_NAME#v}"
          ./butler push ./out <user>/freedom-fly:html --userversion "$VERSION" --if-changed
```

---

## 6. Pre-Launch Verification Checklist

Before changing Visibility from **Draft** → **Public**:
- [ ] Open the itch.io page in a **private/incognito window** (logged out) and click **Run game**.
- [ ] Confirm **WebGPU** and **WebGL2** boot with zero 404s or console errors.
- [ ] Test **Take off**, **Start in the air**, and **Fly over Algeria → Algiers**.
- [ ] Test keyboard (`C` Day/Night, `M` Weather, `L` Lights, `U` Gear, `F/G` Flaps, `T` Tower), mouse steering, and Fullscreen toggle.
- [ ] Confirm **Audio** unlocks on click and ATC tower captions + sound play cleanly.
- [ ] Confirm mobile layout & touch controls work on a narrow viewport.
- [ ] Confirm **AI Generation Disclosure** and **Third-Party Credits** are filled out on the page.
- [ ] Flip Visibility to **Public** and publish [RELEASE_NOTES.md](./RELEASE_NOTES.md) as Devlog #1!
