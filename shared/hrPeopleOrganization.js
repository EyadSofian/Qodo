const partsOf = (value) =>
  typeof value === "string"
    ? value
        .split(/\s*\/\s*/)
        .map((part) => part.trim())
        .filter(Boolean)
    : [];
const leafOf = (value) => partsOf(value).at(-1) || "";
const sectorOf = (parts) =>
  [...parts].reverse().find((part) => /\bsector\b|قطاع/i.test(part)) || "";
const keyOf = (value) =>
  leafOf(value).normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** A display projection only: source HR records and Odoo are never rewritten. */
export function peopleOrganization(profile = {}, row = null, index = null) {
  const relation = Array.isArray(row?.department_id) ? row.department_id : null;
  const suppliedPath = partsOf(relation?.[1]);
  const ancestry = [];
  const seen = new Set();
  let id = relation?.[0];
  while (id && !seen.has(id) && seen.size < 50) {
    seen.add(id);
    const node = index?.departments?.get(id);
    if (!node) break;
    if (node.name) ancestry.unshift(leafOf(node.name));
    id = Array.isArray(node.parent_id) ? node.parent_id[0] : null;
  }
  const path = suppliedPath.length >= ancestry.length ? suppliedPath : ancestry;
  const odooDepartment =
    leafOf(index?.departments?.get(relation?.[0])?.name) || path.at(-1) || "";
  const hrDepartment = leafOf(profile.department);
  const hrSector = String(profile.sector || "").trim();
  if (!odooDepartment) {
    return {
      department: hrDepartment,
      sector: hrSector || sectorOf(partsOf(profile.department)),
      organizationSource: hrDepartment || hrSector ? "hr" : "unassigned",
      organizationPath: [hrSector, hrDepartment].filter(Boolean).join(" / "),
      organizationMismatch: false,
      hrDepartment,
      hrSector,
    };
  }
  const sector = sectorOf(path);
  return {
    department: odooDepartment,
    sector,
    organizationSource: "odoo",
    organizationPath: path.join(" / "),
    organizationMismatch: Boolean(
      (hrDepartment && keyOf(hrDepartment) !== keyOf(odooDepartment)) ||
        (hrSector && sector && keyOf(hrSector) !== keyOf(sector)),
    ),
    hrDepartment,
    hrSector,
  };
}
