// Contrato dos repositórios. Só tipos: a implementação MySQL (Drizzle) e o fake em memória
// (tests/fakes/memory-repos.ts) satisfazem as mesmas interfaces e passam pelo mesmo contrato
// (tests/db/repos.contract.ts). Todas as datas são `Date` (UTC).

import type { RenewalCharge } from "@/lib/renewal/rules"
import type { Utm } from "@/lib/analytics/events"

export type Channel = "email" | "whatsapp"

export type LastError = {
  step: string
  httpStatus?: number
  responseBody?: string
  message: string
  attempt: number
  at: string
}

export type SubmissionRef = { quizResponseId: string; paymentId: string }

export type NewSubmission = {
  submissionId: string
  patient: { name: string; cpf: string; email: string; phone: string }
  answers: Record<string, unknown>
  amount: string
  /** "Hoje" no fuso America/Sao_Paulo (YYYY-MM-DD), usado na regra de reaproveitamento. */
  todaySP: string
}

export interface SubmissionRepo {
  findBySubmissionId(id: string): Promise<SubmissionRef | null>
  /**
   * Uma transação (passo 4 de §5 + reaproveitamento de §4): upsert do paciente pelo CPF,
   * insert do envio, cobrança reaproveitável ou nova (`PENDING_ASAAS`, `sync_attempts` 0,
   * `next_sync_at` = agora) e vínculo. Devolve "duplicate" se o `submissionId` já existe,
   * inclusive em corrida entre chamadas concorrentes.
   */
  create(s: NewSubmission): Promise<SubmissionRef | "duplicate">
}

/** Desfecho da avaliação do desconto numa cobrança; nulo = ainda não avaliada. */
export type DiscountStatus = "applied" | "skipped"

export type PaymentView = {
  id: string
  patientId: string
  status: string
  amount: string
  asaasId: string | null
  paymentUrl: string | null
  syncAttempts: number
  /** Primeiro evento de pagamento do Asaas; nulo enquanto não paga. */
  paidAt: Date | null
  discountStatus: DiscountStatus | null
  /** Valor antes do desconto; só preenchido com `discountStatus = "applied"`. */
  originalAmount: string | null
  patient: {
    id: string
    name: string
    cpf: string
    email: string
    phone: string
    asaasCustomerId: string | null
  }
}

export interface PaymentRepo {
  get(id: string): Promise<PaymentView | null>
  /** Reserva a cobrança por `ttlMs`. `false` se já reservada (e não expirada) ou inexistente. */
  tryLock(id: string, ttlMs: number): Promise<boolean>
  unlock(id: string): Promise<void>
  setPatientAsaasCustomer(patientId: string, customerId: string): Promise<void>
  /** Grava o resultado do Asaas; limpa o lock e o `last_error`. */
  markSynced(
    id: string,
    d: {
      asaasId: string
      asaasCustomerId: string
      status: string
      paymentUrl: string
      invoiceNumber: string | null
      billingType: string | null
      dueDate: string
    },
  ): Promise<void>
  /** Com `failed`, o status vira `ASAAS_FAILED`. Sempre limpa o lock. */
  markSyncFailure(
    id: string,
    d: { attempts: number; nextSyncAt: Date | null; failed: boolean; error: LastError },
  ): Promise<void>
  /** `PENDING_ASAAS` com `next_sync_at <= now` e não reservadas, por `next_sync_at` crescente. */
  listDue(now: Date, limit: number): Promise<string[]>
  /** Só age em `ASAAS_FAILED`. `false` se não encontrada ou não falha. */
  reopen(id: string): Promise<boolean>
  /** Reabre todas as `ASAAS_FAILED`; devolve quantas. */
  reopenAllFailed(): Promise<number>
  /** Cobranças elegíveis ao desconto (spec §6): uma por paciente, por `created_at` crescente. */
  listDiscountEligible(d: { fromUtc: Date; toUtc: Date; discountAmount: string; limit: number }): Promise<string[]>
  /** O paciente tem alguma cobrança com desconto aplicado? */
  hasAppliedDiscount(patientId: string): Promise<boolean>
  /**
   * Uma transação: grava o desconto (e o `status` que o Asaas devolveu: a alteração tira a cobrança de
   * `OVERDUE`), solta o lock e enfileira `payment_discount` no quiz mais recente da cobrança. Devolve quantas
   * mensagens entraram (0 se já estavam na fila).
   */
  applyDiscount(
    id: string,
    d: { amount: string; originalAmount: string; dueDate: string; status: string; at: Date; channels: Channel[] },
  ): Promise<{ notificationsEnqueued: number }>
  /** `discount_status = 'skipped'`, `discount_applied_at = at`; solta o lock. */
  markDiscountSkipped(id: string, at: Date): Promise<void>
}

