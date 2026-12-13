/** DOM ids and small HTML helpers shared by the UI modules. */

export function podElementId(namespace: string | undefined, name: string | undefined): string {
  return `pod-${namespace ?? "default"}-${name ?? ""}`;
}

export function nodeElementId(name: string): string {
  return `node-${name}`;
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

/** report-builder-7cf4867f86-6m1d2 → report-builder-…6m1d2 */
export function shortPodName(name: string | undefined): string {
  return (name ?? "").replace(/^([a-z-]+?)-[a-z0-9]{8,10}-([a-z0-9]{5})$/, "$1-…$2");
}

const renderedHtml = new WeakMap<Element, string>();

/** Sets innerHTML only if the html differs from what this function set last time. */
export function setHtml(root: ParentNode, selector: string, html: string): void {
  const element = root.querySelector(selector);
  if (!element || renderedHtml.get(element) === html) return;
  renderedHtml.set(element, html);
  element.innerHTML = html;
}
