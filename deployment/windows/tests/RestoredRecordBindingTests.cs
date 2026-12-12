// Standalone native regression for the ephemeral owned-record authority path.
// New disposable files only; no NSIS, Player, registry, tasks or real profiles.
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Darshan.Deployment;
using Microsoft.Win32.SafeHandles;

internal static class RestoredRecordBindingTests {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    private sealed class Fixture {
        internal string Root, State, Profile, Program, HeldRecord, RestoredRecord, OriginalRecordIdentity, OriginalRecordHash, OriginalProfileTree;
        internal OwnedPairedNsisSpec Spec; internal OwnedPairedNsis Backend; internal ProfileCheckpoint Checkpoint;
    }
    private static string Root, Output, Sid;
    private static int Sequence, Count;
    private static void Require(bool condition, string reason) { Check.That(condition, "RESTORED_RECORD_FIXTURE_" + reason); }
    private static void Pass(string name, Action test) { test(); Count++; Console.WriteLine("PASS " + name); }
    private static string Full(string root, string name) { return SafePath.Full(Path.Combine(root, name)); }
    private static string Tree(string path) { return CanonicalValue.Hash(NativePreservation.NormalizedTree(path)); }
    private static string Witness(Fixture f) { return CanonicalValue.Hash(new Dictionary<string, object> { { "state", NativePreservation.NormalizedTree(f.State) }, { "profile", NativePreservation.NormalizedTree(f.Profile) }, { "runtime", NativePreservation.NormalizedTree(f.Program) } }); }
    private static string Baseline(Fixture f) { return Full(f.State, "paired-native-baseline.json"); }
    private static void Stream(string path) {
        using (var handle = CreateFile(path + ":record-binding", 0x40000000, 0, IntPtr.Zero, 1, Directory.Exists(path) ? 0x02000000U : 0U, IntPtr.Zero)) {
            Require(!handle.IsInvalid, "OWNED_ADS_CREATE_FAILED"); using (var stream = new FileStream(handle, FileAccess.Write)) { byte[] data = Encoding.UTF8.GetBytes("OWNED_RECORD_BINDING_ADS"); stream.Write(data, 0, data.Length); stream.Flush(true); }
        }
    }
    private static Fixture New(bool begin = true, bool recover = true) {
        var f = new Fixture { Root = Full(Root, "f" + (++Sequence).ToString("D2")) }; NativeWindowsActions.PrivateDirectory(f.Root, Sid);
        f.State = Full(f.Root, "state"); f.Profile = Full(f.Root, "profile"); f.Program = Full(f.Root, "program"); foreach (string path in new[] { f.State, f.Profile, f.Program }) NativeWindowsActions.PrivateDirectory(path, Sid);
        NativeWindowsActions.PrivateDirectory(Full(f.Program, "resources"), Sid); NativeWindowsActions.PrivateDirectory(Full(f.Profile, "cache"), Sid);
        var original = new Dictionary<string, object>(); var candidate = new Dictionary<string, object>();
        foreach (string name in new[] { "DARSHAN-Player.exe", "resources/app.asar", "resources/r1.bin", "runtime.bin" }) { byte[] data = Encoding.UTF8.GetBytes("DISPOSABLE_FAKE_R1_" + name); NativeWindowsActions.WriteNew(SafePath.Relative(f.Program, name), data); original.Add(name, Check.Hash(data)); candidate.Add(name, Check.Hash(Encoding.UTF8.GetBytes("DISPOSABLE_FAKE_R2_" + name))); }
        byte[] uninstaller = Encoding.UTF8.GetBytes("FAKE_UNINSTALLER_NEVER_EXECUTED"); NativeWindowsActions.WriteNew(Full(f.Program, "Uninstall DARSHAN-Player.exe"), uninstaller);
        f.RestoredRecord = Full(f.Profile, ".deployment-installed.json"); f.HeldRecord = Full(Full(f.State, "p"), ".deployment-installed.json");
        NativeWindowsActions.WriteNew(f.RestoredRecord, Json.Bytes(new { schema_version = 1, scope = "SIGNED_ADOPTED_NSIS_PAIR", sid = Sid, site = "restored-record-fixture", environment = "qa", release = "R1", program_root = f.Program, profile_root = f.Profile, full_installer_sha256 = Check.Hash(Encoding.UTF8.GetBytes("FAKE_R1_INSTALLER")) }));
        NativeWindowsActions.WriteNew(Full(f.Profile, "cache/payload.bin"), Encoding.UTF8.GetBytes("ORIGINAL_PROFILE_PAYLOAD")); Stream(f.Profile); Stream(f.RestoredRecord);
        f.OriginalRecordHash = Check.HashFile(f.RestoredRecord); f.OriginalRecordIdentity = CanonicalValue.Hash(NativePreservation.EntryIdentity(f.RestoredRecord)); f.OriginalProfileTree = Tree(f.Profile);
        var scope = new NativePreservationScope { Binding = new Dictionary<string, object> { { "sid", Sid }, { "site", "restored-record-fixture" }, { "environment", "qa" }, { "release", "R1" }, { "program_root", f.Program }, { "profile_root", f.Profile }, { "profile_schema", "existing-player-config-v1" } }, ProfileRoots = new[] { f.Profile }, RuntimeRoots = new[] { f.Program }, ShortcutPaths = new string[0], StartupRoots = new string[0], ScheduledTasks = new string[0], EnvironmentNames = new string[0], ConfigurationFiles = new string[0], RegistrationKeys = new NativeRegistryScope[0], AutostartKeys = new NativeRegistryScope[0] };
        f.Spec = new OwnedPairedNsisSpec { State = f.State, ProgramRoot = f.Program, FromRelease = "R1", ToRelease = "R2", RetainedInstallerSha256 = Check.Hash(Encoding.UTF8.GetBytes("FAKE_R1_INSTALLER")), CandidateInstallerSha256 = Check.Hash(Encoding.UTF8.GetBytes("FAKE_R2_INSTALLER")), OriginalUninstallerSha256 = Check.Hash(uninstaller), CandidateUninstallerSha256 = Check.Hash(Encoding.UTF8.GetBytes("FAKE_R2_UNINSTALLER")), OriginalFiles = original, CandidateFiles = candidate, Preservation = scope, ProtectedOwnedRecord = f.RestoredRecord, OwnedRecordScope = "SIGNED_ADOPTED_NSIS_PAIR", PreserveCachedInstaller = false };
        f.Backend = new OwnedPairedNsis(f.Spec); f.Backend.PreserveBaseline(); f.Checkpoint = new ProfileCheckpoint(f.State, f.Profile, Sid); f.Checkpoint.Prepare();
        if (begin) { f.Checkpoint.Begin(); f.Checkpoint.VerifyBeforeDoctor(); f.Spec.ProtectedOwnedRecord = f.HeldRecord; Require(File.Exists(f.HeldRecord), "INITIAL_AUTHORITY_NOT_HELD"); File.WriteAllBytes(f.RestoredRecord, Json.Bytes(new { scope = "DISPOSABLE_FAKE_R2_CANDIDATE_NOT_ACCEPTED" })); NativeWindowsActions.WriteNew(Full(f.Profile, "candidate-only.bin"), Encoding.UTF8.GetBytes("RETAIN_THIS_CANDIDATE")); if (recover) f.Checkpoint.Recover(); }
        return f;
    }
    private static void OldPrivateBaseline(Fixture f) {
        var method = typeof(OwnedPairedNsis).GetMethod("RequireBaseline", BindingFlags.Instance | BindingFlags.NonPublic, null, new[] { typeof(Dictionary<string, object>) }, null); Require(method != null, "EXISTING_PRIVATE_BASELINE_WRAPPER_MISSING");
        try { method.Invoke(f.Backend, new object[] { Json.Read(File.ReadAllBytes(Baseline(f))) }); } catch (TargetInvocationException error) { throw error.InnerException; }
    }
    private static void RefusedUnchanged(Fixture f, Action action) {
        string pointer = f.Spec.ProtectedOwnedRecord, before = Witness(f); bool denied = false; try { action(); } catch (Blocked) { denied = true; }
        Require(denied, "EXPECTED_BINDING_REFUSAL_MISSING"); Require(f.Spec.ProtectedOwnedRecord == pointer, "REFUSAL_CHANGED_EPHEMERAL_AUTHORITY"); Require(Witness(f) == before, "REFUSAL_MUTATED_NATIVE_SCOPE");
    }
    private static void ChangeBaseline(Fixture f, string key, object value) { var baseline = Json.Read(File.ReadAllBytes(Baseline(f))); baseline[key] = value; File.WriteAllBytes(Baseline(f), Json.Bytes(baseline)); }
    public static int Main(string[] args) {
        try {
            Require(args.Length == 1 && Environment.OSVersion.Platform == PlatformID.Win32NT && !new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator), "NORMAL_WINDOWS_USER_AND_ONE_NEW_OUTPUT_REQUIRED"); Sid = WindowsIdentity.GetCurrent().User.Value; string local = SafePath.Full(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)); Output = SafePath.Full(args[0]); Require(Output.StartsWith(Path.Combine(local, "Temp") + "\\", StringComparison.OrdinalIgnoreCase) && !Directory.Exists(Output) && !File.Exists(Output), "NEW_OWNED_TEMP_OUTPUT_REQUIRED"); NativeWindowsActions.PrivateDirectory(Output, Sid); Root = Full(local, "DRRB-" + Guid.NewGuid().ToString("N").Substring(0, 8)); NativeWindowsActions.PrivateDirectory(Root, Sid);
            Pass("old private baseline reproduces missing held record after exact recovery", () => { var f = New(); bool missing = false; try { OldPrivateBaseline(f); } catch (DirectoryNotFoundException) { missing = true; } Require(missing && !Directory.Exists(Full(f.State, "p")) && f.Spec.ProtectedOwnedRecord == f.HeldRecord, "STALE_HELD_PATH_NOT_REPRODUCED"); });
            Pass("same backend rebinds held authority only after exact original restoration", () => { var f = New(); string before = Witness(f); f.Backend.RebindRestoredOwnedRecord(f.Checkpoint); Require(f.Spec.ProtectedOwnedRecord == f.RestoredRecord && Check.HashFile(f.RestoredRecord) == f.OriginalRecordHash && CanonicalValue.Hash(NativePreservation.EntryIdentity(f.RestoredRecord)) == f.OriginalRecordIdentity && Tree(f.Profile) == f.OriginalProfileTree && File.Exists(Full(Full(f.State, "c"), "candidate-only.bin")), "RESTORED_RECORD_NATIVE_ID_HASH_OR_POINTER_WRONG"); OldPrivateBaseline(f); Require(Witness(f) == before, "REBIND_CHANGED_FILES"); });
            Pass("B to B repeat is idempotent on the same backend", () => { var f = New(); f.Backend.RebindRestoredOwnedRecord(f.Checkpoint); string before = Witness(f); f.Backend.RebindRestoredOwnedRecord(f.Checkpoint); OldPrivateBaseline(f); Require(f.Spec.ProtectedOwnedRecord == f.RestoredRecord && Witness(f) == before, "IDEMPOTENT_REBIND_CHANGED_AUTHORITY_OR_FILES"); });
            Pass("B to B without a hold uses verified prepared original", () => { var f = New(false); string before = Witness(f); f.Backend.RebindRestoredOwnedRecord(f.Checkpoint); OldPrivateBaseline(f); Require(f.Spec.ProtectedOwnedRecord == f.RestoredRecord && Witness(f) == before && !File.Exists(Full(Full(f.State, "profile-checkpoint"), "hold-intent.json")), "NO_HOLD_REBIND_WRONG"); });
            Pass("wrong state cannot rebind authority", () => { var f = New(); f.Spec.State = Full(f.Root, "other-state"); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("wrong profile cannot rebind authority", () => { var f = New(); f.Spec.Preservation.Binding["profile_root"] = Full(f.Root, "other-profile"); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("nonfixed prior record leaf is refused", () => { var f = New(); f.Spec.ProtectedOwnedRecord = Full(Full(f.State, "p"), "other-record.json"); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("different checkpoint cannot authorize this backend", () => { var f = New(); var other = New(); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(other.Checkpoint)); });
            Pass("unrestored held original cannot be rebound", () => { var f = New(true, false); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("restored original content drift refuses before pointer mutation", () => { var f = New(); File.AppendAllText(Full(f.Profile, "cache/payload.bin"), "DRIFT"); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("retained candidate drift refuses before pointer mutation", () => { var f = New(); File.AppendAllText(Full(Full(f.State, "c"), "candidate-only.bin"), "DRIFT"); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("baseline owned record hash mismatch leaves held pointer unchanged", () => { var f = New(); ChangeBaseline(f, "protected_owned_record_sha256", new string('0', 64)); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("baseline release mismatch leaves held pointer unchanged", () => { var f = New(); ChangeBaseline(f, "from_release", "OTHER"); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("missing typed restore intent cannot authorize held to B", () => { var f = New(); File.Delete(Full(Full(f.State, "profile-checkpoint"), "restore-original-intent.json")); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("unapproved owned record scope is refused", () => { var f = New(); f.Spec.OwnedRecordScope = "OTHER"; RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(f.Checkpoint)); });
            Pass("null checkpoint is refused before pointer mutation", () => { var f = New(); RefusedUnchanged(f, () => f.Backend.RebindRestoredOwnedRecord(null)); });
            var result = new { status = "PASS", scope = "DISPOSABLE_NATIVE_RESTORED_RECORD_BINDING_ONLY_NOT_PUBLIC_RECOVERY_QUALIFICATION", tests = Count, fixture_root = Root, fixtures_retained = true, same_backend_instance_authority_transition = "VERIFIED_HELD_RECORD_TO_RESTORED_FIXED_RECORD", fake_runtime_maps = new[] { "R1", "R2" }, nsis_player_registry_task_cache_network_or_real_profile_effects = false }; NativeWindowsActions.WriteNew(Full(Output, "result.json"), Json.Bytes(result)); Console.WriteLine(Json.String(result)); return 0;
        } catch (Exception error) { Console.Error.WriteLine(error); return 20; }
    }
}
