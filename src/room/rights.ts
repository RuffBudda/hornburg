import type { Right } from '../env';

const ORDER: Right[] = ['none', 'view', 'download', 'original'];

export function isRight(value: unknown): value is Right {
  return typeof value === 'string' && (ORDER as string[]).includes(value);
}

export function atLeast(have: Right, need: Right): boolean {
  return ORDER.indexOf(have) >= ORDER.indexOf(need);
}

/**
 * The grant on the nearest node wins. `chainRootFirst` lists the node's
 * ancestors from the top of the tree down to the node itself.
 */
export function resolveRight(chainRootFirst: string[], grants: Map<string, Right>): Right {
  for (let i = chainRootFirst.length - 1; i >= 0; i--) {
    const grant = grants.get(chainRootFirst[i]);
    if (grant) return grant;
  }
  return 'none';
}
