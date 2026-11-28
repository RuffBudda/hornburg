export interface Positioned {
  id: string;
  parentId: string | null;
  position: number;
}

/** Index numbers such as "1", "1.1", "1.1.3". Folders and documents share one sequence per parent. */
export function indexNumbers(nodes: Positioned[]): Map<string, string> {
  const children = new Map<string | null, Positioned[]>();
  for (const node of nodes) {
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  const out = new Map<string, string>();
  const walk = (parentId: string | null, prefix: string) => {
    const list = (children.get(parentId) ?? []).sort((a, b) => a.position - b.position);
    list.forEach((node, i) => {
      const index = prefix ? `${prefix}.${i + 1}` : String(i + 1);
      out.set(node.id, index);
      walk(node.id, index);
    });
  };
  walk(null, '');
  return out;
}
