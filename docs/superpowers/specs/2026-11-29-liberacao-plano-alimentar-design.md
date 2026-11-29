# Liberação do plano alimentar (revisão da nutri antes da cliente ver)

**Data:** 2026-11-29
**Repositórios:** `v0-tami-forms` (este) e `dieta-app` (PlanA)
**Branch da implementação:** `feature/liberacao-plano` nos dois repositórios (o spec é commitado na `develop`)
**Status:** design aprovado em conversa; aguardando revisão do spec

## 1. Contexto e objetivo

Hoje, depois do pagamento, o `generatePlan` ([lib/services/generate-plan.ts](../../../lib/services/generate-plan.ts)) gera o plano com a IA e a transação `completeOnce` ([lib/db/repos/mysql.ts](../../../lib/db/repos/mysql.ts)) grava o plano já `active`, conclui o plano ativo anterior, cria a senha temporária e enfileira a `plan_ready` (dados de acesso e "seu plano está pronto"). A cliente vê o plano da IA na hora.

**Objetivo:** a nutri poder analisar e ajustar o plano gerado pela IA antes da cliente vê-lo. O plano nasce **aguardando liberação** e só fica visível para a cliente quando:

- a nutri clica em **"Liberar plano alimentar"** no PlanA (lista de planos ou página de edição), em qualquer horário; **ou**
- passam `PLAN_AUTO_RELEASE_MINUTES` minutos, contados dentro do horário comercial configurado (§4).

O que vier primeiro vale. Logo após o pagamento a cliente continua recebendo usuário e senha, mas a mensagem passa a dizer que o plano será liberado em até 2 horas porque a nutri está montando a dieta conforme as respostas do questionário. Na liberação, a cliente recebe uma segunda mensagem avisando que o plano está disponível.

### Restrições

- Vale para **todos** os planos gerados pela IA: 1º quiz e renovações.
- Planos criados à mão no admin do PlanA não passam por isso (continuam nascendo com o status escolhido).
- A mensagem 2 (`plan_released`) nunca pode ser pulada: o único caminho de `awaiting_release` para `active` é a liberação (§5).
- Liberar duas vezes (botão e job ao mesmo tempo) é inofensivo: só a primeira libera.
- Logs sem dados pessoais (sem nome, e-mail, telefone, link ou senha), como no resto do projeto.

## 2. Decisões tomadas

| Tema | Decisão |
|---|---|
| Status novo | `meal_plans.status = 'awaiting_release'`. A coluna já é `VARCHAR(32)`: **sem migration** |
| Quem libera | Só o v0-tami-forms (serviço `releaseMealPlan`). O botão do PlanA chama `POST /api/meal-plans/release` |
| Liberação automática | Etapa nova da rodada de jobs (a cada 2 min) |
| Base da contagem | O mais tarde entre o envio do questionário (`quiz_responses.created_at`) e o pagamento confirmado (`payments.paid_at`) |
| Horário comercial | `PLAN_AUTO_RELEASE_START`–`PLAN_AUTO_RELEASE_END` (São Paulo), todos os dias da semana; feriados não são tratados |
| Desligar o automático | `PLAN_AUTO_RELEASE_MINUTES=0`: só o botão libera |
| Plano anterior | Continua `active` até a liberação do novo; a liberação o conclui |
| Datas | Na liberação, `start_date` = hoje (São Paulo) e `end_date` = hoje + a duração original (`end_date - start_date`, 30 dias para planos da IA). `end_date` nulo continua nulo |
| Credencial | Criada na conclusão da geração, como hoje |
| Mensagem 1 | `plan_ready` com texto novo: acesso + "em até 2 horas (atendimento das HH:MM às HH:MM)" |
| Mensagem 2 | `kind` novo `plan_released`, nos canais habilitados, pela fila de `notifications` |
| Cliente | Planos `awaiting_release` não aparecem em nenhuma tela da cliente no PlanA |

### Fora de escopo

- Feriados e dias da semana diferentes.
- Gravar quem liberou (manual ou automático) ou quando (fica só no log).
- Mostrar no admin a hora prevista da liberação automática (o PlanA não conhece as variáveis do v0-tami-forms).
- Mudar o momento em que a credencial é criada.

## 3. Configuração (v0-tami-forms)

Em [lib/env.ts](../../../lib/env.ts) e `.env.example`:

| Variável | Padrão | Validação |
|---|---|---|
| `PLAN_AUTO_RELEASE_MINUTES` | `90` | inteiro ≥ 0; `0` desliga a liberação automática |
| `PLAN_AUTO_RELEASE_START` | `08:00` | `HH:MM`, de `00:00` a `23:59` |
| `PLAN_AUTO_RELEASE_END` | `19:00` | `HH:MM`, maior que `PLAN_AUTO_RELEASE_START` |

