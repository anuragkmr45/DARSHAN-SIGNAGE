using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

namespace Darshan.Deployment {
    internal sealed class UserCoordinator : IDisposable {
        private Mutex mutex; private bool held;
        public UserCoordinator(string sid) {
            var security = new MutexSecurity(); security.SetAccessRuleProtection(true, false);
            foreach (string owner in new[] { sid, "S-1-5-18" }) security.AddAccessRule(new MutexAccessRule(new SecurityIdentifier(owner), MutexRights.FullControl, AccessControlType.Allow));
            bool created; mutex = new Mutex(false, @"Global\DARSHAN.DeployPlayer." + sid, out created, security);
            try { held = mutex.WaitOne(0); Check.That(held, "ANOTHER_USER_DEPLOYMENT_IS_ACTIVE"); }
            catch (AbandonedMutexException) { held = true; Dispose(); throw new Blocked("ABANDONED_COORDINATOR_REQUIRES_REINSPECTION"); }
            catch { Dispose(); throw; }
        }
        public void Dispose() { if (mutex != null) { if (held) mutex.ReleaseMutex(); held = false; mutex.Dispose(); mutex = null; } }
    }
    // The same pinned helper may be an explicitly signed normal-user task action.
    // Its private digest receipt breaks the task XML/manifest hash cycle; authority
    // remains the fixed-key verified package and exact signed launch policy.
    internal static class ManagedProfileLaunch {
        internal static int Run(string[] args) {
            var options = new Dictionary<string, string>(); string[] required = { "--package", "--manifest-sha256-file", "--site-descriptor", "--windows-descriptor" };
            for (int i = 0; i < args.Length; i++) { Check.That(required.Contains(args[i]) && i + 1 < args.Length && !options.ContainsKey(args[i]), "MANAGED_LAUNCH_ARGUMENTS_INVALID"); options.Add(args[i], args[++i]); } Check.That(options.Count == required.Length, "MANAGED_LAUNCH_ARGUMENTS_REQUIRED");
            string sid = WindowsIdentity.GetCurrent().User.Value, digestPath = SafePath.Full(options["--manifest-sha256-file"]); SafePath.FileRequired(digestPath); NativeWindowsActions.RequirePrivateOwner(Path.GetDirectoryName(digestPath), sid); NativePreservation.RequireNoHardLinks(new[] { digestPath }); Check.That(new FileInfo(digestPath).Length <= 128, "MANAGED_LAUNCH_DIGEST_RECEIPT_TOO_LARGE"); string digest = Check.Digest(File.ReadAllText(digestPath, new UTF8Encoding(false, true)).Trim());
            using (var coordinator = new UserCoordinator(sid)) using (var package = new SignedPackage(options["--package"], digest)) {
                var site = Json.Read(package.Read(options["--site-descriptor"])); string siteName = Check.Text(site, "site"), environment = Check.Text(site, "environment"), release = Check.Text(site, "release"); var descriptor = Json.Read(package.Read(options["--windows-descriptor"])); var effects = Json.Read(package.Read(Check.Text(descriptor, "recovery_report"))); var policy = Json.Read(package.Read(Check.Text(effects, "managed_launch")));
                Check.Fields(policy, "schema_version sid site environment program_root profile_root managed_task runtime_sets transactions", "package_resolution retained_installed_record_sha256", "MANAGED_LAUNCH_POLICY_FIELDS_UNSUPPORTED"); Check.That(Object.Equals(policy["schema_version"], 1) && Check.Text(policy, "sid") == sid && Check.Text(policy, "site") == siteName && Check.Text(policy, "environment") == environment, "MANAGED_LAUNCH_POLICY_BINDING_MISMATCH");
                string launchRoot = SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\ManagedLaunch", siteName, environment)); var intent = new Intent { Operation = "verify", TransactionId = "managed-launch", Sid = sid, ManifestHash = digest, Site = siteName, Environment = environment, Release = release }; var actions = new NativeWindowsActions(package, intent, options["--site-descriptor"], options["--windows-descriptor"], launchRoot); actions.Preflight();
                Check.That(Check.Text(policy, "program_root") == actions.ProgramRoot && Check.Text(policy, "profile_root") == actions.ProfileRoot, "MANAGED_LAUNCH_ROOT_MISMATCH"); NativePreservation.RequireNoHardLinks(new[] { actions.ProfileRoot });
                object source; Check.That(effects.TryGetValue("managed_tasks", out source) && source is object[], "MANAGED_LAUNCH_TASK_SCOPE_REQUIRED"); var lease = new ManagedTaskLease(launchRoot, sid, package, (object[])source); lease.RequireLaunchAllowed(Check.Text(policy, "managed_task"));
                foreach (string name in new[] { "DARSHAN-Player", "windows-cache-read-guard" }) foreach (var process in Process.GetProcessesByName(name)) { process.Dispose(); throw new Blocked("PLAYER_OR_NATIVE_HELPER_RUNNING_CLOSE_EXPLICITLY"); }
                using (var selection = ManagedLaunchResolver.Resolve(package, options["--site-descriptor"], options["--windows-descriptor"], sid, actions.ProgramRoot, actions.ProfileRoot)) {
                policy = selection.Policy; effects = selection.Effects; string activeDigest = selection.ManifestHash;
                var selectedSite = Json.Read(selection.Package.Read(selection.SiteFile)); var selectedIntent = new Intent { Operation = "verify", TransactionId = "managed-launch", Sid = sid, ManifestHash = activeDigest, Site = siteName, Environment = environment, Release = Check.Text(selectedSite, "release") };
                var selectedActions = new NativeWindowsActions(selection.Package, selectedIntent, selection.SiteFile, selection.WindowsFile, launchRoot); selectedActions.Preflight(); Check.That(selectedActions.ProgramRoot == actions.ProgramRoot && selectedActions.ProfileRoot == actions.ProfileRoot, "MANAGED_LAUNCH_RESOLVED_ROOT_CHANGED"); actions = selectedActions;
                object selectedTasks; Check.That(effects.TryGetValue("managed_tasks", out selectedTasks) && selectedTasks is object[], "MANAGED_LAUNCH_RESOLVED_TASK_SCOPE_REQUIRED"); new ManagedTaskLease(launchRoot, sid, selection.Package, (object[])selectedTasks).RequireLaunchAllowed(Check.Text(policy, "managed_task"));
                Check.That(policy["transactions"] is object[] && ((object[])policy["transactions"]).Length <= 32, "MANAGED_LAUNCH_TRANSACTION_SCOPE_REQUIRED");
                TransactionInventory.RequireDeclared(TransactionInventory.Root(siteName, environment), sid, ((object[])policy["transactions"]).Cast<Dictionary<string, object>>().Select(x => Check.Text(x, "transaction_id")));
                foreach (object item in (object[])policy["transactions"]) { var declared = item as Dictionary<string, object>; Check.That(declared != null, "MANAGED_LAUNCH_TRANSACTION_BINDING_REQUIRED"); Check.Fields(declared, "schema_version transaction_id site environment release manifest_sha256 sid", "adopt_profile", "MANAGED_LAUNCH_TRANSACTION_FIELDS_UNSUPPORTED");
                    var tx = new Intent { TransactionId = Check.Text(declared, "transaction_id"), Site = siteName, Environment = environment, Release = Check.Text(declared, "release"), Sid = sid, ManifestHash = Check.Text(declared, "manifest_sha256") == "@CURRENT_MANIFEST@" ? activeDigest : Check.Digest(Check.Text(declared, "manifest_sha256")), AdoptProfile = declared.ContainsKey("adopt_profile") && Object.Equals(declared["adopt_profile"], true) }; var expected = tx.Binding(); var approved = new Dictionary<string, object>(declared); approved["manifest_sha256"] = tx.ManifestHash; Check.That(CanonicalValue.Text(expected) == CanonicalValue.Text(approved), "MANAGED_LAUNCH_TRANSACTION_CONTEXT_MISMATCH");
                    string state = SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\Deployment", siteName, environment, tx.TransactionId)); if (!Directory.Exists(state)) continue; NativeWindowsActions.RequirePrivateOwner(state, sid); SafePath.FileRequired(Path.Combine(state, "journal.jsonl")); DurableNativeEffect.RequireAllTerminalOrUnstarted(state);
                    using (var journal = new Journal(Path.Combine(state, "journal.jsonl"), expected, true)) { int recovery = journal.Events.FindLastIndex(e => Check.Text(e, "kind") == "recovery-intent"), recovered = journal.Events.FindLastIndex(e => Check.Text(e, "kind") == "recovered"); Check.That(recovery < 0 || recovered > recovery, "MANAGED_LAUNCH_RECOVERY_NOT_TERMINAL"); Check.That(journal.LastKind == "candidate-ready" || journal.LastKind == "recovered", "MANAGED_LAUNCH_DEPLOYMENT_NOT_TERMINAL"); }
                }
                string recordPath = Path.Combine(actions.ProfileRoot, ".deployment-installed.json"); SafePath.FileRequired(recordPath); var record = Json.Read(File.ReadAllBytes(recordPath)); var identity = PairedProfileIdentity.Read(actions.ProfileRoot);
                Check.That(Check.Text(record, "scope") == "SIGNED_ADOPTED_NSIS_PAIR" && Check.Text(record, "sid") == sid && Check.Text(record, "site") == siteName && Check.Text(record, "environment") == environment && Check.Text(record, "program_root") == actions.ProgramRoot && Check.Text(record, "profile_root") == actions.ProfileRoot && Check.Text(record, "device_id_sha256") == Check.Text(identity, "device_id_sha256") && Check.Text(record, "certificate_der_sha256") == Check.Text(identity, "certificate_der_sha256"), "MANAGED_LAUNCH_REAL_INSTALLED_IDENTITY_REQUIRED");
                Check.That(policy["runtime_sets"] is object[] && ((object[])policy["runtime_sets"]).Length >= 1 && ((object[])policy["runtime_sets"]).Length <= 4, "MANAGED_LAUNCH_RUNTIME_SETS_REQUIRED"); var sets = ((object[])policy["runtime_sets"]).Cast<Dictionary<string, object>>().Where(x => Check.Text(x, "release") == Check.Text(record, "release") && Check.Text(x, "full_installer_sha256") == Check.Text(record, "full_installer_sha256")).ToArray(); Check.That(sets.Length == 1, "MANAGED_LAUNCH_RUNTIME_NOT_SIGNED"); Check.Fields(sets[0], "release full_installer_sha256 uninstaller_sha256 files", "", "MANAGED_LAUNCH_RUNTIME_FIELDS_UNSUPPORTED"); OwnedPairedNsis.ValidateOrdinaryInstallation(actions.ProgramRoot, Check.Object(sets[0], "files"), Check.Digest(Check.Text(sets[0], "uninstaller_sha256")));
                actions.RequireLaunchSecurity(selection.AcceptedSecurityClosureSha256, selection.OriginalSecurityProjectionSha256);
                NativeWindowsActions.PrivateDirectory(launchRoot, sid); string run = Path.Combine(launchRoot, Guid.NewGuid().ToString("N")); NativeWindowsActions.PrivateDirectory(run, sid); var start = actions.PlayerStartInfo(""); start.EnvironmentVariables["DARSHAN_RELEASE_ID"] = Check.Text(record, "release"); NativeWindowsActions.WriteNew(Path.Combine(run, "launch-intent.json"), Json.Bytes(new { sid = sid, manifest_sha256 = activeDigest, bootstrap_manifest_sha256 = digest, package_resolution = selection.Resolution, helper_sha256 = Check.HashFile(System.Reflection.Assembly.GetExecutingAssembly().Location), policy_sha256 = CanonicalValue.Hash(policy), installed_record_sha256 = Check.HashFile(recordPath), paired_identity = identity, runtime_release = Check.Text(record, "release"), playback = "NOT_RUN" }));
                using (var process = Process.Start(start)) { Check.That(process != null, "MANAGED_PLAYER_DID_NOT_START"); NativeWindowsActions.WriteNew(Path.Combine(run, "launch-process.json"), Json.Bytes(new { pid = process.Id, session = process.SessionId, start_ticks = process.StartTime.ToUniversalTime().Ticks.ToString(CultureInfo.InvariantCulture), image = start.FileName, image_sha256 = Check.HashFile(start.FileName) })); process.WaitForExit(); NativeWindowsActions.WriteNew(Path.Combine(run, "launch-result.json"), Json.Bytes(new { process_receipt_sha256 = Check.HashFile(Path.Combine(run, "launch-process.json")), exit_code = process.ExitCode, playback = "NOT_RUN" })); return process.ExitCode; }
                }
            }
        }
    }
    // NSIS remains the installer. This adapter never runs a PowerShell script.
    internal sealed class NativeWindowsActions : IWindowsActions {
        private readonly SignedPackage package;
        private readonly Intent intent;
        private readonly Dictionary<string, object> site, windows, profile, runtime;
        private readonly string state, profileRoot, installRoot, selectedConfig, siteAsset, windowsAsset; private readonly Journal lifecycleJournal; private readonly bool inspectionOnly;
        private readonly NativeLocalAdmission localAdmission; private readonly bool localMode;
        internal string ProgramRoot { get { return installRoot; } }
        internal string ProfileRoot { get { return profileRoot; } }
        private readonly Dictionary<string, string> environment = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, object> config;
        private Dictionary<string, object> recovery;
        private IWindowsActions admittedEffects; private string admittedOperation;
        private ManagedTaskLease taskLease; private ProfileCheckpoint profileCheckpoint;
        internal string DoctorReadiness { get; private set; }
        internal static readonly string[] selectorNames = {
            "DARSHAN_PLAYER_CONFIG_FILE", "SIGNHEX_PLAYER_CONFIG_FILE", "DARSHAN_RUNTIME_ROOT", "HEXMON_RUNTIME_ROOT", "DARSHAN_CONFIG_PATH", "SIGNAGE_CONFIG_PATH", "HEXMON_CONFIG_PATH",
            "DARSHAN_CACHE_PATH", "HEXMON_CACHE_PATH", "DARSHAN_MTLS_CERT_DIR", "HEXMON_MTLS_CERT_DIR", "DARSHAN_MTLS_CERT_PATH", "HEXMON_MTLS_CERT_PATH",
            "DARSHAN_MTLS_KEY_PATH", "HEXMON_MTLS_KEY_PATH", "DARSHAN_MTLS_CA_PATH", "HEXMON_MTLS_CA_PATH", "DARSHAN_TRANSPORT_TLS_CA_PATH",
            "DARSHAN_OBSERVABILITY_TLS_CERT_PATH", "DARSHAN_OBSERVABILITY_TLS_KEY_PATH", "DARSHAN_OBSERVABILITY_TLS_CA_PATH"
        };
        public NativeWindowsActions(SignedPackage package, Intent intent, string siteFile, string windowsFile, string state, Journal lifecycleJournal = null, bool inspectionOnly = false) : this(package, intent, siteFile, windowsFile, state, lifecycleJournal, inspectionOnly, null) { }
        internal NativeWindowsActions(SignedPackage package, Intent intent, string siteFile, string windowsFile, string state, Journal lifecycleJournal, bool inspectionOnly, NativeLocalAdmission localAdmission) {
            this.package = package; this.intent = intent; this.state = state; this.lifecycleJournal = lifecycleJournal; this.inspectionOnly = inspectionOnly; this.siteAsset = siteFile; this.windowsAsset = windowsFile; this.localAdmission = localAdmission;
            site = Json.Read(package.Read(siteFile)); windows = Json.Read(package.Read(windowsFile));
            Check.Fields(windows, "schema_version site_descriptor site environment release profile runtime", "recovery_report qa_instance inspection_plan local_admission_policy", "WINDOWS_SCHEMA_FIELDS_UNSUPPORTED");
            Check.That(Convert.ToInt32(site["schema_version"], CultureInfo.InvariantCulture) == 1 && Convert.ToInt32(windows["schema_version"], CultureInfo.InvariantCulture) == 1, "DESCRIPTOR_VERSION_UNSUPPORTED");
            Check.That(Check.Text(windows, "site_descriptor") == siteFile, "SITE_DESCRIPTOR_BINDING_MISMATCH");
            foreach (string key in new[] { "site", "environment", "release" }) Check.That(Check.Text(site, key) == Check.Text(windows, key), "DESCRIPTORS_DISAGREE_" + key);
            intent.Site = Check.Text(site, "site"); intent.Environment = Check.Text(site, "environment"); intent.Release = Check.Text(site, "release"); intent.Validate();
            SitePolicy.Validate(site, intent);
            profile = Check.Object(windows, "profile"); runtime = Check.Object(windows, "runtime");
            Check.Fields(profile, "schema compatible_from_schemas config_template", "transport_ca_asset", "PROFILE_SCHEMA_FIELDS_UNSUPPORTED");
            Check.Fields(runtime, "installer files", "uninstaller_sha256", "RUNTIME_SCHEMA_FIELDS_UNSUPPORTED");
            Check.That(Regex.IsMatch(Check.Text(profile, "schema"), "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "INVALID_PROFILE_SCHEMA");
            var compatible = profile["compatible_from_schemas"] as object[];
            Check.That(compatible != null && compatible.All(x => x is string && Regex.IsMatch((string)x, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")) && compatible.Cast<string>().Distinct().Count() == compatible.Length, "INVALID_PROFILE_COMPATIBILITY_SET");
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string qaInstance = windows.ContainsKey("qa_instance") ? Check.Text(windows, "qa_instance") : intent.TransactionId;
            Check.That(Regex.IsMatch(qaInstance, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "INVALID_QA_INSTANCE");
            Check.That(intent.Environment == "qa" || !windows.ContainsKey("qa_instance"), "QA_INSTANCE_REQUIRES_QA_ENVIRONMENT");
            string qaRoot = Path.Combine(local, @"DARSHAN\QA", intent.Site, qaInstance);
            localMode = windows.ContainsKey("local_admission_policy");
            installRoot = SafePath.Full(!localMode && intent.Environment == "qa" ? Path.Combine(qaRoot, "program") : Path.Combine(local, @"Programs\darshan-player"));
            var localPolicy = localMode ? NativeLocalAdmission.ReadPolicy(package, site, windows) : null;
            profileRoot = localMode ? NativeLocalAdmission.ProfileRoot(localPolicy, intent.Site) : SafePath.Full(intent.Environment == "qa" ? Path.Combine(qaRoot, "profile") : Path.Combine(local, @"DARSHAN\Sites", intent.Site));
            selectedConfig = localMode ? SafePath.Full(Path.Combine(state, "local-config.json")) : Path.Combine(profileRoot, "site-config.json");
            string template = Encoding.UTF8.GetString(package.Read(Check.Text(profile, "config_template")));
            config = Json.Read(Encoding.UTF8.GetBytes(template.Replace("@PROFILE@", profileRoot.Replace("\\", "\\\\"))));
            Check.Fields(config, "player", "", "SIGNED_PLAYER_TEMPLATE_SCHEMA_UNSUPPORTED");
            var templateRoot = Check.Object(config, "player");
            Check.Fields(templateRoot, "runtime backend transportTls", "environment realtime polling pairing duplicateIdentity cache diagnostics livePlayback security observability", "SIGNED_PLAYER_TEMPLATE_FIELDS_UNSUPPORTED");
            if (templateRoot.ContainsKey("cache")) Check.That(Check.Object(templateRoot, "cache").Keys.All(x => x == "maxBytes"), "SIGNED_CONFIG2_CACHE_FIELDS_UNSUPPORTED");
            foreach (string required in new[] { "runtime", "backend", "transportTls" }) Check.That(templateRoot.ContainsKey(required), "SIGNED_EFFECTIVE_CONFIGURATION_REQUIRED_" + required);
            if (profile.ContainsKey("transport_ca_asset")) package.VerifyAsset(Check.Text(profile, "transport_ca_asset"));
            BuildEnvironment();
        }
        internal static string BackendEnvironmentName(Dictionary<string, object> player) {
            object value; if (!player.TryGetValue("environment", out value)) return "";
            var settings = value as Dictionary<string, object>;
            Check.That(settings != null, "SIGNED_BACKEND_ENVIRONMENT_INVALID");
            if (!settings.TryGetValue("name", out value)) return "";
            string name = value as string;
            Check.That(name != null && name.Length <= 128 && name == name.Trim() &&
                !name.Any(Char.IsControl), "SIGNED_BACKEND_ENVIRONMENT_INVALID");
            return name;
        }
        private void BuildEnvironment() {
            environment["DARSHAN_RUNTIME_ROOT"] = profileRoot;
            environment["HEXMON_RUNTIME_ROOT"] = profileRoot;
            environment["DARSHAN_PLAYER_CONFIG_FILE"] = selectedConfig; environment["SIGNHEX_PLAYER_CONFIG_FILE"] = selectedConfig;
            environment["DARSHAN_CONFIG_PATH"] = Path.Combine(profileRoot, "config.json");
            environment["DARSHAN_CACHE_PATH"] = Path.Combine(profileRoot, "cache"); environment["DARSHAN_MTLS_CERT_DIR"] = Path.Combine(profileRoot, "certs");
            environment["DARSHAN_MTLS_CERT_PATH"] = Path.Combine(profileRoot, @"certs\client.crt"); environment["DARSHAN_MTLS_KEY_PATH"] = Path.Combine(profileRoot, @"certs\client.key"); environment["DARSHAN_MTLS_CA_PATH"] = Path.Combine(profileRoot, @"certs\ca.crt");
            environment["DARSHAN_TRANSPORT_TLS_CA_PATH"] = localMode ? SafePath.Full(Path.Combine(state, "local-transport-ca.crt")) : Path.Combine(profileRoot, "transport-ca.crt");
            environment["DARSHAN_TRANSPORT_TLS_ENABLED"] = "true"; environment["DARSHAN_TRANSPORT_TLS_STRICT_CERTIFICATE_VALIDATION"] = "true";
            foreach (var alias in new[] { new[] { "SIGNAGE_CONFIG_PATH", "DARSHAN_CONFIG_PATH" }, new[] { "HEXMON_CONFIG_PATH", "DARSHAN_CONFIG_PATH" }, new[] { "HEXMON_CACHE_PATH", "DARSHAN_CACHE_PATH" }, new[] { "HEXMON_MTLS_CERT_DIR", "DARSHAN_MTLS_CERT_DIR" }, new[] { "HEXMON_MTLS_CERT_PATH", "DARSHAN_MTLS_CERT_PATH" }, new[] { "HEXMON_MTLS_KEY_PATH", "DARSHAN_MTLS_KEY_PATH" }, new[] { "HEXMON_MTLS_CA_PATH", "DARSHAN_MTLS_CA_PATH" } }) environment[alias[0]] = environment[alias[1]];
            environment["DARSHAN_RUNTIME_MODE"] = intent.Environment == "qa" ? "qa" : "production";
            // Deployment authorization labels (qa/staging/production) are not
            // the Backend's paired identity environment. An omitted signed pin
            // must leave the Player's normal persisted configuration resolution
            // intact, not inject a different identity and trigger hard recovery.
            // PlayerStartInfo clears ambient aliases before applying this value.
            environment["DARSHAN_ENVIRONMENT_NAME"] = BackendEnvironmentName(Check.Object(config, "player"));
            environment["DARSHAN_RELEASE_ID"] = intent.Release;
            // Prevent a doctor/QA process from touching the ordinary login entry.
            environment["DARSHAN_AUTOSTART_MANAGED_EXTERNALLY"] = "true";
            if (intent.Environment == "qa") environment["DARSHAN_QA_PROFILE_ISOLATION"] = "1";
        }
        public void Preflight() {
            if (intent.Operation != "verify") TransactionInventory.RequireOtherTerminal(TransactionInventory.Root(intent.Site, intent.Environment), state, intent.Sid, intent.Site, intent.Environment);
            Check.That(Environment.OSVersion.Platform == PlatformID.Win32NT && Environment.Is64BitOperatingSystem, "WINDOWS_X64_REQUIRED");
            using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full")) Check.That(key != null && Convert.ToInt32(key.GetValue("Release", 0), CultureInfo.InvariantCulture) >= 394802, "NET_FRAMEWORK_462_REQUIRED");
            var identity = WindowsIdentity.GetCurrent(); Check.That(identity.User != null && identity.User.Value == intent.Sid && identity.ImpersonationLevel != TokenImpersonationLevel.Impersonation, "NORMAL_USER_SID_REQUIRED");
            Check.That(!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator), "UNELEVATED_NORMAL_USER_REQUIRED");
            Check.That(SafePath.Disjoint(state, profileRoot) && SafePath.Disjoint(state, installRoot) && SafePath.Disjoint(profileRoot, installRoot), "DEPLOYMENT_PATHS_OVERLAP");
            foreach (string path in new[] { state, profileRoot, installRoot }) SafePath.Full(path);
            foreach (string name in selectorNames) {
                foreach (EnvironmentVariableTarget target in new[] { EnvironmentVariableTarget.Process, EnvironmentVariableTarget.User, EnvironmentVariableTarget.Machine }) {
                    string value = Environment.GetEnvironmentVariable(name, target);
                    if (!String.IsNullOrEmpty(value)) {
                        SafePath.Full(value); string expected;
                        Check.That(environment.TryGetValue(name, out expected) && String.Equals(value, expected, StringComparison.OrdinalIgnoreCase), "AMBIENT_PROFILE_SELECTOR_CONFLICT_" + name);
                    }
                }
            }
            Check.That(String.IsNullOrEmpty(Environment.GetEnvironmentVariable("DARSHAN_DEV_LIVE_CAPABILITY")), "DEVELOPMENT_CAPABILITY_REFUSED");
            string recoveryAuthority = null; bool freshRecoveryClaim = false;
            if (intent.Operation == "recover") { var checkpoint = new ProfileCheckpoint(state, profileRoot, intent.Sid); if (checkpoint.Exists) { checkpoint.VerifyRetainedOriginal(); recoveryAuthority = checkpoint.AuthorityRoot; checkpoint.RequireRecoveryIdentity(LaterCopyJournalEvidence()); } else freshRecoveryClaim = FreshProfileOwned(); }
            ValidateConfiguration(config);
            // Explicit typed recovery reads the proven original configuration.
            // Active partial JSON is retained, never executed or trusted as authority.
            // Every executing path still inspects the actual active configuration.
            foreach (string path in (localMode ? new[] { selectedConfig, environment["DARSHAN_CONFIG_PATH"], Path.Combine(profileRoot, "site-config.json") } : new[] { selectedConfig, environment["DARSHAN_CONFIG_PATH"] }).Distinct(StringComparer.OrdinalIgnoreCase)) {
                if (localMode && intent.Operation == "recover" && path == selectedConfig) continue;
                if (freshRecoveryClaim) continue; string inspected = recoveryAuthority == null ? path : Path.Combine(recoveryAuthority, Path.GetFileName(path));
                if (File.Exists(inspected)) { SafePath.FileRequired(inspected); ValidateConfiguration(Json.Read(File.ReadAllBytes(inspected))); }
            }
            foreach (string path in environment.Where(x => selectorNames.Contains(x.Key) && x.Key != "DARSHAN_RUNTIME_ROOT" && x.Key != "HEXMON_RUNTIME_ROOT").Select(x => x.Value)) ValidateOwnedPath(path);
            foreach (string name in new[] { "device-state.json", "pairing-credential", "pairing-completion.json", "certs", "cache" }) ValidateOwnedPath(Path.Combine(profileRoot, name));
            SafePath.Full(Path.Combine(profileRoot, "chromium-session"));
            if (Directory.Exists(profileRoot) && Directory.EnumerateFileSystemEntries(profileRoot).Any()) {
                RequirePrivateOwner(profileRoot, intent.Sid);
                string record = Path.Combine(recoveryAuthority ?? profileRoot, ".deployment-profile.json");
                if (freshRecoveryClaim || (FreshProfileOwned() && !File.Exists(record))) { /* quarantined/provisional fresh data: all remaining runtime checks still run */ }
                else if (!File.Exists(record) && (inspectionOnly || (intent.AdoptProfile && (intent.Operation == "update" || intent.Operation == "resume" || intent.Operation == "recover")))) { Check.That(!File.Exists(Path.Combine(profileRoot, ".deployment-installed.json")), "ORPHANED_INSTALLED_RECORD_REQUIRES_REVIEW"); }
                else {
                SafePath.FileRequired(record);
                var installed = Json.Read(File.ReadAllBytes(record));
                Check.That(Check.Text(installed, "sid") == intent.Sid && Check.Text(installed, "site") == intent.Site && Check.Text(installed, "environment") == intent.Environment, "EXISTING_PROFILE_BINDING_UNKNOWN");
                if (intent.Operation == "update") Check.That(Check.Text(installed, "release") == intent.FromRelease, "INSTALLED_FROM_RELEASE_MISMATCH");
                string schema = Check.Text(installed, "schema");
                if (FreshProfileOwned()) Check.That(Check.Text(installed, "release") == intent.Release && Check.Text(installed, "transaction_id") == intent.TransactionId, "FRESH_PROVISIONAL_PROFILE_BINDING_MISMATCH");
                var supported = profile["compatible_from_schemas"] as object[];
                Check.That(FreshProfileOwned() ? schema == Check.Text(profile, "schema") : supported != null && supported.Any(x => x is string && (string)x == schema), "PROFILE_COMPATIBILITY_UNCERTAIN");
                Check.That(intent.Operation != "fresh" || FreshProfileOwned(), "FRESH_REQUIRES_EMPTY_OWNED_PROFILE");
                }
            } else Check.That(intent.Operation != "update", "UPDATE_REQUIRES_EXISTING_BOUND_PROFILE");
            var files = Check.Object(runtime, "files");
            foreach (var entry in files) { SafePath.Relative(installRoot, entry.Key); Check.Digest(entry.Value as string ?? ""); }
            Check.That(files.ContainsKey("DARSHAN-Player.exe") && files.ContainsKey("resources/app.asar") && files.ContainsKey("resources/native/windows-cache-read-guard.exe"), "PLAYER_EXE_ASAR_NATIVE_HELPER_REQUIRED");
            package.VerifyAsset(Check.Text(runtime, "installer"));
            if ((intent.Operation == "update" || intent.Operation == "resume") && windows.ContainsKey("recovery_report")) {
                var plan = Json.Read(package.Read(Check.Text(windows, "recovery_report"))); object managed;
                if (Check.Text(plan, "operation") == "update") {
                    new ProfileCheckpoint(state, profileRoot, intent.Sid).ValidateCopyBudget();
                    Check.That(plan.TryGetValue("managed_tasks", out managed) && managed is object[], "SIGNED_MANAGED_TASK_ARRAY_REQUIRED");
                    if (((object[])managed).Length > 0) { Check.That(plan.ContainsKey("managed_launch"), "MANAGED_UPDATE_SIGNED_LAUNCH_POLICY_REQUIRED"); new ManagedTaskLease(state, intent.Sid, package, (object[])managed).RequireSuccessorResolution(siteAsset, windowsAsset, intent.Site, intent.Environment, installRoot, profileRoot, intent.Binding()); }
                }
            }
            if ((intent.Operation == "update" || intent.Operation == "resume") && localAdmission != null && localAdmission.OriginalOperation == "update") new ProfileCheckpoint(state, profileRoot, intent.Sid).ValidateCopyBudget();
        }
        internal Dictionary<string, object> InspectOrdinaryProfile(string outputDirectory) {
            Check.That(inspectionOnly && intent.Operation == "verify", "EXPLICIT_READ_ONLY_INSPECTION_REQUIRED"); Preflight();
            Check.That(windows.ContainsKey("inspection_plan"), "SIGNED_NATIVE_INSPECTION_SCOPE_REQUIRED"); var plan = Json.Read(package.Read(Check.Text(windows, "inspection_plan")));
            Check.Fields(plan, "schema_version sid site environment target_machine os_version from_release profile_schema program_root profile_root retained_installer runtime_files original_uninstaller_sha256 preserved_tasks", "", "NATIVE_INSPECTION_SCOPE_FIELDS_UNSUPPORTED");
            Check.That(Object.Equals(plan["schema_version"], 1), "NATIVE_INSPECTION_SCOPE_VERSION_UNSUPPORTED");
            foreach (var pair in new[] { new[] { "sid", intent.Sid }, new[] { "site", intent.Site }, new[] { "environment", intent.Environment }, new[] { "target_machine", Environment.MachineName }, new[] { "os_version", Environment.OSVersion.Version.ToString() }, new[] { "program_root", installRoot }, new[] { "profile_root", profileRoot }, new[] { "profile_schema", Check.Text(profile, "schema") } }) Check.That(Check.Text(plan, pair[0]) == pair[1], "NATIVE_INSPECTION_SCOPE_MISMATCH_" + pair[0]);
            string from = Check.Text(plan, "from_release"); Check.That(Regex.IsMatch(from, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "INVALID_INSPECTION_FROM_RELEASE");
            string retained = Check.Text(plan, "retained_installer"); package.VerifyAsset(retained); string uninstaller = Check.Digest(Check.Text(plan, "original_uninstaller_sha256")); var oldFiles = Check.Object(plan, "runtime_files");
            string[] tasks = Strings(plan, "preserved_tasks"); Check.That(tasks.Distinct(StringComparer.OrdinalIgnoreCase).Count() == tasks.Length && new HashSet<string>(tasks, StringComparer.OrdinalIgnoreCase).SetEquals(NativePreservation.DiscoverProductTasks(installRoot, profileRoot)), "DECLARED_PRODUCT_TASK_SCOPE_INCOMPLETE");
            RequireNoPlayersForInspection(); OwnedPairedNsis.ValidateOrdinaryInstallation(installRoot, oldFiles, uninstaller);
            var report = NativeProfileAdoption.Inspect(PreservationScope(tasks, from), package.Files[retained], outputDirectory); RequireNoPlayersForInspection(); return report;
        }
        private static void RequireNoPlayersForInspection() { foreach (var process in Process.GetProcessesByName("DARSHAN-Player").Concat(Process.GetProcessesByName("windows-cache-read-guard"))) { process.Dispose(); throw new Blocked("INSPECTION_REQUIRES_QUIESCENT_PLAYER"); } }
        private void ValidateOwnedPath(string value) {
            string full = SafePath.Full(value);
            if (localMode && (full.Equals(selectedConfig, StringComparison.OrdinalIgnoreCase) || full.Equals(environment["DARSHAN_TRANSPORT_TLS_CA_PATH"], StringComparison.OrdinalIgnoreCase))) { Check.That(full.StartsWith(state + "\\", StringComparison.OrdinalIgnoreCase), "LOCAL_PROBE_INPUT_OUTSIDE_TRANSACTION"); return; }
            Check.That(full.StartsWith(profileRoot + "\\", StringComparison.OrdinalIgnoreCase), "PROFILE_PATH_OUTSIDE_BOUND_ROOT");
            string session = Path.Combine(profileRoot, "chromium-session");
            Check.That(SafePath.Disjoint(full, session), "CHROMIUM_PROFILE_PATH_OVERLAP");
        }
        private void ValidateConfiguration(Dictionary<string, object> value) {
            object nested;
            var root = value.TryGetValue("player", out nested) ? nested as Dictionary<string, object> : value;
            Check.That(root != null, "PLAYER_CONFIGURATION_OBJECT_REQUIRED");
            var endpoints = Check.Object(site, "endpoints");
            WalkPaths(root, "");
            if (root.ContainsKey("apiBase")) Check.That(Check.Text(root, "apiBase").TrimEnd('/') == Check.Text(endpoints, "api").TrimEnd('/'), "RUNTIME_API_ENDPOINT_DESCRIPTOR_MISMATCH");
            if (root.ContainsKey("wsUrl")) Check.That(Check.Text(root, "wsUrl").TrimEnd('/') == Check.Text(Check.Object(Check.Object(config, "player"), "backend"), "socketIoUrl").TrimEnd('/'), "RUNTIME_WSS_ENDPOINT_DESCRIPTOR_MISMATCH");
            if (root.ContainsKey("realtime")) { var realtime = Check.Object(root, "realtime"); object url; if (realtime.TryGetValue("wsUrl", out url) && url is string && ((string)url).Length > 0) Check.That(((string)url).TrimEnd('/') == Check.Text(Check.Object(Check.Object(config, "player"), "backend"), "socketIoUrl").TrimEnd('/'), "RUNTIME_REALTIME_OVERRIDE_ESCAPES_SIGNED_SITE"); }

            if (root.ContainsKey("runtime")) Check.That(Check.Text(Check.Object(root, "runtime"), "mode") == (intent.Environment == "qa" ? "qa" : "production"), "RUNTIME_MODE_ENVIRONMENT_MISMATCH");
            if (root.ContainsKey("backend")) {
                var backend = Check.Object(root, "backend");
                Check.That(Check.Text(backend, "baseUrl").TrimEnd('/') == Check.Text(endpoints, "api").TrimEnd('/'), "API_ENDPOINT_DESCRIPTOR_MISMATCH");
                Uri api; Check.That(Uri.TryCreate(Check.Text(endpoints, "api"), UriKind.Absolute, out api) && api.Scheme == "https" && String.IsNullOrEmpty(api.UserInfo), "STRICT_HTTPS_API_REQUIRED");
                string signedWs = Check.Text(Check.Object(Check.Object(config, "player"), "backend"), "socketIoUrl"); Uri websocket;
                Check.That(Uri.TryCreate(Check.Text(backend, "socketIoUrl"), UriKind.Absolute, out websocket) && websocket.Scheme == "wss" && websocket.DnsSafeHost.Equals(api.DnsSafeHost, StringComparison.OrdinalIgnoreCase) && websocket.Port == api.Port && String.IsNullOrEmpty(websocket.UserInfo) && String.IsNullOrEmpty(websocket.Query) && String.IsNullOrEmpty(websocket.Fragment) && Check.Text(backend, "socketIoUrl").TrimEnd('/') == signedWs.TrimEnd('/'), "WSS_ENDPOINT_DESCRIPTOR_MISMATCH");
            }
            if (root.ContainsKey("transportTls")) {
                var tls = Check.Object(root, "transportTls");
                Check.That(tls.ContainsKey("enabled") && Object.Equals(tls["enabled"], true) && tls.ContainsKey("strictCertificateValidation") && Object.Equals(tls["strictCertificateValidation"], true), "STRICT_TLS_REQUIRED");
            }
        }
        private void WalkPaths(Dictionary<string, object> value, string prefix) {
            foreach (var entry in value) {
                var child = entry.Value as Dictionary<string, object>;
                if (child != null) { WalkPaths(child, prefix + entry.Key + "."); continue; }
                string pathKey = entry.Key.ToLowerInvariant(); if (pathKey == "path" || pathKey.EndsWith("path", StringComparison.Ordinal) || pathKey.EndsWith("dir", StringComparison.Ordinal) || pathKey.EndsWith("file", StringComparison.Ordinal)) {
                    Check.That(entry.Value is string, "INVALID_CONFIG_PATH"); string selected = (string)entry.Value;
                    if (selected.Length > 0) ValidateOwnedPath(selected);
                }
            }
        }
        private bool FreshProfileOwned() {
            string file = Path.Combine(state, "fresh-profile-create-intent.json"); if (!File.Exists(file)) return false;
            var owned = Json.Read(File.ReadAllBytes(file));
            bool binding = Check.Text(owned, "sid") == intent.Sid && Check.Text(owned, "site") == intent.Site && Check.Text(owned, "environment") == intent.Environment && Check.Text(owned, "release") == intent.Release && Check.Text(owned, "transaction_id") == intent.TransactionId && Check.Text(owned, "profile_root") == profileRoot;
            string completed = Path.Combine(state, "fresh-profile-create-result.json"); if (!binding || !File.Exists(completed) || !Directory.Exists(profileRoot)) return false;
            var receipt = Json.Read(File.ReadAllBytes(completed)); return Check.Text(receipt, "intent_sha256") == Check.HashFile(file) && Check.Text(receipt, "directory_identity_sha256") == CanonicalValue.Hash(NativePreservation.DirectoryIdentity(profileRoot));
        }
        private static string[] Strings(Dictionary<string, object> value, string key) { object raw; Check.That(value.TryGetValue(key, out raw) && raw is object[] && ((object[])raw).All(x => x is string), "SIGNED_PLAN_ARRAY_REQUIRED_" + key); return ((object[])raw).Cast<string>().ToArray(); }
        private NativePreservationScope PreservationScope(string[] tasks, string fromRelease) { return NativeProfileAdoption.Scope(intent.Sid, intent.Site, intent.Environment, fromRelease, Check.Text(profile, "schema"), installRoot, profileRoot, tasks, selectorNames); }
        private bool LaterCopyJournalEvidence() {
            string[] kinds = { "install-result", "candidate-bytes-verified", "doctor-intent", "doctor-result", "candidate-ready" };
            if (lifecycleJournal != null) return lifecycleJournal.Events.Any(e => kinds.Contains(Check.Text(e, "kind")));
            string path = Path.Combine(state, "journal.jsonl"); if (!File.Exists(path)) return false;
            using (var journal = new Journal(path, intent.Binding(), true)) return journal.Events.Any(e => kinds.Contains(Check.Text(e, "kind")));
        }
        public void RequireQualifiedRecovery() {
            TransactionInventory.RequireOtherTerminal(TransactionInventory.Root(intent.Site, intent.Environment), state, intent.Sid, intent.Site, intent.Environment);
            DurableNativeEffect.RequireAllTerminalOrUnstarted(state);
            foreach (var process in Process.GetProcessesByName("DARSHAN-Player").Concat(Process.GetProcessesByName("windows-cache-read-guard"))) { process.Dispose(); throw new Blocked("PLAYER_OR_NATIVE_HELPER_RUNNING_CLOSE_EXPLICITLY"); }
            if (localMode) { Check.That(localAdmission != null, "USE_EXPLICIT_APPLY_RELEASE_FOR_LOCAL_POLICY"); recovery = localAdmission.Plan(package, intent, installRoot, profileRoot, Check.Text(profile, "schema")); recovery["candidate_installer_sha256"] = package.Files[Check.Text(runtime, "installer")]; if (intent.Operation != "recover") EnsureLocalProbeInputs(); }
            else { Check.That(windows.ContainsKey("recovery_report"), "SIGNED_NATIVE_EFFECT_PLAN_REQUIRED"); recovery = Json.Read(package.Read(Check.Text(windows, "recovery_report"))); }
            Check.Fields(recovery, "schema_version driver operation sid site environment target_machine os_version to_release profile_schema profile_compatibility program_root profile_root candidate_installer_sha256 candidate_uninstaller original_cached_installer_sha256 preserved_tasks managed_tasks", "from_release retained_installer runtime_files original_uninstaller_sha256 installed_record_sha256 profile_preservation adoption_report transport_expectations managed_launch", "NATIVE_EFFECT_PLAN_FIELDS_UNSUPPORTED");
            Check.That(Object.Equals(recovery["schema_version"], 3) && Check.Text(recovery, "driver") == "owned-user-nsis-v2", "NATIVE_EFFECT_PLAN_VERSION_UNSUPPORTED");
            foreach (var pair in new[] { new[] { "sid", intent.Sid }, new[] { "site", intent.Site }, new[] { "environment", intent.Environment }, new[] { "target_machine", Environment.MachineName }, new[] { "os_version", Environment.OSVersion.Version.ToString() }, new[] { "to_release", intent.Release }, new[] { "program_root", installRoot }, new[] { "profile_root", profileRoot }, new[] { "profile_schema", Check.Text(profile, "schema") } }) Check.That(Check.Text(recovery, pair[0]) == pair[1], "NATIVE_EFFECT_PLAN_BINDING_MISMATCH_" + pair[0]);
            admittedOperation = Check.Text(recovery, "operation"); Check.That(admittedOperation == "fresh" || admittedOperation == "update", "NATIVE_EFFECT_PLAN_OPERATION_UNSUPPORTED"); Check.That(intent.Operation == "resume" || intent.Operation == "recover" || intent.Operation == admittedOperation, "NATIVE_EFFECT_PLAN_OPERATION_MISMATCH");
            Check.That(Check.Text(recovery, "profile_compatibility") == "PRESERVE_WITHOUT_MIGRATION", "PROFILE_MIGRATION_UNSUPPORTED");
            string installer = Check.Text(runtime, "installer"), candidateHash = package.Files[installer]; Check.That(Check.Text(recovery, "candidate_installer_sha256") == candidateHash, "NATIVE_CANDIDATE_INSTALLER_PIN_MISMATCH");
            string uninstaller = Check.Text(recovery, "candidate_uninstaller"); package.VerifyAsset(uninstaller); Check.That(runtime.ContainsKey("uninstaller_sha256") && Check.Text(runtime, "uninstaller_sha256") == package.Files[uninstaller], "SIGNED_COMPLETE_UNINSTALLER_PIN_REQUIRED");
            if (admittedOperation == "update") { var transport = Check.Object(recovery, "transport_expectations"); Check.Fields(transport, "compatibility_generation maximum_age_seconds", "server_release_id", "TRANSPORT_EXPECTATION_FIELDS_UNSUPPORTED"); Check.That((!transport.ContainsKey("server_release_id") || !String.IsNullOrEmpty(Check.Text(transport, "server_release_id"))) && transport["compatibility_generation"] is int && (int)transport["compatibility_generation"] >= 1 && transport["maximum_age_seconds"] is int && (int)transport["maximum_age_seconds"] >= 1 && (int)transport["maximum_age_seconds"] <= 120, "SIGNED_TRANSPORT_EXPECTATIONS_REQUIRED"); var realtime = Check.Object(Check.Object(config, "player"), "realtime"); Check.That(Object.Equals(realtime["enabled"], true) && Object.Equals(realtime["signedAuthEnabled"], true) && Check.Text(realtime, "deviceNamespace") == "/device", "SIGNED_CANONICAL_REALTIME_CONFIGURATION_REQUIRED"); }
            string cached = Check.Text(recovery, "original_cached_installer_sha256"); if (cached != "ABSENT") Check.Digest(cached);
            string[] tasks = Strings(recovery, "preserved_tasks"); Check.That(tasks.Distinct(StringComparer.OrdinalIgnoreCase).Count() == tasks.Length, "DUPLICATE_NATIVE_TASK_SCOPE"); Check.That(new HashSet<string>(tasks, StringComparer.OrdinalIgnoreCase).SetEquals(NativePreservation.DiscoverProductTasks(installRoot, profileRoot)), "DECLARED_PRODUCT_TASK_SCOPE_INCOMPLETE");
            object managed; Check.That(recovery.TryGetValue("managed_tasks", out managed) && managed is object[], "SIGNED_MANAGED_TASK_ARRAY_REQUIRED"); taskLease = new ManagedTaskLease(state, intent.Sid, package, (object[])managed); Check.That(taskLease.Names.All(x => tasks.Contains(x, StringComparer.OrdinalIgnoreCase)), "MANAGED_TASK_OUTSIDE_PRESERVED_SCOPE"); taskLease.Preflight();
            // Other declared tasks are read-only observations. In particular an
            // administrator-owned unrelated QA task is never disabled by this helper.
            if (admittedOperation == "fresh") {
                Check.That(!Directory.Exists(profileRoot) || FreshProfileOwned(), "FRESH_PROFILE_MUST_BE_ABSENT");
                admittedEffects = new OwnedFreshNsis(new FreshNsisSpec { State = state, ProgramRootOverride = installRoot, Installer = SafePath.Relative(package.Root, installer), InstallerSha256 = candidateHash, RetainedUninstaller = SafePath.Relative(package.Root, uninstaller), UninstallerSha256 = package.Files[uninstaller], RuntimeFiles = Check.Object(runtime, "files"), QualifiedRuntimeFileCount = Check.Object(runtime, "files").Count, PreservedRoots = PreservationScope(tasks, intent.Release).ProfileRoots, PreservedTasks = tasks, OriginalCachedInstallerSha256 = cached });
            } else {
                Check.That(Check.Text(recovery, "from_release") == intent.FromRelease && intent.FromRelease != intent.Release, "PAIRED_FROM_RELEASE_REQUIRED");
                string retained = Check.Text(recovery, "retained_installer"); package.VerifyAsset(retained); Check.That(Check.Text(recovery, "profile_preservation") == "RETAIN_ORIGINAL_NATIVE_PROFILE", "EXPLICIT_NATIVE_PROFILE_CHECKPOINT_REQUIRED"); profileCheckpoint = new ProfileCheckpoint(state, profileRoot, intent.Sid);
                string record = Path.Combine(profileCheckpoint.Exists ? profileCheckpoint.AuthorityRoot : profileRoot, ".deployment-installed.json");
                if (localAdmission != null && !intent.AdoptProfile && !File.Exists(Path.Combine(state, "paired-native-baseline.json"))) localAdmission.VerifyOriginalObservation(PreservationScope(tasks, intent.FromRelease));
                if (intent.AdoptProfile) {
                    Check.That(!recovery.ContainsKey("installed_record_sha256"), "AMBIGUOUS_ADOPTION_AND_INSTALLED_RECORD_PIN");
                    if (!File.Exists(Path.Combine(state, "profile-adoption-intent.json"))) OwnedPairedNsis.ValidateOrdinaryInstallation(installRoot, Check.Object(recovery, "runtime_files"), Check.Digest(Check.Text(recovery, "original_uninstaller_sha256")));
                    Check.That(localAdmission != null || recovery.ContainsKey("adoption_report"), "SIGNED_NATIVE_ADOPTION_REPORT_REQUIRED"); var report = localAdmission != null ? localAdmission.Report : Json.Read(package.Read(Check.Text(recovery, "adoption_report")));
                    record = localAdmission != null ? NativeProfileAdoption.AdoptLocal(state, PreservationScope(tasks, intent.FromRelease), report, package.Files[retained], profileCheckpoint.Exists ? profileCheckpoint.AuthorityRoot : null, intent.TransactionId, siteAsset, windowsAsset) : NativeProfileAdoption.Adopt(state, PreservationScope(tasks, intent.FromRelease), report, package.Files[retained], profileCheckpoint.Exists ? profileCheckpoint.AuthorityRoot : null, intent.TransactionId, siteAsset, windowsAsset);
                } else { Check.That(!recovery.ContainsKey("adoption_report"), "ADOPTION_REPORT_REQUIRES_EXPLICIT_ADOPT_PROFILE"); SafePath.FileRequired(record); Check.That(Check.HashFile(record) == Check.Digest(Check.Text(recovery, "installed_record_sha256")), "INDEPENDENT_INSTALLED_RECORD_PIN_MISMATCH"); }
                var owned = Json.Read(File.ReadAllBytes(record)); Check.That(Check.Text(owned, "site") == intent.Site && Check.Text(owned, "environment") == intent.Environment && Check.Text(owned, "schema") == Check.Text(profile, "schema"), "ADOPTED_INSTALLED_PROFILE_BINDING_MISMATCH");
                Check.That(cached != "ABSENT", "PAIRED_CACHED_INSTALLER_RECOVERY_REQUIRED");
                admittedEffects = new OwnedPairedNsis(new OwnedPairedNsisSpec { State = state, ProgramRoot = installRoot, FromRelease = intent.FromRelease, ToRelease = intent.Release, RetainedInstaller = SafePath.Relative(package.Root, retained), RetainedInstallerSha256 = package.Files[retained], CandidateInstaller = SafePath.Relative(package.Root, installer), CandidateInstallerSha256 = candidateHash, OriginalUninstallerSha256 = Check.Digest(Check.Text(recovery, "original_uninstaller_sha256")), CandidateUninstallerSha256 = package.Files[uninstaller], OriginalFiles = Check.Object(recovery, "runtime_files"), CandidateFiles = Check.Object(runtime, "files"), Preservation = PreservationScope(tasks, intent.FromRelease), ProtectedOwnedRecord = record, OwnedRecordScope = "SIGNED_ADOPTED_NSIS_PAIR", PreserveCachedInstaller = true, OriginalCachedInstallerSha256 = cached });
            }
            NativePreservation.RequireNoHardLinks(new[] { profileRoot });
            admittedEffects.Preflight(); admittedEffects.RequireQualifiedRecovery();
            if (intent.Operation == "recover" && profileCheckpoint != null && profileCheckpoint.Exists) profileCheckpoint.RequireRecoveryIdentity(LaterCopyJournalEvidence());
        }
        private void EnsureLocalProbeInputs() {
            if (!localMode) return; Check.That(localAdmission != null && profile.ContainsKey("transport_ca_asset"), "LOCAL_SIGNED_PROBE_INPUTS_REQUIRED"); RequirePrivateOwner(state, intent.Sid);
            foreach (var entry in new[] { new KeyValuePair<string, byte[]>(selectedConfig, Json.Bytes(config)), new KeyValuePair<string, byte[]>(environment["DARSHAN_TRANSPORT_TLS_CA_PATH"], package.Read(Check.Text(profile, "transport_ca_asset"))) }) { if (!File.Exists(entry.Key)) WriteNew(entry.Key, entry.Value); Check.That(Check.HashFile(entry.Key) == Check.Hash(entry.Value), "LOCAL_SIGNED_PROBE_INPUT_CHANGED"); }
            NativePreservation.RequireNoHardLinks(new[] { selectedConfig, environment["DARSHAN_TRANSPORT_TLS_CA_PATH"] });
        }
        public void PreserveBaseline() { Check.That(admittedEffects != null && taskLease != null, "NATIVE_EFFECT_PLAN_NOT_ADMITTED"); taskLease.Prepare(); taskLease.Suspend(); admittedEffects.PreserveBaseline(); if (profileCheckpoint != null) profileCheckpoint.Prepare(); }
        private void EnsureFreshProfile() {
            if (admittedOperation != "fresh") return;
            string creation = Path.Combine(state, "fresh-profile-create-intent.json");
            if (!File.Exists(creation)) { Check.That(!Directory.Exists(profileRoot), "FRESH_PROFILE_MUST_BE_ABSENT"); WriteNew(creation, Json.Bytes(new { sid = intent.Sid, site = intent.Site, environment = intent.Environment, release = intent.Release, transaction_id = intent.TransactionId, profile_root = profileRoot })); }
            string completed = Path.Combine(state, "fresh-profile-create-result.json");
            if (!File.Exists(completed)) { Check.That(!Directory.Exists(profileRoot), "FRESH_PROFILE_CREATION_START_GAP_PRESERVED"); var identity = NativePreservation.CreatePrivateDirectoryAtomically(profileRoot, intent.Sid); WriteNew(completed, Json.Bytes(new { intent_sha256 = Check.HashFile(creation), directory_identity_sha256 = CanonicalValue.Hash(identity) })); }
            Check.That(FreshProfileOwned(), "FRESH_PROFILE_CREATION_BINDING_MISMATCH"); RequirePrivateOwner(profileRoot, intent.Sid);
            if (!File.Exists(selectedConfig)) WriteNew(selectedConfig, Json.Bytes(config)); else Check.That(Check.HashFile(selectedConfig) == Check.Hash(Json.Bytes(config)), "FRESH_CONFIGURATION_CHANGED");
            // Native fresh provisioning supplies the minimal canonical runtime layer
            // before the first probe, so failed-probe retries never get an unsealed
            // configuration initialization exception. CONFIG2 remains signed authority.
            string runtimeConfig = environment["DARSHAN_CONFIG_PATH"]; if (!File.Exists(runtimeConfig)) { var player = Check.Object(config, "player"); var backend = Check.Object(player, "backend"); WriteNew(runtimeConfig, Json.Bytes(new { runtime = new { mode = intent.Environment == "qa" ? "qa" : "production" }, apiBase = Check.Text(backend, "baseUrl"), wsUrl = Check.Text(backend, "socketIoUrl"), transportTls = Check.Object(player, "transportTls"), mtls = new { enabled = true, certPath = environment["DARSHAN_MTLS_CERT_PATH"], keyPath = environment["DARSHAN_MTLS_KEY_PATH"], caPath = environment["DARSHAN_MTLS_CA_PATH"] } })); }

            string marker = Path.Combine(profileRoot, ".deployment-profile.json"); if (!File.Exists(marker)) WriteNew(marker, Json.Bytes(new { sid = intent.Sid, site = intent.Site, environment = intent.Environment, schema = Check.Text(profile, "schema"), release = intent.Release, transaction_id = intent.TransactionId }));
            if (intent.Environment == "qa") { string qaMarker = Path.Combine(profileRoot, ".darshan-normal-qa-test.json"); byte[] qaBytes = Json.Bytes(new { purpose = "normal-qa-integration", version = 1 }); if (!File.Exists(qaMarker)) WriteNew(qaMarker, qaBytes); else Check.That(Check.HashFile(qaMarker) == Check.Hash(qaBytes), "QA_PROFILE_MARKER_CHANGED"); }
            if (profile.ContainsKey("transport_ca_asset")) { string asset = Check.Text(profile, "transport_ca_asset"), path = Path.Combine(profileRoot, "transport-ca.crt"); package.VerifyAsset(asset); if (!File.Exists(path)) WriteNew(path, package.Read(asset)); Check.That(Check.HashFile(path) == package.Files[asset], "FRESH_TRANSPORT_CA_CHANGED"); }
        }
        public void InstallCandidate() { Check.That(admittedEffects != null, "NATIVE_EFFECT_PLAN_NOT_ADMITTED"); if (profileCheckpoint != null) profileCheckpoint.Begin(); admittedEffects.InstallCandidate(); EnsureFreshProfile(); }
        private void VerifyFiles(Dictionary<string, object> expected) {
            NativePreservation.RequireNoHardLinks(new[] { installRoot });
            Check.That(Directory.Exists(installRoot), "RUNTIME_MISSING");
            var actual = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string file in Directory.EnumerateFiles(installRoot, "*", SearchOption.AllDirectories)) {
                SafePath.Full(file); string relative = file.Substring(installRoot.Length + 1).Replace('\\', '/'); actual.Add(relative);
                object digest;
                if (relative.Equals("Uninstall DARSHAN-Player.exe", StringComparison.OrdinalIgnoreCase) && runtime.ContainsKey("uninstaller_sha256")) { Check.That(Check.HashFile(file) == Check.Text(runtime, "uninstaller_sha256"), "RUNTIME_UNINSTALLER_MISMATCH"); actual.Remove(relative); continue; }
                Check.That(expected.TryGetValue(relative, out digest) && digest is string && Check.HashFile(file) == (string)digest, "RUNTIME_FILE_MISMATCH");
            }
            Check.That(actual.SetEquals(expected.Keys), "RUNTIME_FILE_SET_MISMATCH");
        }
        public RuntimeObservation Observe() { Check.That(admittedEffects != null, "NATIVE_EFFECT_PLAN_NOT_ADMITTED"); return admittedEffects.Observe(); }
        public void VerifyCandidateWithoutElectron() { if (admittedEffects != null) admittedEffects.VerifyCandidateWithoutElectron(); else VerifyFiles(Check.Object(runtime, "files")); }
        public void Doctor() {
            EnsureLocalProbeInputs(); EnsureFreshProfile(); if (profileCheckpoint != null) { profileCheckpoint.VerifyRetainedOriginal(); if (DoctorAttempts.Declared(state).Length == 0) profileCheckpoint.VerifyBeforeDoctor(); } Preflight(); VerifyCandidateWithoutElectron(); Check.That(File.Exists(selectedConfig), "SELECTED_PROFILE_CONFIGURATION_MISSING");
            string securityBefore = DoctorSecurityClosure(), attempt = DoctorAttempts.Reserve(state, securityBefore);
            var start = PlayerStartInfo("--doctor"); string challenge = HoldDoctorChallenge(attempt); start.EnvironmentVariables["DARSHAN_DOCTOR_TRANSPORT_CHALLENGE"] = challenge;
            NativePreservation.RequireNoHardLinks(new[] { profileRoot }); string closure = DoctorInputClosure(), startFile = Path.Combine(attempt, "doctor-process-start-intent.json"), terminalFile = Path.Combine(attempt, "doctor-process-result.json");
            string output = DurableNativeEffect.Capture(attempt, "doctor", start, 60000, Check.HashFile(Path.Combine(installRoot, "DARSHAN-Player.exe")), closure);
            DoctorReadiness = AcceptDoctorReportAfterReadback(output, DoctorBinding(attempt, challenge, startFile, terminalFile));
            string securityAfter = DoctorSecurityClosure(); if (admittedOperation == "update") Check.That(securityBefore == securityAfter, "DOCTOR_SECURITY_INPUTS_CHANGED_DURING_PROBE");
            DoctorAttempts.Accept(state, attempt, securityAfter, DoctorReadiness); PublishInstalledObservation(terminalFile); if (taskLease != null) taskLease.Restore();
        }
        internal string AcceptDoctorReportAfterReadback(string output, DoctorTransportBinding binding) {
            VerifyCandidateWithoutElectron(); if (profileCheckpoint != null) profileCheckpoint.VerifyRetainedOriginal();
            return NativeDoctorAcceptance.Validate(output, installRoot, profileRoot, selectedConfig, environment, Check.Object(site, "endpoints"), intent.Environment, Check.Text(Check.Object(Check.Object(config, "player"), "backend"), "socketIoUrl"), admittedOperation == "fresh", binding);
        }
        internal ProcessStartInfo PlayerStartInfo(string arguments) {
            var start = new ProcessStartInfo(Path.Combine(installRoot, "DARSHAN-Player.exe"), arguments + " --user-data-dir=\"" + Path.Combine(profileRoot, "chromium-session") + "\"") { UseShellExecute = false, WorkingDirectory = installRoot, CreateNoWindow = arguments == "--doctor" };
            foreach (string name in start.EnvironmentVariables.Keys.Cast<string>().Where(x => new[] { "DARSHAN_", "HEXMON_", "SIGNHEX_", "SIGNAGE_" }.Any(prefix => x.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))).ToArray()) start.EnvironmentVariables.Remove(name);
            foreach (string name in new[] { "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR" }) start.EnvironmentVariables.Remove(name); start.EnvironmentVariables["NODE_TLS_REJECT_UNAUTHORIZED"] = "1";
            foreach (var entry in environment) start.EnvironmentVariables[entry.Key] = entry.Value; return start;
        }
        private string HoldDoctorChallenge(string attempt) {
            string path = Path.Combine(attempt, "doctor-transport-challenge.json"); Check.That(!File.Exists(path), "FRESH_DOCTOR_ATTEMPT_REQUIRED"); byte[] bytes = new byte[32]; using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes); string challenge = BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant(); var identity = new Dictionary<string, object>(); if (File.Exists(Path.Combine(profileRoot, @"certs\client.crt")) && File.Exists(Path.Combine(profileRoot, "device-state.json"))) identity = PairedProfileIdentity.Read(profileRoot);
            WriteNew(path, Json.Bytes(new { schema_version = 1, state_root = state, attempt_root = attempt, sid = intent.Sid, site = intent.Site, environment = intent.Environment, release = intent.Release, manifest_sha256 = intent.ManifestHash, profile_root = profileRoot, challenge = challenge, identity = identity })); return challenge;
        }
        private DoctorTransportBinding DoctorBinding(string attempt, string challenge, string startPath, string terminalPath) {
            var held = Json.Read(File.ReadAllBytes(Path.Combine(attempt, "doctor-transport-challenge.json"))); Check.That(Check.Text(held, "state_root") == state && Check.Text(held, "attempt_root") == attempt && Check.Text(held, "sid") == intent.Sid && Check.Text(held, "manifest_sha256") == intent.ManifestHash && Check.Text(held, "profile_root") == profileRoot && Check.Text(held, "challenge") == challenge, "DOCTOR_CHALLENGE_BINDING_CHANGED"); var identity = Check.Object(held, "identity"); string ws = Check.Text(Check.Object(Check.Object(config, "player"), "backend"), "socketIoUrl");
            var binding = new DoctorTransportBinding { Challenge = challenge, Endpoint = new UriBuilder(new Uri(ws)) { Path = "/socket.io/", Query = "EIO=4&transport=websocket", Fragment = "" }.Uri.AbsoluteUri, StartedUtc = DateTimeOffset.Parse(Check.Text(Json.Read(File.ReadAllBytes(startPath)), "utc"), CultureInfo.InvariantCulture), CompletedUtc = DateTimeOffset.Parse(Check.Text(Json.Read(File.ReadAllBytes(terminalPath)), "utc"), CultureInfo.InvariantCulture), MaximumAgeSeconds = 120 };
            if (identity.Count > 0) { var observed = PairedProfileIdentity.Read(profileRoot); foreach (string field in new[] { "device_id_sha256", "certificate_der_sha256", "private_key_sha256", "identity_ca_sha256", "credential_sha256", "auth_serial_sha256" }) Check.That(Check.Text(identity, field) == Check.Text(observed, field), "DOCTOR_PAIRED_IDENTITY_CHANGED_DURING_PROBE"); binding.DeviceIdSha256 = Check.Text(identity, "device_id_sha256"); binding.CertificateDerSha256 = Check.Text(identity, "certificate_der_sha256"); }
            if (recovery.ContainsKey("transport_expectations")) { var expectation = Check.Object(recovery, "transport_expectations"); if (expectation.ContainsKey("server_release_id")) binding.ServerReleaseId = Check.Text(expectation, "server_release_id"); binding.CompatibilityGeneration = (int)expectation["compatibility_generation"]; binding.MaximumAgeSeconds = (int)expectation["maximum_age_seconds"]; } return binding;
        }
        internal void RequireLaunchSecurity(string acceptedSecurityClosure, string originalSecurityProjection) {
            Check.That((acceptedSecurityClosure != null) != (originalSecurityProjection != null), "MANAGED_LAUNCH_UNIQUE_SECURITY_AUTHORITY_REQUIRED");
            if (acceptedSecurityClosure != null) Check.That(DoctorSecurityClosure() == Check.Digest(acceptedSecurityClosure), "MANAGED_LAUNCH_ACCEPTED_SECURITY_INPUTS_CHANGED");
            else Check.That(NativeLaunchSecurity.Projection(profileRoot) == Check.Digest(originalSecurityProjection), "MANAGED_LAUNCH_ORIGINAL_SECURITY_INPUTS_CHANGED");
        }
        private string DoctorSecurityClosure() {
            var data = new Dictionary<string, object>(); var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { selectedConfig, environment["DARSHAN_MTLS_CERT_PATH"], environment["DARSHAN_MTLS_KEY_PATH"], environment["DARSHAN_MTLS_CA_PATH"], environment["DARSHAN_TRANSPORT_TLS_CA_PATH"], Path.Combine(profileRoot, @"certs\cert-meta.json"), Path.Combine(profileRoot, "pairing-credential") };
            if (localMode) paths.Add(Path.Combine(profileRoot, "site-config.json"));
            if (File.Exists(selectedConfig)) DoctorConfigPaths(Json.Read(File.ReadAllBytes(selectedConfig)), paths);
            if (File.Exists(environment["DARSHAN_CONFIG_PATH"])) { var runtimeConfig = Json.Read(File.ReadAllBytes(environment["DARSHAN_CONFIG_PATH"])); var selected = new Dictionary<string, object>(); foreach (string key in new[] { "runtime", "runtimeMode", "environment", "apiBase", "wsUrl", "deviceId", "realtime", "mtls", "transportTls", "security", "observability" }) if (runtimeConfig.ContainsKey(key)) selected.Add(key, runtimeConfig[key]); data.Add("runtime_security", selected); DoctorConfigPaths(selected, paths); }
            paths.Remove(environment["DARSHAN_CONFIG_PATH"]); foreach (string path in paths) { ValidateOwnedPath(path); data.Add(path, Directory.Exists(path) ? NativePreservation.DirectoryIdentity(path) : NativePreservation.FileTree(path)); }
            if (File.Exists(Path.Combine(profileRoot, "device-state.json")) && File.Exists(environment["DARSHAN_MTLS_CERT_PATH"])) { var identity = PairedProfileIdentity.Read(profileRoot); data.Add("paired_identity", identity.Where(x => x.Key != "device_state_sha256").ToDictionary(x => x.Key, x => x.Value)); } return CanonicalValue.Hash(data);
        }
        private void PublishInstalledObservation(string doctorTerminal) {
            // This inventories verified installed bytes/readiness, not playback or
            // release qualification. The retained original profile includes old records.
            if (admittedOperation != "update" || DoctorReadiness != "EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED") return;
            var identity = PairedProfileIdentity.Read(profileRoot); string record = Path.Combine(profileRoot, ".deployment-installed.json"), marker = Path.Combine(profileRoot, ".deployment-profile.json");
            byte[] installed = Json.Bytes(new { schema_version = 1, scope = "SIGNED_ADOPTED_NSIS_PAIR", sid = intent.Sid, site = intent.Site, environment = intent.Environment, schema = Check.Text(profile, "schema"), program_root = installRoot, profile_root = profileRoot, release = intent.Release, full_installer_sha256 = package.Files[Check.Text(runtime, "installer")], device_id_sha256 = Check.Text(identity, "device_id_sha256"), certificate_der_sha256 = Check.Text(identity, "certificate_der_sha256"), readiness = DoctorReadiness, playback = "NOT_RUN", manifest_sha256 = intent.ManifestHash, launch_transaction_id = intent.TransactionId, launch_site_descriptor = siteAsset, launch_windows_descriptor = windowsAsset });
            byte[] marked = Json.Bytes(new { sid = intent.Sid, site = intent.Site, environment = intent.Environment, schema = Check.Text(profile, "schema"), release = intent.Release });
            string publication = Path.Combine(state, "installed-observation-intent.json"), result = Path.Combine(state, "installed-observation-result.json");
            if (File.Exists(publication)) { var held = Json.Read(File.ReadAllBytes(publication)); Check.That(Check.Text(held, "state_root") == state && Check.Text(held, "record_sha256") == Check.Hash(installed) && Check.Text(held, "marker_sha256") == Check.Hash(marked), "INSTALLED_OBSERVATION_CONTEXT_CHANGED"); Check.Digest(Check.Text(held, "doctor_terminal_sha256")); }
            else WriteNew(publication, Json.Bytes(new { record_sha256 = Check.Hash(installed), marker_sha256 = Check.Hash(marked), doctor_terminal_sha256 = Check.HashFile(doctorTerminal), state_root = state }));
            if (File.Exists(result)) { var completed = Json.Read(File.ReadAllBytes(result)); Check.That(Check.Text(completed, "intent_sha256") == Check.HashFile(publication) && Check.Text(completed, "record_sha256") == Check.HashFile(record) && Check.Text(completed, "marker_sha256") == Check.HashFile(marker) && Check.HashFile(record) == Check.Hash(installed) && Check.HashFile(marker) == Check.Hash(marked), "INSTALLED_OBSERVATION_TERMINAL_CHANGED"); return; }
            foreach (var item in new[] { new KeyValuePair<string, byte[]>(record, installed), new KeyValuePair<string, byte[]>(marker, marked) }) { string staged = item.Key + ".new-" + intent.TransactionId; if (!File.Exists(staged)) WriteNew(staged, item.Value); Check.That(Check.HashFile(staged) == Check.Hash(item.Value), "INSTALLED_OBSERVATION_STAGED_BYTES_CHANGED"); if (File.Exists(item.Key) && Check.HashFile(item.Key) == Check.Hash(item.Value)) { File.Delete(staged); continue; } Check.That(profileCheckpoint != null && profileCheckpoint.Exists, "INSTALLED_OBSERVATION_ORIGINAL_PROFILE_REQUIRED"); string previous = item.Key + ".pre-observation-" + intent.TransactionId; Check.That(!File.Exists(previous) && File.Exists(item.Key) && Check.HashFile(item.Key) == Check.HashFile(Path.Combine(profileCheckpoint.AuthorityRoot, Path.GetFileName(item.Key))), "INSTALLED_OBSERVATION_PUBLICATION_GAP_REQUIRES_RECOVER"); File.Move(item.Key, previous); File.Move(staged, item.Key); }
            if (!File.Exists(result)) WriteNew(result, Json.Bytes(new { intent_sha256 = Check.HashFile(publication), record_sha256 = Check.HashFile(record), marker_sha256 = Check.HashFile(marker), playback = "NOT_RUN" }));
        }
        private string DoctorInputClosure() {
            var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { selectedConfig, environment["DARSHAN_CONFIG_PATH"], environment["DARSHAN_MTLS_CERT_PATH"], environment["DARSHAN_MTLS_KEY_PATH"], environment["DARSHAN_MTLS_CA_PATH"], environment["DARSHAN_TRANSPORT_TLS_CA_PATH"], Path.Combine(profileRoot, "device-state.json"), Path.Combine(profileRoot, @"certs\cert-meta.json"), Path.Combine(profileRoot, "pairing-credential") };
            if (localMode) paths.Add(Path.Combine(profileRoot, "site-config.json"));
            DoctorConfigPaths(config, paths); if (File.Exists(selectedConfig)) DoctorConfigPaths(Json.Read(File.ReadAllBytes(selectedConfig)), paths); if (File.Exists(environment["DARSHAN_CONFIG_PATH"])) DoctorConfigPaths(Json.Read(File.ReadAllBytes(environment["DARSHAN_CONFIG_PATH"])), paths);
            var files = new Dictionary<string, object>(); foreach (string path in paths) { ValidateOwnedPath(path); files.Add(path, NativePreservation.FileTree(path)); } return CanonicalValue.Hash(files);
        }
        private void DoctorConfigPaths(Dictionary<string, object> value, HashSet<string> paths) {
            foreach (var pair in value) { var child = pair.Value as Dictionary<string, object>; if (child != null) { DoctorConfigPaths(child, paths); continue; } var array = pair.Value as object[]; if (array != null) foreach (object item in array) { var nested = item as Dictionary<string, object>; if (nested != null) DoctorConfigPaths(nested, paths); }
                string name = pair.Key.ToLowerInvariant(), path = pair.Value as string; if (!String.IsNullOrEmpty(path) && (name == "path" || name.EndsWith("path", StringComparison.Ordinal) || name.EndsWith("dir", StringComparison.Ordinal) || name.EndsWith("file", StringComparison.Ordinal))) paths.Add(path);
            }
        }
        public void RecoverOriginal() {
            Check.That(admittedEffects != null, "NATIVE_EFFECT_PLAN_NOT_ADMITTED"); ReconcileFreshRetention(); if (taskLease != null) taskLease.Suspend();
            string backendBaseline = Path.Combine(state, admittedOperation == "fresh" ? "native-baseline.json" : "paired-native-baseline.json");
            if (!File.Exists(backendBaseline)) { Check.That(admittedEffects.Observe() == RuntimeObservation.Original && !File.Exists(Path.Combine(state, "install-process-start-intent.json")), "BASELINE_START_GAP_REQUIRES_REVIEW"); string noBaseline = Path.Combine(state, "native-baseline-not-started.json"); if (!File.Exists(noBaseline)) WriteNew(noBaseline, Json.Bytes(new { state_root = state, sid = intent.Sid, operation = admittedOperation, no_install_intent = true })); RequireBaselineNeverStarted(); if (taskLease != null) taskLease.Restore(); return; }
            if (profileCheckpoint != null && profileCheckpoint.Exists) profileCheckpoint.RequireRecoveryIdentity(LaterCopyJournalEvidence()); admittedEffects.RecoverOriginal(); if (profileCheckpoint != null && profileCheckpoint.Exists) { profileCheckpoint.RequireRecoveryIdentity(LaterCopyJournalEvidence()); profileCheckpoint.Recover(); }
            if (admittedOperation == "fresh" && Directory.Exists(profileRoot)) {
                Check.That(FreshProfileOwned(), "NEW_PROFILE_RECOVERY_OWNERSHIP_UNCERTAIN_PRESERVED"); RequirePrivateOwner(profileRoot, intent.Sid); string retained = Path.Combine(state, "retained-new-profile"); Check.That(!Directory.Exists(retained), "NEW_PROFILE_RETENTION_DESTINATION_EXISTS");
                byte[] canonical = Encoding.UTF8.GetBytes(CanonicalValue.Text(NativePreservation.NormalizedTree(profileRoot))); WriteNew(Path.Combine(state, "retained-new-profile-before.canonical"), canonical);
                WriteNew(Path.Combine(state, "fresh-profile-retain-intent.json"), Json.Bytes(new { original = profileRoot, retained = retained, directory_identity_sha256 = CanonicalValue.Hash(NativePreservation.DirectoryIdentity(profileRoot)), native_tree_sha256 = Check.Hash(canonical) }));
                Check.That(Path.GetPathRoot(profileRoot).Equals(Path.GetPathRoot(retained), StringComparison.OrdinalIgnoreCase), "NEW_PROFILE_RETENTION_SAME_VOLUME_REQUIRED"); Directory.Move(profileRoot, retained);
                ReconcileFreshRetention();
            }
        }
        private void ReconcileFreshRetention() {
            string file = Path.Combine(state, "fresh-profile-retain-intent.json"); if (!File.Exists(file)) return;
            var retained = Json.Read(File.ReadAllBytes(file)); string destination = Path.Combine(state, "retained-new-profile");
            Check.That(Check.Text(retained, "original") == profileRoot && Check.Text(retained, "retained") == destination, "RETAINED_PROFILE_CONTEXT_MISMATCH");
            if (Directory.Exists(profileRoot)) { Check.That(!Directory.Exists(destination), "BOTH_PROFILE_RETENTION_PATHS_PRESENT"); return; }
            Check.That(Directory.Exists(destination) && Check.Text(retained, "directory_identity_sha256") == CanonicalValue.Hash(NativePreservation.DirectoryIdentity(destination)) && Check.Text(retained, "native_tree_sha256") == CanonicalValue.Hash(NativePreservation.NormalizedTree(destination)), "RETAINED_PROFILE_IDENTITY_OR_CONTENT_UNPROVEN");
            string result = Path.Combine(state, "fresh-profile-retain-result.json"); if (!File.Exists(result)) WriteNew(result, Json.Bytes(new { retain_intent_sha256 = Check.HashFile(file), retained_native_tree_sha256 = CanonicalValue.Hash(NativePreservation.NormalizedTree(destination)), contents_deleted = false }));
            var terminal = Json.Read(File.ReadAllBytes(result)); Check.That(Check.Text(terminal, "retain_intent_sha256") == Check.HashFile(file) && Check.Text(terminal, "retained_native_tree_sha256") == Check.Text(retained, "native_tree_sha256"), "RETAINED_PROFILE_TERMINAL_RECEIPT_CHANGED");
        }
        private bool RequireBaselineNeverStarted() {
            string file = Path.Combine(state, "native-baseline-not-started.json"); if (!File.Exists(file)) return false; var value = Json.Read(File.ReadAllBytes(file));
            Check.That(Check.Text(value, "state_root") == state && Check.Text(value, "sid") == intent.Sid && Check.Text(value, "operation") == admittedOperation && Object.Equals(value["no_install_intent"], true) && !File.Exists(Path.Combine(state, "install-process-start-intent.json")) && !File.Exists(Path.Combine(state, admittedOperation == "fresh" ? "native-baseline.json" : "paired-native-baseline.json")), "BASELINE_NOT_STARTED_RECEIPT_CHANGED"); Check.That(admittedEffects.Observe() == RuntimeObservation.Original, "ORIGINAL_RUNTIME_CHANGED_AFTER_BASELINE_GAP"); return true;
        }
        public void VerifyOriginalAndRegistration() { Check.That(admittedEffects != null, "NATIVE_EFFECT_PLAN_NOT_ADMITTED"); ReconcileFreshRetention(); if (!RequireBaselineNeverStarted()) { if (taskLease != null) taskLease.Suspend(); if (profileCheckpoint != null && profileCheckpoint.Exists) { var paired = admittedEffects as OwnedPairedNsis; Check.That(paired != null, "VERIFIED_PAIRED_CHECKPOINT_REQUIRED"); paired.RebindRestoredOwnedRecord(profileCheckpoint); } admittedEffects.VerifyOriginalAndRegistration(); } else Check.That(admittedEffects.Observe() == RuntimeObservation.Original, "ORIGINAL_RUNTIME_CHANGED_AFTER_BASELINE_GAP"); if (taskLease != null) taskLease.Restore(); }
        internal static void RequirePrivateOwner(string path, string sid) {
            var security = Directory.GetAccessControl(path); Check.That(security.GetOwner(typeof(SecurityIdentifier)).Value == sid, "DIRECTORY_SID_OWNER_MISMATCH");
            foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier))) {
                string owner = rule.IdentityReference.Value;
                bool writer = (rule.FileSystemRights & (FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership)) != 0;
                Check.That(!writer || rule.AccessControlType != AccessControlType.Allow || owner == sid || owner == "S-1-5-18", "PROFILE_WRITABLE_BY_OTHER_PRINCIPAL");
            }
        }
        internal static void PrivateDirectory(string path, string sid) {
            SafePath.Full(path);
            if (Directory.Exists(path)) { RequirePrivateOwner(path, sid); return; }
            var security = new DirectorySecurity(); var user = new SecurityIdentifier(sid); security.SetOwner(user); security.SetAccessRuleProtection(true, false);
            foreach (string owner in new[] { sid, "S-1-5-18" }) security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(owner), FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            Directory.CreateDirectory(path, security); RequirePrivateOwner(path, sid);
        }
        internal static void WriteNew(string path, byte[] bytes) {
            SafePath.Full(path); using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough)) { stream.Write(bytes, 0, bytes.Length); stream.Flush(true); }
        }
    }

    internal static class DeployPlayer {
        internal static int ResultExitCode(string result, string readiness) { return result == "RECOVERED_VERIFIED" || (result == "CANDIDATE_READY_ACCEPTANCE_PENDING" && readiness == "EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED") ? 0 : result == "CANDIDATE_READY_ACCEPTANCE_PENDING" && readiness == "INSTALLED_AWAITING_PAIRING" ? 10 : 20; }
        internal static string ResultStatus(string result, string readiness) { int exit = ResultExitCode(result, readiness); return exit == 0 ? "PASS" : exit == 10 ? "AWAITING_PAIRING" : "BLOCKED"; }
        internal static int ExecuteVerified(SignedPackage package, Intent intent, string siteFile, string windowsFile, string state, bool execute, NativeLocalAdmission localAdmission = null) {
            var actions = new NativeWindowsActions(package, intent, siteFile, windowsFile, state, null, false, localAdmission);
            actions.Preflight(); // Read-only rejection before staging creates anything.
            if (intent.Operation == "verify") {
                actions.VerifyCandidateWithoutElectron();
                Console.WriteLine(Json.String(new { schema_version = 1, status = "PASS", scope = "VERIFIED_BYTES_ONLY", operation = "verify", desktop_playback = "NOT_RUN", live = "NOT_RUN", login = "NOT_RUN", reboot = "NOT_RUN", native_autostart = "NOT_RUN" }));
                return 0;
            }
            if (intent.Operation == "resume" || intent.Operation == "recover") SafePath.FileRequired(Path.Combine(state, "journal.jsonl"));
            NativeWindowsActions.PrivateDirectory(state, intent.Sid);
            using (var journal = new Journal(Path.Combine(state, "journal.jsonl"), intent.Binding())) {
                if (localAdmission != null) localAdmission.Persist(state, journal);
                string staged = Path.Combine(state, "package");
                if (!Directory.Exists(staged)) { package.Stage(staged); journal.Append("staged", new { manifest_sha256 = intent.ManifestHash }); }
                // Reverify the retained staged copy, including independent manifest and fixed key pin.
                using (var stagedPackage = new SignedPackage(staged, intent.ManifestHash)) {
                    var stagedActions = new NativeWindowsActions(stagedPackage, intent, siteFile, windowsFile, state, journal, false, localAdmission);
                    string result = new Lifecycle(journal, stagedActions).Run(intent.Operation, execute);
                    int exit = ResultExitCode(result, stagedActions.DoctorReadiness);
                    Console.WriteLine(Json.String(new { schema_version = 1, status = ResultStatus(result, stagedActions.DoctorReadiness), scope = result == "CANDIDATE_READY_ACCEPTANCE_PENDING" && exit != 20 ? stagedActions.DoctorReadiness : result, operation = intent.Operation, transaction_id = intent.TransactionId, state_directory = state, desktop_playback = "NOT_RUN", live = "NOT_RUN", login = "NOT_RUN", reboot = "NOT_RUN", native_autostart = "NOT_RUN" }));
                    return exit;
                }
            }
        }
        public static int Main(string[] args) {
            AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false); AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
            Console.OutputEncoding = new UTF8Encoding(false);
            try {
                if (args.Length > 0 && args[0] == "--inspect-profile") return NativeProfileInspection.Run(args.Skip(1).ToArray());
                if (args.Length > 0 && args[0] == "--managed-launch") return ManagedProfileLaunch.Run(args.Skip(1).ToArray());
                if (args.Length > 0 && args[0] == "--inspect-local") return NativeLocalRelease.Run(args.Skip(1).ToArray(), true);
                if (args.Length > 0 && args[0] == "--apply-release") return NativeLocalRelease.Run(args.Skip(1).ToArray(), false);
                var options = new Dictionary<string, string>(StringComparer.Ordinal); bool execute = false, adopt = false;
                for (int i = 0; i < args.Length; i++) {
                    if (args[i] == "--execute") { Check.That(!execute, "DUPLICATE_OPTION"); execute = true; continue; }
                    if (args[i] == "--adopt-profile") { Check.That(!adopt, "DUPLICATE_OPTION"); adopt = true; continue; }
                    Check.That(new[] { "--operation", "--package", "--manifest-sha256", "--site-descriptor", "--windows-descriptor", "--transaction-id", "--authorization-ref", "--from-release" }.Contains(args[i]) && i + 1 < args.Length && !options.ContainsKey(args[i]), "INVALID_OR_DUPLICATE_OPTION"); options.Add(args[i], args[++i]);
                }
                foreach (string name in new[] { "--operation", "--package", "--manifest-sha256", "--site-descriptor", "--windows-descriptor", "--transaction-id" }) Check.That(options.ContainsKey(name), "REQUIRED_OPTION_" + name);
                Intent.OperationRequired(options["--operation"]);
                string sid = WindowsIdentity.GetCurrent().User.Value;
                var intent = new Intent { Operation = options["--operation"], TransactionId = options["--transaction-id"], Sid = sid, ManifestHash = options["--manifest-sha256"], AdoptProfile = adopt };
                Check.That(!adopt || new[] { "update", "resume", "recover" }.Contains(intent.Operation), "ADOPTION_REQUIRES_PAIRED_OPERATION");
                if (options.ContainsKey("--authorization-ref")) intent.AuthorizationRef = options["--authorization-ref"];
                if (options.ContainsKey("--from-release")) intent.FromRelease = options["--from-release"];
                using (var coordinator = new UserCoordinator(sid))
                using (var package = new SignedPackage(options["--package"], intent.ManifestHash)) {
                    // Parse signed identity before deriving any state path; path names never select an operation.
                    var descriptor = Json.Read(package.Read(options["--site-descriptor"]));
                    intent.Site = Check.Text(descriptor, "site"); intent.Environment = Check.Text(descriptor, "environment"); intent.Release = Check.Text(descriptor, "release"); intent.Validate();
                    string state = SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\Deployment", intent.Site, intent.Environment, intent.TransactionId));
                    return ExecuteVerified(package, intent, options["--site-descriptor"], options["--windows-descriptor"], state, execute);
                }
            } catch (Exception error) {
                Console.WriteLine(Json.String(new { schema_version = 1, status = "BLOCKED", reason = error is Blocked ? error.Message : "NATIVE_HELPER_ERROR", desktop_playback = "NOT_RUN", live = "NOT_RUN", login = "NOT_RUN", reboot = "NOT_RUN", native_autostart = "NOT_RUN" })); return 20;
            }
        }
    }
}
