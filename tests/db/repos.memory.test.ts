import { describe, expect, it } from "vitest"
import { createMemoryRepos } from "../fakes/memory-repos"
import { defineRepoContract } from "./repos.contract"

defineRepoContract("memory", async () => createMemoryRepos())

describe("fake em memória: password_reset", () => {
  it("mensagem sem quiz nem cobrança; markSent apaga o payload", async () => {
    const repos = createMemoryRepos()
    const ref = await repos.submissions.create({
      submissionId: "sub-1",
      patient: { name: "Ana Souza", cpf: "52998224725", email: "ana@example.com", phone: "11987654321" },
      answers: {},
      amount: "39.90",
      todaySP: "2026-10-12",
    })
    if (ref === "duplicate") throw new Error("duplicate inesperado")
    const patientId = [...repos.state.patients.values()][0].id

    const id = repos.seed.passwordReset({ patientId, channel: "email", link: "https://plana.test/x" })

    expect(await repos.notifications.get(id)).toMatchObject({
      kind: "password_reset",
      quizResponseId: null,
      paymentId: null,
      paymentUrl: null,
      patientId,
      patientName: "Ana Souza",
      recipient: "ana@example.com",
      payload: { link: "https://plana.test/x" },
    })

    await repos.notifications.markSent(id)
    expect(await repos.notifications.get(id)).toMatchObject({ status: "sent", payload: null })
  })
})

describe("fake em memória: plano criado pelo admin (seed.mealPlan)", () => {
  it("plano sem cobrança recebe o aviso; plano sem data de fim e plano inativo, não", async () => {
    const repos = createMemoryRepos()
    const today = "2026-10-12"
    const ref = await repos.submissions.create({
      submissionId: "sub-1",
      patient: { name: "Ana Souza", cpf: "52998224725", email: "ana@example.com", phone: "11987654321" },
      answers: {},
      amount: "39.90",
      todaySP: today,
    })
    if (ref === "duplicate") throw new Error("duplicate inesperado")
    const patientId = [...repos.state.patients.values()][0].id

    const endsToday = repos.seed.mealPlan({ patientId, endDate: today })
    const noEnd = repos.seed.mealPlan({ patientId, endDate: null })
    const completed = repos.seed.mealPlan({ patientId, endDate: today, status: "completed" })
    expect(repos.state.mealPlans.get(endsToday)).toMatchObject({
      patientId,
      paymentId: null,
      quizResponseId: null,
      status: "active",
    })

    expect(
      await repos.notifications.enqueuePlanExpiring({ today, channels: ["email", "whatsapp"], now: new Date() }),
    ).toBe(2)
    const rows = [...repos.state.notifications.values()]
    expect(rows.map((n) => [n.mealPlanId, n.kind, n.channel, n.recipient, n.paymentId])).toEqual([
      [endsToday, "plan_expiring_d0", "email", "ana@example.com", null],
      [endsToday, "plan_expiring_d0", "whatsapp", "5511987654321", null],
    ])
    expect(rows.some((n) => n.mealPlanId === noEnd || n.mealPlanId === completed)).toBe(false)
  })
})

describe("fake em memória: liberação do plano (planos que o contrato não cria)", () => {
  async function patientOf(repos: ReturnType<typeof createMemoryRepos>) {
    const ref = await repos.submissions.create({
      submissionId: "sub-1",
      patient: { name: "Ana Souza", cpf: "52998224725", email: "ana@example.com", phone: "11987654321" },
      answers: {},
      amount: "39.90",
      todaySP: "2026-10-12",
    })
    if (ref === "duplicate") throw new Error("duplicate inesperado")
    return [...repos.state.patients.values()][0].id
  }

  it("listAwaitingRelease não devolve plano criado à mão no PlanA, mesmo awaiting_release", async () => {
    const repos = createMemoryRepos()
    const patientId = await patientOf(repos)
    repos.seed.mealPlan({ patientId, endDate: "2026-11-10", status: "awaiting_release" })

    expect(await repos.mealPlans.listAwaitingRelease(100)).toEqual([])
  })

  it("plano sem data de fim e sem envio do quiz: release mantém end_date nulo e não enfileira mensagem", async () => {
    const repos = createMemoryRepos()
    const patientId = await patientOf(repos)
    const active = repos.seed.mealPlan({ patientId, endDate: "2026-12-01" })
    const id = repos.seed.mealPlan({ patientId, endDate: null, status: "awaiting_release" })

    const outcome = await repos.mealPlans.release(id, {
      now: new Date("2026-11-30T12:00:00Z"),
      channels: ["email", "whatsapp"],
    })

    expect(outcome).toEqual({ status: "released", quizResponseId: null })
    expect(repos.state.mealPlans.get(id)).toMatchObject({ status: "active", startDate: "2026-11-30", endDate: null })
    expect(repos.state.mealPlans.get(active)?.status).toBe("completed")
    expect([...repos.state.notifications.values()]).toEqual([])
  })
})
