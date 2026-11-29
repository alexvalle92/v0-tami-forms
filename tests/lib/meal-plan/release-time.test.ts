import { describe, expect, it } from "vitest"
import { autoReleaseAt, formatReleaseHours } from "@/lib/meal-plan/release-time"

const config = { minutes: 90, start: "08:00", end: "19:00" }

function release(quiz: string, expected: string, paid: string | null | undefined = undefined) {
  const quizSubmittedAt = new Date(quiz)
  const paidAt = paid === undefined ? quizSubmittedAt : paid === null ? null : new Date(paid)
  expect(autoReleaseAt({ quizSubmittedAt, paidAt, ...config }).toISOString()).toBe(new Date(expected).toISOString())
}

describe("autoReleaseAt", () => {
  it("antes do início: conta a partir das 08:00", () => {
    release("2026-11-30T07:45-03:00", "2026-11-30T09:30-03:00")
  })

  it("dentro do horário: soma os minutos à base", () => {
    release("2026-11-30T10:00-03:00", "2026-11-30T11:30-03:00")
    release("2026-11-30T18:50-03:00", "2026-11-30T20:20-03:00")
  })

  it("exatamente no fim ainda conta como dentro do horário", () => {
    release("2026-11-30T19:00-03:00", "2026-11-30T20:30-03:00")
  })

  it("no minuto do fim, preserva os segundos da base", () => {
    release("2026-11-30T19:00:30-03:00", "2026-11-30T20:30:30-03:00")
  })

  it("depois do fim: conta a partir das 08:00 do dia seguinte", () => {
    release("2026-11-30T19:30-03:00", "2026-12-01T09:30-03:00")
    release("2026-11-30T23:59-03:00", "2026-12-01T09:30-03:00")
  })

  it("usa o maior entre questionário e pagamento", () => {
    release("2026-11-30T10:00-03:00", "2026-12-03T09:30-03:00", "2026-12-02T22:00-03:00")
  })

  it("sem pagamento, usa o questionário", () => {
    release("2026-11-30T10:00-03:00", "2026-11-30T11:30-03:00", null)
  })

  it("pagamento anterior ao questionário: usa o questionário", () => {
    release("2026-11-30T10:00-03:00", "2026-11-30T11:30-03:00", "2026-11-29T09:00-03:00")
  })

  it("vira o mês", () => {
    release("2026-11-30T20:00-03:00", "2026-12-01T09:30-03:00")
  })
})

describe("formatReleaseHours", () => {
  it("formata o intervalo para as mensagens", () => {
    expect(formatReleaseHours("08:00", "19:00")).toBe("08:00 às 19:00")
  })
})
