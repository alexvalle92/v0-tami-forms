import { describe, expect, it } from "vitest"
import {
  FIRST_ACCESS_TITLE,
  NUTRI_INSTAGRAM_URL,
  PASSWORD_RESET_TITLE,
  PAYMENT_VIDEO_CAPTION,
  PAYMENT_DISCOUNT_TITLE,
  PAYMENT_LINK_TITLE,
  PLAN_EXPIRING_TITLES,
  PLAN_READY_TITLE,
  PLAN_RELEASED_TITLE,
  RENEWAL_PAYMENT_LINK_TITLE,
  formatBRL,
  renderFirstAccess,
  renderPasswordReset,
  renderPaymentDiscount,
  renderPaymentLink,
  renderPaymentLinkWhatsApp,
  renderPlanExpiring,
  renderPlanReady,
  renderPlanReleased,
  renderRenewalPaymentLink,
  toWhatsAppParts,
} from "@/lib/notify/templates"

const ENTITIES = ["&#39;", "&amp;", "&quot;", "&lt;", "&gt;"]
const APP_URL = "https://plana.nutritamilivalle.com.br/"
const TEMP_PASSWORD = "SWSC8VWD8T"
const RELEASE_HOURS = "08:00 às 19:00"

describe("renderPaymentLink", () => {
  it("escapa o nome no html, mantém o link literal e o texto mostra o nome real", () => {
    const r = renderPaymentLink({ name: "Ana <b>", link: "https://asaas/i/1" })
    expect(r.html).toContain("Oi, Ana &lt;b&gt;!")
    expect(r.html).toContain("https://asaas/i/1")
    expect(r.subject).toBe(PAYMENT_LINK_TITLE)
    expect(r.text).not.toMatch(/<\/?(br|strong)>/)
    expect(r.text).toContain("Oi, Ana <b>!")
  })

  it("o assunto não promete plano pronto: ele só é montado depois do pagamento", () => {
    expect(PAYMENT_LINK_TITLE).toBe("✅ Recebi suas respostas! Falta só um passo para o seu plano")
    const r = renderPaymentLink({ name: "Ana", link: "https://asaas/i/1" })
    expect(r.html).not.toMatch(/já está pronto/)
  })

  it("html exato, sem o vídeo: garantia de 7 dias e Instagram", () => {
    const { html } = renderPaymentLink({ name: "Ana", link: "https://asaas/i/1" })
    expect(html).toBe(
      "Oi, Ana! 👋 <br>Aqui é a Nutri Tâmili Valle. Recebi suas respostas do questionário e já tenho tudo o que preciso para montar seu <strong>Plano Alimentar Personalizado</strong>. <br><br>" +
        "Para eu começar o seu plano, é só concluir o pagamento por aqui: <br>https://asaas/i/1 <br><br>" +
        "Assim que o pagamento for confirmado, a nutri já começará a fazer sua dieta. Em até 2 horas você recebe os dados de acesso ao aplicativo, com <strong>30 dias de acompanhamento</strong>. 💚 <br><br>" +
        "🛡️ <strong>Garantia de 7 dias:</strong> se não gostar, é só me avisar em até 7 dias depois do pagamento e eu devolvo seu dinheiro. <br><br>" +
        "Aqui conto um pouco sobre mim e meu trabalho como nutricionista: <br>https://www.instagram.com/p/DfRyVqQoKHV/ <br>" +
        "Aproveitando, te convido a me seguir e acompanhar no Instagram 😊 <br><br>" +
        "Um abraço, <br>Nutri Tâmili Valle",
    )
  })

  it("com o vídeo no WhatsApp, convida a assistir antes do Instagram; sem ele, não fala de vídeo", () => {
    const withVideo = renderPaymentLink({ name: "Ana", link: "https://asaas/i/1", videoOnWhatsApp: true })
    expect(withVideo.html).toContain(
      "🛡️ <strong>Garantia de 7 dias:</strong> se não gostar, é só me avisar em até 7 dias depois do pagamento e eu devolvo seu dinheiro. <br><br>" +
        "Também te mandei no WhatsApp um vídeo explicando como funcionam os 30 dias de acompanhamento. Vale assistir! <br><br>" +
        "Aqui conto um pouco sobre mim e meu trabalho como nutricionista: <br>" +
        NUTRI_INSTAGRAM_URL,
    )
    expect(renderPaymentLink({ name: "Ana", link: "https://asaas/i/1" }).html).not.toContain("vídeo")
  })

  it.each(["D'Ávila", "Maria & João", 'Ana "Nana" Souza'])("não deixa entidades HTML no texto para %s", (name) => {
    const r = renderPaymentLink({ name, link: "https://asaas/i/1" })
    expect(r.text).toContain(`Oi, ${name}!`)
    for (const e of ENTITIES) expect(r.text).not.toContain(e)
  })

  it("um nome com o texto literal &lt; volta como &lt; no texto", () => {
    const r = renderPaymentLink({ name: "A &lt; B", link: "https://asaas/i/1" })
    expect(r.html).toContain("Oi, A &amp;lt; B!")
    expect(r.text).toContain("Oi, A &lt; B!")
  })
})

