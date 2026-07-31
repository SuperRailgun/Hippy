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
 * Compile-time fixes for the places where Hippy's layout differs from a browser's.
 *
 * These are template transforms rather than runtime shims because both problems are structural:
 * the fix has to change the node tree, and doing that once at build time avoids paying for it on
 * every render.
 */

/**
 * The subset of `@vue/compiler-core`'s AST these transforms touch.
 *
 * Typed structurally rather than imported, so the package does not depend on the Vue compiler just
 * to name a few node fields.
 */
export interface TemplateNode {
  type: number;
  tag?: string;
  props: TemplateProp[];
  children?: TemplateNode[];
  loc?: unknown;
  ns?: number;
  tagType?: number;
  isSelfClosing?: boolean;
  codegenNode?: unknown;
  content?: string;
}

interface TemplateProp {
  type: number;
  name?: string;
  value?: { content: string };
}

// Node type constants from `@vue/compiler-core`, inlined so this module does not have to import
// the compiler just to name them.
const NODE_TYPES: Record<string, number> = {
  ROOT: 0,
  ELEMENT: 1,
  TEXT: 2,
  INTERPOLATION: 5,
  COMPOUND_EXPRESSION: 8,
  IF_BRANCH: 10,
  FOR: 11,
};

const TEXT_LIKE = new Set([NODE_TYPES.TEXT, NODE_TYPES.INTERPOLATION, NODE_TYPES.COMPOUND_EXPRESSION]);
const CONTAINER_TYPES = new Set([
  NODE_TYPES.ROOT,
  NODE_TYPES.ELEMENT,
  NODE_TYPES.FOR,
  NODE_TYPES.IF_BRANCH,
]);

const isTextLike = (node: TemplateNode | undefined): boolean => TEXT_LIKE.has(node?.type as number);

/**
 * Wrap bare text children in `<span>`, and make `<div>` lay out horizontally.
 *
 * Hippy cannot render a text node that is not inside a text element, so `<div>hello</div>` would
 * silently drop its content. Hippy also defaults every view to `flex-direction: column`, where
 * the web defaults to `row`, so a `<div>` whose classes say nothing about direction lays out the
 * opposite way from what the markup implies.
 *
 * Adding any of `flex`, `flex-row` or `flex-col` to a `<div>` opts out of the direction fix.
 */
export function autoSpanNodeTransform(node: TemplateNode): void {
  if (!CONTAINER_TYPES.has(node?.type)) return;

  const { children } = node;
  if (!Array.isArray(children)) return;

  let container: TemplateNode | undefined;

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!isTextLike(child)) {
      container = undefined;
      continue;
    }

    if (node.type === NODE_TYPES.ELEMENT) {
      // Text directly inside a text element is already fine, and may be our own earlier output.
      if (node.tag === 'span') break;
      if (node.tag === 'div') applyRowDirection(node);
    }

    if (!container) {
      container = {
        type: NODE_TYPES.ELEMENT as number,
        ns: 0,
        tag: 'span',
        tagType: 0,
        isSelfClosing: false,
        loc: child!.loc,
        props: [],
        children: [child!],
        codegenNode: undefined,
      };
      children[i] = container;
    }

    // Pull any run of following text siblings into the same span, so `{{a}} b {{c}}` stays one
    // text element rather than three.
    for (let j = i + 1; j < children.length; j += 1) {
      const next = children[j];
      if (!isTextLike(next)) {
        container = undefined;
        break;
      }
      container.children!.push(next!);
      children.splice(j, 1);
      j -= 1;
    }
  }
}

function applyRowDirection(node: TemplateNode): void {
  const classNode = node.props.find(p => p.type === 6 && p.name === 'class');
  const classList = classNode?.value?.content?.split(' ').filter(Boolean);
  if (!classNode?.value || !classList?.length) return;

  const declaresDirection = classList.some(c => c === 'flex' || c === 'flex-row' || c === 'flex-col');
  if (declaresDirection) return;

  classNode.value.content = [...classList, 'flex', 'flex-row'].join(' ');
}

/**
 * Template compiler options a Hippy Vue project needs.
 *
 * `hoistStatic` is disabled because Vue's static hoisting emits `innerHTML` for a hoisted subtree,
 * and Hippy nodes have no `innerHTML`.
 */
export const HIPPY_VUE_COMPILER_OPTIONS = {
  hoistStatic: false,
  nodeTransforms: [autoSpanNodeTransform],
};
