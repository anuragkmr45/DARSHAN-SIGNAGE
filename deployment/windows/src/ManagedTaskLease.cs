// Exact suspension/restoration of explicitly signed normal-user task definitions.
// Read-only preserved tasks need no write authority; only this bounded list changes.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
namespace Darshan.Deployment {
    internal sealed class ManagedTaskLease {
        private readonly string state, sid;
        private readonly Dictionary<string, object>[] plans;
        private readonly SignedPackage package;
        private string Root { get { return Path.Combine(state, "task-leases"); } }
        internal ManagedTaskLease(string state, string sid, SignedPackage package, object[] source) {
            this.state = SafePath.Full(state); this.sid = sid; this.package = package;
            Check.That(source != null && source.Length <= 32 && source.All(x => x is Dictionary<string, object>), "MANAGED_TASK_PLAN_ARRAY_REQUIRED"); plans = source.Cast<Dictionary<string, object>>().ToArray();
            foreach (var plan in plans) { Check.Fields(plan, "name xml_sha256 security_sha256 action_asset arguments_sha256", "", "MANAGED_TASK_PLAN_FIELDS_UNSUPPORTED"); foreach (string key in new[] { "xml_sha256", "security_sha256", "arguments_sha256" }) Check.Digest(Check.Text(plan, key)); Check.That(Check.Text(plan, "name").StartsWith("\\", StringComparison.Ordinal) && !Check.Text(plan, "name").Contains(".."), "ABSOLUTE_MANAGED_TASK_NAME_REQUIRED"); package.VerifyAsset(Check.Text(plan, "action_asset")); }
            Check.That(plans.Select(x => Check.Text(x, "name")).Distinct(StringComparer.OrdinalIgnoreCase).Count() == plans.Length, "DUPLICATE_MANAGED_TASK");
        }
        internal string[] Names { get { return plans.Select(x => Check.Text(x, "name")).ToArray(); } }
        private static dynamic Task(string name) { dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service")); service.Connect(); int slash = name.LastIndexOf('\\'); return service.GetFolder(slash == 0 ? "\\" : name.Substring(0, slash)).GetTask(name.Substring(slash + 1)); }
        private static string TextHash(string text) { return Check.Hash(Encoding.UTF8.GetBytes(text)); }
        private static string WithoutEnabled(string xml) {
            var document = new XmlDocument { XmlResolver = null }; using (var reader = XmlReader.Create(new StringReader(xml), new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null })) document.Load(reader);
            var namespaces = new XmlNamespaceManager(document.NameTable); namespaces.AddNamespace("t", "http://schemas.microsoft.com/windows/2004/02/mit/task"); XmlNodeList nodes = document.SelectNodes("/t:Task/t:Settings/t:Enabled", namespaces); Check.That(nodes.Count <= 1, "MANAGED_TASK_ENABLED_XML_AMBIGUOUS");
            int begin = xml.IndexOf("  <Settings>\r\n", StringComparison.Ordinal), end = xml.IndexOf("  </Settings>", StringComparison.Ordinal); Check.That(begin >= 0 && end > begin, "MANAGED_TASK_NATIVE_XML_FORMAT_REQUIRED"); string settings = xml.Substring(begin, end - begin); var enabled = new Regex(@"(?m)^    <Enabled>(true|false)</Enabled>\r?$\n?"); var matches = enabled.Matches(settings); Check.That(matches.Count == nodes.Count, "MANAGED_TASK_ENABLED_XML_FORMAT_REQUIRED");
            return xml.Substring(0, begin) + enabled.Replace(settings, "") + xml.Substring(end);
        }
        private static string PrincipalSid(string value) { return value.StartsWith("S-1-", StringComparison.Ordinal) ? value : ((SecurityIdentifier)new NTAccount(value).Translate(typeof(SecurityIdentifier))).Value; }
        private void RequireTaskAuthority(Dictionary<string, object> plan, dynamic task) {
            string name = Check.Text(plan, "name"); Check.That(((string)task.Path).Equals(name, StringComparison.OrdinalIgnoreCase), "MANAGED_TASK_PATH_MISMATCH");
            string sddl = task.GetSecurityDescriptor(7); var security = new RawSecurityDescriptor(sddl); Check.That(security.Owner != null && security.Owner.Value == sid, "MANAGED_TASK_NORMAL_USER_OWNER_REQUIRED");
            dynamic definition = task.Definition; Check.That(PrincipalSid((string)definition.Principal.UserId) == sid && (int)definition.Principal.RunLevel == 0 && (int)definition.Principal.LogonType == 3, "MANAGED_TASK_LIMITED_INTERACTIVE_PRINCIPAL_REQUIRED");
            Check.That((int)definition.Actions.Count == 1 && (int)definition.Actions.Item(1).Type == 0, "MANAGED_TASK_SINGLE_NATIVE_ACTION_REQUIRED"); dynamic action = definition.Actions.Item(1); string image = SafePath.Full((string)action.Path);
            Check.That(Path.GetExtension(image).Equals(".exe", StringComparison.OrdinalIgnoreCase) && image.StartsWith(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) + "\\", StringComparison.OrdinalIgnoreCase), "MANAGED_TASK_OWNED_NATIVE_IMAGE_REQUIRED");
            NativeWindowsActions.RequirePrivateOwner(Path.GetDirectoryName(image), sid); Check.That(Check.HashFile(image) == package.Files[Check.Text(plan, "action_asset")] && TextHash((string)action.Arguments) == Check.Text(plan, "arguments_sha256"), "MANAGED_TASK_ACTION_PIN_MISMATCH");
            Check.That(TextHash(sddl) == Check.Text(plan, "security_sha256"), "MANAGED_TASK_SECURITY_CHANGED");
        }
        private string Record(int index) { return Path.Combine(Root, index.ToString("D3", CultureInfo.InvariantCulture) + ".json"); }
        internal void Preflight() {
            for (int i = 0; i < plans.Length; i++) { var plan = plans[i]; dynamic task = Task(Check.Text(plan, "name")); RequireTaskAuthority(plan, task);
                if (!File.Exists(Record(i))) Check.That(TextHash((string)task.Xml) == Check.Text(plan, "xml_sha256"), "MANAGED_TASK_XML_NOT_IN_SIGNED_PLAN");
                else RequireObservedState(plan, task, Json.Read(File.ReadAllBytes(Record(i))));
            }
        }
        internal static Dictionary<string, string> CanonicalLaunchArguments(string arguments) {
            Check.That(arguments != null && !arguments.Any(c => c == '\0' || c == '\r' || c == '\n' || c == '%'), "MANAGED_TASK_CANONICAL_LAUNCH_ARGUMENTS_REQUIRED");
            var match = Regex.Match(arguments, @"^--managed-launch --package (?<package>""[^""]+""|[^\s""]+) --manifest-sha256-file (?<digest>""[^""]+""|[^\s""]+) --site-descriptor (?<site>[^\s""]+) --windows-descriptor (?<windows>[^\s""]+)$");
            Check.That(match.Success, "MANAGED_TASK_CANONICAL_LAUNCH_ARGUMENTS_REQUIRED"); var result = new Dictionary<string, string>();
            foreach (string name in new[] { "package", "digest", "site", "windows" }) { string value = match.Groups[name].Value; result.Add(name, value.StartsWith("\"", StringComparison.Ordinal) ? value.Substring(1, value.Length - 2) : value); } return result;
        }
        internal void RequireSuccessorResolution(string siteFile, string windowsFile, string site, string environment, string program, string profile, Dictionary<string, object> expectedBinding) {
            Preflight();
            foreach (var plan in plans) {
                string name = Check.Text(plan, "name"); dynamic task = Task(name); RequireTaskAuthority(plan, task); var options = CanonicalLaunchArguments((string)task.Definition.Actions.Item(1).Arguments);
                string digestPath = SafePath.Full(options["digest"]); SafePath.FileRequired(digestPath); NativeWindowsActions.RequirePrivateOwner(Path.GetDirectoryName(digestPath), sid); NativePreservation.RequireNoHardLinks(new[] { digestPath });
                using (var held = new FileStream(digestPath, FileMode.Open, FileAccess.Read, FileShare.Read)) { Check.That(held.Length > 0 && held.Length <= 128, "MANAGED_TASK_BOOTSTRAP_DIGEST_SIZE_UNSUPPORTED");
                    string digest; using (var memory = new MemoryStream()) { held.CopyTo(memory); digest = Check.Digest(new UTF8Encoding(false, true).GetString(memory.ToArray()).Trim()); }
                    using (var bootstrap = new SignedPackage(options["package"], digest)) ManagedLaunchResolver.RequireSuccessorBootstrap(bootstrap, options["site"], options["windows"], package, siteFile, windowsFile, sid, site, environment, program, profile, name, package.Files[Check.Text(plan, "action_asset")], expectedBinding);
                }
            }
        }
        internal void RequireLaunchAllowed(string name) {
            var plan = plans.SingleOrDefault(x => Check.Text(x, "name").Equals(name, StringComparison.OrdinalIgnoreCase)); Check.That(plan != null, "MANAGED_LAUNCH_TASK_NOT_SIGNED"); dynamic task = Task(name); RequireTaskAuthority(plan, task); Check.That((bool)task.Enabled && TextHash((string)task.Xml) == Check.Text(plan, "xml_sha256"), "MANAGED_LAUNCH_TASK_NOT_ORIGINAL_ENABLED");
        }
        internal void Prepare() {
            NativeWindowsActions.PrivateDirectory(Root, sid); Preflight();
            for (int i = 0; i < plans.Length; i++) { if (File.Exists(Record(i))) continue; var plan = plans[i]; dynamic task = Task(Check.Text(plan, "name")); string original = task.Xml; bool originalEnabled = task.Enabled; string withoutEnabled = WithoutEnabled(original);
                NativeWindowsActions.WriteNew(Record(i), Json.Bytes(new { schema_version = 1, state_root = state, sid = sid, name = Check.Text(plan, "name"), original_xml = original, original_xml_sha256 = TextHash(original), original_enabled = originalEnabled, security_sddl = (string)task.GetSecurityDescriptor(7), xml_without_enabled_sha256 = TextHash(withoutEnabled), action_asset_sha256 = package.Files[Check.Text(plan, "action_asset")], arguments_sha256 = Check.Text(plan, "arguments_sha256") }));
            }
        }
        private void RequireObservedState(Dictionary<string, object> plan, dynamic task, Dictionary<string, object> record) {
            Check.That(Check.Text(record, "state_root") == state && Check.Text(record, "sid") == sid && Check.Text(record, "name") == Check.Text(plan, "name") && Check.Text(record, "original_xml_sha256") == Check.Text(plan, "xml_sha256") && TextHash(Check.Text(record, "original_xml")) == Check.Text(record, "original_xml_sha256") && TextHash(WithoutEnabled(Check.Text(record, "original_xml"))) == Check.Text(record, "xml_without_enabled_sha256") && Check.Text(record, "arguments_sha256") == Check.Text(plan, "arguments_sha256") && Check.Text(record, "action_asset_sha256") == package.Files[Check.Text(plan, "action_asset")], "MANAGED_TASK_LEASE_BINDING_MISMATCH");
            string hash = TextHash((string)task.Xml); Check.That(hash == Check.Text(record, "original_xml_sha256") || (!(bool)task.Enabled && TextHash(WithoutEnabled((string)task.Xml)) == Check.Text(record, "xml_without_enabled_sha256")), "MANAGED_TASK_XML_DRIFT_PRESERVED");
            Check.That((string)task.GetSecurityDescriptor(7) == Check.Text(record, "security_sddl"), "MANAGED_TASK_SECURITY_DRIFT_PRESERVED");
        }
        internal void Suspend() {
            Prepare();
            for (int i = 0; i < plans.Length; i++) { var plan = plans[i]; var record = Json.Read(File.ReadAllBytes(Record(i))); dynamic task = Task(Check.Text(plan, "name")); RequireTaskAuthority(plan, task); RequireObservedState(plan, task, record); string intent = Path.Combine(Root, i.ToString("D3") + "-suspend-intent.json");
                if (!File.Exists(intent)) NativeWindowsActions.WriteNew(intent, Json.Bytes(new { lease_sha256 = Check.HashFile(Record(i)), effect = "DISABLE_OWNED_TASK" }));
                if ((bool)task.Enabled) task.Enabled = false; task = Task(Check.Text(plan, "name")); RequireObservedState(plan, task, record); Check.That(!(bool)task.Enabled && (int)task.State == 1 && (int)task.GetInstances(0).Count == 0, "MANAGED_TASK_ACTIVE_OR_DISABLE_UNPROVEN");
                string result = Path.Combine(Root, i.ToString("D3") + "-suspend-result.json"); if (!File.Exists(result)) NativeWindowsActions.WriteNew(result, Json.Bytes(new { intent_sha256 = Check.HashFile(intent), observed_xml_sha256 = TextHash((string)task.Xml), enabled = false }));
            }
        }
        internal void Restore() {
            for (int i = 0; i < plans.Length; i++) { Check.That(File.Exists(Record(i)), "MANAGED_TASK_LEASE_REQUIRED"); var plan = plans[i]; var record = Json.Read(File.ReadAllBytes(Record(i))); dynamic task = Task(Check.Text(plan, "name")); RequireTaskAuthority(plan, task); RequireObservedState(plan, task, record);
                string intent = Path.Combine(Root, i.ToString("D3") + "-restore-intent.json"); if (!File.Exists(intent)) NativeWindowsActions.WriteNew(intent, Json.Bytes(new { lease_sha256 = Check.HashFile(Record(i)), expected_xml_sha256 = Check.Text(record, "original_xml_sha256") }));
                bool enabled = Object.Equals(record["original_enabled"], true); if ((bool)task.Enabled != enabled) task.Enabled = enabled;
                task = Task(Check.Text(plan, "name")); Check.That((bool)task.Enabled == enabled && TextHash((string)task.Xml) == Check.Text(record, "original_xml_sha256") && (string)task.GetSecurityDescriptor(7) == Check.Text(record, "security_sddl"), "MANAGED_TASK_EXACT_RESTORE_UNPROVEN");
                string result = Path.Combine(Root, i.ToString("D3") + "-restore-result.json"); if (!File.Exists(result)) NativeWindowsActions.WriteNew(result, Json.Bytes(new { intent_sha256 = Check.HashFile(intent), observed_xml_sha256 = TextHash((string)task.Xml), enabled = enabled, security_sha256 = TextHash((string)task.GetSecurityDescriptor(7)) }));
            }
        }
    }
}
