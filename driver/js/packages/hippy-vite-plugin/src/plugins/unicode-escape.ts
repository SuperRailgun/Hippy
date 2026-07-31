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

import * as remappingModule from '@ampproject/remapping';
import MagicString from 'magic-string';
import type { Plugin } from 'vite';

type SourceMapLike = { version: number; sources: (string | null)[]; mappings: string };
type Remapping = (
  map: SourceMapLike,
  loader: (file: string) => SourceMapLike | null,
  excludeContent?: boolean,
) => SourceMapLike;

// Published as CommonJS, so the callable lives on `default` under one resolution mode and on the
// namespace itself under the other.
const remapping = ((remappingModule as { default?: unknown }).default
  ?? remappingModule) as unknown as Remapping;

/**
 * Escape every non-ASCII code unit in the output as `\uXXXX`.
 *
 * Mirrors `unicode-loader` in the webpack setup: a bundle reaches the device over channels that do
 * not reliably preserve its charset, so anything outside ASCII is escaped at the source level
 * rather than trusted to survive transport.
 *
 * This has to run in `generateBundle` rather than `renderChunk`, for two independent reasons:
 *
 *  - Rolldown 1.2.x (the version Vite 8 bundles) ignores a `renderChunk` return value in library
 *    mode, whatever `enforce` the plugin declares. Mutating `chunk.code` here is the only edit
 *    that survives.
 *  - The minifier normalises string literals, so a `\u70b9` produced before it runs would be
 *    turned straight back into the original character.
 *
 * The cost of running this late is that the chunk's source map is already final, so the mapping
 * has to be composed by hand: each escape widens a line by five columns, and without this every
 * mapping after it on that line would point five columns short.
 */
export function hippyUnicodeEscape(): Plugin {
  const nonAscii = /[\u0080-\uffff]/g;

  return {
    name: 'hippy:unicode-escape',
    enforce: 'post',
    generateBundle(options, bundle) {
      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (chunk.type !== 'chunk') continue;

        nonAscii.lastIndex = 0;
        if (!nonAscii.test(chunk.code)) continue;

        const magic = new MagicString(chunk.code);
        nonAscii.lastIndex = 0;
        let match = nonAscii.exec(chunk.code);
        while (match) {
          const escaped = `\\u${(match[0] as string).charCodeAt(0).toString(16).padStart(4, '0')}`;
          magic.overwrite(match.index, match.index + 1, escaped);
          match = nonAscii.exec(chunk.code);
        }

        const original = chunk.map ?? readMapAsset(bundle, fileName);
        chunk.code = magic.toString();

        if (!options.sourcemap || !original) continue;

        const escapeMap = magic.generateMap({ source: fileName, hires: true, includeContent: false });
        // `excludeContent: false` keeps the `sourcesContent` the original map carried, so a
        // debugger can still show sources it cannot fetch from disk.
        const composed = remapping(
          escapeMap as unknown as SourceMapLike,
          (file: string) => (file === fileName ? (original as SourceMapLike) : null),
          false,
        );
        chunk.map = composed as never;

        // The `.map` file has already been emitted as its own asset, so update it too.
        const mapAsset = bundle[`${fileName}.map`];
        if (mapAsset && mapAsset.type === 'asset') {
          mapAsset.source = JSON.stringify(composed);
        }
      }
    },
  };
}

function readMapAsset(bundle: Record<string, unknown>, fileName: string): unknown {
  const asset = bundle[`${fileName}.map`] as { type?: string; source?: unknown } | undefined;
  if (!asset || asset.type !== 'asset') return null;
  try {
    return JSON.parse(String(asset.source));
  } catch {
    return null;
  }
}
