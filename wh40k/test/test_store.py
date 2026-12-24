"""Store validation, optimistic locking, history and locked-roster snapshots (app/store.py), with invented data.
Run: python3 -m unittest discover -s wh40k/test -p 'test_*.py'"""
import copy, pathlib, sys, tempfile, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "app"))
import store

COLLECTION = {"name": "N", "player": "P", "faction_id": "XXX", "owned": [{"datasheet_id": "1", "name": "W", "models": 20}]}


def frozen_for(uids):
    unit = {"points": 90, "enh_points": 0, "approx": False, "datasheet_name": "Test Warriors", "role": "Battleline",
            "profile": {"M": '6"', "T": "4", "Sv": "3+", "inv_sv": "", "inv_sv_descr": "", "W": "2", "Ld": "6+", "OC": "2"},
            "kw": ["Infantry"], "enh_text": "", "weapons": [["Ranged", "Test Gun", '24"', "", "2", "3+", "4", "0", "1", "Rapid Fire 1"]],
            "abilities": [["Datasheet", "Test Ability", "", "", "<b>Text</b>"]]}
    return {"version": {"edition": "11th", "data_date": "2026-01-01", "mfm": "MFM test", "label": "test label"},
            "locked_at": "2026-01-02T03:04:05Z", "total": 90 * len(uids), "units": {u: copy.deepcopy(unit) for u in uids}}


def list_body(frozen=None):
    b = {"name": "L", "collection_id": "c", "player": "P", "faction_id": "XXX", "detachment_id": "", "detachment": "", "detachment_note": "", "game": "g", "points_limit": 0,
         "units": [{"uid": "u1", "datasheet_id": "1", "name": "Test Warriors", "models": 5, "enhancement_id": "", "enhancement": "", "note": "", "label": "", "attached_to": ""}]}
    if frozen: b["frozen"] = frozen
    return b


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.s = store.FileStore(pathlib.Path(tempfile.mkdtemp()) / "s.json")

    def H(self, method, path, body=None, user="a"):
        return store.handle(self.s, method, path, body, user)

    def test_versioning_and_history(self):
        self.assertEqual(self.H("PUT", "/w/collection/x", {"version": 0, "body": COLLECTION})[0], 200)
        st, r = self.H("PUT", "/w/collection/x", {"version": 0, "body": COLLECTION})
        self.assertEqual((st, r["current"]["version"]), (409, 1))
        st, r = self.H("PUT", "/w/collection/x", {"version": 1, "body": {**COLLECTION, "name": "N2"}}, "b")
        self.assertEqual((st, r["version"], r["updated_by"]), (200, 2, "b"))
        self.assertEqual(len(self.H("GET", "/w/collection/x/history")[1]), 2)
        self.assertEqual(self.H("DELETE", "/w/collection/x", {"version": 1})[0], 409)
        self.assertEqual(self.H("DELETE", "/w/collection/x", {"version": 2})[0], 200)
        self.assertEqual(self.H("GET", "/w/collection/x")[0], 404)

    def test_unit_options_are_kept_and_cleaned(self):
        b = list_body()
        b["units"][0]["options"] = [{"text": "1 model gets a pistol", "n": 2}, {"text": "unused", "n": 0}, {"text": "", "n": 1}]
        self.assertEqual(self.H("PUT", "/w/list/o", {"version": 0, "body": b})[0], 200)
        opts = self.H("GET", "/w/list/o")[1]["body"]["units"][0]["options"]
        self.assertEqual([(o["n"], o["text"]) for o in opts], [(2, "1 model gets a pistol")])
        b["units"][0]["options"] = "nope"
        self.assertEqual(self.H("PUT", "/w/list/o", {"version": 1, "body": b})[0], 400)
        del b["units"][0]["options"]    # older clients send none
        self.assertEqual(self.H("PUT", "/w/list/o", {"version": 1, "body": b})[0], 200)

    def test_bad_input_is_rejected(self):
        self.assertEqual(self.H("PUT", "/w/collection/Bad!", {"version": 0, "body": COLLECTION})[0], 400)
        self.assertEqual(self.H("PUT", "/w/list/x", {"version": 0, "body": {"units": [{"uid": "a", "models": 0}]}})[0], 400)
        self.assertEqual(self.H("PUT", "/w/nope/x", {"version": 0, "body": {}})[0], 404)
        self.assertEqual(self.H("PUT", "/w/collection/x", {"version": "1", "body": COLLECTION})[0], 400)

    def test_locked_list_round_trips_unchanged(self):
        fz = frozen_for(["u1"])
        st, _ = self.H("PUT", "/w/list/l", {"version": 0, "body": list_body(fz)})
        self.assertEqual(st, 200)
        st, rec = self.H("GET", "/w/list/l")
        self.assertEqual(rec["body"]["frozen"], fz)

    def test_unlock_removes_the_snapshot(self):
        self.H("PUT", "/w/list/l", {"version": 0, "body": list_body(frozen_for(["u1"]))})
        st, rec = self.H("PUT", "/w/list/l", {"version": 1, "body": list_body()})
        self.assertEqual(st, 200)
        self.assertNotIn("frozen", rec["body"])

    def test_snapshot_must_match_the_units(self):
        st, r = self.H("PUT", "/w/list/l", {"version": 0, "body": list_body(frozen_for(["u1", "u2"]))})
        self.assertEqual(st, 400)
        self.assertIn("match", r["error"])

    def test_oversized_snapshot_is_rejected(self):
        fz = frozen_for(["u1"])
        fz["units"]["u1"]["abilities"] = [["Datasheet", "x", "", "", "y" * 1500]] * 150
        self.assertEqual(self.H("PUT", "/w/list/l", {"version": 0, "body": list_body(fz)})[0], 400)

    def test_markup_in_snapshot_text_is_stripped(self):
        fz = frozen_for(["u1"])
        fz["units"]["u1"]["abilities"] = [["Datasheet", "Evil", "", "", '<b>ok</b><script>alert(1)</script><img src=x onerror=1>']]
        st, rec = self.H("PUT", "/w/list/l", {"version": 0, "body": list_body(fz)})
        text = rec["body"]["frozen"]["units"]["u1"]["abilities"][0][4] if st == 200 else ""
        self.assertNotIn("<script", text); self.assertNotIn("<img", text)


if __name__ == "__main__":
    unittest.main()
