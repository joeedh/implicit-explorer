import {
  Area,
  HotKey,
  KeyMap,
  NodeEditor,
  PanelFlags,
  RegionMode,
  buildGroupDesigner,
  addGroupMenuTemplate,
  addMenuItems,
  addNodeMenuTemplate,
  contextWrangler,
  createMenu,
  nodegraph,
  startMenu,
  type Container,
  type MenuTemplate,
  type PanelManager,
} from "../../pathux.js";
import type { Document } from "../../core/document/document.js";
import type { GraphFamily } from "../../core/document/families.js";
import { AppNode, familyAllows, nodeFamilyOf } from "../../graph/base.js";
import "../../graph/nodes/index.js";
import "../../core/ops/expr_ops.js";
import { boundarySocketTypes, FamilyDelegate } from "./family_delegate.js";
import { buildNodeProperties, nodePropertiesKey } from "./node_properties.js";
import { messagesForLevel, syncBadges, type LevelMessages } from "./node_badges.js";
import { getRenderer } from "../../render/renderer.js";
import { UI_FACE, themeVars } from "../../theme/theme.js";

export interface GraphBinding {
  graph: nodegraph.Graph;
  /** Datapath of the graph; graph ops and their undo resolve it on every run. */
  path: string;
}

/**
 * Shared base of the implicit and shader graph editors: a path.ux NodeEditor bound to one
 * of the document's graphs. It re-binds whenever the document or the graph's path
 * changes (load, undo, a different material), keeps adds to the editor's family, and
 * shows the selected node in a properties panel.
 */
export abstract class GraphEditor extends NodeEditor {
  abstract readonly family: GraphFamily;

  /** The graph this editor shows in doc, or undefined when there's none. */
  abstract bindingFor(doc: Document): GraphBinding | undefined;

  private boundDoc: Document | undefined;
  private boundPath: string | undefined;
  private propsPanel: Container | undefined;
  private propsKey = "";
  private lastPointer: [number, number] = [0, 0];
  private cleanup: (() => void)[] = [];
  private designerRoot: HTMLDivElement | undefined;
  private designerKey = "";
  /** Set when the view should frame the graph once it has a size (a new graph, not a loaded view). */
  private needsFrame = false;
  private messagesKey = "";
  private level: LevelMessages = { byNode: new Map(), general: [] };
  private generalLabel: HTMLElement | undefined;

  /** simple.AppState asks every area class for its datapaths; the graph is reached through the document. */
  static defineAPI(_api: unknown, strct: unknown) {
    return strct;
  }

  push_ctx_active() {
    contextWrangler.updateLastRef(this.constructor, this as unknown as Area);
    contextWrangler.push(this.constructor, this as unknown as Area);
  }

  pop_ctx_active() {
    contextWrangler.pop(this.constructor, this as unknown as Area);
  }

  override init() {
    const state = window._appstate;

    // before super.init(), which builds the frames of an editor that was copied
    this.view.lazyEditors = true;
    this.view.delegate = new FamilyDelegate(this.view.delegate, this.family, () => state.document.groups);
    this.view.nodeItems = () => this.addItems();
    this.view.socketTypes = boundarySocketTypes(this.family);
    super.init();
    // a copied editor's panel was built before the view had a context
    this.designerKey = "";

    const add = this.headerRow.menu("Add", []);
    add.template = () => this.addTemplate((typeName) => void this.view.addNodeAt(typeName), (ref) => void this.view.addGroupAt(ref));
    add.description = "Add a node, or an instance of a group, at the center of the view";

    const frame = this.headerRow.button("Frame all", () => this.frameAll());
    frame.description = "Pan and zoom to show every node (Home)";
    this.generalLabel = this.headerRow.label("");
    this.generalLabel.style.marginLeft = "8px";
    this.generalLabel.style.color = "rgb(232, 176, 64)";

    this.keymap = new KeyMap([
      ...this.view.hotkeys(),
      new HotKey("A", ["shift"], () => this.openAddMenu(this.lastPointer), "Add Node"),
      new HotKey("Home", [], () => this.frameAll(), "Frame All"),
    ]) as unknown as typeof this.keymap;

    // a refusal is about the last edit, so the next press clears it
    this.view.addEventListener("pointerdown", () => (this.view.lastRefusal = undefined), { capture: true });
    this.view.addEventListener("pointermove", (e: PointerEvent) => {
      const r = this.view.panzoom.getBoundingClientRect();
      this.lastPointer = [e.clientX - r.x, e.clientY - r.y];
    });
    this.view.addEventListener("contextmenu", (e: MouseEvent) => {
      // node frames handle their own right-click
      if (e.composedPath().some((el) => (el as HTMLElement).tagName?.toLowerCase() === "nodeframe-x")) {
        return;
      }
      e.preventDefault();
      const r = this.view.panzoom.getBoundingClientRect();
      this.openAddMenu([e.clientX - r.x, e.clientY - r.y]);
    });

    this.cleanup.push(
      state.addSettleSource(() => this.view.pendingResolve),
      state.onGraphChanged(() => this.view.syncGraph()),
      state.onOpened(() => this.showAll())
    );
    this.syncBinding();
  }

