/** A small menu next to a pod or node, for the actions you can take on it. */

import { escapeHtml } from "./dom";

export interface MenuItem {
  label: string;
  hint?: string;
  run?: () => void;
  danger?: boolean;
}

export class Popover {
  private readonly element: HTMLElement;

  constructor() {
    this.element = document.createElement("div");
    this.element.className = "popover";
    this.element.hidden = true;
    document.body.appendChild(this.element);
    document.addEventListener("click", (event) => {
      if (!this.element.contains(event.target as Node)) this.close();
    }, true);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.close();
    });
  }

  open(anchor: HTMLElement, title: string, items: MenuItem[]): void {
    this.element.innerHTML = `<div class="popover-title">${escapeHtml(title)}</div>` +
      items
        .map((item, i) =>
          item.run
            ? `<button data-item="${i}" class="${item.danger ? "danger" : ""}">${escapeHtml(item.label)}${item.hint ? `<small>${escapeHtml(item.hint)}</small>` : ""}</button>`
            : `<p class="popover-note">${escapeHtml(item.label)}</p>`,
        )
        .join("");
    this.element.querySelectorAll<HTMLElement>("[data-item]").forEach((button) => {
      button.addEventListener("click", () => {
        this.close();
        items[Number(button.dataset.item)].run?.();
      });
    });
    const rect = anchor.getBoundingClientRect();
    this.element.hidden = false;
    const width = this.element.offsetWidth;
    this.element.style.left = `${Math.min(window.innerWidth - width - 8, Math.max(8, rect.left))}px`;
    this.element.style.top = `${rect.bottom + window.scrollY + 6}px`;
  }

  close(): void {
    this.element.hidden = true;
  }
}
