import type { Architecture } from "./spec";

export const contains = (outer: string[], inner: string[]) => inner.every((id) => outer.includes(id));

export const findGroupBounds = (spec: Architecture) => {
  const levels = new Map<number, number>();
  const levelOf = (index: number): number => {
    const known = levels.get(index);
    if (known) return known;
    const own = spec.groups[index].nodes;
    const inner = spec.groups.flatMap((group, other) =>
      other !== index && group.nodes.length < own.length && contains(own, group.nodes) ? [levelOf(other)] : [],
    );
    const level = Math.max(0, ...inner) + 1;
    levels.set(index, level);
    return level;
  };
  return spec.groups.map((group, index) => {
    const members = spec.nodes.filter((node) => group.nodes.includes(node.id));
    const cols = members.map((node) => node.col);
    const rows = members.map((node) => node.row);
    return {
      label: group.label,
      level: levelOf(index),
      left: Math.min(...cols),
      right: Math.max(...cols),
      top: Math.min(...rows),
      bottom: Math.max(...rows),
    };
  });
};
