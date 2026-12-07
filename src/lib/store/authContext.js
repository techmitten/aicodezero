import { createContext, useContext } from 'react';

export const FALLBACK_AUTH = {
  enabled: false,
  isLoaded: true,
  isSignedIn: false,
  userId: null,
  userName: '',
  getToken: async () => null,
  openSignIn: () => {},
  openSignUp: () => {},
  signOut: async () => {},
};

export const StoreAuthContext = createContext(FALLBACK_AUTH);

export const useStoreAuth = () => useContext(StoreAuthContext);
