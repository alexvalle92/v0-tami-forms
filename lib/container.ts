import { sql } from "drizzle-orm"
import { createAsaasClient, type AsaasClient } from "@/lib/asaas/client"
import { hashPassword, verifyPassword } from "@/lib/access/password-hash"
import { deriveTempPassword } from "@/lib/access/temp-password"
import { getDb } from "@/lib/db/client"
import { createMysqlRepos } from "@/lib/db/repos/mysql"
import type { Channel, PaymentEventInput, Repos } from "@/lib/db/repos/types"
import { getEnv, googleAdsAccountDigits, type Env } from "@/lib/env"
import { createServiceAccountTokenProvider, parseServiceAccountKey } from "@/lib/google-ads/auth"
import { createDataManagerClient, type DataManagerClient } from "@/lib/google-ads/data-manager"
import { createRateLimiter, type RateLimiter } from "@/lib/http/rate-limit"
import { createMetaCapiClient, type MetaCapiClient } from "@/lib/meta/capi"
import { createEnqueueExpiryReminders } from "@/lib/jobs/expiry-reminders"
import { createReleaseDuePlans } from "@/lib/jobs/release-due-plans"
import { createApplyPaymentDiscounts } from "@/lib/jobs/payment-discounts"
import { createRetryFailed, type RetryTarget } from "@/lib/jobs/retry-failed"
import { createPurgeObservability } from "@/lib/jobs/purge-observability"
import { createRunJobs } from "@/lib/jobs/run-jobs"
import { createExclusiveRunner } from "@/lib/jobs/scheduler"
import { createLogger, type Logger } from "@/lib/log"
import { createLogPersister } from "@/lib/log-persist"
import { createAnthropicGenerator } from "@/lib/meal-plan/anthropic-generator"
import { formatReleaseHours } from "@/lib/meal-plan/release-time"
import { createSmtpEmailSender, type EmailSender } from "@/lib/notify/email"
import { createEvolutionWhatsAppSender, type WhatsAppSender } from "@/lib/notify/whatsapp"
import { createAlertAdmin, createNoticeAdmin, type NoticeAdmin } from "@/lib/services/alert-admin"
import { createApplyPaymentDiscount } from "@/lib/services/apply-payment-discount"
import { createDispatchForQuizResponse } from "@/lib/services/dispatch-for-quiz-response"
import { createDispatchNotification, type DispatchNotification } from "@/lib/services/dispatch-notification"
import { createGeneratePlan, createRunPlanGeneration } from "@/lib/services/generate-plan"
import { createHandleAsaasEvent, type HandledEvent } from "@/lib/services/handle-asaas-event"
import { createReleaseMealPlan, type ReleaseMealPlan } from "@/lib/services/release-meal-plan"
import {
  createSendGoogleAdsConversion,
  type SendGoogleAdsConversion,
} from "@/lib/services/send-google-ads-conversion"
import { createSendMetaConversion, type SendMetaConversion } from "@/lib/services/send-meta-conversion"
import { createSubmitQuiz, type SubmitQuiz } from "@/lib/services/submit-quiz"
import { createSyncPayment, type SyncPayment } from "@/lib/services/sync-payment"

const SUBMIT_REQUEST_BUDGET_MS = 20_000
const JOB_PAYMENT_DEADLINE_MS = 30_000
const JOB_LIMITS = { payments: 20, plans: 3, notifications: 50 }
const META_CONVERSIONS_PER_ROUND = 20
const GOOGLE_ADS_CONVERSIONS_PER_ROUND = 20
const DISCOUNTS_PER_ROUND = 50
const RELEASES_PER_ROUND = 20
const SUBMIT_RATE_LIMIT = { limit: 5, windowMs: 60_000 }
const EVENTS_RATE_LIMIT = { limit: 120, windowMs: 60_000 }
const META_EVENTS_RATE_LIMIT = { limit: 60, windowMs: 60_000 }

