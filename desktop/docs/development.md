# Development

## Setup

You need macOS, Node.js 22 or newer, and Plural's engine. This app is the `desktop/` folder of the Plural repository, and the repository's own engine is the better one for development, since it has the newest protocol:

```sh
git clone https://github.com/Plural-Organization/Plural
cd Plural
uv sync                          # creates .venv/bin/plural
npm ci
npm run dev --workspace desktop
```

The app finds the repository's `.venv/bin/plural` on its own. To use another checkout, set `PLURAL_REPO=/path/to/Plural`. To use some other command, set `PLURAL_HOST_CMD`. See [How the app finds the engine](../README.md#how-the-app-finds-the-engine).

The engine keeps its settings, keys and saved sessions in `~/.plural`, shared with the `plural` command line. Set up an AI there or in the app's first-run setup before hosting a session.

## Dev loop

```sh
npm run dev
```

`scripts/dev.mjs` starts Vite on port 5733 with hot reload, bundles the main process and the preload once, and opens Electron on the Vite URL (`PLURAL_GUI_DEV_URL`). Page changes reload in place. Changes under `electron/` need a restart of `npm run dev`.

Environment variables that help while developing:

| Variable | Effect |
| --- | --- |
| `PLURAL_REPO` | A Plural checkout whose engine to use, instead of the repository this app is in |
| `PLURAL_HOST_CMD` | The engine command, overriding everything else |
| `PLURAL_DATA_DIR` | Where the engine keeps its data, instead of `~/.plural`. Useful for a clean profile |
| `PLURAL_GUI_SIZE` | Window size, for example `1440x900` |
| `PLURAL_GUI_CAPTURE` | Saves a PNG of the window a few seconds after load (`PLURAL_GUI_CAPTURE_MS` sets the delay) |
| `PLURAL_QUICK_SHORTCUT` | Another accelerator for the quick prompt, or `off` |
| `PLURAL_SPEECH=off` | Turns off the macOS speech helper, to test the Whisper path |

## Checking the UI with screenshots

The quickest way to check a UI change (and the way the images in `docs/images` were made) is to drive a built app over the Chrome DevTools protocol.

1. Build and launch an instance with its own profile and a debugging port. Use a separate `--user-data-dir` so it does not touch your everyday window, and a port nothing else uses:

   ```sh
   npm run build
   PLURAL_GUI_SIZE=1440x900 npx electron . \
     --user-data-dir=/tmp/plural-ui-check \
     --remote-debugging-port=9370 &
   ```

2. Find the page target at `http://127.0.0.1:9370/json` and open its `webSocketDebuggerUrl`. A small Node script (Node 22 has `WebSocket` built in) can then:
   - run JavaScript in the page with `Runtime.evaluate`, for example `window.plural.start(folder, null, "local")` to start a session, or clicking a button by its `aria-label`;
   - type with `Input.insertText` and `Input.dispatchKeyEvent`, and draw on the board with `Input.dispatchMouseEvent`;
   - fix the viewport with `Emulation.setDeviceMetricsOverride` (1440 by 900 at scale 2);
   - save the screen with `Page.captureScreenshot`.
3. Switch the language with `localStorage.setItem("plural.desktop.lang", "en")` and a reload, and the theme in Settings, Appearance.
4. Before each screenshot meant for others, replace private text in the DOM: email addresses (the account footer shows yours), your user name, and file paths under your home folder. Never commit an image with an email, token, invite code or a path from your home folder.
5. Shrink the PNG with `sips -Z 1440 shot.png` and look at it before using it.
6. Quit the instance when done.

For docs images, start the instance with `PLURAL_DATA_DIR` pointing at a fresh folder holding only a copy of `tui.json`, so the sidebar shows none of your real sessions.

## Typecheck and build

```sh
npm run typecheck   # tsc --noEmit over electron/ (the page: npm run typecheck --workspace app, from the root)
npm run build       # vite build + scripts/build-electron.mjs
npm start           # build, then run the built app
```

The production page gets a stricter Content Security Policy than development (`script-src 'self'` and `base-uri 'none'` are added by a small plugin in `app/vite.config.ts`), so check a change in the built app as well as in `npm run dev`, especially anything that loads scripts or frames.

## Packaging and signing

```sh
scripts/build-host.sh desktop/host   # from the repository root: the frozen engine the app carries
npm run dist:mac
```

The build stops when `host/plural` is missing (`scripts/before-pack.cjs`), since an app without its engine cannot start a session. The host has to be built for the architecture of the app it goes into; a release builds each app on a runner of its own architecture.

electron-builder writes `Plural-Code-arm64.dmg` and `Plural-Code-x64.dmg`, with `.zip` siblings, to `release/`. One Mac builds both: Electron is downloaded for each architecture, and the speech helper is compiled for both and joined into one universal binary with `lipo`. The settings live under `build` in `package.json`:

- App id `host.plrl.desktop`, product name Plural, icon and DMG background from `build/`.
- `mac.artifactName` is `Plural-Code-${arch}.${ext}`. Download links elsewhere point at `releases/latest/download/Plural-Code-<arch>.dmg`, so keep these names.
- `mac.identity: "-"`: the app is signed ad hoc. It is not signed with a Developer ID and not notarized yet, and `hardenedRuntime` is off. People who download it have to approve it the first time (right-click, Open, or System Settings, Privacy and Security).
- `electronFuses` turns off what would let another program run code as the app: `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS` and `--inspect`. The app loads only from `app.asar`, and checks it against the hash in `Info.plist`, which works with the ad hoc signature. `npx @electron/fuses read --app release/mac-arm64/Plural.app` shows them.
- The speech helper `dist-electron/plural-speech` ships as an extra resource, outside the asar archive, because macOS asks for speech permission in its name.
- `NSMicrophoneUsageDescription` and `NSSpeechRecognitionUsageDescription` are the sentences macOS shows when it asks.

