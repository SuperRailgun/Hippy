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

import type { PluginOption } from 'vite';
import type { HippyFramework, HippyPreset } from '../types.ts';
import { HIPPY_VUE_COMPILER_OPTIONS } from './vue-transforms.ts';

/**
 * Per-framework defaults.
 *
 * A preset only supplies defaults; every field can be overridden by the user config. Adding
 * another framework means adding an entry here plus whatever Vite plugins it needs.
 */
export const PRESETS: Record<string, HippyPreset> = {
  react: {
    // hippy-react projects import React explicitly in every JSX file, so the classic runtime is
    // what the sources expect. Styles are plain objects, so there is no CSS pipeline.
    vendor: ['@hippy/react', 'react'],
    vendorGlobal: 'hippyReactBase',
    extensions: ['.js', '.jsx', '.ts', '.tsx', '.json'],
    oxc: { jsx: { runtime: 'classic' } },
    css: false,
  },

  vue: {
    // @hippy/vue is Vue 2. Its single-file components are compiled by `@hippy/vue-loader`, a
    // webpack loader with no Vite equivalent, so this preset covers render-function and plain-JS
    // entries; `.vue` files need a Vite SFC plugin for Vue 2 to be added by the project.
    vendor: ['@hippy/vue', '@hippy/vue-native-components'],
    vendorGlobal: 'hippyVueBase',
    extensions: ['.js', '.ts', '.json'],
    css: true,
  },

  'vue-next': {
    vendor: ['@hippy/vue-next'],
    vendorGlobal: 'hippyVueBase',
    extensions: ['.js', '.ts', '.json', '.vue'],
    css: true,
    async plugins() {
      // Optional: only pulled in when the project actually depends on it.
      const vue = await optionalImport<(options: unknown) => PluginOption>('@vitejs/plugin-vue');
      if (!vue) return [];
      return [vue({ template: { compilerOptions: HIPPY_VUE_COMPILER_OPTIONS } })];
    },
  },
};

export function resolvePreset(name: HippyFramework | undefined): HippyPreset {
  if (!name) return {};
  const preset = PRESETS[name];
  if (!preset) {
    throw new Error(`unknown Hippy framework preset ${JSON.stringify(name)}; `
      + `known presets are ${Object.keys(PRESETS).join(', ')}`);
  }
  return preset;
}

async function optionalImport<T>(specifier: string): Promise<T | null> {
  try {
    const mod = await import(specifier);
    return ((mod as { default?: unknown }).default ?? mod) as T;
  } catch {
    return null;
  }
}

export { autoSpanNodeTransform, HIPPY_VUE_COMPILER_OPTIONS } from './vue-transforms.ts';
export type { TemplateNode } from './vue-transforms.ts';
