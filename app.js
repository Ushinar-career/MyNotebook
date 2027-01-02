"use strict";

const DB_NAME = "mynotebook-db";
const DB_VERSION = 1;
const EXPORT_FORMAT = "NoteOrious";
const LEGACY_EXPORT_FORMAT = "MyNotebook";
const LAST_NOTEBOOK_KEY = "lastNotebookId";
const AUTOSAVE_KEY = "autosaveEnabled";
const MAX_FOLDER_DEPTH = 3;
const CANVAS_GRID_SIZE = 20;
const MIN_BLOCK_POSITION = CANVAS_GRID_SIZE;

const els = {
  sidebar: document.querySelector("#sidebar"),
  sidebarResizer: document.querySelector("#sidebarResizer"),
  notebookMenuButton: document.querySelector("#notebookMenuButton"),
  notebookName: document.querySelector("#notebookName"),
  newPageButton: document.querySelector("#newPageButton"),
  newFolderButton: document.querySelector("#newFolderButton"),
  collapseAllButton: document.querySelector("#collapseAllButton"),
  expandAllButton: document.querySelector("#expandAllButton"),
  tree: document.querySelector("#tree"),
  breadcrumb: document.querySelector("#breadcrumb"),
  canvasViewport: document.querySelector("#canvasViewport"),
  canvas: document.querySelector("#canvas"),
  addTextButton: document.querySelector("#addTextButton"),
  formatButtons: document.querySelectorAll("[data-format]"),
  saveButton: document.querySelector("#saveButton"),
  saveControl: document.querySelector("#saveControl"),
  saveMenuButton: document.querySelector("#saveMenuButton"),
  saveMenu: document.querySelector("#saveMenu"),
  autosaveToggle: document.querySelector("#autosaveToggle"),
  undoButton: document.querySelector("#undoButton"),
  redoButton: document.querySelector("#redoButton"),
  zoomOutButton: document.querySelector("#zoomOutButton"),
  zoomInButton: document.querySelector("#zoomInButton"),
  zoomLabel: document.querySelector("#zoomLabel"),
  themeButton: document.querySelector("#themeButton"),
  contextMenu: document.querySelector("#contextMenu"),
  modalBackdrop: document.querySelector("#modalBackdrop"),
  modal: document.querySelector("#modal"),
  modalTitle: document.querySelector("#modalTitle"),
  modalFields: document.querySelector("#modalFields"),
  modalCancel: document.querySelector("#modalCancel"),
  modalSubmit: document.querySelector("#modalSubmit"),
  toastRegion: document.querySelector("#toastRegion")
};

let db;
let notebooks = [];
let notebook = null;
let selectedId = null;
let dirty = false;
let autosaveEnabled = true;
let autosaveTimer = null;
let undoStack = [];
let redoStack = [];
let zoom = 100;
let modalSubmitHandler = null;
let treeEdit = null;
let notebookMenuPinned = false;
let notebookMenuActive = false;
let notebookMenuCloseTimer = null;
let selectedBlockId = null;
let canvasInteraction = null;
let canvasChangeTimer = null;
let canvasEditSnapshot = null;

function uid(prefix = "node") {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("notebooks")) {
        database.createObjectStore("notebooks", { keyPath: "id" });
      }
      if (!database.objectStoreNames.contains("meta")) {
        database.createObjectStore("meta", { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function dbGetAll(storeName) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readonly");
    const request = transaction.objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function dbGet(storeName, key) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readonly");
    const request = transaction.objectStore(storeName).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function dbPut(storeName, value) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).put(value);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

function dbDelete(storeName, key) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).delete(key);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
}

function createNotebook(name) {
  return {
    id: uid("notebook"),
    name,
    version: 1,
    root: [],
    updatedAt: new Date().toISOString()
  };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function toast(message) {
  const element = document.createElement("div");
  element.className = "toast";
  element.textContent = message;
  els.toastRegion.append(element);
  setTimeout(() => element.remove(), 4200);
}

function setTheme() {
  document.documentElement.dataset.theme = "dark";
}

function findNode(id, nodes = notebook?.root || []) {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.children) {
      const found = findNode(id, node.children);
      if (found) return found;
    }
  }
  return null;
}

function findParent(id, nodes = notebook?.root || []) {
  for (let index = 0; index < nodes.length; index += 1) {
    if (nodes[index].id === id) return { parent: null, siblings: nodes, index };
  }
  for (const node of nodes) {
    if (node.children) {
      const found = findParentInChildren(id, node);
      if (found) return found;
    }
  }
  return null;
}

function findParentInChildren(id, folder) {
  for (let index = 0; index < folder.children.length; index += 1) {
    if (folder.children[index].id === id) {
      return { parent: folder, siblings: folder.children, index };
    }
  }
  for (const node of folder.children) {
    if (node.children) {
      const found = findParentInChildren(id, node);
      if (found) return found;
    }
  }
  return null;
}

function getNodeDepth(id) {
  function visit(nodes, depth) {
    for (const node of nodes) {
      if (node.id === id) return depth;
      if (node.children) {
        const found = visit(node.children, depth + 1);
        if (found !== null) return found;
      }
    }
    return null;
  }
  return visit(notebook.root, 0);
}

function normalizeNodeName(name) {
  return String(name).trim().toLocaleLowerCase();
}

function hasSiblingName(nodes, name, excludeId = null) {
  const normalizedName = normalizeNodeName(name);
  return nodes.some(node =>
    node.id !== excludeId && normalizeNodeName(node.name) === normalizedName
  );
}

function getPath(id) {
  const parts = [];
  function visit(nodes) {
    for (const node of nodes) {
      if (node.id === id) {
        parts.push(node.name);
        return true;
      }
      if (node.children && visit(node.children)) {
        parts.unshift(node.name);
        return true;
      }
    }
    return false;
  }
  visit(notebook?.root || []);
  return parts;
}

function createTextBlock(options = {}) {
  const content = typeof options.content === "string" ? options.content : "";
  return {
    id: options.id || uid("block"),
    type: "text",
    x: Math.max(MIN_BLOCK_POSITION, Number.isFinite(options.x) ? options.x : 160),
    y: Math.max(MIN_BLOCK_POSITION, Number.isFinite(options.y) ? options.y : 120),
    width: Number.isFinite(options.width) ? options.width : 320,
    height: Number.isFinite(options.height) ? options.height : 120,
    content: content === "<p>Untitled text</p>" ? "" : content,
    style: options.style && typeof options.style === "object" ? options.style : {}
  };
}

function snapCanvasValue(value, minimum = 0) {
  return Math.max(minimum, Math.round(value / CANVAS_GRID_SIZE) * CANVAS_GRID_SIZE);
}

function ensureCanvas(node) {
  if (!node.canvas || typeof node.canvas !== "object") {
    node.canvas = { width: 1600, height: 1000, zoom: 1, blocks: [] };
  }
  node.canvas.width ||= 1600;
  node.canvas.height ||= 1000;
  node.canvas.zoom ||= 1;
  node.canvas.blocks = Array.isArray(node.canvas.blocks)
    ? node.canvas.blocks.filter(block => block && block.type === "text").map(block => {
      Object.assign(block, createTextBlock(block));
      return block;
    })
    : [];
  return node.canvas;
}

