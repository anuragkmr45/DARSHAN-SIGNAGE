// Separate opt-in native collector tests. Disposable files/ADS/hardlinks/registry only.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using Darshan.Deployment;
internal static class NativeCollectorTests {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool CreateHardLink(string path, string existing, IntPtr security);
    private static void Assert(bool result, string name) { Check.That(result, "COLLECTOR_TEST_FAILED_" + name); Console.WriteLine("PASS " + name); }
    public static int Main(string[] args) {
        try {
            Check.That(args.Length == 1 && !Directory.Exists(args[0]), "NEW_COLLECTOR_TEST_ROOT_REQUIRED"); string root = SafePath.Full(args[0]); string sid = WindowsIdentity.GetCurrent().User.Value;
            Check.That(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator), "UNELEVATED_NATIVE_COLLECTOR_TEST_REQUIRED");
            NativeWindowsActions.PrivateDirectory(root, sid); string profile = Path.Combine(root, "profile"), runtime = Path.Combine(root, "runtime"); Directory.CreateDirectory(profile); Directory.CreateDirectory(runtime);
            string file = Path.Combine(profile, "identity.dat"); File.WriteAllText(file, "retained identity", new UTF8Encoding(false)); Directory.CreateDirectory(Path.Combine(profile, "empty"));
            using (var handle = CreateFile(file + ":qualification", 0x40000000, 0, IntPtr.Zero, 2, 0, IntPtr.Zero)) { Check.That(!handle.IsInvalid, "NATIVE_TEST_ADS_CREATE_FAILED"); using (var stream = new FileStream(handle, FileAccess.Write)) { byte[] data = Encoding.UTF8.GetBytes("retained stream"); stream.Write(data, 0, data.Length); } }
            Check.That(CreateHardLink(Path.Combine(profile, "identity-link.dat"), file, IntPtr.Zero), "NATIVE_TEST_HARDLINK_CREATE_FAILED");
            string keyPath = @"Software\DARSHAN-COLLECTOR-QA-" + Guid.NewGuid().ToString("N");
            string taskName = "DARSHAN-COLLECTOR-QA-" + Guid.NewGuid().ToString("N");
            dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service")); service.Connect(); dynamic folder = service.GetFolder(@"\"); dynamic definition = service.NewTask(0);
            definition.Principal.UserId = sid; definition.Principal.LogonType = 3; definition.Principal.RunLevel = 0; definition.Settings.Enabled = true; definition.Settings.Hidden = true; definition.Settings.ExecutionTimeLimit = "PT1M";
            dynamic action = definition.Actions.Create(0); action.Path = Path.Combine(Environment.SystemDirectory, "whoami.exe");
            bool taskRegistered = false;
            try {
            dynamic task = folder.RegisterTaskDefinition(taskName, definition, 2, sid, null, 3, null); taskRegistered = true;
            string shortcut = Path.Combine(root, "qa.lnk"); dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell")); dynamic link = shell.CreateShortcut(shortcut); link.TargetPath = action.Path; link.Arguments = "/user"; link.WorkingDirectory = root; link.Description = "Disposable native collector QA"; link.Save();
                using (var key = Registry.CurrentUser.CreateSubKey(keyPath)) { key.SetValue("binary", new byte[] { 0, 1, 255 }, RegistryValueKind.Binary); key.SetValue("multi", new[] { "a", "b" }, RegistryValueKind.MultiString); key.SetValue("expand", "%LOCALAPPDATA%", RegistryValueKind.ExpandString); key.SetValue("dword", 42, RegistryValueKind.DWord); key.SetValue("qword", (long)42, RegistryValueKind.QWord); using (key.CreateSubKey("empty")) { } }
                var registry = new NativeRegistryScope { Hive = RegistryHive.CurrentUser, View = RegistryView.Registry64, Path = keyPath };
                var scope = new NativePreservationScope { Binding = new Dictionary<string, object> { { "sid", sid }, { "site", "collector-qa" }, { "environment", "qa" }, { "release", "collector-test" }, { "program_root", runtime }, { "profile_root", profile }, { "profile_schema", "existing-player-config-v1" } }, ProfileRoots = new[] { profile }, RuntimeRoots = new[] { runtime }, ShortcutPaths = new[] { shortcut }, StartupRoots = new string[0], ScheduledTasks = new[] { @"\" + taskName, @"\DARSHAN-COLLECTOR-ABSENT-" + Guid.NewGuid().ToString("N") }, EnvironmentNames = new[] { "DARSHAN_COLLECTOR_ABSENT" }, ConfigurationFiles = new string[0], RegistrationKeys = new[] { registry }, AutostartKeys = new NativeRegistryScope[0] };
                bool linkRefused = false; try { NativePreservation.RequireNoHardLinks(new[] { profile }); } catch (Blocked e) { linkRefused = e.Message == "WRITABLE_PROFILE_HARD_LINKS_UNSUPPORTED"; } Assert(linkRefused, "writable profile hardlink aliases are refused before effects");
                string protectedDirectory = Path.Combine(root, "protected-state"); NativeWindowsActions.PrivateDirectory(protectedDirectory, sid); var acl = Directory.GetAccessControl(protectedDirectory); var deleteChild = new System.Security.AccessControl.FileSystemAccessRule(new SecurityIdentifier("S-1-1-0"), System.Security.AccessControl.FileSystemRights.DeleteSubdirectoriesAndFiles, System.Security.AccessControl.AccessControlType.Allow); acl.AddAccessRule(deleteChild); Directory.SetAccessControl(protectedDirectory, acl);
                bool aclRefused = false; try { NativeWindowsActions.RequirePrivateOwner(protectedDirectory, sid); } catch (Blocked e) { aclRefused = e.Message == "PROFILE_WRITABLE_BY_OTHER_PRINCIPAL"; } finally { acl.RemoveAccessRuleSpecific(deleteChild); Directory.SetAccessControl(protectedDirectory, acl); } Assert(aclRefused, "delete-child-only ACL cannot authorize protected state");
                string collision = Path.Combine(root, "creation-collision"); Directory.CreateDirectory(collision); File.WriteAllText(Path.Combine(collision, "sentinel"), "retain"); bool claimRefused = false; try { NativePreservation.CreatePrivateDirectoryAtomically(collision, sid); } catch (Blocked) { claimRefused = true; } Assert(claimRefused && File.ReadAllText(Path.Combine(collision, "sentinel")) == "retain", "atomic profile claim retains an existing sentinel directory");
                string created = Path.Combine(root, "created-profile"), retained = Path.Combine(root, "retained-profile"); var createdIdentity = NativePreservation.CreatePrivateDirectoryAtomically(created, sid); File.WriteAllText(Path.Combine(created, "unexpected-sentinel"), "retain all new data"); string retainedTree = CanonicalValue.Hash(NativePreservation.NormalizedTree(created)); Directory.Move(created, retained);
                Assert(CanonicalValue.Hash(createdIdentity) == CanonicalValue.Hash(NativePreservation.DirectoryIdentity(retained)) && File.ReadAllText(Path.Combine(retained, "unexpected-sentinel")) == "retain all new data", "same-volume profile retention preserves FileID and unexpected content");
                Assert(retainedTree == CanonicalValue.Hash(NativePreservation.NormalizedTree(retained)), "normalized complete retained-profile tree survives rename exactly");
                NativePreservation.RegistryReadCheckpoint = name => { if (name.EndsWith(keyPath, StringComparison.OrdinalIgnoreCase)) using (var changing = Registry.CurrentUser.OpenSubKey(keyPath, true)) changing.SetValue("qword", (long)44, RegistryValueKind.QWord); };
                bool raceRefused = false; try { NativePreservation.RegistryTree(registry); } catch (Blocked e) { raceRefused = e.Message == "NATIVE_REGISTRY_CHANGED_DURING_COLLECTION"; } finally { NativePreservation.RegistryReadCheckpoint = null; using (var changing = Registry.CurrentUser.OpenSubKey(keyPath, true)) changing.SetValue("qword", (long)42, RegistryValueKind.QWord); } Assert(raceRefused, "same-name typed registry mutation during traversal is refused");
                var before = NativePreservation.Capture(scope); var repeat = NativePreservation.Capture(scope);
                Assert(before.Fingerprint() == repeat.Fingerprint(), "native complete snapshots repeat exactly");
                var tree = Check.Object(before.Records[PreservationSnapshot.Key("profile", profile)], "details"); var entry = Check.Object(Check.Object(tree, "entries"), "identity.dat");
                Assert((uint)entry["hard_link_count"] == 2 && ((string[])entry["hard_link_names"]).Length == 2, "native file IDs and all hardlink names captured");
                Assert(Check.Object(entry, "streams").ContainsKey(":qualification:$DATA") && ((byte[])entry["security_descriptor"]).Length > 0, "native ADS and owner group DACL bytes captured");
                var reg = Check.Object(before.Records[PreservationSnapshot.Key("registration", registry.Id)], "details");
                Assert(Check.Object(reg, "subkeys").ContainsKey("empty") && Check.Text(Check.Object(Check.Object(reg, "values"), "expand"), "kind") == "ExpandString", "native typed registry values and empty subkeys captured");
                Assert(Check.Text(Check.Object(NativePreservation.Shortcut(shortcut), "link"), "arguments") == "/user" && Check.Text(NativePreservation.ScheduledTask(@"\" + taskName), "security_sddl").Contains(sid), "normal-user task XML security and shortcut arguments captured");
                task.Enabled = false; Assert(PreservationSnapshot.Compare(before, NativePreservation.Capture(scope), new Dictionary<string, Dictionary<string, object>>()).Any(x => x.StartsWith("autostart|", StringComparison.Ordinal)), "native task enabled XML change detected"); task.Enabled = true;
                string pin = NativePreservation.Store(root, "baseline", before); Assert(pin == Check.Hash(Encoding.UTF8.GetBytes(CanonicalValue.Text(before.Model()))), "tagged canonical bytes durably stored without JSON type loss");
                using (var key = Registry.CurrentUser.OpenSubKey(keyPath, true)) key.SetValue("qword", (long)43, RegistryValueKind.QWord);
                Assert(PreservationSnapshot.Compare(before, NativePreservation.Capture(scope), new Dictionary<string, Dictionary<string, object>>()).Any(x => x.StartsWith("registration|", StringComparison.Ordinal)), "native registry change detected");
                Console.WriteLine(Json.String(new { status = "PASS", scope = "NATIVE_COLLECTOR_DISPOSABLE_RECORDS_ONLY", session = System.Diagnostics.Process.GetCurrentProcess().SessionId, sid = sid, elevated_administrator = new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator), root = root, installer = "NOT_RUN", player = "NOT_RUN" }));
                return 0;
            } finally { Registry.CurrentUser.DeleteSubKeyTree(keyPath, false); if (taskRegistered) folder.DeleteTask(taskName, 0); }
        } catch (Exception e) { Console.Error.WriteLine(e); return 20; }
    }
}
