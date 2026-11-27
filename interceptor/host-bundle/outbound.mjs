/**
 * Outbound routing: the click-to-agent channel.
 *
 * Both sides mean the same thing by a user action — a bounded record of which
 * named event fired on which surface, from which component, with resolved
 * context. They disagree on the wire:
 *
 * - dsh-a2ui sends one ordinary user message beginning `[A2UI action]`, with a
 *   fenced `{"version":"1.0","action":{...}}` block.
 * - dsh-ag-ui requires `forwardedProps.a2uiAction.userAction` *and* the message
 *   list to end with a synthetic `log_a2ui_event` assistant call plus its tool
 *   result. The gateway validates both halves against each other before it
 *   admits anything, so a half-built pair is worse than no pair.
 *
 * The result text below is reproduced exactly; a byte of drift makes the
 * gateway reject the whole run with `INVALID_A2UI_ACTION`.
 */
import { createHash } from 'node:crypto'

export const A2UI_ACTION_PREFIX = '[A2UI action]'
export const A2UI_PROTOCOL_VERSION = '1.0'
export const AG_UI_ACTION_TOOL = 'log_a2ui_event'

/** Keys the AG-UI action envelope admits; anything else is a protocol error. */
export const AG_UI_ACTION_FIELDS = ['name', 'surfaceId', 'sourceComponentId', 'context', 'timestamp']

/** Canonical JSON: recursively sorted keys, arrays in order, UTF-16 code-unit sort. */
export function canonicalJsonStringify(value) {
  if (value === null) return 'null'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJsonStringify(value[key])}`).join(',')}}`
  }
  return 'null'
}

/**
 * Reproduce `formatA2UIActionResult` from dsh-ag-ui `src/thread.ts` exactly.
 *
 * Note the context is stringified in *natural* key order here; only the durable
 * message text below uses the canonical form.
 */
export function formatA2UIActionResult(action) {
  const name = typeof action?.name === 'string' ? action.name : 'unknown_action'
  const surfaceId = typeof action?.surfaceId === 'string' ? action.surfaceId : 'unknown_surface'
  let message = `User performed action "${name}" on surface "${surfaceId}"`
  if (typeof action?.sourceComponentId === 'string' && action.sourceComponentId !== '') {
    message += ` (component: ${action.sourceComponentId})`
  }
  message += `. Context: ${action?.context === undefined ? '{}' : JSON.stringify(action.context)}`
  return message
}

/** The exact durable text dsh-ag-ui stores for an admitted action. */
export function durableActionText(action) {
  return `${formatA2UIActionResult(action)}\n\nA2UI user action JSON: ${canonicalJsonStringify(action)}`
}

/**
 * Parse the user message dsh-a2ui queues when an `action.event` fires.
 *
 * @param {unknown} text
 * @returns {{ ok: true, action: Record<string, unknown>, userMessage?: string, version: string }
 *   | { ok: false, code: string, message: string }}
 */
export function parseA2UIActionText(text) {
  if (typeof text !== 'string') return { ok: false, code: 'FAULT_INVALID_TEXT', message: 'Action text must be a string.' }
  const trimmed = text.trim()
  if (!trimmed.startsWith(A2UI_ACTION_PREFIX)) {
    return { ok: false, code: 'FAULT_NOT_A2UI_ACTION', message: `Action text must start with "${A2UI_ACTION_PREFIX}".` }
  }
  const afterPrefix = trimmed.slice(A2UI_ACTION_PREFIX.length)
  const fence = afterPrefix.indexOf('```json')
  if (fence < 0) {
    return { ok: false, code: 'FAULT_INVALID_TEXT', message: 'Action text is missing its ```json block.' }
  }
  const head = afterPrefix.slice(0, fence).trim()
  const body = afterPrefix.slice(fence + '```json'.length)
  const end = body.indexOf('```')
  if (end < 0) return { ok: false, code: 'FAULT_INVALID_TEXT', message: 'Action text has an unterminated json block.' }
  let parsed
  try {
    parsed = JSON.parse(body.slice(0, end).trim())
  } catch (error) {
    return { ok: false, code: 'FAULT_INVALID_TEXT', message: `Action text is not valid JSON: ${error.message}` }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, code: 'FAULT_INVALID_TEXT', message: 'Action text must decode to a JSON object.' }
  }
  const version = typeof parsed.version === 'string' ? parsed.version : A2UI_PROTOCOL_VERSION
  if (parsed.version !== undefined && version !== A2UI_PROTOCOL_VERSION) {
    return { ok: false, code: 'FAULT_VERSION_MISMATCH', message: `Action declares version ${JSON.stringify(parsed.version)}, expected "1.0".` }
  }
  const action = parsed.action !== undefined && parsed.action !== null && typeof parsed.action === 'object' && !Array.isArray(parsed.action)
    ? parsed.action
    : parsed
  return {
    ok: true,
    action,
    ...(head === '' ? {} : { userMessage: head }),
    version,
  }
}