Without `swiftc`, the build skips the speech helper with a warning; voice then needs a Whisper key.

### Linux

```sh
scripts/build-host.sh desktop/host   # on Linux, of the architecture the app is for
npm run dist:linux
```

This writes a `.deb` and an AppImage to `release/`, with the host under `resources/plural`. electron-builder names the architecture as each format does: `Plural-Code-amd64.deb` and `Plural-Code-x86_64.AppImage` for x64, `Plural-Code-arm64.deb` for arm64.

- `deb.depends` is electron-builder's own list with `libgbm1` and `libasound2` added: Electron does not start without them, and a server or a small desktop install has neither.
- A release builds no AppImage for arm64. The runtime electron-builder 26 puts in one is linked against `libz.so`, which only `zlib1g-dev` installs, so it fails to start on an ordinary system; the x64 runtime asks for `libz.so.1` and is fine. `readelf -d Plural-Code-arm64.AppImage` shows it.
- The `.deb`'s install script makes the sandbox work where an AppImage cannot (Ubuntu 24.04 and newer): it sets the setuid bit on `chrome-sandbox` where user namespaces are off, and installs an AppArmor profile where they are restricted.
- The window's own buttons sit at the top right (`titleBarOverlay`), so anything the page puts in that corner has to stay clear of `env(titlebar-area-*)`, as `WindowBar` does.

### Windows

```sh
sh scripts/build-host.sh desktop/host   # in Git Bash, on Windows: PyInstaller does not cross-compile
npm run dist:win
```

This writes `Plural-Code-x64.exe`, an NSIS installer for one user, to `release/`, with the host under `resources\plural\plural.exe`.

- `-c.extraMetadata.name=plural-code` is passed on the command line: the installer names its folder after the package, and `@plural/desktop` would give `Programs\@pluraldesktop`.
- The host is not stripped on Windows (`scripts/build-host.sh`): stripping breaks the Python DLL.
- The installer is not signed. Signing needs a certificate, and without one SmartScreen warns.
- The app reaches its daemon through a door file in place of a socket (ADR 0041).
- What a test cannot stand in for on Windows (a shell script as a program, a Unix socket as the daemon, file modes) is skipped there with the reason; `tests/system_env.py` has the marker.

Notarizing needs a Developer ID certificate, `hardenedRuntime: true` with entitlements for the microphone, and the helper signed with the same identity.

## Releasing

The app is released with the rest of Plural by `.github/workflows/release.yml`; see the release process in the repository. The tag is `v<version>`, and the version of `desktop/package.json` has to equal it: the app carries the frozen host of the same release, and the daemon that is running is compared with the app's version.

For every tag the workflow freezes the host on a runner of each architecture (`hosts`), then builds the app on a runner of the same architecture with that host inside (`desktop`), runs the host from inside the finished app, and attaches `Plural-Code-arm64.dmg`, `Plural-Code-x64.dmg` and their `.zip` siblings to the GitHub release. The apps are signed ad hoc and not notarized (see above). The `linux` job does the same for Linux with the host the `hosts` job froze: it installs the `.deb` on the runner and starts the app under a virtual display before the packages are attached.

`.github/workflows/ci.yml` runs `npm ci`, `tsc` and `npm run build` for the app on every pull request and push to `main`. It does not package it: that needs the frozen host.

## Adding a language

1. Copy `app/src/i18n/ru.ts` to a new file, for example `app/src/i18n/de.ts`, export `de`, and translate the values. Keys are the English strings exactly as the code writes them; keep `{name}` placeholders as they are.

   ```ts
   export const de: Record<string, string> = {
     Settings: "Einstellungen",
     "{count} queued": "{count} in der Warteschlange",
   };
   ```

2. In `app/src/i18n/index.ts`, add the code to `Lang`, an entry to `LANGUAGES` (English name and native name), the dictionary to `DICTS`, and the code to the checks in `initial()` so the system language is picked up.
3. If voice should work in it, add a locale to `LOCALES` in `electron/voice.ts`.
4. Run the app in the new language and look for English left on screen.

Strings in code go through `t()`:

```ts
import { t } from "~/i18n";

t("Session details");
t("{count} queued", { count: String(state.queue.length) });
```

A string without a translation shows in English, so a partly translated language still works. Some labels are passed through `t()` at the place they are shown rather than where they are written (`Row title`, `StatusRow`), so look for both.

## Conventions

- **Copy**: plain and specific, sentence case, no em dashes. Say what happens ("Deleting ends the session for everyone in it"), not what a feature is called.
- **Comments**: a file starts with a comment that says what it is for; comments explain why, not what.
- **Code adapted from T3 Code** carries a header comment that says so, and the license is in `app/THIRD_PARTY_NOTICES.md`.
- **The page has no Node access.** Anything that touches the computer goes through a new method in `electron/preload.ts`, a handler in `electron/main.ts` that checks its arguments, and the type in `app/src/platform.ts`.
- **Engine commands** run through `run()` in `electron/services.ts` with an argument list, never a shell string.
- **The client and the engine are workspaces** (`client/` and `engine/` at the repository root, imported as `@plural/client` and `@plural/engine/<module>`). Change them there; the web app uses them too.
- **Storage**: `localStorage` under `plural.desktop.*` keys, always inside `try`, since storage can fail and the app must still work.
- **Commits**: conventional prefixes (`feat(gui):`, `fix(gui):`, `chore:`), one change per commit.
