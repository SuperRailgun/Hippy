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

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildPlatform } from '../build.ts';
import type { HippyPlatform, ResolvedHippyOptions } from '../types.ts';
import { createHmrEngine } from './rolldown-hmr.ts';
import type { HmrEngine } from './rolldown-hmr.ts';

export interface RebuildResult {
  hash: string | null;
  unchanged: boolean;
  artifacts?: string[];
}

/** What a client should be told after a source change. */
export type ClientUpdate =
  | { type: 'reload' }
  | { type: 'patch'; clientId: string; code: string }
  | { type: 'full-reload'; clientId: string; reason?: string };

export interface UpdateStrategy {
  readonly name: string;
  readonly currentHash: string | null;
  /** True when the strategy pushes updates itself rather than being polled by a rebuild. */
  readonly pushes: boolean;
  start?(): Promise<void>;
  rebuild(): Promise<RebuildResult>;
  registerClient?(clientId: string): Promise<void>;
  removeClient?(clientId: string): Promise<void>;
  notifyDelivered?(fileName: string): Promise<void>;
  onUpdate?(handler: (update: ClientUpdate) => void): void;
  close?(): Promise<void>;
}

export interface StrategyContext {
  resolved: ResolvedHippyOptions;
  platform: HippyPlatform;
}

/**
 * Rebuild the whole bundle, then ask the device to restart it.
 *
 * A full rebuild is fast enough (a couple of hundred milliseconds for the demo) that incremental
 * rebuilding buys little, and rebuilding everything keeps the vendor/shared/index/chunk ordering
 * correct without tracking which artifact a changed file belongs to.
 */
function liveReloadStrategy({ resolved, platform }: StrategyContext): UpdateStrategy {
  const bundleDir = path.join(resolved.outDir, platform);
  let currentHash: string | null = null;

  return {
    name: 'live-reload',
    pushes: false,
    get currentHash() {
      return currentHash;
    },
    async rebuild() {
      const result = await buildPlatform(resolved, platform);
      const hash = hashFiles(bundleDir);
      const unchanged = hash === currentHash;
      currentHash = hash;
      return { hash, unchanged, artifacts: result.artifacts };
    },
  };
}

/**
 * Patch single modules in place through Rolldown's dev engine.
 *
 * See `rolldown-hmr.ts` for what the engine provides and what had to be built on top of it.
 */
function rolldownHmrStrategy({ resolved, platform }: StrategyContext): UpdateStrategy {
  let engine: HmrEngine | null = null;
  let handler: ((update: ClientUpdate) => void) | null = null;
  let currentHash: string | null = null;
  const bundleDir = path.join(resolved.outDir, platform);

  return {
    name: 'rolldown-hmr',
    pushes: true,
    get currentHash() {
      return currentHash;
    },
    async start() {
      engine = await createHmrEngine({ resolved, platform });
      engine.onUpdate((update) => handler?.(update));
      await engine.build();
      currentHash = hashFiles(bundleDir);
    },
    async rebuild() {
      // The engine watches sources itself and pushes patches; a rebuild here only refreshes the
      // on-disk bundle so a client connecting now gets current code.
      await engine?.ensureLatestOutput();
      const hash = hashFiles(bundleDir);
      const unchanged = hash === currentHash;
      currentHash = hash;
      return { hash, unchanged };
    },
    async registerClient(clientId) {
      await engine?.registerClient(clientId);
    },
    async removeClient(clientId) {
      await engine?.removeClient(clientId);
    },
    async notifyDelivered(fileName) {
      await engine?.notifyDelivered(fileName);
    },
    onUpdate(next) {
      handler = next;
    },
    async close() {
      await engine?.close();
    },
  };
}

const STRATEGIES: Record<string, (context: StrategyContext) => UpdateStrategy> = {
  'live-reload': liveReloadStrategy,
  'rolldown-hmr': rolldownHmrStrategy,
};

export type StrategyName = keyof typeof STRATEGIES | (string & {});

export function createUpdateStrategy(name: string, context: StrategyContext): UpdateStrategy {
  const factory = STRATEGIES[name];
  if (!factory) {
    throw new Error(`unknown dev update strategy ${JSON.stringify(name)}; `
      + `known strategies are ${Object.keys(STRATEGIES).join(', ')}`);
  }
  return factory(context);
}

/**
 * Hash the built output so an edit that does not change the bundle (a comment, a reformat) is
 * reported as `still-ok` instead of restarting the app on the device.
 */
export function hashFiles(dir: string): string | null {
  if (!fs.existsSync(dir)) return null;
  const hash = crypto.createHash('sha256');
  const walk = (current: string): void => {
    const entries = fs.readdirSync(current, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (!entry.name.endsWith('.map')) {
        // Source maps track the bundle exactly, so hashing them only adds noise.
        hash.update(entry.name).update(fs.readFileSync(full));
      }
    }
  };
  walk(dir);
  return hash.digest('hex').slice(0, 16);
}
