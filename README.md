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

The notebook menu opens on hover or click; clicking keeps it open until an action or an outside
click. In **Open Notebook**, the chooser reveals the current notebook list on hover or click; select
one, then choose **Open**. Use the **Editor / Both / Preview** toolbar control to choose which panes
are shown. Selecting a page focuses the editor and places the cursor at the end of its content.
Creating a notebook confirms before discarding unsaved edits and opens the new blank notebook.

## GitHub Pages

Publish the repository with GitHub Pages by selecting **Deploy from a branch** and choosing the
repository's main branch with `/ (root)` as the folder. The PWA manifest and service worker use
relative paths so the app can also be hosted from a GitHub Pages project subpath.

