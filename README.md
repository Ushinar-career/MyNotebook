# MyNotebook

MyNotebook is a private, offline freeform notebook for organizing movable text blocks in folders and pages.

## Features

- Multiple notebooks with folder and page organization
- Freeform canvas pages with movable and resizable text blocks
- Block positions and sizes snap to the visible 20 px canvas grid when placing, moving, and resizing
- Rich text formatting, bullet and numbered lists, and text alignment
- Drag, resize, zoom, and undo/redo controls
- Auto-save enabled by default, saving page edits after 3 seconds of inactivity; toggle it from the Save dropdown
- Undo/redo, zoom, dark/light themes, and resizable sidebar
- Spell/grammar checking and text-entry suggestions disabled
- Drag-and-drop and context-menu organization
- IndexedDB storage and JSON notebook import/export
- Notebook export opens the browser's save-location picker when supported; other browsers download the file directly
- Installable PWA with offline caching

The notebook menu opens on hover; clicking its button keeps it open. Use the sidebar action bar to create pages and folders or expand/collapse all folders. Folder expansion changes are saved immediately and included in notebook exports. Right-click a page or folder for its organization options, or right-click empty tree space for page, folder, and expand/collapse actions. The Save dropdown opens and closes only when clicked.

## Run locally

The app has no dependencies. Serve the repository with any static server:

```bash
python3 -m http.server 4173
```

Open `http://localhost:4173`.

## Storage

Notes are stored in browser IndexedDB. Export notebooks from the notebook menu for backup; browsers with the File System Access API let you choose a save location and handle existing files through their normal save dialog. Other browsers download the file directly. Clearing browser data can remove local notes.
