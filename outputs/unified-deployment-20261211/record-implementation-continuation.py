"""Record source/evidence boundaries only. Never creates qualification receipts."""
import datetime
import hashlib
import html
import json
from pathlib import Path
import shutil
import subprocess

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'outputs/unified-deployment-20261211'
REPORT=ROOT/'outputs/cms-issues-20261205-r2/DARSHAN-FIX-EVIDENCE.html'
BASE='5382db7a985106591a55d5e241d094f8d3c017ad'


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    now=datetime.datetime.now(datetime.timezone.utc)
    stamp=now.strftime('%Y%m%dT%H%M%SZ')
    commit=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True).strip()
    branch=subprocess.check_output(['git','branch','--show-current'],cwd=ROOT,text=True).strip()
    assert branch=='release-01'
    # Every claim below is scoped evidence, never a signed acceptance gate.
    checks=[
        ('PASS','Public bootstrap, contract and admission regressions',
         '36 tests including six real signed read-only bootstrap subprocess checks; final 25 admission/routing checks overlap. No VM mutation acceptance.'),
        ('SIMULATED','Public mutation routing and typed Linux lifecycle',
         'Explicit adapter routing and 31 Linux host tests use controlled service/SQL effects; four fixed operation plans and recovery paths are implemented, not target-qualified.'),
        ('PASS','Crash safety and metadata integrity',
         '14 journal/execution tests, real coordinator hard exits and locks; 15 metadata tests. Partial recovery cannot resume forward; SHA plus mode must agree before fence clear. Service effects remain simulated.'),
        ('SIMULATED','R2 locked continuation and active child',
         'Independently signed import-policy, original hashes and child authority; 16 continuation tests. Original failed journal/snapshot are immutable. Actual original R2 records are unavailable locally.'),
        ('PASS','Focused Linux/R2/image/preservation suite',
         '92 tests across nine final focused suites, including real RSA/filesystem/locks and 12 image-parser cases. Injected runtime observations do not qualify real adapters.'),
        ('PASS','Actual isolated PostgreSQL migration/reset/inverse',
         'Strict-TLS migration 77 to 78, dump/restore and typed retained-database inverse with unrelated database preservation. No installed-site/full VM qualification.'),
        ('PASS','Actual isolated object and scoped cache restore',
         'Strict-TLS MinIO payload readback; Valkey binary and typed contents/stream state, absolute expiry and unrelated-index preservation. Local fixtures do not prove off-host disaster recovery or actual jobs.'),
        ('PASS','Incoming image closure and tag-collision protection',
         'Classic Docker/OCI graph, all loaded reference aliases and native/config IDs verified before any load. Existing Valkey, Backend and Media archives parsed read-only; no images loaded or retagged.'),
        ('PASS','Canonical permission/umask evidence reused',
         'Unchanged signed-role installer SHA 84cf4ced06ea7bd7f11623784c20099c7299139046a8209cbbe8ab23bf38236b; preserved all-six-role 0002/0022/0077 fixture matrix and container group-read results, not new VM acceptance.'),
        ('PASS','Actual Windows receipt-v2 native installer/recovery',
         'Six limited-user full-NSIS effects including distinct old77/current78/old rollback; original 19,278 files, streams/IDs/ACLs/links and launch state restored. Exact effect cohorts precede final public-source deltas.'),
        ('PASS','Final Windows helper build and denials',
         'Warnings-as-errors build and 63 fixtures on final source; 14 earlier native collector checks reused with unchanged collector. Selected config/CA closure, sticky recovery and native registration readback fixed. No final public CLI/NSIS requalification.'),
        ('PASS','Actual current-payload Doctor, unpaired QA only',
         'Exit zero, strict effective paths/config/CA, DNS and API200; installed-awaiting-pairing. Bare Engine.IO reachability is not authenticated Player admission.'),
        ('NOT RUN','Final public Windows paired update and visible candidate playback',
         'Ordinary profile/adoption, enabled managed tasks, authenticated Socket.IO adapter and public interruption matrix remain open. No candidate playback, Live, login or reboot acceptance.'),
        ('BLOCKED','Actual R2/staging final-command acceptance',
         '192.168.128.74 is unreachable; raw original protected journal/snapshot and exact import approval still required. No R2 mutation or ended-Media restart occurred.'),
        ('BLOCKED','Complete unified handoff and deployment',
         'Source-owned gate blocks update recovery after SQL may have begun and the ordinary paired Windows transport workflow. Twelve independent actual qualification gates remain mandatory. No real folder/ZIP was generated.'),
        ('FAIL','Historical intermittent Live reliability',
         'Prior reply-drop/fallback failures remain unresolved and preserved. Deployment code changes are not a Live remedy.'),
        ('NOT RUN','Fleet, soak, wired, audio, Windows10 and production',
         'No claim from single-player fixtures, synchronization, health or process presence.'),
    ]
    reports=[
        'outputs/unified-deployment-20261211/linux-execution/REPORT-final.json',
        'outputs/unified-deployment-20261211/linux-execution/20261211T133717Z-d326471a/test-results.json',
        'outputs/unified-deployment-20261211/linux-execution/20261211T133717Z-d326471a/actual-image-closure-final.json',
        'outputs/unified-deployment-20261211/recovery-native/recovery-integration-result.json',
        'outputs/unified-deployment-20261211/recovery-native/scoped-cache-recovery-result.json',
        'outputs/unified-deployment-20261211/recovery-native/image-archive-result.json',
        'outputs/unified-deployment-20261211/recovery-native/final-independent-review.json',
        'outputs/unified-deployment-20261211/continuation-windows/FINAL_RECORD.json',
        'outputs/unified-deployment-20261211/continuation-windows/FINAL_RECORD.closure-recovery-readback-fix.json',
        'outputs/single-vm-permissions-20261211/installer-matrix.json',
    ]
    assert all((ROOT/name).is_file() for name in reports),'Required evidence report not saved yet'
    windows=json.loads((ROOT/reports[8]).read_text())
    assert all(sha(ROOT/name)==value for name,value in windows['implementation_sha256'].items())
    assert sha(Path(windows['helper']['local']))==windows['helper']['sha256']
    reviewed=json.loads((ROOT/reports[6]).read_text())
    assert all(sha(ROOT/name)==value for name,value in reviewed['source_sha256'].items()),'Review source drift'
    names=subprocess.check_output(['git','diff','--name-only',BASE,commit,'--','deployment','scripts','docs/runbooks/legacy-r2-continuation.md'],cwd=ROOT,text=True).splitlines()
    checkpoint={
        'schema_version':2,'utc':now.isoformat(),'branch':branch,'baseline_commit':BASE,
        'source_commit':commit,'decision':'NO-GO','decision_scope':'COMPLETE_UNIFIED_HANDOFF_AND_TARGET_ACTIVATION',
        'implementation_state':'CONCRETE_ADAPTERS_AND_RECOVERY_IMPLEMENTED_WITH_EXPLICIT_UNSUPPORTED_CASES',
        'checks':[{'status':s,'check':c,'scope':scope} for s,c,scope in checks],
        'remaining_implementation_gaps':[
            'Keep-data update once Backend upgrade/SQL may have begun: typed approved database/object restore or forward repair',
            'Ordinary Windows paired workflow: protected installed/profile adoption, enabled managed task handling and authenticated transport acceptance; unchanged Doctor emits no authenticatedSocketIo proof',
        ],
        'target_only_acceptance':['Actual Ubuntu final-command fresh/update/reset/legacy/interruption/recovery',
            'Original R2 raw evidence/import readmission/apply/recovery','Final public Windows CLI/native effects and candidate paired playback/login/reboot',
            'Actual restored jobs, fleet/soak/audio/wired/Windows10/production'],
        'windows_helper':windows['helper'],
        'source_sha256':{name:sha(ROOT/name) for name in names if (ROOT/name).is_file()},
        'evidence_sha256':{name:sha(ROOT/name) for name in reports},
        'source_hash_scope':'Measured committed source; does not relabel earlier source cohorts or sign acceptance',
        'preserved_failures':['continued-public-routing-initial-harness-failure.log: fixture used a non-approved authorization ref, corrected without changing product guard',
            'Windows long fixture-root path crossed unchanged 240-character bound; same binary passed with shorter owned root',
            'Earlier Doctor TLS/config input failures, original failed R2 and historical Live failures remain saved'],
        'constraints':{'staging_or_production_activation':False,'push':False,'new_real_package_or_supplement':False,'zip':False,
            'original_r2_modified':False,'ended_media_restarted':False,'route_or_network_changed':False,'application_rebuilt':False},
        'status_document':'deployment/IMPLEMENTATION_STATUS.md','evidence_report':str(REPORT),
    }
    for current in (OUT/'CURRENT_STATE.json',REPORT):
        backup=(OUT/('CURRENT_STATE.before-'+stamp+'.json') if current.suffix=='.json'
                else OUT/('evidence.before-implementation-'+stamp+'.html'))
        assert not backup.exists();shutil.copyfile(current,backup)
    rows=''.join('<tr><td>'+html.escape(s)+'</td><td>'+html.escape(c)+'</td><td>'+html.escape(scope)+'</td></tr>' for s,c,scope in checks)
    links=' · '.join('<a href="../unified-deployment-20261211/'+html.escape(name.removeprefix('outputs/unified-deployment-20261211/'),quote=True)+'">'+html.escape(Path(name).name)+'</a>' for name in reports if 'unified-deployment' in name)
    section=('<section id="unified-implementation-'+stamp+'"><h2>Unified deployment implementation continuation — '+now.strftime('%d %B %Y %H:%M UTC')+'</h2>'
             '<p class="notice"><strong>NO-GO for a complete unified handoff.</strong> Concrete Linux/R2/Windows effects and guarded recovery are now implemented and committed; two source gaps and actual target/desktop acceptance remain. No staging transaction, production activation, new handoff or ZIP.</p>'
             '<p>Source <code>'+commit+'</code>, release-01. Windows build-only helper SHA-256 <code>'+windows['helper']['sha256']+'</code>. This is not independent bootstrap approval or a released package.</p>'
             '<table><thead><tr><th>Status</th><th>Check</th><th>Verified scope / remaining boundary</th></tr></thead><tbody>'+rows+'</tbody></table><p>'+links+'</p>'
             '<p>Short staging command templates and prerequisites: <a href="../../deployment/IMPLEMENTATION_STATUS.md">implementation status</a>. Older entries and failures below are retained with their original source/scope.</p></section>')
    old=REPORT.read_text();assert old.count('<main>')==1
    REPORT.write_text(old.replace('<main>','<main>'+section,1))
    checkpoint['evidence_report_sha256']=sha(REPORT)
    body=json.dumps(checkpoint,indent=2,sort_keys=True)+'\n'
    destination=OUT/('IMPLEMENTATION_CHECKPOINT-'+stamp+'.json');assert not destination.exists()
    destination.write_text(body);(OUT/'CURRENT_STATE.json').write_text(body)
    Path(str(REPORT)+'.sha256').write_text(sha(REPORT)+'  '+REPORT.name+'\n')
    print(json.dumps({'status':'PASS','scope':'SANITIZED_SOURCE_CHECKPOINT_NOT_ACCEPTANCE','checkpoint':str(destination),
        'report':str(REPORT),'report_sha256':sha(REPORT),'source_commit':commit,'decision':'NO-GO'},indent=2))


if __name__=='__main__':main()