  override remove() {
    for (const f of this.cleanup) {
      f();
    }
    this.cleanup.length = 0;
    super.remove();
  }

  override update() {
    super.update();
    this.syncBinding();
    this.syncMessages();
    this.syncProperties();
    this.syncDesigner();
    if (this.needsFrame && this.view.panzoom?.getBoundingClientRect().width > 0) {
      this.needsFrame = false;
      this.frameAll();
      // the frames size themselves after their first layout; frame again once they have
      requestAnimationFrame(() => requestAnimationFrame(() => this.frameAll()));
    }
  }

  /** For another document: its nodes may have the ids of the old one's selected ones. */
  private showAll() {
    this.view.selection.clear();
    this.view.linkSelection.clear();
    this.needsFrame = true;
  }

  /** Points the view at the current document's graph when the document or path changed. */
  private syncBinding() {
    const doc = window._appstate?.document;
    if (doc === undefined || this.view === undefined) {
      return;
    }
    const binding = this.bindingFor(doc);
    if (binding === undefined) {
      if (this.boundPath !== "") {
        this.view.setGraph(undefined, "");
        this.boundPath = "";
      }
      return;
    }

    if (binding.path !== this.boundPath) {
      // the first bind keeps the view state a loaded file restored
      const first = this.boundPath === undefined;
      const state = this.view.getViewState();
      this.view.setGraph(binding.graph, binding.path);
      const fresh = state.zoom === 1 && state.pan[0] === 0 && state.pan[1] === 0;
      if (first && !fresh) {
        this.view.setViewState(state);
      } else {
        this.needsFrame = true;
      }
    } else if (binding.graph !== this.view.rootGraph) {
      this.view.refreshGraph(binding.graph);
    }
    this.boundDoc = doc;
    this.boundPath = binding.path;
  }

  /** The node types and group definitions this editor's Add menus offer. */
  private addTemplate(onNode: (typeName: string) => void, onGroup: (ref: string) => void): MenuTemplate {
    const doc = window._appstate.document;
    const template: MenuTemplate = [...addNodeMenuTemplate(onNode, this.addItems())];
    const refs = doc.groups.entries.filter((e) => e.family === this.family).map((e) => e.ref);
    if (refs.length > 0) {
      const groups = createMenu(this.ctx, "Group", addGroupMenuTemplate(refs, onGroup));
      groups.tooltip = "Add an instance of a group saved in this file";
      template.push(groups);
    }
    return template;
  }

  /** The node types that the Add menus and Replace… offer on the level on screen. */
  private addItems() {
    const inGroup = this.view.currentLevel().kind !== "root";
    return addMenuItems().filter((item) => {
      const cls = nodegraph.getNodeClass(item.typeName) as unknown as typeof AppNode | undefined;
      if (cls === undefined || !cls.listed || !familyAllows(nodeFamilyOf(cls), this.family)) {
        return false;
      }
      return !(inGroup && cls.outputOf !== undefined);
    });
  }

  /** Opens the searchable add menu at a point local to the view's canvas. */
  openAddMenu(local: readonly [number, number]) {
    if (this.ctx.screen === undefined) {
      return;
    }
    const at = () => this.view.panzoom.transform.unproject(local);
    const menu = createMenu(
      this.ctx,
      "Add",
      this.addTemplate(
        (typeName) => void this.view.addNodeAt(typeName, at()),
        (ref) => void this.view.addGroupAt(ref, at())
      )
    );
    menu.closeOnMouseUp = false;
    const r = this.view.panzoom.getBoundingClientRect();
    startMenu(menu, r.x + local[0], r.y + local[1], true);
  }

  override definePanels(panels: PanelManager) {
    panels.panel({
      id: "properties",
      title: "Node",
      dock: "left",
      flags: PanelFlags.NO_CLOSE,
      minSize: [220, undefined],
      build: (container) => {
        this.propsPanel = container as Container;
        this.propsKey = "";
        this.syncProperties();
      },
    });
    panels.panel({
      id: "group_designer",
      title: "Group",
      dock: "right",
      minSize: [220, undefined],
      build: (container) => {
        const root = document.createElement("div");
        root.style.font = `13px ${UI_FACE}`;
        root.style.color = themeVars.text;
        root.style.padding = "4px";
        this.designerRoot = root;
        this.designerKey = "";
        container.shadow.appendChild(root);
        this.syncDesigner();
      },
    });
    // the designer only matters inside a group definition, so it starts as a collapsed rail
    panels.setEdgeMode("right", RegionMode.RAIL);
    panels.regions.right.railCollapsed = true;
    panels.setEdgeSize("left", 230);
  }

