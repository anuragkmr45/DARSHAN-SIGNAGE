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
using System.Security.AccessControl;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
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
    // V2 deliberately freezes Access inheritance before a same-volume hold. Every
    // phase records exact native identity; only the bound restore may reset Access
    // and creation time, followed by complete original native equality.
    internal static class NativeFileHold {
        internal static Action<string> Checkpoint = null;
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool SetFileSecurityW(string path, uint information, byte[] descriptor);
        private static void Point(string phase) { if (Checkpoint != null) Checkpoint(phase); }
        private static string Hash(Dictionary<string, object> value, params string[] excluded) { var copy = new Dictionary<string, object>(value); foreach (string name in excluded) copy.Remove(name); return CanonicalValue.Hash(copy); }
        private static Dictionary<string, object> Read(string path) { SafePath.FileRequired(path); NativeWindowsActions.RequirePrivateOwner(Path.GetDirectoryName(path), WindowsIdentity.GetCurrent().User.Value); NativePreservation.RequireNoHardLinks(new[] { path }); return Json.Read(File.ReadAllBytes(path)); }
        private static void Write(string path, object value) { NativeWindowsActions.WriteNew(path, Json.Bytes(value)); }
        private static Dictionary<string, object> Entry(string path) { SafePath.FileRequired(path); var value = NativePreservation.EntryIdentity(path); Check.That(Convert.ToUInt32(value["hard_link_count"], CultureInfo.InvariantCulture) == 1, "NATIVE_HOLD_SINGLE_LINK_REQUIRED"); return value; }
        private static string Security(Dictionary<string, object> entry) { return Convert.ToBase64String((byte[])entry["security_descriptor"]); }
        private static string Creation(Dictionary<string, object> entry) { return Convert.ToString(entry["creation_filetime"], CultureInfo.InvariantCulture); }
        private static string ParentSecurity(string path) { return Check.Hash(Directory.GetAccessControl(Path.GetDirectoryName(path), AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group).GetSecurityDescriptorBinaryForm()); }
        private static string Aces(byte[] bytes, bool convertInherited) { var sd = new RawSecurityDescriptor(bytes, 0); Check.That(sd.DiscretionaryAcl != null, "NATIVE_HOLD_NULL_DACL_REFUSED"); var rows = new List<string>(); foreach (GenericAce ace in sd.DiscretionaryAcl) { byte[] raw = new byte[ace.BinaryLength]; ace.GetBinaryForm(raw, 0); if (convertInherited) raw[1] = (byte)(raw[1] & ~(byte)AceFlags.Inherited); rows.Add(Convert.ToBase64String(raw)); } return String.Join("|", rows.OrderBy(x => x, StringComparer.Ordinal)); }
        private static void Principals(string original, string current) { var a = new RawSecurityDescriptor(Convert.FromBase64String(original), 0); var b = new RawSecurityDescriptor(Convert.FromBase64String(current), 0); Check.That(Object.Equals(a.Owner, b.Owner) && Object.Equals(a.Group, b.Group), "NATIVE_HOLD_OWNER_GROUP_CHANGED"); }
        private static void ProtectedTransition(Dictionary<string, object> intent, Dictionary<string, object> current) { string original = Check.Text(intent, "original_security_base64"), after = Security(current); Principals(original, after); var sd = new RawSecurityDescriptor(Convert.FromBase64String(after), 0); Check.That((sd.ControlFlags & ControlFlags.DiscretionaryAclProtected) != 0 && Aces(Convert.FromBase64String(original), true) == Aces(Convert.FromBase64String(after), false), "NATIVE_HOLD_PROTECTED_ACCESS_CHANGED"); Check.That(Hash(current, "security_descriptor") == Check.Text(intent, "without_security_sha256"), "NATIVE_HOLD_NON_SECURITY_IDENTITY_CHANGED"); }
        private static Dictionary<string, object> Intent(string original, string held, string prefix, string expected) { var value = Read(prefix + "-intent.json"); Check.That(Check.Text(value, "original") == original && Check.Text(value, "held") == held && Check.Text(value, "sha256") == expected, "NATIVE_HOLD_BINDING_CHANGED"); return value; }
        private static bool V2(Dictionary<string, object> value) { return value.ContainsKey("schema_version") && Object.Equals(value["schema_version"], 2); }
        private static bool OriginalExact(string original, Dictionary<string, object> intent) { return File.Exists(original) && CanonicalValue.Hash(Entry(original)) == Check.Text(intent, "native_identity_sha256"); }
        private static Dictionary<string, object> Protection(string prefix, Dictionary<string, object> intent) { var result = Read(prefix + "-protection-result.json"); Check.That(Object.Equals(result["schema_version"], 2) && Check.Text(result, "intent_sha256") == Check.HashFile(prefix + "-intent.json"), "NATIVE_HOLD_PROTECTION_RECEIPT_CHANGED"); return result; }
        // The old managed Access setter can add only the AI control bit on this
        // measured legacy descriptor shape. This exact byte variant is progress,
        // never a generic ACL drift allowance or permission to normalize an ACL.
        private static string ManagedAutoInherited(string original) { byte[] bytes = Convert.FromBase64String(original); var sd = new RawSecurityDescriptor(bytes, 0); if ((sd.ControlFlags & (ControlFlags.DiscretionaryAclProtected | ControlFlags.DiscretionaryAclAutoInherited)) != 0 || (sd.ControlFlags & ControlFlags.SelfRelative) == 0 || sd.DiscretionaryAcl == null) return null; Check.That(bytes.Length >= 20, "NATIVE_HOLD_ORIGINAL_DESCRIPTOR_INVALID"); bytes[3] = (byte)(bytes[3] | 4); return Convert.ToBase64String(bytes); }
        private static void ExactAccessIntent(string original, string prefix, Dictionary<string, object> intent, bool create) {
            string path = prefix + "-restore-exact-access-intent.json", before = ManagedAutoInherited(Check.Text(intent, "original_security_base64")); Check.That(before != null, "NATIVE_HOLD_EXACT_ACCESS_SHAPE_UNSUPPORTED");
            if (create && !File.Exists(path)) Write(path, new { schema_version = 1, kind = "RESTORE_ORIGINAL_NO_AUTO_INHERITED_FILE_DACL", api = "SetFileSecurityW_DACL_SECURITY_INFORMATION", original = original, metadata_intent_sha256 = Check.HashFile(prefix + "-restore-metadata-intent.json"), move_result_sha256 = Check.HashFile(prefix + "-restore-move-result.json"), original_identity_sha256 = Check.Text(intent, "native_identity_sha256"), without_security_creation_sha256 = Check.Text(intent, "without_security_creation_sha256"), expected_before_security_base64 = before, expected_after_security_base64 = Check.Text(intent, "original_security_base64") });
            var bound = Read(path); Check.That(Object.Equals(bound["schema_version"], 1) && Check.Text(bound, "kind") == "RESTORE_ORIGINAL_NO_AUTO_INHERITED_FILE_DACL" && Check.Text(bound, "api") == "SetFileSecurityW_DACL_SECURITY_INFORMATION" && Check.Text(bound, "original") == original && Check.Text(bound, "metadata_intent_sha256") == Check.HashFile(prefix + "-restore-metadata-intent.json") && Check.Text(bound, "move_result_sha256") == Check.HashFile(prefix + "-restore-move-result.json") && Check.Text(bound, "original_identity_sha256") == Check.Text(intent, "native_identity_sha256") && Check.Text(bound, "without_security_creation_sha256") == Check.Text(intent, "without_security_creation_sha256") && Check.Text(bound, "expected_before_security_base64") == before && Check.Text(bound, "expected_after_security_base64") == Check.Text(intent, "original_security_base64"), "NATIVE_HOLD_EXACT_ACCESS_INTENT_CHANGED");
        }
        private static void RestoreProgress(string original, string prefix, Dictionary<string, object> intent) {
            var move = Read(prefix + "-restore-move-result.json"); Check.That(Check.Text(move, "security_base64") == SecurityFromProtection(prefix), "NATIVE_HOLD_RESTORE_MOVE_ACCESS_CHANGED"); Check.That(Check.Text(move, "restore_intent_sha256") == Check.HashFile(prefix + "-restore-intent.json"), "NATIVE_HOLD_RESTORE_MOVE_RECEIPT_CHANGED"); var request = Read(prefix + "-restore-intent.json"); Check.That(Check.Text(request, "hold_intent_sha256") == Check.HashFile(prefix + "-intent.json") && Check.Text(request, "protection_result_sha256") == Check.HashFile(prefix + "-protection-result.json"), "NATIVE_HOLD_RESTORE_INTENT_CHANGED");
            var current = Entry(original); Check.That(Hash(current, "security_descriptor", "creation_filetime") == Check.Text(intent, "without_security_creation_sha256"), "NATIVE_HOLD_RESTORE_OTHER_IDENTITY_CHANGED"); Principals(Check.Text(intent, "original_security_base64"), Security(current));
            bool metadata = File.Exists(prefix + "-restore-metadata-intent.json"); if (metadata) { var meta = Read(prefix + "-restore-metadata-intent.json"); Check.That(Check.Text(meta, "move_result_sha256") == Check.HashFile(prefix + "-restore-move-result.json") && Check.Text(meta, "original_identity_sha256") == Check.Text(intent, "native_identity_sha256"), "NATIVE_HOLD_METADATA_INTENT_CHANGED"); } Check.That((Security(current) == Check.Text(move, "security_base64") || (metadata && (Security(current) == Check.Text(intent, "original_security_base64") || Security(current) == ManagedAutoInherited(Check.Text(intent, "original_security_base64"))))) && (Creation(current) == Check.Text(move, "creation_filetime") || (metadata && Creation(current) == Check.Text(intent, "original_creation_filetime"))), "NATIVE_HOLD_UNEXPECTED_RESTORE_METADATA"); if (File.Exists(prefix + "-restore-exact-access-intent.json") || File.Exists(prefix + "-restore-exact-access-result.json")) ExactAccessIntent(original, prefix, intent, false);
            if (File.Exists(prefix + "-restore-exact-access-result.json")) { var result = Read(prefix + "-restore-exact-access-result.json"); Check.That(Object.Equals(result["schema_version"], 1) && Check.Text(result, "intent_sha256") == Check.HashFile(prefix + "-restore-exact-access-intent.json") && Check.Text(result, "actual_security_sha256") == Check.Hash(Convert.FromBase64String(Check.Text(intent, "original_security_base64"))) && Check.Text(result, "actual_identity_sha256") == Check.Hash(Encoding.UTF8.GetBytes(Check.Text(result, "actual_native_canonical"))) && Security(current) == Check.Text(intent, "original_security_base64"), "NATIVE_HOLD_COMPLETED_EXACT_ACCESS_DRIFT"); }
        }
        internal static void Hold(string original, string held, string prefix, string expected, Dictionary<string, object> extras = null) {
            SafePath.Full(original); SafePath.Full(held); NativeWindowsActions.RequirePrivateOwner(Path.GetDirectoryName(held), WindowsIdentity.GetCurrent().User.Value); Check.That(Path.GetPathRoot(original).Equals(Path.GetPathRoot(held), StringComparison.OrdinalIgnoreCase) && !File.Exists(held) && !Directory.Exists(held), "NATIVE_HOLD_NEW_SAME_VOLUME_PATH_REQUIRED");
            var value = new Dictionary<string, object> { { "schema_version", 2 }, { "kind", "PROTECTED_ACCESS_SAME_VOLUME_FILE_HOLD" }, { "original", original }, { "held", held }, { "sha256", expected } };
            if (expected == "ABSENT") { Check.That(!File.Exists(original) && !Directory.Exists(original), "NATIVE_HOLD_ORIGINAL_ABSENCE_CHANGED"); value.Add("native_identity_sha256", "ABSENT"); }
            else { Check.That(Check.HashFile(original) == Check.Digest(expected), "NATIVE_HOLD_ORIGINAL_HASH_CHANGED"); var before = Entry(original); value.Add("native_identity_sha256", CanonicalValue.Hash(before)); value.Add("original_native_canonical", CanonicalValue.Text(before)); value.Add("without_security_sha256", Hash(before, "security_descriptor")); value.Add("without_security_creation_sha256", Hash(before, "security_descriptor", "creation_filetime")); value.Add("original_security_base64", Security(before)); value.Add("original_creation_filetime", Creation(before)); value.Add("original_parent_security_sha256", ParentSecurity(original)); value.Add("hold_parent_security_sha256", ParentSecurity(held)); }
            if (extras != null) foreach (var pair in extras) { Check.That(!value.ContainsKey(pair.Key), "NATIVE_HOLD_EXTRA_BINDING_COLLISION"); value.Add(pair.Key, pair.Value); }
            Write(prefix + "-intent.json", value); Point("hold-intent");
            if (expected == "ABSENT") { Write(prefix + "-result.json", new { schema_version = 2, intent_sha256 = Check.HashFile(prefix + "-intent.json"), held_sha256 = "ABSENT", held_native_canonical = "ABSENT", held_identity_sha256 = "ABSENT" }); Point("hold-result"); return; }
            var access = File.GetAccessControl(original, AccessControlSections.Access); access.SetAccessRuleProtection(true, true); File.SetAccessControl(original, access); Point("hold-protected"); var prepared = Entry(original); ProtectedTransition(value, prepared); Write(prefix + "-protection-result.json", new { schema_version = 2, intent_sha256 = Check.HashFile(prefix + "-intent.json"), protected_native_canonical = CanonicalValue.Text(prepared), protected_security_base64 = Security(prepared), protected_identity_sha256 = CanonicalValue.Hash(prepared) }); Point("hold-protection-result");
            Check.That(ParentSecurity(held) == Check.Text(value, "hold_parent_security_sha256"), "NATIVE_HOLD_PARENT_SECURITY_CHANGED"); File.Move(original, held); Point("hold-moved"); var after = Entry(held); Check.That(CanonicalValue.Text(after) == CanonicalValue.Text(prepared), "NATIVE_HOLD_MOVE_IDENTITY_CHANGED"); Write(prefix + "-result.json", new { schema_version = 2, intent_sha256 = Check.HashFile(prefix + "-intent.json"), protection_result_sha256 = Check.HashFile(prefix + "-protection-result.json"), held_sha256 = Check.HashFile(held), held_native_canonical = CanonicalValue.Text(after), held_identity_sha256 = CanonicalValue.Hash(after) }); Point("hold-result");
        }
        internal static void Validate(string original, string held, string prefix, string expected, bool recovery) {
            var intent = Intent(original, held, prefix, expected); Check.That(!Directory.Exists(held), "NATIVE_HOLD_UNEXPECTED_DIRECTORY"); if (expected == "ABSENT") { Check.That(!File.Exists(held), "NATIVE_HOLD_UNEXPECTED_ABSENT_FILE"); if (V2(intent)) { var absent = Read(prefix + "-result.json"); Check.That(Check.Text(absent, "intent_sha256") == Check.HashFile(prefix + "-intent.json") && Check.Text(absent, "held_sha256") == "ABSENT", "NATIVE_HOLD_ABSENCE_RECEIPT_CHANGED"); } return; }
            if (!File.Exists(held)) {
                Check.That(recovery, "NATIVE_HOLD_MISSING_BEFORE_EFFECT"); if (OriginalExact(original, intent)) return; Check.That(!File.Exists(prefix + "-restore-result.json"), "NATIVE_HOLD_COMPLETED_ORIGINAL_DRIFT");
                Check.That(V2(intent), "LEGACY_NATIVE_HOLD_NOT_EXACT"); if (File.Exists(prefix + "-restore-move-result.json")) { RestoreProgress(original, prefix, intent); return; }
                var protectedReceipt = Protection(prefix, intent); Check.That(!File.Exists(prefix + "-result.json") && CanonicalValue.Text(Entry(original)) == Check.Text(protectedReceipt, "protected_native_canonical"), "NATIVE_HOLD_ORIGINAL_NOT_EXACT_PREPARED"); return;
            }
            Check.That(V2(intent), "LEGACY_NATIVE_HOLD_REQUIRES_EXACT_RESTORED_ORIGINAL"); var entry = Entry(held); Check.That(Check.HashFile(held) == expected, "NATIVE_HOLD_CONTENT_CHANGED"); var protection = Protection(prefix, intent); ProtectedTransition(intent, entry);
            var result = Read(prefix + "-result.json"); Check.That(Object.Equals(result["schema_version"], 2) && Check.Text(result, "intent_sha256") == Check.HashFile(prefix + "-intent.json") && Check.Text(result, "protection_result_sha256") == Check.HashFile(prefix + "-protection-result.json") && Check.Text(result, "held_sha256") == expected && Check.Text(result, "held_native_canonical") == CanonicalValue.Text(entry) && Check.Text(result, "held_identity_sha256") == CanonicalValue.Hash(entry) && Check.Text(protection, "protected_native_canonical") == CanonicalValue.Text(entry), "NATIVE_HOLD_POST_RECEIPT_CHANGED");
        }
        internal static void Restore(string original, string held, string prefix, string expected) {
            var intent = Intent(original, held, prefix, expected); Check.That(expected != "ABSENT", "NATIVE_HOLD_ABSENT_RESTORE_UNSUPPORTED"); if (!File.Exists(held) && OriginalExact(original, intent)) return; Validate(original, held, prefix, expected, true); Check.That(V2(intent), "LEGACY_NATIVE_HOLD_RESTORE_REQUIRES_EXACT_ORIGINAL");
            string restore = prefix + "-restore-intent.json"; if (!File.Exists(restore)) Write(restore, new { schema_version = 2, hold_intent_sha256 = Check.HashFile(prefix + "-intent.json"), protection_result_sha256 = Check.HashFile(prefix + "-protection-result.json"), original = original, held = held }); Point("restore-intent"); var boundRestore = Read(restore); Check.That(Check.Text(boundRestore, "hold_intent_sha256") == Check.HashFile(prefix + "-intent.json") && Check.Text(boundRestore, "protection_result_sha256") == Check.HashFile(prefix + "-protection-result.json"), "NATIVE_HOLD_RESTORE_INTENT_CHANGED");
            if (!File.Exists(prefix + "-restore-move-result.json")) {
                bool moved = File.Exists(held); if (moved) { Check.That(!File.Exists(original) && !Directory.Exists(original), "NATIVE_HOLD_RESTORE_TARGET_NOT_ABSENT"); Check.That(ParentSecurity(original) == Check.Text(intent, "original_parent_security_sha256"), "NATIVE_HOLD_ORIGINAL_PARENT_SECURITY_CHANGED"); File.Move(held, original); Point("restore-moved"); }
                var current = Entry(original); Check.That(Hash(current, "security_descriptor", "creation_filetime") == Check.Text(intent, "without_security_creation_sha256"), "NATIVE_HOLD_RESTORE_OTHER_IDENTITY_CHANGED"); Check.That(Security(current) == SecurityFromProtection(prefix), "NATIVE_HOLD_RESTORE_PROTECTED_ACCESS_CHANGED");
                Write(prefix + "-restore-move-result.json", new { schema_version = 2, kind = moved ? "SAME_VOLUME_RETURN" : "PROTECTED_ORIGINAL_NOT_MOVED", restore_intent_sha256 = Check.HashFile(restore), native_canonical = CanonicalValue.Text(current), security_base64 = Security(current), creation_filetime = Creation(current) }); Point("restore-move-result");
            }
            RestoreProgress(original, prefix, intent); string metadata = prefix + "-restore-metadata-intent.json"; if (!File.Exists(metadata)) Write(metadata, new { schema_version = 2, move_result_sha256 = Check.HashFile(prefix + "-restore-move-result.json"), original_identity_sha256 = Check.Text(intent, "native_identity_sha256") }); var meta = Read(metadata); Check.That(Check.Text(meta, "move_result_sha256") == Check.HashFile(prefix + "-restore-move-result.json") && Check.Text(meta, "original_identity_sha256") == Check.Text(intent, "native_identity_sha256"), "NATIVE_HOLD_METADATA_INTENT_CHANGED"); Point("restore-metadata-intent");
            using (var pinned = new FileStream(original, FileMode.Open, FileAccess.Read, FileShare.ReadWrite)) {
                // Denying delete sharing pins the verified inode through both Access
                // setters and creation-time restoration; neither API changes owner/group.
                Check.That(pinned.Length > 0, "NATIVE_HOLD_ORIGINAL_FILE_EMPTY"); RestoreProgress(original, prefix, intent); string desired = Check.Text(intent, "original_security_base64"), managed = ManagedAutoInherited(desired), currentSecurity = Security(Entry(original));
                if (currentSecurity != desired && currentSecurity != managed) { var sd = new FileSecurity(); sd.SetSecurityDescriptorBinaryForm(Convert.FromBase64String(desired), AccessControlSections.Access); File.SetAccessControl(original, sd); } Point("restore-access");
                currentSecurity = Security(Entry(original)); Check.That(currentSecurity == desired || (managed != null && currentSecurity == managed), "NATIVE_HOLD_MANAGED_ACCESS_RESULT_NOT_EXACT");
                if (currentSecurity != desired) {
                    ExactAccessIntent(original, prefix, intent, true); Point("restore-exact-access-intent"); RestoreProgress(original, prefix, intent); Check.That(Security(Entry(original)) == managed, "NATIVE_HOLD_EXACT_ACCESS_SOURCE_CHANGED");
                    Check.That(SetFileSecurityW(original, 4, Convert.FromBase64String(desired)), "NATIVE_HOLD_EXACT_FILE_DACL_RESTORE_FAILED_WIN32_" + Marshal.GetLastWin32Error()); Point("restore-exact-access"); var exact = Entry(original); Check.That(Security(exact) == desired && Hash(exact, "security_descriptor", "creation_filetime") == Check.Text(intent, "without_security_creation_sha256"), "NATIVE_HOLD_EXACT_ACCESS_READBACK_CHANGED");
                    if (!File.Exists(prefix + "-restore-exact-access-result.json")) Write(prefix + "-restore-exact-access-result.json", new { schema_version = 1, intent_sha256 = Check.HashFile(prefix + "-restore-exact-access-intent.json"), actual_native_canonical = CanonicalValue.Text(exact), actual_identity_sha256 = CanonicalValue.Hash(exact), actual_security_sha256 = Check.Hash(Convert.FromBase64String(desired)) }); Point("restore-exact-access-result");
                }
                if (Creation(Entry(original)) != Check.Text(intent, "original_creation_filetime")) File.SetCreationTimeUtc(original, DateTime.FromFileTimeUtc(Int64.Parse(Check.Text(intent, "original_creation_filetime"), CultureInfo.InvariantCulture))); Point("restore-creation");
                Check.That(OriginalExact(original, intent), "NATIVE_HOLD_FINAL_ORIGINAL_IDENTITY_NOT_EXACT"); if (!File.Exists(prefix + "-restore-result.json")) Write(prefix + "-restore-result.json", new { schema_version = 2, metadata_intent_sha256 = Check.HashFile(metadata), original_identity_sha256 = Check.Text(intent, "native_identity_sha256") }); Point("restore-result");
            }
        }
        private static string SecurityFromProtection(string prefix) { var value = Read(prefix + "-protection-result.json"); return Check.Text(value, "protected_security_base64"); }
    }
    // Fresh ABSENT recovery removes only the installed, terminal-child-bound empty
    // root. A kernel DELETE handle pins that same inode through final readback.
    internal static class NativeOwnedEmptyDirectory {
        internal static Action<string> Checkpoint = null;
        [StructLayout(LayoutKind.Sequential)] private struct Information { internal uint Attributes; internal System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write; internal uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct StreamInformation { internal long Size; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 296)] internal string Name; }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Information information);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool SetFileInformationByHandle(SafeFileHandle handle, int informationClass, ref int information, uint size);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr FindFirstStreamW(string path, int level, out StreamInformation data, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool FindNextStreamW(IntPtr handle, out StreamInformation data);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool FindClose(IntPtr handle);
        private static void Point(string phase) { if (Checkpoint != null) Checkpoint(phase); }
        private static Dictionary<string, object> Read(string path) { SafePath.FileRequired(path); NativeWindowsActions.RequirePrivateOwner(Path.GetDirectoryName(path), WindowsIdentity.GetCurrent().User.Value); NativePreservation.RequireNoHardLinks(new[] { path }); return Json.Read(File.ReadAllBytes(path)); }
        private static Dictionary<string, object> Root(string path, bool empty) { var tree = NativePreservation.FileTree(path); Check.That(Object.Equals(tree["exists"], true), "OWNED_PROGRAM_ROOT_MISSING"); var entries = Check.Object(tree, "entries"); var root = Check.Object(entries, "."); Check.That(Object.Equals(root["directory"], true) && Check.Text(root, "owner_sid") == WindowsIdentity.GetCurrent().User.Value && (!empty || entries.Count == 1), "OWNED_PROGRAM_ROOT_NOT_EMPTY_OR_OWNED"); return root; }
        private static string Hash(Dictionary<string, object> entry) { var stable = new Dictionary<string, object>(entry); stable.Remove("write_filetime"); return CanonicalValue.Hash(stable); }
        private static long Stamp(System.Runtime.InteropServices.ComTypes.FILETIME value) { return ((long)value.dwHighDateTime << 32) | (uint)value.dwLowDateTime; }
        private static Dictionary<string, object> Streams(string path) { var values = new Dictionary<string, object>(); StreamInformation data; IntPtr find = FindFirstStreamW(path, 0, out data, 0); if (find == new IntPtr(-1)) { Check.That(Marshal.GetLastWin32Error() == 38, "OWNED_ROOT_STREAM_ENUMERATION_FAILED"); return values; } try { do { Check.That(data.Name.StartsWith(":", StringComparison.Ordinal) && data.Name.EndsWith(":$DATA", StringComparison.Ordinal) && !data.Name.Contains("\\") && !data.Name.Contains("/"), "OWNED_ROOT_STREAM_NAME_INVALID"); using (var handle = CreateFile(path + data.Name, 0x80000000, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) { Check.That(!handle.IsInvalid, "OWNED_ROOT_STREAM_OPEN_FAILED"); using (var stream = new FileStream(handle, FileAccess.Read)) using (var sha = System.Security.Cryptography.SHA256.Create()) { Check.That(stream.Length == data.Size, "OWNED_ROOT_STREAM_CHANGED"); values.Add(data.Name, new Dictionary<string, object> { { "bytes", stream.Length }, { "sha256", BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant() } }); } } } while (FindNextStreamW(find, out data)); Check.That(Marshal.GetLastWin32Error() == 38, "OWNED_ROOT_STREAM_ENUMERATION_INCOMPLETE"); } finally { FindClose(find); } return values; }
        internal static void Record(string path, string prefix, string installResultSha256) { SafePath.Full(path); Check.Digest(installResultSha256); if (File.Exists(prefix + ".json")) { RequireRecorded(path, prefix, installResultSha256, false); return; } var root = Root(path, false); NativeWindowsActions.WriteNew(prefix + ".json", Json.Bytes(new { schema_version = 1, kind = "TERMINAL_INSTALL_OWNED_PROGRAM_ROOT", program = path, sid = WindowsIdentity.GetCurrent().User.Value, install_result_sha256 = installResultSha256, native_root_canonical = CanonicalValue.Text(root), stable_root_sha256 = Hash(root) })); Point("root-recorded"); }
        internal static void RequireRecorded(string path, string prefix, string installResultSha256, bool empty) { var receipt = Read(prefix + ".json"); Check.That(Object.Equals(receipt["schema_version"], 1) && Check.Text(receipt, "kind") == "TERMINAL_INSTALL_OWNED_PROGRAM_ROOT" && Check.Text(receipt, "program") == path && Check.Text(receipt, "sid") == WindowsIdentity.GetCurrent().User.Value && Check.Text(receipt, "install_result_sha256") == installResultSha256 && Check.Text(receipt, "stable_root_sha256") == Hash(Root(path, empty)), "OWNED_PROGRAM_ROOT_IDENTITY_CHANGED"); }
        internal static void Remove(string path, string prefix, string installResultSha256, string uninstallResultSha256) {
            Check.Digest(installResultSha256); Check.Digest(uninstallResultSha256); string intent = prefix + "-delete-intent.json", result = prefix + "-delete-result.json";
            if (File.Exists(intent)) { var request = Read(intent); Check.That(Check.Text(request, "root_record_sha256") == Check.HashFile(prefix + ".json") && Check.Text(request, "install_result_sha256") == installResultSha256 && Check.Text(request, "uninstall_result_sha256") == uninstallResultSha256 && Check.Text(request, "program") == path, "OWNED_ROOT_DELETE_INTENT_CHANGED"); }
            if (!Directory.Exists(path)) { Check.That(!File.Exists(path) && File.Exists(intent), "OWNED_ROOT_ABSENCE_WITHOUT_DELETE_INTENT"); Check.That(Object.Equals(NativePreservation.FileTree(path)["exists"], false), "OWNED_ROOT_ABSENCE_UNPROVEN"); if (!File.Exists(result)) NativeWindowsActions.WriteNew(result, Json.Bytes(new { schema_version = 1, delete_intent_sha256 = Check.HashFile(intent), actual_absent = true })); return; }
            RequireRecorded(path, prefix, installResultSha256, true); var before = Root(path, true);
            if (!File.Exists(intent)) NativeWindowsActions.WriteNew(intent, Json.Bytes(new { schema_version = 1, program = path, root_record_sha256 = Check.HashFile(prefix + ".json"), install_result_sha256 = installResultSha256, uninstall_result_sha256 = uninstallResultSha256 })); Point("root-delete-intent");
            using (var handle = CreateFile(path, 0x00010000 | 0x00020000 | 0x00000080, 3, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
                Check.That(!handle.IsInvalid, "OWNED_ROOT_DELETE_HANDLE_FAILED"); Information info; Check.That(GetFileInformationByHandle(handle, out info), "OWNED_ROOT_HANDLE_INFORMATION_FAILED"); Check.That(info.Volume == Convert.ToUInt32(before["volume_serial"]) && info.IndexHigh == Convert.ToUInt32(before["file_index_high"]) && info.IndexLow == Convert.ToUInt32(before["file_index_low"]) && Stamp(info.Creation) == Convert.ToInt64(before["creation_filetime"]) && info.Attributes == Convert.ToUInt32(before["attributes"]) && (info.Attributes & (uint)FileAttributes.ReparsePoint) == 0, "OWNED_ROOT_HANDLE_IDENTITY_CHANGED");
                Check.That(Directory.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group).GetSecurityDescriptorBinaryForm().SequenceEqual((byte[])before["security_descriptor"]) && CanonicalValue.Text(Streams(path)) == CanonicalValue.Text(before["streams"]) && !Directory.EnumerateFileSystemEntries(path).Any(), "OWNED_ROOT_PINNED_SECURITY_STREAMS_OR_CHILDREN_CHANGED"); int disposition = 1; Check.That(SetFileInformationByHandle(handle, 4, ref disposition, 4), "OWNED_ROOT_EMPTY_DELETE_FAILED_WIN32_" + Marshal.GetLastWin32Error());
            }
            Point("root-deleted"); Check.That(Object.Equals(NativePreservation.FileTree(path)["exists"], false), "OWNED_ROOT_DELETE_ABSENCE_UNPROVEN"); if (!File.Exists(result)) NativeWindowsActions.WriteNew(result, Json.Bytes(new { schema_version = 1, delete_intent_sha256 = Check.HashFile(intent), actual_absent = true })); Point("root-delete-result");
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
            ValidatePreservedRootScope(ProgramRoot, spec.PreservedRoots);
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
        internal static void ValidatePreservedRootScope(string program, string[] roots) {
            string[] ordinary = { Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "darshan-player"), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "darshan-player-updater") };
            bool ordinaryDeduplicated = roots != null && roots.Length == 2 && new HashSet<string>(roots, StringComparer.OrdinalIgnoreCase).SetEquals(ordinary);
            Check.That(roots != null && (roots.Length == 3 || ordinaryDeduplicated) && roots.Distinct(StringComparer.OrdinalIgnoreCase).Count() == roots.Length && roots.All(x => SafePath.Disjoint(program, SafePath.Full(x))), "PRESERVED_ROOTS_OVERLAP_PROGRAM");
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
            NativeFileHold.Hold(CachedInstaller, HeldCachedInstaller, Path.Combine(spec.State, "cache-hold"), spec.OriginalCachedInstallerSha256);
        }
        public void InstallCandidate() { Check.That(File.Exists(Baseline) && RegistryAbsent(), "FRESH_BASELINE_NOT_DURABLE"); NativeFileHold.Validate(CachedInstaller, HeldCachedInstaller, Path.Combine(spec.State, "cache-hold"), spec.OriginalCachedInstallerSha256, false); Check.That(!File.Exists(CachedInstaller), "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED_BEFORE_INSTALL"); DurableNativeEffect.Run(spec.State, "install", spec.Installer, "/currentuser /S /D=\"" + ProgramRoot + "\"", 180000, spec.InstallerSha256); RecordInstalledProgramDirectory(); }
        private void RecordInstalledProgramDirectory() { DurableNativeEffect.RequireTerminalOrUnstarted(spec.State, "install"); string receipt = Path.Combine(spec.State, "install-process-result.json"); Check.That(File.Exists(receipt) && Object.Equals(Json.Read(File.ReadAllBytes(receipt))["exit_code"], 0), "FRESH_TERMINAL_INSTALL_REQUIRED_FOR_ROOT_OWNERSHIP"); NativeOwnedEmptyDirectory.Record(ProgramRoot, Path.Combine(spec.State, "installed-program-root"), Check.HashFile(receipt)); }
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
        public RuntimeObservation Observe() { try { VerifyCandidateWithoutElectron(); return RuntimeObservation.Candidate; } catch (Blocked) { } return RegistryAbsent() && !Directory.Exists(ProgramRoot) && !File.Exists(ProgramRoot) ? RuntimeObservation.Original : RuntimeObservation.PartialOrUnknown; }
        public void Doctor() { throw new Blocked("OWNED_NSIS_FIXTURE_ELECTRON_NOT_REQUESTED"); }
        public void RecoverOriginal() {
            Preflight(); Check.That(File.Exists(Baseline), "FRESH_RECOVERY_BASELINE_REQUIRED"); var baseline = Json.Read(File.ReadAllBytes(Baseline));
            Check.That(Check.Text(baseline, "sid") == WindowsIdentity.GetCurrent().User.Value && Check.Text(baseline, "program") == ProgramRoot, "FRESH_RECOVERY_BINDING_MISMATCH");
            Check.That(Check.Text(baseline, "cached_installer_sha256") == spec.OriginalCachedInstallerSha256, "REVIEWED_CACHED_INSTALLER_BASELINE_MISMATCH");
            NativeFileHold.Validate(CachedInstaller, HeldCachedInstaller, Path.Combine(spec.State, "cache-hold"), spec.OriginalCachedInstallerSha256, true);
            bool uninstallNeeded = Directory.Exists(ProgramRoot) && Directory.EnumerateFileSystemEntries(ProgramRoot).Any();
            if (File.Exists(CachedInstaller)) Check.That(Check.HashFile(CachedInstaller) == spec.InstallerSha256 || (!uninstallNeeded && !File.Exists(HeldCachedInstaller) && spec.OriginalCachedInstallerSha256 != "ABSENT" && Check.HashFile(CachedInstaller) == spec.OriginalCachedInstallerSha256), "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED_BEFORE_RECOVERY");
            string runner = Path.Combine(spec.State, "uninstall-runner.exe"); Check.That(Check.HashFile(runner) == spec.UninstallerSha256, "RETAINED_UNINSTALLER_COPY_MISMATCH");
            if (Directory.Exists(ProgramRoot)) NativeOwnedEmptyDirectory.RequireRecorded(ProgramRoot, Path.Combine(spec.State, "installed-program-root"), Check.HashFile(Path.Combine(spec.State, "install-process-result.json")), false);
            if (uninstallNeeded && !File.Exists(Path.Combine(spec.State, "uninstall-process-start-intent.json"))) VerifyCandidateWithoutElectron();
            if (uninstallNeeded && !File.Exists(Path.Combine(spec.State, "uninstall-process-start-intent.json"))) DurableNativeEffect.Run(spec.State, "uninstall", runner, "/currentuser /S _?=" + ProgramRoot, 180000, spec.UninstallerSha256);
            if (File.Exists(Path.Combine(spec.State, "uninstall-process-start-intent.json"))) { DurableNativeEffect.RequireTerminalOrUnstarted(spec.State, "uninstall"); Check.That(Object.Equals(Json.Read(File.ReadAllBytes(Path.Combine(spec.State, "uninstall-process-result.json")))["exit_code"], 0), "FRESH_UNINSTALL_TERMINAL_SUCCESS_REQUIRED"); }
            if (Directory.Exists(ProgramRoot) || File.Exists(Path.Combine(spec.State, "installed-program-root-delete-intent.json"))) NativeOwnedEmptyDirectory.Remove(ProgramRoot, Path.Combine(spec.State, "installed-program-root"), Check.HashFile(Path.Combine(spec.State, "install-process-result.json")), Check.HashFile(Path.Combine(spec.State, "uninstall-process-result.json")));
            Check.That(RegistryAbsent() && Shortcuts.All(x => !File.Exists(x)), "NSIS_NATIVE_REGISTRATION_CLEANUP_INCOMPLETE");
            string backup = Path.Combine(spec.State, "previous-cached-installer.exe"); if (spec.OriginalCachedInstallerSha256 != "ABSENT") Check.That(Check.HashFile(backup) == Check.Text(baseline, "cached_installer_sha256"), "CACHED_INSTALLER_BACKUP_MISMATCH");
            SafePath.Full(CachedInstaller);
            if (spec.OriginalCachedInstallerSha256 == "ABSENT") { if (File.Exists(CachedInstaller)) { Check.That(Check.HashFile(CachedInstaller) == spec.InstallerSha256, "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED"); File.Delete(CachedInstaller); } }
            else { if (File.Exists(HeldCachedInstaller) && File.Exists(CachedInstaller)) { Check.That(Check.HashFile(CachedInstaller) == spec.InstallerSha256, "UNRECOGNIZED_CACHED_INSTALLER_PRESERVED"); File.Delete(CachedInstaller); } NativeFileHold.Restore(CachedInstaller, HeldCachedInstaller, Path.Combine(spec.State, "cache-hold"), spec.OriginalCachedInstallerSha256); }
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
            Check.That(RegistryAbsent() && Shortcuts.All(x => !File.Exists(x)) && !Directory.Exists(ProgramRoot) && !File.Exists(ProgramRoot) && (spec.OriginalCachedInstallerSha256 == "ABSENT" ? !File.Exists(CachedInstaller) : Check.HashFile(CachedInstaller) == Check.Text(baseline, "cached_installer_sha256")), "FRESH_RECOVERY_INCOMPLETE");
        }
    }
}
