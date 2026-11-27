/**
 * P-c 纯函数管线：`[A2UI action]` 文本 → 结构化 AG-UI 交付物。
 *
 * 这是「旁听插件」里唯一需要被审查的部分，所以它刻意不碰任何运行时：
 * 输入一个普通对象，输出一个普通对象，没有 IO、没有时间、没有随机数。
 *
 * 管线三段：
 *   识别  isActionText / parseA2UIActionText
 *   收窄  sanitizeAction（只留 AG-UI 承认的 5 个键）
 *   生成  toAgUiActionDelivery（forwardedProps + 合成对）
 *
 * 幂等身份由「承载消息的 session id + seq」决定，而不是内容哈希：
 * 同一条消息重放 → 同一 identity；两次真实点击 → 不同 seq → 不同 identity。
 */
import {
  A2UI_ACTION_PREFIX,
  formatA2UIActionResult,
  parseA2UIActionText,
  toAgUiActionDelivery,
} from './outbound.mjs'

/** 交付物种类标签，供旁听层路由与日志使用。 */
export const DELIVERY_KIND = 'ag-ui/a2ui-action'

/**
 * 防循环标记：旁听层投影出去的 action 带此标记。
 *
 * 客户端读到它时**只做状态同步**，不得把它当成新的 user input 再发回来。
 * 这是一条协议外的约定，所以标记名以 `_` 开头，表明它不是 AG-UI 的正式字段。
 */
export const PROJECTION_MARKER = '_projectedFromA2UI'

/**
 * 这个 forwardedProps 是否已被旁听层投影过？
 *
 * @param {unknown} forwardedProps
 * @returns {boolean}
 */
export function isProjectedAction(forwardedProps) {
  return forwardedProps !== null
    && typeof forwardedProps === 'object'
    && forwardedProps[PROJECTION_MARKER] === true
}

/**
 * 这条文本看起来是不是一次 A2UI 用户动作？
 *
 * 只做前缀判断，不解析——旁听层用它做廉价分流，绝大多数消息在这里被放过。
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function isActionText(text) {
  return typeof text === 'string' && text.trimStart().startsWith(A2UI_ACTION_PREFIX)
}

/**
 * 由承载消息的位置派生稳定身份。
 *
 * @param {string} sessionId
 * @param {number} seq
 * @returns {string}
 */
export function actionIdentity(sessionId, seq) {
  return `a2ui:${sessionId}:${seq}`
}

/**
 * 识别 → 收窄 → 生成交付物。
 *
 * @param {{
 *   text?: unknown,
 *   sessionId?: unknown,
 *   seq?: unknown,
 *   capturedAt?: unknown,
 * }} input
 * @returns {{
 *   status: 'delivered' | 'ignored' | 'rejected',
 *   reason: string,
 *   delivery?: {
 *     kind: string,
 *     identity: string,
 *     userAction: Record<string, unknown>,
 *     forwardedProps: { a2uiAction: { userAction: Record<string, unknown> } },
 *     messages: Array<Record<string, unknown>>,
 *     capturedAt?: string,
 *   },
 *   warnings: Array<{ code: string, message: string }>,
 *   faults: Array<{ code: string, message: string }>,
 * }}
 */
export function buildDelivery(input) {
  const warnings = []
  const faults = []

  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return rejected('input', [{ code: 'FAULT_INVALID_INPUT', message: 'The intercept input must be an object.' }], warnings)
  }

  const { text, sessionId, seq, capturedAt } = input

  // 识别：不是动作消息就直接放过，这不是错误。
  if (!isActionText(text)) {
    return { status: 'ignored', reason: 'not-an-a2ui-action', warnings, faults }
  }

  // 身份：没有稳定位置就无法保证幂等，宁可拒绝也不生成随机 id。
  if (typeof sessionId !== 'string' || sessionId === '') {
    return rejected('identity', [{ code: 'FAULT_MISSING_SESSION', message: 'An A2UI action needs its carrying sessionId to derive a stable identity.' }], warnings)
  }
  if (!Number.isInteger(seq) || seq < 0) {
    return rejected('identity', [{ code: 'FAULT_MISSING_SEQ', message: 'An A2UI action needs a non-negative integer seq to derive a stable identity.' }], warnings)
  }

  const parsed = parseA2UIActionText(text)
  if (!parsed.ok) {
    return rejected('parse', [{ code: parsed.code, message: parsed.message }], warnings)
  }
  if (parsed.userMessage !== undefined) {
    warnings.push({
      code: 'WARN_USER_MESSAGE_PRESENT',
      message: 'The message head carried a userMessage; the AG-UI envelope has no field for it and it is dropped.',
    })
  }

  const identity = actionIdentity(sessionId, seq)
  const delivered = toAgUiActionDelivery(parsed.action, { callId: identity, resultId: identity })
  if (delivered.status !== 'ready') {
    return rejected('delivery', delivered.faults, [...warnings, ...delivered.warnings])
  }

  const delivery = {
    kind: DELIVERY_KIND,
    identity,
    userAction: delivered.forwardedProps.a2uiAction.userAction,
    // The marker travels with the projection so a receiving client can sync
    // state without treating the action as fresh user input.
    forwardedProps: { ...delivered.forwardedProps, [PROJECTION_MARKER]: true },
    messages: delivered.messages,
    ...(typeof capturedAt === 'string' ? { capturedAt } : {}),
  }

  return {
    status: 'delivered',
    reason: 'ok',
    delivery,
    warnings: [...warnings, ...delivered.warnings],
    faults: [],
  }
}

/**
 * 自检：交付物的两半是否仍然满足 AG-UI 的逐字节互校。
 *
 * 旁听层要注入前用它兜底；测试也用它断言，避免两处规则各写一份。
 *
 * @param {{ userAction: Record<string, unknown>, messages: Array<Record<string, unknown>> }} delivery
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export function verifyDeliveryPair(delivery) {
  const messages = delivery?.messages
  if (!Array.isArray(messages) || messages.length !== 2) {
    return { ok: false, message: 'The delivery must carry exactly two messages.' }
  }
  const [assistant, result] = messages
  const call = assistant?.toolCalls?.[0]
  if (assistant?.role !== 'assistant' || assistant?.content !== '' || assistant?.toolCalls?.length !== 1) {
    return { ok: false, message: 'The first message must be an empty assistant message with exactly one tool call.' }
  }
  if (call?.function?.name !== 'log_a2ui_event') {
    return { ok: false, message: 'The synthetic tool call must be log_a2ui_event.' }
  }
  if (result?.role !== 'tool' || result?.toolCallId !== call.id) {
    return { ok: false, message: 'The tool result must answer the synthetic call id.' }
  }
  let parsed
  try {
    parsed = JSON.parse(call.function.arguments)
  } catch (error) {
    return { ok: false, message: `The synthetic call arguments are not JSON: ${error.message}` }
  }
  const expected = JSON.stringify(delivery.userAction)
  if (JSON.stringify(parsed) !== expected) {
    return { ok: false, message: 'The synthetic call arguments do not match the forwarded user action.' }
  }
  if (result.content !== formatA2UIActionResult(delivery.userAction)) {
    return { ok: false, message: 'The tool result text does not match the gateway formatter.' }
  }
  return { ok: true }
}

function rejected(reason, faults, warnings) {
  return { status: 'rejected', reason, warnings, faults }
}
