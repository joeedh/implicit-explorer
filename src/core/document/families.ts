/** Node graph families. Nodes, graphs and group definitions each belong to one. */
export enum GraphFamily {
  IMPLICIT = "implicit",
  SHADER = "shader",
}

export function isGraphFamily(s: string): s is GraphFamily {
  return s === GraphFamily.IMPLICIT || s === GraphFamily.SHADER;
}
