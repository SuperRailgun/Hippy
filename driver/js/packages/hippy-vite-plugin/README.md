# @hippy/vite-plugin

Build Hippy native business bundles with Vite 8 instead of webpack.

> Status: evaluation. The package is `private` and not published; it is consumed from the repo by
> `driver/js/examples/hippy-react-demo`.

```js
// hippy.config.mjs
export default {
  root: import.meta.dirname,
  framework: 'react',          // 'react' | 'vue' | 'vue-next'
  entry: 'src/main.js',
  platforms: ['android', 'ios', 'ohos'],
};
```

```js
import { buildHippy } from '@hippy/vite-plugin';
import config from './hippy.config.mjs';

await buildHippy(config);
```

```js
import { createHippyDevServer } from '@hippy/vite-plugin/dev';

const server = await createHippyDevServer({ ...config, platform: 'android', port: 38989 });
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

### Child bundles

Rolldown emits only `es`, `cjs`, `iife` and `umd`. Of those only `es` and `cjs` support code
splitting, and neither is loadable by the engines; there is no `system` or `amd` output to fall back
on. So each dynamic import becomes its own IIFE bundle that publishes its namespace on a global
registry, fetched through `global.dynamicLoad`. `webpackChunkName` and `customChunkPath` magic
comments still drive naming, so application sources need no edits.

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

**Live reload works; module-level HMR does not, and cannot yet.**

The dev server speaks the `{type, data}` message shape `@hippy/debug-server-next` already uses with
webpack-dev-server (`invalid` / `hash` / `ok` / `still-ok` / `errors`), and the injected client
reloads with `Hippy.bridge.callNative('DevMenu', 'reload')` — the same call
`webpack-dev-server/client-src/utils/apply-reload.js` makes, and the only reload primitive native
offers. Rebuilds are hashed, so an edit that does not change the bundle reports `still-ok` instead of
restarting the app.

True HMR is blocked upstream. webpack can hot-swap a module because its output keeps a runtime module
registry (`__webpack_require__` over `installedModules`), so replacing one factory and re-running it
is meaningful. Rolldown scope-hoists a bundle into a single flat scope — there is nothing to replace.

Rolldown does ship the right foundation: `rolldown/experimental` exports `dev()` / `DevEngine`, with a
`DevRuntime` module registry and an update shape of
`{type: 'Patch', code, sourcemap, changedIds, seq} | {type: 'FullReload'} | {type: 'Noop'}`, plus
client bookkeeping (`registerClient`, `notifyPayloadDelivered`). Driving it against this project's
entry does build and does fire `onHmrUpdates` on a file change. But as of rolldown 1.2.1 the emitted
bundle contains no dev runtime for either `iife` or `es` output, and every update comes back
`{type: 'Noop'}` — the pipeline is plumbed but not reachable from the public API.

When that lands, it slots in as another entry in `src/dev/strategies.js` beside `live-reload`;
the transport, the client and the file serving do not have to change. What would still need building
on top of it is delivery of a patch over the socket instead of a file, and a react-refresh
equivalent (`rolldown/experimental` already exports `viteReactRefreshWrapperPlugin`).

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
| `sourcemap` / `minify` | by mode | |
| `configure` | — | last-chance hook over the generated Vite config |

## Tests

```bash
npm test
```

Covers the CSS compilation against the real parser, the Vue template transforms, the platform target
and asset policy, an end-to-end build evaluated in a Hippy-shaped `vm` context, and the dev server
driven over a real WebSocket.

## Not covered

- `.vue` single-file components for `@hippy/vue` (Vue 2). `@hippy/vue-loader` is a webpack loader
  with no Vite equivalent; the `vue` preset covers render-function and plain-JS entries.
- Hermes `.hbc` compilation. It is a post-build step over the finished JS and does not depend on the
  bundler, but it is not wired up here.
- Vite 8 requires Node `^20.19.0 || >=22.12.0`, while `frontend_build_tests.yml` still runs Node 16
  and 17.
- Application modules shared between the business bundle and a child bundle are duplicated; only
  `vendor` packages are shared across bundles.
