using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Diagnostics;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Globalization;
using System.Text;
using Darshan.Deployment;

internal static class FixtureTests {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool CreateHardLink(string path, string existing, IntPtr security);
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
        public int InstallCount, DoctorCount, RecoveryCount, VerifyCandidateCount, VerifyOriginalCount;
        public bool MissingRecovery, CompatibilityUnknown, FailInstallAfterEffect, FailDoctor, FailRecovery, MissingCandidateRegistration, UnsafeRecoveryState;
        public RuntimeObservation Observation = RuntimeObservation.Original;
        public void Preflight() { if (CompatibilityUnknown) throw new Blocked("PROFILE_COMPATIBILITY_UNCERTAIN"); }
        public void RequireQualifiedRecovery() { if (UnsafeRecoveryState) throw new Blocked("CANDIDATE_DURABLE_STATE_CHANGED_RECOVERY_REFUSED"); if (MissingRecovery) throw new Blocked("SIGNED_NATIVE_RECOVERY_QUALIFICATION_REQUIRED"); }
        public void PreserveBaseline() { }
        public void InstallCandidate() { InstallCount++; Observation = RuntimeObservation.Candidate; if (FailInstallAfterEffect) throw new IOException("lost process receipt"); }
        public RuntimeObservation Observe() { return Observation; }
        public void VerifyCandidateWithoutElectron() { VerifyCandidateCount++; if (MissingCandidateRegistration) throw new Blocked("CANDIDATE_NSIS_REGISTRATION_MISSING"); if (Observation != RuntimeObservation.Candidate) throw new Blocked("RUNTIME_FILE_MISMATCH"); }
        public void Doctor() { DoctorCount++; if (FailDoctor) throw new Blocked("DOCTOR_FAILED"); }
        public void RecoverOriginal() { RecoveryCount++; if (FailRecovery) throw new Blocked("SIMULATED_PARTIAL_RECOVERY_INTERRUPTED"); Observation = RuntimeObservation.Original; }
        public void VerifyOriginalAndRegistration() { VerifyOriginalCount++; if (Observation != RuntimeObservation.Original) throw new Blocked("REGISTRATION_MISMATCH"); }
    }
    private sealed class PackageFixture : IDisposable {
        public string DirectoryPath, Manifest, Pin;
        private RSACryptoServiceProvider rsa;
        public PackageFixture(string name, bool privateRoot = false) {
            DirectoryPath = privateRoot ? Path.Combine(root, name + "-" + Guid.NewGuid().ToString("N")) : Fresh(name); if (privateRoot) NativeWindowsActions.PrivateDirectory(DirectoryPath, WindowsIdentity.GetCurrent().User.Value); Directory.CreateDirectory(Path.Combine(DirectoryPath, "checksums")); Directory.CreateDirectory(Path.Combine(DirectoryPath, "trust"));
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
            Test("deployment labels do not invent a Backend identity environment", () => {
                Equal("", NativeWindowsActions.BackendEnvironmentName(new Dictionary<string, object>()));
                Equal("", NativeWindowsActions.BackendEnvironmentName(new Dictionary<string, object> { { "environment", new Dictionary<string, object>() } }));
            });
            Test("signed Backend environment pin remains exact", () => {
                foreach (string name in new[] { "development", "qa", "staging", "production" })
                    Equal(name, NativeWindowsActions.BackendEnvironmentName(new Dictionary<string, object> { { "environment", new Dictionary<string, object> { { "name", name } } } }));
            });
            Test("malformed Backend identity environment is refused", () => {
                foreach (object invalid in new object[] { null, 1, " development", "development\n" })
                    Refused("SIGNED_BACKEND_ENVIRONMENT_INVALID", () => NativeWindowsActions.BackendEnvironmentName(new Dictionary<string, object> { { "environment", new Dictionary<string, object> { { "name", invalid } } } }));
                Refused("SIGNED_BACKEND_ENVIRONMENT_INVALID", () => NativeWindowsActions.BackendEnvironmentName(new Dictionary<string, object> { { "environment", "qa" } }));
            });
            Test("NSIS estimated size measured retained installer", () => Equal(394777, OwnedPairedNsis.MeasuredNsisEstimatedSize(404251880L)));
            Test("NSIS estimated size below half rounds down", () => { Equal(0, OwnedPairedNsis.MeasuredNsisEstimatedSize(511)); Equal(1, OwnedPairedNsis.MeasuredNsisEstimatedSize(1535)); });
            Test("NSIS estimated size half rounds up", () => { Equal(1, OwnedPairedNsis.MeasuredNsisEstimatedSize(512)); Equal(2, OwnedPairedNsis.MeasuredNsisEstimatedSize(1536)); });
            Test("NSIS estimated size whole units exact", () => { Equal(0, OwnedPairedNsis.MeasuredNsisEstimatedSize(0)); Equal(1, OwnedPairedNsis.MeasuredNsisEstimatedSize(1024)); });
            Test("NSIS estimated size rejects negative", () => Refused("NSIS_ESTIMATED_SIZE_INVALID", () => OwnedPairedNsis.MeasuredNsisEstimatedSize(-1)));
            Test("NSIS estimated size preserves overflow refusal", () => { bool refused = false; try { OwnedPairedNsis.MeasuredNsisEstimatedSize(long.MaxValue); } catch (OverflowException) { refused = true; } Equal(true, refused); });
            Test("measured retained and current PE version pair accepted", () => OwnedPairedNsis.RequireMeasuredPeVersions("1.0.0.0", "1.0.0"));
            Test("unmeasured PE product version refused", () => { Refused("NSIS_GENERATED_REGISTRATION_VERSION_UNSUPPORTED", () => OwnedPairedNsis.RequireMeasuredPeVersions("1.0.0", "1.0.0")); Refused("NSIS_GENERATED_REGISTRATION_VERSION_UNSUPPORTED", () => OwnedPairedNsis.RequireMeasuredPeVersions("1.0.1.0", "1.0.0")); });
            Test("unmeasured PE file version refused", () => { Refused("NSIS_GENERATED_REGISTRATION_VERSION_UNSUPPORTED", () => OwnedPairedNsis.RequireMeasuredPeVersions("1.0.0.0", "1.0.0.0")); Refused("NSIS_GENERATED_REGISTRATION_VERSION_UNSUPPORTED", () => OwnedPairedNsis.RequireMeasuredPeVersions("1.0.0.0", "1.0.1")); });
            Test("read-only inspection rejects activation arguments before package or profile access", () => { Equal(20, NativeProfileInspection.Run(new[] { "--execute" })); Equal(20, NativeProfileInspection.Run(new[] { "--operation", "update" })); });
            Test("inspection evidence cannot mutate an observed native root", () => {
                string owned = Fresh("inspect-overlap"); File.WriteAllText(Path.Combine(owned, "sentinel"), "retain"); string before = CanonicalValue.Hash(NativePreservation.NormalizedTree(owned));
                var scope = new NativePreservationScope { Binding = new Dictionary<string, object> { { "sid", WindowsIdentity.GetCurrent().User.Value }, { "profile_root", owned } }, ProfileRoots = new[] { owned }, RuntimeRoots = new string[0], StartupRoots = new string[0] };
                Refused("INSPECTION_OUTPUT_OVERLAPS_OBSERVED_ROOT", () => NativeProfileAdoption.Inspect(scope, new string('a', 64), owned)); Equal(before, CanonicalValue.Hash(NativePreservation.NormalizedTree(owned)));
            });
            Test("managed bootstrap parser rejects scripts expansion and appended activation", () => {
                string command = @"--managed-launch --package ""C:\Approved Media\old"" --manifest-sha256-file ""C:\Private\manifest.sha256"" --site-descriptor site/descriptor.json --windows-descriptor windows/adapter.json";
                var parsed = ManagedTaskLease.CanonicalLaunchArguments(command); Equal(@"C:\Approved Media\old", parsed["package"]); Equal(@"C:\Private\manifest.sha256", parsed["digest"]);
                foreach (string value in new[] { "--native-child 0", command + " --execute", command.Replace("Approved Media", "%USERPROFILE%") }) Refused("MANAGED_TASK_CANONICAL_LAUNCH_ARGUMENTS_REQUIRED", () => ManagedTaskLease.CanonicalLaunchArguments(value));
            });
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
            Test("adopted old record deterministically binds launch references without a manifest cycle", () => {
                var report = new Dictionary<string, object> { { "binding", new Dictionary<string, object> { { "sid", "fixture-sid" }, { "site", "fixture" }, { "environment", "qa" }, { "profile_schema", "fixture-v1" }, { "program_root", "program" }, { "profile_root", "profile" }, { "release", "old" } } }, { "identity", new Dictionary<string, object> { { "device_id_sha256", new string('a', 64) }, { "certificate_der_sha256", new string('b', 64) } } }, { "native_discovery_sha256", new string('c', 64) }, { "launch_security_sha256", new string('e', 64) } };
                var first = NativeProfileAdoption.InstalledRecordBytes(report, new string('d', 64), "original-tx", "site/descriptor.json", "windows/adapter.json");
                Equal(Check.Hash(first), Check.Hash(NativeProfileAdoption.InstalledRecordBytes(report, new string('d', 64), "original-tx", "site/descriptor.json", "windows/adapter.json")));
                var record = Json.Read(first); Equal(false, record.ContainsKey("manifest_sha256")); Equal(new string('e', 64), Check.Text(record, "launch_security_sha256")); Equal("original-tx", Check.Text(record, "launch_transaction_id")); Equal("site/descriptor.json", Check.Text(record, "launch_site_descriptor")); Equal("windows/adapter.json", Check.Text(record, "launch_windows_descriptor"));
                Equal(false, Check.Hash(first) == Check.Hash(NativeProfileAdoption.InstalledRecordBytes(report, new string('d', 64), "other-tx", "site/descriptor.json", "windows/adapter.json")));
            });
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
                        Test("Doctor and UI preserve unspecified Backend identity under QA policy", () => {
                            foreach (string argsValue in new[] { "--doctor", "" }) {
                                var start = actual.PlayerStartInfo(argsValue);
                                Equal("", start.EnvironmentVariables["DARSHAN_ENVIRONMENT_NAME"]);
                                Equal("qa", start.EnvironmentVariables["DARSHAN_RUNTIME_MODE"]);
                                Equal(null, start.EnvironmentVariables["SIGNHEX_ENVIRONMENT_NAME"]);
                            }
                        });
                        string stage = Path.Combine(state, "package"); package.Stage(stage);
                        using (var staged = new SignedPackage(stage, p.Manifest, p.Pin)) { var stagedActual = new NativeWindowsActions(staged, intent, "SITE.json", "windows.json", state); stagedActual.Preflight(); }
                        NativeWindowsActions.PrivateDirectory(actual.ProgramRoot, sid);
                        foreach (var file in new[] { new[] { "DARSHAN-Player.exe", "fake-player" }, new[] { "resources/app.asar", "fake-asar" }, new[] { "resources/native/windows-cache-read-guard.exe", "fake-guard" } }) {
                            string output = SafePath.Relative(actual.ProgramRoot, file[0]); Directory.CreateDirectory(Path.GetDirectoryName(output)); File.WriteAllText(output, file[1], new UTF8Encoding(false));
                        }
                        intent.Operation = "verify"; var verify = new NativeWindowsActions(package, intent, "SITE.json", "windows.json", state); verify.Preflight(); verify.VerifyCandidateWithoutElectron();
                        Test("Doctor and managed UI explicitly isolate Electron user data", () => { foreach (string argsValue in new[] { "--doctor", "" }) Check.That(actual.PlayerStartInfo(argsValue).Arguments.Contains("--user-data-dir=\"" + Path.Combine(actual.ProfileRoot, "chromium-session") + "\""), "EXPLICIT_CHROMIUM_PROFILE_ARGUMENT_REQUIRED"); });
                        Check.That(!Directory.Exists(actual.ProfileRoot), "READ_ONLY_VERIFY_CREATED_PROFILE");
                        Test("actual selected config referenced CA contents are in Doctor input closure", () => {
                            NativeWindowsActions.PrivateDirectory(actual.ProfileRoot, sid); string alternateCa = Path.Combine(actual.ProfileRoot, "selected-only-ca.crt"); File.WriteAllText(alternateCa, "CA-v1");
                            File.WriteAllBytes(Path.Combine(actual.ProfileRoot, "site-config.json"), Json.Bytes(new { player = new { transportTls = new { enabled = true, strictCertificateValidation = true, caPath = alternateCa } } }));
                            var closure = typeof(NativeWindowsActions).GetMethod("DoctorInputClosure", BindingFlags.Instance | BindingFlags.NonPublic); Check.That(closure != null, "DOCTOR_CLOSURE_METHOD_REQUIRED");
                            string before = (string)closure.Invoke(actual, null); File.WriteAllText(alternateCa, "CA-v2"); Equal(false, before == (string)closure.Invoke(actual, null));
                        });
                        Test("managed launch requires one current security authority and refuses accepted input drift", () => {
                            var closure = typeof(NativeWindowsActions).GetMethod("DoctorSecurityClosure", BindingFlags.Instance | BindingFlags.NonPublic); string expected = (string)closure.Invoke(actual, null);
                            actual.RequireLaunchSecurity(expected, null); Refused("MANAGED_LAUNCH_UNIQUE_SECURITY_AUTHORITY_REQUIRED", () => actual.RequireLaunchSecurity(null, null)); Refused("MANAGED_LAUNCH_UNIQUE_SECURITY_AUTHORITY_REQUIRED", () => actual.RequireLaunchSecurity(expected, expected));
                            string ca = Path.Combine(actual.ProfileRoot, "selected-only-ca.crt"); File.WriteAllText(ca, "changed-after-accepted-doctor"); Refused("MANAGED_LAUNCH_ACCEPTED_SECURITY_INPUTS_CHANGED", () => actual.RequireLaunchSecurity(expected, null));
                            expected = (string)closure.Invoke(actual, null); string runtimeConfig = Path.Combine(actual.ProfileRoot, "config.json"); File.WriteAllBytes(runtimeConfig, Json.Bytes(new { runtime = new { mode = "qa" } })); Refused("MANAGED_LAUNCH_ACCEPTED_SECURITY_INPUTS_CHANGED", () => actual.RequireLaunchSecurity(expected, null));
                            expected = (string)closure.Invoke(actual, null); File.WriteAllBytes(runtimeConfig, Json.Bytes(new { runtime = new { mode = "production" } })); Refused("MANAGED_LAUNCH_ACCEPTED_SECURITY_INPUTS_CHANGED", () => actual.RequireLaunchSecurity(expected, null)); File.Delete(runtimeConfig);
                            Equal(false, File.Exists(Path.Combine(state, "install-process-start-intent.json"))); Equal(false, Directory.Exists(Path.Combine(state, "managed-launch")));
                        });
                        Test("executing native wrapper enforces backend candidate registration readback", () => {
                            var effects = new Actions { Observation = RuntimeObservation.Candidate, MissingCandidateRegistration = true };
                            typeof(NativeWindowsActions).GetField("admittedEffects", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(actual, effects);
                            Refused("CANDIDATE_NSIS_REGISTRATION_MISSING", () => actual.VerifyCandidateWithoutElectron()); Equal(1, effects.VerifyCandidateCount); Equal(0, effects.DoctorCount);
                        });
                        // Keep owned fixture provenance for review. No candidate executable runs.
                        Test("joined successful Doctor cannot accept runtime or registration drift", () => {
                            typeof(NativeWindowsActions).GetField("admittedEffects", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(actual, null); typeof(NativeWindowsActions).GetField("admittedOperation", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(actual, "fresh");
                            var env = (Dictionary<string, string>)typeof(NativeWindowsActions).GetField("environment", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(actual); string output = Json.String(new { app = new { execPath = Path.Combine(actual.ProgramRoot, "DARSHAN-Player.exe"), packaged = true, runtimeMode = "qa" }, paths = new { runtimeRoot = actual.ProfileRoot, configPath = env["DARSHAN_CONFIG_PATH"], cachePath = env["DARSHAN_CACHE_PATH"], certDir = env["DARSHAN_MTLS_CERT_DIR"], certPaths = new { cert = env["DARSHAN_MTLS_CERT_PATH"], key = env["DARSHAN_MTLS_KEY_PATH"], ca = env["DARSHAN_MTLS_CA_PATH"] } }, config = new { configFile = new { configured = true, loaded = true, path = Path.Combine(actual.ProfileRoot, "site-config.json") }, transportTls = new { enabled = true, strictCertificateValidation = true }, backend = new { apiBase = "https://192.0.2.10:8443", wsUrl = "wss://192.0.2.10:8443" } }, network = new { apiBase = "https://192.0.2.10:8443", dnsResolution = true, apiReachable = true }, pairing = new { paired = false } });
                            Equal("INSTALLED_AWAITING_PAIRING", actual.AcceptDoctorReportAfterReadback(output, null)); string asar = Path.Combine(actual.ProgramRoot, @"resources\app.asar"); File.WriteAllText(asar, "drift during joined Doctor"); Refused("RUNTIME_FILE_MISMATCH", () => actual.AcceptDoctorReportAfterReadback(output, null)); File.WriteAllText(asar, "fake-asar", new UTF8Encoding(false)); var effects = new Actions { Observation = RuntimeObservation.Candidate, MissingCandidateRegistration = true }; typeof(NativeWindowsActions).GetField("admittedEffects", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(actual, effects); Refused("CANDIDATE_NSIS_REGISTRATION_MISSING", () => actual.AcceptDoctorReportAfterReadback(output, null)); Equal(false, File.Exists(Path.Combine(state, "installed-observation-intent.json")));
                        });
                        Test("runtime external hardlink alias refuses before effect and retains foreign bytes", () => { typeof(NativeWindowsActions).GetField("admittedEffects", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(actual, null); string alias = Path.Combine(root, "external-runtime-alias-" + Guid.NewGuid().ToString("N")), asar = Path.Combine(actual.ProgramRoot, @"resources\app.asar"); Check.That(CreateHardLink(alias, asar, IntPtr.Zero), "NATIVE_RUNTIME_ALIAS_FIXTURE_CREATE_FAILED"); try { Refused("WRITABLE_PROFILE_HARD_LINKS_UNSUPPORTED", () => actual.VerifyCandidateWithoutElectron()); Equal("fake-asar", File.ReadAllText(alias)); Equal(false, File.Exists(Path.Combine(state, "install-process-start-intent.json"))); } finally { File.Delete(alias); } });
                        Test("recovery before baseline keeps durable no-effect readback across helper reconstruction", () => { var original = new Actions(); typeof(NativeWindowsActions).GetField("admittedEffects", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(actual, original); typeof(NativeWindowsActions).GetField("admittedOperation", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(actual, "fresh"); actual.RecoverOriginal(); actual.VerifyOriginalAndRegistration(); var reconstructed = new NativeWindowsActions(package, intent, "SITE.json", "windows.json", state); typeof(NativeWindowsActions).GetField("admittedEffects", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(reconstructed, original); typeof(NativeWindowsActions).GetField("admittedOperation", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(reconstructed, "fresh"); reconstructed.VerifyOriginalAndRegistration(); Equal(0, original.VerifyOriginalCount); Equal(0, original.RecoveryCount); Equal(0, original.DoctorCount); Equal(false, File.Exists(Path.Combine(state, "install-process-start-intent.json"))); });
                        NativeWindowsActions.WriteNew(Path.Combine(state, "native-adapter-result.json"), Json.Bytes(new { status = "PASS", scope = "SYNTHETIC_SIGNED_QA_BYTES_ONLY", program = actual.ProgramRoot, profile_created_for_byte_verification = false, profile_created_for_closure_fixture = true, fixture_manifest_sha256 = p.Manifest, fixture_signing_der_sha256 = p.Pin, public_release_trust_override = false, installer_executed = false, electron_started = false }));
                    }
                }
            });
            Test("actual recover preflight uses proven original for torn active JSON and absent marker", () => {
                using (var p = new PackageFixture("partial-recover-package")) { var model = Site(); model["environment"] = "qa"; File.WriteAllBytes(Path.Combine(p.DirectoryPath, "SITE.json"), Json.Bytes(model)); File.WriteAllText(Path.Combine(p.DirectoryPath, "config.template.json"), "{\"player\":{\"runtime\":{\"mode\":\"qa\"},\"backend\":{\"baseUrl\":\"https://192.0.2.10:8443\",\"socketIoUrl\":\"wss://192.0.2.10:8443\"},\"transportTls\":{\"enabled\":true,\"strictCertificateValidation\":true,\"caPath\":\"@PROFILE@/transport-ca.crt\"}}}"); File.WriteAllText(Path.Combine(p.DirectoryPath, "installer.bin"), "synthetic-never-execute"); var files = new Dictionary<string, object> { { "DARSHAN-Player.exe", new string('a', 64) }, { "resources/app.asar", new string('b', 64) }, { "resources/native/windows-cache-read-guard.exe", new string('c', 64) } }; File.WriteAllBytes(Path.Combine(p.DirectoryPath, "windows.json"), Json.Bytes(new { schema_version = 1, site_descriptor = "SITE.json", site = "fixture", environment = "qa", release = "r2", profile = new { schema = "fixture-v1", compatible_from_schemas = new[] { "fixture-v1" }, config_template = "config.template.json" }, runtime = new { installer = "installer.bin", files = files } })); p.WriteManifest(new[] { "SITE.json", "windows.json", "config.template.json", "installer.bin" });
                    string sid = WindowsIdentity.GetCurrent().User.Value, state = Path.Combine(root, "partial-state-" + Guid.NewGuid().ToString("N")); NativeWindowsActions.PrivateDirectory(state, sid); var intent = new Intent { Operation = "recover", TransactionId = "partial-" + Guid.NewGuid().ToString("N"), Sid = sid, ManifestHash = p.Manifest, AuthorizationRef = "staging/recover", FromRelease = "r1" };
                    using (var package = p.Open()) { var actions = new NativeWindowsActions(package, intent, "SITE.json", "windows.json", state); NativeWindowsActions.PrivateDirectory(actions.ProfileRoot, sid); File.WriteAllBytes(Path.Combine(actions.ProfileRoot, "config.json"), Json.Bytes(new { runtime = new { mode = "qa" }, apiBase = "https://192.0.2.10:8443", wsUrl = "wss://192.0.2.10:8443" })); File.WriteAllBytes(Path.Combine(actions.ProfileRoot, ".deployment-profile.json"), Json.Bytes(new { sid = sid, site = "fixture", environment = "qa", schema = "fixture-v1", release = "r1" })); File.WriteAllBytes(Path.Combine(actions.ProfileRoot, ".deployment-installed.json"), Json.Bytes(new { release = "r1" })); string original = CanonicalValue.Hash(NativePreservation.NormalizedTree(actions.ProfileRoot)); var checkpoint = new ProfileCheckpoint(state, actions.ProfileRoot, sid); checkpoint.Prepare(); checkpoint.Begin(); string result = Path.Combine(state, @"profile-checkpoint\candidate-copy-result.json"); File.Delete(result); File.WriteAllText(Path.Combine(actions.ProfileRoot, "config.json"), "{torn"); File.Delete(Path.Combine(actions.ProfileRoot, ".deployment-profile.json")); actions.Preflight(); Equal(false, File.Exists(Path.Combine(state, "install-process-start-intent.json")));
                        string proof = Path.Combine(state, @"profile-checkpoint\original.canonical"); byte[] saved = File.ReadAllBytes(proof); File.AppendAllText(proof, "changed"); Refused("PROFILE_CHECKPOINT_BINDING_CHANGED", () => actions.Preflight()); File.WriteAllBytes(proof, saved); checkpoint.RequireRecoveryIdentity(); checkpoint.Recover(); checkpoint.VerifyOriginal(); Equal(original, CanonicalValue.Hash(NativePreservation.NormalizedTree(actions.ProfileRoot)));
                        var freshIntent = new Intent { Operation = "fresh", TransactionId = "partial-fresh-" + Guid.NewGuid().ToString("N"), Sid = sid, ManifestHash = p.Manifest, AuthorizationRef = "staging/fresh" }; string freshState = Path.Combine(root, "fresh-partial-" + Guid.NewGuid().ToString("N")); NativeWindowsActions.PrivateDirectory(freshState, sid); var fresh = new NativeWindowsActions(package, freshIntent, "SITE.json", "windows.json", freshState); typeof(NativeWindowsActions).GetField("admittedOperation", BindingFlags.Instance | BindingFlags.NonPublic).SetValue(fresh, "fresh"); typeof(NativeWindowsActions).GetMethod("EnsureFreshProfile", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(fresh, null); File.WriteAllText(Path.Combine(fresh.ProfileRoot, "config.json"), "{torn"); File.WriteAllText(Path.Combine(fresh.ProfileRoot, ".deployment-profile.json"), "{torn"); freshIntent.Operation = "recover"; freshIntent.AuthorizationRef = "staging/recover"; fresh.Preflight(); string claim = Path.Combine(freshState, "fresh-profile-create-result.json"); byte[] claimBytes = File.ReadAllBytes(claim); var wrongClaim = Json.Read(claimBytes); wrongClaim["directory_identity_sha256"] = new string('f', 64); File.WriteAllBytes(claim, Json.Bytes(wrongClaim)); bool falseClaimRefused = false; try { fresh.Preflight(); } catch (Blocked) { falseClaimRefused = true; } Check.That(falseClaimRefused, "FALSE_FRESH_CLAIM_MUST_NOT_SKIP_PARTIAL_JSON"); File.WriteAllBytes(claim, claimBytes); Equal(false, File.Exists(Path.Combine(freshState, "install-process-start-intent.json")));

                    }
                }
            });
            Test("normal-user enabled native task is suspended and restored with exact XML and security", () => {
                using (var p = new PackageFixture("managed-task-package", true)) {
                    string sid = WindowsIdentity.GetCurrent().User.Value; NativeWindowsActions.PrivateDirectory(p.DirectoryPath, sid); File.Copy(Assembly.GetExecutingAssembly().Location, Path.Combine(p.DirectoryPath, "launcher.exe")); p.WriteManifest(new[] { "SITE.json", "launcher.exe" }); string name = "DARSHAN-MANAGED-LEASE-" + Guid.NewGuid().ToString("N"), state = Path.Combine(root, "managed-task-state-" + Guid.NewGuid().ToString("N")); NativeWindowsActions.PrivateDirectory(state, sid);
                    dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service")); service.Connect(); dynamic folder = service.GetFolder(@"\"), definition = service.NewTask(0); definition.Principal.UserId = sid; definition.Principal.LogonType = 3; definition.Principal.RunLevel = 0; definition.Settings.Enabled = true; definition.Settings.ExecutionTimeLimit = "PT1M"; dynamic action = definition.Actions.Create(0); action.Path = Path.Combine(p.DirectoryPath, "launcher.exe"); action.Arguments = "--native-child 0"; dynamic task = folder.RegisterTaskDefinition(name, definition, 2, sid, null, 3, null);
                    try { string xml = task.Xml, security = task.GetSecurityDescriptor(7); var plan = new Dictionary<string, object> { { "name", @"\" + name }, { "xml_sha256", Check.Hash(Encoding.UTF8.GetBytes(xml)) }, { "security_sha256", Check.Hash(Encoding.UTF8.GetBytes(security)) }, { "action_asset", "launcher.exe" }, { "arguments_sha256", Check.Hash(Encoding.UTF8.GetBytes("--native-child 0")) } };
                        var model = Site(); model["environment"] = "qa"; File.WriteAllBytes(Path.Combine(p.DirectoryPath, "SITE.json"), Json.Bytes(model));
                        File.WriteAllText(Path.Combine(p.DirectoryPath, "config.template.json"), "{\"player\":{\"runtime\":{\"mode\":\"qa\"},\"backend\":{\"baseUrl\":\"https://192.0.2.10:8443\",\"socketIoUrl\":\"wss://192.0.2.10:8443\"},\"transportTls\":{\"enabled\":true,\"strictCertificateValidation\":true,\"caPath\":\"@PROFILE@/transport-ca.crt\"}}}");
                        File.WriteAllText(Path.Combine(p.DirectoryPath, "installer.bin"), "synthetic-never-execute"); File.WriteAllText(Path.Combine(p.DirectoryPath, "launch.json"), "{}");
                        var files = new Dictionary<string, object> { { "DARSHAN-Player.exe", new string('a', 64) }, { "resources/app.asar", new string('b', 64) }, { "resources/native/windows-cache-read-guard.exe", new string('c', 64) } };
                        File.WriteAllBytes(Path.Combine(p.DirectoryPath, "windows.json"), Json.Bytes(new { schema_version = 1, site_descriptor = "SITE.json", site = "fixture", environment = "qa", release = "r2", qa_instance = "resume-bootstrap-" + Guid.NewGuid().ToString("N"), profile = new { schema = "fixture-v1", compatible_from_schemas = new[] { "fixture-v1" }, config_template = "config.template.json" }, runtime = new { installer = "installer.bin", files = files }, recovery_report = "effects.json" }));
                        File.WriteAllBytes(Path.Combine(p.DirectoryPath, "effects.json"), Json.Bytes(new { operation = "update", managed_tasks = new object[] { plan }, managed_launch = "launch.json" }));
                        p.WriteManifest(new[] { "SITE.json", "launcher.exe", "config.template.json", "installer.bin", "launch.json", "windows.json", "effects.json" });
                        using (var package = p.Open()) { var lease = new ManagedTaskLease(state, sid, package, new object[] { plan }); lease.Preflight(); lease.RequireLaunchAllowed(@"\" + name); lease.Prepare(); lease.Suspend(); Equal(false, (bool)folder.GetTask(name).Enabled); Equal(1, (int)folder.GetTask(name).State); Refused("MANAGED_LAUNCH_TASK_NOT_ORIGINAL_ENABLED", () => lease.RequireLaunchAllowed(@"\" + name)); lease.Restore(); Equal(xml, (string)folder.GetTask(name).Xml); Equal(security, (string)folder.GetTask(name).GetSecurityDescriptor(7)); lease.Suspend(); lease.Restore(); Equal(xml, (string)folder.GetTask(name).Xml); Equal(security, (string)folder.GetTask(name).GetSecurityDescriptor(7));
                            Test("prepared update resume cannot bypass actual managed bootstrap admission", () => {
                                var intent = new Intent { Operation = "resume", TransactionId = "resume-bootstrap", Sid = sid, ManifestHash = p.Manifest, AuthorizationRef = "staging/resume", FromRelease = "r1" };
                                var actions = new NativeWindowsActions(package, intent, "SITE.json", "windows.json", state); NativeWindowsActions.PrivateDirectory(actions.ProfileRoot, sid);
                                File.WriteAllBytes(Path.Combine(actions.ProfileRoot, "config.json"), Json.Bytes(new { runtime = new { mode = "qa" }, apiBase = "https://192.0.2.10:8443", wsUrl = "wss://192.0.2.10:8443" }));
                                File.WriteAllBytes(Path.Combine(actions.ProfileRoot, ".deployment-profile.json"), Json.Bytes(new { sid = sid, site = "fixture", environment = "qa", schema = "fixture-v1", release = "r1" }));
                                string journalPath = Path.Combine(state, "journal.jsonl"); using (var journal = new Journal(journalPath, intent.Binding())) { journal.Append("operation-selected", new { operation = "update" }); journal.Append("prepared", new { }); }
                                string before = Check.HashFile(journalPath); Refused("MANAGED_TASK_CANONICAL_LAUNCH_ARGUMENTS_REQUIRED", () => actions.Preflight()); Equal(before, Check.HashFile(journalPath)); Equal(false, File.Exists(Path.Combine(state, "install-process-start-intent.json"))); Equal(false, File.Exists(Path.Combine(state, "doctor-process-start-intent.json")));
                            }); }

                    } finally { folder.DeleteTask(name, 0); }
                }
            });
            Test("journal lock excludes concurrent writers", () => { string path = Path.Combine(Fresh("lock"), "journal.jsonl"); using (var first = new Journal(path, Binding())) { try { using (var second = new Journal(path, Binding())) { } throw new Exception("Concurrent writer admitted"); } catch (IOException) { } } });
            Test("journal rejects different transaction binding", () => { string path = Path.Combine(Fresh("binding"), "journal.jsonl"); using (var journal = new Journal(path, Binding())) { } Refused("TRANSACTION_BINDING_MISMATCH", () => { using (var journal = new Journal(path, Binding("r3"))) { } }); });
            Test("torn durable intent is blocked", () => { string path = Path.Combine(Fresh("torn"), "journal.jsonl"); using (var journal = new Journal(path, Binding())) journal.Append("install-intent", new { }); File.AppendAllText(path, "{"); Refused("TORN_JOURNAL_WRITE", () => { using (var journal = new Journal(path, Binding())) { } }); });
            Test("journal corruption is blocked", () => { string path = Path.Combine(Fresh("corrupt"), "journal.jsonl"); using (var journal = new Journal(path, Binding())) journal.Append("install-intent", new { }); string text = File.ReadAllText(path); File.WriteAllText(path, text.Replace("install-intent", "install-result"), new UTF8Encoding(false)); Refused("CORRUPT_JOURNAL_CHAIN", () => { using (var journal = new Journal(path, Binding())) { } }); });
            Test("other transaction admission is read-only and refuses before creating a new journal", () => {
                string sid = WindowsIdentity.GetCurrent().User.Value, inventory = Path.Combine(root, "transaction-inventory-" + Guid.NewGuid().ToString("N")); NativeWindowsActions.PrivateDirectory(inventory, sid); string old = Path.Combine(inventory, "old-tx"), current = Path.Combine(inventory, "new-tx"); NativeWindowsActions.PrivateDirectory(old, sid); var binding = new Intent { TransactionId = "old-tx", Site = "inventory-fixture", Environment = "qa", Release = "r1", ManifestHash = new string('a', 64), Sid = sid }.Binding(); string journalPath = Path.Combine(old, "journal.jsonl"); using (var journal = new Journal(journalPath, binding)) journal.Append("baseline-intent", new { }); string before = Check.HashFile(journalPath);
                Refused("OTHER_SITE_TRANSACTION_NOT_TERMINAL", () => { TransactionInventory.RequireOtherTerminal(inventory, current, sid, "inventory-fixture", "qa"); Directory.CreateDirectory(current); }); Equal(false, Directory.Exists(current)); Equal(before, Check.HashFile(journalPath));
                using (var journal = new Journal(journalPath, binding)) journal.Append("recovered", new { }); before = Check.HashFile(journalPath); TransactionInventory.RequireOtherTerminal(inventory, current, sid, "inventory-fixture", "qa"); Equal(before, Check.HashFile(journalPath)); using (var journal = new Journal(journalPath, binding, true)) Refused("READ_ONLY_JOURNAL_CANNOT_APPEND", () => journal.Append("forbidden", new { })); Equal(before, Check.HashFile(journalPath));
                TransactionInventory.RequireDeclared(inventory, sid, new[] { "old-tx", "absent-tx" }); string unknown = Path.Combine(inventory, "unknown-tx"); NativeWindowsActions.PrivateDirectory(unknown, sid); Refused("UNDECLARED_SITE_TRANSACTION_REQUIRES_RECONCILIATION", () => TransactionInventory.RequireDeclared(inventory, sid, new[] { "old-tx" })); Equal(false, Directory.Exists(current)); Directory.Delete(unknown);
                NativeWindowsActions.WriteNew(Path.Combine(old, "install-process-start-intent.json"), Json.Bytes(new { schema_version = 2 })); Refused("NSIS_START_RECEIPT_MISSING_RECONCILIATION_REQUIRED", () => TransactionInventory.RequireOtherTerminal(inventory, current, sid, "inventory-fixture", "qa")); Equal(false, Directory.Exists(current));
            });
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
            Test("known unsafe recovery refuses before direction intent and leaves candidate ready", () => { var actions = new Actions { Observation = RuntimeObservation.Candidate, UnsafeRecoveryState = true }; using (var journal = new Journal(Path.Combine(Fresh("recovery-admission"), "journal.jsonl"), Binding())) { journal.Append("install-intent", new { }); journal.Append("candidate-ready", new { }); string last = journal.LastKind; int events = journal.Events.Count; Refused("CANDIDATE_DURABLE_STATE_CHANGED_RECOVERY_REFUSED", () => new Lifecycle(journal, actions).Run("recover", true)); Equal(events, journal.Events.Count); Equal(last, journal.LastKind); Equal(0, actions.RecoveryCount); Equal(0, actions.DoctorCount); Equal(false, journal.Events.Any(x => Check.Text(x, "kind") == "recovery-intent")); } });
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
            Test("each terminal read-only Doctor attempt gets independent durable state", () => {
                string state = Fresh("doctor-attempts"), image = Assembly.GetExecutingAssembly().Location, closure = new string('a', 64); string first = DoctorAttempts.Reserve(state, closure);
                DurableNativeEffect.Capture(first, "doctor", new ProcessStartInfo(image, "--native-child 0") { UseShellExecute = false }, 10000, Check.HashFile(image)); DoctorAttempts.Accept(state, first, closure, "SYNTHETIC_CHILD_ONLY"); string old = Check.HashFile(Path.Combine(first, "doctor-process.json")); string second = DoctorAttempts.Reserve(state, closure); Equal(false, first == second); Equal(old, Check.HashFile(Path.Combine(first, "doctor-process.json"))); Equal(false, File.Exists(Path.Combine(state, "install-process-start-intent.json")));
                Refused("DOCTOR_SECURITY_INPUTS_CHANGED_NO_RETRY", () => DoctorAttempts.Reserve(state, new string('b', 64))); NativeWindowsActions.WriteNew(Path.Combine(second, "doctor-process-start-intent.json"), Json.Bytes(new { schema_version = 2 })); Refused("NSIS_START_RECEIPT_MISSING_RECONCILIATION_REQUIRED", () => DoctorAttempts.Reserve(state, closure));
            });
            Test("failed first Doctor seals security inputs before any successful proof", () => { string state = Fresh("doctor-failed-seal"), closure = new string('a', 64), attempt = DoctorAttempts.Reserve(state, closure), image = Assembly.GetExecutingAssembly().Location; DurableNativeEffect.Capture(attempt, "doctor", new ProcessStartInfo(image, "--native-child 0") { UseShellExecute = false }, 10000, Check.HashFile(image)); Refused("DOCTOR_SECURITY_INPUTS_CHANGED_NO_RETRY", () => DoctorAttempts.Reserve(state, new string('b', 64))); Equal(false, attempt == DoctorAttempts.Reserve(state, closure)); });
            Test("Doctor authenticated proof rejects stale challenge endpoint identity and late cached observation", () => {
                DateTimeOffset now = DateTimeOffset.UtcNow; string nonce = new string('a', 64); var expected = new DoctorTransportBinding { Challenge = nonce, DeviceIdSha256 = new string('b', 64), CertificateDerSha256 = new string('c', 64), Endpoint = "wss://127.0.0.1:15443/socket.io/?EIO=4&transport=websocket", CompatibilityGeneration = 1, MaximumAgeSeconds = 120, StartedUtc = now.AddSeconds(-3), CompletedUtc = now };
                var proof = new Dictionary<string, object> { { "schemaVersion", 1 }, { "status", "authenticated" }, { "challenge", nonce }, { "endpoint", expected.Endpoint }, { "namespace", "/device" }, { "deviceIdSha256", expected.DeviceIdSha256 }, { "certificateFingerprintSha256", expected.CertificateDerSha256 }, { "sessionId", "doctor-" + nonce }, { "connectionId", "21f6cd74-52b6-4aa9-89f7-8e489e0487da" }, { "authVersion", "v1" }, { "protocolVersion", "1.0" }, { "strictTls", true }, { "serverReleaseId", "independently-running-qa-server" }, { "compatibilityGeneration", 1 }, { "helloServerTime", now.AddSeconds(-2).ToString("o") }, { "pongServerTime", now.AddSeconds(-1).ToString("o") }, { "pongChallenge", nonce }, { "observedAt", now.AddSeconds(-1).ToString("o") }, { "connectedAtObservation", true }, { "closed", true } };
                NativeDoctorAcceptance.ValidateTransport(proof, expected); proof["challenge"] = new string('d', 64); Refused("DOCTOR_TRANSPORT_CHALLENGE_MISMATCH", () => NativeDoctorAcceptance.ValidateTransport(proof, expected)); proof["challenge"] = nonce; proof["endpoint"] = "wss://other.invalid/socket.io/?EIO=4&transport=websocket"; Refused("DOCTOR_TRANSPORT_ENDPOINT_MISMATCH", () => NativeDoctorAcceptance.ValidateTransport(proof, expected)); proof["endpoint"] = expected.Endpoint; proof["deviceIdSha256"] = new string('d', 64); Refused("DOCTOR_TRANSPORT_PAIRED_IDENTITY_MISMATCH", () => NativeDoctorAcceptance.ValidateTransport(proof, expected)); proof["deviceIdSha256"] = expected.DeviceIdSha256;
                expected.ServerReleaseId = "explicit-signed-site-release"; Refused("DOCTOR_TRANSPORT_SERVER_RELEASE_MISMATCH", () => NativeDoctorAcceptance.ValidateTransport(proof, expected)); expected.ServerReleaseId = null; proof["observedAt"] = now.AddSeconds(-121).ToString("o"); Refused("DOCTOR_TRANSPORT_FRESHNESS_UNPROVEN", () => NativeDoctorAcceptance.ValidateTransport(proof, expected));
            });
            Test("public result passes actual authenticated readiness without claiming playback", () => { Equal(0, DeployPlayer.ResultExitCode("CANDIDATE_READY_ACCEPTANCE_PENDING", "EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED")); Equal("PASS", DeployPlayer.ResultStatus("CANDIDATE_READY_ACCEPTANCE_PENDING", "EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED")); Equal(10, DeployPlayer.ResultExitCode("CANDIDATE_READY_ACCEPTANCE_PENDING", "INSTALLED_AWAITING_PAIRING")); Equal("AWAITING_PAIRING", DeployPlayer.ResultStatus("CANDIDATE_READY_ACCEPTANCE_PENDING", "INSTALLED_AWAITING_PAIRING")); Equal(20, DeployPlayer.ResultExitCode("CANDIDATE_READY_ACCEPTANCE_PENDING", null)); Equal(0, DeployPlayer.ResultExitCode("RECOVERED_VERIFIED", null)); });
            Test("doctor rejects missing ambiguous and duplicate reports", () => { Refused("EXACTLY_ONE_COMPLETE_DOCTOR_REPORT_REQUIRED", () => NativeDoctorAcceptance.Parse("no report")); Refused("DOCTOR_JSON_INVALID_OR_AMBIGUOUS", () => NativeDoctorAcceptance.Parse("{\"app\":{},\"app\":{}}")); });
            PreservationFixtures.Run(Test, Equal, Refused, root);
            Console.WriteLine("PASS " + count + " native fixture tests; disposable owned task suspension/restoration exercised; NSIS/Electron/Player/registry mutations NOT RUN"); return 0;
        } catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
