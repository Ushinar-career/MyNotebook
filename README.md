# MyNotebook

## Concept

MyNotebook is an offline, single-notebook-at-a-time note-taking app with a
folder-and-page tree and a Markdown editor. Notebook data stays on the user's
device.

## Getting started

This app is dependency-free and runs as a static site.

1. Open the repository in VS Code.
2. Start **Live Preview** or serve the folder with any static server, for example:
   `python3 -m http.server 4173`
3. Open `http://localhost:4173`.

Notebook data is stored only in the browser's IndexedDB. Browser storage can be cleared or lost,
so export notebooks regularly for backup.

## GitHub Pages

Publish the repository with GitHub Pages by selecting **Deploy from a branch** and choosing the
repository's main branch with `/ (root)` as the folder. The PWA manifest and service worker use
relative paths so the app can also be hosted from a GitHub Pages project subpath.

