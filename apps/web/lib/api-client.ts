import { createApiClient, createEhmsApi, ApiClientError, isApiClientError } from '@ehms/api-client';
import { useAuthStore } from '@/stores/auth.store';

const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api';

export const apiClient = createApiClient({
  baseUrl: API_BASE_URL,
  withCredentials: true,
  getAccessToken: () => useAuthStore.getState().token,
  onTokensRefreshed: ({ accessToken }) => {
    useAuthStore.getState().setTokens(accessToken);
  },
  onAuthFailure: () => {
    useAuthStore.getState().logout();
    if (typeof window !== 'undefined') {
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
  },
  onPasswordChangeRequired: () => {
    const currentUser = useAuthStore.getState().user;
    if (currentUser && !currentUser.mustChangePassword) {
      const token = useAuthStore.getState().token;
      if (token) {
        useAuthStore.getState().setAuth(
          { ...currentUser, mustChangePassword: true },
          token
        );
      }
    }
    if (typeof window !== 'undefined' && window.location.pathname !== '/change-password') {
      window.location.href = '/change-password';
    }
  },
});

export const api = createEhmsApi(apiClient);

export { ApiClientError, isApiClientError };
export default apiClient;
