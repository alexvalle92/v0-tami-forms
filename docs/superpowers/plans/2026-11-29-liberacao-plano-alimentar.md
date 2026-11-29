# Liberação do plano alimentar — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** o plano gerado pela IA nasce `awaiting_release`, fica invisível para a cliente e só vira `active` pelo botão "Liberar plano alimentar" do PlanA ou, automaticamente, `PLAN_AUTO_RELEASE_MINUTES` depois do envio/pagamento contado em horário comercial; a cliente recebe a mensagem 1 (acesso + "em até 2 horas") na geração e a mensagem 2 (`plan_released`) na liberação.

**Architecture:** toda a regra de liberação fica no v0-tami-forms: transação `mealPlans.release` no repositório, serviço `releaseMealPlan`, etapa `releaseDuePlans` na rodada de jobs e endpoint `POST /api/meal-plans/release`. O PlanA (dieta-app) só esconde `awaiting_release` da cliente, bloqueia a troca de status pelo PUT e chama o endpoint pelo `forms-client`.

**Tech Stack:** Next.js 16 (App Router), TypeScript, Drizzle ORM + MySQL 8, zod, vitest; pnpm.

**Spec:** [docs/superpowers/specs/2026-11-29-liberacao-plano-alimentar-design.md](../specs/2026-11-29-liberacao-plano-alimentar-design.md)

**Repositórios e branches:** Tasks 1–6 em `C:\Users\Tâmili\repo\v0-tami-forms`; Tasks 7–10 em `C:\Users\Tâmili\repo\dieta-app`. Branch `feature/liberacao-plano` a partir de `develop` em cada um. Rodar testes com `pnpm test -- <arquivo>`; testes de repositório MySQL só rodam com `TEST_DATABASE_URL` (v0-tami-forms) / a variável de `tests/helpers/test-db.ts` (dieta-app) — sem ela são pulados, e o contrato roda contra o fake em memória.

## Global Constraints

- Status novo: exatamente `"awaiting_release"`. Sem migration (coluna `VARCHAR(32)`).
- Variáveis: `PLAN_AUTO_RELEASE_MINUTES` (padrão `90`, inteiro ≥ 0, `0` desliga), `PLAN_AUTO_RELEASE_START` (padrão `08:00`), `PLAN_AUTO_RELEASE_END` (padrão `19:00`); `HH:MM` de `00:00` a `23:59`, `END > START`; branco = ausente.
- Horário de São Paulo com offset fixo `-03:00` (mesma regra de `lib/time.ts`).
- Logs nunca levam nome, e-mail, telefone, link, senha nem conteúdo do plano.
- Textos ao cliente em português, primeira pessoa da "nutri", exatamente os do spec §6 e §7.3.
- O AGENTS.md avisa que esta versão do Next.js difere do conhecido: antes de criar rota nova, conferir `node_modules/next/dist/docs/` e copiar o padrão de uma rota existente do mesmo repositório (`app/api/jobs/retry/route.ts`, `app/api/admin/failures/retry/route.ts`).
- Commits terminam com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Botão e job liberando o mesmo plano ao mesmo tempo** → só um libera, só uma leva de `plan_released`; o outro recebe `not_awaiting`. Teste: Task 2, contrato "release duas vezes".
2. **Admin salva a edição de um plano aguardando** (o formulário antigo mandava `status`) → os campos são gravados sem `status`, ou 409 se `status` vier; nunca vira `active` sem a mensagem 2. Teste: Task 7 (repo) e Task 9 (rota PUT).
3. **Base exatamente em `END` ou com segundos (19:00:30)** → conta como dentro do horário (comparação por minuto). Teste: Task 1.
4. **Cliente nova abre o app antes da liberação** → não vê o plano em nenhuma rota (lista, detalhe, dashboard) e vê "Seu plano alimentar está sendo preparado". Teste: Task 7 e Task 8.
5. **Plano aguardando com `end_date` nulo ou duração diferente de 30 dias** (editado pela nutri antes de liberar) → liberação preserva a duração editada / mantém nulo. Teste: Task 2.

---

## v0-tami-forms

### Task 1: Configuração e cálculo da hora da liberação automática

