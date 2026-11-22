import { nodegraph } from "../../pathux_core.js";
import { counterpart, type NodeMessage } from "../../graph/codegen/index.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

/**
 * The node on `level` that stands for `node`, a node the compiler saw. That may be a copy
 * inside a group instance, or inside an instance nested in a definition. The walk goes
 * breadth-first through each node's definition counterpart and its owning group node, so
 * at the root it finds the outermost instance, and in a definition the definition's own
 * node.
 */
export function visibleNode(node: Node, level: Graph): Node | undefined {
  const seen = new Set<Node>();
  const queue: Node[] = [node];
  while (queue.length > 0) {
    const n = queue.shift()!;
    if (seen.has(n) || seen.size > 256) {
      continue;
    }
    seen.add(n);
    if (n.graph === level) {
      return n;
    }
    const c = counterpart(n);
    if (c !== undefined) {
      queue.push(c);
    }
    const owner = n.graph?.groupOwner;
    if (owner !== undefined) {
      queue.push(owner);
    }
  }
  return undefined;
}

export interface LevelMessages {
  /** Messages per visible node id, deduped. */
  byNode: Map<nodegraph.GraphId, NodeMessage[]>;
  /** Messages about the graph as a whole, or whose node isn't on this level's graph. */
  general: NodeMessage[];
}

/**
 * Sorts messages onto the nodes of one level. A message for a node of another root graph
 * (another material, say) isn't this editor's, so it's dropped; one with no node at all is
 * general.
 */
export function messagesForLevel(messages: readonly NodeMessage[], level: Graph, root: Graph): LevelMessages {
  const byNode = new Map<nodegraph.GraphId, NodeMessage[]>();
  const general: NodeMessage[] = [];
  for (const m of messages) {
    if (m.node === undefined) {
      general.push(m);
      continue;
    }
    const target = visibleNode(m.node, level);
    if (target === undefined) {
      if (visibleNode(m.node, root) !== undefined) {
        general.push(m);
      }
      continue;
    }
    const list = byNode.get(target.id) ?? [];
    if (!list.some((x) => x.message === m.message)) {
      list.push(m);
    }
    byNode.set(target.id, list);
  }
  return { byNode, general };
}

const BADGE_ID = "implicit-node-badge";
const keys = new WeakMap<HTMLElement, string>();

/**
 * Shows a dot at the right of each frame's header: red for an error, amber for a warning,
 * with the messages as its tooltip. It lives in the frame's shadow root, since path.ux
 * rewrites the header's text; a frame path.ux rebuilt gets its badge back on the next sync.
 */
export function syncBadges(frames: ReadonlyMap<nodegraph.GraphId, HTMLElement & { shadow: ShadowRoot }>, level: LevelMessages) {
  for (const [id, frame] of frames) {
    const list = level.byNode.get(id) ?? [];
    const error = list.some((m) => !m.warning);
    const key = list.length === 0 ? "" : `${error}|${list.map((m) => m.message).join("\n")}`;
    const existing = frame.shadow.getElementById(BADGE_ID) as HTMLElement | null;
    if (keys.get(frame) === key && (key === "") === (existing === null)) {
      continue;
    }
    keys.set(frame, key);
    if (key === "") {
      existing?.remove();
      continue;
    }
    const badge = existing ?? document.createElement("div");
    badge.id = BADGE_ID;
    badge.style.cssText =
      "position: absolute; top: 6px; right: 6px; width: 10px; height: 10px; border-radius: 50%; " +
      "z-index: 2; cursor: help; box-shadow: 0 0 0 2px rgba(0, 0, 0, 0.35);";
    badge.style.background = error ? "rgb(232, 92, 74)" : "rgb(232, 176, 64)";
    badge.title = list.map((m) => (m.warning ? `Warning: ${m.message}` : m.message)).join("\n");
    if (existing === null) {
      frame.shadow.appendChild(badge);
    }
  }
}
