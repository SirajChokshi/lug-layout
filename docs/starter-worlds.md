# Starter worlds

When the first world the editor opens is empty, as a fresh profile's first world is, the editor shows a welcome card with a few starter worlds and a "Start with an empty table" button. A world the builder makes or opens later, empty or not, leaves the card closed. A world whose only models couldn't be loaded isn't empty, so the card stays closed. **File > Starter worlds…** shows the card at any time. Over a world that isn't empty, "Start with an empty table" makes a new world as **File > New world…** does, so the world that was open stays in the list, and the card has a Close button too. Picking a starter opens it as a new world of the user's own; the world that was open stays in the list, unless it's a fresh profile's untouched first world (the only world, open and writable in this tab, and saving exactly what a fresh "World 1" saves, its camera aside), which the starter takes the place of, as opening a `.brr.zip` does. If another tab has that world open, or removing it fails, it stays in the list, the starter still opens, and a notice says why the first world is still listed.

## Starters are data

A starter is an ordinary saved world: an unpacked `.brr.zip` in the world format (`packages/schema/src/world`), without its `CREDITS.txt`, in its own directory under `apps/web/starters/`:

```
apps/web/starters/
  starters.json            the shelf: which starters the card offers, in order, with a one-line summary each
  pictures/<name>.webp     the picture on that starter's welcome tile, drawn from the starter
  pictures/pictures.json   the SHA-256 of the starter files each picture was drawn from
  <name>/manifest.json     world format v1 or v2; v1 files are migrated to v2 as they're read
  <name>/shards/*.json
  <name>/notes/*.json      only in a v2 world with notes
  <name>/imports/<sha256>/<file>   only if the world places an imported model
```

`CREDITS.txt` is left out because it's generated: Export writes the credits of the bundle it runs against, about 175 KB stamped with that bundle's versions, and writes them again for every export. A world archive must carry it; a world's files don't. `readWorldArchive` is `readWorldFiles` plus that one required file, so nothing in the format changes.

The card's title and counts come from each starter's `manifest.json`; only the summary lives in `starters.json`. The app bundles every file in the directory as an asset, and opening a starter hands its files to the same reader and the same import path as the File menu's **Import a world (.brr.zip)…**, so a starter is checked and loaded exactly like a file a user imports. No code knows what any starter contains: there are no set numbers, categories, titles or per-starter branches, and a starter may place anything a world can, imported models included.

The card downloads `starters.json` and a starter's files through `STARTER_FILE_FETCH`, the same retrying, stall-watched fetch as the engine modules (`docs/part-bundle.md`, *Stalled reads*). A download that gets no answer fails after 55 s like any other: the card stops saying "Opening…", shows the error, and picking the starter again downloads it again. A starter list that couldn't be read is read again the next time **File > Starter worlds…** asks for the card.

## Editing or adding a starter

1. Start from an empty world named as the card should show it, or reopen a starter: pick it on the welcome card (**File > Starter worlds…** shows the card).
2. Build it with the editor like any layout. Placement rules apply as usual. Set any train on the rails by holding it over laid track, so it's saved as a consist in the manifest and Play can run it as soon as the starter opens; a train placed off the track is only a model.
3. Turn the view to the angle the starter should open at, then **File > Export the world (.brr.zip)**. A starter opens framed at that angle the way Fit all frames it, on any screen.
4. Unzip the export into `apps/web/starters/<name>/` without `CREDITS.txt` (`unzip -o <file>.brr.zip -x CREDITS.txt -d apps/web/starters/<name>`), replacing the old files, run `pnpm format` so each record sits on its own line for review (any JSON layout reads the same), and add or update its entry in `starters.json`.
5. If the starter places imported files, run `pnpm --filter @brr/asset-pipeline starter-inputs fetch` and commit the updated `tools/asset-pipeline/starter-inputs.json` (see below).
6. Build the app, then run `pnpm --filter @brr/e2e starter-pictures`. It opens every starter in the built editor, saves the showcase view's picture at the angle the starter opens at, crops it to the layout and writes `pictures/`. `tools/e2e/src/starter-picture-source.test.ts` fails while a picture was drawn from older starter files.

Keep starters small: everything a starter places is fetched the first time it opens.

## Imported files in a starter

A starter places imported files exactly as a user's world does: a part picked from the library's Parts library is a one-line `.ldr`, and a set picked under "More sets" is its pinned OMR `.mpd`, each under `imports/<sha256>/`. In the app they read their LDraw files the way any import does. Tests and CI open every starter offline, so every LDraw file those imports reach beyond the part bundle's closure is pinned by SHA-256 in `tools/asset-pipeline/starter-inputs.json`, from the same library commit as the bundle:

- `starter-inputs fetch` (network) walks every starter's imports through their submodels and subfiles, downloads what the bundle closure doesn't hold into the git-ignored `.cache/ldraw-starters`, and rewrites the pin.
- `starter-inputs restore` downloads exactly the pinned files. `restore-ldraw` runs it after the rest of the pinned LDraw inputs, and turbo runs it (`starter-inputs:restore`, never cached) before `@brr/client`'s tests, which open the shipped starters through those files. The bundle doesn't read them, so neither the pin nor the starter-inputs code is a bundle input.
- `starter-inputs verify` (offline) fails when a starter places a file no pin holds, the pin holds a file no starter places, a restored file differs from its pin, or the pin names another library commit than the bundle. `verify-ldraw` runs it after its own checks, and CI and `pnpm check` run it.
- `starter-inputs outside-parts` (offline, after `build`) records, per starter import, the library parts it places that the built bundle doesn't list, in `tools/asset-pipeline/starter-outside-parts.json`. `starter-worlds.test.ts` declares exactly those parts for each starter it opens, as every client test declares the outside parts it imports. A part a starter adds, drops or that the bundle starts listing fails that test until the record is rewritten.
- `starter-inputs record-packs` (offline, after `build`) writes `tools/asset-pipeline/record-packs.json`, the parts each starter's imports place, which `library-bake` and `library-connectors` pack into one file per starter (*Index and pin* in `docs/part-bundle.md`). It may go stale: a part it misses loads from its own files. Rewriting it means running both of those again and committing their pins.

The pin isn't a part bundle input, so changing a starter never rebuilds or republishes the bundle. Like the bundle's own inputs, the LDraw files are never committed.

## Checks

`tools/e2e/tests/starter-worlds.spec.ts` opens every starter on the shelf in the built app against the part bundle, through the welcome card, and checks that each one loads with the placements, track and trains on the rails its manifest lists, opens framed as Fit all frames it at 1024 × 768, and that Run is offered or refused with a reason. A starter that places a part the bundle no longer ships fails there, because fewer placements load than its manifest lists; a user opening it gets the rest of the world and a warning naming what couldn't be loaded. The client test `starter-worlds.test.ts` covers the mechanism on a synthetic world: a model built from official parts that isn't a palette item, drawn track with a train standing on it, and a starter that names a missing part. It also opens every shipped starter offline, with its imported files compiled from the pinned LDraw files, and checks that each part is drawn in the orientation its source file gives it: OMR sets from their pinned files and imports from the files the starter carries.
