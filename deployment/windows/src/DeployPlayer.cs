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
        private readonly string state, profileRoot, installRoot, selectedConfig, baseline;
        internal string ProgramRoot { get { return installRoot; } }
        internal string ProfileRoot { get { return profileRoot; } }
        private readonly Dictionary<string, string> environment = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<string, object> config;
        private Dictionary<string, object> recovery;
        private readonly string[] selectorNames = {
            "DARSHAN_PLAYER_CONFIG_FILE", "SIGNHEX_PLAYER_CONFIG_FILE", "DARSHAN_RUNTIME_ROOT", "HEXMON_RUNTIME_ROOT", "DARSHAN_CONFIG_PATH", "SIGNAGE_CONFIG_PATH", "HEXMON_CONFIG_PATH",
            "DARSHAN_CACHE_PATH", "HEXMON_CACHE_PATH", "DARSHAN_MTLS_CERT_DIR", "HEXMON_MTLS_CERT_DIR", "DARSHAN_MTLS_CERT_PATH", "HEXMON_MTLS_CERT_PATH",
            "DARSHAN_MTLS_KEY_PATH", "HEXMON_MTLS_KEY_PATH", "DARSHAN_MTLS_CA_PATH", "HEXMON_MTLS_CA_PATH", "DARSHAN_TRANSPORT_TLS_CA_PATH",
            "DARSHAN_OBSERVABILITY_TLS_CERT_PATH", "DARSHAN_OBSERVABILITY_TLS_KEY_PATH", "DARSHAN_OBSERVABILITY_TLS_CA_PATH"
        };
        public NativeWindowsActions(SignedPackage package, Intent intent, string siteFile, string windowsFile, string state) {
            this.package = package; this.intent = intent; this.state = state; baseline = Path.Combine(state, "baseline.json");
            site = Json.Read(package.Read(siteFile)); windows = Json.Read(package.Read(windowsFile));
            Check.Fields(windows, "schema_version site_descriptor site environment release profile runtime", "recovery_report", "WINDOWS_SCHEMA_FIELDS_UNSUPPORTED");
            Check.That(Convert.ToInt32(site["schema_version"], CultureInfo.InvariantCulture) == 1 && Convert.ToInt32(windows["schema_version"], CultureInfo.InvariantCulture) == 1, "DESCRIPTOR_VERSION_UNSUPPORTED");
            Check.That(Check.Text(windows, "site_descriptor") == siteFile, "SITE_DESCRIPTOR_BINDING_MISMATCH");
            foreach (string key in new[] { "site", "environment", "release" }) Check.That(Check.Text(site, key) == Check.Text(windows, key), "DESCRIPTORS_DISAGREE_" + key);
            intent.Site = Check.Text(site, "site"); intent.Environment = Check.Text(site, "environment"); intent.Release = Check.Text(site, "release"); intent.Validate();
            SitePolicy.Validate(site, intent);
            profile = Check.Object(windows, "profile"); runtime = Check.Object(windows, "runtime");
            Check.Fields(profile, "schema compatible_from_schemas config_template", "", "PROFILE_SCHEMA_FIELDS_UNSUPPORTED");
            Check.Fields(runtime, "installer files", "", "RUNTIME_SCHEMA_FIELDS_UNSUPPORTED");
            Check.That(Regex.IsMatch(Check.Text(profile, "schema"), "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "INVALID_PROFILE_SCHEMA");
            var compatible = profile["compatible_from_schemas"] as object[];
            Check.That(compatible != null && compatible.All(x => x is string && Regex.IsMatch((string)x, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")) && compatible.Cast<string>().Distinct().Count() == compatible.Length, "INVALID_PROFILE_COMPATIBILITY_SET");
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string qaRoot = Path.Combine(local, @"DARSHAN\QA", intent.Site, intent.TransactionId);
            installRoot = SafePath.Full(intent.Environment == "qa" ? Path.Combine(qaRoot, "program") : Path.Combine(local, @"Programs\darshan-player"));
            profileRoot = SafePath.Full(intent.Environment == "qa" ? Path.Combine(qaRoot, "profile") : Path.Combine(local, @"DARSHAN\Sites", intent.Site));
            selectedConfig = Path.Combine(profileRoot, "site-config.json");
            string template = Encoding.UTF8.GetString(package.Read(Check.Text(profile, "config_template")));
            config = Json.Read(Encoding.UTF8.GetBytes(template.Replace("@PROFILE@", profileRoot.Replace("\\", "\\\\"))));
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
                string record = Path.Combine(profileRoot, ".deployment-profile.json"); SafePath.FileRequired(record);
                var installed = Json.Read(File.ReadAllBytes(record));
                Check.That(Check.Text(installed, "sid") == intent.Sid && Check.Text(installed, "site") == intent.Site && Check.Text(installed, "environment") == intent.Environment, "EXISTING_PROFILE_BINDING_UNKNOWN");
                if (intent.Operation == "update") Check.That(Check.Text(installed, "release") == intent.FromRelease, "INSTALLED_FROM_RELEASE_MISMATCH");
                string schema = Check.Text(installed, "schema");
                var supported = profile["compatible_from_schemas"] as object[];
                Check.That(supported != null && supported.Any(x => x is string && (string)x == schema), "PROFILE_COMPATIBILITY_UNCERTAIN");
                Check.That(intent.Operation != "fresh", "FRESH_REQUIRES_EMPTY_OWNED_PROFILE");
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
                var expectedWs = new UriBuilder(api) { Scheme = "wss" }.Uri.AbsoluteUri.TrimEnd('/');
                Check.That(Check.Text(backend, "socketIoUrl").TrimEnd('/') == expectedWs, "WSS_ENDPOINT_DESCRIPTOR_MISMATCH");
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
        public void RequireQualifiedRecovery() {
            DurableNativeEffect.RequireAllTerminalOrUnstarted(state);
            // Staging and bytes-only verification need no interruption. Effects require
            // quiescence; never terminate another installation/account automatically.
            foreach (var process in Process.GetProcessesByName("DARSHAN-Player").Concat(Process.GetProcessesByName("windows-cache-read-guard"))) {
                process.Dispose(); throw new Blocked("PLAYER_OR_NATIVE_HELPER_RUNNING_CLOSE_EXPLICITLY");
            }
            Check.That(intent.Environment != "qa", "QA_NSIS_REGISTRATION_ISOLATION_NOT_QUALIFIED");
            Check.That(intent.Operation != "fresh", "FRESH_NSIS_FAILURE_RECOVERY_NOT_QUALIFIED");
            Check.That(windows.ContainsKey("recovery_report"), "SIGNED_NATIVE_RECOVERY_QUALIFICATION_REQUIRED");
            recovery = Json.Read(package.Read(Check.Text(windows, "recovery_report")));
            Check.That(Check.Text(recovery, "status") == "QUALIFIED" && Check.Text(recovery, "site") == intent.Site && Check.Text(recovery, "environment") == intent.Environment && Check.Text(recovery, "to_release") == intent.Release && Check.Text(recovery, "sid") == intent.Sid, "RECOVERY_QUALIFICATION_BINDING_MISMATCH");
            Check.That(Check.Text(recovery, "target_machine") == Environment.MachineName && Check.Text(recovery, "os_version") == Environment.OSVersion.Version.ToString(), "RECOVERY_QUALIFICATION_TARGET_MISMATCH");
            Check.That(Check.Text(recovery, "profile_compatibility") == "PRESERVE_WITHOUT_MIGRATION" && Check.Text(recovery, "profile_schema") == Check.Text(profile, "schema"), "PROFILE_COMPATIBILITY_UNCERTAIN");
            Check.That(Check.Text(recovery, "registration_restore") == "EXACT_HKCU_AND_SHORTCUTS" && Check.Text(recovery, "recovery_test") == "PASSED_ON_THIS_TARGET", "NSIS_REGISTRATION_RECOVERY_NOT_QUALIFIED");
            package.VerifyAsset(Check.Text(recovery, "retained_installer"));
            var oldFiles = Check.Object(recovery, "runtime_files");
            Check.That(oldFiles.Count > 3 && oldFiles.ContainsKey("DARSHAN-Player.exe") && oldFiles.ContainsKey("resources/app.asar") && oldFiles.ContainsKey("resources/native/windows-cache-read-guard.exe"), "COMPLETE_RETAINED_RUNTIME_REQUIRED");
            foreach (var entry in oldFiles) { SafePath.Relative(installRoot, entry.Key); Check.Digest(entry.Value as string ?? ""); }
            // Shortcuts and uninstall registration are multi-resource NSIS state. This revision
            // deliberately admits inspection/staging but cannot assert a qualified restorer.
            // There is no public switch or package boolean to bypass this native release gate.
            throw new Blocked("NATIVE_REGISTRATION_RESTORER_NOT_YET_QUALIFIED");
        }
        public void PreserveBaseline() {
            Check.That(recovery != null, "RECOVERY_NOT_ADMITTED");
            VerifyFiles(Check.Object(recovery, "runtime_files"));
            var values = new Dictionary<string, object>();
            using (var run = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run")) {
                if (run != null) foreach (string name in run.GetValueNames()) values.Add(name, run.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames));
            }
            WriteNew(baseline, Json.Bytes(new { sid = intent.Sid, run = values, runtime = Check.Object(recovery, "runtime_files"), profile_preserved = true }));
        }
        public void InstallCandidate() { RunNsis(Check.Text(runtime, "installer")); }
        private void RunNsis(string installer) {
            string file = SafePath.Relative(package.Root, installer); package.VerifyAsset(installer); SafePath.Full(installRoot);
            // Shared native process receipt semantics, including the start gap and
            // terminal-exit requirement. A timeout never kills or replays NSIS.
            string effect = installer == Check.Text(runtime, "installer") ? "install" : "rollback";
            DurableNativeEffect.Run(state, effect, file, "/currentuser /S /D=\"" + installRoot + "\"", 180000, package.Files[installer]);
        }
        private void VerifyFiles(Dictionary<string, object> expected) {
            Check.That(Directory.Exists(installRoot), "RUNTIME_MISSING");
            var actual = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string file in Directory.EnumerateFiles(installRoot, "*", SearchOption.AllDirectories)) {
                SafePath.Full(file); string relative = file.Substring(installRoot.Length + 1).Replace('\\', '/'); actual.Add(relative);
                object digest; Check.That(expected.TryGetValue(relative, out digest) && digest is string && Check.HashFile(file) == (string)digest, "RUNTIME_FILE_MISMATCH");
            }
            Check.That(actual.SetEquals(expected.Keys), "RUNTIME_FILE_SET_MISMATCH");
        }
        public RuntimeObservation Observe() {
            try { VerifyFiles(Check.Object(runtime, "files")); return RuntimeObservation.Candidate; } catch (Blocked) { }
            try { VerifyFiles(Check.Object(recovery, "runtime_files")); return RuntimeObservation.Original; } catch (Blocked) { }
            return RuntimeObservation.PartialOrUnknown;
        }
        public void VerifyCandidateWithoutElectron() { VerifyFiles(Check.Object(runtime, "files")); }
        public void Doctor() {
            Preflight(); VerifyCandidateWithoutElectron(); // All path layers and EXE/ASAR/helper before Electron.
            Check.That(File.Exists(selectedConfig), "SELECTED_PROFILE_CONFIGURATION_MISSING");
            var start = new ProcessStartInfo(Path.Combine(installRoot, "DARSHAN-Player.exe"), "--doctor") { UseShellExecute = false, WorkingDirectory = installRoot, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
            foreach (string name in selectorNames) start.EnvironmentVariables.Remove(name);
            foreach (var entry in environment) start.EnvironmentVariables[entry.Key] = entry.Value;
            // No UI launch, pairing reset, cache clearing, certificate import or OS policy changes.
            using (var process = Process.Start(start)) {
                var output = process.StandardOutput.ReadToEndAsync(); var error = process.StandardError.ReadToEndAsync();
                Check.That(process.WaitForExit(60000), "DOCTOR_STILL_RUNNING");
                WriteNew(Path.Combine(state, "doctor-" + Guid.NewGuid().ToString("N") + ".stdout"), Encoding.UTF8.GetBytes(output.Result));
                WriteNew(Path.Combine(state, "doctor-" + Guid.NewGuid().ToString("N") + ".stderr"), Encoding.UTF8.GetBytes(error.Result));
                Check.That(process.ExitCode == 0, "DOCTOR_FAILED");
                throw new Blocked("DOCTOR_EFFECTIVE_CONFIG_ACCEPTANCE_NOT_YET_QUALIFIED");
            }
        }
        public void RecoverOriginal() { Check.That(recovery != null && File.Exists(baseline), "OWNED_BASELINE_REQUIRED"); RunNsis(Check.Text(recovery, "retained_installer")); }
        public void VerifyOriginalAndRegistration() {
            VerifyFiles(Check.Object(recovery, "runtime_files"));
            throw new Blocked("EXACT_REGISTRATION_RESTORATION_NOT_PROVEN");
        }
        internal static void RequirePrivateOwner(string path, string sid) {
            var security = Directory.GetAccessControl(path); Check.That(security.GetOwner(typeof(SecurityIdentifier)).Value == sid, "DIRECTORY_SID_OWNER_MISMATCH");
            foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier))) {
                string owner = rule.IdentityReference.Value;
                bool writer = (rule.FileSystemRights & (FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership)) != 0;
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
                bool completed = false;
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
                            completed = result == "RECOVERED_VERIFIED";
                            Console.WriteLine(Json.String(new { schema_version = 1, status = completed ? "PASS" : "BLOCKED", scope = result, operation = intent.Operation, transaction_id = intent.TransactionId, state_directory = state, desktop_playback = "NOT_RUN", live = "NOT_RUN", native_autostart = "NOT_RUN" }));
                        }
                    }
                }
                return completed ? 0 : 20;
            } catch (Exception error) {
                Console.WriteLine(Json.String(new { schema_version = 1, status = "BLOCKED", reason = error is Blocked ? error.Message : "NATIVE_HELPER_ERROR", desktop_playback = "NOT_RUN", live = "NOT_RUN", native_autostart = "NOT_RUN" })); return 20;
            }
        }
    }
}
