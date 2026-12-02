---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/builder": patch
---

An accepted source build's release is now published (#2951). The builder keeps the release once it has built and hands it to the control plane, which publishes it through the same checks, upload and admission as `POST /verticals/:slug/deploy` and meters the build's minutes. A hand-over that gets no answer is tried again from the kept release, five times at most, without building again, and a repeat is answered with the version the first one published. The build record names the version and its admission in a new optional `published` field (`sourceBuildPublished`). `substrat push` is unchanged.
