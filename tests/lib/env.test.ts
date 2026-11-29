import { describe, expect, it } from "vitest"
import { parseEnv } from "@/lib/env"
import { serviceAccountJson } from "../fakes/service-account"

const valid: Record<string, string | undefined> = {
  DATABASE_URL: "mysql://u:p@localhost:3306/db",
  ASAAS_ENV: "sandbox",
  ASAAS_API_KEY: "key",
  PAYMENT_SUCCESS_URL: "https://example.com/confirmationPayment",
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "587",
  SMTP_USER: "user",
  SMTP_PASS: "pass",
  SMTP_FROM: "Nutri <no-reply@example.com>",
  EVOLUTION_API_URL: "https://evolution.example.com",
  EVOLUTION_API_KEY: "evo-key",
  EVOLUTION_INSTANCE: "instancia",
  ADMIN_ALERT_EMAIL: "admin@example.com",
  JOBS_TOKEN: "x".repeat(32),
  ASAAS_WEBHOOK_TOKEN: "w".repeat(32),
  ANTHROPIC_API_KEY: "sk-ant-test",
  ACCESS_PASSWORD_SECRET: "p".repeat(32),
}

describe("parseEnv", () => {
  it("aplica os defaults das variáveis opcionais", () => {
    const env = parseEnv(valid)
    expect(env.PAYMENT_AMOUNT).toBe("39.90")
    expect(env.PAYMENT_DUE_DAYS).toBe(2)
    expect(env.SMTP_PORT).toBe(587)
    expect(env.JOBS_ENABLED).toBe(true)
    expect(env.NOTIFY_EMAIL_ENABLED).toBe(true)
    expect(env.NOTIFY_WHATSAPP_ENABLED).toBe(true)
  })

  it('converte "false" em boolean false', () => {
    expect(parseEnv({ ...valid, JOBS_ENABLED: "false" }).JOBS_ENABLED).toBe(false)
  })

  it("lista o nome de cada variável ausente na mensagem de erro", () => {
    const call = () => parseEnv({ ...valid, DATABASE_URL: undefined, JOBS_TOKEN: undefined })
    expect(call).toThrow("DATABASE_URL")
    expect(call).toThrow("JOBS_TOKEN")
  })

  it("rejeita ASAAS_ENV inválido", () => {
    expect(() => parseEnv({ ...valid, ASAAS_ENV: "prod" })).toThrow(/ASAAS_ENV/)
  })

  it("rejeita JOBS_TOKEN curto", () => {
    expect(() => parseEnv({ ...valid, JOBS_TOKEN: "curto" })).toThrow(/JOBS_TOKEN/)
  })

  it("rejeita PAYMENT_AMOUNT com vírgula", () => {
    expect(() => parseEnv({ ...valid, PAYMENT_AMOUNT: "39,90" })).toThrow(/PAYMENT_AMOUNT/)
  })

  it("aplica os defaults das variáveis novas", () => {
    const env = parseEnv(valid)
    expect(env.ANTHROPIC_MODEL).toBe("claude-opus-5-5")
    expect(env.PLANA_APP_URL).toBe("https://plana.nutritamilivalle.com.br/")
  })

  it.each(["ASAAS_WEBHOOK_TOKEN", "ACCESS_PASSWORD_SECRET"])("%s com menos de 32 caracteres é inválida", (name) => {
    expect(() => parseEnv({ ...valid, [name]: "x".repeat(31) })).toThrow(name)
  })

  it("ANTHROPIC_API_KEY ausente é inválida", () => {
    expect(() => parseEnv({ ...valid, ANTHROPIC_API_KEY: undefined })).toThrow("ANTHROPIC_API_KEY")
  })

  it("PAYMENT_VIDEO_URL: opcional, em branco vale como ausente e, se vier, precisa ser URL", () => {
    expect(parseEnv(valid).PAYMENT_VIDEO_URL).toBeUndefined()
    expect(parseEnv({ ...valid, PAYMENT_VIDEO_URL: "  " }).PAYMENT_VIDEO_URL).toBeUndefined()
    const url = "https://forms.nutritamilivalle.com.br/videos/como-funciona.mp4"
    expect(parseEnv({ ...valid, PAYMENT_VIDEO_URL: url }).PAYMENT_VIDEO_URL).toBe(url)
    expect(() => parseEnv({ ...valid, PAYMENT_VIDEO_URL: "nao-e-url" })).toThrow("PAYMENT_VIDEO_URL")
  })

  it("PLANA_APP_URL precisa ser URL", () => {
    expect(() => parseEnv({ ...valid, PLANA_APP_URL: "nao-e-url" })).toThrow("PLANA_APP_URL")
  })

  it("deixa o rastreamento da Meta desligado por padrão, sem exigir id nem token", () => {
    const env = parseEnv(valid)
    expect(env.META_TRACKING_ENABLED).toBe(false)
    expect(env.META_API_VERSION).toBe("v24.0")
    expect(env.META_PIXEL_ID).toBeUndefined()
  })

  it("exige META_PIXEL_ID e META_CAPI_TOKEN com o rastreamento ligado", () => {
    expect(() => parseEnv({ ...valid, META_TRACKING_ENABLED: "true" })).toThrow(
      /META_PIXEL_ID.*META_CAPI_TOKEN|META_CAPI_TOKEN.*META_PIXEL_ID/,
    )
  })

  it("aceita o rastreamento ligado com id só de dígitos e token", () => {
    const env = parseEnv({
      ...valid,
      META_TRACKING_ENABLED: "true",
      META_PIXEL_ID: "1234567890",
      META_CAPI_TOKEN: "EAAB",
      META_TEST_EVENT_CODE: "TEST123",
    })
    expect(env.META_TRACKING_ENABLED).toBe(true)
    expect(env.META_TEST_EVENT_CODE).toBe("TEST123")
  })

  it("com o rastreamento ligado, rejeita META_PIXEL_ID com letras e META_API_VERSION fora do formato vNN.N", () => {
    const on = { ...valid, META_TRACKING_ENABLED: "true", META_PIXEL_ID: "1234567890", META_CAPI_TOKEN: "EAAB" }
    expect(() => parseEnv({ ...on, META_PIXEL_ID: "abc" })).toThrow(/META_PIXEL_ID/)
    expect(() => parseEnv({ ...on, META_API_VERSION: "24" })).toThrow(/META_API_VERSION/)
  })

  it("com o rastreamento desligado, variáveis META_* em branco ou fora do formato não impedem o boot", () => {
    const env = parseEnv({
      ...valid,
      META_TRACKING_ENABLED: "false",
      META_PIXEL_ID: "numero-do-pixel",
      META_CAPI_TOKEN: "",
      META_API_VERSION: "",
      META_TEST_EVENT_CODE: " ",
    })
    expect(env.META_TRACKING_ENABLED).toBe(false)
    expect(env.META_API_VERSION).toBe("v24.0")
  })

  it("deixa o Google Ads desligado por padrão, sem exigir tag nem credenciais", () => {
    const env = parseEnv(valid)
    expect(env.GOOGLE_ADS_TRACKING_ENABLED).toBe(false)
    expect(env.GOOGLE_ADS_UPLOAD_ENABLED).toBe(false)
    expect(env.GOOGLE_ADS_ENHANCED_CONVERSIONS).toBe(false)
    expect(env.GOOGLE_ADS_VALIDATE_ONLY).toBe(false)
  })

  it("com a tag ligada, exige GOOGLE_ADS_TAG_ID no formato AW- e rótulos válidos", () => {
    const on = { ...valid, GOOGLE_ADS_TRACKING_ENABLED: "true" }
    expect(() => parseEnv(on)).toThrow(/GOOGLE_ADS_TAG_ID/)
    expect(() => parseEnv({ ...on, GOOGLE_ADS_TAG_ID: "G-ABC" })).toThrow(/GOOGLE_ADS_TAG_ID/)
    expect(() => parseEnv({ ...on, GOOGLE_ADS_TAG_ID: "AW-1", GOOGLE_ADS_LEAD_LABEL: "a/b" })).toThrow(
      /GOOGLE_ADS_LEAD_LABEL/,
    )
    const env = parseEnv({ ...on, GOOGLE_ADS_TAG_ID: "AW-123", GOOGLE_ADS_CHECKOUT_LABEL: "AbC_1-x" })
    expect(env.GOOGLE_ADS_TRACKING_ENABLED).toBe(true)
    // A tag sozinha não exige as credenciais do envio do Purchase.
    expect(env.GOOGLE_ADS_UPLOAD_ENABLED).toBe(false)
  })

  it("com o envio ligado, exige conta, ação de conversão e a chave da conta de serviço", () => {
    const on = { ...valid, GOOGLE_ADS_UPLOAD_ENABLED: "true" }
    expect(() => parseEnv(on)).toThrow(
      /GOOGLE_ADS_CUSTOMER_ID.*GOOGLE_ADS_PURCHASE_CONVERSION_ACTION_ID.*GOOGLE_ADS_SERVICE_ACCOUNT_JSON/,
    )

    const full = {
      ...on,
      GOOGLE_ADS_CUSTOMER_ID: "123-456-7890",
      GOOGLE_ADS_PURCHASE_CONVERSION_ACTION_ID: "987654321",
      GOOGLE_ADS_SERVICE_ACCOUNT_JSON: Buffer.from(serviceAccountJson()).toString("base64"),
    }
    expect(parseEnv(full).GOOGLE_ADS_UPLOAD_ENABLED).toBe(true)
    expect(() => parseEnv({ ...full, GOOGLE_ADS_CUSTOMER_ID: "12345" })).toThrow(/GOOGLE_ADS_CUSTOMER_ID/)
    expect(() => parseEnv({ ...full, GOOGLE_ADS_LOGIN_CUSTOMER_ID: "abc" })).toThrow(/GOOGLE_ADS_LOGIN_CUSTOMER_ID/)
    expect(() => parseEnv({ ...full, GOOGLE_ADS_PURCHASE_CONVERSION_ACTION_ID: "ação" })).toThrow(
      /GOOGLE_ADS_PURCHASE_CONVERSION_ACTION_ID/,
    )
    expect(() => parseEnv({ ...full, GOOGLE_ADS_SERVICE_ACCOUNT_JSON: "{}" })).toThrow(/GOOGLE_ADS_SERVICE_ACCOUNT_JSON/)
  })

  it("a mensagem de erro nunca mostra o conteúdo da chave da conta de serviço", () => {
    const secret = serviceAccountJson({ client_email: "" })
    try {
      parseEnv({ ...valid, GOOGLE_ADS_UPLOAD_ENABLED: "true", GOOGLE_ADS_SERVICE_ACCOUNT_JSON: secret })
      throw new Error("deveria falhar")
    } catch (err) {
      expect(String(err)).not.toContain("PRIVATE KEY")
    }
  })

  it("com o Google Ads desligado, variáveis GOOGLE_ADS_* em branco ou fora do formato não impedem o boot", () => {
    const env = parseEnv({
      ...valid,
      GOOGLE_ADS_TRACKING_ENABLED: "",
      GOOGLE_ADS_TAG_ID: "tag-do-google",
      GOOGLE_ADS_UPLOAD_ENABLED: "false",
      GOOGLE_ADS_CUSTOMER_ID: "x",
      GOOGLE_ADS_SERVICE_ACCOUNT_JSON: " ",
    })
    expect(env.GOOGLE_ADS_TRACKING_ENABLED).toBe(false)
    expect(env.GOOGLE_ADS_UPLOAD_ENABLED).toBe(false)
  })

  it("META_TRACKING_ENABLED em branco vale como desligado", () => {
    expect(parseEnv({ ...valid, META_TRACKING_ENABLED: "" }).META_TRACKING_ENABLED).toBe(false)
  })

  it("com o rastreamento ligado, META_* em branco contam como ausentes", () => {
    expect(() =>
      parseEnv({ ...valid, META_TRACKING_ENABLED: "true", META_PIXEL_ID: "", META_CAPI_TOKEN: "EAAB" }),
    ).toThrow(/META_PIXEL_ID/)
    const env = parseEnv({
      ...valid,
      META_TRACKING_ENABLED: "true",
      META_PIXEL_ID: "1234567890",
      META_CAPI_TOKEN: "EAAB",
      META_API_VERSION: "",
      META_TEST_EVENT_CODE: "",
    })
    expect(env.META_API_VERSION).toBe("v24.0")
    expect(env.META_TEST_EVENT_CODE).toBeUndefined()
  })
})

