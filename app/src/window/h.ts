// The window's markup: `h` describes elements, `render` makes the page match, changing only what
// differs, so a refresh keeps focus, half-typed text and scroll. Never an inline style or HTML
// string: the window's CSP blocks the first, and text from GitHub or Alfred must stay text.

/** Attributes, `on*` handlers (lower case: `onclick`) and `key`. Null, undefined and false: left out. */
export type Props = Record<string, unknown> & { key?: string; style?: never };

export interface VNode {
  tag: string;
  key: string | null;
  props: Props;
  children: (VNode | string)[];
}

export type Child = VNode | string | number | null | undefined | false | Child[];

const SVG = "http://www.w3.org/2000/svg";

/** Describes one element. Give each item of a list that changes a `key`, unique in its parent. */
export function h(tag: string, props?: Props | null, ...children: Child[]): VNode {
  const { key = null, ...rest } = props ?? {};
  return { tag, key: key as string | null, props: rest as Props, children: flat(children) };
}

function flat(children: Child[]): (VNode | string)[] {
  return children.flatMap((child) => {
    if (Array.isArray(child)) return flat(child);
    if (child === null || child === undefined || child === false || child === "") return [];
    return [typeof child === "number" ? String(child) : child];
  });
}

/** What each node on the page was last made from. */
const made = new WeakMap<Node, VNode | string>();

/** Makes `root` hold exactly `node`; with another `page` than the last time, one made anew. */
export function render(root: Element, node: VNode, page: string | null = null): void {
  const focused = document.activeElement;
  children(root, [page === null ? node : { ...node, key: `${page} ${node.key ?? ""}` }]);
  // Moving an element drops its focus; one that is gone has none to give back.
  if (focused instanceof HTMLElement && focused !== document.activeElement && focused.isConnected) {
    focused.focus({ preventScroll: true });
  }
}

function fits(node: Node, next: VNode | string): boolean {
  const was = made.get(node);
  if (was === undefined || typeof was === "string" || typeof next === "string") {
    return typeof was === "string" && typeof next === "string";
  }
  return was.tag === next.tag && was.key === next.key;
}

function children(parent: Element, next: (VNode | string)[]): void {
  const left = new Set<Node>(parent.childNodes);
  const found = next.map((child) => {
    const match = [...left].find((node) => fits(node, child));
    if (match) left.delete(match);
    return match;
  });
  for (const node of left) parent.removeChild(node);
  let at = parent.firstChild;
  next.forEach((child, i) => {
    const node = found[i] ?? create(child, parent);
    if (node === at) at = at.nextSibling;
    else parent.insertBefore(node, at);
    update(node, child);
  });
}

function create(child: VNode | string, parent: Element): Node {
  if (typeof child === "string") return document.createTextNode(child);
  const svg =
    child.tag === "svg" || (parent.namespaceURI === SVG && parent.tagName !== "foreignObject");
  return svg ? document.createElementNS(SVG, child.tag) : document.createElement(child.tag);
}

function update(node: Node, next: VNode | string): void {
  const was = made.get(node);
  made.set(node, next);
  if (typeof next === "string") {
    if (was !== next) node.nodeValue = next;
    return;
  }
  const element = node as Element;
  children(element, next.children); // before the props: a <select>'s value needs its options
  const old = typeof was === "object" ? was.props : {};
  for (const name of new Set([...Object.keys(old), ...Object.keys(next.props)])) {
    set(element, name, next.props[name]);
  }
}

/** Kept as properties, where the user's typing also lands, with what each is when left out. */
const LIVE: Record<string, unknown> = { value: "", checked: false };

function set(element: Element, name: string, value: unknown): void {
  if (name === "style") throw new Error("no inline styles: the window's CSP blocks them");
  const on = name.startsWith("on");
  if (on || name in LIVE) setLive(element, name, value ?? (on ? null : LIVE[name]));
  else setAttribute(element, name, value === true ? "" : value);
}

/** Only when it differs: setting an input's text again would move its caret. */
function setLive(element: Element, name: string, value: unknown): void {
  const live = element as unknown as Record<string, unknown>;
  if (live[name] !== value) live[name] = value;
}

function setAttribute(element: Element, name: string, value: unknown): void {
  if (value === null || value === undefined || value === false) element.removeAttribute(name);
  else if (element.getAttribute(name) !== String(value)) element.setAttribute(name, String(value));
}
