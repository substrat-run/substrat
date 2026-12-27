import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@substrat-run/ui/wa/register';
import { appearance } from '@substrat-run/ui/appearance';
import './styles.css';
import { App } from './App';

// Apply the stored or system appearance and start following the system, before React draws.
appearance();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