function markdownToHtml(source) {
  const text = String(source || "").replace(/\r\n/g, "\n");
  if (!text.trim()) return "";
  const lines = text.split("\n");
  const html = [];
  let list = null;
  const closeList = () => {
    if (list) {
      html.push(`</${list}>`);
      list = null;
    }
  };
  for (const line of lines) {
    if (!line.trim()) {
      closeList();
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      closeList();
      const level = heading[1].length;
      html.push(`<h${level}>${escapeHtml(heading[2])}</h${level}>`);
      continue;
    }
    const unordered = line.match(/^[-*]\s+(.+)$/);
    if (unordered) {
      if (list !== "ul") {
        closeList();
        html.push("<ul>");
        list = "ul";
      }
      html.push(`<li>${escapeHtml(unordered[1])}</li>`);
      continue;
    }
    const ordered = line.match(/^(\d+)\.\s+(.+)$/);
    if (ordered) {
      if (list !== "ol") {
        closeList();
        html.push("<ol>");
        list = "ol";
      }
      html.push(`<li>${escapeHtml(ordered[2])}</li>`);
      continue;
    }
    closeList();
    html.push(`<p>${escapeHtml(line)}</p>`);
  }
  closeList();
  return html.join("");
}

function migrateLegacyPage(node) {
  if (node.type !== "page") return;
  if (!node.canvas) {
    node.canvas = { width: 1600, height: 1000, zoom: 1, blocks: [] };
    if (typeof node.content === "string" && node.content.trim()) {
      node.canvas.blocks.push(createTextBlock({
        x: 120,
        y: 120,
        width: 420,
        height: 260,
        content: markdownToHtml(node.content)
      }));
    }
  }
  ensureCanvas(node);
}

function migrateNotebookData() {
  if (!notebook) return;
  notebook.version = 1;
  let adjustedBlockPositions = false;
  function visit(nodes) {
    for (const node of nodes) {
      if (node.type === "page" && Array.isArray(node.canvas?.blocks)) {
        adjustedBlockPositions ||= node.canvas.blocks.some(block =>
          block?.type === "text" &&
          (!Number.isFinite(block.x) || !Number.isFinite(block.y) ||
            block.x < MIN_BLOCK_POSITION || block.y < MIN_BLOCK_POSITION)
        );
      }
      migrateLegacyPage(node);
      if (node.children) visit(node.children);
    }
  }
  visit(notebook.root);
  if (adjustedBlockPositions) markCanvasDirty();
}

function cloneCanvasState(node) {
  return JSON.stringify(ensureCanvas(node).blocks.map(block => clone(block)));
}

function snapshotCanvas() {
  const node = findNode(selectedId);
  if (!node || node.type !== "page") return null;
  return JSON.stringify({
    blocks: ensureCanvas(node).blocks.map(block => clone(block)),
    width: node.canvas.width,
    height: node.canvas.height,
    zoom: node.canvas.zoom
  });
}

function restoreCanvasSnapshot(snapshot) {
  const node = findNode(selectedId);
  if (!node || !snapshot) return;
  const state = JSON.parse(snapshot);
  node.canvas = {
    width: state.width || 1600,
    height: state.height || 1000,
    zoom: state.zoom || 1,
    blocks: state.blocks.map(block => createTextBlock(block))
  };
  selectedBlockId = null;
  renderCanvas();
  dirty = true;
  els.saveButton.disabled = false;
  scheduleAutosave();
}

function syncEditorToSelected() {
  const node = findNode(selectedId);
  if (!node || node.type !== "page") {
    els.canvas.replaceChildren();
    els.canvasViewport.scrollTo(0, 0);
    selectedBlockId = null;
    els.breadcrumb.textContent = "No page selected";
    els.saveButton.disabled = true;
    return;
  }
  migrateLegacyPage(node);
  selectedBlockId = null;
  renderCanvas();
  els.breadcrumb.textContent = getPath(node.id).join(" / ");
  updateHistoryButtons();
  els.saveButton.disabled = !dirty;
}

function renderCanvas() {
  const node = findNode(selectedId);
  if (!node || node.type !== "page") {
    els.canvas.replaceChildren();
    return;
  }
  const canvas = ensureCanvas(node);
  els.canvas.replaceChildren();
  els.canvas.style.width = `${canvas.width}px`;
  els.canvas.style.height = `${canvas.height}px`;
  setCanvasZoom(canvas.zoom || 1);

  for (const block of canvas.blocks) {
    const element = document.createElement("section");
    element.className = "text-block";
    element.dataset.blockId = block.id;
    element.style.left = `${block.x}px`;
    element.style.top = `${block.y}px`;
    element.style.width = `${block.width}px`;
    element.style.height = `${block.height}px`;
    if (block.id === selectedBlockId) element.classList.add("selected");

    const dragHandle = document.createElement("div");
    dragHandle.className = "text-block-drag";
    dragHandle.textContent = "••";
    dragHandle.title = `Move text block (snap to ${CANVAS_GRID_SIZE}px grid)`;

    const content = document.createElement("div");
    content.className = "text-block-content";
    content.contentEditable = "true";
    content.spellcheck = false;
    content.setAttribute("role", "textbox");
    content.setAttribute("aria-label", "Text block");
    content.dataset.placeholder = "Untitled text";
    content.innerHTML = block.content;

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "resize-handle";
    resizeHandle.title = `Resize text block (snap to ${CANVAS_GRID_SIZE}px grid)`;

    element.append(dragHandle, content, resizeHandle);
    els.canvas.append(element);

    element.addEventListener("pointerdown", event => {
      if (event.target === dragHandle || event.target === resizeHandle) return;
      if (event.target !== content) return;
      selectBlock(block.id);
    });

    content.addEventListener("pointerdown", () => selectBlock(block.id, false));
    content.addEventListener("focus", () => {
      selectedBlockId = block.id;
      selectBlock(block.id);
      canvasEditSnapshot = snapshotCanvas();
    });
    content.addEventListener("input", () => {
      block.content = content.innerHTML;
      growBlockToFitContent(block, content);
      element.style.width = `${block.width}px`;
      element.style.height = `${block.height}px`;
      growCanvasToFit(canvas);
      els.canvas.style.width = `${canvas.width}px`;
      els.canvas.style.height = `${canvas.height}px`;
      markCanvasDirty();
      if (canvasEditSnapshot && canvasEditSnapshot !== snapshotCanvas()) {
        clearTimeout(canvasChangeTimer);
        canvasChangeTimer = setTimeout(() => {
          if (canvasEditSnapshot) pushUndo(canvasEditSnapshot);
          canvasEditSnapshot = snapshotCanvas();
        }, 350);
      }
    });
    content.addEventListener("blur", () => {
      clearTimeout(canvasChangeTimer);
      const currentSnapshot = selectedId === node.id ? snapshotCanvas() : null;
      const wasEdited = currentSnapshot && canvasEditSnapshot && canvasEditSnapshot !== currentSnapshot;
      if (!content.textContent.trim()) {
        if (wasEdited) {
          pushUndo(canvasEditSnapshot);
        } else if (currentSnapshot && canvasEditSnapshot) {
          pushUndo(currentSnapshot);
        }
        const blockIndex = canvas.blocks.findIndex(item => item.id === block.id);
        if (blockIndex !== -1) {
          canvas.blocks.splice(blockIndex, 1);
          element.remove();
          if (selectedBlockId === block.id) selectedBlockId = null;
          markCanvasDirty();
        }
      } else if (wasEdited) {
        pushUndo(canvasEditSnapshot);
      }
      canvasEditSnapshot = null;
    });

    dragHandle.addEventListener("pointerdown", event => {
      startBlockInteraction(event, block, "move");
    });
    resizeHandle.addEventListener("pointerdown", event => {
      startBlockInteraction(event, block, "resize");
    });
  }
  growCanvasToFit(canvas);
  els.canvas.style.width = `${canvas.width}px`;
  els.canvas.style.height = `${canvas.height}px`;
}

