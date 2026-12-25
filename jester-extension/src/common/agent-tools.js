/**
 * The browser agent's tools (browser-agent.js), as a paid model sees them: read the page as an outline of refs,
 * look at it, press, type and scroll with Chrome's own input, several steps in one batch. Modelled on how Claude in
 * Chrome works, in Jester's own words and with Jester's own rules. No tool runs script in the page.
 *
 * checkInput() is what the worker relies on: a model's call is held to these shapes before anything runs, and a
 * call that isn't is answered with what to fix, never run part-way.
 */
import { validateAction, BROWSER_OPS, COMMAND_IDS, ASK_LIMITS } from './agent-actions.js';

export const AGENT_TOOL_LIMITS = Object.freeze({ batch: 30, text: 4000, keys: 200, query: 200, say: 400, wait: 10,
  wheel: 30, chars: 60000, repeat: 50 });

/** What a batch may hold: steps on the page, never questions, endings or other batches. */
export const BATCHABLE = Object.freeze(['click', 'hover', 'drag', 'type', 'key', 'scroll', 'scroll_to', 'set_value', 'wait',
  'screenshot', 'zoom', 'read_page', 'find', 'page_text', 'navigate']);

const REF = { type: 'string', description: 'A ref from read_page or find, like "ref_12".' };
const POINT = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2,
  description: '[x, y] in pixels of the latest screenshot.' };

/**
 * The tools, for a model that can (`vision`) or can't read pictures. `codes`: Jester Desktop can type a verification
 * code that came by text for a sign-in (enter_code): offered only then.
 */
