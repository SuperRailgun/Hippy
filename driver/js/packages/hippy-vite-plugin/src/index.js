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

export { buildHippy, buildPlatform } from './build.js';
export { createHippyViteConfig, resolveHippyOptions } from './config.js';

export { hippyAssets } from './plugins/assets.js';
export { hippyAssertClassicScript } from './plugins/classic-script.js';
export {
  compileHippyStyle,
  hippyCss,
  hippyStyleHash,
  HIPPY_GLOBAL_DISPOSE_STYLE_NAME,
  HIPPY_GLOBAL_STYLE_NAME,
} from './plugins/css.js';
export { hippyDevClient } from './plugins/dev-client.js';
export { hippyDynamicImport, writeChunkEntry } from './plugins/dynamic-import.js';
export { hippyPrelude } from './plugins/prelude.js';
export { hippyUnicodeEscape } from './plugins/unicode-escape.js';
export { hippyVendorReference, writeVendorEntry } from './plugins/vendor.js';

export {
  autoSpanNodeTransform,
  HIPPY_VUE_COMPILER_OPTIONS,
  PRESETS,
  resolvePreset,
} from './presets/index.js';
export {
  KNOWN_PLATFORMS,
  PLATFORM_ASSET_INLINE_LIMIT,
  PLATFORM_TARGETS,
  platformSuffix,
  resolveAssetInlineLimit,
  resolveTarget,
} from './targets.js';
export {
  CHUNK_PENDING,
  CHUNK_REGISTRY,
  DEFAULT_VENDOR_GLOBAL,
  DEV_CLIENT_GLOBAL,
  GLOBAL_THIS_EXPR,
} from './runtime.js';