function selectBlock(id, focus = true) {
  selectedBlockId = id;
  els.canvas.querySelectorAll(".text-block").forEach(element => {
    element.classList.toggle("selected", element.dataset.blockId === id);
  });
  if (focus) {
    const element = els.canvas.querySelector(`[data-block-id="${CSS.escape(id)}"] .text-block-content`);
    element?.focus();
  }
}

function markCanvasDirty() {
  dirty = true;
  els.saveButton.disabled = false;
  scheduleAutosave();
}

function growCanvasToFit(canvas) {
  let requiredWidth = canvas.width || 1600;
  let requiredHeight = canvas.height || 1000;
  for (const block of canvas.blocks) {
    requiredWidth = Math.max(requiredWidth, block.x + block.width + CANVAS_GRID_SIZE * 4);
    requiredHeight = Math.max(requiredHeight, block.y + block.height + CANVAS_GRID_SIZE * 4);
  }
  canvas.width = snapCanvasValue(requiredWidth);
  canvas.height = snapCanvasValue(requiredHeight);
}

function growBlockToFitContent(block, content) {
  if (!content.textContent.trim()) return;

  const measurement = content.cloneNode(true);
  measurement.contentEditable = "false";
  Object.assign(measurement.style, {
    position: "fixed",
    left: "-100000px",
    top: "0",
    width: "max-content",
    height: "max-content",
    minWidth: "0",
    minHeight: "0",
    maxWidth: "none",
    maxHeight: "none",
    overflow: "visible"
  });
  document.body.append(measurement);
  const bounds = measurement.getBoundingClientRect();
  measurement.remove();

  block.width = Math.max(block.width, snapCanvasValue(Math.ceil(bounds.width), 80));
  block.height = Math.max(block.height, snapCanvasValue(Math.ceil(bounds.height), 60));
}

function setCanvasZoom(next) {
  const node = findNode(selectedId);
  if (!node || node.type !== "page") return;
  const canvas = ensureCanvas(node);
  canvas.zoom = Math.max(0.6, Math.min(2, next));
  els.canvas.style.transform = `scale(${canvas.zoom})`;
  els.canvasViewport.style.overflow = "auto";
  zoom = Math.round(canvas.zoom * 100);
  els.zoomLabel.textContent = `${zoom}%`;
}

function addTextBlock(x = null, y = null) {
  const node = findNode(selectedId);
  if (!node || node.type !== "page") {
    toast("Select a page first.");
    return;
  }
  const canvas = ensureCanvas(node);
  const startSnapshot = snapshotCanvas();
  const block = createTextBlock({
    x: snapCanvasValue(x === null ? 160 + canvas.blocks.length * 24 : x),
    y: snapCanvasValue(y === null ? 120 + canvas.blocks.length * 24 : y)
  });
  canvas.blocks.push(block);
  selectedBlockId = block.id;
  pushUndo(startSnapshot);
  markCanvasDirty();
  renderCanvas();
  requestAnimationFrame(() => {
    els.canvas.querySelector(`[data-block-id="${CSS.escape(block.id)}"] .text-block-content`)?.focus();
  });
}

function startBlockInteraction(event, block, mode) {
  event.preventDefault();
  event.stopPropagation();
  selectBlock(block.id, false);
  const canvas = ensureCanvas(findNode(selectedId));
  const viewportRect = els.canvasViewport.getBoundingClientRect();
  const canvasRect = els.canvas.getBoundingClientRect();
  const initialCanvasX = (event.clientX - canvasRect.left) / canvas.zoom;
  const initialCanvasY = (event.clientY - canvasRect.top) / canvas.zoom;
  const pointerOffsetX = mode === "move" ? initialCanvasX - block.x : initialCanvasX - block.x - block.width;
  const pointerOffsetY = mode === "move" ? initialCanvasY - block.y : initialCanvasY - block.y - block.height;
  const startSnapshot = snapshotCanvas();
  const pointerId = event.pointerId;
  canvasInteraction = { block, mode, startSnapshot };
  event.currentTarget.setPointerCapture?.(event.pointerId);
  let pointerX = event.clientX;
  let pointerY = event.clientY;
  let autoScrollFrame = null;

  function moveAt(clientX, clientY) {
    const currentCanvasRect = els.canvas.getBoundingClientRect();
    const canvasX = (clientX - currentCanvasRect.left) / canvas.zoom;
    const canvasY = (clientY - currentCanvasRect.top) / canvas.zoom;
    if (mode === "move") {
      block.x = snapCanvasValue(canvasX - pointerOffsetX, MIN_BLOCK_POSITION);
      block.y = snapCanvasValue(canvasY - pointerOffsetY, MIN_BLOCK_POSITION);
    } else {
      block.width = snapCanvasValue(canvasX - block.x - pointerOffsetX, 80);
      block.height = snapCanvasValue(canvasY - block.y - pointerOffsetY, 60);
    }
    const element = els.canvas.querySelector(`[data-block-id="${CSS.escape(block.id)}"]`);
    if (element) {
      element.style.left = `${block.x}px`;
      element.style.top = `${block.y}px`;
      element.style.width = `${block.width}px`;
      element.style.height = `${block.height}px`;
    }
    growCanvasToFit(canvas);
    els.canvas.style.width = `${canvas.width}px`;
    els.canvas.style.height = `${canvas.height}px`;
  }

  function move(pointerEvent) {
    if (pointerEvent.pointerId !== pointerId) return;
    pointerX = pointerEvent.clientX;
    pointerY = pointerEvent.clientY;
    moveAt(pointerX, pointerY);
    scheduleAutoScroll();
  }

  function scheduleAutoScroll() {
    if (canvasInteraction && autoScrollFrame === null) {
      autoScrollFrame = requestAnimationFrame(autoScroll);
    }
  }

  function autoScroll() {
    if (!canvasInteraction) return;
    const edgeSize = 48;
    const maxSpeed = 18;
    const distanceToLeft = pointerX - viewportRect.left;
    const distanceToRight = viewportRect.right - pointerX;
    const distanceToTop = pointerY - viewportRect.top;
    const distanceToBottom = viewportRect.bottom - pointerY;
    const inHorizontalEdge = distanceToLeft >= 0 && distanceToLeft < edgeSize ||
      distanceToRight >= 0 && distanceToRight < edgeSize;
    const inVerticalEdge = distanceToTop >= 0 && distanceToTop < edgeSize ||
      distanceToBottom >= 0 && distanceToBottom < edgeSize;
    const previousScrollLeft = els.canvasViewport.scrollLeft;
    const previousScrollTop = els.canvasViewport.scrollTop;

    if (distanceToLeft >= 0 && distanceToLeft < edgeSize) {
      els.canvasViewport.scrollLeft -= maxSpeed * (1 - distanceToLeft / edgeSize);
    } else if (distanceToRight >= 0 && distanceToRight < edgeSize) {
      els.canvasViewport.scrollLeft += maxSpeed * (1 - distanceToRight / edgeSize);
    }
    if (distanceToTop >= 0 && distanceToTop < edgeSize) {
      els.canvasViewport.scrollTop -= maxSpeed * (1 - distanceToTop / edgeSize);
    } else if (distanceToBottom >= 0 && distanceToBottom < edgeSize) {
      els.canvasViewport.scrollTop += maxSpeed * (1 - distanceToBottom / edgeSize);
    }

    if (inHorizontalEdge || inVerticalEdge) {
      const scrolled = els.canvasViewport.scrollLeft !== previousScrollLeft ||
        els.canvasViewport.scrollTop !== previousScrollTop;
      if (!scrolled) {
        autoScrollFrame = null;
        return;
      }
      moveAt(pointerX, pointerY);
      autoScrollFrame = requestAnimationFrame(autoScroll);
    } else {
      autoScrollFrame = null;
    }
  }

  function end(pointerEvent) {
    if (!canvasInteraction) return;
    if (pointerEvent.pointerId !== pointerId) return;
    move(pointerEvent);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    if (autoScrollFrame !== null) cancelAnimationFrame(autoScrollFrame);
    if (startSnapshot !== snapshotCanvas()) {
      pushUndo(startSnapshot);
      markCanvasDirty();
    }
    canvasInteraction = null;
  }

  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  scheduleAutoScroll();
}

