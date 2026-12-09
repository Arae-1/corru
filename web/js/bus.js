/**
 * Lightweight pub/sub event bus for decoupled cross-module communication.
 */

const listeners = new Map();

/**
 * Subscribe to an event. Returns an unsubscribe function.
 * @param {string} event
 * @param {(payload?: any) => void} handler
 * @returns {() => void}
 */
export function on(event, handler) {
  if (!event || typeof handler !== "function") return () => {};
  let set = listeners.get(event);
  if (!set) {
    set = new Set();
    listeners.set(event, set);
  }
  set.add(handler);
  return () => off(event, handler);
}

/**
 * Subscribe to an event for a single invocation.
 * @param {string} event
 * @param {(payload?: any) => void} handler
 * @returns {() => void}
 */
export function once(event, handler) {
  if (typeof handler !== "function") return () => {};
  const wrapper = (payload) => {
    off(event, wrapper);
    handler(payload);
  };
  return on(event, wrapper);
}

/**
 * Unsubscribe a handler from an event.
 * @param {string} event
 * @param {(payload?: any) => void} handler
 */
export function off(event, handler) {
  const set = listeners.get(event);
  if (!set) return;
  set.delete(handler);
  if (set.size === 0) listeners.delete(event);
}

/**
 * Emit an event to all current subscribers.
 * @param {string} event
 * @param {any} [payload]
 */
export function emit(event, payload) {
  const set = listeners.get(event);
  if (!set) return;
  for (const handler of [...set]) {
    handler(payload);
  }
}
