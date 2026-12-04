import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, useNavigate } from 'react-router';
import { App } from './App';
import { setUnauthorizedHandler } from './lib/api';
import { queryClient } from './lib/query';
import './index.css';

function SessionRedirect() {
  const navigate = useNavigate();
  useEffect(
    () => setUnauthorizedHandler(() => navigate('/login', { replace: true })),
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
        <SessionRedirect />
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