function deleteSelectedBlock() {
  const node = findNode(selectedId);
  if (!node || !selectedBlockId) return;
  const canvas = ensureCanvas(node);
  const index = canvas.blocks.findIndex(block => block.id === selectedBlockId);
  if (index === -1) return;
  const startSnapshot = snapshotCanvas();
  canvas.blocks.splice(index, 1);
  selectedBlockId = null;
  pushUndo(startSnapshot);
  markCanvasDirty();
  renderCanvas();
}

function renderTree() {
  els.tree.replaceChildren();
  if (!notebook) return;
  if (!notebook.root.length && treeEdit?.kind !== "create") {
    const emptyState = document.createElement("p");
    emptyState.className = "tree-empty-state";
    emptyState.textContent = "Add a folder or page to get started.";
    els.tree.append(emptyState);
    return;
  }

  function appendNodes(nodes, depth) {
    for (const node of nodes) {
      const row = document.createElement("div");
      row.className = `tree-row${node.id === selectedId ? " selected" : ""}`;
      row.dataset.id = node.id;
      row.style.paddingLeft = `${8 + depth * 16}px`;
      row.setAttribute("role", "treeitem");
      row.setAttribute("aria-expanded", node.type === "folder" ? String(Boolean(node.expanded)) : "false");
      row.draggable = true;

      const collapse = document.createElement("span");
      if (node.type === "folder") {
        const hasChildren = node.children && node.children.length > 0;
        collapse.className = `collapse${hasChildren ? "" : " disabled"}`;
        collapse.textContent = node.expanded ? "▾" : "▸";
        collapse.addEventListener("click", event => {
          event.stopPropagation();
          if (!hasChildren) return;
          setFolderExpanded(node, !node.expanded);
        });
      } else {
        collapse.className = "collapse";
      }

      const icon = document.createElement("span");
      icon.className = node.type === "folder" ? "folder-icon" : "page-icon";
      icon.textContent = node.type === "folder" ? "▱" : "◧";

      const isEditing = treeEdit?.kind === "rename" && treeEdit.nodeId === node.id;
      const label = isEditing ? createTreeNameInput(treeEdit) : document.createElement("span");
      if (!isEditing) {
        label.className = "tree-label";
        label.textContent = node.name;
      } else {
        row.classList.add("editing");
      }

      row.append(collapse, icon, label);
      if (!isEditing) {
        row.addEventListener("click", () => {
          if (node.type === "folder") {
            if (node.children?.length) {
              setFolderExpanded(node, !node.expanded);
            }
            return;
          }
          openPage(node.id);
        });
        row.addEventListener("contextmenu", event => {
          event.preventDefault();
          openContextMenu(event.clientX, event.clientY, node);
        });
        row.addEventListener("dragstart", event => {
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", node.id);
        });
        row.addEventListener("dragover", event => {
          event.preventDefault();
          row.classList.add("drag-over");
        });
        row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
        row.addEventListener("drop", event => {
          event.preventDefault();
          row.classList.remove("drag-over");
          const sourceId = event.dataTransfer.getData("text/plain");
          if (node.type === "folder") moveNodeToFolder(sourceId, node.id);
          else moveNodeBefore(sourceId, node.id);
        });
      } else {
        row.draggable = false;
      }
      els.tree.append(row);

      if (node.type === "folder" && node.expanded) {
        appendNodes(node.children, depth + 1);
        if (treeEdit?.kind === "create" && treeEdit.parentId === node.id) {
          els.tree.append(createTreeDraftRow(treeEdit, depth + 1));
        }
      }
    }
  }

  appendNodes(notebook.root, 0);
  if (treeEdit?.kind === "create" && !treeEdit.parentId) {
    els.tree.append(createTreeDraftRow(treeEdit, 0));
  }
}

function createTreeNameInput(edit) {
  const input = document.createElement("input");
  input.className = "tree-edit-input";
  input.type = "text";
  input.autocomplete = "off";
  input.setAttribute("autocorrect", "off");
  input.setAttribute("autocapitalize", "off");
  input.spellcheck = false;
  input.placeholder = edit.kind === "create" ? `New ${edit.type}` : "";
  input.value = edit.kind === "rename" ? edit.originalName : "";
  input.setAttribute("aria-label", edit.kind === "create" ? `New ${edit.type} name` : `Rename ${edit.originalName}`);
  input.addEventListener("click", event => event.stopPropagation());
  input.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      finishTreeEdit(edit, input, true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finishTreeEdit(edit, input, false);
    }
  });
  input.addEventListener("blur", () => finishTreeEdit(edit, input, true, true));
  requestAnimationFrame(() => {
    if (!input.isConnected || treeEdit !== edit) return;
    input.focus();
    if (edit.kind === "rename") input.select();
  });
  return input;
}

function createTreeDraftRow(edit, depth) {
  const row = document.createElement("div");
  row.className = "tree-row editing";
  row.style.paddingLeft = `${8 + depth * 16}px`;
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-level", String(depth + 1));
  row.draggable = false;

  const collapse = document.createElement("span");
  collapse.className = "collapse";
  const icon = document.createElement("span");
  icon.className = edit.type === "folder" ? "folder-icon" : "page-icon";
  icon.textContent = edit.type === "folder" ? "▱" : "◧";
  row.append(collapse, icon, createTreeNameInput(edit));
  return row;
}

