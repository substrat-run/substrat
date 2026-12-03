# Container passes in a dispatch script: the spike

Evidence for [D-85](../../docs/decisions/D-085-heavy-work-is-a-job-run-whose-pass-the-platform-runs-in-a-container-and-an-app-deploys-no-companion-service.md)
and [D-86](../../docs/decisions/D-086-a-public-read-is-an-egress-class-get-and-head-to-any-public-host-without-credentials-capped-and-metered-through-the-one-exit.md)
(#3752): can a vertical pushed into a Workers for Platforms dispatch namespace start a container from
its own Durable Object, hand it the pass's code, and keep it off the internet except through the
platform? Only the findings are kept here. The experiment code is not: it ran from commit `b4f3aa8e9`
of this directory's PR, whose commits hold it. It ran on 3 December 2026 in an isolated dispatch
namespace on the production account, and every resource it created (namespace, scripts, container
applications, dispatcher, registry image) was deleted afterwards.

## The answer

**Yes.** A user script in a dispatch namespace can declare a container class and start it from a
Durable Object with `ctx.container`, with no per-release image: the pass's bundle is fetched over an
intercepted hostname when the container boots.

## What was found

1. **The upload carries the container, and an application has to exist for it.** The script's
   upload metadata takes `containers: [{ class_name, images: { <key>: <registry digest> } }]`. That
   is not enough on its own: the first `start()` fails with "There is no container application
   assigned to this Durable Object namespace" until `POST /containers/applications` creates one with
   `scheduling_policy: 'durable_object'` and the class's `durable_objects.namespace_id`. The namespace
   id comes from `GET /workers/dispatch/namespaces/<ns>/scripts/<script>/bindings`, one call (wrangler
   finds it by listing every Durable Object namespace in the account, which is far slower).
2. **Images are per digest and account-wide.** A digest pushed and prepared once
   (`POST /containers/image-preparations`) can be named by any script's image map. The managed
   `cloudflare/debian-trixie` image carries Node 24 and needs no map entry, so the plain `node24`
   runtime costs no registry image at all.
3. **Cold start.** From `start()` to the container's first request at the door: 0.5–0.6 s on the
   managed image; 8.5–11.4 s the first time a custom image (Node 24 + ffmpeg) is pulled, then
   0.56–0.62 s once warm.
4. **`monitor()` is late.** It resolved 20–24 s after the process had exited, so a pass's outcome has
   to reach the platform through the door, never through the container's exit.
5. **No internet, and the intercept still reaches out.** With `enableInternet: false` a request to a
   public host timed out (no DNS). A hostname intercepted with
   `interceptOutboundHttp(host, ctx.exports.Entrypoint({ props }))` reached a `WorkerEntrypoint` in the
   same script, which could itself fetch a public URL: the shape D-86's public read takes.
6. **Version scripts accumulate applications.** One application per uploaded script, and the platform
   never deletes a version script, so applications pile up with versions. Cleaning them up is a
   follow-up, not a blocker.
