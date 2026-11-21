/// <reference path="../extern/path.ux/scripts/global.d.ts" />
/// <reference types="@webgpu/types" />

import type { AppState } from "./core/app.js";

declare global {
  interface Window {
    _appstate: AppState;
  }
  var _appstate: AppState;
}
