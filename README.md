# GFL2 Flower Calculator

Open `FlowerCalc.html` in a browser (double-click it). It's one self-contained file that works offline.

1. **Load data CSV…** (or drop the file on the page). One export carries your flowers, keys and doll levels (V0–V6). It is only needed for **Calculate**: you can pick dolls, set flower types, choose skills and browse or load templates without it.
2. Pick a flower type for each of the 6 slots.
3. Choose a doll for the Imagoform (left), or Custom to type your own minimums. On the right, click the pips of the **primary skills** you want, and search for **secondary skills** to add (the class buttons narrow the list), then click pips to set each level.
   Or use **Import from screenshot…** (also works by pasting or dropping an image) to read skills from a picture of the skill list. You review what it found before anything is added.
4. Press **Calculate**.

## How it scores
- Imago Factor for a class = sum of the levels of that class's skills across the six flowers.
- Skill goals = minimum total level of that skill across the six flowers.
- **Primary skills** (the four per flower type, guaranteed rolls) and the Imago Factor targets are required: the calculator always tries to meet them first and, if that is impossible, gets as close as it can. A red box warns when a type's primary goals need more pips than its flowers can hold (one gold flower gives 3 of a primary).
- **Secondary skills** can roll on any flower. They form a ranked list (drag to reorder, or use the arrow keys on the handle). Click pips for the minimum level; the number of pips differs per skill.
- **Calculate keys:** on the Single doll and Formation pages, switch between **Flowers** and **Keys**. Load your data CSV and press **Calculate** (flowers and keys together) or **Keys only**. It scores every key you own against the two community sheets below, taking into account whether a key is upgraded and how well its rolled stats match, and (in a formation) never uses a key twice. Keys that only work with certain teammates, such as Vector's key (needs Vector or Loreley), are skipped in a formation unless the team has them; on the Single doll page tick *Apply key restrictions* to skip them too. The rankings are merged into `data/key_calc.json` by `scripts/build-key-calc.js`; nicknames and per-key team conditions can be edited in `data/key_calc_config.json`.
  - **Strict order** (default): rank 1 is maximised first, then rank 2 with what is left, and so on.
  - **Weighted**: each secondary earns its weight × the share of its pips reached (2 of 3 pips counts as 67%), so partial progress counts. By default the weights step down one per rank (×N … ×1). Tick **Manual weighting** to type your own weight for each skill (0.5 to 10, decimals allowed); the list keeps its order and the weights decide the score.
- Ties are broken by the most total pips. Each flower is used at most once.
- Every doll in a formation keeps its own secondary ranking and mode.

## Screenshot import
Text recognition (Tesseract.js) is downloaded from a CDN the first time you use it, so that step needs internet. The rest of the app is offline. The image is read in your browser and is not uploaded anywhere. Best results come from a screenshot of the skill list where each row starts with "Lv.".

## Formation tab
**Single doll** is the original page. **Formation** holds up to six dolls: pick a tile, and the editor below is the same page (doll, flower slot types, Imago targets, skill goals) for that doll. **Calculate formation** solves every doll that has been set up, using each flower **once** across the whole formation. **Calculate this doll only** re-solves the selected doll from the flowers the other dolls are not holding.
- Tile order is priority. **Earlier dolls win ties** (on by default) makes doll 1's goals count first, then doll 2's, and so on; untick it to minimise the total shortfall instead. **Earlier/Later** move the selected doll, **Clear this doll** empties it.
- The result table lists every doll's six flowers and whether its goals are met; click a row to open that doll.
- **Send to formation…** (Single doll tab) copies the current doll, slot types and goals into a formation slot.
- **Formation templates…** saves or loads the whole formation (all dolls, their flower types, Imago targets, skill goals and the priority setting) as one template. It works like the single-doll templates: save to *My templates*, **Download file** / **Copy text** to share with a group, **Open file…** / **Add pasted text** to import. Loading one replaces all six dolls. A doll that isn't in your synced doll list loads as Custom with the saved numbers. In the shared folder (`data/flower_templates/`) a formation template is a file with a `dolls` list instead of `skills`:
  ```json
  { "schemaVersion": 1, "name": "Team A", "priority": true,
    "dolls": [ { "doll": "Agent", "slots": ["Sentinel","Sentinel","Sentinel","Sentinel","Vanguard","Vanguard"],
                 "imago": { "Sentinel": 18, "Vanguard": 6 }, "skills": [ { "name": "Attack Boost", "level": 6 } ] } ] }
  ```
