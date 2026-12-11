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
    private static Tuple<Dictionary<string, object>, Dictionary<string, object>, Dictionary<string, object>> Runtimes() {
        var next = new Dictionary<string, object> { { "new.exe", Hash } }; var prior = new Dictionary<string, object> { { "old.exe", Other } };
        var runtime = new Dictionary<string, object> { { "uninstaller_sha256", Hash }, { "files", next } }; var effects = new Dictionary<string, object> { { "operation", "update" }, { "from_release", "old" }, { "original_uninstaller_sha256", Other }, { "runtime_files", prior } };
        var policy = new Dictionary<string, object> { { "runtime_sets", new object[] { new Dictionary<string, object> { { "release", "new" }, { "full_installer_sha256", Hash }, { "uninstaller_sha256", Hash }, { "files", new Dictionary<string, object>(next) } }, new Dictionary<string, object> { { "release", "old" }, { "full_installer_sha256", Other }, { "uninstaller_sha256", Other }, { "files", new Dictionary<string, object>(prior) } } } } }; return Tuple.Create(policy, effects, runtime);
    }
    private static void CheckRuntimes(Tuple<Dictionary<string, object>, Dictionary<string, object>, Dictionary<string, object>> value) { Call("UpdateRuntimeSets", value.Item1, value.Item2, value.Item3, "new", Hash, Other); }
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
            Pass("no opt-in exact fixed package selection", () => Call("FixedPackageSelection", false, Hash, "site/descriptor.json", "windows/adapter.json", Hash, "site/descriptor.json", "windows/adapter.json"));
            Denied("no opt-in cannot select another manifest", "MANAGED_RESOLVER_FIXED_PACKAGE_ONLY_WITHOUT_OPT_IN", () => Call("FixedPackageSelection", false, Hash, "site/descriptor.json", "windows/adapter.json", Other, "site/descriptor.json", "windows/adapter.json"));
            Denied("no opt-in cannot select another site descriptor", "MANAGED_RESOLVER_FIXED_PACKAGE_ONLY_WITHOUT_OPT_IN", () => Call("FixedPackageSelection", false, Hash, "site/descriptor.json", "windows/adapter.json", Hash, "site/other.json", "windows/adapter.json"));
            Denied("no opt-in cannot select another windows descriptor", "MANAGED_RESOLVER_FIXED_PACKAGE_ONLY_WITHOUT_OPT_IN", () => Call("FixedPackageSelection", false, Hash, "site/descriptor.json", "windows/adapter.json", Hash, "site/descriptor.json", "windows/adapter-visible.json"));
            Denied("missing security authority never selects a package", "MANAGED_RESOLVER_EXACT_SECURITY_AUTHORITY_REQUIRED", () => Call("Select", new ManagedLaunchSelection(), Candidate(new Dictionary<string, object>(), new Dictionary<string, object>()), "PURE_FIXTURE_NO_PACKAGE_AUTHORITY"));
            Denied("ambiguous dual security authority refused", "MANAGED_RESOLVER_EXACT_SECURITY_AUTHORITY_REQUIRED", () => Call("Select", new ManagedLaunchSelection { AcceptedSecurityClosureSha256 = Hash, OriginalSecurityProjectionSha256 = Hash }, Candidate(new Dictionary<string, object>(), new Dictionary<string, object>()), "PURE_FIXTURE_NO_PACKAGE_AUTHORITY"));
            Pass("same site descriptor remains supported", () => Call("SiteDescriptorScope", "site/descriptor.json", "site/descriptor.json"));
            Denied("site descriptor relocation refused before update", "MANAGED_UPDATE_SITE_DESCRIPTOR_RELOCATION_UNSUPPORTED", () => Call("SiteDescriptorScope", "site/descriptor.json", "site/other.json"));
            Pass("candidate signs exact forward and recovery runtime maps", () => CheckRuntimes(Runtimes()));
            Pass("runtime set order is immaterial", () => { var value = Runtimes(); var sets = (object[])value.Item1["runtime_sets"]; value.Item1["runtime_sets"] = new object[] { sets[1], sets[0] }; CheckRuntimes(value); });
            Denied("candidate old-only runtime policy refused", "MANAGED_UPDATE_BOTH_RUNTIME_SETS_REQUIRED", () => { var value = Runtimes(); value.Item1["runtime_sets"] = new object[] { ((object[])value.Item1["runtime_sets"])[1] }; CheckRuntimes(value); });
            Denied("candidate new-only runtime policy refused", "MANAGED_UPDATE_BOTH_RUNTIME_SETS_REQUIRED", () => { var value = Runtimes(); value.Item1["runtime_sets"] = new object[] { ((object[])value.Item1["runtime_sets"])[0] }; CheckRuntimes(value); });
            Denied("changed retained installer pin refused", "MANAGED_UPDATE_SIGNED_RUNTIME_SETS_MISMATCH", () => { var value = Runtimes(); ((Dictionary<string, object>)((object[])value.Item1["runtime_sets"])[1])["full_installer_sha256"] = Hash; CheckRuntimes(value); });
            Denied("changed new runtime file map refused", "MANAGED_UPDATE_SIGNED_RUNTIME_SETS_MISMATCH", () => { var value = Runtimes(); ((Dictionary<string, object>)((Dictionary<string, object>)((object[])value.Item1["runtime_sets"])[0])["files"])["new.exe"] = Other; CheckRuntimes(value); });
            Denied("duplicate runtime release refused", "MANAGED_UPDATE_DUPLICATE_RUNTIME_SET", () => { var value = Runtimes(); ((Dictionary<string, object>)((object[])value.Item1["runtime_sets"])[1])["release"] = "new"; CheckRuntimes(value); });
            Pass("current transaction typo is missing signed coverage", () => { var missing = (string[])Call("MissingInventory", Candidate(Policy(Binding("approved")), new Dictionary<string, object>()), Contexts("typo")); Check.That(missing.Length == 1 && missing[0] == "typo", "UNSIGNED_CURRENT_TRANSACTION_ACCEPTED"); });
            var adoptedCurrent = Binding("approved"); adoptedCurrent.Add("adopt_profile", true); var adoptedContexts = Contexts("approved"); Set(adoptedContexts.GetValue(0), "Binding", adoptedCurrent);
            Denied("current adopt flag must match signed transaction", "MANAGED_RESOLVER_ACTUAL_TRANSACTION_BINDING_CHANGED", () => Call("MissingInventory", Candidate(Policy(Binding("approved")), new Dictionary<string, object>()), adoptedContexts));
            Console.WriteLine(Json.String(new { status = "PASS", scope = "PURE_RESOLVER_METHODS_NOT_SIGNATURE_OR_TARGET_QUALIFICATION", tests = count, native_effects = "NONE" })); return 0;
        } catch (Exception error) { Console.Error.WriteLine(error); return 20; }
    }
}
