import { contains, findGroupBounds } from "./groups";
import { kinds, type Kind } from "./kinds";
import { layoutByPlanType, layoutNames, type Architecture, type DependencyGraph, type Diagram, type PlanSpec, type Timeline } from "./spec";
import { findEmoji } from "./text";

export type PlanError = { path: string; message: string };

const findRepeats = (values: string[]) => values.flatMap((value, index) => (values.indexOf(value) === index ? [] : [index]));

const checkNodesAndEdges = (spec: DependencyGraph | Architecture, path: string): PlanError[] => {
  const ids = spec.nodes.map((node) => node.id);
  return [
    ...findRepeats(ids).map((index) => ({ path: `${path}.nodes.${index}.id`, message: `"${ids[index]}" is used twice` })),
    ...spec.edges.flatMap((edge, index) => {
      const [from, to] = edge;
      const missing = [from, to].flatMap((id, end) =>
        ids.includes(id) ? [] : [{ path: `${path}.edges.${index}.${end}`, message: `No node has the id "${id}"` }],
      );
      return from === to ? [...missing, { path: `${path}.edges.${index}`, message: "An arrow must join two different nodes" }] : missing;
    }),
    ...findRepeats(spec.edges.map(([from, to]) => `${from} ${to}`)).map((index) => ({
      path: `${path}.edges.${index}`,
      message: "This arrow is already drawn",
    })),
  ];
};

const checkGraph = (spec: DependencyGraph, path: string): PlanError[] => {
  let left = spec.nodes.map((node) => node.id);
  for (;;) {
    const ready = left.filter((id) => !spec.edges.some(([from, to]) => to === id && left.includes(from)));
    if (ready.length === 0) break;
    left = left.filter((id) => !ready.includes(id));
  }
  return left.length ? [{ path: `${path}.edges`, message: `These nodes wait for each other in a circle or behind one: ${left.join(", ")}` }] : [];
};

const checkTimeline = (spec: Timeline, path: string): PlanError[] => [
  ...spec.lanes.flatMap((lane, laneIndex) =>
    lane.bars.flatMap((bar, index) => {
      const at = `${path}.lanes.${laneIndex}.bars.${index}`;
      if (bar.to <= bar.from) return [{ path: at, message: '"to" must be after "from"' }];
      return bar.to > spec.length ? [{ path: `${at}.to`, message: `The timeline ends at ${spec.length}` }] : [];
    }),
  ),
  ...(spec.gate && spec.gate.at > spec.length ? [{ path: `${path}.gate.at`, message: `The timeline ends at ${spec.length}` }] : []),
];

const checkArchitecture = (spec: Architecture, path: string): PlanError[] => {
  const ids = spec.nodes.map((node) => node.id);
  const cells = spec.nodes.map((node) => `${node.col},${node.row}`);
  const errors = findRepeats(cells).map((index) => ({
    path: `${path}.nodes.${index}`,
    message: `Column ${spec.nodes[index].col}, row ${spec.nodes[index].row} is already taken`,
  }));
  spec.groups.forEach((group, index) => {
    for (const id of group.nodes.filter((item) => !ids.includes(item))) {
      errors.push({ path: `${path}.groups.${index}.nodes`, message: `No node has the id "${id}"` });
    }
    for (const repeat of findRepeats(group.nodes)) {
      errors.push({ path: `${path}.groups.${index}.nodes.${repeat}`, message: `"${group.nodes[repeat]}" is listed twice` });
    }
  });
  if (errors.length) return errors;

  const bounds = findGroupBounds(spec);
  bounds.forEach((area, index) => {
    const group = spec.groups[index];
    for (const node of spec.nodes) {
      const inside = node.col >= area.left && node.col <= area.right && node.row >= area.top && node.row <= area.bottom;
      if (inside && !group.nodes.includes(node.id)) {
        errors.push({ path: `${path}.groups.${index}`, message: `"${node.id}" sits inside this group but is not in it. Move it or add it` });
      }
    }
    spec.groups.slice(0, index).forEach((other, otherIndex) => {
      const nested = group.nodes.length !== other.nodes.length && (contains(group.nodes, other.nodes) || contains(other.nodes, group.nodes));
      const box = bounds[otherIndex];
      const apart = area.right < box.left || box.right < area.left || area.bottom < box.top || box.bottom < area.top;
      if (!nested && !apart) {
        errors.push({ path: `${path}.groups.${index}`, message: `Groups must be nested or apart, and this one overlaps "${other.label}"` });
      }
    });
  });
  return errors;
};

