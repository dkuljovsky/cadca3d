// Cooperative scheduling helpers for long startup builds.
//
// Startup assembles the whole city on the main thread. Yielding to the browser
// between small slices lets it paint the loading screen, animate the progress
// bar and keep the tab responsive instead of freezing until the scene is built.

export const yieldToBrowser = () =>
  globalThis.scheduler?.yield
    ? globalThis.scheduler.yield()
    : new Promise((r) => setTimeout(r, 0));

// Returns an async time-slice throttle: calling it yields to the browser only
// once `budgetMs` has elapsed since the previous yield. Callers can invoke it
// often (every row / building) because it is nearly free when no yield is due.
export function createTimeSlicer(budgetMs = 12) {
  let last = performance.now();
  return async function timeSlice() {
    const now = performance.now();
    if (now - last < budgetMs) return;
    await yieldToBrowser();
    last = performance.now();
  };
}
