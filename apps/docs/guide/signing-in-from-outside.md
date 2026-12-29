# Signing in from outside

An app you build yourself, outside Substrat, can sign a person in and call an app's API as that
person. It gets no access of its own: every call is judged with the permissions of the person who
signed in.

This page is for an app that signs in with its team's [auth server](/concepts/identity). With an
issuer you configured by hand (Auth0, Supabase, …), register your client there and set the app's
connection **audience**, as [Identity](/concepts/identity#bearer-tokens-whose-token-it-is) describes.

The app has to be built with `@substrat-run/vertical-auth` 0.55.0 or later. An older build answers
these tokens with `401`. The team's auth server has to be 0.27.6 or later. With an older one, the
note beside **Save outside apps** (step 2) says the list was saved but not applied, and a sign-in
that asks for the API comes back to your `redirect_uri` with `error=invalid_target`. The auth
server's administrator updates it, and the saved list then applies without saving again.

You need two addresses:

- **The app's API**, `https://<host>/api`, for example `https://desk.example/api`. It is also the
  name you ask for a token by.
- **The issuer**, the auth server the app signs in with. The app's **Settings → Identity** card in
  the dashboard shows it.

## 1. Say who your app is

Publish a client metadata document
([CIMD](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/)) on your
own domain. Its address is your client id, so there is nothing to register and no secret to keep.

```json
{
  "client_id": "https://portal.example/oauth-client.json",
  "client_name": "Portal",
  "redirect_uris": ["https://portal.example/auth/callback"],
  "token_endpoint_auth_method": "none",
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"]
}
```

- The address is `https`, on a public host, with a path and no fragment. `client_id` in the
  document is that same address.
- It answers `200` with a JSON content type, such as `application/json`. The auth server reads up
  to 5120 bytes, waits 5 seconds and follows no redirect.

**An app with no public address** (local development, or behind a firewall) is registered by hand
instead. An administrator of the auth server chooses **Applications → Create application** there,
with your redirect URIs. Both types, `web` and `native`, get a client secret, shown once. Your app
sends it to the token endpoint with HTTP Basic, along with PKCE. Only a `native` application may
redirect to a loopback address.

## 2. Get on the app's list

Somebody who may change the app's sign-in settings opens the app in the dashboard and goes to
**Settings**. In the **Outside apps** card they add your client id on a line of its own and choose
**Save outside apps**. The note beside the button says whether the list was applied at the auth
server.

An app that is not listed is refused before the person is asked anything.

## 3. Sign the person in

Use the authorization code flow with PKCE. An OpenID Connect library does this for you, as long as
it can send `resource` ([RFC 8707](https://www.rfc-editor.org/rfc/rfc8707)). Read the endpoints
from `<issuer>/.well-known/openid-configuration`.

Send the person to the `authorization_endpoint`:

```
<authorization_endpoint>
  ?response_type=code
  &client_id=https://portal.example/oauth-client.json
  &redirect_uri=https://portal.example/auth/callback
  &scope=openid profile offline_access
  &state=<random>
  &code_challenge=<S256 of your verifier>
  &code_challenge_method=S256
  &resource=https://desk.example/api
```

(URL-encode the values.) They sign in and, the first time, are asked whether your app may have this
API. They come back to your `redirect_uri` with `code` and `state`. Check the `state`, then redeem
the code at the `token_endpoint`:

```bash
curl "$TOKEN_ENDPOINT" \
  -d grant_type=authorization_code \
  -d code="$CODE" \
  -d code_verifier="$VERIFIER" \
  --data-urlencode client_id=https://portal.example/oauth-client.json \
  --data-urlencode redirect_uri=https://portal.example/auth/callback \
  --data-urlencode resource=https://desk.example/api
```

The `resource` in the first request is what makes the token one for this API. Here you may repeat
it, and then it must be the same. The answer carries `access_token`, `expires_in` and, with the
`offline_access` scope, a `refresh_token`.

An application registered by hand adds `-u "$CLIENT_ID:$CLIENT_SECRET"` to both token requests, in
place of `client_id`.

When the access token expires, refresh it. Each refresh answers with a new refresh token that
replaces the one you sent, so store it:

```bash
curl "$TOKEN_ENDPOINT" \
  -d grant_type=refresh_token \
  -d refresh_token="$REFRESH_TOKEN" \
  --data-urlencode client_id=https://portal.example/oauth-client.json \
  --data-urlencode resource=https://desk.example/api
```

## 4. Call the API

Send the access token as a bearer token:

```bash
curl -H "Authorization: Bearer $ACCESS_TOKEN" https://desk.example/api/openapi.json
```

`openapi.json` describes every operation. For TypeScript, fetch the typed client the app serves
([`substrat client --from`](/reference/cli#client)), with a token from step 3:

```bash
export SUBSTRAT_APP_TOKEN="$ACCESS_TOKEN"
substrat client --from https://desk.example/api --out src/desk.generated.ts
```

```ts
import { createClient } from './desk.generated';

const api = createClient({
  baseUrl: 'https://desk.example/api',
  headers: () => ({ authorization: `Bearer ${accessToken}` }),
});
```

The app serves the client when it declares `substrat.client` and is built with
`@substrat-run/vertical-host` 0.288.0 and `@substrat-run/model-emit` 0.37.0 or later; the command
needs `@substrat-run/cli` 0.105.0 or later. Otherwise the address answers `404`, and `openapi.json`
still works.

## When it is refused

| You see | It means |
|---|---|
| `error=access_denied` on your redirect URI | The person chose to deny your app. |
| `error=invalid_target` on your redirect URI, or from the token endpoint | Your client id is not on the app's list, `resource` is not the app's API spelled exactly, you sent `resource` to the token endpoint but not in the first request, the person's consent was withdrawn, or the team's auth server is older than 0.27.6. |
| `401` from the API | The token was not accepted: it expired, the first request carried no `resource`, or the app is built with an older release. |
| `403` from the API | The person who signed in may not do this. |

Taking your app off the list stops it getting new tokens, refreshes included. A token it already
holds works until it expires.

## Not supported

- **Calls from a web page on another domain.** The API sends no CORS headers, so call it from your
  server.
- **Calls with no person behind them.** A `client_credentials` token names nobody, and the API
  judges every call as a person.
- **Dynamic client registration** (RFC 7591) does not open an app's API: it gives a new client id
  each time, so there is nothing to list.
