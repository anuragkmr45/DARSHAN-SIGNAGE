// Isolated native projection tests, with deliberately fake key/cert bytes.
// No X509, signature, real profile, task, process, NSIS or server qualification.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using Darshan.Deployment;
using Microsoft.Win32.SafeHandles;

internal static class NativeLaunchSecurityTests {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool CreateHardLinkW(string name, string existing, IntPtr reserved);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    private static int count;
    private static string Root, Baseline;
    private static readonly List<string> Copies = new List<string>();
    private static string Full(string root, string part) { return SafePath.Full(Path.Combine(root, part)); }
    private static void Pass(string name, Action body) { body(); count++; Console.WriteLine("PASS " + name); }
    private static void Same() { Check.That(NativeLaunchSecurity.Projection(Root) == Baseline, "MUTABLE_OR_PHYSICAL_STATE_CHANGED_PROJECTION"); }
    private static void Different() { Check.That(NativeLaunchSecurity.Projection(Root) != Baseline, "SECURITY_DRIFT_NOT_DETECTED"); }
    private static void Stream(string path, string contents) { using (var native = CreateFile(path + ":qa-projection", 0x40000000, 1, IntPtr.Zero, 2, 0x02000000, IntPtr.Zero)) { Check.That(!native.IsInvalid, "FIXTURE_ADS_UNAVAILABLE"); using (var file = new FileStream(native, FileAccess.Write)) { byte[] bytes = Encoding.UTF8.GetBytes(contents); file.Write(bytes, 0, bytes.Length); file.Flush(true); } } }
    private static void RawDrift(string relative) { string path = Full(Root, relative); byte[] original = File.ReadAllBytes(path); File.WriteAllBytes(path, Encoding.UTF8.GetBytes("DIFFERENT_FAKE_AUTH_INPUT")); Different(); File.WriteAllBytes(path, original); Same(); }
    private static object Rewrite(object value, string from, string to) { var map = value as Dictionary<string, object>; if (map != null) return map.ToDictionary(x => x.Key, x => Rewrite(x.Value, from, to)); var array = value as object[]; if (array != null) return array.Select(x => Rewrite(x, from, to)).ToArray(); string text = value as string; return text != null && (text == from || text.StartsWith(from + "\\", StringComparison.OrdinalIgnoreCase)) ? to + text.Substring(from.Length) : value; }
    private static void Copy(string source, string target) {
        NativeWindowsActions.PrivateDirectory(target, WindowsIdentity.GetCurrent().User.Value);
        foreach (string path in Directory.GetFiles(source)) { string output = Full(target, Path.GetFileName(path)); File.Copy(path, output, false); File.SetAccessControl(output, File.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group)); File.SetAttributes(output, File.GetAttributes(path)); }
        foreach (string path in Directory.GetDirectories(source)) Copy(path, Full(target, Path.GetFileName(path)));
        NativePreservation.CopyDirectoryDataStreams(source, target); Directory.SetAccessControl(target, Directory.GetAccessControl(source, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group)); File.SetAttributes(target, File.GetAttributes(source));
    }
    private static string SecurityCopy(string label) {
        string copy = SafePath.Full(Root + "-" + label + "-" + Guid.NewGuid().ToString("N")); Copy(Root, copy); Copies.Add(copy);
        foreach (string file in new[] { "config.json", "site-config.json" }) File.WriteAllBytes(Full(copy, file), Json.Bytes(Rewrite(Json.Read(File.ReadAllBytes(Full(copy, file))), Root, copy)));
        Check.That(NativeLaunchSecurity.Projection(copy) == Baseline, "INDEPENDENT_FIXTURE_COPY_NOT_BASELINE"); return copy;
    }
    public static int Main(string[] args) {
        try {
            Check.That(args.Length <= 1 && Environment.OSVersion.Platform == PlatformID.Win32NT, "NATIVE_PROJECTION_FIXTURE_ONLY"); string sid = WindowsIdentity.GetCurrent().User.Value;
            Root = SafePath.Full(Path.Combine(Path.GetTempPath(), "darshan-launch-security-" + Guid.NewGuid().ToString("N"))); NativeWindowsActions.PrivateDirectory(Root, sid);
            foreach (string directory in new[] { "certs", "logs" }) NativeWindowsActions.PrivateDirectory(Full(Root, directory), sid);
            foreach (string name in new[] { "certs/client.crt", "certs/client.key", "certs/ca.crt", "pairing-credential", "transport-ca.crt", "referenced-ca.crt" }) NativeWindowsActions.WriteNew(SafePath.Relative(Root, name), Encoding.UTF8.GetBytes("FAKE_TEST_ONLY_" + name));
            var config = new Dictionary<string, object> { { "runtime", new Dictionary<string, object> { { "mode", "qa" } } }, { "apiBase", "https://127.0.0.1:15443" }, { "wsUrl", "wss://127.0.0.1:15443/ws" }, { "deviceId", "ed6c3a99-6f4a-4c8b-947f-a03400bd8987" }, { "transportTls", new Dictionary<string, object> { { "caPath", Full(Root, "referenced-ca.crt") } } }, { "observability", new Dictionary<string, object> { { "logRoot", Full(Root, "logs") } } } };
            var selected = new Dictionary<string, object> { { "player", new Dictionary<string, object> { { "transportTls", new Dictionary<string, object> { { "enabled", true }, { "strictCertificateValidation", true }, { "caPath", Full(Root, "transport-ca.crt") } } } } } };
            var state = new Dictionary<string, object> { { "deviceId", config["deviceId"] }, { "fingerprint", "FAKE_AUTH_SERIAL" }, { "heartbeat", 1 } };
            NativeWindowsActions.WriteNew(Full(Root, "config.json"), Json.Bytes(config)); NativeWindowsActions.WriteNew(Full(Root, "site-config.json"), Json.Bytes(selected)); NativeWindowsActions.WriteNew(Full(Root, "device-state.json"), Json.Bytes(state)); NativeWindowsActions.WriteNew(SafePath.Relative(Root, "certs/cert-meta.json"), Json.Bytes(new { fingerprint = "FAKE_AUTH_SERIAL", serialNumber = "FAKE_SERIAL" }));
            Baseline = NativeLaunchSecurity.Projection(Root); Pass("baseline is versioned SHA256", () => Check.Digest(Baseline));
            Pass("mutable heartbeat ignored", () => { state["heartbeat"] = 2; state["queue"] = new object[] { "mutable" }; File.WriteAllBytes(Full(Root, "device-state.json"), Json.Bytes(state)); Same(); });
            Pass("nonsecurity runtime mutable work ignored", () => { config["heartbeat"] = 99; config["queue"] = new object[] { "work" }; File.WriteAllBytes(Full(Root, "config.json"), Json.Bytes(config)); Same(); });
            Pass("referenced log directory children ignored", () => { NativeWindowsActions.WriteNew(Full(Full(Root, "logs"), "heartbeat.log"), Encoding.UTF8.GetBytes("MUTABLE_TEST_WORK")); Same(); });
            Pass("changed key with same cert/device denied", () => RawDrift(@"certs\client.key")); Pass("changed identity CA denied", () => RawDrift(@"certs\ca.crt")); Pass("changed credential denied", () => RawDrift("pairing-credential"));
            Pass("changed auth serial denied", () => { state["fingerprint"] = "DIFFERENT_SERIAL"; File.WriteAllBytes(Full(Root, "device-state.json"), Json.Bytes(state)); Different(); state["fingerprint"] = "FAKE_AUTH_SERIAL"; File.WriteAllBytes(Full(Root, "device-state.json"), Json.Bytes(state)); Same(); });
            Pass("changed API security config denied", () => { config["apiBase"] = "https://127.0.0.1:15444"; File.WriteAllBytes(Full(Root, "config.json"), Json.Bytes(config)); Different(); config["apiBase"] = "https://127.0.0.1:15443"; File.WriteAllBytes(Full(Root, "config.json"), Json.Bytes(config)); Same(); });
            Pass("changed actual referenced TLS CA denied", () => RawDrift("referenced-ca.crt"));
            Pass("full certificate metadata conservatively bound", () => { string path = Full(Root, @"certs\cert-meta.json"); byte[] before = File.ReadAllBytes(path); File.WriteAllBytes(path, Json.Bytes(new { fingerprint = "FAKE_AUTH_SERIAL", serialNumber = "FAKE_SERIAL", additionalMetadata = "CHANGED" })); Different(); File.WriteAllBytes(path, before); Same(); });
            Pass("referenced root directory DACL bound", () => { string copy = SecurityCopy("directory-acl"), path = Full(copy, "logs"); var changed = Directory.GetAccessControl(path); changed.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-5-32-545"), FileSystemRights.WriteData, AccessControlType.Allow)); Directory.SetAccessControl(path, changed); Check.That(NativeLaunchSecurity.Projection(copy) != Baseline, "DIRECTORY_ACL_DRIFT_NOT_DETECTED"); Same(); });
            Pass("foreign writer file DACL denied", () => { string copy = SecurityCopy("file-acl"), path = Full(copy, @"certs\client.key"); var changed = File.GetAccessControl(path); changed.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier("S-1-5-32-545"), FileSystemRights.WriteData, AccessControlType.Allow)); File.SetAccessControl(path, changed); Check.That(NativeLaunchSecurity.Projection(copy) != Baseline, "FILE_ACL_DRIFT_NOT_DETECTED"); Same(); });
            Pass("stable attributes bound", () => { string path = Full(Root, @"certs\client.key"); var before = File.GetAttributes(path); File.SetAttributes(path, before | FileAttributes.Hidden); Different(); File.SetAttributes(path, before); Same(); });
            Pass("native copy IDs timestamps physical root excluded", () => { string copy = SecurityCopy("physical-copy"); File.SetCreationTimeUtc(Full(copy, "config.json"), new DateTime(2001, 1, 1)); File.SetLastWriteTimeUtc(Full(copy, "config.json"), new DateTime(2002, 1, 1)); Check.That(NativeLaunchSecurity.Projection(copy) == Baseline, "COPY_ID_TIMESTAMP_OR_ROOT_LEAKED"); });
            Pass("outside-profile referenced security path denied", () => { var tls = (Dictionary<string, object>)config["transportTls"]; object before = tls["caPath"]; tls["caPath"] = Path.Combine(Path.GetTempPath(), "outside-projection-ca.crt"); File.WriteAllBytes(Full(Root, "config.json"), Json.Bytes(config)); bool refused = false; try { NativeLaunchSecurity.Projection(Root); } catch (Blocked error) { refused = error.Message == "LAUNCH_SECURITY_PATH_OUTSIDE_PROFILE"; } Check.That(refused, "FOREIGN_REFERENCE_NOT_REFUSED"); tls["caPath"] = before; File.WriteAllBytes(Full(Root, "config.json"), Json.Bytes(config)); Same(); });
            Pass("referenced root directory ADS content bound", () => { string path = Full(Root, "logs"); Stream(path, "FAKE_TEST_ADS_A"); string before = NativeLaunchSecurity.Projection(Root); Stream(path, "FAKE_TEST_ADS_B"); Check.That(NativeLaunchSecurity.Projection(Root) != before, "DIRECTORY_ADS_DRIFT_NOT_DETECTED"); });
            Pass("named auth file stream content bound", () => { string path = Full(Root, @"certs\client.key"); Stream(path, "FAKE_TEST_ADS_A"); string before = NativeLaunchSecurity.Projection(Root); Stream(path, "FAKE_TEST_ADS_B"); Check.That(NativeLaunchSecurity.Projection(Root) != before, "FILE_ADS_DRIFT_NOT_DETECTED"); });
            Pass("hardlinked auth input refused", () => { Check.That(CreateHardLinkW(Full(Root, "fake-key-alias"), Full(Root, @"certs\client.key"), IntPtr.Zero), "FIXTURE_HARDLINK_UNAVAILABLE"); bool refused = false; try { NativeLaunchSecurity.Projection(Root); } catch (Blocked error) { refused = error.Message == "WRITABLE_PROFILE_HARD_LINKS_UNSUPPORTED"; } Check.That(refused, "HARDLINK_NOT_REFUSED"); });
            Console.WriteLine(Json.String(new { status = "PASS", scope = "ISOLATED_FAKE_AUTH_CONTENT_SECURITY_PROJECTION_NOT_PAIRED_ACCEPTANCE", tests = count, fixture_root = Root, additional_fixture_roots = Copies.ToArray(), fixtures_retained = true, acl_roundtrip_restoration_claimed = false, real_profile_or_task_or_nsis_effects = false })); return 0;
        } catch (Exception error) { Console.Error.WriteLine(error); return 20; }
    }
}
