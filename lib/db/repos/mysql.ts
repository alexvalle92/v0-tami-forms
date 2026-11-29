import { randomUUID } from "node:crypto"
import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, ne, notExists, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/mysql-core"
import type { Db } from "@/lib/db/client"
import { daysLeft, expiryStage, renewalState, WARN_DAYS, type RenewalCharge } from "@/lib/renewal/rules"
import { addDaysISO, daysBetweenISO, todayInSaoPaulo } from "@/lib/time"
import {
  appLogs,
  asaasWebhookEvents,
  funnelEvents,
  funnelSessions,
  googleAdsAttributions,
  googleAdsConversions,
  mealPlans,
  metaAttributions,
  metaConversions,
  notifications,
  patients,
  payments,
  planGenerations,
  quizResponses,
} from "@/lib/db/schema"
import type {
  AnalyticsRepo,
  AppLogRepo,
  AppLogRow,
  AwaitingReleasePlan,
  Channel,
  FunnelEventRow,
  FunnelSessionView,
  GoogleAdsAttributionRepo,
  GoogleAdsConversionRepo,
  MealPlanRepo,
  MealPlanView,
  MetaAttributionRepo,
  MetaConversionRepo,
  NewSubmission,
  NotificationKind,
  NotificationRepo,
  NotificationView,
  PaymentEventInput,
  PaymentEventResult,
  PaymentRepo,
  PaymentView,
  PlanData,
  PlanGenerationRepo,
  PlanGenerationView,
  ReleaseOutcome,
  Repos,
  SubmissionRef,
  SubmissionRepo,
  WebhookRepo,
} from "./types"

// Repositórios MySQL (Drizzle). Relógio único: o da aplicação. Cada operação calcula
// `now = new Date()` em JS e o passa como parâmetro; nenhuma consulta usa o relógio do banco.
// `updated_at` não tem ON UPDATE no schema: TODO UPDATE abaixo o define explicitamente.

const MYSQL_DEADLOCK = 1213
const MYSQL_LOCK_WAIT_TIMEOUT = 1205
const MYSQL_DUPLICATE_ENTRY = 1062
const SUBMISSION_UNIQUE_KEY = "quiz_responses_submission_id_unique"
/** Tentativas de uma transação que caiu em deadlock ou lock wait timeout. */
const TX_MAX_ATTEMPTS = 3
/** Quanto tempo `metaConversions.claim` reserva a linha para quem vai enviá-la. */
const META_CONVERSION_LOCK_MS = 60_000
/** Quanto tempo `googleAdsConversions.claim` reserva a linha para quem vai enviá-la. */
const GOOGLE_ADS_CONVERSION_LOCK_MS = 60_000

type MysqlErrorLike = { errno: number; sqlMessage?: string; message?: string }

/** O Drizzle embrulha o erro do mysql2 em `cause`; percorre a cadeia até achar o `errno`. */
function findMysqlError(error: unknown): MysqlErrorLike | null {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
    if (typeof (current as { errno?: unknown }).errno === "number") return current as MysqlErrorLike
    current = (current as { cause?: unknown }).cause
  }
  return null
}

function isRetryable(error: unknown): boolean {
  const e = findMysqlError(error)
  return e !== null && (e.errno === MYSQL_DEADLOCK || e.errno === MYSQL_LOCK_WAIT_TIMEOUT)
}

/** 1062 somente na chave UNIQUE de quiz_responses.submission_id. */
function isDuplicateSubmission(error: unknown): boolean {
  const e = findMysqlError(error)
  if (!e || e.errno !== MYSQL_DUPLICATE_ENTRY) return false
  return (e.sqlMessage ?? e.message ?? "").includes(SUBMISSION_UNIQUE_KEY)
}

/**
 * Roda a transação e a repete se caiu em deadlock ou lock wait timeout (o rollback já
 * aconteceu, então repetir é seguro). Qualquer outro erro sobe na hora.
 */
async function withTxRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (isRetryable(error) && attempt < TX_MAX_ATTEMPTS) continue
      throw error
    }
  }
}

/** Coluna da própria linha, para o ON DUPLICATE KEY UPDATE (sem prefixo de tabela). */
const current = (column: string) => sql.raw("`" + column + "`")
/** Valor que o INSERT tentou gravar nessa coluna. */
const incoming = (column: string) => sql.raw("VALUES(`" + column + "`)")

const affected = (result: unknown): number => (result as [{ affectedRows: number }])[0].affectedRows

const paymentUnlockedAt = (now: Date) =>
  or(isNull(payments.lockedUntil), lt(payments.lockedUntil, now))
const notificationUnlockedAt = (now: Date) =>
  or(isNull(notifications.lockedUntil), lt(notifications.lockedUntil, now))
const generationUnlockedAt = (now: Date) =>
  or(isNull(planGenerations.lockedUntil), lt(planGenerations.lockedUntil, now))

/**
 * Destinatário da notificação: e-mail como está; WhatsApp com o DDI 55. Nulo no WhatsApp de
 * paciente sem telefone (o admin do PlanA pode cadastrá-lo assim): essa linha não é criada.
 */
const recipientFor = (channel: Channel, p: { email: string; phone: string }): string | null =>
  channel === "email" ? p.email : p.phone === "" ? null : `55${p.phone}`

/** Os canais pedidos que têm destinatário, cada um com o seu. */
const addressed = (channels: Channel[], p: { email: string; phone: string }) =>
  channels.flatMap((channel) => {
    const recipient = recipientFor(channel, p)
    return recipient === null ? [] : [{ channel, recipient }]
  })

