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

import path from 'node:path';
import { hippyAssets } from '../plugins/assets.ts';
import { hippyCss } from '../plugins/css.ts';
import { hippyDevClient } from '../plugins/dev-client.ts';
import { hippyPrelude } from '../plugins/prelude.ts';
import { collectRegistryReferences } from '../split.ts';
import { platformSuffix, resolveAssetInlineLimit, resolveTarget } from '../targets.ts';
import type { HippyPlatform, ResolvedHippyOptions } from '../types.ts';
import { createHippyDevRuntime } from './hippy-runtime.ts';
import type { ClientUpdate } from './strategies.ts';

/**
 * Module-level HMR, driven by Rolldown directly rather than through Vite.
 *
 * Vite's `build()` cannot do this. Its output is scope-hoisted into one flat scope, so there is no
 * module to replace at runtime, and it exposes no way to reach the dev engine underneath. Rolldown
 * does have one -- `rolldown/experimental`'s `dev()` -- but it is a separate entry point that takes
 * raw rolldown options, so the Vite config layer has to be bypassed and the plugins passed
 * directly. That is the trade: the Hippy plugins still apply, but Vite's own transform pipeline
 * (its CSS plugin, its asset handling, its `define` normalisation) does not, so this path is for
 * development only and the production build keeps going through Vite.
 *
 * What the engine gives us, and what had to be added:
 *
 *  - `experimental.devMode` makes it emit a registry-based bundle instead of a hoisted one, and
 *    `devMode.implement` lets the browser-only default runtime be swapped for `hippy-runtime.ts`.
 *  - `onHmrUpdates` yields `{clientId, update}` where update is
 *    `{type: 'Patch', code, filename, changedIds, seq} | {type: 'FullReload'} | {type: 'Noop'}`.
 *    The patch is a classic script calling `__rolldown_runtime__.registerGraph/registerFactory`,
 *    so the device can simply evaluate it.
 *  - The engine tracks which modules each client already has, via `registerClient` and
 *    `notifyPayloadDelivered`. Without that bookkeeping every update is `Noop`, which is what
 *    happens with the default runtime: it invents a UUID the server never learns.
 */

interface HmrPatch {
  type: 'Patch';
  code: string;
  filename: string;
  sourcemap?: string;
  changedIds: string[];
  seq: number;
}

type HmrUpdate = HmrPatch | { type: 'FullReload'; reason?: string } | { type: 'Noop' };

interface DevEngineLike {
  run(): Promise<void>;
  ensureCurrentBuildFinish(): Promise<void>;
  ensureLatestBuildOutput(): Promise<void>;
  registerClient(clientId: string): Promise<void>;
  removeClient(clientId: string): Promise<void>;
  notifyPayloadDelivered(fileName: string): Promise<void>;
  close(): Promise<void>;
}

export interface HmrEngine {
  build(): Promise<void>;
  ensureLatestOutput(): Promise<void>;
  registerClient(clientId: string): Promise<void>;
  removeClient(clientId: string): Promise<void>;
  notifyDelivered(fileName: string): Promise<void>;
  onUpdate(handler: (update: ClientUpdate) => void): void;
  close(): Promise<void>;
}

export async function createHmrEngine({
  resolved,
  platform,
}: {
  resolved: ResolvedHippyOptions;
  platform: HippyPlatform;
}): Promise<HmrEngine> {
  const { dev } = await importRolldownDev();

  const suffix = platformSuffix(platform);
  const outDir = path.join(resolved.outDir, platform);
  const registry = collectRegistryReferences(resolved, 'consumer');
  const handlers: ((update: ClientUpdate) => void)[] = [];

  const plugins = [
    resolved.prelude.length
      ? hippyPrelude({ imports: resolved.prelude, entry: resolved.entry })
      : null,
    resolved.css ? hippyCss(resolved.css === true ? {} : resolved.css) : null,
    resolved.devClient ? hippyDevClient({ ...resolved.devClient, entry: resolved.entry }) : null,
    hippyAssets({
      inlineLimit: resolveAssetInlineLimit(
        platform,
        resolved.assetsInlineLimit,
        resolved.assetInlineLimitByPlatform,
      ),
    }),
    ...resolved.plugins,
  ].flat().filter(Boolean);

  const engine = (await dev(
    {
      input: { index: resolved.entry },
      cwd: resolved.root,
      plugins,
      resolve: { extensions: resolved.extensions, alias: resolved.alias },
      define: {
        'process.env.NODE_ENV': JSON.stringify(resolved.mode),
        __PLATFORM__: JSON.stringify(suffix),
        ...Object.fromEntries(
          Object.entries(resolved.define).map(([key, value]) => [key, JSON.stringify(value)]),
        ),
      },
      external: registry.external,
      transform: { target: resolveTarget(platform, resolved.targets) },
      ...(resolved.oxc ?? {}),
      experimental: {
        devMode: {
          implement: createHippyDevRuntime(),
          // Our runtime already carries everything the bundle needs; the common runtime would
          // duplicate the helper block.
          skipCommonRuntimeInjection: true,
        },
      },
    },
    {
      dir: outDir,
      format: 'iife',
      globals: registry.globals,
      entryFileNames: resolved.bundleName ?? `index.${suffix}.js`,
      sourcemap: Boolean(resolved.sourcemap),
    },
    {
      onHmrUpdates: (result: { updates?: { clientId: string; update: HmrUpdate }[] }) => {
        for (const { clientId, update } of result.updates ?? []) {
          if (update.type === 'Patch') {
            emit({ type: 'patch', clientId, code: update.code });
          } else if (update.type === 'FullReload') {
            emit({ type: 'full-reload', clientId, reason: update.reason });
          }
          // Noop means this client already has the changed modules; nothing to send.
        }
      },
      // The dev server pulls fresh output when it needs it, so the engine should not rebuild the
      // whole bundle behind every patch.
      rebuildStrategy: 'never',
    },
  )) as DevEngineLike;

  function emit(update: ClientUpdate): void {
    for (const handler of handlers) handler(update);
  }

  return {
    async build() {
      await engine.run();
      await engine.ensureCurrentBuildFinish();
      await engine.ensureLatestBuildOutput();
    },
    async ensureLatestOutput() {
      await engine.ensureCurrentBuildFinish();
      await engine.ensureLatestBuildOutput();
    },
    registerClient: clientId => engine.registerClient(clientId),
    removeClient: clientId => engine.removeClient(clientId),
    notifyDelivered: fileName => engine.notifyPayloadDelivered(fileName),
    onUpdate(handler) {
      handlers.push(handler);
    },
    close: () => engine.close(),
  };
}

async function importRolldownDev(): Promise<{ dev: (...args: unknown[]) => Promise<unknown> }> {
  try {
    return await import('rolldown/experimental') as never;
  } catch (err) {
    throw new Error('@hippy/vite-plugin: the rolldown-hmr strategy needs `rolldown/experimental`, '
      + `which ships with Vite 8 (${(err as Error).message})`);
  }
}