function beginTreeEdit(edit) {
  if (treeEdit) return;
  treeEdit = edit;
  renderTree();
}

function finishTreeEdit(edit, input, shouldCommit, deferRender = false) {
  if (treeEdit !== edit) return;
  treeEdit = null;
  if (input) input.readOnly = true;
  const name = shouldCommit ? input?.value.trim() : "";
  if (!name) {
    refreshTreeAfterEdit(notebook, deferRender);
    return;
  }

  const editingNotebook = notebook;
  if (edit.kind === "rename") {
    const node = findNode(edit.nodeId);
    if (!node || name === node.name) {
      refreshTreeAfterEdit(editingNotebook, deferRender);
      return;
    }
    const location = findParent(edit.nodeId);
    if (location && hasSiblingName(location.siblings, name, edit.nodeId)) {
      toast(`A page or folder named "${name}" already exists in this location.`);
      refreshTreeAfterEdit(editingNotebook, deferRender);
      return;
    }
    node.name = name;
  } else {
    const parent = edit.parentId ? findNode(edit.parentId) : null;
    if (edit.parentId && parent?.type !== "folder") {
      toast("Could not find the destination folder.");
      refreshTreeAfterEdit(editingNotebook, deferRender);
      return;
    }
    const siblings = parent?.children || editingNotebook.root;
    if (hasSiblingName(siblings, name)) {
      toast(`A page or folder named "${name}" already exists in this location.`);
      refreshTreeAfterEdit(editingNotebook, deferRender);
      return;
    }
    const node = edit.type === "page"
      ? { id: uid("page"), type: "page", name, canvas: { width: 1600, height: 1000, zoom: 1, blocks: [] } }
      : { id: uid("folder"), type: "folder", name, expanded: true, children: [] };
    if (parent) {
      parent.children ||= [];
      parent.children.push(node);
      parent.expanded = true;
    } else {
      editingNotebook.root.push(node);
    }
    if (edit.type === "page") {
      selectedId = node.id;
      dirty = false;
      undoStack = [];
      redoStack = [];
    }
  }

  refreshTreeAfterEdit(editingNotebook, deferRender);
  persistNotebook(edit.kind === "create" && autosaveEnabled, "Auto-saved")
    .catch(error => toast(error.message || "Could not save notebook."));
}

function refreshTreeAfterEdit(editingNotebook, deferRender) {
  const refresh = () => {
    if (notebook !== editingNotebook || treeEdit) return;
    renderTree();
    syncEditorToSelected();
  };
  if (deferRender) setTimeout(refresh, 0);
  else refresh();
}

function setFolderExpanded(folder, expanded) {
  if (folder.expanded === expanded) return;
  folder.expanded = expanded;
  renderTree();
  persistNotebook().catch(error => toast(error.message || "Could not save notebook."));
}

function setAllFoldersExpanded(expanded) {
  if (!notebook) return;
  let changed = false;
  function visit(nodes) {
    for (const node of nodes) {
      if (node.type !== "folder") continue;
      if (node.expanded !== expanded) {
        node.expanded = expanded;
        changed = true;
      }
      visit(node.children || []);
    }
  }
  visit(notebook.root);
  if (!changed) return;
  renderTree();
  persistNotebook().catch(error => toast(error.message || "Could not save notebook."));
}

function openContextMenu(x, y, node = null) {
  closeContextMenu();
  els.contextMenu.replaceChildren();
  const actions = [];

  if (node) {
    if (node.type === "page") {
      actions.push(["Open", () => openPage(node.id)]);
    }
    actions.push(
      ["New Page", () => createNode("page", node.type === "folder" ? node.id : null)],
      ["New Folder", () => createNode("folder", node.type === "folder" ? node.id : null)],
      ["Rename", () => renameNode(node.id)],
      ["Move...", () => showMoveModal(node.id)],
      ["Move Up", () => moveNodeByOffset(node.id, -1)],
      ["Move Down", () => moveNodeByOffset(node.id, 1)],
      ["Delete", () => deleteNode(node.id), "danger"]
    );
  } else {
    actions.push(
      ["New Page", () => createNode("page", null)],
      ["New Folder", () => createNode("folder", null)],
      ["Expand All", () => setAllFoldersExpanded(true)],
      ["Collapse All", () => setAllFoldersExpanded(false)]
    );
  }

  for (const [label, handler, className] of actions) {
    if (label === "New Folder" && node?.type === "folder" && getNodeDepth(node.id) >= MAX_FOLDER_DEPTH) continue;
    if (label === "New Page" && node?.type === "folder" && getNodeDepth(node.id) > MAX_FOLDER_DEPTH) continue;
    if ((label === "New Page" || label === "New Folder") && node?.type === "page") continue;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    if (className) button.className = className;
    button.addEventListener("click", () => {
      closeContextMenu();
      handler();
    });
    els.contextMenu.append(button);
  }

  els.contextMenu.hidden = false;
  const rect = els.contextMenu.getBoundingRect?.();
  els.contextMenu.style.left = `${Math.min(x, window.innerWidth - 210)}px`;
  els.contextMenu.style.top = `${Math.min(y, window.innerHeight - (els.contextMenu.offsetHeight || 300))}px`;
}

function closeContextMenu() {
  clearTimeout(notebookMenuCloseTimer);
  notebookMenuCloseTimer = null;
  notebookMenuPinned = false;
  notebookMenuActive = false;
  els.contextMenu.hidden = true;
}

function openModal(title, fields, submitLabel, onSubmit) {
  els.modalTitle.textContent = title;
  els.modalFields.replaceChildren();
  for (const field of fields) {
    const label = document.createElement("label");
    label.textContent = field.label;
    const input = document.createElement(field.tag || "input");
    if (input instanceof HTMLInputElement && input.type !== "hidden") {
      input.autocomplete = "off";
      input.setAttribute("autocorrect", "off");
      input.setAttribute("autocapitalize", "off");
      input.spellcheck = false;
    }
    input.name = field.name;
    input.value = field.value || "";
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.options) {
      for (const option of field.options) {
        const optionElement = document.createElement("option");
        optionElement.value = option.value;
        optionElement.textContent = option.label;
        if (option.value === field.value) optionElement.selected = true;
        input.append(optionElement);
      }
    }
    els.modalFields.append(label, input);
  }
  els.modalSubmit.textContent = submitLabel;
  modalSubmitHandler = onSubmit;
  els.modalBackdrop.hidden = false;
  requestAnimationFrame(() => els.modalFields.querySelector("input, select")?.focus());
}

function closeModal() {
  els.modalBackdrop.hidden = true;
  modalSubmitHandler = null;
}

function createNode(type, parentId) {
  if (!notebook) return;
  const parent = parentId ? findNode(parentId) : null;
  if (parentId && parent?.type !== "folder") return;
  const parentDepth = parentId ? getNodeDepth(parentId) : -1;
  if (type === "folder" && parentDepth >= MAX_FOLDER_DEPTH) return;
  if (type === "page" && parentDepth > MAX_FOLDER_DEPTH) return;
  if (parent) parent.expanded = true;
  beginTreeEdit({ kind: "create", type, parentId });
}

