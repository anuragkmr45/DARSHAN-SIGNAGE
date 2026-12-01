# release-01 without protected site-time admission

Branch: `codex/release-01-without-site-time`
Base: `release-01` at `0ae597ee2d43c1b49e8b1aef6afaf14802ddf970`.

This is a feature-removal candidate requested by the operator. Packaging evidence
applies only to its exact source version; existing artifacts do not include later
source changes automatically. See `docs/qa/without-site-time-validation.md` and
`docs/qa/sso-removal-validation.md` for the respective local checks. These checks
do not qualify deployment or visible playback on a Windows desktop.

## Behavior

The Player, Backend and Media runtime no longer require protected site-time JSON,
a collector, measured NTP health, or the additional 500 ms site/database time
admission probe. Missing, stale or invalid collector files do not block startup,
pairing, fresh authority, media signing, heartbeat commands or Live admission.
The player does not display collector/UTC diagnostic rows. The backend's retained
`/api/v1/time-health` compatibility endpoint reports `not_required` and
`enabled:false`; it never claims synchronization or verified UTC.

This does not make clocks irrelevant: scheduled publication, certificate validity,
request signature timestamps, signed object URLs, database jobs and Live windows
still use system time. Native time maintenance remains infrastructure work.
Monotonic authority expiry, generation/revision fences, revoked admissions,
participant teardown, TLS, certificate validity and signature checks remain.

Later Take Down, default restoration, Live renewal/renderer polling, emergency
presentation and database-connection/TLS fixes remain based on the latest commit.
Pairing-completion receipts, binders, exclusive private-key publication and schema
migration 0075 are retained. No database downgrade or identity deletion is needed.
When expired credentials are rejected, the usual authentication error applies;
there is no local collector prerequisite for classifying that failure.

## SSO removal

This branch also removes the unused SSO configuration page, CMS client/types,
Backend route/repository, endpoint constants and `SsoConfig` permission option.
The UI and Backend route registrations were already absent; former SSO URLs
continue to return not-found. Local email/password login, recovery, user/role
administration and HTTPS are unchanged.

The historical database table/migrations and read-only legacy-secret preflight
remain for upgrade compatibility. This does not delete existing SSO records,
silently clear stored secrets or bypass deployment checks. Existing packaged
artifacts do not incorporate this source change; Backend and CMS exports must
be rebuilt before distributing it. No Windows player source changed for SSO.

## Compatibility and deployment boundaries

The fresh single-VM packaging candidate is documented in
`docs/runbooks/single-vm-deployment.md`. Its installer preserves the ordinary
Take Down authority and Live ownership/teardown guards. It does not reintroduce
protected site-time admission or SSO configuration.

Player-only replacement cannot remove time requirements from an older Backend or
Media build. Use matching versions and qualify actual mixed-version behavior before
rollout. CMS retains handling for a TIME_SYNC_REQUIRED response from an older
backend; the matching backend no longer generates that admission response.

The existing `scripts/site-time/` deployment tools, pure health validators and their
fixture tests remain as separate historical/infrastructure tooling. Application
runtime callers no longer load their health prerequisites. Do not run them to
install this release variant or copy an existing collector over an onsite fix.
Do not remove infrastructure time services/tasks or change OS time as part of an
application upgrade.

The old site-time ASAR packaging/rollback manifest is not approval for this variant.
A new source/version-bound artifact set and explicit compatibility/rollback evidence
are required. Existing signed packages, installers, volumes, profiles, caches,
certificates and running environments were not modified by this branch.

## Required qualification

- Build Player and Backend; run affected Player unit, integration and fault tests.
- Verify Backend pairing/authentication, heartbeat receipt/commands, authority,
  scheduling/outbox, media signing, Live and database-failure tests.
- Verify Media admission, lease expiry, revocation, supervisor and isolation tests.
- On an actual Windows desktop: upgrade preserving identity, pair/recover, play
  ordinary/default content, schedule Take Down/default restoration, Live renewal,
  emergency interruption/clear, close/reopen and authorized restart.
- Exercise missing collector files, network outages and clock disagreement without
  manufacturing health or disabling ordinary authentication and lease protections.
- Qualify backward/mixed-version deployment and rollback separately.

Component AGENTS guidance records the removed prerequisite for this branch.
Other security, lifecycle, testing and preservation instructions still apply.
No fleet, capacity, upstream clock accuracy, production or physical-output claim
follows from source compilation or local mocks.
