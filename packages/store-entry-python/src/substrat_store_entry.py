"""The platform's Python store entry (#2290), the twin of store-entry/entry.ts.

Uploaded as the store script's main module when the driver is Python. The driver's class is
imported through the two placeholders below, which the upload replaces with the driver's module
name and class name, as it does for the JavaScript entry. The driver is reached only through
this module, after the call is verified.

There is one verifier. Every call is checked by store-entry/verify.ts, bundled as an ES module
the upload ships beside this one and imported through the runtime's JavaScript bridge. It runs
contracts' verifyScopeStoreCall (RFC scope-stores section 10.3, checks 1-4) against the script
name and both audiences' public keys this upload was given. This module parses no envelope, so
it cannot disagree with the JavaScript entry about one. The default entrypoint addresses
SubstratStoreObject by idFromName of the signed name. The object checks the call again, and
refuses unless its own id is the id of that name (check 5), before the driver is constructed: an
object is bound to one name by construction, with nothing stored that the driver could rewrite. It
then spends the envelope's nonce through the verifier's spendStoreNonce (K-59), so one envelope is
admitted once.

Inside the object, a call passes the fence (store-entry/fence.ts, D-71) before it reaches the
driver, the same fence the JavaScript entry runs, from the same module. An object a deletion path
has fenced refuses it, whenever it was signed.

The body stays in JavaScript (#2811). The verifier module reads it once, bounded by STORE_CALL_MAX_BYTES
(a declared Content-Length over the limit is refused with 413 before the body is read, and a stream
that goes past it is refused at the limit), verifies it as the text those bytes decode to, and hands
back the bytes as an ArrayBuffer. That buffer is what the default entrypoint forwards to the object
and what the driver's Request is built over, so this module makes no Python string of the body: the
driver reads it as text only if it asks for text. The body used to be read twice and copied to Python
each time, which failed with exceededMemory from about 6 MB.
The driver is constructed once per object instance with the object's ctx and an env with none of
the entry's SUBSTRAT_STORE* bindings, and with the capabilities its registration declares and the
upload switched on (store-entry/capabilities.ts, D-99), built by the verifier module, so both entries
run one implementation. A capability is bound to the name check 5 verified, on every call the fence
admits to the driver, and from the stored name on an alarm. A driver calls it as a JavaScript object,
for example `await self.env.EMBED.embed(to_js(texts), model)`, never inside a storage transaction
(K-62). The answer is a JavaScript object, read by attribute. Answered, `ok` is true and it holds
`model` (the catalog id that ran), `dimensions`, `vectors` (one Float32Array of every vector in
turn, which the driver copies out as bytes once) and `usage`. Refused, `ok` is false and it holds
`status`, `code` and `detail`, and `retryAfter` past the daily budget or `replacedBy` past a
replaced model's sunset. A property the answer lacks raises on a JsProxy, so a driver reads those two
with `getattr(answer, "retryAfter", None)`. A call the driver must fix (texts that are not a list of
1 to 100 non-empty strings of at most 32 KiB of UTF-8, a model that is not a catalog id) answers
`400 bad-request` before anything leaves the object; `503 unavailable` is a gate that could not be
reached, and may be tried again. The upload sets
disallow_importable_env and disable_ctx_exports, and both apply to a Python script: `from workers
import env` then reads an empty env, and ctx.exports is absent.

What this is not: a boundary against a hostile driver, and it is weaker here than in JavaScript.
Python has no private fields. The driver's module is imported by this one, before this module's
body has finished, and runs in the same interpreter: it can reach this module through
sys.modules and replace its functions, and it can reach the entry's object, its full env and the
store namespace in it, through the garbage collector. The env strip and the cached driver keep a
careless driver away from the entry's bindings, not a hostile one. A driver written to interfere is
stopped by the review of its release (D-63), not by this module.
"""

from workers import DurableObject, Request, Response, WorkerEntrypoint, import_from_javascript
from js import Date, Object

from __SUBSTRAT_STORE_DRIVER__ import __SUBSTRAT_STORE_CLASS__ as StoreDriver

# Each of these is a name in store-entry/names.ts; test/python-entry.test.ts holds them equal.
VERIFIER_MODULE = "./substrat-store-verify.js"
OBJECT_BINDING = "SUBSTRAT_STORE"
FENCE_OPERATION = "substrat.fence"
RESERVED_BINDING_PREFIX = "SUBSTRAT_STORE"


def _unwrapped(value, attribute):
    """The JavaScript object under the SDK's wrapper, or the value itself when nothing wraps it.

    The SDK pywrangler installs wraps env and ctx, with no public unwrap. An upload does not ship that
    SDK, and the runtime's own may hand either over unwrapped, so the private attribute can be absent
    on a deployed object (a deployed ctx has no `_ctx`). Every unwrap in this module goes through here.
    """
    return getattr(value, attribute, value)


def _raw_env(env):
    """The JavaScript env the runtime handed over."""
    return _unwrapped(env, "_env")


def _raw_ctx(ctx):
    """The object's JavaScript ctx."""
    return _unwrapped(ctx, "_ctx")


def _raw_storage(ctx):
    """The object's JavaScript storage."""
    return _raw_ctx(ctx).storage


