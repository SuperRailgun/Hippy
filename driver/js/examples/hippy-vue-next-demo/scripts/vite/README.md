# Building this demo's native bundles with Vite 8

An opt-in Vite 8 pipeline for `hippy-vue-next-demo`, running alongside the existing webpack 4
configs in `scripts/`. Nothing about the webpack path changes.

```bash
npm run vite:build      # vendor + index + child bundles for android, ios, ohos -> dist-vite/
npm run vite:verify     # run every built bundle through an emulated Hippy engine
npm run vite:dev        # serve and watch, reloading the app on change
npm run vite:dev:hmr    # same, but patching changed modules in place
```

The machinery lives in [`@hippy/vite-plugin`](../../../../packages/hippy-vite-plugin). This demo
uses the `vue-next` preset: `@vitejs/plugin-vue` with Hippy's `hoistStatic: false` / auto-span
transforms, and the CSS pipeline that compiles styles into `global.__HIPPY_VUE_STYLES__`.

```js
// hippy.config.mjs
export default {
  root: demoDir,
  framework: 'vue-next',
  entry: pkg.nativeMain,
  platforms: ['android', 'ios', 'ohos'],
  alias: resolveAliases(),   // prefer locally built @hippy/vue-next, as the webpack configs do
  define: { __VUE_PROD_DEVTOOLS__: false },
};
```

Point the device at `http://<host>:38989/index.bundle`. See the React demo's Vite README and the
package README for verification details, HMR notes, and how each webpack piece is replaced.

## Verification

`npm run vite:verify` runs the same emulated Hippy engine as the React demo. All three platforms
pass:

```
  PASS  vendor bundle evaluates
  PASS  vendor publishes the shared registry
  PASS  business bundle evaluates
  PASS  business bundle registers the app
  PASS  native loadInstance renders a scene
  PASS  scene builder received nodes
  PASS  child bundles load via dynamicLoad (2)
  -- SceneBuilder instances: 2, nodes created: 88
  -- node types rendered: View, Image, Text, ListView, ListViewItem
```
