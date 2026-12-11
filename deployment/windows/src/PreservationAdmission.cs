// Pure, versioned preservation admission. No registry/profile/task writes and no
// effect authority. Native collectors/paired acceptance must still be qualified.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Principal;
using System.Text;

namespace Darshan.Deployment {
    internal static class CanonicalValue {
        internal static string Text(object value) {
            if (value == null) return "[\"null\"]";
            if (value is string) return "[\"string\"," + Json.String(value) + "]";
            if (value is bool) return "[\"boolean\"," + Json.String(value) + "]";
            if (value is byte[]) return "[\"binary\"," + Json.String(Convert.ToBase64String((byte[])value)) + "]";
            var map = value as IDictionary<string, object>;
            if (map != null) return "[\"map\",[" + String.Join(",", map.Keys.OrderBy(x => x, StringComparer.Ordinal).Select(x => "[" + Json.String(x) + "," + Text(map[x]) + "]")) + "]]";
            // Raw integer widths/signedness are part of this comparison schema.
            foreach (var type in new[] { typeof(int), typeof(long), typeof(uint), typeof(ulong) })
                if (value.GetType() == type) return "[" + Json.String(type.FullName) + "," + Convert.ToString(value, CultureInfo.InvariantCulture) + "]";
            var sequence = value as IEnumerable;
            if (sequence != null) { var items = new List<string>(); foreach (object item in sequence) items.Add(Text(item)); return "[\"array\",[" + String.Join(",", items) + "]]"; }
            throw new Blocked("UNSUPPORTED_PRESERVATION_VALUE_TYPE");
        }
        internal static string Hash(object value) { return Check.Hash(Encoding.UTF8.GetBytes(Text(value))); }
    }

