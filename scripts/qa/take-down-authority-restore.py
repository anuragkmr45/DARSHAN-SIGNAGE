# Disposable local PostgreSQL16/node20 Docker fixture only.
# Creates and drops one random *_test database on the named goal-owned container.
import json,os,pathlib,subprocess,uuid
root=pathlib.Path(__file__).resolve().parents[2]
suffix=uuid.uuid4().hex[:10]
db='darshan_root_restore_'+suffix+'_test'
container='darshan-authority-restore-test-'+suffix
pg='darshan-takedown-outbox-test-20261128'
env=os.environ.copy();env.update(PATH='/home/hexmon/.nvm/versions/node/v20.20.2/bin:'+env['PATH'],NODE_ENV='test',LOG_LEVEL='fatal',DATABASE_URL='postgresql://fixture:fixture@127.0.0.1:32769/'+db,JWT_SECRET='local-restore-test-secret-at-least-32-characters',MINIO_ACCESS_KEY='fixture',MINIO_SECRET_KEY='fixture')
def run(args,**kwargs): return subprocess.run(args,check=True,capture_output=True,**kwargs)
def sql(query): return run(['docker','exec',pg,'psql','-U','fixture','-d',db,'-At','-v','ON_ERROR_STOP=1','-c',query]).stdout.decode().strip()
def cli(action,*extra,ok=True):
 args=['docker','exec',container,'node','--import','tsx','scripts/ordinary-authority-witness.ts','--action',action,'--file','/run/darshan-authority/witness.json',*extra]
 r=subprocess.run(args,capture_output=True)
 if ok and r.returncode: raise RuntimeError(r.stderr.decode()+r.stdout.decode())
 if not ok and not r.returncode: raise RuntimeError('Expected witness readiness rejection')
 return r
created=False
try:
 run(['docker','exec',pg,'createdb','-U','fixture',db]);created=True
 run(['npm','run','migration:apply','--','--release-id','local-disposable-restore-rehearsal'],cwd=root/'darshan-server',env=env)
 docker=['docker','run','-d','--rm','--name',container,'--network','host','--tmpfs','/run/darshan-authority:rw,mode=0700','-v',str(root)+':/app:ro','-w','/app/darshan-server']
 for key in ['NODE_ENV','LOG_LEVEL','DATABASE_URL','JWT_SECRET','MINIO_ACCESS_KEY','MINIO_SECRET_KEY']:docker+=['-e',key+'='+env[key]]
 run(docker+['node:20-bookworm','sleep','600'])
 epoch1=str(uuid.uuid4());epoch2=str(uuid.uuid4());screen=str(uuid.uuid4())
 cli('write','--maintenance-confirmed','--deployment','owned-restore-test','--generation','1','--epoch',epoch1)
 cli('reconcile','--maintenance-confirmed');cli('check')
 sql("INSERT INTO screens(id,name) VALUES('"+screen+"','Owned restore fixture'); UPDATE playback_authority SET revision=10 WHERE screen_id='"+screen+"';")
 archive=run(['docker','exec',pg,'pg_dump','-U','fixture','-d',db,'-Fc']).stdout
 sql("UPDATE playback_authority SET revision=20 WHERE screen_id='"+screen+"'")
 assert sql("SELECT revision FROM playback_authority WHERE screen_id='"+screen+"'")=='20'
 cli('write','--maintenance-confirmed','--deployment','owned-restore-test','--generation','2','--epoch',epoch2)
 cli('check',ok=False)
 run(['docker','exec','-i',pg,'pg_restore','-U','fixture','-d',db,'--clean','--if-exists','--no-owner','--exit-on-error'],input=archive)
 assert sql("SELECT revision FROM playback_authority WHERE screen_id='"+screen+"'")=='10'
 assert sql('SELECT generation FROM playback_authority_epochs')=='1'
 cli('check',ok=False)
 cli('reconcile','--maintenance-confirmed');cli('check')
 cli('reconcile','--maintenance-confirmed');cli('check')
 assert sql('SELECT generation FROM playback_authority_epochs')=='2'
 print(json.dumps({'result':'PASS','database':db,'migrations':sql('SELECT count(*) FROM darshan_schema_migrations'),'actual_dump_restore':True,'restored_revision':'10','pre_restore_revision':'20','external_generation':'2','stale_database_generation_rejected':True,'reconciliation_and_repeat_ready':True,'database_backup_contains_external_witness':False,'native_player_verified':False,'production_touched':False}))
finally:
 subprocess.run(['docker','rm','-f',container],capture_output=True)
 if created:subprocess.run(['docker','exec',pg,'dropdb','-U','fixture',db],capture_output=True,check=True)
