// Acceptance of actual doctor output. A zero process exit alone is insufficient.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Text;
using System.IO;
using System.Security.Principal;
namespace Darshan.Deployment {
    internal sealed class DoctorTransportBinding {
        internal string Challenge { get; set; } internal string DeviceIdSha256 { get; set; } internal string CertificateDerSha256 { get; set; } internal string Endpoint { get; set; } internal string ServerReleaseId { get; set; } internal int CompatibilityGeneration { get; set; } internal DateTimeOffset StartedUtc { get; set; } internal DateTimeOffset CompletedUtc { get; set; } internal int MaximumAgeSeconds { get; set; }
    }
    // Each read-only attempt has a new nonce and an independently declared child
    // directory. A process start gap or nonterminal child bars every later effect.
    internal static class DoctorAttempts {
        internal const int MaximumAttempts = 32;
        internal static string[] Declared(string state) {
            var children = new List<string>();
            foreach (string file in Directory.GetFiles(state, "doctor-attempt-*-reserved.json").OrderBy(x => x, StringComparer.Ordinal)) {
                string name = Path.GetFileName(file); var value = Json.Read(File.ReadAllBytes(file)); int number = 0;
                Check.That(name.Length == 33 && Int32.TryParse(name.Substring(15, 4), NumberStyles.None, CultureInfo.InvariantCulture, out number) && number >= 1 && number <= MaximumAttempts, "DOCTOR_ATTEMPT_RESERVATION_NAME_INVALID");
                string child = "doctor-attempt-" + number.ToString("D4", CultureInfo.InvariantCulture);
                Check.That(Check.Text(value, "state_root") == state && Check.Text(value, "sid") == WindowsIdentity.GetCurrent().User.Value && Check.Text(value, "directory") == child && Object.Equals(value["schema_version"], 1), "DOCTOR_ATTEMPT_RESERVATION_BINDING_CHANGED"); Check.Digest(Check.Text(value, "security_closure_sha256"));
                children.Add(Path.Combine(state, child));
            }
            foreach (string directory in Directory.GetDirectories(state, "doctor-attempt-*")) Check.That(children.Contains(directory, StringComparer.OrdinalIgnoreCase), "UNDECLARED_DOCTOR_ATTEMPT_DIRECTORY");
            return children.ToArray();
        }
        internal static string Reserve(string state, string securityClosure) {
            DurableNativeEffect.RequireAllTerminalOrUnstarted(state); Check.Digest(securityClosure); string seal = Path.Combine(state, "doctor-security-context.json");
            if (!File.Exists(seal)) NativeWindowsActions.WriteNew(seal, Json.Bytes(new { security_closure_sha256 = securityClosure }));
            Check.That(Check.Text(Json.Read(File.ReadAllBytes(seal)), "security_closure_sha256") == securityClosure, "DOCTOR_SECURITY_INPUTS_CHANGED_NO_RETRY");
            var children = Declared(state); int number = children.Length == 0 ? 1 : children.Max(x => Int32.Parse(Path.GetFileName(x).Substring(15), CultureInfo.InvariantCulture)) + 1; Check.That(number <= MaximumAttempts, "DOCTOR_ATTEMPT_LIMIT_REQUIRES_REVIEW");
            string child = "doctor-attempt-" + number.ToString("D4", CultureInfo.InvariantCulture), path = Path.Combine(state, child);
            NativeWindowsActions.WriteNew(path + "-reserved.json", Json.Bytes(new { schema_version = 1, state_root = state, sid = WindowsIdentity.GetCurrent().User.Value, directory = child, security_closure_sha256 = securityClosure })); NativeWindowsActions.PrivateDirectory(path, WindowsIdentity.GetCurrent().User.Value); return path;
        }
        internal static void Accept(string state, string attempt, string securityClosure, string readiness) {
            string terminal = Path.Combine(attempt, "doctor-process-result.json"); DurableNativeEffect.RequireAllTerminalOrUnstarted(state); Check.Digest(securityClosure);
            string seal = Path.Combine(state, "doctor-security-context.json"); if (!File.Exists(seal)) NativeWindowsActions.WriteNew(seal, Json.Bytes(new { security_closure_sha256 = securityClosure }));
            Check.That(Check.Text(Json.Read(File.ReadAllBytes(seal)), "security_closure_sha256") == securityClosure, "DOCTOR_SECURITY_INPUTS_CHANGED_DURING_PROBE");
            NativeWindowsActions.WriteNew(Path.Combine(attempt, "acceptance.json"), Json.Bytes(new { terminal_receipt_sha256 = Check.HashFile(terminal), security_closure_sha256 = securityClosure, readiness_scope = readiness, observation = "AUTHENTICATED_AT_RECORDED_TIME_THEN_CLOSED", playback = "NOT_RUN" }));
        }
    }
    internal static class NativeDoctorAcceptance {
        internal static Dictionary<string, object> Parse(string output) {
            Check.That(output != null && Encoding.UTF8.GetByteCount(output) <= 1024 * 1024, "DOCTOR_OUTPUT_TOO_LARGE");
            var reports = new List<Dictionary<string, object>>(); int start = -1, depth = 0; bool quoted = false, escaped = false;
            for (int i = 0; i < output.Length; i++) {
                char c = output[i]; if (quoted) { if (c == '"' && !escaped) quoted = false; if (c == '\\' && !escaped) escaped = true; else escaped = false; continue; }
                if (c == '"' && depth > 0) { quoted = true; continue; }
                if (c == '{') { if (depth++ == 0) start = i; }
                if (c == '}' && depth > 0 && --depth == 0) {
                    try { var value = Json.Read(Encoding.UTF8.GetBytes(output.Substring(start, i - start + 1))); if (new[] { "app", "paths", "config", "network" }.All(value.ContainsKey)) reports.Add(value); }
                    catch (Blocked) { throw new Blocked("DOCTOR_JSON_INVALID_OR_AMBIGUOUS"); }
                }
            }
            Check.That(depth == 0 && reports.Count == 1, "EXACTLY_ONE_COMPLETE_DOCTOR_REPORT_REQUIRED"); return reports[0];
        }
        private static void PathEquals(Dictionary<string, object> value, string key, string expected) { Check.That(String.Equals(SafePath.Full(Check.Text(value, key)), SafePath.Full(expected), StringComparison.OrdinalIgnoreCase), "DOCTOR_EFFECTIVE_PATH_MISMATCH_" + key); }
        internal static string Validate(string output, string program, string profile, string selectedConfig, IDictionary<string, string> environment, Dictionary<string, object> endpoints, string deploymentEnvironment, string signedWebSocket = null, bool allowFreshUnpaired = false, DoctorTransportBinding transport = null) {
            var report = Parse(output); var app = Check.Object(report, "app"); var paths = Check.Object(report, "paths"); var config = Check.Object(report, "config"); var network = Check.Object(report, "network");
            PathEquals(app, "execPath", System.IO.Path.Combine(program, "DARSHAN-Player.exe")); Check.That(Object.Equals(app["packaged"], true) && Check.Text(app, "runtimeMode") == (deploymentEnvironment == "qa" ? "qa" : "production"), "DOCTOR_PACKAGED_RUNTIME_MODE_MISMATCH");
            PathEquals(paths, "runtimeRoot", profile); PathEquals(paths, "configPath", environment["DARSHAN_CONFIG_PATH"]); PathEquals(paths, "cachePath", environment["DARSHAN_CACHE_PATH"]); PathEquals(paths, "certDir", environment["DARSHAN_MTLS_CERT_DIR"]);
            var certificates = Check.Object(paths, "certPaths"); PathEquals(certificates, "cert", environment["DARSHAN_MTLS_CERT_PATH"]); PathEquals(certificates, "key", environment["DARSHAN_MTLS_KEY_PATH"]); PathEquals(certificates, "ca", environment["DARSHAN_MTLS_CA_PATH"]);
            var file = Check.Object(config, "configFile"); Check.That(Object.Equals(file["configured"], true) && Object.Equals(file["loaded"], true), "DOCTOR_SELECTED_CONFIGURATION_NOT_LOADED"); PathEquals(file, "path", selectedConfig);
            var tls = Check.Object(config, "transportTls"); Check.That(Object.Equals(tls["enabled"], true) && Object.Equals(tls["strictCertificateValidation"], true), "DOCTOR_STRICT_TLS_REQUIRED");
            string expectedApi = Check.Text(endpoints, "api").TrimEnd('/'); var backend = Check.Object(config, "backend");
            Check.That(Check.Text(backend, "apiBase").TrimEnd('/') == expectedApi && Check.Text(network, "apiBase").TrimEnd('/') == expectedApi, "DOCTOR_EFFECTIVE_API_ENDPOINT_MISMATCH");
            string expectedWs = signedWebSocket ?? new UriBuilder(new Uri(expectedApi)) { Scheme = "wss" }.Uri.AbsoluteUri; Uri api = new Uri(expectedApi), websocket;
            Check.That(Uri.TryCreate(expectedWs, UriKind.Absolute, out websocket) && websocket.Scheme == "wss" && websocket.DnsSafeHost.Equals(api.DnsSafeHost, StringComparison.OrdinalIgnoreCase) && websocket.Port == api.Port && String.IsNullOrEmpty(websocket.UserInfo) && String.IsNullOrEmpty(websocket.Query) && String.IsNullOrEmpty(websocket.Fragment) && Check.Text(backend, "wsUrl").TrimEnd('/') == expectedWs.TrimEnd('/'), "DOCTOR_EFFECTIVE_WSS_ENDPOINT_MISMATCH");
            Check.That(Object.Equals(network["dnsResolution"], true) && Object.Equals(network["apiReachable"], true), "DOCTOR_STRICT_API_READINESS_UNPROVEN");
            var pairing = Check.Object(report, "pairing"); Check.That(pairing.ContainsKey("paired") && pairing["paired"] is bool, "DOCTOR_PAIRING_STATE_REQUIRED");
            if (allowFreshUnpaired && Object.Equals(pairing["paired"], false)) return "INSTALLED_AWAITING_PAIRING";
            Check.That(Object.Equals(pairing["paired"], true) && Object.Equals(pairing["deviceIdPresent"], true), "DOCTOR_EXISTING_PAIRED_IDENTITY_REQUIRED");
            // Bare Engine.IO reachability is diagnostic only; the actual signed
            // namespace challenge below is stronger and may succeed when it fails.
            Check.That(transport != null && Regex.IsMatch(transport.Challenge ?? "", "^[a-f0-9]{64}$"), "NATIVE_TRANSPORT_CHALLENGE_REQUIRED");
            Check.That(network.ContainsKey("authenticatedSocketIo") && Object.Equals(network["authenticatedSocketIo"], true), "AUTHENTICATED_SOCKET_IO_ACCEPTANCE_NOT_REPORTED");
            var realtime = Check.Object(config, "realtime"); Check.That(Object.Equals(realtime["enabled"], true) && Object.Equals(realtime["signedAuthEnabled"], true) && Check.Text(realtime, "deviceNamespace") == "/device", "DOCTOR_EFFECTIVE_SIGNED_REALTIME_REQUIRED");
            object overrideValue; if (backend.TryGetValue("realtimeWsUrl", out overrideValue) && overrideValue is string && ((string)overrideValue).Length > 0) Check.That(((string)overrideValue).TrimEnd('/') == expectedWs.TrimEnd('/'), "DOCTOR_REALTIME_OVERRIDE_ESCAPES_SIGNED_ENDPOINT");
            ValidateTransport(Check.Object(network, "socketIoAdmission"), transport);
            return "EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED";
            // Visible playback, Live, login and reboot remain separate acceptance.
        }
        private static DateTimeOffset Time(Dictionary<string, object> report, string key) { string value = Check.Text(report, key); DateTimeOffset time; Check.That(Regex.IsMatch(value, @"(Z|[+-][0-9]{2}:[0-9]{2})$") && DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.None, out time), "DOCTOR_TRANSPORT_TIMESTAMP_INVALID"); return DateTimeOffset.Parse(value, CultureInfo.InvariantCulture); }
        internal static void ValidateTransport(Dictionary<string, object> proof, DoctorTransportBinding expected) {
            Check.Fields(proof, "schemaVersion status challenge endpoint namespace deviceIdSha256 certificateFingerprintSha256 sessionId connectionId authVersion protocolVersion strictTls serverReleaseId compatibilityGeneration helloServerTime pongServerTime pongChallenge observedAt connectedAtObservation closed", "", "DOCTOR_TRANSPORT_PROOF_FIELDS_UNSUPPORTED");
            Check.That(Object.Equals(proof["schemaVersion"], 1) && Check.Text(proof, "status") == "authenticated", "DOCTOR_TRANSPORT_PROOF_NOT_AUTHENTICATED");
            Check.That(Check.Text(proof, "challenge") == expected.Challenge && Check.Text(proof, "pongChallenge") == expected.Challenge && Check.Text(proof, "sessionId") == "doctor-" + expected.Challenge, "DOCTOR_TRANSPORT_CHALLENGE_MISMATCH");
            Check.That(Check.Text(proof, "endpoint") == expected.Endpoint && Check.Text(proof, "namespace") == "/device", "DOCTOR_TRANSPORT_ENDPOINT_MISMATCH");
            Check.That(Check.Text(proof, "deviceIdSha256") == Check.Digest(expected.DeviceIdSha256) && Check.Text(proof, "certificateFingerprintSha256") == Check.Digest(expected.CertificateDerSha256), "DOCTOR_TRANSPORT_PAIRED_IDENTITY_MISMATCH");
            Check.That(Regex.IsMatch(Check.Text(proof, "connectionId"), "^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[1-5][a-fA-F0-9]{3}-[89aAbB][a-fA-F0-9]{3}-[a-fA-F0-9]{12}$") && Check.Text(proof, "authVersion") == "v1" && Check.Text(proof, "protocolVersion") == "1.0" && Object.Equals(proof["strictTls"], true) && Object.Equals(proof["connectedAtObservation"], true) && Object.Equals(proof["closed"], true), "DOCTOR_TRANSPORT_CONNECTION_OR_CLOSE_UNPROVEN");
            string release = Check.Text(proof, "serverReleaseId"); Check.That(!String.IsNullOrWhiteSpace(release) && release.Length <= 200 && (String.IsNullOrEmpty(expected.ServerReleaseId) || release == expected.ServerReleaseId) && Object.Equals(proof["compatibilityGeneration"], expected.CompatibilityGeneration), "DOCTOR_TRANSPORT_SERVER_RELEASE_MISMATCH");
            DateTimeOffset observed = Time(proof, "observedAt"), hello = Time(proof, "helloServerTime"), pong = Time(proof, "pongServerTime");
            Check.That(expected.MaximumAgeSeconds >= 1 && expected.MaximumAgeSeconds <= 120 && expected.StartedUtc <= expected.CompletedUtc && observed >= expected.StartedUtc.AddSeconds(-5) && observed <= expected.CompletedUtc.AddSeconds(5) && observed <= DateTimeOffset.UtcNow.AddSeconds(5) && observed >= DateTimeOffset.UtcNow.AddSeconds(-expected.MaximumAgeSeconds) && hello <= pong && hello >= observed.AddSeconds(-120) && pong <= observed.AddSeconds(120), "DOCTOR_TRANSPORT_FRESHNESS_UNPROVEN");
        }
    }
}
