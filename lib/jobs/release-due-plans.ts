import type { MealPlanRepo } from "@/lib/db/repos/types"
import type { Logger } from "@/lib/log"
import { autoReleaseAt } from "@/lib/meal-plan/release-time"
import { safeErrorMessage } from "@/lib/services/last-error"
import type { ReleaseMealPlan } from "@/lib/services/release-meal-plan"

/**
 * Libera os planos aguardando liberação cujo prazo (`autoReleaseAt`: minutos contados em horário comercial a
 * partir do quiz ou do pagamento) já passou. Quem liberou antes (botão do PlanA) vira `not_awaiting` e não conta.
 * A exceção de um item é logada (mensagem segura) e não interrompe os demais; falha ao listar devolve 0.
 * Devolve quantos planos foram liberados na rodada.
 */
export function createReleaseDuePlans(d: {
  mealPlans: Pick<MealPlanRepo, "listAwaitingRelease">
  release: ReleaseMealPlan
  config: { minutes: number; start: string; end: string }
  limit: number
  now: () => Date
  log: Logger
}): () => Promise<number> {
  return async function releaseDuePlans() {
    let plans
    try {
      plans = await d.mealPlans.listAwaitingRelease(d.limit)
    } catch (err) {
      d.log.error("job.release.list_failed", { message: safeErrorMessage(err) })
      return 0
    }

    const now = d.now()
    let released = 0
    for (const plan of plans) {
      const dueAt = autoReleaseAt({
        quizSubmittedAt: plan.quizSubmittedAt,
        paidAt: plan.paidAt,
        minutes: d.config.minutes,
        start: d.config.start,
        end: d.config.end,
      })
      if (dueAt > now) continue
      try {
        const outcome = await d.release(plan.id, "auto")
        if (outcome.status === "released") released++
      } catch (err) {
        d.log.error("job.release.error", { mealPlanId: plan.id, message: safeErrorMessage(err) })
      }
    }

    if (released > 0) d.log.info("job.release.done", { released })
    return released
  }
}