export function agentTools({ vision = false, codes = false } = {}) {
  const tools = [
    { name: 'read_page', description: 'An outline of the page by region (a dialog first, then the main content, menus, footer): a line for each element in view, with a ref ("ref_12") to act on. Same-named elements are separate lines with separate refs. filter "interactive" lists only controls; "all" also lists what is scrolled out of view. A ref reads only inside that element or region, for what a long one left out.',
      input_schema: { type: 'object', properties: { filter: { type: 'string', enum: ['visible', 'interactive', 'all'] }, ref: REF,
        max_chars: { type: 'integer', minimum: 500, maximum: AGENT_TOOL_LIMITS.chars } } } },
    { name: 'find', description: 'Finds elements anywhere on the page by their words or purpose ("search box", "add to cart"), with their refs. Quicker than reading a long page.',
      input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    ...(vision ? [
      { name: 'screenshot', description: 'A picture of the page as the user sees it: for layout, pictures, games, canvases and icons, and to check your work. Coordinates other tools take are pixels in the latest screenshot.',
        input_schema: { type: 'object', properties: {} } },
      { name: 'zoom', description: 'A closer picture of part of the latest screenshot, to read small text or tell icons apart. region: [x0, y0, x1, y1] in that screenshot\'s pixels.',
        input_schema: { type: 'object', properties: { region: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 } }, required: ['region'] } }
    ] : []),
    { name: 'click', description: `Presses with Chrome's real mouse, at a ref (best) or a coordinate${vision ? ' from the latest screenshot' : ''}. clicks 2 or 3 for a double or triple click; button "right" for a menu; modifiers such as "cmd" or "shift" to hold keys while clicking.`,
      input_schema: { type: 'object', properties: { ref: REF, ...(vision ? { coordinate: POINT } : {}), button: { type: 'string', enum: ['left', 'right', 'middle'] },
        clicks: { type: 'integer', minimum: 1, maximum: 3 }, modifiers: { type: 'string' } } } },
    { name: 'hover', description: 'Moves the mouse over a ref or coordinate without pressing (menus that open on hover, tooltips).',
      input_schema: { type: 'object', properties: { ref: REF, ...(vision ? { coordinate: POINT } : {}) } } },
    { name: 'drag', description: 'Presses at one place and lets go at another: sliders, drag and drop, drawing. Each end is a ref or a coordinate.',
      input_schema: { type: 'object', properties: { from_ref: REF, to_ref: REF, ...(vision ? { from: POINT, to: POINT } : {}) } } },
    { name: 'type', description: 'Types text a key at a time where the focus is, as a keyboard does, so a page listening for keys hears each one. ref: click that field first. clear: replace what the field holds. Enter or Tab after it is a separate key step.',
      input_schema: { type: 'object', properties: { text: { type: 'string' }, ref: REF, clear: { type: 'boolean' } }, required: ['text'] } },
    { name: 'key', description: 'Presses keys: one ("Enter", "Escape", "Tab", "ArrowDown", "Backspace", "a"), a shortcut ("cmd+a", "shift+Tab"), or several in turn, separated by spaces ("ArrowDown ArrowDown Enter"). repeat: press the whole sequence that many times.',
      input_schema: { type: 'object', properties: { keys: { type: 'string' }, repeat: { type: 'integer', minimum: 1, maximum: AGENT_TOOL_LIMITS.repeat } }, required: ['keys'] } },
    { name: 'scroll', description: 'Turns the mouse wheel over a ref or coordinate (the middle of the page if neither). amount: wheel notches of about 100 pixels, 5 if not given.',
      input_schema: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'number', minimum: 1, maximum: AGENT_TOOL_LIMITS.wheel }, ref: REF, ...(vision ? { coordinate: POINT } : {}) }, required: ['direction'] } },
    { name: 'scroll_to', description: 'Scrolls until a ref is in view.',
      input_schema: { type: 'object', properties: { ref: REF }, required: ['ref'] } },
    { name: 'set_value', description: 'Sets a field, checkbox, radio or dropdown by ref, without typing: words for a field, "true" or "false" for a box, an option\'s words or value for a dropdown.',
      input_schema: { type: 'object', properties: { ref: REF, value: { type: 'string' } }, required: ['ref', 'value'] } },
    { name: 'page_text', description: 'The page\'s readable text (an article, an email, a list of results), for reading rather than acting.',
      input_schema: { type: 'object', properties: { max_chars: { type: 'integer', minimum: 500, maximum: AGENT_TOOL_LIMITS.chars } } } },
    { name: 'navigate', description: 'Goes to a web address: in this tab when it is already on that site, otherwise in that site\'s tab if one is open, otherwise in a new tab, and the task follows it (the page the user had open is kept). Or goes back, forward or reloads this tab. Only sites the user named or addresses seen on pages: never an address you made up that carries data.',
      input_schema: { type: 'object', properties: { url: { type: 'string' }, go: { type: 'string', enum: ['back', 'forward', 'reload'] } } } },
    { name: 'tabs', description: 'Chrome\'s tabs, windows, history and bookmarks. op: tabs (query?) lists open tabs with their tabId; open (url, or urls) switches to a tab already on that site or opens one; search (query) searches the web; switch (tabId); close (tabId or tabIds); new; next; previous; reopen; window (url?); back, forward, reload, pin, unpin, mute, unmute, duplicate (tabId?); history (query, days?); bookmarks (query); bookmark (title?). The task carries on in a tab it opens or switches to.',
      input_schema: { type: 'object', properties: { op: { type: 'string', enum: [...BROWSER_OPS] }, url: { type: 'string' },
        urls: { type: 'array', items: { type: 'string' } }, query: { type: 'string' }, tabId: { type: 'integer' },
        tabIds: { type: 'array', items: { type: 'integer' } }, index: { type: 'integer' }, title: { type: 'string' },
        color: { type: 'string' }, group: { type: 'string' }, days: { type: 'integer' } }, required: ['op'] } },
    { name: 'media', description: 'Controls the video or music player on this tab, or the one playing in another tab.',
      input_schema: { type: 'object', properties: { control: { type: 'string', enum: [...COMMAND_IDS] } }, required: ['control'] } },
    { name: 'wait', description: 'Waits for the page (loading, an animation, a timer), up to 10 seconds.',
      input_schema: { type: 'object', properties: { seconds: { type: 'number', minimum: 0.1, maximum: AGENT_TOOL_LIMITS.wait } }, required: ['seconds'] } },
    { name: 'batch', description: `Several steps in one go, run in order, stopping at the first that fails. Use it whenever you can see two or more steps ahead: tiles to press in order, a form to fill, typing then Enter. Each item is {"tool": name, "input": what that tool takes alone}. Tools: ${BATCHABLE.join(', ')}.${vision ? ' Coordinates in a batch are in the screenshot taken before it.' : ''}`,
      input_schema: { type: 'object', properties: { actions: { type: 'array', minItems: 1, maxItems: AGENT_TOOL_LIMITS.batch,
        items: { type: 'object', properties: { tool: { type: 'string', enum: BATCHABLE.filter((name) => vision || !['screenshot', 'zoom'].includes(name)) },
          input: { type: 'object' } }, required: ['tool', 'input'] } } }, required: ['actions'] } },
    ...(codes ? [{ name: 'enter_code', description: 'Puts in the verification code that came by text to the user’s Mac, for a sign-in or check the user asked for: Jester types it into the field (ref: the code box, or the first box when there is one per figure), and you never see it. Use it instead of asking for a code. Then press the page’s Continue, Next or Verify if it doesn’t go on by itself, and check the sign-in worked. If no code came, it says so: then finish, saying the user needs to enter it.',
      input_schema: { type: 'object', properties: { ref: REF }, required: ['ref'] } }] : []),
    { name: 'ask_user', description: 'Asks the user one short question and waits for their answer: for a choice only they can make (which profile or account, which of several people, items or plans) that the goal and their earlier choices don\'t settle. options: 2 to 4 short answers, likeliest first. about: what the choice is about ("Hulu profile"), so the answer is remembered. At most 3 per task.',
      input_schema: { type: 'object', properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' }, maxItems: ASK_LIMITS.options },
        about: { type: 'string' } }, required: ['question'] } },
    { name: 'finish', description: 'Ends the task. say: one short sentence Jester speaks (what you did, found, or what stopped you). success: true only once you have seen that the whole goal is done.',
      input_schema: { type: 'object', properties: { say: { type: 'string' }, success: { type: 'boolean' } }, required: ['say', 'success'] } }
  ];
  return tools;
}

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => { throw new Error(message); };
const isRef = (value) => typeof value === 'string' && /^ref_\d+$/.test(value.trim());
function refField(value, what = 'ref') {
  if (!isRef(value)) fail(`${what} must be a ref like "ref_12" from read_page or find.`);
  return value.trim();
}
function pointField(value, what = 'coordinate') {
  if (!Array.isArray(value) || value.length !== 2 || !value.every((n) => Number.isFinite(n) && n >= 0)) fail(`${what} must be [x, y], two numbers of 0 or more.`);
  return [value[0], value[1]];
}
function text(value, what, max, { required = true, keep = false } = {}) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || (required && !value.trim())) fail(`${what} must be words.`);
  if (value.length > max) fail(`${what} is too long (at most ${max} characters).`);
  return keep ? value : value.replace(/\s+/g, ' ').trim();
}
function whole(value, what, low, high, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < low || value > high) fail(`${what} must be a whole number from ${low} to ${high}.`);
  return value;
}
function number(value, what, low, high, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < low || value > high) fail(`${what} must be a number from ${low} to ${high}.`);
  return value;
}
/** One place: exactly one of a ref or a coordinate, or neither when that's allowed. */
function place(input, { refKey = 'ref', pointKey = 'coordinate', optional = false, vision = false, what = 'Say where' } = {}) {
  const hasRef = input[refKey] !== undefined;
  const hasPoint = input[pointKey] !== undefined;
  if (hasRef && hasPoint) fail(`Give ${refKey} or ${pointKey}, not both.`);
  if (hasRef) return { ref: refField(input[refKey], refKey) };
  if (hasPoint) {
    if (!vision) fail('Coordinates need a screenshot, which this model can\'t take: use a ref.');
    return { point: pointField(input[pointKey], pointKey) };
  }
  if (optional) return {};
  return fail(`${what}: give ${refKey}${vision ? ` or ${pointKey}` : ''}.`);
}
function only(input, keys, name) {
  for (const key of Object.keys(input)) if (!keys.includes(key)) fail(`${name} takes ${keys.length ? keys.join(', ') : 'nothing'}; “${key}” isn't one of them.`);
}

