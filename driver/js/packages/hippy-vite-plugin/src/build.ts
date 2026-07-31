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
import { createHippyViteConfig, resolveHippyOptions } from './config.ts';
import type {
  ChildBundle,
  HippyOptions,
  HippyPlatform,
  PlatformBuildResult,
  ResolvedHippyOptions,
} from './types.ts';

/**
 * Build one platform: vendor, then the shared bundle, then the business bundle, then children.
 *
 * The order is forced by the design rather than by preference. Each bundle resolves the modules an
 * earlier one published against its global registry instead of compiling its own copy, and child
 * bundles only become known while the business bundle is being transformed.
 */
export async function buildPlatform(
  resolved: ResolvedHippyOptions,
  platform: HippyPlatform,
): Promise<PlatformBuildResult> {
  const artifacts: string[] = [];

  if (resolved.vendor.length) {
    await build(await createHippyViteConfig(resolved, { kind: 'vendor', platform }));
    artifacts.push('vendor');
  }

  if (resolved.split) {
    await build(await createHippyViteConfig(resolved, { kind: 'shared', platform }));
    artifacts.push('shared');
  }

  const chunks = new Map<string, ChildBundle>();
  await build(await createHippyViteConfig(resolved, { kind: 'index', platform, chunks }));
  artifacts.push('index');

  for (const chunk of chunks.values()) {
    await build(await createHippyViteConfig(resolved, { kind: 'chunk', platform, chunk }));
    artifacts.push(chunk.name);
  }

  return { platform, artifacts };
}

export interface BuildResult {
  results: PlatformBuildResult[];
  duration: number;
}

/** Build every configured platform. */
export async function buildHippy(options: HippyOptions): Promise<BuildResult> {
  const resolved = resolveHippyOptions(options);
  const started = Date.now();
  const results: PlatformBuildResult[] = [];

  for (const platform of resolved.platforms) {
    results.push(await buildPlatform(resolved, platform));
  }

  return { results, duration: Date.now() - started };
}
