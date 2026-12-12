// A signed release policy authorizes capabilities; native observations supply
// this user's facts. No locally written report is a signature or effect policy.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;
using System.Xml;
using Microsoft.Win32;

namespace Darshan.Deployment {
    internal sealed class NativeLocalAdmission : IDisposable {
        internal const string Kind = "DARSHAN_WINDOWS_LOCAL_ADMISSION_V1";
        private readonly Dictionary<string, object> policy, facts;
        private readonly string policyAsset, policyHash;
        private FileStream factsLock;
        private NativeLocalAdmission(Dictionary<string, object> policy, string asset, string hash, Dictionary<string, object> facts) { this.policy = policy; policyAsset = asset; policyHash = hash; this.facts = facts; }
        internal string OriginalOperation { get { return Check.Text(facts, "operation"); } }
        internal bool AdoptProfile { get { return Object.Equals(facts["adopt_profile"], true); } }
        internal string FromRelease { get { return Check.Text(facts, "from_release"); } }
        internal Dictionary<string, object> Report { get { return Check.Object(facts, "native_report"); } }
        internal static string[] Strings(Dictionary<string, object> source, string key) { object raw; Check.That(source.TryGetValue(key, out raw) && raw is object[] && ((object[])raw).All(x => x is string), "LOCAL_POLICY_STRING_ARRAY_REQUIRED_" + key); return ((object[])raw).Cast<string>().ToArray(); }
        private static int Integer(Dictionary<string, object> source, string key) { object raw; Check.That(source.TryGetValue(key, out raw) && raw is int && (int)raw >= 0, "LOCAL_POLICY_INTEGER_REQUIRED_" + key); return (int)raw; }

