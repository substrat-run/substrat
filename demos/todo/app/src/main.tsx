import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { connect, start } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';
import { api } from './api.js';
import { App } from './App.js';
import './styles.css';

// What keeps the pages current (#4361). The pages themselves say only `useLive` and `act`.
start(queryStore(connect(api)));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
