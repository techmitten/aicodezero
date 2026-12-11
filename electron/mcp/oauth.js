export const DESKTOP_REDIRECT = 'http://127.0.0.1:8765/mcp/oauth/callback';
export const WEB_CALLBACK = '/mcp-oauth.html';
export const ANDROID_CALLBACK = '/mcp-oauth-android.html';
export const HOSTED_ORIGIN = 'https://web.appblips.com';
export const ANDROID_DEEP_LINK = 'aicodezero://mcp-oauth/callback';
export const OAUTH_CHANNEL = 'appblips-mcp-oauth';

export function createMcpOAuth({ config, secret, redirectUrl, clientMetadataUrl, native = false, persist }) {
  let credentials = structuredClone(secret);
  let state = '';
  let verifier = '';
  let authorizationUrl;
  let discovery;
  const update = async (patch) => {
    const before = credentials;
    credentials = { ...credentials, ...patch };
    await persist(credentials, before);
  };
  return {
    get credentials() { return credentials; },
    get authorizationUrl() { return authorizationUrl; },
    get expectedState() { return state; },
    provider: {
      redirectUrl,
      clientMetadataUrl,
      sdkLogger: {},
      clientMetadata: {
        client_name: 'AppBlips',
        redirect_uris: [redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        application_type: native ? 'native' : 'web',
        token_endpoint_auth_method: 'none',
      },
      state: () => (state = globalThis.crypto.randomUUID()),
      clientInformation: (ctx) => config.clientId
        ? { client_id: config.clientId, issuer: ctx?.issuer }
        : Object.hasOwn(credentials?.clients || {}, ctx?.issuer) ? credentials.clients[ctx.issuer] : undefined,
      saveClientInformation: (client, ctx) => ctx?.issuer
        ? update({ clients: { ...credentials?.clients, [ctx.issuer]: client } })
        : undefined,
      tokens: (ctx) => !ctx?.issuer || credentials?.tokenIssuer === ctx.issuer ? credentials?.tokens : undefined,
      saveTokens: (tokens, ctx) => update({ tokens, tokenIssuer: ctx?.issuer || tokens.issuer || credentials?.tokenIssuer }),
      redirectToAuthorization: (url) => { authorizationUrl = url; },
      saveCodeVerifier: (value) => { verifier = value; },
      codeVerifier: () => verifier,
      saveDiscoveryState: (value) => { discovery = value; },
      discoveryState: () => discovery,
      async invalidateCredentials(scope) {
        if (scope === 'all' || scope === 'verifier') verifier = '';
        if (scope === 'all' || scope === 'discovery') discovery = undefined;
        if (scope === 'all' || scope === 'client') await update({ clients: {} });
        if (scope === 'all' || scope === 'tokens') await update({ tokens: undefined, tokenIssuer: undefined });
      },
    },
  };
}
