import { createContext, useContext } from 'react';

export const FALLBACK_AUTH = {
  enabled: false,
  isLoaded: true,
  isSignedIn: false,
  userId: null,
  userName: '',
  userEmail: '',
  userUsername: '',
  userImageUrl: '',
  hasImage: false,
  userInitials: '',
  createdAt: null,
  getToken: async () => null,
  openSignIn: () => {},
  openSignUp: () => {},
  openUserProfile: () => {},
  signOut: async () => {},
  deleteAccount: async () => {},
};

export const StoreAuthContext = createContext(FALLBACK_AUTH);

export const useStoreAuth = () => useContext(StoreAuthContext);