export function createMysqlRepos(db: Db): Repos {
  /** Cobrança de renovação do plano (§4): a mais recente do paciente criada depois dele, ou nula. */
  async function renewalChargeOf(plan: { patientId: string; createdAt: Date }): Promise<RenewalCharge | null> {
    const [charge] = await db
      .select({
        id: payments.id,
        status: payments.status,
        dueDate: payments.dueDate,
        paymentUrl: payments.paymentUrl,
        paidAt: payments.paidAt,
      })
      .from(payments)
      .where(and(eq(payments.patientId, plan.patientId), gt(payments.createdAt, plan.createdAt)))
      .orderBy(desc(payments.createdAt), desc(payments.id))
      .limit(1)
    return charge ?? null
  }

  async function createOnce(s: NewSubmission): Promise<SubmissionRef> {
    return db.transaction(async (tx) => {
      const now = new Date()

      // 1. Upsert do paciente pelo CPF. O id definitivo é lido de volta no passo 2.
      await tx
        .insert(patients)
        .values({
          id: randomUUID(),
          name: s.patient.name,
          cpf: s.patient.cpf,
          email: s.patient.email,
          phone: s.patient.phone,
          createdAt: now,
          updatedAt: now,
        })
        .onDuplicateKeyUpdate({
          set: {
            name: s.patient.name,
            email: s.patient.email,
            phone: s.patient.phone,
            updatedAt: now,
          },
        })

      // 2. Trava a linha do paciente: serializa envios concorrentes do mesmo CPF.
      const [patient] = await tx
        .select({ id: patients.id })
        .from(patients)
        .where(eq(patients.cpf, s.patient.cpf))
        .for("update")
      const patientId = patient.id

      // 3. first_quiz: o paciente ainda não tem resposta (calculado ANTES do insert).
      const [earlier] = await tx
        .select({ id: quizResponses.id })
        .from(quizResponses)
        .where(eq(quizResponses.patientId, patientId))
        .limit(1)
      const firstQuiz = earlier === undefined

      // 4. Insert do envio. Falha com 1062 se o submission_id já existe (rollback total).
      const quizResponseId = randomUUID()
      await tx.insert(quizResponses).values({
        id: quizResponseId,
        submissionId: s.submissionId,
        patientId,
        answers: s.answers,
        firstQuiz,
        paymentId: null,
        createdAt: now,
        updatedAt: now,
      })

      // 5. Cobrança reaproveitável (a mais recente) ou nova.
      const [reusable] = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            eq(payments.patientId, patientId),
            inArray(payments.status, ["PENDING_ASAAS", "PENDING"]),
            or(isNull(payments.dueDate), gte(payments.dueDate, s.todaySP)),
          ),
        )
        .orderBy(desc(payments.createdAt), desc(payments.id))
        .limit(1)

      let paymentId: string
      if (reusable) {
        paymentId = reusable.id
      } else {
        paymentId = randomUUID()
        await tx.insert(payments).values({
          id: paymentId,
          patientId,
          amount: s.amount,
          status: "PENDING_ASAAS",
          syncAttempts: 0,
          nextSyncAt: now,
          createdAt: now,
          updatedAt: now,
        })
      }

      // 6. Vínculo envio -> cobrança.
      await tx
        .update(quizResponses)
        .set({ paymentId, updatedAt: now })
        .where(eq(quizResponses.id, quizResponseId))

      return { quizResponseId, paymentId }
    })
  }

  const submissions: SubmissionRepo = {
    async findBySubmissionId(id) {
      const [row] = await db
        .select({ quizResponseId: quizResponses.id, paymentId: quizResponses.paymentId })
        .from(quizResponses)
        .where(eq(quizResponses.submissionId, id))
        .limit(1)
      return row && row.paymentId
        ? { quizResponseId: row.quizResponseId, paymentId: row.paymentId }
        : null
    },

    async create(s) {
      try {
        return await withTxRetry(() => createOnce(s))
      } catch (error) {
        // A transação já fez rollback; "duplicate" é devolvido aqui, fora dela.
        // O 1062 não é repetível: sai do withTxRetry na primeira tentativa em que aparece.
        if (isDuplicateSubmission(error)) return "duplicate"
        throw error
      }
    },
  }

  const reopenPaymentSet = (now: Date) => ({
    status: "PENDING_ASAAS",
    syncAttempts: 0,
    nextSyncAt: now,
    lastError: null,
    lockedUntil: null,
    updatedAt: now,
  })

  const paymentsRepo: PaymentRepo = {
    async get(id) {
      const [row] = await db
        .select({
          id: payments.id,
          patientId: payments.patientId,
          status: payments.status,
          amount: payments.amount,
          asaasId: payments.asaasId,
          paymentUrl: payments.paymentUrl,
          syncAttempts: payments.syncAttempts,
          paidAt: payments.paidAt,
          discountStatus: payments.discountStatus,
          originalAmount: payments.originalAmount,
          patient: {
            id: patients.id,
            name: patients.name,
            cpf: patients.cpf,
            email: patients.email,
            phone: patients.phone,
            asaasCustomerId: patients.asaasCustomerId,
          },
        })
        .from(payments)
        .innerJoin(patients, eq(patients.id, payments.patientId))
        .where(eq(payments.id, id))
        .limit(1)
      const view: PaymentView | null = row ?? null
      return view
    },

    async tryLock(id, ttlMs) {
      const now = new Date()
      const result = await db
        .update(payments)
        .set({ lockedUntil: new Date(now.getTime() + ttlMs), updatedAt: now })
        .where(and(eq(payments.id, id), paymentUnlockedAt(now)))
      return affected(result) === 1
    },

    async unlock(id) {
      await db
        .update(payments)
        .set({ lockedUntil: null, updatedAt: new Date() })
        .where(eq(payments.id, id))
    },

    async setPatientAsaasCustomer(patientId, customerId) {
      await db
        .update(patients)
        .set({ asaasCustomerId: customerId, updatedAt: new Date() })
        .where(eq(patients.id, patientId))
    },

    async markSynced(id, d) {
      await db
        .update(payments)
        .set({
          asaasId: d.asaasId,
          asaasCustomerId: d.asaasCustomerId,
          status: d.status,
          paymentUrl: d.paymentUrl,
          invoiceNumber: d.invoiceNumber,
          billingType: d.billingType,
          dueDate: d.dueDate,
          nextSyncAt: null,
          lastError: null,
          lockedUntil: null,
          updatedAt: new Date(),
        })
        .where(eq(payments.id, id))
    },

    async markSyncFailure(id, d) {
      await db
        .update(payments)
        .set({
          syncAttempts: d.attempts,
          lastError: d.error,
          ...(d.failed
            ? { status: "ASAAS_FAILED", nextSyncAt: null }
            : { nextSyncAt: d.nextSyncAt }),
          lockedUntil: null,
          updatedAt: new Date(),
        })
        .where(eq(payments.id, id))
    },

    async listDue(now, limit) {
      const rows = await db
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            eq(payments.status, "PENDING_ASAAS"),
            lte(payments.nextSyncAt, now),
            paymentUnlockedAt(now),
          ),
        )
        .orderBy(asc(payments.nextSyncAt), asc(payments.id))
        .limit(limit)
      return rows.map((r) => r.id)
    },

    async reopen(id) {
      const result = await db
        .update(payments)
        .set(reopenPaymentSet(new Date()))
        .where(and(eq(payments.id, id), eq(payments.status, "ASAAS_FAILED")))
      return affected(result) === 1
    },

    async reopenAllFailed() {
      const result = await db
        .update(payments)
        .set(reopenPaymentSet(new Date()))
        .where(eq(payments.status, "ASAAS_FAILED"))
      return affected(result)
    },

    async listDiscountEligible(d) {
      // Primeiro os filtros do spec §6; a janela ROW_NUMBER roda depois do WHERE, então a "uma por
      // paciente" vale entre as elegíveis (a de created_at mais recente). O valor é comparado como
      // DECIMAL, nunca como texto.
      const other = alias(payments, "o")
      const ranked = db
        .select({
          id: payments.id,
          createdAt: payments.createdAt,
          rn: sql<number>`ROW_NUMBER() OVER (PARTITION BY ${payments.patientId} ORDER BY ${payments.createdAt} DESC, ${payments.id} DESC)`.as(
            "rn",
          ),
        })
        .from(payments)
        .where(
          and(
            gte(payments.createdAt, d.fromUtc),
            lt(payments.createdAt, d.toUtc),
            inArray(payments.status, ["PENDING", "OVERDUE"]),
            sql`${payments.asaasId} IS NOT NULL`,
            isNull(payments.paidAt),
            isNull(payments.discountStatus),
            sql`${payments.amount} > CAST(${d.discountAmount} AS DECIMAL(10,2))`,
            notExists(
              db
                .select({ one: sql`1` })
                .from(other)
                .where(and(eq(other.patientId, payments.patientId), eq(other.discountStatus, "applied"))),
            ),
          ),
        )
        .as("ranked")
      const rows = await db
        .select({ id: ranked.id })
        .from(ranked)
        .where(eq(ranked.rn, 1))
        .orderBy(asc(ranked.createdAt), asc(ranked.id))
        .limit(d.limit)
      return rows.map((r) => r.id)
    },

    async hasAppliedDiscount(patientId) {
      const [row] = await db
        .select({ id: payments.id })
        .from(payments)
        .where(and(eq(payments.patientId, patientId), eq(payments.discountStatus, "applied")))
        .limit(1)
      return row !== undefined
    },

    async applyDiscount(id, d) {
      // Cobrança e mensagens na mesma transação: ou o desconto e o aviso entram juntos, ou nenhum
      // (e a rodada seguinte, que começa pelo GET no Asaas, refaz tudo sem duplicar).
      return withTxRetry(() =>
        db.transaction(async (tx) => {
          await tx
            .update(payments)
            .set({
              amount: d.amount,
              originalAmount: d.originalAmount,
              dueDate: d.dueDate,
              status: d.status,
              discountStatus: "applied",
              discountAppliedAt: d.at,
              lockedUntil: null,
              updatedAt: d.at,
            })
            .where(eq(payments.id, id))

          // Cobrança de vários quizzes: a mensagem vai só no envio mais recente.
          const [target] = await tx
            .select({
              quizResponseId: quizResponses.id,
              patientId: patients.id,
              email: patients.email,
              phone: patients.phone,
            })
            .from(quizResponses)
            .innerJoin(patients, eq(patients.id, quizResponses.patientId))
            .where(eq(quizResponses.paymentId, id))
            .orderBy(desc(quizResponses.createdAt), desc(quizResponses.id))
            .limit(1)
          if (!target) return { notificationsEnqueued: 0 }

          const rows = addressed(d.channels, target).map(({ channel, recipient }) => ({
            id: randomUUID(),
            patientId: target.patientId,
            quizResponseId: target.quizResponseId,
            paymentId: id,
            channel,
            kind: "payment_discount",
            recipient,
            status: "pending" as const,
            partsSent: 0,
            attempts: 0,
            nextAttemptAt: d.at,
            createdAt: d.at,
            updatedAt: d.at,
          }))
          if (rows.length === 0) return { notificationsEnqueued: 0 }
          // UNIQUE (quiz_response_id, channel, kind): mensagens já enfileiradas são ignoradas.
          return { notificationsEnqueued: affected(await tx.insert(notifications).ignore().values(rows)) }
        }),
      )
    },

    async markDiscountSkipped(id, at) {
      await db
        .update(payments)
        .set({ discountStatus: "skipped", discountAppliedAt: at, lockedUntil: null, updatedAt: at })
        .where(eq(payments.id, id))
    },
  }

  const reopenNotificationSet = (now: Date) => ({
    status: "pending" as const,
    attempts: 0,
    nextAttemptAt: now,
    lastError: null,
    lockedUntil: null,
    updatedAt: now,
  })

  const notificationsRepo: NotificationRepo = {
    async enqueuePaymentLink(filter, channels) {
      const now = new Date()
      const targets = await db
        .select({
          quizResponseId: quizResponses.id,
          paymentId: quizResponses.paymentId,
          patientId: patients.id,
          email: patients.email,
          phone: patients.phone,
        })
        .from(quizResponses)
        .innerJoin(patients, eq(patients.id, quizResponses.patientId))
        .where(
          "paymentId" in filter
            ? eq(quizResponses.paymentId, filter.paymentId)
            : eq(quizResponses.id, filter.quizResponseId),
        )

      const rows = targets.flatMap((t) => {
        const paymentId = t.paymentId
        if (paymentId === null) return []
        return addressed(channels, t).map(({ channel, recipient }) => ({
          id: randomUUID(),
          patientId: t.patientId,
          quizResponseId: t.quizResponseId,
          paymentId,
          channel,
          kind: "payment_link",
          recipient,
          status: "pending" as const,
          partsSent: 0,
          attempts: 0,
          nextAttemptAt: now,
          createdAt: now,
          updatedAt: now,
        }))
      })
      if (rows.length === 0) return
      // UNIQUE (quiz_response_id, channel, kind): linhas já existentes são ignoradas.
      await db.insert(notifications).ignore().values(rows)
    },

    async enqueuePlanExpiring(d) {
      // Planos ativos com 0 a 5 dias restantes (índice (status, end_date)), com o paciente.
      const plans = await db
        .select({
          id: mealPlans.id,
          patientId: mealPlans.patientId,
          endDate: mealPlans.endDate,
          createdAt: mealPlans.createdAt,
          email: patients.email,
          phone: patients.phone,
        })
        .from(mealPlans)
        .innerJoin(patients, eq(patients.id, mealPlans.patientId))
        .where(
          and(
            eq(mealPlans.status, "active"),
            gte(mealPlans.endDate, d.today),
            lte(mealPlans.endDate, addDaysISO(d.today, WARN_DAYS)),
          ),
        )
        .orderBy(asc(mealPlans.endDate), asc(mealPlans.id))

      let created = 0
      for (const plan of plans) {
        const stage = expiryStage(daysLeft(plan.endDate, d.today))
        if (stage === null || stage === "expired") continue

        const state = renewalState(await renewalChargeOf(plan), d.today)
        // Renovação já paga: o plano novo está a caminho, nada de aviso.
        if (state.status === "paid") continue

        // A cobrança entra no aviso só em d2 e d0, e só quando já tem link.
        const paymentId =
          (stage === "d2" || stage === "d0") &&
          state.status === "awaiting_payment" &&
          state.paymentUrl !== null
            ? state.paymentId
            : null
        const kind: NotificationKind = `plan_expiring_${stage}`
        const rows = addressed(d.channels, plan).map(({ channel, recipient }) => ({
          id: randomUUID(),
          patientId: plan.patientId,
          quizResponseId: null,
          paymentId,
          mealPlanId: plan.id,
          channel,
          kind,
          recipient,
          status: "pending" as const,
          partsSent: 0,
          attempts: 0,
          nextAttemptAt: d.now,
          createdAt: d.now,
          updatedAt: d.now,
        }))
        if (rows.length === 0) continue
        // UNIQUE (meal_plan_id, channel, kind): o aviso já enfileirado é ignorado.
        created += affected(await db.insert(notifications).ignore().values(rows))
      }
      return created
    },

    async listPendingIdsForQuizResponse(quizResponseId) {
      const rows = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(eq(notifications.quizResponseId, quizResponseId), eq(notifications.status, "pending")),
        )
        .orderBy(asc(notifications.createdAt), asc(notifications.id))
      return rows.map((r) => r.id)
    },

    async get(id) {
      const [row] = await db
        .select({
          id: notifications.id,
          quizResponseId: notifications.quizResponseId,
          paymentId: notifications.paymentId,
          channel: notifications.channel,
          kind: notifications.kind,
          recipient: notifications.recipient,
          status: notifications.status,
          partsSent: notifications.partsSent,
          attempts: notifications.attempts,
          patientId: patients.id,
          patientName: patients.name,
          patientPasswordHash: patients.passwordHash,
          paymentUrl: payments.paymentUrl,
          paymentStatus: payments.status,
          paymentPaidAt: payments.paidAt,
          paymentDiscountStatus: payments.discountStatus,
          paymentAmount: payments.amount,
          paymentOriginalAmount: payments.originalAmount,
          paymentDueDate: payments.dueDate,
          payload: notifications.payload,
          mealPlanId: mealPlans.id,
          mealPlanEndDate: mealPlans.endDate,
          mealPlanStatus: mealPlans.status,
          mealPlanCreatedAt: mealPlans.createdAt,
        })
        .from(notifications)
        .innerJoin(patients, eq(patients.id, notifications.patientId))
        .leftJoin(payments, eq(payments.id, notifications.paymentId))
        .leftJoin(mealPlans, eq(mealPlans.id, notifications.mealPlanId))
        .where(eq(notifications.id, id))
        .limit(1)
      if (!row) return null
      const {
        mealPlanId,
        mealPlanEndDate,
        mealPlanStatus,
        mealPlanCreatedAt,
        paymentStatus,
        paymentPaidAt,
        paymentDiscountStatus,
        paymentAmount,
        paymentOriginalAmount,
        paymentDueDate,
        ...rest
      } = row
      const mealPlan =
        mealPlanId === null || mealPlanStatus === null || mealPlanCreatedAt === null
          ? null
          : {
              id: mealPlanId,
              endDate: mealPlanEndDate,
              status: mealPlanStatus,
              // Lida agora, não na hora de enfileirar: o envio confere se o aviso ainda vale.
              renewalCharge: await renewalChargeOf({ patientId: rest.patientId, createdAt: mealPlanCreatedAt }),
            }
      const view: NotificationView = {
        ...rest,
        // `kind` é VARCHAR no banco; só este repositório grava, sempre com um NotificationKind.
        kind: row.kind as NotificationKind,
        mealPlan,
        // Só o `payment_discount` precisa do estado da cobrança; sem cobrança (leftJoin vazio) fica nulo.
        paymentDiscount:
          row.kind === "payment_discount" && paymentStatus !== null && paymentAmount !== null
            ? {
                paymentStatus,
                paidAt: paymentPaidAt,
                discountStatus: paymentDiscountStatus,
                amount: paymentAmount,
                originalAmount: paymentOriginalAmount,
                dueDate: paymentDueDate,
              }
            : null,
      }
      return view
    },

    async tryLock(id, ttlMs) {
      const now = new Date()
      const result = await db
        .update(notifications)
        .set({ lockedUntil: new Date(now.getTime() + ttlMs), updatedAt: now })
        .where(and(eq(notifications.id, id), notificationUnlockedAt(now)))
      return affected(result) === 1
    },

    async unlock(id) {
      await db
        .update(notifications)
        .set({ lockedUntil: null, updatedAt: new Date() })
        .where(eq(notifications.id, id))
    },

    async markPartSent(id, partsSent) {
      await db
        .update(notifications)
        .set({ partsSent, updatedAt: new Date() })
        .where(eq(notifications.id, id))
    },

    async markSent(id) {
      const now = new Date()
      await db
        .update(notifications)
        .set({ status: "sent", sentAt: now, lockedUntil: null, payload: null, updatedAt: now })
        .where(eq(notifications.id, id))
    },

    async markFailure(id, d) {
      await db
        .update(notifications)
        .set({
          attempts: d.attempts,
          lastError: d.error,
          ...(d.failed
            ? { status: "failed" as const }
            : d.nextAttemptAt
              ? { nextAttemptAt: d.nextAttemptAt }
              : {}),
          lockedUntil: null,
          updatedAt: new Date(),
        })
        .where(eq(notifications.id, id))
    },

    async listDue(now, limit) {
      const rows = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.status, "pending"),
            lte(notifications.nextAttemptAt, now),
            notificationUnlockedAt(now),
          ),
        )
        .orderBy(asc(notifications.nextAttemptAt), asc(notifications.id))
        .limit(limit)
      return rows.map((r) => r.id)
    },

    async reopen(id) {
      const result = await db
        .update(notifications)
        .set(reopenNotificationSet(new Date()))
        .where(and(eq(notifications.id, id), eq(notifications.status, "failed")))
      return affected(result) === 1
    },

    async reopenAllFailed() {
      const result = await db
        .update(notifications)
        .set(reopenNotificationSet(new Date()))
        .where(eq(notifications.status, "failed"))
      return affected(result)
    },
  }

  // Ordem dos locks, sempre a mesma: linha nova do evento -> cobrança (FOR UPDATE) -> linha
  // nova da geração. A geração nunca é lida com lock aqui; quem travar a geração em uma
  // transação não deve travar a cobrança depois dela.
  async function applyEventOnce(e: PaymentEventInput, now: Date): Promise<PaymentEventResult> {
    return db.transaction(async (tx) => {
      // 1. Idempotência: 0 linhas afetadas = o evento já existe (ou está sendo gravado por uma
      // transação concorrente, que o INSERT espera terminar). A linha entra como `ignored`
      // sem cobrança; o desfecho final é gravado no fim desta mesma transação.
      const inserted = await tx.insert(asaasWebhookEvents).ignore().values({
        id: e.eventId,
        event: e.event,
        asaasPaymentId: e.asaasPaymentId,
        paymentId: null,
        outcome: "ignored",
        createdAt: now,
      })
      if (affected(inserted) === 0) return { outcome: "duplicate" }

      // `asaas_webhook_events` não tem updated_at: a linha só muda dentro desta transação.
      const recordOutcome = async (outcome: "processed" | "ignored", paymentId: string) => {
        await tx
          .update(asaasWebhookEvents)
          .set({ outcome, paymentId })
          .where(eq(asaasWebhookEvents.id, e.eventId))
      }

      // 2. Evento fora das regras.
      if (e.group === "other") return { outcome: "ignored", reason: "event_not_handled" }

      // 3. Cobrança pelo externalReference, travada: serializa eventos da mesma cobrança.
      if (e.externalReference === null) return { outcome: "ignored", reason: "unknown_payment" }
      const [p] = await tx
        .select({
          id: payments.id,
          patientId: payments.patientId,
          status: payments.status,
          asaasId: payments.asaasId,
          billingType: payments.billingType,
          invoiceNumber: payments.invoiceNumber,
          paidAt: payments.paidAt,
          paymentDate: payments.paymentDate,
        })
        .from(payments)
        .where(eq(payments.id, e.externalReference))
        .for("update")
      if (!p) return { outcome: "ignored", reason: "unknown_payment" }

      // 4. asaas_id divergente é ignorado; nulo é preenchido, se nenhuma outra cobrança o usa
      // (gravá-lo quebraria a chave única com 1062, e o Asaas reenviaria o evento sem fim).
      if (p.asaasId !== null && p.asaasId !== e.asaasPaymentId) {
        return { outcome: "ignored", reason: "asaas_id_mismatch" }
      }
      const fillAsaasId = p.asaasId === null ? e.asaasPaymentId : null
      if (fillAsaasId !== null) {
        const [other] = await tx
          .select({ id: payments.id })
          .from(payments)
          .where(eq(payments.asaasId, fillAsaasId))
          .limit(1)
        if (other) return { outcome: "ignored", reason: "asaas_id_mismatch" }
      }

      // 7. Antes de pagar: não mexe em cobrança já paga.
      if (e.group === "pre_payment" && p.paidAt !== null) {
        await recordOutcome("ignored", p.id)
        return { outcome: "ignored", reason: "already_paid" }
      }

      const common = {
        lastEvent: e.event,
        updatedAt: now,
        ...(fillAsaasId !== null ? { asaasId: fillAsaasId } : {}),
      }
      if (e.group === "paid") {
        // 5. Pago. Campo ausente no evento mantém o valor atual.
        await tx
          .update(payments)
          .set({
            ...common,
            status: e.status ?? (e.event === "PAYMENT_CONFIRMED" ? "CONFIRMED" : "RECEIVED"),
            paidAt: p.paidAt ?? now,
            paymentDate: e.paymentDate ?? p.paymentDate,
            billingType: e.billingType ?? p.billingType,
            invoiceNumber: e.invoiceNumber ?? p.invoiceNumber,
          })
          .where(eq(payments.id, p.id))
      } else {
        // 6. Reversão e 7. antes de pagar: só o status (sem status no evento, mantém o atual).
        await tx
          .update(payments)
          .set({ ...common, status: e.status ?? p.status })
          .where(eq(payments.id, p.id))
      }

      let pendingGeneration: { id: string; quizResponseId: string } | null = null
      let missingQuizResponse = false
      let pendingConversion: { id: string } | null = null
      let pendingGoogleAdsConversion: { id: string } | null = null
      if (e.group === "paid") {
        // Leitura sem lock: a geração só é criada com a cobrança travada, e o lock acima já
        // foi obtido, então esta leitura vê a de um evento anterior. Um lock aqui (gap lock
        // na chave única) poderia dar deadlock entre inserts de cobranças vizinhas.
        const [existing] = await tx
          .select({
            id: planGenerations.id,
            quizResponseId: planGenerations.quizResponseId,
            status: planGenerations.status,
          })
          .from(planGenerations)
          .where(eq(planGenerations.paymentId, p.id))
          .limit(1)

        if (existing) {
          if (existing.status === "pending") {
            pendingGeneration = { id: existing.id, quizResponseId: existing.quizResponseId }
          }
        } else {
          // Envio mais recente ligado à cobrança.
          const [latest] = await tx
            .select({ id: quizResponses.id })
            .from(quizResponses)
            .where(eq(quizResponses.paymentId, p.id))
            .orderBy(desc(quizResponses.createdAt), desc(quizResponses.id))
            .limit(1)

          if (latest) {
            const generationId = randomUUID()
            // UNIQUE (payment_id): garantia final de uma geração por cobrança.
            const created = await tx.insert(planGenerations).ignore().values({
              id: generationId,
              paymentId: p.id,
              patientId: p.patientId,
              quizResponseId: latest.id,
              status: "pending",
              attempts: 0,
              nextAttemptAt: now,
              createdAt: now,
              updatedAt: now,
            })
            // Com a cobrança travada não deveria acontecer; falhar (500) é melhor que seguir
            // sem geração, e o reenvio do Asaas encontra a linha existente.
            if (affected(created) !== 1) throw new Error("plan_generations: linha não gravada")
            pendingGeneration = { id: generationId, quizResponseId: latest.id }
          } else {
            missingQuizResponse = true
          }
        }

        // Purchase da Meta: só no primeiro evento pago (`p.paidAt` é o valor de antes do UPDATE) e só se
        // algum envio da cobrança tem atribuição; o mais recente com atribuição vale. UNIQUE (payment_id)
        // mantém uma linha por cobrança mesmo se esta leitura rodar duas vezes.
        if (p.paidAt === null) {
          const [attributed] = await tx
            .select({ id: quizResponses.id })
            .from(quizResponses)
            .innerJoin(metaAttributions, eq(metaAttributions.quizResponseId, quizResponses.id))
            .where(eq(quizResponses.paymentId, p.id))
            .orderBy(desc(quizResponses.createdAt), desc(quizResponses.id))
            .limit(1)
          if (attributed) {
            const conversionId = randomUUID()
            const created = await tx.insert(metaConversions).ignore().values({
              id: conversionId,
              paymentId: p.id,
              quizResponseId: attributed.id,
              eventId: `purchase:${p.id}`,
              eventTime: now,
              status: "pending",
              attempts: 0,
              nextAttemptAt: now,
              createdAt: now,
              updatedAt: now,
            })
            if (affected(created) === 1) pendingConversion = { id: conversionId }
          }

          // Purchase do Google Ads: mesma regra, com a atribuição do Google (a linha só existe com um clique).
          const [googleAttributed] = await tx
            .select({ id: quizResponses.id })
            .from(quizResponses)
            .innerJoin(googleAdsAttributions, eq(googleAdsAttributions.quizResponseId, quizResponses.id))
            .where(eq(quizResponses.paymentId, p.id))
            .orderBy(desc(quizResponses.createdAt), desc(quizResponses.id))
            .limit(1)
          if (googleAttributed) {
            const conversionId = randomUUID()
            const created = await tx.insert(googleAdsConversions).ignore().values({
              id: conversionId,
              paymentId: p.id,
              quizResponseId: googleAttributed.id,
              transactionId: `purchase:${p.id}`,
              eventTime: now,
              status: "pending",
              attempts: 0,
              nextAttemptAt: now,
              createdAt: now,
              updatedAt: now,
            })
            if (affected(created) === 1) pendingGoogleAdsConversion = { id: conversionId }
          }
        }
      }

      const [patient] = await tx
        .select({ name: patients.name })
        .from(patients)
        .where(eq(patients.id, p.patientId))
        .limit(1)
      await recordOutcome("processed", p.id)
      return {
        outcome: "processed",
        paymentId: p.id,
        patientName: patient.name,
        pendingGeneration,
        missingQuizResponse,
        pendingConversion,
        pendingGoogleAdsConversion,
      }
    })
  }

  const webhooks: WebhookRepo = {
    async applyPaymentEvent(e, now) {
      // Em deadlock a transação já fez rollback (inclusive a linha do evento): repetir é seguro.
      return withTxRetry(() => applyEventOnce(e, now))
    },
  }

  // Ordem dos locks em `complete`: paciente (FOR UPDATE) -> geração (FOR UPDATE) -> linhas novas
  // (meal_plans, notifications), cujas FKs pedem lock S na cobrança e no envio da própria geração.
  // O plano nasce `awaiting_release`: os planos ativos do paciente só mudam em `release`, que usa
  // a mesma ordem (paciente -> plano).
  // - Começar pelo paciente serializa as conclusões do mesmo paciente: uma só credencial, mesmo
  //   com duas gerações concluídas ao mesmo tempo.
  // - `submissions.create` usa a mesma ordem (paciente X -> cobrança), sem ciclo.
  // - `applyPaymentEvent` usa a oposta (cobrança X -> paciente S, pela FK de
  //   plan_generations.patient_id), mas só pede o paciente ao criar a geração de uma cobrança
  //   que ainda não tem nenhuma, e essa nunca é a cobrança da geração concluída aqui (que já
  //   tem geração): as duas esperam uma pela outra, mas não fecham ciclo.
  // Deadlocks residuais (gap locks nos índices de meal_plans e notifications entre pacientes
  // vizinhos) são repetidos pelo withTxRetry, como nas outras transações.
  async function completeOnce(
    id: string,
    d: Parameters<PlanGenerationRepo["complete"]>[1],
  ): Promise<{ mealPlanId: string }> {
    return db.transaction(async (tx) => {
      const now = new Date()

      // 0. Paciente da geração (patient_id nunca muda: a leitura sem lock basta para achá-lo).
      const [target] = await tx
        .select({ patientId: planGenerations.patientId })
        .from(planGenerations)
        .where(eq(planGenerations.id, id))
        .limit(1)
      if (!target) throw new Error("plan_generations: geração não encontrada")

      // 1. Trava o paciente: serializa as conclusões do mesmo paciente.
      const [patient] = await tx
        .select({ id: patients.id, email: patients.email, phone: patients.phone })
        .from(patients)
        .where(eq(patients.id, target.patientId))
        .for("update")

      // 2. Trava e relê a geração: só uma conclusão passa de `pending` para `done`.
      const [g] = await tx
        .select({
          status: planGenerations.status,
          paymentId: planGenerations.paymentId,
          quizResponseId: planGenerations.quizResponseId,
        })
        .from(planGenerations)
        .where(eq(planGenerations.id, id))
        .for("update")
      if (!g || g.status !== "pending") {
        throw new Error("plan_generations: geração não está pending")
      }

      // 3. Plano novo, aguardando liberação. UNIQUE (payment_id): um plano por cobrança.
      const mealPlanId = randomUUID()
      await tx.insert(mealPlans).values({
        id: mealPlanId,
        patientId: patient.id,
        paymentId: g.paymentId,
        quizResponseId: g.quizResponseId,
        title: d.title,
        startDate: d.startDate,
        endDate: d.endDate,
        status: "awaiting_release",
        planData: d.planData,
        createdAt: now,
        updatedAt: now,
      })

      // 4. Credencial: a condição no próprio UPDATE garante que só a primeira é gravada.
      if (d.passwordHash !== null) {
        await tx
          .update(patients)
          .set({
            passwordHash: d.passwordHash,
            mustChangePassword: true,
            passwordSetAt: now,
            updatedAt: now,
          })
          .where(and(eq(patients.id, patient.id), isNull(patients.passwordHash)))
      }

      // 5. Notificações `plan_ready` do envio. UNIQUE (quiz_response_id, channel, kind):
      // linhas já existentes são ignoradas.
      const targets = addressed(d.channels, patient)
      if (targets.length > 0) {
        await tx
          .insert(notifications)
          .ignore()
          .values(
            targets.map(({ channel, recipient }) => ({
              id: randomUUID(),
              patientId: patient.id,
              quizResponseId: g.quizResponseId,
              paymentId: g.paymentId,
              channel,
              kind: "plan_ready" satisfies NotificationKind,
              recipient,
              status: "pending" as const,
              partsSent: 0,
              attempts: 0,
              nextAttemptAt: now,
              createdAt: now,
              updatedAt: now,
            })),
          )
      }

      // 6. Geração concluída; o lock é solto.
      await tx
        .update(planGenerations)
        .set({
          status: "done",
          mealPlanId,
          generation: d.generation,
          nextAttemptAt: null,
          lastError: null,
          lockedUntil: null,
          updatedAt: now,
        })
        .where(eq(planGenerations.id, id))

      return { mealPlanId }
    })
  }

  // Ordem dos locks em `release`, a mesma de `completeOnce`: paciente (FOR UPDATE) -> plano
  // (FOR UPDATE) -> outros planos ativos (e aguardando mais antigos) do paciente -> notificações (FKs: lock S em quiz_responses
  // e payments, que a liberação não altera).
  // - O lock do paciente serializa as liberações do mesmo paciente (um só plano `active`) e a
  //   liberação contra a conclusão de uma geração dele.
  // - Botão e job liberando o mesmo plano: o segundo espera o lock do plano, relê o status e sai com
  //   `not_awaiting`, sem enfileirar outra `plan_released`.
  async function releaseOnce(id: string, d: { now: Date; channels: Channel[] }): Promise<ReleaseOutcome> {
    return db.transaction(async (tx) => {
      // 1. Paciente do plano (patient_id nunca muda: a leitura sem lock basta para achá-lo).
      const [target] = await tx
        .select({ patientId: mealPlans.patientId })
        .from(mealPlans)
        .where(eq(mealPlans.id, id))
        .limit(1)
      if (!target) return { status: "not_found" }

      // 2. Trava o paciente.
      const [patient] = await tx
        .select({ id: patients.id, email: patients.email, phone: patients.phone })
        .from(patients)
        .where(eq(patients.id, target.patientId))
        .for("update")

      // 3. Trava e relê o plano: só uma liberação o tira de `awaiting_release`.
      const [plan] = await tx
        .select({
          status: mealPlans.status,
          startDate: mealPlans.startDate,
          endDate: mealPlans.endDate,
          paymentId: mealPlans.paymentId,
          quizResponseId: mealPlans.quizResponseId,
          createdAt: mealPlans.createdAt,
        })
        .from(mealPlans)
        .where(eq(mealPlans.id, id))
        .for("update")
      if (!plan) return { status: "not_found" }
      if (plan.status !== "awaiting_release") return { status: "not_awaiting" }

      // 4. Datas: começa hoje (São Paulo) e dura o mesmo que o plano original; sem fim continua sem fim.
      const startDate = todayInSaoPaulo(d.now)
      const endDate =
        plan.endDate === null ? null : addDaysISO(startDate, daysBetweenISO(plan.startDate, plan.endDate))

      // 5. Os outros planos ativos do paciente, inclusive os criados à mão no PlanA, terminam; e também
      // os aguardando criados antes deste (ordem de `listAwaitingRelease`: created_at, depois id), para
      // que o job liberando depois um plano mais antigo não derrube o mais novo já liberado. Os
      // aguardando mais novos ficam como estão. Os concluídos aqui não recebem `plan_released`.
      await tx
        .update(mealPlans)
        .set({ status: "completed", updatedAt: d.now })
        .where(
          and(
            eq(mealPlans.patientId, patient.id),
            ne(mealPlans.id, id),
            or(
              eq(mealPlans.status, "active"),
              and(
                eq(mealPlans.status, "awaiting_release"),
                or(
                  lt(mealPlans.createdAt, plan.createdAt),
                  and(eq(mealPlans.createdAt, plan.createdAt), lt(mealPlans.id, id)),
                ),
              ),
            ),
          ),
        )

      // 6. O plano fica ativo, com as datas novas.
      await tx
        .update(mealPlans)
        .set({ status: "active", startDate, endDate, updatedAt: d.now })
        .where(eq(mealPlans.id, id))

      // 7. Notificações `plan_released`. UNIQUE (quiz_response_id, channel, kind): linhas já
      // existentes são ignoradas. Sem envio do quiz (não deveria acontecer num plano `awaiting_release`
      // da IA), não há como enfileirar: a chave única não cobre linhas sem `quiz_response_id`.
      const targets = plan.quizResponseId === null ? [] : addressed(d.channels, patient)
      if (targets.length > 0) {
        await tx
          .insert(notifications)
          .ignore()
          .values(
            targets.map(({ channel, recipient }) => ({
              id: randomUUID(),
              patientId: patient.id,
              quizResponseId: plan.quizResponseId,
              paymentId: plan.paymentId,
              channel,
              kind: "plan_released" satisfies NotificationKind,
              recipient,
              status: "pending" as const,
              partsSent: 0,
              attempts: 0,
              nextAttemptAt: d.now,
              createdAt: d.now,
              updatedAt: d.now,
            })),
          )
      }

      return { status: "released", quizResponseId: plan.quizResponseId }
    })
  }

  const reopenGenerationSet = (now: Date) => ({
    status: "pending" as const,
    attempts: 0,
    nextAttemptAt: now,
    lastError: null,
    lockedUntil: null,
    updatedAt: now,
  })

  const planGenerationsRepo: PlanGenerationRepo = {
    async get(id) {
      const [row] = await db
        .select({
          id: planGenerations.id,
          paymentId: planGenerations.paymentId,
          quizResponseId: planGenerations.quizResponseId,
          status: planGenerations.status,
          attempts: planGenerations.attempts,
          answers: quizResponses.answers,
          patientId: patients.id,
          patientName: patients.name,
          passwordHash: patients.passwordHash,
        })
        .from(planGenerations)
        .innerJoin(quizResponses, eq(quizResponses.id, planGenerations.quizResponseId))
        .innerJoin(patients, eq(patients.id, planGenerations.patientId))
        .where(eq(planGenerations.id, id))
        .limit(1)
      if (!row) return null
      const view: PlanGenerationView = {
        id: row.id,
        paymentId: row.paymentId,
        quizResponseId: row.quizResponseId,
        status: row.status,
        attempts: row.attempts,
        answers: row.answers as Record<string, unknown>,
        patient: { id: row.patientId, name: row.patientName, hasPassword: row.passwordHash !== null },
      }
      return view
    },

    async tryLock(id, ttlMs) {
      const now = new Date()
      const result = await db
        .update(planGenerations)
        .set({ lockedUntil: new Date(now.getTime() + ttlMs), updatedAt: now })
        .where(and(eq(planGenerations.id, id), generationUnlockedAt(now)))
      return affected(result) === 1
    },

    async unlock(id) {
      await db
        .update(planGenerations)
        .set({ lockedUntil: null, updatedAt: new Date() })
        .where(eq(planGenerations.id, id))
    },

    async complete(id, d) {
      return withTxRetry(() => completeOnce(id, d))
    },

    async markFailure(id, d) {
      await db
        .update(planGenerations)
        .set({
          attempts: d.attempts,
          lastError: d.error,
          ...(d.failed
            ? { status: "failed" as const, nextAttemptAt: null }
            : { nextAttemptAt: d.nextAttemptAt }),
          lockedUntil: null,
          updatedAt: new Date(),
        })
        .where(and(eq(planGenerations.id, id), eq(planGenerations.status, "pending")))
    },

    async listDue(now, limit) {
      const rows = await db
        .select({ id: planGenerations.id })
        .from(planGenerations)
        .where(
          and(
            eq(planGenerations.status, "pending"),
            lte(planGenerations.nextAttemptAt, now),
            generationUnlockedAt(now),
          ),
        )
        .orderBy(asc(planGenerations.nextAttemptAt), asc(planGenerations.id))
        .limit(limit)
      return rows.map((r) => r.id)
    },

    async reopen(id) {
      const result = await db
        .update(planGenerations)
        .set(reopenGenerationSet(new Date()))
        .where(and(eq(planGenerations.id, id), eq(planGenerations.status, "failed")))
      return affected(result) === 1
    },

    async reopenAllFailed() {
      const result = await db
        .update(planGenerations)
        .set(reopenGenerationSet(new Date()))
        .where(eq(planGenerations.status, "failed"))
      return affected(result)
    },
  }

  const mealPlansRepo: MealPlanRepo = {
    async listByPatient(patientId) {
      const rows = await db
        .select({
          id: mealPlans.id,
          patientId: mealPlans.patientId,
          paymentId: mealPlans.paymentId,
          title: mealPlans.title,
          startDate: mealPlans.startDate,
          endDate: mealPlans.endDate,
          status: mealPlans.status,
          planData: mealPlans.planData,
        })
        .from(mealPlans)
        .where(eq(mealPlans.patientId, patientId))
        .orderBy(asc(mealPlans.createdAt), asc(mealPlans.id))
      return rows.map((r): MealPlanView => ({ ...r, planData: r.planData as PlanData }))
    },

    async listAwaitingRelease(limit) {
      // O inner join deixa de fora, por construção, o plano sem envio do quiz ou sem cobrança (o criado à mão no PlanA).
      const rows = await db
        .select({
          id: mealPlans.id,
          quizSubmittedAt: quizResponses.createdAt,
          paidAt: payments.paidAt,
        })
        .from(mealPlans)
        .innerJoin(quizResponses, eq(quizResponses.id, mealPlans.quizResponseId))
        .innerJoin(payments, eq(payments.id, mealPlans.paymentId))
        .where(eq(mealPlans.status, "awaiting_release"))
        .orderBy(asc(mealPlans.createdAt), asc(mealPlans.id))
        .limit(limit)
      return rows.map((r): AwaitingReleasePlan => ({ ...r }))
    },

    async release(id, d) {
      // Em deadlock a transação já fez rollback: repetir é seguro.
      return withTxRetry(() => releaseOnce(id, d))
    },
  }

  const analyticsRepo: AnalyticsRepo = {
    async recordBatch(patch, events, now) {
      await withTxRetry(() =>
        db.transaction(async (tx) => {
          const start = patch.start
          // No MySQL, cada atribuição do ON DUPLICATE KEY UPDATE já enxerga as anteriores, e o Drizzle as
          // emite na ordem das colunas do schema. Por isso `max_step_slug` (declarada antes de `max_step`)
          // compara com o `max_step` ainda antigo. Não reordene as duas colunas no schema.
          await tx
            .insert(funnelSessions)
            .values({
              sessionId: patch.sessionId,
              startedAt: now,
              lastEventAt: now,
              lastStep: patch.lastStep?.step ?? null,
              lastStepSlug: patch.lastStep?.slug ?? null,
              maxStep: patch.maxStep?.step ?? null,
              maxStepSlug: patch.maxStep?.slug ?? null,
              checkoutClicked: patch.checkoutClicked,
              utmSource: start?.utm.source ?? null,
              utmMedium: start?.utm.medium ?? null,
              utmCampaign: start?.utm.campaign ?? null,
              utmContent: start?.utm.content ?? null,
              utmTerm: start?.utm.term ?? null,
              referrerHost: start?.referrerHost ?? null,
              deviceType: patch.device.deviceType,
              os: patch.device.os,
              browser: patch.device.browser,
              viewportW: start?.viewportW ?? null,
              viewportH: start?.viewportH ?? null,
              answers: patch.answers,
            })
            .onDuplicateKeyUpdate({
              set: {
                lastEventAt: sql`GREATEST(${current("last_event_at")}, ${incoming("last_event_at")})`,
                lastStep: sql`COALESCE(${incoming("last_step")}, ${current("last_step")})`,
                lastStepSlug: sql`COALESCE(${incoming("last_step_slug")}, ${current("last_step_slug")})`,
                maxStepSlug: sql`IF(${incoming("max_step")} > COALESCE(${current("max_step")}, -1), ${incoming("max_step_slug")}, ${current("max_step_slug")})`,
                maxStep: sql`IF(${incoming("max_step")} > COALESCE(${current("max_step")}, -1), ${incoming("max_step")}, ${current("max_step")})`,
                checkoutClicked: sql`(${current("checkout_clicked")} OR ${incoming("checkout_clicked")})`,
                utmSource: sql`COALESCE(${current("utm_source")}, ${incoming("utm_source")})`,
                utmMedium: sql`COALESCE(${current("utm_medium")}, ${incoming("utm_medium")})`,
                utmCampaign: sql`COALESCE(${current("utm_campaign")}, ${incoming("utm_campaign")})`,
                utmContent: sql`COALESCE(${current("utm_content")}, ${incoming("utm_content")})`,
                utmTerm: sql`COALESCE(${current("utm_term")}, ${incoming("utm_term")})`,
                referrerHost: sql`COALESCE(${current("referrer_host")}, ${incoming("referrer_host")})`,
                viewportW: sql`COALESCE(${current("viewport_w")}, ${incoming("viewport_w")})`,
                viewportH: sql`COALESCE(${current("viewport_h")}, ${incoming("viewport_h")})`,
                answers: sql`JSON_MERGE_PATCH(${current("answers")}, ${incoming("answers")})`,
              },
            })

          if (events.length > 0) {
            await tx.insert(funnelEvents).values(
              events.map((e) => ({
                sessionId: e.sessionId,
                event: e.event,
                step: e.step,
                stepSlug: e.stepSlug,
                props: e.props,
                clientTs: e.clientTs,
                createdAt: e.createdAt,
              })),
            )
          }
        }),
      )
    },

    async purgeOlderThan(cutoff, limit) {
      const events = await db.execute(
        sql`DELETE FROM ${funnelEvents} WHERE ${funnelEvents.createdAt} < ${sql.param(cutoff, funnelEvents.createdAt)} ORDER BY ${funnelEvents.createdAt} LIMIT ${limit}`,
      )
      const sessions = await db.execute(
        sql`DELETE FROM ${funnelSessions} WHERE ${funnelSessions.lastEventAt} < ${sql.param(cutoff, funnelSessions.lastEventAt)} ORDER BY ${funnelSessions.lastEventAt} LIMIT ${limit}`,
      )
      return affected(events) + affected(sessions)
    },

    async getSession(sessionId) {
      const [r] = await db.select().from(funnelSessions).where(eq(funnelSessions.sessionId, sessionId))
      if (!r) return null
      const utm: FunnelSessionView["utm"] = {}
      if (r.utmSource !== null) utm.source = r.utmSource
      if (r.utmMedium !== null) utm.medium = r.utmMedium
      if (r.utmCampaign !== null) utm.campaign = r.utmCampaign
      if (r.utmContent !== null) utm.content = r.utmContent
      if (r.utmTerm !== null) utm.term = r.utmTerm
      return {
        sessionId: r.sessionId,
        startedAt: r.startedAt,
        lastEventAt: r.lastEventAt,
        lastStep: r.lastStep,
        lastStepSlug: r.lastStepSlug,
        maxStep: r.maxStep,
        maxStepSlug: r.maxStepSlug,
        checkoutClicked: r.checkoutClicked,
        utm,
        referrerHost: r.referrerHost,
        deviceType: r.deviceType,
        os: r.os,
        browser: r.browser,
        viewportW: r.viewportW,
        viewportH: r.viewportH,
        answers: r.answers,
      }
    },

    async listEvents(sessionId) {
      const rows = await db
        .select()
        .from(funnelEvents)
        .where(eq(funnelEvents.sessionId, sessionId))
        .orderBy(asc(funnelEvents.id))
      return rows.map(
        (r): FunnelEventRow => ({
          sessionId: r.sessionId,
          event: r.event,
          step: r.step,
          stepSlug: r.stepSlug,
          props: r.props,
          clientTs: r.clientTs,
          createdAt: r.createdAt,
        }),
      )
    },
  }

  const appLogsRepo: AppLogRepo = {
    async insertMany(rows) {
      if (rows.length === 0) return
      await db
        .insert(appLogs)
        .values(rows.map((r) => ({ ts: r.ts, level: r.level, event: r.event, area: r.area, fields: r.fields })))
    },

    async purgeOlderThan(cutoff, limit) {
      const result = await db.execute(
        sql`DELETE FROM ${appLogs} WHERE ${appLogs.ts} < ${sql.param(cutoff, appLogs.ts)} ORDER BY ${appLogs.ts} LIMIT ${limit}`,
      )
      return affected(result)
    },

    async listByEvent(event) {
      const rows = await db
        .select()
        .from(appLogs)
        .where(eq(appLogs.event, event))
        .orderBy(asc(appLogs.ts), asc(appLogs.id))
      return rows.map(
        (r): AppLogRow => ({
          ts: r.ts,
          level: r.level as AppLogRow["level"],
          event: r.event,
          area: r.area,
          fields: r.fields,
        }),
      )
    },
  }

  const metaAttributionsRepo: MetaAttributionRepo = {
    async save(quizResponseId, a, now) {
      await db.insert(metaAttributions).ignore().values({ quizResponseId, ...a, createdAt: now })
    },

    async purgeOlderThan(cutoff, limit) {
      const result = await db.execute(
        sql`DELETE FROM ${metaAttributions} WHERE ${metaAttributions.createdAt} < ${sql.param(cutoff, metaAttributions.createdAt)} ORDER BY ${metaAttributions.createdAt} LIMIT ${limit}`,
      )
      return affected(result)
    },
  }

  const metaConversionUnlockedAt = (now: Date) =>
    or(isNull(metaConversions.lockedUntil), lt(metaConversions.lockedUntil, now))
  const metaConversionDue = (now: Date) =>
    and(eq(metaConversions.status, "pending"), lte(metaConversions.nextAttemptAt, now), metaConversionUnlockedAt(now))
  const addAttempt = sql`${metaConversions.attempts} + 1`
  const reopenMetaConversionSet = (now: Date) => ({
    status: "pending" as const,
    attempts: 0,
    nextAttemptAt: now,
    lastError: null,
    lockedUntil: null,
    updatedAt: now,
  })

  const metaConversionsRepo: MetaConversionRepo = {
    async listDue(now, limit) {
      const rows = await db
        .select({ id: metaConversions.id })
        .from(metaConversions)
        .where(metaConversionDue(now))
        .orderBy(asc(metaConversions.nextAttemptAt), asc(metaConversions.id))
        .limit(limit)
      return rows.map((r) => r.id)
    },

    async claim(id, now) {
      const result = await db
        .update(metaConversions)
        .set({ lockedUntil: new Date(now.getTime() + META_CONVERSION_LOCK_MS), updatedAt: now })
        .where(and(eq(metaConversions.id, id), metaConversionDue(now)))
      return affected(result) === 1
    },

    async loadPayload(id) {
      const [row] = await db
        .select({
          id: metaConversions.id,
          paymentId: metaConversions.paymentId,
          eventId: metaConversions.eventId,
          eventTime: metaConversions.eventTime,
          attempts: metaConversions.attempts,
          amount: payments.amount,
          name: patients.name,
          email: patients.email,
          phone: patients.phone,
          externalId: metaAttributions.externalId,
          fbp: metaAttributions.fbp,
          fbc: metaAttributions.fbc,
          clientIp: metaAttributions.clientIp,
          userAgent: metaAttributions.userAgent,
          eventSourceUrl: metaAttributions.eventSourceUrl,
        })
        .from(metaConversions)
        .innerJoin(payments, eq(payments.id, metaConversions.paymentId))
        .innerJoin(patients, eq(patients.id, payments.patientId))
        .innerJoin(metaAttributions, eq(metaAttributions.quizResponseId, metaConversions.quizResponseId))
        .where(eq(metaConversions.id, id))
        .limit(1)
      if (!row) return null
      return {
        id: row.id,
        paymentId: row.paymentId,
        eventId: row.eventId,
        eventTime: row.eventTime,
        attempts: row.attempts,
        amount: row.amount,
        patient: { email: row.email, phone: row.phone, name: row.name },
        attribution: {
          externalId: row.externalId,
          fbp: row.fbp,
          fbc: row.fbc,
          clientIp: row.clientIp,
          userAgent: row.userAgent,
          eventSourceUrl: row.eventSourceUrl,
        },
      }
    },

    async markSent(id, now) {
      await db
        .update(metaConversions)
        .set({ status: "sent", sentAt: now, attempts: addAttempt, lockedUntil: null, updatedAt: now })
        .where(eq(metaConversions.id, id))
    },

    async markRetry(id, nextAttemptAt, lastError) {
      await db
        .update(metaConversions)
        .set({ nextAttemptAt, lastError, attempts: addAttempt, lockedUntil: null, updatedAt: new Date() })
        .where(eq(metaConversions.id, id))
    },

    async markFailed(id, lastError) {
      await db
        .update(metaConversions)
        .set({ status: "failed", lastError, attempts: addAttempt, lockedUntil: null, updatedAt: new Date() })
        .where(eq(metaConversions.id, id))
    },

    async reopen(id) {
      const result = await db
        .update(metaConversions)
        .set(reopenMetaConversionSet(new Date()))
        .where(and(eq(metaConversions.id, id), eq(metaConversions.status, "failed")))
      return affected(result) === 1
    },

    async reopenAllFailed() {
      const result = await db
        .update(metaConversions)
        .set(reopenMetaConversionSet(new Date()))
        .where(eq(metaConversions.status, "failed"))
      return affected(result)
    },
  }

  const googleAdsAttributionsRepo: GoogleAdsAttributionRepo = {
    async save(quizResponseId, ids, now) {
      await db.insert(googleAdsAttributions).ignore().values({ quizResponseId, ...ids, createdAt: now })
    },

    async purgeOlderThan(cutoff, limit) {
      const result = await db.execute(
        sql`DELETE FROM ${googleAdsAttributions} WHERE ${googleAdsAttributions.createdAt} < ${sql.param(cutoff, googleAdsAttributions.createdAt)} ORDER BY ${googleAdsAttributions.createdAt} LIMIT ${limit}`,
      )
      return affected(result)
    },
  }

  const googleAdsConversionDue = (now: Date) =>
    and(
      eq(googleAdsConversions.status, "pending"),
      lte(googleAdsConversions.nextAttemptAt, now),
      or(isNull(googleAdsConversions.lockedUntil), lt(googleAdsConversions.lockedUntil, now)),
    )
  const addGoogleAdsAttempt = sql`${googleAdsConversions.attempts} + 1`

  const googleAdsConversionsRepo: GoogleAdsConversionRepo = {
    async listDue(now, limit) {
      const rows = await db
        .select({ id: googleAdsConversions.id })
        .from(googleAdsConversions)
        .where(googleAdsConversionDue(now))
        .orderBy(asc(googleAdsConversions.nextAttemptAt), asc(googleAdsConversions.id))
        .limit(limit)
      return rows.map((r) => r.id)
    },

    async claim(id, now) {
      const result = await db
        .update(googleAdsConversions)
        .set({ lockedUntil: new Date(now.getTime() + GOOGLE_ADS_CONVERSION_LOCK_MS), updatedAt: now })
        .where(and(eq(googleAdsConversions.id, id), googleAdsConversionDue(now)))
      return affected(result) === 1
    },

    async loadPayload(id) {
      const [row] = await db
        .select({
          id: googleAdsConversions.id,
          paymentId: googleAdsConversions.paymentId,
          transactionId: googleAdsConversions.transactionId,
          eventTime: googleAdsConversions.eventTime,
          attempts: googleAdsConversions.attempts,
          amount: payments.amount,
          name: patients.name,
          email: patients.email,
          phone: patients.phone,
          gclid: googleAdsAttributions.gclid,
          gbraid: googleAdsAttributions.gbraid,
          wbraid: googleAdsAttributions.wbraid,
        })
        .from(googleAdsConversions)
        .innerJoin(payments, eq(payments.id, googleAdsConversions.paymentId))
        .innerJoin(patients, eq(patients.id, payments.patientId))
        .innerJoin(googleAdsAttributions, eq(googleAdsAttributions.quizResponseId, googleAdsConversions.quizResponseId))
        .where(eq(googleAdsConversions.id, id))
        .limit(1)
      if (!row) return null
      return {
        id: row.id,
        paymentId: row.paymentId,
        transactionId: row.transactionId,
        eventTime: row.eventTime,
        attempts: row.attempts,
        amount: row.amount,
        patient: { email: row.email, phone: row.phone, name: row.name },
        click: { gclid: row.gclid, gbraid: row.gbraid, wbraid: row.wbraid },
      }
    },

    async markSent(id, now, requestId) {
      await db
        .update(googleAdsConversions)
        .set({
          status: "sent",
          sentAt: now,
          requestId: requestId?.slice(0, 100) ?? null,
          attempts: addGoogleAdsAttempt,
          lockedUntil: null,
          updatedAt: now,
        })
        .where(eq(googleAdsConversions.id, id))
    },

    async markRetry(id, nextAttemptAt, lastError) {
      await db
        .update(googleAdsConversions)
        .set({ nextAttemptAt, lastError, attempts: addGoogleAdsAttempt, lockedUntil: null, updatedAt: new Date() })
        .where(eq(googleAdsConversions.id, id))
    },

    async markFailed(id, lastError) {
      await db
        .update(googleAdsConversions)
        .set({ status: "failed", lastError, attempts: addGoogleAdsAttempt, lockedUntil: null, updatedAt: new Date() })
        .where(eq(googleAdsConversions.id, id))
    },

    async reopen(id) {
      const result = await db
        .update(googleAdsConversions)
        .set(reopenMetaConversionSet(new Date()))
        .where(and(eq(googleAdsConversions.id, id), eq(googleAdsConversions.status, "failed")))
      return affected(result) === 1
    },

    async reopenAllFailed() {
      const result = await db
        .update(googleAdsConversions)
        .set(reopenMetaConversionSet(new Date()))
        .where(eq(googleAdsConversions.status, "failed"))
      return affected(result)
    },
  }

  return {
    submissions,
    payments: paymentsRepo,
    notifications: notificationsRepo,
    webhooks,
    planGenerations: planGenerationsRepo,
    mealPlans: mealPlansRepo,
    analytics: analyticsRepo,
    appLogs: appLogsRepo,
    metaAttributions: metaAttributionsRepo,
    metaConversions: metaConversionsRepo,
    googleAdsAttributions: googleAdsAttributionsRepo,
    googleAdsConversions: googleAdsConversionsRepo,
  }
}
