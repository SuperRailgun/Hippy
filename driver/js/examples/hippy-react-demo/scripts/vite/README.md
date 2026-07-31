# Building Hippy native bundles with Vite 8

A proof of concept that replaces webpack 4 with Vite 8 for the **native business bundle** of
`hippy-react-demo`. It runs alongside the existing `scripts/hippy-webpack.*.js` configs — nothing
about the webpack path changes, so the two can be compared directly.

```bash
npm run vite:build      # vendor + index + child bundles for android, ios, ohos -> dist-vite/
npm run vite:verify     # run every built bundle through an emulated Hippy engine
npm run vite:dev        # rebuild android on every change under src/
```

## Why this is possible at all

Native never sees a bundler. `Scope::RunScript` evaluates each bundle as a **classic script** in a
**single shared global scope**, and `Scope::LoadInstance` then calls `global.__loadInstance__`.
There is no reference to `__webpack_require__`, `webpackJsonp`, `hippyReactBase` or a DLL manifest
anywhere in `framework/**`, `driver/js/src/**` or `driver/js/lib/**`.

So the actual contract a bundle must satisfy is small:

1. No ESM syntax in the output — the engines expose neither `import` nor `export`.
2. Reach the global object. There is no `window`, `self` or `globalThis`; Hippy publishes `global`,
   and `(0, eval)("this")` reaches the same object from strict-mode code.
3. Call `Hippy.register(appName, entry)` before native triggers `__loadInstance__`.
4. If the app is split, evaluate the shared half first — the halves link through global state.
5. Load extra bundles through `global.dynamicLoad(uri, callback)`, resolving relative paths
   against `global.__HIPPYCURDIR__`.

Everything webpack contributes beyond that is replaceable.

## What replaces each webpack piece

| webpack | Vite 8 replacement |
| --- | --- |
| `DllPlugin` / `DllReferencePlugin` + `vendor-manifest.json` | `writeVendorEntry` / `hippyVendorReference` in `hippy-vite-plugin.mjs` |
| `output.globalObject: '(0, eval)("this")'` | same expression, emitted by the plugins |
| `babel-loader` + `@babel/preset-env` | `build.target` (oxc/esbuild) per platform |
| `url-loader` (limit 8192 + `file-loader` fallback) | `hippyAssets` |
| `unicode-loader` | `hippyUnicodeEscape` |
| `@hippy/hippy-dynamic-import-plugin` | `hippyDynamicImport` + `writeChunkEntry` |
| `CaseSensitivePathsPlugin` | not needed; Vite resolution is case sensitive |
| `--openssl-legacy-provider` shim (`env-polyfill.js`) | not needed |

### The vendor split without DllPlugin

`DllPlugin` writes a manifest mapping every *module path* in the vendor bundle to a numeric module
id, and `DllReferencePlugin` rewires the business bundle's imports to that table. It is precise but
it couples the two builds through a generated file.

The Vite version splits at **package granularity** instead. The vendor bundle publishes each shared
package on one global registry:

```js
(0,eval)("this")["hippyReactBase"] = {
  ["@hippy/react"]: dist_exports,
  ["react"]: import_react
};
```

and the business bundle declares those same specifiers `external`, mapping each to its slot:

```js
})((0, eval)("this")["hippyReactBase"]["@hippy/react"], (0, eval)("this")["hippyReactBase"]["react"]);
```

There is no manifest to keep in sync. The trade-off is that the shared set is now explicit —
`VENDOR_MODULES` in `hippy-vite.config.mjs` — rather than "whatever `scripts/vendor.js` happened to
pull in".

### Child bundles

Rolldown (which Vite 8 bundles with) emits only `es`, `cjs`, `iife` and `umd`. Of those, only `es`
and `cjs` support code splitting, and neither is loadable by the engines. There is no `system` or
`amd` output, so Rollup's usual escape hatch for "code-split classic script" is unavailable.

Each dynamic import therefore becomes its own IIFE bundle that registers its namespace on a global
registry, fetched through `global.dynamicLoad`. `webpackChunkName` and `customChunkPath` magic
comments still drive the chunk name and remote path, so application sources need no edits.

## Measured results

Full builds of vendor + business + 2 child bundles for android, ios and ohos, on Node 22:

