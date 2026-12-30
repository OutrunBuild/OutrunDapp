// RSC tree lookup shared by page/tree tests: a server component's return value is a plain
// React element tree, walked depth-first without rendering.
import { isValidElement, type ReactElement, type ReactNode } from 'react';

/** A React element whose props can be read without a cast at every use. */
export type El = ReactElement<Record<string, unknown>>;

/** Every element of `type` in a server component's output, depth-first. */
export function findAll(node: ReactNode, type: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap((child) => findAll(child, type));
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return node.type === type ? [node] : findAll(node.props.children as ReactNode, type);
}