**Files:**
- Modify: `lib/env.ts` (envSchema, superRefine, transform)
- Modify: `.env.example`
- Create: `lib/meal-plan/release-time.ts`
- Test: `tests/lib/env.test.ts`, `tests/lib/meal-plan/release-time.test.ts`

**Interfaces:**
- Produces: `Env.PLAN_AUTO_RELEASE_MINUTES: number`, `Env.PLAN_AUTO_RELEASE_START: string`, `Env.PLAN_AUTO_RELEASE_END: string`.
- Produces: `autoReleaseAt(d: { quizSubmittedAt: Date; paidAt: Date | null; minutes: number; start: string; end: string }): Date` e `formatReleaseHours(start: string, end: string): string` (devolve `"08:00 às 19:00"`).

- [ ] **Step 1: Testes do env** em `tests/lib/env.test.ts` (usar o helper de env válido que o arquivo já tem):
  - sem as três variáveis → `90`, `"08:00"`, `"19:00"`; com `""` → mesmos padrões;
  - `PLAN_AUTO_RELEASE_MINUTES="0"` → `0`; `"120"` → `120`;
  - `parseEnv` lança com mensagem contendo o nome da variável para: minutos `"-1"`, `"1.5"`, `"abc"`; início `"8:00"`, `"24:00"`, `"08:60"`; fim `"08:00"` com início `"08:00"`; fim `"07:00"` com início `"08:00"`.
- [ ] **Step 2: Testes de `autoReleaseAt`** (90 min, `08:00`–`19:00`, `paidAt = quizSubmittedAt` salvo indicação; instantes em `-03:00`), um `it` por linha:
  - `2026-11-30T07:45-03:00` → `2026-11-30T09:30-03:00`
  - `10:00` → `11:30`; `18:50` → `20:20`; `19:00` → `20:30`; `19:00:30` → `20:30:30`
  - `19:30` → `2026-12-01T09:30-03:00`; `23:59` → dia seguinte `09:30`
  - questionário `2026-11-30T10:00-03:00`, pagamento `2026-12-02T22:00-03:00` → `2026-12-03T09:30-03:00`
  - `paidAt: null` usa o questionário; `paidAt` anterior ao questionário usa o questionário
  - virada de mês: `2026-11-30T20:00-03:00` → `2026-12-01T09:30-03:00`
  - `formatReleaseHours("08:00","19:00")` → `"08:00 às 19:00"`
- [ ] **Step 3: Rodar** `pnpm test -- tests/lib/env.test.ts tests/lib/meal-plan/release-time.test.ts` → FAIL.
- [ ] **Step 4: Implementar.** No env: `PLAN_AUTO_RELEASE_MINUTES` como `z.preprocess(blankAsMissing, z.string().default("90"))` validado no `superRefine` (`/^\d+$/`) e convertido no `transform` (mesmo padrão de `PAYMENT_DISCOUNT_DUE_DAYS`, mas aqui o valor inválido sempre derruba o boot); `START`/`END` com `z.preprocess(blankAsMissing, z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default(...))` e `superRefine` para `END > START` (comparação de string serve com HH:MM). Em `release-time.ts`: base = maior dos dois instantes; local = `new Date(base.getTime() - 3h)`; minuto do dia = `getUTCHours()*60 + getUTCMinutes()`; se `< start` → início = `start` do dia local; se `> end` → `start` do dia local + 1 (usar `addDaysISO` e `new Date(\`${dia}T${start}:00-03:00\`)`); senão a base; retorno = início + `minutes * 60_000`. `.env.example`: as três linhas com comentário em português ("0 desliga; o botão do PlanA libera a qualquer hora").
- [ ] **Step 5: Rodar** os mesmos testes → PASS; `pnpm typecheck` → sem erros.
- [ ] **Step 6: Commit** `feat: configuração e cálculo da liberação automática do plano`

### Task 2: Repositório — plano nasce aguardando e transação de liberação

