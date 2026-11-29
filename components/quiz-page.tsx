"use client"

import { useState, useEffect, useRef } from "react"
import { QuizStep } from "@/components/quiz-step"
import Image from "next/image"
import { ProgressBar } from "@/components/progress-bar"
import { BMIDisplay } from "@/components/bmi-display"
import { HeightPicker } from "@/components/height-picker"
import { WeightPicker } from "@/components/weight-picker"
import { PhoneInput } from "@/components/phone-input"
import { CpfInput } from "@/components/cpf-input"
import { LoadingScreen } from "@/components/loading-screen"
import { WeightLossChart } from "@/components/weight-loss-chart"
import { ErrorModal } from "@/components/error-modal"
import { stepValidation } from "@/lib/quiz/step-validation"
import { stepTransitionEvents } from "@/lib/quiz/step-events"
import { stepSlug } from "@/lib/quiz/steps"
import { getGoogleAds } from "@/lib/client/google-ads"
import { getMeta } from "@/lib/client/meta"
import { getTracker } from "@/lib/client/track"
import {
  Moon,
  Heart,
  Candy,
  Calendar,
  CheckCircle,
  Sparkles,
  Dumbbell,
  Scale,
  Donut,
  X,
  Clock,
  Apple,
  IceCream,
  Armchair,
  Droplet,
  GlassWater,
  Shirt,
  ArrowRight,
  Ruler,
  Check,
  Smartphone,
  Lock,
  Footprints,
  Activity,
  Award,
  AlertTriangle,
  Loader,
  Gift,
  Tag,
} from "lucide-react"
import { GuaranteeSeal } from "@/components/guarantee-seal"
import { BeforeAfterCarousel, type BeforeAfterResult } from "@/components/before-after-carousel"
import { TestimonialPrints } from "@/components/testimonial-prints"
import { NUTRI_PRINTS } from "@/lib/quiz/testimonials"
import type { PriceOffer } from "@/lib/price-display"
// Imagens em WebP no tamanho em que aparecem na tela. GIF longo vira MP4 em public/videos/ (prop `video` do QuizStep);
// GIF curto (água, fogo) virou WebP animado.
// Imagem nova: converta para WebP antes de importar; PNG/GIF de foto pesa 10x mais.
import CorpoMagra from "@/src/img/magra.webp"
import CorpoFalsaMagra from "@/src/img/falsaMagra.webp"
import CorpoGordinha from "@/src/img/gordinha.webp"
import CorpoMuitoGordinha from "@/src/img/muitoGordinha.webp"
import PesoMedida from "@/src/img/PesoMedida.webp"
import Almoco from "@/src/img/almoco.webp"
import CafeManha from "@/src/img/cafeManha.webp"
import CafeTarde from "@/src/img/cafeTarde.webp"
import Sobremesa from "@/src/img/sobremesa.webp"
import PessoaComendo from "@/src/img/pessoaComendo.webp"
import CarneirinhoPoster from "@/src/img/contarCarneirinho-poster.webp"
import Masculino from "@/src/img/masculino.png"
import Feminino from "@/src/img/feminino.png"
import { AppDemoShowcase } from "@/components/app-demo"
import Janta from "@/src/img/jantar.webp"
import Fogo from "@/src/img/fogo.webp"
import Nutri from "@/src/img/nutri-2.webp"
import Agua from "@/src/img/agua.webp"
import Resultado1Antes from "@/src/img/resultado-1-antes.webp"
import Resultado1Depois from "@/src/img/resultado-1-depois.webp"
import Resultado2Antes from "@/src/img/resultado-2-antes.webp"
import Resultado2Depois from "@/src/img/resultado-2-depois.webp"
import Resultado3Antes from "@/src/img/resultado-3-antes.webp"
import Resultado3Depois from "@/src/img/resultado-3-depois.webp"

// Etapa 16: fotos de antes e depois (src/img/resultado-N-antes|depois.webp, 600x800, 3:4), sem legenda.
const BEFORE_AFTER_RESULTS: BeforeAfterResult[] = [
  { before: Resultado1Antes, after: Resultado1Depois },
  { before: Resultado2Antes, after: Resultado2Depois },
  { before: Resultado3Antes, after: Resultado3Depois },
]

// Teto de tempo que o servidor aceita num evento (24 h)
const MAX_EVENT_MS = 86_400_000