- Your setup (not the results) is remembered in the browser between visits.
- A single doll is solved exactly. With several dolls the app solves them one after another, then swaps flowers between dolls to cut the shortfall. That gives a very good split but is not proven to be the single best one.

## Skill templates
The **Templates…** button (Skill goals panel) opens a dialog:
- **Shared templates** come from `data/flower_templates/` in the repo (the app reads `index.json`, refreshed when the dialog opens, cached for offline use). **Load** replaces your skill goals, and if the template names a doll that is in your doll list it selects that doll too (which sets the flower slots and Imagoform). Then press Calculate. Skill names are matched against your own CSV; any it can't find are listed.
- **My templates** are stored in your browser only. Save the current goals with a name (optionally with the doll), then Load, Export (downloads a `.json` file) or delete them later.
- **Share with friends** without GitHub: use **Download file** or **Copy text**, send it over chat, and they use **Open file…** or **Add pasted text** under *Import*.
- **Adding one to the shared list (maintainer):** either commit a `.json` file to `data/flower_templates/`, or run the **Skill templates** workflow from the Actions tab and paste the text a friend sent into its box. The workflow validates it, saves it as a new file and rebuilds `index.json`. Pull requests that touch the folder are checked automatically. Format:
  ```json
  { "schemaVersion": 1, "name": "My build", "author": "you", "description": "optional", "doll": "Agent",
    "skills": [ { "name": "Attack Boost", "level": 6 } ] }
  ```
  Names are limited in length, markup characters are stripped, and `doll` and `author` are optional. The order of `skills` is the secondary ranking. Optional extras: `"mode": "weighted"`, `"manual": true` (with a weight `"w"` on each secondary skill, 0.5 to 10). Templates without them are strict.

## Screen size
The layout is designed for about 1500px of width. **Size: Auto** (top bar) scales the whole page up on larger windows, up to 200% (about 1.7x on a 1440p screen at 100% display scaling, 2x on 4K). Pick a fixed 100%-200% from the menu to override it; the choice is remembered. Browser zoom (Ctrl +/-) also works and Auto adapts to it.

## Web version and updates
The app can be opened as a web page (GitHub Pages), with nothing to download. It still runs entirely in your browser: your CSV and settings stay on your computer, and each visitor has their own saved data. A small service worker keeps a copy so the page also opens offline, and browsers that support it can install it as an app.
- **One-time setup (maintainer):** repository Settings → Pages → Build and deployment → Source: **GitHub Actions**. After that the *Web version* workflow publishes the app whenever `main` changes (or run it from the Actions tab). The address is `https://<user>.github.io/gfl_flower_calc/`.
- **Update notice:** the page compares its fingerprint with `version.json`. On the web version the banner offers **Update now** (reloads the newest copy; your setup is kept). On a downloaded file it offers **Download new version** (saves the new `FlowerCalc.html`; replace your old file with it) and a link to the web version. Dismissing hides it until the next version.
- Saved data belongs to the address it was used at, so the web version and a downloaded file do not share settings.

## Doll list (Imagoform presets)
Choose a doll from the dropdown in the Imagoform panel and its target numbers (its final stage by default) fill in, and the six stages are listed below them. **Click a stage** to aim for a lower one instead: every stage up to it gets a green check, and the numbers above change to match. After **Calculate**, each stage also lights up (teal) if your result reaches its numbers, even stages beyond your target. Templates remember the chosen stage. Choose **Custom** at the bottom of the list to type your own numbers instead. The list loads by itself when the page opens, and a copy is kept in the browser for offline use. The web version reads the list published with the site (so new dolls appear after the next publish, which the doll-list updater now triggers). A downloaded `FlowerCalc.html` reads it from GitHub instead and has a **Refresh doll list** button to check again; for that the repo must be **public**.

