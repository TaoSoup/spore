// scripts/alias-clean.mjs (Fable plan step 4a): lists the loose stored aliases (dry run, read-only) and deletes them only
// with --apply after a backup. Over a temp database only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Db } from "../lib/db.mjs";
import { planAliasClean, applyAliasClean, parseArgs } from "../scripts/alias-clean.mjs";

test("dry run lists the loose aliases with their reasons and span counts; --apply deletes only them after the backup; coin_refs untouched", () => {
  const dir = mkdtempSync(join(tmpdir(), "alias-clean-")), file = join(dir, "a.sqlite");
  try {
    const d = new Db(file);
    const wb = d.entAdd({ name: "Warren Buffett", kind: "person", key: "warren buffett", at: 1 });
    for (const a of ["warren buffett", "warren", "buffett", "him", "warrenbuffett", "oracle of omaha"]) d.aliasAdd(a, wb);
    d.refsReplace("m1", [{ entityId: wb, how: "ref", span: "Warren", at: 1 }]);
    d.refsReplace("m2", [{ entityId: wb, how: "ref", span: "warren", at: 1 }]);
    d.close();
    const ro = new DatabaseSync(file, { readOnly: true });
    const rows = planAliasClean(ro);
    ro.close();
    // a nickname shares no word with the key: listed too (a wrong 2-word link cannot be told from it)
    assert.deepEqual(rows.map((r) => [r.alias, r.why, r.refs]), [["him", "weak", 0], ["oracle of omaha", "other_words", 0], ["warren", "given_name", 2]]);
    assert.throws(() => parseArgs(["--apply", "--db=x"]), /--backup/);
    assert.throws(() => parseArgs([]), /--db/);
    const rw = new DatabaseSync(file), backup = join(dir, "b.json");
    assert.equal(applyAliasClean(rw, rows, backup), 3);
    assert.throws(() => applyAliasClean(rw, rows, backup), /exists already/);
    assert.deepEqual(rw.prepare("SELECT alias FROM entity_aliases ORDER BY alias").all().map((r) => r.alias), ["buffett", "warren buffett", "warrenbuffett"]);
    assert.equal(Number(rw.prepare("SELECT count(*) n FROM coin_refs").get().n), 2);
    rw.close();
    assert.ok(existsSync(backup) && JSON.parse(readFileSync(backup, "utf8")).rows.length === 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
