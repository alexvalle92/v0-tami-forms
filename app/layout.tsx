import type { Metadata } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import { GoogleAdsTagHead } from '@/components/google-ads-tag-head'
import { MetaPixelHead } from '@/components/meta-pixel-head'
import './globals.css'

const _geist = Geist({ subsets: ['latin'] })
const _geistMono = Geist_Mono({ subsets: ['latin'] })

export const metadata: Metadata = {
  title: 'PlanA - Seu Plano Alimentar Personalizado',
  description: '',
  generator: '',
  other: {
    'facebook-domain-verification': 'yrvtt15485ge0agi33b3jexs6qlayn',
  },
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="pt-BR">
  <head>
    <MetaPixelHead />
    <GoogleAdsTagHead />
  </head>

  <body>
    {children}
  </body>
</html>
  )
}