export type NotificationKind =
  | "payment_link" | "plan_ready" | "password_reset" | "payment_discount"
  | "plan_expiring_d5" | "plan_expiring_d2" | "plan_expiring_d0" | "plan_released"

export type NotificationView = {
  id: string
  /** Nulo nas mensagens que não nascem de um envio do quiz (`password_reset`, `plan_expiring_*`). */
  quizResponseId: string | null
  /**
   * Nulo nas mensagens que não nascem de uma cobrança (`password_reset`); no `plan_expiring_*`,
   * a cobrança de renovação com link (só em d2 e d0).
   */
  paymentId: string | null
  channel: Channel
  kind: NotificationKind
  recipient: string
  status: "pending" | "sent" | "failed"
  partsSent: number
  attempts: number
  patientId: string
  patientName: string
  /** `password_hash` atual do paciente, lido na hora (decide o texto do `plan_ready`, §9). */
  patientPasswordHash: string | null
  paymentUrl: string | null
  /** Dados da própria mensagem (o link do `password_reset`); `markSent` os apaga. */
  payload: { link?: string } | null
  /**
   * Plano do aviso de vencimento; nulo nas demais mensagens. `status` e `renewalCharge` são lidos na hora
   * (o envio confere se o aviso ainda vale, spec §13): `renewalCharge` é a cobrança de renovação do plano
   * (§4), a mais recente do paciente criada depois dele, ou nula.
   */
  mealPlan: {
    id: string
    endDate: string | null
    status: string
    renewalCharge: RenewalCharge | null
  } | null
  /**
   * Estado da cobrança lido na hora, só no `payment_discount` (nulo nas demais): o envio confere se a condição
   * especial ainda vale e monta o texto com os valores gravados.
   */
  paymentDiscount: {
    paymentStatus: string
    paidAt: Date | null
    discountStatus: DiscountStatus | null
    amount: string
    originalAmount: string | null
    dueDate: string | null
  } | null
}

export interface NotificationRepo {
  /**
   * Para cada `quiz_response` do filtro e cada canal, cria uma linha `pending`
   * (`next_attempt_at` = agora). Linhas já existentes são ignoradas. Paciente sem telefone
   * não ganha linha de WhatsApp.
   */
  enqueuePaymentLink(
    filter: { paymentId: string } | { quizResponseId: string },
    channels: Channel[],
  ): Promise<void>
  /** Enfileira os avisos de vencimento do dia (§6.1). Devolve quantas linhas criou. */
  enqueuePlanExpiring(d: { today: string; channels: Channel[]; now: Date }): Promise<number>
  listPendingIdsForQuizResponse(quizResponseId: string): Promise<string[]>
  get(id: string): Promise<NotificationView | null>
  tryLock(id: string, ttlMs: number): Promise<boolean>
  /** Solta a reserva sem alterar mais nada. Id inexistente é no-op. */
  unlock(id: string): Promise<void>
  markPartSent(id: string, partsSent: number): Promise<void>
  /** Marca como enviada; limpa o lock. */
  markSent(id: string): Promise<void>
  /** Com `failed`, o status vira `failed`; senão segue `pending` em `nextAttemptAt`. Limpa o lock. */
  markFailure(
    id: string,
    d: { attempts: number; nextAttemptAt: Date | null; failed: boolean; error: LastError },
  ): Promise<void>
  /** `pending` com `next_attempt_at <= now` e não reservadas, por `next_attempt_at` crescente. */
  listDue(now: Date, limit: number): Promise<string[]>
  /** Só age em `failed`; mantém `parts_sent`. */
  reopen(id: string): Promise<boolean>
  reopenAllFailed(): Promise<number>
}

/** Grupo do evento do Asaas, que decide a regra aplicada à cobrança. */
export type PaymentEventGroup = "paid" | "reversal" | "pre_payment" | "other"

/** Evento de cobrança do Asaas, já lido e classificado (só os campos usados). */
export type PaymentEventInput = {
  eventId: string
  event: string
  group: PaymentEventGroup
  asaasPaymentId: string | null
  externalReference: string | null
  status: string | null
  billingType: string | null
  invoiceNumber: string | null
  /** YYYY-MM-DD */
  paymentDate: string | null
}

