// Test transport only: runs a fixed freshly compiled native test in a limited
// interactive token. No shell command or PowerShell action is registered.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Darshan.Deployment;

internal static class RunLimitedNativeTest {
    public static int Main(string[] args) {
        try {
            bool nsisWorker = args.Length == 7 && args[0] == "nsis-worker";
            if ((args.Length == 5 && args[0] == "worker") || nsisWorker) {
                string exe = SafePath.Full(args[1]), log = SafePath.Full(args[nsisWorker ? 5 : 3]);
                string arguments = nsisWorker ? args[2] + " \"" + SafePath.Full(args[3]) + "\" \"" + SafePath.Full(args[4]) + "\"" : "\"" + SafePath.Full(args[2]) + "\"";
                if (nsisWorker) Check.That(new[] { "run", "exercise", "recover", "restore-original" }.Contains(args[2]) && Path.GetFileName(exe) == "OwnedQaNsisRehearsal.exe", "FIXED_NSIS_REHEARSAL_REQUIRED");
                Check.That(Check.HashFile(exe) == Check.Digest(args[nsisWorker ? 6 : 4]), "NATIVE_TEST_BINARY_CHANGED");
                var start = new ProcessStartInfo(exe, arguments) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true, WorkingDirectory = Path.GetDirectoryName(exe) };
                using (var process = Process.Start(start)) {
                    var output = process.StandardOutput.ReadToEndAsync(); var error = process.StandardError.ReadToEndAsync();
                    Check.That(process.WaitForExit(nsisWorker ? 1800000 : 180000), "NATIVE_TEST_STILL_RUNNING");
                    File.WriteAllText(log + ".stdout", output.Result, new UTF8Encoding(false)); File.WriteAllText(log + ".stderr", error.Result, new UTF8Encoding(false));
                    File.WriteAllText(log + ".result", Json.String(new { exit_code = process.ExitCode, session = Process.GetCurrentProcess().SessionId, sid = WindowsIdentity.GetCurrent().User.Value, elevated_administrator = new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator) }), new UTF8Encoding(false)); return process.ExitCode;
                }
            }
            bool nsis = args.Length == 4 && new[] { "nsis-run", "nsis-exercise", "nsis-recover", "nsis-restore-original" }.Contains(args[0]);
            bool capture = args.Length == 3 && args[0] == "capture";
            Check.That((args.Length == 3 && args[0] == "fixture") || capture || nsis, "NATIVE_FIXTURE_TASK_ARGUMENTS_REQUIRED");
            string fixture = SafePath.Full(args[1]), cases = SafePath.Full(args[2]);
            Check.That(nsis ? Path.GetFileName(fixture) == "OwnedQaNsisRehearsal.exe" : Path.GetFileName(fixture) == (capture ? "OriginalRestoredWindowCapture.exe" : "FixtureTests.exe") && !Directory.Exists(cases), "NEW_FIXED_FIXTURE_REQUIRED");
            string hash = Check.HashFile(fixture), name = "DARSHAN-NATIVE-" + (nsis ? "NSIS-" : "FIXTURE-") + Guid.NewGuid().ToString("N"), logRoot = cases + "-limited-task" + (nsis ? "-" + Guid.NewGuid().ToString("N") : "");
            dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service")); scheduler.Connect(); dynamic folder = scheduler.GetFolder(@"\"); dynamic definition = scheduler.NewTask(0);
            definition.Principal.UserId = WindowsIdentity.GetCurrent().User.Value; definition.Principal.LogonType = 3; definition.Principal.RunLevel = 0;
            definition.Settings.Enabled = true; definition.Settings.Hidden = true; definition.Settings.AllowDemandStart = true; definition.Settings.ExecutionTimeLimit = nsis ? "PT1H" : "PT5M"; definition.Settings.DisallowStartIfOnBatteries = false; definition.Settings.StopIfGoingOnBatteries = false;
            dynamic action = definition.Actions.Create(0); action.Path = Assembly.GetExecutingAssembly().Location; action.WorkingDirectory = Path.GetDirectoryName(fixture);
            action.Arguments = nsis ? "nsis-worker \"" + fixture + "\" " + args[0].Substring(5) + " \"" + cases + "\" \"" + SafePath.Full(args[3]) + "\" \"" + logRoot + "\" " + hash : "worker \"" + fixture + "\" \"" + cases + "\" \"" + logRoot + "\" " + hash;
            dynamic task = folder.RegisterTaskDefinition(name, definition, 2, WindowsIdentity.GetCurrent().User.Value, null, 3, null);
            File.WriteAllText(logRoot + ".task-name", name, new UTF8Encoding(false)); task.Run(null);
            for (int i = 0; i < (nsis ? 18000 : 900) && !File.Exists(logRoot + ".result"); i++) Thread.Sleep(200);
            Check.That(File.Exists(logRoot + ".result"), "LIMITED_NATIVE_TASK_NOT_COMPLETE_PRESERVED");
            for (int i = 0; i < 50 && (int)folder.GetTask(name).State == 4; i++) Thread.Sleep(100);
            Check.That((int)folder.GetTask(name).State != 4, "LIMITED_NATIVE_TASK_STILL_RUNNING_PRESERVED"); folder.DeleteTask(name, 0);
            Console.WriteLine(File.ReadAllText(logRoot + ".stdout")); Console.Error.WriteLine(File.ReadAllText(logRoot + ".stderr")); Console.WriteLine(File.ReadAllText(logRoot + ".result"));
            return Convert.ToInt32(Json.Read(File.ReadAllBytes(logRoot + ".result"))["exit_code"]);
        } catch (Exception error) { Console.Error.WriteLine(error); return 20; }
    }
}