    internal sealed class PreservationSnapshot {
        internal static readonly string[] Areas = { "profile", "registration", "runtime", "shortcuts", "autostart", "environment" };
        internal readonly Dictionary<string, object> Binding;
        internal readonly Dictionary<string, Dictionary<string, object>> Records = new Dictionary<string, Dictionary<string, object>>(StringComparer.OrdinalIgnoreCase);
        internal readonly Dictionary<string, string[]> Scope;
        internal readonly Dictionary<string, bool> Complete;
        internal PreservationSnapshot(Dictionary<string, object> binding, Dictionary<string, string[]> scope, Dictionary<string, bool> complete) {
            Check.Fields(binding, "sid site environment release program_root profile_root profile_schema", "", "PRESERVATION_BINDING_FIELDS_UNSUPPORTED");
            foreach (string key in binding.Keys) Check.Text(binding, key);
            Check.That(new HashSet<string>(scope.Keys).SetEquals(Areas) && new HashSet<string>(complete.Keys).SetEquals(Areas), "PRESERVATION_COVERAGE_REQUIRED");
            Binding = binding; Scope = scope; Complete = complete;
            foreach (string area in Areas) {
                Check.That(scope[area] != null && scope[area].All(x => !String.IsNullOrEmpty(x)) && scope[area].Distinct(StringComparer.OrdinalIgnoreCase).Count() == scope[area].Length, "DUPLICATE_OR_INVALID_PRESERVATION_SCOPE");
            }
        }
        internal static string Key(string area, string id) { return area.ToLowerInvariant() + "|" + id.ToLowerInvariant(); }
        internal void Add(string area, string id, Dictionary<string, object> details) {
            Check.That(Areas.Contains(area) && Scope[area].Contains(id, StringComparer.OrdinalIgnoreCase), "UNDECLARED_PRESERVATION_RECORD");
            string key = Key(area, id); Check.That(!Records.ContainsKey(key), "DUPLICATE_PRESERVATION_IDENTITY");
            Check.That(details != null, "PRESERVATION_DETAILS_REQUIRED"); CanonicalValue.Text(details);
            Records.Add(key, new Dictionary<string, object> { { "area", area }, { "id", id }, { "details", details } });
        }
        internal void Validate() {
            foreach (string area in Areas) {
                Check.That(Complete[area], "INCOMPLETE_PRESERVATION_" + area.ToUpperInvariant());
                foreach (string id in Scope[area]) Check.That(Records.ContainsKey(Key(area, id)), "MISSING_PRESERVATION_RECORD");
            }
        }
        internal object Model() {
            var scope = new Dictionary<string, object>(); var complete = new Dictionary<string, object>();
            foreach (string area in Areas) { scope.Add(area, Scope[area].OrderBy(x => x, StringComparer.OrdinalIgnoreCase).ToArray()); complete.Add(area, Complete[area]); }
            return new Dictionary<string, object> { { "schema_version", 1 }, { "binding", Binding }, { "scope", scope }, { "complete", complete }, { "records", Records.OrderBy(x => x.Key, StringComparer.Ordinal).Select(x => x.Value).ToArray() } };
        }
        internal string Fingerprint() { Validate(); return CanonicalValue.Hash(Model()); }
        internal static string[] Compare(PreservationSnapshot before, PreservationSnapshot actual, IDictionary<string, Dictionary<string, object>> approvedReplacements) {
            before.Validate(); actual.Validate(); var changes = new List<string>();
            if (CanonicalValue.Text(before.Binding) != CanonicalValue.Text(actual.Binding)) changes.Add("binding");
            foreach (string area in Areas) if (!new HashSet<string>(before.Scope[area], StringComparer.OrdinalIgnoreCase).SetEquals(actual.Scope[area])) changes.Add("scope:" + area);
            foreach (var replacement in approvedReplacements) {
                Check.That(before.Records.ContainsKey(replacement.Key), "UNDECLARED_REPLACEMENT_RECORD");
                string area = Check.Text(before.Records[replacement.Key], "area");
                Check.That(area == "runtime" || area == "registration", "PROFILE_OR_LAUNCH_REPLACEMENT_UNSUPPORTED");
            }
            foreach (string key in before.Records.Keys.Union(actual.Records.Keys, StringComparer.OrdinalIgnoreCase).OrderBy(x => x, StringComparer.Ordinal)) {
                Dictionary<string, object> expected, observed, replacement;
                if (!before.Records.TryGetValue(key, out expected) || !actual.Records.TryGetValue(key, out observed)) { changes.Add(key); continue; }
                object wanted = approvedReplacements.TryGetValue(key, out replacement) ? replacement : Check.Object(expected, "details");
                if (CanonicalValue.Text(wanted) != CanonicalValue.Text(Check.Object(observed, "details"))) changes.Add(key);
            }
            return changes.ToArray();
        }
    }

