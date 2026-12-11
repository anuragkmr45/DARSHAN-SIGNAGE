// Bounded fresh-install effects for the existing NSIS appId. Not an update adapter.
// Uses the shared lifecycle journal; never imports a registry snapshot.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Principal;
using System.Text;
using System.Globalization;
using System.Threading;
using Microsoft.Win32;

namespace Darshan.Deployment {
    internal sealed class FreshNsisSpec {
        public string State { get; set; }
        public string ProgramRootOverride { get; set; }
        public string Installer { get; set; }
        public string InstallerSha256 { get; set; }
        public string RetainedUninstaller { get; set; }
        public string UninstallerSha256 { get; set; }
        public Dictionary<string, object> RuntimeFiles { get; set; }
        public string[] PreservedRoots { get; set; }
        public string OriginalCachedInstallerSha256 { get; set; }
        public int QualifiedRuntimeFileCount { get; set; }
        public string[] PreservedTasks { get; set; }
    }
    internal static class DurableNativeEffect {
        private static readonly string[] Effects = { "install", "rollback", "uninstall", "doctor" };
        internal static void RequireAllTerminalOrUnstarted(string state) {
            SafePath.Full(state); Check.That(Directory.Exists(state), "NATIVE_EFFECT_STATE_REQUIRED");
            string[] suffixes = { "-process-start-intent.json", "-process-result.json", "-process.json" };
            foreach (string file in Directory.GetFiles(state, "*")) {
                string name = Path.GetFileName(file);
                foreach (string suffix in suffixes) if (name.EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) {
                    SafePath.Full(file); string effect = name.Substring(0, name.Length - suffix.Length);
                    Check.That(Effects.Contains(effect, StringComparer.OrdinalIgnoreCase), "UNKNOWN_NATIVE_EFFECT_RECEIPT"); break;
                }
            }
            foreach (string effect in Effects) RequireTerminalOrUnstarted(state, effect);
            foreach (string attempt in DoctorAttempts.Declared(state)) if (Directory.Exists(attempt)) RequireAllTerminalOrUnstarted(attempt);
        }
        internal static void RequireTerminalOrUnstarted(string state, string effect) {
            Check.That(Effects.Contains(effect), "UNKNOWN_NATIVE_EFFECT");
            string intent = Path.Combine(state, effect + "-process-start-intent.json"), receipt = Path.Combine(state, effect + "-process.json"), result = Path.Combine(state, effect + "-process-result.json");
            if (!File.Exists(intent)) { Check.That(!File.Exists(receipt) && !File.Exists(result), "ORPHANED_NATIVE_PROCESS_RECEIPT"); return; }
            Check.That(File.Exists(receipt), "NSIS_START_RECEIPT_MISSING_RECONCILIATION_REQUIRED");
            var identity = Json.Read(File.ReadAllBytes(receipt)); var requested = Json.Read(File.ReadAllBytes(intent));
            Check.That(requested.ContainsKey("schema_version") && Object.Equals(requested["schema_version"], 2) && identity.ContainsKey("schema_version") && Object.Equals(identity["schema_version"], 2), "UNBOUND_LEGACY_NSIS_RECEIPT");
            Check.That(Check.Text(requested, "state_root") == SafePath.Full(state) && Check.Text(requested, "effect") == effect && Check.Text(requested, "sid") == WindowsIdentity.GetCurrent().User.Value, "NSIS_EFFECT_CONTEXT_MISMATCH");
            Check.Digest(Check.Text(requested, "arguments_sha256"));
            Check.That(Check.Text(identity, "start_intent_sha256") == Check.HashFile(intent) && Check.Text(identity, "image") == Check.Text(requested, "image") && Check.Text(identity, "image_sha256") == Check.Text(requested, "image_sha256"), "NSIS_PROCESS_RECEIPT_BINDING_MISMATCH");
            if (File.Exists(result)) {
                var exit = Json.Read(File.ReadAllBytes(result)); Check.That(exit.ContainsKey("schema_version") && Object.Equals(exit["schema_version"], 2) && Check.Text(exit, "process_receipt_sha256") == Check.HashFile(receipt) && exit["exit_code"] is int, "NSIS_PROCESS_RESULT_BINDING_MISMATCH");
                if (effect == "doctor") { foreach (string channel in new[] { "stdout", "stderr" }) { string output = Path.Combine(state, "doctor-process." + channel); Check.That(File.Exists(output) && Check.HashFile(output) == Check.Text(exit, channel + "_sha256"), "DOCTOR_CAPTURE_RECEIPT_MISMATCH"); } }
                return;
            }
            Process process = null;
            try { process = Process.GetProcessById(Convert.ToInt32(identity["pid"], CultureInfo.InvariantCulture)); }
            catch (ArgumentException) { throw new Blocked("NSIS_TERMINAL_EXIT_NOT_RECORDED"); }
            using (process) {
                Check.That(process.StartTime.ToUniversalTime().Ticks.ToString(CultureInfo.InvariantCulture) == Check.Text(identity, "start_ticks") && String.Equals(process.MainModule.FileName, Check.Text(identity, "image"), StringComparison.OrdinalIgnoreCase) && process.SessionId == Convert.ToInt32(identity["session"], CultureInfo.InvariantCulture), "NSIS_PROCESS_IDENTITY_UNCERTAIN");
                throw new Blocked("NSIS_PROCESS_STILL_ACTIVE_RECOVERY_REFUSED");
            }
        }
        internal static string Capture(string state, string effect, ProcessStartInfo start, int timeout, string expectedHash, string inputClosureSha256 = null) {
            Check.That(effect == "doctor", "CAPTURED_NATIVE_EFFECT_UNSUPPORTED"); inputClosureSha256 = inputClosureSha256 ?? Check.Hash(new byte[0]); Check.Digest(inputClosureSha256); string workingDirectory = SafePath.Full(String.IsNullOrEmpty(start.WorkingDirectory) ? Path.GetDirectoryName(start.FileName) : start.WorkingDirectory); RequireAllTerminalOrUnstarted(state);
            string intent = Path.Combine(state, effect + "-process-start-intent.json"), receipt = Path.Combine(state, effect + "-process.json"), result = Path.Combine(state, effect + "-process-result.json");
            var selectedEnvironment = new Dictionary<string, object>(); foreach (string name in start.EnvironmentVariables.Keys) selectedEnvironment.Add(name, start.EnvironmentVariables[name]); string environmentHash = CanonicalValue.Hash(selectedEnvironment);
            if (File.Exists(intent)) { var requested = Json.Read(File.ReadAllBytes(intent)); Check.That(Check.Text(requested, "image") == SafePath.Full(start.FileName) && Check.Text(requested, "image_sha256") == expectedHash && Check.Text(requested, "arguments_sha256") == Check.Hash(Encoding.UTF8.GetBytes(start.Arguments)) && Check.Text(requested, "environment_sha256") == environmentHash && Check.Text(requested, "working_directory") == workingDirectory && Check.Text(requested, "input_closure_sha256") == inputClosureSha256, "DOCTOR_REPLAY_CONTEXT_MISMATCH"); Check.That(File.Exists(result) && Object.Equals(Json.Read(File.ReadAllBytes(result))["exit_code"], 0), "DOCTOR_TERMINAL_SUCCESS_REQUIRED_NO_REPLAY"); return File.ReadAllText(Path.Combine(state, "doctor-process.stdout"), new UTF8Encoding(false, true)); }
            string file = SafePath.Full(start.FileName); start.RedirectStandardOutput = true; start.RedirectStandardError = true;
            using (var held = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                Check.That(Check.HashFile(file) == Check.Digest(expectedHash) && held.Length > 0, "QUALIFIED_NATIVE_ASSET_MISMATCH");
                NativeWindowsActions.WriteNew(intent, Json.Bytes(new { schema_version = 2, state_root = SafePath.Full(state), effect = effect, sid = WindowsIdentity.GetCurrent().User.Value, image = file, image_sha256 = expectedHash, arguments_sha256 = Check.Hash(Encoding.UTF8.GetBytes(start.Arguments)), environment_sha256 = environmentHash, working_directory = workingDirectory, input_closure_sha256 = inputClosureSha256, utc = DateTime.UtcNow.ToString("o") }));
                using (var process = Process.Start(start)) {
                    Check.That(process != null, "NATIVE_DOCTOR_DID_NOT_START"); IntPtr handle = process.Handle;
                    NativeWindowsActions.WriteNew(receipt, Json.Bytes(new { schema_version = 2, start_intent_sha256 = Check.HashFile(intent), image = file, image_sha256 = expectedHash, pid = process.Id, session = process.SessionId, start_ticks = process.StartTime.ToUniversalTime().Ticks.ToString(CultureInfo.InvariantCulture) }));
                    var output = process.StandardOutput.ReadToEndAsync(); var error = process.StandardError.ReadToEndAsync(); Check.That(handle != IntPtr.Zero && process.WaitForExit(timeout), "DOCTOR_STILL_RUNNING_RECONCILIATION_REQUIRED");
                    byte[] stdout = Encoding.UTF8.GetBytes(output.Result), stderr = Encoding.UTF8.GetBytes(error.Result); Check.That(stdout.Length <= 4 * 1024 * 1024 && stderr.Length <= 4 * 1024 * 1024, "DOCTOR_CAPTURE_TOO_LARGE");
                    NativeWindowsActions.WriteNew(Path.Combine(state, "doctor-process.stdout"), stdout); NativeWindowsActions.WriteNew(Path.Combine(state, "doctor-process.stderr"), stderr);
                    NativeWindowsActions.WriteNew(result, Json.Bytes(new { schema_version = 2, process_receipt_sha256 = Check.HashFile(receipt), exit_code = process.ExitCode, stdout_sha256 = Check.Hash(stdout), stderr_sha256 = Check.Hash(stderr), utc = DateTime.UtcNow.ToString("o") })); Check.That(process.ExitCode == 0, "DOCTOR_FAILED"); return output.Result;
                }
            }
        }
        internal static void Run(string state, string effect, string file, string args, int timeout, string expectedHash) {
            Check.That(Effects.Contains(effect), "UNKNOWN_NATIVE_EFFECT"); RequireAllTerminalOrUnstarted(state);
            string intent = Path.Combine(state, effect + "-process-start-intent.json"), receipt = Path.Combine(state, effect + "-process.json"), result = Path.Combine(state, effect + "-process-result.json");
            Check.That(!File.Exists(intent), "NSIS_EFFECT_ALREADY_STARTED_RECONCILIATION_REQUIRED");
            var start = new ProcessStartInfo(file, args) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(file), CreateNoWindow = true };
            using (var held = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                Check.That(Check.HashFile(file) == expectedHash && held.Length > 0, "QUALIFIED_NSIS_ASSET_MISMATCH");
                NativeWindowsActions.WriteNew(intent, Json.Bytes(new { schema_version = 2, state_root = SafePath.Full(state), effect = effect, sid = WindowsIdentity.GetCurrent().User.Value, image = file, image_sha256 = expectedHash, arguments_sha256 = Check.Hash(Encoding.UTF8.GetBytes(args)), utc = DateTime.UtcNow.ToString("o") }));
                using (var process = Process.Start(start)) {
                    Check.That(process != null, "NSIS_DID_NOT_START"); IntPtr handle = process.Handle;
                    // If this durable receipt cannot be written, the start gap remains
                    // BLOCKED forever until separate approved reconciliation proves it.
                    NativeWindowsActions.WriteNew(receipt, Json.Bytes(new { schema_version = 2, start_intent_sha256 = Check.HashFile(intent), image = file, image_sha256 = expectedHash, pid = process.Id, session = process.SessionId, start_ticks = process.StartTime.ToUniversalTime().Ticks.ToString(CultureInfo.InvariantCulture) }));
                    Check.That(handle != IntPtr.Zero && process.WaitForExit(timeout), "NSIS_STILL_RUNNING_RECONCILIATION_REQUIRED");
                    int exit = process.ExitCode;
                    NativeWindowsActions.WriteNew(result, Json.Bytes(new { schema_version = 2, process_receipt_sha256 = Check.HashFile(receipt), exit_code = exit, utc = DateTime.UtcNow.ToString("o") }));
                    Check.That(exit == 0, "NSIS_NONZERO_RECONCILIATION_REQUIRED");
                }
            }
        }
    }
    internal sealed class OwnedFreshNsis : IWindowsActions {
        private const string Guid = "c20b989b-ef2d-54a9-92a4-1e90b8a6cdad";
        private readonly FreshNsisSpec spec;
        internal string ProgramRoot { get { return spec.ProgramRootOverride == null ? Path.Combine(spec.State, "program") : SafePath.Full(spec.ProgramRootOverride); } }
        private string Baseline { get { return Path.Combine(spec.State, "native-baseline.json"); } }
        private string HeldCachedInstaller { get { return Path.Combine(spec.State, "original-cached-installer-held.exe"); } }
        private string CachedInstaller { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"darshan-player-updater\installer.exe"); } }
        internal OwnedFreshNsis(FreshNsisSpec spec) { this.spec = spec; }
        private static string[] Keys { get { return new[] { @"Software\" + Guid, @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + Guid, @"Software\Classes\Applications\DARSHAN-Player.exe" }; } }
        private static string[] Shortcuts { get { return new[] { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "DARSHAN-Player.lnk"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "DARSHAN-Player.lnk") }; } }
        public void Preflight() {
            NativePreservation.RequireNoHardLinks(new[] { ProgramRoot });
            Check.That(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator), "UNELEVATED_NORMAL_USER_REQUIRED");
            string local = SafePath.Full(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData));
            SafePath.Full(spec.State); NativeWindowsActions.RequirePrivateOwner(spec.State, WindowsIdentity.GetCurrent().User.Value);
            Check.That(spec.State.StartsWith(local + "\\", StringComparison.OrdinalIgnoreCase), "OWNED_LOCAL_QA_STATE_REQUIRED");
            Check.That(spec.PreservedRoots.Length == 3 && spec.PreservedRoots.All(x => SafePath.Disjoint(ProgramRoot, SafePath.Full(x))), "PRESERVED_ROOTS_OVERLAP_PROGRAM");
            DurableNativeEffect.RequireAllTerminalOrUnstarted(spec.State);
            foreach (string name in new[] { Path.GetFileNameWithoutExtension(spec.Installer), "uninstall-runner", "Uninstall DARSHAN-Player" })
            foreach (var process in Process.GetProcessesByName(name)) { process.Dispose(); throw new Blocked("RELEVANT_NSIS_PROCESS_PRESENT"); }
            try { using (var existing = Mutex.OpenExisting(Guid)) throw new Blocked("NSIS_APPID_MUTEX_PRESENT"); } catch (WaitHandleCannotBeOpenedException) { }
            foreach (var process in Process.GetProcessesByName("DARSHAN-Player").Concat(Process.GetProcessesByName("windows-cache-read-guard"))) { process.Dispose(); throw new Blocked("PLAYER_OR_NATIVE_HELPER_RUNNING_CLOSE_EXPLICITLY"); }
            foreach (var asset in new[] { new[] { spec.Installer, spec.InstallerSha256 }, new[] { spec.RetainedUninstaller, spec.UninstallerSha256 } }) { SafePath.FileRequired(SafePath.Full(asset[0])); Check.That(Check.HashFile(asset[0]) == Check.Digest(asset[1]), "QUALIFIED_NSIS_ASSET_MISMATCH"); }
            Check.That(spec.ProgramRootOverride == null || SafePath.Disjoint(ProgramRoot, spec.State), "PROGRAM_STATE_MUST_BE_SEPARATE");
            if (spec.OriginalCachedInstallerSha256 != "ABSENT") Check.Digest(spec.OriginalCachedInstallerSha256);
            if (!File.Exists(Baseline)) Check.That(spec.OriginalCachedInstallerSha256 == "ABSENT" ? !File.Exists(CachedInstaller) : Check.HashFile(CachedInstaller) == spec.OriginalCachedInstallerSha256, "REVIEWED_CACHED_INSTALLER_BASELINE_MISMATCH");
            RequireRegistrationOwnedOrAbsent();
        }
        public void RequireQualifiedRecovery() {
            // Caller must independently bind this exact installer/uninstaller and absent
            // original registration. It cannot restore an installed paired NSIS instance.
            Check.That(spec.RuntimeFiles != null && spec.QualifiedRuntimeFileCount > 3 && spec.RuntimeFiles.Count == spec.QualifiedRuntimeFileCount && spec.RuntimeFiles.ContainsKey("DARSHAN-Player.exe") && spec.RuntimeFiles.ContainsKey("resources/app.asar") && spec.RuntimeFiles.ContainsKey("resources/native/windows-cache-read-guard.exe"), "EXACT_QUALIFIED_RUNTIME_REQUIRED");
            foreach (var entry in spec.RuntimeFiles) { SafePath.Relative(ProgramRoot, entry.Key); Check.Digest(entry.Value as string ?? ""); }
        }
        private void RequireRegistrationOwnedOrAbsent(bool requireInstalled = false) {
            bool applicationObserved = false, uninstallObserved = false;
            foreach (RegistryHive hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
            foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            using (var root = RegistryKey.OpenBaseKey(hive, view))
            foreach (string path in Keys) using (var key = root.OpenSubKey(path)) {
                if (key == null) continue;
                Check.That(hive == RegistryHive.CurrentUser && File.Exists(Baseline), "EXISTING_NSIS_REGISTRATION_PRESERVED");
                if (path == Keys[0]) { Check.That(String.Equals(Convert.ToString(key.GetValue("InstallLocation", "")), ProgramRoot, StringComparison.OrdinalIgnoreCase), "NSIS_INSTALL_LOCATION_NOT_OWNED"); applicationObserved = true; }
                if (path == Keys[1]) { Check.That(Convert.ToString(key.GetValue("UninstallString", "")).StartsWith("\"" + ProgramRoot + "\\", StringComparison.OrdinalIgnoreCase), "NSIS_UNINSTALL_LOCATION_NOT_OWNED"); uninstallObserved = true; }
                if (path == Keys[2]) throw new Blocked("NSIS_APPLICATION_CLASS_REQUIRES_OWNERSHIP_PROOF");
            }
            Check.That(!requireInstalled || applicationObserved && uninstallObserved, "CANDIDATE_NSIS_REGISTRATION_MISSING");
        }
        private static bool RegistryAbsent() {
            foreach (RegistryHive hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
            foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            using (var root = RegistryKey.OpenBaseKey(hive, view))
            foreach (string path in Keys) using (var key = root.OpenSubKey(path)) if (key != null) return false;
            return true;
        }
        private static Dictionary<string, object> SharedSelectors() {
            var result = new Dictionary<string, object>();
            foreach (string path in new[] { @"Software\Microsoft\Windows\CurrentVersion\Run", @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run", @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32", @"Environment" })
            using (var key = Registry.CurrentUser.OpenSubKey(path)) {
                var values = new Dictionary<string, object>();
                if (key != null) foreach (string name in key.GetValueNames().OrderBy(x => x, StringComparer.Ordinal)) {
                    object value = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                    bool selected = path == "Environment" ? new[] { "DARSHAN_", "HEXMON_", "SIGNHEX_", "SIGNAGE_" }.Any(x => name.StartsWith(x, StringComparison.OrdinalIgnoreCase)) : (name + Convert.ToString(value)).IndexOf("darshan", StringComparison.OrdinalIgnoreCase) >= 0;
                    if (selected) values.Add(name, new { kind = key.GetValueKind(name).ToString(), value = value });
                }
                result.Add(path, values);
            }
            return result;
        }
        private static object TreeDigest(string root, string manifest) {
            SafePath.Full(root); var records = new List<string>(); long bytes = 0; int count = 0;
            if (Directory.Exists(root)) {
                var directories = new List<string> { root };
                for (int i = 0; i < directories.Count; i++) {
                    string directory = directories[i]; SafePath.Full(directory);
                    foreach (string item in Directory.GetDirectories(directory).OrderBy(x => x, StringComparer.Ordinal)) { SafePath.Full(item); directories.Add(item); }
                }
                foreach (string directory in directories.OrderBy(x => x, StringComparer.Ordinal)) {
                    records.Add(Json.String(new { kind = "directory", relative = directory.Substring(root.Length), attributes = (int)File.GetAttributes(directory) }));
                    foreach (string file in Directory.GetFiles(directory).OrderBy(x => x, StringComparer.Ordinal)) {
                        SafePath.Full(file); var before = new FileInfo(file); long length = before.Length; var stamp = before.LastWriteTimeUtc;
                        string digest = Check.HashFile(file); var after = new FileInfo(file);
                        Check.That(after.Length == length && after.LastWriteTimeUtc == stamp, "PRESERVED_FILE_CHANGED_DURING_HASH");
                        records.Add(Json.String(new { kind = "file", relative = file.Substring(root.Length), length = length, sha256 = digest, attributes = (int)after.Attributes })); bytes += length; count++;
                    }
                }
            }
            byte[] data = Encoding.UTF8.GetBytes(String.Join("\n", records) + "\n");
            if (manifest != null) NativeWindowsActions.WriteNew(manifest, data);
            return new { root = root, exists = Directory.Exists(root), files = count, bytes = bytes, sha256 = Check.Hash(data) };
        }
        private Dictionary<string, object> Capture(string phase) {
            var roots = new Dictionary<string, object>(); var native = new Dictionary<string, object>();
            for (int i = 0; i < spec.PreservedRoots.Length; i++) {
                roots.Add(i.ToString(), TreeDigest(spec.PreservedRoots[i], Path.Combine(spec.State, phase + "-root-" + i + ".jsonl")));
                byte[] canonical = Encoding.UTF8.GetBytes(CanonicalValue.Text(NativePreservation.FileTree(spec.PreservedRoots[i])));
                NativeWindowsActions.WriteNew(Path.Combine(spec.State, phase + "-root-" + i + ".canonical"), canonical);
                native.Add(i.ToString(), Check.Hash(canonical));
            }
            var launch = new Dictionary<string, object>();
            foreach (RegistryHive hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
            foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
            foreach (string path in new[] { @"Software\Microsoft\Windows\CurrentVersion\Run", @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved", hive == RegistryHive.CurrentUser ? @"Environment" : @"SYSTEM\CurrentControlSet\Control\Session Manager\Environment" }) {
                var scope = new NativeRegistryScope { Hive = hive, View = view, Path = path }; launch.Add(scope.Id, NativePreservation.RegistryTree(scope));
            }
            foreach (string name in spec.PreservedTasks ?? new string[0]) launch.Add(name, NativePreservation.ScheduledTask(name));
            foreach (string path in new[] { Environment.GetFolderPath(Environment.SpecialFolder.Startup), Environment.GetFolderPath(Environment.SpecialFolder.CommonStartup) }) launch.Add(path, NativePreservation.FileTree(path));
            launch.Add("environment", NativePreservation.EnvironmentValues(new string[0]));
            byte[] selected = Encoding.UTF8.GetBytes(CanonicalValue.Text(launch)); NativeWindowsActions.WriteNew(Path.Combine(spec.State, phase + "-launch.canonical"), selected);
            return new Dictionary<string, object> { { "roots", roots }, { "native_roots", native }, { "native_launch_sha256", Check.Hash(selected) }, { "selectors", SharedSelectors() } };
        }
        public void PreserveBaseline() {
            Check.That(RegistryAbsent() && !Directory.Exists(ProgramRoot) && Shortcuts.All(x => !File.Exists(x)), "FRESH_ABSENT_NSIS_BASELINE_REQUIRED");
            string backup = Path.Combine(spec.State, "previous-cached-installer.exe");
            if (spec.OriginalCachedInstallerSha256 != "ABSENT") {
                Check.That(File.Exists(CachedInstaller), "EXACT_CACHED_INSTALLER_RECOVERY_REQUIRED"); File.Copy(CachedInstaller, backup, false);
                Check.That(Check.HashFile(backup) == Check.HashFile(CachedInstaller), "CACHED_INSTALLER_BACKUP_MISMATCH");
                Check.That(Check.HashFile(backup) == spec.OriginalCachedInstallerSha256, "REVIEWED_CACHED_INSTALLER_BASELINE_MISMATCH");
            } else Check.That(!File.Exists(CachedInstaller), "ORIGINAL_CACHE_ABSENCE_CHANGED");
            var baseline = Capture("before"); baseline.Add("cached_installer_sha256", spec.OriginalCachedInstallerSha256); baseline.Add("initial_relevant_nsis_processes_absent", true); baseline.Add("program", ProgramRoot); baseline.Add("sid", WindowsIdentity.GetCurrent().User.Value);
            var cacheDirectory = new DirectoryInfo(Path.GetDirectoryName(CachedInstaller)); baseline.Add("cache_directory_exists", cacheDirectory.Exists); baseline.Add("cache_directory_creation_ticks", cacheDirectory.Exists ? cacheDirectory.CreationTimeUtc.Ticks.ToString(CultureInfo.InvariantCulture) : "0"); baseline.Add("cache_directory_write_ticks", cacheDirectory.Exists ? cacheDirectory.LastWriteTimeUtc.Ticks.ToString(CultureInfo.InvariantCulture) : "0"); baseline.Add("cache_directory_attributes", cacheDirectory.Exists ? (int)cacheDirectory.Attributes : 0);
            NativeWindowsActions.WriteNew(Baseline, Json.Bytes(baseline));
            NativeWindowsActions.WriteNew(Path.Combine(spec.State, "uninstall-runner.exe"), File.ReadAllBytes(spec.RetainedUninstaller));
            Check.That(Check.HashFile(Path.Combine(spec.State, "uninstall-runner.exe")) == spec.UninstallerSha256, "RETAINED_UNINSTALLER_COPY_MISMATCH");
            // Same-volume rename retains original file ID, ACL, ADS and timestamps. The
            // durable baseline exists before this effect; recovery recognizes the hold.
            Check.That(Path.GetPathRoot(CachedInstaller).Equals(Path.GetPathRoot(HeldCachedInstaller), StringComparison.OrdinalIgnoreCase), "CACHED_INSTALLER_SAME_VOLUME_HOLD_REQUIRED");
            NativeWindowsActions.WriteNew(Path.Combine(spec.State, "cache-hold-intent.json"), Json.Bytes(new { original = CachedInstaller, held = HeldCachedInstaller, sha256 = spec.OriginalCachedInstallerSha256, native_identity_sha256 = spec.OriginalCachedInstallerSha256 == "ABSENT" ? "ABSENT" : CanonicalValue.Hash(NativePreservation.EntryIdentity(CachedInstaller)) }));
            if (spec.OriginalCachedInstallerSha256 != "ABSENT") File.Move(CachedInstaller, HeldCachedInstaller);
            NativeWindowsActions.WriteNew(Path.Combine(spec.State, "cache-hold-result.json"), Json.Bytes(new { held_sha256 = spec.OriginalCachedInstallerSha256 == "ABSENT" ? "ABSENT" : Check.HashFile(HeldCachedInstaller) }));
        }
        public void InstallCandidate() { Check.That(File.Exists(Baseline) && RegistryAbsent(), "FRESH_BASELINE_NOT_DURABLE"); Check.That(!File.Exists(CachedInstaller), "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED_BEFORE_INSTALL"); DurableNativeEffect.Run(spec.State, "install", spec.Installer, "/currentuser /S /D=\"" + ProgramRoot + "\"", 180000, spec.InstallerSha256); }
        public void VerifyCandidateWithoutElectron() {
            NativePreservation.RequireNoHardLinks(new[] { ProgramRoot });
            RequireRegistrationOwnedOrAbsent(true); Check.That(Directory.Exists(ProgramRoot), "CANDIDATE_RUNTIME_MISSING");
            var expected = new Dictionary<string, object>(spec.RuntimeFiles, StringComparer.OrdinalIgnoreCase); expected.Add("Uninstall DARSHAN-Player.exe", spec.UninstallerSha256);
            var actual = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string file in Directory.GetFiles(ProgramRoot, "*", SearchOption.AllDirectories)) {
                SafePath.Full(file); string relative = file.Substring(ProgramRoot.Length + 1).Replace('\\', '/'); object digest;
                Check.That(expected.TryGetValue(relative, out digest) && Check.HashFile(file) == (string)digest, "FRESH_INSTALLED_FILE_MISMATCH"); actual.Add(relative);
            }
            Check.That(actual.SetEquals(expected.Keys), "FRESH_INSTALLED_FILE_SET_MISMATCH"); OwnedPairedNsis.ValidateStandardCandidateRegistration(ProgramRoot, spec.RuntimeFiles);
        }
        public RuntimeObservation Observe() { try { VerifyCandidateWithoutElectron(); return RuntimeObservation.Candidate; } catch (Blocked) { } return RegistryAbsent() && (!Directory.Exists(ProgramRoot) || !Directory.EnumerateFileSystemEntries(ProgramRoot).Any()) ? RuntimeObservation.Original : RuntimeObservation.PartialOrUnknown; }
        public void Doctor() { throw new Blocked("OWNED_NSIS_FIXTURE_ELECTRON_NOT_REQUESTED"); }
        public void RecoverOriginal() {
            Preflight(); Check.That(File.Exists(Baseline), "FRESH_RECOVERY_BASELINE_REQUIRED"); var baseline = Json.Read(File.ReadAllBytes(Baseline));
            Check.That(Check.Text(baseline, "sid") == WindowsIdentity.GetCurrent().User.Value && Check.Text(baseline, "program") == ProgramRoot, "FRESH_RECOVERY_BINDING_MISMATCH");
            Check.That(Check.Text(baseline, "cached_installer_sha256") == spec.OriginalCachedInstallerSha256, "REVIEWED_CACHED_INSTALLER_BASELINE_MISMATCH");
            var cacheHold = Json.Read(File.ReadAllBytes(Path.Combine(spec.State, "cache-hold-intent.json")));
            Check.That(Check.Text(cacheHold, "original") == CachedInstaller && Check.Text(cacheHold, "held") == HeldCachedInstaller && Check.Text(cacheHold, "sha256") == spec.OriginalCachedInstallerSha256, "CACHE_HOLD_BINDING_MISMATCH");
            if (File.Exists(HeldCachedInstaller)) Check.That(Check.HashFile(HeldCachedInstaller) == spec.OriginalCachedInstallerSha256 && CanonicalValue.Hash(NativePreservation.EntryIdentity(HeldCachedInstaller)) == Check.Text(cacheHold, "native_identity_sha256"), "ORIGINAL_CACHED_INSTALLER_HOLD_IDENTITY_CHANGED");
            if (spec.OriginalCachedInstallerSha256 != "ABSENT" && !File.Exists(HeldCachedInstaller)) Check.That(File.Exists(CachedInstaller) && Check.HashFile(CachedInstaller) == spec.OriginalCachedInstallerSha256 && CanonicalValue.Hash(NativePreservation.EntryIdentity(CachedInstaller)) == Check.Text(cacheHold, "native_identity_sha256"), "ORIGINAL_CACHE_HOLD_MISSING_PRESERVED");
            bool uninstallNeeded = Directory.Exists(ProgramRoot) && Directory.EnumerateFileSystemEntries(ProgramRoot).Any();
            if (File.Exists(CachedInstaller)) Check.That(Check.HashFile(CachedInstaller) == spec.InstallerSha256 || (!uninstallNeeded && !File.Exists(HeldCachedInstaller) && spec.OriginalCachedInstallerSha256 != "ABSENT" && Check.HashFile(CachedInstaller) == spec.OriginalCachedInstallerSha256), "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED_BEFORE_RECOVERY");
            string runner = Path.Combine(spec.State, "uninstall-runner.exe"); Check.That(Check.HashFile(runner) == spec.UninstallerSha256, "RETAINED_UNINSTALLER_COPY_MISMATCH");
            if (uninstallNeeded) DurableNativeEffect.Run(spec.State, "uninstall", runner, "/currentuser /S _?=" + ProgramRoot, 180000, spec.UninstallerSha256);
            Check.That(RegistryAbsent() && Shortcuts.All(x => !File.Exists(x)), "NSIS_NATIVE_REGISTRATION_CLEANUP_INCOMPLETE");
            string backup = Path.Combine(spec.State, "previous-cached-installer.exe"); if (spec.OriginalCachedInstallerSha256 != "ABSENT") Check.That(Check.HashFile(backup) == Check.Text(baseline, "cached_installer_sha256"), "CACHED_INSTALLER_BACKUP_MISMATCH");
            SafePath.Full(CachedInstaller);
            if (spec.OriginalCachedInstallerSha256 == "ABSENT") { if (File.Exists(CachedInstaller)) { Check.That(Check.HashFile(CachedInstaller) == spec.InstallerSha256, "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED"); File.Delete(CachedInstaller); } }
            else if (File.Exists(HeldCachedInstaller)) {
                Check.That(Check.HashFile(HeldCachedInstaller) == spec.OriginalCachedInstallerSha256, "ORIGINAL_CACHED_INSTALLER_HOLD_CHANGED");
                if (File.Exists(CachedInstaller)) { Check.That(Check.HashFile(CachedInstaller) == spec.InstallerSha256, "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED"); File.Delete(CachedInstaller); }
                File.Move(HeldCachedInstaller, CachedInstaller);
            } else Check.That(File.Exists(Path.Combine(spec.State, "cache-hold-intent.json")) && Check.HashFile(CachedInstaller) == spec.OriginalCachedInstallerSha256, "ORIGINAL_CACHED_INSTALLER_IDENTITY_RECOVERY_UNCERTAIN");
            string cacheDirectory = Path.GetDirectoryName(CachedInstaller);
            if (baseline.ContainsKey("cache_directory_exists") && Object.Equals(baseline["cache_directory_exists"], false)) {
                Check.That(!Directory.Exists(cacheDirectory) || !Directory.EnumerateFileSystemEntries(cacheDirectory).Any(), "NEW_CACHE_DIRECTORY_NOT_EMPTY_PRESERVED"); if (Directory.Exists(cacheDirectory)) Directory.Delete(cacheDirectory);
            } else {
            Directory.SetCreationTimeUtc(cacheDirectory, new DateTime(Int64.Parse(Check.Text(baseline, "cache_directory_creation_ticks"), CultureInfo.InvariantCulture), DateTimeKind.Utc));
            Directory.SetLastWriteTimeUtc(cacheDirectory, new DateTime(Int64.Parse(Check.Text(baseline, "cache_directory_write_ticks"), CultureInfo.InvariantCulture), DateTimeKind.Utc));
            File.SetAttributes(cacheDirectory, (FileAttributes)Convert.ToInt32(baseline["cache_directory_attributes"], CultureInfo.InvariantCulture)); }
        }
        public void VerifyOriginalAndRegistration() {
            var baseline = Json.Read(File.ReadAllBytes(Baseline)); var actual = Capture("after-" + System.Guid.NewGuid().ToString("N"));
            Check.That(Json.String(Check.Object(baseline, "roots")) == Json.String(Check.Object(actual, "roots")) && Json.String(Check.Object(baseline, "selectors")) == Json.String(Check.Object(actual, "selectors")), "ORIGINAL_DATA_OR_SELECTORS_CHANGED");
            Check.That(CanonicalValue.Text(Check.Object(baseline, "native_roots")) == CanonicalValue.Text(Check.Object(actual, "native_roots")) && Check.Text(baseline, "native_launch_sha256") == Check.Text(actual, "native_launch_sha256"), "ORIGINAL_NATIVE_IDENTITY_SECURITY_STREAMS_OR_LAUNCH_CHANGED");
            Check.That(RegistryAbsent() && Shortcuts.All(x => !File.Exists(x)) && (!Directory.Exists(ProgramRoot) || !Directory.EnumerateFileSystemEntries(ProgramRoot).Any()) && (spec.OriginalCachedInstallerSha256 == "ABSENT" ? !File.Exists(CachedInstaller) : Check.HashFile(CachedInstaller) == Check.Text(baseline, "cached_installer_sha256")), "FRESH_RECOVERY_INCOMPLETE");
        }
    }
}
