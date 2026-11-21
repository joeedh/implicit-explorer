import { simple, UIBase, PanelFlags, type PanelManager } from "../pathux.js";

/**
 * CLAUDENOTE: phase 1 placeholder for the node-graph editors. Phase 3 replaces the
 * subclasses with path.ux NodeEditor subclasses; this base only proves the layout and
 * the dock-panel frame.
 */
export abstract class PlaceholderGraphEditor extends simple.Editor {
  abstract readonly blurb: string;

  definePanels(panels: PanelManager) {
    panels.panel({
      id: "properties",
      title: "Properties",
      dock: "left",
      flags: PanelFlags.NO_CLOSE,
      minSize: [180, undefined],
      build: (c) => {
        c.label("Node properties appear here.");
      },
    });
    panels.panel({
      id: "library",
      title: "Add",
      dock: "right",
      minSize: [160, undefined],
      build: (c) => {
        c.label("Node library appears here.");
      },
    });
  }

  init() {
    super.init();
    const center = this.makePanels(this.container);
    center.label(this.blurb);
  }

  copy() {
    const cls = this.constructor as unknown as { define(): { tagname: string } };
    return UIBase.createElement(cls.define().tagname);
  }
}