export type PaymentEventResult =
  | { outcome: "duplicate" }
  | {
      outcome: "ignored"
      reason: "unknown_payment" | "asaas_id_mismatch" | "already_paid" | "event_not_handled"
    }
  | {
      outcome: "processed"
      paymentId: string
      patientName: string
      /**
       * Geração da cobrança, se existe e ainda está `pending`. Só em evento do grupo `paid`;
       * nos grupos `reversal` e `pre_payment` é sempre null.
       */
      pendingGeneration: { id: string; quizResponseId: string } | null
      /** Evento pago de uma cobrança sem envio do quiz ligado: nenhuma geração foi criada. */
      missingQuizResponse: boolean
      /**
       * Purchase da Meta a enviar depois da resposta: só no primeiro evento pago da cobrança e só se um
       * envio dela tem atribuição. Nos demais casos é sempre null.
       */
      pendingConversion: { id: string } | null
      /** Purchase do Google Ads, pela mesma regra do da Meta, com a atribuição do Google. */
      pendingGoogleAdsConversion: { id: string } | null
    }

export interface WebhookRepo {
  /**
   * Uma transação: grava o evento (idempotente pelo `eventId`) e aplica a regra do grupo (§5).
   * Status ausente no evento: no grupo `paid` vira `CONFIRMED` (em `PAYMENT_CONFIRMED`) ou
   * `RECEIVED`; nos demais grupos o status atual da cobrança é mantido.
   * `asaas_id` nulo na cobrança é preenchido com o do evento, salvo se outra cobrança já o
   * usa (aí o evento é ignorado como `asaas_id_mismatch`).
   */
  applyPaymentEvent(e: PaymentEventInput, now: Date): Promise<PaymentEventResult>
}

export type PlanGenerationView = {
  id: string
  paymentId: string
  quizResponseId: string
  status: "pending" | "done" | "failed"
  attempts: number
  answers: Record<string, unknown>
  patient: { id: string; name: string; hasPassword: boolean }
}

export type MealPlanView = {
  id: string
  patientId: string
  paymentId: string | null
  title: string
  startDate: string
  endDate: string | null
  status: string
  planData: PlanData
}

/** Plano da IA aguardando liberação, com o que a liberação automática precisa para contar o tempo. */
export type AwaitingReleasePlan = {
  id: string
  /** `quiz_responses.created_at` do envio que originou o plano. */
  quizSubmittedAt: Date
  /** `payments.paid_at` da cobrança do plano; nulo se o webhook não gravou a data. */
  paidAt: Date | null
}

/** Resultado de `MealPlanRepo.release`: só `released` mudou alguma coisa. */
export type ReleaseOutcome =
  | { status: "released"; quizResponseId: string | null }
  | { status: "not_awaiting" }
  | { status: "not_found" }

export interface PlanGenerationRepo {
  get(id: string): Promise<PlanGenerationView | null>
  /** Reserva a geração por `ttlMs`. `false` se já reservada (e não expirada) ou inexistente. */
  tryLock(id: string, ttlMs: number): Promise<boolean>
  unlock(id: string): Promise<void>
  /**
   * Uma transação (§6, passo 8). Lança, sem gravar nada, se a geração não está `pending`.
   * O plano nasce `awaiting_release` e o plano `active` anterior do paciente continua como está: só
   * `MealPlanRepo.release` ativa o novo e conclui o anterior.
   * `passwordHash` só é gravado se o paciente ainda não tem credencial.
   */
  complete(
    id: string,
    d: {
      title: string
      startDate: string
      endDate: string
      planData: PlanData
      generation: Record<string, unknown>
      passwordHash: string | null
      channels: Channel[]
    },
  ): Promise<{ mealPlanId: string }>
  /**
   * Com `failed`, o status vira `failed`; senão segue `pending` em `nextAttemptAt`. Limpa o lock.
   * Só age em `pending`: uma geração já `done` nunca volta a falhar.
   */
  markFailure(
    id: string,
    d: { attempts: number; nextAttemptAt: Date | null; failed: boolean; error: LastError },
  ): Promise<void>
  /** `pending` com `next_attempt_at <= now` e não reservadas, por `next_attempt_at` crescente. */
  listDue(now: Date, limit: number): Promise<string[]>
  /** Só age em `failed`: volta a `pending`, `attempts` 0, `next_attempt_at` = agora. */
  reopen(id: string): Promise<boolean>
  reopenAllFailed(): Promise<number>
}