describe("renderPaymentLinkWhatsApp", () => {
  const LINK = "https://asaas/i/1"
  const VIDEO = "https://forms.test/videos/como-funciona.mp4"

  it("a legenda do vídeo é só a frase dos 30 dias de acompanhamento", () => {
    expect(PAYMENT_VIDEO_CAPTION).toBe("Gravei este vídeo para te explicar como funcionam os 30 dias de acompanhamento")
  })

  it("com vídeo: apresentação, vídeo, Instagram e, por último, o link com a garantia", () => {
    const parts = renderPaymentLinkWhatsApp({ name: "Ana", link: LINK, videoUrl: VIDEO })
    expect(parts).toEqual([
      {
        kind: "text",
        text:
          "*Recebi suas respostas! Falta só um passo para o seu plano*\n" +
          "Oi, Ana! 👋 Aqui é a Nutri Tâmili Valle. Recebi suas respostas do questionário e já tenho tudo o que preciso para montar seu *Plano Alimentar Personalizado*.",
      },
      { kind: "video", url: VIDEO, caption: PAYMENT_VIDEO_CAPTION },
      {
        kind: "text",
        text:
          "Aqui conto um pouco sobre mim e meu trabalho como nutricionista\n\n" +
          "https://www.instagram.com/p/DfRyVqQoKHV/\n\n" +
          "Aproveitando te convido a me seguir e acompanhar no Instagram 😊",
      },
      {
        kind: "text",
        text:
          "Para eu começar o seu plano, é só concluir o pagamento por aqui:\nhttps://asaas/i/1\n\n" +
          "Assim que o pagamento for confirmado, a nutri já começará a fazer sua dieta. Em até 2 horas você recebe aqui mesmo os dados de acesso ao aplicativo. 💚\n\n" +
          "🛡️ *Garantia de 7 dias:* se não gostar, é só me avisar em até 7 dias depois do pagamento e eu devolvo seu dinheiro.",
      },
    ])
  })

  it("sem vídeo: os mesmos balões de texto, sem o do vídeo", () => {
    const parts = renderPaymentLinkWhatsApp({ name: "Ana", link: LINK })
    expect(parts.map((p) => p.kind)).toEqual(["text", "text", "text"])
    expect(parts).toEqual(
      renderPaymentLinkWhatsApp({ name: "Ana", link: LINK, videoUrl: VIDEO }).filter((p) => p.kind === "text"),
    )
  })

  it.each(["D'Ávila", "Maria & João", "A &lt; B"])("o nome sai literal, sem entidades HTML, para %s", (name) => {
    const [first] = renderPaymentLinkWhatsApp({ name, link: LINK })
    expect(first.kind === "text" && first.text).toContain(`Oi, ${name}!`)
  })
})

