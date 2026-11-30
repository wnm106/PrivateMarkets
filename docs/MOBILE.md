# iOS app

The iOS app in `mobile/` is a shell around the hosted web app. It is built with
Expo, and Expo's cloud service (EAS) builds and signs it, so no Mac is needed.

## What it does

- **iPhone: the assistant, and nothing else.** A web view opens `/chat` on
  `EXPO_PUBLIC_APP_URL`: the chat panel, filling the screen.
  - A signed-in request from the iPhone app for any other page is sent to
    `/chat` (`middleware.ts`), after the sign-in and authenticator checks.
  - A link in an answer to a record or report opens in Safari, where the whole
    web app is. Long-press on a value in an answer still opens its sources
    inside the chat.
  - `/chat` is an ordinary page, so it works the same in a phone's browser.
- **iPad: the whole web app.** The web view opens the site's home page and
  every page stays in the app. Other sites open in Safari.
- **How the two know which.** The app ends its user agent with
  `TapestrAIMobile/<version> (chat)` on an iPhone or `(full)` on an iPad
  (`Platform.isPad`). `nativeShellMode` and `shellShowsPath` in
  `apps/web/lib/native-shell.ts` read it for both the server and the app. An
  app that does not say is treated as the iPhone.
- **Face ID lock.** The app opens locked, and locks again when it has been in
  the background for `LOCK_AFTER_MINUTES` (5 by default). The device passcode
  is the fallback. With neither Face ID nor a passcode set up, the app stays
  locked and says why. In the app switcher the page is covered.
- **Single sign-on** runs in the system sign-in sheet, because some identity
  providers refuse embedded web views. See "Sign-in" below.
- **Long-press does what right-click does.** This is in the web app
  (`lib/long-press.ts`), so it works in Safari on an iPhone or iPad as well.

### What the Face ID lock is, and is not

The lock guards this device. The server does not see it, so it is not a
second factor, and a client's sign-in rules cannot require it. The session is
the web view's cookie, kept in the app's own storage. iOS encrypts it at
rest, but by default only until the phone is first unlocked after a restart,
so it is not tied to Face ID. A second factor the server can check is a passkey (see
"Next").

## Sign-in

`apps/web/lib/native-shell.ts` is shared by the app and the web app.

1. The web view's user agent ends with `TapestrAIMobile/<version>`.
2. In the app, the sign-in form asks Supabase for the sign-in address with
   `redirectTo` set to `/auth/native`, and `skipBrowserRedirect` set so the
   page does not go there itself. The address is posted to the app.
3. The app opens it in the system sign-in sheet (`ASWebAuthenticationSession`).
4. The identity provider returns to `/auth/native`, which sends only the code
   (or the error) to `tapestrai://auth/callback`.
5. The app opens `/auth/callback?code=…` in the web view. That page exchanges
   the code using the PKCE verifier cookie, which is only in the web view, so
   a code taken from step 4 cannot be used anywhere else.

Password sign-in and the authenticator-code step are unchanged.

**Supabase setting:** add `https://<app host>/auth/native` to the hosted
project's redirect URLs (Authentication, URL Configuration). Without it,
Supabase sends sign-ins started in the app to the site root.

## Linking the app to the domain

`/.well-known/apple-app-site-association` is served from `APPLE_APP_IDS`
(`<Team ID>.<bundle id>`, comma-separated). It lets links to `/chat` open in
the app, and it is what passkeys will need. The file cannot tell an iPhone
from an iPad, so a link to a record from Mail opens in Safari on both. Unset, it answers 404. Set it on
the web app's Cloudflare deployment once the Team ID is known.

## Building from Windows

Needs: Node 20+, an Expo account, and an Apple Developer Program membership.

```powershell
cd mobile
npm install
npx eas-cli@latest login
npx eas-cli@latest init          # links the project to your Expo account; writes the project id
```

Then edit `eas.json`: replace `REPLACE-WITH-STAGING-HOST` and
`REPLACE-WITH-PRODUCTION-HOST`, and set `IOS_BUNDLE_ID` in a profile's `env`
if the default `ai.tapestr.mobile` is not yours.

```powershell
npm run build:ios                # production build; EAS asks for your Apple login and makes the certificate and profile
npm run submit:ios               # uploads the latest build to TestFlight
```

Install from TestFlight on the iPhone. For a quicker loop without TestFlight,
`npx eas-cli@latest device:create` registers the iPhone, then
`npx eas-cli@latest build -p ios --profile preview` makes a build you install
from a link. The iOS Simulator needs a Mac, so there is no simulator profile.

## iPad layout

The full web app on an iPad (834px upright, 1194px sideways) uses the same
pages as a desktop, with these differences:

- **Top bar.** One row when the page area is at least 1120px wide; otherwise
  two rows: the crumbs with Tasks, Live and Chat, then the search and the
  dates. It is a container query on the page area, so a laptop with the chat
  docked gets the two rows too. The keyboard hint (Ctrl K) is hidden on touch
  screens.
- **Sidebar.** Starts collapsed below 1024px wide unless the person has chosen
  (`lib/sidebar-collapse.ts`).

## Checks

| | Where | Command |
|---|---|---|
| Lock and navigation rules | `mobile/` | `npm test` |
| Typecheck | `mobile/` | `npm run typecheck` |
| Shared sign-in rules, long-press | `apps/web/` | `npm test` |

`mobile/` is not an npm workspace, so React Native's packages stay apart from
the web app's, and the root `test:ci` does not run it yet.

## Before the App Store

- **Icon.** `mobile/assets/icon.png` is the brand mark at 1024x1024 on white,
  with no transparency; iOS rounds the corners. The lock screen shows it too.
- **Guideline 4.2.** Apple rejects apps that only show a website. Face ID,
  system sign-in, and the items under "Next" are what this app adds.

## Next

- Passkeys as a second factor the server checks. Check what the Supabase
  version in use supports first.
- Push notifications for workflow notices and approvals.
- Share sheet and Files import into Documents.
- Client control as data: whether a client allows the app, requires the lock,
  and its lock timeout, read with the client's other sign-in rules.
- A tablet size in the surface acceptance script.
