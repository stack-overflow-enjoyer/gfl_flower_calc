# GFL2 Flower Calculator

Open `index.html` in a browser (double-click it). It's one self-contained file that works offline.

1. **Load flowers CSV…** (or drop the file on the page).
2. Pick a flower type for each of the 6 slots.
3. Choose a doll for the Imagoform (left), or Custom to type your own minimums. On the right, search for skills to add (the class buttons narrow the list), then type the minimum level.
   Or use **Import from screenshot…** (also works by pasting or dropping an image) to read skills from a picture of the skill list. You review what it found before anything is added.
4. Press **Calculate**.

## How it scores
- Imago Factor for a class = sum of the levels of that class's skills across the six flowers.
- Skill goals = minimum total level of that skill across the six flowers.
- Best build = smallest total shortfall against all goals; ties are broken by the most total pips.
- Each flower is used at most once.

## Screenshot import
Text recognition (Tesseract.js) is downloaded from a CDN the first time you use it, so that step needs internet. The rest of the app is offline. The image is read in your browser and is not uploaded anywhere. Best results come from a screenshot of the skill list where each row starts with "Lv.".

## Doll list (Imagoform presets)
Choose a doll from the dropdown in the Imagoform panel and its values fill in (read-only); pick a stage to change them. Choose **Custom** at the bottom of the list to type your own numbers instead. **Sync doll list** downloads the latest list from `data/units.json` in the GitHub repo and keeps a copy in the browser for offline use.
The repo must be **public** for that download to work (the app reads the raw file from GitHub).

Each doll also gets a small picture next to the dropdown. The updater saves a 128x128 square thumbnail (cropped from the top, where the face is) to `data/DollAvatar/` and only downloads images that are new or changed. The art belongs to its owners (see dandegate.net's notice); if you would rather not host copies, delete `data/DollAvatar/` and the `imageSourceOf` use in `scripts/sync-units.js`, and the app simply shows no pictures.

`.github/workflows/sync-units.yml` rebuilds `data/units.json` on the 1st and 15th of each month (or on demand from the Actions tab) using `scripts/sync-units.js`. Check the Actions log after the first run: it prints the shape of what it found, and the script may need adjusting if the site's data looks different from what it expects. GitHub can pause scheduled workflows in repos with no activity for 60 days; re-enable it from the Actions tab if that happens.

## Files
- `index.html`: the app (generated; this is the file to use or share)
- `template.html`, `solver.js`: sources. Run `node build.js` to regenerate `index.html`
- `scripts/sync-units.js`, `.github/workflows/sync-units.yml`: the doll-list updater
- `data/units.json`, `data/DollAvatar/`: created by the updater
- `example_flowers.csv`: sample export
