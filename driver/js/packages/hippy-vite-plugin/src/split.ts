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

import fs from 'node:fs';
import path from 'node:path';
import { registryReference, writeRegistryEntry } from './plugins/vendor.ts';
import type { RegistryEntry, RegistryReference } from './plugins/vendor.ts';
import type { ResolvedHippyOptions } from './types.ts';

/**
 * Extract modules shared between the business bundle and its child bundles.
 *
 * Rolldown cannot code-split into a format the engines can run: it emits only `es`, `cjs`, `iife`
 * and `umd`, and only the first two support splitting. So every child bundle is standalone, and
 * without help a module used by both the business bundle and a child would be compiled into each.
 *
 * The fix generalises the vendor mechanism. Vendor sharing works by declaring a bare specifier
 * `external` and mapping it to a global registry slot; Rolldown applies the same matching to
 * absolute module paths, so an arbitrary internal module can be shared the same way. A `shared`
 * bundle is built first, publishes each listed module's namespace on its registry, and both the
 * business bundle and every child reference it from there.
 *
 * The set is declared rather than inferred. Inferring it would mean building twice -- once to
 * discover the overlap, once to act on it -- and the resulting split would shift whenever an
 * unrelated import changed, which is exactly the churn that made webpack's DLL manifest awkward.
 */
export function resolveSharedModules(resolved: ResolvedHippyOptions): RegistryEntry[] {
  if (!resolved.split) return [];
  return resolved.split.modules.map((spec) => {
    // Anything that names a file under the project is a project module; everything else is a
    // package specifier. Testing the filesystem rather than the leading `./` means `src/foo.js`
    // and `./src/foo.js` both work, which is how these lists tend to get written.
    const candidate = path.resolve(resolved.root, spec);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      // Published under its project-relative path, so no absolute path is baked into the output.
      return { id: candidate, key: path.relative(resolved.root, candidate).split(path.sep).join('/') };
    }
    return { id: spec, key: spec };
  });
}

/**
 * The `external` predicate and `output.globals` map for every registry a bundle consumes.
 *
 * A child bundle reads from both the vendor and the shared registry; the business bundle does too.
 * Only the vendor and shared bundles themselves consume nothing.
 */
export function collectRegistryReferences(
  resolved: ResolvedHippyOptions,
  kind: 'vendor' | 'shared' | 'consumer',
): RegistryReference {
  const references: RegistryReference[] = [];

  if (kind !== 'vendor' && resolved.vendor.length) {
    references.push(registryReference({
      modules: resolved.vendor,
      globalName: resolved.vendorGlobal,
    }));
  }

  // The shared bundle is built after vendor and may itself consume it, but never itself.
  if (kind === 'consumer' && resolved.split) {
    references.push(registryReference({
      modules: resolveSharedModules(resolved),
      globalName: resolved.split.globalName,
    }));
  }

  return mergeReferences(references);
}

function mergeReferences(references: RegistryReference[]): RegistryReference {
  const globals: Record<string, string> = {};
  for (const reference of references) Object.assign(globals, reference.globals);
  return {
    external: (id: string) => references.some(reference => reference.external(id)),
    globals,
  };
}

/** Generate the entry for the shared bundle and return its path. */
export function writeSharedEntry(resolved: ResolvedHippyOptions): string {
  if (!resolved.split) throw new Error('writeSharedEntry called without split options');
  return writeRegistryEntry({
    modules: resolveSharedModules(resolved),
    globalName: resolved.split.globalName,
    cacheDir: resolved.cacheDir,
    fileName: 'shared-entry.js',
  });
}
