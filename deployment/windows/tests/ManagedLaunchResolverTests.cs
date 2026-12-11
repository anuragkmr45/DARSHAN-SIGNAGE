// Pure bounded resolver regression cases. No signatures or native effects mocked
// into launch authority; these exercise the actual scope/pin/inventory methods.
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using Darshan.Deployment;

internal static class ManagedLaunchResolverTests {
    private static int count;
    private static readonly string Hash = new string('a', 64), Other = new string('b', 64);
    private static object Call(string method, params object[] args) { try { return typeof(ManagedLaunchResolver).GetMethod(method, BindingFlags.Static | BindingFlags.NonPublic).Invoke(null, args); } catch (TargetInvocationException error) { throw error.InnerException; } }
    private static object New(string name) { return Activator.CreateInstance(typeof(ManagedLaunchResolver).GetNestedType(name, BindingFlags.NonPublic), true); }
    private static void Set(object target, string field, object value) { target.GetType().GetField(field, BindingFlags.Instance | BindingFlags.NonPublic).SetValue(target, value); }
    private static void Pass(string name, Action body) { body(); count++; Console.WriteLine("PASS " + name); }
    private static void Denied(string name, string reason, Action body) { Pass(name, () => { try { body(); } catch (Blocked error) { Check.That(error.Message == reason, "WRONG_RESOLVER_REFUSAL_" + error.Message); return; } throw new Exception("Resolver refusal missing: " + name); }); }
    private static object Candidate(Dictionary<string, object> policy, Dictionary<string, object> effects) { var value = New("PackageContext"); Set(value, "Policy", policy); Set(value, "Effects", effects); Set(value, "Site", new Dictionary<string, object> { { "release", "new" } }); return value; }
    private static Dictionary<string, object> Binding(string id) { return new Intent { TransactionId = id, Site = "fixture", Environment = "qa", Sid = "fixture-sid", Release = "new", ManifestHash = Hash }.Binding(); }
    private static Array Contexts(params string[] ids) {
        var type = typeof(ManagedLaunchResolver).GetNestedType("Context", BindingFlags.NonPublic); var values = Array.CreateInstance(type, ids.Length);
        for (int i = 0; i < ids.Length; i++) { var value = New("Context"); Set(value, "Id", ids[i]); Set(value, "Binding", Binding(ids[i])); values.SetValue(value, i); } return values;
    }
    private static Dictionary<string, object> Policy(params Dictionary<string, object>[] bindings) { return new Dictionary<string, object> { { "sid", "fixture-sid" }, { "site", "fixture" }, { "environment", "qa" }, { "transactions", bindings } }; }
    public static int Main(string[] args) {
        try {
            // Existing limited fixture transports pass one path; it is unused.
            Check.That(args.Length <= 1, "PURE_RESOLVER_TEST_TAKES_NO_POLICY_INPUT");
            var scope = new Dictionary<string, object> { { "sid", "fixture-sid" }, { "site", "fixture" }, { "environment", "qa" }, { "program_root", "program" }, { "profile_root", "profile" } };
            Pass("exact same scope", () => Call("Scope", scope, "fixture-sid", "fixture", "qa", "program", "profile"));
            foreach (string field in new[] { "sid", "site", "environment", "program_root", "profile_root" }) { string key = field; var wrong = new Dictionary<string, object>(scope); wrong[key] = "other"; Denied("changed " + key, "MANAGED_RESOLVER_SCOPE_MISMATCH_" + key, () => Call("Scope", wrong, "fixture-sid", "fixture", "qa", "program", "profile")); }
            Pass("policy independent exact old-record pin", () => Check.That((bool)Call("RetainedRecordMatches", Candidate(new Dictionary<string, object> { { "retained_installed_record_sha256", Hash } }, new Dictionary<string, object>()), Hash), "POLICY_PIN_NOT_ACCEPTED"));
            Pass("effect independent exact old-record pin", () => Check.That((bool)Call("RetainedRecordMatches", Candidate(new Dictionary<string, object>(), new Dictionary<string, object> { { "installed_record_sha256", Hash } }), Hash), "EFFECT_PIN_NOT_ACCEPTED"));
            Pass("matching dual pins", () => Check.That((bool)Call("RetainedRecordMatches", Candidate(new Dictionary<string, object> { { "retained_installed_record_sha256", Hash } }, new Dictionary<string, object> { { "installed_record_sha256", Hash } }), Hash), "MATCHED_PINS_NOT_ACCEPTED"));
            Pass("missing pin is not old-record authority", () => Check.That(!(bool)Call("RetainedRecordMatches", Candidate(new Dictionary<string, object>(), new Dictionary<string, object>()), Hash), "MISSING_PIN_ACCEPTED"));
            Pass("different exact record is not authority", () => Check.That(!(bool)Call("RetainedRecordMatches", Candidate(new Dictionary<string, object> { { "retained_installed_record_sha256", Other } }, new Dictionary<string, object>()), Hash), "WRONG_PIN_ACCEPTED"));
            Denied("conflicting dual pins", "MANAGED_RESOLVER_CONFLICTING_RETAINED_RECORD_PINS", () => Call("RetainedRecordMatches", Candidate(new Dictionary<string, object> { { "retained_installed_record_sha256", Hash } }, new Dictionary<string, object> { { "installed_record_sha256", Other } }), Hash));
            Denied("malformed retained pin", "SHA256_REQUIRED", () => Call("RetainedRecordMatches", Candidate(new Dictionary<string, object> { { "retained_installed_record_sha256", "invalid" } }, new Dictionary<string, object>()), Hash));
            Pass("complete exact actual inventory", () => Check.That(((string[])Call("MissingInventory", Candidate(Policy(Binding("old"), Binding("new")), new Dictionary<string, object>()), Contexts("old", "new"))).Length == 0, "COMPLETE_INVENTORY_NOT_MATCHED"));
            Pass("older recovered policy is ineligible for later cycle", () => { var missing = (string[])Call("MissingInventory", Candidate(Policy(Binding("old")), new Dictionary<string, object>()), Contexts("old", "new")); Check.That(missing.Length == 1 && missing[0] == "new", "OLDER_POLICY_NOT_INELIGIBLE"); });
            var changed = Binding("old"); changed["manifest_sha256"] = Other;
            Denied("declared wrong manifest never becomes fallback", "MANAGED_RESOLVER_ACTUAL_TRANSACTION_BINDING_CHANGED", () => Call("MissingInventory", Candidate(Policy(changed), new Dictionary<string, object>()), Contexts("old")));
            Denied("duplicate transaction declarations", "MANAGED_RESOLVER_TRANSACTION_CONTEXT_MISMATCH", () => Call("MissingInventory", Candidate(Policy(Binding("old"), Binding("old")), new Dictionary<string, object>()), Contexts("old")));
            var wrongSid = Binding("old"); wrongSid["sid"] = "other";
            Denied("declaration cannot change sid", "MANAGED_RESOLVER_TRANSACTION_CONTEXT_MISMATCH", () => Call("MissingInventory", Candidate(Policy(wrongSid), new Dictionary<string, object>()), Contexts("old")));
            string qa = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\QA", "fixture");
            string pairedProgram = SafePath.Full(Path.Combine(qa, "paired", "program")), pairedProfile = SafePath.Full(Path.Combine(qa, "paired", "profile"));
            var site = new Dictionary<string, object> { { "schema_version", 1 }, { "site", "fixture" }, { "environment", "qa" }, { "release", "new" } };
            var descriptor = new Dictionary<string, object>(site); descriptor.Add("site_descriptor", "site/descriptor.json"); descriptor.Add("qa_instance", "fresh");
            var freshEffects = new Dictionary<string, object> { { "schema_version", 3 }, { "driver", "owned-user-nsis-v2" }, { "sid", "fixture-sid" }, { "site", "fixture" }, { "environment", "qa" }, { "to_release", "new" }, { "program_root", SafePath.Full(Path.Combine(qa, "fresh", "program")) }, { "profile_root", SafePath.Full(Path.Combine(qa, "fresh", "profile")) } };
            Pass("signed other QA instance needs no managed launch policy", () => Check.That(!(bool)Call("RecoveredScopeEligible", site, descriptor, freshEffects, "site/descriptor.json", "fixture-sid", "fixture", "qa", "new", pairedProgram, pairedProfile), "OTHER_QA_SCOPE_NOT_SKIPPED"));
            var sameEffects = new Dictionary<string, object>(freshEffects); sameEffects["program_root"] = pairedProgram; sameEffects["profile_root"] = pairedProfile;
            var pairedDescriptor = new Dictionary<string, object>(descriptor); pairedDescriptor["qa_instance"] = "paired";
            Pass("same-root recovered candidate remains strict eligible", () => Check.That((bool)Call("RecoveredScopeEligible", site, pairedDescriptor, sameEffects, "site/descriptor.json", "fixture-sid", "fixture", "qa", "new", pairedProgram, pairedProfile), "SAME_SCOPE_NOT_ELIGIBLE"));
            var foreignSid = new Dictionary<string, object>(freshEffects); foreignSid["sid"] = "foreign";
            Denied("other QA instance cannot change SID", "MANAGED_RESOLVER_RECOVERED_ENVELOPE_BINDING_MISMATCH", () => Call("RecoveredScopeEligible", site, descriptor, foreignSid, "site/descriptor.json", "fixture-sid", "fixture", "qa", "new", pairedProgram, pairedProfile));
            Denied("other QA instance cannot change journal release", "MANAGED_RESOLVER_RECOVERED_ENVELOPE_BINDING_MISMATCH", () => Call("RecoveredScopeEligible", site, descriptor, freshEffects, "site/descriptor.json", "fixture-sid", "fixture", "qa", "other", pairedProgram, pairedProfile));
            var foreignRoot = new Dictionary<string, object>(freshEffects); foreignRoot["profile_root"] = pairedProfile;
            Denied("noncanonical mixed QA roots are not ineligible", "MANAGED_RESOLVER_RECOVERED_ROOT_MISMATCH", () => Call("RecoveredScopeEligible", site, descriptor, foreignRoot, "site/descriptor.json", "fixture-sid", "fixture", "qa", "new", pairedProgram, pairedProfile));
            Console.WriteLine(Json.String(new { status = "PASS", scope = "PURE_RESOLVER_METHODS_NOT_SIGNATURE_OR_TARGET_QUALIFICATION", tests = count, native_effects = "NONE" })); return 0;
        } catch (Exception error) { Console.Error.WriteLine(error); return 20; }
    }
}
