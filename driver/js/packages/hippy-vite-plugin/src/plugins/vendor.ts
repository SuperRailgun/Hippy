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
import { GLOBAL_THIS_EXPR } from '../runtime.ts';

export interface RegistryReference {
  external: (id: string) => boolean;
  globals: Record<string, string>;
}

/**
 * A module published on a registry.
 *
 * `id` is what the bundler resolves (a bare specifier, or an absolute path for a project module);
 * `key` is the name it is published under. They differ for project modules so that an absolute,
 * machine-specific path does not end up baked into the emitted bundles.
 */
export interface RegistryEntry {
  id: string;
  key: string;
}

export function toRegistryEntries(modules: (string | RegistryEntry)[]): RegistryEntry[] {
  return modules.map(mod => (typeof mod === 'string' ? { id: mod, key: mod } : mod));
}

/**
 * Generate the entry module for a bundle that publishes modules on a global registry.
 *
 * This replaces webpack's `DllPlugin`. Rather than a manifest mapping every module path in the
 * vendor bundle to a numeric id, each shared module is published on one global registry keyed by
 * its specifier. The two builds then share nothing but the registry name -- there is no generated
 * file to keep in sync.
 *
 * The entry is written to disk rather than served from a virtual module because Vite resolves
 * `build.lib.entry` to a real path before plugin `resolveId` hooks run.
 */
export function writeRegistryEntry({
  modules,
  globalName,
  cacheDir,
  fileName,
}: {
  modules: (string | RegistryEntry)[];
  globalName: string;
  cacheDir: string;
  fileName: string;
}): string {
  const entries = toRegistryEntries(modules);
  const imports = entries
    .map((entry, i) => `import * as __m${i} from ${JSON.stringify(entry.id)};`)
    .join('\n');
  const properties = entries
    .map((entry, i) => `  [${JSON.stringify(entry.key)}]: __m${i},`)
    .join('\n');
  const code = `${imports}\n${GLOBAL_THIS_EXPR}[${JSON.stringify(globalName)}] = {\n${properties}\n};\n`;

  return writeGeneratedEntry(cacheDir, fileName, code);
}

export function writeVendorEntry({
  modules,
  globalName,
  cacheDir,
}: {
  modules: string[];
  globalName: string;
  cacheDir: string;
}): string {
  return writeRegistryEntry({ modules, globalName, cacheDir, fileName: 'vendor-entry.js' });
}

/**
 * Build the `external` predicate and `output.globals` map that redirect each shared module to the
 * registry a previously-loaded bundle installed.
 *
 * Keys may be bare specifiers (the vendor case) or absolute paths (the shared-chunk case);
 * Rolldown matches both, so one mechanism covers package-level and module-level sharing.
 */
export function registryReference({
  modules,
  globalName,
}: {
  modules: (string | RegistryEntry)[];
  globalName: string;
}): RegistryReference {
  const entries = toRegistryEntries(modules);
  const ids = new Set(entries.map(entry => entry.id));
  const globals: Record<string, string> = {};
  for (const entry of entries) {
    globals[entry.id] = `${GLOBAL_THIS_EXPR}[${JSON.stringify(globalName)}][${JSON.stringify(entry.key)}]`;
  }
  return {
    external: (id: string) => ids.has(id),
    globals,
  };
}

export function hippyVendorReference(options: {
  modules: (string | RegistryEntry)[];
  globalName: string;
}): RegistryReference {
  return registryReference(options);
}

/**
 * Write a generated entry module, skipping the write when it is unchanged.
 *
 * Watch mode reruns the whole build on every change; rewriting an identical entry would make the
 * file watcher see it as modified and loop.
 */
export function writeGeneratedEntry(cacheDir: string, fileName: string, code: string): string {
  fs.mkdirSync(cacheDir, { recursive: true });
  const entryPath = path.join(cacheDir, fileName);
  if (!fs.existsSync(entryPath) || fs.readFileSync(entryPath, 'utf8') !== code) {
    fs.writeFileSync(entryPath, code);
  }
  return entryPath;
}
