# Building this demo's native bundles with Vite 8

An opt-in Vite 8 pipeline for `hippy-react-demo`, running alongside the existing webpack 4 configs
in `scripts/`. Nothing about the webpack path changes, so the two can be compared directly.

```bash
npm run vite:build      # vendor + index + child bundles for android, ios, ohos -> dist-vite/
npm run vite:verify     # run every built bundle through an emulated Hippy engine
npm run vite:dev        # serve and watch, reloading the app on change
npm run vite:dev:hmr    # same, but patching changed modules in place
```

The machinery lives in [`@hippy/vite-plugin`](../../../../packages/hippy-vite-plugin); its README
covers how each webpack piece is replaced, why native accepts the output at all, source maps, and
the state of HMR. This file is the demo-specific configuration and the measurements.

```js
// hippy.config.mjs
export default {
  root: demoDir,
  framework: 'react',
  entry: pkg.main,
  platforms: ['android', 'ios', 'ohos'],
  alias: resolveAliases(),   // prefer the locally built @hippy/react, as the webpack configs do
};
```

## Measured results

Full builds of vendor + business + 2 child bundles for android, ios and ohos, on Node 22:

| | webpack 4 | Vite 8 |
| --- | --- | --- |
| wall clock | 7814 ms | 618 ms |
| incremental rebuild (`vite:dev`) | n/a | ~130 ms |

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

Main bundles total 4.9% smaller. Child bundles are ~600 bytes larger each, because a standalone IIFE
carries its own interop preamble instead of sharing the host bundle's runtime.

Downlevelling matches exactly. Parsing every artifact with `acorn` at successive `ecmaVersion` values
gives the same lowest passing version for both pipelines:

| artifact | webpack | Vite 8 |
| --- | --- | --- |
| `android/vendor`, `ohos/vendor` | ES2016 | ES2016 |
| `android/index`, `ohos/index` | ES2017 | ES2017 |
| `ios/vendor`, `ios/index` | ES2015 | ES2015 |
| `android_hermes/*` | ES2015 | ES2015 |

One deliberate difference: on OpenHarmony the Vite build emits every image as a file rather than
inlining small ones, because a `data:` URL is validated as a local path by `HippyImageAdapter` and
crashes with `ENAMETOOLONG`.

## How the output is verified

`verify-bundle.mjs` emulates the native contract rather than inspecting the output. It builds a `vm`
context with no `window`/`document`, reuses the real core JS from `driver/js/lib`
(`global/Others.js`, `global/Platform.js`, `global/Event.js`) so the globals are the production ones,
and stubs only what is C++ in production — `Hippy.SceneBuilder`, the bridge, `dynamicLoad`. Then it
evaluates vendor, evaluates index, calls `global.__loadInstance__`, and inspects what reached the
renderer. `verify-all.mjs` runs it over both pipelines.

All six combinations (webpack and Vite × android, ios, ohos) behave identically:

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

`verify-sourcemap.mjs` checks that mappings survive the two plugins that rewrite code after Vite has
produced it, by resolving specific generated positions back to their source:

```bash
node ./scripts/vite/build.mjs android --sourcemap
node ./scripts/vite/verify-sourcemap.mjs dist-vite/android/index.android.js
```

```
  PASS  escaped non-ASCII string maps back  -- src/externals/DyanmicImport/index.jsx:96
  PASS  rewritten dynamic import maps back  -- src/externals/DyanmicImport/index.jsx:47
  PASS  untouched code maps back  -- src/main.js:4
  PASS  all referenced sources exist on disk  -- 67 sources
  PASS  map embeds sourcesContent  -- 67 entries
```

## Development

`npm run vite:dev` builds `dist-vite/android/index.bundle`, serves it with its source map over HTTP,
and holds a WebSocket the device reconnects to. On a source change it rebuilds (~130 ms) and, if the
output actually changed, tells the app to reload.

`npm run vite:dev:hmr` uses the `rolldown-hmr` strategy instead: an edit produces a patch for just
the changed module, pushed over the same socket and applied in place, so app state survives. That
path bypasses Vite and drives Rolldown's dev engine directly — see the package README for why, and
for what it costs.

Point the device at `http://<host>:38989/index.bundle`. `@hippy/debug-server-next`'s `hippy-debug`
mode — bundle serving plus the Chrome DevTools Protocol bridge — is bundler-agnostic and can serve
this output instead if you want the debugger. Its `hippy-dev` mode cannot: it drives a webpack
compiler directly.