export interface MealPlanRepo {
  /** Planos do paciente, do mais antigo ao mais novo. */
  listByPatient(patientId: string): Promise<MealPlanView[]>
  /** `awaiting_release`, do mais antigo ao mais novo, com a hora do envio do quiz e o `paid_at` da cobrança. */
  listAwaitingRelease(limit: number): Promise<AwaitingReleasePlan[]>
  /**
   * Transação do spec §5.2: o plano `awaiting_release` vira `active` com início hoje (São Paulo) e a
   * duração original, os outros `active` do paciente viram `completed` e a `plan_released` entra na fila
   * nos canais pedidos. Só a primeira liberação age; as seguintes devolvem `not_awaiting`.
   */
  release(id: string, d: { now: Date; channels: Channel[] }): Promise<ReleaseOutcome>
}

/** O que o envio do quiz guarda para o `Purchase` do servidor casar com o clique no anúncio (spec Meta §8). */
export type MetaAttributionInput = {
  externalId: string | null
  fbp: string | null
  fbc: string | null
  clientIp: string | null
  userAgent: string | null
  eventSourceUrl: string | null
}

export interface MetaAttributionRepo {
  /** INSERT IGNORE: a primeira gravação do envio vale (reenvio com o mesmo submissionId não troca). */
  save(quizResponseId: string, a: MetaAttributionInput, now: Date): Promise<void>
  /** Apaga até `limit` linhas com `created_at < cutoff`; devolve quantas. */
  purgeOlderThan(cutoff: Date, limit: number): Promise<number>
}

/** Tudo que o envio do Purchase precisa; montado na hora de enviar para não duplicar dado pessoal na fila. */
export type MetaConversionPayload = {
  id: string
  paymentId: string
  eventId: string
  eventTime: Date
  /** Tentativas já feitas, sem contar a que vai começar. */
  attempts: number
  amount: string
  patient: { email: string; phone: string; name: string }
  attribution: MetaAttributionInput
}

export interface MetaConversionRepo {
  /** `pending` com `next_attempt_at <= now` e não reservadas, por `next_attempt_at` crescente. */
  listDue(now: Date, limit: number): Promise<string[]>
  /** Reserva a linha por 60 s se ela está `pending`, vencida e livre; `false` se outro processo a tem. */
  claim(id: string, now: Date): Promise<boolean>
  /** `null` se a conversão, a cobrança, o paciente ou a atribuição não existem mais. */
  loadPayload(id: string): Promise<MetaConversionPayload | null>
  /** Marca como enviada; soma uma tentativa e solta a reserva. */
  markSent(id: string, now: Date): Promise<void>
  /** Segue `pending` em `nextAttemptAt`; soma uma tentativa e solta a reserva. */
  markRetry(id: string, nextAttemptAt: Date, lastError: LastError): Promise<void>
  /** Marca como `failed`; soma uma tentativa e solta a reserva. */
  markFailed(id: string, lastError: LastError): Promise<void>
  /** Só age em `failed`: volta a `pending` agora, com as tentativas zeradas. */
  reopen(id: string): Promise<boolean>
  reopenAllFailed(): Promise<number>
}

/** Identificadores do clique no anúncio do Google que o envio do quiz guarda (spec Google Ads §7). */
export type GoogleAdsClickIds = {
  gclid: string | null
  gbraid: string | null
  wbraid: string | null
}

export interface GoogleAdsAttributionRepo {
  /** INSERT IGNORE: a primeira gravação do envio vale (reenvio com o mesmo submissionId não troca). */
  save(quizResponseId: string, ids: GoogleAdsClickIds, now: Date): Promise<void>
  /** Apaga até `limit` linhas com `created_at < cutoff`; devolve quantas. */
  purgeOlderThan(cutoff: Date, limit: number): Promise<number>
}

/** Tudo que o envio do Purchase ao Google precisa; montado na hora de enviar, sem duplicar dado pessoal na fila. */
export type GoogleAdsConversionPayload = {
  id: string
  paymentId: string
  transactionId: string
  eventTime: Date
  /** Tentativas já feitas, sem contar a que vai começar. */
  attempts: number
  amount: string
  patient: { email: string; phone: string; name: string }
  click: GoogleAdsClickIds
}