def _driver_env(env, capabilities):
    """The env the driver is constructed with: everything but the entry's own bindings, and the capabilities."""
    entries = [entry for entry in Object.entries(_raw_env(env)) if not str(entry[0]).startswith(RESERVED_BINDING_PREFIX)]
    return Object.assign(Object.fromEntries(entries), capabilities.driverEnv)


def _refusal(verified):
    """The response for a refused call: its status and its message. The entry's own refusals are plain
    text; the fence's 410 and 503 are the store envelope's error, which names its content type."""
    content_type = getattr(verified, "contentType", None)
    headers = {"content-type": content_type} if content_type else None
    return Response(verified.message, status=verified.status, headers=headers)


async def _verified(request, env):
    """The call read once and verified (its envelope and its body as a JavaScript ArrayBuffer), or the refusal."""
    verifier = import_from_javascript(VERIFIER_MODULE)
    verified = await verifier.verifiedStoreCall(request.js_object, _raw_env(env))
    return verified if verified.ok else _refusal(verified)


def _driver_request(url, body, envelope):
    """The driver's request: the verified body, and the headers the verifier names for this envelope.

    storeDriverHeaders gives the content type and the signed actor (K-67), so the
    header's name and the rule live in the verifier module alone. No header of the caller's is copied.
    """
    names = import_from_javascript(VERIFIER_MODULE).storeDriverHeaders(envelope)
    headers = {str(entry[0]): str(entry[1]) for entry in Object.entries(names)}
    return Request(url, method="POST", headers=headers, body=body)


class SubstratStoreObject(DurableObject):
    def __init__(self, ctx, env):
        super().__init__(ctx, env)
        self._driver = None
        self._fence = None
        self._capabilities = None

    def _driver_object(self):
        """Constructed once per object instance, on first use, so the driver keeps its in-memory state."""
        if self._driver is None:
            self._driver = StoreDriver(self.ctx, _driver_env(self.env, self._capabilities_of()))
        return self._driver

    def _capabilities_of(self):
        """One set of capabilities per object instance. The verifier module holds them.

        Handed the JavaScript env and ctx, not the SDK's wrappers: the capabilities read the object's
        id and storage after this function has returned, as the fence does (see _fence_of).
        """
        if self._capabilities is None:
            verifier = import_from_javascript(VERIFIER_MODULE)
            self._capabilities = verifier.storeCapabilities(_raw_env(self.env), _raw_ctx(self.ctx))
        return self._capabilities

    def _fence_of(self):
        """One fence per object instance, as in the JavaScript entry. The verifier module holds it.

        The fence is JavaScript and calls this storage after this function has returned, so it is
        handed the JavaScript object. Under workers-runtime-sdk's DurableObjectContext, ctx.storage is
        a Python wrapper that reaches JavaScript as a borrowed proxy, destroyed when the call returns,
        and every call would then fail. create_proxy is not the answer: a proxy's .get may be Python's
        __getitem__, so the mark would read as absent and the fence would fail open.
        """
        if self._fence is None:
            self._fence = import_from_javascript(VERIFIER_MODULE).storeObjectFence(_raw_storage(self.ctx))
        return self._fence

    async def fetch(self, request):
        call = await _verified(request, self.env)
        if isinstance(call, Response):
            return call
        namespace = getattr(self.env, OBJECT_BINDING)
        if not self.ctx.id.equals(namespace.idFromName(call.envelope.name)):
            return Response("unauthorized: object", status=401)
        verifier = import_from_javascript(VERIFIER_MODULE)
        if not verifier.spendStoreNonce(_raw_storage(self.ctx), call.envelope, int(Date.now() // 1000)):
            return _refusal(verifier.spentNonce)
        fence = self._fence_of()
        capabilities = self._capabilities_of()
        if call.envelope.op == FENCE_OPERATION:
            closed = await fence.close()
            if not closed.ok:
                return _refusal(closed)
            body = verifier.storeFenceWipeBody(call.body)
            try:
                capabilities.bind(call.envelope.name)
                return await self._driver_object().fetch(_driver_request(request.url, body, call.envelope))
            finally:
                await fence.reassert()
        admitted = await fence.admit(call.envelope)
        if not admitted.ok:
            return _refusal(admitted)
        try:
            capabilities.bind(call.envelope.name)
            return await self._driver_object().fetch(_driver_request(request.url, call.body, call.envelope))
        finally:
            await fence.leave()

    async def alarm(self, alarm_info=None):
        """An alarm is the object's own timer, which only the driver sets. It goes to the driver, unless the object is fenced."""
        fence = self._fence_of()
        if not await fence.admitAlarm():
            return
        try:
            self._capabilities_of().bindStored()
            driver = self._driver_object()
            if hasattr(driver, "alarm"):
                await driver.alarm(alarm_info)
        finally:
            await fence.leave()


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        call = await _verified(request, self.env)
        if isinstance(call, Response):
            return call
        namespace = getattr(self.env, OBJECT_BINDING)
        stub = namespace.get(namespace.idFromName(call.envelope.name))
        return await stub.fetch(request.url, method="POST", headers=request.js_object.headers, body=call.body)
