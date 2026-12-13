/** Shows the lesson one step at a time, with the buttons for each step. */

import type { LessonContext, Step } from "../lesson/steps";
import { escapeHtml, requireElement, setHtml } from "./dom";

export class Guide {
  private current = 0;
  private running = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly steps: Step[],
    private readonly context: LessonContext,
  ) {
    root.innerHTML = `
      <nav class="step-nav" data-nav></nav>
      <article class="step" data-step></article>
      <div class="step-actions" data-actions></div>
      <div class="step-pager">
        <button data-prev class="ghost">← Back</button>
        <button data-next class="ghost">Next →</button>
      </div>`;
    root.addEventListener("click", (event) => this.onClick(event));
    this.render();
  }

  /** Re-checks which actions are possible; call when the cluster changes. */
  refresh(): void {
    this.renderActions();
  }

  private onClick(event: Event): void {
    const target = event.target as HTMLElement;
    if (target.closest("[data-prev]")) this.goTo(this.current - 1);
    else if (target.closest("[data-next]")) this.goTo(this.current + 1);
    const goto = target.closest<HTMLElement>("[data-goto]")?.dataset.goto;
    if (goto !== undefined) this.goTo(Number(goto));
    const action = target.closest<HTMLElement>("[data-action]")?.dataset.action;
    if (action !== undefined) void this.runAction(Number(action));
  }

  goTo(index: number): void {
    this.current = Math.max(0, Math.min(this.steps.length - 1, index));
    this.render();
  }

  private async runAction(index: number): Promise<void> {
    const action = this.steps[this.current].actions[index];
    if (!action || this.running || action.blockedBy?.(this.context)) return;
    this.running = true;
    this.renderActions();
    try {
      await action.run(this.context);
    } finally {
      this.running = false;
      this.renderActions();
    }
  }

  private render(): void {
    const step = this.steps[this.current];
    setHtml(
      this.root,
      "[data-nav]",
      this.steps
        .map((s, i) => `<button data-goto="${i}" class="${i === this.current ? "active" : ""}" title="${escapeHtml(s.title)}">${i + 1}</button>`)
        .join(""),
    );
    requireElement(this.root, "[data-step]").innerHTML = `<p class="part">${escapeHtml(step.part)}</p><h2>${escapeHtml(step.title)}</h2>${step.body}`;
    requireElement<HTMLButtonElement>(this.root, "[data-prev]").disabled = this.current === 0;
    requireElement<HTMLButtonElement>(this.root, "[data-next]").disabled = this.current === this.steps.length - 1;
    this.renderActions();
  }

  private renderActions(): void {
    const step = this.steps[this.current];
    setHtml(
      this.root,
      "[data-actions]",
      step.actions
        .map((action, i) => {
          const blocked = action.blockedBy?.(this.context);
          return `<button class="action" data-action="${i}" ${blocked || this.running ? "disabled" : ""}>${escapeHtml(action.label)}</button>
                  ${blocked ? `<small class="blocked">${escapeHtml(blocked)}</small>` : ""}`;
        })
        .join(""),
    );
  }
}
