# Building and serving this demo with Vite 8

An opt-in Vite 8 pipeline for `hippy-vue-next-demo`, alongside the existing webpack 4 configs in
`scripts/`. Nothing about the webpack path changes.

```bash
npm run vite:dev          # Vite dev server; point the device at /index.bundle
npm run vite:build        # vendor + index + child bundles for android, ios, ohos -> dist-vite/
npm run vite:verify       # run the built bundles through an emulated Hippy engine
npm run vite:verify:dev   # do the same against the dev server, including an HMR edit
```

Everything is configured by [`vite.config.mjs`](../../vite.config.mjs) — an ordinary Vite config.
`@vitejs/plugin-vue` is declared there like in any Vue project, with the compiler options Hippy
needs; `hippy()` adds the device server and carries the build settings.

```js
export default defineConfig({
  server: { host, port, ws: { host } },
  resolve: { alias: { ... }, dedupe: singletons },
  optimizeDeps: { include: singletons },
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

Two things in there are Hippy-specific and worth knowing about.

`server.host` and `server.ws.host` must be an address the **device** can reach; the default
loopback address resolves to the phone itself. Set `DEV_HOST` to your machine's LAN address.

`singletons` names the packages that must exist exactly once. Vue and Vue Router hand values between
components through `provide`/`inject`, so a second copy makes `useRoute()` come back empty — which
is exactly what happens by default, because the dependency pre-bundler inlines them into
`@hippy/vue-router-next-history` rather than sharing them.

## Development

`npm run vite:dev` starts a normal Vite server. The device fetches `/index.bundle` once — a module
loader plus a registration that starts the app — and then pulls the app in one module per request.
An edit is handled by Vite's own HMR, so `@vitejs/plugin-vue` reloads the changed SFC in place and
component state survives.

## Verification

`vite:verify:dev` emulates a device against the dev server: it evaluates the bootstrap in a `vm`
with the real core JS from `driver/js/lib`, serves `dynamicLoad` over HTTP, implements the native
`websocket` module so the HMR socket is the same one a device would use, then edits a component.

```
  PASS  bootstrap is a classic script
  PASS  bootstrap carries the module loader
  PASS  bootstrap registers the app
  PASS  app renders through SceneBuilder  -- 88 nodes
  PASS  modules are fetched individually over HTTP  -- 83 requests
  PASS  served modules are System.register scripts
  PASS  modules import the Hippy dev client, not Vite's browser one
  PASS  stylesheets arrive as parsed rules
  PASS  dev client connected to the HMR socket
  PASS  an edit produces a hot update  -- /src/components/demo/demo-button.vue
  PASS  the app was patched rather than restarted
```

`vite:verify` does the same for the production bundles, which render the same 88 nodes
(`View`, `Image`, `Text`, `ListView`, `ListViewItem`) and load both child bundles through
`dynamicLoad`.
