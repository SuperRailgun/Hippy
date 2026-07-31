# @hippy/vite-plugin

Build Hippy native business bundles with Vite 8 instead of webpack.

> Status: evaluation. The package is `private` and not published; it is consumed from the repo by
> `driver/js/examples/hippy-react-demo` and `driver/js/examples/hippy-vue-next-demo`.

Written in TypeScript; `npm run build` emits `dist/` with declarations.

```ts
// hippy.config.ts
import type { HippyOptions } from '@hippy/vite-plugin';

export default {
  root: import.meta.dirname,
  framework: 'react',          // 'react' | 'vue' | 'vue-next'
  entry: 'src/main.js',
  platforms: ['android', 'ios', 'ohos'],
  // Extract modules the business bundle and its child bundles both use.
  split: { modules: ['src/shared/util.ts'] },
} satisfies HippyOptions;
```

```js
import { buildHippy } from '@hippy/vite-plugin';
import config from './hippy.config.mjs';

await buildHippy(config);
```

```js
import { createHippyDevServer } from '@hippy/vite-plugin/dev';

const server = await createHippyDevServer({
  ...config,
  platform: 'android',
  port: 38989,
  strategy: 'rolldown-hmr',   // or 'live-reload'
});
await server.rebuild({ initial: true });
server.watch();
```

## Why a bundle can be built at all

Native never sees a bundler. `Scope::RunScript` evaluates each bundle as a **classic script** in
**one shared global scope**, then `Scope::LoadInstance` calls `global.__loadInstance__`. Nothing in
`framework/**`, `driver/js/src/**` or `driver/js/lib/**` mentions `__webpack_require__`,
`webpackJsonp`, `hippyReactBase` or a DLL manifest — those only ever appear inside bundled JS.

The contract is therefore small:

1. No ESM syntax in the output.
2. Reach the global object. There is no `window`, `self` or `globalThis`; `(0, eval)("this")` is an
   indirect eval and returns the real global even from strict-mode code.
3. Call `Hippy.register(appName, entry)` before native triggers `__loadInstance__`.
4. If the app is split, evaluate the shared half first.
5. Load extra bundles through `global.dynamicLoad(uri, callback)`, resolving relative paths against
   `global.__HIPPYCURDIR__`.

## What replaces each webpack piece

| webpack | here |
| --- | --- |
| `DllPlugin` / `DllReferencePlugin` + `vendor-manifest.json` | `writeVendorEntry` / `hippyVendorReference` |
| `@hippy/vue-css-loader` | `hippyCss` |
| `url-loader` | `hippyAssets` |
| `unicode-loader` | `hippyUnicodeEscape` |
| `@hippy/hippy-dynamic-import-plugin` | `hippyDynamicImport` + `writeChunkEntry` |
| `babel-loader` + `@babel/preset-env` | `build.target` per platform |
| entry array (`['regenerator-runtime', main]`) | `prelude` |
| `output.globalObject: '(0, eval)("this")'` | emitted by the plugins |

### The vendor split without DllPlugin

`DllPlugin` writes a manifest mapping every module path in the vendor bundle to a numeric id, and
`DllReferencePlugin` rewires the business bundle's imports to that table.

Here the split is at **package granularity**. The vendor bundle publishes each shared package on one
global registry:

```js
(0,eval)("this")["hippyReactBase"] = { ["@hippy/react"]: …, ["react"]: … };
```

and the business bundle declares those specifiers `external`, mapping each to its slot:

```js
})((0,eval)("this")["hippyReactBase"]["@hippy/react"], (0,eval)("this")["hippyReactBase"]["react"]);
```

No manifest to keep in sync. The trade-off is that the shared set is explicit (`vendor`) rather than
"whatever `scripts/vendor.js` happened to pull in".

ESM imports of those externals are rewritten by Rolldown through `output.globals`. CommonJS
dependencies that still do `require("@hippy/vue-next")` after the CJS interop wrapper are rewritten
by `hippyRewriteCjsRequires` into the same registry lookup — native has no `require`.

### Styles

Hippy has no stylesheet. `@hippy/vue` and `@hippy/vue-next` read a parsed rule AST from
`global.__HIPPY_VUE_STYLES__` and match it against the node tree themselves, so `hippyCss` compiles
every stylesheet into that AST at build time and pushes it onto the global.

