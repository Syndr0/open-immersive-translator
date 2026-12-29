# Desktop app (macOS)

The document reader as a Mac app, with an icon in the menu bar at the top of the screen.

**Click the menu-bar icon** for a panel like the reader's: a **Drop documents here** area with **Choose Documents**, the service row, **Translate Into** and the files in progress. It closes when you click elsewhere. Right-click the icon for the same choices as a plain menu.

- **Translating:** PDF, DOCX, Markdown, TXT and HTML files up to 25 MB are uploaded and translated three at a time; the others show Waiting until a slot is free. When one is done, a notification says so; click it, or the file in the panel, to open the translation. Progress shows in the panel and as a percentage next to the icon.
- **Dragging:** drop files on the panel's drop area, or on the icon itself. Dragging a file over the icon opens the panel, so you can carry on into the drop area.
- **Translate Into** chooses the target language. The app remembers it.
- **The service row** switches between the translation services that are already set up and the models the active one lists, as the reader's sidebar does; the others are listed as not configured. Adding a service or entering a key stays in the reader's **Translation settings**.
- **Open Documents** shows the reader window. Closing the window keeps the app in the menu bar; **Quit** ends it.

## Run and package

From the repository root, after `npm ci` and `npm run build`:

```sh
npm run desktop
```

opens the app from source.

```sh
npm run desktop:package
```

builds `apps/desktop/release/Open Immersive Translator-darwin-arm64/Open Immersive Translator.app` (or `-x64` on Intel Macs). You can move it to Applications.

The first run downloads Electron itself (about 100 MB); later runs reuse it.

## How it works

The app is a window and menu-bar icon on top of the same local service the browser reader and extension use (`http://127.0.0.1:8787`), so it shows the same library and settings.

- **Starting:** if the service is already running (`npm start`), the app uses it. Otherwise it starts this repository's API itself, with your login shell's `PATH`, so MinerU, Codex and other tools resolve as they do in a terminal.
- **Quitting:** a service the app started stops when you quit; one you started yourself keeps running.
- **Tied to the repository:** a packaged app records this repository's folder and the `node` that built it. Rebuild it if you move the repository.
- **Where things live:** the app's settings are in `~/Library/Application Support/Open Immersive Translator/settings.json`, and the log of a service it started is `.data/desktop-api.log`.

The package is not code-signed. A copy built on your own Mac opens normally; one copied from another Mac needs **Open** from the Finder's context menu the first time.
