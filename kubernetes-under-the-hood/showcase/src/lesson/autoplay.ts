/**
 * Demo mode (open the page with ?autoplay): runs through the lesson on its own.
 * Useful to present without clicking, and to check that everything works.
 */

import type { LessonContext, Step } from "./steps";

const PAUSE_MS = 9_000;

/** Step index and action index, in the order they are played. */
const SCRIPT: [number, number][] = [
  [1, 0], // deploy db
  [2, 0], // deploy backend
  [2, 1], // deploy frontend
  [3, 0], // start traffic
  [4, 0], // scale frontend to 6
  [4, 1], // scale backend to 4
  [4, 2], // scale db to 3
  [4, 3], // back to the defaults
  [5, 0], // delete a pod
  [6, 0], // break a container
  [7, 0], // power off a worker
  [7, 1], // delete the node
  [9, 0], // rolling update
  [10, 0], // scale db to 3
  [10, 1], // delete one db pod: data kept
  [10, 2], // delete all db pods: data lost
];

export async function autoplay(steps: Step[], context: LessonContext, onStep: (index: number) => void, wait: (ms: number) => Promise<void>): Promise<void> {
  for (const [stepIndex, actionIndex] of SCRIPT) {
    const action = steps[stepIndex].actions[actionIndex];
    onStep(stepIndex);
    for (let tries = 0; action.blockedBy?.(context) && tries < 30; tries += 1) await wait(1_000);
    await action.run(context);
    await wait(stepIndex === 7 && actionIndex === 0 ? 3 * PAUSE_MS : PAUSE_MS);
  }
}
