import { describe, expect, it, vi } from "vitest"
import type { Channel } from "@/lib/db/repos/types"
import type { Logger } from "@/lib/log"
import { createReleaseMealPlan } from "@/lib/services/release-meal-plan"
import { createMemoryRepos, type MealPlanRow } from "../../fakes/memory-repos"

const NOW = new Date("2026-11-30T12:30:00Z")
const CHANNELS: Channel[] = ["email", "whatsapp"]
const NAME = "Ana Souza Sobrenome-Secreto"
const EMAIL = "ana.secreta@example.com"

async function setup() {
  const repos = createMemoryRepos()
  const created = await repos.submissions.create({
    submissionId: "sub-1",
    patient: { name: NAME, cpf: "52998224725", email: EMAIL, phone: "11999990000" },
    answers: {},
    amount: "39.90",
    todaySP: "2026-11-29",
  })
  if (created === "duplicate") throw new Error("unexpected duplicate")
  const patientId = [...repos.state.patients.keys()][0]
  const plan: MealPlanRow = {
    id: "plan-1",
    patientId,
    paymentId: created.paymentId,
    quizResponseId: created.quizResponseId,
    title: "Plano Alimentar 11/2026",
    description: null,
    startDate: "2026-11-29",
    endDate: "2026-12-29",
    status: "awaiting_release",
    planData: { meals: [], calories: 1500, observations: "" } as unknown as MealPlanRow["planData"],
    createdAt: new Date("2026-11-29T15:00:00Z"),
  }
  ;(repos.state.mealPlans as Map<string, MealPlanRow>).set(plan.id, plan)
  const log: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const release = createReleaseMealPlan({ mealPlans: repos.mealPlans, channels: CHANNELS, log, now: () => NOW })
  return { repos, log, release, quizResponseId: created.quizResponseId }
}

function loggedText(log: Logger): string {
  return JSON.stringify([
    ...(log.info as ReturnType<typeof vi.fn>).mock.calls,
    ...(log.warn as ReturnType<typeof vi.fn>).mock.calls,
    ...(log.error as ReturnType<typeof vi.fn>).mock.calls,
  ])
}

describe("createReleaseMealPlan", () => {
  it("libera: devolve o quizResponseId e loga plan.release.done com id e origem", async () => {
    const s = await setup()

    const outcome = await s.release("plan-1", "manual")

    expect(outcome).toEqual({ status: "released", quizResponseId: s.quizResponseId })
    expect(s.repos.state.mealPlans.get("plan-1")!.status).toBe("active")
    expect(s.log.info).toHaveBeenCalledWith("plan.release.done", { mealPlanId: "plan-1", source: "manual" })
    const queued = [...s.repos.state.notifications.values()].filter((n) => n.kind === "plan_released")
    expect(queued.map((n) => n.channel).sort()).toEqual(["email", "whatsapp"])
  })

  it("a origem automática vai para o log", async () => {
    const s = await setup()

    await s.release("plan-1", "auto")

    expect(s.log.info).toHaveBeenCalledWith("plan.release.done", { mealPlanId: "plan-1", source: "auto" })
  })

  it("segunda liberação: not_awaiting, loga plan.release.skipped e não repete nada", async () => {
    const s = await setup()
    await s.release("plan-1", "manual")

    const outcome = await s.release("plan-1", "auto")

    expect(outcome).toEqual({ status: "not_awaiting" })
    expect(s.log.info).toHaveBeenCalledWith("plan.release.skipped", {
      mealPlanId: "plan-1",
      source: "auto",
      reason: "not_awaiting",
    })
    expect([...s.repos.state.notifications.values()].filter((n) => n.kind === "plan_released")).toHaveLength(2)
  })

  it("plano inexistente: not_found e plan.release.skipped", async () => {
    const s = await setup()

    const outcome = await s.release("nao-existe", "manual")

    expect(outcome).toEqual({ status: "not_found" })
    expect(s.log.info).toHaveBeenCalledWith("plan.release.skipped", {
      mealPlanId: "nao-existe",
      source: "manual",
      reason: "not_found",
    })
  })

  it("nenhum log leva nome nem e-mail do paciente", async () => {
    const s = await setup()

    await s.release("plan-1", "manual")
    await s.release("plan-1", "manual")
    await s.release("nao-existe", "auto")

    const text = loggedText(s.log)
    expect(text).not.toContain("Ana")
    expect(text).not.toContain("Sobrenome-Secreto")
    expect(text).not.toContain(EMAIL)
    expect(text).not.toContain("secreta")
  })
})
