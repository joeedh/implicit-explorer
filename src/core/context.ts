import { simple, type DataAPI, type DataStruct } from "../pathux.js";
import type { AppState } from "./app.js";

/**
 * App context. simple.AppState wraps this class into a path.ux Context, adding
 * `screen`, `api`, `toolstack` and friends; getters here expose app data to the
 * data API and to tools.
 */
export class AppContext {
  get state(): AppState {
    return window._appstate as unknown as AppState;
  }

  static defineAPI(_api: DataAPI, strct: DataStruct) {
    return strct;
  }
}

export type AppContextLike = AppContext & { api: DataAPI };

export const findEditor = simple.Editor.findEditor;
