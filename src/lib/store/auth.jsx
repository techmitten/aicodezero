/* global __CLERK_PUBLISHABLE_KEY__ */
import { useEffect, useMemo } from 'react';
import { ClerkProvider, useAuth, useClerk, useUser } from '@clerk/react';
import { FALLBACK_AUTH, StoreAuthContext } from './authContext.js';
import { forgetAgentStatus, setAgentAuthProvider } from '../agent.js';

const PUBLISHABLE_KEY = (
  (typeof __CLERK_PUBLISHABLE_KEY__ !== 'undefined' && __CLERK_PUBLISHABLE_KEY__)
  || import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
  || ''
).trim();

function ClerkAuthBridge({ children }) {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { user } = useUser();
  const { openSignIn, openSignUp, signOut } = useClerk();

  useEffect(() => {
    forgetAgentStatus();
    if (!isSignedIn) {
      setAgentAuthProvider(null);
      return undefined;
    }
    setAgentAuthProvider(getToken);
    return () => setAgentAuthProvider(null);
  }, [isSignedIn, userId, getToken]);

  const value = useMemo(() => ({
    enabled: true,
    isLoaded: Boolean(isLoaded),
    isSignedIn: Boolean(isSignedIn),
    userId: userId || null,
    userName: user?.fullName || user?.firstName || user?.username || '',
    getToken,
    openSignIn: () => openSignIn({}),
    openSignUp: () => openSignUp({}),
    signOut,
  }), [isLoaded, isSignedIn, userId, user, getToken, openSignIn, openSignUp, signOut]);

  return (
    <StoreAuthContext.Provider value={value}>
      {children}
    </StoreAuthContext.Provider>
  );
}

const CLERK_APPEARANCE = {
  elements: {
    modalBackdrop: 'cl-centered-backdrop',
    modalContent: 'cl-centered-modal',
  },
};

export function StoreAuthProvider({ children }) {
  if (!PUBLISHABLE_KEY) {
    return (
      <StoreAuthContext.Provider value={FALLBACK_AUTH}>
        {children}
      </StoreAuthContext.Provider>
    );
  }
  return (
    <ClerkProvider publishableKey={PUBLISHABLE_KEY} appearance={CLERK_APPEARANCE}>
      <ClerkAuthBridge>{children}</ClerkAuthBridge>
    </ClerkProvider>
  );
}
