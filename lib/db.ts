import { createClient } from "@libsql/client/web";
import fs from "fs";
import path from "path";
import os from "os";

const FALLBACK_FILE = path.join(os.tmpdir(), "local_sqlite_fallback.json");

let inMemoryDb: any = null;

function loadLocalData() {
  if (inMemoryDb) {
    return inMemoryDb;
  }
  try {
    if (fs.existsSync(FALLBACK_FILE)) {
      const content = fs.readFileSync(FALLBACK_FILE, "utf-8");
      inMemoryDb = JSON.parse(content);
      return inMemoryDb;
    }
  } catch (e) {
    console.error("Failed to load local fallback DB file:", e);
  }
  inMemoryDb = {
    "Reports Settings": {},
    "Reports Data": [],
    "Centers": [
      {
        id: "center-1",
        name: "مستشفى المنيا الجامعى للعيون",
        hospital_name: "مستشفى المنيا الجامعى للعيون",
        inspection_days: "[6,0,1,2,3,4,5]",
        created_at: new Date().toISOString()
      },
      {
        id: "center-2",
        name: "مركز صحة الأسرة بالمنيا",
        hospital_name: "مركز صحة الأسرة بالمنيا",
        inspection_days: "[6,0,1,2,3,4,5]",
        created_at: new Date().toISOString()
      }
    ]
  };
  return inMemoryDb;
}

function saveLocalData(data: any) {
  inMemoryDb = data;
  try {
    fs.writeFileSync(FALLBACK_FILE, JSON.stringify(data, null, 2), "utf-8");
  } catch (e) {
    console.error("Failed to save local fallback DB file:", e);
  }
}