**Files:**
- Modify: `lib/db/repos/types.ts` (`NotificationKind`, `MealPlanRepo`, comentários de `PlanGenerationRepo.complete`)
- Modify: `lib/db/repos/mysql.ts` (`completeOnce` passos 3–4, `mealPlansRepo`)
- Modify: `lib/db/schema.ts` (só comentários de `meal_plans` e `notifications.kind`)
- Modify: `tests/fakes/memory-repos.ts` (`complete`, `mealPlansRepo`)
- Test: `tests/db/repos.contract.ts` (ajustar 28, 29, 31; novos casos de `release`/`listAwaitingRelease`)

**Interfaces:**
- Produces em `types.ts`:
  ```ts
  export type NotificationKind = ... | "plan_released"
  export type AwaitingReleasePlan = { id: string; quizSubmittedAt: Date; paidAt: Date | null }
  export type ReleaseOutcome =
    | { status: "released"; quizResponseId: string | null }
    | { status: "not_awaiting" }
    | { status: "not_found" }
  export interface MealPlanRepo {
    listByPatient(patientId: string): Promise<MealPlanView[]>
    /** `awaiting_release`, do mais antigo ao mais novo, com a hora do envio do quiz e o `paid_at` da cobrança. */
    listAwaitingRelease(limit: number): Promise<AwaitingReleasePlan[]>
    /** Transação do spec §5.2. */
    release(id: string, d: { now: Date; channels: Channel[] }): Promise<ReleaseOutcome>
  }
  ```

- [ ] **Step 1: Ajustar os testes de contrato existentes.** 28: plano com `status: "awaiting_release"` (o resto igual). 29: depois do segundo `complete`, `[plan1, "active"]` e `[plan2, "awaiting_release"]`. 31: o plano esperado é `[mealPlanId, "awaiting_release"]`.
- [ ] **Step 2: Novos casos de contrato** (numeração seguinte livre do arquivo):
  - `listAwaitingRelease` devolve o plano recém-concluído com `quizSubmittedAt` = `created_at` do envio (comparar só que é `Date` e ≤ agora) e `paidAt` não nulo; não devolve planos `active` nem os semeados à mão; respeita `limit`.
  - `release` de plano aguardando, com `now` = `2026-11-30T12:00:00Z` e `channels` `["email","whatsapp"]`: devolve `{ status: "released", quizResponseId: g.ref.quizResponseId }`; o plano fica `active`, `startDate: "2026-11-30"`, `endDate: "2026-12-30"` (duração 30 do `done()`); o plano `active` anterior do paciente fica `completed`; `listPendingIdsForQuizResponse` passa a conter 2 notificações `kind: "plan_released"` (além das `plan_ready`).
  - Segunda chamada de `release` no mesmo plano → `{ status: "not_awaiting" }` e nenhuma `plan_released` a mais (continua 2).
  - `release(UNKNOWN_ID)` → `{ status: "not_found" }`.
  - Duração preservada: `complete` com `startDate "2026-10-11"`, `endDate "2026-10-25"` → release em `2026-11-30` dá `endDate "2026-12-14"`.
  - `release` com `channels: ["email"]` cria só a `plan_released` de e-mail.
  - `end_date` nulo (o contrato não consegue criar esse estado pela interface pública): em `tests/db/repos.mysql.test.ts`, bloco "linhas gravadas", concluir uma geração, fazer `UPDATE meal_plans SET end_date = NULL` direto no banco, liberar e conferir `endDate` nulo e `startDate` = hoje; no fake, o mesmo caso em `tests/db/repos.memory.test.ts` mexendo em `state.mealPlans` (a linha é mutável por trás do `Readonly`, ou adicionar `seed.mealPlan({ ..., status: "awaiting_release" })` com `endDate: null` e conferir `{ status: "released", quizResponseId: null }` sem notificações).