describe("renderFirstAccess", () => {
  const d = { name: "Ana Souza", appUrl: APP_URL, tempPassword: TEMP_PASSWORD, releaseHours: RELEASE_HOURS }

  it("primeiro acesso: html exato, em uma linha", () => {
    expect(renderFirstAccess(d).html).toBe(
      "Olá Ana Souza! 👋 Seu pagamento foi confirmado! 🎉 <br><br>" +
        "A nutri já está montando a sua dieta conforme as respostas do seu questionário. Seu <strong>Plano Alimentar Personalizado</strong> será liberado no app <strong>em até 2 horas (atendimento das 08:00 às 19:00)</strong>, e você recebe um aviso aqui assim que ele estiver disponível. 💚 <br><br>" +
        "Seu acesso ao app já está pronto. Utilize os dados abaixo para o seu <strong>primeiro login</strong>: <br>Link: https://plana.nutritamilivalle.com.br/ <br>" +
        "🔐 <strong>Usuário:</strong> seu CPF (somente números) <br>🔑 <strong>Senha temporária:</strong> SWSC8VWD8T <br><br>" +
        "Por segurança, recomendamos que você <strong>troque a senha</strong> após o primeiro acesso.",
    )
  })

  it("o texto traz a confirmação, o prazo com o horário de atendimento e a senha", () => {
    const r = renderFirstAccess({ ...d, tempPassword: "SENHA123" })
    expect(r.text).toContain("Seu pagamento foi confirmado!")
    expect(r.text).toContain("em até 2 horas (atendimento das 08:00 às 19:00)")
    expect(r.text).toContain("Senha temporária: SENHA123")
  })

  it("o assunto é o título do primeiro acesso", () => {
    expect(FIRST_ACCESS_TITLE).toBe("Primeiro Acesso App PlanA")
    expect(renderFirstAccess(d).subject).toBe(FIRST_ACCESS_TITLE)
  })

  it("o nome é escapado no HTML e volta legível no texto", () => {
    const r = renderFirstAccess({ ...d, name: "Ana <b> & Cia" })
    expect(r.html).toContain("Olá Ana &lt;b&gt; &amp; Cia!")
    expect(r.text).toContain("Olá Ana <b> & Cia!")
    expect(r.text).not.toContain("&amp;")
  })

  it("o texto puro não tem tags e mantém as quebras de linha", () => {
    const r = renderFirstAccess(d)
    expect(r.text).not.toMatch(/<[^>]*>/)
    expect(r.text).toContain("Senha temporária: SWSC8VWD8T")
    expect(r.text.split("\n").length).toBeGreaterThan(5)
    expect(r.text).toContain("Link: https://plana.nutritamilivalle.com.br/ \n")
  })

  it("WhatsApp: 4 partes, título em negrito na primeira, senha na terceira", () => {
    const parts = toWhatsAppParts(FIRST_ACCESS_TITLE, renderFirstAccess(d).html)

    expect(parts).toHaveLength(4)
    expect(parts[0].startsWith("*Primeiro Acesso App PlanA*\nOlá Ana Souza! 👋")).toBe(true)
    expect(parts[1]).toContain("*em até 2 horas (atendimento das 08:00 às 19:00)*")
    expect(parts[2]).toContain("*Senha temporária:* SWSC8VWD8T")
    expect(parts[2]).toContain("Link: https://plana.nutritamilivalle.com.br/")
    expect(parts[3]).toContain("*troque a senha*")
    for (const p of parts) expect(p).not.toContain("<")
  })
})

