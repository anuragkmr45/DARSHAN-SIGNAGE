// Acceptance of actual doctor output. A zero process exit alone is insufficient.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
namespace Darshan.Deployment {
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
        internal static string Validate(string output, string program, string profile, string selectedConfig, IDictionary<string, string> environment, Dictionary<string, object> endpoints, string deploymentEnvironment, string signedWebSocket = null, bool allowFreshUnpaired = false) {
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
            Check.That(Object.Equals(network["wsReachable"], true), "DOCTOR_WSS_REACHABILITY_UNPROVEN");
            // The current Doctor's bare Engine.IO open is not device admission.
            Check.That(network.ContainsKey("authenticatedSocketIo") && Object.Equals(network["authenticatedSocketIo"], true), "AUTHENTICATED_SOCKET_IO_ACCEPTANCE_NOT_REPORTED");
            return "EFFECTIVE_CONFIG_AND_AUTHENTICATED_TRANSPORT_VERIFIED";
            // Visible playback, Live, login and reboot remain separate acceptance.
        }
    }
}
