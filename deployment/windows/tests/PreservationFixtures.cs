using System;
using System.Collections.Generic;
using System.Linq;
using System.IO;
using System.Security.Principal;
using Darshan.Deployment;

internal static class PreservationFixtures {
    private static string Root;
    private static PreservationSnapshot Snapshot(bool reverse = false) {
        var binding = new Dictionary<string, object> { { "sid", "fixture-sid" }, { "site", "fixture" }, { "environment", "qa" }, { "release", "r1" }, { "program_root", @"C:\fixture\program" }, { "profile_root", @"C:\fixture\profile" }, { "profile_schema", "schema1" } };
        if (reverse) binding = binding.Reverse().ToDictionary(x => x.Key, x => x.Value);
        var scope = PreservationSnapshot.Areas.ToDictionary(x => x, x => new[] { "declared-scope" });
        var complete = PreservationSnapshot.Areas.ToDictionary(x => x, x => true); var result = new PreservationSnapshot(binding, scope, complete);
        var values = new Dictionary<string, Dictionary<string, object>> {
            { "profile", new Dictionary<string, object> { { "file_index", "file-1" }, { "hard_links", 1 }, { "owner_sid", "fixture-sid" }, { "dacl_sddl", "fixture-dacl" }, { "streams", new object[] { new Dictionary<string, object> { { "name", "::$DATA" }, { "sha256", new string('a', 64) } } } }, { "pending_queues_sha256", new string('b', 64) } } },
            { "registration", new Dictionary<string, object> { { "present", true }, { "values", new Dictionary<string, object> { { "DisplayVersion", "r1" }, { "nested_binary", new byte[] { 0, 1, 255 } } } }, { "empty_subkeys", new[] { "retained-empty-key" } } } },
            { "runtime", new Dictionary<string, object> { { "complete_file_set_sha256", new string('c', 64) } } },
            { "shortcuts", new Dictionary<string, object> { { "sha256", new string('d', 64) }, { "arguments", "--approved-profile" }, { "owner_sid", "fixture-sid" } } },
            { "autostart", new Dictionary<string, object> { { "task_xml", "<Task><Enabled>true</Enabled></Task>" }, { "task_security_sddl", "fixture-task-dacl" }, { "run_value_kind", "String" }, { "run_value", @"C:\fixture\program\DARSHAN-Player.exe" } } },
            { "environment", new Dictionary<string, object> { { "User", new Dictionary<string, object> { { "kind", "ExpandString" }, { "value", "%LOCALAPPDATA%\\fixture" } } }, { "Machine", null }, { "Process", @"C:\fixture" } } }
        };
        foreach (string area in reverse ? PreservationSnapshot.Areas.Reverse() : PreservationSnapshot.Areas) result.Add(area, "declared-scope", values[area]);
        return result;
    }
    private static Dictionary<string, object> Details(PreservationSnapshot snapshot, string area) { return Check.Object(snapshot.Records[PreservationSnapshot.Key(area, "declared-scope")], "details"); }
    private static PairedRecoveryPlan Plan(PreservationSnapshot baseline) {
        string state = Path.Combine(Root, "paired-receipts-" + Guid.NewGuid().ToString("N")); NativeWindowsActions.PrivateDirectory(state, WindowsIdentity.GetCurrent().User.Value);
        return new PairedRecoveryPlan { Sid = "fixture-sid", Site = "fixture", Environment = "qa", FromRelease = "r1", ToRelease = "r2", ProfileSchema = "schema1", BaselineSha256 = baseline.Fingerprint(), InstalledFullInstallerSha256 = new string('a', 64), RetainedFullInstallerSha256 = new string('a', 64), CandidateFullInstallerSha256 = new string('b', 64), CompatibleProfileSchemas = new[] { "schema1" }, InstalledRegistrationObserved = true, ProtectedInstalledRecordVerified = true, TransactionStateRoot = state };
    }
    internal static void Run(Action<string, Action> test, Action<object, object> equal, Action<string, Action> refused, string root) {
        Root = root;
        test("canonical binary cannot collide with a literal map or tagged array", () => { equal(false, CanonicalValue.Text(new byte[] { 0, 1, 255 }) == CanonicalValue.Text(new Dictionary<string, object> { { "$binary", "AAH/" } })); equal(false, CanonicalValue.Text(new byte[] { 0, 1, 255 }) == CanonicalValue.Text(new object[] { "binary", "AAH/" })); });
        test("canonical unknown integer fields preserve width and signedness", () => { equal(false, CanonicalValue.Text((int)1) == CanonicalValue.Text((long)1)); equal(false, CanonicalValue.Text((uint)1) == CanonicalValue.Text((int)1)); });
        test("preservation fingerprints sort records and dictionary fields", () => equal(Snapshot().Fingerprint(), Snapshot(true).Fingerprint()));
        test("case aliases cannot duplicate a preservation identity", () => { var s = Snapshot(); refused("DUPLICATE_PRESERVATION_IDENTITY", () => s.Add("profile", "DECLARED-SCOPE", new Dictionary<string, object>())); });
        test("missing or incomplete collection never becomes a preservation baseline", () => { var s = Snapshot(); s.Complete["registration"] = false; refused("INCOMPLETE_PRESERVATION_REGISTRATION", () => s.Fingerprint()); s.Complete["registration"] = true; s.Records.Remove(PreservationSnapshot.Key("environment", "declared-scope")); refused("MISSING_PRESERVATION_RECORD", () => s.Fingerprint()); });
        test("same profile bytes with changed file identity still fail preservation", () => { var before = Snapshot(); var after = Snapshot(); Details(after, "profile")["file_index"] = "different-file"; equal(1, PreservationSnapshot.Compare(before, after, new Dictionary<string, Dictionary<string, object>>()).Length); });
        test("profile security stream link and queue metadata are compared", () => { foreach (string field in new[] { "dacl_sddl", "owner_sid", "streams", "hard_links", "pending_queues_sha256" }) { var after = Snapshot(); Details(after, "profile")[field] = "changed"; equal(1, PreservationSnapshot.Compare(Snapshot(), after, new Dictionary<string, Dictionary<string, object>>()).Length); } });
        test("unknown nested registration values and empty keys are preserved", () => { var after = Snapshot(); ((Dictionary<string, object>)Details(after, "registration")["values"])["new-owned-subkey-value"] = new byte[] { 2 }; equal(1, PreservationSnapshot.Compare(Snapshot(), after, new Dictionary<string, Dictionary<string, object>>()).Length); });
        test("task security environment types and shortcut arguments are preserved", () => { foreach (string area in new[] { "autostart", "environment", "shortcuts" }) { var after = Snapshot(); Details(after, area)["previously-uncompared-field"] = "changed"; equal(1, PreservationSnapshot.Compare(Snapshot(), after, new Dictionary<string, Dictionary<string, object>>()).Length); } });
        test("only exact approved runtime registration replacements are admitted", () => { var before = Snapshot(); var after = Snapshot(); Details(after, "runtime")["complete_file_set_sha256"] = new string('e', 64); var expected = new Dictionary<string, Dictionary<string, object>> { { PreservationSnapshot.Key("runtime", "declared-scope"), Details(after, "runtime") } }; equal(0, PreservationSnapshot.Compare(before, after, expected).Length); expected.Add(PreservationSnapshot.Key("autostart", "declared-scope"), Details(after, "autostart")); refused("PROFILE_OR_LAUNCH_REPLACEMENT_UNSUPPORTED", () => PreservationSnapshot.Compare(before, after, expected)); });
        test("verified paired plan never grants native effect authority", () => { var baseline = Snapshot(); var result = PairedRecoveryAdmission.Assess(baseline, Snapshot(), Plan(baseline)); equal("PLAN_VERIFIED", result["status"]); equal(false, result["public_mutation_allowed"]); });
        test("fresh absence cannot substitute for paired registration acceptance", () => { var baseline = Snapshot(); var plan = Plan(baseline); plan.InstalledRegistrationObserved = false; equal("BLOCKED", PairedRecoveryAdmission.Assess(baseline, Snapshot(), plan)["status"]); });
        test("old full installer mismatch and unknown profile migration block plan", () => { var baseline = Snapshot(); var plan = Plan(baseline); plan.RetainedFullInstallerSha256 = new string('f', 64); plan.ProfileMigrationRequired = true; var result = PairedRecoveryAdmission.Assess(baseline, Snapshot(), plan); equal("BLOCKED", result["status"]); equal(2, ((string[])result["blockers"]).Length); });
        test("changed paired baseline and unapproved baseline pin block plan", () => { var baseline = Snapshot(); var plan = Plan(baseline); plan.BaselineSha256 = new string('f', 64); var current = Snapshot(); Details(current, "autostart")["task_xml"] = "changed"; var result = PairedRecoveryAdmission.Assess(baseline, current, plan); equal("BLOCKED", result["status"]); equal(2, ((string[])result["blockers"]).Length); });
        test("complete preservation cannot override uncertain native process start", () => { var baseline = Snapshot(); var plan = Plan(baseline); NativeWindowsActions.WriteNew(Path.Combine(plan.TransactionStateRoot, "install-process-start-intent.json"), Json.Bytes(new { image = "fixture" })); var result = PairedRecoveryAdmission.Assess(baseline, Snapshot(), plan); equal("BLOCKED", result["status"]); equal("NSIS_START_RECEIPT_MISSING_RECONCILIATION_REQUIRED", ((string[])result["blockers"])[0]); });
        test("uninstall-only uncertain receipt blocks paired admission", () => { var baseline = Snapshot(); var plan = Plan(baseline); NativeWindowsActions.WriteNew(Path.Combine(plan.TransactionStateRoot, "uninstall-process-start-intent.json"), Json.Bytes(new { image = "fixture" })); var result = PairedRecoveryAdmission.Assess(baseline, Snapshot(), plan); equal("BLOCKED", result["status"]); equal("NSIS_START_RECEIPT_MISSING_RECONCILIATION_REQUIRED", ((string[])result["blockers"])[0]); });
        test("unrecognized native effect receipt is never silently omitted", () => { var baseline = Snapshot(); var plan = Plan(baseline); NativeWindowsActions.WriteNew(Path.Combine(plan.TransactionStateRoot, "repair-process-start-intent.json"), Json.Bytes(new { image = "fixture" })); var result = PairedRecoveryAdmission.Assess(baseline, Snapshot(), plan); equal("BLOCKED", result["status"]); equal("UNKNOWN_NATIVE_EFFECT_RECEIPT", ((string[])result["blockers"])[0]); });
    }
}