describe("renderPlanReady", () => {
  const d = { name: "Ana Souza", appUrl: APP_URL, releaseHours: RELEASE_HOURS }

  it("plano novo a caminho: html exato, em uma linha", () => {
    expect(renderPlanReady(d).html).toBe(
      "Olá Ana Souza! 👋 Recebemos seu pagamento! 🎉 <br><br>" +
        "A nutri já está montando o seu <strong>novo Plano Alimentar Personalizado</strong> conforme as respostas da sua atualização. Ele será liberado no app <strong>em até 2 horas (atendimento das 08:00 às 19:00)</strong>, e você recebe um aviso aqui assim que ele estiver disponível. 💚 <br><br>" +
        "Acesse com seu CPF e a senha que você já usa: <br>https://plana.nutritamilivalle.com.br/",
    )
  })

  it("o texto traz o pagamento, o prazo com o horário de atendimento e a senha que a pessoa já usa", () => {
    const r = renderPlanReady(d)
    expect(r.text).toContain("Recebemos seu pagamento!")
    expect(r.text).toContain("novo Plano Alimentar Personalizado")
    expect(r.text).toContain("em até 2 horas (atendimento das 08:00 às 19:00)")
    expect(r.text).toContain("a senha que você já usa")
  })

  it("o assunto é o título do plano a caminho", () => {
    expect(PLAN_READY_TITLE).toBe("Recebemos seu pagamento: seu novo plano está a caminho")
    expect(renderPlanReady(d).subject).toBe(PLAN_READY_TITLE)
  })

  it("o nome é escapado no HTML e volta legível no texto", () => {
    const r = renderPlanReady({ ...d, name: "Ana <b> & Cia" })
    expect(r.html).toContain("Olá Ana &lt;b&gt; &amp; Cia!")
    expect(r.text).toContain("Olá Ana <b> & Cia!")
    expect(r.text).not.toContain("&amp;")
  })

  it("o texto puro não tem tags, mantém as quebras de linha e não tem senha", () => {
    const r = renderPlanReady(d)
    expect(r.text).not.toMatch(/<[^>]*>/)
    expect(r.text).toContain("\n\nAcesse com seu CPF e a senha que você já usa: \nhttps://plana.nutritamilivalle.com.br/")
    expect(r.text).not.toMatch(/senha temporária/i)
  })

  it("WhatsApp: 3 partes, título em negrito na primeira", () => {
    const parts = toWhatsAppParts(PLAN_READY_TITLE, renderPlanReady(d).html)

    expect(parts).toHaveLength(3)
    expect(parts[0].startsWith("*Recebemos seu pagamento: seu novo plano está a caminho*\nOlá Ana Souza! 👋")).toBe(true)
    expect(parts[1]).toContain("*novo Plano Alimentar Personalizado*")
    expect(parts[2]).toBe("Acesse com seu CPF e a senha que você já usa: \nhttps://plana.nutritamilivalle.com.br/")
  })
})

describe("renderPlanReleased", () => {
  const d = { name: "Ana Souza", appUrl: APP_URL, tempPassword: null }

  it("sem senha: html exato, em uma linha", () => {
    expect(renderPlanReleased(d).html).toBe(
      "Olá Ana Souza! 👋 Seu <strong>Plano Alimentar Personalizado</strong> está pronto e já foi liberado no app. 🎉 <br><br>" +
        "Acesse: https://plana.nutritamilivalle.com.br/ <br>Entre com seu CPF e sua senha.",
    )
  })

  it("com a senha temporária: acrescenta a linha da senha", () => {
    const r = renderPlanReleased({ ...d, tempPassword: "SENHA123" })
    expect(r.html).toBe(
      "Olá Ana Souza! 👋 Seu <strong>Plano Alimentar Personalizado</strong> está pronto e já foi liberado no app. 🎉 <br><br>" +
        "Acesse: https://plana.nutritamilivalle.com.br/ <br>Entre com seu CPF e sua senha. <br>" +
        "🔑 Se ainda não trocou, sua senha temporária é: SENHA123",
    )
    expect(r.text).toContain("já foi liberado no app")
    expect(r.text).toContain("sua senha temporária é: SENHA123")
  })

  it("sem senha, o texto não fala de senha temporária", () => {
    const r = renderPlanReleased(d)
    expect(r.text).toContain("já foi liberado no app")
    expect(r.text).not.toContain("temporária")
  })

  it("o assunto é o título do plano liberado", () => {
    expect(PLAN_RELEASED_TITLE).toBe("Seu Plano Alimentar está liberado! 🎉")
    expect(renderPlanReleased(d).subject).toBe(PLAN_RELEASED_TITLE)
  })

  it("o nome e a senha são escapados no HTML e voltam legíveis no texto", () => {
    const r = renderPlanReleased({ ...d, name: "Ana <b> & Cia", tempPassword: "A<b>&1" })
    expect(r.html).toContain("Olá Ana &lt;b&gt; &amp; Cia!")
    expect(r.html).toContain("A&lt;b&gt;&amp;1")
    expect(r.text).toContain("Olá Ana <b> & Cia!")
    expect(r.text).toContain("sua senha temporária é: A<b>&1")
    expect(r.text).not.toMatch(/<\/?(br|strong)>/)
  })

  it("WhatsApp: título em negrito na primeira parte e nenhuma tag", () => {
    const parts = toWhatsAppParts(PLAN_RELEASED_TITLE, renderPlanReleased({ ...d, tempPassword: "SENHA123" }).html)
    expect(parts).toHaveLength(2)
    expect(parts[0].startsWith("*Seu Plano Alimentar está liberado! 🎉*\nOlá Ana Souza! 👋")).toBe(true)
    expect(parts[1]).toContain("SENHA123")
    for (const p of parts) expect(p).not.toContain("<")
  })
})

