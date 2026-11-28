// Disposable process-kill harness. Never included in a production artifact.
import { initializeDatabase, closeDatabase, getDatabase, getDatabasePool } from '@/db';
import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { withdrawPlayback } from '@/services/playback-withdrawal';
import { claimDeviceCommands } from '@/services/command-lifecycle-service';
if(!process.send || process.env.TAKE_DOWN_CRASH_TEST!=='1')throw new Error('Explicit disposable IPC fixture only');
assertDedicatedTestDatabase(process.env.DATABASE_URL!,'Withdrawal crash process');
const [publishId,actor,screen,phase='none']=process.argv.slice(2);
await initializeDatabase();
const stages:Record<string,RegExp>={begin:/^begin\b/i,operation:/^insert into "playback_transitions"/i,authority:/^update "publishes"/i,
  command:/^insert into "device_commands"/i,history:/^insert into "device_command_status_history"/i,desired:/^insert into "device_desired_state"/i,
  'desired-history':/^insert into "device_desired_state_history"/i,outbox:/^insert into "command_outbox"/i,target:/^insert into "playback_transition_targets"/i,
  'commit-before':/^commit\b/i,'commit-after':/^commit\b/i};
let paused=false;
const pause=async()=>{paused=true;process.send!({paused:phase});await new Promise(()=>{});};
getDatabasePool()!.on('connect',client=>{
  const original=client.query.bind(client);
  (client as any).query=async(...args:any[])=>{
    const text=String(typeof args[0]==='string'?args[0]:args[0]?.text??'').trim();
    const matches=!paused&&stages[phase]?.test(text);
    if(matches&&phase==='commit-before')await pause();
    const result=await (original as any)(...args);
    if(matches)await pause();
    return result;
  };
});
try {
  const result=await getDatabase().transaction(tx=>withdrawPlayback(tx,{publishId,takenDownBy:actor,reason:'original-crash-audit'}));
  const commands=await claimDeviceCommands(screen);
  process.send!({result,claimed:commands.map(row=>({id:row.id,token:row.deliveryToken}))});
} catch(error) {process.send!({error:error instanceof Error?error.message:String(error)});process.exitCode=1;}
finally {await closeDatabase();process.disconnect();}