describe("parseEnv: desconto na cobrança", () => {
  it("desconto: padrões", () => {
    const env = parseEnv(valid)
    expect({
      PAYMENT_DISCOUNT_ENABLED: env.PAYMENT_DISCOUNT_ENABLED,
      PAYMENT_DISCOUNT_AMOUNT: env.PAYMENT_DISCOUNT_AMOUNT,
      PAYMENT_DISCOUNT_DUE_DAYS: env.PAYMENT_DISCOUNT_DUE_DAYS,
    }).toEqual({ PAYMENT_DISCOUNT_ENABLED: false, PAYMENT_DISCOUNT_AMOUNT: "29.90", PAYMENT_DISCOUNT_DUE_DAYS: 5 })
  })

  it("desconto desligado: valores em branco ou inválidos não impedem o boot", () => {
    const env = parseEnv({
      ...valid,
      PAYMENT_DISCOUNT_ENABLED: "",
      PAYMENT_DISCOUNT_AMOUNT: "abc",
      PAYMENT_DISCOUNT_DUE_DAYS: "-1",
    })
    expect(env.PAYMENT_DISCOUNT_ENABLED).toBe(false)
    expect(env.PAYMENT_DISCOUNT_DUE_DAYS).toBe(5)
  })

  it("desconto ligado: lê os valores", () => {
    const env = parseEnv({
      ...valid,
      PAYMENT_DISCOUNT_ENABLED: "true",
      PAYMENT_DISCOUNT_AMOUNT: "24.90",
      PAYMENT_DISCOUNT_DUE_DAYS: "7",
    })
    expect(env.PAYMENT_DISCOUNT_ENABLED).toBe(true)
    expect(env.PAYMENT_DISCOUNT_AMOUNT).toBe("24.90")
    expect(env.PAYMENT_DISCOUNT_DUE_DAYS).toBe(7)
  })

  it("desconto ligado com valor inválido: falha citando a variável", () => {
    const on = { ...valid, PAYMENT_DISCOUNT_ENABLED: "true" }
    expect(() => parseEnv({ ...on, PAYMENT_DISCOUNT_AMOUNT: "29,90" })).toThrow(/PAYMENT_DISCOUNT_AMOUNT/)
    expect(() => parseEnv({ ...on, PAYMENT_DISCOUNT_AMOUNT: "0" })).toThrow(/PAYMENT_DISCOUNT_AMOUNT/)
    expect(() => parseEnv({ ...on, PAYMENT_DISCOUNT_AMOUNT: "0.00" })).toThrow(/PAYMENT_DISCOUNT_AMOUNT/)
    expect(() => parseEnv({ ...on, PAYMENT_DISCOUNT_AMOUNT: "29.999" })).toThrow(/PAYMENT_DISCOUNT_AMOUNT/)
    expect(() => parseEnv({ ...on, PAYMENT_DISCOUNT_DUE_DAYS: "1.5" })).toThrow(/PAYMENT_DISCOUNT_DUE_DAYS/)
    expect(() => parseEnv({ ...on, PAYMENT_DISCOUNT_DUE_DAYS: "0" })).toThrow(/PAYMENT_DISCOUNT_DUE_DAYS/)
  })
})

