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

import type { HippyPlatform } from './types.ts';

/**
 * Build targets per platform, matching the `@babel/preset-env` targets of the webpack configs.
 *
 * A platform id may carry an engine suffix (`android_hermes`); the part before the underscore is
 * the file-name suffix native expects, so `index.android.js` stays `index.android.js` whichever
 * engine it was built for.
 */
export const PLATFORM_TARGETS: Record<string, string> = {
  // V8 on Android and the ArkTS engine on OpenHarmony both accept ES2017-era output.
  android: 'chrome57',
  ohos: 'chrome57',
  // JavaScriptCore on the oldest supported iOS.
  ios: 'safari8',
  // Hermes has no ES6 class support, so both Hermes variants downlevel further.
  android_hermes: 'chrome41',
  ios_hermes: 'chrome41',
};

export const KNOWN_PLATFORMS = Object.keys(PLATFORM_TARGETS);

/**
 * Largest asset that may be inlined as a `data:` URL, per platform.
 *
 * On OpenHarmony a `data:` URL reaching an image component is validated as a local file path by
 * `HippyImageAdapter`, which fails with `ENAMETOOLONG` and takes the app down. Inlining is
 * therefore off there, and every asset is emitted as a file regardless of size.
 */
export const PLATFORM_ASSET_INLINE_LIMIT: Record<string, number> = {
  ohos: 0,
};

/** The suffix native expects in the bundle file name, e.g. `android_hermes` -> `android`. */
export function platformSuffix(platform: HippyPlatform): string {
  return platform.split('_')[0] as string;
}

export function resolveTarget(
  platform: HippyPlatform,
  overrides: Record<string, string> = {},
): string {
  const target = overrides[platform] ?? PLATFORM_TARGETS[platform];
  if (!target) {
    throw new Error(`unknown Hippy platform ${JSON.stringify(platform)}; `
      + `known platforms are ${KNOWN_PLATFORMS.join(', ')}, or pass \`targets\` to override`);
  }
  return target;
}

/** A platform cap is a ceiling on the configured limit, never a replacement for it. */
export function resolveAssetInlineLimit(
  platform: HippyPlatform,
  configured: number,
  overrides: Record<string, number> = {},
): number {
  const platformLimit = overrides[platform] ?? PLATFORM_ASSET_INLINE_LIMIT[platform];
  if (platformLimit === undefined) return configured;
  return Math.min(configured, platformLimit);
}
