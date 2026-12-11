// Read-only selection for an explicitly opted-in, fixed signed managed task.
// No pointer file, arbitrary package path, journal write, task change or process.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;

namespace Darshan.Deployment {
    internal sealed class ManagedLaunchSelection : IDisposable {
        internal SignedPackage Package;
        internal string SiteFile, WindowsFile, Resolution;
        internal string AcceptedSecurityClosureSha256, OriginalSecurityProjectionSha256;
        internal Dictionary<string, object> Effects, Policy;
        internal string ManifestHash { get { return Package.ManifestHash; } }
        internal readonly List<IDisposable> Holds = new List<IDisposable>();
        public void Dispose() { for (int i = Holds.Count - 1; i >= 0; i--) Holds[i].Dispose(); Holds.Clear(); }
    }

    internal static class ManagedLaunchResolver {
        private sealed class Context {
            internal string State, Id, Manifest, Release, LastKind;
            internal Dictionary<string, object> Binding;
            internal Journal Journal;
        }
        private sealed class PackageContext {
            internal SignedPackage Package;
            internal string SiteFile, WindowsFile;
            internal Dictionary<string, object> Site, Effects, Policy;
        }
        private static Dictionary<string, object> ReadObject(SignedPackage package, string path) { return Json.Read(package.Read(path)); }
        private static string Full(string root, string child) { return SafePath.Full(Path.Combine(root, child)); }
        private static string HashFileHeld(string path, ManagedLaunchSelection result, out byte[] bytes) {
            SafePath.FileRequired(path); NativePreservation.RequireNoHardLinks(new[] { path });
            var held = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); result.Holds.Add(held);
            Check.That(held.Length > 0 && held.Length <= 4 * 1024 * 1024, "MANAGED_RESOLVER_INPUT_SIZE_UNSUPPORTED");
            using (var memory = new MemoryStream()) { held.CopyTo(memory); bytes = memory.ToArray(); }
            return Check.Hash(bytes);
        }
        private static void Scope(Dictionary<string, object> value, string sid, string site, string environment, string program, string profile) {
            foreach (var pair in new[] { new[] { "sid", sid }, new[] { "site", site }, new[] { "environment", environment }, new[] { "program_root", program }, new[] { "profile_root", profile } })
                Check.That(Check.Text(value, pair[0]) == pair[1], "MANAGED_RESOLVER_SCOPE_MISMATCH_" + pair[0]);
        }
        private static PackageContext ReadPackage(SignedPackage package, string siteFile, string windowsFile, string sid, string site, string environment, string program, string profile) {
            var result = new PackageContext { Package = package, SiteFile = siteFile, WindowsFile = windowsFile, Site = ReadObject(package, siteFile) };
            Check.That(Check.Text(result.Site, "site") == site && Check.Text(result.Site, "environment") == environment, "MANAGED_RESOLVER_SITE_MISMATCH");
            var descriptor = ReadObject(package, windowsFile);
            Check.That(Check.Text(descriptor, "site_descriptor") == siteFile && Check.Text(descriptor, "site") == site && Check.Text(descriptor, "environment") == environment && Check.Text(descriptor, "release") == Check.Text(result.Site, "release"), "MANAGED_RESOLVER_DESCRIPTOR_MISMATCH");
            result.Effects = ReadObject(package, Check.Text(descriptor, "recovery_report"));
            Check.That(Check.Text(result.Effects, "to_release") == Check.Text(result.Site, "release"), "MANAGED_RESOLVER_EFFECT_RELEASE_MISMATCH");
            result.Policy = ReadObject(package, Check.Text(result.Effects, "managed_launch"));
            Check.Fields(result.Policy, "schema_version sid site environment program_root profile_root managed_task runtime_sets transactions", "package_resolution retained_installed_record_sha256", "MANAGED_RESOLVER_POLICY_FIELDS_UNSUPPORTED");
            Check.That(Object.Equals(result.Policy["schema_version"], 1), "MANAGED_RESOLVER_POLICY_VERSION_UNSUPPORTED");
            Check.That(!result.Policy.ContainsKey("retained_installed_record_sha256") || result.Policy.ContainsKey("package_resolution"), "MANAGED_RESOLVER_RETAINED_PIN_REQUIRES_OPT_IN");
            if (result.Policy.ContainsKey("retained_installed_record_sha256")) Check.Digest(Check.Text(result.Policy, "retained_installed_record_sha256"));
            Scope(result.Policy, sid, site, environment, program, profile); Scope(result.Effects, sid, site, environment, program, profile);
            // Constructor validates signed descriptor/site/config semantics without Preflight or effects.
            string state = Full(TransactionInventory.Root(site, environment), "managed-launch");
            var intent = new Intent { Operation = "verify", TransactionId = "managed-launch", Sid = sid, Site = site, Environment = environment, Release = Check.Text(result.Site, "release"), ManifestHash = package.ManifestHash };
            var actions = new NativeWindowsActions(package, intent, siteFile, windowsFile, state);
            Check.That(actions.ProgramRoot == program && actions.ProfileRoot == profile, "MANAGED_RESOLVER_DERIVED_ROOT_MISMATCH");
            return result;
        }
        private static Dictionary<string, object> TaskPlan(PackageContext context) {
            object raw; Check.That(context.Effects.TryGetValue("managed_tasks", out raw) && raw is object[], "MANAGED_RESOLVER_TASK_SCOPE_REQUIRED");
            Check.That(((object[])raw).All(x => x is Dictionary<string, object>), "MANAGED_RESOLVER_TASK_PLAN_REQUIRED");
            var matches = ((object[])raw).OfType<Dictionary<string, object>>().Where(x => Check.Text(x, "name") == Check.Text(context.Policy, "managed_task")).ToArray();
            Check.That(matches.Length == 1, "MANAGED_RESOLVER_UNIQUE_TASK_REQUIRED"); var plan = matches[0];
            Check.Fields(plan, "name xml_sha256 security_sha256 action_asset arguments_sha256", "", "MANAGED_RESOLVER_TASK_FIELDS_UNSUPPORTED");
            foreach (string field in new[] { "xml_sha256", "security_sha256", "arguments_sha256" }) Check.Digest(Check.Text(plan, field));
            context.Package.VerifyAsset(Check.Text(plan, "action_asset")); return plan;
        }
        private static void TaskMatches(PackageContext candidate, Dictionary<string, object> originalTask, string imageHash) {
            var plan = TaskPlan(candidate);
            Check.That(CanonicalValue.Text(plan) == CanonicalValue.Text(originalTask) && candidate.Package.Files[Check.Text(plan, "action_asset")] == imageHash, "MANAGED_RESOLVER_FIXED_TASK_OR_HELPER_CHANGED");
        }
        private static Context ReadContext(string state, string sid, string site, string environment, ManagedLaunchSelection held) {
            NativeWindowsActions.RequirePrivateOwner(state, sid); byte[] raw;
            HashFileHeld(Full(state, "journal.jsonl"), held, out raw);
            Check.That(raw[raw.Length - 1] == 10, "MANAGED_RESOLVER_TORN_JOURNAL");
            string first = new UTF8Encoding(false, true).GetString(raw).Split('\n')[0];
            var entry = Json.Read(Encoding.UTF8.GetBytes(Check.Text(Json.Read(Encoding.UTF8.GetBytes(first)), "payload")));
            Check.That(Check.Text(entry, "kind") == "binding", "MANAGED_RESOLVER_BINDING_REQUIRED"); var binding = Check.Object(entry, "data");
            Check.Fields(binding, "schema_version transaction_id site environment release manifest_sha256 sid", "adopt_profile", "MANAGED_RESOLVER_BINDING_FIELDS_UNSUPPORTED");
            var intent = new Intent { Operation = "verify", TransactionId = Check.Text(binding, "transaction_id"), Sid = sid, Site = site, Environment = environment, Release = Check.Text(binding, "release"), ManifestHash = Check.Text(binding, "manifest_sha256"), AdoptProfile = binding.ContainsKey("adopt_profile") && Object.Equals(binding["adopt_profile"], true) }; intent.Validate();
            Check.That(Path.GetFileName(state) == intent.TransactionId && CanonicalValue.Text(binding) == CanonicalValue.Text(intent.Binding()), "MANAGED_RESOLVER_JOURNAL_SCOPE_MISMATCH");
            var journal = new Journal(Full(state, "journal.jsonl"), binding, true); held.Holds.Add(journal);
            int recovery = journal.Events.FindLastIndex(e => Check.Text(e, "kind") == "recovery-intent"), recovered = journal.Events.FindLastIndex(e => Check.Text(e, "kind") == "recovered");
            Check.That((journal.LastKind == "candidate-ready" || journal.LastKind == "recovered") && (recovery < 0 || recovered > recovery), "MANAGED_RESOLVER_TRANSACTION_NOT_TERMINAL");
            Check.That(journal.Events.Any(e => Check.Text(e, "kind") == "staged" && Check.Text(Check.Object(e, "data"), "manifest_sha256") == intent.ManifestHash), "MANAGED_RESOLVER_STAGED_MANIFEST_EVIDENCE_REQUIRED");
            DurableNativeEffect.RequireAllTerminalOrUnstarted(state);
            return new Context { State = state, Id = intent.TransactionId, Manifest = intent.ManifestHash, Release = intent.Release, LastKind = journal.LastKind, Binding = binding, Journal = journal };
        }
        private static string[] MissingInventory(PackageContext candidate, Context[] contexts) {
            object raw; Check.That(candidate.Policy.TryGetValue("transactions", out raw) && raw is object[] && ((object[])raw).Length >= 1 && ((object[])raw).Length <= 32, "MANAGED_RESOLVER_TRANSACTION_SCOPE_REQUIRED");
            var declared = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
            foreach (object item in (object[])raw) {
                var value = item as Dictionary<string, object>; Check.That(value != null, "MANAGED_RESOLVER_TRANSACTION_BINDING_REQUIRED");
                Check.Fields(value, "schema_version transaction_id site environment release manifest_sha256 sid", "adopt_profile", "MANAGED_RESOLVER_TRANSACTION_FIELDS_UNSUPPORTED");
                var resolved = new Dictionary<string, object>(value); string digest = Check.Text(value, "manifest_sha256"); resolved["manifest_sha256"] = digest == "@CURRENT_MANIFEST@" ? candidate.Package.ManifestHash : Check.Digest(digest);
                Check.That(digest != "@CURRENT_MANIFEST@" || Check.Text(value, "release") == Check.Text(candidate.Site, "release"), "MANAGED_RESOLVER_CURRENT_MANIFEST_RELEASE_MISMATCH");
                string id = Check.Text(value, "transaction_id"); var intent = new Intent { Operation = "verify", TransactionId = id, Sid = Check.Text(candidate.Policy, "sid"), Site = Check.Text(candidate.Policy, "site"), Environment = Check.Text(candidate.Policy, "environment"), Release = Check.Text(value, "release"), ManifestHash = (string)resolved["manifest_sha256"], AdoptProfile = value.ContainsKey("adopt_profile") && Object.Equals(value["adopt_profile"], true) }; intent.Validate();
                Check.That(!declared.ContainsKey(id) && CanonicalValue.Text(resolved) == CanonicalValue.Text(intent.Binding()), "MANAGED_RESOLVER_TRANSACTION_CONTEXT_MISMATCH"); declared.Add(id, resolved);
            }
            foreach (var context in contexts.Where(x => declared.ContainsKey(x.Id))) Check.That(CanonicalValue.Text(declared[context.Id]) == CanonicalValue.Text(context.Binding), "MANAGED_RESOLVER_ACTUAL_TRANSACTION_BINDING_CHANGED");
            return contexts.Where(x => !declared.ContainsKey(x.Id)).Select(x => x.Id).ToArray();
        }
        private static void RuntimeMatches(PackageContext candidate, Dictionary<string, object> record, string program) {
            object raw; Check.That(candidate.Policy.TryGetValue("runtime_sets", out raw) && raw is object[] && ((object[])raw).Length >= 1 && ((object[])raw).Length <= 4, "MANAGED_RESOLVER_RUNTIME_SETS_REQUIRED");
            Check.That(((object[])raw).All(x => x is Dictionary<string, object>), "MANAGED_RESOLVER_RUNTIME_SET_REQUIRED");
            var sets = ((object[])raw).Cast<Dictionary<string, object>>().Where(x => Check.Text(x, "release") == Check.Text(record, "release") && Check.Text(x, "full_installer_sha256") == Check.Text(record, "full_installer_sha256")).ToArray();
            Check.That(sets.Length == 1, "MANAGED_RESOLVER_CURRENT_RUNTIME_NOT_SIGNED"); Check.Fields(sets[0], "release full_installer_sha256 uninstaller_sha256 files", "", "MANAGED_RESOLVER_RUNTIME_FIELDS_UNSUPPORTED");
            OwnedPairedNsis.ValidateOrdinaryInstallation(program, Check.Object(sets[0], "files"), Check.Digest(Check.Text(sets[0], "uninstaller_sha256")));
        }
        private static ManagedLaunchSelection Select(ManagedLaunchSelection result, PackageContext chosen, string resolution) { Check.That((result.AcceptedSecurityClosureSha256 != null) != (result.OriginalSecurityProjectionSha256 != null), "MANAGED_RESOLVER_EXACT_SECURITY_AUTHORITY_REQUIRED"); if (result.AcceptedSecurityClosureSha256 != null) Check.Digest(result.AcceptedSecurityClosureSha256); if (result.OriginalSecurityProjectionSha256 != null) Check.Digest(result.OriginalSecurityProjectionSha256); result.Package = chosen.Package; result.SiteFile = chosen.SiteFile; result.WindowsFile = chosen.WindowsFile; result.Effects = chosen.Effects; result.Policy = chosen.Policy; result.Resolution = resolution; return result; }
        private static string InstalledObservation(Context context, string recordHash, string profile, ManagedLaunchSelection held) {
            byte[] raw; string intentHash = HashFileHeld(Full(context.State, "installed-observation-intent.json"), held, out raw); var intent = Json.Read(raw);
            Check.Fields(intent, "record_sha256 marker_sha256 doctor_terminal_sha256 state_root", "", "MANAGED_RESOLVER_OBSERVATION_INTENT_FIELDS_UNSUPPORTED");
            string markerHash = HashFileHeld(Full(profile, ".deployment-profile.json"), held, out raw);
            Check.That(Check.Text(intent, "state_root") == context.State && Check.Text(intent, "record_sha256") == recordHash && Check.Text(intent, "marker_sha256") == markerHash, "MANAGED_RESOLVER_INSTALLED_OBSERVATION_CONTEXT_CHANGED");
            HashFileHeld(Full(context.State, "installed-observation-result.json"), held, out raw); var result = Json.Read(raw);
            Check.Fields(result, "intent_sha256 record_sha256 marker_sha256 playback", "", "MANAGED_RESOLVER_OBSERVATION_RESULT_FIELDS_UNSUPPORTED");
            Check.That(Check.Text(result, "intent_sha256") == intentHash && Check.Text(result, "record_sha256") == recordHash && Check.Text(result, "marker_sha256") == markerHash, "MANAGED_RESOLVER_INSTALLED_OBSERVATION_NOT_TERMINAL");
            HashFileHeld(Full(context.State, "doctor-security-context.json"), held, out raw); var seal = Json.Read(raw); Check.Fields(seal, "security_closure_sha256", "", "MANAGED_RESOLVER_SECURITY_SEAL_FIELDS_UNSUPPORTED"); string securityClosure = Check.Digest(Check.Text(seal, "security_closure_sha256"));
            string terminal = Check.Digest(Check.Text(intent, "doctor_terminal_sha256")); bool matched = false;
            foreach (string attempt in DoctorAttempts.Declared(context.State)) {
                string terminalPath = Full(attempt, "doctor-process-result.json"); if (!File.Exists(terminalPath) || Check.HashFile(terminalPath) != terminal) continue;
                HashFileHeld(terminalPath, held, out raw); HashFileHeld(Full(attempt, "acceptance.json"), held, out raw); var acceptance = Json.Read(raw);
                Check.That(Check.Text(acceptance, "terminal_receipt_sha256") == terminal && Check.Text(acceptance, "readiness_scope") == "EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED" && Check.Digest(Check.Text(acceptance, "security_closure_sha256")) == securityClosure, "MANAGED_RESOLVER_OBSERVATION_ACCEPTANCE_NOT_BOUND"); matched = true;
            }
            Check.That(matched, "MANAGED_RESOLVER_OBSERVATION_DOCTOR_TERMINAL_REQUIRED");
            return securityClosure;
        }
        private static string SignedOriginalProjection(PackageContext candidate, Dictionary<string, object> record, string recordHash, Dictionary<string, object> actualIdentity, string profile) {
            Check.That(record.ContainsKey("launch_security_sha256") && RetainedRecordMatches(candidate, recordHash), "MANAGED_RESOLVER_SIGNED_ORIGINAL_SECURITY_PROJECTION_REQUIRED");
            string projection = Check.Digest(Check.Text(record, "launch_security_sha256"));
            if (!candidate.Effects.ContainsKey("adoption_report")) {
                // A later non-adopt update independently pins these complete old
                // record bytes, including this embedded versioned projection.
                Check.That(projection == NativeLaunchSecurity.Projection(profile), "MANAGED_RESOLVER_ORIGINAL_SECURITY_PROJECTION_CHANGED"); return projection;
            }
            var report = ReadObject(candidate.Package, Check.Text(candidate.Effects, "adoption_report"));
            Check.Fields(report, "schema_version mode binding full_installer_sha256 native_discovery_sha256 identity launch_security_sha256", "", "MANAGED_RESOLVER_ADOPTION_SECURITY_REPORT_FIELDS_UNSUPPORTED");
            var binding = Check.Object(report, "binding"); Check.Fields(binding, "sid site environment release program_root profile_root profile_schema", "", "MANAGED_RESOLVER_ADOPTION_SECURITY_BINDING_FIELDS_UNSUPPORTED");
            Scope(binding, Check.Text(record, "sid"), Check.Text(record, "site"), Check.Text(record, "environment"), Check.Text(record, "program_root"), profile);
            Check.That(Object.Equals(report["schema_version"], 1) && Check.Text(report, "mode") == "EXPLICIT_NATIVE_DISCOVERY" && Check.Text(binding, "release") == Check.Text(record, "release") && Check.Text(binding, "profile_schema") == Check.Text(record, "schema") && Check.Text(report, "full_installer_sha256") == Check.Text(record, "full_installer_sha256") && Check.Text(report, "native_discovery_sha256") == Check.Text(record, "native_discovery_sha256"), "MANAGED_RESOLVER_ADOPTION_SECURITY_REPORT_CONTEXT_MISMATCH");
            var identity = Check.Object(report, "identity"); foreach (string name in new[] { "device_id_sha256", "certificate_der_sha256", "private_key_sha256", "identity_ca_sha256", "credential_sha256", "auth_serial_sha256" }) Check.That(Check.Text(identity, name) == Check.Text(actualIdentity, name), "MANAGED_RESOLVER_ADOPTED_CRITICAL_IDENTITY_CHANGED");
            Check.That(projection == Check.Digest(Check.Text(report, "launch_security_sha256")) && projection == NativeLaunchSecurity.Projection(profile), "MANAGED_RESOLVER_ORIGINAL_SECURITY_PROJECTION_CHANGED"); return projection;
        }
        private static void FixedPackageSelection(bool optedIn, string taskManifest, string taskSite, string taskWindows, string selectedManifest, string selectedSite, string selectedWindows) { Check.That(optedIn || (selectedManifest == taskManifest && selectedSite == taskSite && selectedWindows == taskWindows), "MANAGED_RESOLVER_FIXED_PACKAGE_ONLY_WITHOUT_OPT_IN"); }
        private static void SiteDescriptorScope(string bootstrapSite, string candidateSite) { Check.That(candidateSite == bootstrapSite, "MANAGED_UPDATE_SITE_DESCRIPTOR_RELOCATION_UNSUPPORTED"); }
        private static void UpdateRuntimeSets(Dictionary<string, object> policy, Dictionary<string, object> effects, Dictionary<string, object> runtime, string release, string candidateHash, string originalHash) {
            Check.That(Check.Text(effects, "operation") == "update", "MANAGED_UPDATE_SIGNED_UPDATE_PLAN_REQUIRED"); string previous = Check.Text(effects, "from_release"); Check.That(previous != release, "MANAGED_UPDATE_DISTINCT_RELEASE_RUNTIME_SETS_REQUIRED");
            var expected = new Dictionary<string, object> { { release, new Dictionary<string, object> { { "release", release }, { "full_installer_sha256", Check.Digest(candidateHash) }, { "uninstaller_sha256", Check.Digest(Check.Text(runtime, "uninstaller_sha256")) }, { "files", Check.Object(runtime, "files") } } }, { previous, new Dictionary<string, object> { { "release", previous }, { "full_installer_sha256", Check.Digest(originalHash) }, { "uninstaller_sha256", Check.Digest(Check.Text(effects, "original_uninstaller_sha256")) }, { "files", Check.Object(effects, "runtime_files") } } } };
            object raw; Check.That(policy.TryGetValue("runtime_sets", out raw) && raw is object[] && ((object[])raw).Length == expected.Count && ((object[])raw).All(x => x is Dictionary<string, object>), "MANAGED_UPDATE_BOTH_RUNTIME_SETS_REQUIRED"); var actual = new Dictionary<string, object>();
            foreach (var value in ((object[])raw).Cast<Dictionary<string, object>>()) { Check.Fields(value, "release full_installer_sha256 uninstaller_sha256 files", "", "MANAGED_RESOLVER_RUNTIME_FIELDS_UNSUPPORTED"); string name = Check.Text(value, "release"); Check.That(!actual.ContainsKey(name), "MANAGED_UPDATE_DUPLICATE_RUNTIME_SET"); actual.Add(name, value); }
            Check.That(CanonicalValue.Text(actual) == CanonicalValue.Text(expected), "MANAGED_UPDATE_SIGNED_RUNTIME_SETS_MISMATCH");
        }
        internal static void RequireSuccessorBootstrap(SignedPackage bootstrap, string bootstrapSite, string bootstrapWindows, SignedPackage candidate, string candidateSite, string candidateWindows, string sid, string site, string environment, string program, string profile, string taskName, string imageHash, Dictionary<string, object> expectedBinding) {
            SiteDescriptorScope(bootstrapSite, candidateSite);
            var original = ReadPackage(bootstrap, bootstrapSite, bootstrapWindows, sid, site, environment, program, profile); var successor = ReadPackage(candidate, candidateSite, candidateWindows, sid, site, environment, program, profile);
            bool optedIn = original.Policy.ContainsKey("package_resolution"); FixedPackageSelection(optedIn, bootstrap.ManifestHash, bootstrapSite, bootstrapWindows, candidate.ManifestHash, candidateSite, candidateWindows);
            if (optedIn) { var opt = Check.Object(original.Policy, "package_resolution"); Check.Fields(opt, "schema_version strategy", "", "MANAGED_RESOLVER_OPT_IN_FIELDS_UNSUPPORTED"); Check.That(Object.Equals(opt["schema_version"], 1) && Check.Text(opt, "strategy") == "JOURNAL_BOUND_SAME_SCOPE_V1", "MANAGED_RESOLVER_EXPLICIT_OPT_IN_REQUIRED"); }
            Check.That(Check.Text(original.Policy, "managed_task") == taskName && Check.Text(successor.Policy, "managed_task") == taskName, "MANAGED_UPDATE_BOOTSTRAP_TASK_MISMATCH");
            var plan = TaskPlan(original); Check.That(bootstrap.Files[Check.Text(plan, "action_asset")] == Check.Digest(imageHash), "MANAGED_UPDATE_BOOTSTRAP_HELPER_MISMATCH"); TaskMatches(successor, plan, imageHash);
            var runtime = Check.Object(ReadObject(candidate, candidateWindows), "runtime"); string installer = Check.Text(runtime, "installer"), retained = Check.Text(successor.Effects, "retained_installer"); candidate.VerifyAsset(installer); candidate.VerifyAsset(retained); UpdateRuntimeSets(successor.Policy, successor.Effects, runtime, Check.Text(successor.Site, "release"), candidate.Files[installer], candidate.Files[retained]);
            Check.That(expectedBinding != null, "MANAGED_UPDATE_CURRENT_TRANSACTION_BINDING_REQUIRED"); Check.Fields(expectedBinding, "schema_version transaction_id site environment release manifest_sha256 sid", "adopt_profile", "MANAGED_RESOLVER_BINDING_FIELDS_UNSUPPORTED");
            var intent = new Intent { Operation = "verify", TransactionId = Check.Text(expectedBinding, "transaction_id"), Site = site, Environment = environment, Sid = sid, Release = Check.Text(successor.Site, "release"), ManifestHash = candidate.ManifestHash, AdoptProfile = expectedBinding.ContainsKey("adopt_profile") && Object.Equals(expectedBinding["adopt_profile"], true) }; intent.Validate(); Check.That(CanonicalValue.Text(intent.Binding()) == CanonicalValue.Text(expectedBinding), "MANAGED_UPDATE_CURRENT_TRANSACTION_CONTEXT_MISMATCH");
            using (var holds = new ManagedLaunchSelection()) { var contexts = TransactionInventory.Discover(TransactionInventory.Root(site, environment), sid).Where(x => !Path.GetFileName(x).Equals(intent.TransactionId, StringComparison.OrdinalIgnoreCase)).Select(x => ReadContext(x, sid, site, environment, holds)).Concat(new[] { new Context { Id = intent.TransactionId, Binding = expectedBinding } }).ToArray(); Check.That(MissingInventory(successor, contexts).Length == 0, "MANAGED_UPDATE_TRANSACTION_SCOPE_INCOMPLETE"); }
        }
        private static bool RetainedRecordMatches(PackageContext candidate, string recordHash) {
            string policyPin = candidate.Policy.ContainsKey("retained_installed_record_sha256") ? Check.Digest(Check.Text(candidate.Policy, "retained_installed_record_sha256")) : null;
            string effectPin = candidate.Effects.ContainsKey("installed_record_sha256") ? Check.Digest(Check.Text(candidate.Effects, "installed_record_sha256")) : null;
            Check.That(policyPin == null || effectPin == null || policyPin == effectPin, "MANAGED_RESOLVER_CONFLICTING_RETAINED_RECORD_PINS"); return (policyPin ?? effectPin) == recordHash;
        }
        // Called only after independent full package signature/closure verification,
        // and only during recovered-candidate search. Explicit selectors stay strict.
        private static bool RecoveredScopeEligible(Dictionary<string, object> site, Dictionary<string, object> descriptor, Dictionary<string, object> effects, string siteFile, string sid, string siteName, string environment, string release, string program, string profile) {
            Check.That(Object.Equals(site["schema_version"], 1) && Object.Equals(descriptor["schema_version"], 1) && Object.Equals(effects["schema_version"], 3) && Check.Text(effects, "driver") == "owned-user-nsis-v2", "MANAGED_RESOLVER_RECOVERED_ENVELOPE_UNSUPPORTED");
            Check.That(Check.Text(site, "site") == siteName && Check.Text(site, "environment") == environment && Check.Text(site, "release") == release &&
                Check.Text(descriptor, "site_descriptor") == siteFile && Check.Text(descriptor, "site") == siteName && Check.Text(descriptor, "environment") == environment && Check.Text(descriptor, "release") == release &&
                Check.Text(effects, "sid") == sid && Check.Text(effects, "site") == siteName && Check.Text(effects, "environment") == environment && Check.Text(effects, "to_release") == release, "MANAGED_RESOLVER_RECOVERED_ENVELOPE_BINDING_MISMATCH");
            string candidateProgram = SafePath.Full(Check.Text(effects, "program_root")), candidateProfile = SafePath.Full(Check.Text(effects, "profile_root"));
            if (candidateProgram == program && candidateProfile == profile) return true;
            Check.That(environment == "qa" && descriptor.ContainsKey("qa_instance"), "MANAGED_RESOLVER_RECOVERED_ROOT_MISMATCH");
            string instance = Check.Text(descriptor, "qa_instance"); Check.That(Regex.IsMatch(instance, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "MANAGED_RESOLVER_RECOVERED_QA_INSTANCE_INVALID");
            string root = SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\QA", siteName, instance));
            Check.That(candidateProgram == Full(root, "program") && candidateProfile == Full(root, "profile") && candidateProgram != program && candidateProfile != profile, "MANAGED_RESOLVER_RECOVERED_ROOT_MISMATCH");
            return false; // Known signed distinct QA instance; not launch authority here.
        }

        // Caller holds UserCoordinator and retains taskPackage through this result's lifetime.
        // Returned holds must stay alive until the caller has finished launch admission.
        internal static ManagedLaunchSelection Resolve(SignedPackage taskPackage, string siteFile, string windowsFile, string sid, string programRoot, string profileRoot) {
            var result = new ManagedLaunchSelection();
            try {
                var site = ReadObject(taskPackage, siteFile); string siteName = Check.Text(site, "site"), environment = Check.Text(site, "environment");
                programRoot = SafePath.Full(programRoot); profileRoot = SafePath.Full(profileRoot);
                var original = ReadPackage(taskPackage, siteFile, windowsFile, sid, siteName, environment, programRoot, profileRoot); var task = TaskPlan(original);
                string image = SafePath.Full(Assembly.GetExecutingAssembly().Location); SafePath.FileRequired(image); string imageHash = Check.HashFile(image);
                Check.That(taskPackage.Files[Check.Text(task, "action_asset")] == imageHash, "MANAGED_RESOLVER_RUNNING_HELPER_NOT_TASK_PIN");
                bool optedIn = original.Policy.ContainsKey("package_resolution");
                if (optedIn) { var opt = Check.Object(original.Policy, "package_resolution"); Check.Fields(opt, "schema_version strategy", "", "MANAGED_RESOLVER_OPT_IN_FIELDS_UNSUPPORTED"); Check.That(Object.Equals(opt["schema_version"], 1) && Check.Text(opt, "strategy") == "JOURNAL_BOUND_SAME_SCOPE_V1", "MANAGED_RESOLVER_EXPLICIT_OPT_IN_REQUIRED"); }
                NativeWindowsActions.RequirePrivateOwner(profileRoot, sid); byte[] recordBytes; string recordHash = HashFileHeld(Full(profileRoot, ".deployment-installed.json"), result, out recordBytes); var record = Json.Read(recordBytes);
                Check.That(Object.Equals(record["schema_version"], 1) && Check.Text(record, "scope") == "SIGNED_ADOPTED_NSIS_PAIR", "MANAGED_RESOLVER_OWNED_RECORD_REQUIRED"); Scope(record, sid, siteName, environment, programRoot, profileRoot); Check.Digest(Check.Text(record, "full_installer_sha256"));
                var identity = PairedProfileIdentity.Read(profileRoot); foreach (string name in new[] { "device_id_sha256", "certificate_der_sha256" }) Check.That(Check.Text(record, name) == Check.Text(identity, name), "MANAGED_RESOLVER_PAIRED_IDENTITY_CHANGED");
                string root = TransactionInventory.Root(siteName, environment); var contexts = TransactionInventory.Discover(root, sid).Select(x => ReadContext(x, sid, siteName, environment, result)).ToArray();
                bool anySelector = record.ContainsKey("launch_transaction_id") || record.ContainsKey("launch_site_descriptor") || record.ContainsKey("launch_windows_descriptor");
                string tx = null, selectedSite = siteFile, selectedWindows = windowsFile;
                if (anySelector) { tx = Check.Text(record, "launch_transaction_id"); Check.That(Regex.IsMatch(tx, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "MANAGED_RESOLVER_INSTALLED_TRANSACTION_ID_INVALID"); selectedSite = Check.Text(record, "launch_site_descriptor"); selectedWindows = Check.Text(record, "launch_windows_descriptor"); Check.That(selectedSite == siteFile, "MANAGED_RESOLVER_INSTALLED_SITE_DESCRIPTOR_CHANGED"); SafePath.Relative(taskPackage.Root, selectedWindows); }
                if (record.ContainsKey("manifest_sha256")) {
                    Check.That(anySelector, "MANAGED_RESOLVER_CURRENT_RECORD_SELECTORS_REQUIRED"); string digest = Check.Digest(Check.Text(record, "manifest_sha256"));
                    FixedPackageSelection(optedIn, taskPackage.ManifestHash, siteFile, windowsFile, digest, selectedSite, selectedWindows);
                    var selected = contexts.SingleOrDefault(x => x.Id == tx); Check.That(selected != null && selected.Manifest == digest && selected.Release == Check.Text(record, "release") && selected.LastKind == "candidate-ready", "MANAGED_RESOLVER_INSTALLED_TRANSACTION_NOT_CURRENT");
                    string packageRoot = Full(selected.State, "package"); NativeWindowsActions.RequirePrivateOwner(packageRoot, sid); var package = new SignedPackage(packageRoot, selected.Manifest); result.Holds.Add(package);
                    var candidate = ReadPackage(package, selectedSite, selectedWindows, sid, siteName, environment, programRoot, profileRoot); Check.That(Check.Text(candidate.Site, "release") == selected.Release && Check.Text(record, "readiness") == "EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED", "MANAGED_RESOLVER_PACKAGE_RELEASE_OR_READINESS_MISMATCH"); TaskMatches(candidate, task, imageHash); RuntimeMatches(candidate, record, programRoot); result.AcceptedSecurityClosureSha256 = InstalledObservation(selected, recordHash, profileRoot, result);
                    var missing = MissingInventory(candidate, contexts);
                    if (missing.Length == 0) { Check.That(TransactionInventory.Discover(root, sid).OrderBy(x => x).SequenceEqual(contexts.Select(x => x.State).OrderBy(x => x)), "MANAGED_RESOLVER_INVENTORY_CHANGED"); return Select(result, candidate, "CURRENT_INSTALLED_JOURNAL_BOUND_PACKAGE"); }
                    // Only a verified historical observation plus newly recovered
                    // transactions may seek an independently exact-pinned old context.
                    Check.That(contexts.Where(x => missing.Contains(x.Id)).All(x => x.LastKind == "recovered"), "MANAGED_RESOLVER_CURRENT_PACKAGE_MISSING_UNRECOVERED_TRANSACTION");
                }
                FixedPackageSelection(optedIn, taskPackage.ManifestHash, siteFile, windowsFile, taskPackage.ManifestHash, selectedSite, selectedWindows);
                // Genuine pre-selector records require independent signed exact-byte approval.
                // Never backfill selectors, rewrite a record, or infer ownership from its shape.
                var matches = new List<PackageContext>();
                foreach (var context in contexts.Where(x => x.LastKind == "recovered" && (optedIn || x.Manifest == taskPackage.ManifestHash))) {
                    string packageRoot = Full(context.State, "package"); NativeWindowsActions.RequirePrivateOwner(packageRoot, sid); var package = new SignedPackage(packageRoot, context.Manifest); result.Holds.Add(package);
                    foreach (string name in new[] { selectedWindows }.Where(package.Files.ContainsKey)) {
                        var candidateSite = ReadObject(package, selectedSite); var candidateDescriptor = ReadObject(package, name); var candidateEffects = ReadObject(package, Check.Text(candidateDescriptor, "recovery_report"));
                        if (!RecoveredScopeEligible(candidateSite, candidateDescriptor, candidateEffects, selectedSite, sid, siteName, environment, context.Release, programRoot, profileRoot)) continue;
                        var candidate = ReadPackage(package, selectedSite, name, sid, siteName, environment, programRoot, profileRoot);
                        if (!RetainedRecordMatches(candidate, recordHash)) continue;
                        Check.That(Check.Text(candidate.Site, "release") == context.Release && Check.Text(candidate.Effects, "operation") == "update" && Check.Text(candidate.Effects, "from_release") == Check.Text(record, "release"), "MANAGED_RESOLVER_RECOVERED_OLD_RECORD_CONTEXT_MISMATCH");
                        TaskMatches(candidate, task, imageHash);
                        // An older recovered policy may correctly omit a later
                        // recovered cycle. It is ineligible, never authoritative.
                        // Incorrect bindings of declared actual IDs still throw.
                        if (MissingInventory(candidate, contexts).Length != 0) continue;
                        RuntimeMatches(candidate, record, programRoot);
                        if (!record.ContainsKey("manifest_sha256")) SignedOriginalProjection(candidate, record, recordHash, identity, profileRoot);
                        matches.Add(candidate);
                    }
                }
                Check.That(matches.Count == 1, "MANAGED_RESOLVER_UNIQUE_RECOVERED_OLD_RECORD_CONTEXT_REQUIRED");
                if (!record.ContainsKey("manifest_sha256")) result.OriginalSecurityProjectionSha256 = SignedOriginalProjection(matches[0], record, recordHash, identity, profileRoot);
                Check.That(TransactionInventory.Discover(root, sid).OrderBy(x => x).SequenceEqual(contexts.Select(x => x.State).OrderBy(x => x)), "MANAGED_RESOLVER_INVENTORY_CHANGED"); return Select(result, matches[0], "UNIQUE_RECOVERED_CONTEXT_EXACT_OLD_RECORD");
            } catch { result.Dispose(); throw; }
        }
    }
}
