// The drag preview and the two glass renderers need the same timestamp.
// Resolve pointer geometry before rendering so a just-moved face never waits
// an extra frame for its rim. A renderer rescheduling itself waits until next frame.
export function createMotionFrames(
  request: (callback: FrameRequestCallback) => number,
  cancel: (handle: number) => void,
) {
  const input = new Map<number, FrameRequestCallback>();
  const paint = new Map<number, FrameRequestCallback>();
  let next = 0, running = false, pending: number | undefined;

  function drain(tasks: Map<number, FrameRequestCallback>, timestamp: number) {
    const end = next;
    for (const [id, callback] of tasks) {
      if (id > end) break;
      tasks.delete(id);
      try { callback(timestamp); }
      catch (error) { queueMicrotask(() => { throw error; }); }
    }
  }
  function frame(timestamp: number) {
    pending = undefined;
    running = true;
    drain(input, timestamp);
    drain(paint, timestamp);
    running = false;
    schedule();
  }
  function schedule() {
    if (!running && pending === undefined && (input.size || paint.size)) pending = request(frame);
  }
  return {
    input(callback: FrameRequestCallback) {
      const id = ++next;
      input.set(id, callback);
      schedule();
      return id;
    },
    paint(callback: FrameRequestCallback) {
      const id = ++next;
      paint.set(id, callback);
      schedule();
      return id;
    },
    cancel(id: number) {
      input.delete(id);
      paint.delete(id);
      if (pending !== undefined && !input.size && !paint.size) {
        cancel(pending);
        pending = undefined;
      }
    },
  };
}

export const motionFrames = createMotionFrames(
  callback => requestAnimationFrame(callback),
  handle => cancelAnimationFrame(handle),
);
