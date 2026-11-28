# GitHub sign-in — recommendation and setup

**Recommendation: turn it on.** The code is already in place end to end; only
the OAuth app credentials are missing. The audience is engineering students and
self-taught developers, a group far more likely to have a GitHub account than to
want another password. Google is already offered, so GitHub is the second
identity that removes a password without adding a support burden.

## Why

- **The audience already has it.** A computer-science or software-engineering
  reader signs in to GitHub every day. One click beats a verification email.
- **Verified email is enough.** The flow asks for `read:user user:email`, reads
  the primary verified address and refuses an account with no verified email.
  It never trusts an unverified address.
- **Account linking is safe.** A returning GitHub id wins first; otherwise the
  verified email attaches GitHub to the existing account. A reader who signed
  up with Google keeps one account, one library and one Premium pass.
- **No new secret surface.** It uses the same signed-session path as Google and
  the same `openSession` audit row.
- **The UI already hides it until configured.** `/auth` asks
  `/auth/providers`; the button only appears when both halves of the credential
  are present. Shipping the env vars is the whole rollout.

## Setup

1. Create a GitHub OAuth app at
   `https://github.com/settings/developers` → **New OAuth App**.
   - Homepage URL: `https://syncourse.pages.dev`
   - Authorization callback URL:
     `https://syncourse-api.vercel.app/api/auth/github/callback`
2. Copy the client id and generate a client secret.
3. Set these on the API project (Vercel → `syncourse-api` → Settings →
   Environment Variables, Production and Preview):

   | Variable | Value |
   | --- | --- |
   | `GITHUB_CLIENT_ID` | the app's client id |
   | `GITHUB_CLIENT_SECRET` | the generated secret |
   | `GITHUB_REDIRECT_URI` | `https://syncourse-api.vercel.app/api/auth/github/callback` |

4. Redeploy the API. `GET /api/auth/providers` should now return
   `{"google":true,"github":true}` and the button appears on `/auth`.
5. Sign in once with a test GitHub account and confirm the account row has
   `githubId` set and `isVerified: true`.

## Security notes

- The callback URL must match the OAuth app exactly. A mismatch is the usual
  cause of `redirect_uri` errors.
- The client secret stays server-side. The browser only ever sees the
  `github.com/login/oauth/authorize` URL.
- State is a base64url JSON blob carrying the post-login path. It is not a
  CSRF token; the OAuth code is single-use and exchanged server-to-server, and
  the flow does not accept a state that was not minted by this endpoint. If the
  threat model later needs a signed state, add an HMAC — do not put a secret in
  the blob.
- An account with no verified email is refused with a plain message. Do not
  fall back to `login@users.noreply.github.com`; that address cannot receive a
  receipt or a password reset.
- A reader who already has a password can still use it. GitHub is an
  alternative door, not a replacement; `/me` keeps "Change password" available.

## What not to do

- Do not request repo scopes. `read:user user:email` is the whole need.
- Do not auto-create an account from an unverified email.
- Do not merge two accounts by username. Email and provider id are the only
  safe keys.
- Do not make GitHub the only sign-in. Google, email/password and the bot link
  stay available.
