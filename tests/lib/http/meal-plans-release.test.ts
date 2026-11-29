import { describe, expect, it } from "vitest"
import type { ReleaseOutcome } from "@/lib/db/repos/types"
import { createMealPlansReleaseHandler } from "@/lib/http/handlers/meal-plans-release"
import type { Logger } from "@/lib/log"

const URL_RELEASE = "http://localhost/api/meal-plans/release"
const TOKEN = "t".repeat(40)

type LogLine = { level: string; event: string; fields?: Record<string, unknown> }

function fakeLog(): Logger & { lines: LogLine[] } {
  const lines: LogLine[] = []
  const at = (level: string) => (event: string, fields?: Record<string, unknown>) => {
    lines.push({ level, event, fields })
  }
  return { lines, info: at("info"), warn: at("warn"), error: at("error") }
}

function setup(opts: { outcome?: ReleaseOutcome; throws?: Error; dispatchThrows?: boolean } = {}) {
  const released: { id: string; source: string }[] = []
  const dispatched: string[] = []
  const deferred: (() => Promise<void>)[] = []
  const log = fakeLog()
  const handler = createMealPlansReleaseHandler({
    token: TOKEN,
    releaseMealPlan: async (id, source) => {
      released.push({ id, source })
      if (opts.throws) throw opts.throws
      return opts.outcome ?? { status: "released", quizResponseId: "quiz-1" }
    },
    dispatchForQuizResponse: async (id) => {
      dispatched.push(id)
      if (opts.dispatchThrows) throw new Error("falha no envio")
    },
    defer: (fn) => {
      deferred.push(fn)
    },
    log,
  })
  return { handler, released, dispatched, deferred, log }
}

function post(body: string, token: string | null = TOKEN): Request {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (token !== null) headers.authorization = `Bearer ${token}`
  return new Request(URL_RELEASE, { method: "POST", headers, body })
}

const VALID_BODY = '{"mealPlanId":"plan-1"}'

describe("POST /api/meal-plans/release", () => {
  it("sem Authorization → 401 e o serviço não é chamado", async () => {
    const s = setup()
    const res = await s.handler(post(VALID_BODY, null))
    expect(res.status).toBe(401)
    expect(s.released).toHaveLength(0)
    expect(s.deferred).toHaveLength(0)
  })

  it("token errado → 401 e o serviço não é chamado", async () => {
    const s = setup()
    const res = await s.handler(post(VALID_BODY, "x".repeat(40)))
    expect(res.status).toBe(401)
    expect(s.released).toHaveLength(0)
    expect(s.deferred).toHaveLength(0)
  })

  it.each([
    ["corpo ilegível", "{nao e json"],
    ["objeto vazio", "{}"],
    ["mealPlanId vazio", '{"mealPlanId":""}'],
    ["mealPlanId que não é texto", '{"mealPlanId":1}'],
    ["chave extra", '{"mealPlanId":"plan-1","x":1}'],
    ["corpo acima de 1 KB", JSON.stringify({ mealPlanId: "plan-1", pad: "p".repeat(1500) })],
  ])("%s → 400 e o serviço não é chamado", async (_name, body) => {
    const s = setup()
    const res = await s.handler(post(body))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ ok: false })
    expect(s.released).toHaveLength(0)
    expect(s.deferred).toHaveLength(0)
  })

  it("liberado → 200 released:true; o envio da mensagem só acontece depois da resposta", async () => {
    const s = setup()
    const res = await s.handler(post(VALID_BODY))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, released: true })
    expect(s.released).toEqual([{ id: "plan-1", source: "manual" }])
    expect(s.dispatched).toEqual([])
    expect(s.deferred).toHaveLength(1)

    await s.deferred[0]()
    expect(s.dispatched).toEqual(["quiz-1"])
  })

  it("falha no envio adiado não lança (o job envia) e vira log sem o corpo", async () => {
    const s = setup({ dispatchThrows: true })
    await s.handler(post(VALID_BODY))

    await expect(s.deferred[0]()).resolves.toBeUndefined()

    const line = s.log.lines.find((l) => l.level === "error")
    expect(line?.event).toBe("meal_plans.release.dispatch_failed")
    expect(line?.fields).toMatchObject({ message: "falha no envio" })
  })

  it("liberado sem quizResponseId → 200 e nada é adiado", async () => {
    const s = setup({ outcome: { status: "released", quizResponseId: null } })
    const res = await s.handler(post(VALID_BODY))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, released: true })
    expect(s.deferred).toHaveLength(0)
  })

  it("plano que já não aguarda liberação → 200 released:false e nada é adiado", async () => {
    const s = setup({ outcome: { status: "not_awaiting" } })
    const res = await s.handler(post(VALID_BODY))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, released: false })
    expect(s.deferred).toHaveLength(0)
  })

  it("plano inexistente → 404", async () => {
    const s = setup({ outcome: { status: "not_found" } })
    const res = await s.handler(post(VALID_BODY))

    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ ok: false })
    expect(s.deferred).toHaveLength(0)
  })

  it("exceção no serviço → 500 e o log não leva o corpo", async () => {
    const s = setup({ throws: new Error("banco fora") })
    const res = await s.handler(post('{"mealPlanId":"plan-secreto-1"}'))

    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ ok: false })
    expect(s.deferred).toHaveLength(0)
    const line = s.log.lines.find((l) => l.level === "error")
    expect(line?.event).toBe("meal_plans.release.error")
    expect(JSON.stringify(s.log.lines)).not.toContain("plan-secreto-1")
  })
})