- [ ] **Step 3: Rodar** `pnpm test -- tests/db` → FAIL.
- [ ] **Step 4: Implementar no MySQL.** `completeOnce`: `status: "awaiting_release"` e remover o passo 4 (o UPDATE que concluía os outros ativos), atualizando o comentário da ordem de locks. `release`: `withTxRetry` + transação na ordem do spec §5.2 (lê `patient_id` sem lock → `FOR UPDATE` no paciente → `FOR UPDATE` no plano → datas com `todayInSaoPaulo(now)`/`addDaysISO` e diferença em dias entre `start_date`/`end_date` originais → UPDATE dos outros `active` para `completed` → UPDATE do plano → `INSERT IGNORE` de `plan_released` por canal com `addressed(channels, patient)`, como o passo 6 de `completeOnce`, só se `quiz_response_id` não for nulo). `listAwaitingRelease`: `meal_plans` `innerJoin quiz_responses` e `payments` pelas FKs do plano, `where status = 'awaiting_release'`, `orderBy createdAt asc`, `limit`.
- [ ] **Step 5: Implementar no fake** em memória com a mesma semântica, sem `await` no meio (comentário existente explica por quê); `complete` deixa de concluir os outros ativos.
- [ ] **Step 6: Comentários no schema:** `meal_plans` passa a "Plano alimentar no formato que o PlanA lê. O da IA nasce `awaiting_release` e só a liberação o torna `active`."; `notifications` cita `plan_released`.
- [ ] **Step 7: Rodar** `pnpm test -- tests/db tests/lib/services/generate-plan.test.ts tests/lib/services/dispatch-notification.test.ts` → PASS (ajustar asserções de status `"active"` que quebrarem nesses dois arquivos para `"awaiting_release"`); `pnpm typecheck`.
- [ ] **Step 8: Commit** `feat: plano da IA nasce aguardando liberação e transação de liberação`

### Task 3: Textos das mensagens

**Files:**
- Modify: `lib/notify/templates.ts` (`renderFirstAccess`, `renderPlanReady`, novo `renderPlanReleased`, constantes de assunto)
- Test: `tests/lib/notify/templates.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const PLAN_READY_TITLE = "Recebemos seu pagamento: seu novo plano está a caminho"
  export const PLAN_RELEASED_TITLE = "Seu Plano Alimentar está liberado! 🎉"
  renderFirstAccess(d: { name: string; appUrl: string; tempPassword: string; releaseHours: string }): { subject; html; text }
  renderPlanReady(d: { name: string; appUrl: string; releaseHours: string }): { subject; html; text }
  renderPlanReleased(d: { name: string; appUrl: string; tempPassword: string | null }): { subject; html; text }
  ```
  (`releaseHours` é o texto de `formatReleaseHours`, ex. `"08:00 às 19:00"`.)

- [ ] **Step 1: Testes.** Para cada função, `text` contém literalmente os trechos do spec §6 com `releaseHours = "08:00 às 19:00"`: `renderFirstAccess` → `"Seu pagamento foi confirmado!"`, `"em até 2 horas (atendimento das 08:00 às 19:00)"`, `"Senha temporária: SENHA123"`, assunto `"Primeiro Acesso App PlanA"`; `renderPlanReady` → `"Recebemos seu pagamento!"`, `"novo Plano Alimentar Personalizado"`, `"em até 2 horas (atendimento das 08:00 às 19:00)"`, `"a senha que você já usa"`, assunto `PLAN_READY_TITLE`; `renderPlanReleased` com senha → contém `"já foi liberado no app"` e `"sua senha temporária é: SENHA123"`, sem senha → não contém `"temporária"`; assunto `PLAN_RELEASED_TITLE`. Nome com `<b>` sai escapado no html (padrão dos testes existentes). Ajustar os testes antigos de `renderFirstAccess`/`renderPlanReady` ao texto novo.
- [ ] **Step 2: Rodar** `pnpm test -- tests/lib/notify/templates.test.ts` → FAIL.
- [ ] **Step 3: Implementar** com o html exato do spec §6 (mesmos `<br>`/`<strong>` do estilo atual; `escapeHtml` em nome, link e senha; `text: htmlToText(html)`).
- [ ] **Step 4: Rodar** → PASS.
- [ ] **Step 5: Commit** `feat: textos da mensagem de acesso com prazo e da mensagem de plano liberado`

### Task 4: Envio da `plan_released` e do horário na `plan_ready`

**Files:**
- Modify: `lib/services/dispatch-notification.ts` (deps, `renderMessage`, JSDoc)
- Test: `tests/lib/services/dispatch-notification.test.ts`

