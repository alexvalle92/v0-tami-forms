import type { Channel, MealPlanRepo, ReleaseOutcome } from "@/lib/db/repos/types"
import type { Logger } from "@/lib/log"

/** `manual` é o botão do PlanA; `auto` é a rodada de jobs. Só vai para o log. */
export type ReleaseSource = "manual" | "auto"

export type ReleaseMealPlan = (mealPlanId: string, source: ReleaseSource) => Promise<ReleaseOutcome>

/**
 * Libera o plano alimentar aguardando liberação (a transação é do repositório: plano `active`, anteriores
 * concluídos, `plan_released` na fila). Idempotente: quem chegar depois recebe `not_awaiting`. O log leva só o
 * id do plano e a origem, nunca dados da paciente nem o conteúdo do plano.
 */
export function createReleaseMealPlan(d: {
  mealPlans: MealPlanRepo
  channels: Channel[]
  log: Logger
  now: () => Date
}): ReleaseMealPlan {
  return async function releaseMealPlan(mealPlanId, source) {
    const outcome = await d.mealPlans.release(mealPlanId, { now: d.now(), channels: d.channels })
    if (outcome.status === "released") {
      d.log.info("plan.release.done", { mealPlanId, source })
    } else {
      d.log.info("plan.release.skipped", { mealPlanId, source, reason: outcome.status })
    }
    return outcome
  }
}