function renameNode(id) {
  const node = findNode(id);
  if (!node) return;
  beginTreeEdit({ kind: "rename", nodeId: id, originalName: node.name });
}

function deleteNode(id) {
  const node = findNode(id);
  if (!node) return;
  if (!window.confirm(`Delete "${node.name}"?`)) return;
  const location = findParent(id);
  if (!location) return;
  location.siblings.splice(location.index, 1);
  if (selectedId === id || (node.children && containsNode(node, selectedId))) {
    selectedId = null;
    dirty = false;
  }
  notebook.updatedAt = new Date().toISOString();
  persistNotebook();
  renderTree();
  syncEditorToSelected();
}

function containsNode(folder, id) {
  if (folder.id === id) return true;
  return folder.children?.some(child => containsNode(child, id)) || false;
}

function moveNodeByOffset(id, offset) {
  const location = findParent(id);
  if (!location) return;
  const target = location.index + offset;
  if (target < 0 || target >= location.siblings.length) return;
  const [node] = location.siblings.splice(location.index, 1);
  location.siblings.splice(target, 0, node);
  notebook.updatedAt = new Date().toISOString();
  persistNotebook();
  renderTree();
}

function moveNodeBefore(sourceId, targetId) {
  if (sourceId === targetId) return;
  const source = findParent(sourceId);
  const target = findParent(targetId);
  if (!source || !target) return;
  const node = source.siblings[source.index];
  if (containsNode(node, targetId)) return;
  if (source.siblings !== target.siblings &&
      hasSiblingName(target.siblings, node.name, sourceId)) {
    toast(`A page or folder named "${node.name}" already exists in this location.`);
    return;
  }
  source.siblings.splice(source.index, 1);
  let targetIndex = target.siblings.findIndex(item => item.id === targetId);
  if (source.siblings === target.siblings && source.index < targetIndex) targetIndex -= 1;
  target.siblings.splice(targetIndex, 0, node);
  notebook.updatedAt = new Date().toISOString();
  persistNotebook();
  renderTree();
}

function moveNodeToFolder(sourceId, folderId) {
  if (sourceId === folderId) return;
  const node = findNode(sourceId);
  const folder = findNode(folderId);
  if (!node || folder?.type !== "folder") return;
  if (containsNode(node, folderId)) return;
  if (hasSiblingName(folder.children || [], node.name, sourceId)) {
    toast(`A page or folder named "${node.name}" already exists in this folder.`);
    return;
  }
  const folderDepth = getNodeDepth(folderId);
  if (node.type === "folder" && folderDepth >= MAX_FOLDER_DEPTH) {
    toast(`Folders can only be nested ${MAX_FOLDER_DEPTH} levels deep.`);
    return;
  }
  const source = findParent(sourceId);
  source.siblings.splice(source.index, 1);
  folder.children ||= [];
  folder.children.push(node);
  folder.expanded = true;
  notebook.updatedAt = new Date().toISOString();
  persistNotebook();
  renderTree();
}

function showMoveModal(id) {
  const node = findNode(id);
  if (!node) return;
  const options = [{ value: "", label: "Top level" }];
  function addFolders(nodes, depth) {
    for (const item of nodes) {
      if (item.type !== "folder" || item.id === id || containsNode(item, id)) continue;
      if (depth >= MAX_FOLDER_DEPTH) continue;
      options.push({ value: item.id, label: `${"— ".repeat(depth)}${item.name}` });
      addFolders(item.children || [], depth + 1);
    }
  }
  addFolders(notebook.root, 1);
  openModal("Move", [{ name: "destination", label: "Destination", tag: "select", value: "", options }], "Move", values => {
    const source = findParent(id);
    if (!source) return;
    const destinationSiblings = values.destination
      ? findNode(values.destination)?.children || []
      : notebook.root;
    if (hasSiblingName(destinationSiblings, node.name, id)) {
      toast(`A page or folder named "${node.name}" already exists in this location.`);
      return;
    }
    if (node.type === "folder" && values.destination) {
      const destination = findNode(values.destination);
      if (!destination || containsNode(node, destination.id) || getNodeDepth(destination.id) >= MAX_FOLDER_DEPTH) {
        toast(`Folders can only be nested ${MAX_FOLDER_DEPTH} levels deep.`);
        return;
      }
    }
    const [moved] = source.siblings.splice(source.index, 1);
    if (!values.destination) {
      notebook.root.push(moved);
    } else {
      const destination = findNode(values.destination);
      destination.children ||= [];
      destination.children.push(moved);
      destination.expanded = true;
    }
    persistNotebook();
    renderTree();
  });
}

async function openPage(id) {
  if (selectedId === id) return;
  if (dirty && autosaveEnabled) {
    try {
      await flushAutosave();
    } catch (error) {
      toast(error.message || "Could not save notebook.");
      return;
    }
  }
  if (dirty && !window.confirm("Discard unsaved changes and switch pages?")) {
    return;
  }
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  selectedId = id;
  dirty = false;
  undoStack = [];
  redoStack = [];
  persistLastLocation();
  renderTree();
  syncEditorToSelected();
}

function persistLastLocation() {
  if (!notebook) return;
  dbPut("meta", { key: LAST_NOTEBOOK_KEY, value: notebook.id });
  dbPut("meta", { key: `lastLocation:${notebook.id}`, value: selectedId });
}

async function persistNotebook(showSavedToast = false, savedMessage = "Notebook saved") {
  if (!notebook) return;
  notebook.updatedAt = new Date().toISOString();
  await dbPut("notebooks", notebook);
  notebooks = await dbGetAll("notebooks");
  if (showSavedToast) toast(savedMessage);
}

async function saveCurrent(successMessage = "Notebook saved") {
  if (!notebook || !selectedId) return;
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  const savedId = selectedId;
  const node = findNode(savedId);
  if (!node || node.type !== "page") return;
  migrateLegacyPage(node);
  while (selectedId === savedId) {
    const canvasState = snapshotCanvas();
    await persistNotebook();
    if (selectedId !== savedId) return;
    if (snapshotCanvas() !== canvasState) continue;
    dirty = false;
    els.saveButton.disabled = true;
    toast(successMessage);
    return;
  }
}

function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  if (!autosaveEnabled || !dirty) return;
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    if (autosaveEnabled && dirty) {
      saveCurrent("Auto-saved").catch(error => toast(error.message || "Could not save notebook."));
    }
  }, 3000);
}

async function flushAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  while (autosaveEnabled && dirty) {
    const node = findNode(selectedId);
    if (!node || node.type !== "page") return false;
    await saveCurrent("Auto-saved");
  }
  return !dirty;
}

function closeSaveMenu() {
  els.saveMenu.hidden = true;
  els.saveMenuButton.setAttribute("aria-expanded", "false");
}

function updateSaveButtonLabel() {
  els.saveButton.textContent = autosaveEnabled ? "Auto-save" : "Save";
  els.saveButton.title = autosaveEnabled ? "Save now" : "Save changes";
}