**Interfaces:**
- Consumes: Task 2 (`"plan_released"`, `release`), Task 3 (templates), Task 1 (`formatReleaseHours`).
- Produces: `createDispatchNotification` ganha a dependência obrigatória `releaseHours: string`.

- [ ] **Step 1: Testes.** No `setup`, passar `releaseHours: "08:00 às 19:00"`. Novo `describe("plan_released")` usando `completePlan` + `s.repos.mealPlans.release(...)`: senha ainda temporária → e-mail contém `"já foi liberado no app"` e a senha; senha trocada (hash que `verifyPassword` recusa) → sem `"temporária"`; paciente sem hash → `retry_scheduled` (erro temporário, como no `plan_ready`); WhatsApp sai em partes por `toWhatsAppParts`. No `describe("plan_ready")` existente, conferir que o texto contém `"atendimento das 08:00 às 19:00"`.
- [ ] **Step 2: Rodar** → FAIL.
- [ ] **Step 3: Implementar.** Ramo `plan_released` antes do ramo final: mesma verificação de senha do `plan_ready` (`verifyPassword(tempPassword(patientId), hash)`), chamando `renderPlanReleased` com `tempPassword` ou `null`. O ramo final passa `releaseHours: d.releaseHours`.
- [ ] **Step 4: Rodar** → PASS.
- [ ] **Step 5: Commit** `feat: envio da mensagem de plano liberado`

### Task 5: Serviço de liberação e etapa da rodada de jobs

**Files:**
- Create: `lib/services/release-meal-plan.ts`
- Create: `lib/jobs/release-due-plans.ts`
- Modify: `lib/jobs/run-jobs.ts` (dep opcional, ordem, `RunSummary.released`)
- Test: `tests/lib/services/release-meal-plan.test.ts`, `tests/lib/jobs/release-due-plans.test.ts`, `tests/lib/jobs/run-jobs.test.ts`

**Interfaces:**
- Consumes: Task 1 (`autoReleaseAt`), Task 2 (`MealPlanRepo.release`, `listAwaitingRelease`, `ReleaseOutcome`).
- Produces:
  ```ts
  export type ReleaseMealPlan = (mealPlanId: string, source: "manual" | "auto") => Promise<ReleaseOutcome>
  export function createReleaseMealPlan(d: { mealPlans: MealPlanRepo; channels: Channel[]; log: Logger; now: () => Date }): ReleaseMealPlan
  /** Devolve quantos planos foram liberados na rodada. */
  export function createReleaseDuePlans(d: {
    mealPlans: Pick<MealPlanRepo, "listAwaitingRelease">
    release: ReleaseMealPlan
    config: { minutes: number; start: string; end: string }
    limit: number
    now: () => Date
    log: Logger
  }): () => Promise<number>
  ```
  `createRunJobs` ganha `releaseDue?: () => Promise<number>`; `RunSummary` ganha `released?: number`.

- [ ] **Step 1: Testes do serviço** (fake em memória): `released` devolve o `quizResponseId` e loga `plan.release.done` com `{ mealPlanId, source }`; `not_awaiting` e `not_found` logam `plan.release.skipped` com `reason`; nenhum log contém o nome nem o e-mail do paciente (padrão dos testes de log existentes).
- [ ] **Step 2: Testes da etapa** (90 min, `08:00`–`19:00`, `listAwaitingRelease` stubado): plano com base `2026-11-30T07:45-03:00` → **não** liberado com `now` `09:29-03:00` e liberado com `now` `09:30-03:00`; plano com base `2026-11-29T10:00-03:00` → liberado com `now` `2026-11-30T09:00-03:00`; `listAwaitingRelease` chamado com o `limit` configurado; exceção do `release` num item → `job.release.error`, os demais seguem e a função não lança; exceção do `listAwaitingRelease` → `job.release.list_failed` e devolve 0; devolve a contagem dos `released`.
- [ ] **Step 3: Testes do `runJobs`:** com `releaseDue`, a ordem é gerações → `releaseDue` → avisos → descontos → notificações (estender o teste de ordem existente, "a rodada processa cobranças, depois gerações..."); `summary.released` recebe o retorno; exceção do `releaseDue` conta em `errors` e a rodada segue; sem `releaseDue`, `summary` não tem `released`.
- [ ] **Step 4: Rodar** → FAIL.
- [ ] **Step 5: Implementar.** `releaseDuePlans` lista com `limit`, filtra `autoReleaseAt(...) <= now()`, chama `release(id, "auto")` em sequência. No `runJobs`, chamar logo depois do laço das gerações, no mesmo estilo try/catch do `discounts`.
- [ ] **Step 6: Rodar** → PASS.
- [ ] **Step 7: Commit** `feat: liberação automática do plano na rodada de jobs`

