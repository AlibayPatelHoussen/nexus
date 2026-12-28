import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MotionConfig } from 'framer-motion'
import { ConfirmProvider } from '@/components/ui/ConfirmDialog'
import AppToaster from '@/components/ui/AppToaster'
import App from './App'
import ErrorBoundary from '@/components/ErrorBoundary'
import { installErrorReporting } from '@/services/clientErrors'
import { useAuthStore } from '@/stores/authStore'
import { registerServiceWorker } from '@/services/pushService'
import { installNativeFeel } from '@/services/nativeFeel'
import { clearOffline } from '@/services/offlineManga'
import { clearOfflineVideos } from '@/services/offlineVideo'
import './index.css'

// Errors nothing caught go to the server's log
installErrorReporting()
// Service worker: push notifications, and the app offline when mangas are kept (offlineManga)
void registerServiceWorker()
// Touch screens: a long press never opens the browser's menus (feels like an installed app)
installNativeFeel()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
})

// Signed out: nothing of that account stays in memory for the next one (its queue, its lists)
useAuthStore.subscribe((state, prev) => {
  if (prev.isAuth && !state.isAuth) { queryClient.clear(); void clearOffline(); void clearOfflineVideos() }
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* Springs everywhere, none when the system asks for reduced motion */}
      <MotionConfig reducedMotion="user">
        <ErrorBoundary full>
          <ConfirmProvider>
            <App />
          </ConfirmProvider>
        </ErrorBoundary>
        <AppToaster />
      </MotionConfig>
    </QueryClientProvider>
  </React.StrictMode>,
)
