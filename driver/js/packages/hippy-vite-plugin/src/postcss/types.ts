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

/**
 * The slice of PostCSS these plugins touch.
 *
 * Declared structurally rather than imported: PostCSS reaches this package only through Vite, and
 * a direct dependency on it would have to be kept in step with whichever copy Vite resolves.
 */

export interface PostcssDeclaration {
  prop: string;
  value: string;
  important: boolean;
  /** True for a custom property (`--foo`). */
  variable?: boolean;
  parent?: {
    insertBefore: (reference: unknown, node: unknown) => void;
  } | undefined;
  remove: () => void;
}

export interface PostcssRule {
  selector?: string;
  walkDecls: (callback: (declaration: PostcssDeclaration) => void) => void;
}

export interface PostcssRoot {
  walkDecls: (callback: (declaration: PostcssDeclaration) => void) => void;
  walkRules: (callback: (rule: PostcssRule) => void) => void;
}

export interface PostcssHelpers {
  postcss: {
    decl: (props: { prop: string; value: string }) => unknown;
  };
}

export interface PostcssPlugin {
  postcssPlugin: string;
  Root?: (root: PostcssRoot, helpers: PostcssHelpers) => void;
}
