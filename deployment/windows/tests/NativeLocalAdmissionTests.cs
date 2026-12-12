// Release-policy parsing and native read-only compatibility checks only. No
// installer, Player, registry setter, task registration, or lifecycle is run.
// One private fake-auth file fixture checks explicit absence in the projection.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Principal;
using System.Text;
using Darshan.Deployment;

internal static class NativeLocalAdmissionTests {
    private static int count;
    private static readonly string Hash = new string('a', 64);
    private static void Pass(string name, Action body) { body(); count++; Console.WriteLine("PASS " + name); }
    private static void Denied(string name, string reason, Action body) { Pass(name, () => { try { body(); } catch (Blocked error) { Check.That(error.Message == reason, "WRONG_LOCAL_REFUSAL_" + error.Message); return; } throw new Exception("Expected refusal: " + name); }); }
    private static Dictionary<string, object> Site() { return new Dictionary<string, object> { { "site", "fixture" }, { "environment", "staging" }, { "release", "new" } }; }
    private static Dictionary<string, object> Profile() { return new Dictionary<string, object> { { "schema", "native-profile-v1" }, { "compatible_from_schemas", new object[] { "native-profile-v1" } } }; }
    private static Dictionary<string, object> Policy() {
        return new Dictionary<string, object> { { "schema_version", 1 }, { "kind", NativeLocalAdmission.Kind }, { "site", "fixture" }, { "environment", "staging" }, { "release", "new" }, { "driver", "owned-user-nsis-v2" }, { "profile_layout", "electron-userdata-v1" }, { "profile_schema_rule", "PAIRED_NATIVE_JSON_V1" }, { "allowed_operations", new object[] { "fresh", "update" } }, { "supported_os", new Dictionary<string, object> { { "minimum_inclusive", "10.0.19045" }, { "maximum_exclusive", "11.0" }, { "minimum_dotnet_release", 394802 } } }, { "predecessors", new object[] { new Dictionary<string, object> { { "release", "old" }, { "retained_installer", "windows/old-setup.exe" }, { "runtime_files", new Dictionary<string, object> { { "DARSHAN-Player.exe", Hash }, { "resources/app.asar", Hash }, { "resources/native/windows-cache-read-guard.exe", Hash }, { "chrome_100_percent.pak", Hash } } }, { "original_uninstaller_sha256", Hash }, { "profile_schema", "native-profile-v1" } } } }, { "candidate_uninstaller", "windows/uninstaller.exe" }, { "fresh_cached_installers", new object[] { "ABSENT" } }, { "transport_expectations", new Dictionary<string, object> { { "compatibility_generation", 1 }, { "maximum_age_seconds", 60 } } }, { "task_policy", "REQUIRE_PRODUCT_TASKS_ABSENT" } };
    }
    private static void Validate(Dictionary<string, object> policy) { NativeLocalAdmission.ValidatePolicy(policy, Site(), Profile()); }
    private static Dictionary<string, object> Prior(Dictionary<string, object> policy) { return (Dictionary<string, object>)((object[])policy["predecessors"])[0]; }
    private static string[] Arguments(string operation) { return new[] { "--operation", operation, "--package", "unused", "--manifest-sha256", Hash, "--site-descriptor", "unused-site", "--windows-descriptor", "unused-windows" }; }
    private static void CliDenied(string reason, string[] args, bool inspect = false) {
        var previous = Console.Out; var capture = new StringWriter(); int result;
        try { Console.SetOut(capture); result = NativeLocalRelease.Run(args, inspect); } finally { Console.SetOut(previous); }
        var reply = Json.Read(Encoding.UTF8.GetBytes(capture.ToString().Trim())); Check.That(result == 20 && Check.Text(reply, "reason") == reason && Check.Text(reply, "application_effects") == "NONE", "LOCAL_CLI_REJECTION_NOT_READ_ONLY_" + capture);
    }
    public static int Main(string[] args) {
        try {
            Check.That(args.Length <= 1, "LOCAL_POLICY_TEST_TAKES_NO_TARGET_INPUT");
            Pass("signed capabilities accept actual machine facts separately", () => Validate(Policy()));
            Pass("QA is an explicit signed administrative context", () => { var qa = Policy(); qa["environment"] = "qa"; var site = Site(); site["environment"] = "qa"; NativeLocalAdmission.ValidatePolicy(qa, site, Profile()); });
            var changed = Policy(); changed.Add("sid", "S-1-5-fixture"); Denied("policy cannot supply target SID", "LOCAL_RELEASE_POLICY_FIELDS_UNSUPPORTED", () => Validate(changed));
            changed = Policy(); changed["schema_version"] = true; var schema = changed; Denied("boolean protocol version refused", "LOCAL_RELEASE_POLICY_VERSION_UNSUPPORTED", () => Validate(schema));
            changed = Policy(); changed["task_policy"] = "IGNORE_TASKS"; var tasks = changed; Denied("task wildcard refused", "LOCAL_RELEASE_CAPABILITY_UNSUPPORTED", () => Validate(tasks));
            changed = Policy(); changed["allowed_operations"] = new object[] { "reset" }; var reset = changed; Denied("reset never inferred as fresh", "LOCAL_RELEASE_OPERATION_SET_INVALID", () => Validate(reset));
            changed = Policy(); changed["allowed_operations"] = new object[] { "fresh", "fresh" }; var duplicates = changed; Denied("duplicate operations refused", "LOCAL_RELEASE_OPERATION_SET_INVALID", () => Validate(duplicates));
            changed = Policy(); changed["predecessors"] = new object[0]; var empty = changed; Denied("update requires approved predecessor", "LOCAL_UPDATE_PREDECESSOR_REQUIRED", () => Validate(empty));
            changed = Policy(); Prior(changed)["profile_schema"] = "unknown"; var migration = changed; Denied("unknown profile schema refused", "LOCAL_PREDECESSOR_PROFILE_INCOMPATIBLE", () => Validate(migration));
            changed = Policy(); Check.Object(Prior(changed), "runtime_files").Remove("chrome_100_percent.pak"); var partial = changed; Denied("partial runtime map refused", "LOCAL_COMPLETE_PREDECESSOR_RUNTIME_REQUIRED", () => Validate(partial));
            changed = Policy(); Check.Object(Prior(changed), "runtime_files")["../escape"] = Hash; var escape = changed; Denied("runtime traversal refused", "LOCAL_RUNTIME_RELATIVE_PATH_INVALID", () => Validate(escape));
            changed = Policy(); Check.Object(Prior(changed), "runtime_files")["darshan-player.EXE"] = Hash; var runtimeAlias = changed; Denied("runtime case alias refused", "LOCAL_COMPLETE_PREDECESSOR_RUNTIME_REQUIRED", () => Validate(runtimeAlias));
            changed = Policy(); changed["predecessors"] = Enumerable.Range(0, 9).Select(x => (object)Prior(Policy())).ToArray(); var tooMany = changed; Denied("bounded predecessor set", "LOCAL_PREDECESSOR_SET_REQUIRED", () => Validate(tooMany));
            changed = Policy(); changed["fresh_cached_installers"] = new object[] { "windows/A.exe", "windows/a.exe" }; var alias = changed; Denied("cache aliases refused", "LOCAL_FRESH_CACHE_SET_INVALID", () => Validate(alias));
            changed = Policy(); changed["fresh_cached_installers"] = Enumerable.Range(0, 17).Select(x => (object)("windows/" + x + ".exe")).ToArray(); var cacheCap = changed; Denied("bounded cache set", "LOCAL_FRESH_CACHE_SET_INVALID", () => Validate(cacheCap));
            changed = Policy(); Check.Object(changed, "supported_os")["minimum_dotnet_release"] = 394802L; var osType = changed; Denied("OS integer exact type", "LOCAL_POLICY_INTEGER_REQUIRED_minimum_dotnet_release", () => Validate(osType));
            changed = Policy(); Check.Object(changed, "supported_os")["minimum_inclusive"] = "10.0.2147483648"; var version = changed; Denied("OS component overflow refused", "LOCAL_SUPPORTED_OS_POLICY_INVALID", () => Validate(version));
            changed = Policy(); Check.Object(changed, "supported_os")["maximum_exclusive"] = "10.0"; var order = changed; Denied("OS interval ordered", "LOCAL_SUPPORTED_OS_POLICY_INVALID", () => Validate(order));
            Pass("native Windows version satisfies approved OS interval", () => NativeLocalAdmission.ValidateOsVersion(Policy(), new Version(10, 0, 19045)));
            Denied("virtualized 6.2 cannot pass a Windows10 bound", "LOCAL_OS_OUTSIDE_SIGNED_RELEASE_POLICY", () => NativeLocalAdmission.ValidateOsVersion(Policy(), new Version(6, 2)));
            Pass("ordinary Electron layout admits mutation", () => NativeLocalAdmission.RequireMutationLayout(Policy()));
            changed = Policy(); changed["profile_layout"] = "canonical-site-v1"; var siteLayout = changed; Denied("task-absent site root cannot qualify ordinary shortcut startup", "LOCAL_TASK_ABSENT_SITE_PROFILE_LAUNCH_UNSUPPORTED_USE_INSPECT_LOCAL", () => NativeLocalAdmission.RequireMutationLayout(siteLayout));
            Pass("known paired native JSON accepted without fake schema field", () => NativeLocalAdmission.ValidatePairedJson(new Dictionary<string, object> { { "apiBase", "https://example.test" }, { "wsUrl", "wss://example.test/ws" }, { "runtime", new Dictionary<string, object> { { "mode", "production" } } } }, new Dictionary<string, object> { { "deviceId", "fixture" }, { "lastDesiredSnapshotId", null }, { "pairingGeneration", 1 }, { "offlineDefaultReceipt", new Dictionary<string, object>() } }));
            Denied("unknown device-state key refused", "LOCAL_DEVICE_STATE_SCHEMA_UNSUPPORTED", () => NativeLocalAdmission.ValidatePairedJson(new Dictionary<string, object> { { "apiBase", "https://example.test" }, { "wsUrl", "wss://example.test/ws" } }, new Dictionary<string, object> { { "schemaVersion", 99 } }));
            Denied("QA configuration refused", "LOCAL_QA_PROFILE_NOT_ADMITTED", () => NativeLocalAdmission.ValidatePairedJson(new Dictionary<string, object> { { "apiBase", "https://example.test" }, { "wsUrl", "wss://example.test/ws" }, { "runtimeMode", "qa" } }, new Dictionary<string, object>()));
            Pass("QA config admitted only with signed QA context", () => NativeLocalAdmission.ValidatePairedJson(new Dictionary<string, object> { { "apiBase", "https://example.test" }, { "wsUrl", "wss://example.test/ws" }, { "runtimeMode", "qa" } }, new Dictionary<string, object>(), "qa"));
            Denied("QA context cannot reinterpret production config", "LOCAL_QA_PROFILE_NOT_ADMITTED", () => NativeLocalAdmission.ValidatePairedJson(new Dictionary<string, object> { { "apiBase", "https://example.test" }, { "wsUrl", "wss://example.test/ws" }, { "runtimeMode", "production" } }, new Dictionary<string, object>(), "qa"));
            Denied("QA mode must be measured explicitly", "LOCAL_QA_RUNTIME_MODE_MUST_BE_EXPLICIT", () => NativeLocalAdmission.ValidatePairedJson(new Dictionary<string, object> { { "apiBase", "https://example.test" }, { "wsUrl", "wss://example.test/ws" } }, new Dictionary<string, object>(), "qa"));
            Pass("owned QA marker exact schema admitted in QA", () => NativeLocalAdmission.ValidateQaMarker(new Dictionary<string, object> { { "purpose", "normal-qa-integration" }, { "version", 1 } }, "qa"));
            Denied("QA marker cannot enter staging", "LOCAL_QA_PROFILE_NOT_ADMITTED", () => NativeLocalAdmission.ValidateQaMarker(new Dictionary<string, object> { { "purpose", "normal-qa-integration" }, { "version", 1 } }, "staging"));
            Denied("fractional authority generation refused", "LOCAL_DEVICE_STATE_INTEGER_REQUIRED", () => NativeLocalAdmission.ValidatePairedJson(new Dictionary<string, object> { { "apiBase", "https://example.test" }, { "wsUrl", "wss://example.test/ws" } }, new Dictionary<string, object> { { "pairingGeneration", 1.5 } }));
            Pass("task report retains hash closure without arguments or raw SDDL", () => { string secret = "PRIVATE_ARGUMENT_SENTINEL"; var report = NativeLocalAdmission.TaskObservation("\\fixture", new Dictionary<string, object> { { "enabled", true }, { "exists", true }, { "xml", "<Task xmlns='http://schemas.microsoft.com/windows/2004/02/mit/task'><Actions><Exec><Command>fixture.exe</Command><Arguments>" + secret + "</Arguments></Exec></Actions></Task>" }, { "security_sddl", "PRIVATE_SDDL_SENTINEL" } }); string text = Json.String(report); Check.That(!text.Contains(secret) && !text.Contains("PRIVATE_SDDL_SENTINEL") && Object.Equals(report["action_count"], 1), "TASK_OBSERVATION_LEAK_OR_COUNT"); });
            Pass("DTD task XML never resolved or admitted", () => { var report = NativeLocalAdmission.TaskObservation("\\fixture", new Dictionary<string, object> { { "enabled", true }, { "xml", "<!DOCTYPE Task [<!ENTITY x SYSTEM 'file:///never-read'>]><Task>&x;</Task>" }, { "security_sddl", "" } }); Check.That(Check.Text(report, "xml_read_status") == "UNSUPPORTED_XML_NOT_ADMITTED", "DTD_TASK_NOT_REFUSED"); });
            Pass("legacy constructor reflection ABI retained", () => Check.That(typeof(NativeWindowsActions).GetConstructor(new[] { typeof(SignedPackage), typeof(Intent), typeof(string), typeof(string), typeof(string), typeof(Journal), typeof(bool) }) != null, "LEGACY_NATIVE_CONSTRUCTOR_REMOVED"));
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), program = Path.Combine(local, "Programs", "darshan-player");
            Pass("legacy three preservation roots retained", () => OwnedFreshNsis.ValidatePreservedRootScope(program, new[] { Path.Combine(local, "DARSHAN", "Sites", "fixture"), Path.Combine(roaming, "darshan-player"), Path.Combine(local, "darshan-player-updater") }));
            Pass("Electron two roots require exact deduplicated canonical set", () => OwnedFreshNsis.ValidatePreservedRootScope(program, new[] { Path.Combine(roaming, "darshan-player"), Path.Combine(local, "darshan-player-updater") }));
            Denied("arbitrary two-root preservation refused", "PRESERVED_ROOTS_OVERLAP_PROGRAM", () => OwnedFreshNsis.ValidatePreservedRootScope(program, new[] { Path.Combine(local, "unrelated-one"), Path.Combine(local, "unrelated-two") }));
            Pass("scope deduplicates actual ordinary Electron root", () => { var scope = NativeProfileAdoption.Scope(WindowsIdentity.GetCurrent().User.Value, "fixture", "staging", "old", "native-profile-v1", program, Path.Combine(roaming, "darshan-player"), new string[0], new string[0]); Check.That(scope.ProfileRoots.Length == 2, "ELECTRON_SCOPE_NOT_DEDUPLICATED"); });
            Pass("native version read uses real Windows kernel", () => Check.That(NativeLocalAdmission.ActualWindowsVersion().Major >= 6, "NATIVE_WINDOWS_VERSION_INVALID"));
            string projectionRoot = SafePath.Full(Path.Combine(Path.GetTempPath(), "darshan-local-security-" + Guid.NewGuid().ToString("N")));
            NativeWindowsActions.PrivateDirectory(projectionRoot, WindowsIdentity.GetCurrent().User.Value); NativeWindowsActions.PrivateDirectory(Path.Combine(projectionRoot, "certs"), WindowsIdentity.GetCurrent().User.Value);
            foreach (string name in new[] { "client.crt", "client.key", "ca.crt" }) NativeWindowsActions.WriteNew(Path.Combine(projectionRoot, "certs", name), Encoding.UTF8.GetBytes("FAKE_LOCAL_PROJECTION_" + name));
            NativeWindowsActions.WriteNew(Path.Combine(projectionRoot, "config.json"), Json.Bytes(new { runtimeMode = "qa", apiBase = "https://example.test", wsUrl = "wss://example.test/ws", deviceId = "10417d79-54f7-4f3b-ad19-4e3be2267157" }));
            NativeWindowsActions.WriteNew(Path.Combine(projectionRoot, "device-state.json"), Json.Bytes(new { deviceId = "10417d79-54f7-4f3b-ad19-4e3be2267157", fingerprint = "FAKE_TEST_SERIAL" }));
            string absentProjection = NativeLaunchSecurity.Projection(projectionRoot, true);
            Pass("local-only projection binds absent selected config", () => Check.That(absentProjection == NativeLaunchSecurity.Projection(projectionRoot, true), "ABSENT_SELECTED_PROJECTION_UNSTABLE"));
            Denied("legacy projection still requires selected config", "REGULAR_FILE_REQUIRED", () => NativeLaunchSecurity.Projection(projectionRoot));
            NativeWindowsActions.WriteNew(Path.Combine(projectionRoot, "site-config.json"), Json.Bytes(new { player = new { } }));
            Pass("later selected config presence changes local projection", () => Check.That(absentProjection != NativeLaunchSecurity.Projection(projectionRoot, true), "LATER_SELECTED_CONFIG_PRESENCE_IGNORED"));
            Pass("CLI missing operation refuses before target access", () => CliDenied("LOCAL_RELEASE_REQUIRED_--operation", new string[0]));
            Pass("CLI reset refuses before target access", () => CliDenied("LOCAL_EXPLICIT_FRESH_OR_UPDATE_REQUIRED", Arguments("reset")));
            Pass("read-only CLI cannot execute", () => CliDenied("INSPECT_LOCAL_IS_READ_ONLY", Arguments("fresh").Concat(new[] { "--execute" }).ToArray(), true));
            Pass("continuation requires exact transaction", () => CliDenied("LOCAL_CONTINUATION_TRANSACTION_REQUIRED", Arguments("update").Concat(new[] { "--resume" }).ToArray()));
            Console.WriteLine(Json.String(new { status = "PASS", scope = "TYPED_LOCAL_POLICY_AND_OWNED_FAKE_AUTH_PROJECTION_NOT_TARGET_ACCEPTANCE", tests = count, fake_projection_root = projectionRoot, fixture_retained = true, target_lifecycle_or_installer_effects = false })); return 0;
        } catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