describe("toWhatsAppParts", () => {
  it("divide o html em 3 partes no formato do WhatsApp", () => {
    const html =
      "Olá Ana! 👋 <br>Seu <strong>Plano Alimentar</strong> &amp; mais. <br><br>Link: <br>https://asaas/i/1 <br><br>Até logo. 💚"
    const parts = toWhatsAppParts("Título", html)

    expect(parts).toEqual(["*Título*\nOlá Ana! 👋 \nSeu *Plano Alimentar* & mais.", "Link: \nhttps://asaas/i/1", "Até logo. 💚"])
    for (const p of parts) expect(p).not.toContain("<")
  })
})

describe("renderPasswordReset", () => {
  const LINK = "https://plana.test/cliente/redefinir-senha/abc"

  it("gera o texto de §7.3 do spec do PlanA", () => {
    const r = renderPasswordReset({ name: "Ana", link: LINK })
    expect(r.subject).toBe(PASSWORD_RESET_TITLE)
    expect(PASSWORD_RESET_TITLE).toBe("Redefinição de senha do PlanA")
    expect(r.html).toBe(
      "Olá Ana! 👋 <br>Recebemos um pedido para redefinir a senha do seu acesso ao <strong>PlanA</strong>. <br><br>" +
        "Para criar uma nova senha, acesse o link abaixo. Ele vale por 1 hora e só pode ser usado uma vez: <br>" +
        `${LINK} <br><br>` +
        "Se você não fez esse pedido, ignore esta mensagem. Sua senha continua a mesma.",
    )
    expect(r.text).not.toMatch(/<\/?(br|strong)>/)
    expect(r.text).toContain(LINK)
  })

  it("escapa o nome no html e mantém o nome real no texto", () => {
    const r = renderPasswordReset({ name: "<b>Ana</b>", link: LINK })
    expect(r.html).toContain("Olá &lt;b&gt;Ana&lt;/b&gt;!")
    expect(r.text).toContain("Olá <b>Ana</b>!")
  })

  it("vira 3 partes de WhatsApp, a primeira com o título em negrito", () => {
    const r = renderPasswordReset({ name: "Ana", link: LINK })
    const parts = toWhatsAppParts(PASSWORD_RESET_TITLE, r.html)
    expect(parts).toHaveLength(3)
    expect(parts[0].startsWith(`*${PASSWORD_RESET_TITLE}*\n`)).toBe(true)
    expect(parts[1]).toContain(LINK)
    for (const p of parts) expect(p).not.toContain("<")
  })
})

