/**
 * The steps of a reply still being written: the reply tool's input as far as Claude has written it (model-client.js
 * onCall), read for each action whose object is whole, so a step can be done while the model writes the rest.
 *
 * After OpenAI's Skydive (2026-12-14), which acts before it has finished taking everything in: a step's reply is
 * {"task", "action" or "actions", "memory"} (prompt.js), with the action written before the memory, so the first
 * action is whole a good while before the reply has ended (`npm run hands-speed` measures by how much).
 */

/**
 * The actions whole so far in `partial`, a reply object's JSON as far as it's been written: the object under
 * "action", or each object of the array under "actions", in order. Anything not yet closed, or not JSON once it is,
 * is left out. Keys are read at the reply's top level only, so an "action" inside a value is nobody's step.
 * @param {string} partial
 * @returns {object[]}
 */
export function wholeActions(partial) {
  const text = String(partial ?? '');
  const found = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  /** Where the string being read began, when it's at the top level (it may be a key). */
  let stringAt = -1;
  /** The last whole string at the top level, and the key it became when a colon followed it. */
  let lastString = '';
  let key = '';
  /** Where the action object being read began. */
  let objectAt = -1;
  /** The depth an action's own braces are at: 2 for "action": {…}, 3 for "actions": [{…}]. */
  const actionDepth = () => (key === 'action' ? 2 : key === 'actions' ? 3 : -1);
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') {
        inString = false;
        if (stringAt >= 0) {
          lastString = text.slice(stringAt, at + 1);
          stringAt = -1;
        }
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      if (depth === 1) stringAt = at;
    } else if (char === ':' && depth === 1) {
      try {
        key = JSON.parse(lastString);
      } catch {
        key = '';
      }
    } else if (char === ',' && depth === 1) key = '';
    else if (char === '{' || char === '[') {
      depth += 1;
      if (char === '{' && depth === actionDepth()) objectAt = at;
    } else if (char === '}' || char === ']') {
      if (char === '}' && objectAt >= 0 && depth === actionDepth()) {
        try {
          const action = JSON.parse(text.slice(objectAt, at + 1));
          if (action && typeof action === 'object' && !Array.isArray(action)) found.push(action);
        } catch {
          // Not an object after all: left for the whole reply to settle.
        }
        objectAt = -1;
      }
      depth -= 1;
    }
  }
  return found;
}

/**
 * Follows one reply as it's written (onCall's input so far, each time it grows) and hands on each action the moment
 * it's whole, once, in order. A reply that starts over (the same request asked of another model, a shorter input
 * than before) is no longer followed: what was handed on stands, and nothing more comes from the stream.
 * @param {(action:object, index:number) => void} onAction
 */
export function followReply(onAction) {
  let handed = 0;
  let seen = '';
  let over = false;
  return {
    /** The reply tool's input so far. */
    take(name, sofar) {
      if (over || (name && name !== 'reply')) return;
      const text = String(sofar ?? '');
      // Another start: what it hands on from here is another reply's.
      if (!text.startsWith(seen)) {
        over = true;
        return;
      }
      seen = text;
      const actions = wholeActions(text);
      while (handed < actions.length) {
        const index = handed;
        handed += 1;
        onAction(actions[index], index);
      }
    },
    /** How many actions have been handed on. */
    handed: () => handed,
    /** The stream started over, and was left. */
    restarted: () => over
  };
}