### Task 6: Endpoint de liberação e ligação no container

**Files:**
- Create: `lib/http/handlers/meal-plans-release.ts`
- Create: `app/api/meal-plans/release/route.ts`
- Modify: `lib/container.ts` (`releaseMealPlan`, `releaseDue`, `releaseHours`)
- Test: `tests/lib/http/meal-plans-release.test.ts`, `tests/lib/container.wiring.test.ts`

**Interfaces:**
- Consumes: Task 5 (`createReleaseMealPlan`, `createReleaseDuePlans`), Task 4 (`releaseHours`), `dispatchForQuizResponse` existente.
- Produces: `Container.releaseMealPlan: ReleaseMealPlan`; `createMealPlansReleaseHandler(d: { token: string; releaseMealPlan: ReleaseMealPlan; dispatchForQuizResponse: (id: string) => Promise<void>; defer: (fn: () => Promise<void>) => void; log: Logger }): (req: Request) => Promise<Response>`.

- [ ] **Step 1: Testes do handler** (padrão de `tests/lib/http/notifications-dispatch.test.ts`): sem/errado Bearer → 401 e serviço não chamado; corpo não-JSON, sem `mealPlanId`, com chave extra, ou > 1 KB → 400; `released` → `200 { ok: true, released: true }`, `releaseMealPlan` chamado com `(id, "manual")` e o `defer` recebe função que chama `dispatchForQuizResponse(quizResponseId)`; `released` com `quizResponseId: null` → 200 e nada deferido; `not_awaiting` → `200 { ok: true, released: false }`; `not_found` → `404 { ok: false }`; serviço lança → `500 { ok: false }` e o log não contém o corpo.
- [ ] **Step 2: Teste de wiring:** o container expõe `releaseMealPlan`; com `PLAN_AUTO_RELEASE_MINUTES="0"` a rodada não chama `listAwaitingRelease` (seguir como `container.wiring.test.ts` já verifica o desconto desligado).
- [ ] **Step 3: Rodar** → FAIL.
- [ ] **Step 4: Implementar.** Handler com `z.object({ mealPlanId: z.string().min(1).max(64) }).strict()`, `readJsonBody(req, 1024)`, `isBearerAuthorized`. Rota copiando `app/api/jobs/retry/route.ts` (`runtime = "nodejs"`, `dynamic = "force-dynamic"`, `defer: (fn) => after(fn)`, `token: c.env.JOBS_TOKEN`). Container: `releaseHours: formatReleaseHours(env.PLAN_AUTO_RELEASE_START, env.PLAN_AUTO_RELEASE_END)` no `createDispatchNotification`; `releaseDue` só quando `env.PLAN_AUTO_RELEASE_MINUTES > 0`, com `limit: 20`.
- [ ] **Step 5: Rodar** `pnpm test` (suíte inteira) → PASS; `pnpm typecheck`; `pnpm lint`.
- [ ] **Step 6: Commit** `feat: endpoint de liberação do plano para o PlanA`

---

## dieta-app (PlanA)

### Task 7: Repositório — esconder da cliente e bloquear troca de status

**Files:**
- Modify: `lib/db/schema.ts` (via `pnpm db:sync-schema`, depois da Task 2 commitada no v0-tami-forms)
- Modify: `lib/repos/types.ts`, `lib/repos/meal-plans.ts`
- Test: `tests/repos/meal-plans.test.ts`, `tests/db/schema-sync.test.ts` (só rodar)

