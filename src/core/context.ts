import type { ContextLike, DataAPI, DataStruct, ToolStack } from "../pathux_core.js";
import { structMember } from "./api_util.js";
import { Document } from "./document/document.js";
import type { AppState } from "./app.js";

/**
 * App context. simple.AppState wraps this class into a path.ux Context, adding
 * `screen`, `api`, `toolstack` and friends; getters here expose app data to the
 * data API and to tools.
 */
export class AppContext {
  get state(): AppState {
    return window._appstate;
  }

  get document(): Document {
    return window._appstate.document;
  }

  get renderSettings() {
    return window._appstate.document.renderSettings;
  }

  /*
   * Undo runs with a locked copy of the context. Snapshot undo replaces the Document, so a
   * locked context must read the live one rather than keep the one it was locked with.
   */
  document_save() {
    return 0;
  }

  document_load(): Document {
    return window._appstate.document;
  }

  renderSettings_save() {
    return 0;
  }

  renderSettings_load() {
    return window._appstate.document.renderSettings;
  }

  static defineAPI(api: DataAPI, strct: DataStruct) {
    structMember(strct, "document", "document", "Document", Document.defineAPI(api), "The open file's data");
    return strct;
  }
}

/** The context type tools and widgets see once path.ux has wrapped AppContext. */
export type AppToolContext = ContextLike<AppState, ToolStack> & AppContext;
