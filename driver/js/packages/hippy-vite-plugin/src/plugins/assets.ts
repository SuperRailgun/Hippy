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
import type { Plugin } from 'vite';

const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

export interface HippyAssetsOptions {
  /** Bytes below which an asset is inlined as a data URL. */
  inlineLimit?: number;
  /** Output directory, relative to the bundle. */
  assetsDir?: string;
  /** Which files to treat as assets. */
  include?: RegExp;
}

/**
 * Reproduce `url-loader`'s behaviour: inline small images as data URLs, emit larger ones next to
 * the bundle and reference them by relative path.
 *
 * Vite's library mode inlines every asset unconditionally, because a library has no reliable
 * public path. Hippy does have one -- native sets `__HIPPYCURDIR__` to the directory of the bundle
 * it is about to run, and resolves relative asset paths against it -- so assets are intercepted
 * before Vite's own handling.
 */
export function hippyAssets({
  inlineLimit = 8192,
  assetsDir = 'assets',
  include = /\.(png|jpe?g|gif|webp|svg)$/i,
}: HippyAssetsOptions = {}): Plugin {
  return {
    name: 'hippy:assets',
    enforce: 'pre',
    async load(id: string) {
      const filePath = id.split('?')[0] as string;
      if (!include.test(filePath)) return null;

      const source = await fs.promises.readFile(filePath);
      if (source.length <= inlineLimit) {
        const mime = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
        const dataUrl = `data:${mime};base64,${source.toString('base64')}`;
        return `export default ${JSON.stringify(dataUrl)};`;
      }

      // No content hash: native resolves this path against __HIPPYCURDIR__ at runtime, and a
      // stable name keeps the output diffable against the webpack build.
      const fileName = `${assetsDir}/${path.basename(filePath)}`;
      this.emitFile({ type: 'asset', fileName, source });
      return `export default ${JSON.stringify(fileName)};`;
    },
  };
}
