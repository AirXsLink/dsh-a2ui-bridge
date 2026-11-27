/**
 * End-to-end probe for the Host-side A2UI interceptor bundle.
 *
 * What it does, without spending model quota:
 *   1. POST one `sync` turn to /ag-ui (messages: []) so the Gateway creates the
 *      thread↔Agent binding. A sync turn replays history and never drives the model.
 *   2. Wait for `interceptor/host-bundle`'s self test to push one synthetic delivery
 *      through the real `projectDelivery` (it writes the outcome to
 *      A2UI_INTERCEPTOR_SELFTEST_OUT).
 *   3. POST a second sync turn on the same thread; the queued projection must appear
 *      as a CUSTOM `dsh:a2ui:action` event after that run's RUN_STARTED.
 *
 * Environment:
 *   AGUI_BASE                     Gateway root, e.g. http://127.0.0.1:58931
 *   DSH_AG_UI_SHARED_SECRET       the Gateway shared secret
 *   AGUI_TENANT / AGUI_USER       authenticated identity headers
 *   AGUI_THREAD                   client thread id (default probe-thread-1)
 *   A2UI_INTERCEPTOR_SELFTEST_OUT file the bundle writes its self-test result to
 */
import { existsSync, readFileSync } from 'node:fs'

const base = process.env.AGUI_BASE
if (typeof base !== 'string' || base === '') {
  console.error('AGUI_BASE is required, e.g. AGUI_BASE=http://127.0.0.1:58931')
  process.exit(2)
}
const secret = process.env.DSH_AG_UI_SHARED_SECRET ?? ''
const tenant = process.env.AGUI_TENANT ?? 'probe-tenant'
const user = process.env.AGUI_USER ?? 'probe-user'
const threadId = process.env.AGUI_THREAD ?? 'probe-thread-1'
const selftestOut = process.env.A2UI_INTERCEPTOR_SELFTEST_OUT

/** POST one history-only turn and collect its SSE event types. */
async function syncRun(runId) {
  const response = await fetch(`${base}/ag-ui`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${secret}`,
      'x-dsh-tenant-id': tenant,
      'x-dsh-user-id': user,
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify({ threadId, runId, messages: [], tools: [], context: [], state: {} }),
  })
  const body = await response.text()
  const events = []
  for (const line of body.split('\n')) {
    if (!line.startsWith('data:')) continue
    try {
      events.push(JSON.parse(line.slice('data:'.length).trim()))
    } catch {
      // non-JSON keepalive frames are ignored
    }
  }
  return { status: response.status, events }
}

/** Read the self test result once the bundle has written it. */
function readSelftest() {
  if (typeof selftestOut !== 'string' || selftestOut === '' || !existsSync(selftestOut)) return null
  try {
    return JSON.parse(readFileSync(selftestOut, 'utf8'))
  } catch {
    return null
  }
}

const first = await syncRun('probe-run-1')
if (first.status !== 200) {
  console.error(JSON.stringify({ stage: 'first-sync-run', status: first.status, events: first.events }, null, 2))
  process.exit(1)
}

let selftest = null
const deadline = Date.now() + 60_000
while (Date.now() < deadline) {
  selftest = readSelftest()
  if (selftest !== null) break
  await new Promise((resolve) => setTimeout(resolve, 500))
}

const second = await syncRun('probe-run-2')
const projections = second.events.filter((event) => event.type === 'CUSTOM' && event.name === 'dsh:a2ui:action')
const opening = second.events.findIndex((event) => event.type === 'RUN_STARTED')
const projectionIndex = second.events.findIndex((event) => event.type === 'CUSTOM' && event.name === 'dsh:a2ui:action')

const report = {
  threadId,
  firstRun: { status: first.status, events: first.events.map((event) => event.type) },
  selftest,
  secondRun: { status: second.status, events: second.events.map((event) => event.type) },
  projections: projections.length,
  projectionAfterRunStarted: projectionIndex >= 0 && opening >= 0 && projectionIndex > opening,
}
console.log(JSON.stringify(report, null, 2))

const ok = first.status === 200 && second.status === 200 && selftest?.ok === true && projections.length > 0
process.exit(ok ? 0 : 1)
