import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ClerkProvider } from '@clerk/clerk-react'
import { useClerkAppearance } from './hooks/useThemeTokens'

const PUBLISHABLE_KEY = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY

if (!PUBLISHABLE_KEY) {
  throw new Error("Missing Publishable Key")
}

function ThemedClerk({ children }: { children: React.ReactNode }) {
  const appearance = useClerkAppearance()
  return (
    <ClerkProvider
      publishableKey={PUBLISHABLE_KEY}
      afterSignOutUrl="/"
      appearance={appearance}
      localization={{
        signIn: { start: { title: 'Sign in to SafarLink', subtitle: 'Welcome back. Plan your next trip.' } },
        signUp: { start: { title: 'Create your SafarLink account', subtitle: 'Free to plan and compare trips across Pune.' } },
      }}
    >
      {children}
    </ClerkProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemedClerk>
      <App />
    </ThemedClerk>
  </StrictMode>,
)
