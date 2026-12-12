// Internal owned-QA pair effects. Public adapter qualification remains independent.
// Recovery invokes the retained full installer once and compares native observations.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32;
namespace Darshan.Deployment {
    internal sealed class OwnedPairedNsisSpec {
        internal string State { get; set; } internal string ProgramRoot { get; set; }
        internal string FromRelease { get; set; } internal string ToRelease { get; set; }
        internal string RetainedInstaller { get; set; } internal string RetainedInstallerSha256 { get; set; }
        internal string CandidateInstaller { get; set; } internal string CandidateInstallerSha256 { get; set; }
        internal string OriginalUninstallerSha256 { get; set; } internal string CandidateUninstallerSha256 { get; set; }
        internal Dictionary<string, object> OriginalFiles { get; set; } internal Dictionary<string, object> CandidateFiles { get; set; }
        internal NativePreservationScope Preservation { get; set; }
        internal string ProtectedOwnedRecord { get; set; }
        internal string OwnedRecordScope { get; set; }
        internal bool PreserveCachedInstaller { get; set; }
        internal string OriginalCachedInstallerSha256 { get; set; }
    }
    internal sealed class OwnedPairedNsis : IWindowsActions {
        private readonly OwnedPairedNsisSpec spec;
        private string Baseline { get { return Path.Combine(spec.State, "paired-native-baseline.json"); } }
        internal OwnedPairedNsis(OwnedPairedNsisSpec spec) { this.spec = spec; }
        internal static void ValidateOrdinaryInstallation(string program, Dictionary<string, object> files, string uninstaller) {
            Check.That(files != null && files.Count > 3 && files.ContainsKey("DARSHAN-Player.exe") && files.ContainsKey("resources/app.asar"), "ADOPTION_COMPLETE_RUNTIME_REQUIRED");
            foreach (var file in files) { SafePath.Relative(program, file.Key); Check.Digest(file.Value as string ?? ""); } Check.Digest(uninstaller);
            NativeWindowsActions.RequirePrivateOwner(program, WindowsIdentity.GetCurrent().User.Value); NativePreservation.RequireNoHardLinks(new[] { program }); var observed = new OwnedPairedNsis(new OwnedPairedNsisSpec { ProgramRoot = program }); observed.RequireOwnedRegistration(); observed.VerifyRuntime(files, uninstaller); observed.RequireStandardRegistration(files);
        }
        internal static void ValidateStandardCandidateRegistration(string program, Dictionary<string, object> files) { var observed = new OwnedPairedNsis(new OwnedPairedNsisSpec { ProgramRoot = program }); observed.RequireOwnedRegistration(); observed.RequireStandardRegistration(files); }
        internal static void RequireMeasuredPeVersions(string productVersion, string fileVersion) { Check.That(productVersion == "1.0.0.0" && fileVersion == "1.0.0", "NSIS_GENERATED_REGISTRATION_VERSION_UNSUPPORTED"); }
        public void Preflight() {
            string sid = WindowsIdentity.GetCurrent().User.Value;
            Check.That(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator), "UNELEVATED_NORMAL_USER_REQUIRED");
            NativeWindowsActions.RequirePrivateOwner(spec.State, sid); SafePath.Full(spec.ProgramRoot); NativePreservation.RequireNoHardLinks(new[] { spec.ProgramRoot });
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            Check.That(spec.State.StartsWith(local + "\\", StringComparison.OrdinalIgnoreCase) && spec.ProgramRoot.StartsWith(local + "\\", StringComparison.OrdinalIgnoreCase) && SafePath.Disjoint(spec.State, spec.ProgramRoot), "OWNED_PAIR_LOCAL_SEPARATE_STATE_REQUIRED");
            DurableNativeEffect.RequireAllTerminalOrUnstarted(spec.State);
            foreach (string name in new[] { "DARSHAN-Player", "windows-cache-read-guard", Path.GetFileNameWithoutExtension(spec.CandidateInstaller), Path.GetFileNameWithoutExtension(spec.RetainedInstaller), "paired-uninstall-runner" }) foreach (var process in Process.GetProcessesByName(name)) { process.Dispose(); throw new Blocked("PAIR_RELEVANT_PROCESS_RUNNING"); }
            try { using (var mutex = System.Threading.Mutex.OpenExisting("c20b989b-ef2d-54a9-92a4-1e90b8a6cdad")) throw new Blocked("NSIS_APPID_MUTEX_PRESENT"); } catch (System.Threading.WaitHandleCannotBeOpenedException) { }
            SafePath.FileRequired(spec.ProtectedOwnedRecord); NativeWindowsActions.RequirePrivateOwner(Path.GetDirectoryName(spec.ProtectedOwnedRecord), sid);
            var owned = Json.Read(File.ReadAllBytes(spec.ProtectedOwnedRecord));
            Check.That(Check.Text(owned, "sid") == sid && Check.Text(owned, "program_root") == spec.ProgramRoot && Check.Text(owned, "release") == spec.FromRelease && Check.Text(owned, "full_installer_sha256") == spec.RetainedInstallerSha256 && Check.Text(owned, "scope") == (spec.OwnedRecordScope ?? "DISPOSABLE_SEEDED_NSIS_PAIR"), "PROTECTED_OWNED_PAIR_BINDING_MISMATCH");
            Check.That(Check.Text(spec.Preservation.Binding, "sid") == sid && Check.Text(spec.Preservation.Binding, "program_root") == spec.ProgramRoot && Check.Text(spec.Preservation.Binding, "release") == spec.FromRelease, "PAIR_PRESERVATION_BINDING_MISMATCH");
            foreach (string root in spec.Preservation.ProfileRoots) Check.That(SafePath.Disjoint(spec.ProgramRoot, SafePath.Full(root)), "PAIR_PROFILE_RUNTIME_OVERLAP");
            RequireOwnedRegistration(!File.Exists(Baseline));
        }
        public void RequireQualifiedRecovery() {
            Check.That(!String.IsNullOrEmpty(spec.FromRelease) && !String.IsNullOrEmpty(spec.ToRelease) && spec.FromRelease != spec.ToRelease && spec.CandidateInstallerSha256 != spec.RetainedInstallerSha256, "DISTINCT_VERIFIED_FULL_INSTALLERS_REQUIRED");
            foreach (var asset in new[] { new[] { spec.RetainedInstaller, spec.RetainedInstallerSha256 }, new[] { spec.CandidateInstaller, spec.CandidateInstallerSha256 } }) { SafePath.FileRequired(SafePath.Full(asset[0])); Check.That(Check.HashFile(asset[0]) == Check.Digest(asset[1]), "PAIR_FULL_INSTALLER_PIN_MISMATCH"); }
            foreach (var files in new[] { spec.OriginalFiles, spec.CandidateFiles }) { Check.That(files != null && files.Count > 3 && files.ContainsKey("DARSHAN-Player.exe") && files.ContainsKey("resources/app.asar"), "PAIR_COMPLETE_RUNTIME_REQUIRED"); foreach (var item in files) { SafePath.Relative(spec.ProgramRoot, item.Key); Check.Digest(item.Value as string ?? ""); } }
            Check.Digest(spec.OriginalUninstallerSha256); Check.Digest(spec.CandidateUninstallerSha256);
            if (spec.PreserveCachedInstaller) Check.Digest(spec.OriginalCachedInstallerSha256);
            if (!File.Exists(Baseline)) { VerifyRuntime(spec.OriginalFiles, spec.OriginalUninstallerSha256); RequireStandardRegistration(spec.OriginalFiles); }
        }
        private void RequireOwnedRegistration(bool requirePresent = true) {
            const string guid = "c20b989b-ef2d-54a9-92a4-1e90b8a6cdad"; bool observed = false, uninstallObserved = false;
            foreach (RegistryHive hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine }) foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 }) using (var root = RegistryKey.OpenBaseKey(hive, view)) {
                using (var key = root.OpenSubKey(@"Software\" + guid)) if (key != null) { Check.That(hive == RegistryHive.CurrentUser && String.Equals(Convert.ToString(key.GetValue("InstallLocation", "")), spec.ProgramRoot, StringComparison.OrdinalIgnoreCase), "UNRELATED_NSIS_REGISTRATION_PRESERVED"); observed = true; }
                using (var key = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + guid)) if (key != null) { Check.That(hive == RegistryHive.CurrentUser && Convert.ToString(key.GetValue("UninstallString", "")).StartsWith("\"" + spec.ProgramRoot + "\\", StringComparison.OrdinalIgnoreCase), "UNRELATED_NSIS_UNINSTALL_PRESERVED"); uninstallObserved = true; }
                using (var key = root.OpenSubKey(@"Software\Classes\Applications\DARSHAN-Player.exe")) Check.That(key == null, "CUSTOM_APPLICATION_REGISTRATION_UNSUPPORTED");
            }
            Check.That(observed && uninstallObserved || !requirePresent, "OWNED_PAIRED_REGISTRATION_REQUIRED");
        }
        internal static int MeasuredNsisEstimatedSize(long bytes) {
            Check.That(bytes >= 0, "NSIS_ESTIMATED_SIZE_INVALID");
            // electron-builder25.1.8 rounds the uncompressed app archive bytes;
            // APP_*_UNPACKED_SIZE uses ceil, but EstimatedSize does not.
            // Positive integer half-up matches JavaScript Math.round exactly.
            return checked((int)((bytes + 512) / 1024));
        }
        private void RequireStandardRegistration(Dictionary<string, object> files) {
            long bytes = files.Keys.Sum(x => new FileInfo(SafePath.Relative(spec.ProgramRoot, x)).Length); int kilobytes = MeasuredNsisEstimatedSize(bytes);
            var version = FileVersionInfo.GetVersionInfo(Path.Combine(spec.ProgramRoot, "DARSHAN-Player.exe")); RequireMeasuredPeVersions(version.ProductVersion, version.FileVersion);
            const string guid = "c20b989b-ef2d-54a9-92a4-1e90b8a6cdad"; string uninstall = "\"" + Path.Combine(spec.ProgramRoot, "Uninstall DARSHAN-Player.exe") + "\" /currentuser";
            var app = new Dictionary<string, object> { { "InstallLocation", spec.ProgramRoot }, { "KeepShortcuts", "true" }, { "ShortcutName", "DARSHAN-Player" } };
            var removal = new Dictionary<string, object> { { "DisplayIcon", Path.Combine(spec.ProgramRoot, "DARSHAN-Player.exe") + ",0" }, { "DisplayName", "DARSHAN-Player 1.0.0" }, { "DisplayVersion", "1.0.0" }, { "EstimatedSize", kilobytes }, { "NoModify", 1 }, { "NoRepair", 1 }, { "Publisher", "DARSHAN" }, { "QuietUninstallString", uninstall + " /S" }, { "UninstallString", uninstall } };
            foreach (RegistryView view in new[] { RegistryView.Registry64, RegistryView.Registry32 }) using (var hive = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, view)) foreach (var selected in new[] { new KeyValuePair<string, Dictionary<string, object>>(@"Software\" + guid, app), new KeyValuePair<string, Dictionary<string, object>>(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + guid, removal) }) using (var key = hive.OpenSubKey(selected.Key)) {
                Check.That(key != null && key.GetSubKeyNames().Length == 0 && new HashSet<string>(key.GetValueNames(), StringComparer.OrdinalIgnoreCase).SetEquals(selected.Value.Keys), "CUSTOM_NSIS_REGISTRATION_UNSUPPORTED");
                var security = key.GetAccessControl(System.Security.AccessControl.AccessControlSections.Access | System.Security.AccessControl.AccessControlSections.Owner); Check.That(!security.AreAccessRulesProtected && security.GetAccessRules(true, false, typeof(SecurityIdentifier)).Count == 0 && security.GetOwner(typeof(SecurityIdentifier)).Value == WindowsIdentity.GetCurrent().User.Value, "CUSTOM_NSIS_REGISTRATION_ACL_UNSUPPORTED");
                foreach (var value in selected.Value) Check.That(Object.Equals(key.GetValue(value.Key, null, RegistryValueOptions.DoNotExpandEnvironmentNames), value.Value) && key.GetValueKind(value.Key) == (value.Value is int ? RegistryValueKind.DWord : RegistryValueKind.String), "CUSTOM_NSIS_REGISTRATION_VALUE_UNSUPPORTED");
            }
        }
        private void VerifyRuntime(Dictionary<string, object> files, string uninstaller) {
            NativePreservation.RequireNoHardLinks(new[] { spec.ProgramRoot });
            var expected = new Dictionary<string, object>(files, StringComparer.OrdinalIgnoreCase); expected.Add("Uninstall DARSHAN-Player.exe", uninstaller);
            Check.That(Directory.Exists(spec.ProgramRoot), "PAIR_RUNTIME_MISSING"); var actual = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (string path in Directory.GetFiles(spec.ProgramRoot, "*", SearchOption.AllDirectories)) { SafePath.Full(path); string relative = path.Substring(spec.ProgramRoot.Length + 1).Replace('\\', '/'); object hash; Check.That(expected.TryGetValue(relative, out hash) && Check.HashFile(path) == (string)hash, "PAIR_RUNTIME_FILE_MISMATCH"); actual.Add(relative); }
            Check.That(actual.SetEquals(expected.Keys), "PAIR_RUNTIME_FILE_SET_MISMATCH");
        }
        public void PreserveBaseline() {
            Check.That(!File.Exists(Baseline), "PAIR_BASELINE_ALREADY_EXISTS"); VerifyRuntime(spec.OriginalFiles, spec.OriginalUninstallerSha256);
            var snapshot = NativePreservation.Capture(spec.Preservation); snapshot.Validate(); var records = new Dictionary<string, object>(); int index = 0;
            foreach (var record in snapshot.Records.OrderBy(x => x.Key, StringComparer.Ordinal)) {
                string name = "paired-record-" + (index++).ToString("D6") + ".canonical"; byte[] data = Encoding.UTF8.GetBytes(CanonicalValue.Text(record.Value)); NativeWindowsActions.WriteNew(Path.Combine(spec.State, name), data);
                records.Add(record.Key, new Dictionary<string, object> { { "file", name }, { "sha256", Check.Hash(data) } });
            }
            var shortcutPresence = new Dictionary<string, object>(); foreach (string path in spec.Preservation.ShortcutPaths) shortcutPresence.Add(path, Object.Equals(Check.Object(snapshot.Records[PreservationSnapshot.Key("shortcuts", path)], "details")["exists"], true));
            NativeWindowsActions.WriteNew(Baseline, Json.Bytes(new { schema_version = 2, shortcut_baseline_exists = shortcutPresence, sid = WindowsIdentity.GetCurrent().User.Value, program_root = spec.ProgramRoot, from_release = spec.FromRelease, to_release = spec.ToRelease, retained_installer_sha256 = spec.RetainedInstallerSha256, candidate_installer_sha256 = spec.CandidateInstallerSha256, protected_owned_record_sha256 = Check.HashFile(spec.ProtectedOwnedRecord), binding_sha256 = CanonicalValue.Hash(snapshot.Binding), records = records }));
            if (spec.PreserveCachedInstaller) {
                string cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"darshan-player-updater\installer.exe"); string held = Path.Combine(spec.State, "paired-original-cache-held.exe");
                Check.That(Check.HashFile(cache) == spec.OriginalCachedInstallerSha256, "PAIRED_ORIGINAL_CACHE_PIN_MISMATCH"); var directory = new DirectoryInfo(Path.GetDirectoryName(cache));
                NativeFileHold.Hold(cache, held, Path.Combine(spec.State, "paired-cache-hold"), spec.OriginalCachedInstallerSha256, new Dictionary<string, object> { { "sid", WindowsIdentity.GetCurrent().User.Value }, { "creation_ticks", directory.CreationTimeUtc.Ticks.ToString() }, { "write_ticks", directory.LastWriteTimeUtc.Ticks.ToString() }, { "attributes", (int)directory.Attributes } });
            }
            // Preserve exact shortcut identity before NSIS replaces it. Only declared,
            // independently observed shortcuts pointing to this owned program qualify.
            for (int i = 0; i < spec.Preservation.ShortcutPaths.Length; i++) {
                string path = spec.Preservation.ShortcutPaths[i]; if (!File.Exists(path)) continue;
                var link = Check.Object(NativePreservation.Shortcut(path), "link"); Check.That(Check.Text(link, "target").StartsWith(spec.ProgramRoot + "\\", StringComparison.OrdinalIgnoreCase), "UNRELATED_SHORTCUT_PRESERVED");
                string held = Path.Combine(spec.State, "paired-original-shortcut-" + i + ".lnk");
                Check.That(Path.GetPathRoot(path).Equals(Path.GetPathRoot(held), StringComparison.OrdinalIgnoreCase), "SHORTCUT_SAME_VOLUME_HOLD_REQUIRED");
                NativeFileHold.Hold(path, held, Path.Combine(spec.State, "shortcut-hold-" + i), Check.HashFile(path));
            }
        }
        public void InstallCandidate() { Check.That(File.Exists(Baseline), "PAIR_DURABLE_BASELINE_REQUIRED"); ValidateRecoveryInputs(false); DurableNativeEffect.Run(spec.State, "install", spec.CandidateInstaller, "/currentuser /S /D=\"" + spec.ProgramRoot + "\"", 180000, spec.CandidateInstallerSha256); }
        public void VerifyCandidateWithoutElectron() { RequireOwnedRegistration(); VerifyRuntime(spec.CandidateFiles, spec.CandidateUninstallerSha256); RequireStandardRegistration(spec.CandidateFiles); }
        public RuntimeObservation Observe() { try { VerifyCandidateWithoutElectron(); return RuntimeObservation.Candidate; } catch (Blocked) { } try { VerifyRuntime(spec.OriginalFiles, spec.OriginalUninstallerSha256); return RuntimeObservation.Original; } catch (Blocked) { return RuntimeObservation.PartialOrUnknown; } }
        public void Doctor() { throw new Blocked("OWNED_PAIR_RUNTIME_ACCEPTANCE_NOT_REQUESTED"); }
        internal static bool RecoveryRequiresInstaller(string state) { return File.Exists(Path.Combine(state, "install-process-start-intent.json")) || File.Exists(Path.Combine(state, "rollback-process-start-intent.json")); }
        public void RecoverOriginal() {
            Preflight(); Check.That(File.Exists(Baseline), "PAIR_DURABLE_BASELINE_REQUIRED");
            var baseline = Json.Read(File.ReadAllBytes(Baseline)); RequireBaseline(baseline);
            bool reinstall = RecoveryRequiresInstaller(spec.State);
            if (!reinstall && spec.PreserveCachedInstaller && !File.Exists(Path.Combine(spec.State, "paired-cache-hold-intent.json"))) { VerifyOriginalAndRegistration(); return; }
            ValidateRecoveryInputs(true);
            Dictionary<string, object> actualRuntime = null; try { VerifyRuntime(spec.OriginalFiles, spec.OriginalUninstallerSha256); actualRuntime = spec.OriginalFiles; } catch (Blocked) { } if (actualRuntime == null) { try { VerifyRuntime(spec.CandidateFiles, spec.CandidateUninstallerSha256); actualRuntime = spec.CandidateFiles; } catch (Blocked) { } } Check.That(actualRuntime != null, "PARTIAL_PAIRED_REGISTRATION_REQUIRES_EXPLICIT_REVIEW"); RequireStandardRegistration(actualRuntime);
            if (!reinstall) { VerifyRuntime(spec.OriginalFiles, spec.OriginalUninstallerSha256); RequireStandardRegistration(spec.OriginalFiles); }
            else if (File.Exists(Path.Combine(spec.State, "rollback-process-start-intent.json"))) {
                // A known terminal rollback is reconciled by inspecting its complete
                // result. It is never launched again after coordinator loss.
                DurableNativeEffect.RequireAllTerminalOrUnstarted(spec.State);
                VerifyRuntime(spec.OriginalFiles, spec.OriginalUninstallerSha256);
            } else DurableNativeEffect.Run(spec.State, "rollback", spec.RetainedInstaller, "/currentuser /S /D=\"" + spec.ProgramRoot + "\"", 180000, spec.RetainedInstallerSha256);
            VerifyRuntime(spec.OriginalFiles, spec.OriginalUninstallerSha256); RequireOwnedRegistration();
            if (spec.PreserveCachedInstaller) {
                var hold = Json.Read(File.ReadAllBytes(Path.Combine(spec.State, "paired-cache-hold-intent.json"))); string cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"darshan-player-updater\installer.exe"), held = Path.Combine(spec.State, "paired-original-cache-held.exe");
                Check.That(Check.Text(hold, "sid") == WindowsIdentity.GetCurrent().User.Value && Check.Text(hold, "original") == cache && Check.Text(hold, "held") == held && Check.Text(hold, "sha256") == spec.OriginalCachedInstallerSha256, "PAIRED_CACHE_HOLD_BINDING_MISMATCH");
                if (File.Exists(held) && File.Exists(cache)) { Check.That(Check.HashFile(cache) == spec.RetainedInstallerSha256, "PAIRED_CACHE_RECOVERY_UNCERTAIN"); File.Delete(cache); } NativeFileHold.Restore(cache, held, Path.Combine(spec.State, "paired-cache-hold"), spec.OriginalCachedInstallerSha256);
                string directory = Path.GetDirectoryName(cache); Directory.SetCreationTimeUtc(directory, new DateTime(Int64.Parse(Check.Text(hold, "creation_ticks"), System.Globalization.CultureInfo.InvariantCulture), DateTimeKind.Utc)); Directory.SetLastWriteTimeUtc(directory, new DateTime(Int64.Parse(Check.Text(hold, "write_ticks"), System.Globalization.CultureInfo.InvariantCulture), DateTimeKind.Utc)); File.SetAttributes(directory, (FileAttributes)Convert.ToInt32(hold["attributes"], System.Globalization.CultureInfo.InvariantCulture));
            }
            for (int i = 0; i < spec.Preservation.ShortcutPaths.Length; i++) {
                string path = spec.Preservation.ShortcutPaths[i], held = Path.Combine(spec.State, "paired-original-shortcut-" + i + ".lnk");
                string prefix = Path.Combine(spec.State, "shortcut-hold-" + i); if (!File.Exists(prefix + "-intent.json")) { Check.That(!File.Exists(held), "ORPHANED_SHORTCUT_HOLD"); continue; }
                var intent = Json.Read(File.ReadAllBytes(prefix + "-intent.json"));
                NativeFileHold.Validate(path, held, prefix, Check.Text(intent, "sha256"), true);
                if (File.Exists(held) && File.Exists(path)) { var link = Check.Object(NativePreservation.Shortcut(path), "link"); Check.That(Check.Text(link, "target").StartsWith(spec.ProgramRoot + "\\", StringComparison.OrdinalIgnoreCase), "UNRELATED_RECOVERY_SHORTCUT_PRESERVED"); File.Delete(path); }
                NativeFileHold.Restore(path, held, prefix, Check.Text(intent, "sha256"));
            }
        }
        private void ValidateRecoveryInputs(bool recovery) {
            var baseline = Json.Read(File.ReadAllBytes(Baseline)); RequireBaseline(baseline);
            Check.That(baseline.ContainsKey("schema_version") && Object.Equals(baseline["schema_version"], 2) && new HashSet<string>(Check.Object(baseline, "shortcut_baseline_exists").Keys, StringComparer.OrdinalIgnoreCase).SetEquals(spec.Preservation.ShortcutPaths), "PAIRED_V2_SHORTCUT_BASELINE_REQUIRED");
            foreach (var saved in Check.Object(baseline, "records").Values.Cast<Dictionary<string, object>>()) Check.That(Check.HashFile(SafePath.Relative(spec.State, Check.Text(saved, "file"))) == Check.Text(saved, "sha256"), "PAIR_NATIVE_BASELINE_CHANGED_BEFORE_EFFECT");
            string cache = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"darshan-player-updater\installer.exe");
            if (File.Exists(cache)) { string hash = Check.HashFile(cache); Check.That(hash == spec.CandidateInstallerSha256 || hash == spec.RetainedInstallerSha256 || (recovery && spec.PreserveCachedInstaller && hash == spec.OriginalCachedInstallerSha256 && !File.Exists(Path.Combine(spec.State, "paired-original-cache-held.exe"))), "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED_BEFORE_PAIR_EFFECT"); }
            if (spec.PreserveCachedInstaller) {
                var hold = Json.Read(File.ReadAllBytes(Path.Combine(spec.State, "paired-cache-hold-intent.json"))); string held = Path.Combine(spec.State, "paired-original-cache-held.exe");
                Check.That(Check.Text(hold, "sid") == WindowsIdentity.GetCurrent().User.Value && Check.Text(hold, "original") == cache && Check.Text(hold, "held") == held && Check.Text(hold, "sha256") == spec.OriginalCachedInstallerSha256, "PAIRED_CACHE_HOLD_BINDING_MISMATCH");
                NativeFileHold.Validate(cache, held, Path.Combine(spec.State, "paired-cache-hold"), spec.OriginalCachedInstallerSha256, recovery);
                if (!File.Exists(held)) VerifyRuntime(spec.OriginalFiles, spec.OriginalUninstallerSha256);
                if (!recovery) Check.That(!File.Exists(cache), "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED_BEFORE_PAIR_EFFECT");
            }
            for (int i = 0; i < spec.Preservation.ShortcutPaths.Length; i++) { string held = Path.Combine(spec.State, "paired-original-shortcut-" + i + ".lnk"), prefix = Path.Combine(spec.State, "shortcut-hold-" + i); if (!File.Exists(prefix + "-intent.json")) { bool originallyPresent = Object.Equals(Check.Object(baseline, "shortcut_baseline_exists")[spec.Preservation.ShortcutPaths[i]], true); Check.That(!File.Exists(held) && (!originallyPresent || (recovery && !RecoveryRequiresInstaller(spec.State))) && (recovery || !File.Exists(spec.Preservation.ShortcutPaths[i])), "ORIGINAL_SHORTCUT_NOT_DURABLY_HELD_BEFORE_EFFECT"); continue; } var hold = Json.Read(File.ReadAllBytes(prefix + "-intent.json")); NativeFileHold.Validate(spec.Preservation.ShortcutPaths[i], held, prefix, Check.Text(hold, "sha256"), recovery); }
        }
        internal void RebindRestoredOwnedRecord(ProfileCheckpoint checkpoint) {
            Check.That(checkpoint != null && spec.OwnedRecordScope == "SIGNED_ADOPTED_NSIS_PAIR", "VERIFIED_PAIRED_CHECKPOINT_REQUIRED");
            string restored = checkpoint.RestoredOwnedRecordPath(spec.State, Check.Text(spec.Preservation.Binding, "profile_root"), spec.ProtectedOwnedRecord);
            var baseline = Json.Read(File.ReadAllBytes(Baseline)); RequireBaselineRecord(baseline, restored);
            spec.ProtectedOwnedRecord = restored;
        }
        private void RequireBaseline(Dictionary<string, object> baseline) { RequireBaselineRecord(baseline, spec.ProtectedOwnedRecord); }
        private void RequireBaselineRecord(Dictionary<string, object> baseline, string ownedRecord) {
            Check.That(Check.Text(baseline, "sid") == WindowsIdentity.GetCurrent().User.Value && Check.Text(baseline, "program_root") == spec.ProgramRoot && Check.Text(baseline, "from_release") == spec.FromRelease && Check.Text(baseline, "to_release") == spec.ToRelease && Check.Text(baseline, "retained_installer_sha256") == spec.RetainedInstallerSha256 && Check.Text(baseline, "candidate_installer_sha256") == spec.CandidateInstallerSha256 && Check.Text(baseline, "protected_owned_record_sha256") == Check.HashFile(ownedRecord), "PAIRED_RECOVERY_BASELINE_BINDING_MISMATCH");
        }
        public void VerifyOriginalAndRegistration() {
            RequireOwnedRegistration(); VerifyRuntime(spec.OriginalFiles, spec.OriginalUninstallerSha256);
            var baseline = Json.Read(File.ReadAllBytes(Baseline)); RequireBaseline(baseline); var snapshot = NativePreservation.Capture(spec.Preservation);
            Check.That(Check.Text(baseline, "binding_sha256") == CanonicalValue.Hash(snapshot.Binding), "PAIR_NATIVE_BINDING_CHANGED"); var records = Check.Object(baseline, "records");
            Check.That(new HashSet<string>(records.Keys, StringComparer.OrdinalIgnoreCase).SetEquals(snapshot.Records.Keys), "PAIR_NATIVE_RECORD_SET_CHANGED");
            foreach (var record in snapshot.Records) {
                var saved = Check.Object(records, record.Key); string file = SafePath.Relative(spec.State, Check.Text(saved, "file")); Check.That(Check.HashFile(file) == Check.Text(saved, "sha256"), "PAIR_NATIVE_BASELINE_CHANGED");
                // Runtime is deliberately replaced by the full installer; all bytes are
                // independently pinned above. Profile/registration/launch are exact.
                if (Check.Text(record.Value, "area") == "runtime") continue;
                Check.That(File.ReadAllText(file, new UTF8Encoding(false, true)) == CanonicalValue.Text(record.Value), "PAIR_NATIVE_PRESERVATION_CHANGED_" + record.Key);
            }
        }
    }
}
