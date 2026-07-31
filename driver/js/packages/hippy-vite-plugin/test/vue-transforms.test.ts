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

import assert from 'node:assert/strict';
import test from 'node:test';
import { autoSpanNodeTransform } from '../src/presets/vue-transforms.ts';
import type { TemplateNode } from '../src/presets/vue-transforms.ts';

const ELEMENT = 1;
const TEXT = 2;
const INTERPOLATION = 5;
const ATTRIBUTE = 6;

const text = (content: string): TemplateNode => ({ type: TEXT, content, props: [], loc: {} });
const interpolation = (): TemplateNode => ({ type: INTERPOLATION, props: [], loc: {} });
const classAttr = (content: string) => ({ type: ATTRIBUTE, name: 'class', value: { content } });

const element = (
  tag: string,
  children: TemplateNode[],
  props: { type: number; name?: string; value?: { content: string } }[] = [],
): TemplateNode => ({ type: ELEMENT, tag, props, children, loc: {} });

test('wraps bare text in a span, since Hippy cannot render a loose text node', () => {
  const node = element('div', [text('hello')]);

  autoSpanNodeTransform(node);

  assert.equal(node.children!.length, 1);
  assert.equal(node.children![0]!.tag, 'span');
  assert.deepEqual(node.children![0]!.children!.map(c => c.content), ['hello']);
});

test('merges a run of text siblings into one span', () => {
  const node = element('div', [text('a'), interpolation(), text('b')]);

  autoSpanNodeTransform(node);

  assert.equal(node.children!.length, 1);
  assert.equal(node.children![0]!.children!.length, 3);
});

test('leaves text alone when it is already inside a span', () => {
  const node = element('span', [text('hello')]);

  autoSpanNodeTransform(node);

  assert.equal(node.children![0]!.type, TEXT);
});

test('adds flex-row to a div, because Hippy defaults to column', () => {
  const node = element('div', [text('hello')], [classAttr('p-4')]);

  autoSpanNodeTransform(node);

  assert.deepEqual(node.props[0]!.value!.content.split(' ').sort(), ['flex', 'flex-row', 'p-4']);
});

test('respects an explicit direction already on the div', () => {
  for (const declared of ['flex', 'flex-row', 'flex-col']) {
    const node = element('div', [text('hello')], [classAttr(declared)]);

    autoSpanNodeTransform(node);

    assert.equal(node.props[0]!.value!.content, declared);
  }
});

test('ignores element children', () => {
  const child = element('img', []);
  const node = element('div', [child]);

  autoSpanNodeTransform(node);

  assert.equal(node.children![0], child);
});