export interface GoogleAdsConversionRepo {
  /** `pending` com `next_attempt_at <= now` e não reservadas, por `next_attempt_at` crescente. */
  listDue(now: Date, limit: number): Promise<string[]>
  /** Reserva a linha por 60 s se ela está `pending`, vencida e livre; `false` se outro processo a tem. */
  claim(id: string, now: Date): Promise<boolean>
  /** `null` se a conversão, a cobrança, o paciente ou a atribuição não existem mais. */
  loadPayload(id: string): Promise<GoogleAdsConversionPayload | null>
  /** Marca como enviada (aceita pelo Google), guarda o `requestId`; soma uma tentativa e solta a reserva. */
  markSent(id: string, now: Date, requestId: string | null): Promise<void>
  /** Segue `pending` em `nextAttemptAt`; soma uma tentativa e solta a reserva. */
  markRetry(id: string, nextAttemptAt: Date, lastError: LastError): Promise<void>
  /** Marca como `failed`; soma uma tentativa e solta a reserva. */
  markFailed(id: string, lastError: LastError): Promise<void>
  /** Só age em `failed`: volta a `pending` agora, com as tentativas zeradas. */
  reopen(id: string): Promise<boolean>
  reopenAllFailed(): Promise<number>
}

export type Repos = {
  submissions: SubmissionRepo
  payments: PaymentRepo
  notifications: NotificationRepo
  webhooks: WebhookRepo
  planGenerations: PlanGenerationRepo
  mealPlans: MealPlanRepo
  analytics: AnalyticsRepo
  appLogs: AppLogRepo
  metaAttributions: MetaAttributionRepo
  metaConversions: MetaConversionRepo
  googleAdsAttributions: GoogleAdsAttributionRepo
  googleAdsConversions: GoogleAdsConversionRepo
}

/** Conteúdo de `meal_plans.plan_data`, no formato que o PlanA lê (spec §4, §11). */
export type PlanData = {
  meals: { name: string; time: string; foods: string; calories: string; substitutes?: { foods: string; calories: string }[] }[]
  calories: number
  observations: string
}

export type FunnelSessionPatch = {
  sessionId: string
  device: { deviceType: string; os: string; browser: string }
  /** Presente quando o lote tem `session_start`. */
  start?: { utm: Utm; referrerHost: string | null; viewportW: number | null; viewportH: number | null }
  /** Último `step_view` do lote. */
  lastStep?: { step: number; slug: string }
  /** Maior `step` entre os `step_view` do lote. */
  maxStep?: { step: number; slug: string }
  checkoutClicked: boolean
  /** answerKey → valor, só chaves permitidas. */
  answers: Record<string, string | string[]>
}

export type FunnelEventRow = {
  sessionId: string
  event: string
  step: number | null
  stepSlug: string | null
  props: Record<string, unknown>
  clientTs: Date
  createdAt: Date
}

/** Sessão do funil como gravada em `funnel_sessions` (leitura para os testes de contrato). */
export type FunnelSessionView = {
  sessionId: string
  startedAt: Date
  lastEventAt: Date
  lastStep: number | null
  lastStepSlug: string | null
  maxStep: number | null
  maxStepSlug: string | null
  checkoutClicked: boolean
  utm: Utm
  referrerHost: string | null
  deviceType: string
  os: string
  browser: string
  viewportW: number | null
  viewportH: number | null
  answers: Record<string, string | string[]>
}

export interface AnalyticsRepo {
  /** Uma transação: upsert da sessão (§7) e insert dos eventos. */
  recordBatch(session: FunnelSessionPatch, events: FunnelEventRow[], now: Date): Promise<void>
  /** Apaga até `limit` eventos (`created_at < cutoff`) e até `limit` sessões (`last_event_at < cutoff`); devolve o total. */
  purgeOlderThan(cutoff: Date, limit: number): Promise<number>
  /** Leitura para os testes de contrato. */
  getSession(sessionId: string): Promise<FunnelSessionView | null>
  listEvents(sessionId: string): Promise<FunnelEventRow[]>
}

export type AppLogRow = {
  ts: Date
  level: "info" | "warn" | "error"
  event: string
  area: string
  fields: Record<string, unknown>
}

export interface AppLogRepo {
  insertMany(rows: AppLogRow[]): Promise<void>
  /** Apaga até `limit` linhas com `ts < cutoff`; devolve quantas. */
  purgeOlderThan(cutoff: Date, limit: number): Promise<number>
  /** Leitura para os testes de contrato: linhas com o `event` dado, por `ts`. */
  listByEvent(event: string): Promise<AppLogRow[]>
}
