// Paired profile copy-on-write checkpoint. Original IDs/streams/security are held
// on the same volume; unknown candidate data is retained, never recursively erased.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
namespace Darshan.Deployment {
    internal sealed class ProfileCheckpoint {
        private readonly string state, profile, sid;
        private readonly int layoutVersion;
        private string Root { get { return Path.Combine(state, "profile-checkpoint"); } }
        private string Held { get { return layoutVersion == 1 ? Path.Combine(Root, "original") : Path.Combine(state, "p"); } }
        private string Candidate { get { return layoutVersion == 1 ? Path.Combine(Root, "retained-candidate") : Path.Combine(state, "c"); } }
        private string Binding { get { return Path.Combine(Root, "binding.json"); } }
        internal ProfileCheckpoint(string state, string profile, string sid) { this.state = SafePath.Full(state); this.profile = SafePath.Full(profile); this.sid = sid; layoutVersion = 2; if (File.Exists(Binding)) { var header = Json.Read(File.ReadAllBytes(Binding)); Check.That(header.ContainsKey("schema_version") && (Object.Equals(header["schema_version"], 1) || Object.Equals(header["schema_version"], 2)), "PROFILE_CHECKPOINT_BINDING_CHANGED"); layoutVersion = (int)header["schema_version"]; } Check.That(SafePath.Disjoint(state, profile) && Path.GetPathRoot(state).Equals(Path.GetPathRoot(profile), StringComparison.OrdinalIgnoreCase), "PROFILE_CHECKPOINT_PRIVATE_SAME_VOLUME_REQUIRED"); }
        internal int LayoutVersion { get { return layoutVersion; } }
        internal bool Exists { get { return File.Exists(Binding); } }
        internal string AuthorityRoot { get { if (Directory.Exists(Held)) { RequireOriginal(Held, ReadBinding()); return Held; } return profile; } }
        internal void VerifyRetainedOriginal() { var record = ReadBinding(); RequireOriginal(Directory.Exists(Held) ? Held : profile, record); }
        internal static string LogicalFingerprint(Dictionary<string, object> tree) {
            // The explicit candidate copy has new IDs; every byte/stream/security/
            // timestamp/attribute and complete relative tree must still match.
            var result = new Dictionary<string, object>();
            foreach (var pair in Check.Object(tree, "entries")) { var record = new Dictionary<string, object>((Dictionary<string, object>)pair.Value); record.Remove("file_index_high"); record.Remove("file_index_low"); record.Remove("hard_link_names"); result.Add(pair.Key, record); }
            return CanonicalValue.Hash(result);
        }
        // Names-only forward admission: no state, adoption or held-file writes.
        // Keep the native path guard; compact V2 data slots avoid adding the
        // metadata directory's long prefix to every retained profile member.
        internal void ValidateCopyBudget() {
            SafePath.Full(Root); SafePath.Full(Held); SafePath.Full(Candidate);
            string[] metadata = { "binding.json", "original.canonical", "hold-intent.json", "candidate-copy-intent.json", "candidate-copy-result.json", "retain-candidate-intent.json", "retain-candidate-result.json", "restore-original-intent.json", "restore-original-result.json" };
            foreach (string name in metadata) SafePath.Full(Path.Combine(Root, name));
            if (Exists) ReadBinding();
            else {
                foreach (string path in new[] { Held, Candidate, Path.Combine(Root, "original"), Path.Combine(Root, "retained-candidate") }.Concat(metadata.Select(name => Path.Combine(Root, name)))) Check.That(!Directory.Exists(path) && !File.Exists(path), "PROFILE_CHECKPOINT_ORPHANED_STATE");
            }
            string source = Directory.Exists(Held) ? Held : profile;
            Check.That(Directory.Exists(source), "PROFILE_CHECKPOINT_SOURCE_REQUIRED");
            var pending = new Stack<string>(); pending.Push(source);
            while (pending.Count > 0) {
                string directory = pending.Pop(); SafePath.Full(directory);
                foreach (string path in Directory.GetFileSystemEntries(directory)) {
                    SafePath.Full(path); string relative = path.Substring(source.Length + 1).Replace('\\', '/');
                    SafePath.Relative(Held, relative); SafePath.Relative(Candidate, relative);
                    if (Directory.Exists(path)) pending.Push(path);
                }
            }
        }
        internal void Prepare() {
            if (Exists) { ValidateCopyBudget(); return; } ValidateCopyBudget(); NativeWindowsActions.RequirePrivateOwner(profile, sid); NativePreservation.RequireNoHardLinks(new[] { profile }); NativeWindowsActions.PrivateDirectory(Root, sid);
            var tree = NativePreservation.FileTree(profile); foreach (string relative in Check.Object(tree, "entries").Keys.Where(x => x != ".")) { SafePath.Relative(Held, relative); SafePath.Relative(Candidate, relative); }
            byte[] canonical = Encoding.UTF8.GetBytes(CanonicalValue.Text(NativePreservation.NormalizedTree(profile))); NativeWindowsActions.WriteNew(Path.Combine(Root, "original.canonical"), canonical);
            NativeWindowsActions.WriteNew(Binding, Json.Bytes(new { schema_version = layoutVersion, state_root = state, sid = sid, profile_root = profile, original_held = Held, retained_candidate = Candidate, original_identity_sha256 = CanonicalValue.Hash(NativePreservation.DirectoryIdentity(profile)), original_tree_sha256 = Check.Hash(canonical), logical_sha256 = LogicalFingerprint(tree) }));
        }
        private Dictionary<string, object> ReadBinding() {
            var value = Json.Read(File.ReadAllBytes(Binding)); Check.Fields(value, "schema_version state_root sid profile_root original_held retained_candidate original_identity_sha256 original_tree_sha256 logical_sha256", "", "PROFILE_CHECKPOINT_BINDING_CHANGED"); Check.That(Object.Equals(value["schema_version"], layoutVersion) && (layoutVersion == 1 || layoutVersion == 2), "PROFILE_CHECKPOINT_BINDING_CHANGED"); Check.That(layoutVersion == 1 ? !Directory.Exists(Path.Combine(state, "p")) && !File.Exists(Path.Combine(state, "p")) && !Directory.Exists(Path.Combine(state, "c")) && !File.Exists(Path.Combine(state, "c")) : !Directory.Exists(Path.Combine(Root, "original")) && !File.Exists(Path.Combine(Root, "original")) && !Directory.Exists(Path.Combine(Root, "retained-candidate")) && !File.Exists(Path.Combine(Root, "retained-candidate")), "PROFILE_CHECKPOINT_LAYOUT_COLLISION"); Check.That(Check.Text(value, "state_root") == state && Check.Text(value, "sid") == sid && Check.Text(value, "profile_root") == profile && Check.Text(value, "original_held") == Held && Check.Text(value, "retained_candidate") == Candidate && Check.HashFile(Path.Combine(Root, "original.canonical")) == Check.Text(value, "original_tree_sha256"), "PROFILE_CHECKPOINT_BINDING_CHANGED"); return value;
        }
        private void RequireOriginal(string path, Dictionary<string, object> record) {
            NativeWindowsActions.RequirePrivateOwner(path, sid); Check.That(CanonicalValue.Hash(NativePreservation.DirectoryIdentity(path)) == Check.Text(record, "original_identity_sha256") && CanonicalValue.Hash(NativePreservation.NormalizedTree(path)) == Check.Text(record, "original_tree_sha256"), "ORIGINAL_PROFILE_NATIVE_IDENTITY_CHANGED");
        }
        internal void Begin() {
            Prepare(); var binding = ReadBinding(); string intent = Path.Combine(Root, "hold-intent.json");
            if (!File.Exists(intent)) { RequireOriginal(profile, binding); NativeWindowsActions.WriteNew(intent, Json.Bytes(new { binding_sha256 = Check.HashFile(Binding), effect = "RETAIN_ORIGINAL_NATIVE_PROFILE" })); }
            Check.That(Check.Text(Json.Read(File.ReadAllBytes(intent)), "binding_sha256") == Check.HashFile(Binding), "PROFILE_HOLD_INTENT_CHANGED");
            if (!Directory.Exists(Held)) { RequireOriginal(profile, binding); Directory.Move(profile, Held); }
            RequireOriginal(Held, binding);
            string complete = Path.Combine(Root, "candidate-copy-result.json");
            if (File.Exists(complete)) { VerifyBeforeDoctor(); return; }
            // An interrupted copy is deliberately recovered, never copied over.
            Check.That(!Directory.Exists(profile), "PROFILE_COPY_START_GAP_REQUIRES_EXPLICIT_RECOVER");
            NativeWindowsActions.WriteNew(Path.Combine(Root, "candidate-copy-intent.json"), Json.Bytes(new { binding_sha256 = Check.HashFile(Binding), original_identity_sha256 = Check.Text(binding, "original_identity_sha256") }));
            NativePreservation.CreatePrivateDirectoryAtomically(profile, sid); CopyTree(Held, profile);
            Check.That(LogicalFingerprint(NativePreservation.FileTree(profile)) == Check.Text(binding, "logical_sha256"), "CANDIDATE_PROFILE_LOGICAL_COPY_MISMATCH");
            NativeWindowsActions.WriteNew(complete, Json.Bytes(new { binding_sha256 = Check.HashFile(Binding), candidate_identity_sha256 = CanonicalValue.Hash(NativePreservation.DirectoryIdentity(profile)), candidate_logical_sha256 = Check.Text(binding, "logical_sha256") }));
        }
        private static void CopyTree(string source, string destination) {
            SafePath.Full(source); SafePath.Full(destination);
            foreach (string file in Directory.GetFiles(source)) { SafePath.Full(file); string output = SafePath.Full(Path.Combine(destination, Path.GetFileName(file))); var sourceSecurity = File.GetAccessControl(file, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group); using (var created = new FileStream(output, FileMode.CreateNew, FileSystemRights.WriteData, FileShare.None, 4096, FileOptions.None, sourceSecurity)) { created.Flush(true); } File.Copy(file, output, true); byte[] expectedSecurity = sourceSecurity.GetSecurityDescriptorBinaryForm(); if (!expectedSecurity.SequenceEqual(File.GetAccessControl(output, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group).GetSecurityDescriptorBinaryForm())) { var correction = new FileSecurity(); correction.SetSecurityDescriptorBinaryForm(expectedSecurity, AccessControlSections.Access); File.SetAccessControl(output, correction); } Check.That(expectedSecurity.SequenceEqual(File.GetAccessControl(output, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group).GetSecurityDescriptorBinaryForm()), "CANDIDATE_FILE_SECURITY_COPY_MISMATCH"); File.SetCreationTimeUtc(output, File.GetCreationTimeUtc(file)); File.SetLastWriteTimeUtc(output, File.GetLastWriteTimeUtc(file)); File.SetAttributes(output, File.GetAttributes(file)); }
            foreach (string directory in Directory.GetDirectories(source)) { SafePath.Full(directory); string output = SafePath.Full(Path.Combine(destination, Path.GetFileName(directory))); Directory.CreateDirectory(output, Directory.GetAccessControl(directory, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group)); CopyTree(directory, output); }
            NativePreservation.CopyDirectoryDataStreams(source, destination); Directory.SetAccessControl(destination, Directory.GetAccessControl(source, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group)); Directory.SetCreationTimeUtc(destination, Directory.GetCreationTimeUtc(source)); Directory.SetLastWriteTimeUtc(destination, Directory.GetLastWriteTimeUtc(source)); File.SetAttributes(destination, File.GetAttributes(source));
        }
        internal void VerifyBeforeDoctor() {
            var record = ReadBinding(); RequireOriginal(Held, record); string complete = Path.Combine(Root, "candidate-copy-result.json"); Check.That(File.Exists(complete), "CANDIDATE_PROFILE_COPY_RECEIPT_REQUIRED"); var copied = Json.Read(File.ReadAllBytes(complete)); Check.That(Check.Text(copied, "binding_sha256") == Check.HashFile(Binding) && Check.Text(copied, "candidate_identity_sha256") == CanonicalValue.Hash(NativePreservation.DirectoryIdentity(profile)) && LogicalFingerprint(NativePreservation.FileTree(profile)) == Check.Text(record, "logical_sha256"), "CANDIDATE_PROFILE_CHANGED_BEFORE_DOCTOR");
        }
        internal void RequireRecoveryIdentity(bool laterJournalEvidence = false) {
            var binding = ReadBinding(); if (!Directory.Exists(Held)) { RequireOriginal(profile, binding); return; } RequireOriginal(Held, binding);
            // A torn copy has no completed identity authority and is retained whole.
            // After a complete copy, no rotation/revocation/missing credential may be
            // undone by restoring the retained original credentials.
            if (!File.Exists(Path.Combine(Root, "candidate-copy-result.json"))) {
                bool later = laterJournalEvidence || new[] { "install-process-start-intent.json", "install-process.json", "install-process-result.json", "doctor-process-start-intent.json", "doctor-process.json", "doctor-process-result.json", "doctor-security-context.json", "installed-observation-intent.json", "installed-observation-result.json" }.Any(name => File.Exists(Path.Combine(state, name))) || DoctorAttempts.Declared(state).Length > 0;
                string currentRecord = Path.Combine(profile, ".deployment-installed.json"), oldRecord = Path.Combine(Held, ".deployment-installed.json");
                if (File.Exists(currentRecord) && File.Exists(oldRecord)) { try { var observed = Json.Read(File.ReadAllBytes(currentRecord)); var originalRecord = Json.Read(File.ReadAllBytes(oldRecord)); object readiness; if (observed.TryGetValue("readiness", out readiness) && Object.Equals(readiness, "EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED") && Check.Text(observed, "release") != Check.Text(originalRecord, "release")) later = true; } catch (Blocked) { /* a true interrupted File.Copy may contain partial JSON */ } }
                Check.That(!later, "MISSING_COPY_RECEIPT_AFTER_LATER_EFFECT"); return;
            }
            string current = Directory.Exists(profile) ? profile : Candidate; Check.That(Directory.Exists(current), "COMPLETE_CANDIDATE_IDENTITY_MISSING_RECOVERY_REFUSED"); var original = PairedProfileIdentity.Read(Held); var candidate = PairedProfileIdentity.Read(current);
            foreach (string field in new[] { "device_id_sha256", "certificate_der_sha256", "private_key_sha256", "identity_ca_sha256", "credential_sha256", "auth_serial_sha256" }) Check.That(Check.Text(original, field) == Check.Text(candidate, field), "CANDIDATE_CREDENTIAL_CHANGED_RECOVERY_REFUSED");
            Check.That(RecoveryStateFingerprint(Held) == RecoveryStateFingerprint(current), "CANDIDATE_DURABLE_STATE_CHANGED_RECOVERY_REFUSED");

        }
        // Unknown durable work is conservative: all file streams, including state,
        // command/revocation ledgers and cache/queues, must match the retained copy.
        // Typed helper observations, diagnostic logs and isolated Chromium are not
        // authority. Any other new/removed/changed work refuses inverse effects.
        private string RecoveryStateFingerprint(string profile) {
            var files = new Dictionary<string, object>(); var tree = NativePreservation.FileTree(profile);
            foreach (var entry in Check.Object(tree, "entries")) { string path = entry.Key.Replace('\\', '/'); string first = path.Split('/')[0];
                if (path == "cache/logs" || path.StartsWith("cache/logs/", StringComparison.Ordinal) || first == "logs" || first == "evidence" || first == "chromium-session" || first == ".deployment-profile.json" || first == ".deployment-installed.json" || first == ".deployment-profile.json.pre-observation-" + Path.GetFileName(state) || first == ".deployment-installed.json.pre-observation-" + Path.GetFileName(state) || first == ".deployment-profile.json.new-" + Path.GetFileName(state) || first == ".deployment-installed.json.new-" + Path.GetFileName(state)) continue;
                var record = (Dictionary<string, object>)entry.Value; files.Add(path, new Dictionary<string, object> { { "directory", record["directory"] }, { "streams", record["streams"] } });
            } return CanonicalValue.Hash(files);
        }
        internal void Recover() {
            var record = ReadBinding();
            if (!Directory.Exists(Held)) { RequireOriginal(profile, record); ReconcileRetention(); CompleteRestore(record); return; }
            RequireOriginal(Held, record);
            if (Directory.Exists(profile)) {
                Check.That(!Directory.Exists(Candidate), "PROFILE_CANDIDATE_RETENTION_COLLISION"); NativeWindowsActions.RequirePrivateOwner(profile, sid);
                string intent = Path.Combine(Root, "retain-candidate-intent.json"); var tree = NativePreservation.NormalizedTree(profile);
                if (!File.Exists(intent)) NativeWindowsActions.WriteNew(intent, Json.Bytes(new { binding_sha256 = Check.HashFile(Binding), identity_sha256 = CanonicalValue.Hash(NativePreservation.DirectoryIdentity(profile)), tree_sha256 = CanonicalValue.Hash(tree) }));
                var expected = Json.Read(File.ReadAllBytes(intent)); Check.That(Check.Text(expected, "binding_sha256") == Check.HashFile(Binding) && Check.Text(expected, "identity_sha256") == CanonicalValue.Hash(NativePreservation.DirectoryIdentity(profile)) && Check.Text(expected, "tree_sha256") == CanonicalValue.Hash(tree), "PROFILE_RETENTION_INPUT_CHANGED"); Directory.Move(profile, Candidate);
            }
            ReconcileRetention(); string restore = Path.Combine(Root, "restore-original-intent.json"); if (!File.Exists(restore)) NativeWindowsActions.WriteNew(restore, Json.Bytes(new { binding_sha256 = Check.HashFile(Binding), original_identity_sha256 = Check.Text(record, "original_identity_sha256") }));
            Check.That(!Directory.Exists(profile), "PROFILE_RESTORE_TARGET_NOT_ABSENT"); Directory.Move(Held, profile); RequireOriginal(profile, record);
            CompleteRestore(record);
        }
        private void CompleteRestore(Dictionary<string, object> record) {
            string intent = Path.Combine(Root, "restore-original-intent.json"), result = Path.Combine(Root, "restore-original-result.json"); if (!File.Exists(intent)) { Check.That(!File.Exists(Path.Combine(Root, "hold-intent.json")), "PROFILE_RESTORE_INTENT_REQUIRED"); return; }
            var held = Json.Read(File.ReadAllBytes(intent)); Check.That(Check.Text(held, "binding_sha256") == Check.HashFile(Binding) && Check.Text(held, "original_identity_sha256") == Check.Text(record, "original_identity_sha256"), "PROFILE_RESTORE_CONTEXT_CHANGED"); RequireOriginal(profile, record);
            if (!File.Exists(result)) NativeWindowsActions.WriteNew(result, Json.Bytes(new { intent_sha256 = Check.HashFile(intent), original_tree_sha256 = CanonicalValue.Hash(NativePreservation.NormalizedTree(profile)), original_identity_sha256 = CanonicalValue.Hash(NativePreservation.DirectoryIdentity(profile)), candidate_deleted = false }));
            var completed = Json.Read(File.ReadAllBytes(result)); Check.That(Check.Text(completed, "intent_sha256") == Check.HashFile(intent) && Check.Text(completed, "original_tree_sha256") == Check.Text(record, "original_tree_sha256") && Check.Text(completed, "original_identity_sha256") == Check.Text(record, "original_identity_sha256") && Object.Equals(completed["candidate_deleted"], false), "PROFILE_RESTORE_TERMINAL_CHANGED");
        }
        private void ReconcileRetention() {
            string file = Path.Combine(Root, "retain-candidate-intent.json"); if (!File.Exists(file)) return; var intent = Json.Read(File.ReadAllBytes(file));
            Check.That(Check.Text(intent, "binding_sha256") == Check.HashFile(Binding) && Directory.Exists(Candidate) && Check.Text(intent, "identity_sha256") == CanonicalValue.Hash(NativePreservation.DirectoryIdentity(Candidate)) && Check.Text(intent, "tree_sha256") == CanonicalValue.Hash(NativePreservation.NormalizedTree(Candidate)), "RETAINED_CANDIDATE_PROFILE_CHANGED");
            string result = Path.Combine(Root, "retain-candidate-result.json"); if (!File.Exists(result)) NativeWindowsActions.WriteNew(result, Json.Bytes(new { intent_sha256 = Check.HashFile(file), tree_sha256 = Check.Text(intent, "tree_sha256"), deleted = false }));
        }
        internal string RestoredOwnedRecordPath(string expectedState, string expectedProfile, string priorRecord) {
            Check.That(SafePath.Full(expectedState) == state && SafePath.Full(expectedProfile) == profile, "RESTORED_RECORD_CHECKPOINT_SCOPE_MISMATCH");
            string heldRecord = Path.Combine(Held, ".deployment-installed.json"), restoredRecord = Path.Combine(profile, ".deployment-installed.json");
            string prior = SafePath.Full(priorRecord);
            Check.That(prior == heldRecord || prior == restoredRecord, "RESTORED_RECORD_AUTHORITY_PATH_MISMATCH");
            VerifyOriginal();
            Check.That(!Directory.Exists(Held) && !File.Exists(Held), "RESTORED_RECORD_ORIGINAL_STILL_HELD");
            if (prior == heldRecord) SafePath.FileRequired(Path.Combine(Root, "restore-original-result.json"));
            SafePath.FileRequired(restoredRecord); return restoredRecord;
        }
        internal void VerifyOriginal() { var record = ReadBinding(); RequireOriginal(profile, record); ReconcileRetention(); CompleteRestore(record); }
    }
}
