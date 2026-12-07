/* global __CLERK_PUBLISHABLE_KEY__ */
import { useCallback, useEffect, useMemo } from 'react';
import { ClerkProvider, useAuth, useClerk, useReverification, useUser } from '@clerk/react';
import { FALLBACK_AUTH, StoreAuthContext } from './authContext.js';
import { forgetAgentStatus, setAgentAuthProvider } from '../agent.js';

const PUBLISHABLE_KEY = (
  (typeof __CLERK_PUBLISHABLE_KEY__ !== 'undefined' && __CLERK_PUBLISHABLE_KEY__)
  || import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
  || ''
).trim();

function initialsForUser(user, userName, userEmail) {
  const first = (user?.firstName || '').trim();
  const last = (user?.lastName || '').trim();
  if (first && last) return `${first[0]}${last[0]}`.toUpperCase();
  const source = (userName || '').trim();
  if (source) {
    const parts = source.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return parts[0].slice(0, 2).toUpperCase();
  }
  const email = (userEmail || '').trim();
  return email ? email[0].toUpperCase() : '';
}

function ClerkAuthBridge({ children }) {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { user } = useUser();
  const { openSignIn, openSignUp, openUserProfile, signOut } = useClerk();

  const deleteUserWithReverification = useReverification(async () => {
    if (!user) return;
    await user.delete();
  });

  const deleteAccount = useCallback(async () => {
    if (!user) return;
    await deleteUserWithReverification();
  }, [user, deleteUserWithReverification]);

  useEffect(() => {
    forgetAgentStatus();
    if (!isSignedIn) {
      setAgentAuthProvider(null);
      return undefined;
    }
    setAgentAuthProvider(getToken);
    return () => setAgentAuthProvider(null);
  }, [isSignedIn, userId, getToken]);

  const value = useMemo(() => {
    const userName = user?.fullName || user?.firstName || user?.username || '';
    const userEmail = user?.primaryEmailAddress?.emailAddress || '';
    return {
      enabled: true,
      isLoaded: Boolean(isLoaded),
      isSignedIn: Boolean(isSignedIn),
      userId: userId || null,
      userName,
      userEmail,
      userUsername: user?.username || '',
      userImageUrl: user?.imageUrl || '',
      hasImage: Boolean(user?.hasImage),
      userInitials: initialsForUser(user, userName, userEmail),
      createdAt: user?.createdAt || null,
      getToken,
      openSignIn: () => openSignIn({}),
      openSignUp: () => openSignUp({}),
      openUserProfile: () => openUserProfile({}),
      signOut,
      deleteAccount,
    };
  }, [isLoaded, isSignedIn, userId, user, getToken, openSignIn, openSignUp, openUserProfile, signOut, deleteAccount]);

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
