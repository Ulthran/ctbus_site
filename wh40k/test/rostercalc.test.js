// Pure roster maths (app/static/rostercalc.js), with invented units. Run: node --test "wh40k/test/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const RC = require("../app/static/rostercalc.js");

const ds = (id, name, tiers, extra = {}) => ({
  id,
  name,
  role: "Battleline",
  M: '6"',
  T: "4",
  Sv: "3+",
  inv_sv: "",
  W: "2",
  OC: "2",
  kw: ["Infantry"],
  tiers,
  ...extra,
});
const builder = {
  datasheets: [
    // 5 models cost 90, 10 cost 170; from the 2nd copy on, 5 cost 100
    ds("a", "Test Warriors", [
      { label: "5 models", n: 5, cost: 90, later: [[2, 100]] },
      { label: "10 models", n: 10, cost: 170, later: [] },
    ]),
    ds("b", "Test Hero", [{ label: "1 model", n: 1, cost: 80, later: [] }], {
      role: "Characters",
      kw: ["Character"],
    }),
  ],
  detachments: [
    {
      id: "d1",
      name: "Test Detachment",
      enh: [{ id: "e1", name: "Test Relic", cost: 15, upgrade: false }],
    },
  ],
};
const unit = (uid, datasheet_id, models, extra = {}) => ({
  uid,
  datasheet_id,
  name: datasheet_id === "a" ? "Test Warriors" : "Test Hero",
  models,
  enhancement_id: "",
  enhancement: "",
  note: "",
  label: "",
  attached_to: "",
  ...extra,
});

test("exact tier, later-copy price and pro-rating", () => {
  assert.deepStrictEqual(RC.unitCost(builder.datasheets[0], 5, 1), {
    pts: 90,
    approx: false,
  });
  assert.deepStrictEqual(RC.unitCost(builder.datasheets[0], 5, 2), {
    pts: 100,
    approx: false,
  });
  assert.deepStrictEqual(RC.unitCost(builder.datasheets[0], 7, 1), {
    pts: 126,
    approx: true,
  });
});

test("bigger units take the earlier copy number, so list order never changes the total", () => {
  const one = {
    units: [unit("1", "a", 5), unit("2", "a", 10)],
    detachment_id: "d1",
  };
  const two = {
    units: [unit("2", "a", 10), unit("1", "a", 5)],
    detachment_id: "d1",
  };
  assert.strictEqual(RC.resolveList(one, builder).points, 170 + 100);
  assert.strictEqual(RC.resolveList(two, builder).points, 170 + 100);
});

test("enhancements add to the unit and wrong-detachment ones are flagged", () => {
  const list = {
    units: [
      unit("1", "b", 1, { enhancement_id: "e1", enhancement: "Test Relic" }),
    ],
    detachment_id: "d1",
  };
  assert.strictEqual(RC.resolveList(list, builder).points, 95);
  assert.deepStrictEqual(RC.resolveList(list, builder).flags, []);
  assert.match(
    RC.resolveList({ ...list, detachment_id: "other" }, builder).flags[0],
    /belongs to Test Detachment/
  );
});

test("a missing datasheet is flagged, not priced", () => {
  const r = RC.resolveList(
    { units: [unit("1", "zzz", 3)], detachment_id: "d1" },
    builder
  );
  assert.strictEqual(r.points, 0);
  assert.match(r.flags[0], /datasheet not found/);
});

test("freeze keeps today's numbers after the data changes; unlocked lists follow the data", () => {
  const list = {
    units: [unit("1", "a", 5), unit("2", "b", 1)],
    detachment_id: "d1",
  };
  const details = {
    a: {
      weapons: [
        {
          type: "Ranged",
          name: "Test Gun",
          range: '24"',
          A: "2",
          BS_WS: "3+",
          S: "4",
          AP: "0",
          D: "1",
          dice: "",
          description: "Rapid Fire 1",
        },
      ],
      abilities: [],
      models: [{ Ld: "6+" }],
      keywords: [],
    },
    b: {},
  };
  const frozen = RC.freezeList(list, builder, details, {
    edition: "11th",
    label: "test label",
  });
  assert.strictEqual(frozen.total, 90 + 80);
  const repriced = {
    ...builder,
    datasheets: builder.datasheets.map((d) => ({
      ...d,
      tiers: d.tiers.map((t) => ({ ...t, cost: t.cost + 50 })),
    })),
  };
  assert.strictEqual(RC.resolveList(list, repriced).points, 90 + 80 + 100);
  const locked = RC.resolveList({ ...list, frozen }, repriced);
  assert.strictEqual(locked.points, 170);
  assert.strictEqual(locked.locked, true);
  assert.strictEqual(locked.version.label, "test label");
  assert.strictEqual(locked.units[0].weapons[0].name, "Test Gun");
  assert.strictEqual(locked.units[0].profile.Ld, "6+");
});

test("a list with a unit missing from the data cannot be locked", () => {
  assert.throws(
    () =>
      RC.freezeList(
        { units: [unit("1", "zzz", 3)], detachment_id: "d1" },
        builder,
        {},
        {}
      ),
    /Can't lock/
  );
});

test("attached units sort under their leader", () => {
  const list = {
    units: [unit("1", "b", 1, { attached_to: "2" }), unit("2", "a", 5)],
  };
  assert.deepStrictEqual(RC.groupOrder(list), [1, 0]);
});

test("legality: a unit cannot attach to a host that is itself attached", () => {
  const list = {
    detachment_id: "d1",
    units: [
      unit("1", "b", 1, { attached_to: "2" }),
      unit("2", "a", 5, { attached_to: "3" }),
      unit("3", "a", 5),
    ],
  };
  const warns = RC.legalityWarnings(list, builder);
  assert.ok(
    warns.some((w) => /itself attached/.test(w)),
    warns.join("|")
  );
});

test("wargear options: how many models can take one, and the short form", () => {
  assert.equal(
    RC.optionMax(
      "For every 5 models in this unit, 1 Berzerker's bolt pistol can be replaced with 1 plasma pistol.",
      15
    ),
    3
  );
  assert.equal(
    RC.optionMax(
      "Any number of models can each have their gauss flayer replaced with 1 gauss reaper.",
      20
    ),
    20
  );
  assert.equal(
    RC.optionMax(
      "The Champion\u2019s bolt pistol can be replaced with 1 plasma pistol.",
      15
    ),
    1
  );
  assert.equal(
    RC.optionMax("1 model can be equipped with 1 icon of Khorne.", 15),
    1
  );
  assert.equal(
    RC.optionShort({
      n: 2,
      text: "For every 5 models, 1 bolt pistol can be replaced with 1 plasma pistol.",
    }),
    "2× plasma pistol"
  );
  assert.deepEqual(
    RC.optionList({
      options: [
        { description: "<b>A</b>" },
        { description: "A" },
        { description: "B" },
      ],
    }),
    ["A", "B"]
  );
});