It runs as two plugins. `hippy:css-imports` (`pre`) rewrites `import "./a.css"` into
`import __style_0 from "./a.css?inline&hippy"` and appends the injection call; `hippy:css-compile`
(`post`) turns the marked module into the AST. The second half must be `post`: Vite's own CSS plugin
is what applies PostCSS and the preprocessors, and transforming ahead of it leaves Vite to wrap our
JSON as if it were a stylesheet.

Parsing uses `@hippy/vue-next-style-parser` — the same parser the runtime uses — so build and
runtime cannot disagree about a selector or a colour. Note that this parser resolves `px` at build
time (`width: 100px` becomes `100`).

### Child bundles and splitting

Rolldown emits only `es`, `cjs`, `iife` and `umd`. Of those only `es` and `cjs` support code
splitting, and neither is loadable by the engines; there is no `system` or `amd` output to fall back
on. So each dynamic import becomes its own IIFE bundle that publishes its namespace on a global
registry, fetched through `global.dynamicLoad`. `webpackChunkName` and `customChunkPath` magic
comments still drive naming, so application sources need no edits.

Standalone child bundles would normally mean a module used by both the business bundle and a child
gets compiled into each. `split` removes that duplication by generalising the vendor mechanism:
vendor sharing declares a bare specifier `external` and maps it to a registry slot, and Rolldown
applies the same matching to absolute module paths, so an arbitrary project module can be shared the
same way.

```ts
split: { modules: ['src/shared/util.ts'] }
```

builds `shared.<platform>.js` before the business bundle, and both it and every child bundle read
from `hippyShared` instead of carrying their own copy. Modules are published under their
project-relative path, so no absolute path is baked into the output.

The set is declared rather than inferred. Inferring it would mean building twice -- once to discover
the overlap, once to act on it -- and the split would shift whenever an unrelated import changed,
which is the churn that made webpack's DLL manifest awkward to live with.

Load order is vendor, shared, business, then children on demand.

### Platform quirks encoded in the package

- **OpenHarmony never inlines assets.** A `data:` URL reaching an image component is validated as a
  local file path by `HippyImageAdapter`, which fails with `ENAMETOOLONG` and takes the app down.
  `assetsInlineLimit` is capped to `0` there regardless of what the project asked for.
- **Hermes downlevels further** (`chrome41` vs `chrome57`), because it has no ES6 class support.
- **iOS targets `safari8`**, matching the webpack configs' `@babel/preset-env` target of `ios: 8`.

## Source maps

`sourcemap` defaults to on in development and off in production. Two plugins rewrite code after Vite
has produced it, and both carry mappings forward with `magic-string`.

`hippyUnicodeEscape` is the awkward one. It has to run in `generateBundle` rather than `renderChunk`
for two independent reasons:

- Rolldown 1.2.x — the version Vite 8.2 depends on — **ignores a `renderChunk` return value in
  library mode**, whatever `enforce` the plugin declares. Mutating `chunk.code` in `generateBundle`
  is the only edit that survives.
- The minifier normalises string literals, so a `\u70b9` produced before it runs is turned straight
  back into the original character.

Running that late means the chunk's map is already final, so the escape map is composed onto it by
hand with `@ampproject/remapping`; each escape widens a line by five columns, and without this every
mapping after it on that line would point five columns short.

## HMR

Two dev strategies, chosen with `strategy`:

| | `live-reload` (default) | `rolldown-hmr` |
| --- | --- | --- |
| on change | rebuilds, restarts the app | patches the changed module in place |
| state | lost | kept |
| built by | Vite | Rolldown directly |
| output | same as production | registry-based dev bundle |

Both speak the `{type, data}` message shape `@hippy/debug-server-next` already uses with
webpack-dev-server (`invalid` / `hash` / `ok` / `still-ok` / `errors`), plus `hmr:patch` and
`hmr:reload`. Reloading is `Hippy.bridge.callNative('DevMenu', 'reload')` -- the same call
`webpack-dev-server/client-src/utils/apply-reload.js` makes, and the only reload primitive native
offers.

### How module-level HMR is possible

