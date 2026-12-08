import assert from "node:assert/strict";
import { test } from "node:test";
import { peopleOrganization } from "../shared/hrPeopleOrganization.js";
const departments = new Map([
  [1, { name: "Board", parent_id: false }],
  [2, { name: "CEO", parent_id: [1, "Board"] }],
  [3, { name: "eLearning Sector", parent_id: [2, "Board / CEO"] }],
  [
    4,
    {
      name: "LMS Department",
      parent_id: [3, "Board / CEO / eLearning Sector"],
    },
  ],
]);
test("a linked HR employee and an Odoo-only employee use the same department and sector", () => {
  const row = {
    department_id: [4, "Board / CEO / eLearning Sector / LMS Department"],
  };
  const hr = peopleOrganization(
    { department: "LMS Department", sector: "eLearning Sector" },
    row,
    { departments },
  );
  const odoo = peopleOrganization({}, row, { departments });
  assert.equal(hr.department, "LMS Department");
  assert.equal(hr.sector, "eLearning Sector");
  assert.equal(hr.organizationMismatch, false);
  assert.equal(odoo.department, hr.department);
  assert.equal(odoo.sector, hr.sector);
  assert.equal(odoo.organizationSource, "odoo");
});
test("a leaf-only department display gets its sector through the actual parent ids", () => {
  const result = peopleOrganization(
    {},
    { department_id: [4, "LMS Department"] },
    { departments },
  );
  assert.equal(result.sector, "eLearning Sector");
  assert.equal(
    result.organizationPath,
    "Board / CEO / eLearning Sector / LMS Department",
  );
});
test("when the department catalogue is unavailable the supplied Odoo path is still split correctly", () => {
  const result = peopleOrganization(
    {},
    { department_id: [4, "Board / CEO / eLearning Sector / LMS Department"] },
  );
  assert.equal(result.department, "LMS Department");
  assert.equal(result.sector, "eLearning Sector");
});
test("a live department change is flagged and retains the HR classification without rewriting it", () => {
  const profile = {
    department: "Video Editor Department",
    sector: "Marketing Sector",
  };
  const before = structuredClone(profile);
  const result = peopleOrganization(
    profile,
    { department_id: [4, "LMS Department"] },
    { departments },
  );
  assert.equal(result.department, "LMS Department");
  assert.equal(result.hrDepartment, "Video Editor Department");
  assert.equal(result.organizationMismatch, true);
  assert.deepEqual(profile, before);
});
test("missing Odoo departments use the HR record, and an unknown person is left unassigned", () => {
  const fallback = peopleOrganization(
    { department: "IT Department", sector: "IT Sector" },
    { department_id: false },
  );
  assert.equal(fallback.department, "IT Department");
  assert.equal(fallback.organizationSource, "hr");
  const unknown = peopleOrganization({}, { department_id: false });
  assert.equal(unknown.department, "");
  assert.equal(unknown.sector, "");
  assert.equal(unknown.organizationSource, "unassigned");
});
test("cyclic or incomplete department parent data is bounded and never invents a sector", () => {
  const result = peopleOrganization(
    {},
    { department_id: [5, "Office"] },
    {
      departments: new Map([[5, { name: "Office", parent_id: [5, "Office"] }]]),
    },
  );
  assert.equal(result.department, "Office");
  assert.equal(result.sector, "");
});
