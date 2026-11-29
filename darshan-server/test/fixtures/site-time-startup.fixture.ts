import { assertDedicatedTestDatabase } from '@/db/test-database-safety';
import { startRuntime,stopRuntime } from '@/runtime/bootstrap';
if(!process.send||process.env.SITE_TIME_STARTUP_TEST!=='1')throw Error('Owned startup fixture only');
assertDedicatedTestDatabase(process.env.DATABASE_URL!);
const abort=new AbortController();process.on('SIGTERM',()=>abort.abort());process.on('SIGINT',()=>abort.abort());
try{const runtime=await startRuntime('api',{signal:abort.signal,onTimeWaitListening:address=>process.send!({waiting:true,address,pid:process.pid})});process.send({unexpectedActivation:true});await stopRuntime(runtime);process.exitCode=1;}
catch(error){if(!abort.signal.aborted)throw error;}
finally{process.disconnect();}
