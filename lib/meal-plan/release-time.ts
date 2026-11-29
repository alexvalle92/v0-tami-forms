import { addDaysISO } from "@/lib/time"

const SAO_PAULO_OFFSET_MS = 3 * 60 * 60_000

function minuteOfDay(hhmm: string): number {
  const [hours, minutes] = hhmm.split(":").map(Number)
  return hours * 60 + minutes
}

/**
 * Quando o plano deve ser liberado sozinho: `minutes` minutos depois do maior entre o fim do questionário e o
 * pagamento, contados só dentro do horário comercial `start`–`end` (HH:MM, São Paulo, offset fixo -03:00 como em
 * `lib/time.ts`). Base antes do início conta a partir do início do mesmo dia; depois do fim, do início do dia
 * seguinte. O minuto do fim ainda conta como dentro do horário (19:00:30 vale 19:00).
 */
export function autoReleaseAt(d: {
  quizSubmittedAt: Date
  paidAt: Date | null
  minutes: number
  start: string
  end: string
}): Date {
  const base = d.paidAt && d.paidAt > d.quizSubmittedAt ? d.paidAt : d.quizSubmittedAt
  // Relógio de São Paulo lido pelos getters UTC.
  const local = new Date(base.getTime() - SAO_PAULO_OFFSET_MS)
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
  const day = local.toISOString().slice(0, 10)

  let from = base
  if (minute < minuteOfDay(d.start)) from = new Date(`${day}T${d.start}:00-03:00`)
  else if (minute > minuteOfDay(d.end)) from = new Date(`${addDaysISO(day, 1)}T${d.start}:00-03:00`)

  return new Date(from.getTime() + d.minutes * 60_000)
}

/** Horário comercial para as mensagens ao cliente, como "08:00 às 19:00". */
export function formatReleaseHours(start: string, end: string): string {
  return `${start} às ${end}`
}
