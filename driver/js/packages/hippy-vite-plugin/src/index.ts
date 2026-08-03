/*
 * Tencent is pleased to support the open source community by making
 * Hippy available.
 *
 * Copyright (C) 2017-2026 THL A29 Limited, a Tencent company.
 * All rights reserved.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Build Hippy native business bundles with Vite.
 *
 * High-level entry points:
 *   - `buildHippy(options)` builds every configured platform
 *   - `createHippyDevServer(options)` (from `@hippy/vite-plugin/dev`) serves and watches one
 *
 * The individual plugins are exported too, for projects that would rather assemble their own Vite
 * config than go through `buildHippy`.
 */

export { buildHippy, buildPlatform } from './build.ts';
export type { BuildResult } from './build.ts';
export { createHippyViteConfig, resolveHippyOptions } from './config.ts';
export type { ArtifactRequest } from './config.ts';

export { hippy, hippyBuild } from './plugin.ts';
export type { HippyBuildFromConfigOptions, HippyPluginOptions } from './plugin.ts';
export {
  HIPPY_CLIENT_ID,
  hippyModuleTransform,
  hippyServe,
  renderBanner,
  renderIndexBundle,
  SYSTEMJS_RUNTIME,
} from './serve/index.ts';
export type { HippyServeOptions, ModuleTransformOptions } from './serve/index.ts';

export { hippyAssets } from './plugins/assets.ts';
export { hippyAssertClassicScript } from './plugins/classic-script.ts';
export { hippyRewriteCjsRequires } from './plugins/cjs-requires.ts';
export {
  compileHippyStyle,
  hippyAssertCompiledCss,
  hippyCss,
  hippyStyleHash,
  HIPPY_GLOBAL_DISPOSE_STYLE_NAME,
  HIPPY_GLOBAL_STYLE_NAME,
} from './plugins/css.ts';
export { hippyDevClient, devClientSource } from './plugins/dev-client.ts';
export { createTailwindTransforms } from './plugins/tailwind.ts';
export type { HippyTailwindOptions, TailwindTransforms } from './plugins/tailwind.ts';
export {
  hippyEmptyCssVars,
  hippyExpandShorthand,
  hippyPostcssPlugins,
  hippyRemoveImportant,
} from './postcss/index.ts';
export type { HippyPostcssOptions } from './postcss/index.ts';
export { hippyTailwindPreset, hippyTailwindUtilities } from './tailwind-preset.ts';
export type { HippyTailwindPresetOptions } from './tailwind-preset.ts';
export { hippyDynamicImport, writeChunkEntry } from './plugins/dynamic-import.ts';
export { hippyPrelude } from './plugins/prelude.ts';
export { hippyUnicodeEscape } from './plugins/unicode-escape.ts';
export {
  hippyVendorReference,
  registryReference,
  writeRegistryEntry,
  writeVendorEntry,
} from './plugins/vendor.ts';
export type { RegistryReference } from './plugins/vendor.ts';

export { collectRegistryReferences, resolveSharedModules, writeSharedEntry } from './split.ts';

export {
  autoSpanNodeTransform,
  HIPPY_VUE_COMPILER_OPTIONS,
  PRESETS,
  resolvePreset,
} from './presets/index.ts';
export {
  KNOWN_PLATFORMS,
  PLATFORM_ASSET_INLINE_LIMIT,
  PLATFORM_TARGETS,
  platformSuffix,
  resolveAssetInlineLimit,
  resolveTarget,
} from './targets.ts';
export {
  CHUNK_PENDING,
  CHUNK_REGISTRY,
  DEFAULT_SHARED_GLOBAL,
  DEFAULT_VENDOR_GLOBAL,
  DEV_CLIENT_GLOBAL,
  GLOBAL_THIS_EXPR,
  ROLLDOWN_RUNTIME_GLOBAL,
} from './runtime.ts';

export type {
  ArtifactContext,
  ArtifactKind,
  ChildBundle,
  DevClientOptions,
  HippyCssOptions,
  HippyFramework,
  HippyOptions,
  HippyPlatform,
  HippyPreset,
  HippySplitOptions,
  PlatformBuildResult,
  ResolvedHippyOptions,
} from './types.ts';