const checkDiagram = (diagram: Diagram, path: string): PlanError[] => {
  if (diagram.layout === "timeline") return checkTimeline(diagram, path);
  const errors = checkNodesAndEdges(diagram, path);
  if (errors.length) return errors;
  return diagram.layout === "architecture" ? checkArchitecture(diagram, path) : checkGraph(diagram, path);
};

const checkSteps = ({ steps }: PlanSpec): PlanError[] => {
  const errors = steps.flatMap(({ after = [] }, index) =>
    after.flatMap((number, at) => {
      const path = `steps.${index}.after.${at}`;
      if (number === index + 1) return [{ path, message: "A step cannot wait for itself" }];
      return number > steps.length ? [{ path, message: `There is no step ${number}. The last one is ${steps.length}` }] : [];
    }),
  );
  if (errors.length) return errors;
  let left = steps.map((_, index) => index + 1);
  for (;;) {
    const ready = left.filter((number) => !steps[number - 1].after?.some((other) => left.includes(other)));
    if (ready.length === 0) break;
    left = left.filter((number) => !ready.includes(number));
  }
  return left.length ? [{ path: "steps", message: `These steps wait for each other in a circle or behind one: ${left.join(", ")}` }] : [];
};

export const checkSpec = (spec: PlanSpec): PlanError[] => {
  const usual = layoutByPlanType[spec.plan_type];
  const errors = checkDiagram(spec.diagram, "diagram");
  if (spec.diagram.layout !== usual && !spec.layout_reason) {
    errors.push({ path: "layout_reason", message: `The usual layout for "${spec.plan_type}" is "${layoutNames[usual]}". Give a reason for using another one` });
  }
  if (spec.second_diagram) {
    errors.push(...checkDiagram(spec.second_diagram, "second_diagram"));
    if (spec.second_diagram.layout === spec.diagram.layout) {
      errors.push({ path: "second_diagram.layout", message: "A second diagram must use a different layout, so it answers a different question" });
    }
  }
  errors.push(...checkSteps(spec));
  return errors;
};

const allowedTags = new Set(
  "html head meta title style body main header section h1 h2 h3 p b ol ul li dl div dt dd pre figure figcaption details summary code svg defs symbol g rect circle ellipse path text use marker pattern".split(" "),
);

const allowedAttributes = new Set(
  "lang charset name content http-equiv id class role tabindex aria-label aria-describedby aria-hidden data-kind viewBox width height x y rx ry cx cy r d href refX refY markerWidth markerHeight markerUnits orient marker-end patternUnits patternTransform text-anchor".split(" "),
);

const tagPattern = /<\/?([a-z][a-z0-9]*)((?: [A-Za-z-]+="[^"<>]*")*)\/?>/g;

export const checkHtml = (html: string): PlanError[] => {
  const problems = new Set<string>();
  const body = html.replace(/^<!doctype html>/, "");
  const tags = [...body.matchAll(tagPattern)];
  if (tags.length !== body.split("<").length - 1) problems.add("The file has markup the library does not write");
  for (const [, tag, attributes] of tags) {
    if (!allowedTags.has(tag)) problems.add(`The tag "${tag}" is not allowed`);
    for (const [, name, value] of attributes.matchAll(/ ([A-Za-z-]+)="([^"]*)"/g)) {
      if (!allowedAttributes.has(name)) problems.add(`The attribute "${name}" is not allowed`);
      if (name === "href" && !value.startsWith("#")) problems.add("Assets must be inside the file");
      if (name === "marker-end" && !value.startsWith("url(#")) problems.add("Assets must be inside the file");
      if (name === "http-equiv" && value !== "Content-Security-Policy") problems.add("Only the content security policy may be set");
    }
  }
  for (const [, css] of body.matchAll(/<style>([^<]*)<\/style>/g)) {
    if (/@import|url\((?!#)|\/\//.test(css)) problems.add("Styles must not load anything");
  }
  for (const [, kind, content] of body.matchAll(/<g data-kind="([^"]*)">(.*?)<\/g>/g)) {
    const style = kinds[kind as Kind];
    if (!style || !content.includes(style.style) || !new RegExp(`[>\\s]${style.label}</text>`).test(content)) {
      problems.add(`A "${kind}" shape is missing its written label or its border or pattern`);
    }
  }
  if (findEmoji(html)) problems.add("Emojis are not allowed");
  return [...problems].map((message) => ({ path: "", message }));
};
