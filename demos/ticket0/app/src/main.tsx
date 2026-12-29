import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connect, start } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';
import './tokens.css';
import { api } from './api.js';
import { App } from './App.js';

// What keeps the desk's pages current (#4361 row 8). Without the scope's signals, the reads are asked
// for again every 10 s, the pace the inbox kept before.
start(queryStore(connect(api, { pollEveryMs: 10_000 })));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
