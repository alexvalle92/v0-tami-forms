import { z } from "zod"
import { isBearerAuthorized } from "@/lib/http/auth"
import { readJsonBody } from "@/lib/http/read-json"
import type { Logger } from "@/lib/log"
import { safeErrorMessage } from "@/lib/services/last-error"
import type { ReleaseMealPlan } from "@/lib/services/release-meal-plan"

export const RELEASE_MAX_BODY_BYTES = 1024

const bodySchema = z.object({ mealPlanId: z.string().min(1).max(64) }).strict()

const notOk = (status: number) => Response.json({ ok: false }, { status })

/**
 * POST /api/meal-plans/release (§5.3 do spec): o botão "Liberar plano alimentar" do PlanA. Libera o plano
 * aguardando liberação e, depois da resposta, envia a `plan_released` que a liberação enfileirou; se o envio
 * falhar, o job envia. Plano que já não aguarda liberação responde `released: false` (idempotente) e o
 * inexistente, 404. Nada do corpo vai para o log.
 */
export function createMealPlansReleaseHandler(d: {
  token: string
  releaseMealPlan: ReleaseMealPlan
  dispatchForQuizResponse: (quizResponseId: string) => Promise<void>
  defer: (fn: () => Promise<void>) => void
  log: Logger
}): (req: Request) => Promise<Response> {
  return async function handleMealPlansRelease(req) {
    if (!isBearerAuthorized(req.headers.get("authorization"), d.token)) return notOk(401)

    const body = await readJsonBody(req, RELEASE_MAX_BODY_BYTES)
    if (!body.ok) return notOk(400)
    const parsed = bodySchema.safeParse(body.value)
    if (!parsed.success) return notOk(400)

    let outcome
    try {
      outcome = await d.releaseMealPlan(parsed.data.mealPlanId, "manual")
    } catch (err) {
      d.log.error("meal_plans.release.error", { message: safeErrorMessage(err) })
      return notOk(500)
    }

    if (outcome.status === "not_found") return notOk(404)
    if (outcome.status === "not_awaiting") return Response.json({ ok: true, released: false })

    const { quizResponseId } = outcome
    if (quizResponseId !== null) {
      d.defer(async () => {
        try {
          await d.dispatchForQuizResponse(quizResponseId)
        } catch (err) {
          d.log.error("meal_plans.release.dispatch_failed", { message: safeErrorMessage(err) })
        }
      })
    }
    return Response.json({ ok: true, released: true })
  }
}
