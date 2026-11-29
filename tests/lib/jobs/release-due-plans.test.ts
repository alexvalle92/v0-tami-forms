import { describe, expect, it, vi } from "vitest"
import type { AwaitingReleasePlan, ReleaseOutcome } from "@/lib/db/repos/types"
import { createReleaseDuePlans } from "@/lib/jobs/release-due-plans"
import type { Logger } from "@/lib/log"

const CONFIG = { minutes: 90, start: "08:00", end: "19:00" }

const plan = (id: string, quizSubmittedAt: string, paidAt: string | null = null): AwaitingReleasePlan => ({
  id,
  quizSubmittedAt: new Date(quizSubmittedAt),
  paidAt: paidAt === null ? null : new Date(paidAt),
})

function setup(nowIso: string, plans: AwaitingReleasePlan[], outcomes: Record<string, ReleaseOutcome | Error> = {}) {
  const now = new Date(nowIso)
  const listAwaitingRelease = vi.fn(async (_limit: number) => plans)
  const release = vi.fn(async (id: string, _source: "manual" | "auto"): Promise<ReleaseOutcome> => {
    const o = outcomes[id] ?? { status: "released", quizResponseId: `quiz-${id}` }
    if (o instanceof Error) throw o
    return o
  })
  const log: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const run = createReleaseDuePlans({
    mealPlans: { listAwaitingRelease },
    release,
    config: CONFIG,
    limit: 25,
    now: () => now,
    log,
  })
  return { listAwaitingRelease, release, log, run }
}

describe("createReleaseDuePlans", () => {
  it("base 07:45 conta a partir das 08:00: não libera às 09:29", async () => {
    const s = setup("2026-11-30T09:29:00-03:00", [plan("a", "2026-11-30T07:45:00-03:00")])

    expect(await s.run()).toBe(0)

    expect(s.release).not.toHaveBeenCalled()
  })

  it("base 07:45 libera às 09:30", async () => {
    const s = setup("2026-11-30T09:30:00-03:00", [plan("a", "2026-11-30T07:45:00-03:00")])

    expect(await s.run()).toBe(1)

    expect(s.release).toHaveBeenCalledWith("a", "auto")
  })

  it("base de domingo 10:00 libera na segunda às 09:00 (prazo já vencido)", async () => {
    const s = setup("2026-11-30T09:00:00-03:00", [plan("a", "2026-11-29T10:00:00-03:00")])

    expect(await s.run()).toBe(1)

    expect(s.release).toHaveBeenCalledWith("a", "auto")
  })

  it("usa o pagamento quando é depois do quiz", async () => {
    // Quiz 08:00, pago 10:00: prazo 11:30.
    const plans = [plan("a", "2026-11-30T08:00:00-03:00", "2026-11-30T10:00:00-03:00")]

    expect(await setup("2026-11-30T11:29:00-03:00", plans).run()).toBe(0)
    expect(await setup("2026-11-30T11:30:00-03:00", plans).run()).toBe(1)
  })

  it("lista com o limite configurado e só libera os vencidos, em sequência", async () => {
    const s = setup("2026-11-30T09:30:00-03:00", [
      plan("a", "2026-11-30T07:45:00-03:00"),
      plan("b", "2026-11-30T09:00:00-03:00"),
      plan("c", "2026-11-30T07:00:00-03:00"),
    ])

    expect(await s.run()).toBe(2)

    expect(s.listAwaitingRelease).toHaveBeenCalledWith(25)
    expect(s.release.mock.calls.map((c) => c[0])).toEqual(["a", "c"])
  })

  it("devolve só os realmente liberados (not_awaiting e not_found não contam)", async () => {
    const at = "2026-11-30T08:00:00-03:00"
    const s = setup("2026-11-30T12:00:00-03:00", [plan("a", at), plan("b", at), plan("c", at)], {
      b: { status: "not_awaiting" },
      c: { status: "not_found" },
    })

    expect(await s.run()).toBe(1)
  })

  it("exceção do release num item: job.release.error, os demais seguem e não lança", async () => {
    const at = "2026-11-30T08:00:00-03:00"
    const s = setup("2026-11-30T12:00:00-03:00", [plan("a", at), plan("b", at)], { a: new Error("db down") })

    expect(await s.run()).toBe(1)

    expect(s.release).toHaveBeenCalledTimes(2)
    expect(s.log.error).toHaveBeenCalledWith("job.release.error", { mealPlanId: "a", message: "db down" })
  })

  it("exceção do listAwaitingRelease: job.release.list_failed e devolve 0", async () => {
    const s = setup("2026-11-30T12:00:00-03:00", [])
    s.listAwaitingRelease.mockRejectedValueOnce(new Error("db down"))

    expect(await s.run()).toBe(0)

    expect(s.log.error).toHaveBeenCalledWith("job.release.list_failed", { message: "db down" })
    expect(s.release).not.toHaveBeenCalled()
  })

  it("mensagem de erro com e-mail/telefone não vaza para o log", async () => {
    const s = setup("2026-11-30T12:00:00-03:00", [plan("a", "2026-11-30T08:00:00-03:00")], {
      a: new Error("falha para ana@example.com tel 11999990000"),
    })

    await s.run()

    const text = JSON.stringify((s.log.error as ReturnType<typeof vi.fn>).mock.calls)
    expect(text).not.toContain("ana@example.com")
    expect(text).not.toContain("11999990000")
  })

  it("loga job.release.done com a contagem quando liberou algo e nada quando não há o que liberar", async () => {
    const some = setup("2026-11-30T12:00:00-03:00", [plan("a", "2026-11-30T08:00:00-03:00")])
    await some.run()
    expect(some.log.info).toHaveBeenCalledWith("job.release.done", { released: 1 })

    const none = setup("2026-11-30T12:00:00-03:00", [])
    await none.run()
    expect(none.log.info).not.toHaveBeenCalled()
  })
})
