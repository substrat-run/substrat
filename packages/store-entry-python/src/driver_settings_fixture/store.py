"""The settings fixture (D-100), in Python: the twin of contract-tests' settings fixture driver.

A driver that takes one settings namespace, `fixture`, and stores its documents, so the Python entry is
held to the two settings operations' whole contract as the JavaScript one is. The counter drivers take
no namespace and answer `settings_unknown` to every one; this one stores.

Its only data is its settings documents. Its dump holds one table in every chain, `_substrat_settings`
with the columns `namespace` and `document`, one row to a page and the empty table as its heading
alone. The revision counts every change to what the dump holds. A commit replaces the documents with
the stage's, so a stage with no `_substrat_settings` leaves none; a wipe removes them; `substrat.size`
counts them; an erase erases nothing and drops a stage, as every erase does.

The settings rules, judged in this order: a namespace other than `fixture` is 404 `settings_unknown`; a
write of the stored bytes answers `changed: false` and the stored revision; an `ifRevision` other than
the stored revision is 409 `settings_conflict` with the revision stored now; a document whose top level
does not hold `"ok": true` is 422 `settings_refused`. The revision is the sha256 of the document's UTF-8
bytes, in lowercase hex.
"""

import hashlib
import json

from js import Date
from workers import DurableObject, Response

NAMESPACE = "fixture"
STATUS = "the fixture took this document"
REFUSAL = 'the fixture takes a document whose top level holds "ok": true'
# contracts' STORE_SETTINGS_TABLE and its columns, the JavaScript fixture's DDL, and contracts'
# STORE_STAGE_MAX_AGE_MS, held equal by contract-tests' test/settings-fixture-driver.test.ts.
TABLE = "_substrat_settings"
COLUMNS = ["namespace", "document"]
DDL = "CREATE TABLE _substrat_settings (namespace TEXT PRIMARY KEY, document TEXT NOT NULL)"
STAGE_MAX_AGE_MS = 6 * 3_600_000 + 3 * 30 * 60_000


def _result(value):
    return Response(json.dumps({"result": value}), headers={"content-type": "application/json"})


def _error(code, status, body=None):
    error = {"code": code, "status": status}
    if body is not None:
        error["body"] = body
    return Response(json.dumps({"error": error}), status=status, headers={"content-type": "application/json"})


def _invalid(message):
    return _error("validation_failed", 400, {"message": message})


def _revision(document):
    return hashlib.sha256(document.encode("utf-8")).hexdigest()


def _staged_documents(tables):
    """The documents a stage's tables hold, or the sentence that refuses them."""
    documents = {}
    for table in tables:
        if not isinstance(table, dict) or table.get("name") != TABLE:
            return f"the fixture has one table, {TABLE}"
        for row in table.get("rows", []):
            if not (isinstance(row, list) and len(row) == 2 and all(isinstance(cell, str) for cell in row)):
                return f"a row of {TABLE} is [namespace, document]"
            # A dump names each row key once: a repeat is refused, never folded.
            if row[0] in documents:
                return f"{TABLE} names {row[0]} twice"
            documents[row[0]] = row[1]
    return documents