  /**
   * The group designer edits the definition on screen and shows a hint elsewhere. It
   * re-renders when the level or the definition's boundary changes.
   */
  private syncDesigner() {
    const root = this.designerRoot;
    if (root === undefined || this.view === undefined) {
      return;
    }
    const level = this.view.currentLevel();
    const def = level.kind === "definition" ? level.def : undefined;
    const key =
      def === undefined
        ? level.kind
        : `${this.view.currentGraphPath}|${Object.keys(def.inputs).join()}|${Object.keys(def.outputs).join()}|${def.exposed.length}`;
    if (key === this.designerKey) {
      return;
    }
    this.designerKey = key;
    if (def === undefined) {
      root.textContent = "To edit a group's sockets and settings, select it and press Tab to open its definition.";
      return;
    }
    buildGroupDesigner(root, {
      ctx: this.view.graphContext,
      def,
      graphPath: this.view.currentGraphPath,
      delegate: this.view.delegate,
      onChanged: () => this.view.syncGraph(),
      socketTypes: this.view.socketTypes,
      errorColor: this.view.getDefault("ErrorColor") as string,
    });
  }

  /** Pans and zooms so every node on the current level is in view. */
  frameAll() {
    const graph = this.view.currentGraph;
    const rect = this.view.panzoom?.getBoundingClientRect();
    if (graph === undefined || rect === undefined || rect.width === 0 || graph.nodes.length === 0) {
      return;
    }
    // frames grow to fit their rows, so measure them rather than trusting node.size
    const t = this.view.panzoom.transform;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const n of graph.nodes) {
      const fr = this.view.frames.get(n.id)?.getBoundingClientRect();
      const w = fr !== undefined && fr.width > 0 ? fr.width / t.scale : n.size[0];
      const h = fr !== undefined && fr.height > 0 ? fr.height / t.scale : n.size[1];
      x0 = Math.min(x0, n.pos[0]);
      y0 = Math.min(y0, n.pos[1]);
      x1 = Math.max(x1, n.pos[0] + w);
      y1 = Math.max(y1, n.pos[1] + h);
    }
    const margin = 40;
    const fit = Math.min(1, (rect.width - margin * 2) / (x1 - x0), (rect.height - margin * 2) / (y1 - y0));
    const scale = Math.max(fit, t.minScale);
    const pan: [number, number] = [rect.width / 2 - ((x0 + x1) / 2) * scale, rect.height / 2 - ((y0 + y1) / 2) * scale];
    this.view.panzoom.setTransform(scale, pan);
  }

  /**
   * Puts the compiler's messages on the frames of the current level. They're re-sorted
   * after each compile or level change. The header shows the reason when the last edit was
   * refused, and otherwise the messages about no node. The badges are re-checked on every update, because
   * path.ux can rebuild a frame.
   */
  private syncMessages() {
    const view = this.view;
    const graph = view?.currentGraph;
    const root = view?.rootGraph;
    if (graph === undefined || root === undefined) {
      return;
    }
    const scene = getRenderer().scene;
    const refusal = view.lastRefusal;
    const key = `${scene.compileSerial}|${view.currentGraphPath}|${refusal ?? ""}`;
    if (key !== this.messagesKey) {
      this.messagesKey = key;
      this.level = messagesForLevel(scene.messages(), graph, root);
      const general = this.level.general;
      if (this.generalLabel !== undefined && refusal !== undefined) {
        this.generalLabel.textContent = refusal;
        this.generalLabel.title = "The last edit wasn't made, for this reason";
        this.generalLabel.style.color = "rgb(232, 176, 64)";
      } else if (this.generalLabel !== undefined) {
        this.generalLabel.textContent = general.length > 0 ? general[0].message + (general.length > 1 ? ` (and ${general.length - 1} more)` : "") : "";
        this.generalLabel.title = general.map((m) => m.message).join("\n");
        this.generalLabel.style.color = general.some((m) => !m.warning) ? "rgb(232, 92, 74)" : "rgb(232, 176, 64)";
      }
    }
    syncBadges(view.frames as unknown as ReadonlyMap<nodegraph.GraphId, HTMLElement & { shadow: ShadowRoot }>, this.level);
  }

  /** Rebuilds the properties panel when the selected node (or what it shows) changes. */
  private syncProperties() {
    const panel = this.propsPanel;
    if (panel === undefined || this.view === undefined) {
      return;
    }
    const graph = this.view.currentGraph;
    const ids = [...this.view.selection];
    const node = ids.length === 1 ? graph?.nodeIdMap.get(ids[0]) : undefined;
    const sig = node !== undefined ? nodePropertiesKey(node) : "";
    const messages = node !== undefined ? (this.level.byNode.get(node.id) ?? []) : [];
    const key = `${this.view.currentGraphPath}|${ids.join(",")}|${sig}|${graph === undefined}|${messages.map((m) => m.message).join("|")}`;
    if (key === this.propsKey) {
      return;
    }
    this.propsKey = key;
    panel.clear();
    buildNodeProperties(panel, {
      graph,
      graphPath: this.view.currentGraphPath,
      node,
      selectedCount: ids.length,
      messages,
      editable: graph?.structuralEditsRefused() === undefined,
    });
  }
}