        internal static Dictionary<string, object> ReadPolicy(SignedPackage package, Dictionary<string, object> site, Dictionary<string, object> windows) {
            Check.That(windows.ContainsKey("local_admission_policy") && !windows.ContainsKey("recovery_report") && !windows.ContainsKey("inspection_plan") && !windows.ContainsKey("qa_instance"), "LOCAL_POLICY_AND_TARGET_PLAN_MUTUALLY_EXCLUSIVE");
            var value = Json.Read(package.Read(Check.Text(windows, "local_admission_policy")));
            ValidatePolicy(value, site, Check.Object(windows, "profile"));
            Check.That(Check.Object(windows, "profile").ContainsKey("transport_ca_asset"), "LOCAL_SIGNED_TRANSPORT_CA_REQUIRED"); package.VerifyAsset(Check.Text(Check.Object(windows, "profile"), "transport_ca_asset"));
            string installer = Check.Text(Check.Object(windows, "runtime"), "installer"); package.VerifyAsset(installer); package.VerifyAsset(Check.Text(value, "candidate_uninstaller"));
            Check.That(Check.Text(Check.Object(windows, "runtime"), "uninstaller_sha256") == package.Files[Check.Text(value, "candidate_uninstaller")], "LOCAL_CANDIDATE_UNINSTALLER_MISMATCH");
            foreach (var predecessor in ((object[])value["predecessors"]).Cast<Dictionary<string, object>>()) package.VerifyAsset(Check.Text(predecessor, "retained_installer"));
            foreach (string asset in Strings(value, "fresh_cached_installers")) if (asset != "ABSENT") package.VerifyAsset(asset);
            Check.That(package.Files.ContainsKey("Deploy-Player.exe") && Check.HashFile(System.Reflection.Assembly.GetExecutingAssembly().Location) == package.Files["Deploy-Player.exe"], "LOCAL_RUNNING_HELPER_NOT_MATCHING_SIGNED_RELEASE");
            return value;
        }
        internal static void ValidatePolicy(Dictionary<string, object> value, Dictionary<string, object> site, Dictionary<string, object> profile) {
            Check.Fields(value, "schema_version kind site environment release driver profile_layout profile_schema_rule allowed_operations supported_os predecessors candidate_uninstaller fresh_cached_installers transport_expectations task_policy", "", "LOCAL_RELEASE_POLICY_FIELDS_UNSUPPORTED");
            Check.That(Object.Equals(value["schema_version"], 1) && Check.Text(value, "kind") == Kind && Check.Text(value, "driver") == "owned-user-nsis-v2", "LOCAL_RELEASE_POLICY_VERSION_UNSUPPORTED");
            foreach (string key in new[] { "site", "environment", "release" }) Check.That(Check.Text(value, key) == Check.Text(site, key), "LOCAL_RELEASE_POLICY_SITE_BINDING_MISMATCH");
            Check.That(new[] { "qa", "staging", "production" }.Contains(Check.Text(value, "environment")), "LOCAL_RELEASE_POLICY_ENVIRONMENT_INVALID");
            Check.That(new[] { "canonical-site-v1", "electron-userdata-v1" }.Contains(Check.Text(value, "profile_layout")) && Check.Text(value, "profile_schema_rule") == "PAIRED_NATIVE_JSON_V1" && Check.Text(value, "task_policy") == "REQUIRE_PRODUCT_TASKS_ABSENT", "LOCAL_RELEASE_CAPABILITY_UNSUPPORTED");
            string[] operations = Strings(value, "allowed_operations"); Check.That(operations.Length > 0 && operations.Distinct().Count() == operations.Length && operations.All(x => x == "fresh" || x == "update"), "LOCAL_RELEASE_OPERATION_SET_INVALID");
            var os = Check.Object(value, "supported_os"); Check.Fields(os, "minimum_inclusive maximum_exclusive minimum_dotnet_release", "", "LOCAL_OS_POLICY_FIELDS_UNSUPPORTED"); Version minimum, maximum;
            Check.That(Version.TryParse(Check.Text(os, "minimum_inclusive"), out minimum) && Version.TryParse(Check.Text(os, "maximum_exclusive"), out maximum) && minimum < maximum && Integer(os, "minimum_dotnet_release") >= 394802, "LOCAL_SUPPORTED_OS_POLICY_INVALID");
            object raw; Check.That(value.TryGetValue("predecessors", out raw) && raw is object[] && ((object[])raw).Length <= 8 && ((object[])raw).All(x => x is Dictionary<string, object>), "LOCAL_PREDECESSOR_SET_REQUIRED");
            var releases = new HashSet<string>(); string[] compatible = Strings(profile, "compatible_from_schemas");
            foreach (var previous in ((object[])raw).Cast<Dictionary<string, object>>()) {
                Check.Fields(previous, "release retained_installer runtime_files original_uninstaller_sha256 profile_schema", "", "LOCAL_PREDECESSOR_FIELDS_UNSUPPORTED");
                string release = Check.Text(previous, "release"); Check.That(Regex.IsMatch(release, "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$") && release != Check.Text(value, "release") && releases.Add(release), "LOCAL_PREDECESSOR_RELEASE_INVALID");
                Check.That(compatible.Contains(Check.Text(previous, "profile_schema")) && Check.Text(previous, "profile_schema") == Check.Text(profile, "schema"), "LOCAL_PREDECESSOR_PROFILE_INCOMPATIBLE"); Check.Digest(Check.Text(previous, "original_uninstaller_sha256"));
                var files = Check.Object(previous, "runtime_files"); Check.That(files.Count > 3 && files.ContainsKey("DARSHAN-Player.exe") && files.ContainsKey("resources/app.asar") && files.ContainsKey("resources/native/windows-cache-read-guard.exe") && files.Keys.Distinct(StringComparer.OrdinalIgnoreCase).Count() == files.Count, "LOCAL_COMPLETE_PREDECESSOR_RUNTIME_REQUIRED"); foreach (var file in files) { Check.That(!file.Key.Contains("\\") && !file.Key.StartsWith("/") && !file.Key.Split('/').Any(x => x.Length == 0 || x == "." || x == ".."), "LOCAL_RUNTIME_RELATIVE_PATH_INVALID"); Check.Digest(file.Value as string ?? ""); }
            }
            Check.That(!operations.Contains("update") || releases.Count > 0, "LOCAL_UPDATE_PREDECESSOR_REQUIRED");
            string[] cached = Strings(value, "fresh_cached_installers"); Check.That(cached.Length > 0 && cached.Length <= 16 && cached.Distinct(StringComparer.OrdinalIgnoreCase).Count() == cached.Length, "LOCAL_FRESH_CACHE_SET_INVALID");
            var transport = Check.Object(value, "transport_expectations"); Check.Fields(transport, "compatibility_generation maximum_age_seconds", "server_release_id", "LOCAL_TRANSPORT_FIELDS_UNSUPPORTED"); Check.That(Integer(transport, "compatibility_generation") >= 1 && Integer(transport, "maximum_age_seconds") >= 1 && Integer(transport, "maximum_age_seconds") <= 120 && (!transport.ContainsKey("server_release_id") || Check.Text(transport, "server_release_id").Length > 0), "LOCAL_TRANSPORT_EXPECTATIONS_INVALID");
        }
        internal static string ProfileRoot(Dictionary<string, object> policy, string site) {
            Check.That(new[] { "canonical-site-v1", "electron-userdata-v1" }.Contains(Check.Text(policy, "profile_layout")), "LOCAL_PROFILE_LAYOUT_UNSUPPORTED");
            return SafePath.Full(Check.Text(policy, "profile_layout") == "canonical-site-v1" ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\Sites", site) : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "darshan-player"));
        }
        internal static void RequireMutationLayout(Dictionary<string, object> policy) { Check.That(Check.Text(policy, "profile_layout") == "electron-userdata-v1", "LOCAL_TASK_ABSENT_SITE_PROFILE_LAUNCH_UNSUPPORTED_USE_INSPECT_LOCAL"); }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct NativeOsVersion { internal uint Size, Major, Minor, Build, Platform; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] internal string ServicePack; }
        [DllImport("ntdll.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] private static extern int RtlGetVersion(ref NativeOsVersion version);
        internal static Version ActualWindowsVersion() {
            Check.That(Environment.OSVersion.Platform == PlatformID.Win32NT, "WINDOWS_X64_REQUIRED");
            var value = new NativeOsVersion { Size = (uint)Marshal.SizeOf(typeof(NativeOsVersion)), Major = 0, Minor = 0, Build = 0, Platform = 0, ServicePack = "" };
            Check.That(RtlGetVersion(ref value) == 0 && value.Platform == 2 && value.Major <= Int32.MaxValue && value.Minor <= Int32.MaxValue && value.Build <= Int32.MaxValue, "LOCAL_NATIVE_OS_VERSION_UNAVAILABLE");
            return new Version((int)value.Major, (int)value.Minor, (int)value.Build, 0);
        }
        internal static void ValidateOsVersion(Dictionary<string, object> policy, Version current) {
            var selected = Check.Object(policy, "supported_os");
            Check.That(current != null && current >= Version.Parse(Check.Text(selected, "minimum_inclusive")) && current < Version.Parse(Check.Text(selected, "maximum_exclusive")), "LOCAL_OS_OUTSIDE_SIGNED_RELEASE_POLICY");
        }
        private static void RequireSupportedOs(Dictionary<string, object> policy) {
            var selected = Check.Object(policy, "supported_os"); Check.That(Environment.Is64BitOperatingSystem, "WINDOWS_X64_REQUIRED"); ValidateOsVersion(policy, ActualWindowsVersion());
            using (var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full")) Check.That(key != null && Convert.ToInt32(key.GetValue("Release", 0), CultureInfo.InvariantCulture) >= Integer(selected, "minimum_dotnet_release"), "LOCAL_DOTNET_OUTSIDE_SIGNED_RELEASE_POLICY");
        }
        private static void NoPlayers() { foreach (var process in System.Diagnostics.Process.GetProcessesByName("DARSHAN-Player").Concat(System.Diagnostics.Process.GetProcessesByName("windows-cache-read-guard"))) { process.Dispose(); throw new Blocked("LOCAL_INSPECTION_REQUIRES_PLAYER_CLOSED"); } }
        internal static void ValidatePairedJson(Dictionary<string, object> config, Dictionary<string, object> state) { ValidatePairedJson(config, state, "staging"); }
        internal static void ValidatePairedJson(Dictionary<string, object> config, Dictionary<string, object> state, string environment) {
            Check.That(new[] { "qa", "staging", "production" }.Contains(environment), "LOCAL_RELEASE_POLICY_ENVIRONMENT_INVALID"); string mode = environment == "qa" ? "qa" : "production";
            Check.That(!config.ContainsKey("player") && config.ContainsKey("apiBase") && config["apiBase"] is string && config.ContainsKey("wsUrl") && config["wsUrl"] is string, "LOCAL_PROFILE_CONFIGURATION_SCHEMA_UNSUPPORTED");
            Check.That(environment != "qa" || config.ContainsKey("runtime") || config.ContainsKey("runtimeMode"), "LOCAL_QA_RUNTIME_MODE_MUST_BE_EXPLICIT");
            if (config.ContainsKey("runtimeMode")) Check.That(Check.Text(config, "runtimeMode") == mode, "LOCAL_QA_PROFILE_NOT_ADMITTED"); if (config.ContainsKey("runtime")) Check.That(Check.Text(Check.Object(config, "runtime"), "mode") == mode, "LOCAL_QA_PROFILE_NOT_ADMITTED");
            string[] strings = "lifecycleState deviceId pairingCode pairingExpiresAt activePairingId pendingRenewalRequestId activePairingMode fingerprint lastSuccessfulPairingAt lastHeartbeatAt recoveryReason installInstanceId hardRecoveryDeadlineAt pairingRequestInDoubtAt lastDesiredSnapshotId lastDesiredDefaultMediaVersion lastDesiredEmergencyVersion lastDesiredStateAt lastRealtimeConnectedAt lastPairingValidationStatus lastPairingValidatedAt lastValidatedDeviceId".Split(' ');
            string[] numbers = "pairingGeneration lastObservedStateVersion lastAppliedStateVersion lastDesiredStateVersion lastDesiredCommandVersion lastDesiredDisplaySelectionVersion".Split(' ');
            string[] objects = "offlineDefaultReceipt playbackAuthority playbackRevocation duplicateIdentity lastValidatedServerIdentity".Split(' '); string[] arrays = { "recentCommands", "commandExecutions" };
            var allowed = new HashSet<string>(strings.Concat(numbers).Concat(objects).Concat(arrays), StringComparer.Ordinal);
            Check.That(state.Keys.All(allowed.Contains), "LOCAL_DEVICE_STATE_SCHEMA_UNSUPPORTED");
            foreach (var value in state) { if (value.Value == null) continue; if (strings.Contains(value.Key)) Check.That(value.Value is string, "LOCAL_DEVICE_STATE_STRING_REQUIRED"); else if (objects.Contains(value.Key)) Check.That(value.Value is Dictionary<string, object>, "LOCAL_DEVICE_STATE_OBJECT_REQUIRED"); else if (arrays.Contains(value.Key)) Check.That(value.Value is object[], "LOCAL_DEVICE_STATE_ARRAY_REQUIRED"); else { Check.That(value.Value is int || value.Value is long || value.Value is decimal || value.Value is double, "LOCAL_DEVICE_STATE_INTEGER_REQUIRED"); double number = Convert.ToDouble(value.Value, CultureInfo.InvariantCulture); Check.That(!Double.IsNaN(number) && !Double.IsInfinity(number) && number >= 0 && number <= 9007199254740991d && Math.Floor(number) == number, "LOCAL_DEVICE_STATE_INTEGER_REQUIRED"); } }
        }
        internal static void ValidateQaMarker(Dictionary<string, object> marker, string environment) { Check.That(environment == "qa", "LOCAL_QA_PROFILE_NOT_ADMITTED"); Check.Fields(marker, "purpose version", "", "LOCAL_QA_MARKER_SCHEMA_UNSUPPORTED"); Check.That(Check.Text(marker, "purpose") == "normal-qa-integration" && Object.Equals(marker["version"], 1), "LOCAL_QA_MARKER_SCHEMA_UNSUPPORTED"); }
        private static Dictionary<string, object> ProfileJson(string path) { SafePath.FileRequired(SafePath.Full(path)); Check.That(new FileInfo(path).Length <= 4 * 1024 * 1024, "LOCAL_PROFILE_JSON_TOO_LARGE"); return Json.Read(File.ReadAllBytes(path)); }
        private static string CachedInstaller() { return SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"darshan-player-updater\installer.exe")); }
        private static string CachedHash() { string path = CachedInstaller(); if (!File.Exists(path)) { Check.That(!Directory.Exists(path), "LOCAL_CACHED_INSTALLER_NOT_FILE"); return "ABSENT"; } SafePath.FileRequired(path); NativeWindowsActions.RequirePrivateOwner(Path.GetDirectoryName(path), WindowsIdentity.GetCurrent().User.Value); NativePreservation.RequireNoHardLinks(new[] { path }); return Check.HashFile(path); }
        private static Dictionary<string, object> Header(Intent intent, string asset, string hash, string program, string profile, string operation) {
            return new Dictionary<string, object> { { "schema_version", 1 }, { "kind", "LOCAL_FACTS_UNDER_SIGNED_RELEASE_POLICY" }, { "policy_asset", asset }, { "policy_sha256", hash }, { "binding", intent.Binding() }, { "operation", operation }, { "machine_name", Environment.MachineName }, { "os_version", Environment.OSVersion.Version.ToString() }, { "actual_os_version", ActualWindowsVersion().ToString() }, { "program_root", program }, { "profile_root", profile }, { "report_signed", false } };
        }
        internal static Dictionary<string, object> TaskObservation(string name, Dictionary<string, object> native) {
            var value = new Dictionary<string, object> { { "name", name }, { "enabled", native.ContainsKey("enabled") ? native["enabled"] : null }, { "native_record_sha256", CanonicalValue.Hash(native) } };
            if (!native.ContainsKey("xml")) return value;
            string xml = Check.Text(native, "xml"); value.Add("xml_sha256", Check.Hash(Encoding.UTF8.GetBytes(xml))); value.Add("security_sha256", Check.Hash(Encoding.UTF8.GetBytes(Check.Text(native, "security_sddl"))));
            try {
                Check.That(xml.Length <= 1024 * 1024, "LOCAL_TASK_XML_TOO_LARGE"); var document = new XmlDocument { XmlResolver = null };
                using (var reader = XmlReader.Create(new StringReader(xml), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 1024 * 1024 })) document.Load(reader);
                var namespaces = new XmlNamespaceManager(document.NameTable); namespaces.AddNamespace("t", "http://schemas.microsoft.com/windows/2004/02/mit/task");
                var actions = document.SelectNodes("/t:Task/t:Actions/*", namespaces); value.Add("action_count", actions.Count);
                value.Add("actions", actions.Cast<XmlNode>().Select(action => (object)new Dictionary<string, object> { { "kind", action.LocalName }, { "command_sha256", Check.Hash(Encoding.UTF8.GetBytes(action.SelectSingleNode("t:Command", namespaces) == null ? "" : action.SelectSingleNode("t:Command", namespaces).InnerText)) }, { "arguments_sha256", Check.Hash(Encoding.UTF8.GetBytes(action.SelectSingleNode("t:Arguments", namespaces) == null ? "" : action.SelectSingleNode("t:Arguments", namespaces).InnerText)) }, { "working_directory_sha256", Check.Hash(Encoding.UTF8.GetBytes(action.SelectSingleNode("t:WorkingDirectory", namespaces) == null ? "" : action.SelectSingleNode("t:WorkingDirectory", namespaces).InnerText)) } }).ToArray());
                value.Add("xml_read_status", "PARSED_NOT_ADMITTED");
            } catch (XmlException) { value.Add("xml_read_status", "UNSUPPORTED_XML_NOT_ADMITTED"); }
            return value;
        }
        internal static NativeLocalAdmission Collect(SignedPackage package, Intent intent, string siteFile, string windowsFile, string state, bool inspect, out Dictionary<string, object> observation) {
            var site = Json.Read(package.Read(siteFile)); var windows = Json.Read(package.Read(windowsFile)); var policy = ReadPolicy(package, site, windows); RequireSupportedOs(policy); NoPlayers();
            Check.That(Strings(policy, "allowed_operations").Contains(intent.Operation), "LOCAL_OPERATION_NOT_SIGNED");
            string program = SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\darshan-player")), profile = ProfileRoot(policy, intent.Site);
            string asset = Check.Text(windows, "local_admission_policy"); var facts = Header(intent, asset, package.Files[asset], program, profile, intent.Operation); observation = facts;
            string[] tasks = NativePreservation.DiscoverProductTasks(program, profile); facts.Add("product_tasks", tasks.Select(name => (object)TaskObservation(name, NativePreservation.ScheduledTask(name))).ToArray());
            string other = Check.Text(policy, "profile_layout") == "canonical-site-v1" ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "darshan-player") : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\Sites", intent.Site);
            Check.That(!Directory.Exists(other) || !Directory.EnumerateFileSystemEntries(other).Any(), "LOCAL_ALTERNATIVE_PROFILE_PRESENT_REQUIRES_INSPECTION");
            string cached = CachedHash(); facts.Add("original_cached_installer_sha256", cached); facts.Add("profile_layout", Check.Text(policy, "profile_layout"));
            if (intent.Operation == "fresh") {
                Check.That(!Directory.Exists(profile) && !File.Exists(profile) && !Directory.Exists(program) && !File.Exists(program), "LOCAL_FRESH_REQUIRES_ABSENT_PROFILE_AND_PROGRAM");
                string[] allowed = Strings(policy, "fresh_cached_installers").Select(x => x == "ABSENT" ? x : package.Files[x]).ToArray(); Check.That(allowed.Contains(cached), "LOCAL_FRESH_CACHE_NOT_APPROVED");
                var scope = NativeProfileAdoption.Scope(intent.Sid, intent.Site, intent.Environment, intent.Release, Check.Text(Check.Object(windows, "profile"), "schema"), program, profile, tasks, NativeWindowsActions.selectorNames); var native = NativePreservation.Capture(scope);
                foreach (var entry in native.Records.Values.Where(x => Check.Text(x, "area") == "registration")) Check.That(Object.Equals(Check.Object(entry, "details")["exists"], false), "LOCAL_FRESH_REQUIRES_ABSENT_PRODUCT_REGISTRATION");
                facts.Add("from_release", ""); facts.Add("adopt_profile", false); facts.Add("installed_record_sha256", "ABSENT"); facts.Add("native_report", new Dictionary<string, object> { { "mode", "EMPTY_NATIVE_SCOPE" }, { "native_discovery_sha256", native.Fingerprint() }, { "binding", scope.Binding } });
            } else {
                Check.That(Directory.Exists(profile) && Directory.Exists(program), "LOCAL_UPDATE_COMPLETE_PROFILE_AND_PROGRAM_REQUIRED");
                string qaMarker = Path.Combine(profile, ".darshan-normal-qa-test.json"); if (File.Exists(qaMarker) || Directory.Exists(qaMarker)) ValidateQaMarker(ProfileJson(qaMarker), intent.Environment);
                ValidatePairedJson(ProfileJson(Path.Combine(profile, "config.json")), ProfileJson(Path.Combine(profile, "device-state.json")), intent.Environment);
                var matches = new List<Dictionary<string, object>>();
                foreach (var previous in ((object[])policy["predecessors"]).Cast<Dictionary<string, object>>()) { try { OwnedPairedNsis.ValidateOrdinaryInstallation(program, Check.Object(previous, "runtime_files"), Check.Text(previous, "original_uninstaller_sha256")); if (cached == package.Files[Check.Text(previous, "retained_installer")]) matches.Add(previous); } catch (Blocked) { } }
                Check.That(matches.Count == 1, "LOCAL_RUNTIME_REGISTRATION_OR_CACHE_NOT_ONE_APPROVED_PREDECESSOR"); var selected = matches[0]; intent.FromRelease = Check.Text(selected, "release");
                string marker = Path.Combine(profile, ".deployment-profile.json"), installed = Path.Combine(profile, ".deployment-installed.json"); bool marked = File.Exists(marker) || File.Exists(installed); Check.That(!marked || File.Exists(marker) && File.Exists(installed), "LOCAL_PARTIAL_PROFILE_MARKERS_PRESERVED");
                intent.AdoptProfile = !marked;
                if (marked) { var bound = ProfileJson(marker); var record = ProfileJson(installed); Check.Fields(bound, "sid site environment schema release", "transaction_id", "LOCAL_PROFILE_MARKER_SCHEMA_UNSUPPORTED"); Check.Fields(record, "schema_version scope sid site environment schema program_root profile_root release full_installer_sha256 device_id_sha256 certificate_der_sha256", "native_discovery_sha256 launch_security_sha256 readiness playback manifest_sha256 launch_transaction_id launch_site_descriptor launch_windows_descriptor", "LOCAL_INSTALLED_RECORD_SCHEMA_UNSUPPORTED"); Check.That(Object.Equals(record["schema_version"], 1), "LOCAL_INSTALLED_RECORD_VERSION_UNSUPPORTED"); foreach (var pair in new[] { new[] { "sid", intent.Sid }, new[] { "site", intent.Site }, new[] { "environment", intent.Environment }, new[] { "release", intent.FromRelease }, new[] { "schema", Check.Text(selected, "profile_schema") } }) Check.That(Check.Text(bound, pair[0]) == pair[1] && Check.Text(record, pair[0]) == pair[1], "LOCAL_EXISTING_PROFILE_BINDING_UNKNOWN"); Check.That(Check.Text(record, "scope") == "SIGNED_ADOPTED_NSIS_PAIR" && Check.Text(record, "program_root") == program && Check.Text(record, "profile_root") == profile && Check.Text(record, "full_installer_sha256") == package.Files[Check.Text(selected, "retained_installer")], "LOCAL_INSTALLED_RECORD_NOT_APPROVED_PREDECESSOR"); }
                var scope = NativeProfileAdoption.Scope(intent.Sid, intent.Site, intent.Environment, intent.FromRelease, Check.Text(selected, "profile_schema"), program, profile, tasks, NativeWindowsActions.selectorNames);
                var identity = PairedProfileIdentity.Read(profile); var native = NativePreservation.Capture(scope);
                var report = new Dictionary<string, object> { { "schema_version", 1 }, { "mode", "EXPLICIT_NATIVE_DISCOVERY" }, { "binding", scope.Binding }, { "full_installer_sha256", package.Files[Check.Text(selected, "retained_installer")] }, { "native_discovery_sha256", native.Fingerprint() }, { "launch_security_sha256", NativeLaunchSecurity.Projection(profile, true) }, { "identity", identity } };
                facts["binding"] = intent.Binding(); facts.Add("from_release", intent.FromRelease); facts.Add("adopt_profile", intent.AdoptProfile); facts.Add("installed_record_sha256", marked ? Check.HashFile(installed) : "ABSENT"); facts.Add("native_report", report);
            }
            NoPlayers(); Check.That(inspect || tasks.Length == 0, "LOCAL_ENABLED_OR_CUSTOM_PRODUCT_TASK_UNSUPPORTED_USE_INSPECT_LOCAL");
            if (!inspect) RequireMutationLayout(policy);
            return new NativeLocalAdmission(policy, asset, package.Files[asset], facts);
        }
        internal static NativeLocalAdmission Load(SignedPackage package, Intent intent, string siteFile, string windowsFile, string state, string operation) {
            NativeWindowsActions.RequirePrivateOwner(state, intent.Sid); string path = SafePath.Full(Path.Combine(state, "local-admission.json")); SafePath.FileRequired(path); NativePreservation.RequireNoHardLinks(new[] { path });
            var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            try { Check.That(stream.Length > 0 && stream.Length <= 4 * 1024 * 1024, "LOCAL_ADMISSION_RECORD_SIZE_INVALID"); byte[] bytes; using (var memory = new MemoryStream()) { stream.CopyTo(memory); bytes = memory.ToArray(); }
                var facts = Json.Read(bytes); var windows = Json.Read(package.Read(windowsFile)); var policy = ReadPolicy(package, Json.Read(package.Read(siteFile)), windows); RequireSupportedOs(policy);
                Check.Fields(facts, "schema_version kind policy_asset policy_sha256 binding operation machine_name os_version actual_os_version program_root profile_root report_signed product_tasks original_cached_installer_sha256 profile_layout from_release adopt_profile installed_record_sha256 native_report", "", "LOCAL_ADMISSION_RECORD_FIELDS_UNSUPPORTED");
                Check.That(Object.Equals(facts["schema_version"], 1) && Check.Text(facts, "kind") == "LOCAL_FACTS_UNDER_SIGNED_RELEASE_POLICY" && Object.Equals(facts["report_signed"], false) && Check.Text(facts, "operation") == operation && Strings(policy, "allowed_operations").Contains(operation) && Check.Text(facts, "policy_asset") == Check.Text(windows, "local_admission_policy") && Check.Text(facts, "policy_sha256") == package.Files[Check.Text(windows, "local_admission_policy")] && facts["adopt_profile"] is bool, "LOCAL_ADMISSION_RECORD_POLICY_MISMATCH");
                intent.AdoptProfile = Object.Equals(facts["adopt_profile"], true); intent.FromRelease = Check.Text(facts, "from_release"); Check.That(CanonicalValue.Text(Check.Object(facts, "binding")) == CanonicalValue.Text(intent.Binding()), "LOCAL_ADMISSION_RECORD_CONTEXT_MISMATCH");
                using (var journal = new Journal(Path.Combine(state, "journal.jsonl"), intent.Binding(), true)) RequireReceipt(journal, Check.Hash(bytes), Check.Text(facts, "policy_asset"), Check.Text(facts, "policy_sha256"));
                var admission = new NativeLocalAdmission(policy, Check.Text(facts, "policy_asset"), Check.Text(facts, "policy_sha256"), facts); admission.factsLock = stream; return admission;
            } catch { stream.Dispose(); throw; }
        }
        private static void RequireReceipt(Journal journal, string hash, string asset, string policyHash) { var found = journal.Events.Where(x => Check.Text(x, "kind") == "local-admission").ToArray(); Check.That(found.Length == 1, "LOCAL_ADMISSION_JOURNAL_PROVENANCE_REQUIRED"); var data = Check.Object(found[0], "data"); Check.Fields(data, "facts_sha256 policy_asset policy_sha256", "", "LOCAL_ADMISSION_JOURNAL_FIELDS_UNSUPPORTED"); Check.That(Check.Text(data, "facts_sha256") == hash && Check.Text(data, "policy_asset") == asset && Check.Text(data, "policy_sha256") == policyHash, "LOCAL_ADMISSION_JOURNAL_HASH_MISMATCH"); }
        internal void Persist(string state, Journal journal) { string path = Path.Combine(state, "local-admission.json"); if (factsLock == null) { Check.That(!File.Exists(path), "ORPHAN_LOCAL_ADMISSION_REQUIRES_INSPECTION"); NativeWindowsActions.WriteNew(path, Json.Bytes(facts)); factsLock = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read); journal.Append("local-admission", new { facts_sha256 = Check.HashFile(path), policy_asset = policyAsset, policy_sha256 = policyHash }); } RequireReceipt(journal, Check.HashFile(path), policyAsset, policyHash); }
        internal Dictionary<string, object> Plan(SignedPackage package, Intent intent, string program, string profile, string schema) {
            Check.That(package.Files.ContainsKey(policyAsset) && package.Files[policyAsset] == policyHash && Check.Text(facts, "machine_name") == Environment.MachineName && Check.Text(facts, "program_root") == program && Check.Text(facts, "profile_root") == profile && Check.Text(facts, "profile_layout") == Check.Text(policy, "profile_layout") && CanonicalValue.Text(Check.Object(facts, "binding")) == CanonicalValue.Text(intent.Binding()), "LOCAL_ADMISSION_NATIVE_CONTEXT_CHANGED"); RequireSupportedOs(policy);
            Check.That(!NativePreservation.DiscoverProductTasks(program, profile).Any(), "LOCAL_PRODUCT_TASK_UNSUPPORTED_USE_INSPECT_LOCAL");
            RequireMutationLayout(policy);
            var plan = new Dictionary<string, object> { { "schema_version", 3 }, { "driver", "owned-user-nsis-v2" }, { "operation", OriginalOperation }, { "sid", intent.Sid }, { "site", intent.Site }, { "environment", intent.Environment }, { "target_machine", Environment.MachineName }, { "os_version", Environment.OSVersion.Version.ToString() }, { "to_release", intent.Release }, { "profile_schema", schema }, { "profile_compatibility", "PRESERVE_WITHOUT_MIGRATION" }, { "program_root", program }, { "profile_root", profile }, { "candidate_installer_sha256", "" }, { "candidate_uninstaller", Check.Text(policy, "candidate_uninstaller") }, { "original_cached_installer_sha256", Check.Text(facts, "original_cached_installer_sha256") }, { "preserved_tasks", new object[0] }, { "managed_tasks", new object[0] }, { "transport_expectations", Check.Object(policy, "transport_expectations") } };
            if (OriginalOperation == "update") { var previous = ((object[])policy["predecessors"]).Cast<Dictionary<string, object>>().Single(x => Check.Text(x, "release") == FromRelease); plan.Add("from_release", FromRelease); plan.Add("retained_installer", Check.Text(previous, "retained_installer")); plan.Add("runtime_files", Check.Object(previous, "runtime_files")); plan.Add("original_uninstaller_sha256", Check.Text(previous, "original_uninstaller_sha256")); plan.Add("profile_preservation", "RETAIN_ORIGINAL_NATIVE_PROFILE"); if (!AdoptProfile) plan.Add("installed_record_sha256", Check.Text(facts, "installed_record_sha256")); }
            return plan;
        }
        internal void VerifyOriginalObservation(NativePreservationScope scope) { Check.That(NativePreservation.Capture(scope).Fingerprint() == Check.Text(Report, "native_discovery_sha256"), "LOCAL_NATIVE_FACTS_CHANGED_BEFORE_BASELINE"); }
        public void Dispose() { if (factsLock != null) { factsLock.Dispose(); factsLock = null; } }
    }

    internal static class NativeLocalRelease {
        private static void WriteInspection(string output, Dictionary<string, object> observation, string status, string reason) {
            NativeWindowsActions.PrivateDirectory(output, WindowsIdentity.GetCurrent().User.Value);
            var report = new Dictionary<string, object> { { "schema_version", 1 }, { "kind", "READ_ONLY_LOCAL_RELEASE_OBSERVATION" }, { "status", status }, { "reason", reason }, { "application_effects", "NONE" }, { "report_signed", false }, { "observation", observation ?? new Dictionary<string, object>() } };
            string path = Path.Combine(output, "local-facts.json"); NativeWindowsActions.WriteNew(path, Json.Bytes(report));
            Console.WriteLine(Json.String(new { status = status, scope = "READ_ONLY_LOCAL_RELEASE_OBSERVATION", reason = reason, report_path = path, report_sha256 = Check.HashFile(path), application_effects = "NONE", report_signed = false }));
        }
        internal static int Run(string[] args, bool inspect) {
            string output = null, stateDirectory = null, transactionId = null; bool lifecycleEntered = false, outputApproved = false; Dictionary<string, object> observed = null;
            try {
                var options = new Dictionary<string, string>(StringComparer.Ordinal); bool execute = false, resume = false, recover = false;
                string[] names = { "--operation", "--package", "--manifest-sha256", "--site-descriptor", "--windows-descriptor", "--transaction-id", "--authorization-ref" };
                for (int i = 0; i < args.Length; i++) {
                    if (args[i] == "--execute") { Check.That(!execute, "DUPLICATE_LOCAL_OPTION"); execute = true; continue; }
                    if (args[i] == "--resume") { Check.That(!resume && !recover, "AMBIGUOUS_LOCAL_CONTINUATION"); resume = true; continue; }
                    if (args[i] == "--recover") { Check.That(!recover && !resume, "AMBIGUOUS_LOCAL_CONTINUATION"); recover = true; continue; }
                    Check.That(names.Contains(args[i]) && i + 1 < args.Length && !options.ContainsKey(args[i]), "LOCAL_RELEASE_ARGUMENTS_INVALID"); options.Add(args[i], args[++i]);
                }
                foreach (string name in names.Take(5)) Check.That(options.ContainsKey(name), "LOCAL_RELEASE_REQUIRED_" + name);
                string original = options["--operation"]; Check.That(original == "fresh" || original == "update", "LOCAL_EXPLICIT_FRESH_OR_UPDATE_REQUIRED");
                Check.That(!inspect || !execute && !resume && !recover, "INSPECT_LOCAL_IS_READ_ONLY"); Check.That(!resume && !recover || options.ContainsKey("--transaction-id"), "LOCAL_CONTINUATION_TRANSACTION_REQUIRED");
                string sid = WindowsIdentity.GetCurrent().User.Value;
                using (var coordinator = new UserCoordinator(sid)) using (var package = new SignedPackage(options["--package"], options["--manifest-sha256"])) {
                    var site = Json.Read(package.Read(options["--site-descriptor"]));
                    string id = options.ContainsKey("--transaction-id") ? options["--transaction-id"] : "local-" + Guid.NewGuid().ToString("N").Substring(0, 12);
                    var intent = new Intent { Operation = recover ? "recover" : resume ? "resume" : original, TransactionId = id, Sid = sid, ManifestHash = package.ManifestHash, Site = Check.Text(site, "site"), Environment = Check.Text(site, "environment"), Release = Check.Text(site, "release") }; intent.Validate();
                    if (options.ContainsKey("--authorization-ref")) intent.AuthorizationRef = options["--authorization-ref"];
                    string state = SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\Deployment", intent.Site, intent.Environment, id));
                    stateDirectory = state; transactionId = id;
                    output = SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"DARSHAN\Inspections", intent.Site, intent.Environment, "local-" + Guid.NewGuid().ToString("N")));
                    Check.That(SafePath.Disjoint(output, package.Root), "LOCAL_INSPECTION_OUTPUT_OVERLAPS_PACKAGE");
                    var localPolicy = NativeLocalAdmission.ReadPolicy(package, site, Json.Read(package.Read(options["--windows-descriptor"])));
                    string fixedProgram = SafePath.Full(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\darshan-player")), fixedProfile = NativeLocalAdmission.ProfileRoot(localPolicy, intent.Site);
                    Check.That(SafePath.Disjoint(output, fixedProgram) && SafePath.Disjoint(output, fixedProfile), "LOCAL_INSPECTION_OUTPUT_OVERLAPS_APPLICATION"); outputApproved = true;
                    NativeLocalAdmission admission;
                    if (!inspect && Directory.Exists(state)) admission = NativeLocalAdmission.Load(package, intent, options["--site-descriptor"], options["--windows-descriptor"], state, original);
                    else { Check.That(!resume && !recover && !File.Exists(state), "LOCAL_EXISTING_TRANSACTION_REQUIRES_BOUND_ADMISSION"); intent.Operation = original; admission = NativeLocalAdmission.Collect(package, intent, options["--site-descriptor"], options["--windows-descriptor"], state, inspect, out observed); intent.Operation = inspect ? "verify" : original; }
                    using (admission) {
                        var actions = new NativeWindowsActions(package, intent, options["--site-descriptor"], options["--windows-descriptor"], state, null, inspect, admission); actions.Preflight();
                        Check.That(SafePath.Disjoint(output, actions.ProgramRoot) && SafePath.Disjoint(output, actions.ProfileRoot), "LOCAL_INSPECTION_OUTPUT_OVERLAPS_APPLICATION");
                        if (inspect) { WriteInspection(output, observed, "COLLECTED_NOT_SIGNED_AUTHORITY", ""); return 0; }
                        lifecycleEntered = true;
                        return DeployPlayer.ExecuteVerified(package, intent, options["--site-descriptor"], options["--windows-descriptor"], state, execute, admission);
                    }
                }
            } catch (Exception error) {
                string reason = error is Blocked ? error.Message : "LOCAL_NATIVE_INSPECTION_FAILED";
                if (lifecycleEntered) Console.WriteLine(Json.String(new { status = "BLOCKED", reason = error is Blocked ? error.Message : "NATIVE_HELPER_ERROR", application_effects = "MAY_HAVE_STARTED_REQUIRES_RECONCILIATION", transaction_id = transactionId, state_directory = stateDirectory, report_signed = false }));
                else if (outputApproved) { try { WriteInspection(output, observed, "BLOCKED", reason); } catch { Console.WriteLine(Json.String(new { status = "BLOCKED", reason = reason, application_effects = "NONE", report_signed = false })); } }
                else Console.WriteLine(Json.String(new { status = "BLOCKED", reason = reason, application_effects = "NONE", report_signed = false }));
                return 20;
            }
        }
    }
}