export function QuizPage({ offer }: { offer: PriceOffer }) {
  const [currentStep, setCurrentStep] = useState(0)
  const [answers, setAnswers] = useState<Record<string, any>>({})
  const [showJSON, setShowJSON] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  // Clique no botão final: segura um segundo clique enquanto espera a conversão do Google Ads antes de redirecionar.
  const [isRedirecting, setIsRedirecting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [errorModal, setErrorModal] = useState({ isOpen: false, message: "" })

  const totalSteps = 29

  const tracker = useRef(getTracker()).current
  const meta = useRef(getMeta()).current
  const googleAds = useRef(getGoogleAds()).current
  const stepRef = useRef<{ step: number; enteredAtMs: number } | null>(null)
  // as respostas são lidas por ref para o efeito das etapas depender só de currentStep
  const answersRef = useRef(answers)
  answersRef.current = answers

  const emailInputRef = useRef<HTMLInputElement>(null)
  const nameInputRef = useRef<HTMLInputElement>(null)

  const fillTestData = () => {
    const testData = {
      faixa_etaria: "25-34 anos",
      sexo_biologico: "Feminino",
      tipo_fisico: "Gordinho(a)",
      peso_comportamento: "Já perdi e ganhei peso várias vezes",
      breakfast_foods: ["Pão francês", "Café com leite"],
      almoco: ["Carne de frango", "Com Feijão"],
      lanche_tarde: ["Fruta", "Vitamina"],
      jantar: ["Sopa", "Batata doce"],
      sobremesa: "Sim, mas só às vezes",
      rotina_dia: "Passo a maior parte do tempo sentado(a)",
      sono: "Durmo bem a maior parte das noites",
      agua: "1-2 copos por dia",
      habitos: ["Comer muito doce", "Comer de madrugada"],
      altura_cm: "165",
      peso_kg: "75",
      meta_peso_30d: "68",
      // imc will be calculated later
      email: "teste10@exemplo.com",
      whatsapp: "(11) 98765-4321",
      nome_completo: "Maria Silva Teste",
      cpf: "123.456.789-09",
    }
    setAnswers(testData)
    setCurrentStep(27) // Jump to loading screen (step after CPF)
  }

  const updateAnswer = (key: string, value: any) => {
    setAnswers((prev) => ({ ...prev, [key]: value }))
  }

  const nextStep = () => {
    setCurrentStep((prev) => {
      if (prev < totalSteps - 1) {
        return prev + 1
      }
      return prev
    })
  }

  const prevStep = () => {
    if (currentStep > 0) {
      setCurrentStep((prev) => prev - 1)
    }
  }

  const handleOptionClick = (key: string, value: any, autoAdvance = true) => {
    updateAnswer(key, value)
    if (autoAdvance) {
      setTimeout(() => nextStep(), 300)
    }
  }

  const handleMultipleChoice = (key: string, value: any[]) => {
    updateAnswer(key, value)
  }

  const handleContinue = () => {
    const v = stepValidation(currentStep, answers)
    if (v) {
      tracker.track({ event: "validation_error", step: currentStep, stepSlug: stepSlug(currentStep)!, reason: v.reason })
      setErrorModal({ isOpen: true, message: v.message })
      return
    }
    nextStep()
  }

  useEffect(() => {
    // Updated step indices for height, weight, and goal weight
    if (currentStep === 18 && !answers.altura_cm) {
      // Changed from 17 to 18
      updateAnswer("altura_cm", "170")
    }
    if (currentStep === 19 && !answers.peso_kg) {
      // Changed from 18 to 19
      updateAnswer("peso_kg", "70")
    }
    if (currentStep === 20 && !answers.meta_peso_30d) {
      // Changed from 19 to 20
      updateAnswer("meta_peso_30d", "65")
    }
  }, [currentStep, answers.altura_cm, answers.peso_kg, answers.meta_peso_30d])

  useEffect(() => {
    // Updated step index for BMI calculation
    if (currentStep === 21 && answers.altura_cm && answers.peso_kg) {
      // Changed from 21 to 22
      const altura = Number.parseFloat(answers.altura_cm) / 100
      const peso = Number.parseFloat(answers.peso_kg)
      const bmi = peso / (altura * altura)
      updateAnswer("imc", bmi.toFixed(2))
    }
  }, [currentStep, answers.altura_cm, answers.peso_kg])

  useEffect(() => {
    if (currentStep === 23 && emailInputRef.current) {
      emailInputRef.current.focus()
    } else if (currentStep === 25 && nameInputRef.current) {
      nameInputRef.current.focus()
    }
  }, [currentStep])

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" })
  }, [currentStep])

  // Funil: cada mudança de etapa gera step_view (e step_answer/step_back da etapa anterior).
  // Se a etapa não mudou (StrictMode roda o efeito duas vezes), não gera nada.
  useEffect(() => {
    if (stepRef.current?.step === currentStep) return
    // milissegundos inteiros: o servidor rejeita durationMs fracionário
    const nowMs = Math.round(performance.now())
    for (const e of stepTransitionEvents(stepRef.current, currentStep, answersRef.current, nowMs)) {
      tracker.track(e.event === "step_answer" ? { ...e, durationMs: Math.min(e.durationMs, MAX_EVENT_MS) } : e)
    }
    // Lead: saiu da etapa do e-mail (índice 23) para a seguinte, o que só acontece com o e-mail validado.
    if (stepRef.current?.step === 23 && currentStep === 24) {
      meta.event("Lead", { user: { email: answersRef.current.email } })
      void googleAds.conversion("Lead")
    }
    stepRef.current = { step: currentStep, enteredAtMs: nowMs }
  }, [currentStep, tracker, meta, googleAds])

  // Meta: ViewContent ao abrir o quiz (uma vez por sessão; o id determinístico evita repetir em recarga).
  // Google Ads: guarda o gclid/gbraid/wbraid da URL, que só existe na página em que a pessoa chegou do anúncio.
  useEffect(() => {
    meta.event("ViewContent", {})
    googleAds.captureClick()
  }, [meta, googleAds])

  // Voltar do checkout pelo "voltar" do navegador pode restaurar a página do cache com o botão final travado.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setIsRedirecting(false)
    }
    window.addEventListener("pageshow", onShow)
    return () => window.removeEventListener("pageshow", onShow)
  }, [])

  // Saída da página: um page_hide por período oculto, enviado com sendBeacon.
  useEffect(() => {
    let hideSent = false
    const onHide = () => {
      if (hideSent) return
      hideSent = true
      const cur = stepRef.current
      const slug = cur ? stepSlug(cur.step) : undefined
      if (!cur || slug === undefined) return
      tracker.track({
        event: "page_hide",
        step: cur.step,
        stepSlug: slug,
        msOnStep: Math.min(Math.max(0, Math.round(performance.now()) - cur.enteredAtMs), MAX_EVENT_MS),
      })
      tracker.flush({ beacon: true })
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onHide()
      else hideSent = false
    }
    window.addEventListener("pagehide", onHide)
    document.addEventListener("visibilitychange", onVisibility)
    return () => {
      window.removeEventListener("pagehide", onHide)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [tracker])

  const handleNext = () => {
    const v = stepValidation(currentStep, answers)
    if (v) {
      tracker.track({ event: "validation_error", step: currentStep, stepSlug: stepSlug(currentStep)!, reason: v.reason })
      setErrorModal({ isOpen: true, message: v.message })
      return
    }
    nextStep()
  }

  const downloadJSON = () => {
    const blob = new Blob([JSON.stringify(answers, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "respostas_quiz.json"
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleFinalRedirect = async () => {
    if (isRedirecting) return
    setIsRedirecting(true)
    meta.event("InitiateCheckout", {
      user: { email: answers.email, phone: answers.whatsapp, name: answers.nome_completo },
    })
    const googleAdsSent = googleAds.conversion("InitiateCheckout")
    const linkPagamento = sessionStorage.getItem("linkPagamento")
    tracker.track({ event: "checkout_click", step: 28, stepSlug: "checkout", hasPaymentLink: !!linkPagamento })
    tracker.flush({ beacon: true })
    // Sair da página logo após o gtag pode cortar o envio da conversão; espera a confirmação (até 1 s).
    await googleAdsSent
    if (linkPagamento) {
      sessionStorage.removeItem("quizAnswers")
      window.location.href = linkPagamento
    } else {
      // Store answers in sessionStorage for confirmation page
      sessionStorage.setItem("quizAnswers", JSON.stringify(answers))
      window.location.href = "/confirmation"
    }
    sessionStorage.removeItem("linkPagamento")
  }

  return (
    <div className="min-h-screen bg-[#f7f7f7] flex items-center justify-center p-4">
      <ErrorModal
        isOpen={errorModal.isOpen}
        message={errorModal.message}
        onClose={() => setErrorModal({ isOpen: false, message: "" })}
      />

      <div className="w-full max-w-[880px] bg-white rounded-[18px] shadow-[0_12px_40px_rgba(0,0,0,0.08)] overflow-hidden">
        {/* CHANGE: Only show progress bar if not on first step */}
        {currentStep > 0 && (
          <div className="p-5 md:p-6 bg-gradient-to-r from-[#f7fbf3] to-white">
            <ProgressBar current={currentStep + 1} total={totalSteps} />
            <div className="text-center mt-2">
              <span className="text-sm font-semibold text-[#4f6e2c]">
                {Math.round(((currentStep + 1) / totalSteps) * 100)}% concluído
              </span>
            </div>
          </div>
        )}

        {currentStep == 0 && <div className="p-5 md:p-6 bg-gradient-to-r from-[#f7fbf3] to-white"></div>}

        <div className="px-6 md:px-7 pb-6">
          {/* Step 1 - Age */}
          {currentStep === 0 && (
            <QuizStep
              kicker="PLANO ALIMENTAR PERSONALIZADO PARA RESULTADOS REAIS"
              title="Elimine até 8kg em 30 dias — leve, prático e sem extremismos."
              subtitle={
                <span className="flex items-center gap-2 text-base md:text-lg">
                  <ArrowRight className="w-5 h-5 md:w-6 md:h-6 inline-block flex-shrink-0" />
                  Responda ao quiz e em poucos minutos receba um plano alimentar exclusivo para o seu perfil.
                </span>
              }
              question="Escolha sua faixa etária para começar"
              counter="⏱ Leva cerca de 2 minutos"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="grid grid-cols-2 gap-3 md:gap-4">
                {["18-24 anos", "25-34 anos", "35-44 anos", "45-59 anos"].map((age) => (
                  <button
                    key={age}
                    onClick={() => handleOptionClick("faixa_etaria", age)}
                    className="border-2 border-[#e5e5e5] rounded-xl p-4 md:p-5 hover:border-[#4f6e2c] hover:bg-[#f5f9f1] transition-all hover:scale-105 active:scale-95 text-base md:text-lg font-medium"
                  >
                    {age}
                  </button>
                ))}
              </div>
            </QuizStep>
          )}

          {currentStep === 1 && (
            <QuizStep
              title="Qual é o seu sexo biológico?"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="grid grid-cols-2 gap-3 md:gap-4">
                {[
                  { value: "Masculino", image: Masculino },
                  { value: "Feminino", image: Feminino },
                ].map((option) => {
                  return (
                    <button
                      key={option.value}
                      onClick={() => handleOptionClick("sexo_biologico", option.value)}
                      className="border-2 border-[#e5e5e5] rounded-xl p-6 md:p-8 hover:border-[#4f6e2c] hover:bg-[#f5f9f1] transition-all hover:scale-105 active:scale-95 flex flex-col items-center gap-3"
                    >
                      <Image
                        src={option.image || "/placeholder.svg"}
                        alt=""
                        width={90}
                        height={90}
                        className="flex-shrink-0 rounded-lg"
                      />
                      <span className="text-base md:text-lg font-medium">{option.value}</span>
                    </button>
                  )
                })}
              </div>
            </QuizStep>
          )}

          {/* Step 3 - Body Type */}
          {currentStep === 2 && (
            <QuizStep
              title="Qual dessas opções representa melhor o seu tipo físico atual?"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {[
                  {
                    value: "Magro(a). Baixo percentual de gordura, estrutura mais fina.",
                    image: CorpoMagra,
                    title: "Magro(a)",
                    desc: "Baixo percentual de gordura, estrutura mais fina.",
                  },
                  {
                    value: "Falso Magro(a). Peso normal, gordura localizada e pouca definição.",
                    image: CorpoFalsaMagra,
                    title: "Falso Magro(a)",
                    desc: "Peso normal, gordura localizada e pouca definição.",
                  },
                  {
                    value: "Gordinho(a). Leve excesso de gordura corporal.",
                    image: CorpoGordinha,
                    title: "Gordinho(a)",
                    desc: "Leve excesso de gordura corporal.",
                  },
                  {
                    value: "Muito gordinho(a). Acúmulo de gordura evidente.",
                    image: CorpoMuitoGordinha,
                    title: "Muito gordinho(a)",
                    desc: "Acúmulo de gordura evidente.",
                  },
                ].map((option) => {
                  return (
                    <button
                      key={option.value}
                      onClick={() => handleOptionClick("tipo_fisico", option.value)}
                      className="w-full border-2 border-[#e5e5e5] rounded-xl p-4 flex items-center gap-3 hover:border-[#4f6e2c] hover:bg-[#f5f9f1] transition-all text-left"
                    >
                      <Image
                        src={option.image || "/placeholder.svg"}
                        alt={option.title}
                        width={40}
                        height={40}
                        className="flex-shrink-0 rounded-lg"
                      />

                      <div>
                        <div className="font-semibold">{option.title}</div>
                        <div className="text-sm text-[#555] mt-1">{option.desc}</div>
                      </div>
                    </button>
                  )
                })}
              </div>
            </QuizStep>
          )}

          {currentStep === 3 && (
            <QuizStep
              title="O que você pode esperar:"
              subtitle="Seu plano chega pronto no app PlanA. É só abrir no celular e seguir."
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <AppDemoShowcase />

              <ul className="mt-5 grid gap-2 px-1 md:grid-cols-3 md:gap-3 md:px-0">
                {[
                  "Cardápio feito para o seu perfil, com horários",
                  "Opção de troca nas refeições, para não enjoar",
                  "Receitas práticas e plano em PDF para baixar",
                ].map((benefit) => (
                  <li
                    key={benefit}
                    className="flex items-center gap-3 text-[15px] font-medium text-[#2f4a18] md:rounded-xl md:border-2 md:border-[#e5f3dd] md:bg-gradient-to-br md:from-[#eef6e8] md:to-white md:p-3.5"
                  >
                    <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-[#4f6e2c] text-white">
                      <Check className="h-3.5 w-3.5" strokeWidth={3} />
                    </span>
                    {benefit}
                  </li>
                ))}
              </ul>
            </QuizStep>
          )}

          {currentStep === 4 && (
            <QuizStep
              title="Como o seu peso costuma se comportar ao longo do tempo?"
              image={PesoMedida}
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-3">
                {[
                  {
                    value: "Dificuldade para ganhar peso/massa",
                    label: "Tenho dificuldade para ganhar peso ou massa muscular.",
                    icon: Dumbbell,
                  },
                  {
                    value: "Oscila com facilidade",
                    label: "Meu peso oscila com facilidade — perco e ganho rapidamente.",
                    icon: Scale,
                  },
                  {
                    value: "Ganho com facilidade",
                    label: "Tendo a ganhar peso com facilidade e demoro mais para eliminar.",
                    icon: Donut,
                  },
                ].map((option) => {
                  const IconComponent = option.icon
                  return (
                    <button
                      key={option.value}
                      onClick={() => handleOptionClick("peso_comportamento", option.value)}
                      className="w-full border-2 border-[#e5e5e5] rounded-xl p-4 flex items-center gap-3 hover:border-[#4f6e2c] hover:bg-[#f5f9f1] transition-all text-left"
                    >
                      <IconComponent className="w-6 h-6 text-[#4f6e2c] flex-shrink-0" />
                      <span className="text-base">{option.label}</span>
                    </button>
                  )
                })}
              </div>
            </QuizStep>
          )}

          {/* Step 6 - Informative (was Step 5) */}
          {currentStep === 5 && (
            <QuizStep
              title="Prepare-se para alcançar a sua melhor versão!"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="flex justify-center items-center mb-6">
                <Image src={Fogo || "/placeholder.svg"} alt="" />
              </div>

              <div className="flex flex-wrap gap-2 mb-4">
                <span className="inline-flex items-center gap-2 bg-[#eef6e8] text-[#2f4a18] rounded-full px-3 py-2 text-sm font-semibold">
                  <CheckCircle className="w-6 h-6" /> Sem jejum forçado
                </span>
                <span className="inline-flex items-center gap-2 bg-[#eef6e8] text-[#2f4a18] rounded-full px-3 py-2 text-sm font-semibold">
                  <CheckCircle className="w-6 h-6" /> Sem dietas radicais
                </span>
                <span className="inline-flex items-center gap-2 bg-[#eef6e8] text-[#2f4a18] rounded-full px-3 py-2 text-sm font-semibold">
                  <CheckCircle className="w-6 h-6" /> Sem horas na academia
                </span>
              </div>
              <div className="border-l-4 border-[#4f6e2c] bg-[#f7fbf3] p-4 rounded-lg flex items-start gap-2">
                <CheckCircle className="w-5 h-5 text-[#4f6e2c] flex-shrink-0 mt-0.5" />
                <span>
                  Um plano alimentar prático, realista e totalmente <strong>personalizado</strong> para você.
                </span>
              </div>
            </QuizStep>
          )}

          {/* Steps 7-11 - Meal Times (was Steps 6-10) */}
          {/* Step 7 - Breakfast Food Preferences */}
          {currentStep === 6 && (
            <QuizStep
              title="O que você quer comer no café da manhã?"
              image={CafeManha}
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-3">
                {[
                  { value: "Pão francês", label: "Pão francês" },
                  { value: "Pão de forma integral", label: "Pão de forma integral" },
                  { value: "Ovo", label: "Ovo" },
                  { value: "Requeijão", label: "Requeijão" },
                  { value: "Café", label: "Café" },
                  { value: "Café com leite", label: "Café com leite" },
                  { value: "Não quero fazer café da manhã", label: "Não quero fazer café da manhã" },
                ].map((option) => {
                  const isSelected = answers.breakfast_foods?.includes(option.value)
                  return (
                    <button
                      key={option.value}
                      onClick={() => {
                        const currentSelection = answers.breakfast_foods || []
                        const newSelection = isSelected
                          ? currentSelection.filter((item: string) => item !== option.value)
                          : [...currentSelection, option.value]
                        setAnswers({ ...answers, breakfast_foods: newSelection })
                      }}
                      className={`w-full border-2 rounded-xl p-4 flex items-center gap-3 transition-all text-left ${
                        isSelected
                          ? "border-[#4f6e2c] bg-[#f5f9f1]"
                          : "border-[#e5e5e5] hover:border-[#4f6e2c] hover:bg-[#f5f9f1]"
                      }`}
                    >
                      <div
                        className={`w-6 h-6 rounded border-2 flex items-center justify-center flex-shrink-0 ${
                          isSelected ? "bg-[#4f6e2c] border-[#4f6e2c]" : "border-[#e5e5e5]"
                        }`}
                      >
                        {isSelected && <Check className="w-4 h-4 text-white" />}
                      </div>
                      <span className="text-base">{option.label}</span>
                    </button>
                  )
                })}
              </div>
              <div className="mt-4 bg-[#fff8e6] border border-[#f1dfa9] text-[#6a5414] p-3 rounded-lg text-sm flex items-start gap-2">
                <CheckCircle className="w-6 h-6 flex-shrink-0 mt-0.5" />
                <span>Dica: se marcar "Não quero fazer café da manhã", deixe os demais desmarcados.</span>
              </div>
            </QuizStep>
          )}

          {currentStep === 7 && (
            <QuizStep
              title="O que você quer comer no almoço?"
              image={Almoco}
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-3">
                {[
                  { value: "Carne de frango", label: "Carne de frango" },
                  { value: "Carne de peixe", label: "Carne de Peixe" },
                  { value: "Carne de porco", label: "Carne de porco" },
                  { value: "Carne de boi", label: "Carne de boi" },
                  { value: "Com Feijão", label: "Com Feijão" },
                  { value: "Sem Feijão", label: "Sem feijão" },
                  { value: "Não quero fazer almoço", label: "Não quero fazer almoço" },
                ].map((option) => {
                  const isSelected = answers.almoco?.includes(option.value)
                  return (
                    <button
                      key={option.value}
                      onClick={() => {
                        const currentSelections = answers.almoco || []
                        const newSelections = isSelected
                          ? currentSelections.filter((v: string) => v !== option.value)
                          : [...currentSelections, option.value]
                        setAnswers({ ...answers, almoco: newSelections })
                      }}
                      className={`w-full border-2 rounded-xl p-4 flex items-center gap-3 transition-all text-left ${
                        isSelected
                          ? "border-[#4f6e2c] bg-[#f5f9f1]"
                          : "border-[#e5e5e5] hover:border-[#4f6e2c] hover:bg-[#f5f9f1]"
                      }`}
                    >
                      <div
                        className={`w-5 h-5 rounded border-2 flex items-center justify-center flex-shrink-0 ${
                          isSelected ? "bg-[#4f6e2c] border-[#4f6e2c]" : "border-[#4f6e2c]"
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3 text-white" />}
                      </div>
                      <span className="text-base">{option.label}</span>
                    </button>
                  )
                })}
              </div>
              <div className="mt-4 bg-[#fff8e6] border border-[#f1dfa9] text-[#6a5414] p-3 rounded-lg text-sm flex items-start gap-2">
                <CheckCircle className="w-6 h-6 flex-shrink-0 mt-0.5" />
                <span>Dica: se marcar "Não quero fazer almoço", deixe os demais desmarcados.</span>
              </div>
            </QuizStep>
          )}

          {currentStep === 8 && (
            <QuizStep
              title="O que você quer comer no lanche da tarde?"
              image={CafeTarde}
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-3">
                {[
                  { value: "Fruta", label: "Fruta" },
                  { value: "Crepioca", label: "Crepioca" },
                  { value: "Pão", label: "Pão" },
                  { value: "Vitamina", label: "Vitamina" },
                  { value: "Whey Protein", label: "Whey Protein" },
                  { value: "Bolo de caneca", label: "Bolo de caneca" },
                  { value: "Não quero fazer lanche da tarde", label: "Não quero fazer lanche da tarde" },
                ].map((option) => {
                  const isSelected = answers.lanche_tarde?.includes(option.value)
                  return (
                    <button
                      key={option.value}
                      onClick={() => {
                        const currentSelections = answers.lanche_tarde || []
                        const newSelections = isSelected
                          ? currentSelections.filter((item: string) => item !== option.value)
                          : [...currentSelections, option.value]
                        setAnswers({ ...answers, lanche_tarde: newSelections })
                      }}
                      className={`w-full border-2 rounded-xl p-4 flex items-center gap-3 transition-all text-left ${
                        isSelected
                          ? "border-[#4f6e2c] bg-[#f5f9f1]"
                          : "border-[#e5e5e5] hover:border-[#4f6e2c] hover:bg-[#f5f9f1]"
                      }`}
                    >
                      <div
                        className={`w-5 h-5 rounded border-2 flex items-center justify-center flex-shrink-0 ${
                          isSelected ? "bg-[#4f6e2c] border-[#4f6e2c]" : "border-gray-300"
                        }`}
                      >
                        {isSelected && <Check className="w-3 h-3 text-white" />}
                      </div>
                      <span className="text-base">{option.label}</span>
                    </button>
                  )
                })}
              </div>
              <div className="mt-4 bg-[#fff8e6] border border-[#f1dfa9] text-[#6a5414] p-3 rounded-lg text-sm flex items-start gap-2">
                <CheckCircle className="w-6 h-6 flex-shrink-0 mt-0.5" />
                <span>Dica: se marcar "Não quero fazer lanche da tarde", deixe os demais desmarcados.</span>
              </div>
            </QuizStep>
          )}

          {/* Step 9 - Dinner (Updated) */}
          {currentStep === 9 && (
            <QuizStep
              title="O que você quer comer no jantar?"
              image={Janta}
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-3">
                {[
                  "Hamburguer",
                  "Macarrão",
                  "Mingau",
                  "Sopa",
                  "Batata doce",
                  "Batata inglesa",
                  "Não quero fazer janta",
                ].map((option) => {
                  const isSelected = answers.jantar?.includes(option) || false
                  return (
                    <button
                      key={option}
                      onClick={() => {
                        const currentSelections = answers.jantar || []
                        const newSelections = isSelected
                          ? currentSelections.filter((item: string) => item !== option)
                          : [...currentSelections, option]
                        handleMultipleChoice("jantar", newSelections)
                      }}
                      className={`w-full border-2 rounded-xl p-4 flex items-center gap-3 transition-all text-left ${
                        isSelected
                          ? "border-[#4f6e2c] bg-[#f5f9f1]"
                          : "border-[#e5e5e5] hover:border-[#4f6e2c] hover:bg-[#f5f9f1]"
                      }`}
                    >
                      <div
                        className={`w-6 h-6 rounded border-2 flex items-center justify-center flex-shrink-0 ${
                          isSelected ? "border-[#4f6e2c] bg-[#4f6e2c]" : "border-gray-300"
                        }`}
                      >
                        {isSelected && <Check className="w-4 h-4 text-white" />}
                      </div>
                      <span className="text-base">{option}</span>
                    </button>
                  )
                })}
              </div>
              <div className="mt-4 bg-[#fff8e6] border border-[#f1dfa9] text-[#6a5414] p-3 rounded-lg text-sm flex items-start gap-2">
                <CheckCircle className="w-6 h-6 flex-shrink-0 mt-0.5" />
                <span>Dica: se marcar "Não quero fazer janta", deixe os demais desmarcados.</span>
              </div>
            </QuizStep>
          )}

          {currentStep === 10 && (
            <QuizStep
              title="Você quer ter uma opção de sobremesa no seu plano alimentar?"
              image={Sobremesa}
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-3">
                {[
                  { value: "Sim", label: "Sim, com certeza!", icon: IceCream },
                  { value: "Não", label: "Não, prefiro evitar.", icon: Apple },
                ].map((option) => {
                  const IconComponent = option.icon
                  return (
                    <button
                      key={option.value}
                      onClick={() => handleOptionClick("sobremesa", option.value)}
                      className="w-full border-2 border-[#e5e5e5] rounded-xl p-4 flex items-center gap-3 hover:border-[#4f6e2c] hover:bg-[#f5f9f1] transition-all text-left"
                    >
                      <IconComponent className="w-6 h-6 text-[#4f6e2c] flex-shrink-0" />
                      <span className="text-base">{option.label}</span>
                    </button>
                  )
                })}
              </div>
            </QuizStep>
          )}

          {/* Step 11 - Foods Info (was Step 10) */}
          {currentStep === 11 && (
            <QuizStep
              title="Equilíbrio sem culpa"
              image={PessoaComendo}
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="border-l-4 border-[#4f6e2c] bg-[#f7fbf3] p-4 rounded-lg flex items-start gap-2">
                <CheckCircle className="w-5 h-5 text-[#4f6e2c] flex-shrink-0 mt-0.5" />
                <span>
                  Uma alimentação saudável comporta escolhas flexíveis. Pois não existe alimento proibido, existe
                  contexto, quantidade e frequência
                </span>
              </div>
            </QuizStep>
          )}

          {/* Step 12 - Daily Routine (was Step 11) */}
          {currentStep === 12 && (
            <QuizStep
              title="Como você descreveria sua rotina durante o dia?"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-3">
                {[
                  {
                    value: "Passo a maior parte do tempo sentado(a)",
                    label: "Passo a maior parte do tempo sentado(a)",
                    icon: Armchair,
                  },
                  {
                    value: "Pausas ativas ou movimento ocasional",
                    label: "Pausas ativas ou movimento ocasional",
                    icon: Activity,
                  },
                  {
                    value: "Em pé ou em movimento quase todo o dia",
                    label: "Em pé ou em movimento quase todo o dia",
                    icon: Footprints,
                  },
                ].map((option) => {
                  const IconComponent = option.icon
                  return (
                    <button
                      key={option.value}
                      onClick={() => handleOptionClick("rotina_dia", option.value)}
                      className="w-full border-2 border-[#e5e5e5] rounded-xl p-4 flex items-center gap-3 hover:border-[#4f6e2c] hover:bg-[#f5f9f1] transition-all text-left"
                    >
                      <IconComponent className="w-10 h-10 text-[#4f6e2c] flex-shrink-0" />
                      <span className="text-base">{option.label}</span>
                    </button>
                  )
                })}
              </div>
            </QuizStep>
          )}

          {/* Step 13 - Sleep (was Step 12) */}
          {currentStep === 13 && (
            <QuizStep
              title="Quantas horas você costuma dormir por noite?"
              video={{ src: "/videos/contar-carneirinho.mp4", poster: CarneirinhoPoster }}
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-3">
                {[
                  { value: "Menos de 5 horas", label: "Menos de 5 horas", icon: Clock },
                  { value: "5–6 horas", label: "5–6 horas", icon: Clock },
                  { value: "7–8 horas", label: "7–8 horas", icon: Clock },
                  { value: "Mais de 8 horas", label: "Mais de 8 horas", icon: Clock },
                ].map((option) => {
                  const IconComponent = option.icon
                  return (
                    <button
                      key={option.value}
                      onClick={() => handleOptionClick("sono", option.value)}
                      className="w-full border-2 border-[#e5e5e5] rounded-xl p-4 flex items-center gap-3 hover:border-[#4f6e2c] hover:bg-[#f5f9f1] transition-all text-left"
                    >
                      <IconComponent className="w-6 h-6 text-[#4f6e2c] flex-shrink-0" />
                      <span className="text-base">{option.label}</span>
                    </button>
                  )
                })}
              </div>
            </QuizStep>
          )}

          {/* Step 14 - Water (was Step 13) */}
          {currentStep === 14 && (
            <QuizStep
              title="Qual é a sua média de consumo de água por dia?"
              image={Agua}
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-3">
                {[
                  { value: "Quase não bebo água", label: "Quase não bebo água", icon: X },
                  {
                    value: "Aproximadamente 2 copos (500 ml)",
                    label: "Aproximadamente 2 copos (500 ml)",
                    icon: GlassWater,
                  },
                  { value: "2–6 copos (0,5–1,5 L)", label: "2–6 copos (0,5–1,5 L)", icon: Droplet },
                  { value: "Mais de 6 copos", label: "Mais de 6 copos", icon: GlassWater },
                ].map((option) => {
                  const IconComponent = option.icon
                  return (
                    <button
                      key={option.value}
                      onClick={() => handleOptionClick("agua", option.value)}
                      className="w-full border-2 border-[#e5e5e5] rounded-xl p-4 flex items-center gap-3 hover:border-[#4f6e2c] hover:bg-[#f5f9f1] transition-all text-left"
                    >
                      <IconComponent className="w-6 h-6 text-[#4f6e2c] flex-shrink-0" />
                      <span className="text-base">{option.label}</span>
                    </button>
                  )
                })}
              </div>
            </QuizStep>
          )}

          {/* Step 15 - Habits (was Step 14) */}
          {currentStep === 15 && (
            <QuizStep
              title="Você se identifica com algum desses hábitos alimentares? 🤦🏾‍♀️"
              subtitle="(selecione os que se aplicam)"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
              showNextButton
            >
              <div className="space-y-3">
                {[
                  { value: "Como de madrugada", label: "Como de madrugada", icon: Moon },
                  { value: "Como por emoção/ansiedade/tédio", label: "Como por emoção/ansiedade/tédio", icon: Heart },
                  { value: "Dificuldade em resistir a doces", label: "Dificuldade em resistir a doces", icon: Candy },
                  { value: "Exagero nos fins de semana", label: "Exagero nos fins de semana", icon: Calendar },
                  { value: "Nenhum desses", label: "Nenhum desses", icon: CheckCircle },
                ].map((option) => {
                  const IconComponent = option.icon
                  return (
                    <label
                      key={option.value}
                      className="w-full border-2 border-[#e5e5e5] rounded-xl p-4 flex items-center gap-3 hover:border-[#4f6e2c] hover:bg-[#f5f9f1] transition-all cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={answers.habitos?.includes(option.value) || false}
                        onChange={(e) => {
                          const current = answers.habitos || []
                          if (e.target.checked) {
                            updateAnswer("habitos", [...current, option.value])
                          } else {
                            updateAnswer(
                              "habitos",
                              current.filter((v: string) => v !== option.value),
                            )
                          }
                        }}
                        className="w-5 h-5 accent-[#4f6e2c]"
                      />
                      <IconComponent className="w-10 h-10 text-[#4f6e2c] flex-shrink-0" />
                      <span className="text-base">{option.label}</span>
                    </label>
                  )
                })}
              </div>
              <div className="mt-4 bg-[#fff8e6] border border-[#f1dfa9] text-[#6a5414] p-3 rounded-lg text-sm flex items-start gap-2">
                <CheckCircle className="w-6 h-6 flex-shrink-0 mt-0.5" />
                <span>Dica: se marcar "Nenhum desses", deixe os demais desmarcados.</span>
              </div>
            </QuizStep>
          )}

          {/* Step 16 - Health Benefits Info (was Motivation question) */}
          {currentStep === 16 && (
            <QuizStep
              title="Veja os resultados que você poderá perceber rapidamente na sua saúde e bem-estar:"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <BeforeAfterCarousel results={BEFORE_AFTER_RESULTS} />

              <p className="mt-8 mb-3 font-semibold text-[#2f4a18]">Além do corpo, você pode sentir:</p>
              <div className="space-y-3">
                {[
                  {
                    label: "Melhorar disposição e saúde no geral",
                    icon: Heart,
                  },
                  {
                    label: "Aumentar autoconfiança e autoestima",
                    icon: Sparkles,
                  },
                  {
                    label: "Voltar a usar roupas que gosto",
                    icon: Shirt,
                  },
                  {
                    label: "Controle de patologias como diabetes, hipertensão, colesterol alto",
                    icon: Activity,
                  },
                ].map((item, index) => {
                  const IconComponent = item.icon
                  return (
                    <div
                      key={index}
                      className="bg-gradient-to-br from-[#f5f9f1] to-white rounded-xl p-4 border border-[#e5e5e5]"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-gradient-to-br from-[#4f6e2c] to-[#6a8f3a] flex items-center justify-center flex-shrink-0">
                          <IconComponent className="w-5 h-5 text-white" />
                        </div>
                        <span className="text-[15px] text-gray-700 leading-snug">{item.label}</span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </QuizStep>
          )}

          {/* Step 17 - Nutritionist Introduction */}
          {currentStep === 17 && (
            <QuizStep
              title="Conheça sua nutricionista"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <div className="space-y-6">
                {/* Nutritionist Photo */}
                <Image
                  src={Nutri}
                  alt="Nutricionista Tâmili Valle"
                  width={400}
                  height={533}
                  sizes="(max-width: 448px) 100vw, 400px"
                  placeholder="blur"
                  className="mx-auto w-full max-w-[400px] aspect-[3/4] object-cover object-top"
                />

                {/* Nutritionist Info */}
                <div className="space-y-4 text-center">
                  <h3 className="text-xl font-semibold text-[#4f6e2c]">Dra. Tâmili Valle</h3>
                  <p className="text-sm text-gray-600">CRN 18263</p>
                </div>

                {/* About Sections */}
                <div className="space-y-4">
                  <div className="bg-gradient-to-br from-[#f5f9f1] to-white rounded-xl p-5 border border-[#e5e5e5]">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-[#4f6e2c] flex items-center justify-center flex-shrink-0">
                        <Award className="w-5 h-5 text-white" />
                      </div>
                      <div>
                        <p className="text-md text-gray-600">
                          Nutricionista clinica com foco em saude - performance - estética
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="bg-gradient-to-br from-[#f5f9f1] to-white rounded-xl p-5 border border-[#e5e5e5]">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-[#4f6e2c] flex items-center justify-center flex-shrink-0">
                        <Heart className="w-5 h-5 text-white" />
                      </div>
                      <div>
                        <p className="text-md text-gray-600">
                          Atuação focada em emagrecimento saudável, hipertrofia e definição
                        </p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="bg-[#4f6e2c]/10 rounded-xl p-4 text-center">
                  <p className="text-sm text-gray-700">
                    Sou eu que leio suas respostas e monto seu plano. Nada de cardápio pronto: cada refeição é pensada
                    para a sua rotina.
                  </p>
                </div>

                {/* Prints de depoimentos (lib/quiz/testimonials.ts) */}
                <div className="pt-2">
                  <h3 className="text-lg font-bold text-[#2f4a18] text-center">O que minhas pacientes me contam</h3>
                  <p className="text-sm text-gray-600 text-center mt-1 mb-4">
                    Mensagens recebidas pelo WhatsApp e pelo Instagram
                  </p>
                  <TestimonialPrints prints={NUTRI_PRINTS} />
                </div>
              </div>
            </QuizStep>
          )}

          {/* Step 18 - Height (was Step 17) */}
          {currentStep === 18 && (
            <QuizStep
              title="Qual é a sua altura (em centímetros)?"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
              showNextButton
            >
              <HeightPicker value={answers.altura_cm || 170} onChange={(value) => updateAnswer("altura_cm", value)} />
              <div className="mt-4 bg-[#fff8e6] border border-[#f1dfa9] text-[#6a5414] p-3 rounded-lg text-sm flex items-start gap-2">
                <Ruler className="w-6 h-6 flex-shrink-0 mt-0.5" />
                <span>Essa informação é fundamental para calcular seu plano.</span>
              </div>
            </QuizStep>
          )}

          {/* Step 19 - Weight (was Step 18) */}
          {currentStep === 19 && (
            <QuizStep
              title="Informe seu peso atual (em kg):"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
              showNextButton
            >
              <WeightPicker value={answers.peso_kg || 70} onChange={(value) => updateAnswer("peso_kg", value)} />
            </QuizStep>
          )}

          {/* Step 20 - Goal Weight (was Step 19) */}
          {currentStep === 20 && (
            <QuizStep
              title="Qual é a sua meta de peso?"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
              showNextButton
            >
              <WeightPicker
                value={answers.meta_peso_30d || (answers.peso_kg ? Number.parseFloat(answers.peso_kg) - 5 : 65)}
                onChange={(value) => updateAnswer("meta_peso_30d", value)}
              />
              <div className="mt-4 bg-[#fff8e6] border border-[#f1dfa9] text-[#6a5414] p-3 rounded-lg text-sm">
                Seja realista — ajustaremos o plano alimentar com base nessa meta.
              </div>
            </QuizStep>
          )}

          {/* Step 21 - BMI Display (was Step 20) */}
          {currentStep === 21 && (
            <QuizStep
              title="Aqui está o seu perfil de bem-estar"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <BMIDisplay
                height={Number.parseFloat(answers.altura_cm) || 170}
                weight={Number.parseFloat(answers.peso_kg) || 70}
              />
              <ul className="mt-4 space-y-2 text-[#555]">
                <li className="flex items-start gap-2">
                  <Check className="w-6 h-6 text-[#4f6e2c] flex-shrink-0 mt-0.5" />
                  <span>Menor risco de doenças crônicas (diabetes, hipertensão e cardíacas).</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-6 h-6 text-[#4f6e2c] flex-shrink-0 mt-0.5" />
                  <span>Melhor controle de colesterol e pressão arterial.</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="w-6 h-6 text-[#4f6e2c] flex-shrink-0 mt-0.5" />
                  <span>Mais qualidade de vida e disposição.</span>
                </li>
              </ul>
            </QuizStep>
          )}

          {/* Step 22 - Prediction (was Step 21) */}
          {currentStep === 22 && (
            <QuizStep
              title="Rumo ao seu objetivo!"
              onNext={handleNext}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
            >
              <WeightLossChart
                currentWeight={Number.parseFloat(answers.peso_kg) || 70}
                goalWeight={Number.parseFloat(answers.meta_peso_30d) || 65}
              />

              <p className="mt-6 mb-4">
                Plano alimentar de Emagrecimento quase pronto! De acordo com as suas respostas, você está pronto(a) para
                alcançar resultados consistentes.
              </p>
            </QuizStep>
          )}

          {/* Step 23 - Email (was Step 22) */}
          {currentStep === 23 && (
            <QuizStep
              title="Digite seu e-mail para receber seu plano alimentar personalizado:"
              onNext={handleContinue}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
              showNextButton
            >
              <input
                ref={emailInputRef}
                type="email"
                value={answers.email || ""}
                onChange={(e) => updateAnswer("email", e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    handleContinue()
                  }
                }}
                placeholder="seuemail@exemplo.com"
                className="w-full p-3 border border-[#e5e5e5] rounded-lg text-base"
              />
            </QuizStep>
          )}

          {/* Step 24 - Phone (was Step 23) */}
          {currentStep === 24 && (
            <QuizStep
              title="Informe seu número de WhatsApp:"
              onNext={handleContinue}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
              showNextButton
            >
              <PhoneInput
                value={answers.whatsapp || ""}
                onChange={(value) => updateAnswer("whatsapp", value)}
                onEnter={handleContinue}
              />
              <div className="mt-4 bg-[#fff8e6] border border-[#f1dfa9] text-[#6a5414] p-3 rounded-lg text-sm flex items-start gap-2">
                <Smartphone className="w-6 h-6 flex-shrink-0 mt-0.5" />
                <span>Inclua o DDD antes do número.</span>
              </div>
            </QuizStep>
          )}

          {/* Step 25 - Name (was Step 24) */}
          {currentStep === 25 && (
            <QuizStep
              title="Qual seu nome?"
              subtitle="(nome completo)"
              onNext={handleContinue}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
              showNextButton
            >
              <input
                ref={nameInputRef}
                type="text"
                value={answers.nome_completo || ""}
                onChange={(e) => updateAnswer("nome_completo", e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    handleContinue()
                  }
                }}
                placeholder="Digite seu nome completo"
                className="w-full p-3 border border-[#e5e5e5] rounded-lg text-base"
              />
            </QuizStep>
          )}

          {/* Step 26 - CPF (was Step 25) */}
          {currentStep === 26 && (
            <QuizStep
              title="Informe seu CPF:"
              onNext={handleContinue}
              onPrev={prevStep}
              canGoBack={currentStep > 0}
              showNextButton
            >
              <CpfInput
                value={answers.cpf || ""}
                onChange={(value) => updateAnswer("cpf", value)}
                onEnter={handleContinue}
              />
              <div className="mt-4 bg-[#fff8e6] border border-[#f1dfa9] text-[#6a5414] p-3 rounded-lg text-sm flex items-start gap-2">
                <Lock className="w-6 h-6 flex-shrink-0 mt-0.5" />
                <span>Seus dados estão seguros e protegidos.</span>
              </div>
            </QuizStep>
          )}

          {/* Step 27 - Loading (was Step 26) */}
          {currentStep === 27 && <LoadingScreen onComplete={nextStep} onGoBack={prevStep} answers={answers} />}

          {/* Step 28 - Final Payment */}
          {currentStep === 28 && (
            <QuizStep
              title={`${answers.nome_completo?.split(" ")[0] || ""} a nutri vai preparar seu plano alimentar exclusivo!`}
              onPrev={prevStep}
              canGoBack={currentStep > 0 && !isSubmitting}
            >
              <p className="mb-4 text-base md:text-lg leading-relaxed">
                {answers.nome_completo?.split(" ")[0] || "Você"}, a nutri vai preparar seu plano alimentar para alcançar{" "}
                <strong className="text-[#4f6e2c]">{answers.meta_peso_30d || "sua melhor versão"} kg.</strong>
                Ele é flexível, leve e sem restrições extremas — ajustado à sua rotina.
              </p>

              <div className="space-y-3 mb-6">
                <div className="bg-gradient-to-br from-[#eef6e8] to-[#f7fbf3] border-2 border-[#4f6e2c] p-5 md:p-6 rounded-xl shadow-sm">
                  <p className="font-bold text-[#2f4a18] mb-4 flex items-center gap-2 text-lg">
                    <Sparkles className="w-6 h-6" />O que você receberá:
                  </p>
                  <ul className="text-base text-[#2f4a18] space-y-3">
                    <li className="flex items-start gap-3">
                      <Check className="w-6 h-6 flex-shrink-0 mt-0.5 text-[#4f6e2c]" />
                      <span>Plano alimentar completo para 30 dias</span>
                    </li>
                    <li className="flex items-start gap-3">
                      <Check className="w-6 h-6 flex-shrink-0 mt-0.5 text-[#4f6e2c]" />
                      <span>Plano montado pela Dra. Tâmili (CRN 18263), a partir das suas respostas</span>
                    </li>
                    <li className="flex items-start gap-3">
                      <Check className="w-6 h-6 flex-shrink-0 mt-0.5 text-[#4f6e2c]" />
                      <span>Acesso ao aplicativo</span>
                    </li>
                  </ul>
                </div>

                <div className="bg-white border-2 border-[#e5f3dd] p-5 md:p-6 rounded-xl">
                  <p className="font-bold text-[#2f4a18] mb-4 text-lg">Como funciona depois do pagamento</p>
                  <ol className="text-base text-[#2f4a18] space-y-3">
                    {[
                      "Você confirma o pagamento",
                      "Eu leio suas respostas, uma a uma",
                      "Em até 2 horas úteis, seu plano chega no WhatsApp, com acesso ao app",
                    ].map((text, i) => (
                      <li key={i} className="flex items-start gap-3">
                        <span
                          aria-hidden="true"
                          className="w-7 h-7 flex-shrink-0 rounded-full bg-[#4f6e2c] text-white text-sm font-bold flex items-center justify-center"
                        >
                          {i + 1}
                        </span>
                        <span className="pt-0.5">{text}</span>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="overflow-hidden bg-gradient-to-b from-[#fffbf0] to-white border-2 border-[#bb951c] rounded-xl text-center shadow-md">
                  <div className="flex items-center justify-center gap-2 bg-gradient-to-r from-[#a8841a] via-[#d4ab45] to-[#a8841a] text-white py-2.5 px-4">
                    <Gift className="w-5 h-5 md:w-6 md:h-6 flex-shrink-0" aria-hidden="true" />
                    <span className="font-extrabold uppercase tracking-wider text-sm md:text-base">
                      {offer.fromPrice || offer.discountPercent ? "Condição especial" : "Investimento único"}
                    </span>
                  </div>

                  <div className="px-5 pt-4 pb-5 md:px-6">
                    {offer.fromPrice && (
                      <p className="text-base md:text-lg text-[#8a8a8a]">
                        De{" "}
                        <span className="line-through decoration-[#c0392b] decoration-2">{offer.fromPrice}</span>
                      </p>
                    )}

                    <p className="flex items-baseline justify-center gap-2 text-[#2f4a18]">
                      {offer.fromPrice && <span className="text-lg md:text-xl font-semibold">Por</span>}
                      <span className="text-5xl md:text-6xl font-extrabold text-[#4f6e2c] tracking-tight">
                        {offer.price}
                      </span>
                    </p>

                    {offer.discountPercent && (
                      <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#4f6e2c] text-white px-4 py-1.5 text-sm md:text-base font-bold shadow-sm">
                        <Tag className="w-4 h-4" aria-hidden="true" />
                        Desconto de {offer.discountPercent}%
                      </span>
                    )}

                    <p className="mt-3 text-sm text-[#6a5414]">
                      Pagamento único · equivale a <strong>{offer.perDay} por dia</strong>
                    </p>
                  </div>
                </div>

                <div
                  role="note"
                  className="flex items-center gap-4 md:gap-5 bg-gradient-to-br from-[#161c2d] to-[#0d111c] border-2 border-[#d4ab45] p-4 md:p-5 rounded-xl shadow-lg"
                >
                  <GuaranteeSeal className="flex-shrink-0 w-24 h-24 md:w-28 md:h-28 drop-shadow-[0_4px_8px_rgba(0,0,0,0.45)]" />
                  <div className="text-left">
                    <p className="font-extrabold text-[#f3d57a] text-lg md:text-xl leading-tight">Garantia de 7 dias</p>
                    <p className="text-sm md:text-base text-[#e8e4d8] leading-snug mt-1.5">
                      Se não gostar, devolvemos seu dinheiro.
                    </p>
                  </div>
                </div>
              </div>

              {submitError && (
                <div className="mb-4 bg-red-50 border-2 border-red-200 text-red-700 p-4 rounded-lg text-sm md:text-base flex items-start gap-3 animate-fade-in">
                  <AlertTriangle className="w-6 h-6 flex-shrink-0 mt-0.5" />
                  <span>{submitError}</span>
                </div>
              )}

              <button
                onClick={handleFinalRedirect}
                disabled={isSubmitting || isRedirecting}
                className="w-full bg-[#4f6e2c] text-white font-bold py-5 px-6 rounded-xl hover:brightness-90 transition-all disabled:opacity-50 disabled:cursor-not-allowed text-lg md:text-xl flex items-center justify-center gap-3 shadow-lg hover:shadow-xl active:scale-95 min-h-[60px]"
              >
                {isSubmitting || isRedirecting ? (
                  <>
                    <Loader className="w-6 h-6 animate-spin" />
                    Processando...
                  </>
                ) : (
                  <>
                    <Lock className="w-6 h-6" />
                    Garantir Meu Plano Alimentar Agora
                  </>
                )}
              </button>

              <p className="text-xs md:text-sm text-center text-[#888] mt-4 leading-relaxed">
                🔒 Você será redirecionado para a página de pagamento seguro
              </p>
            </QuizStep>
          )}
        </div>
      </div>
    </div>
  )
}
