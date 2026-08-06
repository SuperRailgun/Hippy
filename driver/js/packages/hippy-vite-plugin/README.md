# @hippy/vite-plugin

Build Hippy native business bundles with Vite 8 instead of webpack.

> Status: evaluation. The package is `private` and not published; it is consumed from the repo by
> `driver/js/examples/hippy-react-demo` and `driver/js/examples/hippy-vue-next-demo`.

Written in TypeScript; `npm run build` emits `dist/` with declarations.

An app is configured by an ordinary `vite.config.ts`:

```ts
import { hippy, HIPPY_VUE_COMPILER_OPTIONS } from '@hippy/vite-plugin';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

export default defineConfig({
  server: { host: '192.168.1.20', ws: { host: '192.168.1.20' } },
  plugins: [
    vue({ template: { compilerOptions: HIPPY_VUE_COMPILER_OPTIONS } }),
    hippy({
      framework: 'vue-next',
      entry: 'src/main-native.ts',
      bundleName: 'Demo',
      build: { platforms: ['android', 'ios', 'ohos'] },
    }),
  ],
});
```

`vite` then serves a device; point it at `http://<host>:<port>/index.bundle`.

Production is a separate command, because native loads a vendor bundle, then the business bundle,
then child bundles on demand — several passes rather than the one `vite build` runs. It reads the
same config, so aliases, `define` and plugins are declared once:

```js
import { hippyBuild } from '@hippy/vite-plugin';

const { results } = await hippyBuild({ root: import.meta.dirname });
```

`buildHippy(options)` is the lower-level entry point for a project that would rather pass options
directly than keep a Vite config.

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
every stylesheet into that AST and pushes it onto the global. **Development and production run the
same two passes**, so a style reaches the device the same way either side of a release.

`hippy:css-imports` rewrites `import "./a.css"` into `import "./a.css?inline&hippy"`;
`hippy:css-compile` turns the marked module into one that hands the AST to the runtime, shaped after
Vite's own dev CSS module — insert on execution, `import.meta.hot.accept()`, and dispose on prune.
`import.meta.hot` is `undefined` in a build, so the HMR half is dead code there and one module
serves both.

Both passes are `post`, for different reasons:

- **Marking** must see the framework plugins' output. A `.vue` file has no import statements of its
  own — `@vitejs/plugin-vue` is what emits `import "./a.vue?vue&type=style&…"` — so marking ahead of
  it would leave every component's styling to Vite's browser CSS pipeline, which on a device means a
  CSS asset nothing ever loads. Rewriting the specifier this late is still early enough: a module's
  imports are resolved once its transforms have run.
- **Compiling** must see Vite's, since that is what applies PostCSS and the preprocessors.
  Transforming ahead of it leaves Vite to wrap our JSON as if it were a stylesheet.

`hippyAssertCompiledCss` fails the build on any stylesheet that still carries Vite's
`__vite__updateStyle` call, rather than shipping a `document.createElement("style")` to an engine
with no DOM.

### Tailwind

Three things stand between Tailwind and a device. `hippy-vue-next-demo` wires up all of them, and
is the place to look for a working configuration.

```ts
hippy({ framework: 'vue-next', entry: 'src/main-native.ts', tailwind: true })
```

**Tailwind 3 only.** Version 4 builds its output out of `@layer`, `@property` and `@theme`, none of
which the runtime's style parser reads.

**Which utilities exist.** Most of Tailwind describes a document: floats, grid, cursors, filters,
scroll behaviour. A utility for something the engine cannot do is not merely inert — it is a rule
the runtime's selector matcher walks on every node for nothing. `hippyTailwindPreset()` turns off
every core plugin with no native equivalent, and `hippyTailwindUtilities` adds back the three
display/position utilities native does accept plus `line-clamp`, which native spells
`numberOfLines`:

```js
// tailwind.config.cjs
const plugin = require('tailwindcss/plugin');
const { hippyTailwindPreset, hippyTailwindUtilities } = require('@hippy/vite-plugin');

module.exports = {
  presets: [hippyTailwindPreset()],
  plugins: [plugin(hippyTailwindUtilities)],
  content: ['./src/**/*.{vue,js,ts,jsx,tsx}'],
};
```