**Interfaces:**
- Produces: `MealPlanRepo.hasAwaitingRelease(patientId: string): Promise<boolean>`; `update` passa a devolver também `"awaiting_release"`; constante exportada `AWAITING_RELEASE = "awaiting_release"` em `lib/repos/types.ts`.

- [ ] **Step 1: Testes** (usar `seedGeneratedPlan` de `tests/helpers/seed.ts`, aceitando/estendendo-o com `status: "awaiting_release"`): `listByPatient` e `getForPatient` não devolvem plano `awaiting_release`; `listAll` e `get` devolvem; `hasAwaitingRelease` true/false; `update` de plano aguardando com `{ status: "active" }` → `"awaiting_release"` e nada muda no banco (nem o plano ativo anterior); `update` de plano aguardando com `{ title, planData }` → grava e o status continua `awaiting_release`.
- [ ] **Step 2: Rodar** `pnpm test -- tests/repos/meal-plans.test.ts` → FAIL (ou pulado sem MySQL; nesse caso rodar com o banco de teste).
- [ ] **Step 3: Implementar** com `ne(mealPlans.status, AWAITING_RELEASE)` em `listByPatient`/`getForPatient`; no `update`, logo após ler `existing`, `if (existing.status === AWAITING_RELEASE && d.status !== undefined) return "awaiting_release"`.
- [ ] **Step 4: `pnpm db:sync-schema`** e `pnpm test -- tests/db/schema-sync.test.ts` → PASS.
- [ ] **Step 5: Commit** `feat: plano aguardando liberação fica fora da área da cliente`

### Task 8: Área da cliente — "plano em preparação"

**Files:**
- Modify: `lib/client/no-plan-message.ts`, `app/api/client/dashboard-stats/route.ts`, `app/cliente/dashboard/page.tsx`
- Test: `tests/lib/client/no-plan-message.test.ts`

**Interfaces:**
- Consumes: Task 7 (`hasAwaitingRelease`).
- Produces: `noActivePlanMessage(planCount: number, planInPreparation = false): NoPlanMessage`; `dashboard-stats` responde `planInPreparation: boolean`.

- [ ] **Step 1: Testes:** `noActivePlanMessage(0, true)` e `noActivePlanMessage(2, true)` → `{ title: "Seu plano alimentar está sendo preparado", description: "A nutri está montando sua dieta conforme as respostas do seu questionário. Você receberá um aviso por e-mail e WhatsApp assim que ele for liberado." }`; os casos antigos sem o 2º argumento continuam iguais.
- [ ] **Step 2: Rodar** → FAIL.
- [ ] **Step 3: Implementar;** a rota chama `c.repos.mealPlans.hasAwaitingRelease(userId)` no mesmo `Promise.all`; a página passa `stats.planInPreparation` para `noActivePlanMessage`.
- [ ] **Step 4: Rodar** → PASS; `pnpm typecheck`.
- [ ] **Step 5: Commit** `feat: Início da cliente avisa que o plano está sendo preparado`

### Task 9: API do admin — liberar e PUT bloqueado

**Files:**
- Modify: `lib/forms-client.ts`
- Create: `app/api/admin/meal-plans/[id]/release/route.ts`
- Modify: `app/api/admin/meal-plans/[id]/route.ts` (PUT)
- Test: `tests/lib/forms-client.test.ts`, `tests/api/admin-meal-plans-release.test.ts`, `tests/api/admin-meal-plans-update.test.ts`

**Interfaces:**
- Produces: `FormsClient.releaseMealPlan(mealPlanId: string): Promise<ReleaseResult>` com `export type ReleaseResult = { ok: true; released: boolean } | { ok: false; notFound: boolean }`; timeout `DEFAULT_RELEASE_TIMEOUT_MS = 10_000`.

