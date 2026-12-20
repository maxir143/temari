import { useNavigate } from 'react-router';
import { clearStoredAccount } from './api';
import { queryClient } from './query';

export function useLogout() {
  const navigate = useNavigate();

  function logout() {
    clearStoredAccount();
    queryClient.clear();
    navigate('/cuenta', { replace: true });
  }

  return { logout };
}