/**
 * A call held to its tool's shape, as the worker will run it. Throws with what to fix.
 * @returns {object} the input, tidied (defaults filled, refs trimmed)
 */
export function checkInput(name, input = {}, { vision = false, inBatch = false } = {}) {
  if (!record(input)) fail(`${name} takes an object of fields.`);
  if (input.__unreadable !== undefined) fail('Its fields weren\'t valid JSON.');
  switch (name) {
    case 'read_page': {
      only(input, ['filter', 'ref', 'max_chars'], name);
      const filter = input.filter ?? 'visible';
      if (!['visible', 'interactive', 'all'].includes(filter)) fail('filter is "visible", "interactive" or "all".');
      return { filter, ...(input.ref !== undefined ? { ref: refField(input.ref) } : {}),
        ...(input.max_chars !== undefined ? { max_chars: whole(input.max_chars, 'max_chars', 500, AGENT_TOOL_LIMITS.chars) } : {}) };
    }
    case 'find':
      only(input, ['query'], name);
      return { query: text(input.query, 'query', AGENT_TOOL_LIMITS.query) };
    case 'screenshot':
      if (!vision) fail('This model can\'t read pictures: use read_page.');
      only(input, [], name);
      return {};
    case 'zoom': {
      if (!vision) fail('This model can\'t read pictures: use read_page.');
      only(input, ['region'], name);
      const region = input.region;
      if (!Array.isArray(region) || region.length !== 4 || !region.every((n) => Number.isFinite(n) && n >= 0)) fail('region must be [x0, y0, x1, y1].');
      if (region[2] - region[0] < 4 || region[3] - region[1] < 4) fail('region must be at least 4 pixels each way, with x1 > x0 and y1 > y0.');
      return { region };
    }
    case 'click': {
      only(input, ['ref', 'coordinate', 'button', 'clicks', 'modifiers'], name);
      const button = input.button ?? 'left';
      if (!['left', 'right', 'middle'].includes(button)) fail('button is "left", "right" or "middle".');
      const modifiers = text(input.modifiers, 'modifiers', 40, { required: false });
      if (modifiers && !/^(?:(?:shift|ctrl|control|alt|option|cmd|command|meta)\+?)+$/i.test(modifiers.replace(/\s+/g, ''))) fail('modifiers are shift, ctrl, alt and cmd, joined with "+".');
      return { ...place(input, { vision, what: 'Say what to click' }), button, clicks: whole(input.clicks, 'clicks', 1, 3, 1), ...(modifiers ? { modifiers } : {}) };
    }
    case 'hover':
      only(input, ['ref', 'coordinate'], name);
      return place(input, { vision, what: 'Say where to point' });
    case 'drag': {
      only(input, ['from_ref', 'to_ref', 'from', 'to'], name);
      const from = place(input, { refKey: 'from_ref', pointKey: 'from', vision, what: 'Say where the drag starts' });
      const to = place(input, { refKey: 'to_ref', pointKey: 'to', vision, what: 'Say where the drag ends' });
      return { from, to };
    }
    case 'type': {
      only(input, ['text', 'ref', 'clear'], name);
      const typed = text(input.text, 'text', AGENT_TOOL_LIMITS.text, { keep: true });
      if (input.clear !== undefined && typeof input.clear !== 'boolean') fail('clear is true or false.');
      return { text: typed, ...(input.ref !== undefined ? { ref: refField(input.ref) } : {}), clear: input.clear === true };
    }
    case 'key': {
      only(input, ['keys', 'repeat'], name);
      const keys = text(input.keys, 'keys', AGENT_TOOL_LIMITS.keys);
      return { keys, repeat: whole(input.repeat, 'repeat', 1, AGENT_TOOL_LIMITS.repeat, 1) };
    }
    case 'scroll': {
      only(input, ['direction', 'amount', 'ref', 'coordinate'], name);
      if (!['up', 'down', 'left', 'right'].includes(input.direction)) fail('direction is up, down, left or right.');
      return { direction: input.direction, amount: number(input.amount, 'amount', 1, AGENT_TOOL_LIMITS.wheel, 5), ...place(input, { vision, optional: true }) };
    }
    case 'scroll_to':
      only(input, ['ref'], name);
      return { ref: refField(input.ref) };
    case 'enter_code':
      if (inBatch) fail('enter_code waits for a code and may ask the user: call it on its own, not in a batch.');
      only(input, ['ref'], name);
      return { ref: refField(input.ref) };
    case 'set_value': {
      only(input, ['ref', 'value'], name);
      const value = typeof input.value === 'boolean' || typeof input.value === 'number' ? String(input.value) : input.value;
      return { ref: refField(input.ref), value: text(value, 'value', AGENT_TOOL_LIMITS.text, { required: false, keep: true }) ?? fail('value must be words.') };
    }
    case 'page_text':
      only(input, ['max_chars'], name);
      return input.max_chars !== undefined ? { max_chars: whole(input.max_chars, 'max_chars', 500, AGENT_TOOL_LIMITS.chars) } : {};
    case 'navigate': {
      only(input, ['url', 'go'], name);
      if ((input.url === undefined) === (input.go === undefined)) fail('Give url, or go: "back", "forward" or "reload".');
      if (input.go !== undefined) {
        if (!['back', 'forward', 'reload'].includes(input.go)) fail('go is "back", "forward" or "reload".');
        return { go: input.go };
      }
      const url = text(input.url, 'url', 2000);
      validateAction({ action: 'navigate', url });
      return { url };
    }
    case 'tabs': {
      const { action: _, ...rest } = validateAction({ action: 'browser', ...input });
      return rest;
    }
    case 'media':
      only(input, ['control'], name);
      if (!COMMAND_IDS.includes(input.control)) fail(`control is one of ${COMMAND_IDS.join(', ')}.`);
      return { control: input.control };
    case 'wait':
      only(input, ['seconds'], name);
      return { seconds: number(input.seconds, 'seconds', 0.1, AGENT_TOOL_LIMITS.wait) ?? fail('seconds is needed.') };
    case 'batch': {
      if (inBatch) fail('A batch can\'t hold another batch.');
      only(input, ['actions'], name);
      const actions = input.actions;
      if (!Array.isArray(actions) || !actions.length) fail('actions must be a list of at least one step.');
      if (actions.length > AGENT_TOOL_LIMITS.batch) fail(`A batch holds at most ${AGENT_TOOL_LIMITS.batch} steps.`);
      return { actions: actions.map((item, index) => {
        const where = `Step ${index + 1}`;
        if (!record(item) || typeof item.tool !== 'string') fail(`${where} must be {"tool": name, "input": {...}}.`);
        if (!BATCHABLE.includes(item.tool)) fail(`${where}: ${item.tool} can't be in a batch (it holds ${BATCHABLE.join(', ')}).`);
        try {
          return { tool: item.tool, input: checkInput(item.tool, item.input ?? {}, { vision, inBatch: true }) };
        } catch (error) { return fail(`${where} (${item.tool}): ${error.message}`); }
      }) };
    }
    case 'ask_user': {
      only(input, ['question', 'options', 'about'], name);
      // The tidied copy: one way to answer said once, the question in single spaces.
      const { action: _, ...rest } = validateAction({ action: 'ask', question: input.question,
        ...(input.options !== undefined ? { options: input.options } : {}), ...(input.about !== undefined ? { about: input.about } : {}) });
      return rest;
    }
    case 'finish': {
      only(input, ['say', 'success'], name);
      if (typeof input.success !== 'boolean') fail('success must be true or false.');
      return { say: text(input.say, 'say', AGENT_TOOL_LIMITS.say), success: input.success };
    }
    default:
      return fail(`There's no tool called ${String(name).slice(0, 40)}.`);
  }
}
