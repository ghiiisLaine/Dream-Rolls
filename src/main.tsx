import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import { isTauriRuntime } from './lib/apiClient.ts';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator && !isTauriRuntime()) {
  registerSW({ immediate: true });
}

createRoot(document.getElementById('root')!).render(<App />);
