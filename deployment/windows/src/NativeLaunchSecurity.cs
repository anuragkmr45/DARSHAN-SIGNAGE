// Stable security/authentication projection for signed original-profile launch.
// It is read-only and never substitutes for paired identity or private ownership
// admission. Physical IDs/timestamps and mutable application work are excluded.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Darshan.Deployment {
    internal static class NativeLaunchSecurity {
        private static readonly string[] RuntimeKeys = { "runtime", "runtimeMode", "environment", "apiBase", "wsUrl", "deviceId", "realtime", "mtls", "transportTls", "security", "observability" };
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct StreamInfo { internal long Size; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 296)] internal string Name; }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr FindFirstStreamW(string path, int level, out StreamInfo value, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool FindNextStreamW(IntPtr handle, out StreamInfo value);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool FindClose(IntPtr handle);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        private static Dictionary<string, object> Map(params object[] pairs) { var value = new Dictionary<string, object>(); for (int i = 0; i < pairs.Length; i += 2) value.Add((string)pairs[i], pairs[i + 1]); return value; }
        private static string Relative(string root, string path) { path = SafePath.Full(path); Check.That(path == root || path.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase), "LAUNCH_SECURITY_PATH_OUTSIDE_PROFILE"); return path == root ? "." : path.Substring(root.Length + 1).Replace('\\', '/'); }
        private static object Normalize(object value, string root) {
            var map = value as Dictionary<string, object>; if (map != null) return map.ToDictionary(x => x.Key, x => Normalize(x.Value, root));
            var array = value as object[]; if (array != null) return array.Select(x => Normalize(x, root)).ToArray();
            string text = value as string; if (text != null) { string path = text.Replace('/', '\\'); if (path.Equals(root, StringComparison.OrdinalIgnoreCase) || path.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase)) return "@PROFILE@" + path.Substring(root.Length).Replace('\\', '/'); }
            return value;
        }
        private static void Paths(Dictionary<string, object> value, string root, HashSet<string> paths) {
            foreach (var pair in value) {
                var map = pair.Value as Dictionary<string, object>; if (map != null) Paths(map, root, paths);
                var array = pair.Value as object[]; if (array != null) foreach (var item in array.OfType<Dictionary<string, object>>()) Paths(item, root, paths);
                string name = pair.Key.ToLowerInvariant(), path = pair.Value as string;
                if (!String.IsNullOrEmpty(path) && (name == "path" || name.EndsWith("path", StringComparison.Ordinal) || name.EndsWith("dir", StringComparison.Ordinal) || name.EndsWith("file", StringComparison.Ordinal) || name.EndsWith("root", StringComparison.Ordinal))) { Relative(root, path); paths.Add(SafePath.Full(path)); }
            }
        }
        private static Dictionary<string, object> ReadJson(string path, List<FileStream> holds) {
            SafePath.FileRequired(path); NativePreservation.RequireNoHardLinks(new[] { path }); var held = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); holds.Add(held); Check.That(held.Length <= 4 * 1024 * 1024, "LAUNCH_SECURITY_JSON_TOO_LARGE");
            using (var memory = new MemoryStream()) { held.CopyTo(memory); return Json.Read(memory.ToArray()); }
        }
        private static Dictionary<string, object> DirectoryStreams(string path) {
            var streams = new Dictionary<string, object>(); StreamInfo value; IntPtr handle = FindFirstStreamW(path, 0, out value, 0);
            if (handle == new IntPtr(-1)) { Check.That(Marshal.GetLastWin32Error() == 38, "LAUNCH_SECURITY_DIRECTORY_STREAMS_UNAVAILABLE"); return streams; }
            try { do {
                Check.That(value.Name.StartsWith(":", StringComparison.Ordinal) && value.Name.EndsWith(":$DATA", StringComparison.Ordinal) && !value.Name.Contains("\\") && !value.Name.Contains("/"), "LAUNCH_SECURITY_STREAM_NAME_INVALID");
                using (var native = CreateFile(path + value.Name, 0x80000000, 1, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) { Check.That(!native.IsInvalid, "LAUNCH_SECURITY_DIRECTORY_STREAM_UNREADABLE"); using (var input = new FileStream(native, FileAccess.Read)) using (var digest = SHA256.Create()) { Check.That(input.Length == value.Size, "LAUNCH_SECURITY_STREAM_CHANGED"); streams.Add(value.Name, Map("bytes", input.Length, "sha256", BitConverter.ToString(digest.ComputeHash(input)).Replace("-", "").ToLowerInvariant())); } }
            } while (FindNextStreamW(handle, out value)); Check.That(Marshal.GetLastWin32Error() == 38, "LAUNCH_SECURITY_STREAM_ENUMERATION_INCOMPLETE"); }
            finally { FindClose(handle); } return streams;
        }
        private static object DirectoryProjection(string path) {
            SafePath.Full(path); var before = Directory.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group); byte[] security = before.GetSecurityDescriptorBinaryForm(); FileAttributes attributes = File.GetAttributes(path);
            var streams = DirectoryStreams(path); var after = Directory.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group);
            Check.That(security.SequenceEqual(after.GetSecurityDescriptorBinaryForm()) && File.GetAttributes(path) == attributes && CanonicalValue.Text(streams) == CanonicalValue.Text(DirectoryStreams(path)), "LAUNCH_SECURITY_DIRECTORY_CHANGED");
            return Map("exists", true, "directory", true, "attributes", (uint)attributes, "owner_sid", before.GetOwner(typeof(SecurityIdentifier)).Value, "group_sid", before.GetGroup(typeof(SecurityIdentifier)).Value, "security_descriptor", security, "streams", streams);
        }
        private static object FileProjection(string path, object semanticJson, List<FileStream> holds) {
            SafePath.FileRequired(path); NativePreservation.RequireNoHardLinks(new[] { path }); holds.Add(new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read));
            var entry = new Dictionary<string, object>(Check.Object(Check.Object(NativePreservation.FileTree(path), "entries"), "."));
            foreach (string key in new[] { "volume_serial", "file_index_high", "file_index_low", "creation_filetime", "write_filetime", "hard_link_names" }) entry.Remove(key);
            if (semanticJson != null) { var streams = new Dictionary<string, object>((Dictionary<string, object>)entry["streams"]); Check.That(streams.ContainsKey("::$DATA"), "LAUNCH_SECURITY_DEFAULT_STREAM_REQUIRED"); streams["::$DATA"] = Map("semantic_json_projection_version", 1, "sha256", CanonicalValue.Hash(semanticJson)); entry["streams"] = streams; entry.Remove("bytes"); }
            entry.Add("exists", true); return entry;
        }
        private static string EffectiveDevice(Dictionary<string, object> state, Dictionary<string, object> config) { object value; string result = state.TryGetValue("deviceId", out value) && value is string && ((string)value).Length > 0 ? (string)value : Check.Text(config, "deviceId"); Guid parsed; Check.That(Guid.TryParse(result, out parsed), "LAUNCH_SECURITY_EFFECTIVE_DEVICE_REQUIRED"); return result; }
        private static string EffectiveSerial(Dictionary<string, object> state, Dictionary<string, object> meta) { object value; string serial = state.TryGetValue("fingerprint", out value) && value is string ? (string)value : ""; if (serial.Length == 0) serial = meta.TryGetValue("serialNumber", out value) && value is string && ((string)value).Length > 0 ? (string)value : Check.Text(meta, "fingerprint"); Check.That(serial.Length > 0, "LAUNCH_SECURITY_EFFECTIVE_AUTH_SERIAL_REQUIRED"); return serial; }
        internal static string Projection(string profileRoot) { return Projection(profileRoot, false); }
        internal static string Projection(string profileRoot, bool allowAbsentSelectedConfig) {
            profileRoot = SafePath.Full(profileRoot); NativeWindowsActions.RequirePrivateOwner(profileRoot, WindowsIdentity.GetCurrent().User.Value); var holds = new List<FileStream>();
            try {
                string configPath = SafePath.Relative(profileRoot, "config.json"), selectedPath = SafePath.Relative(profileRoot, "site-config.json"), statePath = SafePath.Relative(profileRoot, "device-state.json"), metaPath = SafePath.Relative(profileRoot, "certs/cert-meta.json");
                var runtime = ReadJson(configPath, holds); var selected = allowAbsentSelectedConfig && !File.Exists(selectedPath) && !Directory.Exists(selectedPath) ? new Dictionary<string, object>() : ReadJson(selectedPath, holds); var state = ReadJson(statePath, holds); var meta = File.Exists(metaPath) ? ReadJson(metaPath, holds) : new Dictionary<string, object>();
                var runtimeSecurity = runtime.Where(x => RuntimeKeys.Contains(x.Key)).ToDictionary(x => x.Key, x => x.Value);
                var identity = Map("device_id", EffectiveDevice(state, runtime), "auth_serial", EffectiveSerial(state, meta));
                var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { profileRoot, configPath, selectedPath, statePath, metaPath, SafePath.Relative(profileRoot, "certs/client.crt"), SafePath.Relative(profileRoot, "certs/client.key"), SafePath.Relative(profileRoot, "certs/ca.crt"), SafePath.Relative(profileRoot, "pairing-credential"), SafePath.Relative(profileRoot, "transport-ca.crt") };
                Paths(selected, profileRoot, paths); Paths(runtime, profileRoot, paths);
                foreach (string path in paths.ToArray()) for (string parent = Path.GetDirectoryName(path); parent != null && (parent.Equals(profileRoot, StringComparison.OrdinalIgnoreCase) || parent.StartsWith(profileRoot + "\\", StringComparison.OrdinalIgnoreCase)); parent = Path.GetDirectoryName(parent)) paths.Add(SafePath.Full(parent));
                Check.That(paths.Count <= 1024, "LAUNCH_SECURITY_REFERENCE_SCOPE_TOO_LARGE"); var files = new Dictionary<string, object>();
                foreach (string path in paths.OrderBy(x => x, StringComparer.OrdinalIgnoreCase)) {
                    string relative = Relative(profileRoot, path); if (Directory.Exists(path)) files.Add(relative, DirectoryProjection(path));
                    else if (File.Exists(path)) files.Add(relative, FileProjection(path, path.Equals(configPath, StringComparison.OrdinalIgnoreCase) ? Normalize(runtimeSecurity, profileRoot) : path.Equals(selectedPath, StringComparison.OrdinalIgnoreCase) ? Normalize(selected, profileRoot) : path.Equals(statePath, StringComparison.OrdinalIgnoreCase) ? identity : null, holds));
                    else { SafePath.NoLinks(path); files.Add(relative, Map("exists", false)); }
                }
                return CanonicalValue.Hash(Map("schema_version", 1, "scope", "NATIVE_MANAGED_LAUNCH_SECURITY_PROJECTION", "runtime_security", Normalize(runtimeSecurity, profileRoot), "selected_security", Normalize(selected, profileRoot), "effective_identity", identity, "inputs", files));
            } finally { foreach (var held in holds) held.Dispose(); }
        }
    }
}
