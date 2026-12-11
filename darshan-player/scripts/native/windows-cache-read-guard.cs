// Dedicated, unprivileged read-sharing broker. No shell, network, time or identity operations.
using System;
using System.IO;
using System.Globalization;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;

internal static class WindowsCacheReadGuard {
    [StructLayout(LayoutKind.Sequential)]
    private struct Information {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Information information);
    private static JavaScriptSerializer Json;
    private static readonly Dictionary<string, FileStream> Held = new Dictionary<string, FileStream>();
    private static void Reply(object value) { Console.WriteLine(Json.Serialize(value)); Console.Out.Flush(); }
    private static string Text(Dictionary<string, object> value, string name) {
        object item; if (!value.TryGetValue(name, out item) || !(item is string)) throw new InvalidDataException();
        return (string)item;
    }
    private static string NativePath(string file) {
        if (file.StartsWith(@"\\?\", StringComparison.Ordinal)) return file;
        return file.StartsWith(@"\\", StringComparison.Ordinal) ? @"\\?\UNC\" + file.Substring(2) : @"\\?\" + file;
    }
    private static void CheckPath(string root, string file) {
        if (!file.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
        // Reject alternate streams and links, including the configured root.
        if (file.Substring(Path.GetPathRoot(file).Length).Contains(":")) throw new InvalidDataException();
        for (string item = file; ; item = Path.GetDirectoryName(item)) {
            if ((File.GetAttributes(NativePath(item)) & FileAttributes.ReparsePoint) != 0) throw new InvalidDataException();
            if (String.Equals(item, root, StringComparison.OrdinalIgnoreCase)) break;
        }
    }
    private static string ReadLine() {
        // Console.ReadLine allocates before a limit can be checked.
        var text = new System.Text.StringBuilder();
        for (;;) { int c = Console.In.Read(); if (c < 0) return text.Length == 0 ? null : text.ToString();
            if (c == '\n') return text.ToString(); if (c != '\r') text.Append((char)c);
            if (text.Length > 16384) throw new InvalidDataException(); }
    }
    public static int Main(string[] args) {
        // Helper-local .NET normalization, not a machine/registry policy change.
        // Cache revision names under long user profiles legitimately exceed MAX_PATH.
        AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling", false);
        AppContext.SetSwitch("Switch.System.IO.BlockLongPaths", false);
        Json = new JavaScriptSerializer { MaxJsonLength = 16384, RecursionLimit = 8 };
        Console.InputEncoding = new System.Text.UTF8Encoding(false, true);
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        if (args.Length != 1 || !Path.IsPathRooted(args[0])) return 2;
        string root = Path.GetFullPath(args[0]).TrimEnd(Path.DirectorySeparatorChar);
        try {
            Reply(new { kind = "ready", version = 1, pid = System.Diagnostics.Process.GetCurrentProcess().Id });
            string line;
            while ((line = ReadLine()) != null) {
                var request = Json.Deserialize<Dictionary<string, object>>(line);
                string id = Text(request, "id"), command = Text(request, "command");
                if (id.Length < 1 || id.Length > 80) return 2;
                try {
                    if (command == "lock") {
                        string file = Text(request, "path");
                        if (!Path.IsPathRooted(file) || file.Length > 4096 || Held.ContainsKey(id)) throw new InvalidDataException();
                        file = Path.GetFullPath(file); CheckPath(root, file);
                        FileStream stream = null;
                        try {
                            // No WRITE or DELETE sharing: pre-existing writers also prevent acquisition.
                            stream = new FileStream(NativePath(file), FileMode.Open, FileAccess.Read, FileShare.Read);
                            Information info;
                            if (!GetFileInformationByHandle(stream.SafeFileHandle, out info) ||
                                (info.Attributes & ((uint)FileAttributes.Directory | (uint)FileAttributes.ReparsePoint)) != 0) throw new IOException();
                            CheckPath(root, file);
                            Held.Add(id, stream); stream = null;
                            Reply(new { id = id, ok = true, dev = info.Volume.ToString(CultureInfo.InvariantCulture),
                                ino = (((ulong)info.IndexHigh << 32) | info.IndexLow).ToString(CultureInfo.InvariantCulture),
                                size = (((ulong)info.SizeHigh << 32) | info.SizeLow).ToString(CultureInfo.InvariantCulture) });
                        } finally { if (stream != null) stream.Dispose(); }
                    } else if (command == "release") {
                        FileStream stream;
                        if (Held.TryGetValue(Text(request, "token"), out stream)) { stream.Dispose(); Held.Remove(Text(request, "token")); }
                        Reply(new { id = id, ok = true });
                    } else if (command == "close") {
                        foreach (FileStream stream in Held.Values) stream.Dispose(); Held.Clear();
                        Reply(new { id = id, ok = true }); return 0;
                    } else throw new InvalidDataException();
                } catch { Reply(new { id = id, ok = false, reason = "CACHE_READ_GUARD_UNAVAILABLE" }); }
            }
            return 0;
        } catch { return 2; }
        finally { foreach (FileStream stream in Held.Values) stream.Dispose(); Held.Clear(); }
    }
}
