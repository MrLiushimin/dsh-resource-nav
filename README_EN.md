# dsh-resource-nav · resource board for DeepSeek Harness

[![npm](https://img.shields.io/npm/v/dsh-resource-nav)](https://www.npmjs.com/package/dsh-resource-nav)
[![downloads](https://img.shields.io/npm/dm/dsh-resource-nav)](https://www.npmjs.com/package/dsh-resource-nav)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

🌏 [中文](./README.md) · **English**

One sidebar entry in DSH that holds **URLs, files, folders, apps, text snippets and commands**
in a single infinitely nestable group tree: tag them, search them, drag them around, and open
any of them with one click. Each item can also name **its own opener** instead of being stuck
with the system default.

It is a *fixed navigation board* in the spirit of Beekmark or browser bookmarks — not a
keyboard-first launcher like Raycast. You look at it, you see everything, you click.

![Board view: a group tree on the left, resource cards on the right](dist/preview-board.png)

---

## What it is / what it is not

| It is | It is not |
| --- | --- |
| A permanent DSH sidebar entry — open a project folder, a reference URL or a start script without leaving the conversation | A global keyboard launcher (use Raycast / PowerToys Run for that) |
| Mixed storage: URL / file / folder / app / text / command in one tree | A URL-only bookmark plugin, or a file-only bookmark plugin |
| Unlimited nesting + tags + drag reordering + pinning | A file manager (deleting and renaming files is still Explorer's job) |
| Per-item "open with another program" | A content index / full-text search (it searches titles, paths, notes, tags) |
| A single JSON file you can export, import, or keep in git | A cloud sync service |

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.

---

## Install

### Step 1 — add it to DSH

The package is on npm as `dsh-resource-nav`. Pick one:

```powershell
# A. from npm (recommended: prebuilt, no build approval, upgrades are just a version bump)
dsh plugin --profile desktop add dsh-resource-nav
# or into the web profile (for `dsh web`)
dsh plugin --profile web add dsh-resource-nav

# B. from the repository source (use this if you want to modify it)
git clone https://github.com/MrLiushimin/dsh-resource-nav.git
cd dsh-resource-nav
dsh plugin --profile desktop add .
```

A "资源导航" (Resource navigation) entry appears in the left sidebar. **New Host routes need a
restart** — quit DSH completely (closing the window is not enough, the old process still holds the
port) and open it again.

**Supported DSH versions**: `>=0.2.1-rc.5 <0.4.0`. 0.2.1 / 0.2.2 are the long-lived ones;
0.3.0-alpha.1 and 0.3.0-rc.2 were installed and exercised for real — panel, Host routes and the
client bundle all worked (`docs/CHANGELOG.md` has the measurements).

### Step 2 (optional) — add the community markets as index sources

DSH's Discover page accepts format-1 index sources; add either market to browse and install plugins
from inside DSH:

- Open Plugin Market — `https://dshopen.org/index.json`
- Awesome DSH Plugin catalog — `https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json`

Path: **Plugins → Experimental plugins → turn on "Custom plugin markets" → Discover → Add index
source → paste the URL**.

### Link-install while developing

```powershell
# This folder *is* the package; link-install, edits apply live
dsh plugin --profile desktop add link:D:\work\dsh-resource-nav

# pnpm also writes it into the profile's dsh.profile.bundles and DSH hot-mounts the new slot —
# measured: no process restart for that. Host route changes still need one.
```

Both hosts are supported and independent of each other:

- **Standalone DSH plugin** — backend prefix `/resource-nav`, data in
  `%DSH_HOME%\resource-nav\state.json`.
- **Inside a workbench hub** — the hub copies/links the plugin into
  `~/.dsh/workbench-hub/plugins/`, routes go through
  `/workbench-hub/plugin/<id>/resource-nav`, and data is isolated into
  `~/.dsh/workbench-hub/data/<id>/plugin-home/resource-nav/state.json`.
  The hub copy and the outer copy are **two separate datasets**, which is the whole point
  of the hub.

To add it to a hub: *Add workbench → enter the directory*, or
`POST /workbench-hub/hub/add-plugin {"entryPath":"D:\\work\\dsh-resource-nav"}`.

---

## What you get

### Six kinds of resource

| Type | Target | Click does |
| --- | --- | --- |
| 🌐 URL | `https://…` | Opens in the default / your chosen browser |
| 📄 File | full path | Opens with the system default, or the app you picked |
| 📁 Folder | full path | Opens in Explorer / Finder / **a terminal you choose** |
| 🚀 App | exe / `.lnk` / bundle | Launches it, optionally with arguments |
| ✎ Text | any text, may contain images and newlines | Copies it to the clipboard |
| ⌘ Command | one or more lines of commands | Runs in a terminal; the window stays open |

Any item can override its opener. Pick from the apps actually installed on the machine, or
type a command yourself; the ones you pick get ranked to the front next time.

### Opening: beyond the default program — specific app, or a terminal at that directory

Right-click any item → "Open with another program", or "Pick from installed apps" while editing.
Three cases are covered:

- **Open a project / directory in VS Code.** Picking `Code.exe` records "open this item with VS
  Code" and **does not rewrite the item's type into "app"** (earlier versions did — your folder
  quietly turned into an app shortcut). Directories are handed to VS Code as `--folder-uri`,
  not as a working-directory argument, which VS Code ignores for folders.
- **Open a directory in a terminal.** The picker offers Command Prompt, PowerShell, Git Bash, and
  Windows Terminal (if installed); on macOS the system Terminal, iTerm2, Warp…; on Linux your
  `$TERMINAL` plus GNOME Terminal / Konsole / kitty and friends. The directory is passed as the
  child process's **`cwd`**, not by concatenating `cd D:\…` — so spaces, CJK characters, and
  quotes in the path all work, and your shell `AutoRun` settings can't interfere.
- **Choose which shell a Command item runs in.** The default follows the system: `ComSpec`
  (`cmd.exe`) on Windows, `$SHELL` (`zsh` / `bash`) on macOS and Linux, falling back to
  `cmd.exe` / `/bin/sh` only if neither is set. You can point it at PowerShell, Git Bash, iTerm2,
  and so on. Whatever you type reaches that shell as-is — `&&`, pipes, and `>` redirection
  behave as that shell defines them.

**Multi-line commands.** A Command item is a **multi-line text box**, and the text is written to
a temporary script (`.cmd` / `.ps1` / `.sh`) before being handed to the shell — so multiple lines
work by construction and quotes never need escaping through any layer. Cross-line `&&`, several
statements, `for` loops, and that shell's own comment syntax all work.

**The window stays open** afterwards instead of flashing away — the classic trap for command
items (`ipconfig` under `cmd /c` finishes in a second, the window closes with it, and it looks
exactly like "nothing happened"):

| Platform | How the window is created | What keeps it open |
| --- | --- | --- |
| Windows | `cmd /c start "" /D "<dir>" <shell> …` | `cmd /k`, PowerShell `-NoExit` |
| Windows (terminal chosen, e.g. wt) | the terminal opens itself, then starts the shell | same |
| macOS | `open -a <terminal> <temp .command>` | the script `exec`s an interactive shell at the end |
| Linux | terminal `-e` / `-x` / `--` starts the shell | same |

> To make it **close when done**: on Windows put `exit` on the last line; on macOS / Linux don't
> write `exit` (that only ends the script, the keep-alive tail still leaves you in the window) —
> just close the window. The e2e tests need the exit code, so they set `RNV_NO_KEEPALIVE=1`,
> which is what skips that tail.

**"This once" and "make it the default" are different things:**

- Picking a program from the right-click menu means **this once only**. No confirmation dialog, the
  item's default opener is untouched, and a plain left-click still uses the old one. The program you
  picked is remembered and sorted to the front of the candidate list next time.
- Only the **edit / add dialog** asks "Make this the default program?" — that's the place where the
  choice actually gets saved.
- Picked wrong? Right-click → **"↺ Back to the system default program"** (top level of the menu, no
  submenu to expand).

> **A real bug fixed in this version (console window never appeared)**: `detached: true` on Windows
> means `DETACHED_PROCESS` — the child neither inherits the parent's console nor is given a new one.
> So cmd / PowerShell / Git Bash get a **hidden** console: the process is alive, the directory is
> right, the command runs, and nothing at all shows up on screen. Measured on the same PowerShell:
> with `detached`, `GetConsoleWindow()` returns a handle but `IsWindowVisible = false`.
>
> The fix is **two layers, and neither works alone**:
>
> 1. Window-needing plans go through `cmd /c start "" /D "<dir>" <prog> <args>`. Both the empty
>    title `""` and the explicit `/D` are required: without the empty title the first quoted
>    argument gets swallowed as the window title; without `/D`, `start` uses cmd.exe's own
>    directory instead of the one you asked for.
> 2. That wrapping `cmd.exe` must **not** be `detached` (see `consoleLaunch` forwarding
>    `needsConsole`). Otherwise it is a `DETACHED_PROCESS` too, and `start` can only create its
>    window inside a hidden console — layer 1 alone still shows nothing. Conversely, when it is not
>    detached, Windows allocates `cmd.exe` a fresh **visible** console and `start` spawns the target
>    window from it.
>
> The verification method has its own traps: count **visible `ConsoleWindowClass` windows**.
> `MainWindowHandle` cannot see console windows (they belong to conhost, not the console process);
> Windows Terminal turns newly started terminals into **new tabs**, so the top-level window count
> stays flat; and A/B testing `detached` by hand from a parent that *has* a console will always
> "show a window" for both — it must be verified inside a host that has **no console**, like DSH.

How "which programs here can act as a shell" is decided: candidates come in two classes with
different rules.

1. **shells** (they consume a command string): `cmd.exe`, `powershell.exe`, `pwsh`, `bash`,
   `zsh`, `fish`, `sh` and so on. They take `-c` / `-Command` / `/c` directly.
2. **terminals** (they can open a window and start one of those shells): Windows Terminal,
   ConEmu, mintty / Git Bash, GNOME Terminal, Konsole, iTerm2, Warp… They don't consume a
   command string themselves, but they accept "an executable plus arguments" (`-e` / `-x` /
   `--` / `/cmd` — every one different). A Command item therefore runs as three layers —
   **terminal → shell → temporary script** — with the shell being the system default.

Programs that fit neither (MobaXterm is the typical case: its flags only mean its own things
like `-newtab`, and it isn't in the terminal-command table) do not appear in the Command picker,
but they do appear under "open with another program", which is where they belong.

> "Picking a terminal changes the syntax" is a misunderstanding: picking a terminal decides
> **which window it runs in**; the syntax comes from the shell (picking a shell is what changes
> syntax). When you pick a terminal, the shell is the system default one.

> **Known limits**: Linux has no installed-app scan, so terminal candidates come from
> `$TERMINAL` plus a list of common terminals; an unusual desktop may yield none, in which case
> commands fall back to running the shell directly with no terminal. On macOS, terminals are
> detected by the existence of `.app` bundles under `/System/Applications/Utilities` and
> `/Applications`, so a copy installed somewhere custom (say a prefixed Homebrew kitty) is not
> found — use "open with another program" and fill it in yourself.

### Candidates are scanned, never a disk search

"Installed programs" means exactly these places, **no disk scan**: the registry's App Paths,
the usual install directories, the `WindowsApps` execution aliases, and `/Applications` on macOS.
One scan takes about a second and the result is cached for a minute — so opening the picker is
instant almost every time.

Two moments rescans happen automatically: the first time a candidate list is needed after you
install the plugin, and the first time after each DSH start. The latter is a warm-up queued
*after* startup with a `setTimeout(0)` in `apply`, so it costs no startup time — which means the
first directory click right after opening DSH is already instant. If you **just installed something**
(Git Bash, Windows Terminal) and don't want to restart DSH, the settings page has an
"Installed programs" section — click **Rescan installed programs** and it tells you how many
folder-capable programs that scan recognised.

> That count is not "how many programs you have installed", it is "how many can open a folder" —
> because that's the easiest class to miss. `wt.exe` lives in `WindowsApps` as a **0-byte alias**
> that only `lstat` can see; `exists` says it isn't there.

> **A real bug fixed in this version**: App Paths registers PowerShell as
> `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` — with a `%VAR%` in it.
> `execFile` does not expand `%VAR%` and fails with `ENOENT`, which looks like
> "I picked PowerShell, clicked, and nothing happened". Candidates are now expanded when they are
> produced, and `buildOpenPlan` expands once more when it reads an older stored record — both layers.

### Nine starter groups — deletable, and restorable without touching your own work

A brand-new library opens with **Projects / Tools / Bookmarks bar / Directories / Files /
Text / Frequently used sites / Spare / Commands** already there, so a first-time user is not
staring at an empty tree wondering what a group even is. Three rules make this safe rather than
annoying:

- They are **ordinary groups** — no system flag, no special privileges. Delete them freely.
- Deleting them does **not** make them grow back on the next read. Only an empty library
  gets them, plus an explicit *Restore default groups*.
- **Their names follow the interface language**: 「目录」in the Chinese UI becomes `Folders` in
  the English one. Recognition is "top level + the name exactly matches one of the preset
  Chinese/English names", so hand-made same-named groups in older libraries and libraries
  imported from elsewhere get localised too. A group you renamed yourself is not translated —
  it is no longer a preset.
- *Restore* **only adds the ones that are missing** and never edits a field on a group that
  already exists (matched by id *or* by same-name-under-the-same-parent). If you renamed or
  re-iconed one of them, restoring will not quietly undo it — which is what makes it safe to
  press twice.

### Groups, tags, search, views

Unlimited nesting, drag to reorder inside a group or to move between groups, pinning,
per-group collapse state that is remembered, and a search box that looks at title, path,
note and tags. Selecting a parent group shows its subtree **segmented by child group** on
the right — a flat list would leave you unable to tell which subgroup an item belongs to.

![List view](dist/preview-list.png)

![Four levels of nesting in the left column](dist/preview-node.png)

![Searching groups from the left column](dist/preview-side-search.png)

Batch operations (retag, move, delete) run on a multi-select rather than a second modal.
Duplicate detection refuses to let the same target sneak in twice.
Sorting can be manual (your drag order) or by recent use.

### Rich text without a single dependency

Text items hold images and multiple lines. There is no markdown library and no rich-text
editor package in here: the client bundle is a bare script loaded through
`new Function(source)` with no module system, so a third-party editor was never an option.
Instead images are stored on the backend under content-hashed names and referenced as
`![alt](asset:<16 hex>.png)`; the editor keeps a plain `<textarea>` on purpose, which buys
system undo/redo and IME behaviour for free.

Right-click gives you *copy as one tall image* for the apps that strip HTML out of the
clipboard, *copy rich* for the ones that keep it, and *view full text* — while a plain left
click stays "copy this".

### Import and export that never silently overwrite

- **Full backup** — the whole library as one JSON file.
- **Export a selection** — tick groups (whole subtree comes along) and/or individual items.
  A child you did not tick does not get dropped, it gets lifted to the top level and is
  counted so you know it happened.
- **Import** — first a preview that computes the whole plan *without writing anything*, then
  a per-row decision: **skip / overwrite / add under a new name** (`X (2)`, like Explorer's
  file copy). Merge-same-named-groups is opt-in and only applies within one parent.
- **Browser bookmarks** — read Chrome / Edge / Brave `Bookmarks` files directly (multiple
  profiles, multiple files at once), or paste a bookmarks HTML file. The folder structure
  becomes the group tree; you choose the parent group or leave it at the top level.
- **Export to bookmarks HTML** — a real `Bookmarks`-compatible file, folder and item order
  interleaved exactly as in the tree so a round trip does not reshuffle anything.

### Interface language

Three settings: **Follow DSH** (default — DSH is Chinese, the panel is Chinese; DSH switches
to English and the panel follows), **Chinese**, or **English**. Every string in the UI, every
error message and every hint goes through the dictionary. Group names you invent are never
translated.

### Data safety by design

- One JSON file, written through a single serialized path; a corrupt file is repaired field
  by field on read instead of throwing.
- Browser `Bookmarks` files are opened **read-only, never written back** — the browser keeps
  a checksum and rewrites the whole file while running, so a write there can wipe bookmarks.
- The bookmarks import endpoint only accepts paths that came back from its own scan; that
  check is what stops it from being an arbitrary-file-read primitive.
- Assets are content-addressed and validated against a strict name regex; SVG is refused on
  purpose (it is XML that can carry script).
- Scripts that would clear your library must export it to `backups/` **first** and stop,
  and need an explicit flag to continue.

### The four read-only endpoints install verification probes

Ecosystem install verification (what dsh.so calls "L5 install verified") boots a real DSH
in a sandbox and then pokes the plugin with `ping` / `health` / `metadata` / `fixture`.
This plugin speaks that dialect:

```
GET /resource-nav/ping      → {"pong":true,"name":"dsh-resource-nav","version":"…"}
GET /resource-nav/health    → {"ok":true}
GET /resource-nav/metadata  → {"name":…,"version":…,"route":…,"types":[…],"platform":…,"schemaVersion":…}
GET /resource-nav/fixture   → {"fixture":true,"empty":true}
```

Because the probe decides how it sends the request and we cannot change it, these four also
tolerate a few harmless shapes: `HEAD` counts (probing liveness with HEAD before fetching
with GET is common, and a 401 there reads as "no response" on the site — indistinguishable
from real failure), names are case-insensitive (`Ping` / `PING` both work), and query
strings and an optional trailing slash are all answered.

These four answer **before** the auth check, because the sandbox probe is plain HTTP and has
no session cookie. The price is pinned to exactly one thing: a constant identity card.
They do not read your library, list directories, or write any file — `fixture` does not
fabricate test data either (that would turn a verification run into junk in your library).
Auth on every other route is unchanged; a test asserts that "smoke passes" does not imply
"`state` passes", and that prototype-chain names such as `constructor` / `__proto__` are
not let through by the smoke path (a plain subscript lookup would resolve
`SMOKE['constructor']` to `Object`'s constructor).

---

## Screenshots

![Item context menu](dist/preview-menu-item.png)

![Group context menu](dist/preview-menu-node.png)

![Picking from installed apps in the editor](dist/preview-app-picker.png)

`dist/smoke.png` and `dist/smoke-hub.png` are smoke-test shots produced by
`scripts/smoke-ui.mjs` and `scripts/smoke-ui-hub.mjs`.

---

## Data and privacy

Everything stays on the machine. The plugin adds no network calls, no telemetry, no model
requests. It reads: its own `state.json`, the assets directory next to it, and — only when
you explicitly ask for a bookmark import — the browser profile's `Bookmarks` file. Turning
the plugin off leaves those files untouched and removes only the sidebar entry.

---

## Known limits (stated plainly)

- It indexes titles, paths, notes and tags. It does not read file contents, so there is no
  full-text search.
- It never touches the files themselves: no delete, no rename, no move. It only opens.
- App items are platform-dependent. `.lnk` / `.exe` on Windows; the macOS app scan is a
  different code path and less exercised; Linux has no "installed apps" scan at all.
- Nesting depth is unlimited, but rendering gets slow past a few thousand nodes.
- Opening things is done by the host process with your user environment, so *anything you
  put in here can be launched with one click* — that is the feature, and also the risk.
- **Opening Electron apps (VS Code, Slack, Discord, Notion) used to be broken.** DSH is itself an
  Electron host, so its environment carries `ELECTRON_RUN_AS_NODE=1`; a child that sees it degrades
  itself into plain Node, which looks like "clicked, nothing happened" or "Cannot find module".
  All `ELECTRON_*` variables are now withheld from user programs. If you hit this on an older
  build, upgrade.

---

## Developing

The loop is deliberately much faster than the workbench-hub one (191 suites / 4827 items /
200 s plus Electron and CDP). Most mistakes here are "the logic is wrong" or "the contract is
wrong", and neither layer needs a browser:

```powershell
node scripts/dev.mjs          # everything green in ~13 s: static contracts + 665 cases
node scripts/dev.mjs --watch  # rerun on save
node scripts/dev.mjs --live   # also probe a real running DSH over HTTP
node scripts/build-client.mjs # dist/client.src.js -> dist/client.js (syntax + contract checks)
node scripts/build-host.mjs   # src/**/*.js -> dist/host.js (single-file backend bundle)
node scripts/verify.mjs       # static contracts only (~60 ms)
node scripts/test.mjs         # logic tests only
node scripts/smoke-ui.mjs     # one real-browser pass on the standalone plugin
node scripts/smoke-window.mjs # one real-desktop pass on command items: is a window actually there
node scripts/shots.mjs --keep # regenerate preview images from your real data, touching nothing
```

`smoke:window` (`scripts/smoke-window.mjs`) is the only check that has to run on a real desktop:
it takes a visible-window snapshot before and after the click and treats the *difference* as
"the window really opened", plus a marker file for "the command really ran". No other script can
see whether a window is visible; the reasoning behind the current criteria (two false reds and one
false green) is written at the top of the script — read it before changing it. Windows only.

Four layers, cheapest first: pure functions (no process), route handlers invoked in-process
with fake `req`/`res` (no port), UI *logic* through a mini React in Node, and exactly two
Playwright scripts to prove the panel really mounts — nothing else gets to pay for a browser.

The Chinese README is the primary one ([`README.md`](./README.md)); this page is its English
translation. What changed in each version, and why, is in
[`docs/CHANGELOG.md`](./docs/CHANGELOG.md) (Chinese). The long engineering notes (test taxonomy,
why not `node --test`, the destructive-script guard, a caching bug that took a while) are kept
outside the published package.

---

## License

MIT © 2026 MrLiushimin. See [LICENSE](./LICENSE).
