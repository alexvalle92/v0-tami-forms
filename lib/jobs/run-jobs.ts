import type {
  GoogleAdsConversionRepo,
  MetaConversionRepo,
  NotificationRepo,
  PaymentRepo,
  PlanGenerationRepo,
} from "@/lib/db/repos/types"
import type { Logger } from "@/lib/log"
import type { DispatchNotification } from "@/lib/services/dispatch-notification"
import type { GeneratePlan } from "@/lib/services/generate-plan"
import { safeErrorMessage } from "@/lib/services/last-error"
import type { SendGoogleAdsConversion } from "@/lib/services/send-google-ads-conversion"
import type { SendMetaConversion } from "@/lib/services/send-meta-conversion"
import type { SyncPayment } from "@/lib/services/sync-payment"

/**
 * `payments`, `plans` e `notifications` contam os itens tentados (qualquer desfecho); `reminders`, os
 * avisos de vencimento enfileirados na rodada; `errors`, as exceções. `conversions` (Purchase da Meta
 * tentados) só existe quando a rodada recebe `meta` ligado; `googleAdsConversions` (Purchase do Google Ads
 * tentados), só com `googleAds` ligado; `discounts` (cobranças que entraram na etapa do desconto, qualquer
 * desfecho) só existe quando a rodada recebe `discounts`; `released` (planos liberados sozinhos na rodada)
 * só existe quando ela recebe `releaseDue`.
 */
export type RunSummary = {
  payments: number
  plans: number
  reminders: number
  notifications: number
  errors: number
  conversions?: number
  googleAdsConversions?: number
  discounts?: number
  released?: number
}

/** Fila do Purchase do Google Ads. Com `enabled` falso a rodada nem lista: as linhas esperam o religamento. */
export type RunJobsGoogleAds = {
  enabled: boolean
  conversions: Pick<GoogleAdsConversionRepo, "listDue">
  send: SendGoogleAdsConversion
  limit: number
}

/** Fila do Purchase da Meta. Com `enabled` falso a rodada nem lista: as linhas esperam o religamento. */
export type RunJobsMeta = {
  enabled: boolean
  conversions: Pick<MetaConversionRepo, "listDue">
  send: SendMetaConversion
  limit: number
}

/**
 * Uma rodada do job: primeiro as cobranças vencidas (para que um link criado agora já seja enviado
 * na mesma rodada), depois as gerações de plano vencidas, a liberação automática dos planos que já passaram
 * do prazo (se `releaseDue` estiver configurado; a `plan_released` criada agora sai na mesma rodada),
 * em seguida o enfileiramento dos avisos de
 * vencimento do plano (só dentro da janela de horário), o desconto nas cobranças de ontem (se `discounts`
 * estiver configurado; também só na janela) e por fim as notificações vencidas (as `plan_ready` de uma
 * geração concluída agora, os avisos enfileirados agora e as `payment_discount` criadas agora saem na mesma rodada), o
 * Purchase da Meta vencido (se `meta` estiver ligado) e, se houver, a limpeza por retenção (o total apagado entra no log como `purged`, fora do `RunSummary`).
 * Itens em sequência; a exceção de um item é logada (mensagem segura, sem dados pessoais), conta em
 * `errors` e não interrompe os demais.
 */
