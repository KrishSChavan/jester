# Vendored: iCTRL, by way of Stardive

This folder is the iPhone helper that lets Jester work any app on the phone by touch. It is
[iCTRL](https://github.com/OpenMinis/iCTRL) (OpenMinis, Apache-2.0), copied from the copy kept in
[Stardive](https://github.com/DanielOu1208/stardive) (Daniel Ou, Apache-2.0), with Stardive's changes in it.

| | Where | Commit | Licence |
|---|---|---|---|
| iCTRL upstream | https://github.com/OpenMinis/iCTRL | `bd053710b614963fe9dfd50862b596ec791bc7f6` (2026-11-12) | Apache-2.0 |
| Taken from | Stardive's `vendor/iCTRL/` | Stardive `9b6167355567ea8e61b223c3ab4e98c788dea256` (2026-12-18) | Apache-2.0 |

iCTRL is the work of the OpenMinis authors. Its licence is in `LICENSE` and its own third-party notes are in
`NOTICE.md`; both are kept unchanged, as is every licence header. Stardive's changes are Daniel Ou's; its NOTICE is
reproduced below.

## What's here and what isn't

Every file Stardive tracks under `vendor/iCTRL/` at `9b61673`, except `tools/__pycache__/` (two compiled Python files,
build products that Stardive's own `.gitignore` meant to keep out). Nothing else was left out or added, apart from this
file. Build products stay out of git through `.gitignore`: `build/`, `Frameworks/` (idevice's `IDevice.xcframework`,
~215 MB, fetched by `Scripts/fetch-idevice.sh`), `iCTRL.xcodeproj/` (made by XcodeGen from `project.yml`), `*.ipa`,
`Config/Local.xcconfig` (the signing team and prefix), and `.tools/` (XcodeGen itself).

To check the copy:

```bash
git clone https://github.com/DanielOu1208/stardive /tmp/stardive && git -C /tmp/stardive checkout 9b61673
diff -ru -x __pycache__ /tmp/stardive/vendor/iCTRL desktop/native/jester-helper
# differs only in .gitignore (below) and this file
```

## Stardive's changes (in this copy)

As Stardive's `vendor/VENDORED.md` describes them. Each changed file says so in its first line ("Modified by the Stardive
project (2026)…", or "Modified by Stardive (2026)…"/"Added by Stardive (2026)…" for the scripts), and the new code is
marked "Stardive addition".

- **`tap_points {points: [[x, y], …], gap?}`**: taps one or more points in order as a single synthesized touch record
  and nothing else: no screen read around each touch, so five taps take about 0.4 s instead of about 2.9 s. It gives up
  `tap`'s `hit` description, its refusal to tap beside a system alert's buttons, and its settle report; `tap` is
  unchanged. Files: `iCTRLUITests/ActionHandler.swift`, `iCTRLUITests/FastActionHandler.swift` (`noteTap(at:)`, so
  `type` can tap the field again), `iCTRLUITests/iCTRLUITests.swift` (runs on the main thread),
  `iCTRLKit/JSONRPCServer.swift` (counted as changing the screen), `iCTRLKit/RPCMethod.swift` (published schema).
- **`type` with `check_existing: false`**: skips the focused-field query that only feeds `append_warning` (it can stall
  some composers until iOS ends the runner). The keyboard checks, on-screen keyboard fallback, `clear` and `submit` are
  unchanged. Files: `iCTRLKit/RPCMethod.swift`, `iCTRLUITests/ActionCommand.swift` (defaults to true),
  `iCTRLUITests/ActionHandler.swift`.
- **Signed builds retried once** when Xcode reports the provisioning profile it picked as missing
  (`Scripts/xcodebuild-signed.sh`, used by the `Makefile`; `Scripts/test-xcodebuild-retry.sh` checks it). Other signing
  errors fail on the first attempt.

## Jester's changes

Each says so in its first line ("Modified for Jester (2026): …").

- `.gitignore`: ignores `.tools/` (XcodeGen), and keeps `iCTRLApp/Models/` in git: `desktop/.gitignore` ignores
  `models/` (his speech models), and on a Mac's case-insensitive disk that matched this source folder too.

Nothing in the helper's code is changed.

## Building it for the user

```bash
cd desktop && npm run helper                # build both apps, install both on the iPhone
cd desktop && npm run helper -- --build-only
```

`scripts/helper.mjs` fetches XcodeGen 2.49.1 into `.tools/` (SHA-256 checked; nothing is installed system-wide), writes
`Config/Local.xcconfig` the way iCTRL expects (its `Scripts/setup-signing.sh`, given the team and prefix), runs iCTRL's
own `make ipa` (which signs the runner from the inside out, the `.xctest` first), puts `iCTRLKit/BuildStamp.swift` back
(the build rewrites it), and installs both apps with `xcrun devicectl device install app`.

- Team `UXXL68D688` (WEREWARDS LLC, paid), bundle prefix `com.krishchavan.jester`.
- The helper (iCTRL's runner, `iCTRLUITests-Runner`): `com.krishchavan.jester.ictrl.uitests.xctrunner`, URL scheme
  `ictrl` (`ictrl://start?callback=…`, `ictrl://stop?callback=…`), JSON-RPC on `127.0.0.1:8200`.
- Its companion app (`iCTRL`, which mounts the Developer Disk Image on the phone): `com.krishchavan.jester.ictrl`, URL
  scheme `ictrl-app`.

Jester on the Mac mounts the Developer Disk Image whenever it can reach the phone (`src/main/phone-helper-mac.js`).

## Stardive's NOTICE

```
Stardive
Copyright 2026 Daniel Ou

Licensed under the Apache License, Version 2.0 (see LICENSE).

This product includes iCTRL (https://github.com/OpenMinis/iCTRL), copyright its authors,
licensed under the Apache License, Version 2.0. A modified copy is in vendor/iCTRL. The
commit it was taken from and every change made to it are described in vendor/VENDORED.md,
and each changed file says so in its first line. iCTRL's licence is in vendor/iCTRL/LICENSE
and its own third-party acknowledgements are in vendor/iCTRL/NOTICE.md.
```