describe("renderPlanExpiring", () => {
  const FORM_LINK = "https://plana.nutritamilivalle.com.br/cliente/planos/abc/renovar"
  const PAY_LINK = "https://asaas.test/i/abc123"
  const base = { name: "Ana", endDate: "2026-10-17" }

  it("os títulos de cada estágio", () => {
    expect(PLAN_EXPIRING_TITLES.d5).toBe("Seu plano alimentar está acabando")
    expect(PLAN_EXPIRING_TITLES.d2).toBe("Faltam poucos dias para o seu plano vencer")
    expect(PLAN_EXPIRING_TITLES.d0).toBe("Seu plano alimentar vence hoje")
  })

  it("d5: html exato, em uma linha, e variante e link são ignorados", () => {
    const expected =
      "Olá Ana! 👋 <br>Seu <strong>Plano Alimentar</strong> vence em <strong>17/10/2026</strong>. <br><br>" +
      "Em breve vamos liberar um formulário rápido de atualização para ajustar seu próximo plano. Avisaremos assim que ele estiver disponível. 💚"
    const form = renderPlanExpiring({ ...base, stage: "d5", variant: "form", link: FORM_LINK })
    const payment = renderPlanExpiring({ ...base, stage: "d5", variant: "payment", link: PAY_LINK })

    expect(form.html).toBe(expected)
    expect(payment.html).toBe(expected)
    expect(form.subject).toBe(PLAN_EXPIRING_TITLES.d5)
  })

  it("d2 formulário: html exato, em uma linha", () => {
    expect(renderPlanExpiring({ ...base, stage: "d2", variant: "form", link: FORM_LINK }).html).toBe(
      "Olá Ana! 👋 <br>Seu <strong>Plano Alimentar</strong> vence em <strong>17/10/2026</strong>. <br><br>" +
        "O formulário de atualização já está disponível e leva menos de 3 minutos. Depois de preencher, é só concluir o pagamento para liberar seu novo plano: <br>" +
        FORM_LINK,
    )
  })

  it("d2 pagamento: html exato, em uma linha", () => {
    expect(renderPlanExpiring({ ...base, stage: "d2", variant: "payment", link: PAY_LINK }).html).toBe(
      "Olá Ana! 👋 <br>Seu <strong>Plano Alimentar</strong> vence em <strong>17/10/2026</strong>. <br><br>" +
        "Você já preencheu o formulário de atualização. Para liberar seu novo plano, efetue o pagamento pelo link abaixo: <br>" +
        PAY_LINK,
    )
  })

  it("d0 formulário: html exato, em uma linha", () => {
    expect(renderPlanExpiring({ ...base, stage: "d0", variant: "form", link: FORM_LINK }).html).toBe(
      "Olá Ana! 👋 <br>Seu <strong>Plano Alimentar</strong> vence <strong>hoje</strong>. <br><br>" +
        "Para receber um novo plano atualizado, preencha o formulário de atualização (leva menos de 3 minutos) e conclua o pagamento: <br>" +
        FORM_LINK,
    )
  })

  it("d0 pagamento: html exato, em uma linha", () => {
    expect(renderPlanExpiring({ ...base, stage: "d0", variant: "payment", link: PAY_LINK }).html).toBe(
      "Olá Ana! 👋 <br>Seu <strong>Plano Alimentar</strong> vence <strong>hoje</strong>. <br><br>" +
        "Você já preencheu o formulário de atualização. Para liberar seu novo plano, efetue o pagamento pelo link abaixo: <br>" +
        PAY_LINK,
    )
  })

  it.each([
    ["d2", "form", "leva menos de 3 minutos", FORM_LINK],
    ["d2", "payment", "Você já preencheu o formulário de atualização", PAY_LINK],
    ["d0", "form", "leva menos de 3 minutos", FORM_LINK],
    ["d0", "payment", "Você já preencheu o formulário de atualização", PAY_LINK],
  ] as const)("%s, variante %s: leva o link, o texto da variante e o assunto do estágio", (stage, variant, phrase, link) => {
    const r = renderPlanExpiring({ ...base, stage, variant, link })
    expect(r.html).toContain(link)
    expect(r.text).toContain(link)
    expect(r.html).toContain(phrase)
    expect(r.subject).toBe(PLAN_EXPIRING_TITLES[stage])
  })

  it("d2 mostra a data e d0 diz hoje", () => {
    const d2 = renderPlanExpiring({ ...base, stage: "d2", variant: "form", link: FORM_LINK })
    const d0 = renderPlanExpiring({ ...base, stage: "d0", variant: "form", link: FORM_LINK })
    expect(d2.html).toContain("<strong>17/10/2026</strong>")
    expect(d0.html).toContain("vence <strong>hoje</strong>")
    expect(d0.html).not.toContain("17/10/2026")
  })

  it("escapa o link no html e o texto o devolve como veio", () => {
    const link = "https://asaas.test/i/1?a=1&b=2"
    const r = renderPlanExpiring({ ...base, stage: "d2", variant: "payment", link })
    expect(r.html).toContain("https://asaas.test/i/1?a=1&amp;b=2")
    expect(r.text).toContain(link)
  })

  it.each([
    ["d5", "form"],
    ["d2", "form"],
    ["d2", "payment"],
    ["d0", "form"],
    ["d0", "payment"],
  ] as const)("%s, variante %s: nome escapado, texto sem tag e 2 partes de WhatsApp", (stage, variant) => {
    const r = renderPlanExpiring({
      name: "<b>Ana</b>",
      endDate: "2026-10-17",
      stage,
      variant,
      link: variant === "form" ? FORM_LINK : PAY_LINK,
    })
    expect(r.html).toContain("Olá &lt;b&gt;Ana&lt;/b&gt;!")
    expect(r.html).not.toContain("<b>")
    expect(r.text).toContain("Olá <b>Ana</b>!")
    expect(r.text).not.toMatch(/<\/?(br|strong)>/)

    const parts = toWhatsAppParts(r.subject, r.html)
    expect(parts).toHaveLength(2)
    expect(parts[0].startsWith(`*${PLAN_EXPIRING_TITLES[stage]}*\n`)).toBe(true)
    for (const p of parts) expect(p).not.toMatch(/<\/?(br|strong)>|&lt;|&gt;/)
  })
})