Valor em branco conta como ausente (usa o padrão), como nas variáveis `PAYMENT_DISCOUNT_*`. Formato inválido derruba a validação do ambiente no boot.

O padrão de 90 minutos fica abaixo dos 120 prometidos na mensagem para absorver o intervalo do job (2 min) e eventuais rodadas atrasadas.

## 4. Quando a liberação automática acontece

Função pura `autoReleaseAt` em `lib/meal-plan/release-time.ts`:

```ts
autoReleaseAt(d: {
  quizSubmittedAt: Date
  paidAt: Date | null
  minutes: number          // > 0 (com 0 a etapa nem roda)
  start: string            // "HH:MM"
  end: string              // "HH:MM"
}): Date
```

1. **Base** = `max(quizSubmittedAt, paidAt ?? quizSubmittedAt)`.
2. **Início da contagem**, com a hora da base em São Paulo (offset fixo -03:00, como em [lib/time.ts](../../../lib/time.ts)):
   - entre `start` e `end` (inclusive) → a própria base;
   - antes de `start` → `start` do mesmo dia;
   - depois de `end` → `start` do dia seguinte.
3. **Liberação** = início da contagem + `minutes`. Pode cair depois de `end` (a regra só olha o início da contagem).

Exemplos (`08:00`–`19:00`, 90 min, questionário e pagamento no mesmo instante):

| Base | Início da contagem | Liberação |
|---|---|---|
| 07:45 | 08:00 | 09:30 |
| 10:00 | 10:00 | 11:30 |
| 18:50 | 18:50 | 20:20 |
| 19:00 | 19:00 | 20:30 |
| 19:30 | 08:00 do dia seguinte | 09:30 do dia seguinte |
| 23:59 | 08:00 do dia seguinte | 09:30 do dia seguinte |
| questionário segunda 10:00, pagamento quarta 22:00 | 08:00 de quinta | 09:30 de quinta |

## 5. Fluxo

```
webhook Asaas (pago)
  generatePlan → completeOnce          (alterado)
    meal_plans: INSERT status 'awaiting_release'   ← antes 'active'
    plano ativo anterior: NÃO é mais concluído aqui
    credencial: igual a hoje
    notifications: plan_ready (mensagem 1, texto novo)

startScheduler (a cada 2 min)
  runJobs
    syncPayment ...
    generatePlan ...
    releaseDuePlans                    ← novo; não roda com PLAN_AUTO_RELEASE_MINUTES=0
      mealPlans.listAwaitingRelease(limite) → [{ id, quizSubmittedAt, paidAt }]
      filtra autoReleaseAt(...) <= now
      releaseMealPlan(id, "auto") para cada um
    enqueueExpiryReminders
    applyPaymentDiscounts
    dispatchNotification ...           (as plan_released criadas agora saem na mesma rodada)
    ...

PlanA admin → POST /api/admin/meal-plans/[id]/release
  forms.releaseMealPlan(id) → POST v0-tami-forms /api/meal-plans/release
    releaseMealPlan(id, "manual")
    responde; envia as plan_released depois da resposta (defer)
```

### 5.1 Serviço `releaseMealPlan` (`lib/services/release-meal-plan.ts`)

`(mealPlanId: string, source: "manual" | "auto") => Promise<ReleaseResult>`, com
`ReleaseResult = { status: "released"; quizResponseId: string | null } | { status: "not_awaiting" } | { status: "not_found" }`.

Chama `mealPlans.release(id, now)` e loga `plan.release.done` (`mealPlanId`, `source`) ou `plan.release.skipped` (`mealPlanId`, `source`, `reason`). Erro do repositório é propagado.

### 5.2 Transação `mealPlans.release(id, now)` (repositório MySQL)

Mesma ordem de locks de `completeOnce` (paciente → plano), com `withTxRetry`:

1. Lê o `patient_id` do plano sem lock; sem plano → `not_found`.
2. `SELECT ... FOR UPDATE` no paciente.
3. `SELECT ... FOR UPDATE` no plano; status diferente de `awaiting_release` → `not_awaiting`.
4. Datas: `start = todayInSaoPaulo(now)`; `end = end_date nulo ? null : addDaysISO(start, dias entre start_date e end_date originais)`.
5. Outros planos `active` do paciente → `completed`.
6. O plano → `active`, com as datas novas.
7. `INSERT IGNORE` de `plan_released` nos canais habilitados (com `quiz_response_id` e `payment_id` do plano; a UNIQUE `(quiz_response_id, channel, kind)` evita duplicar). Plano sem `quiz_response_id` (caso que não deve existir para `awaiting_release`) não enfileira mensagem.
8. Devolve `released` com o `quiz_response_id` do plano (as `plan_released` pendentes saem pelo `dispatchForQuizResponse`, que já existe).

