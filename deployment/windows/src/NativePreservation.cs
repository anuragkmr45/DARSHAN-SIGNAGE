// Read-only Windows observations. A failed native query never becomes complete.
// Only declared roots/keys/tasks/selectors are collected; reparse paths are refused.
using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace Darshan.Deployment {
    internal sealed class NativeRegistryScope {
        internal RegistryHive Hive { get; set; } internal RegistryView View { get; set; } internal string Path { get; set; }
        internal string Id { get { return Hive + "/" + View + "/" + Path; } }
    }
    internal sealed class NativePreservationScope {
        internal Dictionary<string, object> Binding { get; set; }
        internal string[] ProfileRoots { get; set; } internal string[] RuntimeRoots { get; set; } internal string[] ShortcutPaths { get; set; } internal string[] StartupRoots { get; set; } internal string[] ScheduledTasks { get; set; } internal string[] EnvironmentNames { get; set; } internal string[] ConfigurationFiles { get; set; }
        internal NativeRegistryScope[] RegistrationKeys { get; set; } internal NativeRegistryScope[] AutostartKeys { get; set; }
    }
    internal static class NativePreservation {
        [StructLayout(LayoutKind.Sequential)] private struct FileInformation {
            internal uint Attributes; internal System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
            internal uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct StreamInformation {
            internal long Size;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 296)] internal string Name;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern uint GetFileAttributesW(string path);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr FindFirstStreamW(string path, int level, out StreamInformation data, uint flags);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool FindNextStreamW(IntPtr handle, out StreamInformation data);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr FindFirstFileNameW(string path, uint flags, ref uint length, StringBuilder name);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool FindNextFileNameW(IntPtr handle, ref uint length, StringBuilder name);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool FindClose(IntPtr handle);
        private static readonly IntPtr Invalid = new IntPtr(-1);
        private static Dictionary<string, object> Map(params object[] pairs) { var result = new Dictionary<string, object>(); for (int i = 0; i < pairs.Length; i += 2) result.Add((string)pairs[i], pairs[i + 1]); return result; }
        private static void Native(bool okay, string reason) { if (!okay) throw new Blocked(reason + "_WIN32_" + Marshal.GetLastWin32Error()); }
        private static string[] Ordered(IEnumerable<string> names) {
            string[] result = names.OrderBy(x => x, StringComparer.Ordinal).ToArray();
            Check.That(result.Distinct(StringComparer.OrdinalIgnoreCase).Count() == result.Length, "NATIVE_CASE_ALIAS_REFUSED"); return result;
        }
        private static long Stamp(System.Runtime.InteropServices.ComTypes.FILETIME stamp) { return ((long)stamp.dwHighDateTime << 32) | (uint)stamp.dwLowDateTime; }
        private static Dictionary<string, object> Streams(string path) {
            var streams = new Dictionary<string, object>(); StreamInformation data;
            IntPtr find = FindFirstStreamW(path, 0, out data, 0);
            if (find == Invalid) { Check.That(Marshal.GetLastWin32Error() == 38, "NATIVE_STREAM_ENUMERATION_UNAVAILABLE"); return streams; }
            try {
                do {
                    Check.That(data.Name.StartsWith(":", StringComparison.Ordinal) && data.Name.EndsWith(":$DATA", StringComparison.Ordinal) && !data.Name.Contains("\\") && !data.Name.Contains("/"), "NATIVE_STREAM_NAME_INVALID");
                    using (var streamHandle = CreateFile(path + (data.Name == "::$DATA" ? "" : data.Name), 0x80000000, 1, IntPtr.Zero, 3, 0, IntPtr.Zero))
                    { Native(!streamHandle.IsInvalid, "NATIVE_STREAM_HANDLE_UNAVAILABLE");
                    using (var stream = new FileStream(streamHandle, FileAccess.Read))
                    using (var sha = SHA256.Create()) {
                        Check.That(stream.Length == data.Size, "NATIVE_STREAM_CHANGED");
                        streams.Add(data.Name, Map("bytes", stream.Length, "sha256", BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant()));
                    } }
                } while (FindNextStreamW(find, out data));
                Check.That(Marshal.GetLastWin32Error() == 38, "NATIVE_STREAM_ENUMERATION_INCOMPLETE");
            } finally { FindClose(find); }
            return streams;
        }
        private static string[] HardLinks(string path, uint count) {
            var names = new List<string>(); uint length = 32768; var name = new StringBuilder((int)length);
            IntPtr find = FindFirstFileNameW(path, 0, ref length, name); Native(find != Invalid, "NATIVE_HARDLINK_ENUMERATION_UNAVAILABLE");
            try { do { names.Add(name.ToString()); length = 32768; name.Clear(); } while (FindNextFileNameW(find, ref length, name)); Check.That(Marshal.GetLastWin32Error() == 38, "NATIVE_HARDLINK_ENUMERATION_INCOMPLETE"); }
            finally { FindClose(find); }
            Check.That(names.Count == count, "NATIVE_HARDLINK_COUNT_CHANGED"); return Ordered(names);
        }
        private static bool Exists(string path) { uint value = GetFileAttributesW(path); if (value != UInt32.MaxValue) return true; int error = Marshal.GetLastWin32Error(); Check.That(error == 2 || error == 3, "NATIVE_PATH_ABSENCE_UNPROVEN_WIN32_" + error); return false; }
        internal static Dictionary<string, object> FileTree(string root) {
            root = SafePath.Full(root);
            if (!Exists(root)) return Map("path", root, "exists", false);
            var entries = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
            CollectEntry(root, root, entries);
            return Map("path", root, "exists", true, "entries", entries);
        }
        private static void CollectEntry(string root, string path, Dictionary<string, object> entries) {
            SafePath.Full(path); bool directory = Directory.Exists(path);
            using (var handle = CreateFile(path, 0x80000000, 1, IntPtr.Zero, 3, directory ? 0x02000000U : 0U, IntPtr.Zero)) {
                Native(!handle.IsInvalid, "NATIVE_FILE_HANDLE_UNAVAILABLE"); FileInformation before, after;
                Native(GetFileInformationByHandle(handle, out before), "NATIVE_FILE_ID_UNAVAILABLE");
                Check.That((before.Attributes & (uint)FileAttributes.ReparsePoint) == 0, "NATIVE_REPARSE_SCOPE_UNSUPPORTED");
                FileSystemSecurity security = directory ? (FileSystemSecurity)Directory.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group) : File.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group);
                var record = Map("directory", directory, "attributes", before.Attributes, "creation_filetime", Stamp(before.Creation), "write_filetime", Stamp(before.Write), "volume_serial", before.Volume, "file_index_high", before.IndexHigh, "file_index_low", before.IndexLow, "hard_link_count", before.Links, "owner_sid", security.GetOwner(typeof(SecurityIdentifier)).Value, "security_descriptor", security.GetSecurityDescriptorBinaryForm());
                // Directory alternate streams also belong to the declared preservation scope.
                record.Add("streams", Streams(path));
                if (!directory) { record.Add("bytes", ((long)before.SizeHigh << 32) | before.SizeLow); record.Add("hard_link_names", HardLinks(path, before.Links)); }
                string[] children = directory ? Ordered(Directory.GetFileSystemEntries(path)) : new string[0];
                foreach (string child in children) CollectEntry(root, child, entries);
                Native(GetFileInformationByHandle(handle, out after), "NATIVE_FILE_RECHECK_UNAVAILABLE");
                Check.That(before.Volume == after.Volume && before.IndexHigh == after.IndexHigh && before.IndexLow == after.IndexLow && before.Attributes == after.Attributes && before.Links == after.Links && before.SizeHigh == after.SizeHigh && before.SizeLow == after.SizeLow && Stamp(before.Write) == Stamp(after.Write) && Stamp(before.Creation) == Stamp(after.Creation), "NATIVE_TREE_CHANGED_DURING_COLLECTION");
                FileSystemSecurity rechecked = directory ? (FileSystemSecurity)Directory.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group) : File.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group);
                Check.That(security.GetSecurityDescriptorBinaryForm().SequenceEqual(rechecked.GetSecurityDescriptorBinaryForm()), "NATIVE_FILE_SECURITY_CHANGED_DURING_COLLECTION");
                Check.That(!directory || children.SequenceEqual(Ordered(Directory.GetFileSystemEntries(path))), "NATIVE_DIRECTORY_CHANGED_DURING_COLLECTION");
                string relative = path == root ? "." : path.Substring(root.Length + 1).Replace('\\', '/');
                Check.That(!entries.ContainsKey(relative), "NATIVE_CASE_ALIAS_REFUSED"); entries.Add(relative, record);
            }
        }
        internal static Dictionary<string, object> RegistryTree(NativeRegistryScope scope) {
            Check.That(scope.Hive == RegistryHive.CurrentUser || scope.Hive == RegistryHive.LocalMachine, "NATIVE_REGISTRY_HIVE_UNSUPPORTED");
            Check.That(scope.View == RegistryView.Registry32 || scope.View == RegistryView.Registry64, "NATIVE_REGISTRY_VIEW_REQUIRED");
            Check.That(!String.IsNullOrEmpty(scope.Path) && !scope.Path.StartsWith("\\", StringComparison.Ordinal) && !scope.Path.Split('\\').Any(x => x.Length == 0 || x == "." || x == ".."), "NATIVE_REGISTRY_SCOPE_REQUIRED");
            using (var hive = RegistryKey.OpenBaseKey(scope.Hive, scope.View)) using (var key = hive.OpenSubKey(scope.Path, RegistryKeyPermissionCheck.ReadSubTree, System.Security.AccessControl.RegistryRights.ReadKey | System.Security.AccessControl.RegistryRights.ReadPermissions)) {
                return key == null ? Map("exists", false) : RegistryNode(key);
            }
        }
        internal static Action<string> RegistryReadCheckpoint { get; set; }
        private static Dictionary<string, object> RegistryNode(RegistryKey key) {
            byte[] initialSecurity = key.GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group).GetSecurityDescriptorBinaryForm();
            var values = new Dictionary<string, object>(); var children = new Dictionary<string, object>();
            string[] names = Ordered(key.GetValueNames()), subkeys = Ordered(key.GetSubKeyNames());
            foreach (string name in names) { object value = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames); Check.That(value != null, "NATIVE_REGISTRY_VALUE_UNAVAILABLE"); values.Add(name, Map("kind", key.GetValueKind(name).ToString(), "value", value)); }
            if (RegistryReadCheckpoint != null) RegistryReadCheckpoint(key.Name);
            foreach (string name in subkeys) using (var child = key.OpenSubKey(name, RegistryKeyPermissionCheck.ReadSubTree, RegistryRights.ReadKey | RegistryRights.ReadPermissions)) { Check.That(child != null, "NATIVE_REGISTRY_CHANGED_DURING_COLLECTION"); children.Add(name, RegistryNode(child)); }
            Check.That(names.SequenceEqual(Ordered(key.GetValueNames())) && subkeys.SequenceEqual(Ordered(key.GetSubKeyNames())), "NATIVE_REGISTRY_CHANGED_DURING_COLLECTION");
            var rechecked = new Dictionary<string, object>(); foreach (string name in names) { object value = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames); Check.That(value != null, "NATIVE_REGISTRY_CHANGED_DURING_COLLECTION"); rechecked.Add(name, Map("kind", key.GetValueKind(name).ToString(), "value", value)); }
            byte[] finalSecurity = key.GetAccessControl(AccessControlSections.Access | AccessControlSections.Owner | AccessControlSections.Group).GetSecurityDescriptorBinaryForm();
            Check.That(CanonicalValue.Text(values) == CanonicalValue.Text(rechecked) && initialSecurity.SequenceEqual(finalSecurity), "NATIVE_REGISTRY_CHANGED_DURING_COLLECTION");
            return Map("exists", true, "security_descriptor", initialSecurity, "values", values, "subkeys", children);
        }
        [StructLayout(LayoutKind.Sequential)] private struct SecurityAttributes { internal int Length; internal IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] internal bool Inherit; }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool CreateDirectoryW(string path, ref SecurityAttributes security);
        internal static Dictionary<string, object> EntryIdentity(string path) {
            var tree = FileTree(path); Check.That(Object.Equals(tree["exists"], true), "OWNED_DIRECTORY_IDENTITY_MISSING"); var record = Check.Object(Check.Object(tree, "entries"), ".");
            if (!Object.Equals(record["directory"], true)) { var stable = new Dictionary<string, object>(record); stable.Remove("hard_link_names"); return stable; }
            return Map("volume_serial", record["volume_serial"], "file_index_high", record["file_index_high"], "file_index_low", record["file_index_low"], "creation_filetime", record["creation_filetime"], "owner_sid", record["owner_sid"], "security_descriptor", record["security_descriptor"]);
        }
        internal static Dictionary<string, object> NormalizedTree(string path) {
            var tree = FileTree(path); tree.Remove("path"); if (!Object.Equals(tree["exists"], true)) return tree; string prefix = SafePath.Full(path).Substring(2);
            foreach (Dictionary<string, object> record in Check.Object(tree, "entries").Values) { object raw; if (record.TryGetValue("hard_link_names", out raw)) record["hard_link_names"] = ((string[])raw).Select(x => x.StartsWith(prefix + "\\", StringComparison.OrdinalIgnoreCase) || x.Equals(prefix, StringComparison.OrdinalIgnoreCase) ? "@ROOT@" + x.Substring(prefix.Length) : x).ToArray(); }
            return tree;
        }
        internal static Dictionary<string, object> DirectoryIdentity(string path) { Check.That(Directory.Exists(path), "OWNED_DIRECTORY_REQUIRED"); return EntryIdentity(path); }
        internal static Dictionary<string, object> CreatePrivateDirectoryAtomically(string path, string sid) {
            SafePath.Full(path); Directory.CreateDirectory(Path.GetDirectoryName(path)); var security = new DirectorySecurity(); security.SetOwner(new SecurityIdentifier(sid)); security.SetAccessRuleProtection(true, false);
            foreach (string owner in new[] { sid, "S-1-5-18" }) security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(owner), FileSystemRights.FullControl, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            byte[] descriptor = security.GetSecurityDescriptorBinaryForm(); var pinned = GCHandle.Alloc(descriptor, GCHandleType.Pinned);
            try { var attributes = new SecurityAttributes { Length = Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor = pinned.AddrOfPinnedObject(), Inherit = false }; Native(CreateDirectoryW(path, ref attributes), "NEW_PRIVATE_DIRECTORY_CLAIM_FAILED_PRESERVED"); }
            finally { pinned.Free(); }
            NativeWindowsActions.RequirePrivateOwner(path, sid); var tree = FileTree(path); Check.That(Check.Object(tree, "entries").Count == 1, "NEW_PRIVATE_DIRECTORY_NOT_EMPTY_PRESERVED"); return DirectoryIdentity(path);
        }
        internal static void CopyDirectoryDataStreams(string source, string destination) {
            SafePath.Full(source); SafePath.Full(destination); Check.That(Directory.Exists(source) && Directory.Exists(destination), "DIRECTORY_STREAM_COPY_REQUIRES_DIRECTORIES");
            foreach (string name in Streams(source).Keys) { if (name == "::$DATA") continue;
                using (var read = CreateFile(source + name, 0x80000000, 1, IntPtr.Zero, 3, 0x02000000U, IntPtr.Zero)) using (var write = CreateFile(destination + name, 0x40000000, 0, IntPtr.Zero, 1, 0x02000000U, IntPtr.Zero)) {
                    Native(!read.IsInvalid && !write.IsInvalid, "DIRECTORY_STREAM_COPY_HANDLE_FAILED"); using (var input = new FileStream(read, FileAccess.Read)) using (var output = new FileStream(write, FileAccess.Write)) { input.CopyTo(output); output.Flush(true); }
                }
            }
            Check.That(CanonicalValue.Text(Streams(source)) == CanonicalValue.Text(Streams(destination)), "DIRECTORY_STREAM_COPY_MISMATCH");
        }
        internal static void RequireNoHardLinks(IEnumerable<string> roots) {
            foreach (string root in roots) { SafePath.Full(root); if (!Exists(root)) continue; var directories = new List<string>(); if (Directory.Exists(root)) directories.Add(root); else RequireSingleLink(root);
                for (int i = 0; i < directories.Count; i++) { SafePath.Full(directories[i]); foreach (string file in Directory.GetFiles(directories[i])) RequireSingleLink(file); foreach (string child in Directory.GetDirectories(directories[i])) { SafePath.Full(child); directories.Add(child); } }
            }
        }
        private static void RequireSingleLink(string file) { SafePath.Full(file); using (var handle = CreateFile(file, 0x80000000, 1, IntPtr.Zero, 3, 0, IntPtr.Zero)) { Native(!handle.IsInvalid, "PROFILE_LINK_HANDLE_UNAVAILABLE"); FileInformation info; Native(GetFileInformationByHandle(handle, out info), "PROFILE_LINK_INFORMATION_UNAVAILABLE"); Check.That(info.Links == 1, "WRITABLE_PROFILE_HARD_LINKS_UNSUPPORTED"); } }
        internal static string[] DiscoverProductTasks(string program, string profile) {
            dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service")); service.Connect(); var found = new List<string>(); int visited = 0;
            try { DiscoverFolder(service.GetFolder(@"\"), program, profile, found, ref visited); return Ordered(found); }
            finally { if (Marshal.IsComObject(service)) Marshal.FinalReleaseComObject(service); }
        }
        private static void DiscoverFolder(dynamic folder, string program, string profile, List<string> found, ref int visited) {
            Check.That(++visited <= 4096, "TASK_DISCOVERY_SCOPE_TOO_LARGE");
            foreach (dynamic task in folder.GetTasks(1)) { string xml = task.Xml, name = task.Name; if (name.IndexOf("DARSHAN", StringComparison.OrdinalIgnoreCase) >= 0 || xml.IndexOf("DARSHAN-Player.exe", StringComparison.OrdinalIgnoreCase) >= 0 || xml.IndexOf(program, StringComparison.OrdinalIgnoreCase) >= 0 || xml.IndexOf(profile, StringComparison.OrdinalIgnoreCase) >= 0) found.Add((string)task.Path); }
            foreach (dynamic child in folder.GetFolders(0)) DiscoverFolder(child, program, profile, found, ref visited);
        }
        internal static Dictionary<string, object> ScheduledTask(string name) {
            Check.That(name.StartsWith("\\", StringComparison.Ordinal) && !name.Contains(".."), "ABSOLUTE_DECLARED_TASK_NAME_REQUIRED");
            dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
            try {
                service.Connect(); int slash = name.LastIndexOf('\\'); dynamic folder = service.GetFolder(slash == 0 ? "\\" : name.Substring(0, slash));
                try { dynamic task = folder.GetTask(name.Substring(slash + 1)); return Map("exists", true, "xml", (string)task.Xml, "enabled", (bool)task.Enabled, "security_sddl", (string)task.GetSecurityDescriptor(7)); }
                catch (COMException error) { if ((uint)error.ErrorCode == 0x80070002U) return Map("exists", false); throw; }
                catch (FileNotFoundException error) { if ((uint)error.HResult == 0x80070002U) return Map("exists", false); throw; }
            } finally { if (Marshal.IsComObject(service)) Marshal.FinalReleaseComObject(service); }
        }
        internal static Dictionary<string, object> Shortcut(string path) {
            var record = FileTree(path); if (!File.Exists(path)) return record;
            Check.That(Path.GetExtension(path).Equals(".lnk", StringComparison.OrdinalIgnoreCase), "DECLARED_SHORTCUT_EXTENSION_REQUIRED");
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            try { dynamic link = shell.CreateShortcut(path); record.Add("link", Map("target", (string)link.TargetPath, "arguments", (string)link.Arguments, "working_directory", (string)link.WorkingDirectory, "icon_location", (string)link.IconLocation, "description", (string)link.Description, "hotkey", (string)link.Hotkey, "window_style", (int)link.WindowStyle)); }
            finally { if (Marshal.IsComObject(shell)) Marshal.FinalReleaseComObject(shell); }
            return record;
        }
        internal static Dictionary<string, object> EnvironmentValues(string[] names) {
            var result = new Dictionary<string, object>();
            foreach (EnvironmentVariableTarget target in new[] { EnvironmentVariableTarget.Process, EnvironmentVariableTarget.User, EnvironmentVariableTarget.Machine }) {
                var values = new Dictionary<string, object>(); IDictionary all = Environment.GetEnvironmentVariables(target);
                var selected = new HashSet<string>(names, StringComparer.OrdinalIgnoreCase);
                foreach (string name in all.Keys) if (new[] { "DARSHAN_", "HEXMON_", "SIGNHEX_", "SIGNAGE_" }.Any(x => name.StartsWith(x, StringComparison.OrdinalIgnoreCase))) selected.Add(name);
                foreach (string name in Ordered(selected)) values.Add(name, all.Contains(name) ? all[name] : null);
                result.Add(target.ToString(), values);
            }
            return result;
        }
        private static Dictionary<string, object> EffectivePaths(string[] configurations, string[] roots, string[] selectors) {
            var result = new Dictionary<string, object>(); var all = new Dictionary<string, object>();
            foreach (string file in Ordered(configurations)) {
                SafePath.Full(file); if (!File.Exists(file)) { all.Add(file, Map("exists", false)); continue; }
                var paths = new Dictionary<string, object>(); WalkPaths(Json.Read(File.ReadAllBytes(file)), "", paths, roots);
                all.Add(file, Map("exists", true, "sha256", Check.HashFile(file), "declared_paths", paths));
            }
            var environment = EnvironmentValues(selectors);
            foreach (string target in environment.Keys) foreach (var pair in (Dictionary<string, object>)environment[target]) {
                string value = pair.Value as string;
                if (value != null && value.Length > 0 && Path.IsPathRooted(value)) ValidatePath(value, roots);
            }
            result.Add("configuration_files", all); result.Add("selector_observations", environment); result.Add("allowed_roots", Ordered(roots)); return result;
        }
        private static void ValidatePath(string path, string[] roots) { string full = SafePath.Full(path); Check.That(roots.Any(x => String.Equals(x, full, StringComparison.OrdinalIgnoreCase) || full.StartsWith(x + "\\", StringComparison.OrdinalIgnoreCase)), "EFFECTIVE_PATH_OUTSIDE_DECLARED_ROOTS"); }
        private static void WalkPaths(Dictionary<string, object> value, string prefix, Dictionary<string, object> found, string[] roots) {
            foreach (var pair in value) {
                var child = pair.Value as Dictionary<string, object>; if (child != null) { WalkPaths(child, prefix + pair.Key + ".", found, roots); continue; }
                var items = pair.Value as object[];
                if (items != null) { for (int i = 0; i < items.Length; i++) { var nested = items[i] as Dictionary<string, object>; if (nested != null) WalkPaths(nested, prefix + pair.Key + "[" + i + "].", found, roots); } }
                string name = pair.Key.ToLowerInvariant(); string text = pair.Value as string;
                bool path = name == "path" || name.EndsWith("path", StringComparison.Ordinal) || name.EndsWith("dir", StringComparison.Ordinal) || name.EndsWith("root", StringComparison.Ordinal) || name.EndsWith("file", StringComparison.Ordinal);
                if (path) { Check.That(pair.Value == null || text != null, "INVALID_DECLARED_CONFIG_PATH_TYPE"); if (!String.IsNullOrEmpty(text)) { ValidatePath(text, roots); found.Add(prefix + pair.Key, text); } }
            }
        }
        internal static PreservationSnapshot Capture(NativePreservationScope source) {
            Check.That(source.Binding != null && Check.Text(source.Binding, "sid") == WindowsIdentity.GetCurrent().User.Value, "NATIVE_SNAPSHOT_SID_MISMATCH");
            string[] roots = source.ProfileRoots.Concat(source.RuntimeRoots).Select(SafePath.Full).ToArray();
            var scope = new Dictionary<string, string[]> {
                { "profile", source.ProfileRoots.Concat(new[] { "effective-paths" }).ToArray() }, { "runtime", source.RuntimeRoots }, { "shortcuts", source.ShortcutPaths },
                { "registration", source.RegistrationKeys.Select(x => x.Id).ToArray() }, { "autostart", source.AutostartKeys.Select(x => x.Id).Concat(source.StartupRoots).Concat(source.ScheduledTasks).ToArray() }, { "environment", new[] { "selectors" } }
            };
            var complete = PreservationSnapshot.Areas.ToDictionary(x => x, x => false); var snapshot = new PreservationSnapshot(source.Binding, scope, complete);
            foreach (string root in source.ProfileRoots) snapshot.Add("profile", root, FileTree(root));
            snapshot.Add("profile", "effective-paths", EffectivePaths(source.ConfigurationFiles, roots, source.EnvironmentNames));
            foreach (string root in source.RuntimeRoots) snapshot.Add("runtime", root, FileTree(root));
            foreach (string path in source.ShortcutPaths) snapshot.Add("shortcuts", path, Shortcut(path));
            foreach (var key in source.RegistrationKeys) snapshot.Add("registration", key.Id, RegistryTree(key));
            foreach (var key in source.AutostartKeys) snapshot.Add("autostart", key.Id, RegistryTree(key));
            foreach (string path in source.StartupRoots) snapshot.Add("autostart", path, FileTree(path));
            foreach (string name in source.ScheduledTasks) snapshot.Add("autostart", name, ScheduledTask(name));
            snapshot.Add("environment", "selectors", EnvironmentValues(source.EnvironmentNames));
            foreach (string area in PreservationSnapshot.Areas) complete[area] = true;
            snapshot.Validate(); return snapshot;
        }
        internal static string Store(string directory, string name, PreservationSnapshot snapshot) {
            NativeWindowsActions.RequirePrivateOwner(directory, WindowsIdentity.GetCurrent().User.Value);
            Check.That(System.Text.RegularExpressions.Regex.IsMatch(name, "^[a-zA-Z0-9_-]+$"), "SNAPSHOT_FILENAME_REQUIRED");
            string file = SafePath.Full(Path.Combine(directory, name + ".canonical"));
            NativeWindowsActions.WriteNew(file, Encoding.UTF8.GetBytes(CanonicalValue.Text(snapshot.Model()))); return Check.HashFile(file);
        }
    }
}
