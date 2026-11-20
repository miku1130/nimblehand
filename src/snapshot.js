'use strict';

/**
 * 把 CDP 的 Accessibility.getFullAXTree 压成代理能直接读的短文本。
 *
 * 设计取舍：
 *   - 默认只给可交互节点，避免整棵树灌进上下文（亿级站点实测可从 40KB 降到 2KB 级）
 *   - 每个节点带 @eN 引用，引用与 backendDOMNodeId 绑定，点击时重新解算坐标
 *     因此页面滚动不会让引用失效，只有导航或 DOM 重建才会
 *   - 名字、值超过阈值截断，避免长文本撑爆单行
 */

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox',
  'listbox', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch',
  'slider', 'spinbutton', 'treeitem', 'option', 'togglebutton', 'disclosure',
  'gridcell', 'columnheader', 'rowheader', 'scrollbar', 'textfield'
]);

const CONTENT_ROLES = new Set([
  'heading', 'paragraph', 'listitem', 'cell', 'img', 'image', 'figure',
  'caption', 'blockquote', 'term', 'definition', 'code', 'strong', 'emphasis',
  'statictext', 'StaticText'
]);

const MAX_NAME = 80;
const MAX_VALUE = 60;
const MAX_NODES_DEFAULT = 500;

function nodeText(prop) {
  if (!prop) return '';
  if (typeof prop.value === 'string') return prop.value;
  if (prop.value !== undefined && prop.value !== null) return String(prop.value);
  return '';
}

function propValue(node, name) {
  const found = (node.properties || []).find((p) => p.name === name);
  return found ? found.value : undefined;
}

function truncate(text, limit) {
  if (!text) return text;
  const flat = String(text).replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

/**
 * @param {Array} rawNodes Accessibility.getFullAXTree 的 nodes
 * @param {object} options { interactiveOnly, maxNodes, includeContent, maxDepth }
 */
function buildSnapshot(rawNodes, options = {}) {
  const interactiveOnly = options.interactiveOnly !== false;
  const maxNodes = options.maxNodes || MAX_NODES_DEFAULT;
  const includeContent = options.includeContent === true;
  const maxDepth = options.maxDepth || 14;

  const byId = new Map();
  for (const node of rawNodes) byId.set(node.nodeId, node);

  const root = rawNodes.find((n) => !n.parentId) || rawNodes[0];
  if (!root) return { text: '', refs: {}, count: 0, truncated: false };

  const refs = {};
  const lines = [];
  let counter = 0;
  let nodeCount = 0;
  let truncated = false;

  const stack = [{ node: root, depth: 0 }];
  while (stack.length) {
    const { node, depth } = stack.pop();
    if (nodeCount >= maxNodes) { truncated = true; break; }

    let emit = null;
    if (!node.ignored) {
      const role = nodeText(node.role);
      const name = nodeText(node.name);
      const value = nodeText(node.value);
      const focusable = propValue(node, 'focusable');
      const isInteractive = INTERACTIVE_ROLES.has(role) || (focusable && focusable.value === true);
      const isContent = CONTENT_ROLES.has(role);

      if (interactiveOnly) {
        if (isInteractive && (name || role === 'textbox' || role === 'searchbox' || role === 'combobox')) {
          emit = { role, name, value };
        }
      } else if (isInteractive || (includeContent && isContent) || (name && depth <= 8)) {
        emit = { role, name, value };
      }
    }

    let childDepth = depth;
    if (emit) {
      counter += 1;
      nodeCount += 1;
      const ref = `e${counter}`;
      const parts = [`- ${emit.role || 'generic'}`];
      if (emit.name) parts.push(`"${truncate(emit.name, MAX_NAME)}"`);
      if (emit.value) parts.push(`value="${truncate(emit.value, MAX_VALUE)}"`);
      parts.push(`[ref=${ref}]`);
      if (depth > 0) lines.push(`${'  '.repeat(Math.min(depth, maxDepth))}${parts.join(' ')}`);
      else lines.push(parts.join(' '));

      if (node.backendDOMNodeId !== undefined) {
        refs[ref] = {
          backendNodeId: node.backendDOMNodeId,
          role: emit.role,
          name: truncate(emit.name, MAX_NAME)
        };
      }
      childDepth = depth + 1;
    }

    const children = node.childIds || [];
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = byId.get(children[i]);
      if (child) stack.push({ node: child, depth: emit ? childDepth : depth });
    }
  }

  return {
    text: lines.join('\n'),
    refs,
    count: counter,
    truncated
  };
}

module.exports = { buildSnapshot, INTERACTIVE_ROLES, CONTENT_ROLES, truncate };