- [ ] **Step 1: Testes do `forms-client`** (padrão do `retry`): POST em `${base}/api/meal-plans/release` com Bearer e corpo `{ mealPlanId }`; 200 `{released:true}` → `{ ok: true, released: true }`; 200 `{released:false}` → `{ ok: true, released: false }`; 404 → `{ ok: false, notFound: true }`; 500, corpo inválido, rede/timeout → `{ ok: false, notFound: false }` sem lançar; o log não contém token, URL nem id.
- [ ] **Step 2: Testes da rota de liberação** (padrão de `tests/api/admin-failures-retry.test.ts`): sem admin → resposta da guarda e cliente não chamado; `released: true` → `200 { released: true }`; `released: false` → `409 { error: "Este plano já foi liberado." }`; `notFound` → `404 { error: "Plano alimentar não encontrado" }`; falha → `502 { error: "Não foi possível liberar agora. Tente novamente." }`.
- [ ] **Step 3: Teste do PUT:** repositório devolvendo `"awaiting_release"` → `409 { error: "Use o botão Liberar plano alimentar para liberar este plano." }`.
- [ ] **Step 4: Rodar** → FAIL.
- [ ] **Step 5: Implementar** (rota com `export const runtime = 'nodejs'`, `dynamic = 'force-dynamic'`, `Params = { params: Promise<{ id: string }> }` como a rota irmã; log `admin.meal_plans.release` só com `mealPlanId` e resultado).
- [ ] **Step 6: Rodar** → PASS.
- [ ] **Step 7: Commit** `feat: API do admin para liberar o plano alimentar`

### Task 10: Telas do admin

**Files:**
- Create: `lib/admin/plan-status.ts`, `components/release-plan-button.tsx`
- Modify: `app/admin/planos/page.tsx`, `app/admin/planos/[id]/editar/page.tsx`, `app/admin/pacientes/[id]/page.tsx`
- Test: `tests/lib/admin/plan-status.test.ts`

**Interfaces:**
- Consumes: Task 9 (`POST /api/admin/meal-plans/[id]/release`).
- Produces:
  ```ts
  export type PlanStatus = "active" | "completed" | "cancelled" | "awaiting_release"
  export function planStatusLabel(status: string): string     // "Ativo" | "Concluído" | "Cancelado" | "Aguardando liberação" | status
  export function planStatusVariant(status: string): "default" | "secondary" | "destructive" | "outline"
  export function sortAwaitingFirst<T extends { status: string }>(plans: T[]): T[]  // estável
  ```
  `<ReleasePlanButton planId: string; beforeRelease?: () => Promise<boolean>; onReleased: () => void />`: AlertDialog com título "Liberar plano alimentar?" e descrição "A cliente receberá o plano e um aviso por e-mail e WhatsApp."; chama `beforeRelease` (se `false`, não libera); POST; `toast.success("Plano liberado para a cliente")` ou `toast.error(data.error)`; botão desabilitado durante o pedido.

- [ ] **Step 1: Testes do helper:** rótulos dos 4 status e de um desconhecido; `sortAwaitingFirst` põe os `awaiting_release` na frente preservando a ordem relativa dos dois grupos.
- [ ] **Step 2: Rodar** → FAIL; **Step 3: implementar** o helper; **rodar** → PASS.
- [ ] **Step 4: Telas.** Lista: usar o helper (trocar `getStatusLabel/getStatusVariant` locais), badge `awaiting_release` com classe âmbar, `sortAwaitingFirst` antes de paginar, `<ReleasePlanButton>` ao lado de "Editar" só nos aguardando, `onReleased` recarrega a lista. Edição: com `awaiting_release`, no lugar do Select mostra o badge e não envia `status` no PUT; botão com `beforeRelease` = salvar se houver alteração (retorna `false` se o PUT falhar); `onReleased` recarrega o plano. Ficha da paciente: `planStatusLabel`. Tipos de status locais passam a `PlanStatus`.
- [ ] **Step 5: Verificar** `pnpm typecheck`, `pnpm lint`, `pnpm test` → tudo PASS; subir `pnpm dev` com banco de teste, criar um plano `awaiting_release` e conferir à mão: badge, botão na lista e na edição, confirmação, toast, plano some do topo após liberar.
- [ ] **Step 6: Commit** `feat: botão Liberar plano alimentar na lista e na edição`

---

## Finalização

- [ ] Suíte completa nos dois repositórios (`pnpm test`, `pnpm typecheck`, `pnpm lint`).
- [ ] Ordem de deploy (spec §9): **PlanA primeiro**, depois v0-tami-forms com as três variáveis.