/**
 * Narrow an action to the five keys AG-UI admits, with its exact type rules.
 *
 * @returns {{ ok: true, action: Record<string, unknown>, dropped: string[] }
 *   | { ok: false, code: string, message: string }}
 */
export function sanitizeAction(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, code: 'FAULT_INVALID_ACTION', message: 'A user action must be an object.' }
  }
  const dropped = Object.keys(input).filter((key) => !AG_UI_ACTION_FIELDS.includes(key))
  for (const field of ['name', 'surfaceId', 'sourceComponentId', 'timestamp']) {
    if (input[field] !== undefined && typeof input[field] !== 'string') {
      return { ok: false, code: 'FAULT_INVALID_ACTION', message: `Action field ${field} must be a string.` }
    }
  }
  if (input.context !== undefined && (input.context === null || typeof input.context !== 'object' || Array.isArray(input.context))) {
    return { ok: false, code: 'FAULT_INVALID_ACTION', message: 'Action context must be a plain object.' }
  }
  const action = {}
  for (const field of AG_UI_ACTION_FIELDS) {
    if (input[field] !== undefined) action[field] = structuredClone(input[field])
  }
  return { ok: true, action, dropped }
}

/** Deterministic fallback id for a synthetic pair when the caller supplies none. */
export function actionDeliveryId(action) {
  return `a2ui-${createHash('sha256').update(canonicalJsonStringify(action), 'utf8').digest('hex').slice(0, 16)}`
}

/**
 * Build the exactly-shaped delivery dsh-ag-ui admits: forwarded props plus the
 * trailing synthetic pair.
 *
 * @param {Record<string, unknown>} rawAction the action parsed from a2ui text
 * @param {{ resultId?: string, callId?: string }} [options]
 * @returns {{
 *   status: 'ready' | 'blocked',
 *   forwardedProps?: { a2uiAction: { userAction: Record<string, unknown> } },
 *   messages?: Array<Record<string, unknown>>,
 *   dropped?: string[],
 *   warnings: Array<{ code: string, message: string }>,
 *   faults: Array<{ code: string, message: string }>,
 * }}
 */
export function toAgUiActionDelivery(rawAction, options = {}) {
  const warnings = []
  const sanitized = sanitizeAction(rawAction)
  if (!sanitized.ok) return { status: 'blocked', warnings, faults: [{ code: sanitized.code, message: sanitized.message }] }
  const { action, dropped } = sanitized
  if (dropped.length > 0) {
    warnings.push({
      code: 'WARN_ACTION_FIELDS_DROPPED',
      message: `Dropped ${dropped.join(', ')}: the AG-UI action envelope admits only ${AG_UI_ACTION_FIELDS.join(', ')}.`,
    })
  }
  const callId = options.callId ?? actionDeliveryId(action)
  const resultId = options.resultId ?? callId
  const assistant = {
    id: `${resultId}:call`,
    role: 'assistant',
    content: '',
    toolCalls: [{
      id: callId,
      type: 'function',
      function: { name: AG_UI_ACTION_TOOL, arguments: JSON.stringify(action) },
    }],
  }
  const result = {
    id: `${resultId}:result`,
    role: 'tool',
    toolCallId: callId,
    content: formatA2UIActionResult(action),
  }
  return {
    status: 'ready',
    forwardedProps: { a2uiAction: { userAction: action } },
    messages: [assistant, result],
    dropped,
    warnings,
    faults: [],
  }
}

/**
 * The reverse direction: rebuild the user message dsh-a2ui would have queued.
 *
 * @param {Record<string, unknown>} userAction the AG-UI `userAction`
 * @param {{ userMessage?: string }} [options]
 * @returns {{ status: 'ready', text: string, action: Record<string, unknown>, warnings: Array<{ code: string, message: string }>, faults: [] }
 *   | { status: 'blocked', warnings: Array<{ code: string, message: string }>, faults: Array<{ code: string, message: string }> }}
 */
export function fromAgUiUserAction(userAction, options = {}) {
  const warnings = []
  if (userAction === null || typeof userAction !== 'object' || Array.isArray(userAction)) {
    return { status: 'blocked', warnings, faults: [{ code: 'FAULT_INVALID_ACTION', message: 'The AG-UI userAction must be an object.' }] }
  }
  const action = { ...structuredClone(userAction), ...(options.userMessage === undefined ? {} : { userMessage: options.userMessage }) }
  return { status: 'ready', text: formatActionPrompt(action), action, warnings, faults: [] }
}

/**
 * Reproduce `formatActionPrompt` from dsh-a2ui `src/client/action.ts` exactly.
 */
export function formatActionPrompt(action) {
  const userMessage = typeof action?.userMessage === 'string' && action.userMessage !== '' ? action.userMessage : undefined
  const json = JSON.stringify({ version: A2UI_PROTOCOL_VERSION, action }, null, 0)
  const head = userMessage === undefined ? A2UI_ACTION_PREFIX : `${A2UI_ACTION_PREFIX} ${userMessage}`
  return `${head}\n\n\`\`\`json\n${json}\n\`\`\``
}
