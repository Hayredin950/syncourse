/**
 * Google ID-token checks, kept pure so they can be tested without Google.
 *
 * The mobile app signs in with the native Android account picker and sends the
 * resulting OpenID Connect ID token here. Google's `tokeninfo` endpoint has
 * already checked the signature and expiry; these checks make sure the token
 * was minted for *this* app and is not an old one replayed.
 */

export interface GoogleIdClaims {
  iss?: string;
  aud?: string;
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
  exp?: string | number;
}

export interface GoogleIdProfile {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
  email_verified: boolean;
}

/**
 * Returns the profile when the claims are valid for `clientId`, otherwise null.
 *
 * `aud` must equal our Web client id: that is the id Android requests when it
 * is initialised with `serverClientId`, and Google signs it into the token.
 * Accepting any other audience would let a token minted for a different app be
 * replayed here.
 */
export function googleProfileFromClaims(
  claims: GoogleIdClaims,
  clientId: string,
  now = Date.now(),
): GoogleIdProfile | null {
  const issuer = (claims.iss ?? '').trim();
  if (issuer !== 'accounts.google.com' && issuer !== 'https://accounts.google.com') {
    return null;
  }
  if (!clientId || claims.aud !== clientId) return null;

  const expiresAt = Number(claims.exp);
  if (!Number.isFinite(expiresAt) || expiresAt * 1000 <= now) return null;

  const sub = (claims.sub ?? '').trim();
  const email = (claims.email ?? '').trim().toLowerCase();
  if (!sub || !email) return null;

  return {
    sub,
    email,
    name: (claims.name ?? '').trim() || undefined,
    picture: (claims.picture ?? '').trim() || undefined,
    email_verified: claims.email_verified === true || claims.email_verified === 'true',
  };
}
