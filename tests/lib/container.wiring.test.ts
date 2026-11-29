import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getContainer } from "@/lib/container"
import { serviceAccountJson } from "../fakes/service-account"

// Monta o container de verdade com um env completo e inválido para a rede: o pool do mysql2 só conecta na
// primeira consulta e o cliente da Anthropic só nasce na primeira geração, então nada aqui sai da máquina.
const VALID_ENV: Record<string, string> = {
  DATABASE_URL: "mysql://u:p@127.0.0.1:3306/x",
  ASAAS_ENV: "sandbox",
  ASAAS_API_KEY: "asaas-key",
  PAYMENT_SUCCESS_URL: "https://example.com/obrigado",
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "587",
  SMTP_USER: "user",
  SMTP_PASS: "pass",
  SMTP_FROM: "tami@example.com",
  EVOLUTION_API_URL: "https://evolution.example.com",
  EVOLUTION_API_KEY: "evolution-key",
  EVOLUTION_INSTANCE: "instance",
  ADMIN_ALERT_EMAIL: "admin@example.com",
  JOBS_TOKEN: "j".repeat(32),
  ASAAS_WEBHOOK_TOKEN: "w".repeat(32),
  ANTHROPIC_API_KEY: "anthropic-key",
  ACCESS_PASSWORD_SECRET: "s".repeat(32),
}

const globals = globalThis as typeof globalThis & { __tamiFormsContainer?: unknown; __tamiDb?: unknown }

describe("getContainer (ligação das dependências do pós-pagamento)", () => {
  let saved: NodeJS.ProcessEnv

  beforeEach(() => {
    saved = { ...process.env }
    delete process.env.ANTHROPIC_MODEL
    Object.assign(process.env, VALID_ENV)
    delete globals.__tamiFormsContainer
  })

  afterEach(() => {
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, saved)
    delete globals.__tamiFormsContainer
    delete globals.__tamiDb
  })

  it("expõe o tratamento de evento, a geração do plano e o aviso ao admin", () => {
    const c = getContainer()
    expect(c.handleAsaasEvent).toBeTypeOf("function")
    expect(c.runPlanGeneration).toBeTypeOf("function")
    expect(c.noticeAdmin).toBeTypeOf("function")
    expect(c.runner).toBeTypeOf("function")
    expect(c.retryFailed).toBeTypeOf("function")
    expect(c.env.ASAAS_WEBHOOK_TOKEN).toBe("w".repeat(32))
    expect(c.env.ANTHROPIC_MODEL).toBe("claude-opus-5-5")
  })

  it("expõe um limite próprio para os eventos do funil, separado do limite do envio", () => {
    const c = getContainer()
    expect(c.eventsRateLimiter).toBeDefined()
    expect(c.eventsRateLimiter).not.toBe(c.rateLimiter)
    expect(c.repos.analytics.recordBatch).toBeTypeOf("function")
  })

  it("expõe o envio do Purchase com o rastreamento da Meta desligado e ligado", async () => {
    const off = getContainer()
    expect(off.sendMetaConversion).toBeTypeOf("function")
    expect(off.metaCapi).toBeNull()

    // O env é lido uma vez por módulo: recarrega o módulo para ler o env ligado.
    vi.resetModules()
    delete globals.__tamiFormsContainer
    Object.assign(process.env, {
      META_TRACKING_ENABLED: "true",
      META_PIXEL_ID: "1234567890",
      META_CAPI_TOKEN: "EAAB-token",
    })
    const { getContainer: getFreshContainer } = await import("@/lib/container")
    const on = getFreshContainer()
    expect(on.sendMetaConversion).toBeTypeOf("function")
    expect(on.metaCapi?.send).toBeTypeOf("function")
  })

  it("expõe o envio do Purchase ao Google Ads desligado (padrão) e ligado, sem tocar a rede", async () => {
    const off = getContainer()
    expect(off.sendGoogleAdsConversion).toBeTypeOf("function")
    expect(off.googleAdsClient).toBeNull()

    vi.resetModules()
    delete globals.__tamiFormsContainer
    Object.assign(process.env, {
      GOOGLE_ADS_TRACKING_ENABLED: "true",
      GOOGLE_ADS_TAG_ID: "AW-123456789",
      GOOGLE_ADS_UPLOAD_ENABLED: "true",
      GOOGLE_ADS_CUSTOMER_ID: "123-456-7890",
      GOOGLE_ADS_PURCHASE_CONVERSION_ACTION_ID: "987654321",
      GOOGLE_ADS_SERVICE_ACCOUNT_JSON: serviceAccountJson(),
    })
    const { getContainer: getFreshContainer } = await import("@/lib/container")
    const on = getFreshContainer()
    expect(on.env.GOOGLE_ADS_UPLOAD_ENABLED).toBe(true)
    expect(on.googleAdsClient?.ingest).toBeTypeOf("function")
    expect(on.repos.googleAdsConversions.listDue).toBeTypeOf("function")
  })

  it("monta a rodada com o desconto na cobrança desligado (padrão) e ligado", async () => {
    expect(getContainer().runner).toBeTypeOf("function")

    // O env é lido uma vez por módulo: recarrega o módulo para ler o env ligado.
    vi.resetModules()
    delete globals.__tamiFormsContainer
    Object.assign(process.env, {
      PAYMENT_DISCOUNT_ENABLED: "true",
      PAYMENT_DISCOUNT_AMOUNT: "29.90",
      PAYMENT_DISCOUNT_DUE_DAYS: "5",
    })
    const { getContainer: getFreshContainer } = await import("@/lib/container")
    const on = getFreshContainer()
    expect(on.env.PAYMENT_DISCOUNT_ENABLED).toBe(true)
    expect(on.runner).toBeTypeOf("function")
  })

  it("expõe a liberação do plano e só liga a liberação automática na rodada com minutos > 0", async () => {
    expect(getContainer().releaseMealPlan).toBeTypeOf("function")

    // Captura as dependências que o container entrega à rodada, sem rodar nada contra o banco.
    const runJobsDeps = async (env: Record<string, string>) => {
      vi.resetModules()
      delete globals.__tamiFormsContainer
      Object.assign(process.env, env)
      const captured: { releaseDue?: unknown }[] = []
      vi.doMock("@/lib/jobs/run-jobs", async (importOriginal) => {
        const original = await importOriginal<typeof import("@/lib/jobs/run-jobs")>()
        return {
          ...original,
          createRunJobs: (deps: Parameters<typeof original.createRunJobs>[0]) => {
            captured.push(deps)
            return original.createRunJobs(deps)
          },
        }
      })
      const { getContainer: getFreshContainer } = await import("@/lib/container")
      const c = getFreshContainer()
      expect(c.releaseMealPlan).toBeTypeOf("function")
      vi.doUnmock("@/lib/jobs/run-jobs")
      return captured[0]
    }

    // Padrão (90 minutos): a etapa entra na rodada.
    expect((await runJobsDeps({})).releaseDue).toBeTypeOf("function")
    // 0 desliga: sem a etapa, `autoReleaseAt` com 0 minutos liberaria tudo na hora.
    expect((await runJobsDeps({ PLAN_AUTO_RELEASE_MINUTES: "0" })).releaseDue).toBeUndefined()
  })

  it("expõe um limite próprio para o espelho dos eventos da Meta", () => {
    const c = getContainer()
    expect(c.metaEventsRateLimiter).toBeDefined()
    expect(c.metaEventsRateLimiter).not.toBe(c.eventsRateLimiter)
    expect(c.metaEventsRateLimiter).not.toBe(c.rateLimiter)
  })
})
