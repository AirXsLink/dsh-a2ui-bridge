/**
 * Host-side observer bundle.
 *
 * Tails each live DSH Agent session log, recognizes the `[A2UI action]` user
 * message that dsh-a2ui queues, and hands the pure pipeline's delivery to the
 * AG-UI Gateway:
 *
 *   session log (user/message) → buildDelivery → agUi.projectDelivery({ sessionId, delivery })
 *
 * The Gateway owns the thread↔Agent binding, so the observer locates it by the
 * durable DSH session id carried by the event — never by guessing a thread id.
 *
 * Why tailing instead of `ctx.on('session/event')`: that event is Agent-scoped,
 * and a listener registered on the root profile context never receives it. The
 * poller keeps one cursor per session; the first sight of a session scans its
 * retained log from the beginning, because an action message can land between
 * the binding creation and the first poll. Projection is idempotent, so a
 * replayed delivery is refused as `duplicate-identity` instead of being sent
 * twice.
 *
 * This bundle also carries a self-test mode used by `tools/probe-agui-thread.mjs`:
 * with `A2UI_INTERCEPTOR_SELFTEST=1` it polls for a Gateway-owned Agent, pushes one
 * synthetic delivery through the real `projectDelivery`, and writes the outcome to
 * `A2UI_INTERCEPTOR_SELFTEST_OUT`. It is inert unless that variable is set.
 */
import { writeFileSync } from 'node:fs'
import { buildDelivery, isActionText } from './pipeline.mjs'

export const inject = ['agUi', 'agents']

/** Pull the text out of one DSH `user/message` session event. */
function extractMessageText(event) {
  const content = event?.data?.content
  if (!Array.isArray(content)) return undefined
  const parts = []
  for (const part of content) {
    if (part !== null && typeof part === 'object' && part.type === 'text' && typeof part.text === 'string') {
      parts.push(part.text)
    }
  }
  return parts.length === 0 ? undefined : parts.join('')
}

/** A minimal delivery shaped exactly like the pipeline's, for the self test. */
function selftestDelivery(identity) {
  const userAction = { name: 'selftest', surfaceId: 'probe', timestamp: new Date().toISOString() }
  return {
    identity,
    userAction,
    forwardedProps: { _projectedFromA2UI: true, a2uiAction: { userAction } },
    messages: [
      {
        id: `${identity}:call`,
        role: 'assistant',
        content: '',
        toolCalls: [{ id: identity, type: 'function', function: { name: 'log_a2ui_event', arguments: JSON.stringify(userAction) } }],
      },
      { id: `${identity}:result`, role: 'tool', toolCallId: identity, content: 'ok' },
    ],
  }
}

function writeResult(path, value) {
  if (typeof path !== 'string' || path === '') return
  try {
    writeFileSync(path, JSON.stringify(value, null, 2))
  } catch {
    // the self test is diagnostic; a failed write must not affect the Host
  }
}

/** Poll for a Gateway-owned Agent, then push one synthetic delivery through it. */
function installSelftest(ctx) {
  if (process.env.A2UI_INTERCEPTOR_SELFTEST !== '1') return
  const out = process.env.A2UI_INTERCEPTOR_SELFTEST_OUT
  const deadline = Date.now() + 60_000
  const timer = setInterval(() => {
    try {
      for (const agent of ctx.agents.list()) {
        const identity = ctx.agUi.identityFor(agent)
        if (identity === undefined) continue
        const sessionId = String(agent.session.id)
        const delivery = selftestDelivery(`selftest:${Date.now()}`)
        const result = ctx.agUi.projectDelivery({ sessionId, delivery })
        writeResult(out, {
          ok: true,
          threadId: identity.threadId,
          sessionId,
          deliveryIdentity: delivery.identity,
          result,
        })
        clearInterval(timer)
        return
      }
    } catch (error) {
      writeResult(out, { ok: false, error: error instanceof Error ? error.message : String(error) })
      clearInterval(timer)
      return
    }
    if (Date.now() > deadline) {
      writeResult(out, { ok: false, error: 'selftest-timeout' })
      clearInterval(timer)
    }
  }, 500)
  ctx.effect(() => () => clearInterval(timer))
}

export function apply(ctx) {
  installSelftest(ctx)
  /**
   * `session/event` is an Agent-scoped Cordis event: a listener on the root context
   * never receives it. The interceptor therefore tails each live Agent session log,
   * holding one cursor per session so a delivery is built exactly once.
   * @type {Map<string, number>}
   */
  const cursors = new Map()
  const timer = setInterval(() => {
    try {
      for (const agent of ctx.agents.list()) {
        const session = agent?.session
        const sessionId = String(session?.id ?? '')
        if (sessionId === '') continue
        const known = cursors.get(sessionId)
        // A session first seen now may already carry the action message that woke it;
        // scanning from 0 keeps it. Idempotent projection refuses replayed deliveries.
        const from = known ?? 0
        if (known === undefined) cursors.set(sessionId, 0)
        for (const event of session.snapshotEvents(from)) {
          if (event?.type === 'user/message') {
            const text = extractMessageText(event)
            if (isActionText(text)) {
              const built = buildDelivery({ text, sessionId, seq: event.seq })
              if (built.status !== 'delivered') {
                ctx.logger.warn(`a2ui-interceptor: delivery rejected (${built.reason})`)
              } else {
                const result = ctx.agUi.projectDelivery({ sessionId, delivery: built.delivery })
                if (!result.accepted && result.reason !== 'duplicate-identity' && result.reason !== 'unknown-thread') {
                  ctx.logger.warn(`a2ui-interceptor: projection refused (${result.reason})`)
                }
              }
            }
          }
          cursors.set(sessionId, event.seq + 1)
        }
      }
    } catch (error) {
      ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
    }
  }, 500)
  ctx.effect(() => () => clearInterval(timer))
}