export function createRunJobs(d: {
  payments: PaymentRepo
  planGenerations: PlanGenerationRepo
  notifications: NotificationRepo
  syncPayment: SyncPayment
  generatePlan: GeneratePlan
  dispatchNotification: DispatchNotification
  enqueueExpiryReminders: () => Promise<number>
  /** Liberação automática dos planos vencidos (devolve os liberados); opcional, roda depois das gerações e uma falha só conta em `errors`. */
  releaseDue?: () => Promise<number>
  /** Desconto nas cobranças de ontem (devolve as tentadas); opcional, roda antes das notificações e uma falha só conta em `errors`. */
  discounts?: () => Promise<number>
  /** Limpeza por retenção (devolve o total apagado); opcional, roda por último e uma falha só conta em `errors`. */
  purge?: () => Promise<number>
  /** Fila do Purchase da Meta; opcional, roda depois das notificações e antes da limpeza. */
  meta?: RunJobsMeta
  /** Fila do Purchase do Google Ads; opcional, roda depois da Meta e antes da limpeza. */
  googleAds?: RunJobsGoogleAds
  log: Logger
  now: () => Date
  paymentDeadlineMs: number
  limits: { payments: number; plans: number; notifications: number }
}): () => Promise<RunSummary> {
  return async function runJobs() {
    const startedAt = d.now().getTime()
    const summary: RunSummary = { payments: 0, plans: 0, reminders: 0, notifications: 0, errors: 0 }

    const repos = { payments: d.payments, plans: d.planGenerations, notifications: d.notifications }

    async function list(kind: "payments" | "plans" | "notifications"): Promise<string[]> {
      try {
        return await repos[kind].listDue(d.now(), d.limits[kind])
      } catch (err) {
        summary.errors++
        d.log.error(`job.${kind}.list_failed`, { message: safeErrorMessage(err) })
        return []
      }
    }

    for (const paymentId of await list("payments")) {
      summary.payments++
      try {
        await d.syncPayment(paymentId, { deadline: d.now().getTime() + d.paymentDeadlineMs })
      } catch (err) {
        summary.errors++
        d.log.error("job.payment.error", { paymentId, message: safeErrorMessage(err) })
      }
    }

    for (const generationId of await list("plans")) {
      summary.plans++
      try {
        await d.generatePlan(generationId)
      } catch (err) {
        summary.errors++
        d.log.error("job.plan.error", { generationId, message: safeErrorMessage(err) })
      }
    }

    if (d.releaseDue) {
      summary.released = 0
      try {
        summary.released = await d.releaseDue()
      } catch (err) {
        summary.errors++
        d.log.error("job.release_due.error", { message: safeErrorMessage(err) })
      }
    }

    try {
      summary.reminders = await d.enqueueExpiryReminders()
    } catch (err) {
      summary.errors++
      d.log.error("job.reminders.error", { message: safeErrorMessage(err) })
    }

    if (d.discounts) {
      summary.discounts = 0
      try {
        summary.discounts = await d.discounts()
      } catch (err) {
        summary.errors++
        d.log.error("job.discounts.error", { message: safeErrorMessage(err) })
      }
    }

    for (const notificationId of await list("notifications")) {
      summary.notifications++
      try {
        await d.dispatchNotification(notificationId)
      } catch (err) {
        summary.errors++
        d.log.error("job.notification.error", { notificationId, message: safeErrorMessage(err) })
      }
    }

    if (d.meta?.enabled) {
      summary.conversions = 0
      let conversionIds: string[] = []
      try {
        conversionIds = await d.meta.conversions.listDue(d.now(), d.meta.limit)
      } catch (err) {
        summary.errors++
        d.log.error("job.conversions.list_failed", { message: safeErrorMessage(err) })
      }
      for (const conversionId of conversionIds) {
        summary.conversions++
        try {
          await d.meta.send(conversionId)
        } catch (err) {
          summary.errors++
          d.log.error("job.conversion.error", { conversionId, message: safeErrorMessage(err) })
        }
      }
    }

    if (d.googleAds?.enabled) {
      summary.googleAdsConversions = 0
      let conversionIds: string[] = []
      try {
        conversionIds = await d.googleAds.conversions.listDue(d.now(), d.googleAds.limit)
      } catch (err) {
        summary.errors++
        d.log.error("job.google_ads_conversions.list_failed", { message: safeErrorMessage(err) })
      }
      for (const conversionId of conversionIds) {
        summary.googleAdsConversions++
        try {
          await d.googleAds.send(conversionId)
        } catch (err) {
          summary.errors++
          d.log.error("job.google_ads_conversion.error", { conversionId, message: safeErrorMessage(err) })
        }
      }
    }

    let purged = 0
    if (d.purge) {
      try {
        purged = await d.purge()
      } catch (err) {
        summary.errors++
        d.log.error("job.purge.error", { message: safeErrorMessage(err) })
      }
    }

    d.log.info("job.round.done", {
      ...summary,
      ...(d.purge ? { purged } : {}),
      durationMs: d.now().getTime() - startedAt,
    })
    return summary
  }
}
