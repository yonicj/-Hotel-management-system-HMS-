import { create } from 'zustand';

export interface AuthUser {
  id: string;
  email: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  role: string;
  permissions: string[];
  hotelId?: string;
  mustChangePassword?: boolean;
}

interface AuthStore {
  user: AuthUser | null;
  token: string | null;
  setAuth: (user: AuthUser, token: string) => void;
  setTokens: (token: string) => void;
  logout: () => void;
}

/**
 * In-memory authentication store:
 * Access tokens are held exclusively in memory and never persisted to localStorage.
 * Refresh tokens travel strictly in httpOnly cookies managed by the API.
 */
export const useAuthStore = create<AuthStore>((set) => ({
  user: null,
  token: null,
  setAuth: (user, token) => {
    set({ user, token });
  },
  setTokens: (token) => {
    set({ token });
  },
  logout: () => {
    set({ user: null, token: null });
  },
}));