### 5.3 Endpoint `POST /api/meal-plans/release`

- `Authorization: Bearer JOBS_TOKEN` (o mesmo de `/api/jobs/retry`); senão 401.
- Corpo `{ "mealPlanId": "<uuid>" }`, estrito, até 1 KB; senão 400.
- `released` → `200 { ok: true, released: true }` e, depois da resposta (`after`), chama `dispatchForQuizResponse(quizResponseId)`; se falhar, o job envia.
- `not_awaiting` → `200 { ok: true, released: false }`.
- `not_found` → `404 { ok: false }`.
- Exceção → `500 { ok: false }` (log sem corpo).

## 6. Mensagens

`lib/notify/templates.ts`. `HH:MM às HH:MM` vem de `PLAN_AUTO_RELEASE_START` e `PLAN_AUTO_RELEASE_END`, passados ao `dispatchNotification` como `releaseHours: { start, end }`. A escolha da variante continua sendo feita no envio, pela senha atual (`verifyPassword` da senha temporária derivada), como hoje.

**Mensagem 1: `plan_ready`, cliente nova** (senha ainda é a temporária). Assunto: "Primeiro Acesso App PlanA".

> Olá {nome}! 👋 Seu pagamento foi confirmado! 🎉
>
> A nutri já está montando a sua dieta conforme as respostas do seu questionário. Seu **Plano Alimentar Personalizado** será liberado no app **em até 2 horas (atendimento das 08:00 às 19:00)**, e você recebe um aviso aqui assim que ele estiver disponível. 💚
>
> Seu acesso ao app já está pronto. Utilize os dados abaixo para o seu **primeiro login**:
> Link: {PLANA_APP_URL}
> 🔐 **Usuário:** seu CPF (somente números)
> 🔑 **Senha temporária:** {senha}
>
> Por segurança, recomendamos que você **troque a senha** após o primeiro acesso.

**Mensagem 1: `plan_ready`, renovação** (já tem senha própria). Assunto: "Recebemos seu pagamento: seu novo plano está a caminho".

> Olá {nome}! 👋 Recebemos seu pagamento! 🎉
>
> A nutri já está montando o seu **novo Plano Alimentar Personalizado** conforme as respostas da sua atualização. Ele será liberado no app **em até 2 horas (atendimento das 08:00 às 19:00)**, e você recebe um aviso aqui assim que ele estiver disponível. 💚
>
> Acesse com seu CPF e a senha que você já usa: {PLANA_APP_URL}

**Mensagem 2: `plan_released`.** Assunto: "Seu Plano Alimentar está liberado! 🎉".

> Olá {nome}! 👋 Seu **Plano Alimentar Personalizado** está pronto e já foi liberado no app. 🎉
>
> Acesse: {PLANA_APP_URL}
> Entre com seu CPF e sua senha.

Se a senha ainda for a temporária, acrescenta: "🔑 Se ainda não trocou, sua senha temporária é: {senha}". Sem credencial é erro temporário (nova tentativa), como no `plan_ready`.

O WhatsApp usa `toWhatsAppParts` sobre o mesmo html, como o `plan_ready` de hoje. `NotificationKind` ganha `plan_released`, e o comentário de `notifications.kind` e o JSDoc de `createDispatchNotification` passam a citá-lo.

## 7. PlanA (dieta-app)

### 7.1 Schema

O `lib/db/schema.ts` do v0-tami-forms só muda em comentário (o `meal_plans` deixa de dizer "Só recebe plano concluído" e cita `awaiting_release`); o PlanA recebe a cópia com `pnpm db:sync-schema`.

### 7.2 Admin

- **`forms-client`**: método `releaseMealPlan(id): Promise<{ ok: true; released: boolean } | { ok: false; notFound?: true }>`, timeout de 10 s, nunca lança, nunca loga token nem corpo.
- **Rota `POST /api/admin/meal-plans/[id]/release`** (`requireAdmin`):
  - liberado → `200 { released: true }`;
  - já liberado → `409 { error: "Este plano já foi liberado." }`;
  - não encontrado → `404`;
  - v0-tami-forms indisponível → `502 { error: "Não foi possível liberar agora. Tente novamente." }`.
