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

import { build } from 'vite';
import { createHippyViteConfig, resolveHippyOptions } from './config.js';

/**
 * Build one platform: the vendor bundle, the business bundle, then any child bundles.
 *
 * The order is forced by the design rather than by preference. The business build resolves the
 * shared packages against the vendor registry instead of bundling its own copies, and child
 * bundles only become known while the business bundle is being transformed.
 *
 * @param {ReturnType<typeof resolveHippyOptions>} resolved
 * @param {string} platform
 * @returns {Promise<{platform: string, artifacts: string[]}>}
 */
export async function buildPlatform(resolved, platform) {
  await build(await createHippyViteConfig(resolved, { kind: 'vendor', platform }));

  const chunks = new Map();
  await build(await createHippyViteConfig(resolved, { kind: 'index', platform, chunks }));

  for (const chunk of chunks.values()) {
    await build(await createHippyViteConfig(resolved, { kind: 'chunk', platform, chunk }));
  }

  return { platform, artifacts: ['vendor', 'index', ...chunks.keys()] };
}

/**
 * Build every configured platform.
 *
 * @param {import('./config.js').HippyOptions} options
 */
export async function buildHippy(options) {
  const resolved = resolveHippyOptions(options);
  const started = Date.now();
  const results = [];

  for (const platform of resolved.platforms) {
    results.push(await buildPlatform(resolved, platform));
  }

  return { results, duration: Date.now() - started };
}
