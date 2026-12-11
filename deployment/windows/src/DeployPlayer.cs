using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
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
    // NSIS remains the installer. This adapter never runs a PowerShell script.
    internal sealed class NativeWindowsActions : IWindowsActions {
        private readonly SignedPackage package;
        private readonly Intent intent;
        private readonly Dictionary<string, object> site, windows, profile, runtime;
        private readonly string state, profileRoot, installRoot, selectedConfig;
        internal string ProgramRoot { get { return installRoot; } }
        internal string ProfileRoot { get { return profileRoot; } }
        private readonly Dictionary<string, string> environment = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, object> config;
        private Dictionary<string, object> recovery;
        private IWindowsActions admittedEffects; private string admittedOperation;
        internal string DoctorReadiness { get; private set; }
        private readonly string[] selectorNames = {
            "DARSHAN_PLAYER_CONFIG_FILE", "SIGNHEX_PLAYER_CONFIG_FILE", "DARSHAN_RUNTIME_ROOT", "HEXMON_RUNTIME_ROOT", "DARSHAN_CONFIG_PATH", "SIGNAGE_CONFIG_PATH", "HEXMON_CONFIG_PATH",
            "DARSHAN_CACHE_PATH", "HEXMON_CACHE_PATH", "DARSHAN_MTLS_CERT_DIR", "HEXMON_MTLS_CERT_DIR", "DARSHAN_MTLS_CERT_PATH", "HEXMON_MTLS_CERT_PATH",
            "DARSHAN_MTLS_KEY_PATH", "HEXMON_MTLS_KEY_PATH", "DARSHAN_MTLS_CA_PATH", "HEXMON_MTLS_CA_PATH", "DARSHAN_TRANSPORT_TLS_CA_PATH",
            "DARSHAN_OBSERVABILITY_TLS_CERT_PATH", "DARSHAN_OBSERVABILITY_TLS_KEY_PATH", "DARSHAN_OBSERVABILITY_TLS_CA_PATH"
        };
        public NativeWindowsActions(SignedPackage package, Intent intent, string siteFile, string windowsFile, string state) {
            this.package = package; this.intent = intent; this.state = state;
            site = Json.Read(package.Read(siteFile)); windows = Json.Read(package.Read(windowsFile));
            Check.Fields(windows, "schema_version site_descriptor site environment release profile runtime", "recovery_report qa_instance", "WINDOWS_SCHEMA_FIELDS_UNSUPPORTED");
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
            installRoot = SafePath.Full(intent.Environment == "qa" ? Path.Combine(qaRoot, "program") : Path.Combine(local, @"Programs\darshan-player"));
            profileRoot = SafePath.Full(intent.Environment == "qa" ? Path.Combine(qaRoot, "profile") : Path.Combine(local, @"DARSHAN\Sites", intent.Site));
            selectedConfig = Path.Combine(profileRoot, "site-config.json");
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
        private void BuildEnvironment() {
            environment["DARSHAN_RUNTIME_ROOT"] = profileRoot;
            environment["HEXMON_RUNTIME_ROOT"] = profileRoot;
            environment["DARSHAN_PLAYER_CONFIG_FILE"] = selectedConfig; environment["SIGNHEX_PLAYER_CONFIG_FILE"] = selectedConfig;
            environment["DARSHAN_CONFIG_PATH"] = Path.Combine(profileRoot, "config.json");
            environment["DARSHAN_CACHE_PATH"] = Path.Combine(profileRoot, "cache"); environment["DARSHAN_MTLS_CERT_DIR"] = Path.Combine(profileRoot, "certs");
            environment["DARSHAN_MTLS_CERT_PATH"] = Path.Combine(profileRoot, @"certs\client.crt"); environment["DARSHAN_MTLS_KEY_PATH"] = Path.Combine(profileRoot, @"certs\client.key"); environment["DARSHAN_MTLS_CA_PATH"] = Path.Combine(profileRoot, @"certs\ca.crt");
            environment["DARSHAN_TRANSPORT_TLS_CA_PATH"] = Path.Combine(profileRoot, "transport-ca.crt");
            environment["DARSHAN_TRANSPORT_TLS_ENABLED"] = "true"; environment["DARSHAN_TRANSPORT_TLS_STRICT_CERTIFICATE_VALIDATION"] = "true";
            foreach (var alias in new[] { new[] { "SIGNAGE_CONFIG_PATH", "DARSHAN_CONFIG_PATH" }, new[] { "HEXMON_CONFIG_PATH", "DARSHAN_CONFIG_PATH" }, new[] { "HEXMON_CACHE_PATH", "DARSHAN_CACHE_PATH" }, new[] { "HEXMON_MTLS_CERT_DIR", "DARSHAN_MTLS_CERT_DIR" }, new[] { "HEXMON_MTLS_CERT_PATH", "DARSHAN_MTLS_CERT_PATH" }, new[] { "HEXMON_MTLS_KEY_PATH", "DARSHAN_MTLS_KEY_PATH" }, new[] { "HEXMON_MTLS_CA_PATH", "DARSHAN_MTLS_CA_PATH" } }) environment[alias[0]] = environment[alias[1]];
            environment["DARSHAN_RUNTIME_MODE"] = intent.Environment == "qa" ? "qa" : "production";
            environment["DARSHAN_ENVIRONMENT_NAME"] = intent.Environment; environment["DARSHAN_RELEASE_ID"] = intent.Release;
            // Prevent a doctor/QA process from touching the ordinary login entry.
            environment["DARSHAN_AUTOSTART_MANAGED_EXTERNALLY"] = "true";
            if (intent.Environment == "qa") environment["DARSHAN_QA_PROFILE_ISOLATION"] = "1";
        }
        public void Preflight() {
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
            ValidateConfiguration(config);
            // Every existing configuration layer is inspected before Electron/doctor is allowed.
            foreach (string path in new[] { selectedConfig, environment["DARSHAN_CONFIG_PATH"] }) {
                if (File.Exists(path)) { SafePath.FileRequired(path); ValidateConfiguration(Json.Read(File.ReadAllBytes(path))); }
            }
            foreach (string path in environment.Where(x => selectorNames.Contains(x.Key) && x.Key != "DARSHAN_RUNTIME_ROOT" && x.Key != "HEXMON_RUNTIME_ROOT").Select(x => x.Value)) ValidateOwnedPath(path);
            foreach (string name in new[] { "device-state.json", "pairing-credential", "pairing-completion.json", "certs", "cache" }) ValidateOwnedPath(Path.Combine(profileRoot, name));
            SafePath.Full(Path.Combine(profileRoot, "chromium-session"));
            if (Directory.Exists(profileRoot) && Directory.EnumerateFileSystemEntries(profileRoot).Any()) {
                RequirePrivateOwner(profileRoot, intent.Sid);
                string record = Path.Combine(profileRoot, ".deployment-profile.json");
                if (FreshProfileOwned() && !File.Exists(record)) return;
                SafePath.FileRequired(record);
                var installed = Json.Read(File.ReadAllBytes(record));
                Check.That(Check.Text(installed, "sid") == intent.Sid && Check.Text(installed, "site") == intent.Site && Check.Text(installed, "environment") == intent.Environment, "EXISTING_PROFILE_BINDING_UNKNOWN");
                if (intent.Operation == "update") Check.That(Check.Text(installed, "release") == intent.FromRelease, "INSTALLED_FROM_RELEASE_MISMATCH");
                string schema = Check.Text(installed, "schema");
                if (FreshProfileOwned()) Check.That(Check.Text(installed, "release") == intent.Release && Check.Text(installed, "transaction_id") == intent.TransactionId, "FRESH_PROVISIONAL_PROFILE_BINDING_MISMATCH");
                var supported = profile["compatible_from_schemas"] as object[];
                Check.That(FreshProfileOwned() ? schema == Check.Text(profile, "schema") : supported != null && supported.Any(x => x is string && (string)x == schema), "PROFILE_COMPATIBILITY_UNCERTAIN");
                Check.That(intent.Operation != "fresh" || FreshProfileOwned(), "FRESH_REQUIRES_EMPTY_OWNED_PROFILE");
            } else Check.That(intent.Operation != "update", "UPDATE_REQUIRES_EXISTING_BOUND_PROFILE");
            var files = Check.Object(runtime, "files");
            foreach (var entry in files) { SafePath.Relative(installRoot, entry.Key); Check.Digest(entry.Value as string ?? ""); }
            Check.That(files.ContainsKey("DARSHAN-Player.exe") && files.ContainsKey("resources/app.asar") && files.ContainsKey("resources/native/windows-cache-read-guard.exe"), "PLAYER_EXE_ASAR_NATIVE_HELPER_REQUIRED");
            package.VerifyAsset(Check.Text(runtime, "installer"));
        }
        private void ValidateOwnedPath(string value) {
            string full = SafePath.Full(value);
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
                if (new[] { "path", "certPath", "keyPath", "caPath", "tlsCertPath", "tlsKeyPath", "tlsCaPath" }.Contains(entry.Key)) {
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
        private NativePreservationScope PreservationScope(string[] tasks, string fromRelease) {
            const string guid = "c20b989b-ef2d-54a9-92a4-1e90b8a6cdad"; var registrations = new List<NativeRegistryScope>(); var launch = new List<NativeRegistryScope>();
            foreach (RegistryHive hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine }) foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 }) {
                foreach (string path in new[] { @"Software\" + guid, @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + guid, @"Software\Classes\Applications\DARSHAN-Player.exe" }) registrations.Add(new NativeRegistryScope { Hive = hive, View = view, Path = path });
                foreach (string path in new[] { @"Software\Microsoft\Windows\CurrentVersion\Run", @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved", hive == RegistryHive.CurrentUser ? "Environment" : @"SYSTEM\CurrentControlSet\Control\Session Manager\Environment" }) launch.Add(new NativeRegistryScope { Hive = hive, View = view, Path = path });
            }
            return new NativePreservationScope { Binding = new Dictionary<string, object> { { "sid", intent.Sid }, { "site", intent.Site }, { "environment", intent.Environment }, { "release", fromRelease }, { "program_root", installRoot }, { "profile_root", profileRoot }, { "profile_schema", Check.Text(profile, "schema") } }, ProfileRoots = new[] { profileRoot, Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "darshan-player"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "darshan-player-updater") }, RuntimeRoots = new[] { installRoot }, ShortcutPaths = new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "DARSHAN-Player.lnk"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "DARSHAN-Player.lnk") }, StartupRoots = new[] { Environment.GetFolderPath(Environment.SpecialFolder.Startup), Environment.GetFolderPath(Environment.SpecialFolder.CommonStartup) }, ScheduledTasks = tasks, EnvironmentNames = selectorNames, ConfigurationFiles = new[] { selectedConfig, environment["DARSHAN_CONFIG_PATH"] }, RegistrationKeys = registrations.ToArray(), AutostartKeys = launch.ToArray() };
        }
        public void RequireQualifiedRecovery() {
            DurableNativeEffect.RequireAllTerminalOrUnstarted(state);
            foreach (var process in Process.GetProcessesByName("DARSHAN-Player").Concat(Process.GetProcessesByName("windows-cache-read-guard"))) { process.Dispose(); throw new Blocked("PLAYER_OR_NATIVE_HELPER_RUNNING_CLOSE_EXPLICITLY"); }
            Check.That(windows.ContainsKey("recovery_report"), "SIGNED_NATIVE_EFFECT_PLAN_REQUIRED"); recovery = Json.Read(package.Read(Check.Text(windows, "recovery_report")));
            Check.Fields(recovery, "schema_version driver operation sid site environment target_machine os_version to_release profile_schema profile_compatibility program_root profile_root candidate_installer_sha256 candidate_uninstaller original_cached_installer_sha256 preserved_tasks", "from_release retained_installer runtime_files original_uninstaller_sha256 installed_record_sha256", "NATIVE_EFFECT_PLAN_FIELDS_UNSUPPORTED");
            Check.That(Object.Equals(recovery["schema_version"], 2) && Check.Text(recovery, "driver") == "owned-user-nsis-v1", "NATIVE_EFFECT_PLAN_VERSION_UNSUPPORTED");
            foreach (var pair in new[] { new[] { "sid", intent.Sid }, new[] { "site", intent.Site }, new[] { "environment", intent.Environment }, new[] { "target_machine", Environment.MachineName }, new[] { "os_version", Environment.OSVersion.Version.ToString() }, new[] { "to_release", intent.Release }, new[] { "program_root", installRoot }, new[] { "profile_root", profileRoot }, new[] { "profile_schema", Check.Text(profile, "schema") } }) Check.That(Check.Text(recovery, pair[0]) == pair[1], "NATIVE_EFFECT_PLAN_BINDING_MISMATCH_" + pair[0]);
            admittedOperation = Check.Text(recovery, "operation"); Check.That(admittedOperation == "fresh" || admittedOperation == "update", "NATIVE_EFFECT_PLAN_OPERATION_UNSUPPORTED"); Check.That(intent.Operation == "resume" || intent.Operation == "recover" || intent.Operation == admittedOperation, "NATIVE_EFFECT_PLAN_OPERATION_MISMATCH");
            Check.That(Check.Text(recovery, "profile_compatibility") == "PRESERVE_WITHOUT_MIGRATION", "PROFILE_MIGRATION_UNSUPPORTED");
            string installer = Check.Text(runtime, "installer"), candidateHash = package.Files[installer]; Check.That(Check.Text(recovery, "candidate_installer_sha256") == candidateHash, "NATIVE_CANDIDATE_INSTALLER_PIN_MISMATCH");
            string uninstaller = Check.Text(recovery, "candidate_uninstaller"); package.VerifyAsset(uninstaller); Check.That(runtime.ContainsKey("uninstaller_sha256") && Check.Text(runtime, "uninstaller_sha256") == package.Files[uninstaller], "SIGNED_COMPLETE_UNINSTALLER_PIN_REQUIRED");
            string cached = Check.Text(recovery, "original_cached_installer_sha256"); if (cached != "ABSENT") Check.Digest(cached);
            string[] tasks = Strings(recovery, "preserved_tasks"); Check.That(tasks.Distinct(StringComparer.OrdinalIgnoreCase).Count() == tasks.Length, "DUPLICATE_NATIVE_TASK_SCOPE"); Check.That(new HashSet<string>(tasks, StringComparer.OrdinalIgnoreCase).SetEquals(NativePreservation.DiscoverProductTasks(installRoot, profileRoot)), "DECLARED_PRODUCT_TASK_SCOPE_INCOMPLETE");
            foreach (string task in tasks) { var observed = NativePreservation.ScheduledTask(task); Check.That(Object.Equals(observed["exists"], true) && !Object.Equals(observed["enabled"], true), "MANAGED_TASK_MUST_BE_DISABLED_EXTERNALLY"); var security = new RawSecurityDescriptor(Check.Text(observed, "security_sddl")); Check.That(security.Owner != null && security.Owner.Value == intent.Sid, "ADMINISTRATOR_OR_OTHER_TASK_OWNERSHIP_UNSUPPORTED"); }
            if (admittedOperation == "fresh") {
                Check.That(!Directory.Exists(profileRoot) || FreshProfileOwned(), "FRESH_PROFILE_MUST_BE_ABSENT");
                admittedEffects = new OwnedFreshNsis(new FreshNsisSpec { State = state, ProgramRootOverride = installRoot, Installer = SafePath.Relative(package.Root, installer), InstallerSha256 = candidateHash, RetainedUninstaller = SafePath.Relative(package.Root, uninstaller), UninstallerSha256 = package.Files[uninstaller], RuntimeFiles = Check.Object(runtime, "files"), QualifiedRuntimeFileCount = Check.Object(runtime, "files").Count, PreservedRoots = PreservationScope(tasks, intent.Release).ProfileRoots, PreservedTasks = tasks, OriginalCachedInstallerSha256 = cached });
            } else {
                Check.That(Check.Text(recovery, "from_release") == intent.FromRelease && intent.FromRelease != intent.Release, "PAIRED_FROM_RELEASE_REQUIRED");
                string retained = Check.Text(recovery, "retained_installer"); package.VerifyAsset(retained); string record = Path.Combine(profileRoot, ".deployment-installed.json"); SafePath.FileRequired(record); Check.That(Check.HashFile(record) == Check.Digest(Check.Text(recovery, "installed_record_sha256")), "INDEPENDENT_INSTALLED_RECORD_PIN_MISMATCH");
                var owned = Json.Read(File.ReadAllBytes(record)); Check.That(Check.Text(owned, "site") == intent.Site && Check.Text(owned, "environment") == intent.Environment && Check.Text(owned, "schema") == Check.Text(profile, "schema"), "ADOPTED_INSTALLED_PROFILE_BINDING_MISMATCH");
                Check.That(cached != "ABSENT", "PAIRED_CACHED_INSTALLER_RECOVERY_REQUIRED");
                admittedEffects = new OwnedPairedNsis(new OwnedPairedNsisSpec { State = state, ProgramRoot = installRoot, FromRelease = intent.FromRelease, ToRelease = intent.Release, RetainedInstaller = SafePath.Relative(package.Root, retained), RetainedInstallerSha256 = package.Files[retained], CandidateInstaller = SafePath.Relative(package.Root, installer), CandidateInstallerSha256 = candidateHash, OriginalUninstallerSha256 = Check.Digest(Check.Text(recovery, "original_uninstaller_sha256")), CandidateUninstallerSha256 = package.Files[uninstaller], OriginalFiles = Check.Object(recovery, "runtime_files"), CandidateFiles = Check.Object(runtime, "files"), Preservation = PreservationScope(tasks, intent.FromRelease), ProtectedOwnedRecord = record, OwnedRecordScope = "SIGNED_ADOPTED_NSIS_PAIR", PreserveCachedInstaller = true, OriginalCachedInstallerSha256 = cached });
            }
            NativePreservation.RequireNoHardLinks(new[] { profileRoot });
            admittedEffects.Preflight(); admittedEffects.RequireQualifiedRecovery();
        }
        public void PreserveBaseline() { Check.That(admittedEffects != null, "NATIVE_EFFECT_PLAN_NOT_ADMITTED"); admittedEffects.PreserveBaseline(); }
        private void EnsureFreshProfile() {
            if (admittedOperation != "fresh") return;
            string creation = Path.Combine(state, "fresh-profile-create-intent.json");
            if (!File.Exists(creation)) { Check.That(!Directory.Exists(profileRoot), "FRESH_PROFILE_MUST_BE_ABSENT"); WriteNew(creation, Json.Bytes(new { sid = intent.Sid, site = intent.Site, environment = intent.Environment, release = intent.Release, transaction_id = intent.TransactionId, profile_root = profileRoot })); }
            string completed = Path.Combine(state, "fresh-profile-create-result.json");
            if (!File.Exists(completed)) { Check.That(!Directory.Exists(profileRoot), "FRESH_PROFILE_CREATION_START_GAP_PRESERVED"); var identity = NativePreservation.CreatePrivateDirectoryAtomically(profileRoot, intent.Sid); WriteNew(completed, Json.Bytes(new { intent_sha256 = Check.HashFile(creation), directory_identity_sha256 = CanonicalValue.Hash(identity) })); }
            Check.That(FreshProfileOwned(), "FRESH_PROFILE_CREATION_BINDING_MISMATCH"); RequirePrivateOwner(profileRoot, intent.Sid);
            if (!File.Exists(selectedConfig)) WriteNew(selectedConfig, Json.Bytes(config)); else Check.That(Check.HashFile(selectedConfig) == Check.Hash(Json.Bytes(config)), "FRESH_CONFIGURATION_CHANGED");
            string marker = Path.Combine(profileRoot, ".deployment-profile.json"); if (!File.Exists(marker)) WriteNew(marker, Json.Bytes(new { sid = intent.Sid, site = intent.Site, environment = intent.Environment, schema = Check.Text(profile, "schema"), release = intent.Release, transaction_id = intent.TransactionId }));
            if (intent.Environment == "qa") { string qaMarker = Path.Combine(profileRoot, ".darshan-normal-qa-test.json"); byte[] qaBytes = Json.Bytes(new { purpose = "normal-qa-integration", version = 1 }); if (!File.Exists(qaMarker)) WriteNew(qaMarker, qaBytes); else Check.That(Check.HashFile(qaMarker) == Check.Hash(qaBytes), "QA_PROFILE_MARKER_CHANGED"); }
            if (profile.ContainsKey("transport_ca_asset")) { string asset = Check.Text(profile, "transport_ca_asset"), path = Path.Combine(profileRoot, "transport-ca.crt"); package.VerifyAsset(asset); if (!File.Exists(path)) WriteNew(path, package.Read(asset)); Check.That(Check.HashFile(path) == package.Files[asset], "FRESH_TRANSPORT_CA_CHANGED"); }
        }
        public void InstallCandidate() { Check.That(admittedEffects != null, "NATIVE_EFFECT_PLAN_NOT_ADMITTED"); admittedEffects.InstallCandidate(); EnsureFreshProfile(); }
        private void VerifyFiles(Dictionary<string, object> expected) {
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
            EnsureFreshProfile(); Preflight(); VerifyCandidateWithoutElectron(); Check.That(File.Exists(selectedConfig), "SELECTED_PROFILE_CONFIGURATION_MISSING");
            var start = new ProcessStartInfo(Path.Combine(installRoot, "DARSHAN-Player.exe"), "--doctor") { UseShellExecute = false, WorkingDirectory = installRoot, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
            foreach (string name in start.EnvironmentVariables.Keys.Cast<string>().Where(x => new[] { "DARSHAN_", "HEXMON_", "SIGNHEX_", "SIGNAGE_" }.Any(prefix => x.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))).ToArray()) start.EnvironmentVariables.Remove(name);
            foreach (string name in new[] { "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR" }) start.EnvironmentVariables.Remove(name); start.EnvironmentVariables["NODE_TLS_REJECT_UNAUTHORIZED"] = "1";
            foreach (var entry in environment) start.EnvironmentVariables[entry.Key] = entry.Value;
            NativePreservation.RequireNoHardLinks(new[] { profileRoot }); string closure = DoctorInputClosure(), acceptedFile = Path.Combine(state, "doctor-acceptance-context.json"), startFile = Path.Combine(state, "doctor-process-start-intent.json"), terminalFile = Path.Combine(state, "doctor-process-result.json");
            string captureClosure = closure;
            if (File.Exists(startFile)) {
                Check.That(File.Exists(acceptedFile), "DOCTOR_ACCEPTANCE_RECEIPT_MISSING_RECONCILIATION_REQUIRED"); var accepted = Json.Read(File.ReadAllBytes(acceptedFile)); Check.That(Check.Text(accepted, "terminal_receipt_sha256") == Check.HashFile(terminalFile) && Check.Text(accepted, "effective_input_closure_sha256") == closure, "DOCTOR_EFFECTIVE_INPUTS_CHANGED_NO_REPLAY"); captureClosure = Check.Text(accepted, "start_input_closure_sha256");
            }
            string output = DurableNativeEffect.Capture(state, "doctor", start, 60000, Check.HashFile(Path.Combine(installRoot, "DARSHAN-Player.exe")), captureClosure);
            DoctorReadiness = NativeDoctorAcceptance.Validate(output, installRoot, profileRoot, selectedConfig, environment, Check.Object(site, "endpoints"), intent.Environment, Check.Text(Check.Object(Check.Object(config, "player"), "backend"), "socketIoUrl"), admittedOperation == "fresh");
            if (!File.Exists(acceptedFile)) WriteNew(acceptedFile, Json.Bytes(new { terminal_receipt_sha256 = Check.HashFile(terminalFile), start_input_closure_sha256 = captureClosure, effective_input_closure_sha256 = DoctorInputClosure(), readiness_scope = DoctorReadiness }));
        }
        private string DoctorInputClosure() {
            var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { selectedConfig, environment["DARSHAN_CONFIG_PATH"], environment["DARSHAN_MTLS_CERT_PATH"], environment["DARSHAN_MTLS_KEY_PATH"], environment["DARSHAN_MTLS_CA_PATH"], environment["DARSHAN_TRANSPORT_TLS_CA_PATH"] };
            DoctorConfigPaths(config, paths); if (File.Exists(selectedConfig)) DoctorConfigPaths(Json.Read(File.ReadAllBytes(selectedConfig)), paths); if (File.Exists(environment["DARSHAN_CONFIG_PATH"])) DoctorConfigPaths(Json.Read(File.ReadAllBytes(environment["DARSHAN_CONFIG_PATH"])), paths);
            var files = new Dictionary<string, object>(); foreach (string path in paths) { ValidateOwnedPath(path); files.Add(path, NativePreservation.FileTree(path)); } return CanonicalValue.Hash(files);
        }
        private void DoctorConfigPaths(Dictionary<string, object> value, HashSet<string> paths) {
            foreach (var pair in value) { var child = pair.Value as Dictionary<string, object>; if (child != null) { DoctorConfigPaths(child, paths); continue; } var array = pair.Value as object[]; if (array != null) foreach (object item in array) { var nested = item as Dictionary<string, object>; if (nested != null) DoctorConfigPaths(nested, paths); }
                string name = pair.Key.ToLowerInvariant(), path = pair.Value as string; if (!String.IsNullOrEmpty(path) && (name == "path" || name.EndsWith("path", StringComparison.Ordinal) || name.EndsWith("dir", StringComparison.Ordinal) || name.EndsWith("file", StringComparison.Ordinal))) paths.Add(path);
            }
        }
        public void RecoverOriginal() {
            Check.That(admittedEffects != null, "NATIVE_EFFECT_PLAN_NOT_ADMITTED"); ReconcileFreshRetention(); admittedEffects.RecoverOriginal();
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
        public void VerifyOriginalAndRegistration() { Check.That(admittedEffects != null, "NATIVE_EFFECT_PLAN_NOT_ADMITTED"); ReconcileFreshRetention(); admittedEffects.VerifyOriginalAndRegistration(); }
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
        public static int Main(string[] args) {
            AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false); AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
            Console.OutputEncoding = new UTF8Encoding(false);
            try {
                var options = new Dictionary<string, string>(StringComparer.Ordinal); bool execute = false;
                for (int i = 0; i < args.Length; i++) {
                    if (args[i] == "--execute") { Check.That(!execute, "DUPLICATE_OPTION"); execute = true; continue; }
                    Check.That(new[] { "--operation", "--package", "--manifest-sha256", "--site-descriptor", "--windows-descriptor", "--transaction-id", "--authorization-ref", "--from-release" }.Contains(args[i]) && i + 1 < args.Length && !options.ContainsKey(args[i]), "INVALID_OR_DUPLICATE_OPTION"); options.Add(args[i], args[++i]);
                }
                foreach (string name in new[] { "--operation", "--package", "--manifest-sha256", "--site-descriptor", "--windows-descriptor", "--transaction-id" }) Check.That(options.ContainsKey(name), "REQUIRED_OPTION_" + name);
                Intent.OperationRequired(options["--operation"]);
                string sid = WindowsIdentity.GetCurrent().User.Value;
                var intent = new Intent { Operation = options["--operation"], TransactionId = options["--transaction-id"], Sid = sid, ManifestHash = options["--manifest-sha256"] };
                if (options.ContainsKey("--authorization-ref")) intent.AuthorizationRef = options["--authorization-ref"];
                if (options.ContainsKey("--from-release")) intent.FromRelease = options["--from-release"];
                bool completed = false, awaitingPairing = false;
                using (var coordinator = new UserCoordinator(sid))
                using (var package = new SignedPackage(options["--package"], intent.ManifestHash)) {
                    // Parse signed identity before deriving any state path; path names never select an operation.
                    var descriptor = Json.Read(package.Read(options["--site-descriptor"]));
                    intent.Site = Check.Text(descriptor, "site"); intent.Environment = Check.Text(descriptor, "environment"); intent.Release = Check.Text(descriptor, "release"); intent.Validate();
                    string state = SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\Deployment", intent.Site, intent.Environment, intent.TransactionId));
                    var actions = new NativeWindowsActions(package, intent, options["--site-descriptor"], options["--windows-descriptor"], state);
                    actions.Preflight(); // Read-only rejection before staging creates anything.
                    if (intent.Operation == "verify") {
                        actions.VerifyCandidateWithoutElectron();
                        Console.WriteLine(Json.String(new { schema_version = 1, status = "PASS", scope = "VERIFIED_BYTES_ONLY", operation = "verify", desktop_playback = "NOT_RUN", live = "NOT_RUN", native_autostart = "NOT_RUN" }));
                        return 0;
                    }
                    if (intent.Operation == "resume" || intent.Operation == "recover") SafePath.FileRequired(Path.Combine(state, "journal.jsonl"));
                    NativeWindowsActions.PrivateDirectory(state, sid);
                    using (var journal = new Journal(Path.Combine(state, "journal.jsonl"), intent.Binding())) {
                        string staged = Path.Combine(state, "package");
                        if (!Directory.Exists(staged)) { package.Stage(staged); journal.Append("staged", new { manifest_sha256 = intent.ManifestHash }); }
                        // Reverify the retained staged copy, including independent manifest and fixed key pin.
                        using (var stagedPackage = new SignedPackage(staged, intent.ManifestHash)) {
                            var stagedActions = new NativeWindowsActions(stagedPackage, intent, options["--site-descriptor"], options["--windows-descriptor"], state);
                            string result = new Lifecycle(journal, stagedActions).Run(intent.Operation, execute);
                            completed = result == "RECOVERED_VERIFIED"; awaitingPairing = result == "CANDIDATE_READY_ACCEPTANCE_PENDING" && stagedActions.DoctorReadiness == "INSTALLED_AWAITING_PAIRING";
                            Console.WriteLine(Json.String(new { schema_version = 1, status = completed ? "PASS" : awaitingPairing ? "AWAITING_PAIRING" : "BLOCKED", scope = awaitingPairing ? "INSTALLED_AWAITING_PAIRING" : result, operation = intent.Operation, transaction_id = intent.TransactionId, state_directory = state, desktop_playback = "NOT_RUN", live = "NOT_RUN", native_autostart = "NOT_RUN" }));
                        }
                    }
                }
                return completed ? 0 : awaitingPairing ? 10 : 20;
            } catch (Exception error) {
                Console.WriteLine(Json.String(new { schema_version = 1, status = "BLOCKED", reason = error is Blocked ? error.Message : "NATIVE_HELPER_ERROR", desktop_playback = "NOT_RUN", live = "NOT_RUN", native_autostart = "NOT_RUN" })); return 20;
            }
        }
    }
}
