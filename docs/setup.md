# Development setup

## Requirements

- Node 24 or newer, and pnpm. The repo uses pnpm 12; path.ux pins pnpm 10.30.3 for its own
  install.
- A GPU with WebGPU support. NW.js 0.115 (Chromium 152) runs WebGPU on Windows without any
  flags.

## First-time setup

```sh
git submodule update --init --recursive   # path.ux and its nested path-controller submodule
pnpm --dir extern/path.ux install         # path.ux's own deps; it resolves nstructjs from here
pnpm install
```

- The path.ux install downloads Electron and an NW.js SDK of its own, and pnpm switches to
  10.30.3 for that directory.
- `pnpm-workspace.yaml` allows the `nw` and `esbuild` postinstall scripts. pnpm 12 ignores
  `pnpm.onlyBuiltDependencies` in `package.json`, so without this file the NW.js binary is
  never downloaded.

## Commands

| Command | What it does |
|---|---|
| `pnpm build` | Bundles `src/main.ts` into `dist/app.js` with esbuild |
| `pnpm watch` | Rebuilds on change |
| `pnpm typecheck` | `tsc --noEmit` (TypeScript 7.0.2, the native compiler). This also checks the path.ux sources we import. |
| `pnpm lint` | lintrix over `src` and `tests` |
| `pnpm test` | Runs Vitest |
| `pnpm check` | Typecheck, lint and test together |
| `pnpm launch` | Builds, then runs the app under NW.js with CDP on a random port |
| `pnpm cdp …` | The CDP client; see below |

## Driving the app over CDP

`pnpm launch` prints the PID and CDP port, and stays attached until the app exits.

- It uses one persistent Chromium profile per worktree, under
  `%LOCALAPPDATA%\implicit-explorer\`.
- `--instance=NAME` uses a named profile of its own, so two copies can run at once.
  `--ephemeral`, or a bare `--instance`, uses a throwaway profile that's deleted on exit.
- `--webgpu=swiftshader` renders WebGPU on the CPU.
- `--scale1` ignores the Windows display scaling, for screenshots that match pixel for pixel. On a
  high-DPI screen it makes everything tiny.
- `pnpm launch --instance=NAME` passes the flags on. `node nwjs/launch.mjs` takes the same ones,
  without building first.

```sh
node tools/cdp.mjs eval "_appstate.screen.sareas.length"
node tools/cdp.mjs shot out.png
node tools/cdp.mjs logs
```

- `tools/cdp.mjs` reads the port from the profile's `DevToolsActivePort`, so you don't need
  to pass `--port`. With `--instance`, pass the port that the launcher printed, or the profile
  with `--profile`.
- `logs` follows the console until it's stopped, so don't use it in a script that has to end.
- The launcher never passes `--remote-allow-origins=*`, because that flag would let any web
  page drive CDP and run Node code.

## lintrix engines

- **WASM fallback.** Without a native `lintrix.exe` on PATH, lintrix runs its WASM build. It
  is slower and skips the type-aware rules.
- **Native engine.** For type-aware linting, put a native `lintrix.exe` on PATH. You can
  build one from https://github.com/joeedh/fastlint. It needs `tsc` 7.0.2 reachable; the
  repo's `node_modules/.bin/tsc` is that version.
- **Engine config cache.** The CLI writes `.lintrix.native.json` beside the config. It is
  gitignored.

## Tests

- Vitest runs in the node environment.
- Codegen tests import `extern/path.ux/scripts/graph` directly, which is headless. The full
  path.ux barrel needs a DOM.
- `vitest.config.ts` lowers path.ux's `accessor` fields with esbuild, because Vite's oxc
  transform emits them verbatim and Node can't parse them.
