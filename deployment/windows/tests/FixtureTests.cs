using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Diagnostics;
using System.Reflection;
using System.Threading;
using System.Globalization;
using System.Text;
using Darshan.Deployment;

internal static class FixtureTests {
    private static int count;
    private static string root;
    private static void Test(string name, Action body) { body(); count++; Console.WriteLine("PASS " + name); }
    private static void Equal(object expected, object actual) { if (!Object.Equals(expected, actual)) throw new Exception("Expected " + expected + "; observed " + actual); }
    private static void Refused(string reason, Action body) {
        try { body(); } catch (Blocked error) { Equal(reason, error.Message); return; }
        throw new Exception("Expected BLOCKED " + reason);
    }
    private static string Fresh(string name) { string path = Path.Combine(root, name + "-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(path); return path; }
    private static Dictionary<string, object> Binding(string release = "r2") { return new Dictionary<string, object> { { "sid", "S-1-5-21-fixture" }, { "release", release }, { "manifest_sha256", new string('a', 64) } }; }
    private static Dictionary<string, object> Site() {
        return Json.Read(Encoding.UTF8.GetBytes(@"{
          ""schema_version"":1,""site"":""fixture"",""environment"":""staging"",""release"":""r2"",
          ""hosts"":[{""id"":""vm"",""platform"":""linux"",""addresses"":[""192.0.2.10""]}],
          ""endpoints"":{""cms"":""https://192.0.2.10"",""api"":""https://192.0.2.10:8443"",""media"":""https://192.0.2.10:9443"",""object_store"":""https://192.0.2.10:9000""},
          ""ports"":{""cms"":443,""api"":8443,""media"":9443,""object_store"":9000},
          ""tls"":{""mode"":""verify-full"",""ca_sha256"":""aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"",""minimum_version"":""TLSv1.3"",""server_names"":[""192.0.2.10""]},
          ""compatibility"":{""family"":""darshan-v1"",""api_contract"":""api-v1"",""database_schema"":{""minimum"":70,""maximum"":80}},
          ""volumes"":[""data"",""object"",""cache"",""metrics"",""alerts"",""dashboard""],
          ""policy"":{""allowed_actions"":[""fresh"",""update"",""resume"",""recover"",""verify""],""valid_from"":""2020-01-01T00:00:00Z"",""valid_until"":""2100-01-01T00:00:00Z"",""authorization_refs"":{""fresh"":""staging/fresh"",""update"":""staging/update"",""resume"":""staging/resume"",""recover"":""staging/recover""}}
        }"));
    }
    private static Intent SiteIntent() { return new Intent { Operation = "update", Site = "fixture", Environment = "staging", Release = "r2", FromRelease = "r1", AuthorizationRef = "staging/update", ManifestHash = new string('a', 64), Sid = "S-1-5-fixture", TransactionId = "fixture-test" }; }
    private sealed class Actions : IWindowsActions {
        public int InstallCount, DoctorCount, RecoveryCount, VerifyCandidateCount;
        public bool MissingRecovery, CompatibilityUnknown, FailInstallAfterEffect, FailDoctor, FailRecovery, MissingCandidateRegistration;
        public RuntimeObservation Observation = RuntimeObservation.Original;
        public void Preflight() { if (CompatibilityUnknown) throw new Blocked("PROFILE_COMPATIBILITY_UNCERTAIN"); }
        public void RequireQualifiedRecovery() { if (MissingRecovery) throw new Blocked("SIGNED_NATIVE_RECOVERY_QUALIFICATION_REQUIRED"); }
        public void PreserveBaseline() { }
        public void InstallCandidate() { InstallCount++; Observation = RuntimeObservation.Candidate; if (FailInstallAfterEffect) throw new IOException("lost process receipt"); }
        public RuntimeObservation Observe() { return Observation; }
        public void VerifyCandidateWithoutElectron() { VerifyCandidateCount++; if (MissingCandidateRegistration) throw new Blocked("CANDIDATE_NSIS_REGISTRATION_MISSING"); if (Observation != RuntimeObservation.Candidate) throw new Blocked("RUNTIME_FILE_MISMATCH"); }
        public void Doctor() { DoctorCount++; if (FailDoctor) throw new Blocked("DOCTOR_FAILED"); }
        public void RecoverOriginal() { RecoveryCount++; if (FailRecovery) throw new Blocked("SIMULATED_PARTIAL_RECOVERY_INTERRUPTED"); Observation = RuntimeObservation.Original; }
        public void VerifyOriginalAndRegistration() { if (Observation != RuntimeObservation.Original) throw new Blocked("REGISTRATION_MISMATCH"); }
    }
    private sealed class PackageFixture : IDisposable {
        public string DirectoryPath, Manifest, Pin;
        private RSACryptoServiceProvider rsa;
        public PackageFixture(string name) {
            DirectoryPath = Fresh(name); Directory.CreateDirectory(Path.Combine(DirectoryPath, "checksums")); Directory.CreateDirectory(Path.Combine(DirectoryPath, "trust"));
            rsa = new RSACryptoServiceProvider(2048); rsa.PersistKeyInCsp = false;
            var publicKey = rsa.ExportParameters(false);
            byte[] alg = Convert.FromBase64String("MA0GCSqGSIb3DQEBAQUA");
            byte[] key = Tlv(0x30, Tlv(2, Positive(publicKey.Modulus)).Concat(Tlv(2, Positive(publicKey.Exponent))).ToArray());
            byte[] der = Tlv(0x30, alg.Concat(Tlv(3, new byte[] { 0 }.Concat(key).ToArray())).ToArray()); Pin = Check.Hash(der);
            File.WriteAllText(Path.Combine(DirectoryPath, @"trust\release-signing.pem"), "-----BEGIN PUBLIC KEY-----\n" + Convert.ToBase64String(der) + "\n-----END PUBLIC KEY-----\n", Encoding.ASCII);
            File.WriteAllText(Path.Combine(DirectoryPath, "SITE.json"), "{\"schema_version\":1,\"site\":\"fixture\",\"release\":\"r2\"}");
            WriteManifest(new[] { "SITE.json" });
        }
        private static byte[] Positive(byte[] bytes) { return bytes[0] >= 128 ? new byte[] { 0 }.Concat(bytes).ToArray() : bytes; }
        private static byte[] Tlv(byte tag, byte[] bytes) {
            var length = new List<byte>(); int size = bytes.Length;
            if (size < 128) length.Add((byte)size);
            else { while (size > 0) { length.Insert(0, (byte)size); size >>= 8; } length.Insert(0, (byte)(128 + length.Count)); }
            return new[] { tag }.Concat(length).Concat(bytes).ToArray();
        }
        public void WriteManifest(string[] names) {
            string content = String.Join("", names.Select(x => Check.HashFile(Path.Combine(DirectoryPath, x.Replace('/', '\\'))) + "  " + x + "\n"));
            byte[] bytes = Encoding.UTF8.GetBytes(content); Manifest = Check.Hash(bytes);
            File.WriteAllBytes(Path.Combine(DirectoryPath, @"checksums\PACKAGE_SHA256SUMS.txt"), bytes);
            File.WriteAllBytes(Path.Combine(DirectoryPath, @"checksums\PACKAGE_SHA256SUMS.sig"), rsa.SignData(bytes, CryptoConfig.MapNameToOID("SHA256")));
        }
        public SignedPackage Open() { return new SignedPackage(DirectoryPath, Manifest, Pin); }
        public void Dispose() { rsa.Dispose(); }
    }
    public static int Main(string[] args) {
        if (args.Length == 2 && args[0] == "--native-child") { Thread.Sleep(Int32.Parse(args[1])); return 0; }
        if (args.Length != 1) return 2; root = Path.GetFullPath(args[0]); Directory.CreateDirectory(root);
        try {
            Test("explicit operation required; no reset inference", () => {
                foreach (string operation in new[] { null, "", "repair", "legacy-cms", "Reset", "staging" }) Refused("EXPLICIT_OPERATION_REQUIRED", () => Intent.OperationRequired(operation));
                foreach (string operation in new[] { "fresh", "update", "reset", "resume", "verify", "recover" }) Equal(operation, Intent.OperationRequired(operation));
            });
            Test("nested duplicate JSON rejected", () => Refused("DUPLICATE_JSON_FIELD", () => Json.Read(Encoding.UTF8.GetBytes("{\"player\":{\"path\":\"a\",\"path\":\"b\"}}"))));
            Test("escaped duplicate JSON rejected", () => Refused("DUPLICATE_JSON_FIELD", () => Json.Read(Encoding.UTF8.GetBytes("{\"path\":1,\"pa\\u0074h\":2}"))));
            Test("trailing JSON and invalid token rejected", () => { Refused("TRAILING_JSON", () => Json.Read(Encoding.UTF8.GetBytes("{}{}"))); Refused("INVALID_JSON_TOKEN", () => Json.Read(Encoding.UTF8.GetBytes("{\"x\":undefined}"))); });
            Test("all dangerous Windows path forms rejected", () => {
                foreach (string path in new[] { @"C:\fixture\..\outside", @"C:\fixture\file:stream", @"C:\fixture\CON.txt", @"C:\fixture\trailing.", @"C:\fixture\\empty", @"\\server\share\file", @"\\?\C:\fixture" }) {
                    try { SafePath.Full(path); throw new Exception("Accepted unsafe path " + path); } catch (Blocked) { }
                }
            });
            Test("case folded profile overlap rejected", () => { Equal(false, SafePath.Disjoint(@"C:\Profiles\One", @"c:\profiles\one\cache")); Equal(true, SafePath.Disjoint(@"C:\Profiles\One", @"C:\Profiles\Two")); });
            Test("canonical signed site schema admitted", () => SitePolicy.Validate(Site(), SiteIntent()));
            Test("staging approval cannot authorize production", () => { var site = Site(); site["environment"] = "production"; var intent = SiteIntent(); intent.Environment = "production"; intent.AuthorizationRef = "production/update"; Refused("SITE_ENVIRONMENT_ACTION_AUTHORIZATION_REQUIRED", () => SitePolicy.Validate(site, intent)); });
            Test("site policy forbids unknown schema extensions", () => { var site = Site(); site.Add("ignore-this-gate", true); Refused("SITE_SCHEMA_FIELDS_UNSUPPORTED", () => SitePolicy.Validate(site, SiteIntent())); });
            Test("update requires distinct original release", () => { var intent = SiteIntent(); intent.FromRelease = "r2"; Refused("DISTINCT_FROM_RELEASE_REQUIRED", () => SitePolicy.Validate(Site(), intent)); });
            Test("expired site policy blocks", () => { var site = Site(); Check.Object(site, "policy")["valid_until"] = "2021-01-01T00:00:00Z"; Refused("SITE_POLICY_NOT_CURRENT", () => SitePolicy.Validate(site, SiteIntent())); });
            Test("endpoint host and port must match signed topology", () => { var site = Site(); Check.Object(site, "ports")["api"] = 8444; Refused("ENDPOINT_TLS_HOST_OR_PORT_MISMATCH", () => SitePolicy.Validate(site, SiteIntent())); });
            Test("package supplied key cannot replace embedded release pin", () => { using (var p = new PackageFixture("self-trust")) Refused("EMBEDDED_RELEASE_KEY_PIN_MISMATCH", () => { using (var package = new SignedPackage(p.DirectoryPath, p.Manifest)) { } }); });
            Test("independent manifest pin checked before key", () => { using (var p = new PackageFixture("external-pin")) Refused("INDEPENDENT_MANIFEST_PIN_MISMATCH", () => { using (var package = new SignedPackage(p.DirectoryPath, new string('0', 64))) { } }); });
            Test("signed fixture staged and reverified; unsigned descriptor refused", () => {
                using (var p = new PackageFixture("stage")) using (var package = p.Open()) {
                    Equal(true, package.Read("SITE.json").Length > 0); Refused("UNSIGNED_DESCRIPTOR_OR_ASSET", () => package.Read("unsigned.json"));
                    string destination = Path.Combine(root, "staged-" + Guid.NewGuid().ToString("N")); package.Stage(destination);
                    using (var staged = new SignedPackage(destination, p.Manifest, p.Pin)) Equal(1, staged.Files.Count);
                    Refused("STAGE_ALREADY_EXISTS", () => package.Stage(destination));
                }
            });
            Test("admitted package file cannot be rewritten before staging", () => {
                using (var p = new PackageFixture("sharing")) using (var package = p.Open()) {
                    try { File.WriteAllText(Path.Combine(p.DirectoryPath, "SITE.json"), "{}"); throw new Exception("Admitted package writer was allowed"); } catch (IOException) { }
                    Equal(true, package.Read("SITE.json").Length > 2);
                }
            });
            Test("changed signed payload rejected", () => { using (var p = new PackageFixture("tamper")) { File.AppendAllText(Path.Combine(p.DirectoryPath, "SITE.json"), " "); Refused("PACKAGE_FILE_HASH_MISMATCH", () => { using (var package = p.Open()) { } }); } });
            Test("case colliding manifest entries rejected", () => { using (var p = new PackageFixture("collision")) { p.WriteManifest(new[] { "SITE.json", "site.json" }); Refused("CASE_COLLIDING_MANIFEST_PATH", () => { using (var package = p.Open()) { } }); } });
            Test("real native adapter stages and verifies owned signed QA byte fixture", () => {
                using (var p = new PackageFixture("native-adapter")) {
                    var model = Site(); model["environment"] = "qa";
                    File.WriteAllBytes(Path.Combine(p.DirectoryPath, "SITE.json"), Json.Bytes(model));
                    File.WriteAllText(Path.Combine(p.DirectoryPath, "config.template.json"), "{\"player\":{\"runtime\":{\"mode\":\"qa\"},\"backend\":{\"baseUrl\":\"https://192.0.2.10:8443\",\"socketIoUrl\":\"wss://192.0.2.10:8443\"},\"transportTls\":{\"enabled\":true,\"strictCertificateValidation\":true,\"caPath\":\"@PROFILE@/transport-ca.crt\"}}}");
                    File.WriteAllText(Path.Combine(p.DirectoryPath, "fixture-installer.bin"), "synthetic fixture bytes; NEVER EXECUTE");
                    var hashes = new Dictionary<string, object> { { "DARSHAN-Player.exe", Check.Hash(Encoding.UTF8.GetBytes("fake-player")) }, { "resources/app.asar", Check.Hash(Encoding.UTF8.GetBytes("fake-asar")) }, { "resources/native/windows-cache-read-guard.exe", Check.Hash(Encoding.UTF8.GetBytes("fake-guard")) } };
                    File.WriteAllBytes(Path.Combine(p.DirectoryPath, "windows.json"), Json.Bytes(new { schema_version = 1, site_descriptor = "SITE.json", site = "fixture", environment = "qa", release = "r2", profile = new { schema = "fixture-v1", compatible_from_schemas = new string[0], config_template = "config.template.json" }, runtime = new { installer = "fixture-installer.bin", files = hashes } }));
                    p.WriteManifest(new[] { "SITE.json", "windows.json", "config.template.json", "fixture-installer.bin" });
                    string sid = WindowsIdentity.GetCurrent().User.Value, state = Path.Combine(root, "native-adapter-state"); NativeWindowsActions.PrivateDirectory(state, sid);
                    var intent = new Intent { Operation = "fresh", TransactionId = "native-fixture-" + Guid.NewGuid().ToString("N"), Site = "fixture", Environment = "qa", Release = "r2", AuthorizationRef = "staging/fresh", ManifestHash = p.Manifest, Sid = sid };
                    using (var package = p.Open()) {
                        var actual = new NativeWindowsActions(package, intent, "SITE.json", "windows.json", state); actual.Preflight();
                        string stage = Path.Combine(state, "package"); package.Stage(stage);
                        using (var staged = new SignedPackage(stage, p.Manifest, p.Pin)) { var stagedActual = new NativeWindowsActions(staged, intent, "SITE.json", "windows.json", state); stagedActual.Preflight(); }
                        NativeWindowsActions.PrivateDirectory(actual.ProgramRoot, sid);
                        foreach (var file in new[] { new[] { "DARSHAN-Player.exe", "fake-player" }, new[] { "resources/app.asar", "fake-asar" }, new[] { "resources/native/windows-cache-read-guard.exe", "fake-guard" } }) {
                            string output = SafePath.Relative(actual.ProgramRoot, file[0]); Directory.CreateDirectory(Path.GetDirectoryName(output)); File.WriteAllText(output, file[1], new UTF8Encoding(false));
                        }
                        intent.Operation = "verify"; var verify = new NativeWindowsActions(package, intent, "SITE.json", "windows.json", state); verify.Preflight(); verify.VerifyCandidateWithoutElectron();
                        Check.That(!Directory.Exists(actual.ProfileRoot), "READ_ONLY_VERIFY_CREATED_PROFILE");
                        Test("actual selected config referenced CA contents are in Doctor input closure", () => {
                            NativeWindowsActions.PrivateDirectory(actual.ProfileRoot, sid); string alternateCa = Path.Combine(actual.ProfileRoot, "selected-only-ca.crt"); File.WriteAllText(alternateCa, "CA-v1");
                            File.WriteAllBytes(Path.Combine(actual.ProfileRoot, "site-config.json"), Json.Bytes(new { player = new { transportTls = new { enabled = true, strictCertificateValidation = true, caPath = alternateCa } } }));
                            var closure = typeof(NativeWindowsActions).GetMethod("DoctorInputClosure", BindingFlags.Instance | BindingFlags.NonPublic); Check.That(closure != null, "DOCTOR_CLOSURE_METHOD_REQUIRED");
                            string before = (string)closure.Invoke(actual, null); File.WriteAllText(alternateCa, "CA-v2"); Equal(false, before == (string)closure.Invoke(actual, null));
                        });
                        Test("executing native wrapper enforces backend candidate registration readback", () => {
                            var effects = new Actions { Observation = RuntimeObservation.Candidate, MissingCandidateRegistration = true };
                            typeof(NativeWindowsActions).GetField("admittedEffects", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(actual, effects);
                            Refused("CANDIDATE_NSIS_REGISTRATION_MISSING", () => actual.VerifyCandidateWithoutElectron()); Equal(1, effects.VerifyCandidateCount); Equal(0, effects.DoctorCount);
                        });
                        // Keep owned fixture provenance for review. No candidate executable runs.
                        NativeWindowsActions.WriteNew(Path.Combine(state, "native-adapter-result.json"), Json.Bytes(new { status = "PASS", scope = "SYNTHETIC_SIGNED_QA_BYTES_ONLY", program = actual.ProgramRoot, profile_created_for_byte_verification = false, profile_created_for_closure_fixture = true, fixture_manifest_sha256 = p.Manifest, fixture_signing_der_sha256 = p.Pin, public_release_trust_override = false, installer_executed = false, electron_started = false }));
                    }
                }
            });
            Test("journal lock excludes concurrent writers", () => { string path = Path.Combine(Fresh("lock"), "journal.jsonl"); using (var first = new Journal(path, Binding())) { try { using (var second = new Journal(path, Binding())) { } throw new Exception("Concurrent writer admitted"); } catch (IOException) { } } });
            Test("journal rejects different transaction binding", () => { string path = Path.Combine(Fresh("binding"), "journal.jsonl"); using (var journal = new Journal(path, Binding())) { } Refused("TRANSACTION_BINDING_MISMATCH", () => { using (var journal = new Journal(path, Binding("r3"))) { } }); });
            Test("torn durable intent is blocked", () => { string path = Path.Combine(Fresh("torn"), "journal.jsonl"); using (var journal = new Journal(path, Binding())) journal.Append("install-intent", new { }); File.AppendAllText(path, "{"); Refused("TORN_JOURNAL_WRITE", () => { using (var journal = new Journal(path, Binding())) { } }); });
            Test("journal corruption is blocked", () => { string path = Path.Combine(Fresh("corrupt"), "journal.jsonl"); using (var journal = new Journal(path, Binding())) journal.Append("install-intent", new { }); string text = File.ReadAllText(path); File.WriteAllText(path, text.Replace("install-intent", "install-result"), new UTF8Encoding(false)); Refused("CORRUPT_JOURNAL_CHAIN", () => { using (var journal = new Journal(path, Binding())) { } }); });
            Test("prepare never installs or starts Electron", () => { var actions = new Actions(); using (var journal = new Journal(Path.Combine(Fresh("prepare"), "journal.jsonl"), Binding())) Equal("PREPARED_EXECUTION_NOT_REQUESTED", new Lifecycle(journal, actions).Run("update", false)); Equal(0, actions.InstallCount); Equal(0, actions.DoctorCount); });
            Test("prepared operation cannot change on same transaction", () => { var actions = new Actions(); using (var journal = new Journal(Path.Combine(Fresh("operation-binding"), "journal.jsonl"), Binding())) { var life = new Lifecycle(journal, actions); life.Run("update", false); Refused("TRANSACTION_OPERATION_MISMATCH", () => life.Run("fresh", true)); } Equal(0, actions.InstallCount); });
            Test("reset stays explicit BLOCKED and preserves profile", () => { var actions = new Actions(); using (var journal = new Journal(Path.Combine(Fresh("reset"), "journal.jsonl"), Binding())) Refused("EXPLICIT_RESET_PROFILE_RECOVERY_NOT_QUALIFIED", () => new Lifecycle(journal, actions).Run("reset", true)); Equal(0, actions.InstallCount); Equal(0, actions.RecoveryCount); });
            Test("missing qualified rollback blocks before installer", () => { var actions = new Actions { MissingRecovery = true }; using (var journal = new Journal(Path.Combine(Fresh("no-recovery"), "journal.jsonl"), Binding())) Refused("SIGNED_NATIVE_RECOVERY_QUALIFICATION_REQUIRED", () => new Lifecycle(journal, actions).Run("update", true)); Equal(0, actions.InstallCount); });
            Test("unknown profile compatibility blocks before installer", () => { var actions = new Actions { CompatibilityUnknown = true }; using (var journal = new Journal(Path.Combine(Fresh("compatibility"), "journal.jsonl"), Binding())) Refused("PROFILE_COMPATIBILITY_UNCERTAIN", () => new Lifecycle(journal, actions).Run("update", true)); Equal(0, actions.InstallCount); });
            Test("crash after NSIS effect reconciles without reinstall", () => {
                var actions = new Actions { FailInstallAfterEffect = true }; string path = Path.Combine(Fresh("resume-candidate"), "journal.jsonl");
                using (var journal = new Journal(path, Binding())) Refused("RECONCILIATION_REQUIRED", () => new Lifecycle(journal, actions).Run("update", true));
                using (var journal = new Journal(path, Binding())) Equal("CANDIDATE_READY_ACCEPTANCE_PENDING", new Lifecycle(journal, actions).Run("resume", true));
                Equal(1, actions.InstallCount); Equal(1, actions.DoctorCount);
            });
            Test("partial install requires explicit recovery; resume never rolls back", () => {
                var actions = new Actions { FailInstallAfterEffect = true }; string path = Path.Combine(Fresh("resume-partial"), "journal.jsonl");
                using (var journal = new Journal(path, Binding())) Refused("RECONCILIATION_REQUIRED", () => new Lifecycle(journal, actions).Run("update", true));
                actions.Observation = RuntimeObservation.PartialOrUnknown;
                using (var journal = new Journal(path, Binding())) Refused("PARTIAL_INSTALL_REQUIRES_EXPLICIT_RECOVER", () => new Lifecycle(journal, actions).Run("resume", true));
                Equal(0, actions.RecoveryCount);
                using (var journal = new Journal(path, Binding())) Equal("RECOVERED_VERIFIED", new Lifecycle(journal, actions).Run("recover", true)); Equal(1, actions.RecoveryCount);
            });
            Test("original runtime after interrupted install is no candidate success", () => {
                var actions = new Actions(); using (var journal = new Journal(Path.Combine(Fresh("resume-original"), "journal.jsonl"), Binding())) { journal.Append("baseline-preserved", new { }); journal.Append("install-intent", new { }); Refused("ORIGINAL_PRESENT_CANDIDATE_NOT_APPLIED", () => new Lifecycle(journal, actions).Run("resume", true)); } Equal(0, actions.DoctorCount);
            });
            Test("recovery direction remains sticky after partial recovery despite candidate bytes", () => {
                var actions = new Actions { FailDoctor = true, FailRecovery = true }; using (var journal = new Journal(Path.Combine(Fresh("sticky-recovery"), "journal.jsonl"), Binding())) {
                    var lifecycle = new Lifecycle(journal, actions); Refused("RECONCILIATION_REQUIRED", () => lifecycle.Run("update", true));
                    Refused("SIMULATED_PARTIAL_RECOVERY_INTERRUPTED", () => lifecycle.Run("recover", true)); journal.Append("actor-observation", new { runtime = "Candidate" });
                    int doctors = actions.DoctorCount, installs = actions.InstallCount; actions.FailDoctor = false;
                    Refused("RECOVERY_IN_PROGRESS_REQUIRES_EXPLICIT_RECOVER", () => lifecycle.Run("resume", true)); Equal(doctors, actions.DoctorCount); Equal(installs, actions.InstallCount);
                    actions.FailRecovery = false; Equal("RECOVERED_VERIFIED", lifecycle.Run("recover", true)); journal.Append("actor-observation", new { }); Equal("RECOVERED_VERIFIED", lifecycle.Run("resume", true)); Equal(doctors, actions.DoctorCount);
                }
            });
            Test("doctor failure does not produce candidate-ready receipt", () => {
                var actions = new Actions { FailDoctor = true }; using (var journal = new Journal(Path.Combine(Fresh("doctor-failed"), "journal.jsonl"), Binding())) { Refused("RECONCILIATION_REQUIRED", () => new Lifecycle(journal, actions).Run("update", true)); Equal(false, journal.Events.Any(e => Check.Text(e, "kind") == "candidate-ready")); }
            });
            Test("verify is read-only bytes scope; no doctor or NSIS", () => { var actions = new Actions { Observation = RuntimeObservation.Candidate }; using (var journal = new Journal(Path.Combine(Fresh("verify"), "journal.jsonl"), Binding())) Equal("VERIFIED_BYTES_ONLY", new Lifecycle(journal, actions).Run("verify", true)); Equal(0, actions.InstallCount); Equal(0, actions.DoctorCount); });
            Test("native process start gap without receipt blocks recovery", () => { string state = Fresh("process-start-gap"); NativeWindowsActions.WriteNew(Path.Combine(state, "install-process-start-intent.json"), Json.Bytes(new { image = "fixture", image_sha256 = new string('a', 64) })); Refused("NSIS_START_RECEIPT_MISSING_RECONCILIATION_REQUIRED", () => DurableNativeEffect.RequireTerminalOrUnstarted(state, "install")); });
            Test("complete fresh runtime files without native registration are never Candidate", () => {
                string state = Fresh("nr"); var files = new Dictionary<string, object>();
                foreach (string path in new[] { "DARSHAN-Player.exe", "resources/app.asar", "resources/native/windows-cache-read-guard.exe", "payload.bin" }) { byte[] bytes = Encoding.UTF8.GetBytes("synthetic-readback-only-" + path); string file = SafePath.Relative(Path.Combine(state, "program"), path); Directory.CreateDirectory(Path.GetDirectoryName(file)); File.WriteAllBytes(file, bytes); files.Add(path, Check.Hash(bytes)); }
                byte[] uninstaller = Encoding.UTF8.GetBytes("synthetic uninstaller NEVER RUN"); File.WriteAllBytes(Path.Combine(state, "program", "Uninstall DARSHAN-Player.exe"), uninstaller);
                var actions = new OwnedFreshNsis(new FreshNsisSpec { State = state, RuntimeFiles = files, UninstallerSha256 = Check.Hash(uninstaller), QualifiedRuntimeFileCount = files.Count });
                Equal(RuntimeObservation.PartialOrUnknown, actions.Observe());
            });
            Test("fresh NSIS requires the qualified complete runtime count", () => {
                var files = new Dictionary<string, object> { { "DARSHAN-Player.exe", new string('a', 64) }, { "resources/app.asar", new string('b', 64) }, { "resources/native/windows-cache-read-guard.exe", new string('c', 64) } };
                var spec = new FreshNsisSpec { State = Fresh("qualified-count"), RuntimeFiles = files, QualifiedRuntimeFileCount = 4 }; var actions = new OwnedFreshNsis(spec);
                Refused("EXACT_QUALIFIED_RUNTIME_REQUIRED", () => actions.RequireQualifiedRecovery()); files.Add("resources/required.bin", new string('d', 64)); actions.RequireQualifiedRecovery();
            });
            Test("live exact native process receipt blocks opposite effect", () => {
                string state = Fresh("process-live"); using (var process = Process.GetCurrentProcess()) {
                    string image = process.MainModule.FileName; string intent = Path.Combine(state, "install-process-start-intent.json"); NativeWindowsActions.WriteNew(intent, Json.Bytes(new { schema_version = 2, state_root = state, effect = "install", sid = WindowsIdentity.GetCurrent().User.Value, arguments_sha256 = new string('b', 64), image = image, image_sha256 = new string('a', 64) }));
                    NativeWindowsActions.WriteNew(Path.Combine(state, "install-process.json"), Json.Bytes(new { schema_version = 2, start_intent_sha256 = Check.HashFile(intent), image = image, image_sha256 = new string('a', 64), pid = process.Id, session = process.SessionId, start_ticks = process.StartTime.ToUniversalTime().Ticks.ToString(CultureInfo.InvariantCulture) }));
                    Refused("NSIS_PROCESS_STILL_ACTIVE_RECOVERY_REFUSED", () => DurableNativeEffect.RequireTerminalOrUnstarted(state, "install"));
                }
            });
            Test("native terminal exit receipt is durable and hash bound", () => {
                string state = Fresh("process-terminal"), image = Assembly.GetExecutingAssembly().Location;
                DurableNativeEffect.Run(state, "install", image, "--native-child 0", 10000, Check.HashFile(image)); DurableNativeEffect.RequireTerminalOrUnstarted(state, "install");
                var result = Json.Read(File.ReadAllBytes(Path.Combine(state, "install-process-result.json"))); Equal(0, result["exit_code"]);
                Refused("NSIS_EFFECT_ALREADY_STARTED_RECONCILIATION_REQUIRED", () => DurableNativeEffect.Run(state, "install", image, "--native-child 0", 10000, Check.HashFile(image)));
                File.AppendAllText(Path.Combine(state, "install-process.json"), " "); Refused("NSIS_PROCESS_RESULT_BINDING_MISMATCH", () => DurableNativeEffect.RequireTerminalOrUnstarted(state, "install"));
            });
            Test("native timeout never starts recovery while alive or without known exit", () => {
                string state = Fresh("process-timeout"), image = Assembly.GetExecutingAssembly().Location;
                Refused("NSIS_STILL_RUNNING_RECONCILIATION_REQUIRED", () => DurableNativeEffect.Run(state, "install", image, "--native-child 1000", 1, Check.HashFile(image)));
                Refused("NSIS_PROCESS_STILL_ACTIVE_RECOVERY_REFUSED", () => DurableNativeEffect.RequireTerminalOrUnstarted(state, "install"));
                Thread.Sleep(1500); Refused("NSIS_TERMINAL_EXIT_NOT_RECORDED", () => DurableNativeEffect.RequireTerminalOrUnstarted(state, "install"));
            });
            Test("native receipts cannot be copied to another transaction", () => { string first = Fresh("receipt-context"), second = Fresh("wrong-context"), image = Assembly.GetExecutingAssembly().Location; DurableNativeEffect.Run(first, "install", image, "--native-child 0", 10000, Check.HashFile(image)); foreach (string file in Directory.GetFiles(first)) File.Copy(file, Path.Combine(second, Path.GetFileName(file))); Refused("NSIS_EFFECT_CONTEXT_MISMATCH", () => DurableNativeEffect.RequireTerminalOrUnstarted(second, "install")); });
            Test("invalid native asset fails before durable start uncertainty", () => { string state = Fresh("bad-effect-asset"), image = Assembly.GetExecutingAssembly().Location; Refused("QUALIFIED_NSIS_ASSET_MISMATCH", () => DurableNativeEffect.Run(state, "install", image, "--native-child 0", 10000, new string('0', 64))); Equal(false, File.Exists(Path.Combine(state, "install-process-start-intent.json"))); });
            Test("captured doctor process receipts bind output and never replay", () => {
                string state = Fresh("captured-doctor"), image = Assembly.GetExecutingAssembly().Location; var start = new ProcessStartInfo(image, "--native-child 0") { UseShellExecute = false, CreateNoWindow = true };
                Equal("", DurableNativeEffect.Capture(state, "doctor", start, 10000, Check.HashFile(image))); string receipt = Check.HashFile(Path.Combine(state, "doctor-process.json"));
                Equal("", DurableNativeEffect.Capture(state, "doctor", start, 10000, Check.HashFile(image))); Equal(receipt, Check.HashFile(Path.Combine(state, "doctor-process.json")));
                var changedDirectory = new ProcessStartInfo(image, "--native-child 0") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Fresh("doctor-other-directory") }; Refused("DOCTOR_REPLAY_CONTEXT_MISMATCH", () => DurableNativeEffect.Capture(state, "doctor", changedDirectory, 10000, Check.HashFile(image)));
                Refused("DOCTOR_REPLAY_CONTEXT_MISMATCH", () => DurableNativeEffect.Capture(state, "doctor", start, 10000, Check.HashFile(image), new string('a', 64)));
                File.AppendAllText(Path.Combine(state, "doctor-process.stdout"), "changed"); Refused("DOCTOR_CAPTURE_RECEIPT_MISMATCH", () => DurableNativeEffect.RequireAllTerminalOrUnstarted(state));
            });
            Test("doctor rejects missing ambiguous and duplicate reports", () => { Refused("EXACTLY_ONE_COMPLETE_DOCTOR_REPORT_REQUIRED", () => NativeDoctorAcceptance.Parse("no report")); Refused("DOCTOR_JSON_INVALID_OR_AMBIGUOUS", () => NativeDoctorAcceptance.Parse("{\"app\":{},\"app\":{}}")); });
            PreservationFixtures.Run(Test, Equal, Refused, root);
            Console.WriteLine("PASS " + count + " native fixture tests; NSIS/Electron/Player/registry mutations NOT RUN"); return 0;
        } catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
