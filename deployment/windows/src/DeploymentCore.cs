// .NET Framework 4.6.2 / C# 5. Shared by Deploy-Player.exe and the fixture harness.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace Darshan.Deployment {
    public sealed class Blocked : Exception {
        public Blocked(string reason) : base(reason) { }
    }
    public static class Check {
        public static void That(bool value, string reason) { if (!value) throw new Blocked(reason); }
        public static string Hash(byte[] bytes) {
            using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }
        public static string HashFile(string path) {
            using (var f = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(f)).Replace("-", "").ToLowerInvariant();
        }
        public static string Text(IDictionary<string, object> o, string key) {
            object value; That(o.TryGetValue(key, out value) && value is string, "MISSING_TEXT_" + key);
            return (string)value;
        }
        public static Dictionary<string, object> Object(IDictionary<string, object> o, string key) {
            object value; That(o.TryGetValue(key, out value) && value is Dictionary<string, object>, "MISSING_OBJECT_" + key);
            return (Dictionary<string, object>)value;
        }
        public static string Digest(string text) { That(Regex.IsMatch(text, "^[a-f0-9]{64}$"), "SHA256_REQUIRED"); return text; }
        public static void Fields(Dictionary<string, object> value, string required, string optional, string reason) {
            string[] fields = required.Split(' '), extra = optional.Split(' ');
            That(fields.All(value.ContainsKey) && value.Keys.All(x => fields.Contains(x) || extra.Contains(x)), reason);
        }
    }

    public static class Json {
        private static JavaScriptSerializer Serializer() { return new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024, RecursionLimit = 64 }; }
        public static Dictionary<string, object> Read(byte[] bytes) {
            Check.That(bytes.Length <= 4 * 1024 * 1024, "JSON_TOO_LARGE");
            string text = new UTF8Encoding(false, true).GetString(bytes);
            // JavaScriptSerializer otherwise silently keeps the last duplicate field.
            var parser = new UniqueJson(text); parser.Read();
            var value = Serializer().DeserializeObject(text) as Dictionary<string, object>;
            Check.That(value != null, "JSON_OBJECT_REQUIRED"); return value;
        }
        public static byte[] Bytes(object value) { return new UTF8Encoding(false).GetBytes(Serializer().Serialize(value)); }
        public static string String(object value) { return Serializer().Serialize(value); }

        private sealed class UniqueJson {
            private readonly string text; private int p;
            public UniqueJson(string text) { this.text = text; }
            private void White() { while (p < text.Length && " \t\r\n".IndexOf(text[p]) >= 0) p++; }
            private void Need(char c) { White(); Check.That(p < text.Length && text[p++] == c, "INVALID_JSON"); }
            private string Quoted() {
                White(); int start = p; Need('"'); bool escaped = false;
                while (p < text.Length) {
                    char c = text[p++];
                    if (c == '"' && !escaped) return Serializer().Deserialize<string>(text.Substring(start, p - start));
                    Check.That(c >= 32, "INVALID_JSON_STRING");
                    if (c == '\\' && !escaped) escaped = true; else escaped = false;
                }
                throw new Blocked("INVALID_JSON_STRING");
            }
            public void Read() { Value(0); White(); Check.That(p == text.Length, "TRAILING_JSON"); }
            private void Value(int depth) {
                Check.That(depth < 64, "JSON_DEPTH"); White(); Check.That(p < text.Length, "INVALID_JSON");
                if (text[p] == '{') {
                    p++; var names = new HashSet<string>(StringComparer.Ordinal); White();
                    if (p < text.Length && text[p] == '}') { p++; return; }
                    for (;;) {
                        string name = Quoted(); Check.That(names.Add(name), "DUPLICATE_JSON_FIELD"); Need(':'); Value(depth + 1); White();
                        Check.That(p < text.Length, "INVALID_JSON"); if (text[p++] == '}') return; Check.That(text[p - 1] == ',', "INVALID_JSON");
                    }
                }
                if (text[p] == '[') {
                    p++; White(); if (p < text.Length && text[p] == ']') { p++; return; }
                    for (;;) { Value(depth + 1); White(); Check.That(p < text.Length, "INVALID_JSON"); if (text[p++] == ']') return; Check.That(text[p - 1] == ',', "INVALID_JSON"); }
                }
                if (text[p] == '"') { Quoted(); return; }
                int start = p;
                while (p < text.Length && ",]} \r\n\t".IndexOf(text[p]) < 0) p++;
                string token = text.Substring(start, p - start);
                Check.That(token == "true" || token == "false" || token == "null" || Regex.IsMatch(token, @"^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$"), "INVALID_JSON_TOKEN");
            }
        }
    }

    public static class SafePath {
        public static string Full(string path) {
            Check.That(!String.IsNullOrEmpty(path) && path.Length < 240 && Path.IsPathRooted(path), "ABSOLUTE_LOCAL_PATH_REQUIRED");
            Check.That(!path.StartsWith(@"\\", StringComparison.Ordinal) && path.IndexOf('"') < 0 && path.IndexOf('\0') < 0, "DEVICE_OR_UNC_PATH_REFUSED");
            Check.That(path.Length > 3 && path[1] == ':' && Char.IsLetter(path[0]) && (path[2] == '\\' || path[2] == '/'), "LOCAL_DRIVE_REQUIRED");
            foreach (string part in path.Substring(3).Replace('/', '\\').Split('\\')) {
                Check.That(part.Length > 0 && part != "." && part != ".." && part.TrimEnd(' ', '.') == part && part.IndexOf(':') < 0 && !Regex.IsMatch(part, @"[<>|?*]"), "UNSAFE_PATH_COMPONENT");
                Check.That(!Regex.IsMatch(part, @"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$", RegexOptions.IgnoreCase), "RESERVED_PATH_COMPONENT");
            }
            string full = Path.GetFullPath(path).TrimEnd(Path.DirectorySeparatorChar);
            NoLinks(full); return full;
        }
        public static void NoLinks(string path) {
            for (string cursor = path; !String.IsNullOrEmpty(cursor); cursor = Path.GetDirectoryName(cursor)) {
                if (File.Exists(cursor) || Directory.Exists(cursor)) Check.That((File.GetAttributes(cursor) & FileAttributes.ReparsePoint) == 0, "REPARSE_PATH_REFUSED");
            }
        }
        public static string Relative(string root, string relative) {
            Check.That(!String.IsNullOrEmpty(relative) && !Path.IsPathRooted(relative) && relative.IndexOf('\\') < 0, "UNSAFE_RELATIVE_PATH");
            Check.That(!relative.Split('/').Any(x => x == "." || x == ".." || x.Length == 0), "UNSAFE_RELATIVE_PATH");
            string result = Full(Path.Combine(root, relative.Replace('/', Path.DirectorySeparatorChar)));
            Check.That(result.StartsWith(root.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase), "PATH_ESCAPES_ROOT"); return result;
        }
        public static void FileRequired(string path) { NoLinks(path); Check.That(File.Exists(path) && (File.GetAttributes(path) & FileAttributes.Directory) == 0, "REGULAR_FILE_REQUIRED"); }
        public static bool Disjoint(string first, string second) {
            first = first.TrimEnd('\\'); second = second.TrimEnd('\\');
            return !String.Equals(first, second, StringComparison.OrdinalIgnoreCase) && !first.StartsWith(second + "\\", StringComparison.OrdinalIgnoreCase) && !second.StartsWith(first + "\\", StringComparison.OrdinalIgnoreCase);
        }
    }

    // The DER fingerprint is compiled in. A package-provided key is never authority.
    public sealed class SignedPackage : IDisposable {
        public const string ReleaseDerSha256 = "7d3080707fe4e2fbcfa4875058b233f7c08d62c830efa07437d006a82e9edc9c";
        public readonly string Root, ManifestHash;
        public readonly Dictionary<string, string> Files = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        private readonly List<FileStream> locks = new List<FileStream>();
        public SignedPackage(string root, string independentManifestHash) : this(root, independentManifestHash, ReleaseDerSha256) { }
        internal SignedPackage(string root, string independentManifestHash, string trustedDerHash) {
            Root = SafePath.Full(root); ManifestHash = Check.Digest(independentManifestHash);
            try {
                byte[] manifest = Hold("checksums/PACKAGE_SHA256SUMS.txt");
                Check.That(Check.Hash(manifest) == ManifestHash, "INDEPENDENT_MANIFEST_PIN_MISMATCH");
                byte[] pem = Hold("trust/release-signing.pem"), signature = Hold("checksums/PACKAGE_SHA256SUMS.sig");
                string publicText = Encoding.ASCII.GetString(pem);
                const string begin = "-----BEGIN PUBLIC KEY-----", end = "-----END PUBLIC KEY-----";
                Check.That(publicText.Trim().StartsWith(begin, StringComparison.Ordinal) && publicText.Trim().EndsWith(end, StringComparison.Ordinal), "SPKI_PUBLIC_KEY_REQUIRED");
                byte[] der = Convert.FromBase64String(publicText.Trim().Substring(begin.Length, publicText.Trim().Length - begin.Length - end.Length));
                Check.That(Check.Hash(der) == Check.Digest(trustedDerHash), "EMBEDDED_RELEASE_KEY_PIN_MISMATCH");
                using (var rsa = new RSACryptoServiceProvider()) {
                    rsa.PersistKeyInCsp = false; rsa.ImportParameters(ReadRsa(der));
                    Check.That(rsa.VerifyData(manifest, CryptoConfig.MapNameToOID("SHA256"), signature), "PACKAGE_SIGNATURE_INVALID");
                }
                string text = new UTF8Encoding(false, true).GetString(manifest);
                Check.That(text.EndsWith("\n", StringComparison.Ordinal), "TORN_MANIFEST");
                foreach (string line in text.Split('\n')) {
                    if (line.Length == 0) continue;
                    Match m = Regex.Match(line.TrimEnd('\r'), "^([a-f0-9]{64})  (.+)$"); Check.That(m.Success, "MALFORMED_MANIFEST");
                    string relative = m.Groups[2].Value;
                    Check.That(!Files.ContainsKey(relative), "CASE_COLLIDING_MANIFEST_PATH");
                    SafePath.Relative(Root, relative); Files.Add(relative, m.Groups[1].Value);
                    Check.That(HoldHash(relative) == m.Groups[1].Value, "PACKAGE_FILE_HASH_MISMATCH");
                }
                Check.That(Files.Count > 0, "EMPTY_PACKAGE_MANIFEST");
            } catch { Dispose(); throw; }
        }
        private byte[] Hold(string relative) {
            string path = SafePath.Relative(Root, relative); SafePath.FileRequired(path);
            var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); locks.Add(stream);
            Check.That(stream.Length <= 4 * 1024 * 1024, "DESCRIPTOR_OR_MANIFEST_TOO_LARGE");
            using (var memory = new MemoryStream()) { stream.CopyTo(memory); return memory.ToArray(); }
        }
        private string HoldHash(string relative) {
            string path = SafePath.Relative(Root, relative); SafePath.FileRequired(path);
            var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); locks.Add(stream);
            using (var hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
        }
        public void VerifyAsset(string relative) {
            Check.That(Files.ContainsKey(relative), "UNSIGNED_DESCRIPTOR_OR_ASSET");
            string path = SafePath.Relative(Root, relative); SafePath.FileRequired(path);
            Check.That(Check.HashFile(path) == Files[relative], "PACKAGE_CHANGED_AFTER_ADMISSION");
        }
        public byte[] Read(string relative) {
            Check.That(Files.ContainsKey(relative), "UNSIGNED_DESCRIPTOR_OR_ASSET");
            string path = SafePath.Relative(Root, relative); Check.That(new FileInfo(path).Length <= 4 * 1024 * 1024, "DESCRIPTOR_OR_MANIFEST_TOO_LARGE");
            byte[] bytes = File.ReadAllBytes(path);
            Check.That(Check.Hash(bytes) == Files[relative], "PACKAGE_CHANGED_AFTER_ADMISSION"); return bytes;
        }
        public void Stage(string destination) {
            SafePath.Full(destination); Check.That(!Directory.Exists(destination) && !File.Exists(destination), "STAGE_ALREADY_EXISTS");
            Directory.CreateDirectory(destination);
            foreach (var item in Files) {
                string output = SafePath.Relative(destination, item.Key); Directory.CreateDirectory(Path.GetDirectoryName(output));
                // The source remains open without write/delete sharing until this copy is verified.
                using (var src = new FileStream(SafePath.Relative(Root, item.Key), FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var dst = new FileStream(output, FileMode.CreateNew, FileAccess.Write, FileShare.None)) { src.CopyTo(dst); dst.Flush(true); }
                Check.That(Check.HashFile(output) == item.Value, "STAGED_FILE_HASH_MISMATCH");
            }
            foreach (string name in new[] { "checksums/PACKAGE_SHA256SUMS.txt", "checksums/PACKAGE_SHA256SUMS.sig", "trust/release-signing.pem" }) {
                string output = SafePath.Relative(destination, name); Directory.CreateDirectory(Path.GetDirectoryName(output));
                if (!File.Exists(output)) File.Copy(SafePath.Relative(Root, name), output, false);
            }
        }
        public void Dispose() { foreach (var stream in locks) stream.Dispose(); locks.Clear(); }
        private sealed class Der {
            public readonly byte[] Data; public int Position;
            public Der(byte[] value) { Data = value; }
            public byte[] Read(byte tag) {
                Check.That(Position + 2 <= Data.Length && Data[Position++] == tag, "INVALID_RSA_DER"); int size = Data[Position++];
                if (size > 127) { int count = size & 127; Check.That(count > 0 && count <= 4 && Position + count <= Data.Length, "INVALID_RSA_DER"); size = 0; while (count-- > 0) size = checked(size * 256 + Data[Position++]); }
                Check.That(size >= 0 && Position + size <= Data.Length, "INVALID_RSA_DER"); byte[] result = new byte[size]; Buffer.BlockCopy(Data, Position, result, 0, size); Position += size; return result;
            }
        }
        private static RSAParameters ReadRsa(byte[] encoded) {
            var outer = new Der(encoded); var spki = new Der(outer.Read(0x30)); Check.That(outer.Position == encoded.Length, "INVALID_RSA_DER");
            byte[] algorithm = spki.Read(0x30); Check.That(Convert.ToBase64String(algorithm) == "BgkqhkiG9w0BAQEFAA==", "RSA_ALGORITHM_REQUIRED");
            byte[] bits = spki.Read(0x03); Check.That(bits.Length > 1 && bits[0] == 0 && spki.Position == spki.Data.Length, "INVALID_RSA_DER");
            var key = new Der(bits.Skip(1).ToArray()); byte[] sequence = key.Read(0x30); Check.That(key.Position == key.Data.Length, "INVALID_RSA_DER");
            var values = new Der(sequence); byte[] modulus = values.Read(0x02), exponent = values.Read(0x02); Check.That(values.Position == sequence.Length, "INVALID_RSA_DER");
            if (modulus.Length > 0 && modulus[0] == 0) modulus = modulus.Skip(1).ToArray();
            Check.That(modulus.Length >= 256 && exponent.Length > 0 && exponent.Length <= 4, "RSA_KEY_TOO_SMALL");
            return new RSAParameters { Modulus = modulus, Exponent = exponent };
        }
    }

    public sealed class Intent {
        public string Operation, TransactionId, Site, Environment, Release, ManifestHash, Sid, AuthorizationRef, FromRelease;
        public bool AdoptProfile;
        public static string OperationRequired(string operation) {
            Check.That(new[] { "fresh", "update", "reset", "resume", "verify", "recover" }.Contains(operation), "EXPLICIT_OPERATION_REQUIRED"); return operation;
        }
        public void Validate() {
            OperationRequired(Operation);
            Check.That(Regex.IsMatch(TransactionId ?? "", "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$"), "TRANSACTION_ID_REQUIRED");
            Check.That(Regex.IsMatch(Site ?? "", "^[a-z0-9][a-z0-9-]{0,62}$"), "INVALID_SITE");
            Check.That(new[] { "qa", "staging", "production" }.Contains(Environment), "INVALID_ENVIRONMENT");
            Check.That(Regex.IsMatch(Release ?? "", "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "INVALID_RELEASE");
            Check.Digest(ManifestHash); Check.That(!String.IsNullOrEmpty(Sid), "SID_REQUIRED");
        }
        public Dictionary<string, object> Binding() {
            var binding = new Dictionary<string, object> { { "schema_version", 1 }, { "transaction_id", TransactionId }, { "site", Site }, { "environment", Environment }, { "release", Release }, { "manifest_sha256", ManifestHash }, { "sid", Sid } }; if (AdoptProfile) binding.Add("adopt_profile", true); return binding;
        }
    }

    // Deliberately rejects schema extensions instead of discarding an unrecognized gate.
    // Mirrors the signed site v1 envelope used by deployment/contract/site.py.
    public static class SitePolicy {
        private static object[] Array(Dictionary<string, object> value, string key) { object item; Check.That(value.TryGetValue(key, out item) && item is object[], "ARRAY_REQUIRED_" + key); return (object[])item; }
        private static void Shape(Dictionary<string, object> value, string required, string optional = "") {
            Check.Fields(value, required, optional, "SITE_SCHEMA_FIELDS_UNSUPPORTED");
        }
        private static int Integer(object value, int minimum, int maximum) { Check.That(value is int && (int)value >= minimum && (int)value <= maximum, "SITE_INTEGER_OUT_OF_RANGE"); return (int)value; }
        private static bool Name(string value) {
            if (String.IsNullOrEmpty(value) || value.Length > 253 || value != value.ToLowerInvariant()) return false;
            System.Net.IPAddress address; if (System.Net.IPAddress.TryParse(value, out address)) return true;
            return value.Split('.').All(x => Regex.IsMatch(x, @"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$"));
        }
        private static string[] Names(object[] values) {
            Check.That(values.Length > 0 && values.All(x => x is string && Name((string)x)), "INVALID_SITE_NAMES");
            string[] result = values.Cast<string>().ToArray(); Check.That(result.Distinct(StringComparer.Ordinal).Count() == result.Length, "DUPLICATE_SITE_NAMES"); return result;
        }
        private static DateTimeOffset Time(string value) {
            DateTimeOffset instant;
            Check.That(Regex.IsMatch(value, @"(Z|[+-][0-9]{2}:[0-9]{2})$") && DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.None, out instant), "TIMEZONE_AWARE_POLICY_VALIDITY_REQUIRED");
            return DateTimeOffset.Parse(value, CultureInfo.InvariantCulture);
        }
        public static void Validate(Dictionary<string, object> model, Intent intent) {
            Shape(model, "schema_version site environment release hosts endpoints tls ports compatibility volumes policy");
            Check.That(Integer(model["schema_version"], 1, 1) == 1, "UNKNOWN_SITE_SCHEMA");
            Check.That(Check.Text(model, "site") == intent.Site && Check.Text(model, "environment") == intent.Environment && Check.Text(model, "release") == intent.Release, "INTENT_SITE_ENVIRONMENT_RELEASE_MISMATCH");
            intent.Validate();
            var ids = new HashSet<string>(StringComparer.Ordinal); var addresses = new HashSet<string>(StringComparer.Ordinal);
            object[] hosts = Array(model, "hosts"); Check.That(hosts.Length > 0, "HOSTS_REQUIRED");
            foreach (object raw in hosts) {
                var host = raw as Dictionary<string, object>; Check.That(host != null, "INVALID_HOST"); Shape(host, "id platform addresses");
                string id = Check.Text(host, "id"); Check.That(Regex.IsMatch(id, "^[a-z0-9][a-z0-9-]{0,62}$") && ids.Add(id), "INVALID_OR_DUPLICATE_HOST");
                Check.That(new[] { "linux", "windows" }.Contains(Check.Text(host, "platform")), "UNKNOWN_HOST_PLATFORM");
                foreach (string address in Names(Array(host, "addresses"))) Check.That(addresses.Add(address), "AMBIGUOUS_HOST_ADDRESS");
            }
            var tls = Check.Object(model, "tls"); Shape(tls, "mode ca_sha256 minimum_version server_names");
            Check.That(Check.Text(tls, "mode") == "verify-full" && new[] { "TLSv1.2", "TLSv1.3" }.Contains(Check.Text(tls, "minimum_version")), "STRICT_TLS_REQUIRED"); Check.Digest(Check.Text(tls, "ca_sha256"));
            string[] servers = Names(Array(tls, "server_names"));
            var endpoints = Check.Object(model, "endpoints"); var ports = Check.Object(model, "ports");
            Shape(endpoints, "cms api media object_store", "live"); Shape(ports, "cms api media object_store", "live");
            Check.That(new HashSet<string>(endpoints.Keys).SetEquals(ports.Keys), "ENDPOINT_PORT_SET_MISMATCH");
            foreach (string key in endpoints.Keys) {
                string value = Check.Text(endpoints, key); Uri uri;
                Check.That(value.Length <= 2048 && !value.Any(Char.IsWhiteSpace) && Uri.TryCreate(value, UriKind.Absolute, out uri), "INVALID_ENDPOINT"); uri = new Uri(value);
                string hostname = uri.DnsSafeHost.Trim('[', ']');
                Check.That(uri.Scheme == (key == "live" ? "wss" : "https") && String.IsNullOrEmpty(uri.UserInfo) && String.IsNullOrEmpty(uri.Query) && String.IsNullOrEmpty(uri.Fragment) && addresses.Contains(hostname) && servers.Contains(hostname) && uri.Port == Integer(ports[key], 1, 65535), "ENDPOINT_TLS_HOST_OR_PORT_MISMATCH");
            }
            var compatibility = Check.Object(model, "compatibility"); Shape(compatibility, "family api_contract database_schema");
            foreach (string key in new[] { "family", "api_contract" }) Check.That(Regex.IsMatch(Check.Text(compatibility, key), "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "INVALID_COMPATIBILITY");
            var schema = Check.Object(compatibility, "database_schema"); Shape(schema, "minimum maximum"); int minimum = Integer(schema["minimum"], 0, Int32.MaxValue); Integer(schema["maximum"], minimum, Int32.MaxValue);
            object[] volumes = Array(model, "volumes"); Check.That(volumes.Length == 6 && volumes.All(x => x is string && Regex.IsMatch((string)x, "^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")) && volumes.Cast<string>().Distinct().Count() == 6, "SIX_EXACT_DISTINCT_VOLUMES_REQUIRED");
            var policy = Check.Object(model, "policy"); Shape(policy, "allowed_actions valid_from valid_until authorization_refs", "reset_scope");
            object[] allowed = Array(policy, "allowed_actions");
            Check.That(allowed.Length > 0 && allowed.All(x => x is string && new[] { "fresh", "update", "reset", "legacy-cms", "resume", "recover", "verify", "status" }.Contains((string)x)) && allowed.Cast<string>().Distinct().Count() == allowed.Length, "INVALID_ALLOWED_ACTIONS");
            DateTimeOffset from = Time(Check.Text(policy, "valid_from")), until = Time(Check.Text(policy, "valid_until"));
            Check.That(from < until && DateTimeOffset.UtcNow >= from && DateTimeOffset.UtcNow < until, "SITE_POLICY_NOT_CURRENT");
            var refs = Check.Object(policy, "authorization_refs");
            Check.That(refs.Keys.All(x => allowed.Contains(x)) && refs.Values.All(x => x is string && Regex.IsMatch((string)x, "^[A-Za-z0-9][A-Za-z0-9:._/-]{0,255}$")), "INVALID_AUTHORIZATION_REFERENCES");
            Check.That(allowed.Cast<string>().Where(x => x != "verify" && x != "status").All(refs.ContainsKey), "ACTION_AUTHORIZATION_REFERENCE_REQUIRED");
            if (allowed.Contains("reset")) {
                var reset = Check.Object(policy, "reset_scope"); Shape(reset, "database cache preserve_volumes preserve_authority");
                Check.That(Regex.IsMatch(Check.Text(reset, "database"), "^[a-zA-Z_][a-zA-Z0-9_]{0,62}$") && Object.Equals(reset["preserve_volumes"], true) && Object.Equals(reset["preserve_authority"], true), "INVALID_RESET_SCOPE");
                var cache = Check.Object(reset, "cache"); Shape(cache, "kind index"); Check.That(Check.Text(cache, "kind") == "database", "INVALID_RESET_CACHE_SCOPE"); Integer(cache["index"], 0, 255);
            } else Check.That(!policy.ContainsKey("reset_scope"), "RESET_SCOPE_WITHOUT_ALLOWED_RESET");
            Check.That(allowed.Contains(intent.Operation), "ACTION_NOT_ALLOWED_BY_SITE_POLICY");
            if (intent.Operation != "verify") Check.That(refs.ContainsKey(intent.Operation) && refs[intent.Operation] is string && (string)refs[intent.Operation] == intent.AuthorizationRef, "SITE_ENVIRONMENT_ACTION_AUTHORIZATION_REQUIRED");
            if (intent.Operation == "update" || intent.Operation == "reset") Check.That(!String.IsNullOrEmpty(intent.FromRelease) && intent.FromRelease != intent.Release && Regex.IsMatch(intent.FromRelease, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "DISTINCT_FROM_RELEASE_REQUIRED");
            // Windows profile reset is deliberately not admitted by the DB/cache reset scope.
            if (intent.Operation == "reset") throw new Blocked("EXPLICIT_RESET_PROFILE_RECOVERY_NOT_QUALIFIED");
        }
    }

    // A per-user coordinator outlives no detached child. Before a new effect,
    // independently reconcile the complete actual same-site/environment inventory.
    internal static class TransactionInventory {
        internal static string Root(string site, string environment) { return SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\Deployment", site, environment)); }
        internal static string[] Discover(string root, string sid) {
            root = SafePath.Full(root); if (!Directory.Exists(root)) { Check.That(!File.Exists(root), "TRANSACTION_INVENTORY_NOT_DIRECTORY"); return new string[0]; }
            Check.That(Directory.GetFiles(root).Length == 0, "UNKNOWN_TRANSACTION_INVENTORY_FILE"); var directories = Directory.GetDirectories(root);
            Check.That(directories.Length <= 256, "TRANSACTION_INVENTORY_TOO_LARGE"); foreach (string directory in directories) { SafePath.Full(directory); NativeWindowsActions.RequirePrivateOwner(directory, sid); Check.That(Regex.IsMatch(Path.GetFileName(directory), "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "TRANSACTION_DIRECTORY_ID_INVALID"); } return directories;
        }
        internal static void RequireDeclared(string root, string sid, IEnumerable<string> declared) {
            var names = declared.ToArray(); Check.That(names.Distinct(StringComparer.OrdinalIgnoreCase).Count() == names.Length, "DUPLICATE_DECLARED_TRANSACTION"); var allowed = new HashSet<string>(names, StringComparer.OrdinalIgnoreCase);
            foreach (string directory in Discover(root, sid)) Check.That(allowed.Contains(Path.GetFileName(directory)), "UNDECLARED_SITE_TRANSACTION_REQUIRES_RECONCILIATION");
        }
        internal static void RequireOtherTerminal(string root, string current, string sid, string site, string environment) {
            foreach (string directory in Discover(root, sid)) { if (directory.Equals(current, StringComparison.OrdinalIgnoreCase)) continue; string path = Path.Combine(directory, "journal.jsonl"); SafePath.FileRequired(path); byte[] bytes = File.ReadAllBytes(path); Check.That(bytes.Length > 0 && bytes.Length <= 4 * 1024 * 1024 && bytes[bytes.Length - 1] == 10, "OTHER_TRANSACTION_JOURNAL_EMPTY_OR_TORN"); string first = new UTF8Encoding(false, true).GetString(bytes).Split('\n')[0]; var entry = Json.Read(Encoding.UTF8.GetBytes(Check.Text(Json.Read(Encoding.UTF8.GetBytes(first)), "payload"))); Check.That(Check.Text(entry, "kind") == "binding", "OTHER_TRANSACTION_FIRST_BINDING_REQUIRED"); var binding = Check.Object(entry, "data");
                Check.Fields(binding, "schema_version transaction_id site environment release manifest_sha256 sid", "adopt_profile", "OTHER_TRANSACTION_CONTEXT_FIELDS_UNSUPPORTED"); Check.That(Object.Equals(binding["schema_version"], 1) && Check.Text(binding, "transaction_id") == Path.GetFileName(directory) && Check.Text(binding, "sid") == sid && Check.Text(binding, "site") == site && Check.Text(binding, "environment") == environment && Regex.IsMatch(Check.Text(binding, "release"), "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"), "OTHER_TRANSACTION_CONTEXT_MISMATCH"); Check.Digest(Check.Text(binding, "manifest_sha256")); if (binding.ContainsKey("adopt_profile")) Check.That(Object.Equals(binding["adopt_profile"], true), "OTHER_TRANSACTION_ADOPTION_CONTEXT_INVALID");
                using (var journal = new Journal(path, binding, true)) { Check.That(journal.LastKind == "candidate-ready" || journal.LastKind == "recovered", "OTHER_SITE_TRANSACTION_NOT_TERMINAL"); int recovery = journal.Events.FindLastIndex(e => Check.Text(e, "kind") == "recovery-intent"); Check.That(recovery < 0 || journal.Events.FindLastIndex(e => Check.Text(e, "kind") == "recovered") > recovery, "OTHER_SITE_TRANSACTION_RECOVERY_INCOMPLETE"); DurableNativeEffect.RequireAllTerminalOrUnstarted(directory); }
            }
        }
    }
    // Single writer, write-through append journal; the last durable intent is never a result.
    public sealed class Journal : IDisposable {
        private FileStream stream; private readonly bool readOnly; private string previous = new string('0', 64); private int sequence;
        public readonly List<Dictionary<string, object>> Events = new List<Dictionary<string, object>>();
        public Journal(string path, Dictionary<string, object> binding, bool readOnly = false) {
            this.readOnly = readOnly; SafePath.Full(path); if (readOnly) SafePath.FileRequired(path); else Directory.CreateDirectory(Path.GetDirectoryName(path));
            stream = new FileStream(path, readOnly ? FileMode.Open : FileMode.OpenOrCreate, readOnly ? FileAccess.Read : FileAccess.ReadWrite, readOnly ? FileShare.Read : FileShare.None, 4096, FileOptions.WriteThrough);
            try {
                Check.That(stream.Length <= 4 * 1024 * 1024, "JOURNAL_TOO_LARGE");
                using (var memory = new MemoryStream()) { stream.CopyTo(memory); byte[] raw = memory.ToArray();
                    Check.That(raw.Length == 0 || raw[raw.Length - 1] == 10, "TORN_JOURNAL_WRITE");
                    foreach (string line in new UTF8Encoding(false, true).GetString(raw).Split('\n')) {
                        if (line.Length == 0) continue; var e = Json.Read(Encoding.UTF8.GetBytes(line));
                        string payload = Check.Text(e, "payload"), digest = Check.Text(e, "sha256");
                        Check.That(Check.Text(e, "previous") == previous && Convert.ToInt32(e["sequence"], CultureInfo.InvariantCulture) == sequence && Check.Hash(Encoding.UTF8.GetBytes(previous + "\n" + sequence.ToString(CultureInfo.InvariantCulture) + "\n" + payload)) == digest, "CORRUPT_JOURNAL_CHAIN");
                        Events.Add(Json.Read(Encoding.UTF8.GetBytes(payload))); previous = digest; sequence++;
                    }
                }
                if (Events.Count == 0) { Check.That(!readOnly, "READ_ONLY_JOURNAL_EMPTY"); Append("binding", binding); }
                else Check.That(Json.String(Check.Object(Events[0], "data")) == Json.String(binding), "TRANSACTION_BINDING_MISMATCH");
            } catch { Dispose(); throw; }
        }
        public void Append(string kind, object data) {
            Check.That(!readOnly, "READ_ONLY_JOURNAL_CANNOT_APPEND"); string payload = Json.String(new { kind = kind, utc = DateTime.UtcNow.ToString("o"), data = data });
            string digest = Check.Hash(Encoding.UTF8.GetBytes(previous + "\n" + sequence.ToString(CultureInfo.InvariantCulture) + "\n" + payload));
            byte[] line = Encoding.UTF8.GetBytes(Json.String(new { sequence = sequence, previous = previous, payload = payload, sha256 = digest }) + "\n");
            stream.Position = stream.Length; stream.Write(line, 0, line.Length); stream.Flush(true);
            Events.Add(Json.Read(Encoding.UTF8.GetBytes(payload))); previous = digest; sequence++;
        }
        public string LastKind { get { return Check.Text(Events[Events.Count - 1], "kind"); } }
        public void Dispose() { if (stream != null) { stream.Dispose(); stream = null; } }
    }

    public enum RuntimeObservation { Original, Candidate, PartialOrUnknown }
    public interface IWindowsActions {
        void Preflight();
        void RequireQualifiedRecovery();
        void PreserveBaseline();
        void InstallCandidate();
        RuntimeObservation Observe();
        void VerifyCandidateWithoutElectron();
        void Doctor();
        void RecoverOriginal();
        void VerifyOriginalAndRegistration();
    }
    public sealed class Lifecycle {
        private readonly Journal journal; private readonly IWindowsActions actions;
        public Lifecycle(Journal journal, IWindowsActions actions) { this.journal = journal; this.actions = actions; }
        public string Run(string operation, bool execute) {
            Intent.OperationRequired(operation); actions.Preflight();
            if (operation == "fresh" || operation == "update" || operation == "reset") {
                var selected = journal.Events.FirstOrDefault(e => Check.Text(e, "kind") == "operation-selected");
                if (selected == null) journal.Append("operation-selected", new { operation = operation });
                else Check.That(Check.Text(Check.Object(selected, "data"), "operation") == operation, "TRANSACTION_OPERATION_MISMATCH");
            }
            if (operation == "reset") throw new Blocked("EXPLICIT_RESET_PROFILE_RECOVERY_NOT_QUALIFIED");
            if (operation == "verify") { actions.VerifyCandidateWithoutElectron(); return "VERIFIED_BYTES_ONLY"; }
            if (!execute) return "PREPARED_EXECUTION_NOT_REQUESTED";
            actions.RequireQualifiedRecovery();
            if (operation == "recover") return Recover();
            if (operation == "resume") return Reconcile();
            Check.That(journal.LastKind == "binding" || journal.LastKind == "staged" || journal.LastKind == "operation-selected", "EXISTING_TRANSACTION_REQUIRES_RESUME_OR_RECOVER");
            journal.Append("baseline-intent", new { }); actions.PreserveBaseline(); journal.Append("baseline-preserved", new { });
            journal.Append("install-intent", new { }); // Flush before the NSIS process can start.
            try { actions.InstallCandidate(); journal.Append("install-result", new { completed = true }); return FinishCandidate(); }
            catch (Exception e) { journal.Append("reconciliation-required", new { reason = e is Blocked ? e.Message : "NATIVE_ACTION_FAILED" }); throw new Blocked("RECONCILIATION_REQUIRED"); }
        }
        private string FinishCandidate() {
            actions.VerifyCandidateWithoutElectron(); journal.Append("candidate-bytes-verified", new { });
            journal.Append("doctor-intent", new { }); actions.Doctor(); journal.Append("doctor-result", new { completed = true });
            // Doctor is config/readiness, not visible playback, LIVE or login acceptance.
            journal.Append("candidate-ready", new { playback = "NOT_RUN", login = "NOT_RUN", live = "NOT_RUN" }); return "CANDIDATE_READY_ACCEPTANCE_PENDING";
        }
        private string Reconcile() {
            int recovery = journal.Events.FindLastIndex(e => Check.Text(e, "kind") == "recovery-intent");
            if (recovery >= 0) {
                Check.That(journal.Events.FindLastIndex(e => Check.Text(e, "kind") == "recovered") > recovery, "RECOVERY_IN_PROGRESS_REQUIRES_EXPLICIT_RECOVER");
                actions.VerifyOriginalAndRegistration(); return "RECOVERED_VERIFIED";
            }
            Check.That(journal.Events.Any(e => Check.Text(e, "kind") == "install-intent"), "NO_INTERRUPTED_INSTALL_INTENT");
            if (journal.LastKind == "recovered") { actions.VerifyOriginalAndRegistration(); return "RECOVERED_VERIFIED"; }
            RuntimeObservation observed = actions.Observe(); journal.Append("reconciliation-result", new { runtime = observed.ToString() });
            if (observed == RuntimeObservation.Candidate) return FinishCandidate();
            if (observed == RuntimeObservation.Original) { actions.VerifyOriginalAndRegistration(); throw new Blocked("ORIGINAL_PRESENT_CANDIDATE_NOT_APPLIED"); }
            throw new Blocked("PARTIAL_INSTALL_REQUIRES_EXPLICIT_RECOVER");
        }
        private string Recover() {
            Check.That(journal.Events.Any(e => Check.Text(e, "kind") == "baseline-preserved" || Check.Text(e, "kind") == "baseline-intent"), "NO_OWNED_BASELINE_TO_RECOVER");
            journal.Append("recovery-intent", new { });
            actions.RecoverOriginal(); actions.VerifyOriginalAndRegistration(); journal.Append("recovered", new { }); return "RECOVERED_VERIFIED";
        }
    }
}