Each doll also gets a small picture next to the dropdown. The updater saves a 128x128 square thumbnail (cropped from the top, where the face is) to `data/DollAvatar/` and only downloads images that are new or changed. The art belongs to its owners (see dandegate.net's notice); if you would rather not host copies, delete `data/DollAvatar/` and the `imageSourceOf` use in `scripts/sync-units.js`, and the app simply shows no pictures.

`.github/workflows/sync-units.yml` rebuilds `data/units.json` on the 1st and 15th of each month (or on demand from the Actions tab) using `scripts/sync-units.js`. Check the Actions log after the first run: it prints the shape of what it found, and the script may need adjusting if the site's data looks different from what it expects. GitHub can pause scheduled workflows in repos with no activity for 60 days; re-enable it from the Actions tab if that happens.

## Credits
- **[Dandegate.net](https://dandegate.net)**: the doll list, the Imagoform stage values and the doll pictures all come from Dandegate.net's publicly available data. Thank you for making it available to everyone.
- **[gfl2logger](https://github.com/blead/gfl2logger)** by blead: the flower data this calculator reads is exported from the game client using a forked version of gfl2logger, configured to read and export flower data. Thank you for the contribution; this project would not be possible without it.

- **[GFL2 EN Gunsmoke Frontline Doll Info](https://docs.google.com/spreadsheets/d/1JJaNW9P0SMlK2HgTBm-h8EAgGAnik1YTxOSjQMtPXp8/edit)** by BPD and its contributors (ryn, kEEzy, Zer0, Zombie, Xuda and Hibiki, who provided the Common Keys): the "recommended for" lists on the Keys tab (best in slot / good alternatives / okay to use) and their notes come from this community sheet. It is read weekly by `scripts/sync-guide.js` into `data/common_keys_guide.json`. This tool only repackages their information into a more digestible format: all credit and kudos go to them, and please send any corrections to the sheet's maintainers, not to this project.
- **[Common Key Optimizations](https://docs.google.com/spreadsheets/d/1zmv9JmMXzHT7eBvUUbeQkpx4lcJlTI9hFI9dzCl3eGo/edit)** by Hibiki61: the S to AVOID key rankings and the recommended base and crafted stats on the Keys tab come from this community sheet. It is read weekly by `scripts/sync-optimisation.js` into `data/key_optimisation.json`. This tool only repackages their information into a more digestible format: all credit and kudos go to them, and please send any corrections to the sheet's maintainer, not to this project.

Girls' Frontline 2 and its art belong to their respective owners. This is an unofficial fan tool.

## Skill list
`data/skills.json` lists every skill by flower type (primary and secondary), so the page works before a CSV is loaded. `build.js` embeds it. If the game adds skills, run `node scripts/skills-from-csv.js your_flowers.csv` then `node build.js`. Skills found in a loaded CSV are also added on the fly.

## Files
- `FlowerCalc.html`, `version.json`: the app and its version fingerprint (both generated; the app is the file to use or share)
- `template.html`, `solver.js`: sources. Run `node build.js` to regenerate `FlowerCalc.html`
- `scripts/templates.js`, `.github/workflows/templates.yml`: validates templates and rebuilds `data/flower_templates/index.json`
- `scripts/sync-units.js`, `.github/workflows/sync-units.yml`: the doll-list updater
- `data/units.json`, `data/DollAvatar/`: created by the updater
- `web/`, `.github/workflows/pages.yml`: the web version (service worker, manifest, icon, publish workflow)
- `data/skills.json`, `scripts/skills-from-csv.js`: the built-in skill list and the script that regenerates it
- `example_flowers.csv`: sample export
