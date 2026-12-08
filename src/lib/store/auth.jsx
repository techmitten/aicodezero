/* global __CLERK_PUBLISHABLE_KEY__ */
import { useCallback, useEffect, useLayoutEffect, useMemo } from 'react';
import { ClerkProvider, useAuth, useClerk, useReverification, useUser } from '@clerk/react';
import { FALLBACK_AUTH, StoreAuthContext } from './authContext.js';
import { forgetAgentStatus, setAgentAuthProvider } from '../agent.js';
import { DRIVE_SCOPE, setDriveAccountTokenGetter } from '../googleDrive/auth.js';
import { logError } from '../errorLog.js';

// "Continue with Google" (or GitHub) goes straight to the provider (no Clerk
// window) and comes back to the same page with this query parameter, where the bridge finishes
// the sign-in. The Clerk Google connection lists drive.file among its scopes
// (Clerk Dashboard → SSO connections → Google → Scopes), so that one Google
// screen covers the account and the Drive backup. allowGoogleDrive is the
// fallback when it didn't (scope unticked, or Clerk's shared dev credentials).
const SSO_CALLBACK_PARAM = 'aicz-sso-callback';
// Where Clerk sends a sign-up that still needs something from the user.
const SSO_CONTINUE_HASH = '#aicz-sso-continue';

const returnUrl = () => {
  const url = new URL(window.location.href);
  url.searchParams.delete(SSO_CALLBACK_PARAM);
  url.hash = '';
  return url.toString();
};

const hasScope = (account, scope) => String(account?.approvedScopes || '').split(/[\s,]+/).includes(scope);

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
  const clerk = useClerk();
  const { openSignIn, openSignUp, openUserProfile, signOut } = clerk;
  const googleAccount = user?.externalAccounts?.find((account) => account.provider === 'google') || null;
  const googleDrive = hasScope(googleAccount, DRIVE_SCOPE);

  // Back from Google: finish the sign-in (or sign-up) and tidy the address.
  useEffect(() => {
    if (!clerk.loaded) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has(SSO_CALLBACK_PARAM)) return;
    const done = returnUrl();
    const more = done + SSO_CONTINUE_HASH;
    clerk.handleRedirectCallback({
      signInForceRedirectUrl: done,
      signUpForceRedirectUrl: done,
      signInUrl: more,
      signUpUrl: more,
      firstFactorUrl: more,
      secondFactorUrl: more,
      resetPasswordUrl: more,
      continueSignUpUrl: more,
      verifyEmailAddressUrl: more,
      verifyPhoneNumberUrl: more,
    }, async (to) => {
      window.history.replaceState(window.history.state, '', done);
      // Anything but "signed in" (a sign-up that needs more, a second
      // factor…) carries on in Clerk's own window.
      if (String(to).includes(SSO_CONTINUE_HASH)) openSignIn({ appearance: CLERK_APPEARANCE });
    }).catch((err) => {
      logError('Could not finish signing in', err);
      window.history.replaceState(window.history.state, '', done);
      openSignIn({ appearance: CLERK_APPEARANCE });
    });
  }, [clerk, clerk.loaded, openSignIn]);

  const signInWithOAuth = useCallback(async (strategy) => {
    const back = returnUrl();
    const callback = new URL(back);
    callback.searchParams.set(SSO_CALLBACK_PARAM, '1');
    await clerk.client.signIn.authenticateWithRedirect({
      strategy,
      redirectUrl: callback.toString(),
      redirectUrlComplete: back,
    });
  }, [clerk]);
  const signInWithGoogle = useCallback(() => signInWithOAuth('oauth_google'), [signInWithOAuth]);
  // Account only: GitHub and Vercel can't give Drive access, so backup stays separate.
  const signInWithGitHub = useCallback(() => signInWithOAuth('oauth_github'), [signInWithOAuth]);
  const signInWithVercel = useCallback(() => signInWithOAuth('oauth_vercel'), [signInWithOAuth]);

  // An account whose Google sign-in didn't include Drive (signed in before it
  // was part of it, or unticked it): ask Google for drive.file on that same
  // account (a redirect, then back here).
  const allowGoogleDrive = useCallback(async () => {
    if (!googleAccount) throw new Error('This account isn’t signed in with Google.');
    const updated = await googleAccount.reauthorize({
      additionalScopes: [DRIVE_SCOPE],
      redirectUrl: returnUrl(),
      // The account they just chose, so Google only asks to allow Drive.
      ...(googleAccount.emailAddress ? { oidcLoginHint: googleAccount.emailAddress } : {}),
    });
    const next = updated?.verification?.externalVerificationRedirectURL;
    if (next) window.location.assign(next.toString());
    else await user?.reload();
  }, [googleAccount, user]);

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

  // Drive sync takes its Google token from the account when the account's
  // Google sign-in allowed Drive (lib/googleDrive/auth.js). Set in
  // useLayoutEffect so it is already registered before child effects (such as
  // onboarding's post-sign-in handoff) call connectWithAccount().
  useLayoutEffect(() => {
    if (!isSignedIn || !googleDrive) {
      setDriveAccountTokenGetter(null);
      return undefined;
    }
    setDriveAccountTokenGetter(getToken);
    return () => setDriveAccountTokenGetter(null);
  }, [isSignedIn, googleDrive, getToken]);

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
      // Clerk's imageUrl is its purple placeholder until the user uploads a
      // picture (hasImage false); the Google account's own photo is better,
      // and initials beat the placeholder (AccountAvatar).
      userImageUrl: (user?.hasImage && user.imageUrl) || googleAccount?.imageUrl || '',
      hasImage: Boolean(user?.hasImage || googleAccount?.imageUrl),
      userInitials: initialsForUser(user, userName, userEmail),
      createdAt: user?.createdAt || null,
      getToken,
      userLoaded: Boolean(user),
      reloadUser: async () => {
        const reloaded = await user?.reload();
        const refreshedGoogle = (reloaded || user)?.externalAccounts?.find((account) => account.provider === 'google');
        return hasScope(refreshedGoogle, DRIVE_SCOPE);
      },
      signedInWithGoogle: Boolean(googleAccount),
      // The Google account's own photo, which replaces the avatar picked in
      // onboarding next to chat messages.
      googleImageUrl: googleAccount?.imageUrl || '',
      googleDrive,
      signInWithGoogle,
      signInWithGitHub,
      signInWithVercel,
      allowGoogleDrive,
      openSignIn: () => openSignIn({ appearance: CLERK_APPEARANCE }),
      openSignUp: () => openSignUp({ appearance: CLERK_APPEARANCE }),
      openUserProfile: () => openUserProfile({}),
      signOut,
      deleteAccount,
    };
  }, [isLoaded, isSignedIn, userId, user, getToken, googleAccount, googleDrive, signInWithGoogle, signInWithGitHub, signInWithVercel, allowGoogleDrive, openSignIn, openSignUp, openUserProfile, signOut, deleteAccount]);

  return (
    <StoreAuthContext.Provider value={value}>
      {children}
    </StoreAuthContext.Provider>
  );
}

const CLERK_APPEARANCE = {
  variables: {
    colorBackground: '#ffffff',
    colorInputBackground: '#ffffff',
    colorText: '#0b1220',
    colorTextSecondary: 'rgba(11, 18, 32, 0.72)',
    colorInputText: '#0b1220',
    colorNeutral: '#0b1220',
    colorPrimary: '#d9472f',
    colorDanger: '#dc2626',
    borderRadius: '0.875rem',
  },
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