describe("renderRenewalPaymentLink", () => {
  const LINK = "https://asaas.test/i/abc123"

  it("o assunto é o título da renovação", () => {
    expect(RENEWAL_PAYMENT_LINK_TITLE).toBe("Recebemos sua atualização! Falta só o pagamento")
    expect(renderRenewalPaymentLink({ name: "Ana", link: LINK }).subject).toBe(RENEWAL_PAYMENT_LINK_TITLE)
  })

  it("html exato, em uma linha", () => {
    expect(renderRenewalPaymentLink({ name: "Ana", link: LINK }).html).toBe(
      "Olá Ana! 👋 <br>Recebemos a atualização dos seus dados. 🎉 <br><br>" +
        "Para liberar seu <strong>novo Plano Alimentar Personalizado</strong>, efetue o pagamento pelo link abaixo: <br>" +
        `${LINK} <br><br>` +
        "Assim que o pagamento for confirmado, seu novo plano aparece no PlanA. É só entrar com seu CPF e a senha que você já usa. 💚",
    )
  })

  it("leva o link e a senha que o paciente já usa, sem falar em cadastro nem em informações de acesso", () => {
    const r = renderRenewalPaymentLink({ name: "Ana", link: LINK })
    expect(r.html).toContain(LINK)
    expect(r.html).toContain("a senha que você já usa")
    for (const channel of [r.html, r.text]) {
      expect(channel).not.toContain("cadastro")
      expect(channel).not.toContain("informações de acesso")
    }
  })

  it("nome escapado, texto sem tag e 3 partes de WhatsApp", () => {
    const r = renderRenewalPaymentLink({ name: "<b>Ana</b>", link: LINK })
    expect(r.html).toContain("Olá &lt;b&gt;Ana&lt;/b&gt;!")
    expect(r.text).toContain("Olá <b>Ana</b>!")
    expect(r.text).not.toMatch(/<\/?(br|strong)>/)

    const parts = toWhatsAppParts(r.subject, r.html)
    expect(parts).toHaveLength(3)
    expect(parts[0].startsWith(`*${RENEWAL_PAYMENT_LINK_TITLE}*\n`)).toBe(true)
    expect(parts[1]).toContain(LINK)
    for (const p of parts) expect(p).not.toMatch(/<\/?(br|strong)>|&lt;|&gt;/)
  })
})