    internal sealed class PairedRecoveryPlan {
        internal string Sid { get; set; }
        internal string Site { get; set; }
        internal string Environment { get; set; }
        internal string FromRelease { get; set; }
        internal string ToRelease { get; set; }
        internal string ProfileSchema { get; set; }
        internal string BaselineSha256 { get; set; }
        internal string InstalledFullInstallerSha256 { get; set; }
        internal string RetainedFullInstallerSha256 { get; set; }
        internal string CandidateFullInstallerSha256 { get; set; }
        internal string[] CompatibleProfileSchemas { get; set; }
        internal bool InstalledRegistrationObserved { get; set; }
        internal bool ProtectedInstalledRecordVerified { get; set; }
        internal bool ProfileMigrationRequired { get; set; }
        internal bool CustomRegistrationOrLaunchPolicy { get; set; }
        internal string TransactionStateRoot { get; set; }
    }
    internal static class PairedRecoveryAdmission {
        internal static Dictionary<string, object> Assess(PreservationSnapshot baseline, PreservationSnapshot current, PairedRecoveryPlan plan) {
            var blockers = new List<string>();
            try {
                Check.That(!String.IsNullOrEmpty(plan.TransactionStateRoot) && Directory.Exists(plan.TransactionStateRoot), "PROCESS_RECONCILIATION_REQUIRED");
                SafePath.Full(plan.TransactionStateRoot); NativeWindowsActions.RequirePrivateOwner(plan.TransactionStateRoot, WindowsIdentity.GetCurrent().User.Value);
                DurableNativeEffect.RequireAllTerminalOrUnstarted(plan.TransactionStateRoot);
            } catch (Blocked error) { blockers.Add(error.Message); }
            catch (Exception) { blockers.Add("PROCESS_RECONCILIATION_UNAVAILABLE"); }
            try { baseline.Validate(); current.Validate(); } catch (Blocked error) { blockers.Add(error.Message); }
            foreach (var pair in new[] { new[] { "sid", plan.Sid }, new[] { "site", plan.Site }, new[] { "environment", plan.Environment }, new[] { "release", plan.FromRelease }, new[] { "profile_schema", plan.ProfileSchema } })
                if (Check.Text(baseline.Binding, pair[0]) != pair[1] || Check.Text(current.Binding, pair[0]) != pair[1]) blockers.Add("PAIRED_BASELINE_BINDING_MISMATCH_" + pair[0]);
            if (String.IsNullOrEmpty(plan.FromRelease) || String.IsNullOrEmpty(plan.ToRelease) || plan.FromRelease == plan.ToRelease) blockers.Add("DISTINCT_PAIRED_RELEASES_REQUIRED");
            if (!plan.ProtectedInstalledRecordVerified) blockers.Add("PROTECTED_INSTALLED_PROFILE_RECORD_REQUIRED");
            if (!plan.InstalledRegistrationObserved) blockers.Add("PAIRED_NSIS_REGISTRATION_REQUIRED_FRESH_IS_INSUFFICIENT");
            if (plan.ProfileMigrationRequired || plan.CompatibleProfileSchemas == null || !plan.CompatibleProfileSchemas.Contains(plan.ProfileSchema)) blockers.Add("PROFILE_COMPATIBILITY_WITHOUT_MIGRATION_UNPROVEN");
            if (plan.CustomRegistrationOrLaunchPolicy) blockers.Add("CUSTOM_REGISTRATION_OR_LAUNCH_RESTORATION_UNSUPPORTED");
            foreach (string hash in new[] { plan.InstalledFullInstallerSha256, plan.RetainedFullInstallerSha256, plan.CandidateFullInstallerSha256, plan.BaselineSha256 }) {
                try { Check.Digest(hash ?? ""); } catch (Blocked) { blockers.Add("FULL_INSTALLER_AND_BASELINE_PINS_REQUIRED"); }
            }
            if (plan.InstalledFullInstallerSha256 != plan.RetainedFullInstallerSha256) blockers.Add("RETAINED_OLD_FULL_INSTALLER_MISMATCH");
            try {
                if (baseline.Fingerprint() != plan.BaselineSha256) blockers.Add("INDEPENDENT_BASELINE_PIN_MISMATCH");
                if (PreservationSnapshot.Compare(baseline, current, new Dictionary<string, Dictionary<string, object>>()).Length > 0) blockers.Add("CURRENT_PAIRED_BASELINE_CHANGED");
            } catch (Blocked error) { blockers.Add(error.Message); }
            return new Dictionary<string, object> {
                { "schema_version", 1 }, { "scope", "PAIRED_RECOVERY_PLAN_ONLY" },
                { "status", blockers.Count == 0 ? "PLAN_VERIFIED" : "BLOCKED" },
                { "blockers", blockers.Distinct().ToArray() }, { "public_mutation_allowed", false },
                { "pending_actual_acceptance", new[] { "COMPLETE_NATIVE_COLLECTORS_AND_DECLARED_SCOPE_DISCOVERY", "SOURCE_BOUND_ACTUAL_PAIRED_NSIS_RESTORE", "CANONICAL_GENERATED_REGISTRATION_AND_SHORTCUT_RECOVERY", "NORMAL_USER_TASK_OWNERSHIP", "EFFECTIVE_DOCTOR_TRANSPORT_AND_PROFILE_ACCEPTANCE", "CANDIDATE_PLAYBACK_AND_LOGIN" } }
            };
        }
    }
}
