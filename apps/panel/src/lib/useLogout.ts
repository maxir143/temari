import { useState } from 'react';
import { useNavigate } from 'react-router';
import { command } from './api';
import { queryClient } from './query';

export function useLogout() {
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);

  async function logout() {
    setPending(true);
    try {
      await command('auth.logout', {});
    } catch {
      // An expired session is already logged out on the server.
    } finally {
      await queryClient.clear();
      navigate('/login', { replace: true });
    }
  }

  return { logout, pending };
}
