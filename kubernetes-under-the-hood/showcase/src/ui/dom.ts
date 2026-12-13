/** DOM ids and small HTML helpers shared by the UI modules. */

export type ComponentKind =
  | "apiserver"
  | "etcd"
  | "scheduler"
  | "controller-manager"
  | "kubelet"
  | "kube-proxy"
  | "coredns";

/** A component instance in the diagram: a kind on a node, or one of the two clients. */
export type ComponentRef = { kind: ComponentKind; node: string } | { kind: "kubectl" } | { kind: "users" };

export function componentId(ref: ComponentRef): string {
  return "node" in ref ? `c-${ref.kind}-${ref.node}` : `c-${ref.kind}`;
}

export function podElementId(namespace: string | undefined, name: string | undefined): string {
  return `pod-${namespace ?? "default"}-${name ?? ""}`;
}

export function nodeElementId(name: string): string {
  return `node-${name}`;
}

export function byId(id: string): HTMLElement | null {
  return document.getElementById(id);
}

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function requireElement<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`element ${selector} not found`);
  return element;
}

/** Center of an element, relative to another element. */
export function centerOf(element: Element, relativeTo: Element): { x: number; y: number } {
  const rect = element.getBoundingClientRect();
  const origin = relativeTo.getBoundingClientRect();
  return { x: rect.left - origin.left + rect.width / 2, y: rect.top - origin.top + rect.height / 2 };
}

/** Restarts a CSS animation class on an element. */
export function flash(element: Element | null, className: string, durationMs = 900): void {
  if (!element) return;
  element.classList.remove(className);
  void (element as HTMLElement).offsetWidth;
  element.classList.add(className);
  window.setTimeout(() => element.classList.remove(className), durationMs);
}

/** Calls fn at most once per animation frame. */
export function throttleToFrame(fn: () => void): () => void {
  let scheduled = false;
  return () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      fn();
    });
  };
}

export function shortPodName(name: string | undefined): string {
  return (name ?? "").replace(/^([a-z]+)-[a-z0-9]{8,10}-([a-z0-9]{5})$/, "$1-…$2");
}

const renderedHtml = new WeakMap<Element, string>();

/** Sets innerHTML only if the html differs from what this function set last time. */
export function setHtml(root: ParentNode, selector: string, html: string): void {
  const element = root.querySelector(selector);
  if (!element || renderedHtml.get(element) === html) return;
  renderedHtml.set(element, html);
  element.innerHTML = html;
}
