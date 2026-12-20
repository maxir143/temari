import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useNavigate } from 'react-router';
import { App } from './App';
import { setAccountMissingHandler } from './lib/api';
import { queryClient } from './lib/query';
import './index.css';

function AccountRedirect() {
  const navigate = useNavigate();
  useEffect(
    () => setAccountMissingHandler(() => navigate('/cuenta', { replace: true })),
    [navigate],
  );
  return null;
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AccountRedirect />
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