describe("parseEnv: liberação automática do plano", () => {
  it("sem as variáveis ou em branco: usa os padrões", () => {
    for (const env of [
      parseEnv(valid),
      parseEnv({ ...valid, PLAN_AUTO_RELEASE_MINUTES: "", PLAN_AUTO_RELEASE_START: "", PLAN_AUTO_RELEASE_END: "" }),
    ]) {
      expect(env.PLAN_AUTO_RELEASE_MINUTES).toBe(90)
      expect(env.PLAN_AUTO_RELEASE_START).toBe("08:00")
      expect(env.PLAN_AUTO_RELEASE_END).toBe("19:00")
    }
  })

  it("lê os minutos, inclusive 0 (desliga)", () => {
    expect(parseEnv({ ...valid, PLAN_AUTO_RELEASE_MINUTES: "0" }).PLAN_AUTO_RELEASE_MINUTES).toBe(0)
    expect(parseEnv({ ...valid, PLAN_AUTO_RELEASE_MINUTES: "120" }).PLAN_AUTO_RELEASE_MINUTES).toBe(120)
  })

  it("aceita até 10080 minutos (7 dias) e rejeita acima disso citando a variável", () => {
    expect(parseEnv({ ...valid, PLAN_AUTO_RELEASE_MINUTES: "10080" }).PLAN_AUTO_RELEASE_MINUTES).toBe(10080)
    for (const minutes of ["10081", "99999999999999999999"]) {
      expect(() => parseEnv({ ...valid, PLAN_AUTO_RELEASE_MINUTES: minutes })).toThrow(/PLAN_AUTO_RELEASE_MINUTES/)
    }
  })

  it("lê o horário comercial configurado", () => {
    const env = parseEnv({ ...valid, PLAN_AUTO_RELEASE_START: "09:30", PLAN_AUTO_RELEASE_END: "18:00" })
    expect(env.PLAN_AUTO_RELEASE_START).toBe("09:30")
    expect(env.PLAN_AUTO_RELEASE_END).toBe("18:00")
  })

  it("rejeita minutos inválidos citando a variável", () => {
    for (const minutes of ["-1", "1.5", "abc"]) {
      expect(() => parseEnv({ ...valid, PLAN_AUTO_RELEASE_MINUTES: minutes })).toThrow(/PLAN_AUTO_RELEASE_MINUTES/)
    }
  })

  it("rejeita início fora do formato HH:MM", () => {
    for (const start of ["8:00", "24:00", "08:60"]) {
      expect(() => parseEnv({ ...valid, PLAN_AUTO_RELEASE_START: start })).toThrow(/PLAN_AUTO_RELEASE_START/)
    }
  })

  it("rejeita fim igual ou anterior ao início", () => {
    const start = { ...valid, PLAN_AUTO_RELEASE_START: "08:00" }
    expect(() => parseEnv({ ...start, PLAN_AUTO_RELEASE_END: "08:00" })).toThrow(/PLAN_AUTO_RELEASE_END/)
    expect(() => parseEnv({ ...start, PLAN_AUTO_RELEASE_END: "07:00" })).toThrow(/PLAN_AUTO_RELEASE_END/)
  })
})