class SettingsFixtureStore(DurableObject):
    def __init__(self, ctx, env):
        super().__init__(ctx, env)
        self.sql = ctx.storage.sql
        self._ensure_tables()

    def _ensure_tables(self):
        self.sql.exec("CREATE TABLE IF NOT EXISTS documents (namespace TEXT PRIMARY KEY, document TEXT NOT NULL)")
        self.sql.exec(
            "CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL,"
            " committed_id TEXT, committed_tables INTEGER)"
        )
        self.sql.exec("INSERT OR IGNORE INTO meta (id, revision) VALUES (1, 0)")
        self.sql.exec(
            "CREATE TABLE IF NOT EXISTS stage (id INTEGER PRIMARY KEY CHECK (id = 1), stage_id TEXT NOT NULL,"
            " pages TEXT NOT NULL, touched_at REAL NOT NULL)"
        )

    def _meta(self):
        return self.sql.exec("SELECT revision, committed_id, committed_tables FROM meta WHERE id = 1").one()

    def _moved(self):
        self.sql.exec("UPDATE meta SET revision = revision + 1 WHERE id = 1")

    def _stored(self, namespace):
        rows = list(self.sql.exec("SELECT document FROM documents WHERE namespace = ?", namespace).toArray())
        return str(rows[0].document) if rows else None

    def _documents(self):
        return [[str(row.namespace), str(row.document)] for row in self.sql.exec("SELECT namespace, document FROM documents ORDER BY namespace").toArray()]

    def _stage(self):
        rows = list(self.sql.exec("SELECT stage_id, pages, touched_at FROM stage WHERE id = 1").toArray())
        if not rows:
            return None
        return {"stageId": str(rows[0].stage_id), "pages": json.loads(str(rows[0].pages)), "touchedAt": rows[0].touched_at}

    def _put_stage(self, stage_id, pages, now):
        self.sql.exec(
            "INSERT OR REPLACE INTO stage (id, stage_id, pages, touched_at) VALUES (1, ?, ?, ?)", stage_id, json.dumps(pages), now
        )

    async def fetch(self, request):
        payload = json.loads(await request.text())
        operation = payload.get("operation")
        given = payload.get("input")
        given = given if isinstance(given, dict) else {}
        now = Date.now()
        # An abandoned stage is dropped by the next call to its object: no timer.
        held = self._stage()
        if held is not None and now - held["touchedAt"] > STAGE_MAX_AGE_MS:
            self.sql.exec("DELETE FROM stage")

        if operation == "substrat.read-settings":
            if given.get("namespace") != NAMESPACE:
                return _error("settings_unknown", 404)
            document = self._stored(NAMESPACE)
            if document is None:
                return _result({"document": None, "revision": None})
            return _result({"document": document, "revision": _revision(document), "status": STATUS})

        if operation == "substrat.write-settings":
            document = given.get("document")
            if not (document is None or isinstance(document, str)):
                return _invalid("substrat.write-settings takes { namespace, document, ifRevision }")
            if given.get("namespace") != NAMESPACE:
                return _error("settings_unknown", 404)
            stored = self._stored(NAMESPACE)
            current = None if stored is None else _revision(stored)
            if document == stored:
                return _result({"revision": current, "changed": False})
            if given.get("ifRevision") != current:
                return _error("settings_conflict", 409, {"revision": current})
            if document is None:
                self.sql.exec("DELETE FROM documents WHERE namespace = ?", NAMESPACE)
                self._moved()
                return _result({"revision": None, "changed": True})
            try:
                parsed = json.loads(document)
            except ValueError:
                parsed = None
            if not (isinstance(parsed, dict) and parsed.get("ok") is True):
                return _error("settings_refused", 422, {"message": REFUSAL})
            self.sql.exec("INSERT OR REPLACE INTO documents (namespace, document) VALUES (?, ?)", NAMESPACE, document)
            self._moved()
            return _result({"revision": _revision(document), "changed": True})

        if operation == "substrat.selfcheck":
            return _result({"operations": [], "settings": [NAMESPACE]})

        if operation == "substrat.size":
            stage = self._stage()
            documents = sum(len(document.encode("utf-8")) for _, document in self._documents())
            staged = len(json.dumps(stage["pages"]).encode("utf-8")) if stage else 0
            return _result({"bytes": documents + staged})

        if operation == "substrat.wipe":
            self.sql.exec("DELETE FROM documents")
            self.sql.exec("DELETE FROM stage")
            self.sql.exec("UPDATE meta SET committed_id = NULL, committed_tables = NULL WHERE id = 1")
            self._moved()
            return _result({})

        if operation == "substrat.erase":
            # A stage may hold the subject: a restore racing this erase fails at its commit.
            self.sql.exec("DELETE FROM stage")
            return _result({"erased": 0})

        if operation == "substrat.export-page":
            heading = {"name": TABLE, "ddl": DDL, "columns": COLUMNS}
            documents = self._documents()
            pages = [[{**heading, "rows": [row]}] for row in documents] or [[{**heading, "rows": []}]]
            cursor = given.get("cursor")
            at = 0 if cursor is None else int(cursor) if isinstance(cursor, str) and cursor.isdigit() else -1
            if not 0 <= at < len(pages):
                return _invalid("substrat.export-page: the cursor is not one this store gave")
            following = str(at + 1) if at + 1 < len(pages) else None
            return _result({"tables": pages[at], "next": following, "revision": str(self._meta().revision)})

        if operation == "substrat.stage-page":
            stage_id, seq, tables = given.get("stageId"), given.get("seq"), given.get("tables")
            if not (isinstance(stage_id, str) and isinstance(seq, int) and isinstance(tables, list)):
                return _invalid("substrat.stage-page takes { stageId, seq, tables }")
            if self._meta().committed_id == stage_id:
                return _error("stage_refused", 409, {"message": f"stage {stage_id} was committed, and an id is not used again"})
            refused = _staged_documents(tables)
            if isinstance(refused, str):
                return _invalid(refused)
            stage = self._stage()
            # Page 0 of a new stage drops any other.
            if seq == 0 and (stage is None or stage["stageId"] != stage_id):
                stage = {"stageId": stage_id, "pages": []}
            if stage is None or stage["stageId"] != stage_id:
                return _error("stage_refused", 409, {"message": f"no stage {stage_id} to add page {seq} to"})
            if seq < len(stage["pages"]):
                self._put_stage(stage_id, stage["pages"], now)
                return _result({"staged": False})
            if seq > len(stage["pages"]):
                return _invalid(f"stage {stage_id} holds {len(stage['pages'])} pages, not {seq}")
            self._put_stage(stage_id, [*stage["pages"], tables], now)
            return _result({"staged": True})

        if operation == "substrat.commit-stage":
            stage_id = given.get("stageId")
            stage = self._stage()
            if stage is None or stage["stageId"] != stage_id:
                # The stage last committed answers again with the same count, and changes nothing.
                meta = self._meta()
                if meta.committed_id is not None and meta.committed_id == stage_id:
                    return _result({"tables": meta.committed_tables})
                return _error("stage_refused", 409, {"message": f"no stage {stage_id} to commit"})
            tables = [table for page in stage["pages"] for table in page]
            documents = _staged_documents(tables)
            if isinstance(documents, str):
                return _invalid(documents)
            count = len({table["name"] for table in tables})
            self.sql.exec("DELETE FROM documents")
            for namespace, document in documents.items():
                self.sql.exec("INSERT INTO documents (namespace, document) VALUES (?, ?)", namespace, document)
            self.sql.exec("DELETE FROM stage")
            self.sql.exec("UPDATE meta SET committed_id = ?, committed_tables = ? WHERE id = 1", stage_id, count)
            self._moved()
            return _result({"tables": count})

        if operation == "substrat.discard-stage":
            stage = self._stage()
            dropped = stage is not None and stage["stageId"] == given.get("stageId")
            if dropped:
                self.sql.exec("DELETE FROM stage")
            return _result({"discarded": dropped})

        return _error("unknown_operation", 400)