export type Container = {
  env: Env
  log: Logger
  repos: Repos
  asaas: AsaasClient
  email: EmailSender
  whatsapp: WhatsAppSender
  channels: Channel[]
  submitQuiz: SubmitQuiz
  syncPayment: SyncPayment
  dispatchNotification: DispatchNotification
  dispatchForQuizResponse: (quizResponseId: string) => Promise<void>
  /** Libera o plano aguardando liberação (usado por `POST /api/meal-plans/release` e pela rodada do job). */
  releaseMealPlan: ReleaseMealPlan
  /** Aplica um evento do webhook do Asaas (usado por `POST /api/webhooks/asaas`). */
  handleAsaasEvent: (e: PaymentEventInput) => Promise<HandledEvent>
  /** Gera o plano e despacha as notificações do envio; nunca lança. */
  runPlanGeneration: (generationId: string) => Promise<void>
  /** Aviso ao admin de estorno/chargeback ou de pagamento sem envio do quiz; nunca lança. */
  noticeAdmin: NoticeAdmin
  /** Envia à Meta o Purchase de uma cobrança paga (fila `meta_conversions`); nunca lança e não faz nada com o rastreamento desligado. */
  sendMetaConversion: SendMetaConversion
  /** Cliente da API de Conversões; `null` com o rastreamento da Meta desligado. */
  metaCapi: MetaCapiClient | null
  /** Envia ao Google Ads o Purchase de uma cobrança paga (fila `google_ads_conversions`); nunca lança e não faz nada com o envio desligado. */
  sendGoogleAdsConversion: SendGoogleAdsConversion
  /** Cliente da Data Manager API; `null` com `GOOGLE_ADS_UPLOAD_ENABLED` desligado. */
  googleAdsClient: DataManagerClient | null
  /** Rodada exclusiva do job: o agendador e `POST /api/jobs/run` usam este mesmo runner. */
  runner: () => Promise<"ran" | "skipped">
  retryFailed: (t: RetryTarget) => Promise<{ reopened: number }>
  rateLimiter: RateLimiter
  /** Limite próprio de `POST /api/events`, separado do limite do envio do quiz. */
  eventsRateLimiter: RateLimiter
  /** Limite próprio de `POST /api/meta/events` (espelho dos eventos do Pixel). */
  metaEventsRateLimiter: RateLimiter
  ping: () => Promise<void>
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Canais ativos, na ordem e-mail → WhatsApp, conforme `NOTIFY_*_ENABLED`. */
export function enabledChannels(env: Pick<Env, "NOTIFY_EMAIL_ENABLED" | "NOTIFY_WHATSAPP_ENABLED">): Channel[] {
  const all: [Channel, boolean][] = [
    ["email", env.NOTIFY_EMAIL_ENABLED],
    ["whatsapp", env.NOTIFY_WHATSAPP_ENABLED],
  ]
  return all.filter(([, enabled]) => enabled).map(([channel]) => channel)
}

function buildContainer(): Container {
  const env = getEnv()
  const db = getDb()
  const repos = createMysqlRepos(db)
  const logPersister = createLogPersister({ repo: repos.appLogs, write: console.log })
  const log = createLogger(console.log, logPersister.push)
  const { payments, notifications, submissions, webhooks, planGenerations } = repos
  const now = () => new Date()
  const channels = enabledChannels(env)

  const asaas = createAsaasClient({ env: env.ASAAS_ENV, apiKey: env.ASAAS_API_KEY })
  const email = createSmtpEmailSender({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    user: env.SMTP_USER,
    pass: env.SMTP_PASS,
    from: env.SMTP_FROM,
  })
  const whatsapp = createEvolutionWhatsAppSender({
    baseUrl: env.EVOLUTION_API_URL,
    apiKey: env.EVOLUTION_API_KEY,
    instance: env.EVOLUTION_INSTANCE,
  })
  const alertAdmin = createAlertAdmin({ email, to: env.ADMIN_ALERT_EMAIL, log })
  const noticeAdmin = createNoticeAdmin({ email, to: env.ADMIN_ALERT_EMAIL, log })
  // O cliente do SDK da Anthropic só é criado na primeira geração: montar o container não toca a rede.
  const generator = createAnthropicGenerator({ apiKey: env.ANTHROPIC_API_KEY, model: env.ANTHROPIC_MODEL })
  const tempPassword = (patientId: string) => deriveTempPassword(env.ACCESS_PASSWORD_SECRET, patientId)

  const syncPayment = createSyncPayment({
    payments,
    notifications,
    asaas,
    alertAdmin,
    log,
    now,
    config: { dueDays: env.PAYMENT_DUE_DAYS, successUrl: env.PAYMENT_SUCCESS_URL, channels },
  })
  const dispatchNotification = createDispatchNotification({
    notifications,
    email,
    whatsapp,
    alertAdmin,
    log,
    now,
    sleep,
    access: { tempPassword, verifyPassword },
    appUrl: env.PLANA_APP_URL,
    releaseHours: formatReleaseHours(env.PLAN_AUTO_RELEASE_START, env.PLAN_AUTO_RELEASE_END),
    // Sem WhatsApp ligado o vídeo não sai, e o e-mail não pode dizer que ele foi enviado.
    paymentVideoUrl: env.NOTIFY_WHATSAPP_ENABLED ? env.PAYMENT_VIDEO_URL : undefined,
  })
  const submitQuiz = createSubmitQuiz({
    submissions,
    payments,
    notifications,
    syncPayment,
    metaAttributions: repos.metaAttributions,
    googleAdsAttributions: repos.googleAdsAttributions,
    log,
    now,
    config: {
      amount: env.PAYMENT_AMOUNT,
      channels,
      requestBudgetMs: SUBMIT_REQUEST_BUDGET_MS,
      metaEnabled: env.META_TRACKING_ENABLED,
      googleAdsEnabled: env.GOOGLE_ADS_TRACKING_ENABLED,
    },
  })
  const dispatchForQuizResponse = createDispatchForQuizResponse({ notifications, dispatchNotification, log })
  const generatePlan = createGeneratePlan({
    planGenerations,
    generator,
    hashPassword,
    tempPassword,
    alertAdmin,
    log,
    now,
    config: { channels },
  })
  const runPlanGeneration = createRunPlanGeneration({ generatePlan, dispatchForQuizResponse, log })
  const handleAsaasEvent = createHandleAsaasEvent({ webhooks, log, now })
  // Sem a chave ligada (e o env garante id e token quando ligada) não há cliente: a CAPI nunca é chamada.
  const metaCapi =
    env.META_TRACKING_ENABLED && env.META_PIXEL_ID && env.META_CAPI_TOKEN
      ? createMetaCapiClient({
          pixelId: env.META_PIXEL_ID,
          token: env.META_CAPI_TOKEN,
          apiVersion: env.META_API_VERSION,
          testEventCode: env.META_TEST_EVENT_CODE,
        })
      : null
  const sendMetaConversion = createSendMetaConversion({
    conversions: repos.metaConversions,
    capi: metaCapi,
    enabled: env.META_TRACKING_ENABLED,
    alertAdmin,
    log,
    now,
  })
  // Sem a chave ligada (e o env garante conta, ação e chave quando ligada) não há cliente: o Google nunca é chamado.
  const googleAdsKey = env.GOOGLE_ADS_UPLOAD_ENABLED ? parseServiceAccountKey(env.GOOGLE_ADS_SERVICE_ACCOUNT_JSON) : null
  const googleAdsCustomerId = googleAdsAccountDigits(env.GOOGLE_ADS_CUSTOMER_ID)
  const googleAdsClient =
    googleAdsKey && googleAdsCustomerId && env.GOOGLE_ADS_PURCHASE_CONVERSION_ACTION_ID
      ? createDataManagerClient({
          customerId: googleAdsCustomerId,
          loginCustomerId: googleAdsAccountDigits(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID),
          conversionActionId: env.GOOGLE_ADS_PURCHASE_CONVERSION_ACTION_ID,
          validateOnly: env.GOOGLE_ADS_VALIDATE_ONLY,
          auth: createServiceAccountTokenProvider({ key: googleAdsKey }),
        })
      : null
  const sendGoogleAdsConversion = createSendGoogleAdsConversion({
    conversions: repos.googleAdsConversions,
    client: googleAdsClient,
    enabled: env.GOOGLE_ADS_UPLOAD_ENABLED,
    enhancedConversions: env.GOOGLE_ADS_ENHANCED_CONVERSIONS,
    validateOnly: env.GOOGLE_ADS_VALIDATE_ONLY,
    alertAdmin,
    log,
    now,
  })

  const enqueueExpiryReminders = createEnqueueExpiryReminders({ notifications, channels, now, log })
  // Desligada, a etapa nem entra na rodada (e as outras duas variáveis do desconto são ignoradas).
  const applyPaymentDiscounts = env.PAYMENT_DISCOUNT_ENABLED
    ? createApplyPaymentDiscounts({
        payments,
        applyDiscount: createApplyPaymentDiscount({
          payments,
          asaas,
          alertAdmin,
          log,
          now,
          config: {
            amount: env.PAYMENT_DISCOUNT_AMOUNT,
            dueDays: env.PAYMENT_DISCOUNT_DUE_DAYS,
            successUrl: env.PAYMENT_SUCCESS_URL,
            channels,
          },
        }),
        discountAmount: env.PAYMENT_DISCOUNT_AMOUNT,
        limit: DISCOUNTS_PER_ROUND,
        deadlineMs: JOB_PAYMENT_DEADLINE_MS,
        now,
        log,
      })
    : undefined
  const releaseMealPlan = createReleaseMealPlan({ mealPlans: repos.mealPlans, channels, log, now })
  // Com 0 minutos a liberação automática está desligada: a etapa nem entra na rodada (`autoReleaseAt` liberaria tudo na hora).
  const releaseDue =
    env.PLAN_AUTO_RELEASE_MINUTES > 0
      ? createReleaseDuePlans({
          mealPlans: repos.mealPlans,
          release: releaseMealPlan,
          config: {
            minutes: env.PLAN_AUTO_RELEASE_MINUTES,
            start: env.PLAN_AUTO_RELEASE_START,
            end: env.PLAN_AUTO_RELEASE_END,
          },
          limit: RELEASES_PER_ROUND,
          now,
          log,
        })
      : undefined
  const runJobs = createRunJobs({
    payments,
    planGenerations,
    notifications,
    syncPayment,
    generatePlan,
    dispatchNotification,
    enqueueExpiryReminders,
    releaseDue,
    discounts: applyPaymentDiscounts,
    purge: createPurgeObservability({
      analytics: repos.analytics,
      appLogs: repos.appLogs,
      metaAttributions: repos.metaAttributions,
      googleAdsAttributions: repos.googleAdsAttributions,
      now,
    }),
    meta: {
      enabled: env.META_TRACKING_ENABLED,
      conversions: repos.metaConversions,
      send: sendMetaConversion,
      limit: META_CONVERSIONS_PER_ROUND,
    },
    googleAds: {
      enabled: env.GOOGLE_ADS_UPLOAD_ENABLED,
      conversions: repos.googleAdsConversions,
      send: sendGoogleAdsConversion,
      limit: GOOGLE_ADS_CONVERSIONS_PER_ROUND,
    },
    log,
    now,
    paymentDeadlineMs: JOB_PAYMENT_DEADLINE_MS,
    limits: JOB_LIMITS,
  })
  const runner = createExclusiveRunner(runJobs, { log })

  return {
    env,
    log,
    repos,
    asaas,
    email,
    whatsapp,
    channels,
    submitQuiz,
    syncPayment,
    dispatchNotification,
    dispatchForQuizResponse,
    releaseMealPlan,
    handleAsaasEvent,
    runPlanGeneration,
    noticeAdmin,
    sendMetaConversion,
    metaCapi,
    sendGoogleAdsConversion,
    googleAdsClient,
    runner,
    retryFailed: createRetryFailed({
      payments,
      notifications,
      planGenerations,
      metaConversions: repos.metaConversions,
      googleAdsConversions: repos.googleAdsConversions,
    }),
    rateLimiter: createRateLimiter(SUBMIT_RATE_LIMIT),
    eventsRateLimiter: createRateLimiter(EVENTS_RATE_LIMIT),
    metaEventsRateLimiter: createRateLimiter(META_EVENTS_RATE_LIMIT),
    ping: async () => {
      await db.execute(sql`SELECT 1`)
    },
  }
}

// Em globalThis: o Next pode carregar este módulo em mais de um bundle (instrumentation e rotas)
// e recarregá-lo em dev; o runner exclusivo e o rate limit precisam ser um só por processo.
const globalForContainer = globalThis as typeof globalThis & { __tamiFormsContainer?: Container }

/** Monta as dependências na primeira chamada (nunca na importação: o `next build` roda sem env). */
export function getContainer(): Container {
  globalForContainer.__tamiFormsContainer ??= buildContainer()
  return globalForContainer.__tamiFormsContainer
}
