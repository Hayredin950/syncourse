# Native sign-in — Google in the app, GitHub on phones and web

Two external doors. Both already exist in code; what is left is console
configuration.

## Google (Android: no browser at all)

The app calls `GoogleSignIn.instance.initialize(serverClientId: <web client id>)`
and `authenticate()`. Android's Credential Manager shows the system account
picker, and the returned OpenID Connect ID token is posted to
`POST /api/auth/google/id-token`. The API verifies it against Google's
`tokeninfo` endpoint and then checks issuer, audience, expiry and email before
opening a session. No browser, no custom-scheme bounce.

`GET /api/auth/providers` returns the public `googleClientId` so the app does
not hard-code it.

### The one console step

Google Cloud Console → APIs & Services → Credentials → **Create credentials**
→ **OAuth client ID** → **Android**.

| Field | Value |
| --- | --- |
| Name | Syncourse Android |
| Package name | `et.syncourse.syncourse` |
| SHA-1 | release key fingerprint (see below) |

Release signing fingerprint of the installed app:

```
9B:B9:D3:C2:87:C3:43:59:77:F0:07:04:E8:70:A4:E1:8C:48:02:AC
```

Create a second Android client with the debug fingerprint if you also test a
`flutter run` build locally:

```
A9:CE:35:20:D7:2D:B9:94:28:AE:AC:B6:2B:C7:6B:DC:48:A8:5C:2B
```

Use the **same Google Cloud project** as the existing Web client
(`53533174643-0k2hechfav8al44geij4qp85n09c3v6a.apps.googleusercontent.com`).
Android clients have no secret to copy anywhere; their existence is the whole
configuration.

Until the Android client exists, the app quietly falls back to the browser
flow, so sign-in still works — it simply is not native yet.

## GitHub (web redirect, phone Custom Tab)

The same API routes drive both clients:

1. `GET /api/auth/github?redirect=…` → GitHub consent.
2. `GET /api/auth/github/callback` exchanges the code server-to-server.
3. The browser is sent to `redirect` with `?token=…`.

On the web, `redirect` is the `/auth` page and the token is stored there. On the
phone, `redirect` is `syncourse://auth`, so Android hands the link back to the
app. The app opens the flow in a **Chrome Custom Tab** (Safari sheet on iOS),
not an embedded WebView — GitHub refuses embedded WebViews, and the Custom Tab
returns to the app automatically.

### The one console step

GitHub → Settings → Developer settings → **OAuth Apps** → **New OAuth App**.

| Field | Value |
| --- | --- |
| Application name | Syncourse |
| Homepage URL | `https://syncourse.pages.dev` |
| Authorization callback URL | `https://syncourse-api-wqif.onrender.com/api/auth/github/callback` |

Register, copy the Client ID, then **Generate a new client secret**.

Set these on the API host (Render → `syncourse-api` → Environment):

```
GITHUB_CLIENT_ID=<client id>
GITHUB_CLIENT_SECRET=<client secret>
GITHUB_REDIRECT_URI=https://syncourse-api-wqif.onrender.com/api/auth/github/callback
```

Redeploy the API. `GET /api/auth/providers` flips `github` to `true`, and the
button appears on the web `/auth` page and in the app at the same moment.

## Verified after release

- Google native picker and GitHub Custom Tab both confirmed working on the
  Android phone (0.5.4+19).
- `providers()` returns `github: true` and includes `googleClientId`.
- `POST /auth/google/id-token` returns 401 for a forged token.
- Signed Android 0.5.4+19 is published to the rolling `app-latest` release.