function toggleSaveMenu() {
  if (!els.saveMenu.hidden) {
    closeSaveMenu();
    return;
  }
  els.autosaveToggle.textContent = autosaveEnabled ? "Turn off auto-save" : "Turn on auto-save";
  els.saveMenu.hidden = false;
  els.saveMenuButton.setAttribute("aria-expanded", "true");
}

function setAutosaveEnabled(enabled) {
  if (enabled === autosaveEnabled) return;
  try {
    localStorage.setItem(AUTOSAVE_KEY, String(enabled));
  } catch (error) {
    toast(error.message || "Could not save auto-save preference.");
    return;
  }
  autosaveEnabled = enabled;
  updateSaveButtonLabel();
  if (enabled) {
    scheduleAutosave();
  } else {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
  closeSaveMenu();
}

function updateHistoryButtons() {
  els.undoButton.disabled = undoStack.length === 0;
  els.redoButton.disabled = redoStack.length === 0;
}

function pushUndo(value) {
  undoStack.push(value);
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
  updateHistoryButtons();
}

function undo() {
  if (!undoStack.length) return;
  const current = snapshotCanvas();
  const previous = undoStack.pop();
  redoStack.push(current);
  restoreCanvasSnapshot(previous);
  updateHistoryButtons();
}

function redo() {
  if (!redoStack.length) return;
  const current = snapshotCanvas();
  const next = redoStack.pop();
  undoStack.push(current);
  restoreCanvasSnapshot(next);
  updateHistoryButtons();
}

function escapeHtml(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function setZoom(next) {
  zoom = Math.max(60, Math.min(200, next));
  setCanvasZoom(zoom / 100);
  els.zoomLabel.textContent = `${zoom}%`;
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme;
  document.documentElement.dataset.theme = current === "dark" ? "light" : "dark";
}

function openNotebookMenu(pinned = false) {
  if (!pinned && notebookMenuPinned) return;
  if (notebookMenuActive && !els.contextMenu.hidden) {
    if (pinned) notebookMenuPinned = true;
    clearTimeout(notebookMenuCloseTimer);
    return;
  }
  closeContextMenu();
  const notebookItems = notebooks.map(item => ({
    label: item.name,
    className: "notebook-menu-item",
    handler: async () => {
      try {
        await openNotebook(item.id);
      } catch (error) {
        toast(error.message || "Could not open notebook.");
      }
    },
    current: item.id === notebook?.id
  }));
  const menuItems = [
    { label: "Create Notebook", handler: () => createNotebookModal() },
    { label: "Import Notebook", handler: () => importNotebook() },
    { label: "Export Notebook", handler: () => exportNotebook() },
    { label: "Storage & Backup", handler: () => toast("Notebook data stays in this browser. Export notebooks regularly because browser storage may be cleared or lost.") },
    { label: "Delete Notebook", handler: () => deleteNotebook(), className: "danger" }
  ];
  els.contextMenu.replaceChildren();
  const heading = document.createElement("div");
  heading.className = "context-menu-heading";
  heading.setAttribute("role", "presentation");
  heading.textContent = "Current Notebooks";
  els.contextMenu.append(heading);

  function appendMenuItem(item) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.label;
    if (item.className) button.className = item.className;
    if (item.current) {
      button.setAttribute("aria-current", "page");
      button.disabled = true;
    }
    button.addEventListener("click", () => {
      closeContextMenu();
      item.handler();
    });
    els.contextMenu.append(button);
  }

  notebookItems.forEach(appendMenuItem);
  const divider = document.createElement("div");
  divider.className = "context-menu-divider";
  divider.setAttribute("role", "separator");
  els.contextMenu.append(divider);
  menuItems.forEach(appendMenuItem);

  const rect = els.notebookMenuButton.getBoundingClientRect();
  els.contextMenu.hidden = false;
  els.contextMenu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - els.contextMenu.offsetWidth - 8))}px`;
  els.contextMenu.style.top = `${Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - els.contextMenu.offsetHeight - 8))}px`;
  notebookMenuActive = true;
  notebookMenuPinned = pinned;
}

function scheduleNotebookMenuClose() {
  if (notebookMenuPinned || !notebookMenuActive) return;
  clearTimeout(notebookMenuCloseTimer);
  notebookMenuCloseTimer = setTimeout(closeContextMenu, 120);
}

function createNotebookModal() {
  openModal("New Notebook", [{ name: "name", label: "Name", placeholder: "Notebook name" }], "Create", async values => {
    const name = values.name.trim();
    if (!name) return;
    if (dirty && !autosaveEnabled && !window.confirm("Discard unsaved changes and create a new notebook?")) return;
    const next = createNotebook(name);
    await dbPut("notebooks", next);
    notebooks = await dbGetAll("notebooks");
    await openNotebook(next.id, true);
  });
}

async function openNotebook(id, discardConfirmed = false) {
  if (dirty && autosaveEnabled) {
    const saved = await flushAutosave();
    if (!saved) return false;
  }
  if (dirty && !discardConfirmed && !window.confirm("Discard unsaved changes and switch notebooks?")) {
    return false;
  }
  const next = notebooks.find(item => item.id === id);
  if (!next) return false;
  notebook = clone(next);
  selectedId = await dbGet("meta", `lastLocation:${id}`).then(result => result?.value || null);
  if (!findNode(selectedId)) selectedId = null;
  if (!selectedId) selectedId = notebook.root.find(node => node.type === "page")?.id || null;
  dirty = false;
  undoStack = [];
  redoStack = [];
  els.notebookName.textContent = notebook.name;
  await dbPut("meta", { key: LAST_NOTEBOOK_KEY, value: id });
  migrateNotebookData();
  renderTree();
  syncEditorToSelected();
  return true;
}

async function deleteNotebook() {
  if (!notebook) return;
  if (!window.confirm(`Delete "${notebook.name}" from this device?`)) return;
  if (dirty && !window.confirm("Discard unsaved changes and delete the notebook?")) return;
  await dbDelete("notebooks", notebook.id);
  await dbDelete("meta", `lastLocation:${notebook.id}`);
  notebooks = await dbGetAll("notebooks");
  dirty = false;
  if (notebooks.length) await openNotebook(notebooks[0].id);
  else {
    const next = createNotebook("Untitled Notebook");
    await dbPut("notebooks", next);
    notebooks = [next];
    await openNotebook(next.id);
  }
}

async function exportNotebook() {
  if (!notebook) return;
  const exportData = {
    format: EXPORT_FORMAT,
    version: notebook.version || 1,
    exportedAt: new Date().toISOString(),
    notebook
  };
  const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
  const fileName = `${notebook.name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "notebook"}-v${notebook.version || 1}.noteorious.json`;
  if (typeof window.showSaveFilePicker === "function") {
    try {
      const fileHandle = await window.showSaveFilePicker({
        suggestedName: fileName,
        types: [{
          description: "NoteOrious notebook file",
          accept: { "application/json": [".noteorious.json", ".json"] }
        }]
      });
      const writable = await fileHandle.createWritable();
      await writable.write(blob);
      await writable.close();
      toast("Notebook exported");
    } catch (error) {
      if (error.name !== "AbortError") toast(error.message || "Could not export notebook.");
    }
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  URL.revokeObjectURL(url);
  toast("Notebook exported");
}

function importNotebook() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,.noteorious,.mynotebook";
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const supportedFormats = [EXPORT_FORMAT, LEGACY_EXPORT_FORMAT];
      if (!supportedFormats.includes(parsed.format) || !parsed.notebook) {
        throw new Error("This is not a supported NoteOrious or MyNotebook file.");
      }
      const isLegacyImport = parsed.format === LEGACY_EXPORT_FORMAT;
      const imported = parsed.notebook;
      if (!imported.id || !imported.name || !Array.isArray(imported.root)) throw new Error("The notebook file is invalid.");
      imported.version = parsed.version || imported.version || 1;
      const existing = notebooks.find(item => item.id === imported.id);
      const sameNameVersion = notebooks.find(item =>
        item.name === imported.name && (item.version || 1) === imported.version
      );
      if ((existing && existing.version === imported.version) || sameNameVersion) {
        toast(`Notebook version ${imported.version} is already present.`);
        return;
      }
      imported.id = existing ? imported.id : uid("notebook");
      imported.updatedAt = new Date().toISOString();
      await dbPut("notebooks", imported);
      notebooks = await dbGetAll("notebooks");
      toast(isLegacyImport
        ? "Legacy MyNotebook file imported. Export it again to convert it to NoteOrious format."
        : "Notebook imported");
      await openNotebook(imported.id);
    } catch (error) {
      toast(error.message || "Could not import notebook.");
    }
  });
  input.click();
}

els.modal.addEventListener("submit", event => {
  event.preventDefault();
  if (!modalSubmitHandler) return;
  const values = Object.fromEntries(new FormData(els.modal).entries());
  const handler = modalSubmitHandler;
  closeModal();
  Promise.resolve(handler(values)).catch(error => toast(error.message || "Could not complete the action."));
});
els.modalCancel.addEventListener("click", closeModal);
els.modalBackdrop.addEventListener("click", event => {
  if (event.target === els.modalBackdrop) closeModal();
});

document.addEventListener("click", event => {
  if (!els.contextMenu.contains(event.target) && !els.notebookMenuButton.contains(event.target)) closeContextMenu();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    closeContextMenu();
    closeModal();
    closeSaveMenu();
    selectedBlockId = null;
    els.canvas.querySelectorAll(".text-block").forEach(element => element.classList.remove("selected"));
  }
  const targetIsEditable = event.target?.isContentEditable || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
  if ((event.key === "Delete" || event.key === "Backspace") && selectedBlockId && !targetIsEditable) {
    event.preventDefault();
    deleteSelectedBlock();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    saveCurrent().catch(error => toast(error.message || "Could not save notebook."));
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z" && !event.shiftKey) {
    event.preventDefault();
    undo();
  }
  if ((event.ctrlKey || event.metaKey) && (event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey))) {
    event.preventDefault();
    redo();
  }
});

els.tree.addEventListener("contextmenu", event => {
  if (event.target === els.tree) {
    event.preventDefault();
    openContextMenu(event.clientX, event.clientY, null);
  }
});
els.notebookMenuButton.addEventListener("mouseenter", () => openNotebookMenu());
els.notebookMenuButton.addEventListener("mouseleave", scheduleNotebookMenuClose);
els.notebookMenuButton.addEventListener("click", () => openNotebookMenu(true));
els.newPageButton.addEventListener("click", () => createNode("page", null));
els.newFolderButton.addEventListener("click", () => createNode("folder", null));
els.collapseAllButton.addEventListener("click", () => setAllFoldersExpanded(false));
els.expandAllButton.addEventListener("click", () => setAllFoldersExpanded(true));
els.contextMenu.addEventListener("mouseenter", () => {
  if (notebookMenuActive) clearTimeout(notebookMenuCloseTimer);
});
els.contextMenu.addEventListener("mouseleave", scheduleNotebookMenuClose);
els.saveButton.addEventListener("click", () => {
  saveCurrent().catch(error => toast(error.message || "Could not save notebook."));
});
els.saveMenuButton.addEventListener("click", toggleSaveMenu);
els.autosaveToggle.addEventListener("click", () => setAutosaveEnabled(!autosaveEnabled));
document.addEventListener("click", event => {
  if (!els.saveControl.contains(event.target)) closeSaveMenu();
});
els.undoButton.addEventListener("click", undo);
els.redoButton.addEventListener("click", redo);
els.zoomOutButton.addEventListener("click", () => setZoom(zoom - 10));
els.zoomInButton.addEventListener("click", () => setZoom(zoom + 10));
els.themeButton.addEventListener("click", toggleTheme);
els.addTextButton.addEventListener("click", () => addTextBlock());
els.formatButtons.forEach(button => {
  button.addEventListener("pointerdown", event => {
    event.preventDefault();
  });
  button.addEventListener("click", () => {
    if (!selectedBlockId) return;
    const startSnapshot = snapshotCanvas();
    document.execCommand(button.dataset.format, false);
    if (startSnapshot !== snapshotCanvas()) {
      pushUndo(startSnapshot);
      markCanvasDirty();
    }
  });
});
els.canvas.addEventListener("dblclick", event => {
  if (event.target !== els.canvas) return;
  const canvasRect = els.canvas.getBoundingClientRect();
  const zoomScale = ensureCanvas(findNode(selectedId)).zoom || 1;
  addTextBlock(
    Math.round((event.clientX - canvasRect.left) / zoomScale),
    Math.round((event.clientY - canvasRect.top) / zoomScale)
  );
});

let resizing = false;
els.sidebarResizer.addEventListener("pointerdown", event => {
  resizing = true;
  els.sidebarResizer.setPointerCapture(event.pointerId);
});
els.sidebarResizer.addEventListener("pointermove", event => {
  if (!resizing) return;
  const width = Math.max(180, Math.min(520, event.clientX));
  document.documentElement.style.setProperty("--sidebar-width", `${width}px`);
  localStorage.setItem("sidebarWidth", String(width));
});
els.sidebarResizer.addEventListener("pointerup", () => { resizing = false; });

window.addEventListener("beforeunload", event => {
  if (!dirty) return;
  event.preventDefault();
  event.returnValue = "";
});

async function initialize() {
  setTheme();
  autosaveEnabled = localStorage.getItem(AUTOSAVE_KEY) !== "false";
  updateSaveButtonLabel();
  db = await openDatabase();
  notebooks = await dbGetAll("notebooks");
  if (!notebooks.length) {
    const initial = createNotebook("My Notebook");
    await dbPut("notebooks", initial);
    notebooks = [initial];
  }
  const last = await dbGet("meta", LAST_NOTEBOOK_KEY);
  await openNotebook(last?.value && notebooks.some(item => item.id === last.value) ? last.value : notebooks[0].id);

  const savedWidth = Number(localStorage.getItem("sidebarWidth"));
  if (savedWidth >= 180) document.documentElement.style.setProperty("--sidebar-width", `${Math.min(savedWidth, 520)}px`);

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
  }
}

initialize().catch(error => {
  toast(error.message || "Could not initialize NoteOrious.");
});
