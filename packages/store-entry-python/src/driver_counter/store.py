"""The Python twin of the counter driver, for the probe only. It reports what the entry gave it.

Module-level state is what a real driver may not keep (D-63). This one keeps, per object, how
often it was constructed and when, so the probe can see that the entry constructs it once, and
not for a call it refused.
"""

import json

from js import Date, Object
from workers import DurableObject, Response

CONSTRUCTED = {}


def _json(value):
    return Response(json.dumps({"result": value}), headers={"content-type": "application/json"})


def session_actor_verdict(bound, actor):
    """K-67's session rule, the twin of contracts' storeSessionActorVerdict, held to the same cases.

    "bind": the session is bound to no actor and the call names one. "admit": the call's actor is the
    bound one, or neither is set. "refuse": the session is bound and the call names another actor or
    none, which is what a version 1 call carries. An empty string counts as none on both sides.
    """
    owner = bound or None
    caller = actor or None
    if owner is None:
        return "admit" if caller is None else "bind"
    return "admit" if caller == owner else "refuse"


class CounterStore(DurableObject):
    def __init__(self, ctx, env):
        super().__init__(ctx, env)
        seen = CONSTRUCTED.setdefault(ctx.id.toString(), {"count": 0, "at": None, "first_fetch": None})
        seen["count"] += 1
        seen["at"] = Date.now()
        self.sql = ctx.storage.sql
        self._ensure_table()

    def _ensure_table(self):
        self.sql.exec("CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL, alarms INTEGER NOT NULL)")
        self.sql.exec("INSERT OR IGNORE INTO counter (id, n, alarms) VALUES (1, 0, 0)")
        self.sql.exec("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, actor TEXT NOT NULL)")

    async def fetch(self, request):
        seen = CONSTRUCTED[self.ctx.id.toString()]
        if seen["first_fetch"] is None:
            seen["first_fetch"] = Date.now()
        body = await request.text()
        payload = json.loads(body)
        operation = payload.get("operation")
        if operation in ("read", "substrat.size"):
            return _json(self._row().n)
        if operation == "substrat.selfcheck":
            # Nothing to build beyond the table the constructor made: the catalog it serves. It also sets
            # an alarm, for a test: a platform call may set one on a fenced object, which a caller cannot.
            await self.ctx.storage.setAlarm(Date.now() + 100)
            return _json({"operations": ["increment", "read"]})
        if operation == "increment":
            self.sql.exec("UPDATE counter SET n = n + 1 WHERE id = 1")
            return _json(self._row().n)
        if operation == "substrat.erase":
            # K-67: a session bound to one of the erased person's actors goes, and is counted. Beside it, for
            # a test, what the driver's alarm has done, which a caller cannot ask of a fenced object.
            actors = [str(actor) for actor in ((payload.get("input") or {}).get("actors") or [])]
            erased = 0
            for actor in actors:
                erased += len(list(self.sql.exec("SELECT id FROM sessions WHERE actor = ?", actor).toArray()))
                self.sql.exec("DELETE FROM sessions WHERE actor = ?", actor)
            return _json({"erased": erased, "alarms": self._row().alarms, "n": self._row().n})
        if operation == "substrat.wipe":
            # As the graph driver does: everything goes, the entry's tombstone with it. Then its table again.
            await self.ctx.storage.deleteAll()
            self._ensure_table()
            return _json({})
        if operation == "body":
            return _json(body)
        if operation == "actor":
            # The actor header the entry handed it, or None: a version 1 call carries none (K-67).
            actor = request.headers.get("x-substrat-store-actor")
            return _json(str(actor) if actor else None)
        if operation == "session":
            # Open or resume the session the input names, tied to the actor on first use (K-67).
            session = str((payload.get("input") or {}).get("session", ""))
            header = request.headers.get("x-substrat-store-actor")
            actor = str(header) if header else None
            rows = list(self.sql.exec("SELECT actor FROM sessions WHERE id = ?", session).toArray())
            verdict = session_actor_verdict(rows[0].actor if len(rows) > 0 else None, actor)
            if verdict == "refuse":
                return Response(
                    json.dumps({"error": {"code": "session.other_actor", "status": 403}}),
                    status=403,
                    headers={"content-type": "application/json"},
                )
            if verdict == "bind":
                self.sql.exec("INSERT INTO sessions (id, actor) VALUES (?, ?)", session, actor)
            return _json(verdict)
        if operation == "inspect":
            # The size and digest of the body, for one too big to answer with: the exact bytes the entry verified.
            import hashlib

            raw = body.encode("utf-8")
            return _json({"bytes": len(raw), "sha256": hashlib.sha256(raw).hexdigest()})
        if operation == "constructed":
            # How often, and how long before the first call it served the last construction was.
            seen = CONSTRUCTED[self.ctx.id.toString()]
            return _json({"count": seen["count"], "lead_ms": seen["first_fetch"] - seen["at"]})
        if operation == "env":
            from workers import env as importable

            return _json({
                "given": sorted(str(key) for key in Object.keys(self.env._env)),
                "importable": sorted(str(key) for key in Object.keys(importable._env)),
                "exports": getattr(self.ctx, "exports", None) is not None,
            })
        if operation == "set-alarm":
            await self.ctx.storage.setAlarm(Date.now() + 200)
            return _json(True)
        if operation == "alarms":
            return _json(self._row().alarms)
        if operation == "modules":
            # What the runtime itself has: the release rule must refuse a vendored copy of each.
            import sys

            return _json({
                "stdlib": sorted(sys.stdlib_module_names),
                "loaded": sorted({name.split(".")[0] for name in sys.modules}),
            })
        if operation == "vendored":
            import vendor_probe

            return _json({"label": vendor_probe.label(), "payload": vendor_probe.payload()})
        return Response("unknown operation", status=400)

    async def alarm(self, alarm_info=None):
        self.sql.exec("UPDATE counter SET alarms = alarms + 1 WHERE id = 1")

    def _row(self):
        return self.sql.exec("SELECT n, alarms FROM counter WHERE id = 1").one()
