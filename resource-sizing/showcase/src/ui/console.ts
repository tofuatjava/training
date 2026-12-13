/** A terminal that shows the kubectl commands behind every button. */

import type { ConsoleLine } from "../app/kubectl";
import { escapeHtml } from "./dom";

const MAX_LINES = 200;

export class Console {
  private lines: ConsoleLine[] = [];

  constructor(private readonly root: HTMLElement) {
    this.write({ kind: "comment", text: "# Every button runs the kubectl command shown here." });
  }

  write(line: ConsoleLine): void {
    this.lines = [...this.lines, line].slice(-MAX_LINES);
    this.root.innerHTML = this.lines
      .map((l) => `<div class="line ${l.kind}">${l.kind === "command" ? "$ " : ""}${escapeHtml(l.text)}</div>`)
      .join("");
    this.root.scrollTop = this.root.scrollHeight;
  }
}
