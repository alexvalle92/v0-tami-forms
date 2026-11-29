import { after } from "next/server"
import { getContainer } from "@/lib/container"
import { createMealPlansReleaseHandler } from "@/lib/http/handlers/meal-plans-release"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function POST(req: Request): Promise<Response> {
  const c = getContainer()
  return createMealPlansReleaseHandler({
    token: c.env.JOBS_TOKEN,
    releaseMealPlan: c.releaseMealPlan,
    dispatchForQuizResponse: c.dispatchForQuizResponse,
    defer: (fn) => after(fn),
    log: c.log,
  })(req)
}
