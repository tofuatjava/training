/**
 * Demo mode (open the page with ?autoplay): runs through the lesson on its own.
 * Useful to present without clicking, and to check that everything works.
 */

import type { LessonContext, Step } from "./steps";

const PAUSE_MS = 8_000;

/** Step index, action index and, where the cluster needs longer, the pause after it. */
const SCRIPT: [number, number, number?][] = [
  [0, 0], // describe node
  [1, 0], // quota 3 CPU
  [1, 1, 10_000], // frontend: rejected
  [1, 2], // LimitRange
  [1, 3], // describe pod
  [2, 0], // catalog
  [2, 1], // search
  [2, 2, 10_000], // cart: exceeded quota
  [2, 3], // describe quota
  [3, 0], // quota 10 CPU
  [3, 1, 10_000], // search 4: Pending
  [3, 2], // describe node
  [3, 3], // search 2
  [4, 0, 10_000], // recommendation: Pending
  [4, 1], // top pods
  [5, 0, 16_000], // right-size search: recommendation runs
  [5, 1, 12_000], // right-size cart
  [6, 0], // traffic
  [6, 1], // report-builder
  [6, 2, 14_000], // busy: frontend starved
  [7, 0, 12_000], // limit 4: no change
  [7, 1, 12_000], // limit 1: fixed
  [7, 2, 16_000], // no limit, frontend requests 400m
  [8, 0, 40_000], // leak: MemoryPressure, eviction
  [8, 1, 40_000], // memory limit: OOMKilled, CrashLoopBackOff
  [8, 2], // describe pod
  [8, 3], // idle
  [9, 0], // summary
];

export async function autoplay(steps: Step[], context: LessonContext, onStep: (index: number) => void, wait: (ms: number) => Promise<void>): Promise<void> {
  for (const [stepIndex, actionIndex, pause] of SCRIPT) {
    const action = steps[stepIndex].actions[actionIndex];
    onStep(stepIndex);
    for (let tries = 0; action.blockedBy?.(context) && tries < 30; tries += 1) await wait(1_000);
    await action.run(context);
    await wait(pause ?? PAUSE_MS);
  }
}