const localDbExecutor = {
  _isBatching: false,
  execute: async (sqlObj: any, args?: any) => {
    let sql = "";
    let queryArgs: any[] = [];
    if (typeof sqlObj === "object" && sqlObj !== null) {
      sql = sqlObj.sql || "";
      queryArgs = sqlObj.args || [];
    } else {
      sql = String(sqlObj);
      queryArgs = args || [];
    }

    const normalizedSql = sql.replace(/\s+/g, " ").trim();

    // Helper to extract positional ? arg index for a clause
    const getArgForClause = (clause: string) => {
      const idx = normalizedSql.indexOf(clause);
      if (idx === -1) return undefined;
      const prefix = normalizedSql.slice(0, idx);
      const qCount = (prefix.match(/\?/g) || []).length;
      return queryArgs[qCount];
    };

    // 1. Create table, alter table and index no-ops
    if (
      normalizedSql.toUpperCase().startsWith("CREATE TABLE") ||
      normalizedSql.toUpperCase().startsWith("CREATE INDEX") ||
      normalizedSql.toUpperCase().startsWith("ALTER TABLE")
    ) {
      return { rows: [] };
    }

    // 2. Centers count
    if (normalizedSql.includes('COUNT(*) as count FROM "Centers"')) {
      const data = loadLocalData();
      const count = (data["Centers"] || []).length;
      return { rows: [{ count }] };
    }

    // 3. Select Centers
    if (normalizedSql.toUpperCase().startsWith('SELECT') && normalizedSql.includes('FROM "Centers"')) {
      const data = loadLocalData();
      let list = [...(data["Centers"] || [])];
      if (normalizedSql.includes("WHERE name = ?")) {
        const targetName = queryArgs[0];
        list = list.filter((c: any) => c.name === targetName);
      }
      if (normalizedSql.includes("ORDER BY created_at ASC")) {
        list.sort((a: any, b: any) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
      }
      if (normalizedSql.includes("LIMIT 1")) {
        list = list.slice(0, 1);
      }
      return { rows: list };
    }

    // 4. Insert / replace Center
    if (normalizedSql.includes('INTO "Centers"')) {
      const data = loadLocalData();
      if (!data["Centers"]) data["Centers"] = [];
      const hasInspectionDaysCol = normalizedSql.includes("inspection_days");
      const newCenter = {
        id: queryArgs[0] || Date.now().toString(),
        name: queryArgs[1] || "",
        hospital_name: queryArgs[2] || queryArgs[1] || "",
        created_at: queryArgs[3] || new Date().toISOString(),
        inspection_days: hasInspectionDaysCol
          ? String(queryArgs[4] ?? "[6,0,1,2,3,4,5]")
          : "[6,0,1,2,3,4,5]"
      };
      const existingIdx = data["Centers"].findIndex((c: any) => c.name === newCenter.name);
      if (existingIdx >= 0) {
        data["Centers"][existingIdx] = newCenter;
      } else {
        data["Centers"].push(newCenter);
      }
      if (localDbExecutor._isBatching) {
        inMemoryDb = data;
      } else {
        saveLocalData(data);
      }
      return { rows: [] };
    }

    // 4b. Update Center (hospital_name and/or inspection_days)
    if (normalizedSql.includes('UPDATE "Centers"')) {
      const data = loadLocalData();
      const whereIdx = normalizedSql.indexOf(" WHERE ");
      const setIdx = normalizedSql.indexOf(" SET ");
      const setPart = setIdx >= 0 && whereIdx > setIdx ? normalizedSql.slice(setIdx + 5, whereIdx) : "";
      const setFields = setPart
        .split(",")
        .map(s => s.trim().split("=")[0].trim())
        .filter(Boolean);
      const updates: Record<string, any> = {};
      let argCursor = 0;
      for (const field of setFields) {
        updates[field] = queryArgs[argCursor++];
      }
      const targetName = String(queryArgs[argCursor] ?? "");
      data["Centers"] = (data["Centers"] || []).map((c: any) =>
        c.name === targetName ? { ...c, ...updates } : c
      );
      if (localDbExecutor._isBatching) {
        inMemoryDb = data;
      } else {
        saveLocalData(data);
      }
      return { rows: [] };
    }

    // 5. Delete Center
    if (normalizedSql.includes('DELETE FROM "Centers"')) {
      const data = loadLocalData();
      if (normalizedSql.includes("WHERE name = ?")) {
        const targetName = queryArgs[0];
        data["Centers"] = (data["Centers"] || []).filter((c: any) => c.name !== targetName);
      } else {
        data["Centers"] = [];
      }
      if (localDbExecutor._isBatching) {
        inMemoryDb = data;
      } else {
        saveLocalData(data);
      }
      return { rows: [] };
    }

    // 6. Settings count
    if (normalizedSql.includes('COUNT(*) as count FROM "Reports Settings"')) {
      const data = loadLocalData();
      const count = Object.keys(data["Reports Settings"] || {}).length;
      return { rows: [{ count }] };
    }

    // 7. Reports count
    if (normalizedSql.includes('COUNT(*) as count FROM "Reports Data"')) {
      const data = loadLocalData();
      let count = (data["Reports Data"] || []).length;
      if (normalizedSql.includes("WHERE center_name = ?")) {
        const cName = queryArgs[0];
        count = (data["Reports Data"] || []).filter((r: any) => (r.center_name || "") === cName).length;
      }
      return { rows: [{ count }] };
    }

    // 8. Select settings
    if (normalizedSql.includes('SELECT key, value FROM "Reports Settings"')) {
      const data = loadLocalData();
      let entries = Object.entries(data["Reports Settings"] || {});
      if (normalizedSql.includes("WHERE key = ?")) {
        const k = queryArgs[0];
        entries = entries.filter(([key]) => key === k);
      }
      const rows = entries.map(([key, value]) => ({
        key,
        value
      }));
      return { rows };
    }

    // 9. Delete settings (e.g. when center is deleted)
    if (normalizedSql.includes('DELETE FROM "Reports Settings"')) {
      const data = loadLocalData();
      if (normalizedSql.includes("WHERE key = ?")) {
        const k = queryArgs[0];
        delete (data["Reports Settings"] || {})[k];
      } else if (normalizedSql.includes("WHERE key LIKE ?")) {
        const prefix = String(queryArgs[0] || '').replace('%', '');
        for (const k of Object.keys(data["Reports Settings"] || {})) {
          if (k.startsWith(prefix)) {
            delete data["Reports Settings"][k];
          }
        }
      }
      if (localDbExecutor._isBatching) {
        inMemoryDb = data;
      } else {
        saveLocalData(data);
      }
      return { rows: [] };
    }

    // 10. Insert / replace settings
    if (normalizedSql.includes('INSERT OR REPLACE INTO "Reports Settings"')) {
      const data = loadLocalData();
      const k = queryArgs[0];
      const v = queryArgs[1];
      if (!data["Reports Settings"]) data["Reports Settings"] = {};
      data["Reports Settings"][k] = v;
      if (localDbExecutor._isBatching) {
        inMemoryDb = data;
      } else {
        saveLocalData(data);
      }
      return { rows: [] };
    }

    // 11. Delete reports (most specific WHERE clauses first!)
    if (normalizedSql.includes('DELETE FROM "Reports Data"')) {
      const data = loadLocalData();
      if (normalizedSql.includes("report_date = ?")) {
        const rDate = String(getArgForClause("report_date = ?") || "");
        const rPeriod = normalizedSql.includes("period, '') = ?")
          ? String(getArgForClause("period, '') = ?") || "")
          : normalizedSql.includes("period = ?")
            ? String(getArgForClause("period = ?") || "")
            : null;
        const rDept = normalizedSql.includes("department, '') = ?")
          ? String(getArgForClause("department, '') = ?") || "")
          : normalizedSql.includes("department = ?")
            ? String(getArgForClause("department = ?") || "")
            : null;
        const rInsp = normalizedSql.includes("inspector, '') = ?")
          ? String(getArgForClause("inspector, '') = ?") || "")
          : normalizedSql.includes("inspector = ?")
            ? String(getArgForClause("inspector = ?") || "")
            : null;
        const cName = normalizedSql.includes("center_name = ?") ? String(getArgForClause("center_name = ?") || "") : null;
        const includeBlankCenter = normalizedSql.includes("center_name = '' OR center_name IS NULL");
        data["Reports Data"] = (data["Reports Data"] || []).filter((r: any) => {
          const matchDate = String(r.report_date || "") === rDate;
          const matchPeriod = rPeriod === null || String(r.period || "") === rPeriod;
          const matchDept = rDept === null || String(r.department || "") === rDept;
          const matchInsp = rInsp === null || String(r.inspector || "") === rInsp;
          const rowCenter = String(r.center_name || "");
          const matchCenter = cName === null || rowCenter === cName || (includeBlankCenter && rowCenter.trim() === "");
          return !(matchDate && matchPeriod && matchDept && matchInsp && matchCenter);
        });
      } else if (normalizedSql.includes("WHERE year = ? AND month = ? AND center_name = ?")) {
        const y = Number(queryArgs[0]);
        const m = Number(queryArgs[1]);
        const cName = String(queryArgs[2] || "");
        data["Reports Data"] = (data["Reports Data"] || []).filter(
          (r: any) => !(Number(r.year) === y && Number(r.month) === m && (r.center_name || "") === cName)
        );
      } else if (normalizedSql.includes("WHERE center_name = ? AND year = ? AND month = ?")) {
        const cName = String(queryArgs[0] || "");
        const y = Number(queryArgs[1]);
        const m = Number(queryArgs[2]);
        data["Reports Data"] = (data["Reports Data"] || []).filter(
          (r: any) => !((r.center_name || "") === cName && Number(r.year) === y && Number(r.month) === m)
        );
      } else if (normalizedSql.includes("WHERE year = ? AND month = ?")) {
        const y = Number(queryArgs[0]);
        const m = Number(queryArgs[1]);
        data["Reports Data"] = (data["Reports Data"] || []).filter(
          (r: any) => !(Number(r.year) === y && Number(r.month) === m)
        );
      } else if (normalizedSql.includes("WHERE center_name = ?")) {
        const cName = String(queryArgs[0] || "");
        data["Reports Data"] = (data["Reports Data"] || []).filter(
          (r: any) => (r.center_name || "") !== cName
        );
      } else {
        data["Reports Data"] = [];
      }
      if (localDbExecutor._isBatching) {
        inMemoryDb = data;
      } else {
        saveLocalData(data);
      }
      return { rows: [] };
    }

    // 12. Insert reports (with center_name support)
    if (normalizedSql.includes('INSERT INTO "Reports Data"')) {
      const data = loadLocalData();
      if (!data["Reports Data"]) data["Reports Data"] = [];
      const maxId = data["Reports Data"].reduce(
        (max: number, r: any) => Math.max(max, Number(r.id) || 0),
        0
      );
      const newRecord = {
        id: maxId + 1,
        report_date: queryArgs[0] !== undefined ? String(queryArgs[0]) : "",
        month: queryArgs[1] !== undefined ? Number(queryArgs[1]) : null,
        year: queryArgs[2] !== undefined ? Number(queryArgs[2]) : null,
        period: queryArgs[3] !== undefined ? String(queryArgs[3]) : "",
        department: queryArgs[4] !== undefined ? String(queryArgs[4]) : "",
        inspector: queryArgs[5] !== undefined ? String(queryArgs[5]) : "",
        supervisor: queryArgs[6] !== undefined ? String(queryArgs[6]) : "",
        procedure: queryArgs[7] !== undefined ? String(queryArgs[7]) : "",
        status: queryArgs[8] !== undefined ? String(queryArgs[8]) : "",
        note: queryArgs[9] !== undefined ? String(queryArgs[9]) : "",
        rec: queryArgs[10] !== undefined ? String(queryArgs[10]) : "",
        timestamp: queryArgs[11] !== undefined ? String(queryArgs[11]) : "",
        center_name: queryArgs[12] !== undefined ? String(queryArgs[12]) : ""
      };
      data["Reports Data"].push(newRecord);
      if (localDbExecutor._isBatching) {
        inMemoryDb = data;
      } else {
        saveLocalData(data);
      }
      return { rows: [] };
    }

    // 13. Select dashboard metrics
    if (normalizedSql.includes('SELECT report_date, department, status FROM "Reports Data"')) {
      const data = loadLocalData();
      let list = [...(data["Reports Data"] || [])];
      if (normalizedSql.includes("center_name = ?")) {
        const cName = String(getArgForClause("center_name = ?") || "");
        list = list.filter((r: any) => (r.center_name || "") === cName);
      }
      if (normalizedSql.includes("year = ?")) {
        const y = Number(getArgForClause("year = ?"));
        list = list.filter((r: any) => Number(r.year) === y);
      }
      list.sort((a: any, b: any) => String(b.report_date || "").localeCompare(String(a.report_date || "")));
      if (normalizedSql.includes("LIMIT ?")) {
        const lim = Number(getArgForClause("LIMIT ?") || 5000);
        list = list.slice(0, lim);
      }
      const rows = list.map((r: any) => ({
        report_date: r.report_date,
        department: r.department,
        status: r.status,
        center_name: r.center_name || ""
      }));
      return { rows };
    }

    // 13b. Select distinct saved report dates (and optionally departments) for a month/center
    if (normalizedSql.includes('SELECT DISTINCT report_date, department FROM "Reports Data"')) {
      const data = loadLocalData();
      let list = [...(data["Reports Data"] || [])];
      if (normalizedSql.includes("center_name = ?")) {
        const targetCenter = String(getArgForClause("center_name = ?") || "");
        list = list.filter((r: any) => (r.center_name || "") === targetCenter);
      }
      if (normalizedSql.includes("year = ?")) {
        const y = Number(getArgForClause("year = ?"));
        list = list.filter((r: any) => Number(r.year) === y);
      }
      if (normalizedSql.includes("month = ?")) {
        const m = Number(getArgForClause("month = ?"));
        list = list.filter((r: any) => Number(r.month) === m);
      }
      const seen = new Set<string>();
      const rows: any[] = [];
      for (const r of list) {
        const d = String(r.report_date || "").trim();
        const dept = String(r.department || "").trim();
        const key = `${d}|||${dept}`;
        if (!seen.has(key)) {
          seen.add(key);
          rows.push({ report_date: d, department: dept });
        }
      }
      rows.sort((a, b) => a.report_date.localeCompare(b.report_date));
      return { rows };
    }

    if (normalizedSql.includes('SELECT DISTINCT report_date FROM "Reports Data"')) {
      const data = loadLocalData();
      let list = [...(data["Reports Data"] || [])];
      if (normalizedSql.includes("center_name = ?")) {
        const targetCenter = String(getArgForClause("center_name = ?") || "");
        list = list.filter((r: any) => (r.center_name || "") === targetCenter);
      }
      if (normalizedSql.includes("year = ?")) {
        const y = Number(getArgForClause("year = ?"));
        list = list.filter((r: any) => Number(r.year) === y);
      }
      if (normalizedSql.includes("month = ?")) {
        const m = Number(getArgForClause("month = ?"));
        list = list.filter((r: any) => Number(r.month) === m);
      }
      const uniqueDates = Array.from(
        new Set(list.map((r: any) => String(r.report_date || "").trim()).filter(Boolean))
      ).sort();
      return { rows: uniqueDates.map(report_date => ({ report_date })) };
    }

    // 13c. Select latest saved report_date (ORDER BY id DESC LIMIT 1)
    if (normalizedSql.includes('SELECT report_date FROM "Reports Data"') && normalizedSql.includes("ORDER BY id DESC LIMIT 1")) {
      const data = loadLocalData();
      let list = [...(data["Reports Data"] || [])];
      if (normalizedSql.includes("center_name = ?")) {
        const targetCenter = String(getArgForClause("center_name = ?") || "");
        list = list.filter((r: any) => (r.center_name || "") === targetCenter);
      }
      list.sort((a: any, b: any) => (Number(b.id) || 0) - (Number(a.id) || 0));
      return { rows: list.length > 0 ? [{ report_date: String(list[0].report_date || "") }] : [] };
    }

    // 13d. Update Reports Data (propagating edited observation note/rec or remapped inspection dates)
    if (normalizedSql.startsWith('UPDATE "Reports Data" SET')) {
      const data = loadLocalData();
      const whereIdx = normalizedSql.indexOf(" WHERE ");
      const setPart = whereIdx >= 0 ? normalizedSql.slice('UPDATE "Reports Data" SET '.length, whereIdx) : "";
      const wherePart = whereIdx >= 0 ? normalizedSql.slice(whereIdx + " WHERE ".length) : "";

      const setFields = setPart.split(",").map(s => s.trim().split("=")[0].trim()).filter(Boolean);
      const updates: Record<string, any> = {};
      let argCursor = 0;
      for (const field of setFields) {
        const rawVal = queryArgs[argCursor++];
        if (field === "month" || field === "year") {
          updates[field] = Number(rawVal);
        } else {
          updates[field] = String(rawVal ?? "");
        }
      }

      let filterCenter: string | null = null;
      if (wherePart.includes("center_name = ?")) {
        filterCenter = String(queryArgs[argCursor++] ?? "");
      }
      const requireStatusNo = wherePart.includes("status = 'No'");
      const requireStatusNotNo = wherePart.includes("status != 'No'");

      const remainingMatchers = queryArgs.slice(argCursor).map(v => String(v ?? ""));

      let changed = false;
      data["Reports Data"] = (data["Reports Data"] || []).map((r: any) => {
        if (filterCenter !== null && String(r.center_name || "") !== filterCenter) return r;
        if (requireStatusNo && String(r.status || "") !== "No") return r;
        if (requireStatusNotNo && String(r.status || "") === "No") return r;

        const rNote = String(r.note || "");
        const rProc = String(r.procedure || "");
        const rDate = String(r.report_date || "");
        let matched = false;
        if (wherePart.includes("report_date = ?")) {
          matched = rDate === remainingMatchers[0];
        } else if (wherePart.includes("note = ?")) {
          const oldNoteArg = remainingMatchers[0];
          const oldProcArg1 = remainingMatchers[1];
          const oldProcArg2 = remainingMatchers[2];
          matched = rNote === oldNoteArg || rProc === oldProcArg1 || (oldProcArg2 !== undefined && rProc === oldProcArg2);
        } else if (wherePart.includes("procedure = ?")) {
          const oldProcArg1 = remainingMatchers[0];
          const oldProcArg2 = remainingMatchers[1];
          matched = rProc === oldProcArg1 || (oldProcArg2 !== undefined && rProc === oldProcArg2);
        }

        if (!matched) return r;
        changed = true;
        return { ...r, ...updates };
      });

      if (changed) {
        if (localDbExecutor._isBatching) {
          inMemoryDb = data;
        } else {
          saveLocalData(data);
        }
      }
      return { rows: [] };
    }

    // 13e. Legacy blank-center existence check
    if (normalizedSql.includes('SELECT 1 AS has_legacy FROM "Reports Data"')) {
      const data = loadLocalData();
      const hasLegacy = (data["Reports Data"] || []).some((r: any) => !r.center_name || String(r.center_name).trim() === "");
      return { rows: hasLegacy ? [{ has_legacy: 1 }] : [] };
    }

    // 13f. Archive grouped report summaries (zero silent truncation on evaluation row count)
    if (normalizedSql.includes('GROUP BY report_date') && normalizedSql.includes('FROM "Reports Data"')) {
      const data = loadLocalData();
      let list = [...(data["Reports Data"] || [])];

      if (normalizedSql.includes("center_name = ?")) {
        const targetCenter = String(getArgForClause("center_name = ?") || "");
        const includeBlankCenter = normalizedSql.includes("center_name = '' OR center_name IS NULL");
        list = list.filter((r: any) => {
          const rc = String(r.center_name || "");
          return rc === targetCenter || (includeBlankCenter && rc.trim() === "");
        });
      }
      if (normalizedSql.includes("report_date >= ?")) {
        const start = String(getArgForClause("report_date >= ?") || "");
        list = list.filter((r: any) => String(r.report_date || "") >= start);
      }
      if (normalizedSql.includes("report_date <= ?")) {
        const end = String(getArgForClause("report_date <= ?") || "");
        list = list.filter((r: any) => String(r.report_date || "") <= end);
      }
      if (normalizedSql.includes("department = ?")) {
        const dept = String(getArgForClause("department = ?") || "");
        list = list.filter((r: any) => String(r.department || "") === dept);
      }
      if (normalizedSql.includes("inspector = ?")) {
        const insp = String(getArgForClause("inspector = ?") || "");
        list = list.filter((r: any) => String(r.inspector || "") === insp);
      }

      const grouped = new Map<string, any>();
      for (const r of list) {
        const report_date = String(r.report_date || "");
        const period = String(r.period || "");
        const department = String(r.department || "");
        const inspector = String(r.inspector || "");
        const key = `${report_date}|||${period}|||${department}|||${inspector}`;
        let entry = grouped.get(key);
        if (!entry) {
          entry = {
            report_date,
            period,
            department,
            inspector,
            supervisor: "",
            yes_count: 0,
            no_count: 0,
            total_rows: 0,
            row_center_name: "",
            _maxId: 0
          };
          grouped.set(key, entry);
        }
        const sup = String(r.supervisor || "").trim();
        if (sup && (!entry.supervisor || sup > entry.supervisor)) {
          entry.supervisor = sup;
        }
        if (r.status === "Yes") entry.yes_count++;
        if (r.status === "No") entry.no_count++;
        entry.total_rows++;
        const rc = String(r.center_name || "");
        if (rc && rc > entry.row_center_name) entry.row_center_name = rc;
        entry._maxId = Math.max(entry._maxId, Number(r.id) || 0);
      }

      const rows = Array.from(grouped.values()).sort((a, b) => {
        const dCmp = String(b.report_date || "").localeCompare(String(a.report_date || ""));
        return dCmp !== 0 ? dCmp : b._maxId - a._maxId;
      });
      return { rows };
    }

    // 14. Select reports with explicit columns (governed query without SELECT *)
    if (normalizedSql.includes('FROM "Reports Data"')) {
      const data = loadLocalData();
      let list = [...(data["Reports Data"] || [])];

      if (normalizedSql.includes("center_name = ?")) {
        const targetCenter = String(getArgForClause("center_name = ?") || "");
        const includeBlankCenter = normalizedSql.includes("center_name = '' OR center_name IS NULL");
        list = list.filter((r: any) => {
          const rc = String(r.center_name || "");
          return rc === targetCenter || (includeBlankCenter && rc.trim() === "");
        });
      }
      if (normalizedSql.includes("report_date = ?")) {
        const filterVal = String(getArgForClause("report_date = ?") || "");
        list = list.filter((r: any) => r.report_date === filterVal);
      }
      if (normalizedSql.includes("year = ?")) {
        const y = Number(getArgForClause("year = ?"));
        list = list.filter((r: any) => Number(r.year) === y);
      }
      if (normalizedSql.includes("month = ?")) {
        const m = Number(getArgForClause("month = ?"));
        list = list.filter((r: any) => Number(r.month) === m);
      }
      if (normalizedSql.includes("report_date >= ?")) {
        const start = String(getArgForClause("report_date >= ?") || "");
        list = list.filter((r: any) => r.report_date >= start);
      }
      if (normalizedSql.includes("report_date <= ?")) {
        const end = String(getArgForClause("report_date <= ?") || "");
        list = list.filter((r: any) => r.report_date <= end);
      }
      if (normalizedSql.includes("department = ?")) {
        const dept = String(getArgForClause("department = ?") || "");
        list = list.filter((r: any) => String(r.department || "") === dept);
      }
      if (normalizedSql.includes("inspector = ?")) {
        const insp = String(getArgForClause("inspector = ?") || "");
        list = list.filter((r: any) => String(r.inspector || "") === insp);
      }
      if (normalizedSql.includes("status = 'No'")) {
        list = list.filter((r: any) => String(r.status || "") === "No");
      }

      if (normalizedSql.includes("ORDER BY report_date DESC, id ASC")) {
        list.sort((a: any, b: any) => {
          const dCmp = String(b.report_date || "").localeCompare(String(a.report_date || ""));
          return dCmp !== 0 ? dCmp : (Number(a.id) || 0) - (Number(b.id) || 0);
        });
      } else {
        list.sort((a: any, b: any) => {
          const dCmp = String(b.report_date || "").localeCompare(String(a.report_date || ""));
          return dCmp !== 0 ? dCmp : (Number(b.id) || 0) - (Number(a.id) || 0);
        });
      }
      if (normalizedSql.includes("LIMIT ?")) {
        const lim = Number(getArgForClause("LIMIT ?") || 2500);
        list = list.slice(0, lim);
      }

      return { rows: list };
    }

    // Default return
    return { rows: [] };
  },

  batch: async (statements: any, mode?: any) => {
    const results = [];
    localDbExecutor._isBatching = true;
    try {
      for (const stmt of statements) {
        results.push(await localDbExecutor.execute(stmt));
      }
    } finally {
      localDbExecutor._isBatching = false;
    }
    if (inMemoryDb) {
      saveLocalData(inMemoryDb);
    }
    return results;
  }
};

let dbInstance: ReturnType<typeof createClient> | null = null;

export function getDb() {
  const url = process.env.TURSO_DATABASE_URL;
  if (!url) {
    console.warn("⚠️ TURSO_DATABASE_URL environment variable is not defined. Using local JSON-based SQLite engine fallback.");
    return localDbExecutor as any;
  }

  if (!dbInstance) {
    const authToken = process.env.TURSO_AUTH_TOKEN;
    dbInstance = createClient({
      url,
      authToken: authToken || "",
    });
  }
  return dbInstance;
}

// Export the db proxy to avoid startup crashes if env variables are not set yet
export const db = {
  execute: async (sql: any, args?: any) => {
    return getDb().execute(sql, args);
  },
  batch: async (statements: any, mode?: any) => {
    return getDb().batch(statements, mode);
  }
};

/**
 * Automatically create the application tables if they do not exist
 */
export async function createInfectionTable() {
  try {
    // 0. Create "Centers" table
    await db.execute(`
      CREATE TABLE IF NOT EXISTS "Centers" (
        id TEXT PRIMARY KEY,
        name TEXT UNIQUE NOT NULL,
        hospital_name TEXT,
        created_at TEXT,
        inspection_days TEXT DEFAULT '[6,0,1,2,3,4,5]'
      );
    `);
    try {
      await db.execute(`ALTER TABLE "Centers" ADD COLUMN inspection_days TEXT DEFAULT '[6,0,1,2,3,4,5]'`);
    } catch {
      // Column might already exist
    }
    console.log("تم التأكد من تصميم جدول المراكز 'Centers' بنجاح!");

    // 1. Create "Reports Settings" table (instead of settings)
    await db.execute(`
      CREATE TABLE IF NOT EXISTS "Reports Settings" (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    console.log("تم التأكد من تصميم جدول الإعدادات 'Reports Settings' بنجاح!");

    // 2. Create "Reports Data" table (instead of reports_data)
    await db.execute(`
      CREATE TABLE IF NOT EXISTS "Reports Data" (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        report_date TEXT NOT NULL,
        month INTEGER,
        year INTEGER,
        period TEXT,
        department TEXT,
        inspector TEXT,
        supervisor TEXT,
        procedure TEXT,
        status TEXT,
        note TEXT,
        rec TEXT,
        timestamp TEXT,
        center_name TEXT DEFAULT ''
      );
    `);
    console.log("تم التأكد من تصميم جدول التقارير 'Reports Data' بنجاح!");

    // Check if center_name column exists for existing tables
    try {
      await db.execute('ALTER TABLE "Reports Data" ADD COLUMN center_name TEXT DEFAULT ""');
    } catch {
      // Column might already exist
    }

    // 3. Create mandatory & covering indexes to eliminate Full Table Scans and minimize Cloud Row Reads in Turso
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_date ON "Reports Data"(report_date);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_year_month ON "Reports Data"(year, month);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_year ON "Reports Data"(year);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_dept ON "Reports Data"(department);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_inspector ON "Reports Data"(inspector);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_date_dept ON "Reports Data"(report_date, department);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_status ON "Reports Data"(status);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_center ON "Reports Data"(center_name);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_center_date ON "Reports Data"(center_name, report_date);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_center_year_month ON "Reports Data"(center_name, year, month, report_date DESC);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_dashboard_cover ON "Reports Data"(center_name, report_date DESC, department, status);`);
    await db.execute(`CREATE INDEX IF NOT EXISTS idx_reports_center_status_date ON "Reports Data"(center_name, status, report_date DESC);`);
    console.log("تم التأكد من بناء الفهارس المركبة والمغطية (Composite & Covering Indexes) بنجاح لترشيد استهلاك القراءات السحابية!");

  } catch (error) {
    console.error("Error creating tables:", error);
  }
}

/**
 * Example function to add a record as requested by the user
 */
export async function addIncident(type: string, date: string, staff: string) {
  await db.execute({
    sql: "INSERT INTO inf_incidents (incident_type, report_date, staff_name) VALUES (?, ?, ?)",
    args: [type, date, staff],
  });
}