Vite's build output is scope-hoisted into one flat scope, so there is no module to replace at
runtime, and Vite exposes no way to reach the dev engine underneath. `rolldown/experimental`'s
`dev()` does, so the HMR path bypasses Vite and passes the Hippy plugins to Rolldown directly. The
trade is that Vite's own pipeline -- its CSS plugin, its asset handling -- does not run on that
path, so it is development-only; production still builds through Vite.

Three things had to line up:

1. **`experimental.devMode`** makes Rolldown emit a bundle whose modules are registered with a
   runtime object rather than hoisted. Undocumented, and the switch that makes any of this work.
2. **`devMode.implement`** takes the runtime as source text. The default one is browser-only --
   `document.createElement('script')`, `crypto.randomUUID()`, `location.reload()`, a hardcoded
   `ws://localhost:3000` -- so `src/dev/hippy-runtime.ts` keeps Rolldown's module-graph half and
   replaces only the transport.
3. **The client id.** The engine keys its record of what each client already has on an id supplied
   through `registerClient`. The default runtime invents a UUID the server never learns, so the
   engine treats every client as unknown and returns `{type: 'Noop'}` — which is what makes this
   look impossible from the outside. Owning the runtime means owning the id.

A patch is a classic script calling `__rolldown_runtime__.registerGraph(...)` and
`registerFactory(...)`, so the device applies it with an indirect `eval`, in the global scope where
the runtime lives. If that throws, the client falls back to a full reload.

### Still missing

React Fast Refresh. `import.meta.hot.accept` is wired, so a module that accepts its own updates is
re-executed, but React component state is only preserved with a refresh boundary. Rolldown exports
`viteReactRefreshWrapperPlugin`, which is the likely path.

## Options

| option | default | notes |
| --- | --- | --- |
| `root` | — | required |
| `entry` | — | required, relative to `root` |
| `framework` | — | `react` \| `vue` \| `vue-next`; supplies the defaults below |
| `platforms` | `['android','ios','ohos']` | may carry an engine suffix, e.g. `android_hermes` |
| `outDir` | `dist-vite` | |
| `vendor` / `vendorGlobal` | from preset | shared packages and their registry name |
| `targets` | from platform | per-platform build target overrides |
| `assetsInlineLimit` | `8192` | capped per platform |
| `bundleName` | `index.bundle` in dev | otherwise `index.<platform>.js` |
| `base` | `''` | URL prefix for hosted child bundles |
| `prelude` | from preset | polyfills imported before the entry |
| `css` | from preset | `true`, `false`, or `{ filter, transformCss }` |
| `postcss` | — | passed through to Vite |
| `plugins` | `[]` | extra Vite plugins |
| `split` | — | `{ modules, globalName? }`; extract modules shared with child bundles |
| `sourcemap` / `minify` | by mode | |
| `configure` | — | last-chance hook over the generated Vite config |

Dev server only:

| option | default | notes |
| --- | --- | --- |
| `strategy` | `live-reload` | or `rolldown-hmr` |
| `host` / `port` | `127.0.0.1` / `38989` | |
| `platform` | `android` | one platform per server |

## Tests

```bash
npm test          # node:test, running the TypeScript sources through Node's type stripping
npm run typecheck
npm run build     # emits dist/ with declarations
```

27 tests covering CSS compilation against the real parser, the Vue template transforms, the platform
target and asset policy, an end-to-end build evaluated in a Hippy-shaped `vm` context, the dev
server driven over a real WebSocket, splitting (that the shared module lands in exactly one bundle
and that the pieces still link at runtime), and HMR (that an edit produces a patch naming the changed
module, carrying the new code, and shaped as a classic script).

## Not covered

- React Fast Refresh on the HMR path; see above.
- `.vue` single-file components for `@hippy/vue` (Vue 2). `@hippy/vue-loader` is a webpack loader
  with no Vite equivalent; the `vue` preset covers render-function and plain-JS entries.
- Hermes `.hbc` compilation. It is a post-build step over the finished JS and does not depend on the
  bundler, but it is not wired up here.
- Vite 8 requires Node `^20.19.0 || >=22.12.0`, while `frontend_build_tests.yml` still runs Node 16
  and 17.
- `experimental.devMode` is undocumented and unstable. The HMR strategy checks the runtime's shape
  on load and fails with an explicit message if Rolldown changes it, rather than emitting a bundle
  that breaks on device.