| | webpack 4 | Vite 8 |
| --- | --- | --- |
| wall clock | 7814 ms | 618 ms |
| incremental rebuild | n/a (this PoC) | ~130 ms |

Artifact sizes:

| artifact | webpack | Vite 8 | delta |
| --- | --- | --- | --- |
| `android/vendor.android.js` | 174 289 | 175 248 | +0.6% |
| `android/index.android.js` | 156 585 | 153 157 | −2.2% |
| `ios/vendor.ios.js` | 186 869 | 176 693 | −5.4% |
| `ios/index.ios.js` | 192 249 | 156 441 | −18.6% |
| `ohos/vendor.ohos.js` | 174 407 | 175 366 | +0.5% |
| `ohos/index.ohos.js` | 156 582 | 153 154 | −2.2% |
| `*/asyncComponent*.js` | ~580 | ~1 190 | +104% |
| `assets/` | 66 920 | 66 920 | 0% |

Main bundles total 4.9% smaller. Child bundles are ~600 bytes larger each, because a standalone
IIFE carries its own interop preamble instead of sharing the host bundle's runtime.

Downlevelling matches exactly. Parsing every artifact with `acorn` at successive `ecmaVersion`
values gives the same lowest passing version for both pipelines:

| artifact | webpack | Vite 8 |
| --- | --- | --- |
| `android/vendor`, `ohos/vendor` | ES2016 | ES2016 |
| `android/index`, `ohos/index` | ES2017 | ES2017 |
| `ios/vendor`, `ios/index` | ES2015 | ES2015 |
| `android_hermes/vendor`, `android_hermes/index` | ES2015 | ES2015 |

## How the output is verified

`verify-bundle.mjs` emulates the native contract rather than inspecting the output. It builds a
`vm` context with no `window`/`document`, reuses the real core JS from `driver/js/lib`
(`global/Others.js`, `global/Platform.js`, `global/Event.js`) so the globals are the production
ones, and stubs only what is C++ in production — `Hippy.SceneBuilder`, the bridge, `dynamicLoad`.
Then it evaluates vendor, evaluates index, calls `global.__loadInstance__`, and inspects what
reached the renderer.

Both pipelines produce identical behaviour on all three platforms:

```
  PASS  vendor bundle evaluates
  PASS  vendor publishes the shared registry
  PASS  business bundle evaluates
  PASS  business bundle registers the app
  PASS  native loadInstance renders a scene
  PASS  scene builder received nodes
  PASS  child bundles load via dynamicLoad (2)
  -- SceneBuilder instances: 1, nodes created: 83, native calls: 1
  -- node types rendered: View, Text, ListView, ListViewItem, Image
```

## What is not covered

- **HMR and react-refresh.** `@hippy/debug-server-next`'s `hippy-dev` mode is webpack-specific: it
  drives a webpack compiler and injects `@hippy/hippy-hmr-plugin` and
  `@hippy/hippy-react-refresh-webpack-plugin`. `hippy-debug` (bundle serving plus the CDP bridge) is
  bundler-agnostic and works with this output, so `vite:dev` plus `hippy-debug` gives fast rebuilds
  and remote debugging but reloads instead of hot-patching. Closing this gap means a Vite-side HMR
  client that speaks debug-server-next's protocol.
- **Vue demos.** `hippy-vue-demo` and `hippy-vue-next-demo` depend on `@hippy/vue-loader` and
  `@hippy/vue-css-loader`, which are webpack loaders. Vue 3 could use `@vitejs/plugin-vue`, but the
  Hippy CSS-to-style transform needs a Vite plugin wrapper, and `@hippy/vue` (Vue 2) has no Vite
  equivalent of its SFC loader.
- **Hermes bytecode.** The `android_hermes` target builds and downlevels to the same ES2015 as the
  webpack path, but `hermesc` could not run in this environment (its prebuilt Linux binary needs
  `libicuuc.so.60`), so `.hbc` compilation is untested. It is a post-build step over the finished
  JS file and does not depend on the bundler.
- **Node version.** Vite 8 requires Node `^20.19.0 || >=22.12.0`, while `.github/workflows/
  frontend_build_tests.yml` still runs Node 16 and 17.
- **Cross-bundle module sharing.** Application modules used by both the business bundle and a child
  bundle get duplicated. Only packages listed in `VENDOR_MODULES` are shared.
