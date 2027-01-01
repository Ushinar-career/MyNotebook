"use strict";

const DB_NAME = "mynotebook-db";
const DB_VERSION = 2;
const LAST_NOTEBOOK_KEY = "lastNotebookId";
const AUTOSAVE_KEY = "autosaveEnabled";
const MAX_FOLDER_DEPTH = 3;
const CANVAS_GRID_SIZE = 20;

const els = {
  sidebar: document.querySelector("#sidebar"),
  sidebarResizer: document.querySelector("#sidebarResizer"),
  notebookMenuButton: document.querySelector("#notebookMenuButton"),
  notebookName: document.querySelector("#notebookName"),
  sidebarMenuButton: document.querySelector("#sidebarMenuButton"),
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
    version: 2,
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
    x: Number.isFinite(options.x) ? options.x : 160,
    y: Number.isFinite(options.y) ? options.y : 120,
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
  notebook.version = 2;
  function visit(nodes) {
    for (const node of nodes) {
      migrateLegacyPage(node);
      if (node.children) visit(node.children);
    }
  }
  visit(notebook.root);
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
      block.x = snapCanvasValue(canvasX - pointerOffsetX);
      block.y = snapCanvasValue(canvasY - pointerOffsetY);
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
  }

  function autoScroll() {
    if (!canvasInteraction) return;
    const edgeSize = 48;
    const maxSpeed = 18;
    const distanceToRight = viewportRect.right - pointerX;
    const distanceToBottom = viewportRect.bottom - pointerY;
    if (distanceToRight < edgeSize && distanceToRight >= 0) {
      els.canvasViewport.scrollLeft += maxSpeed * (1 - distanceToRight / edgeSize);
    }
    if (distanceToBottom < edgeSize && distanceToBottom >= 0) {
      els.canvasViewport.scrollTop += maxSpeed * (1 - distanceToBottom / edgeSize);
    }
    if ((distanceToRight < edgeSize && distanceToRight >= 0) ||
        (distanceToBottom < edgeSize && distanceToBottom >= 0)) {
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
  autoScrollFrame = requestAnimationFrame(autoScroll);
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
  if (!notebook.root.length) {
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
          node.expanded = !node.expanded;
          renderTree();
        });
      } else {
        collapse.className = "collapse";
      }

      const icon = document.createElement("span");
      icon.className = node.type === "folder" ? "folder-icon" : "page-icon";
      icon.textContent = node.type === "folder" ? "▱" : "◧";

      const label = document.createElement("span");
      label.className = "tree-label";
      label.textContent = node.name;

      row.append(collapse, icon, label);
      row.addEventListener("click", () => {
        if (node.type === "folder") {
          if (node.children?.length) {
            node.expanded = !node.expanded;
            renderTree();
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
      els.tree.append(row);

      if (node.type === "folder" && node.expanded) appendNodes(node.children, depth + 1);
    }
  }

  appendNodes(notebook.root, 0);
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
      ["New Folder", () => createNode("folder", null)]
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

function openSidebarMenu(pinned = false) {
  if (!pinned && notebookMenuPinned) return;
  const rect = els.sidebarMenuButton.getBoundingClientRect();
  openContextMenu(rect.right - 190, rect.bottom + 4, null);
  notebookMenuActive = true;
  notebookMenuPinned = pinned;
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
  openModal(`Create ${type}`, [{ name: "name", label: "Name", placeholder: `New ${type}` }], "Create", async values => {
    const name = values.name.trim();
    if (!name) return;
    const node = type === "page"
      ? { id: uid("page"), type: "page", name, canvas: { width: 1600, height: 1000, zoom: 1, blocks: [] } }
      : { id: uid("folder"), type: "folder", name, expanded: true, children: [] };
    if (parentId) {
      const parent = findNode(parentId);
      if (parent?.children) parent.children.push(node);
    } else {
      notebook.root.push(node);
    }
    notebook.updatedAt = new Date().toISOString();
    if (type === "page") {
      selectedId = node.id;
      dirty = false;
      undoStack = [];
      redoStack = [];
    }
    await persistNotebook(autosaveEnabled, "Auto-saved");
    renderTree();
    syncEditorToSelected();
  });
}

function renameNode(id) {
  const node = findNode(id);
  if (!node) return;
  openModal("Rename", [{ name: "name", label: "Name", value: node.name }], "Rename", values => {
    const name = values.name.trim();
    if (!name) return;
    node.name = name;
    notebook.updatedAt = new Date().toISOString();
    persistNotebook();
    renderTree();
    syncEditorToSelected();
  });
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
  source.siblings.splice(source.index, 1);
  let targetIndex = target.siblings.findIndex(item => item.id === targetId);
  if (source.siblings === target.siblings && source.index < targetIndex) targetIndex -= 1;
  target.siblings.splice(targetIndex, 0, node);
  persistNotebook();
  renderTree();
}

function moveNodeToFolder(sourceId, folderId) {
  if (sourceId === folderId) return;
  const node = findNode(sourceId);
  const folder = findNode(folderId);
  if (!node || folder?.type !== "folder") return;
  if (containsNode(node, folderId)) return;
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
  const menuItems = [["Create Notebook", () => createNotebookModal()],
    ["Open Notebook", () => showNotebookPicker()],
    ["Import Notebook", () => importNotebook()],
    ["Export Notebook", () => exportNotebook()],
    ["Storage & Backup", () => toast("Notebook data stays in this browser. Export notebooks regularly because browser storage may be cleared or lost.")],
    ["Delete Notebook", () => deleteNotebook(), "danger"]];
  els.contextMenu.replaceChildren();
  for (const [label, handler, className] of menuItems) {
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
  const rect = els.notebookMenuButton.getBoundingClientRect();
  els.contextMenu.style.left = `${Math.min(rect.left, window.innerWidth - 210)}px`;
  els.contextMenu.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 300)}px`;
  els.contextMenu.hidden = false;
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

async function showNotebookPicker() {
  if (!notebooks.length) {
    toast("No notebooks are available.");
    return;
  }
  const options = notebooks.map(item => ({ value: item.id, label: item.name }));
  openModal("Open Notebook", [], "Open", async values => {
    await openNotebook(values.notebook);
  });
  const label = document.createElement("label");
  label.id = "notebookPickerLabel";
  label.htmlFor = "notebookPickerButton";
  label.textContent = "Notebook";
  const picker = createNotebookPicker(options, notebook?.id || options[0].value);
  els.modalFields.append(label, picker);
  requestAnimationFrame(() => picker.querySelector("button")?.focus());
}

function createNotebookPicker(options, selectedId) {
  const picker = document.createElement("div");
  picker.className = "notebook-picker";

  const value = document.createElement("input");
  value.type = "hidden";
  value.name = "notebook";
  value.value = selectedId;

  const trigger = document.createElement("button");
  trigger.id = "notebookPickerButton";
  trigger.type = "button";
  trigger.className = "notebook-picker-trigger";
  trigger.setAttribute("aria-haspopup", "listbox");

  const list = document.createElement("div");
  list.id = uid("notebook-options");
  list.className = "notebook-picker-options";
  list.hidden = true;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-labelledby", "notebookPickerLabel");
  trigger.setAttribute("aria-controls", list.id);

  const optionElements = options.map(option => {
    const element = document.createElement("div");
    element.className = "notebook-picker-option";
    element.setAttribute("role", "option");
    element.tabIndex = -1;
    element.textContent = option.label;
    element.dataset.value = option.value;
    list.append(element);
    return element;
  });

  let isOpen = false;
  let isPinned = false;
  let closeTimer = null;

  function setOpen(open) {
    isOpen = open;
    list.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
  }

  function focusSelectedOption() {
    (optionElements.find(option => option.dataset.value === value.value) || optionElements[0])?.focus();
  }

  function selectOption(option) {
    value.value = option.dataset.value;
    trigger.textContent = option.textContent;
    for (const item of optionElements) {
      item.setAttribute("aria-selected", String(item === option));
    }
    isPinned = false;
    setOpen(false);
    trigger.focus();
  }

  trigger.textContent = optionElements.find(option => option.dataset.value === selectedId)?.textContent || options[0].label;
  trigger.setAttribute("aria-expanded", "false");
  optionElements.forEach(option => {
    option.setAttribute("aria-selected", String(option.dataset.value === selectedId));
    option.addEventListener("click", () => selectOption(option));
  });

  picker.append(value, trigger, list);
  picker.addEventListener("mouseenter", () => {
    clearTimeout(closeTimer);
    if (!isPinned) setOpen(true);
  });
  picker.addEventListener("mouseleave", () => {
    if (isPinned) return;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => setOpen(false), 120);
  });
  trigger.addEventListener("click", () => {
    if (isOpen && isPinned) {
      isPinned = false;
      setOpen(false);
      return;
    }
    isPinned = true;
    setOpen(true);
    requestAnimationFrame(focusSelectedOption);
  });
  trigger.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      isPinned = true;
      setOpen(true);
      focusSelectedOption();
    } else if (event.key === "Escape" && isOpen) {
      event.preventDefault();
      isPinned = false;
      setOpen(false);
    }
  });
  list.addEventListener("keydown", event => {
    const index = optionElements.indexOf(event.target);
    let nextIndex = index;
    if (event.key === "ArrowDown") nextIndex = (index + 1) % optionElements.length;
    else if (event.key === "ArrowUp") nextIndex = (index - 1 + optionElements.length) % optionElements.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = optionElements.length - 1;
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectOption(optionElements[index]);
      return;
    } else if (event.key === "Escape") {
      event.preventDefault();
      isPinned = false;
      setOpen(false);
      trigger.focus();
      return;
    } else {
      return;
    }
    event.preventDefault();
    optionElements[nextIndex].focus();
  });

  return picker;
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

function exportNotebook() {
  if (!notebook) return;
  const exportData = {
    format: "MyNotebook",
    version: notebook.version || 1,
    exportedAt: new Date().toISOString(),
    notebook
  };
  const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${notebook.name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "notebook"}-v${notebook.version || 1}.mynotebook.json`;
  anchor.click();
  URL.revokeObjectURL(url);
  toast("Notebook exported");
}

function importNotebook() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,.mynotebook";
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed.format !== "MyNotebook" || !parsed.notebook) throw new Error("This is not a MyNotebook file.");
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
      toast("Notebook imported");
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
  if (!els.contextMenu.contains(event.target) && !els.notebookMenuButton.contains(event.target) && !els.sidebarMenuButton.contains(event.target)) closeContextMenu();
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
els.sidebarMenuButton.addEventListener("mouseenter", () => openSidebarMenu());
els.sidebarMenuButton.addEventListener("mouseleave", scheduleNotebookMenuClose);
els.sidebarMenuButton.addEventListener("click", () => openSidebarMenu(true));
els.notebookMenuButton.addEventListener("mouseenter", () => openNotebookMenu());
els.notebookMenuButton.addEventListener("mouseleave", scheduleNotebookMenuClose);
els.notebookMenuButton.addEventListener("click", () => openNotebookMenu(true));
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
  toast(error.message || "Could not initialize MyNotebook.");
});