**Class names.** Tailwind spells its utilities with characters no engine outside a browser accepts
in a class: `w-[100px]`, `hover:bg-red-500`, `text-black/50`. The runtime matches the selector
strings from the compiled rule AST against a node's `class` attribute, so both sides have to agree
on a spelling. That is what [`weapp-tailwindcss`](https://github.com/sonofmagic/weapp-tailwindcss)
was written to do for the mini-program engines, and it is reused rather than reimplemented — install
it alongside (`npm i -D weapp-tailwindcss`). Under Tailwind 4, pass the stylesheets that pull
Tailwind in, or it cannot know which utilities exist:

```ts
tailwind: { context: { cssEntries: [path.resolve('src/app.css')] } }
```

The rename runs in two places, and the order is the whole difficulty. The selectors are renamed by
`hippyCss`'s `transformCss` hook, immediately before the stylesheet is parsed. The class strings in
the code are renamed over the **finished chunk**: a bundler resolves modules in parallel, so a
`transform` would rewrite a component before the stylesheet naming its classes had been seen.

**Shorthands and variables.** Tailwind's output is built out of custom properties and shorthand
declarations, and the runtime's parser has neither a cascade nor a shorthand — `border: 1px solid
red` reaches native as one opaque string. `hippyPostcssPlugins()` is the chain that fixes that, in
the order it has to run in:

```ts
css: {
  postcss: { plugins: [tailwindcss(), ...(await hippyPostcssPlugins())] },
}
```

| step | why |
| --- | --- |
| `hippyEmptyCssVars` | Tailwind declares its variables empty (`--tw-shadow: ;`); `postcss-css-variables` drops those rather than substituting them |
| `postcss-css-variables` | the runtime resolves no `var()` |
| `postcss-color-rgb` | its colour parser reads only the comma-separated `rgb()` form |
| `hippyRemoveImportant` | there is no cascade on the device to override |
| `hippyExpandShorthand` | `flex`, `margin`, `padding`, `border`, `background`, `background-position` and `transform` become the longhands native reads |

The two middle steps are ordinary npm packages and are loaded only when the chain is used
(`npm i -D postcss-css-variables postcss-color-rgb`); pass `{ cssVariables: false }` or
`{ colorRgb: false }` to leave either out. `tailwindcss` itself stays with the app, since it needs
the app's own config and the import differs between major versions.

Both verifiers check that every bare class selector in the compiled rules appears as a class in the
emitted code. The rename runs over the stylesheet and over the finished chunk separately, so the
failure worth catching is one side being renamed and the other not: the runtime would then match
nothing and every node would render unstyled, without an error.

Parsing uses `@hippy/vue-next-style-parser` — the same parser the runtime uses — so build and
runtime cannot disagree about a selector or a colour.

#### `px` survives the build

The parser resolves `px` itself: `width: 100px` would become the number `100`. That is lossy on
this side of the device, and it takes the screen-scaling hook with it. `styleOptions.beforeLoadStyle`
is handed each declaration *before* the runtime drops the unit, which is where a project scales
`px` against the window width — and such a hook tests for a **string** ending in `px`:

```ts
const scaled = typeof value === 'string' && /px$/.test(value)
  ? (parseFloat(value) / baseWidth) * Native.Dimensions.screen.width
  : value;
```

Once the build has turned it into a number that test never fires and the adaptation is skipped
without an error. So the unit is hidden from the parser and put back afterwards. Nothing is lost
by shipping the string: with no hook installed the runtime does the same `parseFloat` the parser
would have. `rpx` was already left alone, and a `px` inside a `url(...)` filename is not touched.

Pass `css: { preservePx: false }` for the old build-time behaviour. `rem` is a separate matter —
it reaches the runtime as a string either way, and only a `beforeLoadStyle` hook resolves it.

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

## Development, and HMR

`hippy()` makes an unmodified Vite 8.1+ dev server serve a device. By default it turns on Vite's
experimental **bundled-dev** mode (`experimental.bundledDev` / `--experimental-bundle`): Rolldown
pre-bundles the app into memory, and the device fetches one entry chunk (plus lazy async chunks)
instead of one HTTP request per source module.

1. It fetches **`/index.bundle`** once. That is the entire native-side payload: a `System.register`
   loader, the style globals, browser shims the inlined Vite client needs, and a registration that
   starts the app.
2. The entry URL is the bundled chunk (`/assets/<entry>.js`). Each served `.js` payload is rewritten
   to `System.register` on the way out; stylesheets go through the same `hippyCss` passes the
   production build runs. The engine evaluates each response itself, so nothing here depends on
   `eval` being available.
3. On an edit Vite sends a `bundled-dev-update` payload; the inlined client applies the patch in
   place (or asks `DevMenu.reload` when a full refresh is required).

Pass `bundledDev: false` to `hippy()` to fall back to the unbundled per-module pipeline (each
transformed module is SystemJS-encoded by wrapping `vite:import-analysis`).

Because the server is stock Vite, so is everything built on it: the Rolldown graph, `import.meta.hot`,
and `@vitejs/plugin-vue`'s SFC hot reload. The unbundled client in `serve/client.ts` is still used
when `bundledDev: false`; bundled mode ships Vite's own client with Hippy adaptations for
`WebSocket`, styles, and `DevMenu` reload.

### The one piece of Vite internals

Under unbundled mode, modules are rewritten on their way out: `/@vite/client` is redirected,
stylesheets are compiled to the rule AST, and the result is converted to `System.register`. That
has to happen after `vite:import-analysis`. Vite appends that plugin after every user plugin, so
`enforce: 'post'` is not late enough — its `transform` is wrapped in place instead.

Under bundled mode that wrap is skipped (it would SystemJS-encode modules *before* Rolldown
bundles them). Conversion happens when memory files are served instead.

### Duplicated singletons

Vue and Vue Router pass values between components through `provide`/`inject`, so a second copy of
either silently breaks `useRoute()`. Pre-bundling inlines a dependency's imports unless they are
optimizer entries in their own right — a CommonJS package that `require`s `vue-router` ends up with
a private copy. List them in `optimizeDeps.include` (and pin `vue-router` to its ESM build) so every
importer shares one instance. The production build does the same thing through the vendor registry.

### The bundle-based dev server

`createHippyDevServer` from `@hippy/vite-plugin/dev` is the older path, still used by
`hippy-react-demo`. It builds the real bundles on every change and either restarts the app
(`live-reload`) or patches modules through Rolldown's dev engine (`rolldown-hmr`), speaking the
`{type, data}` protocol `@hippy/debug-server-next` uses with webpack-dev-server. Prefer `hippy()`
for new projects: it is less machinery and gives framework HMR for free. React Fast Refresh is
wired on neither path yet.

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
| `css` | from preset | `true`, `false`, or `{ filter, transformCss, preservePx }` |
| `tailwind` | `false` | `true`, or `{ context, jsAstTool }`; see above |
| `postcss` | — | passed through to Vite |
| `plugins` | `[]` | extra Vite plugins |
| `split` | — | `{ modules, globalName? }`; extract modules shared with child bundles |
| `sourcemap` / `minify` | by mode | |
| `configure` | — | last-chance hook over the generated Vite config |

`hippy()` (a Vite plugin, so it takes the app's own options rather than these):

| option | default | notes |
| --- | --- | --- |
| `entry` | — | required, relative to the Vite root |
| `framework` | — | supplies the build preset |
| `bundleName` | `Demo` | app name registered before the entry has loaded |
| `bundlePath` | `/index.bundle` | where the device fetches the bootstrap |
| `baseUrl` | request `Host` | origin the device uses for module URLs |
| `platform` | `android` | overridden by `?platform=` on the bootstrap URL |
| `bundledDev` | `true` | Vite `experimental.bundledDev`; set `false` for per-module serve |
| `tailwind` | `false` | rename Tailwind's classes on both sides; needs `weapp-tailwindcss` |
| `prelude` | `[]` | polyfills imported before the entry, in dev **and** in the build |
| `build` | — | options passed to `hippyBuild` |

> `bundleName` means two different things. On `hippy()` it is the **app name** native registers
> (`Hippy.register`), which has to match the app's own `appName`. In `build` it is the **output
> file name** of the business bundle. Setting the app name in `build` renames the artifact.

`prelude` and `tailwind` are declared on `hippy()` rather than under `build`, since a device is
missing the same things and spells a class the same way either side of a release. `build.prelude`
still wins when the two genuinely have to differ.

`createHippyDevServer` only:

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

- The web target. `hippy()` builds and serves native bundles only; `@hippy/web-renderer` output is
  still produced by the webpack configs next to each demo, and nothing here reads them.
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