- **PUT `/api/admin/meal-plans/[id]`**: `awaiting_release` não entra em `STATUSES` (não pode ser escolhido). Se o plano está `awaiting_release` e o corpo traz `status`, o repositório devolve `awaiting_release` e a rota responde `409 { error: "Use o botão Liberar plano alimentar para liberar este plano." }`. Os demais campos (título, datas, `plan_data`) continuam editáveis sem `status`.
- **Lista `/admin/planos`**: badge âmbar "Aguardando liberação"; botão "Liberar plano alimentar" ao lado de "Editar" só nesses planos, com confirmação ("A cliente receberá o plano e um aviso por e-mail e WhatsApp."); depois de liberar, recarrega a lista e mostra toast. Planos `awaiting_release` vêm primeiro, depois a ordem atual (mais recentes primeiro).
- **Edição `/admin/planos/[id]/editar`**: com `awaiting_release`, o select de status vira o badge "Aguardando liberação" e o `status` não é enviado no PUT. O botão "Liberar plano alimentar" (com a mesma confirmação) salva o formulário primeiro, se houver alteração, e então libera; erro ao salvar não libera.
- **Ficha da paciente** (`/admin/pacientes/[id]`): badge com o rótulo "Aguardando liberação".
- Tipos `'active' | 'completed' | 'cancelled'` das telas do admin ganham `'awaiting_release'`.

### 7.3 Cliente

- `mealPlans.listByPatient` e `mealPlans.getForPatient` (usados só pelas rotas da cliente) excluem `awaiting_release`. O admin usa `listAll`, `get` e `patient-record`, que continuam mostrando tudo.
- Repositório ganha `hasAwaitingRelease(patientId): Promise<boolean>`; `GET /api/client/dashboard-stats` devolve `planInPreparation`.
- `noActivePlanMessage(planCount, planInPreparation)`: com `planInPreparation` e sem plano ativo →
  título "Seu plano alimentar está sendo preparado", descrição "A nutri está montando sua dieta conforme as respostas do seu questionário. Você receberá um aviso por e-mail e WhatsApp assim que ele for liberado."
- Renovação: a cliente continua com o plano atual e com o aviso `renewal_paid` que já existe ("Recebemos seu pagamento. Seu novo plano está sendo preparado.").

## 8. Erros

| Situação | Comportamento |
|---|---|
| Falha numa liberação automática | `job.release.error` no log, conta em `errors`, a próxima rodada tenta de novo |
| Falha ao listar os planos aguardando | `job.release.list_failed`, conta em `errors`, segue a rodada |
| Botão e job ao mesmo tempo | O lock do paciente e a releitura do status deixam só um liberar; o outro recebe `not_awaiting` |
| v0-tami-forms fora do ar no clique | PlanA mostra "Não foi possível liberar agora. Tente novamente."; nada muda no banco |
| Envio da `plan_released` falha | Tentativas, backoff e alerta ao admin que já existem |
| Despacho imediato depois do endpoint falha | O job de 2 min envia |

## 9. Deploy

1. **PlanA primeiro**: passa a esconder `awaiting_release` da cliente e ganha o botão (que só aparece em planos `awaiting_release`, inexistentes até o passo 2).
2. **v0-tami-forms depois**, com as três variáveis novas (ou os padrões).

Na ordem inversa, a lista de planos da cliente mostraria planos ainda não liberados.

Planos já `active` no momento do deploy não mudam.

## 10. Testes (vitest)

**v0-tami-forms**
- `autoReleaseAt`: todos os exemplos do §4, `paidAt` nulo, limites exatos de `start` e `end`, virada de mês.
- `env`: padrões, branco como ausente, `0` aceito, negativo/texto/`HH:MM` inválido/`end <= start` rejeitados.
- `releaseMealPlan`: `released` com `quizResponseId`, `not_awaiting`, `not_found`, logs sem dados pessoais.
- `runJobs`: a etapa roda entre gerações e notificações, filtra pela hora, não roda com minutos `0`, erro de um item não para os demais.
- Handler `/api/meal-plans/release`: 401, 400, 404, `released` true e false, despacho após a resposta.
- `generatePlan`/`complete`: o plano nasce `awaiting_release` e o anterior continua `active` (no teste de serviço, o que é passado ao repositório; a transação segue o padrão de `completeOnce`).
- Templates: mensagem 1 nas duas variantes com o horário, mensagem 2 com e sem a senha temporária.
- `dispatchNotification`: `plan_released` escolhe a variante pela senha atual.
- `container.wiring`: a etapa e o endpoint ligados.

**PlanA**
- `forms-client.releaseMealPlan`: ok, já liberado, 404, falha de rede/timeout sem lançar.
- Rota de liberação: 200, 409, 404, 502, sem admin → 401.
- `parsePlanFields`: `awaiting_release` rejeitado; repositório/rota PUT: 409 ao mudar status de plano aguardando, edição dos outros campos aceita.
- Filtro da cliente em `listByPatient`/`getForPatient` e `planInPreparation`.
- `noActivePlanMessage` com plano em preparação.
