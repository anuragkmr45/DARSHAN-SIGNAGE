# Windows paired-update boundary

Public native mutation remains **BLOCKED**. `PreservationAdmission.cs` is a
pure comparison and recovery-plan layer; it does not collect complete native
state, restore registrations, approve acceptance or invoke NSIS. Caller-declared
completeness is not OS evidence. Actual collectors must establish the complete
declared scope before this layer can be used by a qualified effect adapter.

| Scenario | Current boundary |
| --- | --- |
| Authenticated staging / installed byte verification | Implemented; no Player interruption |
| Fresh NSIS install/uninstall from absent registration | Earlier bounded QA rehearsal only; public adapter remains blocked |
| Paired preservation-plan comparison | Fixture-tested; no effect authority |
| Existing paired NSIS update / old full-installer restoration | Actual acceptance and generic native collectors/restorer missing |
| Profile migration, reset, custom registrations/shortcuts/tasks | Unsupported; blocked |
| Legacy or uncertain native-process receipts | Blocked; no replay or automatic receipt migration |
| Candidate doctor, visible playback/LIVE/offline, login/reboot | Not qualified |

Snapshot v1 declares every identity in six areas: profile, product registration,
runtime, shortcuts, autostart and environment. Every declared identity must be
present, even if its observed state is absence. Missing/incomplete collections,
case aliases and undeclared entries fail closed. Canonical comparison includes
every nested field, including future/unknown details; it is not a selective
byte-hash digest. Binary, map, array, scalar and integer width/signedness have
unambiguous tags. The tagged canonical representation must be retained; ordinary
untyped JSON round-tripping is not equivalent.

Profile identity/ACL/streams/links/queues, recursive typed registration values
and empty subkeys, shortcut arguments, Run/task XML/security/enabled state and
user/machine/process selectors belong in those complete observations. Native
collection of that full schema is still a gate; the earlier fresh rehearsal's
file-content/attribute digest does not satisfy it. Exact prescribed replacement
records are supported only for runtime and product registration. Profile,
shortcut and launch-policy replacement is rejected rather than silently waived.

Receipt v2 binds state directory, effect, SID, image/hash and argument digest;
the process receipt binds the exact start-intent bytes and PID/start/session;
the terminal result binds the exact process receipt. One recognized effect list
covers install, rollback and uninstall. Unknown effect sidecars, start gaps,
live/uncertain processes and absent terminal results block paired assessment and
every new effect. Earlier v1 evidence stays immutable and cannot authorize v2
mutation. Asset mismatch is rejected before recording possible-start uncertainty.

A verified model still returns `public_mutation_allowed=false`. The minimum
remaining path to a supported public paired update is complete source-bound
native discovery/manifest storage, a protected installed/profile baseline and
signed compatible old/new full-installer recovery plan; exact canonical NSIS
registration/shortcut restoration on this Windows cohort; normal-user ownership
of managed launch tasks; effective doctor path/transport acceptance; and actual
candidate runtime/login acceptance. The inspected Windows cohort had no installed
NSIS registration, so that completed fresh case cannot substitute for a paired
update. No disposable VM or additional installer run is assumed by this layer.