describe("formatBRL", () => {
  it("vírgula decimal, sempre com duas casas e sem separador de milhar", () => {
    expect(formatBRL("29.90")).toBe("R$ 29,90")
    expect(formatBRL("100")).toBe("R$ 100,00")
    expect(formatBRL("1234.5")).toBe("R$ 1234,50")
  })

  it("texto que não é valor decimal lança", () => {
    expect(() => formatBRL("abc")).toThrow()
  })
})

describe("renderPaymentDiscount", () => {
  const base = {
    name: "Maria",
    link: "https://asaas.test/i/1",
    originalAmount: "39.90",
    amount: "29.90",
    dueDate: "2026-11-05",
    returning: false,
  }

  it("1º quiz: assunto com os dois valores e texto da condição especial", () => {
    const r = renderPaymentDiscount(base)
    expect(r.subject).toBe("🎁 Condição especial: seu plano de R$ 39,90 por R$ 29,90")
    expect(PAYMENT_DISCOUNT_TITLE("R$ 39,90", "R$ 29,90")).toBe(r.subject)
    expect(r.html).toBe(
      "Olá Maria! 👋 <br>Seu <strong>Plano Alimentar Personalizado</strong> está a um passo: só falta o pagamento para eu começar a montar. <br><br>" +
        "Preparamos uma <strong>condição especial</strong> para você começar agora: o valor baixou de <strong>R$ 39,90 para R$ 29,90</strong>. <br><br>" +
        "Essa condição vale até <strong>05/11/2026</strong>. O link de pagamento é o mesmo de antes: <br>https://asaas.test/i/1 <br><br>" +
        "🛡️ <strong>E continua com garantia de 7 dias:</strong> se não gostar, eu devolvo seu dinheiro. <br><br>" +
        "Assim que o pagamento for confirmado, você recebe os dados de acesso ao seu plano. 💚",
    )
    expect(r.text).not.toMatch(/<\/?(br|strong)>/)
  })

  it("renovação: último parágrafo fala do PlanA e da senha que o paciente já usa", () => {
    const r = renderPaymentDiscount({ ...base, returning: true })
    expect(
      r.html.endsWith(
        "Assim que o pagamento for confirmado, seu novo plano aparece no PlanA. É só entrar com seu CPF e a senha que você já usa. 💚",
      ),
    ).toBe(true)
    expect(r.html).not.toContain("dados de acesso")
  })

  it("nome com HTML é escapado no html e volta literal no texto", () => {
    const r = renderPaymentDiscount({ ...base, name: "<b>Maria</b>" })
    expect(r.html).toContain("Olá &lt;b&gt;Maria&lt;/b&gt;!")
    expect(r.text).toContain("Olá <b>Maria</b>!")
  })

  it("renovação também leva a garantia de 7 dias", () => {
    expect(renderPaymentDiscount({ ...base, returning: true }).html).toContain("garantia de 7 dias")
  })

  it("toWhatsAppParts gera 5 partes, a primeira com o título em negrito", () => {
    const r = renderPaymentDiscount(base)
    const parts = toWhatsAppParts(r.subject, r.html)
    expect(parts).toHaveLength(5)
    expect(parts[3]).toBe("🛡️ *E continua com garantia de 7 dias:* se não gostar, eu devolvo seu dinheiro.")
    expect(parts[0].startsWith(`*${r.subject}*\n`)).toBe(true)
    expect(parts[2]).toContain("https://asaas.test/i/1")
    for (const p of parts) expect(p).not.toMatch(/<\/?(br|strong)>|&lt;|&gt;/)
  })
})
